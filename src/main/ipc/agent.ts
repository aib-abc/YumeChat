import { ipcMain, dialog, type IpcMainInvokeEvent } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { AgentConfig, AgentFileChange, AgentStep, AgentStepKind, LLMConfig } from '../../shared/types'
import { openaiEndpoint } from '../../shared/audio'
import { safeJson, isSafeId } from '../util'
import { runCodex, probeCodex, findCodex, type CodexHandle } from './codex'
import { dshService } from '../dsh/service'
import { FALLBACK_MODEL, readDshDefaults, readDshModelIds } from '../dsh/defaults-model'
import { netFetch } from '../net-dns'

// ---------------------------------------------------------------------------
// 一个「类 Codex」的本地执行体：把任务拆成若干步，每步调用一个工具，
// 结果回灌给模型，直到它说 done / ask，或达到步数上限。
// 所有文件操作都被限制在工作目录内；写文件与执行命令默认需要用户确认。
// ---------------------------------------------------------------------------

const MAX_READ_BYTES = 220 * 1024
const MAX_OUTPUT = 64 * 1024
const MAX_WALK = 4000

interface ToolSpec {
  name: string
  description: string
  /** 需要写入权限 */
  write?: boolean
  /** 需要命令执行权限 */
  shell?: boolean
  /** 只读操作（autoApproveRead 生效） */
  read?: boolean
  params: Record<string, { type: 'string' | 'number' | 'boolean'; description: string; required?: boolean }>
}

const TOOLS: ToolSpec[] = [
  {
    name: 'list_dir',
    description: '列出目录内容（相对工作目录的路径）。返回文件与子目录名，目录带 / 后缀。',
    read: true,
    params: { path: { type: 'string', description: '相对路径，根目录用 .' }, depth: { type: 'number', description: '递归深度，默认 1' } }
  },
  {
    name: 'read_file',
    description: '读取文本文件内容，可指定行范围。返回带行号的内容。',
    read: true,
    params: {
      path: { type: 'string', description: '相对路径', required: true },
      start: { type: 'number', description: '起始行，从 1 开始' },
      end: { type: 'number', description: '结束行' }
    }
  },
  {
    name: 'glob',
    description: '按通配符查找文件，例如 **/*.ts、src/*.tsx。',
    read: true,
    params: { pattern: { type: 'string', description: '通配符', required: true } }
  },
  {
    name: 'grep',
    description: '在文件内容里搜索正则，返回匹配的文件与行。',
    read: true,
    params: {
      pattern: { type: 'string', description: '正则表达式', required: true },
      include: { type: 'string', description: '只搜索匹配的文件名通配符，如 *.ts' }
    }
  },
  {
    name: 'write_file',
    description: '创建或整体覆盖一个文件。写入前请先 read_file 了解现有内容。',
    write: true,
    params: { path: { type: 'string', description: '相对路径', required: true }, content: { type: 'string', description: '完整文件内容', required: true } }
  },
  {
    name: 'edit_file',
    description: '把文件里的一段文本替换成新文本（精确匹配）。适合小改动。',
    write: true,
    params: {
      path: { type: 'string', description: '相对路径', required: true },
      find: { type: 'string', description: '要被替换的原文', required: true },
      replace: { type: 'string', description: '替换成什么', required: true },
      all: { type: 'boolean', description: '是否替换全部匹配，默认只替换第一处' }
    }
  },
  {
    name: 'delete_file',
    description: '删除一个文件。',
    write: true,
    params: { path: { type: 'string', description: '相对路径', required: true } }
  },
  {
    name: 'run_command',
    description: '在工作目录里执行一条命令（如 npm run build、git status）。',
    shell: true,
    params: { command: { type: 'string', description: '命令', required: true } }
  },
  {
    name: 'done',
    description: '任务完成。summary 里写清楚做了什么、结果如何、还有什么需要注意。',
    params: { summary: { type: 'string', description: '给用户看的总结', required: true } }
  },
  {
    name: 'ask',
    description: '需要用户做选择或补充信息时提问，然后停下来等回答。',
    params: { question: { type: 'string', description: '问题', required: true } }
  }
]

function toolSchema(): unknown[] {
  return TOOLS.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: {
        type: 'object',
        properties: Object.fromEntries(
          Object.entries(t.params).map(([k, v]) => [k, { type: v.type, description: v.description }])
        ),
        required: Object.entries(t.params)
          .filter(([, v]) => v.required)
          .map(([k]) => k),
        additionalProperties: false
      }
    }
  }))
}

// ---------------------------------------------------------------------------
// 任务状态
// ---------------------------------------------------------------------------
interface PendingApproval {
  resolve: (ok: boolean) => void
}

interface TaskState {
  id: string
  aborted: boolean
  controller: AbortController | null
  approval: PendingApproval | null
  /** codex 后端时用来中断子进程 */
  codex: CodexHandle | null
  /** Harness 后端在跑：中断时要关运行时 */
  dsh?: boolean
}

let current: TaskState | null = null
let sender: IpcMainInvokeEvent['sender'] | null = null

function emit(type: string, payload: Record<string, unknown> = {}): void {
  try {
    if (sender && !sender.isDestroyed()) sender.send('agent:event', { type, ...payload })
  } catch {
    /* ignore */
  }
}

function stepId(): string {
  return 'st-' + Math.random().toString(36).slice(2, 9)
}

function step(kind: AgentStepKind, title: string, detail?: string, extra: Partial<AgentStep> = {}): AgentStep {
  return { id: stepId(), kind, title, detail, at: Date.now(), ...extra }
}

// ---------------------------------------------------------------------------
// 路径与文件工具
// ---------------------------------------------------------------------------
function insideWorkspace(ws: string, p: unknown): string | null {
  if (typeof p !== 'string' || !p.trim()) return null
  const root = resolve(ws)
  const target = resolve(root, p)
  if (target !== root && !target.startsWith(root.endsWith(sep) ? root : root + sep)) return null
  return target
}

function relOf(ws: string, abs: string): string {
  return relative(resolve(ws), abs).replace(/\\/g, '/') || '.'
}

function walkFiles(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 12 || out.length > MAX_WALK) return out
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return out
  }
  for (const n of names) {
    if (n === 'node_modules' || n === '.git' || n === 'dist' || n === 'out' || n === 'release') continue
    const p = join(dir, n)
    let st
    try {
      st = statSync(p)
    } catch {
      continue
    }
    if (st.isDirectory()) walkFiles(p, out, depth + 1)
    else out.push(p)
    if (out.length > MAX_WALK) break
  }
  return out
}

/** 极简 glob -> 正则 */
function globToRe(pattern: string): RegExp {
  const norm = pattern.replace(/\\/g, '/')
  let re = ''
  for (let i = 0; i < norm.length; i++) {
    const c = norm[i]
    if (c === '*') {
      if (norm[i + 1] === '*') {
        re += '.*'
        i++
        if (norm[i + 1] === '/') i++
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else if ('\\^$.|+()[]{}'.includes(c)) re += '\\' + c
    else re += c
  }
  return new RegExp('^' + re + '$', 'i')
}

function isBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 4096)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

function lineDiff(before: string, after: string, maxLines = 400): { diff: string; added: number; removed: number } {
  const a = before.split(/\r?\n/)
  const b = after.split(/\r?\n/)
  // 先掐掉公共前后缀，再看中间，够用且便宜
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const removedLines = a.slice(head, a.length - tail)
  const addedLines = b.slice(head, b.length - tail)
  const out: string[] = []
  if (head) out.push('  ' + head + ' 行未改动')
  for (const l of removedLines.slice(0, maxLines)) out.push('- ' + l)
  if (removedLines.length > maxLines) out.push('- …还有 ' + (removedLines.length - maxLines) + ' 行')
  for (const l of addedLines.slice(0, maxLines)) out.push('+ ' + l)
  if (addedLines.length > maxLines) out.push('+ …还有 ' + (addedLines.length - maxLines) + ' 行')
  return { diff: out.join('\n'), added: addedLines.length, removed: removedLines.length }
}

// ---------------------------------------------------------------------------
// LLM 调用（非流式 + 原生 function calling，失败时退回 JSON 文本协议）
// ---------------------------------------------------------------------------
interface ToolCall {
  name: string
  args: Record<string, unknown>
}

interface LlmReply {
  content: string
  toolCalls: ToolCall[]
  error?: string
}

async function callLLM(
  cfg: LLMConfig,
  messages: { role: string; content: string }[],
  signal: AbortSignal
): Promise<LlmReply> {
  const body: Record<string, unknown> = {
    model: cfg.model,
    messages,
    stream: false,
    temperature: Math.min(1, cfg.temperature ?? 0.3),
    tools: toolSchema(),
    tool_choice: 'auto'
  }
  const extra = safeJson<Record<string, unknown>>(cfg.extraBody || '{}', {})
  for (const [k, v] of Object.entries(extra)) body[k] = v

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cfg.apiKey) headers['Authorization'] = 'Bearer ' + cfg.apiKey
  const extraHeaders = safeJson<Record<string, string>>(cfg.extraHeaders || '{}', {})
  for (const [k, v] of Object.entries(extraHeaders)) if (typeof v === 'string') headers[k] = v

  const url = openaiEndpoint(cfg.baseUrl, '/chat/completions')
  try {
    let res = await netFetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal })
    // 有些服务不支持 tools：去掉再试一次
    if (!res.ok) {
      const txt = await res.text().catch(() => '')
      if (/tool|function|unsupported|invalid/i.test(txt)) {
        const noTools = { ...body }
        delete noTools.tools
        delete noTools.tool_choice
        res = await netFetch(url, { method: 'POST', headers, body: JSON.stringify(noTools), signal })
      } else {
        return { content: '', toolCalls: [], error: 'HTTP ' + res.status + ' ' + txt.slice(0, 400) }
      }
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '')
      return { content: '', toolCalls: [], error: 'HTTP ' + res.status + ' ' + txt.slice(0, 400) }
    }
    const j = (await res.json()) as any
    const msg = j?.choices?.[0]?.message || {}
    const content = String(msg.content ?? '')
    const calls: ToolCall[] = []
    if (Array.isArray(msg.tool_calls)) {
      for (const c of msg.tool_calls) {
        const name = String(c?.function?.name ?? '')
        if (!name) continue
        calls.push({ name, args: safeJson<Record<string, unknown>>(String(c?.function?.arguments ?? '{}'), {}) })
      }
    }
    // 文本协议兜底：从回复里抽出第一个 JSON 动作
    if (!calls.length) {
      const m = content.match(/\{[\s\S]*\}/)
      if (m) {
        const j2 = safeJson<Record<string, unknown>>(m[0], {})
        const name = String((j2 as any).tool ?? (j2 as any).action ?? (j2 as any).name ?? '')
        if (TOOLS.some((t) => t.name === name)) {
          const args = ((j2 as any).args ?? (j2 as any).arguments ?? {}) as Record<string, unknown>
          calls.push({ name, args })
        }
      }
    }
    return { content, toolCalls: calls }
  } catch (e: any) {
    if (e?.name === 'AbortError') return { content: '', toolCalls: [], error: 'aborted' }
    return { content: '', toolCalls: [], error: String(e?.message || e) }
  }
}

// ---------------------------------------------------------------------------
// 工具执行
// ---------------------------------------------------------------------------
interface ToolResult {
  ok: boolean
  text: string
  change?: AgentFileChange
  stop?: 'done' | 'ask'
  summary?: string
}

async function runTool(
  name: string,
  args: Record<string, unknown>,
  cfg: AgentConfig,
  signal: AbortSignal
): Promise<ToolResult> {
  const ws = cfg.workspace
  const num = (v: unknown, d: number): number => (typeof v === 'number' && isFinite(v) ? Math.round(v) : d)
  const str = (v: unknown): string => (typeof v === 'string' ? v : '')

  switch (name) {
    case 'list_dir': {
      const target = insideWorkspace(ws, str(args.path) || '.')
      if (!target) return { ok: false, text: '路径越界或非法' }
      if (!existsSync(target)) return { ok: false, text: '目录不存在：' + str(args.path) }
      const depth = Math.max(1, Math.min(4, num(args.depth, 1)))
      const lines: string[] = []
      const rec = (dir: string, d: number, prefix: string): void => {
        let names: string[] = []
        try {
          names = readdirSync(dir).sort()
        } catch (e: any) {
          lines.push(prefix + '(无法读取：' + String(e?.message || e) + ')')
          return
        }
        for (const n of names) {
          if (n === '.git' || n === 'node_modules') continue
          const p = join(dir, n)
          let st
          try {
            st = statSync(p)
          } catch {
            continue
          }
          if (st.isDirectory()) {
            lines.push(prefix + n + '/')
            if (d < depth) rec(p, d + 1, prefix + '  ')
          } else {
            lines.push(prefix + n + '  (' + Math.max(1, Math.round(st.size / 1024)) + ' KB)')
          }
        }
      }
      rec(target, 1, '')
      return { ok: true, text: lines.slice(0, 400).join('\n') || '(空目录)' }
    }

    case 'read_file': {
      const target = insideWorkspace(ws, str(args.path))
      if (!target) return { ok: false, text: '路径越界或非法' }
      if (!existsSync(target)) return { ok: false, text: '文件不存在：' + str(args.path) }
      const st = statSync(target)
      if (st.isDirectory()) return { ok: false, text: '这是一个目录，请用 list_dir' }
      if (st.size > MAX_READ_BYTES) {
        return { ok: false, text: '文件太大（' + Math.round(st.size / 1024) + ' KB），请用 start/end 指定行范围' }
      }
      const buf = readFileSync(target)
      if (isBinary(buf)) return { ok: false, text: '看起来是二进制文件，已跳过' }
      const all = buf.toString('utf-8').split(/\r?\n/)
      const start = Math.max(1, num(args.start, 1))
      const end = Math.min(all.length, num(args.end, all.length))
      const body = all
        .slice(start - 1, end)
        .map((l, i) => String(start + i).padStart(5, ' ') + ' | ' + l)
        .join('\n')
      return { ok: true, text: body.slice(0, MAX_OUTPUT) }
    }

    case 'glob': {
      const re = globToRe(str(args.pattern))
      const files = walkFiles(resolve(ws))
      const hits = files
        .map((f) => relOf(ws, f))
        .filter((f) => re.test(f))
        .slice(0, 300)
      return { ok: true, text: hits.join('\n') || '没有匹配的文件' }
    }

    case 'grep': {
      let re: RegExp
      try {
        re = new RegExp(str(args.pattern), 'i')
      } catch (e: any) {
        return { ok: false, text: '正则无效：' + String(e?.message || e) }
      }
      const inc = str(args.include)
      const incRe = inc ? globToRe(inc) : null
      const files = walkFiles(resolve(ws))
      const out: string[] = []
      for (const f of files) {
        const rel = relOf(ws, f)
        if (incRe && !incRe.test(rel)) continue
        let st
        try {
          st = statSync(f)
        } catch {
          continue
        }
        if (st.size > 512 * 1024) continue
        let text = ''
        try {
          text = readFileSync(f, 'utf-8')
        } catch {
          continue
        }
        if (text.indexOf('\u0000') >= 0) continue
        const lines = text.split(/\r?\n/)
        for (let i = 0; i < lines.length; i++) {
          if (re.test(lines[i])) {
            out.push(rel + ':' + (i + 1) + ': ' + lines[i].trim().slice(0, 200))
            if (out.length > 200) break
          }
        }
        if (out.length > 200) break
      }
      return { ok: true, text: out.join('\n') || '没有命中' }
    }

    case 'write_file': {
      const target = insideWorkspace(ws, str(args.path))
      if (!target) return { ok: false, text: '路径越界或非法' }
      const content = str(args.content)
      let before = ''
      let action: AgentFileChange['action'] = 'create'
      if (existsSync(target)) {
        try {
          before = readFileSync(target, 'utf-8')
          action = 'update'
        } catch {
          /* ignore */
        }
      }
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, content, 'utf-8')
      const d = lineDiff(before, content)
      return {
        ok: true,
        text: (action === 'create' ? '已创建 ' : '已写入 ') + relOf(ws, target) + '（' + d.added + ' 行新增 / ' + d.removed + ' 行删除）',
        change: { path: relOf(ws, target), action, added: d.added, removed: d.removed, diff: d.diff }
      }
    }

    case 'edit_file': {
      const target = insideWorkspace(ws, str(args.path))
      if (!target) return { ok: false, text: '路径越界或非法' }
      if (!existsSync(target)) return { ok: false, text: '文件不存在：' + str(args.path) }
      const find = str(args.find)
      const replace = str(args.replace)
      if (!find) return { ok: false, text: 'find 不能为空' }
      const before = readFileSync(target, 'utf-8')
      if (!before.includes(find)) return { ok: false, text: '没找到要替换的内容，请先 read_file 确认原文' }
      const after = args.all ? before.split(find).join(replace) : before.replace(find, replace)
      writeFileSync(target, after, 'utf-8')
      const d = lineDiff(before, after)
      return {
        ok: true,
        text: '已修改 ' + relOf(ws, target) + '（' + d.added + ' 行新增 / ' + d.removed + ' 行删除）',
        change: { path: relOf(ws, target), action: 'update', added: d.added, removed: d.removed, diff: d.diff }
      }
    }

    case 'delete_file': {
      const target = insideWorkspace(ws, str(args.path))
      if (!target) return { ok: false, text: '路径越界或非法' }
      if (!existsSync(target)) return { ok: false, text: '文件不存在' }
      const before = readFileSync(target, 'utf-8').slice(0, 4000)
      rmSync(target, { force: true })
      return {
        ok: true,
        text: '已删除 ' + relOf(ws, target),
        change: { path: relOf(ws, target), action: 'delete', added: 0, removed: before.split(/\r?\n/).length, diff: before.split(/\r?\n/).map((l) => '- ' + l).join('\n') }
      }
    }

    case 'run_command': {
      const command = str(args.command)
      if (!command) return { ok: false, text: 'command 不能为空' }
      return await new Promise<ToolResult>((res) => {
        const child = spawn(command, {
          cwd: resolve(ws),
          shell: true,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe']
        })
        let out = ''
        let killed = false
        const cap = (s: string): void => {
          if (out.length < MAX_OUTPUT) out += s
        }
        child.stdout?.on('data', (b) => cap(String(b)))
        child.stderr?.on('data', (b) => cap(String(b)))
        const timer = setTimeout(() => {
          killed = true
          try {
            child.kill('SIGKILL')
          } catch {
            /* ignore */
          }
        }, Math.max(5000, cfg.shellTimeoutMs || 120000))
        const onAbort = (): void => {
          killed = true
          try {
            child.kill('SIGKILL')
          } catch {
            /* ignore */
          }
        }
        signal.addEventListener('abort', onAbort)
        child.on('error', (e) => {
          clearTimeout(timer)
          signal.removeEventListener('abort', onAbort)
          res({ ok: false, text: '无法启动命令：' + String(e?.message || e) })
        })
        child.on('close', (code) => {
          clearTimeout(timer)
          signal.removeEventListener('abort', onAbort)
          const tail = out.slice(0, MAX_OUTPUT)
          res({
            ok: code === 0 && !killed,
            text:
              (killed ? '[超时/已中断] ' : '') +
              '退出码 ' + code + '\n' + (tail || '(无输出)')
          })
        })
      })
    }

    case 'done':
      return { ok: true, text: '任务结束', stop: 'done', summary: str(args.summary) }

    case 'ask':
      return { ok: true, text: '等待用户回答', stop: 'ask', summary: str(args.question) }

    default:
      return { ok: false, text: '未知工具：' + name }
  }
}

// ---------------------------------------------------------------------------
// 主循环
// ---------------------------------------------------------------------------
function agentSystemPrompt(cfg: AgentConfig, ws: string): string {
  const names = TOOLS.map((t) => t.name).join(' / ')
  return [
    '你是一个在用户本地项目里干活的编程助手（类似 Codex）。',
    '工作目录：' + ws,
    '你可以调用的工具：' + names,
    '规则：',
    '1. 先看再改：改文件前必须先用 read_file / grep 确认现状，不要凭猜写代码。',
    '2. 每次只做一个动作。需要多个步骤就分多轮调用。',
    '3. 路径一律用相对工作目录的路径，绝不要用绝对路径或 ..。',
    '4. 改完关键文件后，尽量用 run_command 跑一次构建或测试来验证（如果允许）。',
    '5. 全部完成后调用 done，summary 用中文写清楚：做了什么、改了哪些文件、验证结果、还有什么没做。',
    '6. 如果缺少必要信息或需要用户决策，调用 ask 提问，然后停下来。',
    '7. 不要输出大段解释，把动作放在工具调用里，正文保持简短。',
    cfg.systemExtra ? '额外要求：' + cfg.systemExtra : ''
  ]
    .filter(Boolean)
    .join('\n')
}

async function runTask(
  ev: IpcMainInvokeEvent,
  args: {
    taskId: string
    prompt: string
    history?: { role: string; content: string }[]
    cfg: AgentConfig
    llm: LLMConfig
    /** 同一个对话（多轮追问）共用的键：Harness 后端靠它续用同一个会话 */
    sessionKey?: string
  }
): Promise<void> {
  const { taskId } = args
  const cfg = args.cfg
  const llm: LLMConfig = { ...args.llm, stream: false, model: cfg.model || args.llm.model }
  const state: TaskState = {
    id: taskId,
    aborted: false,
    controller: new AbortController(),
    approval: null,
    codex: null
  }
  current = state
  sender = ev.sender

  const ws = cfg.workspace
  if (!cfg.enabled) {
    emit('done', { taskId, ok: false, error: 'Agent 未启用（设置 → Agent 执行体）' })
    current = null
    return
  }
  if (!ws || !existsSync(ws)) {
    emit('done', { taskId, ok: false, error: '工作目录不存在或未设置' })
    current = null
    return
  }

  const messages: { role: string; content: string }[] = [
    { role: 'system', content: agentSystemPrompt(cfg, ws) }
  ]
  for (const h of (args.history || []).slice(-12)) {
    if (h.role === 'system') continue
    messages.push({ role: h.role, content: h.content })
  }
  messages.push({ role: 'user', content: args.prompt })

  emit('status', { taskId, status: 'running', workspace: ws })

  // ------------------------------------------------------- DeepSeek Harness 后端
  /*
   * 以前设置里能选「DeepSeek Harness」，但这里只特判了 Codex，选 Harness 实际跑的是内置工具循环
   * （用的还是聊天的模型）。现在真的交给 Harness 运行时：同一个任务的追问沿用同一个会话，
   * 运行时的工具调用 / 子智能体 / 助手消息都翻译成步骤卡片。
   * 权限由 Harness 自己的权限策略管（SDK 协议目前没有把审批请求发给客户端）。
   */
  if (cfg.backend === 'dsh') {
    const key = 'agent-' + (args.sessionKey || taskId)
    const runCfg: AgentConfig = { ...cfg, dshSessionMap: { ...(cfg.dshSessionMap || {}) } }
    // 同一个任务里的追问：会话还活着就只发新问题；运行时重启过就把前面几轮带上
    const live = dshService.isSessionLive(runCfg.dshSessionMap[key])
    const ctx = live
      ? ''
      : (args.history || [])
          .slice(-8)
          .filter((h) => h.role !== 'system')
          .map((h) => (h.role === 'user' ? '用户' : '助手') + '：' + h.content.slice(0, 800))
          .join('\n')
    const prompt = ctx ? '【之前的对话】\n' + ctx + '\n\n【现在的任务】\n' + args.prompt : args.prompt
    const off = dshService.onEvent((ev) => {
      if (ev.key && ev.key !== key) return
      if (ev.kind === 'delta' && ev.text) emit('step', { taskId, step: step('think', '回复', String(ev.text)) })
      else if (ev.kind === 'tool') emit('step', { taskId, step: step(/失败/.test(ev.text || '') ? 'error' : /完成/.test(ev.text || '') ? 'result' : 'tool', ev.text || ev.tool || '工具', undefined, { tool: ev.tool }) })
      else if ((ev.kind === 'status' || ev.kind === 'notice') && ev.text && !/^(session|assistant|turn|step|request|user|system)\//.test(ev.text)) emit('step', { taskId, step: step('info', ev.text) })
    })
    state.dsh = true
    try {
      const r = await dshService.run(runCfg, prompt, key, { cwd: ws })
      if (r.sessionId) {
        cfg.dshSessionMap = { ...(cfg.dshSessionMap || {}), [key]: r.sessionId }
        emit('dshSession', { taskId, key, sessionId: r.sessionId })
      }
      if (r.cancelled || state.aborted) emit('done', { taskId, ok: false, error: '已中断' })
      else if (!r.ok) emit('done', { taskId, ok: false, error: r.error || 'Harness 执行失败' })
      else emit('done', { taskId, ok: true, summary: (r.finalText || r.text || '完成').trim() })
    } catch (e: any) {
      emit('done', { taskId, ok: false, error: String(e?.message || e) })
    } finally {
      off()
      if (current === state) current = null
    }
    return
  }

  // ---------------------------------------------------------------- Codex 后端
  if (cfg.backend === 'codex') {
    const ctx = (args.history || [])
      .slice(-8)
      .filter((h) => h.role !== 'system')
      .map((h) => (h.role === 'user' ? '用户' : '助手') + '：' + h.content.slice(0, 600))
      .join('\n')
    const prompt = ctx ? '【最近的对话背景】\n' + ctx + '\n\n【任务】\n' + args.prompt : args.prompt
    let summary = ''
    const r = runCodex(cfg, prompt, {
      onStep: (s) => emit('step', { taskId, step: s }),
      onChange: (c) => emit('change', { taskId, change: c }),
      onText: (t) => {
        summary = t
      },
      onError: (m) => emit('step', { taskId, step: step('error', 'Codex 报错', m) }),
      onDone: (s, ok) => {
        emit('done', {
          taskId,
          ok,
          summary: s || summary || (ok ? 'Codex 已完成' : ''),
          error: ok ? '' : 'Codex 执行失败'
        })
        if (current === state) current = null
      }
    })
    if (!r.ok) {
      emit('step', { taskId, step: step('error', '无法启动 Codex', r.error) })
      emit('done', { taskId, ok: false, error: r.error })
      if (current === state) current = null
      return
    }
    state.codex = r.handle || null
    return
  }

  const maxSteps = Math.max(1, Math.min(80, cfg.maxSteps || 24))
  let steps = 0

  try {
    while (steps < maxSteps) {
      if (state.aborted) {
        emit('done', { taskId, ok: false, error: '已中断' })
        return
      }
      steps++
      const reply = await callLLM(llm, messages, state.controller!.signal)
      if (reply.error === 'aborted') {
        emit('done', { taskId, ok: false, error: '已中断' })
        return
      }
      if (reply.error) {
        emit('step', { taskId, step: step('error', '模型调用失败', reply.error) })
        emit('done', { taskId, ok: false, error: reply.error })
        return
      }
      if (reply.content.trim()) {
        emit('step', { taskId, step: step('think', '思考', reply.content.trim().slice(0, 4000)) })
      }
      if (!reply.toolCalls.length) {
        emit('step', { taskId, step: step('info', '模型没有给出动作，任务结束', reply.content.slice(0, 2000)) })
        emit('done', { taskId, ok: true, summary: reply.content.trim() || '（没有更多动作）' })
        return
      }

      const call = reply.toolCalls[0]
      const spec = TOOLS.find((t) => t.name === call.name)
      const argsText = JSON.stringify(call.args ?? {})
      const toolStep = step('tool', '调用 ' + call.name, undefined, { tool: call.name, args: call.args, pending: true })
      emit('step', { taskId, step: toolStep })

      // 权限判断
      let needApproval = false
      let denyReason = ''
      if (spec?.write && !cfg.allowWrite) denyReason = '未开启「允许写入与修改文件」'
      else if (spec?.shell && !cfg.allowShell) denyReason = '未开启「允许执行命令」'
      else if (spec?.write || spec?.shell) needApproval = true
      else if (!cfg.autoApproveRead || cfg.confirmEveryStep) needApproval = true

      if (denyReason) {
        emit('step', { taskId, step: { ...toolStep, pending: false, kind: 'error', title: call.name + ' 被拒绝', detail: denyReason } })
        messages.push({
          role: 'user',
          content: '[工具 ' + call.name + ' 被系统拒绝：' + denyReason + ']。请换一种不需要该权限的做法，或直接调用 done 说明。'
        })
        continue
      }

      if (needApproval) {
        emit('approval', { taskId, step: toolStep, tool: call.name, args: call.args, argsText })
        const ok = await new Promise<boolean>((res) => {
          state.approval = { resolve: res }
        })
        state.approval = null
        emit('approvalDone', { taskId, stepId: toolStep.id, ok })
        if (!ok) {
          emit('step', { taskId, step: { ...toolStep, pending: false, kind: 'info', title: call.name + ' 被用户跳过' } })
          messages.push({ role: 'user', content: '[用户拒绝了工具 ' + call.name + ']。请换方案或调用 done。' })
          continue
        }
      }

      const result = await runTool(call.name, call.args || {}, cfg, state.controller!.signal)
      emit('step', {
        taskId,
        step: {
          ...toolStep,
          pending: false,
          kind: result.ok ? 'result' : 'error',
          title: call.name + (result.ok ? ' 完成' : ' 失败'),
          detail: result.text.slice(0, 8000)
        }
      })
      if (result.change) emit('change', { taskId, change: result.change })

      if (result.stop === 'done') {
        emit('done', { taskId, ok: true, summary: result.summary || '完成' })
        return
      }
      if (result.stop === 'ask') {
        emit('ask', { taskId, question: result.summary || '需要你补充信息' })
        emit('done', { taskId, ok: true, waiting: true, summary: result.summary || '' })
        return
      }
      messages.push({ role: 'user', content: '[工具 ' + call.name + ' 返回]\n' + result.text.slice(0, 6000) })
    }
    emit('done', { taskId, ok: false, error: '达到最大步数 ' + maxSteps + '，任务未完成' })
  } catch (e: any) {
    emit('done', { taskId, ok: false, error: String(e?.message || e) })
  } finally {
    if (current === state) current = null
  }
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------
export function registerAgentIpc(): void {
  ipcMain.handle(
    'agent:start',
    async (
      ev,
      args: { taskId: string; prompt: string; history?: { role: string; content: string }[]; cfg: AgentConfig; llm: LLMConfig }
    ) => {
      if (current) return { ok: false, error: '已有任务在运行，请先中断它' }
      void runTask(ev, args as any)
      return { ok: true }
    }
  )

  ipcMain.handle('agent:abort', async () => {
    if (!current) return { ok: false }
    current.aborted = true
    try {
      current.controller?.abort()
    } catch {
      /* ignore */
    }
    try {
      current.codex?.kill()
    } catch {
      /* ignore */
    }
    current.approval?.resolve(false)
    current.approval = null
    // Harness 后端：官方协议没有单轮取消，按官方做法关闭运行时（下次任务自动拉起）
    if (current.dsh) await dshService.cancel().catch(() => false)
    return { ok: true }
  })

  /** 工作区文件树（右侧「文件」面板）：只列工作区内的一层，跳过依赖与构建目录 */
  ipcMain.handle('agent:list', async (_e, args: { workspace: string; path: string }) => {
    const target = insideWorkspace(args.workspace, args.path || '.')
    if (!target || !existsSync(target)) return { ok: false, entries: [] as { name: string; dir: boolean; size: number }[] }
    try {
      const SKIP = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', 'dist', 'out', '.next', '.cache'])
      const entries = readdirSync(target)
        .filter((n) => !SKIP.has(n))
        .slice(0, 500)
        .map((n) => {
          try {
            const st = statSync(join(target, n))
            return { name: n, dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size }
          } catch {
            return null
          }
        })
        .filter(Boolean) as { name: string; dir: boolean; size: number }[]
      entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
      return { ok: true, entries }
    } catch (e: any) {
      return { ok: false, entries: [], error: String(e?.message || e) }
    }
  })

  /**
   * Harness 配置里的默认模型与已登记的模型 id（给模型选择器做候选）。
   * 只收 models 列表里的 id：DSH 0.2 的补丁层里还有 ui-theme、llm-deepseek 这类条目 id，
   * 以前按 id/name 一把抓，会把它们和显示名（DeepSeek-V4-Flash）也混进候选。
   */
  ipcMain.handle('agent:dshModels', async () => {
    const d = readDshDefaults()
    const models = new Set<string>()
    if (d.model) models.add(d.model)
    for (const id of readDshModelIds()) models.add(id)
    models.add(FALLBACK_MODEL)
    return { provider: d.provider, model: d.model, reasoningEffort: d.reasoningEffort, models: Array.from(models).slice(0, 30) }
  })

  /** 检测本机的 Codex CLI */
  ipcMain.handle('agent:probeCodex', async (_e, cfg: AgentConfig) => probeCodex(cfg))
  ipcMain.handle('agent:codexPath', async (_e, cfg: AgentConfig) => ({ path: findCodex(cfg) }))

  ipcMain.handle('agent:approve', async (_e, args: { ok: boolean }) => {
    if (!current?.approval) return { ok: false }
    const p = current.approval
    current.approval = null
    p.resolve(!!args?.ok)
    return { ok: true }
  })

  ipcMain.handle('agent:chooseWorkspace', async () => {
    const r = await dialog.showOpenDialog({
      title: '选择 Agent 的工作目录',
      properties: ['openDirectory', 'createDirectory']
    })
    return r.canceled || !r.filePaths.length ? '' : r.filePaths[0]
  })

  /** 只读的文件预览，供界面在确认前看一眼 */
  ipcMain.handle('agent:peek', async (_e, args: { workspace: string; path: string }) => {
    const target = insideWorkspace(args.workspace, args.path)
    if (!target || !existsSync(target)) return { ok: false, text: '' }
    try {
      const st = statSync(target)
      if (st.isDirectory()) return { ok: true, text: '(目录)' }
      if (st.size > MAX_READ_BYTES) return { ok: false, text: '(文件过大)' }
      return { ok: true, text: readFileSync(target, 'utf-8').slice(0, 20000) }
    } catch (e: any) {
      return { ok: false, text: String(e?.message || e) }
    }
  })

  ipcMain.handle('agent:isRunning', async () => ({ running: !!current, taskId: current?.id || '' }))
}
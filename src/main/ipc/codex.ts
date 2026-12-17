import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentConfig, AgentFileChange, AgentStep, AgentStepKind } from '../../shared/types'

// ---------------------------------------------------------------------------
// Codex CLI 适配层
//
// 把本机安装的 Codex（openai/codex，npm 包 @openai/codex）当成 Agent 的执行后端：
// 用 `codex exec --json` 跑任务，逐行读 JSONL 事件，翻译成我们自己的步骤卡片。
// 解析器写成「宽进」的：字段名在版本间有差异也能落到卡片上，实在认不出来就把原文摊开。
// ---------------------------------------------------------------------------

export interface CodexRunHandlers {
  onStep: (s: AgentStep) => void
  onChange: (c: AgentFileChange) => void
  onText: (t: string) => void
  onError: (m: string) => void
  onDone: (summary: string, ok: boolean) => void
}

export interface CodexHandle {
  kill: () => void
}

let stepSeq = 0
function sid(): string {
  stepSeq += 1
  return 'cx-' + stepSeq.toString(36) + '-' + Math.random().toString(36).slice(2, 6)
}

function mk(kind: AgentStepKind, title: string, detail?: string, extra: Partial<AgentStep> = {}): AgentStep {
  return { id: sid(), kind, title, detail, at: Date.now(), ...extra }
}

/** 在 PATH 与常见 npm 全局目录里找 codex 可执行文件 */
export function findCodex(cfg: AgentConfig): string {
  const explicit = (cfg.codexPath || '').trim()
  if (explicit && existsSync(explicit)) return explicit
  const names =
    process.platform === 'win32' ? ['codex.cmd', 'codex.exe', 'codex.ps1', 'codex'] : ['codex']
  const dirs = (process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean)
  const extra: string[] = []
  if (process.platform === 'win32') {
    const appdata = process.env.APPDATA || ''
    if (appdata) extra.push(join(appdata, 'npm'))
    const local = process.env.LOCALAPPDATA || ''
    if (local) {
      extra.push(join(local, 'Programs', 'codex'))
      try {
        const pnpm = join(local, 'pnpm')
        if (existsSync(pnpm)) extra.push(pnpm)
      } catch {
        /* ignore */
      }
    }
  }
  for (const dir of [...dirs, ...extra]) {
    for (const n of names) {
      const p = join(dir, n)
      try {
        if (existsSync(p)) return p
      } catch {
        /* ignore */
      }
    }
  }
  return ''
}

/** 运行 `codex --version`，用于设置页的「检测」按钮 */
export function probeCodex(cfg: AgentConfig): Promise<{ ok: boolean; path: string; version: string; message: string }> {
  const bin = findCodex(cfg)
  if (!bin) return Promise.resolve({ ok: false, path: '', version: '', message: '没有在 PATH 里找到 codex，请先 npm i -g @openai/codex' })
  return new Promise((resolve) => {
    let out = ''
    const child = spawn(bin, ['--version'], { shell: process.platform === 'win32', windowsHide: true })
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      resolve({ ok: false, path: bin, version: '', message: '检测超时' })
    }, 15000)
    child.stdout?.on('data', (b) => (out += String(b)))
    child.stderr?.on('data', (b) => (out += String(b)))
    child.on('error', (e) => {
      clearTimeout(timer)
      resolve({ ok: false, path: bin, version: '', message: String(e?.message || e) })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const v = out.trim().split(/\r?\n/).filter(Boolean).pop() || ''
      resolve({
        ok: code === 0,
        path: bin,
        version: v,
        message: code === 0 ? '已找到：' + bin + '  ' + v : '退出码 ' + code + '：' + out.slice(0, 200)
      })
    })
  })
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/** 从任意事件对象里挖出「一条命令」的信息 */
function commandText(o: any): string {
  const cmd = o?.command ?? o?.cmd ?? o?.argv ?? o?.item?.command ?? ''
  if (Array.isArray(cmd)) return cmd.join(' ')
  return str(cmd)
}

/**
 * 把一行 JSONL 翻译成步骤卡片。
 *
 * 实测 codex-cli 0.153 的事件形状（`codex exec --json`）：
 *   {"type":"thread.started","thread_id":"…"}
 *   {"type":"turn.started"}
 *   {"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"…"}}
 *   {"type":"item.started","item":{"id":"item_1","type":"file_change","changes":[{"path":"…","kind":"add"}],"status":"in_progress"}}
 *   {"type":"item.completed","item":{"id":"item_1","type":"file_change","changes":[…],"status":"failed"}}
 *   {"type":"turn.completed","usage":{…}}
 * 外层 item.started / item.completed 包着内层 item.type，这里统一摊平处理；
 * 认不出来的事件也会原样展示，方便以后版本变了照样能用。
 */
function translate(raw: any, h: CodexRunHandlers): void {
  const outer = str(raw?.type)
  const item = raw?.item ?? raw?.msg ?? raw
  const phase = outer.startsWith('item.') ? outer.slice(5) : ''
  const type = phase ? str(item?.type) || outer : outer
  const text = str(item?.text ?? item?.content ?? raw?.text ?? raw?.message ?? '')

  switch (type) {
    case 'thread.started':
    case 'session.created':
    case 'session_configured':
      h.onStep(mk('info', 'Codex 会话已建立', str(raw?.thread_id ?? item?.model ?? '')))
      return
    case 'turn.started':
      h.onStep(mk('think', '开始处理'))
      return
    case 'agent_message':
    case 'assistant_message':
    case 'message':
      if (text) {
        h.onText(text)
        h.onStep(mk('think', 'Codex', text.slice(0, 4000)))
      }
      return
    case 'reasoning':
      if (text) h.onStep(mk('think', '推理', text.slice(0, 3000)))
      return
    case 'command_execution':
    case 'exec_command_begin':
    case 'command_begin': {
      const cmd = commandText(item)
      if (phase === 'started' || !phase) {
        h.onStep(mk('tool', '执行命令', cmd, { tool: 'run_command', args: { command: cmd } }))
        return
      }
      const out = str(item?.aggregated_output ?? item?.stdout ?? item?.output ?? '')
      const err = str(item?.stderr ?? '')
      const code = item?.exit_code ?? item?.exitCode ?? 0
      h.onStep(
        mk(
          code === 0 ? 'result' : 'error',
          '命令结束（退出码 ' + code + '）',
          (out + (err ? '\n' + err : '')).slice(0, 8000)
        )
      )
      return
    }
    case 'file_change':
    case 'patch_apply_begin':
    case 'apply_patch_begin': {
      const changes: any[] = Array.isArray(item?.changes) ? item.changes : []
      const status = str(item?.status)
      for (const c of changes) {
        const kind = str(c?.kind)
        h.onChange({
          path: str(c?.path) || '(未命名文件)',
          action: kind === 'add' ? 'create' : kind === 'delete' ? 'delete' : 'update',
          added: 0,
          removed: 0,
          diff: str(c?.diff ?? c?.patch ?? '')
        })
      }
      const names = changes.map((c) => str(c?.path)).filter(Boolean).join('、')
      if (phase === 'started') h.onStep(mk('tool', '修改文件', names))
      else if (status === 'failed') h.onStep(mk('error', '文件改动失败', names))
      else h.onStep(mk('result', '已修改 ' + (names || '文件'), status === 'completed' ? '' : status))
      return
    }
    case 'mcp_tool_call':
      h.onStep(mk('tool', '调用 ' + str(item?.tool ?? item?.name ?? 'MCP 工具'), JSON.stringify(item?.arguments ?? {}).slice(0, 1500)))
      return
    case 'error':
      h.onError(str(item?.message ?? raw?.message ?? '未知错误'))
      h.onStep(mk('error', 'Codex 报错', str(item?.message ?? raw?.message ?? '')))
      return
    case 'turn.completed':
    case 'turn_complete':
      h.onDone('', true)
      return
    case 'turn.failed':
      h.onDone(str(item?.message ?? raw?.message ?? '任务失败'), false)
      return
    case 'token_count':
    case 'rate_limit':
      return
    default: {
      // 认不出来的事件：只要带文本就摊开，方便排查
      if (text) h.onStep(mk('info', type || 'codex', text.slice(0, 2000)))
      else if (type) h.onStep(mk('info', type, JSON.stringify(item).slice(0, 1200)))
    }
  }
}

/** 启动 `codex exec`，逐行解析 JSONL */
export function runCodex(
  cfg: AgentConfig,
  prompt: string,
  h: CodexRunHandlers
): { ok: boolean; error?: string; handle?: CodexHandle } {
  const bin = findCodex(cfg)
  if (!bin) {
    return { ok: false, error: '没有找到 codex 可执行文件。请先安装：npm i -g @openai/codex，或在设置里填绝对路径。' }
  }
  if (!cfg.workspace || !existsSync(cfg.workspace)) {
    return { ok: false, error: '工作目录不存在或未设置' }
  }

  const args: string[] = [
    'exec',
    '--json',
    '--color',
    'never',
    '--skip-git-repo-check',
    '--sandbox',
    cfg.codexSandbox || 'workspace-write'
  ]
  if (cfg.codexModel) args.push('--model', cfg.codexModel)
  if (cfg.codexArgs) args.push(...cfg.codexArgs.split(/\s+/).filter(Boolean))
  // 用 `-` 让 codex 从 stdin 读任务描述：任务里带引号/换行/管道符都不会被 shell 拆坏
  args.push('-')

  h.onStep(mk('info', '启动 Codex', bin + ' ' + args.slice(0, -1).join(' ') + ' <stdin>'))

  const child = spawn(bin, args, {
    cwd: cfg.workspace,
    shell: process.platform === 'win32',
    windowsHide: true,
    env: { ...process.env },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  try {
    child.stdin?.write(prompt)
    child.stdin?.end()
  } catch {
    /* ignore */
  }

  let buf = ''
  let stderr = ''
  let sawDone = false
  let lastText = ''

  // 包一层：记住最后一段模型输出，并保证 onDone 只触发一次
  const out: CodexRunHandlers = {
    onStep: h.onStep,
    onChange: h.onChange,
    onError: h.onError,
    onText: (t) => {
      lastText = t
      h.onText(t)
    },
    onDone: (summary, ok) => {
      if (sawDone) return
      sawDone = true
      h.onDone(summary || lastText, ok)
    }
  }

  const handleLine = (line: string): void => {
    const t = line.trim()
    if (!t) return
    if (t.startsWith('{') || t.startsWith('[')) {
      try {
        const j = JSON.parse(t)
        if (Array.isArray(j)) for (const x of j) translate(x, out)
        else translate(j, out)
        return
      } catch {
        /* 落到下面的纯文本分支 */
      }
    }
    // 非 JSON 行：Codex 有时会打日志，也可能直接把回答打出来
    if (/^(thinking|tokens used|\[)/i.test(t)) return
    out.onText(t)
    out.onStep(mk('think', 'Codex', t.slice(0, 4000)))
  }

  child.stdout?.on('data', (b) => {
    buf += String(b)
    let i = buf.indexOf('\n')
    while (i >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      handleLine(line)
      i = buf.indexOf('\n')
    }
  })
  child.stderr?.on('data', (b) => {
    stderr += String(b)
    if (stderr.length > 8000) stderr = stderr.slice(-8000)
  })
  child.on('error', (e) => {
    out.onError(String(e?.message || e))
    out.onDone('', false)
  })
  child.on('close', (code) => {
    if (buf.trim()) handleLine(buf)
    if (sawDone) return
    if (code === 0) {
      out.onDone(lastText, true)
    } else {
      const msg = stderr.trim() || 'codex 退出码 ' + code
      out.onError(msg)
      out.onStep(mk('error', 'Codex 退出', msg.slice(0, 2000)))
      out.onDone('', false)
    }
  })

  return {
    ok: true,
    handle: {
      kill: () => {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
      }
    }
  }
}
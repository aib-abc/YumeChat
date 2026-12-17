/**
 * 漫剧分镜：剧本 / 小说片段 / 一句话想法 → 分镜表 + 可直接粘贴进视频模型的提示词。
 *
 * 「怎么拆镜头、怎么写表演、各模型的语法」全部来自用户选择的 skill（SKILL.md + references），
 * 本模块只负责：把任务参数和 skill 拼成提示词、选引擎跑、把结果解析成结构化的镜头 / 提示词。
 *
 * 两个引擎：
 *  - dsh：内置 DeepSeek Harness 智能体。会话按项目复用（session/resume），「再改改」能接着上一版改；
 *         角色参考图作为图片块发过去；skill 同时也同步在运行时的 skills 目录里。
 *  - llm：直连「设置 → AI 接口」里的 OpenAI 兼容模型，流式输出；多轮修改靠把上一版放进对话历史。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { safeJson, userDir } from './util'
import { netFetch } from './net-dns'
import { composeSkillPrompt, getSkill } from './skills'
import { dshService } from './dsh/service'
import { openaiEndpoint } from '../shared/audio'
import { storyboardHtml, storyboardMarkdown, summarizeStory, type StoryExportKind, type StorySummary } from '../shared/storyboardFormat'
import type { AgentConfig, LLMConfig, StoryboardConfig, StoryboardProject, StoryPrompt, StoryShot } from '../shared/types'

export const STORY_MODELS: { id: string; label: string; hint: string }[] = [
  { id: 'seedance-2.0', label: 'Seedance 2.0', hint: '单条 ≤15 秒；分镜用「镜头1 / 镜头2」，不写精确秒数；台词用 {}' },
  { id: 'seedance-2.5', label: 'Seedance 2.5', hint: '单条 ≤30 秒；整数秒时间轴「0-4秒：」；台词「角色台词（情绪）：内容」' },
  { id: 'wan-3.0', label: '万相 Wan 3.0', hint: '单条 ≤30 秒；「分镜1（00:00-00:03）」每段 2–5 秒；末尾写负向清单' },
  { id: 'generic', label: '通用 / 其他模型', hint: '不针对特定模型：给出清晰的镜头表和中性的提示词' }
]

const GEN_MODES: Record<string, string> = {
  auto: '按 skill 的默认规则判断（有角色参考图就用多模态参考）',
  multimodal: '多模态参考（角色图 / 场景图作为素材）',
  firstframe: '首帧 / 首尾帧',
  text: '纯文生（没有任何参考素材）'
}

const LANGS: Record<string, string> = { zh: '中文', ja: '日语', en: '英语', none: '无台词（纯表演 / 动作）' }

export function storyRoot(): string {
  return userDir('storyboard')
}

function fileOf(id: string): string {
  return join(storyRoot(), id + '.json')
}

function safeId(id: string): boolean {
  return /^[A-Za-z0-9_-]{4,64}$/.test(String(id || ''))
}

export function listStories(): StoryboardProject[] {
  const out: StoryboardProject[] = []
  let names: string[] = []
  try {
    names = readdirSync(storyRoot())
  } catch {
    names = []
  }
  for (const n of names) {
    if (!n.endsWith('.json')) continue
    const p = loadStory(n.slice(0, -5))
    if (p) out.push(p)
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt)
}

function readProject(text: string): StoryboardProject {
  const p = JSON.parse(text.replace(/^\uFEFF/, '')) as StoryboardProject
  // 上次跑到一半软件被关掉，重新打开时恢复可编辑状态。
  if (p.status === 'running' && !RUNNING.has(p.id)) p.status = p.output ? 'ready' : 'draft'
  return p
}

const summaries = new Map<string, { mtimeMs: number; size: number; summary: StorySummary }>()

/** Refresh in small batches so opening the project directory cannot read every large reference image at once. */
export async function listStorySummaries(): Promise<StorySummary[]> {
  const root = storyRoot()
  const names = (await readdir(root).catch(() => [] as string[])).filter(n => n.endsWith('.json') && safeId(n.slice(0, -5)))
  const files = new Set(names.map(n => join(root, n)))
  for (const file of summaries.keys()) if (!files.has(file)) summaries.delete(file)
  const out: StorySummary[] = []
  for (let offset = 0; offset < names.length; offset += 4) {
    await Promise.all(names.slice(offset, offset + 4).map(async name => {
      const file = join(root, name)
      try {
        const { mtimeMs, size } = await stat(file)
        const cached = summaries.get(file)
        if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
          out.push(cached.summary)
          return
        }
        const summary = summarizeStory(readProject(await readFile(file, 'utf-8')))
        summaries.set(file, { mtimeMs, size, summary })
        out.push(summary)
      } catch {
        // A missing or malformed project must not hide the rest of the list.
        summaries.delete(file)
      }
    }))
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
}

export function loadStory(id: string): StoryboardProject | null {
  if (!safeId(id)) return null
  try {
    return readProject(readFileSync(fileOf(id), 'utf-8'))
  } catch {
    return null
  }
}

export function saveStory(p: StoryboardProject): StoryboardProject {
  if (!safeId(p.id)) throw new Error('非法的项目 id')
  p.updatedAt = Date.now()
  const file = fileOf(p.id)
  writeFileSync(file, JSON.stringify(p, null, 2), 'utf-8')
  summaries.delete(file)
  return p
}

export function newStory(cfg: StoryboardConfig, init: Partial<StoryboardProject> = {}): StoryboardProject {
  const now = Date.now()
  const p: StoryboardProject = {
    title: '未命名分镜',
    script: '',
    skillIds: cfg.skillIds.filter((s) => !!getSkill(s)),
    targetModel: cfg.targetModel,
    genMode: cfg.genMode,
    style: '',
    ratio: cfg.ratio,
    clipSeconds: 0,
    dialogueLang: cfg.dialogueLang,
    characters: [],
    notes: '',
    engine: cfg.engine,
    output: '',
    shots: [],
    shotColumns: [],
    prompts: [],
    revisions: [],
    status: 'draft',
    ...init,
    id: 'sb-' + randomUUID().replace(/-/g, '').slice(0, 12),
    createdAt: now,
    updatedAt: now
  }
  return saveStory(p)
}

export function deleteStory(id: string): boolean {
  if (!safeId(id)) return false
  try {
    const file = fileOf(id)
    rmSync(file, { force: true })
    summaries.delete(file)
    rmSync(join(storyRoot(), id), { recursive: true, force: true })
    return true
  } catch {
    return false
  }
}

// ------------------------------------------------------------------ 提示词
function modelLabel(id: string): string {
  return (STORY_MODELS.find((m) => m.id === id) || STORY_MODELS[0]).label
}

export function buildStoryPrompt(p: StoryboardProject, budget: number): { text: string; skillNote: string } {
  const F = String.fromCharCode(96, 96, 96)
  const skills = p.skillIds.map((id) => composeSkillPrompt(id, Math.max(8000, Math.floor(budget / Math.max(1, p.skillIds.length))))).filter(Boolean)
  const skillNote = skills.length
    ? skills.map((s, i) => p.skillIds[i] + '（' + s!.included.length + ' 个文件，' + s!.chars + ' 字' + (s!.truncated.length ? '，截断 ' + s!.truncated.length + ' 个' : '') + '）').join('；')
    : '未选择 skill'
  const chars = p.characters.filter((c) => c.name.trim())
  let imgNo = 0
  const charLines = chars.map((c) => {
    const img = c.image && p.engine === 'dsh' ? '｜参考图：图片' + ++imgNo + '（已随消息附上）' : c.image ? '｜用户有参考图（请在素材清单里为它编号）' : ''
    return '- ' + c.name.trim() + '：' + (c.look.trim() || '（外貌未指定）') + (c.voice.trim() ? '｜声线：' + c.voice.trim() : '') + img
  })
  const lines: string[] = [
    '你是一位 AI 2D 漫剧（动漫短剧）的分镜导演兼视频提示词工程师。',
    skills.length
      ? '下面是用户为本次任务选择的 skill。拆节拍、排镜头、写表演、套用目标模型语法，全部严格按 skill 的流程与规则执行；skill 的「输出格式」就是你的输出格式。'
      : '用户没有选择 skill：请按专业分镜流程（拆节拍 → 镜头表 → 每条生成一份提示词）完成。',
    ''
  ]
  for (const s of skills) lines.push('<skill>', s!.text, '</skill>', '')
  lines.push(
    '## 本次任务参数（用户已确认，不要再追问）',
    '- 目标视频模型：' + modelLabel(p.targetModel),
    '- 生成方式：' + (GEN_MODES[p.genMode] || GEN_MODES.auto),
    '- 画风 / 题材：' + (p.style.trim() || '从剧本判断'),
    '- 画幅：' + (p.ratio || '16:9'),
    '- 单条时长：' + (p.clipSeconds > 0 ? '约 ' + p.clipSeconds + ' 秒' : '按 skill 与目标模型的默认值'),
    '- 台词语言：' + (LANGS[p.dialogueLang] || p.dialogueLang || '中文')
  )
  if (charLines.length) lines.push('- 角色设定：', ...charLines.map((l) => '  ' + l))
  if (p.notes.trim()) lines.push('- 额外要求：' + p.notes.trim())
  lines.push(
    '',
    '## 剧本 / 镜头想法',
    F + 'text',
    p.script.trim() || '（空）',
    F,
    '',
    '## 输出要求（软件会解析你的回复，请务必遵守）',
    '- 直接在回复里输出完整的 Markdown，不要调用文件工具写文件，不要向用户提问；缺的信息按 skill 的默认值假设，并在开头「假设」里列出。',
    '- 镜头表用标准 Markdown 表格输出，第一列表头写「镜号」。',
    '- 每一条可直接粘贴的提示词：先写一行四级标题「#### 第 N 条（……）」，下一行写「参数：……」，再用一个独立的代码块放提示词正文。',
    '- 代码块里只放提示词本身，不要放解释。'
  )
  return { text: lines.join('\n'), skillNote }
}

function revisionPrompt(instruction: string): string {
  return [
    '请根据下面的修改意见，更新上一版分镜。',
    '修改意见：' + instruction.trim(),
    '',
    '要求：输出**完整的新版本**（假设 / 素材清单 / 节拍 / 镜头表 / 全部提示词 / 抽卡建议），不要只输出改动部分；',
    '格式与上一版相同（镜头表第一列「镜号」；每条提示词「#### 第 N 条」+「参数：」+ 代码块）。'
  ].join('\n')
}

// ------------------------------------------------------------------ 解析
function splitRow(line: string): string[] {
  let t = line.trim()
  if (t.startsWith('|')) t = t.slice(1)
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1)
  const out: string[] = []
  let cur = ''
  for (let i = 0; i < t.length; i++) {
    const c = t[i]
    if (c === '\\' && t[i + 1] === '|') {
      cur += '|'
      i++
    } else if (c === '`' && t.indexOf('`', i + 1) !== -1) {
      const end = t.indexOf('`', i + 1)
      cur += t.slice(i, end + 1).replace(/\\\|/g, '|')
      i = end
    } else if (c === '|') {
      out.push(cur.trim())
      cur = ''
    } else cur += c
  }
  out.push(cur.trim())
  return out
}

// 有些模型把整份回复包在 markdown 围栏里，保留内部的提示词代码块。
function storyLines(md: string): string[] {
  const lines = String(md || '').trim().split(/\r?\n/)
  const fence = /^(`{3,}|~{3,})\s*(?:md|markdown)\s*$/i.exec(lines[0])
  if (fence && lines[lines.length - 1] === fence[1]) return lines.slice(1, -1)
  return lines
}

function columnLabel(value: string): string {
  return value.replace(/^(\*\*|__|`)(.+)\1$/, '$2').trim()
}

/**
 * 从 Markdown 里找镜头表，可能有多张（按条分开），合并。
 * 认两种：表头第一列是「镜号 / 镜头 / 节拍 / 招式 / Shot」；或者表格在「镜头表 / 招式表 / 分镜表」小节下面。
 * 文戏 skill 用「镜头表（镜号…）」，打戏 skill 用「招式表（节拍…）」，素材清单 / 参数表不算。
 */
const SHOT_COL = /^(镜号|镜头|镜次|镜序|分镜|镜$|shot\b|no\b|#)/i
const BEAT_COL = /^(节拍|招式|段落|分段|beat\b)/i
const SHOT_SECTION = /镜头表|招式表|分镜表|分镜|shot\s*list|storyboard/i
const NOT_SHOT = /^(参数|素材|图片|音频|视频|项目|字段)/

export function parseShots(md: string): { columns: string[]; shots: StoryShot[] } {
  const lines = storyLines(md)
  const board = { columns: [] as string[], shots: [] as StoryShot[] }
  const beats = { columns: [] as string[], shots: [] as StoryShot[] }
  let fence = ''
  let heading = ''
  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i].trim()
    if (fence) {
      if (line.startsWith(fence) && !line.slice(fence.length).replaceAll(fence[0], '')) fence = ''
      continue
    }
    const open = /^(`{3,}|~{3,})/.exec(line)
    if (open) {
      fence = open[1]
      continue
    }
    const hm = /^#{1,6}\s+(.*)$/.exec(line)
    if (hm) {
      heading = hm[1]
      continue
    }
    const sep = lines[i + 1]
    if (!line.includes('|') || !sep.includes('|') || !/^\s*\|?\s*:?-/.test(sep)) continue
    const dividers = splitRow(sep)
    const cols = splitRow(line).map(columnLabel)
    if (cols.length < 2 || dividers.length !== cols.length || !dividers.every(x => /^:?-+:?$/.test(x))) continue
    const first = cols[0]
    if (NOT_SHOT.test(first)) continue
    const isBeat = BEAT_COL.test(first)
    if (!isBeat && !SHOT_COL.test(first) && !SHOT_SECTION.test(heading)) continue
    const { columns, shots } = isBeat ? beats : board
    // 重复 / 空列也要保留，不能让后一个单元格覆盖前一个。
    const used = new Set<string>()
    for (let k = 0; k < cols.length; k++) {
      const label = cols[k] || '列 ' + (k + 1)
      let name = label
      for (let n = 2; used.has(name); n++) name = label + ' (' + n + ')'
      used.add(name)
      cols[k] = name
    }
    // 多张表（每条一张）列名一般一致；不一致时取并集，保证每个镜头的每一列都能显示
    for (const c of cols) if (!columns.includes(c)) columns.push(c)
    let j = i + 2
    while (j < lines.length && lines[j].includes('|') && !/^\s*(?:#|~{3}|`{3})/.test(lines[j])) {
      if (j + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[j + 1]) && lines[j + 1].includes('|')) break
      const cells = splitRow(lines[j])
      if (cells.length < 2) break
      const rec: Record<string, string> = Object.create(null)
      cols.forEach((c, k) => (rec[c] = (cells[k] || '').replace(/<br\s*\/?>/gi, '\n')))
      if (cells.some((x) => x.trim())) shots.push({ no: columnLabel(cells[0]) || String(shots.length + 1), cells: rec })
      j++
    }
    i = j - 1
  }
  // 招式表与镜头表常同时出现，不能把同一场戏计两次。没有镜头表时仍可按节拍阅读。
  return board.shots.length ? board : beats
}

/** 提示词：「#### 第 N 条」标题 +「参数：」行 + 代码块；没有标题时退回「提示词」小节里的所有代码块 */
export function parsePrompts(md: string): StoryPrompt[] {
  const lines = storyLines(md)
  const out: StoryPrompt[] = []
  const fallback: StoryPrompt[] = []
  let heading = ''
  let params = ''
  let promptLevel = 0
  const numbered = /第\s*[\d一二三四五六七八九十百〇零两]+\s*[条段]|^\d+[.、]|prompt\s*#?\d+/i
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim()
    const h = /^(#{1,6})\s+(.*)$/.exec(l)
    if (h) {
      const level = h[1].length
      const text = columnLabel(h[2])
      if (level <= promptLevel) promptLevel = 0
      if (!promptLevel && /提示词|prompt/i.test(text)) promptLevel = level
      heading = (promptLevel && level > promptLevel) || numbered.test(text) ? text : ''
      params = ''
      continue
    }
    const pm = /^(?:[-*]\s+)?(?:\*\*)?参数(?:\*\*)?\s*[:：](?:\*\*)?\s*(.*)$/.exec(l)
    if (pm) {
      params = pm[1].trim()
      continue
    }
    const open = /^(`{3,}|~{3,})(.*)$/.exec(l)
    if (open) {
      const lang = open[2].trim().toLowerCase()
      const body: string[] = []
      i++
      const close = new RegExp('^' + open[1][0] + '{' + open[1].length + ',}$')
      while (i < lines.length && !close.test(lines[i].trim())) {
        body.push(lines[i])
        i++
      }
      const text = body.join('\n').trim()
      if (!text || lang === 'markdown' || lang === 'md' || lang === 'json') continue
      if (promptLevel || numbered.test(heading)) {
        out.push({ title: heading || '提示词 ' + (out.length + 1), params, text })
      } else if (text.length > 20) {
        fallback.push({ title: '提示词 ' + (fallback.length + 1), params, text })
      }
      heading = ''
      params = ''
    }
  }
  return out.length ? out : fallback
}

function titleFrom(p: StoryboardProject, md: string): string {
  if (p.title && p.title !== '未命名分镜') return p.title
  const h = /^#{1,3}\s+(.+)$/m.exec(md)
  const fromScript = p.script.trim().split(/\r?\n/)[0].replace(/[#*>`]/g, '').trim().slice(0, 24)
  const t = h && !/假设|素材|节拍|镜头表|提示词/.test(h[1]) ? h[1].trim().slice(0, 30) : fromScript
  return t || '未命名分镜'
}

// ------------------------------------------------------------------ 执行
const RUNNING = new Map<string, AbortController>()

export interface StoryRunDeps {
  agent: AgentConfig
  llm: LLMConfig
  cfg: StoryboardConfig
}

export type StoryEmit = (e: { id: string; kind: 'log' | 'delta' | 'tool' | 'status' | 'done' | 'error'; text: string }) => void

/** 直连 OpenAI 兼容接口（流式）；修改时把上一版放进历史，等价于多轮对话 */
async function runLlm(
  p: StoryboardProject,
  prompt: string,
  instruction: string,
  deps: StoryRunDeps,
  emit: StoryEmit,
  ctl: AbortController
): Promise<string> {
  const c = deps.llm
  if (!c.baseUrl || !c.model) throw new Error('「设置 → AI 接口」还没配置地址和模型')
  const messages: { role: string; content: string }[] = [{ role: 'user', content: prompt }]
  if (instruction && p.output) {
    messages.push({ role: 'assistant', content: p.output })
    messages.push({ role: 'user', content: revisionPrompt(instruction) })
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'text/event-stream' }
  if (c.apiKey) headers.Authorization = 'Bearer ' + c.apiKey
  const extraH = safeJson<Record<string, string>>(c.extraHeaders || '{}', {})
  for (const [k, v] of Object.entries(extraH)) if (typeof v === 'string') headers[k] = v
  const body: Record<string, unknown> = {
    model: c.model,
    messages,
    stream: true,
    temperature: Math.min(1, c.temperature ?? 0.8),
    max_tokens: Math.max(c.maxTokens || 0, deps.cfg.llmMaxTokens || 16000)
  }
  const extraB = safeJson<Record<string, unknown>>(c.extraBody || '{}', {})
  for (const [k, v] of Object.entries(extraB)) body[k] = v
  emit({ id: p.id, kind: 'status', text: '直连模型 ' + c.model + '，流式生成中…' })
  const res = await netFetch(openaiEndpoint(c.baseUrl, '/chat/completions'), {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: ctl.signal
  })
  if (!res.ok) {
    const t = await res.text().catch(() => '')
    throw new Error('HTTP ' + res.status + ' ' + res.statusText + (t ? '：' + t.slice(0, 400) : ''))
  }
  if (!res.body) throw new Error('响应没有可读流')
  const reader = res.body.getReader()
  const dec = new TextDecoder('utf-8')
  let buf = ''
  let out = ''
  let lastEmit = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') continue
      try {
        const j = JSON.parse(data)
        const d = j?.choices?.[0]?.delta?.content
        if (typeof d === 'string' && d) {
          out += d
          // 节流：每 120ms 把累计内容推一次给界面
          if (Date.now() - lastEmit > 120) {
            lastEmit = Date.now()
            emit({ id: p.id, kind: 'delta', text: out })
          }
        }
      } catch {
        /* 半行 / 心跳，忽略 */
      }
    }
  }
  emit({ id: p.id, kind: 'delta', text: out })
  return out
}

async function runDsh(
  p: StoryboardProject,
  prompt: string,
  instruction: string,
  deps: StoryRunDeps,
  emit: StoryEmit
): Promise<string> {
  const dir = join(storyRoot(), p.id)
  mkdirSync(dir, { recursive: true })
  const images = p.characters
    .map((c) => /^data:(image\/(png|jpeg|webp|gif));base64,(.+)$/.exec(c.image || ''))
    .filter(Boolean)
    .map((m) => ({ mimeType: m![1] as 'image/png', data: m![3] }))
  const key = 'story-' + p.id
  // 首次生成用新会话（参数可能全改了）；「再改改」沿用同一个会话，运行时会 resume 上下文
  const agent = { ...deps.agent, dshSessionMap: { ...(deps.agent.dshSessionMap || {}) } }
  if (!instruction) delete agent.dshSessionMap[key]
  // 运行时事件是全局广播的（教学可能同时在跑）：只转发本项目会话的，以及不属于任何任务的状态消息
  const off = dshService.onEvent((ev) => {
    if (ev.key && ev.key !== key) return
    if (ev.kind === 'delta') emit({ id: p.id, kind: 'log', text: '回复：' + String(ev.text || '').replace(/\s+/g, ' ').slice(0, 160) })
    else if (ev.kind === 'tool') emit({ id: p.id, kind: 'tool', text: ev.text || ev.tool || '' })
    else if (ev.text) emit({ id: p.id, kind: 'log', text: ev.text })
  })
  try {
    // 只有会话在当前运行时里确实还活着，才只发「修改意见」；否则（运行时重启过、老版本又不支持
    // session/resume）把上一版整份带上，保证不管哪种运行时都不会丢上下文
    const usePrev = !!instruction && dshService.isSessionLive(agent.dshSessionMap[key])
    const text = usePrev
      ? revisionPrompt(instruction)
      : instruction && p.output
        ? prompt + '\n\n---\n上一版分镜如下：\n\n' + p.output + '\n\n---\n' + revisionPrompt(instruction)
        : prompt
    const r = await dshService.run(agent, text, key, { cwd: dir, cwdOptional: true, images: usePrev ? [] : images })
    if (r.sessionId) STORY_SESSIONS.set(key, r.sessionId)
    if (r.cancelled) throw new Error('已取消')
    if (!r.ok) throw new Error(r.error || '智能体执行失败')
    // 最后一条消息里有表格 / 代码块就用它；否则（模型分几条消息输出）用全部拼接
    const fin = r.finalText || ''
    return /\|.*\|/.test(fin) || fin.includes('```') ? fin : r.text
  } finally {
    off()
  }
}

/** 记住每个分镜项目的 DSH 会话 id（由 IPC 层写回设置） */
export const STORY_SESSIONS = new Map<string, string>()

export async function runStory(
  id: string,
  instruction: string,
  deps: StoryRunDeps,
  emit: StoryEmit
): Promise<StoryboardProject> {
  const p = loadStory(id)
  if (!p) throw new Error('项目不存在')
  if (RUNNING.has(id)) throw new Error('这个分镜正在生成中')
  if (!p.script.trim() && !instruction) throw new Error('先写剧本或镜头想法')
  const missing = p.skillIds.filter((s) => !getSkill(s))
  if (missing.length) emit({ id, kind: 'log', text: '这些 skill 已被卸载，跳过：' + missing.join('、') })
  p.skillIds = p.skillIds.filter((s) => !!getSkill(s))
  const { text: prompt, skillNote } = buildStoryPrompt(p, deps.cfg.skillBudget || 70000)
  p.lastPrompt = prompt
  p.status = 'running'
  p.error = undefined
  saveStory(p)
  emit({ id, kind: 'status', text: (instruction ? '按修改意见重写：' + instruction.slice(0, 60) : '开始生成') + '｜skill：' + skillNote })
  const ctl = new AbortController()
  RUNNING.set(id, ctl)
  try {
    const out =
      p.engine === 'llm' ? await runLlm(p, prompt, instruction, deps, emit, ctl) : await runDsh(p, prompt, instruction, deps, emit)
    if (!out.trim()) throw new Error('模型没有返回内容')
    const cur = loadStory(id) || p
    cur.output = out
    const { columns, shots } = parseShots(out)
    cur.shots = shots
    cur.shotColumns = columns
    cur.prompts = parsePrompts(out)
    cur.revisions = [...(cur.revisions || []), { at: Date.now(), instruction: instruction || '首次生成', output: out }].slice(-20)
    cur.title = titleFrom(cur, out)
    cur.status = 'ready'
    cur.error = undefined
    cur.lastPrompt = prompt
    saveStory(cur)
    emit({ id, kind: 'done', text: '完成：' + shots.length + ' 个镜头、' + cur.prompts.length + ' 条提示词' })
    return cur
  } catch (e: any) {
    const cur = loadStory(id) || p
    cur.status = cur.output ? 'ready' : 'error'
    cur.error = ctl.signal.aborted ? '已取消' : String(e?.message || e)
    saveStory(cur)
    emit({ id, kind: 'error', text: cur.error })
    return cur
  } finally {
    RUNNING.delete(id)
  }
}

export async function cancelStory(id: string): Promise<boolean> {
  const ctl = RUNNING.get(id)
  if (!ctl) return false
  ctl.abort()
  const p = loadStory(id)
  if (p && p.engine === 'dsh') await dshService.cancel()
  return true
}

export function isStoryRunning(id: string): boolean {
  return RUNNING.has(id)
}

/** 回到某个历史版本 */
export function restoreRevision(id: string, index: number): StoryboardProject | null {
  const p = loadStory(id)
  if (!p || !p.revisions[index]) return null
  const out = p.revisions[index].output
  p.output = out
  const { columns, shots } = parseShots(out)
  p.shots = shots
  p.shotColumns = columns
  p.prompts = parsePrompts(out)
  return saveStory(p)
}

// ------------------------------------------------------------------ 导出
function csvCell(s: string): string {
  const t = String(s ?? '')
  return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t
}

export function exportStory(p: StoryboardProject, kind: StoryExportKind): string {
  if (kind === 'board') return storyboardMarkdown(p)
  if (kind === 'html') return storyboardHtml(p)
  if (kind === 'json') return JSON.stringify({ ...p, characters: p.characters.map((c) => ({ ...c, image: c.image ? '(参考图已省略)' : '' })) }, null, 2)
  if (kind === 'csv') {
    const cols = p.shotColumns.length ? p.shotColumns : ['镜号']
    const rows = [cols.map(csvCell).join(',')]
    for (const s of p.shots) rows.push(cols.map((c) => csvCell(s.cells[c] || '')).join(','))
    // Excel 打开 UTF-8 CSV 需要 BOM，否则中文乱码
    return '﻿' + rows.join('\r\n')
  }
  if (kind === 'prompts') {
    return p.prompts.map((x, i) => '### ' + (x.title || '第 ' + (i + 1) + ' 条') + (x.params ? '\n参数：' + x.params : '') + '\n\n' + x.text).join('\n\n---\n\n')
  }
  return '# ' + p.title + '\n\n' + p.output
}

export function storyExists(id: string): boolean {
  return safeId(id) && existsSync(fileOf(id))
}

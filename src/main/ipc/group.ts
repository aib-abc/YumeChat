import { ipcMain } from 'electron'
import type { GroupReplyResult, GroupTurn, LLMConfig } from '../../shared/types'
import { groupInvite, groupKick, groupMembers } from '../store'
import { safeJson } from '../util'
import { openaiEndpoint } from '../../shared/audio'

/**
 * 群聊（多角色同场）
 *
 * 设计取舍：
 *  - 成员读写放在主进程（store 的会话 JSON 是唯一真相），渲染层只做展示；
 *  - 「谁说话」的调度也在主进程完成：模型失败时在这里降级成轮询，渲染层
 *    拿到的永远是 1~3 条可用发言，不会因为一次网络抖动把群聊卡死。
 */

export interface GroupMemberBrief {
  id: string
  name: string
  /** 人设摘要（太长会淹没提示词，调用方截断） */
  persona: string
  scenario?: string
}

export interface GroupReplyPayload {
  requestId: string
  config: LLMConfig
  /** 用户这条输入 */
  user: string
  /** 在场角色，第 0 个是主持 */
  members: GroupMemberBrief[]
  /** 最近若干条消息（按时间正序），speaker 是角色 id，用户消息为 'user' */
  history: { speaker: string; text: string }[]
}

const controllers = new Map<string, AbortController>()

/** 模型不可用时的兜底台词：轮流说，不重复同一句 */
const FALLBACK_LINES = [
  '*看了看大家* 那我先说：刚才那句我没太听清，你再说一遍好吗？',
  '嗯，我在听。你继续说吧。',
  '*点了点头* 这个我有点想法，等我理一理再补上。'
]

function clampBrief(s: unknown, max = 160): string {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max) + '…' : t
}

function buildHeaders(cfg: LLMConfig): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cfg.apiKey) h['Authorization'] = 'Bearer ' + cfg.apiKey
  const extra = safeJson<Record<string, string>>(cfg.extraHeaders || '{}', {})
  for (const [k, v] of Object.entries(extra)) if (typeof v === 'string') h[k] = v
  return h
}

export function buildSystem(members: GroupMemberBrief[]): string {
  const lines = members.map((m, i) => {
    const role = i === 0 ? '（主持，负责串场）' : ''
    const sc = m.scenario ? ' 场景：' + clampBrief(m.scenario, 80) : ''
    return '- id=' + m.id + ' 名字=' + m.name + role + ' 设定：' + clampBrief(m.persona)
  })
  return [
    '你在导演一场多角色群聊。用户同时面对下面这些角色，请决定这一段由谁来发言、说什么。',
    '',
    '在场角色：',
    lines.join('\n'),
    '',
    '输出要求（务必遵守）：',
    '1. 只输出一个 JSON 对象，不要解释、不要代码块围栏、不要多余文字。',
    '2. 格式：{"turns":[{"speaker":"<角色id>","text":"台词"}]}',
    '3. turns 输出 1 到 3 条，按发言先后排列；speaker 必须取自上面的 id。',
    '4. 每条台词 1~2 句，口语化，符合该角色人设；神态动作用 *星号* 包裹。',
    '5. 不要 emoji，不要替用户决定行动，不要复述这些规则。',
    '6. 像真的群聊：角色之间可以接话、吐槽、补充，不要每个人都对用户重复同一句。',
    '7. 用户点名了谁，就优先让谁回答。'
  ].join('\n')
}

function buildUserMessage(user: string, history: { speaker: string; text: string }[], names: Map<string, string>): string {
  const tail = (history || []).slice(-14)
  const body = tail
    .map((h) => (h.speaker === 'user' ? '用户' : names.get(h.speaker) || h.speaker) + '：' + clampBrief(h.text, 220))
    .join('\n')
  return (
    '最近的对话：\n' +
    (body || '（还没有历史消息）') +
    '\n\n用户刚刚说：' +
    clampBrief(user, 400) +
    '\n\n现在请输出 JSON，决定谁发言、说什么。'
  )
}

/** 从模型回复里抠出 turns：容忍代码块围栏、前后废话、字段名差异 */
export function parseGroupTurns(text: string, members: GroupMemberBrief[]): GroupTurn[] {
  const raw = String(text || '')
  const byId = new Map(members.map((m) => [m.id, m.id]))
  const byName = new Map(members.map((m) => [m.name.trim().toLowerCase(), m.id]))
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return []
  let obj: any = null
  try {
    obj = JSON.parse(raw.slice(start, end + 1))
  } catch {
    return []
  }
  const list = Array.isArray(obj?.turns) ? obj.turns : Array.isArray(obj?.replies) ? obj.replies : Array.isArray(obj) ? obj : []
  const out: GroupTurn[] = []
  for (const it of list) {
    const sp = String(it?.speaker ?? it?.role ?? it?.name ?? '').trim()
    const tx = String(it?.text ?? it?.content ?? it?.line ?? '').trim()
    if (!tx) continue
    const id = byId.get(sp) || byName.get(sp.toLowerCase()) || ''
    if (!id) continue
    out.push({ speaker: id, text: tx })
    if (out.length >= 3) break
  }
  return out
}

/** 模型失败时的轮询降级：每个角色各回一句（最多 3 条） */
export function fallbackTurns(members: GroupMemberBrief[]): GroupTurn[] {
  const n = Math.min(members.length, FALLBACK_LINES.length)
  const out: GroupTurn[] = []
  for (let i = 0; i < n; i++) out.push({ speaker: members[i].id, text: FALLBACK_LINES[i] })
  return out
}

async function askModel(payload: GroupReplyPayload, signal: AbortSignal): Promise<GroupTurn[]> {
  const cfg = payload.config
  const names = new Map(payload.members.map((m) => [m.id, m.name]))
  const body: Record<string, unknown> = {
    model: cfg.model,
    stream: false,
    temperature: Math.min(1, Number(cfg.temperature) || 0.9),
    top_p: cfg.topP,
    messages: [
      { role: 'system', content: buildSystem(payload.members) },
      { role: 'user', content: buildUserMessage(payload.user, payload.history, names) }
    ]
  }
  if (cfg.maxTokens > 0) body.max_tokens = cfg.maxTokens
  const extra = safeJson<Record<string, unknown>>(cfg.extraBody || '{}', {})
  for (const [k, v] of Object.entries(extra)) body[k] = v

  const res = await fetch(openaiEndpoint(cfg.baseUrl, '/chat/completions'), {
    method: 'POST',
    headers: buildHeaders(cfg),
    body: JSON.stringify(body),
    signal
  })
  if (!res.ok) {
    const txt = await res.text().catch(() => '')
    throw new Error('HTTP ' + res.status + ' ' + res.statusText + (txt ? ' :: ' + txt.slice(0, 200) : ''))
  }
  const j = (await res.json()) as any
  const content = j?.choices?.[0]?.message?.content ?? ''
  return parseGroupTurns(content, payload.members)
}

/**
 * 群聊调度的全部逻辑（不含 IPC 的并发/取消簿记）。
 * 单独抽出来是为了能自检：`electron . --selftest-group` 会直接调它，
 * 走一遍「模型失败 → 轮询降级」的真实路径。
 */
export async function dispatchGroupReply(
  payload: GroupReplyPayload,
  signal: AbortSignal
): Promise<GroupReplyResult> {
  const members = Array.isArray(payload?.members) ? payload.members.filter((m) => m && m.id) : []
  if (members.length < 2) return { ok: false, turns: [], source: 'fallback', error: '群聊成员不足' }
  try {
    const turns = await askModel({ ...payload, members }, signal)
    if (turns.length) return { ok: true, turns, source: 'model' }
    // 模型答了但格式没对上：不报错，直接轮询，界面照常说话
    return { ok: true, turns: fallbackTurns(members), source: 'fallback', error: '模型没有给出可解析的 JSON' }
  } catch (e: any) {
    if (e?.name === 'AbortError') return { ok: false, turns: [], source: 'fallback', error: '已取消' }
    return { ok: true, turns: fallbackTurns(members), source: 'fallback', error: String(e?.message || e) }
  }
}

export function registerGroupIpc(): void {
  ipcMain.handle('group:members', (_e, sessionId: string) => groupMembers(sessionId))

  ipcMain.handle('group:invite', (_e, args: { sessionId: string; characterId: string; hostId?: string }) => {
    const members = groupInvite(args?.sessionId, args?.characterId, args?.hostId)
    if (!members) return { ok: false, error: '会话不存在或角色 id 非法', members: [] as string[] }
    return { ok: true, members }
  })

  ipcMain.handle('group:kick', (_e, args: { sessionId: string; characterId: string }) => {
    const members = groupKick(args?.sessionId, args?.characterId)
    if (!members) return { ok: false, error: '会话不存在', members: [] as string[] }
    return { ok: true, members }
  })

  ipcMain.on('group:abort', (_e, requestId: string) => {
    const c = controllers.get(requestId)
    if (c) {
      c.abort()
      controllers.delete(requestId)
    }
  })

  ipcMain.handle('group:reply', async (_e, payload: GroupReplyPayload): Promise<GroupReplyResult> => {
    const members = Array.isArray(payload?.members) ? payload.members.filter((m) => m && m.id) : []
    if (!payload?.requestId || members.length < 2) {
      return { ok: false, turns: [], source: 'fallback', error: '群聊成员不足' }
    }
    if (controllers.has(payload.requestId)) {
      return { ok: false, turns: [], source: 'fallback', error: 'duplicate requestId' }
    }
    const ctl = new AbortController()
    controllers.set(payload.requestId, ctl)
    const totalMs = Math.max(60000, (payload.config?.maxTokens || 1024) * 220)
    const deadline = setTimeout(() => ctl.abort(), totalMs)
    try {
      return await dispatchGroupReply({ ...payload, members }, ctl.signal)
    } finally {
      clearTimeout(deadline)
      if (controllers.get(payload.requestId) === ctl) controllers.delete(payload.requestId)
    }
  })
}

import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { AppSettings, CharacterCard, ChatSession } from '../shared/types'
import {
  DEFAULT_AGENT,
  DEFAULT_BG,
  DEFAULT_CHARACTER,
  DEFAULT_MANIM,
  DEFAULT_STORYBOARD,
  DEFAULT_SETTINGS,
  SCHEMA_VERSION
} from '../shared/defaults'
import { isSafeId } from './util'

let root = ''
let sessionsDir = ''

function base(): string {
  if (!root) {
    root = app.getPath('userData')
    sessionsDir = join(root, 'sessions')
    if (!existsSync(sessionsDir)) mkdirSync(sessionsDir, { recursive: true })
  }
  return root
}

/** 数据目录被切换后需要重新指向 */
export function resetStorePaths(): void {
  root = ''
  sessionsDir = ''
  cachedSettings = null
  cachedCharacters = null
  sessionCache.clear()
}

function readJson<T>(file: string, fallback: T): T {
  try {
    if (!existsSync(file)) return fallback
    // 必须先去 BOM：很多工具（PowerShell 5.1 的 Set-Content -Encoding UTF8）会写 BOM，
    // JSON.parse 遇到 ﻿ 直接抛错，结果就是「设置文件明明在，却全被当成默认值」。
    const raw = readFileSync(file, 'utf-8').replace(/^﻿/, '')
    if (!raw.trim()) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

/**
 * 延迟写盘。key -> { timer, write }。
 * 关键点：flush 时必须真的执行 write，否则「关闭前 180ms 内的改动」会静默丢失。
 */
const pending = new Map<string, { timer: NodeJS.Timeout; write: () => void }>()

function writeJsonDebounced(file: string, data: unknown, delay = 180): void {
  const old = pending.get(file)
  if (old) clearTimeout(old.timer)
  const write = (): void => {
    try {
      writeFileSync(file, JSON.stringify(data, null, 2), 'utf-8')
    } catch (e) {
      console.error('[store] write failed', file, e)
    }
  }
  pending.set(file, { timer: setTimeout(() => { pending.delete(file); write() }, delay), write })
}

/** 立即落盘所有挂起的写入（退出前调用） */
export function flushStore(): void {
  for (const [file, p] of pending) {
    clearTimeout(p.timer)
    pending.delete(file)
    p.write()
  }
}

/** 深合并，保证旧版本配置升级后仍带上新字段 */
function merge<T>(target: T, patch: unknown): T {
  if (patch === null || patch === undefined) return target
  if (Array.isArray(target) || typeof target !== 'object') return patch as T
  if (typeof patch !== 'object') return target
  const out: Record<string, unknown> = { ...(target as Record<string, unknown>) }
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    const cur = out[k]
    if (cur && typeof cur === 'object' && !Array.isArray(cur) && v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = merge(cur, v)
    } else if (v !== undefined) {
      out[k] = v
    }
  }
  return out as T
}

// ----------------------------- settings ------------------------------------
/**
 * 一次性迁移。schemaVersion 1 -> 2：
 * 旧版本里 lipSyncEnabled 可能被误关，而旧代码在关闭时会**每帧把嘴部参数写 0**，
 * 表现就是「模型嘴巴彻底不动」。升级时强制打开一次，之后用户仍可自行关闭。
 *
 * fromVer 必须来自**磁盘上的原始文件**，不能用合并后的值：
 * DEFAULT_SETTINGS 已经带着最新的 schemaVersion，用它判断会永远认为已经迁移过。
 */
function migrateSettings(input: AppSettings, fromVer: number): { settings: AppSettings; changed: boolean } {
  const s: AppSettings = { ...input }
  let changed = false
  if (fromVer < 2) {
    s.live2d = { ...s.live2d, lipSyncEnabled: true }
    // 旧的「点击模型时开口」布尔量迁移成新的四档点击行为
    if (s.companion && s.companion.clickChat === false) {
      s.live2d.tapBehavior = 'motion'
    }
    changed = true
  }
  if (!s.agent) {
    s.agent = { ...DEFAULT_AGENT }
    changed = true
  }
  if (fromVer < 4) {
    // 新增语音引擎选择与教学旁白配置
    s.tts = {
      ...s.tts,
      engine: s.tts?.engine || 'edge',
      edgeVoice: s.tts?.edgeVoice || 'zh-CN-XiaoxiaoNeural',
      edgeRate: s.tts?.edgeRate ?? 0,
      edgePitch: s.tts?.edgePitch ?? 0
    }
    s.manim = { ...DEFAULT_MANIM, ...(s.manim || {}) }
    changed = true
  }
  if (fromVer < 3) {
    // 老配置里没有 DeepSeek Harness 与 Manim 的字段，补齐默认值
    s.agent = { ...DEFAULT_AGENT, ...s.agent }
    s.manim = { ...DEFAULT_MANIM, ...(s.manim || {}) }
    changed = true
  }
  if (fromVer < 5) {
    // 1. 旧默认值 skillId='general' 在目录里不存在（界面上显示错位），统一改成自由发挥；
    // 2. Manim 运行时已不随包分发：没配下载镜像的老用户还停在 manim 会直接失败，改成网页动画。
    const m = { ...DEFAULT_MANIM, ...(s.manim || {}) }
    if (!m.skillId || m.skillId === 'general') m.skillId = 'freestyle'
    if (m.rendererMode === 'manim' && !String(m.runtimeMirror || '').trim() && !process.env.YUKI_RUNTIME_MIRROR) {
      m.rendererMode = 'html'
    }
    s.manim = m
    s.storyboard = { ...DEFAULT_STORYBOARD, ...(s.storyboard || {}) }
    changed = true
  }
  if (fromVer < 6) {
    // 旧的默认教练提示词末尾带着一段「JSON 脚本 6 到 9 段 …」，和教学提示词的输出格式互相打架，
    // 模型两头为难、讲法看起来就像没生效。只删这段尾巴，用户自己写的部分原样保留。
    const m = { ...DEFAULT_MANIM, ...(s.manim || {}) }
    const cut = String(m.coachPrompt || '').indexOf('面向本软件的 JSON 脚本')
    if (cut >= 0) m.coachPrompt = String(m.coachPrompt).slice(0, cut).replace(/\s+$/, '')
    s.manim = m
    s.ui = { ...s.ui, chatBg: { ...DEFAULT_BG, ...(s.ui?.chatBg || {}) }, stageBg: { ...DEFAULT_BG, ...(s.ui?.stageBg || {}) } }
    changed = true
  }
  if (s.schemaVersion !== SCHEMA_VERSION) {
    s.schemaVersion = SCHEMA_VERSION
    changed = true
  }
  return { settings: s, changed }
}

/** 内存缓存：避免每次读设置都同步读盘（拖拽挂件时每秒会调上百次） */
let cachedSettings: AppSettings | null = null

export function getSettings(): AppSettings {
  if (cachedSettings) return cachedSettings
  const file = join(base(), 'settings.json')
  const raw = readJson<Partial<AppSettings> & { schemaVersion?: number }>(file, {})
  const fromVer = typeof raw?.schemaVersion === 'number' ? raw.schemaVersion : 1
  const merged = merge(DEFAULT_SETTINGS, raw)
  // Never redirect an existing credential to a different provider.
  if (raw.llm?.apiKey && !raw.llm.baseUrl) merged.llm.baseUrl = 'https://api.openai.com/v1'
  if (/^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/i.test(merged.llm.baseUrl) && merged.llm.model === 'deepseek-v4-flash') {
    merged.llm.model = 'deepseek-flash'
  }
  const { settings, changed } = migrateSettings(merged, fromVer)
  if (String(settings.ui.theme) === 'coast') settings.ui.theme = 'neon'
  cachedSettings = settings
  if (changed) writeJsonDebounced(file, settings, 0)
  return settings
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const next = merge(getSettings(), patch)
  cachedSettings = next
  writeJsonDebounced(join(base(), 'settings.json'), next)
  return next
}

// ---------------------------- characters -----------------------------------
// 与设置、会话一样，读取必须看到尚未落盘的最新修改，尤其是首次保存和连续导入。
let cachedCharacters: CharacterCard[] | null = null

export function getCharacters(): CharacterCard[] {
  if (cachedCharacters) return cachedCharacters
  const file = join(base(), 'characters.json')
  // 只有文件不存在时才播种默认角色；否则「删光所有角色」会在下次读取时复活
  if (!existsSync(file)) {
    const seeded = [DEFAULT_CHARACTER]
    cachedCharacters = seeded
    writeJsonDebounced(file, seeded, 0)
    return seeded
  }
  const list = readJson<CharacterCard[]>(file, [])
  cachedCharacters = Array.isArray(list) ? list : []
  return cachedCharacters
}

export function saveCharacters(list: CharacterCard[]): CharacterCard[] {
  const safe = Array.isArray(list) ? list : []
  cachedCharacters = safe
  writeJsonDebounced(join(base(), 'characters.json'), safe)
  return safe
}

// ----------------------------- sessions ------------------------------------
/**
 * 会话的内存副本。
 *
 * 为什么必须有它：saveSession 是**延迟 180ms 落盘**的（为了拖拽时不刷爆磁盘），
 * 而群聊的 invite/kick 是「读当前成员 → 改 → 再写」。
 * 如果只从磁盘读，两次快速邀请（间隔小于防抖窗口）会拿到同一份旧数据，
 * 第二次直接把第一个人覆盖掉——这是实测出来的 bug，不是理论问题。
 * 所以写入先更新内存，读取一律内存优先。
 */
const sessionCache = new Map<string, ChatSession>()

function sessionFile(id: unknown): string | null {
  if (!isSafeId(id)) return null
  return join(sessionsDir, id + '.json')
}

/**
 * 老会话没有群聊字段（isGroup / members）。
 * 统一在读写边界补齐：渲染层就不用到处判 undefined，迁移也只需要这一处。
 * 成员不足 2 个时强制按单聊处理，避免出现「群聊里只有一个人」的怪状态。
 */
export function normalizeSession(input: ChatSession): ChatSession {
  const s: ChatSession = { ...input }
  const members = Array.isArray(s.members) ? s.members.filter((x) => typeof x === 'string' && x) : []
  s.members = members
  s.isGroup = !!s.isGroup && members.length >= 2
  return s
}

export function getSession(id: unknown): ChatSession | null {
  base()
  const key = typeof id === 'string' ? id : ''
  // 内存优先：刚写进去还没落盘的改动必须能读到
  const hit = key ? sessionCache.get(key) : undefined
  if (hit) return hit
  const f = sessionFile(id)
  if (!f || !existsSync(f)) return null
  const s = readJson<ChatSession | null>(f, null)
  if (!s || !s.id) return null
  const norm = normalizeSession(s)
  sessionCache.set(norm.id, norm)
  return norm
}

/** 群聊成员（角色 id 列表，第 0 个为主持） */
export function groupMembers(sessionId: unknown): string[] {
  return getSession(sessionId)?.members || []
}

/**
 * 邀请角色进场。会话原本是单聊时，用 hostId（当前角色）作为第一个成员，
 * 让「单聊 → 群聊」平滑过渡。返回最新成员列表；会话不存在返回 null。
 */
export function groupInvite(sessionId: unknown, characterId: unknown, hostId?: unknown): string[] | null {
  const s = getSession(sessionId)
  if (!s || typeof characterId !== 'string' || !characterId || !isSafeId(characterId)) return null
  const members = [...(s.members || [])]
  if (!members.length && typeof hostId === 'string' && hostId && isSafeId(hostId)) members.push(hostId)
  if (!members.includes(characterId)) members.push(characterId)
  // 主持人固定在第 0 位，后续加入的都排在后面
  const next = { ...s, members, isGroup: members.length >= 2, updatedAt: Date.now() }
  saveSession(next)
  return members
}

export function groupKick(sessionId: unknown, characterId: unknown): string[] | null {
  const s = getSession(sessionId)
  if (!s || typeof characterId !== 'string') return null
  const members = (s.members || []).filter((m) => m !== characterId)
  const next = { ...s, members, isGroup: members.length >= 2, updatedAt: Date.now() }
  saveSession(next)
  return members
}

export function listSessions(): ChatSession[] {
  base()
  const out: ChatSession[] = []
  const seen = new Set<string>()
  try {
    for (const name of readdirSync(sessionsDir)) {
      if (!name.endsWith('.json')) continue
      const s = readJson<ChatSession | null>(join(sessionsDir, name), null)
      if (!s || !s.id) continue
      // 内存里可能有一份更新的（刚保存还没落盘），以内存为准
      out.push(sessionCache.get(s.id) || normalizeSession(s))
      seen.add(s.id)
    }
  } catch {
    /* ignore */
  }
  // 刚建、还没来得及落盘的会话也必须出现在列表里，否则界面会闪一下「会话不见了」
  for (const [id, s] of sessionCache) if (!seen.has(id)) out.push(s)
  out.sort((a, b) => b.updatedAt - a.updatedAt)
  return out
}

export function saveSession(session: ChatSession): ChatSession | null {
  base()
  const file = session && sessionFile(session.id)
  if (!file) return null
  const safe = normalizeSession(session)
  sessionCache.set(safe.id, safe)
  writeJsonDebounced(file, safe)
  return safe
}

export function deleteSession(id: unknown): boolean {
  base()
  const key = typeof id === 'string' ? id : ''
  const f = sessionFile(id)
  if (!f) return false
  try {
    if (existsSync(f)) unlinkSync(f)
    sessionCache.delete(key)
    const t = pending.get(f)
    if (t) {
      clearTimeout(t.timer)
      pending.delete(f)
    }
    return true
  } catch {
    return false
  }
}

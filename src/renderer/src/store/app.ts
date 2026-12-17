import { create } from 'zustand'
import type {
  AppSettings,
  CharacterCard,
  ChatMessage,
  ChatSession,
  Live2DModelMeta,
  VoicePreset
} from '../../../shared/types'
import { DEFAULT_SETTINGS, DEFAULT_CHARACTER } from '../../../shared/defaults'
import { uid } from '../lib/emitter'
import { audioBus } from '../lib/audioBus'
import { SpeechPipeline, cleanForTTS, SentenceSplitter, isStreamMode } from '../lib/speech'
import { buildMessages, detectEmotion, EMOTION_MOTION, recentMessages } from '../lib/prompt'
import { live2dBus } from './bus'

export type TabName = 'chat' | 'teach' | 'storyboard' | 'characters' | 'models' | 'agent' | 'scenes' | 'settings'

export interface Toast {
  id: string
  kind: 'info' | 'ok' | 'err'
  msg: string
}

interface AppState {
  ready: boolean
  settings: AppSettings
  characters: CharacterCard[]
  sessions: ChatSession[]
  models: Live2DModelMeta[]
  tab: TabName
  sessionId: string
  generating: boolean
  requestId: string
  toasts: Toast[]
  ttsBusy: number
  ttsOnline: boolean | null
  lastLatency: number
  stagePanelOpen: boolean
  editingCharacterId: string | null
  spontaneousCount: number
  spontaneousHour: number
  lastChimeHour: number
  transcribing: boolean
  /** 群聊：当前正在说话的角色 id；谁说话谁上台（Live2D 与音色都跟着走） */
  groupSpeaker: string | null
  /** 当前模型实际拥有的参数 ID（供设置界面选择嘴型参数） */
  stageParams: string[]
  /** 当前模型的动作组 / 表情名（供动作映射自动生成） */
  stageMotions: string[]
  stageExpressions: string[]
  /** 摄像头是否已经让给桌面挂件（主窗口隐藏/最小化时为 true） */
  petFaceOwner: boolean

  init: () => Promise<void>
  toast: (msg: string, kind?: Toast['kind']) => void
  dropToast: (id: string) => void
  setTab: (t: TabName) => void
  setPetFaceOwner: (v: boolean) => void
  patchSettings: (patch: Partial<AppSettings>) => Promise<void>
  refreshModels: () => Promise<void>

  activeCharacter: () => CharacterCard
  activeSession: () => ChatSession | null
  voiceFor: (c: CharacterCard) => VoicePreset

  upsertCharacter: (c: CharacterCard) => Promise<void>
  deleteCharacter: (id: string) => Promise<void>
  selectCharacter: (id: string) => Promise<void>
  setEditingCharacter: (id: string | null) => void

  newSession: (characterId?: string) => Promise<void>
  selectSession: (id: string) => Promise<void>
  clearMessages: () => Promise<void>
  /** 群聊：把某个角色加进当前会话（第一次加人会把当前角色抬成主持） */
  inviteToGroup: (characterId: string) => Promise<void>
  kickFromGroup: (characterId: string) => Promise<void>
  /** 群聊：直接替换在场角色；少于 2 个自动退回单聊 */
  setGroupMembers: (members: string[]) => Promise<void>
  /** 群聊开关：关掉时清空成员并退回单聊 */
  toggleGroup: (on: boolean) => Promise<void>
  setGroupSpeaker: (id: string | null) => void
  removeSession: (id: string) => Promise<void>
  renameSession: (id: string, title: string) => Promise<void>
  togglePin: (id: string) => Promise<void>

  send: (text: string) => Promise<void>
  spontaneous: (kind: 'idle' | 'chime' | 'greet' | 'tap') => Promise<void>
  companionTick: () => void
  noteActivity: () => void
  transcribe: (blob: Blob) => Promise<string>
  exportSession: (id: string) => Promise<void>
  searchAll: (q: string) => { sessionId: string; title: string; hit: string; at: number }[]
  stop: () => void
  regenerate: () => Promise<void>
  editMessage: (id: string, content: string) => void
  deleteMessage: (id: string) => void
  speakMessage: (id: string) => Promise<void>
  setStagePanel: (v: boolean) => void
  setStageParams: (ids: string[]) => void
  setStageMotions: (motions: string[], expressions: string[]) => void
}

function persistSession(s: ChatSession): void {
  void window.yuki.store.saveSession(s)
}

/** 一次性非流式补全，用于摘要之类的后台小任务 */
export function oneShot(
  config: AppSettings['llm'],
  messages: { role: string; content: string }[],
  maxTokens = 512
): Promise<string> {
  return new Promise((resolve) => {
    const requestId = uid('one')
    let buf = ''
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      off()
      resolve(buf.trim())
    }
    const timer = setTimeout(finish, Math.max(15000, (config.maxTokens || 1024) * 40))
    const off = window.yuki.llm.onEvent((ev) => {
      if (ev.requestId !== requestId) return
      if (ev.type === 'delta' && ev.delta) buf += ev.delta
      else if (ev.type === 'done' || ev.type === 'error' || ev.type === 'aborted') finish()
    })
    void window.yuki.llm
      .chat({
        requestId,
        config: { ...config, stream: false, maxTokens },
        messages
      })
      .catch(() => finish())
  })
}

function newMsg(role: ChatMessage['role'], content: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id: uid('m'), role, content, createdAt: Date.now(), ...extra }
}

/** 把设置同步到音频总线：音量、语速、口型参数与挂件桥接 */
export function syncAudioBus(s: AppSettings): void {
  audioBus.volume = s.tts.volume ?? 1
  audioBus.rate = s.tts.playbackRate ?? 1
  audioBus.params = {
    gain: s.live2d.mouthGain,
    smooth: s.live2d.mouthSmooth,
    max: s.live2d.mouthMax,
    threshold: s.live2d.mouthThreshold,
    enabled: s.live2d.lipSyncEnabled
  }
  audioBus.setPetBridge(s.live2d.petEnabled)
}

// 空闲时间只由陪伴心跳读取，键盘与鼠标活动无需唤醒整个 React 订阅树。
let lastActivityAt = Date.now()
let activeIndex = 0

export const useApp = create<AppState>((set, get) => ({
  ready: false,
  settings: DEFAULT_SETTINGS,
  characters: [DEFAULT_CHARACTER],
  sessions: [],
  models: [],
  tab: 'chat',
  sessionId: '',
  generating: false,
  requestId: '',
  toasts: [],
  ttsBusy: 0,
  ttsOnline: null,
  lastLatency: 0,
  stagePanelOpen: true,
  editingCharacterId: null,
  spontaneousCount: 0,
  spontaneousHour: new Date().getHours(),
  lastChimeHour: new Date().getHours(),
  transcribing: false,
  groupSpeaker: null,
  stageParams: [],
  stageMotions: [],
  stageExpressions: [],
  petFaceOwner: false,

  // ------------------------------------------------------------------ init
  init: async () => {
    const [settings, characters, sessions, models] = await Promise.all([
      window.yuki.store.getSettings(),
      window.yuki.store.getCharacters(),
      window.yuki.store.listSessions(),
      window.yuki.models.list()
    ])
    let sid = settings.activeSessionId
    let list = sessions
    if (!list.length || !list.find((s) => s.id === sid)) {
      const cid = settings.activeCharacterId || characters[0]?.id || 'yuki'
      const found = list.find((s) => s.characterId === cid)
      if (found) sid = found.id
      else {
        const char = characters.find((c) => c.id === cid) || characters[0]
        const fresh: ChatSession = {
          id: uid('s'),
          characterId: char.id,
          title: char.name + ' 的对话',
          messages: char.greeting.trim() ? [newMsg('assistant', char.greeting.trim())] : [],
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
        persistSession(fresh)
        list = [fresh, ...list]
        sid = fresh.id
      }
    }
    audioBus.volume = settings.tts.volume ?? 1
    audioBus.rate = settings.tts.playbackRate ?? 1
    syncAudioBus(settings)
    set({ settings, characters, sessions: list, models, sessionId: sid, ready: true })

    if (settings.tts.enabled) {
      void window.yuki.tts.probe(settings.tts).then((r) => set({ ttsOnline: r.ok }))
      if (settings.tts.warmupOnStart) {
        const c = get().activeCharacter()
        void window.yuki.tts.warmup({ voice: get().voiceFor(c), cfg: settings.tts })
      }
    }

    // 启动问候：距离上次对话超过 30 分钟才触发，避免频繁重启被刷屏
    if (settings.companion?.greetOnLaunch) {
      const cur = get().activeSession()
      const last = cur?.messages[cur.messages.length - 1]
      if (!last || Date.now() - last.createdAt > 30 * 60000) {
        setTimeout(() => void get().spontaneous('greet'), 2200)
      }
    }
  },

  toast: (msg, kind = 'info') => {
    const id = uid('t')
    set((s) => ({ toasts: [...s.toasts, { id, kind, msg }] }))
    setTimeout(() => get().dropToast(id), kind === 'err' ? 6500 : 3200)
  },
  dropToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  setTab: (t) => set({ tab: t }),
  setStagePanel: (v) => set({ stagePanelOpen: v }),
  setStageParams: (ids) => set({ stageParams: ids }),
  setStageMotions: (motions, expressions) => set({ stageMotions: motions, stageExpressions: expressions }),
  setPetFaceOwner: (v) => {
    if (get().petFaceOwner !== v) set({ petFaceOwner: v })
  },
  setEditingCharacter: (id) => set({ editingCharacterId: id }),

  patchSettings: async (patch) => {
    const next = await window.yuki.store.saveSettings(patch)
    syncAudioBus(next)
    set({ settings: next })
  },

  refreshModels: async () => set({ models: await window.yuki.models.list() }),

  // -------------------------------------------------------------- selectors
  activeCharacter: () => {
    const st = get()
    const sess = st.activeSession()
    // 群聊里正在说话的人优先：Live2D 模型、口型和 TTS 音色都会跟着她走
    if (sess?.isGroup && st.groupSpeaker) {
      const sp = st.characters.find((c) => c.id === st.groupSpeaker)
      if (sp) return sp
    }
    const cid = sess?.characterId || st.settings.activeCharacterId
    return st.characters.find((c) => c.id === cid) || st.characters[0] || DEFAULT_CHARACTER
  },

  activeSession: () => {
    const st = get()
    // 流式回复会替换会话对象，但一般不会改变位置。增删、切换时按 id 重新定位。
    if (st.sessions[activeIndex]?.id !== st.sessionId) {
      activeIndex = st.sessions.findIndex((s) => s.id === st.sessionId)
    }
    return st.sessions[activeIndex] || null
  },

  voiceFor: (c) => {
    const st = get()
    // 角色专属音色优先，其次是绑定的预设，最后回落到全局第一个
    if (c.voiceOverride && c.voiceOverride.referWavPath) return c.voiceOverride
    return (
      st.settings.voices.find((v) => v.id === c.voicePresetId) ||
      st.settings.voices[0] ||
      DEFAULT_SETTINGS.voices[0]
    )
  },

  // -------------------------------------------------------------- character
  upsertCharacter: async (c) => {
    const st = get()
    const exists = st.characters.some((x) => x.id === c.id)
    const list = exists
      ? st.characters.map((x) => (x.id === c.id ? { ...c, updatedAt: Date.now() } : x))
      : [...st.characters, { ...c, createdAt: Date.now(), updatedAt: Date.now() }]
    set({ characters: list })
    await window.yuki.store.saveCharacters(list)
  },

  deleteCharacter: async (id) => {
    const st = get()
    if (st.characters.length <= 1) {
      get().toast('至少保留一个角色', 'err')
      return
    }
    const list = st.characters.filter((c) => c.id !== id)
    const kill = st.sessions.filter((s) => s.characterId === id)
    for (const s of kill) await window.yuki.store.deleteSession(s.id)
    const sessions = st.sessions.filter((s) => s.characterId !== id)
    set({ characters: list, sessions })
    await window.yuki.store.saveCharacters(list)
    if (!sessions.find((s) => s.id === st.sessionId)) await get().newSession(list[0].id)
    get().toast('角色已删除', 'ok')
  },

  selectCharacter: async (id) => {
    const st = get()
    await get().patchSettings({ activeCharacterId: id })
    const found = st.sessions.find((s) => s.characterId === id)
    if (found) await get().selectSession(found.id)
    else await get().newSession(id)
    set({ tab: 'chat' })
  },

  // ---------------------------------------------------------------- session
  newSession: async (characterId) => {
    const st = get()
    const cid = characterId || st.settings.activeCharacterId || st.characters[0].id
    const char = st.characters.find((c) => c.id === cid) || st.characters[0]
    const s: ChatSession = {
      id: uid('s'),
      characterId: char.id,
      title: char.name + ' 的对话',
      messages: char.greeting.trim() ? [newMsg('assistant', char.greeting.trim())] : [],
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
    persistSession(s)
    set({ sessions: [s, ...st.sessions], sessionId: s.id, tab: 'chat' })
    await get().patchSettings({ activeSessionId: s.id, activeCharacterId: char.id })
  },

  selectSession: async (id) => {
    audioBus.stop()
    set({ sessionId: id })
    const s = get().sessions.find((x) => x.id === id)
    await get().patchSettings({ activeSessionId: id, activeCharacterId: s?.characterId })
  },

  /** 一键清空当前会话的聊天记录（保留会话本身与角色设定） */
  clearMessages: async () => {
    const st = get()
    const sess = st.sessions.find((x) => x.id === st.sessionId)
    if (!sess) return
    const updated = { ...sess, messages: [], updatedAt: Date.now() }
    set({ sessions: st.sessions.map((x) => (x.id === sess.id ? updated : x)) })
    await window.yuki.store.saveSession(updated)
  },

  removeSession: async (id) => {
    await window.yuki.store.deleteSession(id)
    const rest = get().sessions.filter((s) => s.id !== id)
    set({ sessions: rest })
    if (get().sessionId === id) {
      if (rest.length) await get().selectSession(rest[0].id)
      else await get().newSession()
    }
  },

  renameSession: async (id, title) => {
    const sessions = get().sessions.map((s) => (s.id === id ? { ...s, title } : s))
    set({ sessions })
    const s = sessions.find((x) => x.id === id)
    if (s) persistSession(s)
  },

  togglePin: async (id) => {
    const sessions = get().sessions.map((s) => (s.id === id ? { ...s, pinned: !s.pinned } : s))
    set({ sessions })
    const s = sessions.find((x) => x.id === id)
    if (s) persistSession(s)
  },

  // ---------------------------------------------------------------- 群聊
  setGroupSpeaker: (id) => set({ groupSpeaker: id }),

  setGroupMembers: async (members) => {
    const st = get()
    const sess = st.sessions.find((x) => x.id === st.sessionId)
    if (!sess) return
    const uniq = Array.from(new Set((members || []).filter((m) => st.characters.some((c) => c.id === m))))
    const host = uniq[0] || sess.characterId
    const updated: ChatSession = {
      ...sess,
      members: uniq,
      isGroup: uniq.length >= 2,
      characterId: host,
      updatedAt: Date.now()
    }
    set({
      sessions: st.sessions.map((x) => (x.id === sess.id ? updated : x)),
      groupSpeaker: updated.isGroup ? get().groupSpeaker : null
    })
    // 主进程是会话文件的唯一真相：先落盘，再用返回值校正内存
    const saved = await window.yuki.store.saveSession(updated)
    void saved
    if (updated.isGroup) await get().patchSettings({ activeCharacterId: host })
  },

  inviteToGroup: async (characterId) => {
    const st = get()
    const sess = st.sessions.find((x) => x.id === st.sessionId)
    if (!sess) return
    const host = sess.members && sess.members.length ? sess.members[0] : sess.characterId
    await window.yuki.group.invite({ sessionId: sess.id, characterId, hostId: host })
    const members = Array.from(new Set([...(sess.members || []), host, characterId])) as string[]
    await get().setGroupMembers(members)
    const name = st.characters.find((c) => c.id === characterId)?.name || characterId
    get().toast('已邀请 ' + name + ' 加入群聊', 'ok')
  },

  kickFromGroup: async (characterId) => {
    const st = get()
    const sess = st.sessions.find((x) => x.id === st.sessionId)
    if (!sess) return
    await window.yuki.group.kick({ sessionId: sess.id, characterId })
    const members = (sess.members || []).filter((m) => m !== characterId)
    await get().setGroupMembers(members)
  },

  toggleGroup: async (on) => {
    const st = get()
    const sess = st.sessions.find((x) => x.id === st.sessionId)
    if (!sess) return
    if (!on) {
      await get().setGroupMembers([])
      set({ groupSpeaker: null })
      get().toast('已退出群聊模式', 'info')
      return
    }
    // 变成群聊：主持默认是当前角色，再顺手补一个「下一个角色」当示例成员
    const host = sess.characterId
    const other = st.characters.find((c) => c.id !== host)
    const members = other ? [host, other.id] : [host]
    await get().setGroupMembers(members)
    if (other) get().toast('已创建群聊，可在顶部继续邀请角色', 'ok')
    else get().toast('至少要有两个角色才能群聊，先去「角色」页新建一个吧', 'err')
  },

  // ------------------------------------------------------------------- chat
  send: async (text) => {
    const st = get()
    if (st.generating) return
    const sess = st.activeSession()
    if (!sess) return
    const trimmed = text.trim()
    if (!trimmed) return

    // 群聊走单独的调度链路：一次输入可能产出多条、由不同角色说的发言
    if (sess.isGroup && (sess.members?.length || 0) >= 2) {
      await groupSend(get, set, sess, trimmed)
      return
    }

    const userMsg = newMsg('user', trimmed)
    const aiMsg = newMsg('assistant', '', { pending: true, voice: [] })
    const updated: ChatSession = {
      ...sess,
      messages: [...sess.messages, userMsg, aiMsg],
      updatedAt: Date.now(),
      title: sess.messages.length <= 1 ? trimmed.slice(0, 18) : sess.title
    }
    st.noteActivity()
    set({ sessions: get().sessions.map((s) => (s.id === sess.id ? updated : s)) })
    // 先把用户消息落盘：生成过程里崩溃也不会丢掉刚说的话
    persistSession(updated)
    await runCompletion(get, set, updated, aiMsg.id)
  },

  regenerate: async () => {
    const st = get()
    if (st.generating) return
    const sess = st.activeSession()
    if (!sess) return
    const msgs = [...sess.messages]
    while (msgs.length && msgs[msgs.length - 1].role === 'assistant') msgs.pop()
    if (!msgs.length) return
    const aiMsg = newMsg('assistant', '', { pending: true, voice: [] })
    const updated: ChatSession = { ...sess, messages: [...msgs, aiMsg], updatedAt: Date.now() }
    set({ sessions: get().sessions.map((s) => (s.id === sess.id ? updated : s)) })
    persistSession(updated)
    await runCompletion(get, set, updated, aiMsg.id)
  },

  noteActivity: () => { lastActivityAt = Date.now() },

  spontaneous: async (kind) => {
    const st = get()
    if (st.generating) return
    const sess = st.activeSession()
    if (!sess) {
      // 没有会话就别装作说了话：给用户一个明确提示
      get().toast('还没有可用的会话，先新建一个吧', 'err')
      return
    }
    const char = st.activeCharacter()
    const now = new Date()
    const nudges: Record<string, string> = {
      idle:
        '【系统提示】用户已经安静了一会儿。请你主动说一句话：可以是关心、可以是分享刚想到的小事、也可以抛一个轻松的话题。' +
        '要短（1-2 句），要自然，符合你的人设，不要问「你还在吗」这类空洞的话，不要提到这条系统提示。',
      chime:
        '【系统提示】现在是 ' + now.getHours() + ' 点整。请以你的口吻自然地提一句时间或与这个时间点相关的关心，' +
        '一句话即可，不要像播报员，不要提到这条系统提示。',
      greet:
        '【系统提示】用户刚刚打开了软件，你们上次说话已经过去一段时间了。用你的方式打个招呼，' +
        '一到两句，自然一点，不要提到这条系统提示。',
      tap:
        '【系统提示】用户戳了戳你。给一个简短的即时反应，一句话，符合人设，不要提到这条系统提示。'
    }
    const aiMsg = newMsg('assistant', '', { pending: true, voice: [] })
    const updated: ChatSession = { ...sess, messages: [...sess.messages, aiMsg], updatedAt: Date.now() }
    st.noteActivity()
    set({
      sessions: get().sessions.map((s) => (s.id === sess.id ? updated : s)),
      spontaneousCount: kind === 'idle' ? st.spontaneousCount + 1 : st.spontaneousCount
    })
    void char
    await runCompletion(get, set, updated, aiMsg.id, nudges[kind])
  },

  companionTick: () => {
    const st = get()
    const c = st.settings.companion
    if (!c) return
    const now = new Date()
    const hour = now.getHours()

    if (hour !== st.spontaneousHour) set({ spontaneousHour: hour, spontaneousCount: 0 })

    if (c.hourlyChime && hour !== st.lastChimeHour && now.getMinutes() < 2) {
      set({ lastChimeHour: hour })
      if (!st.generating) void get().spontaneous('chime')
      return
    }

    if (!c.idleChatEnabled || st.generating) return
    if (c.idleOnlyWithPet && !st.settings.live2d.petEnabled) return
    if (st.spontaneousCount >= Math.max(1, c.idleMaxPerHour)) return
    const idleMs = Date.now() - lastActivityAt
    if (idleMs < Math.max(1, c.idleMinutes) * 60000) return
    void get().spontaneous('idle')
  },

  transcribe: async (blob) => {
    const st = get()
    set({ transcribing: true })
    try {
      const buf = new Uint8Array(await blob.arrayBuffer())
      const r = await window.yuki.llm.transcribe({
        audio: buf,
        mime: blob.type || 'audio/webm',
        stt: st.settings.stt,
        llm: st.settings.llm
      })
      if (!r.ok) {
        get().toast('语音识别失败：' + (r.error || ''), 'err')
        return ''
      }
      return r.text
    } catch (e: any) {
      get().toast('语音识别异常：' + String(e?.message || e), 'err')
      return ''
    } finally {
      set({ transcribing: false })
    }
  },

  exportSession: async (id) => {
    const st = get()
    const sess = st.sessions.find((s) => s.id === id)
    if (!sess) return
    const char = st.characters.find((c) => c.id === sess.characterId)
    const lines: string[] = []
    lines.push('# ' + (sess.title || '对话记录'))
    lines.push('')
    lines.push('- 角色：' + (char?.name || sess.characterId))
    lines.push('- 时间：' + new Date(sess.createdAt).toLocaleString() + ' ~ ' + new Date(sess.updatedAt).toLocaleString())
    lines.push('- 消息数：' + sess.messages.length)
    if (sess.summary) {
      lines.push('')
      lines.push('## 记忆摘要')
      lines.push('')
      lines.push(sess.summary)
    }
    lines.push('')
    lines.push('## 正文')
    lines.push('')
    for (const m of sess.messages) {
      if (!m.content.trim()) continue
      const who = m.role === 'user' ? st.settings.user.name || '我' : char?.name || '角色'
      lines.push('**' + who + '**  `' + new Date(m.createdAt).toLocaleString() + '`')
      lines.push('')
      lines.push(m.content)
      lines.push('')
    }
    const r = await window.yuki.sys.saveText({
      title: '导出对话',
      defaultName: (sess.title || 'chat').replace(/[\\/:*?"<>|]/g, '_') + '.md',
      content: lines.join('\n')
    })
    if (r.ok) get().toast('已导出到 ' + r.path, 'ok')
  },

  searchAll: (q) => {
    const key = q.trim()
    if (!key) return []
    const st = get()
    const out: { sessionId: string; title: string; hit: string; at: number }[] = []
    const lower = key.toLowerCase()
    for (const s of st.sessions) {
      let hits = 0
      // 同一个会话最多给 3 条命中，而不是「命中一次就跳过整个会话」
      for (const m of s.messages) {
        const i = m.content.toLowerCase().indexOf(lower)
        if (i < 0) continue
        out.push({
          sessionId: s.id,
          title: s.title || '未命名会话',
          hit: m.content.slice(Math.max(0, i - 18), i + key.length + 26).replace(/\s+/g, ' '),
          at: m.createdAt
        })
        if (++hits >= 3) break
      }
    }
    return out.sort((a, b) => b.at - a.at).slice(0, 60)
  },

  stop: () => {
    const st = get()
    if (st.requestId) {
      window.yuki.llm.abort(st.requestId)
      window.yuki.group.abort(st.requestId)
    }
    window.yuki.tts.cancelGroup(st.requestId)
    audioBus.stop()
    set({ generating: false, groupSpeaker: null })
  },

  editMessage: (id, content) => {
    const st = get()
    const sess = st.activeSession()
    if (!sess) return
    const updated = patchMessage(st, set, sess.id, id, { content })
    if (updated) persistSession(updated)
  },

  deleteMessage: (id) => {
    const st = get()
    const sess = st.activeSession()
    if (!sess) return
    const updated = { ...sess, messages: sess.messages.filter((m) => m.id !== id) }
    set({ sessions: st.sessions.map((s) => (s.id === sess.id ? updated : s)) })
    persistSession(updated)
  },

  speakMessage: async (id) => {
    const st = get()
    const sess = st.activeSession()
    if (!sess) return
    const msg = sess.messages.find((m) => m.id === id)
    if (!msg) return
    if (msg.voice && msg.voice.length) {
      void audioBus.play(id, msg.voice)
      return
    }
    if (!st.settings.tts.enabled) {
      get().toast('请先在设置中开启并配置 GPT-SoVITS', 'err')
      return
    }
    const cfg = st.settings.tts
    // 群聊里每条消息都要用「说话人自己」的音色，而不是当前上台的那位
    const owner = sess.isGroup && msg.speaker ? st.characters.find((c) => c.id === msg.speaker) : null
    const voice = st.voiceFor(owner || st.activeCharacter())
    const splitter = new SentenceSplitter(cfg)
    const segs = [...splitter.feed(msg.content), ...splitter.flush()]
      .map((x) => cleanForTTS(x, cfg))
      .filter((x) => x && /[\p{L}\p{N}]/u.test(x))
    if (!segs.length) {
      get().toast('没有可朗读的内容', 'err')
      return
    }
    set((s) => ({ ttsBusy: s.ttsBusy + 1 }))
    const group = 'manual-' + id
    const clips: { url: string; duration: number; text: string }[] = []
    try {
      const results = await Promise.all(
        segs.map((t, i) => window.yuki.tts.synth({ text: t, voice, cfg, seq: i, group }))
      )
      for (const r of results) if (r.ok) clips.push({ url: r.url, duration: r.duration, text: r.text })
    } finally {
      set((s) => ({ ttsBusy: Math.max(0, s.ttsBusy - 1) }))
    }
    if (!clips.length) {
      get().toast('语音合成失败，请检查 GPT-SoVITS 服务', 'err')
      return
    }
    attachVoice(get, set, sess.id, id, clips)
    void audioBus.play(id, clips)
  }
}))

// ---------------------------------------------------------------------------
/** 文字增量与语音合成通常都更新末条消息。浅复制并按位置替换，避免整段历史逐条执行 map。 */
function patchMessage(
  st: AppState,
  set: (p: Partial<AppState>) => void,
  sessionId: string,
  msgId: string,
  patch: Partial<ChatMessage>,
  touch = false
): ChatSession | null {
  const index = st.sessions[activeIndex]?.id === sessionId
    ? activeIndex
    : st.sessions.findIndex((s) => s.id === sessionId)
  if (index < 0) return null
  const session = st.sessions[index]
  const previous = session.messages
  const last = previous.length - 1
  const position = previous[last]?.id === msgId ? last : previous.findIndex((m) => m.id === msgId)
  if (position < 0) return null
  const messages = previous.slice()
  messages[position] = { ...previous[position], ...patch }
  const sessions = st.sessions.slice()
  const updated = { ...session, messages, updatedAt: touch ? Date.now() : session.updatedAt }
  sessions[index] = updated
  set({ sessions })
  return updated
}

function attachVoice(
  get: () => AppState,
  set: (p: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void,
  sessionId: string,
  msgId: string,
  clips: { url: string; duration: number; text: string }[],
  persist = true
): void {
  const updated = patchMessage(get(), set, sessionId, msgId, { voice: clips })
  if (persist && updated) persistSession(updated)
}

/** 长对话滚动摘要：把早期消息压成记忆笔记，省上下文又不丢事实 */
async function ensureMemory(
  get: () => AppState,
  set: (p: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void,
  session: ChatSession
): Promise<ChatSession> {
  const st = get()
  const mem = st.settings.memory
  if (!mem?.enabled) return session
  const usable = session.messages.filter(
    (m) => !m.pending && !m.error && m.content.trim() && m.role !== 'system'
  )
  // 游标用「最后一条已摘要消息的 id」而不是数组下标：
  // 编辑 / 删除 / 重新生成都会让下标错位，导致某条消息永远不被摘要
  let from = 0
  if (session.summarizedUpToId) {
    const i = usable.findIndex((m) => m.id === session.summarizedUpToId)
    from = i >= 0 ? i + 1 : 0
  } else if (typeof session.summarizedUpTo === 'number') {
    from = Math.max(0, Math.min(session.summarizedUpTo, usable.length))
  }
  if (usable.length - from < Math.max(12, mem.triggerMessages)) return session
  const cut = Math.max(from, usable.length - Math.max(4, mem.keepRecent))
  if (cut - from < 6) return session

  const char = st.activeCharacter()
  const me = st.settings.user.name || '用户'
  const text = usable
    .slice(from, cut)
    .map((m) => (m.role === 'user' ? me : char.name) + '：' + m.content)
    .join('\n')

  const summary = await oneShot(
    st.settings.llm,
    [
      {
        role: 'system',
        content:
          '你是对话记忆整理器。把下面的角色扮演对话压缩成要点笔记，保留：双方透露的事实与偏好、达成的约定、' +
          '称呼方式、情绪变化、尚未收尾的话题。用中文，' +
          '不超过 ' + mem.maxChars + ' 字，直接输出笔记正文，不要任何客套或标题。'
      },
      {
        role: 'user',
        content: (session.summary ? '已有旧笔记：\n' + session.summary + '\n\n新增对话：\n' : '') + text
      }
    ],
    800
  )
  if (!summary) return session

  // 摘要期间用户可能又发了消息：合并到最新的会话对象上，不要用旧快照覆盖
  const live = get().sessions.find((s) => s.id === session.id) || session
  const next: ChatSession = {
    ...live,
    summary,
    summarizedUpTo: cut,
    summarizedUpToId: usable[cut - 1]?.id
  }
  set({ sessions: get().sessions.map((s) => (s.id === session.id ? next : s)) })
  persistSession(next)
  return next
}

async function runCompletion(
  get: () => AppState,
  set: (p: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void,
  sessionIn: ChatSession,
  aiMsgId: string,
  extraSystem?: string
): Promise<void> {
  const st = get()
  const character = st.activeCharacter()
  const settings = st.settings
  const requestId = uid('r')
  // 必须先占住 generating：摘要（ensureMemory）可能要跑好几秒，
  // 这期间再点发送会并发起两个补全，还会把新消息从会话里覆盖掉
  set({ generating: true, requestId })

  const session = await ensureMemory(get, set, sessionIn)
  // buildMessages 会跳过当前的 pending 消息。
  const payloadMessages = buildMessages(character, settings, session.messages)
  if (session.summary) {
    payloadMessages.splice(1, 0, {
      role: 'system',
      content: '【此前对话的记忆摘要，视作你确实记得的事】\n' + session.summary
    })
  }
  if (extraSystem) payloadMessages.push({ role: 'system', content: extraSystem })

  audioBus.stop()
  live2dBus.emit({ type: 'speakStart' })

  let buffer = ''
  let flushTimer = 0
  const clips: { url: string; duration: number; text: string }[] = []
  let started = false
  const t0 = performance.now()

  const useTTS = settings.tts.enabled && settings.tts.autoPlay
  const streaming = useTTS && isStreamMode(settings.tts)
  const pipeline = useTTS
    ? new SpeechPipeline({
        voice: st.voiceFor(character),
        cfg: settings.tts,
        group: requestId,
        onStreamSessionStart: () => {
          started = true
          set({ lastLatency: Math.round(performance.now() - t0) })
          audioBus.beginStreamSession(aiMsgId)
        },
        onClip: (clip) => {
          clips.push({ url: clip.url, duration: clip.duration, text: clip.text })
          // 动作映射跟着**合成好的语音**走：这一句的音频准备好、要开播时才切动作，
          // 和朗读进度对齐（不是文字一到就动）
          live2dBus.emit({ type: 'react', text: clip.text, force: true })
          // 只更新内存，落盘留到 finalize 一次完成，避免每句都整包写一次会话
          attachVoice(get, set, session.id, aiMsgId, clips.slice(), false)
          // 流式已经边收边播，这里只负责把语音条挂到消息上
          if (streaming) return
          if (!started) {
            started = true
            set({ lastLatency: Math.round(performance.now() - t0) })
            void audioBus.play(aiMsgId, clips.slice())
          } else {
            audioBus.append(aiMsgId, clip)
          }
        },
        onError: (msg) => {
          console.warn('[tts]', msg)
        }
      })
    : null

  const applyBuffer = (): void => {
    flushTimer = 0
    patchMessage(get(), set, session.id, aiMsgId, { content: buffer }, true)
  }

  const schedule = (): void => {
    if (flushTimer) return
    const st = get()
    const visible = !document.hidden && st.tab === 'chat' && st.sessionId === session.id
    flushTimer = window.setTimeout(applyBuffer, visible ? 42 : 250)
  }

  let finalized = false
  const finalize = (err?: string): void => {
    if (finalized) return
    finalized = true
    if (flushTimer) {
      clearTimeout(flushTimer)
      flushTimer = 0
    }
    const emotion = detectEmotion(buffer)
    const updated = patchMessage(get(), set, session.id, aiMsgId,
      { content: buffer, pending: false, error: err, emotion }, true)
    if (updated) {
      persistSession(updated)
      if (!err && buffer.trim()) {
        live2dBus.emit({ type: 'emotion', emotion })
        if (get().sessionId === session.id) showStageReply(get().settings, character.name, buffer)
      }
    }
    live2dBus.emit({ type: 'speakEnd' })
    // 流式会话到此为止：最后一个音频块播完就归零，不会再有半截残留
    audioBus.endStreamSession()
    // 只有当「当前请求」还是自己时才清空，否则会把后发起的那次生成状态抹掉
    if (get().requestId === requestId) set({ generating: false, requestId: '' })
  }

  const off = window.yuki.llm.onEvent((ev) => {
    if (ev.requestId !== requestId) return
    if (ev.type === 'delta' && ev.delta) {
      buffer += ev.delta
      schedule()
      pipeline?.feed(ev.delta)
    } else if (ev.type === 'error') {
      off()
      pipeline?.cancel()
      finalize(ev.message || '请求失败')
      get().toast(ev.message || '请求失败', 'err')
    } else if (ev.type === 'aborted') {
      off()
      pipeline?.cancel()
      // 用户点了停止：已经排进音频总线的分片也要一起停，否则会继续说
      audioBus.stop()
      finalize()
    } else if (ev.type === 'done') {
      off()
      // 只有还在等语音时才需要先展示最后一段，其他情况由 finalize 一次写完。
      if (!pipeline) return finalize()
      if (flushTimer) {
        clearTimeout(flushTimer)
        applyBuffer()
      }
      void pipeline.finish().catch(() => undefined).then(() => finalize())
    }
  })

  try {
    await window.yuki.llm.chat({ requestId, config: settings.llm, messages: payloadMessages })
  } catch (e: any) {
    off()
    pipeline?.cancel()
    finalize(String(e?.message || e))
  }
}

/**
 * 群聊发言调度：把「谁说话」交给主进程（那里有降级逻辑），渲染层只负责
 * 把发言挂到消息流、并让每个角色用自己的音色与 Live2D 模型依次说话。
 *
 * 与单聊的关键差别：
 *  - 一次输入可能产出 1~3 条发言，每条都带 speaker；
 *  - 谁说话谁上台：groupSpeaker 会让 activeCharacter() 暂时指向她，
 *    舞台模型、口型参数、音色都跟着切换；
 *  - 模型整个挂了也有降级台词（由主进程给出），这里不用兜底。
 */
async function groupSend(
  get: () => AppState,
  set: (p: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void,
  sessionIn: ChatSession,
  text: string
): Promise<void> {
  const st = get()
  const members = (sessionIn.members || []).filter((id) => st.characters.some((c) => c.id === id))
  if (members.length < 2) return
  const requestId = uid('g')
  const userMsg = newMsg('user', text)
  const base: ChatSession = {
    ...sessionIn,
    messages: [...sessionIn.messages, userMsg],
    updatedAt: Date.now(),
    title: sessionIn.messages.length <= 1 ? text.slice(0, 18) : sessionIn.title
  }
  st.noteActivity()
  set({
    sessions: get().sessions.map((s) => (s.id === sessionIn.id ? base : s)),
    generating: true,
    requestId,
    groupSpeaker: null
  })
  persistSession(base)

  const briefs = members.map((id) => {
    const c = st.characters.find((x) => x.id === id)!
    return { id, name: c.name, persona: c.persona || '', scenario: c.scenario || '' }
  })
  const history = recentMessages(base.messages, st.settings.llm.contextTurns, true).map((m) => ({
    speaker: m.role === 'user' ? 'user' : m.speaker || base.characterId,
    text: m.content
  }))

  let result: { ok: boolean; turns: { speaker: string; text: string }[]; source: string; error?: string }
  try {
    result = await window.yuki.group.reply({
      requestId,
      config: st.settings.llm,
      user: text,
      members: briefs,
      history
    })
  } catch (e: any) {
    result = { ok: false, turns: [], source: 'fallback', error: String(e?.message || e) }
  }

  // 用户点了停止：requestId 已经被换掉，直接收摊
  if (get().requestId !== requestId) {
    set({ generating: false })
    return
  }

  if (!result.turns.length) {
    const updated: ChatSession = {
      ...base,
      messages: [...base.messages, newMsg('assistant', '', { error: result.error || '群聊调度失败' })],
      updatedAt: Date.now()
    }
    set({
      sessions: get().sessions.map((s) => (s.id === base.id ? updated : s)),
      generating: false,
      requestId: ''
    })
    persistSession(updated)
    get().toast('群聊调度失败：' + (result.error || '未知错误'), 'err')
    return
  }
  if (result.source !== 'model') get().toast('模型调度失败，已降级为轮流发言', 'info')

  // 逐条发言：挂消息 → 切舞台 → 用她自己的音色说话
  let working = get().sessions.find((s) => s.id === base.id) || base
  for (const turn of result.turns) {
    if (get().requestId !== requestId) break
    const card = st.characters.find((c) => c.id === turn.speaker)
    if (!card) continue
    const emotion = detectEmotion(turn.text)
    const msg = newMsg('assistant', turn.text, { speaker: card.id, voice: [], emotion })
    working = { ...working, messages: [...working.messages, msg], updatedAt: Date.now() }
    set({
      sessions: get().sessions.map((s) => (s.id === base.id ? working : s)),
      groupSpeaker: card.id
    })
    persistSession(working)
    live2dBus.emit({ type: 'speakStart' })
    if (get().sessionId === base.id) showStageReply(get().settings, card.name, turn.text)
    live2dBus.emit({ type: 'emotion', emotion })
    if (st.settings.tts.enabled) await speakGroupTurn(get, set, working, msg, card)
  }

  live2dBus.emit({ type: 'speakEnd' })
  audioBus.stop()
  set({ generating: false, requestId: '', groupSpeaker: null })
}

/** 仅转发当前会话中需要显示的短摘录。关闭气泡后不会跨窗口传递回复正文。 */
function showStageReply(settings: AppSettings, name: string, content: string): void {
  if (!settings.live2d.bubbleEnabled) return
  const text = content.trim()
  if (!text) return
  const chars = Array.from(text.slice(0, 260))
  const excerpt = chars.length > 120 ? chars.slice(0, 119).join('') + '…' : text
  live2dBus.emit({ type: 'say', name, text: excerpt })
  if (settings.live2d.petEnabled) window.yuki.pet.toPet({ kind: 'say', text: excerpt, name })
}

/** 用指定角色的音色把一条群聊发言合成并播放（串行，避免几个人抢同一路音频） */
async function speakGroupTurn(
  get: () => AppState,
  set: (p: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void,
  session: ChatSession,
  msg: ChatMessage,
  card: CharacterCard
): Promise<void> {
  const st = get()
  const cfg = st.settings.tts
  const voice = st.voiceFor(card)
  const splitter = new SentenceSplitter(cfg)
  const segs = [...splitter.feed(msg.content), ...splitter.flush()]
    .map((x) => cleanForTTS(x, cfg))
    .filter((x) => x && /[\p{L}\p{N}]/u.test(x))
  if (!segs.length) return
  set((s) => ({ ttsBusy: s.ttsBusy + 1 }))
  const group = 'group-' + msg.id
  const clips: { url: string; duration: number; text: string }[] = []
  try {
    for (let i = 0; i < segs.length; i++) {
      const r = await window.yuki.tts.synth({ text: segs[i], voice, cfg, seq: i, group })
      if (r.ok) clips.push({ url: r.url, duration: r.duration, text: r.text })
    }
  } finally {
    set((s) => ({ ttsBusy: Math.max(0, s.ttsBusy - 1) }))
  }
  if (!clips.length) return
  attachVoice(get, set, session.id, msg.id, clips)
  live2dBus.emit({ type: 'react', text: msg.content, force: true })
  // audioBus.play 只等到「第一片开始播」就返回；这里按总时长把这一句串住，
  // 否则下一个角色会立刻抢话，「谁说话谁上台」也就看不出来了
  void audioBus.play(msg.id, clips)
  const total = clips.reduce((n, c) => n + (c.duration || 0), 0)
  await new Promise<void>((r) => setTimeout(r, Math.min(120000, Math.max(600, total * 1000))))
}

export function emotionMotionCandidates(emotion: string): string[] {
  return EMOTION_MOTION[emotion] || EMOTION_MOTION.neutral
}

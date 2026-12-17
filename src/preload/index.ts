import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { SceneLibraryState } from '../shared/scenes'
import type { ChromeAction, ChromePlacement, ChromeSnapshot } from '../shared/chrome'
import type {
  AgentConfig,
  AppSettings,
  CharacterCard,
  ChatSession,
  Live2DModelMeta,
  LLMConfig,
  ProbeResult,
  SynthResult,
  TTSConfig,
  TTSDetectResult,
  VoicePreset,
  StoryboardProject,
  DshUpdateState,
  DshWebState
} from '../shared/types'
import type { SkillInfo, SkillInstallResult, SkillKind } from '../shared/skills'

type Unsub = () => void

function on(channel: string, cb: (payload: any) => void): Unsub {
  const handler = (_e: unknown, payload: any): void => cb(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api = {
  // ------------------------------ 窗口 ------------------------------------
  win: {
    minimize: (): void => ipcRenderer.send('win:minimize'),
    maximize: (): void => ipcRenderer.send('win:maximize'),
    close: (): void => ipcRenderer.send('win:close'),
    isMaximized: (): Promise<boolean> => ipcRenderer.invoke('win:isMaximized'),
    edgeChrome: (expanded: boolean, keyboard = false): Promise<ChromePlacement> => ipcRenderer.invoke('win:edgeChrome', expanded, keyboard),
    onState: (cb: (s: { maximized: boolean }) => void): Unsub => on('win:state', cb),
    focusMain: (): void => ipcRenderer.send('main:focus')
  },

  chrome: {
    ready: (): Promise<ChromeSnapshot | null> => ipcRenderer.invoke('chrome:ready'),
    present: (): void => ipcRenderer.send('chrome:present'),
    publish: (snapshot: ChromeSnapshot): void => ipcRenderer.send('chrome:snapshot', snapshot),
    action: (action: ChromeAction): void => ipcRenderer.send('chrome:action', action),
    onAction: (cb: (action: ChromeAction) => void): Unsub => on('chrome:action', cb),
    onSnapshot: (cb: (snapshot: ChromeSnapshot) => void): Unsub => on('chrome:snapshot', cb),
    onPlacement: (cb: (placement: ChromePlacement) => void): Unsub => on('chrome:placement', cb)
  },

  // ------------------------------ 存储 ------------------------------------
  store: {
    getSettings: (): Promise<AppSettings> => ipcRenderer.invoke('store:getSettings'),
    saveSettings: (patch: Partial<AppSettings>): Promise<AppSettings> =>
      ipcRenderer.invoke('store:saveSettings', patch),
    onSettingsChanged: (cb: (s: AppSettings) => void): Unsub => on('store:settingsChanged', cb),
    getCharacters: (): Promise<CharacterCard[]> => ipcRenderer.invoke('store:getCharacters'),
    saveCharacters: (list: CharacterCard[]): Promise<CharacterCard[]> =>
      ipcRenderer.invoke('store:saveCharacters', list),
    onCharactersChanged: (cb: (l: CharacterCard[]) => void): Unsub => on('store:charactersChanged', cb),
    listSessions: (): Promise<ChatSession[]> => ipcRenderer.invoke('store:listSessions'),
    saveSession: (s: ChatSession): Promise<ChatSession> => ipcRenderer.invoke('store:saveSession', s),
    deleteSession: (id: string): Promise<boolean> => ipcRenderer.invoke('store:deleteSession', id)
  },

  // ------------------------------ 大模型 ----------------------------------
  llm: {
    chat: (payload: {
      requestId: string
      config: LLMConfig
      messages: { role: string; content: string }[]
    }): Promise<{ ok: boolean; aborted?: boolean }> => ipcRenderer.invoke('llm:chat', payload),
    abort: (requestId: string): void => ipcRenderer.send('llm:abort', requestId),
    onEvent: (cb: (e: { requestId: string; type: string; delta?: string; message?: string; ms?: number }) => void): Unsub =>
      on('llm:event', cb),
    models: (cfg: LLMConfig): Promise<{ ok: boolean; models: string[]; message: string }> =>
      ipcRenderer.invoke('llm:models', cfg),
    transcribe: (args: {
      audio: Uint8Array
      mime: string
      stt: unknown
      llm: LLMConfig
    }): Promise<{ ok: boolean; text: string; ms: number; error?: string }> =>
      ipcRenderer.invoke('stt:transcribe', args)
  },

  // ------------------------------ 群聊 ------------------------------------
  group: {
    members: (sessionId: string): Promise<string[]> => ipcRenderer.invoke('group:members', sessionId),
    invite: (args: {
      sessionId: string
      characterId: string
      hostId?: string
    }): Promise<{ ok: boolean; members: string[]; error?: string }> => ipcRenderer.invoke('group:invite', args),
    kick: (args: {
      sessionId: string
      characterId: string
    }): Promise<{ ok: boolean; members: string[]; error?: string }> => ipcRenderer.invoke('group:kick', args),
    abort: (requestId: string): void => ipcRenderer.send('group:abort', requestId),
    reply: (payload: {
      requestId: string
      config: LLMConfig
      user: string
      members: { id: string; name: string; persona: string; scenario?: string }[]
      history: { speaker: string; text: string }[]
    }): Promise<{ ok: boolean; turns: { speaker: string; text: string }[]; source: string; error?: string }> =>
      ipcRenderer.invoke('group:reply', payload)
  },

  // --------------------------- 运行时按需下载 ------------------------------
  runtime: {
    status: (): Promise<{
      mirror: string
      home: string
      parts: { id: string; label: string; installed: boolean; sizeMB: number; dir: string }[]
    }> => ipcRenderer.invoke('runtime:status'),
    ensure: (part: 'python' | 'latex'): Promise<{ ok: boolean; dir: string; entry: string; error?: string }> =>
      ipcRenderer.invoke('runtime:ensure', part),
    cancel: (part?: 'python' | 'latex'): void => ipcRenderer.send('runtime:cancel', part),
    setMirror: (url: string): Promise<unknown> => ipcRenderer.invoke('runtime:mirror', url),
    onProgress: (
      cb: (p: {
        part: string
        label: string
        phase: string
        received: number
        total: number
        percent: number
        message: string
      }) => void
    ): Unsub => on('runtime:progress', cb)
  },

  // ------------------------------ 语音合成 --------------------------------
  tts: {
    synth: (args: {
      text: string
      voice: VoicePreset
      cfg: TTSConfig
      seq?: number
      group?: string
    }): Promise<SynthResult> => ipcRenderer.invoke('tts:synth', args),
    /** Edge 神经语音（免配置在线 TTS） */
    edgeVoices: (): Promise<{ ok: boolean; voices: { name: string; shortName: string; gender: string; locale: string }[] }> =>
      ipcRenderer.invoke('tts:edgeVoices'),
    edgeProbe: (): Promise<{ ok: boolean; ms: number; message: string; gec: string }> =>
      ipcRenderer.invoke('tts:edgeProbe'),
    /** Edge 签名配置（会自动跟进微软的改动） */
    edgeSignStatus: (): Promise<any> => ipcRenderer.invoke('tts:edgeSignStatus'),
    edgeSignCheck: (): Promise<{ ok: boolean; message: string; status: any }> => ipcRenderer.invoke('tts:edgeSignCheck'),
    edgeSynth: (args: { text: string; cfg: TTSConfig }): Promise<SynthResult> =>
      ipcRenderer.invoke('tts:edgeSynth', args),
    gpuProbe: (cfg: TTSConfig): Promise<{ nvidia: string; torch: string; configDevice: string; ok: boolean }> =>
      ipcRenderer.invoke('tts:gpuProbe', cfg),
    gsvStart: (cfg: TTSConfig): Promise<{ ok: boolean; message: string; pid?: number }> =>
      ipcRenderer.invoke('tts:gsvStart', cfg),
    gsvStop: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('tts:gsvStop'),
    gsvStatus: (): Promise<{ running: boolean; pid: number; port: number; log: string[] }> =>
      ipcRenderer.invoke('tts:gsvStatus'),
    gsvWriteDevice: (cfg: TTSConfig, device: 'cuda' | 'cpu'): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke('tts:gsvWriteDevice', { cfg, device }),
    edgeToFile: (args: {
      text: string
      file: string
      voice: string
      rate?: number
      pitch?: number
    }): Promise<{ ok: boolean; file: string; duration: number; ms: number; error?: string }> =>
      ipcRenderer.invoke('tts:edgeToFile', args),
    synthStream: (args: {
      text: string
      voice: VoicePreset
      cfg: TTSConfig
      streamId: string
      seq?: number
      group?: string
    }): Promise<SynthResult> => ipcRenderer.invoke('tts:synthStream', args),
    onStreamStart: (cb: (e: { streamId: string; sampleRate: number }) => void): Unsub => on('tts:streamStart', cb),
    onPcm: (cb: (e: { streamId: string; pcm: Uint8Array }) => void): Unsub => on('tts:pcm', cb),
    /** 流式会话里缓存命中的片段：直接给 WAV 地址，渲染层解码后按同一时间轴排期 */
    onStreamClip: (cb: (e: { streamId: string; url: string; duration: number }) => void): Unsub =>
      on('tts:streamClip', cb),
    onStreamEnd: (cb: (e: { streamId: string; ok: boolean; duration?: number; cached?: boolean }) => void): Unsub =>
      on('tts:streamEnd', cb),
    setWeights: (args: { cfg: TTSConfig; kind: 'gpt' | 'sovits'; path: string }): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke('tts:setWeights', args),
    /** api_v2：直接设置服务端参考音频 */
    setReferAudio: (args: { cfg: TTSConfig; path: string }): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke('tts:setReferAudio', args),
    /** 旧版 api.py：POST /set_model 热切换权重 */
    setModel: (args: { cfg: TTSConfig; gpt: string; sovits: string }): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke('tts:setModel', args),
    /** 探测权重版本与真实采样率 */
    detect: (args: { voice: VoicePreset; cfg: TTSConfig }): Promise<TTSDetectResult> =>
      ipcRenderer.invoke('tts:detect', args),
    control: (args: { cfg: TTSConfig; command: 'restart' | 'exit' }): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke('tts:control', args),
    probe: (cfg: TTSConfig): Promise<ProbeResult> => ipcRenderer.invoke('tts:probe', cfg),
    warmup: (args: { voice: VoicePreset; cfg: TTSConfig }): Promise<SynthResult> =>
      ipcRenderer.invoke('tts:warmup', args),
    changeRefer: (args: { voice: VoicePreset; cfg: TTSConfig }): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke('tts:changeRefer', args),
    cancelGroup: (group: string): void => ipcRenderer.send('tts:cancelGroup', group),
    clearCache: (): Promise<{ ok: boolean; removed: number }> => ipcRenderer.invoke('tts:clearCache'),
    cacheInfo: (): Promise<{ count: number; sizeMB: number }> => ipcRenderer.invoke('tts:cacheInfo')
  },

  // ------------------------------ 模型库 ----------------------------------
  models: {
    coreStatus: (): Promise<{ cubism2: boolean; cubism4: boolean; legacy: boolean; purism: boolean }> => ipcRenderer.invoke('models:coreStatus'),
    installCore: (): Promise<{ canceled?: boolean; installed?: string[]; error?: string }> => ipcRenderer.invoke('models:installCore'),
    list: (): Promise<Live2DModelMeta[]> => ipcRenderer.invoke('models:list'),
    importDialog: (): Promise<any> => ipcRenderer.invoke('models:importDialog'),
    importFolderDialog: (): Promise<any> => ipcRenderer.invoke('models:importFolderDialog'),
    importPath: (p: string): Promise<any> => ipcRenderer.invoke('models:importPath', p),
    remove: (id: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('models:delete', id),
    rename: (id: string, name: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('models:rename', { id, name }),
    reveal: (id: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('models:reveal', id),
    saveThumb: (id: string, dataUrl: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('models:saveThumb', { id, dataUrl }),
    rootDir: (): Promise<string> => ipcRenderer.invoke('models:rootDir')
  },

  // ------------------------------ 桌面挂件 --------------------------------
  pet: {
    enable: (on_: boolean): Promise<{ ok: boolean }> => ipcRenderer.invoke('pet:enable', on_),
    close: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('pet:close'),
    toggleVisible: (): Promise<{ visible: boolean }> => ipcRenderer.invoke('pet:toggleVisible'),
    mode: (): Promise<'overlay' | 'window'> => ipcRenderer.invoke('pet:mode'),
    recreate: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('pet:recreate'),
    applyLayer: (layer: 'top' | 'desktop'): void => ipcRenderer.send('pet:applyLayer', layer),
    dragStart: (): void => ipcRenderer.send('pet:dragStart'),
    dragEnd: (): void => ipcRenderer.send('pet:dragEnd'),
    scaleWindow: (factor: number): Promise<{ w: number; h: number } | null> =>
      ipcRenderer.invoke('pet:scaleWindow', factor),
    setWindowSize: (width: number, height: number): void =>
      ipcRenderer.send('pet:setWindowSize', { width, height }),
    /** 独立小窗：把窗口贴到模型外面，避免透明画布裁掉模型 */
    hug: (r: { x: number; y: number; w: number; h: number; pad?: number; padTop?: number }): void =>
      ipcRenderer.send('pet:hug', r),
    setIgnoreMouse: (ignore: boolean): void => ipcRenderer.send('pet:setIgnoreMouse', ignore),
    setAlwaysOnTop: (v: boolean): void => ipcRenderer.send('pet:setAlwaysOnTop', v),
    bounds: (): Promise<{ x: number; y: number; width: number; height: number }> =>
      ipcRenderer.invoke('pet:bounds'),
    startCursor: (hz = 60): void => ipcRenderer.send('cursor:start', hz),
    stopCursor: (): void => ipcRenderer.send('cursor:stop'),
    onCursor: (cb: (p: { x: number; y: number; sw: number; sh: number }) => void): Unsub => on('cursor:point', cb),
    pushLipSync: (v: number): void => ipcRenderer.send('lipsync:push', v),
    onLipSync: (cb: (v: number) => void): Unsub => on('lipsync:value', cb),
    pushFace: (p: unknown): void => ipcRenderer.send('face:push', p),
    onFace: (cb: (p: any) => void): Unsub => on('face:value', cb),
    toMain: (payload: unknown): void => ipcRenderer.send('pet:toMain', payload),
    toPet: (payload: unknown): void => ipcRenderer.send('main:toPet', payload),
    onFromPet: (cb: (p: any) => void): Unsub => on('pet:message', cb),
    onFromMain: (cb: (p: any) => void): Unsub => on('main:message', cb)
  },

  // ------------------------------ Agent -----------------------------------
  agent: {
    start: (args: {
      taskId: string
      prompt: string
      history?: { role: string; content: string }[]
      cfg: AgentConfig
      llm: LLMConfig
      sessionKey?: string
    }): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('agent:start', args),
    /** 工作区文件树（一层） */
    list: (args: { workspace: string; path: string }): Promise<{ ok: boolean; entries: { name: string; dir: boolean; size: number }[]; error?: string }> =>
      ipcRenderer.invoke('agent:list', args),
    /** Harness 自己配置里的默认模型与候选模型名 */
    dshModels: (): Promise<{ provider: string; model: string; reasoningEffort: string; models: string[] }> => ipcRenderer.invoke('agent:dshModels'),
    abort: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('agent:abort'),
    approve: (ok: boolean): Promise<{ ok: boolean }> => ipcRenderer.invoke('agent:approve', { ok }),
    chooseWorkspace: (): Promise<string> => ipcRenderer.invoke('agent:chooseWorkspace'),
    peek: (args: { workspace: string; path: string }): Promise<{ ok: boolean; text: string }> =>
      ipcRenderer.invoke('agent:peek', args),
    isRunning: (): Promise<{ running: boolean; taskId: string }> => ipcRenderer.invoke('agent:isRunning'),
    /** 检测本机的 Codex CLI */
    probeCodex: (cfg: AgentConfig): Promise<{ ok: boolean; path: string; version: string; message: string }> =>
      ipcRenderer.invoke('agent:probeCodex', cfg),
    codexPath: (cfg: AgentConfig): Promise<{ path: string }> => ipcRenderer.invoke('agent:codexPath', cfg),
    onEvent: (cb: (e: any) => void): Unsub => on('agent:event', cb)
  },

  // ------------------------------ 悬浮输入框 -------------------------------
  input: {
    toggle: (): Promise<{ visible: boolean }> => ipcRenderer.invoke('input:toggle'),
    show: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('input:show'),
    close: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('input:close'),
    /** 恢复成「单独输入框」的默认尺寸与位置 */
    resetLayout: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('input:resetLayout'),
    /** 打开抽屉时把窗口撑到足够高 */
    ensureHeight: (min: number): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('input:ensureHeight', { min }),
    /** 抽屉收起时回到紧凑高度 */
    shrink: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('input:shrink'),
    send: (text: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('input:send', { text }),
    bounds: (): Promise<{ x: number; y: number; width: number; height: number } | null> =>
      ipcRenderer.invoke('input:bounds'),
    noteRead: (): Promise<{ ok: boolean; text: string; path: string; error?: string }> =>
      ipcRenderer.invoke('input:noteRead'),
    noteWrite: (text: string): Promise<{ ok: boolean; path: string; error?: string }> =>
      ipcRenderer.invoke('input:noteWrite', { text }),
    setNotePath: (path: string): Promise<{ ok: boolean; path: string }> =>
      ipcRenderer.invoke('input:notePath', { path }),
    revealNote: (): Promise<{ ok: boolean; path: string }> => ipcRenderer.invoke('input:revealNote'),
    saveShot: (dataUrl: string, name?: string): Promise<{ ok: boolean; url?: string; path?: string; error?: string }> =>
      ipcRenderer.invoke('input:saveShot', { dataUrl, name }),
    shotInfo: (): Promise<{ dir: string }> => ipcRenderer.invoke('input:shotInfo'),
    openDir: (kind: 'clip' | 'shot' | 'note'): Promise<{ ok: boolean; dir: string; message?: string }> =>
      ipcRenderer.invoke('input:openDir', kind),
    onState: (cb: (p: { collapsed: boolean; cfg: AppSettings['input'] }) => void): Unsub => on('input:state', cb),
    /** 主进程要求切抽屉（截图历史快捷键等） */
    onTab: (cb: (p: { tab: string }) => void): Unsub => on('input:tab', cb),
    onError: (cb: (p: { message: string }) => void): Unsub => on('input:error', cb),
    /** 窗口被快捷键唤起并拿到焦点 → 渲染层把光标放进输入框 */
    onFocus: (cb: (p: { at: number }) => void): Unsub => on('input:focus', cb),
    /** 主窗口用：接收悬浮输入框发来的内容 */
    onSend: (cb: (p: { text: string }) => void): Unsub => on('input:send', cb)
  },

  // ------------------------------ 剪贴板历史 -------------------------------
  clip: {
    list: (): Promise<{ entries: any[] }> => ipcRenderer.invoke('clip:list'),
    search: (q: string, kind: string): Promise<{ entries: any[] }> => ipcRenderer.invoke('clip:search', { q, kind }),
    copy: (id: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('clip:copy', { id }),
    remove: (id: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('clip:delete', { id }),
    clear: (): Promise<{ ok: boolean; removed: number }> => ipcRenderer.invoke('clip:clear'),
    pin: (id: string, pinned: boolean): Promise<{ ok: boolean }> => ipcRenderer.invoke('clip:pin', { id, pinned }),
    info: (): Promise<{ dir: string; count: number; sizeMB: number; limit: number }> => ipcRenderer.invoke('clip:info'),
    setDir: (dir: string, migrate: boolean): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke('clip:setDir', { dir, migrate }),
    setLimit: (limit: number): Promise<{ ok: boolean }> => ipcRenderer.invoke('clip:setLimit', { limit }),
    imageDataUrl: (id: string): Promise<{ ok: boolean; dataUrl: string }> =>
      ipcRenderer.invoke('clip:imageDataUrl', { id }),
    add: (payload: { text?: string; html?: string; imageDataUrl?: string; kind?: string }): Promise<{ ok: boolean; id?: string }> =>
      ipcRenderer.invoke('clip:add', payload),
    onChanged: (cb: (p: { entries: any[] }) => void): Unsub => on('clip:changed', cb)
  },

  // ------------------------------ 截图 / 贴图 ------------------------------
  shot: {
    begin: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('shot:begin'),
    finish: (payload: {
      dataUrl: string
      width: number
      height: number
    }): Promise<{ ok: boolean; url?: string; error?: string }> => ipcRenderer.invoke('shot:finish', payload),
    cancel: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('shot:cancel'),
    sticker: (dataUrl: string, width: number, height: number): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('shot:sticker', { dataUrl, width, height }),
    closeSticker: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('shot:closeSticker'),
    /** 贴图上滚轮缩放 */
    stickerZoom: (delta: number): Promise<{ ok: boolean; scale?: number }> =>
      ipcRenderer.invoke('shot:stickerZoom', { delta }),
    /** 贴图窗自己拖动 / 悬停时激活 */
    stickerMove: (x: number, y: number): void => ipcRenderer.send('shot:stickerMove', { x, y }),
    stickerFocus: (): void => ipcRenderer.send('shot:stickerFocus'),
    copySticker: (dataUrl: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('shot:copySticker', { dataUrl }),
    onImage: (cb: (p: { dataUrl?: string; url?: string; width: number; height: number }) => void): Unsub =>
      on('shot:image', cb),
    /** 覆盖层：常驻桌面直播流的源 id */
    onSource: (cb: (p: { id: string }) => void): Unsub => on('shot:source', cb),
    /** 覆盖层：立刻用直播流抓一帧 */
    onGrab: (cb: () => void): Unsub => on('shot:grab', cb),
    /** 覆盖层：抓帧结果 */
    grabbed: (ok: boolean): void => ipcRenderer.send('shot:grabbed', ok),
    /** 覆盖层：直播流是否就绪 */
    liveReady: (ok: boolean): void => ipcRenderer.send('shot:liveReady', ok),
    onSticker: (cb: (p: { dataUrl: string; width: number; height: number; hint?: string }) => void): Unsub =>
      on('sticker:image', cb),
    /** 截图历史 */
    history: (): Promise<{ entries: { name: string; url: string; size: number; mtime: number }[] }> =>
      ipcRenderer.invoke('shot:history'),
    historyClear: (): Promise<{ ok: boolean; removed: number }> => ipcRenderer.invoke('shot:historyClear'),
    historyDelete: (name: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('shot:historyDelete', { name }),
    historyCopy: (name: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('shot:historyCopy', { name }),
    historySticker: (name: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('shot:historySticker', { name }),
    historyReveal: (name: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('shot:historyReveal', { name }),
    onResult: (
      cb: (p: { url: string; dataUrl: string; width: number; height: number; path: string }) => void
    ): Unsub => on('shot:result', cb)
  },

  // ------------------------------ DeepSeek Harness ------------------------
  dsh: {
    status: (): Promise<{
      available: boolean
      running: boolean
      version: string
      source: string
      message: string
      workspace: string
      nodePath: string
      nodeKind: 'bundled' | 'system' | 'electron'
      provider: string
      model: string
      sizeMB: number
      root: string
    }> => ipcRenderer.invoke('dsh:status'),
    versions: (): Promise<{ latest: string; preview?: string; versions: string[]; error?: string; registry?: string }> =>
      ipcRenderer.invoke('dsh:versions'),
    install: (version?: string): Promise<{ ok: boolean; message: string; version: string; status: any }> =>
      ipcRenderer.invoke('dsh:install', { version: version || '' }),
    restart: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('dsh:restart'),
    /** 安装 / 更新状态（主进程维护，切页面、重启界面都不会丢） */
    updateState: (): Promise<DshUpdateState> => ipcRenderer.invoke('dsh:updateState'),
    onUpdateState: (cb: (s: DshUpdateState) => void): Unsub => on('dsh:updateState', cb),
    checkUpdate: (): Promise<DshUpdateState> => ipcRenderer.invoke('dsh:checkUpdate'),
    cancelInstall: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('dsh:cancelInstall'),
    /** 切换到已经装好的某个版本（回退用） */
    useVersion: (version: string): Promise<{ ok: boolean; message: string; version: string; status: any }> =>
      ipcRenderer.invoke('dsh:useVersion', version),
    /** 内嵌的 Harness 官方界面 */
    web: {
      state: (): Promise<DshWebState> => ipcRenderer.invoke('dshweb:state'),
      start: (): Promise<DshWebState> => ipcRenderer.invoke('dshweb:start'),
      restart: (): Promise<DshWebState> => ipcRenderer.invoke('dshweb:restart'),
      stop: (): Promise<DshWebState> => ipcRenderer.invoke('dshweb:stop'),
      openExternal: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('dshweb:openExternal'),
      onState: (cb: (s: DshWebState) => void): Unsub => on('dshweb:state', cb)
    },
    /** 取消正在进行的智能体任务 */
    cancel: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('dsh:cancel'),
    openRoot: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('dsh:openRoot'),
    chooseRepo: (): Promise<{ ok: boolean; dir?: string; message?: string; version?: string }> =>
      ipcRenderer.invoke('dsh:chooseRepo'),
    run: (prompt: string, key?: string): Promise<{
      ok: boolean
      sessionId: string
      text: string
      events: any[]
      ms: number
      error?: string
    }> => ipcRenderer.invoke('dsh:run', { prompt, key }),
    onEvent: (cb: (e: any) => void): Unsub => on('dsh:event', cb),
    /** 结构化自检：Runtime / Profile / Harness / Model / Manim / FFmpeg */
    diagnostics: (
      deep: boolean
    ): Promise<{
      at: number
      items: { name: string; status: 'PASS' | 'FAIL' | 'SKIP'; detail: string; ms?: number }[]
      env: Record<string, string>
    }> => ipcRenderer.invoke('dsh:diagnostics', deep),
    onInstallLog: (cb: (p: { line: string }) => void): Unsub => on('dsh:installLog', cb),
    /** 当前 DSH profile 与已装插件 */
    profiles: (): Promise<{ profiles: string[]; active: string; dir: string; plugins: string[] }> =>
      ipcRenderer.invoke('dsh:profiles'),
    /** 确保存在可用的 sdk profile（从 web profile 派生，禁用 webserver） */
    ensureProfile: (): Promise<{ ok: boolean; created: boolean; message: string }> =>
      ipcRenderer.invoke('dsh:ensureProfile'),
    plugins: (): Promise<{ ok: boolean; message: string; plugins: string[] }> => ipcRenderer.invoke('dsh:plugins'),
    addPlugin: (name: string): Promise<{ ok: boolean; message: string; plugins: string[] }> =>
      ipcRenderer.invoke('dsh:addPlugin', name),
    removePlugin: (name: string): Promise<{ ok: boolean; message: string; plugins: string[] }> =>
      ipcRenderer.invoke('dsh:removePlugin', name)
  },

  // ------------------------------ 教学模式 --------------------------------
  teach: {
    lessons: (): Promise<import('../shared/lessonFiles').LessonFile[]> => ipcRenderer.invoke('teach:lessons'),
    saveCourse: (): Promise<'saved' | 'canceled' | 'missing'> => ipcRenderer.invoke('teach:saveCourse'),
    env: (): Promise<{
      ok: boolean
      python: string
      source: string
      version: string
      ffmpeg: boolean
      latex: boolean
      message: string
      venvDir: string
    }> => ipcRenderer.invoke('teach:env'),
    installManim: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('teach:installManim'),
    list: (): Promise<any[]> => ipcRenderer.invoke('teach:list'),
    get: (id: string): Promise<any> => ipcRenderer.invoke('teach:get', id),
    create: (question: string, brief?: string): Promise<any> =>
      ipcRenderer.invoke('teach:new', { question, brief: brief || '' }),
    remove: (id: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('teach:delete', id),
    save: (project: any): Promise<any> => ipcRenderer.invoke('teach:save', project),
    generate: (id: string, brief?: string): Promise<{ ok: boolean; project: any; error?: string }> =>
      ipcRenderer.invoke('teach:generate', { id, brief }),
    render: (id: string): Promise<{ ok: boolean; project: any; error?: string }> =>
      ipcRenderer.invoke('teach:render', { id }),
    openFolder: (id: string): Promise<{ ok: boolean; dir: string }> => ipcRenderer.invoke('teach:openFolder', id),
    rename: (id: string, title: string): Promise<{ ok: boolean; project?: any }> =>
      ipcRenderer.invoke('teach:rename', { id, title }),
    chooseDir: (): Promise<string> => ipcRenderer.invoke('teach:chooseDir'),
    batch: (
      items: string[],
      brief?: string,
      outDir?: string
    ): Promise<{ ok: boolean; results: { id: string; title: string; ok: boolean; video: string }[] }> =>
      ipcRenderer.invoke('teach:batch', { items, brief: brief || '', outDir: outDir || '' }),
    batchStop: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('teach:batchStop'),
    onBatch: (
      cb: (e: { index: number; total: number; phase: string; message: string; ok?: boolean; video?: string }) => void
    ): Unsub => on('teach:batch', cb),
    readScene: (id: string): Promise<{ ok: boolean; code: string }> => ipcRenderer.invoke('teach:readScene', id),
    writeScene: (id: string, code: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('teach:writeScene', { id, code }),
    root: (): Promise<string> => ipcRenderer.invoke('teach:root'),
    /** 取消正在生成的脚本 */
    cancel: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('teach:cancel'),
    onProgress: (cb: (p: any) => void): Unsub => on('teach:progress', cb),
    onLog: (cb: (p: { line: string }) => void): Unsub => on('teach:log', cb)
  },

  // ------------------------------ Skill 库 --------------------------------
  skills: {
    list: (): Promise<{ skills: SkillInfo[]; root: string; dshDir: string }> => ipcRenderer.invoke('skills:list'),
    installDialog: (kind: 'dir' | 'file'): Promise<SkillInstallResult & { canceled?: boolean }> =>
      ipcRenderer.invoke('skills:installDialog', kind),
    installPaths: (paths: string[]): Promise<SkillInstallResult> => ipcRenderer.invoke('skills:installPaths', paths),
    installUrl: (url: string): Promise<SkillInstallResult> => ipcRenderer.invoke('skills:installUrl', url),
    remove: (id: string): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('skills:remove', id),
    setEnabled: (id: string, on: boolean): Promise<{ ok: boolean }> => ipcRenderer.invoke('skills:setEnabled', { id, on }),
    setKind: (id: string, kind: SkillKind): Promise<{ ok: boolean }> => ipcRenderer.invoke('skills:setKind', { id, kind }),
    read: (id: string, path?: string): Promise<string> => ipcRenderer.invoke('skills:read', { id, path }),
    open: (id?: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('skills:open', id),
    sync: (): Promise<{ synced: number; removed: number }> => ipcRenderer.invoke('skills:sync'),
    /** 拖进来的文件 → 本地路径（Electron 32 起 File.path 已移除，只能这样取） */
    pathForFile: (f: File): string => {
      try {
        return webUtils.getPathForFile(f)
      } catch {
        return ''
      }
    }
  },

  // ------------------------------ 漫剧分镜 --------------------------------
  storyboard: {
    models: (): Promise<{ id: string; label: string; hint: string }[]> => ipcRenderer.invoke('sb:models'),
    summaries: (): Promise<import('../shared/storyboardFormat').StorySummary[]> => ipcRenderer.invoke('sb:summaries'),
    sample: (): Promise<StoryboardProject> => ipcRenderer.invoke('sb:sample'),
    list: (): Promise<StoryboardProject[]> => ipcRenderer.invoke('sb:list'),
    get: (id: string): Promise<StoryboardProject | null> => ipcRenderer.invoke('sb:get', id),
    create: (init?: Partial<StoryboardProject>): Promise<StoryboardProject> => ipcRenderer.invoke('sb:new', init),
    save: (p: StoryboardProject): Promise<StoryboardProject | null> => ipcRenderer.invoke('sb:save', p),
    remove: (id: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('sb:delete', id),
    duplicate: (id: string): Promise<StoryboardProject | null> => ipcRenderer.invoke('sb:duplicate', id),
    run: (id: string, instruction?: string): Promise<{ ok: boolean; project: StoryboardProject | null; error?: string }> =>
      ipcRenderer.invoke('sb:run', { id, instruction: instruction || '' }),
    cancel: (id: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('sb:cancel', id),
    restore: (id: string, index: number): Promise<StoryboardProject | null> => ipcRenderer.invoke('sb:restore', { id, index }),
    exportAs: (id: string, kind: import('../shared/storyboardFormat').StoryExportKind): Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }> =>
      ipcRenderer.invoke('sb:export', { id, kind }),
    onProgress: (cb: (p: { id: string; kind: string; text: string }) => void): Unsub => on('sb:progress', cb)
  },

  // ------------------------------ 杂项 ------------------------------------
  sys: {
    pushState: (payload: unknown): void => ipcRenderer.send('state:push', payload),
    onState: (cb: (p: any) => void): Unsub => on('state:sync', cb),
    saveImage: (dataUrl: string, ext = 'png'): Promise<{ ok: boolean; url?: string }> =>
      ipcRenderer.invoke('asset:saveImage', { dataUrl, ext }),
    importImage: (title?: string): Promise<{ ok: boolean; url?: string; canceled?: boolean; error?: string }> =>
      ipcRenderer.invoke('asset:importImage', { title }),
    openFile: (args: { title?: string; filters?: any[]; multi?: boolean }): Promise<{ canceled: boolean; paths: string[] }> =>
      ipcRenderer.invoke('dialog:openFile', args),
    saveText: (args: { title?: string; defaultName?: string; content: string }): Promise<{ ok: boolean; path?: string }> =>
      ipcRenderer.invoke('dialog:saveText', args),
    readText: (args: { title?: string }): Promise<{ ok: boolean; content: string; path?: string }> =>
      ipcRenderer.invoke('dialog:readText', args),
    openExternal: (url: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('shell:openExternal', url),
    openPath: (p: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('shell:openPath', p),
    info: (): Promise<Record<string, string>> => ipcRenderer.invoke('app:info'),
    relaunch: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('app:relaunch'),
    getAutoLaunch: (): Promise<{ enabled: boolean }> => ipcRenderer.invoke('app:getAutoLaunch'),
    setAutoLaunch: (on: boolean): Promise<{ ok: boolean }> => ipcRenderer.invoke('app:setAutoLaunch', on)
  },

  scenes: {
    list: (): Promise<SceneLibraryState> => ipcRenderer.invoke('scenes:list'),
    importFiles: (): Promise<SceneLibraryState> => ipcRenderer.invoke('scenes:importFiles'),
    addUrl: (url: string, title?: string): Promise<SceneLibraryState> => ipcRenderer.invoke('scenes:addUrl', url, title),
    rename: (id: string, title: string): Promise<SceneLibraryState> => ipcRenderer.invoke('scenes:rename', id, title),
    remove: (id: string): Promise<SceneLibraryState> => ipcRenderer.invoke('scenes:remove', id),
    select: (id: string): Promise<SceneLibraryState> => ipcRenderer.invoke('scenes:select', id),
    exportFile: (id: string): Promise<boolean> => ipcRenderer.invoke('scenes:exportFile', id),
    setSuspended: (id: number, suspended: boolean): Promise<void> => ipcRenderer.invoke('scenes:setSuspended', id, suspended),
    onVisibility: (cb: (state: { webContentsId: number; hidden: boolean }) => void): Unsub => on('scenes:visibility', cb)
  },
  data: {
    info: (): Promise<{
      current: string
      defaultDir: string
      isCustom: boolean
      sizeMB: number
      items: { name: string; sizeMB: number }[]
      portable: boolean
      appDir: string
      homeDir: string
    }> => ipcRenderer.invoke('data:info'),
    choose: (): Promise<string> => ipcRenderer.invoke('data:choose'),
    set: (dir: string, migrate: boolean): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke('data:set', { dir, migrate }),
    reset: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('data:reset'),
    /** 把数据搬到软件所在目录（便携模式） */
    usePortable: (migrate: boolean): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke('data:usePortable', migrate),
    backup: (): Promise<{ ok: boolean; path?: string; count?: number; canceled?: boolean; error?: string }> =>
      ipcRenderer.invoke('data:backup'),
    restore: (): Promise<{ ok: boolean; count?: number; canceled?: boolean; error?: string }> =>
      ipcRenderer.invoke('data:restore')
  }
}

export type YukiApi = typeof api

contextBridge.exposeInMainWorld('yuki', api)

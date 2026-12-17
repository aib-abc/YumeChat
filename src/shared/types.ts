// ---------------------------------------------------------------------------
// YumeChat 全局类型定义（主进程 / 预加载 / 渲染进程共享）
// ---------------------------------------------------------------------------

export type ThemeName =
  | 'neon'
  | 'sakura'
  | 'mint'
  | 'violet'
  | 'ember'
  | 'yuru'
  | 'greenhouse'
  | 'aqua'
  | 'letter'
  | 'cyber'

export interface LLMConfig {
  baseUrl: string
  apiKey: string
  model: string
  temperature: number
  topP: number
  maxTokens: number
  presencePenalty: number
  frequencyPenalty: number
  stream: boolean
  extraHeaders: string
  extraBody: string
  contextTurns: number
}

export type TTSMode = 'legacy' | 'v2'
export type MediaType = 'wav' | 'ogg' | 'aac' | 'raw'

/** GPT-SoVITS 权重版本，决定采样率与可用参数 */
export type TTSModelVersion = 'auto' | 'v1' | 'v2' | 'v3' | 'v4' | 'v2Pro' | 'v2ProPlus'

/**
 * 流式模式（api_v2 的 streaming_mode）：
 *  1 = return_fragment，逐片段返回，质量最好（所有版本都支持）
 *  2 = 真·分块流式，质量略降，首字更快（仅 main 分支）
 *  3 = 定长分块流式，最快（仅 main 分支）
 */
export type TTSStreamingMode = 1 | 2 | 3

/** GPT-SoVITS api_v2.py（v2 / v3 / v4 / v2Pro）支持的推理参数 */
export interface TTSAdvancedV2 {
  textSplitMethod: string
  batchSize: number
  batchThreshold: number
  splitBucket: boolean
  parallelInfer: boolean
  repetitionPenalty: number
  fragmentInterval: number
  seed: number
  sampleSteps: number
  superSampling: boolean
  auxRefAudioPaths: string
  gptWeights: string
  sovitsWeights: string
  /** 流式模式等级 */
  streamingMode: TTSStreamingMode
  /** main 分支新增的分块参数 */
  overlapLength: number
  minChunkLength: number
}

/** 旧版 api.py 独有的高级参数 */
export interface TTSAdvancedLegacy {
  /** 辅助参考音频（音色融合），每行一个绝对路径 */
  inpRefs: string
  /** v3/v4 扩散步数 */
  sampleSteps: number
  /** v3 音频超分（24k→48k） */
  ifSr: boolean
  gptWeights: string
  sovitsWeights: string
}

/** 语音合成引擎 */
export type TTSEngine = 'gpt-sovits' | 'edge'

export interface TTSConfig {
  enabled: boolean
  /** gpt-sovits = 本地/自建服务；edge = 微软 Edge 神经语音（免配置、开箱即用） */
  engine: TTSEngine
  /** Edge 引擎的音色 */
  edgeVoice: string
  /** Edge 语速百分比 -100~100 */
  edgeRate: number
  /** Edge 音调偏移 Hz */
  edgePitch: number
  mode: TTSMode
  baseUrl: string
  autoPlay: boolean
  warmupOnStart: boolean
  cacheEnabled: boolean
  concurrency: number
  timeoutMs: number
  firstSegmentChars: number
  maxSegmentChars: number
  /**
   * 除首句外，每一段至少攒够这么多字才切分。
   * 太小会出现「『你好？』先合成先播，剩下的等半天」的割裂感；
   * 太大会让第一声变慢。配合 firstSegmentChars 一起调。
   */
  minSegmentChars: number
  sendAdvanced: boolean
  splitLongText: boolean
  cutPunc: string
  timeoutRetry: number
  skipActions: boolean
  skipParentheses: boolean
  stripMarkdown: boolean
  preloadAhead: number
  playbackRate: number
  volume: number
  /** v2 起支持：直接流式返回裸 PCM，边收边播，首字延迟最低 */
  streamPlayback: boolean
  streamSampleRate: number
  mediaType: MediaType
  /** 权重版本：决定采样率、可用参数与语种列表；auto 表示让软件探测 */
  modelVersion: TTSModelVersion
  v2: TTSAdvancedV2
  legacy: TTSAdvancedLegacy
  /** GPT-SoVITS 本地服务的启动/加速参数（CUDA 就是在这里开） */
  service: GsvServiceConfig
}

/** GPT-SoVITS 本地服务（api_v2.py）的启动参数 */
export interface GsvServiceConfig {
  /** GPT-SoVITS 仓库根目录（里面要有 api_v2.py） */
  dir: string
  /** 该仓库用的 python.exe；留空用 PATH 里的 python */
  python: string
  /** tts_infer.yaml 相对路径 */
  configFile: string
  host: string
  port: number
  /** 用 CUDA 启动（本质是给子进程设 CUDA_VISIBLE_DEVICES 并把 config 里的 device 改成 cuda） */
  gpuAccel: boolean
  /** 显卡序号 */
  gpuIndex: number
  /** 传给 api_v2.py 的额外参数（不同版本支持的不一样，例如 --half） */
  extraArgs: string
}

export interface VoicePreset {
  id: string
  name: string
  referWavPath: string
  promptText: string
  promptLang: string
  textLang: string
  speed: number
  topK: number
  topP: number
  temperature: number
}

export interface Live2DBinding {
  id: string
  hitArea: string
  motionGroup: string
  expression: string
  line: string
  soundFile: string
}

/**
 * 点击模型的行为：
 *  off    完全不响应点击
 *  motion 只播动作（含模型自带音效与绑定音效）
 *  voice  动作 + 台词（走 GPT-SoVITS，不打扰对话）
 *  chat   动作 + 让 AI 真的开口接话（会写进对话记录）
 */
export type TapBehavior = 'off' | 'motion' | 'voice' | 'chat'

export type TrackMode = 'none' | 'mouse' | 'face'
/** overlay = 全屏透明覆盖层；window = 只有模型大小的独立小窗 */
export type PetWindowMode = 'overlay' | 'window'
/** top = 永远压在所有窗口之上；desktop = 贴在桌面层，会被其它窗口遮挡 */
export type PetLayer = 'top' | 'desktop'

/** 文本 → 动作 / 表情 的映射规则 */
export interface MotionMapRule {
  id: string
  /** 关键词，逗号分隔；文本里出现就触发 */
  keywords: string
  /** 语义类型：happy / angry / shy / sad / surprised / sleepy / nod / shake / idle 或自定义 */
  kind: string
  /** 显式指定动作组；留空则按 kind 从模型动作里自动挑 */
  motion: string
  /** 显式指定表情；留空则按 kind 自动挑 */
  expression: string
  enabled: boolean
}

/** 额外模型层：主模型之外再叠的模型 */
export interface Live2DExtraModel {
  id: string
  modelId: string
  /** 画布相对坐标 0..1 */
  x: number
  y: number
  scale: number
  /** 角度 */
  rotation: number
  alpha: number
}

export interface Live2DSettings {
  modelId: string
  showInApp: boolean
  bubbleEnabled: boolean
  bubblePosition: 'top' | 'left' | 'right' | 'bottom'
  scale: number
  offsetX: number
  offsetY: number
  petEnabled: boolean
  petWindowMode: PetWindowMode
  petLayer: PetLayer
  petWinX: number
  petWinY: number
  petWinW: number
  petWinH: number
  petScale: number
  /** 独立小窗模式下模型自身的缩放（与 overlay 的 petScale 分开，互不影响） */
  petWinScale: number
  petX: number
  petY: number
  petLocked: boolean
  petOpacity: number
  petClickThrough: boolean
  petShowToolbar: boolean
  lipSyncEnabled: boolean
  mouthParam: string
  mouthGain: number
  mouthSmooth: number
  mouthMax: number
  mouthThreshold: number
  trackMode: TrackMode
  trackStrength: number
  faceMirror: boolean
  autoBlink: boolean
  breathing: boolean
  idleMotionGroup: string
  tapMotionEnabled: boolean
  /** 点击模型后的行为，见 TapBehavior */
  tapBehavior: TapBehavior
  bindings: Live2DBinding[]
  /** 按台词内容自动触发动作与表情 */
  autoMotionEnabled: boolean
  motionMap: MotionMapRule[]
  /** 主模型的旋转角度 */
  rotation: number
  /** 同时显示的其它模型 */
  extraModels: Live2DExtraModel[]
}

/** 角色专属舞台参数：留空 / null 表示跟随全局设置 */
export interface CharacterStage {
  modelId: string
  /** null = 跟随全局 */
  scale: number | null
  offsetX: number | null
  offsetY: number | null
  mouthParam: string
  idleMotionGroup: string
  /** 该角色自己的点击绑定；为空且 useGlobalBindings 时用全局绑定 */
  bindings: Live2DBinding[]
  useGlobalBindings: boolean
  tapBehavior: TapBehavior | ''
}

export interface LoreEntry {
  id: string
  keys: string
  content: string
  enabled: boolean
  constant: boolean
}

export interface CharacterCard {
  id: string
  name: string
  avatar: string
  color: string
  persona: string
  scenario: string
  greeting: string
  exampleDialog: string
  extraSystem: string
  tags: string[]
  voicePresetId: string
  /** 角色专属音色：非空时直接覆盖 voicePresetId 指向的预设 */
  voiceOverride?: VoicePreset | null
  modelId: string
  /** 角色专属舞台参数（缩放 / 位置 / 点击绑定等） */
  stage?: CharacterStage | null
  lorebook: LoreEntry[]
  createdAt: number
  updatedAt: number
}

export type Role = 'system' | 'user' | 'assistant'

export interface VoiceClip {
  url: string
  duration: number
  text: string
}

export interface ChatMessage {
  id: string
  role: Role
  content: string
  createdAt: number
  pending?: boolean
  error?: string
  voice?: VoiceClip[]
  emotion?: string
  tokens?: number
  /**
   * 群聊：这句话是哪个角色说的（角色 id）。
   * 单聊 / 用户消息留空，渲染层据此决定头像、名字、音色与 Live2D 模型。
   */
  speaker?: string
}

/** 群聊里的一次发言 */
export interface GroupTurn {
  /** 角色 id */
  speaker: string
  text: string
}

/** 群聊调度结果：model = 模型调度，fallback = 模型失败后的轮询降级 */
export interface GroupReplyResult {
  ok: boolean
  turns: GroupTurn[]
  source: 'model' | 'fallback'
  error?: string
}

export interface ChatSession {
  id: string
  characterId: string
  title: string
  messages: ChatMessage[]
  createdAt: number
  updatedAt: number
  /** 早期对话的摘要记忆 */
  summary?: string
  /** 已摘要到第几条消息（旧字段，保留兼容） */
  summarizedUpTo?: number
  /** 最后一条已摘要消息的 id（比下标可靠） */
  summarizedUpToId?: string
  pinned?: boolean
  /** 群聊会话：多个角色同场 */
  isGroup?: boolean
  /** 在场角色 id 列表，第 0 个为主持；老会话没有这个字段，读取时按单聊处理 */
  members?: string[]
}

export interface UserProfile {
  name: string
  persona: string
  avatar: string
}

/** 陪伴行为：空闲主动搭话、整点报时、启动问候 */
export interface CompanionConfig {
  idleChatEnabled: boolean
  idleMinutes: number
  idleOnlyWithPet: boolean
  idleMaxPerHour: number
  hourlyChime: boolean
  greetOnLaunch: boolean
  clickChat: boolean
}

/** 语音输入：任何 OpenAI 兼容的 /audio/transcriptions 服务 */
export interface SttConfig {
  enabled: boolean
  baseUrl: string
  apiKey: string
  model: string
  language: string
  autoSend: boolean
  prompt: string
}

/** 长对话自动摘要记忆 */
export interface MemoryConfig {
  enabled: boolean
  triggerMessages: number
  keepRecent: number
  maxChars: number
}

/** Agent 的执行后端：内置工具循环 / 本机 Codex CLI / 内置 DeepSeek Harness */
export type AgentBackend = 'builtin' | 'codex' | 'dsh'

/** Agent（类 Codex 的本地执行体）配置 */
export interface AgentConfig {
  enabled: boolean
  /** builtin = 内置工具循环；codex = 驱动本机安装的 Codex CLI */
  backend: AgentBackend
  /** Codex CLI 路径，留空自动在 PATH 里找 */
  codexPath: string
  /** Codex 使用的模型，留空用 CLI 自己的配置 */
  codexModel: string
  /** Codex 沙箱级别 */
  codexSandbox: 'read-only' | 'workspace-write' | 'danger-full-access'
  /** 传给 codex 的额外参数，按空格分隔 */
  codexArgs: string
  /** 允许 Agent 读写的项目根目录；空则不可执行任何文件操作 */
  workspace: string
  /** 只读工具（读文件 / 搜索 / 列目录）是否免确认 */
  autoApproveRead: boolean
  /** 允许写入与修改文件 */
  allowWrite: boolean
  /** 允许执行 shell 命令 */
  allowShell: boolean
  /** 单次任务的工具调用上限 */
  maxSteps: number
  /** 单条命令超时（毫秒） */
  shellTimeoutMs: number
  /** 空则复用「AI 接口」的模型 */
  model: string
  /** 追加到 Agent 系统提示词的内容 */
  systemExtra: string
  /** 每次工具调用前都要用户确认（更安全） */
  confirmEveryStep: boolean

  // ------------------------- DeepSeek Harness（backend = 'dsh'）-------------
  /** 指向 dsh 仓库根目录或已安装的 dsh 目录；留空用 YumeChat 托管或内置的运行时 */
  dshPath: string
  /** 启动 profile；默认 headless：纯核心，不挂 Web，不会和 DSH Web GUI 抢端口 */
  dshProfile: string
  /** 追加补丁文件，每行一个绝对路径；留空使用内置的 sdk-app 补丁 */
  dshExtraPatches: string
  /** 传给运行时的 provider 路由；留空交给 DSH 自己的配置 */
  dshProvider: string
  /** 传给运行时的模型；留空交给 DSH 自己的配置 */
  dshModel: string
  /** 推理强度：minimal / low / medium / high / max，留空用默认 */
  dshReasoningEffort: string
  /** 单次回复的最大输出 token */
  dshMaxTokens: number
  /** 初始化握手超时（毫秒）；冷启动要拉起整个运行时，别设太小 */
  dshInitTimeoutMs: number
  /** 单次任务超时（毫秒） */
  dshRequestTimeoutMs: number
  /** 每个教学项目/对话会话对应的 DSH session，避免上下文串味 */
  dshSessionMap: Record<string, string>
  /** Harness 有新版本时：auto = 后台自动装好（不影响正在用的版本）；notify = 只提醒；off = 不检查 */
  dshAutoUpdate: 'auto' | 'notify' | 'off'
  /** 更新通道：stable = npm 正式版（latest）；preview = 预览版（alpha / next） */
  dshChannel: 'stable' | 'preview'
  /** Agent 页视图：yuki = YumeChat 工作台；official = 内嵌的 Harness 官方界面 */
  dshView: 'yuki' | 'official'
  /** 官方界面服务端口（0 = 自动挑一个并记住） */
  dshWebPort: number
}

/** Harness 安装 / 更新的阶段（主进程 updater.ts 维护，所有窗口共享） */
export type DshUpdatePhase =
  | 'idle'
  | 'checking'
  | 'preparing'
  | 'downloading'
  | 'installing'
  | 'verifying'
  | 'switching'
  | 'done'
  | 'error'
  | 'cancelled'

export interface DshUpdateState {
  phase: DshUpdatePhase
  busy: boolean
  /** 正在安装 / 刚装好的版本 */
  target: string
  /** npm = 在线安装；bundled = 解压安装包内置的版本 */
  kind: '' | 'npm' | 'bundled'
  /** 这次是自动更新触发的 */
  auto: boolean
  startedAt: number
  finishedAt: number
  /** 已安装的包 / 总数（总数在依赖解析完之后才知道，之前是 0） */
  fetched: number
  expected: number
  /** 给人看的进度描述（解析中 / 已安装 N/M 个包） */
  progressText: string
  currentPkg: string
  message: string
  log: string[]
  error: string
  /** 检查结果 */
  latest: string
  preview: string
  checkedAt: number
  checkError: string
  /** 当前生效的运行时 */
  active: { version: string; source: string; root: string }
  installed: { version: string; source: string; current: boolean; ok: boolean }[]
  /** 按所选通道有可用的新版本（提醒模式下界面显示「有新版本」） */
  available: string
  npm: string
}

/** 内嵌的 Harness 官方界面服务（dsh web）状态 */
export interface DshWebState {
  phase: 'stopped' | 'starting' | 'running' | 'error'
  /** 带一次性令牌的入口地址（打开它会换成 Cookie 并跳到首页） */
  url: string
  /** 不带令牌的首页地址 */
  origin: string
  port: number
  version: string
  error: string
  log: string[]
  startedAt: number
}

export type AgentStepKind =
  | 'user'
  | 'think'
  | 'tool'
  | 'result'
  | 'error'
  | 'info'
  | 'done'
  | 'ask'

export interface AgentStep {
  id: string
  kind: AgentStepKind
  title: string
  detail?: string
  tool?: string
  args?: Record<string, unknown>
  ok?: boolean
  at: number
  /** 需要用户确认时挂起 */
  pending?: boolean
}

export interface AgentFileChange {
  path: string
  action: 'create' | 'update' | 'delete'
  added: number
  removed: number
  diff: string
}

export interface AgentTask {
  id: string
  title: string
  prompt: string
  status: 'idle' | 'running' | 'waiting' | 'done' | 'failed' | 'aborted'
  steps: AgentStep[]
  changes: AgentFileChange[]
  summary: string
  error: string
  createdAt: number
  updatedAt: number
  workspace: string
  characterId: string
  /** 发起时用的后端（会话列表里显示） */
  backend?: string
}

export interface UIConfig {
  /** 顶栏在边缘悬停 / F10 时向上展开；保留主题线条 */
  edgeChrome: boolean
  /** 窗口外缘留白与面板间距（像素），0 为铺满 */
  layoutGap: number
  theme: ThemeName
  /** 界面动效（雷达扫描、扫描线、转场等）；关掉即时生效 */
  motion: boolean
  /** 光尘粒子（旧字段 petals 保留仅为兼容） */
  particles: boolean
  scanlines: boolean
  halftone: boolean
  gridLines: boolean
  petals: boolean
  aurora: boolean
  frostedEdges?: boolean
  glass: number
  fontScale: number
  bubbleStyle: 'anime' | 'flat' | 'card'
  showTimestamp: boolean
  sendOnEnter: boolean
  /** 左侧「角色与会话」面板 */
  showSidebar: boolean
  /** 右侧角色舞台栏宽度（可拖动分隔条调整） */
  stageWidth: number
  /** 聊天里是否显示自己的头像 */
  showUserAvatar: boolean
  wallpaper: string
  wallpaperDim: number
  animatedTyping: boolean
  sfx: boolean
  quickPhrases: string[]
  /** 沉浸模式：隐藏聊天区，舞台铺满，输入框浮在舞台底部，回复用气泡显示 */
  immersive: boolean
  stageBubbleEnabled: boolean
  stageBubbleStyle: BubbleStyle
  stageBubblePos: BubblePos
  /** all = 整段回复完再弹一个气泡；sentence = 一句一句弹 */
  stageBubbleMode: 'all' | 'sentence'
  /** 气泡停留时间（毫秒） */
  stageBubbleDuration: number
  /** 气泡不透明度 0.3 ~ 1 */
  stageBubbleOpacity: number
  /** 沉浸模式下输入框位置：bottom = 贴底居中（和舞台工具条同排）；float = 浮在工具条上方；custom = 自由拖拽 */
  immInputMode: 'bottom' | 'float' | 'custom'
  /** custom 模式下的位置（相对舞台的 0~1 归一化坐标，指输入框中心） */
  immInputPos: { x: number; y: number }
  /** 输入框宽度（px） */
  immInputWidth: number
  /** 聊天区自定义背景（url 为空 = 用主题默认） */
  chatBg: BgSpec
  /** 角色舞台自定义背景（url 为空 = 用主题默认） */
  stageBg: BgSpec
}

/** 区域背景图：摆放方式 / 尺寸 / 位置 / 透明度 / 压暗 / 模糊 */
export interface BgSpec {
  url: string
  /** cover 铺满 · contain 完整显示 · stretch 拉伸 · tile 平铺 · custom 自定义尺寸 */
  fit: 'cover' | 'contain' | 'stretch' | 'tile' | 'custom'
  /** 自定义 / 平铺时图片宽度占区域宽度的百分比 */
  scale: number
  /** 背景位置（百分比） */
  posX: number
  posY: number
  opacity: number
  /** 压暗遮罩 0~0.8 */
  dim: number
  /** 模糊 px */
  blur: number
}

export type BubbleStyle = 'paper' | 'glass' | 'ink' | 'cloud'
export type BubblePos = 'tl' | 'tc' | 'tr' | 'bl' | 'bc' | 'br'

/** 悬浮输入框的外观风格 */
export type FloatingStyle = 'paper' | 'glass' | 'ink' | 'sakura'
/** 记事本格式 */
export type NoteFormat = 'text' | 'markdown' | 'html'

/** 剪贴板历史条目 */
export type ClipKind = 'text' | 'link' | 'code' | 'image' | 'html'
export interface ClipEntry {
  id: string
  kind: ClipKind
  text: string
  html: string
  preview: string
  imageFile: string
  bytes: number
  at: number
  pinned: boolean
}

/**
 * 独立的悬浮输入框（桌面常驻）。
 * 启用独立窗口渲染 Live2D 时最好用；不启用也能单独使用。
 */
export interface FloatingInputConfig {
  enabled: boolean
  /** 全局快捷键，形如 Alt+Shift+Space */
  shortcut: string
  /** 0.3 ~ 1 */
  opacity: number
  fontScale: number
  /** 留空表示跟随界面字体 */
  fontFamily: string
  style: FloatingStyle
  alwaysOnTop: boolean
  sendOnEnter: boolean
  width: number
  height: number
  /** 抽屉收起后要回到的紧凑高度（打开记事本/剪贴板前的高度） */
  compactHeight: number
  x: number
  y: number
  clipboardEnabled: boolean
  clipboardLimit: number
  clipboardDir: string
  screenshotDir: string
  /** 销毁桌面贴图的全局快捷键 */
  stickerShortcut: string
  /** 截图历史：在悬浮窗里回溯最近的截图 */
  shotHistoryEnabled: boolean
  shotHistoryShortcut: string
  notepadEnabled: boolean
  notepadFormat: NoteFormat
  notepadPath: string
  notepadAutoSave: boolean
  /** 记事本跟随悬浮窗常驻桌面（置顶） */
  notepadPin: boolean
  notepadText: string
  /** HTML 格式时的富文本内容 */
  notepadHtml: string
}

/** Manim 数学动画渲染 */
export interface ManimConfig {
  enabled: boolean
  /** python 可执行文件；留空自动探测 */
  pythonPath: string
  /** manim 可执行文件；留空自动探测（优先 YumeChat 托管的虚拟环境） */
  manimPath: string
  /** YumeChat 托管的虚拟环境目录 */
  venvDir: string
  quality: 'low' | 'medium' | 'high' | 'production'
  fps: number
  /** 是否已安装 LaTeX，决定公式用 MathTex 还是纯文本回退 */
  latex: boolean
  renderTimeoutMs: number
  keepSources: boolean

  // ---- 教学旁白配音 ----
  /** 是否给教学视频配旁白 */
  narration: boolean
  /** 旁白引擎，与 tts.engine 独立，可以讲解用一种、聊天用另一种 */
  narrationEngine: 'inherit' | 'gpt-sovits' | 'edge'
  /** 用哪个角色的音色（GPT-SoVITS 时生效）；留空用当前角色 */
  narrationVoicePreset: string
  /** Edge 引擎的旁白音色 */
  narrationEdgeVoice: string
  /** 是否用实测语音时长回填动画节奏 */
  syncTiming: boolean
  /** 播放时是否显示旁白字幕（关闭则只有语音） */
  subtitles: boolean
  /** 网页动画把字幕直接烧进画面（成片单独分享也带字幕；播放器底部有专门的字幕带） */
  burnSubtitles: boolean
  /** 是否启用「数学教练」系统提示词（引导式讲法） */
  coachPromptEnabled: boolean
  /** 数学教练系统提示词内容，可在设置里编辑 */
  coachPrompt: string
  /** 渲染引擎：manim = 数学动画；html = 网页动画（任意科目，无需 Manim/LaTeX） */
  rendererMode: 'manim' | 'html' | 'hyperframes'
  /** 教学模式精简界面：隐藏左侧栏与语音等配置 */
  compactUi: boolean

  // ---- 讲解风格 / 主题 / 语言 / 联网 / 时长 ----
  /** 网页动画 skill：决定讲法与画面组织方式，见 SKILLS 目录 */
  skillId: string
  /** 网页动画背景样式：default（默认深色科技）/ cartoon 卡通 / ink 水墨 / anime 动漫 / chalk 黑板 */
  htmlTheme: string
  /** 讲解语言：auto 由模型判断 / zh 中文 / ja 日语 / zh+ja 中日混合 */
  explainLanguage: 'auto' | 'zh' | 'ja' | 'zh+ja'
  /** Edge 日语旁白音色 */
  narrationEdgeVoiceJa: string
  /** Edge 英语旁白音色（中英混排时用） */
  narrationEdgeVoiceEn: string
  /** 允许智能体联网查找资料后再写脚本 */
  webSearch: boolean
  /** 时长模式：auto 由模型按内容决定 / custom 由用户指定 */
  durationMode: 'auto' | 'custom'
  /** 指定总时长（秒），durationMode = custom 时生效 */
  durationSeconds: number
  /** 视频结尾自动加一页「资料来源」（联网查到的网页） */
  showSources: boolean
  /** 选项条上「语音」下拉最后选中的项：inherit / gpt:<id> / edge-zh:<voice> / edge-ja:<voice> */
  voicePick: string
  /** 引用网图：AI 需要配图时自动检索并下载到项目里（默认带来源） */
  referenceImages: boolean
  /**
   * 运行时镜像地址：Python+Manim / LaTeX 不再随包分发，首次用到时从这里下载。
   * 留空则读取环境变量 YUKI_RUNTIME_MIRROR；都没有就不自动下载（只找本地已有运行时）。
   */
  runtimeMirror: string
  /** 允许首次使用时自动下载缺失的运行时（Python+Manim / LaTeX） */
  runtimeAutoDownload: boolean
}

/** 讲解里引用的一张网图（下载到项目 assets/，带来源） */
export interface TeachImage {
  /** 项目内的绝对路径 */
  file: string
  /** 图注 */
  caption: string
  /** 来源页（写进「资料来源」） */
  page: string
  /** 作者/许可摘要 */
  credit: string
}

/** 旁白的一句话（字幕与语音按它对齐；中日英可按句切换音色） */
export interface TeachUnit {
  text: string
  lang: 'zh' | 'ja' | 'en'
  /** 在本段语音内的起始秒 */
  start: number
  /** 本句时长（秒） */
  dur: number
}

/** 教学视频的一段旁白 */
export interface TeachSegment {
  id: string
  narration: string
  /** 计划时长（秒）；语音合成后按实测时长修正 */
  seconds: number
  voiceUrl?: string
  measured?: number
  /** 渲染后：该段在成片里的起始时间（秒），字幕与口型按它对齐 */
  videoStart?: number
  /** 渲染后：该段在成片里的真实时长（秒） */
  videoDur?: number
  /** Manim 场景里的 section 名，用于精确对齐画面 */
  section: string
  /** 逐句语音信息：字幕按真实时间轴逐句显示，中日英可自动切换音色 */
  units?: TeachUnit[]
  /** 这一段旁白检测到的主要语言 */
  lang?: 'zh' | 'ja' | 'en'
  /** 这一段引用的网图 */
  images?: TeachImage[]
}

export type TeachStatus =
  | 'draft'
  | 'planning'
  | 'scripting'
  | 'voicing'
  | 'rendering'
  | 'ready'
  | 'error'

export interface TeachProject {
  id: string
  title: string
  question: string
  /** 讲解思路简报 */
  brief: string
  segments: TeachSegment[]
  /** 上一次发给智能体的完整提示词（便于在日志里查看全文，不截断） */
  prompt?: string
  /** 联网查到的资料（写进视频结尾的「资料来源」页） */
  sources?: { title?: string; url: string }[]
  sceneFile: string
  videoFile: string
  status: TeachStatus
  log: string
  error?: string
  createdAt: number
  updatedAt: number
  duration?: number
  /** 成片里已经烧进了字幕（界面就不再叠一层） */
  burnedSubs?: boolean
}

// ------------------------------------------------------------------ 漫剧分镜
/** 生成分镜用哪个引擎：DeepSeek Harness 智能体，或直连「AI 接口」里配置的模型 */
export type StoryEngine = 'dsh' | 'llm'

export interface StoryCharacter {
  id: string
  name: string
  /** 外貌 / 服装 / 气质：会写进提示词的「角色定义」 */
  look: string
  /** 声线 / 口头禅（台词与配音用） */
  voice: string
  /** 参考图（data URL，只在本机保存；DSH 引擎会作为图片发给模型） */
  image?: string
}

/** 从输出里解析出来的一条镜头 */
export interface StoryShot {
  no: string
  /** 表头 → 单元格，原样保留（不同 skill 的镜头表列不一样） */
  cells: Record<string, string>
}

/** 从输出里解析出来的一条可直接粘贴的视频提示词 */
export interface StoryPrompt {
  title: string
  params: string
  text: string
}

export interface StoryRevision {
  at: number
  /** 这一版是怎么来的：首次生成 / 用户的修改意见 */
  instruction: string
  output: string
}

export interface StoryboardProject {
  id: string
  title: string
  /** 剧本 / 小说片段 / 一句话镜头想法 */
  script: string
  skillIds: string[]
  /** 目标视频模型：seedance-2.0 / seedance-2.5 / wan-3.0 / generic */
  targetModel: string
  /** 生成方式：auto / multimodal / firstframe / text */
  genMode: string
  /** 画风 / 题材（留空让 skill 自己判断） */
  style: string
  ratio: string
  /** 单条生成的目标时长（秒），0 = 按 skill 默认 */
  clipSeconds: number
  dialogueLang: string
  characters: StoryCharacter[]
  /** 额外要求 */
  notes: string
  engine: StoryEngine
  /** 当前版本的完整输出（Markdown） */
  output: string
  shots: StoryShot[]
  shotColumns: string[]
  prompts: StoryPrompt[]
  revisions: StoryRevision[]
  status: 'draft' | 'running' | 'ready' | 'error'
  error?: string
  /** 上一次发给模型的完整提示词 */
  lastPrompt?: string
  createdAt: number
  updatedAt: number
}

export interface StoryboardConfig {
  engine: StoryEngine
  /** 新建分镜时的默认值 */
  targetModel: string
  genMode: string
  ratio: string
  dialogueLang: string
  skillIds: string[]
  /** 每个 skill 内联进提示词的字数上限 */
  skillBudget: number
  /** 直连 LLM 时的最大输出 token（分镜表 + 提示词很长，聊天的默认值不够） */
  llmMaxTokens: number
}

export interface AppSettings {
  llm: LLMConfig
  tts: TTSConfig
  stt: SttConfig
  agent: AgentConfig
  manim: ManimConfig
  storyboard: StoryboardConfig
  live2d: Live2DSettings
  ui: UIConfig
  user: UserProfile
  companion: CompanionConfig
  memory: MemoryConfig
  input: FloatingInputConfig
  voices: VoicePreset[]
  activeCharacterId: string
  activeSessionId: string
  /** 配置结构版本，用于一次性迁移 */
  schemaVersion: number
}

export interface Live2DModelMeta {
  id: string
  /** 安装包内置模型仅供读取。缩略图保存在用户数据目录。 */
  bundled?: boolean
  coreAvailable?: boolean
  renderer?: 'legacy' | 'purism' | 'cubism'
  missingMotions?: string[]
  name: string
  entry: string
  dir: string
  core: 'cubism2' | 'cubism4'
  motions: string[]
  expressions: string[]
  hitAreas: string[]
  thumbnail: string
  importedAt: number
  sizeKB: number
}

export interface SynthResult {
  ok: boolean
  url: string
  duration: number
  text: string
  cached: boolean
  ms: number
  /** 流式模式下首个音频块到达耗时 */
  firstChunkMs?: number
  error?: string
}

export interface ProbeResult {
  ok: boolean
  status: number
  message: string
  ms: number
}

/** GPT-SoVITS 服务探测结果：版本、采样率与语种能力 */
export interface TTSDetectResult {
  ok: boolean
  /** 识别到的采样率（Hz），0 表示没测出来 */
  sampleRate: number
  /** 推测的权重版本 */
  version: TTSModelVersion
  /** 服务端返回的语种列表（能读到的话） */
  languages: string[]
  message: string
  ms: number
}

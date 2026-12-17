import { app } from 'electron'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { linkCapableDir } from '../util'
import { agentWorkspace, resolveRuntime, type DshRuntime } from './resolve'
import { findNode } from './node-bin'
import { waitBundledReady } from './bundle-gate'
import { DEEPSEEK_PROVIDERS, FALLBACK_MODEL, OFFICIAL_PROVIDER, readDshDefaults } from './defaults-model'
import { newSessionId } from './session-id'
import { ensureSdkProfile } from './profile'
import { syncSkillsToDsh } from '../skills'
import type { AgentConfig } from '../../shared/types'

/**
 * 进程刚启动时环境里可能已经有用户全局 harness 的 DSH_HOME（例如 %USERPROFILE%\.dsh）。
 * 记下来：它只作为“配置来源”，绝不作为 YumeChat 自己的 DSH_HOME 使用。
 */
const INHERITED_DSH_HOME = (process.env.DSH_HOME || '').trim()

/** 把源文件复制到目标（源更新或目标缺失时） */
function copyIfChanged(src: string, dest: string): void {
  try {
    const a = statSync(src)
    if (!a.isFile()) return
    let b = null
    try {
      b = statSync(dest)
    } catch {
      b = null
    }
    if (b && b.size === a.size && b.mtimeMs >= a.mtimeMs) return
    cpSync(src, dest)
  } catch {
    /* ignore */
  }
}

/**
 * 用用户全局 DSH 的配置给 YumeChat 独立的 DSH_HOME 打底。
 *
 * 为什么要这么做：YumeChat 把 DSH_HOME 隔离到自己的目录（不碰用户全局 harness），
 * 但 provider 的模型目录（settings.yaml 里的 llm-deepseek.models）与凭据
 * （.credentials.yaml）本来只存在于全局 home。缺了它们，initialize 会报
 * 「invalid exact model metadata for provider ... model undefined」。
 *
 * 只复制，不删除、不写源目录，因此不会影响全局 harness。
 */
let SEED_INFO: { source: string; files: string[] } = { source: '', files: [] }

/** 教学模式用的 AI 凭据是从哪里来的（给界面显示，别让用户一头雾水） */
export function aiConfigSource(): { source: string; files: string[] } {
  return { source: SEED_INFO.source, files: SEED_INFO.files.slice() }
}

function seedDshHome(destHome: string, sourceHome: string): void {
  if (!sourceHome) return
  try {
    if (!existsSync(sourceHome) || resolve(sourceHome) === resolve(destHome)) return
  } catch {
    return
  }
  const copied: string[] = []
  for (const name of ['settings.yaml', '.credentials.yaml']) {
    const src = join(sourceHome, name)
    if (existsSync(src)) {
      copyIfChanged(src, join(destHome, name))
      copied.push(name)
    }
  }
  if (copied.length) SEED_INFO = { source: sourceHome, files: copied }
  const llm = join(sourceHome, 'llm-deepseek')
  if (existsSync(llm) && !existsSync(join(destHome, 'llm-deepseek'))) {
    try {
      cpSync(llm, join(destHome, 'llm-deepseek'), { recursive: true })
    } catch {
      /* ignore */
    }
  }
}

/**
 * 准备 YumeChat 自己的 DSH_HOME（隔离，绝不用用户全局的 ~/.dsh）。
 *
 * **必须在任何 profile 操作之前完成**：profile 模块的 dshHome() 只认
 * DSH_HOME，而且要求它已经指向软件目录。历史事故就是这里顺序错了——
 * profile 在 DSH_HOME 之前创建，落进了用户真实的 ~/.dsh。
 *
 * DSH 会在 profiles/node_modules 下建 junction（profiles 模块回退），
 * 而 exFAT 等不支持链接的卷会直接 EISDIR，运行时随即退出。
 * 所以 DSH_HOME 必须落到支持链接的卷：优先软件数据目录，其次 LOCALAPPDATA。
 *
 * 运行时（sdk profile）和内嵌的官方界面（web profile）共用这一个 home：
 * 凭据、模型设置、会话记录两边互通。
 */
export function prepareDshHome(): string {
  const dshHomeDir = join(linkCapableDir(), 'dsh-home')
  mkdirSync(dshHomeDir, { recursive: true })
  // 用全局 harness 的模型目录与凭据给隔离的 home 打底（只读复制）
  seedDshHome(dshHomeDir, INHERITED_DSH_HOME || join(app.getPath('home'), '.dsh'))
  // 同步给本进程，profile 模块读的就是它
  process.env.DSH_HOME = dshHomeDir
  return dshHomeDir
}

/**
 * 拉起 dsh 子进程的环境变量（运行时与官方界面服务共用）。
 *
 * 环境隔离四件事，都是为了「不碰用户系统」：
 * 1. DSH_HOME 固定指向软件数据目录，**绝不继承用户环境里的 DSH_HOME**。
 * 2. TEMP / TMP 指到数据目录：bundled Node 会写 node-compile-cache
 *    （实测一次上千个文件、80MB 以上），默认落在系统盘的 Temp。
 * 3. NODE_COMPILE_CACHE 显式指过去，双保险。
 * 4. npm / pip 缓存也指过去，装插件不再污染系统盘。
 */
export function dshChildEnv(rt: DshRuntime, nodeKind: string, dshHomeDir: string): Record<string, string> {
  const dataDir = app.getPath('userData')
  const tmpDir = join(dataDir, 'Temp')
  mkdirSync(tmpDir, { recursive: true })
  const linkBase = linkCapableDir()
  const env: Record<string, string> = { ...(process.env as any) }
  if (nodeKind === 'electron') env.ELECTRON_RUN_AS_NODE = '1'
  env.DSH_HOME = dshHomeDir
  env.TEMP = tmpDir
  env.TMP = tmpDir
  // npm 展开依赖时可能用到硬链接，缓存必须放在可链接的卷上
  env.NPM_CONFIG_CACHE = join(linkBase, '.npm-cache')
  env.PIP_CACHE_DIR = join(dataDir, '.pip-cache')

  /*
   * 让 profile 的 bundle 能被解析到。
   *
   * sdk profile 的 package.json 里写着 bundles: dsh-base / dsh-sdk-app，
   * 但这两个包不在 profile 目录下。以前靠一个指向托管运行时的 junction 解决，
   * 那个链接落在 ~/.dsh/profiles 里，递归删除会顺着它删进运行时甚至 DSH 仓库
   * （实测删掉用户 4551 个文件）。已彻底移除。
   *
   * NODE_PATH 是进程级环境变量，不产生任何文件系统链接，没有误删风险。
   */
  const moduleRoots: string[] = []
  const cliModules = join(rt.dshBin, '..', '..', 'node_modules')
  if (existsSync(cliModules)) moduleRoots.push(cliModules)
  // 这份安装自己的 node_modules（多版本并存后不能再写死 dsh-runtime/node_modules）
  const ownModules = rt.root ? join(rt.root, 'node_modules') : ''
  if (ownModules && existsSync(ownModules) && !moduleRoots.includes(ownModules)) moduleRoots.push(ownModules)
  if (moduleRoots.length) env.NODE_PATH = moduleRoots.join(process.platform === 'win32' ? ';' : ':')
  env.XDG_CACHE_HOME = join(dataDir, '.cache')
  // Node 的磁盘编译缓存默认写 %LOCALAPPDATA%\Temp\node-compile-cache，
  // 实测一遍就能堆出一万多个文件、80MB 以上。用 NODE_COMPILE_CACHE 指走。
  env.NODE_COMPILE_CACHE = join(dataDir, 'node-compile-cache')
  return env
}

export interface DshNotification {
  method: string
  params?: any
}

export interface DshEvent {
  at: number
  kind: 'start' | 'delta' | 'tool' | 'status' | 'notice' | 'done' | 'error'
  text?: string
  tool?: string
  raw?: unknown
  /** 属于哪个任务（run 的会话键）；运行时自身的状态消息没有 */
  key?: string
}

export interface DshRunResult {
  ok: boolean
  sessionId: string
  /** 本轮所有助手消息按顺序拼起来（解析代码块时用它最稳） */
  text: string
  /** 本轮最后一条助手消息（官方 SDK 的 finalResponse 语义） */
  finalText: string
  events: DshEvent[]
  ms: number
  /** 本轮调用过的工具（名字），给界面展示「它做了什么」 */
  tools: string[]
  cancelled?: boolean
  error?: string
}

/** 发给运行时的图片（官方协议的 SdkEncodedImageBlock） */
export interface DshImage {
  data: string
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
}

export interface DshRunOptions {
  images?: DshImage[]
  /** 这一轮的工作目录；与运行时启动时不同时走 session/working-directory/set，不再重启整个运行时 */
  cwd?: string
  /**
   * 工作目录只是「最好在那里」：运行时太老不支持切目录时，就在当前目录里跑，不为它重启运行时。
   * 教学脚本、分镜这类结果都在回复里的任务用它；Agent 任务要真的读写那个目录，不能用。
   */
  cwdOptional?: boolean
}

export interface DshStatus {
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
}

type Listener = (e: DshEvent) => void


/**
 * DeepSeek Harness 运行时管理器。
 *
 * 不使用官方 SDK 客户端的子进程托管：它内部 spawn 出来的进程在 Electron 主进程里
 * 握手会静默超时（同样的代码在纯 Node 下正常）。这里自己 spawn（系统 node 优先），
 * 只借用官方协议包的 JsonRpcLineTransport 走 newline-delimited JSON-RPC。
 *
 * 协议方法：initialize / session/prompt / shutdown
 * 通知：session.event（消息与工具）、session.status（idle 表示回合结束）
 */
class DshRuntimeManager {
  private child: ChildProcessWithoutNullStreams | null = null
  private transport: any = null
  private runtime: DshRuntime | null = null
  private listeners = new Set<Listener>()
  private stderrTail: string[] = []
  /** 正在进行的任务数：协议允许多个会话并发（教学与分镜可以同时跑） */
  private active = 0
  private ready = false
  /** 按 sessionId 分发通知：session.event 是整个运行时广播的，不按会话过滤会把别的会话的话混进来 */
  private sessionHandlers = new Map<string, (n: DshNotification) => void>()
  /** 子会话 → 父会话（subagent.started），子智能体的工具调用也算到父任务的进度里 */
  private childOf = new Map<string, string>()
  /** 本进程里已经建立 / 恢复过的会话；不在这里面的记忆 id 要先 session/resume */
  private liveSessions = new Set<string>()
  /** 运行时不认的可选方法（老版本）：记下来，之后直接走兼容路径 */
  private unsupported = new Set<string>()
  /** 启动时用的工作目录 */
  private startCwd = ''
  /** 用户点了取消：本轮出错时不要自动重试 */
  private cancelSeq = 0
  private pendingRejects = new Set<(e: Error) => void>()

  /**
   * 运行时状态机。
   *
   * 之前没有状态，spawn 成功就当可用。用户刚启动软件就点 Agent 时，
   * initialize 还没走完，请求直接撞在「extension preparation failed」这类
   * 半初始化错误上。现在所有请求都要先 await ensureReady()。
   */
  private state: 'stopped' | 'starting' | 'ready' | 'busy' | 'error' = 'stopped'
  private starting: Promise<void> | null = null
  private lastError = ''

  get stateName(): string {
    return this.state
  }

  get errorText(): string {
    return this.lastError
  }

  onEvent(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit(e: DshEvent): void {
    for (const fn of Array.from(this.listeners)) {
      try {
        fn(e)
      } catch {
        /* ignore */
      }
    }
  }

  get isRunning(): boolean {
    return !!this.child && !this.child.killed
  }

  get isBusy(): boolean {
    return this.active > 0
  }

  status(cfg: AgentConfig): DshStatus {
    const rt = resolveRuntime(cfg.dshPath)
    const n = findNode()
    return {
      available: rt.ok,
      running: this.isRunning,
      version: rt.version,
      source: rt.source,
      message: rt.ok ? rt.message : rt.message + '（可在设置里一键安装）',
      workspace: agentWorkspace(cfg.workspace),
      nodePath: n.path,
      nodeKind: n.kind,
      provider: (cfg.dshProvider || '').trim() || 'deepseek-official',
      model: (cfg.dshModel || '').trim()
    }
  }

  /**
   * sdk profile 已经是从 web profile 派生的完整栈（含 @deepseek-ai/dsh-sdk-app 相关的
   * bundles），再叠一次 sdk-app 补丁就会报
   * 「duplicate loader entry id: sdk-app-startup」——运行时会直接退出。
   * 所以补丁只在 headless profile 下追加。
   */
  private patchList(rt: DshRuntime, cfg: AgentConfig, profile: string): string[] {
    const list = profile === 'headless' ? [...rt.patches] : []
    for (const line of (cfg.dshExtraPatches || '').split(/[\r\n;]+/)) {
      const p = line.trim()
      if (p && existsSync(p)) list.push(p)
    }
    return Array.from(new Set(list))
  }

  private async loadTransport(): Promise<any> {
    const rt = this.runtime
    if (!rt) throw new Error('运行时未解析')
    // 协议包在 SDK 客户端附近：packages/sdk/protocol
    const guess = rt.sdkPath.replace(/client([/\\\\])lib([/\\\\])index\.js$/, 'protocol$1lib$2index.js')
    const candidates = [guess, join(rt.dshPackageDir, '..', '..', 'packages', 'sdk', 'protocol', 'lib', 'index.js')]
    for (const c of candidates) {
      if (existsSync(c)) {
        const mod = await import(pathToFileURL(c).href)
        if (mod.JsonRpcLineTransport) return mod
      }
    }
    throw new Error('找不到官方协议包 @deepseek-ai/dsh-sdk-protocol')
  }

  /**
   * 保证运行时处于 READY。
   *
   * 并发调用会共享同一次启动过程（starting 上挂 promise），
   * 所以「界面刚出来就点发送」不会触发第二次 spawn。
   */
  async ensureReady(cfg: AgentConfig): Promise<void> {
    if ((this.state === 'ready' || this.state === 'busy') && this.child && this.transport) {
      // 设置改了模型 / profile 等：键变了就要按新配置重启（以前会一直沿用旧进程）
      const rt = resolveRuntime(cfg.dshPath)
      if (!rt.ok || (this as any)._key === this.keyOf(cfg, rt)) return
      if (this.active > 1) return
      this.state = 'stopped'
    }
    if (this.starting) return this.starting
    this.starting = (async () => {
      this.state = 'starting'
      try {
        await this.ensure(cfg)
        this.state = 'ready'
        this.lastError = ''
      } catch (e: any) {
        this.state = 'error'
        this.lastError = describeError(e)
        throw e
      } finally {
        this.starting = null
      }
    })()
    return this.starting
  }

  /**
   * 健康检查：进程还活着 + 协议通道还在。
   * 不做「真实模型请求」那么重的动作，那会花钱且慢。
   */
  healthCheck(): { ok: boolean; detail: string } {
    if (!this.child || this.child.killed || this.child.exitCode !== null) {
      return { ok: false, detail: '运行时进程不存在或已退出' }
    }
    if (!this.transport) return { ok: false, detail: '协议通道未建立' }
    if (this.state === 'error') return { ok: false, detail: this.lastError || '处于错误状态' }
    return { ok: true, detail: '进程存活，通道正常（状态 ' + this.state + '）' }
  }

  /**
   * 运行时的身份键：换了这些就必须重启。
   * 工作目录不在里面——不同目录的任务用 session/working-directory/set 切换（官方协议方法），
   * 以前每个教学项目一个目录，于是每做一个项目就冷启动一次运行时（初始化动辄几十秒）。
   * 只有运行时不支持该方法时，才把目录也算进键里退回老行为。
   */
  private keyOf(cfg: AgentConfig, rt: DshRuntime): string {
    const base = [rt.dshBin, cfg.dshProfile || 'headless', cfg.dshProvider || '', cfg.dshModel || '', cfg.dshReasoningEffort || '', String(cfg.dshMaxTokens || 0)].join('|')
    return this.unsupported.has('session/working-directory/set') ? base + '|' + agentWorkspace(cfg.workspace) : base
  }

  /** 拉起运行时并就绪（幂等） */
  async ensure(cfg: AgentConfig): Promise<void> {
    // 首次启动正在解压内置 Harness：等它好了再解析，免得退回本机某份旧的源码 checkout
    await waitBundledReady()
    const rt = resolveRuntime(cfg.dshPath)
    if (!rt.ok) throw new Error(rt.message + '：请到 设置 → DeepSeek Harness 安装运行时，或指定 dsh 目录')
    const key = this.keyOf(cfg, rt)
    if (this.ready && this.child && (this as any)._key === key) return
    if (this.child) await this.dispose()

    this.runtime = rt
    const node = findNode()

    // 隔离的 DSH_HOME：必须在任何 profile 操作之前就位（见 prepareDshHome）
    const dshHomeDir = prepareDshHome()
    // 用户安装的 skill 镜像到 DSH_HOME/skills，运行时的 skill-filesystem 会把它们登记进会话目录
    try {
      const r = syncSkillsToDsh()
      if (r.synced) this.emit({ at: Date.now(), kind: 'status', text: '已同步 ' + r.synced + ' 个 skill 到运行时' })
    } catch {
      /* skill 同步失败不影响运行时本身 */
    }

    let profile = (cfg.dshProfile || 'headless').trim() || 'headless'

    // 想让 DSH 以「完整栈」在软件内运行（带插件、和 Web GUI 同一套能力），
    // 就得用 sdk profile。用户没显式改用 headless 时，优先使用它。
    if (profile === 'headless' || profile === 'sdk') {
      const prep = ensureSdkProfile()
      this.emit({ at: Date.now(), kind: 'status', text: prep.message })
      if (prep.ok) profile = 'sdk'
      else if (profile === 'sdk') {
        this.emit({ at: Date.now(), kind: 'status', text: '退回 headless profile：' + prep.message })
        profile = 'headless'
      }
    }

    const patches = this.patchList(rt, cfg, profile)
    const cwd = agentWorkspace(cfg.workspace)
    this.startCwd = cwd
    const args = [rt.dshBin, '--profile', profile]
    for (const p of patches) args.push('--patch', p)

    const env = dshChildEnv(rt, node.kind, dshHomeDir)

    this.emit({
      at: Date.now(),
      kind: 'status',
      text: '正在启动 DeepSeek Harness 运行时（profile=' + profile + '，node=' + node.kind + '）...'
    })
    this.lastArgs = [node.path, ...args]
    this.lastCwd = cwd
    const child = spawn(node.path, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }) as ChildProcessWithoutNullStreams
    this.child = child
    this.stderrTail = []
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      for (const l of String(chunk).split(/\r?\n/)) {
        const t = l.trim()
        if (!t) continue
        this.stderrTail.push(t)
        if (this.stderrTail.length > 60) this.stderrTail.shift()
      }
    })
    child.on('exit', (code) => {
      // 只处理「当前这个」进程的退出：dispose 之后又起了新进程时，旧进程的退出事件不能把新的状态清掉
      if (this.child !== child) return
      this.emit({ at: Date.now(), kind: 'error', text: '运行时进程退出（code=' + code + '）' })
      this.ready = false
      this.state = 'stopped'
      this.transport = null
      this.child = null
      this.liveSessions.clear()
      const err = new Error('运行时进程退出（code=' + code + '）' + this.stderrText())
      for (const rej of Array.from(this.pendingRejects)) rej(err)
    })
    child.on('error', (e) => {
      this.emit({ at: Date.now(), kind: 'error', text: '运行时进程启动失败：' + e.message })
    })

    const proto = await this.loadTransport()
    const transport = new proto.JsonRpcLineTransport(child.stdout, child.stdin)
    transport.onNotification((method: string, params: any) => this.dispatch({ method, params }))
    transport.start()
    this.transport = transport

    // 三级回退：YumeChat 设置 → DSH 自己的默认模型配置 → 内置兜底
    const d = readDshDefaults()
    const provider = (cfg.dshProvider || '').trim() || d.provider || OFFICIAL_PROVIDER
    // 不传 model，运行时直接报「invalid exact model metadata ... model "undefined"」。
    // DeepSeek 自家的 provider 用内置兜底模型；别的 provider 不替它猜模型名
    const model = (cfg.dshModel || '').trim() || d.model || (DEEPSEEK_PROVIDERS.has(provider) ? FALLBACK_MODEL : '')
    const params: Record<string, unknown> = {
      cwd,
      provider,
      reasoningEffort: (cfg.dshReasoningEffort || '').trim() || d.reasoningEffort || 'max'
    }
    if (model) params.model = model
    if (cfg.dshMaxTokens > 0) params.maxTokens = cfg.dshMaxTokens

    const t0 = Date.now()
    const initMs = Math.max(10000, cfg.dshInitTimeoutMs || 90000)
    let res: unknown
    try {
      res = await this.withTimeout(transport.request('initialize', params), initMs, '初始化')
    } catch (e: any) {
      /*
       * Provider 栏填了运行时里没有的名字。最常见的是把模型名（如 deepseek-flash）填进了 Provider：
       * 运行时只回一句「no adapter registered for provider」，整个 Harness 就用不了。
       * SDK 运行时总能挂上官方 provider，失败的 initialize 也不留状态，所以在同一进程里换成它再握手一次。
       */
      if (provider === OFFICIAL_PROVIDER || !/no adapter registered for provider/i.test(String(e?.message || ''))) throw e
      const retryModel = model || FALLBACK_MODEL
      params.provider = OFFICIAL_PROVIDER
      params.model = retryModel
      this.emit({
        at: Date.now(),
        kind: 'status',
        text:
          '运行时里没有名为「' + provider + '」的 Provider，本次改用 ' + OFFICIAL_PROVIDER + ' / ' + retryModel +
          '。Provider 一般填 ' + OFFICIAL_PROVIDER + '，模型名请填在设置的「模型」栏'
      })
      res = await this.withTimeout(transport.request('initialize', params), initMs, '初始化')
    }
    this.ready = true
    ;(this as any)._key = key
    const info = (res as any)?.serverInfo
    this.emit({
      at: Date.now(),
      kind: 'status',
      text: '运行时就绪 ' + (info ? info.name + ' v' + info.version : '') + '（' + (Date.now() - t0) + 'ms）'
    })
  }

  /** 通知分发：按会话（以及它派生的子会话）找到对应任务 */
  private dispatch(n: DshNotification): void {
    const p = (n.params || {}) as any
    if (n.method === 'subagent.started' && p.parentSessionId && p.childSessionId) {
      this.childOf.set(String(p.childSessionId), String(p.parentSessionId))
    }
    let sid = String(p.sessionId || p.parentSessionId || '')
    // 子会话的事件归到最顶层的父会话
    let guard = 0
    while (sid && !this.sessionHandlers.has(sid) && this.childOf.has(sid) && guard++ < 8) sid = this.childOf.get(sid) as string
    const h = sid ? this.sessionHandlers.get(sid) : undefined
    if (h) h(n)
  }

  private withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRejects.delete(rej)
        reject(new Error(what + '超时（' + ms + 'ms）' + this.stderrText()))
      }, ms)
      // 进程中途退出 / 用户取消时，挂着的等待要立刻失败，而不是一直等到超时
      const rej = (e: Error): void => {
        clearTimeout(timer)
        this.pendingRejects.delete(rej)
        reject(e)
      }
      this.pendingRejects.add(rej)
      p.then(
        (v) => {
          clearTimeout(timer)
          this.pendingRejects.delete(rej)
          resolve(v)
        },
        (e) => {
          clearTimeout(timer)
          this.pendingRejects.delete(rej)
          reject(e)
        }
      )
    })
  }

  /** 调一个可选的协议方法；运行时不认（-32601）时记下来并返回 undefined */
  private async optional(method: string, params: unknown, ms: number): Promise<{ ok: boolean; result?: any }> {
    if (this.unsupported.has(method) || !this.transport) return { ok: false }
    try {
      const result = await this.withTimeout(this.transport.request(method, params), ms, method)
      return { ok: true, result }
    } catch (e: any) {
      if (isUnknownMethod(e)) {
        this.unsupported.add(method)
        return { ok: false }
      }
      throw e
    }
  }

  /** 这个会话在当前运行时进程里是活的（上下文还在）；运行时重启过、又不支持 session/resume 时为 false */
  isSessionLive(sessionId: string | undefined): boolean {
    return !!sessionId && this.liveSessions.has(sessionId)
  }

  /** 运行时支持 session/resume（未知时按支持算，调用失败后会记下来） */
  get canResume(): boolean {
    return !this.unsupported.has('session/resume')
  }

  /**
   * 取消正在进行的任务。
   *
   * 官方协议没有「取消某一轮」的方法（SDK 文档：放弃轮次 = 关闭运行时），
   * 所以这里走官方关闭流程，并让所有挂着的等待立刻以「已取消」结束；下次任务会自动重新拉起。
   */
  async cancel(): Promise<boolean> {
    if (!this.child) return false
    this.cancelSeq++
    const err = new Error('已取消')
    for (const rej of Array.from(this.pendingRejects)) rej(err)
    await this.dispose()
    this.emit({ at: Date.now(), kind: 'status', text: '已取消：运行时已关闭，下次任务会自动重新拉起' })
    return true
  }

  private lastArgs: string[] = []
  private lastCwd = ''

  /** 把运行时的 stderr 落到文件，出问题时有据可查 */
  private dumpStderr(reason: string): string {
    try {
      const p = join(app.getPath('userData'), 'dsh-runtime.log')
      const head = [
        '=== ' + new Date().toISOString() + '  ' + reason,
        'cwd: ' + this.lastCwd,
        'cmd: ' + this.lastArgs.join(' ')
      ].join('\n')
      appendFileSync(p, head + '\n' + this.stderrTail.join('\n') + '\n\n', 'utf-8')
      return p
    } catch {
      return ''
    }
  }

  private stderrText(): string {
    const tail = this.stderrTail.slice(-8).join(' | ')
    return tail ? '；运行时输出：' + tail : ''
  }

  /** 跑一次任务：发 prompt，收事件，直到这个会话（含子智能体）全部结束 */
  async run(cfg: AgentConfig, prompt: string, sessionKey: string, opts: DshRunOptions = {}): Promise<DshRunResult> {
    const t0 = Date.now()
    const events: DshEvent[] = []
    const tools: string[] = []
    const push = (e: DshEvent): void => {
      e.key = sessionKey
      events.push(e)
      if (events.length > 600) events.splice(0, 200)
      // 只按「调用」记一次，结果事件不重复计数
      if (e.kind === 'tool' && e.tool && /调用/.test(e.text || '')) tools.push(e.tool)
      this.emit(e)
    }
    const fail = (error: string, cancelled = false): DshRunResult => ({
      ok: false,
      sessionId: '',
      text: '',
      finalText: '',
      events,
      tools,
      ms: Date.now() - t0,
      error,
      cancelled
    })

    // 同一个会话键不能并发：两轮挤在同一个会话里，回复会互相串
    if (this.runningKeys.has(sessionKey)) return fail('这个任务还在执行中')
    this.runningKeys.add(sessionKey)
    this.active++
    const seq = this.cancelSeq
    push({ at: t0, kind: 'start', text: '已发送任务（提示词 ' + prompt.length + ' 字' + (opts.images?.length ? '，附图 ' + opts.images.length + ' 张' : '') + '）' })

    try {
      return await this.runInner(cfg, prompt, sessionKey, events, push, t0, opts, tools)
    } catch (e: any) {
      if (this.cancelSeq !== seq) {
        push({ at: Date.now(), kind: 'error', text: '已取消' })
        return fail('已取消', true)
      }
      // 用完整因果链，而不是只取最外层 message
      const msg = describeError(e)
      // 运行时可能因为 profile 加载失败、插件报错等原因中途退出。
      // 第一次遇到就重连一次再试（profile 可能刚好是新建的），并留下日志。
      const logPath = this.dumpStderr(msg)
      push({ at: Date.now(), kind: 'error', text: msg + (logPath ? '（日志：' + logPath + '）' : '') })
      // 别的任务还在跑时不能为了重试把整个运行时关掉
      if (this.active > 1) return fail(msg)
      await this.dispose().catch(() => undefined)
      if (events.length <= 3 && /input closed|输入关闭|not running|进程退出/.test(msg)) {
        push({ at: Date.now(), kind: 'status', text: '运行时已退出，正在重新拉起并重试一次...' })
        /*
         * 重试前必须清掉这个会话键对应的 sessionId。
         *
         * 教训：进程重启后运行时里那个 session 已经不存在了，但记忆里的 id 还在，
         * 再拿同一个 id 去 prompt 会被拒 ——「session "xxx" already exists」。
         * 生成一个全新的会话，让重试真正从零开始。
         */
        if (cfg.dshSessionMap) delete cfg.dshSessionMap[sessionKey]
        try {
          return await this.runInner(cfg, prompt, sessionKey, events, push, t0, opts, tools)
        } catch (e2: any) {
          const m2 = describeError(e2)
          this.dumpStderr(m2)
          push({ at: Date.now(), kind: 'error', text: m2 })
          return fail(m2)
        }
      }
      return fail(msg)
    } finally {
      this.active = Math.max(0, this.active - 1)
      this.runningKeys.delete(sessionKey)
    }
  }

  private runningKeys = new Set<string>()

  /**
   * 拿到这个业务键对应的会话：
   *  - 本进程里已经用过 → 直接用；
   *  - 记忆里有、但运行时是新起的 → session/resume 恢复历史（官方方法，保留上下文）；
   *  - 恢复失败（会话文件没了 / 不兼容）或没记忆 → 新建。
   * 以前运行时一重启就把记忆的 id 丢掉，多轮修改（比如分镜「再改改」）会失去上下文。
   */
  private async sessionFor(cfg: AgentConfig, sessionKey: string, push: (e: DshEvent) => void): Promise<string> {
    const remembered = cfg.dshSessionMap?.[sessionKey] || ''
    if (remembered && this.liveSessions.has(remembered)) return remembered
    if (remembered) {
      try {
        const r = await this.optional('session/resume', { sessionId: remembered }, 60000)
        if (r.ok) {
          this.liveSessions.add(remembered)
          push({ at: Date.now(), kind: 'status', text: '已恢复上次的会话（保留上下文）' })
          return remembered
        }
      } catch (e: any) {
        push({ at: Date.now(), kind: 'status', text: '上次的会话无法恢复，改用新会话：' + String(e?.message || e).slice(0, 120) })
      }
    }
    const id = newSessionId()
    this.liveSessions.add(id)
    return id
  }

  private async runInner(
    cfg: AgentConfig,
    prompt: string,
    sessionKey: string,
    events: DshEvent[],
    push: (e: DshEvent) => void,
    t0: number,
    opts: DshRunOptions,
    tools: string[]
  ): Promise<DshRunResult> {
    await this.ensureReady(cfg)
    if (!this.transport) throw new Error('运行时未就绪')

    // sessionId 必须是运行时认可的会话标识：直接拿业务键（比如 teach-xxx）当 id 会被拒
    const sessionId = await this.sessionFor(cfg, sessionKey, push)
    const transport = this.transport
    if (!transport) throw new Error('运行时未就绪')

    // 工作目录：和运行时启动目录不同就切过去（不重启运行时）
    const wantCwd = agentWorkspace(opts.cwd || cfg.workspace)
    if (wantCwd && wantCwd !== this.startCwd) {
      const r = await this.optional('session/working-directory/set', { sessionId, path: wantCwd }, 30000).catch(() => ({ ok: false }))
      if (!r.ok && this.unsupported.has('session/working-directory/set') && !opts.cwdOptional) {
        // 老版本运行时：退回「换目录就重启」，下一次 ensure 会按带目录的键重新拉起
        push({ at: Date.now(), kind: 'status', text: '运行时不支持切换工作目录，按目录重启运行时' })
        await this.dispose()
        return this.runInner({ ...cfg, workspace: wantCwd }, prompt, sessionKey, events, push, t0, { ...opts, cwd: undefined }, tools)
      }
    }

    const messages: string[] = []
    let idleSeen = false
    let resolveIdle: () => void = () => undefined
    const idle = new Promise<void>((r) => (resolveIdle = r))
    /*
     * 老运行时（没有 session/wait）的兜底：模拟 session/wait 的语义。
     * 根会话第一次 idle 时子智能体可能还在跑，跑完后根会话还会再回一条；
     * 所以只接受「子智能体都结束了、并且 idle 持续了一小会儿」的那次 idle。
     * subagent.finished 只对本进程内的子智能体发，远程子智能体没有——那种情况等久一点也放行。
     */
    let children = 0
    let lastStatus = ''
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    const scheduleIdle = (): void => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(
        () => {
          if (lastStatus === 'idle') {
            idleSeen = true
            resolveIdle()
          }
        },
        children > 0 ? 30000 : 1200
      )
    }

    this.sessionHandlers.set(sessionId, (n) => {
      const p = (n.params || {}) as any
      if (n.method === 'session.event') {
        const ev = p.event || {}
        const own = String(p.sessionId || '') === sessionId
        const text = own ? extractText(ev) : ''
        if (text) {
          messages.push(text)
          push({ at: Date.now(), kind: 'delta', text: text.slice(0, 400), raw: ev })
          return
        }
        const tool = describeToolEvent(ev)
        if (tool) {
          push({ at: Date.now(), kind: 'tool', tool: tool.name, text: (own ? '' : '[子智能体] ') + tool.text, raw: ev })
          return
        }
        const fail = own ? attemptError(ev) : ''
        if (fail) push({ at: Date.now(), kind: 'notice', text: '模型请求失败（会自动重试）：' + fail, raw: ev })
        return
      }
      if (n.method === 'session.status') {
        if (String(p.sessionId) !== sessionId) return
        lastStatus = String(p.status || '')
        if (lastStatus === 'idle') scheduleIdle()
        else if (idleTimer) {
          clearTimeout(idleTimer)
          idleTimer = null
        }
        return
      }
      if (n.method === 'subagent.started') {
        children++
        push({ at: Date.now(), kind: 'status', text: '派生子智能体处理子任务…' })
        return
      }
      if (n.method === 'subagent.finished') {
        children = Math.max(0, children - 1)
        if (lastStatus === 'idle') scheduleIdle()
        push({ at: Date.now(), kind: 'status', text: '子智能体完成（' + String(p.status || '') + (p.stopReason ? ' / ' + p.stopReason : '') + '）' })
      }
    })

    try {
      const blocks: any[] = [{ type: 'text', text: prompt }]
      for (const im of opts.images || []) {
        if (im && im.data && /^image\/(png|jpeg|webp|gif)$/.test(im.mimeType)) blocks.push({ type: 'image', data: im.data, mimeType: im.mimeType })
      }
      await this.withTimeout(transport.request('session/prompt', { sessionId, contentBlocks: blocks }), 60000, '提交任务')
      const total = Math.max(60000, cfg.dshRequestTimeoutMs || 900000)
      /*
       * 等结束：优先用官方的 session/wait —— 它会等到根智能体持续空闲、且派生的子智能体都结束；
       * 只看第一次 idle 的话，子智能体还在跑时就会提前收工（拿到半截结果）。
       * 运行时太老不认这个方法时，退回「等 session.status 变 idle」。
       */
      const waited = await this.optional('session/wait', { sessionId }, total)
      if (!waited.ok && !idleSeen) await this.withTimeout(idle, total, '等待回复')
    } finally {
      if (idleTimer) clearTimeout(idleTimer)
      this.sessionHandlers.delete(sessionId)
    }

    if (cfg.dshSessionMap) cfg.dshSessionMap[sessionKey] = sessionId
    const text = messages.join('\n\n')
    const finalText = messages.length ? messages[messages.length - 1] : ''
    push({ at: Date.now(), kind: 'done', text: finalText.slice(0, 200) })
    return { ok: true, sessionId, text, finalText, events, tools, ms: Date.now() - t0 }
  }

  /** 关闭运行时：先走协议 shutdown（让会话落盘），1 秒内没退出再强杀 */
  async dispose(): Promise<void> {
    const child = this.child
    const transport = this.transport
    this.child = null
    this.transport = null
    this.ready = false
    this.state = 'stopped'
    this.sessionHandlers.clear()
    this.childOf.clear()
    this.liveSessions.clear()
    ;(this as any)._key = ''
    if (transport && child && child.exitCode === null) {
      try {
        await Promise.race([transport.request('shutdown', undefined), new Promise((r) => setTimeout(r, 1000))])
      } catch {
        /* ignore */
      }
    }
    try {
      transport?.close?.()
    } catch {
      /* ignore */
    }
    if (child && child.exitCode === null) {
      try {
        child.stdin.end()
      } catch {
        /* ignore */
      }
      await new Promise<void>((r) => {
        const t = setTimeout(r, 800)
        child.once('exit', () => {
          clearTimeout(t)
          r()
        })
      })
      if (child.exitCode === null) {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
      }
    }
  }
}

/**
 * 运行时不认识这个方法。
 *
 * 标准 JSON-RPC 是 -32601，但 DSH 的老版本（例如 0.1.x 源码 checkout）是在请求处理器里直接
 * throw new Error('unknown DeepSeek Harness SDK runtime method: xxx')，传输层把它包成 -32603。
 * 只认 -32601 的话，老运行时上调 session/wait 就会整轮失败（用户实际遇到的报错）。
 */
function isUnknownMethod(e: any): boolean {
  const msg = String(e?.message || '') + ' ' + String(e?.data?.message || '')
  if (e?.code === -32601) return true
  return /-32601|method not found|unknown (?:[\w\s-]*?)method|unsupported method|not implemented/i.test(msg)
}

/** 工具调用 / 结果事件 → 一行人话（名字与参数摘要）。字段名按 DSH 会话事件逐层兜底 */
function describeToolEvent(ev: any): { name: string; text: string } | null {
  const type = String(ev?.type || '')
  if (!/^tool\//.test(type)) return null
  const d = ev.data || ev
  const name = String(d.name || d.toolName || d.tool?.name || d.call?.name || d.request?.name || '工具')
  if (type === 'tool/call') {
    const args = d.input ?? d.arguments ?? d.args ?? d.call?.input
    let brief = ''
    if (args && typeof args === 'object') {
      const pick = args.path || args.file_path || args.command || args.query || args.url || args.pattern || args.name
      brief = pick ? String(pick) : JSON.stringify(args)
    } else if (typeof args === 'string') brief = args
    return { name, text: '调用 ' + name + (brief ? '：' + brief.slice(0, 120) : '') }
  }
  if (type === 'tool/result') {
    const isErr = d.isError || d.error || d.status === 'error'
    return { name, text: name + (isErr ? ' 失败' : ' 完成') + (isErr && (d.error?.message || d.error) ? '：' + String(d.error?.message || d.error).slice(0, 120) : '') }
  }
  return null
}

/** assistant/attempt 记录的是失败 / 被取消 / 重试的那次请求 */
function attemptError(ev: any): string {
  if (String(ev?.type || '') !== 'assistant/attempt') return ''
  const d = ev.data || {}
  const e = d.error || d.failure || d.reason
  return e ? String(e.message || e).slice(0, 200) : ''
}

/** 从会话事件里抠出助手文本，DSH 的消息结构有几种形态，逐层兜底 */
/**
 * 把错误的完整因果链摊平。
 *
 * 教训：DSH 的 LlmError 会把真实原因塞进 cause，外层只留一句
 * 「DeepSeek request extension preparation failed」。
 * 之前的代码只打 message，于是用户和我都只能看到最顶层那句话，
 * 完全无法定位。现在递归展开 cause / errors（AggregateError）。
 */
export function describeError(e: unknown, depth = 0): string {
  if (e === null || e === undefined) return '(空)'
  if (depth > 6) return '(因果链过深，已截断)'
  const pad = '  '.repeat(depth)
  if (!(e instanceof Error)) {
    try {
      return pad + JSON.stringify(e)
    } catch {
      return pad + String(e)
    }
  }
  const lines: string[] = []
  const anyE = e as Error & { code?: string; data?: unknown; errors?: unknown[]; cause?: unknown }
  lines.push(pad + e.name + ': ' + e.message)
  if (anyE.code) lines.push(pad + '  code: ' + anyE.code)
  if (anyE.data !== undefined) {
    try {
      lines.push(pad + '  data: ' + JSON.stringify(anyE.data).slice(0, 600))
    } catch {
      /* ignore */
    }
  }
  // AggregateError
  if (Array.isArray(anyE.errors) && anyE.errors.length) {
    lines.push(pad + '  并列错误 ' + anyE.errors.length + ' 条：')
    for (const sub of anyE.errors.slice(0, 5)) lines.push(describeError(sub, depth + 2))
  }
  // 标准 cause 链
  if (anyE.cause !== undefined && anyE.cause !== e) {
    lines.push(pad + '  因为：')
    lines.push(describeError(anyE.cause, depth + 2))
  }
  // 只在最外层附一次调用栈，避免刷屏
  if (depth === 0 && e.stack) {
    const frames = e.stack.split(String.fromCharCode(10)).slice(1, 7)
    lines.push(pad + '  调用栈：')
    for (const f of frames) lines.push(pad + '    ' + f.trim())
  }
  return lines.join(String.fromCharCode(10))
}
function extractText(ev: any): string {
  if (!ev) return ''
  const pick = (v: any): string => {
    if (!v) return ''
    if (typeof v === 'string') return v
    if (typeof v.text === 'string') return v.text
    if (typeof v.delta === 'string') return v.delta
    if (Array.isArray(v)) return v.map(pick).join('')
    if (Array.isArray(v.content)) return v.content.map(pick).join('')
    if (v.content) return pick(v.content)
    if (v.message) return pick(v.message)
    return ''
  }
  // DSH 的会话事件长这样：
  // { type: 'assistant/message', data: { message: { content: [{type:'text',text:'...'}] } } }
  const type = String(ev.type || '')
  if (type && !/assistant\/message/.test(type)) return ''
  const d = ev.data || {}
  return pick(d.message) || pick(d.content) || pick(ev.message) || pick(ev.content) || pick(ev.text) || ''
}

export const dshRuntime = new DshRuntimeManager()

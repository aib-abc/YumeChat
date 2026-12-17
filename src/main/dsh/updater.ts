import { session } from 'electron'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { findNode, findNpm } from './node-bin'
import { extractArchive } from './fetch-runtime'
import {
  activeManaged,
  availableVersions,
  bundledManifest,
  compareVersions,
  DSH_PACKAGES,
  listInstalled,
  NPM_REGISTRIES,
  readCurrent,
  resolveRuntime,
  resolveVersion,
  runtimeRoot,
  switchCurrent,
  tryRoot,
  versionDir,
  versionsDir
} from './resolve'
import { markBundledPreparing, markBundledReady } from './bundle-gate'
import { dshService } from './service'
import type { AgentConfig, DshUpdatePhase, DshUpdateState } from '../../shared/types'

/**
 * DeepSeek Harness 的安装 / 更新 / 内置版解压。
 *
 * 状态放在主进程（单例），界面只负责显示：以前「正在安装」只存在于某个面板组件的
 * state 里，切个页面或重启软件就忘了，用户以为没反应又点一次——npm 是独立子进程，
 * 软件重启后它还在跑，于是两三个 npm 同时往同一个目录装，互相覆盖到全部失败。
 *
 * 现在：
 *   - 新版本装进独立的 versions/<版本>.staging-* 目录，验证通过才改名、才切换；当前在用的版本一个文件都不动
 *   - 同一时间只允许一个安装（进程内标志 + 跨进程的 install.lock），上次没装完的孤儿 npm 会被识别并结束
 *   - 用 npm 的 http 日志统计下载进度，界面能看到「已下载 N/M 个包、正在处理哪个、用了多久」
 *   - 卡住（长时间没有任何输出）会自动结束并给出原因；退出软件时一起结束 npm 进程树
 *   - 自动检查更新：启动后一会儿查一次，之后每 6 小时一次；可选自动安装 / 只提醒 / 关闭
 */

export type { DshUpdateState }
type UpdatePhase = DshUpdatePhase

const MAX_LOG = 240

const state: DshUpdateState = {
  phase: 'idle',
  busy: false,
  target: '',
  kind: '',
  auto: false,
  startedAt: 0,
  finishedAt: 0,
  fetched: 0,
  expected: 0,
  currentPkg: '',
  message: '',
  log: [],
  error: '',
  latest: '',
  preview: '',
  checkedAt: 0,
  checkError: '',
  active: { version: '', source: '', root: '' },
  installed: [],
  available: '',
  npm: '',
  progressText: ''
}

type Listener = (s: DshUpdateState) => void
const listeners = new Set<Listener>()
type SwitchListener = (version: string) => void
const switchListeners = new Set<SwitchListener>()
let getCfg: (() => AgentConfig) | null = null

export function onUpdateState(fn: Listener): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** 切换到新版本之后（Harness 官方界面服务要按新版本重启） */
export function onVersionSwitched(fn: SwitchListener): () => void {
  switchListeners.add(fn)
  return () => switchListeners.delete(fn)
}

let emitTimer: NodeJS.Timeout | null = null
function emit(now = false): void {
  const fire = (): void => {
    emitTimer = null
    const snap = getUpdateState()
    for (const fn of Array.from(listeners)) {
      try {
        fn(snap)
      } catch {
        /* ignore */
      }
    }
  }
  if (now) {
    if (emitTimer) clearTimeout(emitTimer)
    fire()
    return
  }
  // 下载阶段每秒几十行日志：合并成每 250ms 推一次，界面不至于被刷爆
  if (!emitTimer) emitTimer = setTimeout(fire, 250)
}

function refreshInstalled(): void {
  try {
    const cfg = getCfg?.()
    const rt = resolveRuntime(cfg?.dshPath)
    state.active = rt.ok ? { version: rt.version, source: rt.source, root: rt.root } : { version: '', source: '', root: '' }
    state.installed = listInstalled().map((v) => ({ version: v.version, source: v.source, current: v.current, ok: v.ok }))
  } catch {
    /* ignore */
  }
}

export function getUpdateState(): DshUpdateState {
  return { ...state, log: state.log.slice(), installed: state.installed.slice(), active: { ...state.active } }
}

function log(line: string): void {
  const t = String(line || '').replace(/\s+$/, '')
  if (!t) return
  state.log.push(t.length > 400 ? t.slice(0, 400) + '…' : t)
  if (state.log.length > MAX_LOG) state.log.splice(0, state.log.length - MAX_LOG)
  emit()
}

function setPhase(phase: UpdatePhase, message: string): void {
  state.phase = phase
  state.message = message
  state.busy = !['idle', 'done', 'error', 'cancelled'].includes(phase)
  if (!state.busy) state.finishedAt = Date.now()
  log('— ' + message)
  emit(true)
}

// ------------------------------------------------------------------ 锁
interface LockInfo {
  appPid: number
  npmPid: number
  at: number
  version: string
  stage: string
}

function lockFile(): string {
  return join(runtimeRoot(), 'install.lock')
}

function readLock(): LockInfo | null {
  try {
    return JSON.parse(readFileSync(lockFile(), 'utf-8')) as LockInfo
  } catch {
    return null
  }
}

function writeLock(info: LockInfo): void {
  try {
    writeFileSync(lockFile(), JSON.stringify(info), 'utf-8')
  } catch {
    /* ignore */
  }
}

function clearLock(): void {
  try {
    rmSync(lockFile(), { force: true })
  } catch {
    /* ignore */
  }
}

function pidAlive(pid: number): boolean {
  if (!pid || pid === process.pid) return pid === process.pid
  try {
    process.kill(pid, 0)
    return true
  } catch (e: any) {
    return e?.code === 'EPERM'
  }
}

/** 读进程命令行（只在启动时清理孤儿 npm 用，PID 可能被别的程序复用，不核对命令行绝不动它） */
function commandLineOf(pid: number): string {
  if (process.platform !== 'win32') return ''
  try {
    const r = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_Process -Filter "ProcessId=' + Number(pid) + '").CommandLine'],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 }
    )
    return String(r.stdout || '').trim()
  } catch {
    return ''
  }
}

function killTree(pid: number): void {
  if (!pid) return
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15000 })
    else process.kill(-pid, 'SIGKILL')
  } catch {
    /* ignore */
  }
}

/** 只删 versions/ 里面的目录，路径不在里面一律拒绝 */
function safeRemove(dir: string): boolean {
  const base = resolve(versionsDir()) + sep
  const target = resolve(dir)
  if (!target.startsWith(base)) return false
  try {
    rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 })
    return !existsSync(target)
  } catch {
    return false
  }
}

/**
 * 启动时收拾上次留下的烂摊子：
 *   - 上次安装到一半软件就退出了，npm 子进程可能还活着（它不随软件退出），会和新安装打架 → 核对命令行后结束它
 *   - 残留的 staging 目录 → 删除
 *   - 1.14 之前直接装在 dsh-runtime/node_modules 的老安装：已经坏了（没有 dsh 主包），或者已有新布局的可用版本 → 删除
 */
export function cleanupStale(): string[] {
  const notes: string[] = []
  const lock = readLock()
  if (lock && lock.appPid !== process.pid && !pidAlive(lock.appPid)) {
    if (lock.npmPid && pidAlive(lock.npmPid)) {
      const cmd = commandLineOf(lock.npmPid)
      if (/npm/i.test(cmd) && /install/i.test(cmd)) {
        killTree(lock.npmPid)
        notes.push('结束了上次没装完的 npm 进程（PID ' + lock.npmPid + '）')
      }
    }
    clearLock()
  }
  // 1.14.0 的老安装方式留下的孤儿 npm（没有锁文件）：必须是本软件那一整套安装参数才算。
  // 另一个 YumeChat（例如开发版和安装版同时开着）正持锁安装时一律不碰。
  const other = readLock()
  const otherBusy = !!other && other.appPid !== process.pid && pidAlive(other.appPid)
  try {
    if (process.platform === 'win32' && !state.busy && !otherBusy) {
      const r = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*npm-cli.js*install*@deepseek-ai/dsh@*' } | ForEach-Object { $_.ProcessId }"
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 12000 }
      )
      const own = readLock()
      for (const s of String(r.stdout || '').split(/\s+/)) {
        const pid = Number(s)
        if (!pid || (own && own.npmPid === pid && own.appPid === process.pid)) continue
        const cmd = commandLineOf(pid)
        // 老版本 spawn npm 时 cwd 是托管目录（命令行里看不到），但它一定带 --save-exact 和整套 6 个包；
        // 用户自己在别处跑的 npm 不会是这个组合
        if (/--save-exact/.test(cmd) && DSH_PACKAGES.every((p) => cmd.includes(p))) {
          killTree(pid)
          notes.push('结束了遗留的 npm 安装进程（PID ' + pid + '），它会和新的安装互相覆盖文件')
        }
      }
    }
  } catch {
    /* ignore */
  }
  // 残留的 staging / old 目录
  try {
    for (const n of readdirSync(versionsDir())) {
      if (!/\.(staging|old)-/.test(n)) continue
      const own = readLock()
      const p = join(versionsDir(), n)
      if (own && own.appPid === process.pid && resolve(own.stage) === resolve(p)) continue
      if (safeRemove(p)) notes.push('清理了残留的临时目录 ' + n)
    }
  } catch {
    /* ignore */
  }
  // 老布局：dsh-runtime/node_modules
  try {
    const legacy = join(runtimeRoot(), 'node_modules')
    if (existsSync(legacy)) {
      const legacyOk = !!tryRoot(runtimeRoot(), 'managed')
      const hasNew = listInstalled().some((v) => v.ok)
      if (!legacyOk || hasNew) {
        rmSync(legacy, { recursive: true, force: true, maxRetries: 2, retryDelay: 300 })
        for (const f of ['package-lock.json', 'sdk-app.cordis.patch.yml']) rmSync(join(runtimeRoot(), f), { force: true })
        notes.push(legacyOk ? '已移除旧布局的运行时（新版本已就绪）' : '已移除上次失败安装留下的残缺运行时')
      }
    }
  } catch {
    /* 文件被占用就下次再清 */
  }
  return notes
}

/**
 * 清理旧版本：只保留「当前版本」「切换之前在用的版本」（回退用）和「安装包内置的版本」（兜底），
 * 其它的删掉（被占用的跳过，下次再删）。
 *
 * 以前保留的是「除当前外版本号最大的那个」：从正式版切去试预览版时，会把一直在用的正式版删掉、留下另一个预览版。
 */
function pruneOldVersions(): void {
  const list = listInstalled()
  const cur = readCurrent()
  const keep = new Set<string>()
  if (cur) keep.add(cur.version)
  if (cur?.previous) keep.add(cur.previous)
  const bm = bundledManifest()
  if (bm) keep.add(bm.version)
  for (const v of list) {
    if (keep.has(v.version)) continue
    // 正在被运行时使用的目录不删
    if (state.active.root && resolve(state.active.root) === resolve(v.dir)) continue
    if (safeRemove(v.dir)) log('已删除旧版本 ' + v.version)
  }
}

// ------------------------------------------------------------------ npm
let child: ChildProcess | null = null
let cancelRequested = false

function humanError(out: string, code: number): string {
  const s = out.slice(-6000)
  if (/ENOSPC/i.test(s)) return '磁盘空间不足（需要约 500MB）'
  if (/EPERM|EBUSY|ENOTEMPTY|EACCES/i.test(s)) return '文件被占用或没有权限（可能是杀毒软件正在扫描刚下载的文件），稍后重试即可'
  if (/ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|socket hang up|network|E50\d|E429/i.test(s)) return '网络连接失败（npm 源连不上或很慢）'
  if (/cnoke|node-gyp|prebuild/i.test(s)) return '原生组件安装失败（koffi / node-pty）'
  if (/not recognized|ENOENT|找不到|不是内部或外部命令/i.test(s)) return '找不到 npm：请重新安装 YumeChat（安装包自带 npm），或安装 Node.js'
  const last = s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /npm error|npm ERR!|error/i.test(l))
    .slice(-4)
    .join('；')
  return '安装失败（退出码 ' + code + '）' + (last ? '：' + last.slice(0, 400) : '')
}

function isNetworkError(out: string): boolean {
  return /ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|socket hang up|E50\d|E429|network/i.test(out.slice(-6000))
}

async function proxyFor(url: string): Promise<string> {
  try {
    const r = await session.defaultSession.resolveProxy(url)
    const m = /PROXY\s+([^;\s]+)/i.exec(r || '')
    return m ? 'http://' + m[1] : ''
  } catch {
    return ''
  }
}

function runNpm(stage: string, registry: string, spec: string[], proxy: string): Promise<{ code: number; out: string; stalled: boolean }> {
  return new Promise((done) => {
    const npm = findNpm()
    state.npm = npm.label
    const args = [
      ...npm.pre,
      'install',
      '--no-audit',
      '--no-fund',
      '--no-update-notifier',
      '--loglevel=http',
      '--save-exact',
      '--registry=' + registry,
      '--fetch-retries=4',
      '--fetch-retry-mintimeout=2000',
      '--fetch-retry-maxtimeout=20000',
      '--fetch-timeout=180000',
      ...(proxy ? ['--proxy=' + proxy, '--https-proxy=' + proxy] : []),
      ...spec
    ]
    /*
     * 进度从 npm 自己的调试日志里读：npm 不在终端里时不会把 http 日志打到 stderr，
     * 但调试日志文件是实时写的。日志目录指到我们自己的目录，才知道该读哪个文件。
     *   解析阶段：数「拿到了多少个包的信息」（http fetch 元数据）
     *   安装阶段：npm 算出要装的包会逐行写「silly ADD node_modules/xxx」，那就是总数；
     *            已装好的数目直接数 staging 目录里出现的 package.json。
     */
    const logsDir = join(runtimeRoot(), 'npm-logs')
    mkdirSync(logsDir, { recursive: true })
    args.splice(npm.pre.length + 1, 0, '--logs-dir=' + logsDir, '--logs-max=6')
    log('$ npm install ' + spec.join(' ') + '（' + npm.label + '，源 ' + registry + (proxy ? '，代理 ' + proxy : '') + '）')
    const startedAt = Date.now()
    let logFile = ''
    let logPos = 0
    let logRest = ''
    let packuments = 0
    let tarballs = 0
    let adds = 0
    let installed = 0
    /** 开始下载包文件那一刻已经拿到的包信息数 ≈ 要装的包总数（npm 的 ADD 汇总行出现得很晚，不能等它） */
    let resolvedAt = 0
    const scanLog = (): boolean => {
      let grew = false
      try {
        if (!logFile) {
          const files = readdirSync(logsDir)
            .filter((n) => n.endsWith('.log'))
            .map((n) => ({ n, t: statSync(join(logsDir, n)).mtimeMs }))
            .filter((x) => x.t >= startedAt - 3000)
            .sort((a, b) => b.t - a.t)
          if (files[0]) logFile = join(logsDir, files[0].n)
        }
        if (!logFile) return false
        const size = statSync(logFile).size
        if (size <= logPos) return false
        const fd = openSync(logFile, 'r')
        const buf = Buffer.alloc(Math.min(size - logPos, 4 * 1024 * 1024))
        readSync(fd, buf, 0, buf.length, logPos)
        closeSync(fd)
        logPos += buf.length
        grew = true
        const lines = (logRest + buf.toString('utf8')).split(/\r?\n/)
        logRest = lines.pop() || ''
        for (const line of lines) {
          const m = /http fetch GET 2\d\d (\S+)/.exec(line)
          if (m) {
            const path = decodeURIComponent(m[1].replace(/^https?:\/\/[^/]+\//, '').replace(/\?.*$/, ''))
            if (/\.tgz$/.test(path)) {
              // 官方源：<包名>/-/<文件>.tgz；国内镜像：packages/<包名>/<版本>/<文件>.tgz
              if (!tarballs) resolvedAt = packuments
              tarballs++
              state.currentPkg = path.includes('/-/') ? path.split('/-/')[0] : path.replace(/^packages\//, '').split('/').slice(0, -2).join('/')
            } else {
              packuments++
              state.currentPkg = path.replace(/%2f/gi, '/')
            }
            continue
          }
          if (/silly ADD node_modules\//.test(line)) adds++
        }
      } catch {
        /* 日志还没建好 / 被占用：下一秒再读 */
      }
      return grew
    }
    const countInstalled = (): number => {
      const nm = join(stage, 'node_modules')
      let n = 0
      let names: string[] = []
      try {
        names = readdirSync(nm)
      } catch {
        return 0
      }
      for (const a of names) {
        if (a.startsWith('.')) continue
        if (a.startsWith('@')) {
          let sub: string[] = []
          try {
            sub = readdirSync(join(nm, a))
          } catch {
            continue
          }
          for (const b of sub) if (existsSync(join(nm, a, b, 'package.json'))) n++
        } else if (existsSync(join(nm, a, 'package.json'))) n++
      }
      return n
    }
    let out = ''
    let lastOutput = Date.now()
    let stalled = false
    let ticks = 0
    let p: ChildProcess
    try {
      p = spawn(npm.cmd, args, {
        cwd: stage,
        shell: npm.shell,
        windowsHide: true,
        env: { ...npm.env, NPM_CONFIG_UPDATE_NOTIFIER: 'false', NO_UPDATE_NOTIFIER: '1', npm_config_loglevel: 'http' }
      })
    } catch (e: any) {
      done({ code: -1, out: String(e?.message || e), stalled: false })
      return
    }
    child = p
    const lk = readLock()
    if (lk) writeLock({ ...lk, npmPid: p.pid || 0 })
    const tick = setInterval(() => {
      ticks++
      if (scanLog()) lastOutput = Date.now()
      if ((tarballs > 0 || adds > 0) && ticks % 2 === 0) {
        const n = countInstalled()
        if (n !== installed) {
          installed = n
          lastOutput = Date.now()
        }
      }
      if (tarballs > 0 || adds > 0) {
        const total = Math.max(adds, resolvedAt, installed, 1)
        if (state.phase === 'downloading') setPhase('installing', '依赖已解析完，正在下载并安装约 ' + total + ' 个包…')
        state.fetched = Math.min(Math.max(installed, tarballs), total)
        state.expected = total
        state.progressText = '已下载并安装 ' + state.fetched + ' / ' + (adds ? '' : '约 ') + total + ' 个包'
      } else {
        state.fetched = 0
        state.expected = 0
        state.progressText = packuments ? '正在解析依赖：已获取 ' + packuments + ' 个包的信息' : '正在连接 npm 源…'
      }
      // 大包（libreoffice 等几十 MB）下载时会有一阵没动静；十分钟一点进展都没有才算卡死
      if (Date.now() - lastOutput > 10 * 60 * 1000) {
        stalled = true
        log('超过 10 分钟没有任何进展，判定为卡住，结束安装')
        killTree(p.pid || 0)
      }
      emit()
    }, 1000)
    const feed = (b: Buffer): void => {
      lastOutput = Date.now()
      const s = b.toString('utf-8')
      out += s
      if (out.length > 200000) out = out.slice(-100000)
      for (const raw of s.split(/\r?\n/)) {
        const line = raw.trim()
        if (!line) continue
        // 进度看调试日志（见 scanLog）；终端输出里只留警告 / 错误 / 安装脚本的输出
        if (!/^npm http/.test(line)) log(line)
      }
      emit()
    }
    p.stdout?.on('data', feed)
    p.stderr?.on('data', feed)
    p.on('error', (e) => {
      out += '\n' + e.message
    })
    p.on('close', (code) => {
      clearInterval(tick)
      scanLog()
      if (child === p) child = null
      if (code !== 0 && logFile) log('npm 详细日志：' + logFile)
      done({ code: code ?? -1, out, stalled })
    })
  })
}

function verifyRuntime(dir: string, expectVersion: string): Promise<{ ok: boolean; detail: string }> {
  return new Promise((done) => {
    const rt = tryRoot(dir, 'managed')
    if (!rt) {
      done({ ok: false, detail: '安装目录里缺少 dsh 或 sdk-client 包' })
      return
    }
    if (expectVersion && rt.version !== expectVersion) {
      done({ ok: false, detail: '装出来的版本是 ' + rt.version + '，不是 ' + expectVersion })
      return
    }
    const node = findNode()
    const env: Record<string, string> = { ...(process.env as Record<string, string>), DSH_HOME: join(dir, '.verify-home') }
    if (node.kind === 'electron') env.ELECTRON_RUN_AS_NODE = '1'
    let out = ''
    let settled = false
    const p = spawn(node.path, [rt.dshBin, '--version'], { cwd: dir, env, windowsHide: true })
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      killTree(p.pid || 0)
      done({ ok: false, detail: '运行 dsh --version 超时' })
    }, 90000)
    p.stdout?.on('data', (b: Buffer) => (out += b.toString()))
    p.stderr?.on('data', (b: Buffer) => (out += b.toString()))
    p.on('error', (e) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      done({ ok: false, detail: '无法启动 node：' + e.message })
    })
    p.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        rmSync(join(dir, '.verify-home'), { recursive: true, force: true })
      } catch {
        /* ignore */
      }
      const v = out.trim().split(/\s+/).pop() || ''
      if (code === 0 && (!expectVersion || out.includes(expectVersion))) done({ ok: true, detail: 'dsh --version → ' + v })
      else done({ ok: false, detail: 'dsh --version 退出码 ' + code + '：' + out.trim().slice(-300) })
    })
  })
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms))
}

/** staging → 正式目录。Windows 上杀毒软件刚扫完的文件句柄可能还没放，改名要多试几次 */
async function finalize(stage: string, version: string, source: 'npm' | 'bundled', doSwitch = true): Promise<void> {
  writeFileSync(join(stage, '.yuki-source'), source, 'utf-8')
  const dest = versionDir(version)
  if (existsSync(dest)) {
    const aside = dest + '.old-' + Date.now()
    let moved = false
    for (let i = 0; i < 10 && !moved; i++) {
      try {
        renameSync(dest, aside)
        moved = true
      } catch {
        await sleep(500)
      }
    }
    if (!moved) throw new Error('旧的同版本目录被占用，无法替换：' + dest)
    void sleep(2000).then(() => safeRemove(aside))
  }
  let lastErr: any = null
  for (let i = 0; i < 20; i++) {
    try {
      renameSync(stage, dest)
      lastErr = null
      break
    } catch (e) {
      lastErr = e
      await sleep(500)
    }
  }
  if (lastErr) throw new Error('无法把安装目录改名为正式目录（文件被占用）：' + String(lastErr?.message || lastErr))
  if (doSwitch) switchCurrent(version, source)
}

/** 新版本就绪：空闲时立刻关掉旧运行时（下一个任务按新版本拉起）；忙时让正在跑的任务跑完，之后自然切换 */
async function afterSwitch(version: string): Promise<void> {
  refreshInstalled()
  try {
    if (!dshService.isBusy) await dshService.dispose()
  } catch {
    /* ignore */
  }
  for (const fn of Array.from(switchListeners)) {
    try {
      fn(version)
    } catch {
      /* ignore */
    }
  }
  setTimeout(() => {
    try {
      pruneOldVersions()
      refreshInstalled()
      emit()
    } catch {
      /* ignore */
    }
  }, 5000)
}

export interface InstallResult {
  ok: boolean
  message: string
  version: string
}

function begin(kind: 'npm' | 'bundled', target: string, auto: boolean): void {
  state.kind = kind
  state.target = target
  state.auto = auto
  state.startedAt = Date.now()
  state.finishedAt = 0
  state.fetched = 0
  state.progressText = ''
  state.currentPkg = ''
  state.error = ''
  // 不清空：启动时「清理了残留安装」之类的记录也要留着给用户看；用分隔线隔开每一次
  if (state.log.length) state.log.push('────────')
  cancelRequested = false
}

/**
 * 在线安装 / 更新到指定版本（latest / alpha / 具体版本号）。
 * 同一时间只允许一个；返回时安装已经结束（成功、失败或取消）。
 */
export async function installVersion(spec: string, opts: { auto?: boolean; force?: boolean } = {}): Promise<InstallResult> {
  if (state.busy) return { ok: false, message: '已经有一个安装在进行中（' + (state.target || '') + '），请等它结束', version: '' }
  const lk = readLock()
  if (lk && lk.appPid !== process.pid && pidAlive(lk.appPid) && Date.now() - lk.at < 3 * 3600 * 1000) {
    return { ok: false, message: '另一个 YumeChat 正在安装 Harness（进程 ' + lk.appPid + '），请等它结束或关掉它', version: '' }
  }
  begin('npm', spec, !!opts.auto)
  setPhase('checking', '正在确认版本号…')
  const rv = await resolveVersion(spec)
  if (!rv.version) {
    state.error = rv.error || '无法确定要安装的版本'
    setPhase('error', state.error)
    return { ok: false, message: state.error, version: '' }
  }
  const version = rv.version
  state.target = version
  // 同版本已经装好且可用：直接切过去，不重复下载
  const existing = tryRoot(versionDir(version), 'managed')
  if (existing && !opts.force) {
    setPhase('switching', version + ' 已经装好，直接切换')
    switchCurrent(version, existsSync(join(versionDir(version), '.yuki-source')) && readFileSync(join(versionDir(version), '.yuki-source'), 'utf-8').trim() === 'bundled' ? 'bundled' : 'npm')
    await afterSwitch(version)
    setPhase('done', '已切换到 DeepSeek Harness ' + version)
    return { ok: true, message: '已切换到 DeepSeek Harness ' + version, version }
  }

  const stage = versionDir(version) + '.staging-' + Date.now()
  mkdirSync(stage, { recursive: true })
  writeLock({ appPid: process.pid, npmPid: 0, at: Date.now(), version, stage })
  writeFileSync(join(stage, 'package.json'), JSON.stringify({ name: 'yumechat-dsh-runtime', private: true, version: '1.0.0' }, null, 2), 'utf-8')
  state.expected = 0
  const spec6 = DSH_PACKAGES.map((p) => p + '@' + version)
  try {
    let result: { code: number; out: string; stalled: boolean } = { code: -1, out: '', stalled: false }
    for (let i = 0; i < NPM_REGISTRIES.length; i++) {
      const registry = NPM_REGISTRIES[i]
      // 海外源才走系统代理；国内镜像直连更快
      const proxy = i > 0 ? await proxyFor(registry) : ''
      setPhase('downloading', '正在下载 DeepSeek Harness ' + version + '（' + (i === 0 ? '国内镜像' : 'npm 官方源') + '）…')
      result = await runNpm(stage, registry, spec6, proxy)
      if (cancelRequested) break
      if (result.code === 0) break
      if (!isNetworkError(result.out) || i === NPM_REGISTRIES.length - 1) break
      log('这个源连不上，换下一个源重试…')
      try {
        rmSync(join(stage, 'node_modules'), { recursive: true, force: true, maxRetries: 3 })
        rmSync(join(stage, 'package-lock.json'), { force: true })
      } catch {
        /* ignore */
      }
    }
    if (cancelRequested) throw new Error('__cancelled__')
    if (result.code !== 0) throw new Error(result.stalled ? '安装卡住了（10 分钟没有任何进展），已自动结束；请检查网络后重试' : humanError(result.out, result.code))

    setPhase('verifying', '正在验证新版本能否启动…')
    const v = await verifyRuntime(stage, version)
    log(v.detail)
    if (!v.ok) throw new Error('新版本验证失败：' + v.detail)

    setPhase('switching', '正在切换到 ' + version + '…')
    await finalize(stage, version, 'npm')
    await afterSwitch(version)
    const sec = Math.round((Date.now() - state.startedAt) / 1000)
    setPhase('done', '已更新到 DeepSeek Harness ' + version + '（用时 ' + sec + ' 秒）')
    return { ok: true, message: state.message, version }
  } catch (e: any) {
    const cancelled = cancelRequested || String(e?.message) === '__cancelled__'
    state.error = cancelled ? '' : String(e?.message || e)
    safeRemove(stage)
    refreshInstalled()
    setPhase(cancelled ? 'cancelled' : 'error', cancelled ? '已取消安装，当前版本不受影响' : state.error + '（当前版本不受影响）')
    return { ok: false, message: state.message, version: '' }
  } finally {
    const own = readLock()
    if (own && own.appPid === process.pid) clearLock()
  }
}

export function cancelInstall(): boolean {
  if (!state.busy || state.kind !== 'npm') return false
  cancelRequested = true
  if (child?.pid) killTree(child.pid)
  log('正在取消…')
  return true
}

/** 退出软件时：npm 是独立进程树，不结束它就会在后台一直跑，下次启动和新安装打架 */
export function shutdownUpdater(): void {
  if (child?.pid) {
    cancelRequested = true
    killTree(child.pid)
  }
  const own = readLock()
  if (own && own.appPid === process.pid) clearLock()
}

// ------------------------------------------------------------------ 内置版
let bundledJob: Promise<void> | null = null

/**
 * 安装包里带了一份 Harness（runtime/dsh/*.zip）。
 *   - 第一次启动（或软件升级后内置版比当前用的新）：在后台解压并切换过去，期间运行时 / 官方界面先等它；
 *   - 当前用的是在线更新装的更新版本：内置版也解压出来放着当兜底（随时可以切回正式版），但不切换、也不让任务等它。
 */
export function ensureBundled(): Promise<void> {
  if (bundledJob) return bundledJob
  bundledJob = (async () => {
    const m = bundledManifest()
    if (!m) return
    const cur = activeManaged()
    const curNewer = !!(cur && cur.version && cur.source !== 'dev' && compareVersions(cur.version, m.version) >= 0)
    const dir = versionDir(m.version)
    if (tryRoot(dir, 'bundled')) {
      if (!curNewer) {
        switchCurrent(m.version, 'bundled')
        refreshInstalled()
        emit(true)
      }
      return
    }
    if (state.busy) return
    if (!curNewer) markBundledPreparing()
    begin('bundled', m.version, false)
    state.expected = 0
    const stage = dir + '.staging-' + Date.now()
    try {
      setPhase(
        'preparing',
        curNewer
          ? '正在解压内置的 DeepSeek Harness ' + m.version + ' 作为备用版本（不影响当前的 ' + cur?.version + '）…'
          : '首次启动：正在准备内置的 DeepSeek Harness ' + m.version + '（解压约 ' + Math.round(m.bytes / 1024 / 1024) + 'MB，只做一次）…'
      )
      mkdirSync(stage, { recursive: true })
      const ctl = new AbortController()
      await extractArchive(m.archivePath, stage, ctl.signal)
      setPhase('verifying', '正在验证内置版本…')
      const v = await verifyRuntime(stage, m.version)
      log(v.detail)
      if (!v.ok) throw new Error('内置版本验证失败：' + v.detail)
      setPhase('switching', curNewer ? '正在放好备用版本…' : '正在启用内置版本…')
      await finalize(stage, m.version, 'bundled', !curNewer)
      if (!curNewer) await afterSwitch(m.version)
      else refreshInstalled()
      setPhase('done', curNewer ? '内置的 ' + m.version + ' 已作为备用版本放好' : '内置的 DeepSeek Harness ' + m.version + ' 已就绪')
    } catch (e: any) {
      safeRemove(stage)
      state.error = String(e?.message || e)
      setPhase('error', '准备内置 Harness 失败：' + state.error)
    } finally {
      markBundledReady()
    }
  })().finally(() => {
    bundledJob = null
  })
  return bundledJob
}

// ------------------------------------------------------------------ 检查更新
export async function checkForUpdates(opts: { auto?: boolean } = {}): Promise<DshUpdateState> {
  const v = await availableVersions()
  state.checkedAt = Date.now()
  state.latest = v.latest
  state.preview = v.preview || ''
  state.checkError = v.error || ''
  refreshInstalled()
  const cfg = getCfg?.()
  const channel = cfg?.dshChannel === 'preview' ? 'preview' : 'stable'
  const want = channel === 'preview' && state.preview ? state.preview : state.latest
  const have = state.active.version
  state.available = want && (!have || compareVersions(want, have) > 0) ? want : ''
  emit(true)
  if (opts.auto && state.available && cfg) {
    const mode = cfg.dshAutoUpdate || 'auto'
    // 用户自己指定了 dsh 目录：托管目录装了新版本也不会生效，不自动装
    const custom = !!String(cfg.dshPath || '').trim()
    if (mode === 'auto' && !custom && !state.busy) {
      log('发现新版本 ' + state.available + '，自动更新中（不影响正在使用的版本）')
      void installVersion(state.available, { auto: true })
    }
  }
  return getUpdateState()
}

let autoTimer: NodeJS.Timeout | null = null

/**
 * 启动后台维护：清理残留 → 解压内置版 → 稍后检查更新，之后每 6 小时一次。
 * Harness 发新版时，开着的软件最晚 6 小时内就会知道（自动模式下直接在后台装好）。
 */
export function startDshMaintenance(cfgGetter: () => AgentConfig): void {
  getCfg = cfgGetter
  setTimeout(() => {
    try {
      for (const n of cleanupStale()) log(n)
    } catch {
      /* ignore */
    }
    refreshInstalled()
    emit(true)
    void ensureBundled().then(() => {
      refreshInstalled()
      emit(true)
    })
  }, 2500)
  const run = (): void => {
    const cfg = getCfg?.()
    if (!cfg || cfg.dshAutoUpdate === 'off') return
    void checkForUpdates({ auto: true }).catch(() => undefined)
  }
  setTimeout(run, 45000)
  if (autoTimer) clearInterval(autoTimer)
  autoTimer = setInterval(run, 6 * 3600 * 1000)
}

/** 切换到已经装好的某个版本（回退用） */
export async function useInstalledVersion(version: string): Promise<InstallResult> {
  if (state.busy) return { ok: false, message: '正在安装，稍后再切换', version: '' }
  const dir = versionDir(version)
  const hit = tryRoot(dir, 'managed')
  if (!hit) return { ok: false, message: '版本 ' + version + ' 不完整或不存在', version: '' }
  const src = existsSync(join(dir, '.yuki-source')) && readFileSync(join(dir, '.yuki-source'), 'utf-8').trim() === 'bundled' ? 'bundled' : 'npm'
  switchCurrent(version, src)
  await afterSwitch(version)
  emit(true)
  return { ok: true, message: '已切换到 DeepSeek Harness ' + version, version }
}

/** 界面打开时调用：刷新「当前生效版本 / 已安装版本」再返回 */
export function refreshUpdateState(): DshUpdateState {
  refreshInstalled()
  return getUpdateState()
}

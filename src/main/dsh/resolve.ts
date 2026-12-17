import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { linkCapableDir, runtimeDir, userDir } from '../util'
import { compareVersions } from '../../shared/semver'
import { netFetch } from '../net-dns'
import { directoryStats } from '../directory-stats'

export interface DshRuntime {
  ok: boolean
  /** dsh 的 JS 入口（DeepSeekHarness 的 dshBin 必须是 JS 文件，不能是 .exe/.cmd） */
  dshBin: string
  dshPackageDir: string
  sdkPath: string
  patches: string[]
  version: string
  /**
   * custom = 设置里指定的目录；managed = 在线更新装的；bundled = 安装包内置的；
   * dev = 本机找到的 dsh 源码 checkout（最后的兜底）
   */
  source: 'custom' | 'managed' | 'bundled' | 'dev'
  /** 安装根目录（node_modules 的上一级；源码 checkout 时是仓库根） */
  root: string
  message: string
}

export const DSH_PACKAGES = [
  '@deepseek-ai/dsh',
  '@deepseek-ai/dsh-sdk-client',
  '@deepseek-ai/dsh-headless',
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-sdk-app',
  '@deepseek-ai/dsh-sdk-jsonrpc-server'
]

/*
 * 托管运行时布局（全部在支持链接的卷上，见 linkCapableDir）：
 *
 *   dsh-runtime/
 *     versions/<版本>/          每个版本一份完整安装（package.json + node_modules）
 *       .yuki-source            npm | bundled（在线装的还是安装包内置的）
 *     versions/<版本>.staging-* 正在安装 / 解压的临时目录，验证通过才改名成正式目录
 *     current.json              当前使用的版本
 *     install.lock              安装锁（防止两个 npm 同时往一个目录里装）
 *
 * 以前是「直接往 dsh-runtime/node_modules 里装」：装到一半失败、或者两个 npm 同时跑，
 * 正在用的运行时就一起坏掉（1.14.0 实测：连点三次更新，三个 npm 互相覆盖文件全部回滚，
 * 托管目录里连 dsh 主包都没了，软件只好退回本机一份很旧的源码 checkout——看起来就是「更新了没变化」）。
 * 现在新版本装在独立目录里，验证通过才切换，旧版本始终可用。
 */
export function runtimeRoot(): string {
  const dir = join(linkCapableDir(), 'dsh-runtime')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function versionsDir(): string {
  const dir = join(runtimeRoot(), 'versions')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** 版本号当目录名：只保留安全字符 */
export function versionDir(version: string): string {
  return join(versionsDir(), String(version).replace(/[^\w.+-]/g, '_'))
}

export interface CurrentPointer {
  version: string
  source: 'npm' | 'bundled'
  at: number
  /** 切换之前在用的版本（清理旧版本时要保留它，方便回退） */
  previous?: string
}

function currentFile(): string {
  return join(runtimeRoot(), 'current.json')
}

export function readCurrent(): CurrentPointer | null {
  try {
    const j = JSON.parse(readFileSync(currentFile(), 'utf-8').replace(/^\uFEFF/, ''))
    if (j && typeof j.version === 'string' && j.version) {
      return {
        version: j.version,
        source: j.source === 'bundled' ? 'bundled' : 'npm',
        at: Number(j.at) || 0,
        previous: typeof j.previous === 'string' && j.previous ? j.previous : undefined
      }
    }
  } catch {
    /* 没有或损坏：按「最新的可用版本」处理 */
  }
  return null
}

export function writeCurrent(p: CurrentPointer): void {
  writeFileSync(currentFile(), JSON.stringify(p, null, 2), 'utf-8')
}

/** 切换到某个版本，并记下切换前在用的那个（回退 / 清理时保留它） */
export function switchCurrent(version: string, source: 'npm' | 'bundled'): void {
  const old = readCurrent()
  const previous = old && old.version !== version ? old.version : old?.previous
  writeCurrent({ version, source, at: Date.now(), previous })
}

export function sourceMarkerOf(dir: string): 'npm' | 'bundled' {
  try {
    return readFileSync(join(dir, '.yuki-source'), 'utf-8').trim() === 'bundled' ? 'bundled' : 'npm'
  } catch {
    return 'npm'
  }
}

export function agentWorkspace(configured?: string): string {
  const p = (configured || '').trim()
  const dir = p ? resolve(p) : join(userDir('agent-workspace'), 'default')
  mkdirSync(dir, { recursive: true })
  return dir
}

function pkgDirIn(root: string, name: string): string {
  return join(root, 'node_modules', ...name.split('/'))
}

function readManifest(p: string): any {
  try {
    return JSON.parse(readFileSync(join(p, 'package.json'), 'utf-8'))
  } catch {
    return null
  }
}

function binEntryOf(pkgDir: string): string {
  const m = readManifest(pkgDir)
  if (!m) return ''
  const b = typeof m.bin === 'object' && m.bin ? m.bin.dsh : m.bin
  return typeof b === 'string' ? resolve(pkgDir, b) : ''
}

function sdkEntryOf(pkgDir: string): string {
  const m = readManifest(pkgDir)
  if (!m) return ''
  const exp = m.exports && m.exports['.']
  const rel = (exp && (exp.import || exp.default || exp.require)) || m.main || 'lib/index.js'
  const p = resolve(pkgDir, typeof rel === 'string' ? rel : 'lib/index.js')
  if (existsSync(p)) return p
  const fb = resolve(pkgDir, 'lib', 'index.js')
  return existsSync(fb) ? fb : ''
}

const DSH_APP_PATCH = 'cordis.patch.yml'

/**
 * 识别 dsh 源码 checkout（pnpm 工作区）。
 * 这类目录的依赖不在根 node_modules，而是分布在各个 package 下，
 * 所以直接按仓库结构定位 CLI 入口与 SDK 客户端。
 */
function tryCheckout(root: string, source: DshRuntime['source']): DshRuntime | null {
  const cliDir = join(root, 'apps', 'cli')
  const cliBin = join(cliDir, 'lib', 'bin.js')
  const sdkPkg = join(root, 'packages', 'sdk', 'client')
  if (!existsSync(cliBin) || !existsSync(join(sdkPkg, 'package.json'))) return null
  const sdk = sdkEntryOf(sdkPkg)
  if (!sdk) return null
  const patches: string[] = []
  const appPatch = join(root, 'packages', 'bundle', 'sdk-app', DSH_APP_PATCH)
  if (existsSync(appPatch)) patches.push(appPatch)
  const version = String(readManifest(cliDir)?.version || '')
  return {
    ok: true,
    dshBin: cliBin,
    dshPackageDir: cliDir,
    sdkPath: sdk,
    patches,
    version,
    source,
    root,
    message: 'DeepSeek Harness 源码 checkout ' + (version ? 'v' + version : '')
  }
}

/** 识别 npm 安装形态：根目录下 node_modules/@deepseek-ai/* */
export function tryRoot(root: string, source: DshRuntime['source']): DshRuntime | null {
  if (!root || !existsSync(root)) return null
  const checkout = tryCheckout(root, source)
  if (checkout) return checkout
  const dshPkg = pkgDirIn(root, '@deepseek-ai/dsh')
  const sdkPkg = pkgDirIn(root, '@deepseek-ai/dsh-sdk-client')
  if (!existsSync(join(dshPkg, 'package.json')) || !existsSync(join(sdkPkg, 'package.json'))) return null
  const bin = binEntryOf(dshPkg)
  const sdk = sdkEntryOf(sdkPkg)
  if (!bin || !existsSync(bin) || !sdk) return null
  const patches: string[] = []
  const local = join(root, 'sdk-app.cordis.patch.yml')
  if (existsSync(local)) patches.push(local)
  const appPatch = join(pkgDirIn(root, '@deepseek-ai/dsh-sdk-app'), DSH_APP_PATCH)
  if (existsSync(appPatch)) patches.push(appPatch)
  const version = String(readManifest(dshPkg)?.version || '')
  const label =
    source === 'bundled' ? '（内置）' : source === 'managed' ? '（在线更新）' : source === 'custom' ? '（自定义目录）' : ''
  return {
    ok: true,
    dshBin: bin,
    dshPackageDir: dshPkg,
    sdkPath: sdk,
    patches,
    version,
    source,
    root,
    message: 'DeepSeek Harness ' + (version || '未知版本') + label
  }
}

export interface InstalledVersion {
  version: string
  dir: string
  source: 'npm' | 'bundled'
  ok: boolean
  current: boolean
}

/** versions/ 下所有正式目录（不含 staging / old），新的在前 */
export function listInstalled(): InstalledVersion[] {
  const dir = versionsDir()
  const cur = readCurrent()
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const out: InstalledVersion[] = []
  for (const n of names) {
    if (/\.(staging|old)-/.test(n)) continue
    const p = join(dir, n)
    try {
      if (!statSync(p).isDirectory()) continue
    } catch {
      continue
    }
    const src = sourceMarkerOf(p)
    const hit = tryRoot(p, src === 'bundled' ? 'bundled' : 'managed')
    const version = hit?.version || n
    out.push({ version, dir: p, source: src, ok: !!hit, current: !!cur && cur.version === version })
  }
  return out.sort((a, b) => compareVersions(b.version, a.version))
}

/** 安装包里带的 Harness（runtime/dsh/manifest.json） */
export interface BundledManifest {
  version: string
  archive: string
  sha256: string
  bytes: number
  files: number
  packages: number
  omitted: string[]
  createdAt: string
}

export function bundledManifest(): (BundledManifest & { archivePath: string }) | null {
  const base = runtimeDir()
  if (!base) return null
  const dir = join(base, 'dsh')
  try {
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf-8').replace(/^\uFEFF/, '')) as BundledManifest
    if (!m?.version || !m.archive) return null
    const archivePath = join(dir, m.archive)
    if (!existsSync(archivePath)) return null
    return { ...m, archivePath }
  } catch {
    return null
  }
}

/** 托管目录里当前生效的那一份（current.json 指向的；它坏了就用最新的可用版本） */
export function activeManaged(): DshRuntime | null {
  const cur = readCurrent()
  if (cur) {
    const d = versionDir(cur.version)
    const hit = tryRoot(d, sourceMarkerOf(d) === 'bundled' ? 'bundled' : 'managed')
    if (hit) return hit
  }
  for (const v of listInstalled()) {
    if (!v.ok) continue
    const hit = tryRoot(v.dir, v.source === 'bundled' ? 'bundled' : 'managed')
    if (hit) return hit
  }
  // 1.14 之前的老布局：直接装在 dsh-runtime/node_modules
  return tryRoot(runtimeRoot(), 'managed')
}

/**
 * 本机可能已有 dsh checkout 的地方。
 * 只有托管目录和内置都不可用时才会走到这里。
 */
function devCandidates(): string[] {
  const out: string[] = []
  const push = (p?: string): void => {
    if (p && !out.includes(p)) out.push(p)
  }
  const home = process.env.USERPROFILE || process.env.HOME || ''
  push(resolve(home, 'deepseek-harness'))
  const dshHome = process.env.DSH_HOME || ''
  if (dshHome) {
    push(resolve(dshHome, '..', 'deepseek-harness'))
    push(resolve(dshHome, '..', '..', 'deepseek-harness'))
  }
  let cur = resolve(app.getAppPath())
  for (let i = 0; i < 3; i++) {
    push(resolve(cur, 'deepseek-harness'))
    push(cur)
    cur = resolve(cur, '..')
  }
  const roots = ['D:', 'E:', 'C:', resolve(home, 'Documents'), resolve(home, 'projects'), resolve(home, 'code')]
  for (const r of roots) {
    push(resolve(r, 'deepseek-harness'))
    let names: string[] = []
    try {
      names = readdirSync(r)
    } catch {
      continue
    }
    for (const n of names) {
      const p = resolve(r, n)
      push(p)
      push(resolve(p, 'deepseek-harness'))
    }
    // 再下一层（例如 D:\1deepseek harness\<某个名字>\deepseek-harness）
    for (const n of names) {
      const p = resolve(r, n)
      let sub: string[] = []
      try {
        sub = readdirSync(p)
      } catch {
        continue
      }
      for (const s of sub) push(resolve(p, s))
    }
  }
  return out
}

/**
 * 目录扫描会有成百上千个候选，逐个 stat 也只在前面的快速候选都没命中时才做，
 * 而且只检查两个已知文件是否存在，开销很小（毫秒级）。
 */
function probeCandidates(list: string[]): DshRuntime | null {
  for (const dir of list) {
    const hit = tryRoot(dir, 'dev')
    if (hit) return hit
  }
  return null
}

let devCache: { at: number; hit: DshRuntime | null } | null = null

/**
 * 解析可用的 DSH 运行时，优先级：
 *   1. 设置里指定的目录（checkout 或已安装目录）
 *   2. 托管目录里当前生效的版本（在线更新装的，或首次启动时从安装包解出来的内置版）
 *   3. 本机已有的 dsh checkout（兜底；以前它排在前面，用户会莫名其妙用上一份很旧的源码）
 */
export function resolveRuntime(configuredPath?: string): DshRuntime {
  const fail: DshRuntime = {
    ok: false,
    dshBin: '',
    dshPackageDir: '',
    sdkPath: '',
    patches: [],
    version: '',
    source: 'managed',
    root: '',
    message: '未检测到 DeepSeek Harness 运行时'
  }

  const custom = (configuredPath || '').trim()
  if (custom) {
    const hit = tryRoot(resolve(custom), 'custom')
    if (hit) return hit
    const hit2 = tryRoot(resolve(custom, '..', '..'), 'custom')
    if (hit2) return hit2
    const hit3 = tryRoot(resolve(custom, '..'), 'custom')
    if (hit3) return hit3
  }

  const managed = activeManaged()
  if (managed) return managed

  // 盘符扫描比较重：结果缓存一分钟
  if (devCache && Date.now() - devCache.at < 60000) return devCache.hit || fail
  const dev = probeCandidates(devCandidates())
  devCache = { at: Date.now(), hit: dev }
  return dev || fail
}

/** 调试用：列出候选目录与命中结果 */
export function debugCandidates(): { dir: string; result: string }[] {
  const list: { dir: string; result: string }[] = []
  const push = (dir: string): void => {
    const hit = tryRoot(dir, 'dev')
    list.push({
      dir,
      result: hit ? '命中 ' + hit.source + ' v' + hit.version : existsSync(dir) ? '存在但无 dsh' : '不存在'
    })
  }
  for (const v of listInstalled()) push(v.dir)
  push(runtimeRoot())
  for (const d of devCandidates()) push(d)
  return list
}

// ---------------------------------------------------------------------------
export interface NpmVersionInfo {
  /** 正式通道（dist-tag latest） */
  latest: string
  /** 预览通道（dist-tag alpha / next 里最新的那个） */
  preview: string
  /** 按发布时间从新到旧 */
  versions: string[]
  /** 查询失败时的原因（界面要能看到，而不是静默没反应） */
  error?: string
  registry?: string
}

export { compareVersions }

export const NPM_REGISTRIES = ['https://registry.npmmirror.com/', 'https://registry.npmjs.org/']

export async function fetchManifest(name: string): Promise<{ json: any; registry: string } | { error: string }> {
  const errors: string[] = []
  for (const base of NPM_REGISTRIES) {
    try {
      const ctl = new AbortController()
      const t = setTimeout(() => ctl.abort(), 15000)
      const res = await netFetch(base + name.replace('/', '%2F'), { signal: ctl.signal })
      clearTimeout(t)
      if (!res.ok) {
        errors.push(base + ' HTTP ' + res.status)
        continue
      }
      return { json: await res.json(), registry: base }
    } catch (e: any) {
      errors.push(base + ' ' + String(e?.name === 'AbortError' ? '超时' : e?.message || e))
    }
  }
  return { error: errors.join('；') }
}

export async function availableVersions(): Promise<NpmVersionInfo> {
  const r = await fetchManifest('@deepseek-ai/dsh')
  if ('error' in r) return { latest: '', preview: '', versions: [], error: '无法连接 npm：' + r.error }
  const j = r.json
  const time = j.time || {}
  const versions = Object.keys(j.versions || {}).sort(
    (a, b) => String(time[b] || '').localeCompare(String(time[a] || '')) || compareVersions(b, a)
  )
  const tags = j['dist-tags'] || {}
  const latest = String(tags.latest || versions[0] || '')
  const preview = [tags.alpha, tags.next, tags.beta].filter(Boolean).map(String).sort((a, b) => compareVersions(b, a))[0] || ''
  return { latest, preview: preview && compareVersions(preview, latest) > 0 ? preview : '', versions, registry: r.registry }
}

/**
 * 把「latest / alpha / 具体版本」解析成一个确定的版本号。
 *
 * 教训：以前直接装 `每个包@latest`，但这几个包各自的 latest 标签指向完全不同的版本
 * （dsh@latest = 0.2.0-rc.2，dsh-sdk-client@latest / dsh-base@latest 还停在 0.0.1-rc.1），
 * 装出来是一套互不兼容的运行时——「检查更新 / 一键安装」看起来成功、实际跑不起来。
 * 现在先取 @deepseek-ai/dsh 的版本号，所有包都钉在这一个版本上。
 */
export async function resolveVersion(spec: string): Promise<{ version: string; error?: string }> {
  const s = String(spec || '').trim() || 'latest'
  if (/^\d+\.\d+\.\d+/.test(s)) return { version: s }
  const r = await fetchManifest('@deepseek-ai/dsh')
  if ('error' in r) return { version: '', error: '无法连接 npm：' + r.error }
  const v = String((r.json['dist-tags'] || {})[s] || '')
  return v ? { version: v } : { version: '', error: 'npm 上没有标签 ' + s }
}

export function dirSizeMB(root: string): number {
  if (!existsSync(root)) return 0
  let total = 0
  const walk = (p: string, d = 0): void => {
    if (d > 14) return
    let st
    try {
      st = statSync(p)
    } catch {
      return
    }
    if (st.isDirectory()) {
      let names: string[] = []
      try {
        names = readdirSync(p)
      } catch {
        return
      }
      for (const n of names) walk(join(p, n), d + 1)
    } else total += st.size
  }
  walk(root)
  return +(total / 1024 / 1024).toFixed(1)
}

let sizeCache: { root: string; at: number; mb: number } | null = null
let sizePending: { root: string; promise: Promise<number> } | null = null

/** 当前生效版本的体积（整个 dsh-runtime 可能有好几个版本，算它没意义）；要遍历几万个文件，缓存 10 分钟 */
export async function runtimeSizeMB(): Promise<number> {
  const a = activeManaged()
  if (!a) return 0
  if (sizeCache && sizeCache.root === a.root && Date.now() - sizeCache.at < 600000) return sizeCache.mb
  if (sizePending?.root === a.root) return sizePending.promise
  const promise = directoryStats(a.root).then(info => {
    const mb = +(info.bytes / 1024 / 1024).toFixed(1)
    sizeCache = { root: a.root, at: Date.now(), mb }
    return mb
  }).finally(() => { if (sizePending?.promise === promise) sizePending = null })
  sizePending = { root: a.root, promise }
  return promise
}

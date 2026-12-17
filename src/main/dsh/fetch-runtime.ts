import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { currentDataDir } from '../datadir'
import { directoryStats } from '../directory-stats'
import { getSettings } from '../store'

/**
 * 运行时按需下载（LaTeX / Python+Manim）
 *
 * 为什么要这么做：完整运行时（LaTeX 约 535MB + Python/Manim 约 340MB）占了安装包
 * 的一大半，但只有用到数学动画的用户才需要。把这两块从安装包里拿出来，首次用到时
 * 下载到数据目录，安装包能从约 470MB 降到 200MB 出头。
 *
 * 下载源：一张清单 + 两个 zip，放在同一个 mirror 根目录下。
 *   <mirror>/manifest.json     { "parts": { "python": {...}, "latex": {...} } }
 *   <mirror>/python.zip
 *   <mirror>/latex.zip
 * 用 scripts/make-runtime-archives.mjs 从本机 runtime/ 生成归档与清单，上传到任意
 * 静态存储（OSS / nginx / GitHub Releases）后，把地址填进「设置 → Manim → 运行时镜像」，
 * 或设置环境变量 YUKI_RUNTIME_MIRROR。
 *
 * 能力：进度回调、可取消、断点续传（HTTP Range）、sha256 校验、原子替换。
 * 失败只影响该功能：Manim 仍可用 code 绘图；LaTeX 缺失时自动退回纯文本公式。
 */

export type RuntimePartId = 'latex' | 'python'

export interface RuntimePartMeta {
  id: RuntimePartId
  label: string
  file: string
  sha256?: string
  size?: number
  /** 解压后用来判断「装好了」的入口文件（相对 part 目录） */
  entry: string
}

export interface RuntimeProgress {
  part: RuntimePartId
  label: string
  phase: 'checking' | 'downloading' | 'extracting' | 'done' | 'error' | 'cancelled'
  received: number
  total: number
  percent: number
  message: string
}

const ENTRY: Record<RuntimePartId, string> = {
  python: 'python.exe',
  latex: join('bin', 'windows', 'latex.exe')
}

const LABEL: Record<RuntimePartId, string> = {
  python: 'Python + Manim',
  latex: 'LaTeX（TinyTeX）'
}

/** 清单取不到时的兜底：只认文件名，不做哈希校验 */
function defaultMeta(part: RuntimePartId): RuntimePartMeta {
  return {
    id: part,
    label: LABEL[part],
    file: part + '.zip',
    entry: ENTRY[part]
  }
}

const listeners = new Set<(p: RuntimeProgress) => void>()

export function onRuntimeProgress(cb: (p: RuntimeProgress) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

function emitProgress(p: RuntimeProgress): void {
  for (const cb of listeners) {
    try {
      cb(p)
    } catch {
      /* 单个监听器出错不影响下载 */
    }
  }
}

const controllers = new Map<RuntimePartId, AbortController>()

/** 取消下载（part 为空时取消所有） */
export function cancelRuntimeDownload(part?: RuntimePartId): boolean {
  let hit = false
  for (const [id, c] of controllers) {
    if (part && id !== part) continue
    c.abort()
    controllers.delete(id)
    hit = true
  }
  return hit
}

export function runtimeHome(): string {
  return join(currentDataDir(), 'runtime')
}

export function runtimePartDir(part: RuntimePartId): string {
  return join(runtimeHome(), part)
}

export function runtimeEntryPath(part: RuntimePartId): string {
  const dir = runtimePartDir(part)
  const entry = join(dir, ENTRY[part])
  return existsSync(entry) ? entry : ''
}

/** LaTeX 的根目录（可用才返回），供 bundledLatexRoot 复用 */
export function runtimeLatexRoot(): string {
  const dir = runtimePartDir('latex')
  return existsSync(join(dir, ENTRY.latex)) ? dir : ''
}

export function isRuntimeInstalled(part: RuntimePartId): boolean {
  return !!runtimeEntryPath(part) || (part === 'latex' ? !!runtimeLatexRoot() : false)
}

async function dirSizeMB(p: string): Promise<number> {
  const info = await directoryStats(p, 13)
  return +(info.bytes / 1024 / 1024).toFixed(1)
}

export async function runtimeStatus(): Promise<{
  mirror: string
  home: string
  parts: { id: RuntimePartId; label: string; installed: boolean; sizeMB: number; dir: string }[]
}> {
  return {
    mirror: mirrorBase(),
    home: runtimeHome(),
    parts: await Promise.all((['python', 'latex'] as RuntimePartId[]).map(async (id) => ({
      id,
      label: LABEL[id],
      installed: isRuntimeInstalled(id),
      sizeMB: await dirSizeMB(runtimePartDir(id)),
      dir: runtimePartDir(id)
    })))
  }
}

export function setRuntimeMirror(url: string): void {
  overrideMirror = String(url || '').trim()
}

let overrideMirror = ''

export function mirrorBase(): string {
  const s = (() => {
    if (overrideMirror) return overrideMirror
    if (process.env.YUKI_RUNTIME_MIRROR) return process.env.YUKI_RUNTIME_MIRROR
    try {
      return getSettings()?.manim?.runtimeMirror || ''
    } catch {
      return ''
    }
  })()
  return String(s || '').trim().replace(/\/+$/, '')
}

function joinUrl(base: string, file: string): string {
  return base + '/' + file.split('/').map(encodeURIComponent).join('/')
}

async function loadMeta(mirror: string, part: RuntimePartId, signal: AbortSignal): Promise<RuntimePartMeta> {
  const fallback = defaultMeta(part)
  try {
    const res = await fetch(joinUrl(mirror, 'manifest.json'), { signal })
    if (!res.ok) return fallback
    const j = (await res.json()) as { parts?: Record<string, Partial<RuntimePartMeta>> }
    const m = j?.parts?.[part]
    if (!m || !m.file) return fallback
    return {
      id: part,
      label: String(m.label || fallback.label),
      file: String(m.file),
      sha256: m.sha256 ? String(m.sha256).toLowerCase() : undefined,
      size: typeof m.size === 'number' ? m.size : undefined,
      entry: String(m.entry || fallback.entry)
    }
  } catch {
    return fallback
  }
}

function human(n: number): string {
  if (!n) return '?'
  return (n / 1024 / 1024).toFixed(0) + 'MB'
}

async function download(
  meta: RuntimePartMeta,
  mirror: string,
  dest: string,
  signal: AbortSignal
): Promise<void> {
  const label = meta.label
  const bp = (phase: RuntimeProgress['phase'], received: number, total: number, message: string): void =>
    emitProgress({
      part: meta.id,
      label,
      phase,
      received,
      total,
      percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0,
      message
    })

  let have = 0
  try {
    have = statSync(dest).size
  } catch {
    have = 0
  }
  // 已经下完整了（清单里有大小）就直接跳过
  if (meta.size && have === meta.size) return
  if (have > 0 && meta.size && have > meta.size) {
    rmSync(dest, { force: true })
    have = 0
  }

  const res = await fetch(joinUrl(mirror, meta.file), {
    headers: have > 0 ? { Range: 'bytes=' + have + '-' } : {},
    signal
  })
  if (!res.ok || !res.body) throw new Error('HTTP ' + res.status + ' ' + res.statusText)

  let resume = have > 0 && res.status === 206
  if (!resume) {
    have = 0
    rmSync(dest, { force: true })
  }
  const total = have + Number(res.headers.get('content-length') || 0) || meta.size || 0

  const out = createWriteStream(dest, { flags: resume ? 'a' : 'w' })
  /*
   * 取消/出错时必须把写流关掉。
   * 实测：直接 throw 不关流的话，Windows 上文件句柄一直被占，
   * 下一次续传会直接 EPERM: operation not permitted, open '...part'。
   */
  const closeStream = (): Promise<void> =>
    new Promise<void>((resolve) => {
      let done = false
      const finish = (): void => {
        if (done) return
        done = true
        resolve()
      }
      out.once('close', finish)
      try {
        out.destroy()
      } catch {
        /* ignore */
      }
      setTimeout(finish, 800)
    })

  let received = have
  let last = 0
  bp('downloading', received, total, '正在下载 ' + label + '（' + human(total) + '）...')
  const reader = res.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (signal.aborted) throw new Error('已取消')
      const buf = Buffer.from(value)
      received += buf.length
      /*
       * 背压用 drain 事件，而不是「每个 chunk 都 await 一次 write 回调」。
       * 实测下载本身不慢（本地镜像 2.6s 下了 60MB ≈ 23MB/s）；
       * 真正费时间的是解压（几百 MB / 几万个小文件，在 exFAT + 杀软下要几分钟）。
       */
      if (!out.write(buf)) {
        await new Promise<void>((resolve, reject) => {
          const onDrain = (): void => {
            out.off('error', onErr)
            resolve()
          }
          const onErr = (e: Error): void => {
            out.off('drain', onDrain)
            reject(e)
          }
          out.once('drain', onDrain)
          out.once('error', onErr)
        })
      }
      if (out.errored) throw out.errored instanceof Error ? out.errored : new Error('写入失败')
      const now = Date.now()
      if (now - last > 240) {
        last = now
        bp(
          'downloading',
          received,
          total,
          '正在下载 ' + label + ' ' + Math.round((received / (total || 1)) * 100) + '%（' + human(received) + ' / ' + human(total) + '）'
        )
      }
    }
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())))
  } catch (e) {
    await closeStream()
    try {
      await reader.cancel()
    } catch {
      /* ignore */
    }
    throw e
  }
  bp('downloading', received, total, '下载完成：' + label + '（' + human(received) + '）')

  if (meta.sha256) {
    bp('checking', received, total, '正在校验 ' + label + ' 完整性...')
    const sha = await hashFile(dest)
    if (sha !== meta.sha256) throw new Error('校验失败：sha256 不匹配（期望 ' + meta.sha256.slice(0, 12) + '，实际 ' + sha.slice(0, 12) + '）')
  }
}

function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    const rs = createReadStream(file)
    rs.on('data', (b: Buffer) => h.update(b))
    rs.on('error', reject)
    rs.on('end', () => resolve(h.digest('hex')))
  })
}

/** 给内置 Harness 解压复用 */
export async function extractArchive(zip: string, dest: string, signal: AbortSignal): Promise<void> {
  return extract(zip, dest, signal)
}

/** 解压：优先用系统自带的 bsdtar（流式、不吃内存）；不可用时退回 fflate */
async function extract(zip: string, dest: string, signal: AbortSignal): Promise<void> {
  const ok = await new Promise<boolean>((resolve) => {
    let child
    try {
      // Windows 优先用系统自带的 bsdtar：PATH 里如果先碰到 Git 的 GNU tar，它不认 zip
      const sysTar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : ''
      child = spawn(sysTar && existsSync(sysTar) ? sysTar : 'tar', ['-xf', zip, '-C', dest], { stdio: 'ignore', windowsHide: true })
    } catch {
      resolve(false)
      return
    }
    const onAbort = (): void => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
    }
    signal.addEventListener('abort', onAbort, { once: true })
    child.on('error', () => resolve(false))
    child.on('close', (c) => {
      signal.removeEventListener('abort', onAbort)
      resolve(c === 0)
    })
  })
  if (ok) return
  if (signal.aborted) throw new Error('已取消')
  const size = statSync(zip).size
  if (size > 220 * 1024 * 1024) {
    throw new Error('系统缺少 tar，无法解压 ' + Math.round(size / 1024 / 1024) + 'MB 的归档；请安装 tar 或改用更小的归档')
  }
  const { unzipSync } = await import('fflate')
  const files = unzipSync(readFileSync(zip))
  for (const [name, data] of Object.entries(files)) {
    const target = join(dest, name)
    if (name.endsWith('/')) {
      mkdirSync(target, { recursive: true })
      continue
    }
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, data)
  }
}

export interface EnsureResult {
  ok: boolean
  dir: string
  entry: string
  error?: string
}

/**
 * 确保某个运行时可用：已装好直接返回；否则从镜像下载并解压。
 * 并发调用同一个 part 会被拒绝（避免两份下载写同一个临时文件）。
 */
export async function ensureRuntimePart(part: RuntimePartId): Promise<EnsureResult> {
  if (isRuntimeInstalled(part)) {
    return { ok: true, dir: runtimePartDir(part), entry: runtimeEntryPath(part) }
  }
  const mirror = mirrorBase()
  const label = LABEL[part]
  if (!mirror) {
    const msg = '没有配置运行时下载源，无法自动获取 ' + label + '（设置 → Manim → 运行时镜像）'
    emitProgress({ part, label, phase: 'error', received: 0, total: 0, percent: 0, message: msg })
    return { ok: false, dir: '', entry: '', error: msg }
  }
  if (controllers.has(part)) {
    return { ok: false, dir: '', entry: '', error: label + ' 正在下载中' }
  }
  const ctl = new AbortController()
  controllers.set(part, ctl)
  const home = runtimeHome()
  const dlDir = join(home, '.download')
  try {
    mkdirSync(dlDir, { recursive: true })
    const meta = await loadMeta(mirror, part, ctl.signal)
    const zipFile = join(dlDir, meta.file + '.part')
    await download(meta, mirror, zipFile, ctl.signal)
    if (ctl.signal.aborted) throw new Error('已取消')
    emitProgress({
      part,
      label,
      phase: 'extracting',
      received: 0,
      total: 0,
      percent: 100,
      message: '正在解压 ' + label + '...'
    })
    const tmp = join(home, '.' + part + '-tmp')
    rmSync(tmp, { recursive: true, force: true })
    mkdirSync(tmp, { recursive: true })
    await extract(zipFile, tmp, ctl.signal)
    if (ctl.signal.aborted) throw new Error('已取消')

    // 有些归档会多套一层目录，往下找 entry
    let root = entryRoot(tmp, meta.entry) || tmp
    if (root !== tmp) {
      // 把多出来的一层拉平
      const flat = join(home, '.' + part + '-flat')
      rmSync(flat, { recursive: true, force: true })
      renameSync(root, flat)
      rmSync(tmp, { recursive: true, force: true })
      root = flat
    }
    const target = runtimePartDir(part)
    rmSync(target, { recursive: true, force: true })
    mkdirSync(join(home), { recursive: true })
    renameSync(root, target)
    try {
      unlinkSync(zipFile)
    } catch {
      /* ignore */
    }
    const entry = runtimeEntryPath(part)
    if (!entry) throw new Error('解压后没找到入口文件 ' + meta.entry)
    emitProgress({
      part,
      label,
      phase: 'done',
      received: 0,
      total: 0,
      percent: 100,
      message: label + ' 已就绪（' + await dirSizeMB(target) + 'MB）'
    })
    return { ok: true, dir: target, entry }
  } catch (e: any) {
    const msg = ctl.signal.aborted ? '已取消下载 ' + label : String(e?.message || e)
    emitProgress({ part, label, phase: ctl.signal.aborted ? 'cancelled' : 'error', received: 0, total: 0, percent: 0, message: msg })
    return { ok: false, dir: '', entry: '', error: msg }
  } finally {
    controllers.delete(part)
  }
}

/** 在解压目录里找 entry 所在的那一层（应对归档多套一层文件夹） */
function entryRoot(dir: string, entry: string): string {
  if (existsSync(join(dir, entry))) return dir
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return ''
  }
  for (const n of names) {
    const sub = join(dir, n)
    let st
    try {
      st = statSync(sub)
    } catch {
      continue
    }
    if (st.isDirectory() && existsSync(join(sub, entry))) return sub
  }
  return ''
}

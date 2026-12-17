import { clipboard, ipcMain, nativeImage } from 'electron'
import {
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import type { AppSettings } from '../../shared/types'
import { ensureDir, isSafeId, resolveInside, sha1, userDir } from '../util'
import { broadcast } from '../windows'
import { getSettings } from '../store'

// ---------------------------------------------------------------------------
// 剪贴板历史
//
// 几个踩过的坑，写在这里免得后人再踩：
// 1. 只能轮询：Electron 没有剪贴板变更事件，Windows 的 GetClipboardSequenceNumber
//    也没暴露出来。700ms 轮询 + 内容指纹短路是最省事的方案。
// 2. 指纹优先用文本，纯图片才去哈希位图——读位图（toBitmap）在 1080p 下就要 10ms 上下，
//    能少读就少读；真正昂贵的 toPNG + 写盘只发生在「内容真的变了」那一刻。
// 3. clip:copy 写回剪贴板本身也会触发一次「变化」，必须认出来并跳过，
//    否则点一次历史条目就会立刻多出一条新记录。
// 4. 图片是重编码的：writeImage 再 readImage 出来的 PNG 字节和原文件不一定一致，
//    所以自写跳过对图片只能按「同尺寸 + 短时间内」判定，不能只比 id。
// 5. 所有文件名都只接受 <40 位 sha1>.png，路径一律走 resolveInside，绝不越界。
// ---------------------------------------------------------------------------

export type ClipKind = 'text' | 'link' | 'code' | 'image' | 'html'

export interface ClipEntry {
  /** sha1 哈希，同一份内容永远是同一个 id */
  id: string
  kind: ClipKind
  /** 纯文本（图片条目为空） */
  text: string
  /** 富文本（没有则为空） */
  html: string
  /** 列表里显示的一行摘要 */
  preview: string
  /** 存储目录内的文件名，没有图片则为空 */
  imageFile: string
  bytes: number
  /** epoch ms */
  at: number
  /** 置顶条目永不被裁剪 */
  pinned: boolean
}

export interface ClipInfo {
  dir: string
  count: number
  sizeMB: number
  limit: number
}

export interface ClipListResult {
  entries: ClipEntry[]
}

export interface ClipSearchArgs {
  q: string
  kind: string
}

export interface ClipSetDirArgs {
  dir: string
  migrate: boolean
}

export interface ClipAddArgs {
  text?: string
  html?: string
  imageDataUrl?: string
  kind?: string
}

const POLL_MS = 700
const DEFAULT_LIMIT = 400
const MIN_LIMIT = 10
const MAX_LIMIT = 5000
/** 图片总量上限，超了就从最旧的开始删（置顶的不动） */
const IMAGE_CAP_BYTES = 300 * 1024 * 1024
const IMAGE_FILE_RE = /^[0-9a-f]{40}\.png$/
const KINDS: ClipKind[] = ['text', 'link', 'code', 'image', 'html']

/** nativeImage 的类型别名：不依赖全局 Electron 命名空间 */
type NativeImage = ReturnType<typeof nativeImage.createEmpty>

// ---------------------------------------------------------------------------
// 运行时状态
// ---------------------------------------------------------------------------
let entries: ClipEntry[] = []
let activeDir = ''
let limit = DEFAULT_LIMIT
let loaded = false
let registered = false
let pollTimer: NodeJS.Timeout | null = null
let saveTimer: NodeJS.Timeout | null = null
let dirty = false
/** 上一次的剪贴板指纹，没变就直接返回 */
let lastSig = ''
/** 我们自己刚写进剪贴板的东西，用来跳过随之而来的那次「变化」 */
let selfWrite: { id: string; kind: ClipKind; preview: string; at: number } | null = null

function errText(e: unknown): string {
  return String((e as { message?: unknown } | null)?.message ?? e)
}

export function clipDir(): string {
  if (!activeDir) activeDir = userDir('clipboard')
  return activeDir
}

function indexPath(): string {
  return join(clipDir(), 'index.json')
}

/** 只认 <sha1>.png，其余一律拒绝——渲染层传什么都进不来 */
function imagePath(name: unknown): string | null {
  if (!isSafeId(name)) return null
  if (!IMAGE_FILE_RE.test(name)) return null
  return resolveInside(clipDir(), name)
}

// ---------------------------------------------------------------------------
// 分类 / 摘要 / 指纹
// ---------------------------------------------------------------------------
function hashBytes(buf: Buffer): string {
  // latin1 是单射映射，长度前缀避免拼接歧义，够稳定也够快
  return sha1('b:' + buf.length + ':' + buf.toString('latin1'))
}

function stripTags(html: string): string {
  return (html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function makePreview(kind: ClipKind, text: string, w: number, h: number, html = ''): string {
  if (kind === 'image') return '图片 ' + Math.max(0, w) + 'x' + Math.max(0, h)
  // 有些来源只给 HTML 不给纯文本，这时摘要退回 HTML 的正文
  const src = (text || '').trim() ? text : stripTags(html)
  const one = src.replace(/\s+/g, ' ').trim()
  return one.length > 120 ? one.slice(0, 120) + '…' : one
}

function isSingleUrl(t: string): boolean {
  if (!t || /\s/.test(t)) return false
  return /^(?:https?|ftp):\/\/\S+$/i.test(t) || /^www\.[^\s/]+\S*$/i.test(t)
}

const CODE_HINTS = ['{', '}', ';', 'function ', 'def ', 'class ', 'import ', '=>', '</', '#!/']

function looksLikeCode(text: string): boolean {
  if (text.trim().length < 2) return false
  for (const h of CODE_HINTS) if (text.includes(h)) return true
  // 连续三行缩进：从编辑器里复制一段代码最常见的样子
  let indented = 0
  for (const line of text.split(/\r?\n/)) {
    if (/^(?:\t| {2,})\S/.test(line)) indented++
    if (indented >= 3) return true
  }
  return false
}

/** 真正带格式的标签；Electron 对纯文本也会包一层 <!--StartFragment-->，不能算富文本 */
const RICH_TAGS =
  /<(?:b|i|u|s|em|strong|a|img|table|tr|td|th|ul|ol|li|h[1-6]|code|pre|blockquote|font|sub|sup|mark|del|ins)\b/i

function isRichHtml(html: string, text: string): boolean {
  const h = (html || '').trim()
  if (!h || !/<[a-z!/]/i.test(h)) return false
  if (RICH_TAGS.test(h)) return true
  const plain = stripTags(h)
  const t = (text || '').replace(/\s+/g, ' ').trim()
  if (!t) return plain.length > 0
  return plain !== t
}

function classify(text: string, html: string, hasImage: boolean): ClipKind {
  if (hasImage) return 'image'
  const t = (text || '').trim()
  if (isSingleUrl(t)) return 'link'
  if (looksLikeCode(text)) return 'code'
  if (isRichHtml(html, text)) return 'html'
  return 'text'
}

// ---------------------------------------------------------------------------
// 索引读写（延迟落盘，和 store.ts 一个套路）
// ---------------------------------------------------------------------------
function coerceEntry(raw: unknown): ClipEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' ? r.id : ''
  if (!isSafeId(id) || !/^[0-9a-f]{40}$/.test(id)) return null
  const kind = KINDS.includes(r.kind as ClipKind) ? (r.kind as ClipKind) : 'text'
  const text = typeof r.text === 'string' ? r.text : ''
  const html = typeof r.html === 'string' ? r.html : ''
  const imageFile = typeof r.imageFile === 'string' && IMAGE_FILE_RE.test(r.imageFile) ? r.imageFile : ''
  const at = typeof r.at === 'number' && isFinite(r.at) ? r.at : Date.now()
  const bytes =
    typeof r.bytes === 'number' && isFinite(r.bytes) && r.bytes >= 0
      ? Math.round(r.bytes)
      : Buffer.byteLength(text) + Buffer.byteLength(html)
  const preview =
    typeof r.preview === 'string' && r.preview
      ? r.preview
      : kind === 'image'
        ? '图片'
        : makePreview(kind, text, 0, 0, html)
  return { id, kind, text, html, preview, imageFile, bytes, at, pinned: !!r.pinned }
}

/** 索引缺失或损坏都当成空历史——绝不能因为一个坏 JSON 让整个模块失效 */
function loadIndex(): void {
  if (loaded) return
  loaded = true
  entries = []
  let raw: unknown = null
  try {
    const file = indexPath()
    if (!existsSync(file)) return
    const txt = readFileSync(file, 'utf-8')
    if (!txt.trim()) return
    raw = JSON.parse(txt)
  } catch (e) {
    console.error('[clip] 索引读取失败，按空历史处理', e)
    return
  }
  if (!Array.isArray(raw)) return
  const seen = new Set<string>()
  const out: ClipEntry[] = []
  for (const it of raw) {
    const e = coerceEntry(it)
    if (!e || seen.has(e.id)) continue
    seen.add(e.id)
    out.push(e)
  }
  out.sort((a, b) => b.at - a.at)
  entries = out.slice(0, Math.max(MIN_LIMIT, limit))
}

function writeIndexNow(): void {
  dirty = false
  try {
    const file = indexPath()
    ensureDir(clipDir())
    writeFileSync(file, JSON.stringify(entries, null, 2), 'utf-8')
  } catch (e) {
    console.error('[clip] 索引写入失败', e)
  }
}

function scheduleSave(): void {
  dirty = true
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    if (dirty) writeIndexNow()
  }, 180)
}

/** 立即落盘（退出前调用） */
export function flushClipboard(): void {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (dirty) writeIndexNow()
}

function notify(): void {
  try {
    broadcast('clip:changed', { entries: entries.slice() })
  } catch (e) {
    // 窗口还没建好 / 正在销毁时广播会抛错，不能因此丢掉这次采集
    console.error('[clip] 广播失败', e)
  }
}

// ---------------------------------------------------------------------------
// 裁剪：条目数量 + 图片体积
// ---------------------------------------------------------------------------
function removeImageFile(e: ClipEntry): void {
  if (!e.imageFile) return
  const p = imagePath(e.imageFile)
  if (!p) return
  try {
    if (existsSync(p)) unlinkSync(p)
  } catch {
    /* ignore */
  }
}

function pruneImages(): void {
  const dir = clipDir()
  const files: { name: string; size: number }[] = []
  try {
    for (const n of readdirSync(dir)) {
      if (!IMAGE_FILE_RE.test(n)) continue
      try {
        files.push({ name: n, size: statSync(join(dir, n)).size })
      } catch {
        /* ignore */
      }
    }
  } catch {
    return
  }
  let total = files.reduce((s, f) => s + f.size, 0)
  if (total <= IMAGE_CAP_BYTES) return

  const sizeOf = new Map(files.map((f) => [f.name, f.size]))
  const used = new Set(entries.map((e) => e.imageFile).filter(Boolean))

  // 先清孤儿文件（索引里已经没人引用了），只认 <sha1>.png，不会误删用户别的文件
  for (const f of files) {
    if (total <= IMAGE_CAP_BYTES * 0.8) break
    if (used.has(f.name)) continue
    try {
      unlinkSync(join(dir, f.name))
      total -= f.size
    } catch {
      /* ignore */
    }
  }

  // 再从最旧的非置顶图片开始删；文件没了条目也就没意义，一并移除
  const victims = entries
    .filter((e) => e.kind === 'image' && e.imageFile && !e.pinned)
    .sort((a, b) => a.at - b.at)
  const dropped = new Set<string>()
  for (const v of victims) {
    if (total <= IMAGE_CAP_BYTES * 0.8) break
    removeImageFile(v)
    total -= sizeOf.get(v.imageFile) || 0
    dropped.add(v.id)
  }
  if (dropped.size) entries = entries.filter((e) => !dropped.has(e.id))
}

function enforceCaps(withImages: boolean): void {
  const pinned = entries.filter((e) => e.pinned)
  const rest = entries.filter((e) => !e.pinned)
  const room = Math.max(0, Math.max(MIN_LIMIT, limit) - pinned.length)
  const keep = new Set<string>(pinned.map((e) => e.id))
  for (const e of rest.slice(0, room)) keep.add(e.id)
  const dropped = entries.filter((e) => !keep.has(e.id))
  if (dropped.length) {
    entries = entries.filter((e) => keep.has(e.id))
    for (const e of dropped) removeImageFile(e)
  }
  if (withImages) pruneImages()
}

// ---------------------------------------------------------------------------
// 写入历史
// ---------------------------------------------------------------------------
/** 返回 true 表示历史真的有变化 */
function addEntry(next: ClipEntry): boolean {
  // 和最新一条完全相同：不重复插入，也不刷新时间（否则同内容反复复制会一直顶）
  if (entries.length && entries[0].id === next.id) return false
  const i = entries.findIndex((e) => e.id === next.id)
  if (i >= 0) {
    const old = entries.splice(i, 1)[0]
    next.pinned = old.pinned
  }
  entries.unshift(next)
  enforceCaps(next.kind === 'image')
  scheduleSave()
  return true
}

function findEntry(id: unknown): ClipEntry | null {
  if (!isSafeId(id)) return null
  return entries.find((e) => e.id === id) || null
}

function dirSizeMB(): number {
  let total = 0
  try {
    const dir = clipDir()
    for (const n of readdirSync(dir)) {
      try {
        total += statSync(join(dir, n)).size
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
  return +(total / 1024 / 1024).toFixed(2)
}

// ---------------------------------------------------------------------------
// 轮询
// ---------------------------------------------------------------------------
function pollOnce(commit: boolean): void {
  if (!loaded) loadIndex()

  let text = ''
  let html = ''
  let formats: string[] = []
  try {
    text = clipboard.readText() || ''
    html = clipboard.readHTML() || ''
    formats = clipboard.availableFormats() || []
  } catch {
    // Windows 上剪贴板可能被别的进程独占，这一轮直接跳过，别抛到定时器外面
    return
  }

  const hasImage = formats.some((f) => /image|png|dib|bitmap|jpe?g/i.test(f))
  let img: NativeImage | null = null
  if (hasImage) {
    try {
      const i = clipboard.readImage()
      if (i && !i.isEmpty()) img = i
    } catch {
      img = null
    }
  }

  // 指纹：有文本就只哈希文本（带上图片尺寸），纯图片才去哈希位图
  let sig: string
  if (img && !text && !html) {
    let bitmap: Buffer
    try {
      bitmap = img.toBitmap()
    } catch {
      return
    }
    sig = hashBytes(bitmap)
  } else {
    const s = img ? img.getSize() : { width: 0, height: 0 }
    sig = sha1(
      't:' + text + '\u0001' + html + '\u0001' + s.width + 'x' + s.height + '\u0001' + formats.join(',')
    )
  }
  if (sig === lastSig) return
  lastSig = sig
  // 只是记录基线（启动时用），不真的入库
  if (!commit) return

  let entry: ClipEntry | null = null
  if (img) {
    let png: Buffer
    try {
      png = img.toPNG()
    } catch {
      return
    }
    if (png.length) {
      const { width, height } = img.getSize()
      const id = hashBytes(png)
      const file = id + '.png'
      const p = imagePath(file)
      if (p) {
        try {
          ensureDir(clipDir())
          // 同 id 的文件必然同内容，已经存在就不用再写一遍
          if (!existsSync(p)) writeFileSync(p, png)
          entry = {
            id,
            kind: 'image',
            text: '',
            html: '',
            preview: '图片 ' + width + 'x' + height,
            imageFile: file,
            bytes: png.length,
            at: Date.now(),
            pinned: false
          }
        } catch (e) {
          console.error('[clip] 图片写入失败', e)
          entry = null
        }
      }
    }
  } else if (text || html) {
    const kind = classify(text, html, false)
    entry = {
      id: sha1('t:' + text + '\u0001' + html),
      kind,
      text,
      html,
      preview: makePreview(kind, text, 0, 0, html),
      imageFile: '',
      bytes: Buffer.byteLength(text) + Buffer.byteLength(html),
      at: Date.now(),
      pinned: false
    }
  }
  if (!entry) return

  // 刚被 clip:copy 写回剪贴板的内容：文本比 id，图片比尺寸 + 时间窗
  if (selfWrite) {
    const fresh = Date.now() - selfWrite.at < 2500
    const same =
      selfWrite.kind === 'image'
        ? entry.kind === 'image' && entry.preview === selfWrite.preview
        : entry.id === selfWrite.id
    if (fresh && same) {
      selfWrite = null
      return
    }
    if (!fresh) selfWrite = null
  }

  if (addEntry(entry)) notify()
}

// ---------------------------------------------------------------------------
// 启停 / 配置同步
// ---------------------------------------------------------------------------
export function startClipboard(): void {
  if (pollTimer) return
  // 先把当前剪贴板记成基线：历史里多半已经有它，没必要因为一次重启把旧内容顶到最前
  try {
    pollOnce(false)
  } catch {
    /* ignore */
  }
  pollTimer = setInterval(() => {
    try {
      pollOnce(true)
    } catch (e) {
      // 定时器里抛错会变成主进程未捕获异常，必须吞掉
      console.error('[clip] 轮询异常', e)
    }
  }, POLL_MS)
}

export function stopClipboard(): void {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
}

function applyLimit(n: unknown): void {
  const v = Number(n)
  if (!isFinite(v)) return
  const next = Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, Math.round(v)))
  if (next === limit) return
  limit = next
  if (!loaded) return
  enforceCaps(true)
  scheduleSave()
  notify()
}

/** 切换存储目录：先验证可写，再按需迁移，最后重新读索引 */
function switchDir(target: string, migrate: boolean): { ok: boolean; message: string } {
  const abs = resolve(target)
  const cur = resolve(clipDir())
  if (abs === cur) return { ok: false, message: '与当前目录相同' }

  try {
    ensureDir(abs)
    const probe = join(abs, '.yumechat-clip-test')
    writeFileSync(probe, 'ok')
    rmSync(probe, { force: true })
  } catch (e) {
    return { ok: false, message: '目录不可写：' + errText(e) }
  }

  // 先把挂起的索引写回旧目录，否则迁移会漏掉最后 180ms 的改动
  flushClipboard()

  if (migrate) {
    try {
      const from = indexPath()
      if (existsSync(from)) cpSync(from, join(abs, 'index.json'))
      for (const n of readdirSync(cur)) {
        if (!IMAGE_FILE_RE.test(n)) continue
        cpSync(join(cur, n), join(abs, n))
      }
    } catch (e) {
      return { ok: false, message: '迁移失败：' + errText(e) }
    }
  }

  activeDir = abs
  loaded = false
  loadIndex()
  notify()
  return { ok: true, message: (migrate ? '已迁移并' : '已') + '切换到 ' + abs }
}

/**
 * 设置面板保存后由 system.ts 调用（和 syncInputWindow 一个套路）。
 * 目录/上限/开关都在这里落地，模块自己不持久化任何配置。
 */
export function syncClipboardConfig(s?: AppSettings | null): void {
  try {
    const cfg = s?.input ?? getSettings().input
    applyLimit(cfg.clipboardLimit || DEFAULT_LIMIT)
    if (!cfg.clipboardEnabled) {
      stopClipboard()
      return
    }
    const dir = String(cfg.clipboardDir || '').trim()
    if (dir && resolve(dir) !== resolve(clipDir())) {
      // 目标目录里已经有历史（上次就切过去过）就别再迁移：
      // 默认目录里留着的旧副本会把新历史覆盖掉
      const r = switchDir(dir, !existsSync(join(resolve(dir), 'index.json')))
      if (!r.ok) console.error('[clip] 切换目录失败：' + r.message)
    }
    startClipboard()
  } catch (e) {
    console.error('[clip] 同步配置失败', e)
  }
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------
export function registerClipboardIpc(): void {
  if (registered) return
  registered = true
  loadIndex()
  // 启动时按已保存的设置落地（开关 / 上限 / 自定义目录），
  // 否则用户关掉采集之后重启，轮询又会自己跑起来
  syncClipboardConfig()

  ipcMain.handle('clip:list', async (): Promise<ClipListResult> => {
    try {
      if (!loaded) loadIndex()
      return { entries: entries.slice() }
    } catch (e) {
      console.error('[clip] list 失败', e)
      return { entries: [] }
    }
  })

  ipcMain.handle('clip:search', async (_e, args: ClipSearchArgs): Promise<ClipListResult> => {
    try {
      if (!loaded) loadIndex()
      const needle = String(args?.q ?? '').toLowerCase().trim()
      const k = String(args?.kind ?? '').toLowerCase().trim()
      const any = !k || k === 'all'
      const hits = entries.filter((e) => {
        if (!any && e.kind !== k) return false
        if (!needle) return true
        return (
          e.text.toLowerCase().includes(needle) ||
          e.html.toLowerCase().includes(needle) ||
          e.preview.toLowerCase().includes(needle)
        )
      })
      // 置顶优先，其次新的在前
      hits.sort((a, b) => (a.pinned === b.pinned ? b.at - a.at : a.pinned ? -1 : 1))
      return { entries: hits }
    } catch (e) {
      console.error('[clip] search 失败', e)
      return { entries: [] }
    }
  })

  /** 按原始格式写回系统剪贴板：富文本连 html 一起写，图片走 writeImage */
  ipcMain.handle('clip:copy', async (_e, args: { id: string }) => {
    try {
      if (!loaded) loadIndex()
      const e = findEntry(args?.id)
      if (!e) return { ok: false, error: '条目不存在' }
      if (e.kind === 'image' && e.imageFile) {
        const p = imagePath(e.imageFile)
        if (!p || !existsSync(p)) return { ok: false, error: '图片文件已丢失' }
        const img = nativeImage.createFromPath(p)
        if (img.isEmpty()) return { ok: false, error: '图片无法读取' }
        selfWrite = { id: e.id, kind: 'image', preview: e.preview, at: Date.now() }
        clipboard.writeImage(img)
      } else if (e.html) {
        selfWrite = { id: e.id, kind: e.kind, preview: e.preview, at: Date.now() }
        clipboard.write({ text: e.text, html: e.html })
      } else {
        selfWrite = { id: e.id, kind: e.kind, preview: e.preview, at: Date.now() }
        clipboard.writeText(e.text)
      }
      return { ok: true }
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  })

  ipcMain.handle('clip:delete', async (_e, args: { id: string }) => {
    try {
      if (!loaded) loadIndex()
      const e = findEntry(args?.id)
      if (!e) return { ok: false, error: '条目不存在' }
      entries = entries.filter((x) => x.id !== e.id)
      removeImageFile(e)
      scheduleSave()
      notify()
      return { ok: true }
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  })

  ipcMain.handle('clip:pin', async (_e, args: { id: string; pinned: boolean }) => {
    try {
      if (!loaded) loadIndex()
      const e = findEntry(args?.id)
      if (!e) return { ok: false, error: '条目不存在' }
      e.pinned = !!args?.pinned
      enforceCaps(false)
      scheduleSave()
      notify()
      return { ok: true }
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  })

  /** 清空历史但保留置顶条目 */
  ipcMain.handle('clip:clear', async () => {
    try {
      if (!loaded) loadIndex()
      const gone = entries.filter((e) => !e.pinned)
      entries = entries.filter((e) => e.pinned)
      for (const e of gone) removeImageFile(e)
      scheduleSave()
      notify()
      return { ok: true, removed: gone.length }
    } catch (err) {
      return { ok: false, removed: 0, error: errText(err) }
    }
  })

  ipcMain.handle('clip:info', async (): Promise<ClipInfo> => {
    try {
      if (!loaded) loadIndex()
      return { dir: clipDir(), count: entries.length, sizeMB: dirSizeMB(), limit }
    } catch (e) {
      console.error('[clip] info 失败', e)
      return { dir: '', count: 0, sizeMB: 0, limit }
    }
  })

  ipcMain.handle('clip:setDir', async (_e, args: ClipSetDirArgs) => {
    try {
      const target = String(args?.dir ?? '').trim()
      if (!target) return { ok: false, message: '目录为空' }
      return switchDir(target, !!args?.migrate)
    } catch (err) {
      return { ok: false, message: errText(err) }
    }
  })

  ipcMain.handle('clip:setLimit', async (_e, args: { limit: number }) => {
    try {
      if (!loaded) loadIndex()
      const n = Number(args?.limit)
      if (!isFinite(n)) return { ok: false, error: 'limit 非法' }
      limit = Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, Math.round(n)))
      enforceCaps(true)
      scheduleSave()
      notify()
      return { ok: true }
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  })

  /** 缩略图：直接把 PNG 读成 data URL 给渲染层，省一次自定义协议往返 */
  ipcMain.handle('clip:imageDataUrl', async (_e, args: { id: string }) => {
    try {
      if (!loaded) loadIndex()
      const e = findEntry(args?.id)
      if (!e || !e.imageFile) return { ok: false, dataUrl: '' }
      const p = imagePath(e.imageFile)
      if (!p || !existsSync(p)) return { ok: false, dataUrl: '' }
      const buf = readFileSync(p)
      if (!buf.length) return { ok: false, dataUrl: '' }
      return { ok: true, dataUrl: 'data:image/png;base64,' + buf.toString('base64') }
    } catch (err) {
      return { ok: false, dataUrl: '', error: errText(err) }
    }
  })

  /** 渲染层手动塞一条：截图、或它自己抓到的内容 */
  ipcMain.handle('clip:add', async (_e, args: ClipAddArgs) => {
    try {
      if (!loaded) loadIndex()
      const text = typeof args?.text === 'string' ? args.text : ''
      const html = typeof args?.html === 'string' ? args.html : ''
      const dataUrl = typeof args?.imageDataUrl === 'string' ? args.imageDataUrl.trim() : ''

      if (dataUrl) {
        const m = /^data:image\/[a-z0-9.+-]+;base64,([\s\S]+)$/i.exec(dataUrl)
        if (!m) return { ok: false, error: '不是合法的图片 data URL' }
        let buf: Buffer
        try {
          buf = Buffer.from(m[1], 'base64')
        } catch (e) {
          return { ok: false, error: '图片解码失败：' + errText(e) }
        }
        if (!buf.length) return { ok: false, error: '图片为空' }
        const img = nativeImage.createFromBuffer(buf)
        if (img.isEmpty()) return { ok: false, error: '图片无法解析' }
        const png = img.toPNG()
        if (!png.length) return { ok: false, error: '图片转 PNG 失败' }
        const { width, height } = img.getSize()
        const id = hashBytes(png)
        const file = id + '.png'
        const p = imagePath(file)
        if (!p) return { ok: false, error: '文件名非法' }
        ensureDir(clipDir())
        if (!existsSync(p)) writeFileSync(p, png)
        const entry: ClipEntry = {
          id,
          kind: 'image',
          text,
          html: '',
          preview: '图片 ' + width + 'x' + height,
          imageFile: file,
          bytes: png.length,
          at: Date.now(),
          pinned: false
        }
        addEntry(entry)
        notify()
        return { ok: true, id }
      }

      if (!text && !html) return { ok: false, error: '内容为空' }
      const wanted = KINDS.includes(args?.kind as ClipKind) ? (args?.kind as ClipKind) : null
      // kind 说 image 却没给图片：按内容重新判定，免得生成一条永远打不开的条目
      const kind = wanted && wanted !== 'image' ? wanted : classify(text, html, false)
      const entry: ClipEntry = {
        id: sha1('t:' + text + '\u0001' + html),
        kind,
        text,
        html,
        preview: makePreview(kind, text, 0, 0, html),
        imageFile: '',
        bytes: Buffer.byteLength(text) + Buffer.byteLength(html),
        at: Date.now(),
        pinned: false
      }
      addEntry(entry)
      notify()
      return { ok: true, id: entry.id }
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  })
}

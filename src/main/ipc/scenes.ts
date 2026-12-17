import { app, BrowserWindow, dialog, ipcMain, session, webContents } from 'electron'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { createReadStream } from 'node:fs'
import { copyFile, cp, lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { SceneItem, SceneLibraryState } from '../../shared/scenes'

interface StoredScene extends Omit<SceneItem, 'url'> { entry?: string }
interface SceneStore { version: 1; items: StoredScene[]; activeId: string | null }

const PARTITION = 'persist:yuki-scenes'
const MAX_FILES = 2000
const MAX_BYTES = 200 * 1024 * 1024
const MAX_TEXT_BYTES = 20 * 1024 * 1024
const ID = /^(?:[a-f0-9-]{36}|demo-(?:sunshower-harbor|slope-letter))$/
const ASSET_EXT = /\.(?:html?|css|m?js|json|wasm|png|jpe?g|webp|avif|gif|svg|ico|mp[34]|webm|ogg|wav|m4a|woff2?|ttf|otf|glb|gltf|bin|hdr|exr|ktx2?|basis)$/i
const TEXT_EXT = /\.(?:html?|css|m?js|json|gltf)$/i
let store: SceneStore | null = null
let server: Server | null = null
let serverOrigin = ''
const token = randomBytes(24).toString('hex')
let queue: Promise<unknown> = Promise.resolve()
const guests = new Map<number, { requested: boolean; sync: () => Promise<void> }>()

/** Keep a paused page in memory; rebuilding a large WebGL scene on every minimize
 * recompiles its shaders and discards the user's camera/form state. Chromium's
 * lifecycle suspension stops its timers and animation without that reload. */
function guestLifecycle(contents: WebContents, host: BrowserWindow): { requested: boolean; sync: () => Promise<void> } {
  const previous = guests.get(contents.id)
  if (previous) return previous
  let applied = false
  let attached = false
  let hidden = false
  let visibilitySent = false
  let mutedBeforeHide = contents.isAudioMuted()
  let pending: Promise<void> = Promise.resolve()
  const entry = {
    requested: false,
    sync: (): Promise<void> => {
      pending = pending.catch(() => undefined).then(async () => {
        if (contents.isDestroyed() || host.isDestroyed()) return
        const nextHidden = !host.isVisible() || host.isMinimized()
        if (!visibilitySent || nextHidden !== hidden) {
          visibilitySent = true
          host.webContents.send('scenes:visibility', { webContentsId: contents.id, hidden: nextHidden })
        }
        if (nextHidden !== hidden) {
          if (nextHidden) { mutedBeforeHide = contents.isAudioMuted(); contents.setAudioMuted(true) }
          else if (!entry.requested) contents.setAudioMuted(mutedBeforeHide)
          hidden = nextHidden
        }
        const suspended = entry.requested || hidden
        if (suspended === applied) return
        // Do not detach a debugger opened explicitly by the user.
        if (!contents.debugger.isAttached()) { contents.debugger.attach('1.3'); attached = true }
        try {
          await contents.debugger.sendCommand('Page.setWebLifecycleState', { state: suspended ? 'frozen' : 'active' })
        } catch (error) {
          if (attached && !contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach()
          attached = false
          throw error
        }
        applied = suspended
        if (!suspended && attached && contents.debugger.isAttached()) { attached = false; contents.debugger.detach() }
      })
      return pending
    }
  }
  const sync = (): void => { void entry.sync().catch(error => console.warn('[scenes] 暂停页面失败', error)) }
  host.on('hide', sync); host.on('show', sync); host.on('minimize', sync); host.on('restore', sync)
  contents.once('destroyed', () => {
    guests.delete(contents.id)
    host.removeListener('hide', sync); host.removeListener('show', sync)
    host.removeListener('minimize', sync); host.removeListener('restore', sync)
  })
  guests.set(contents.id, entry)
  return entry
}

function root(): string { return join(app.getPath('userData'), 'scenes') }
function serial<T>(action: () => Promise<T>): Promise<T> {
  const next = queue.then(action, action)
  queue = next.catch(() => undefined)
  return next
}
function inside(base: string, path: string): boolean {
  const rel = relative(resolve(base), resolve(path))
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}
function safeTitle(value: unknown, fallback: string): string {
  return String(value || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 100) || fallback
}
function website(value: unknown): URL {
  const raw = String(value || '').trim()
  const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw)
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
    throw new Error('请输入不含账号密码的 HTTP 或 HTTPS 网址')
  }
  return parsed
}
function trusted(e: IpcMainInvokeEvent): void {
  // A guest page never gets the bridge, and cannot invoke these handlers even if it sends IPC itself.
  if (e.sender.getType() === 'webview' || !BrowserWindow.fromWebContents(e.sender) || e.senderFrame !== e.sender.mainFrame) {
    throw new Error('页面没有访问 HTML 收藏库的权限')
  }
}
async function save(next: SceneStore): Promise<void> {
  await mkdir(root(), { recursive: true })
  const file = join(root(), 'library.json')
  await writeFile(file + '.tmp', JSON.stringify(next, null, 2), 'utf8')
  await rename(file + '.tmp', file)
  // Publish the new in-memory index only after its atomic disk commit succeeds.
  store = next
}

/** Find static relative dependencies without copying unrelated files in Downloads. */
function references(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(/(?:\b(?:src|href|poster)\s*=\s*["']([^"']+)["']|url\(\s*["']?([^\s)'"<>]+)|["']([^"'\r\n]{1,500}\.(?:html?|css|m?js|json|wasm|png|jpe?g|webp|avif|gif|svg|ico|mp[34]|webm|ogg|wav|m4a|woff2?|ttf|otf|glb|gltf|bin|hdr|exr|ktx2?|basis)(?:[?#][^"'\r\n]*)?)["'])/gi)) {
    const value = (match[1] || match[2] || match[3] || '').trim().split(/[?#]/)[0]
    if (!value || /^(?:[a-z][a-z\d+.-]*:|\/|\\)/i.test(value)) continue
    try {
      const decoded = decodeURIComponent(value.replace(/&amp;/g, '&'))
      if (ASSET_EXT.test(decoded)) found.add(decoded)
    } catch { /* invalid URL escape: not a local resource */ }
  }
  return [...found]
}

async function importLocal(file: string, fixedId?: string): Promise<StoredScene> {
  if (!/\.html?$/i.test(file)) throw new Error('请选择 HTML 文件')
  const source = await realpath(file)
  const base = dirname(source)
  const sourceStat = await lstat(source)
  if (!sourceStat.isFile() || sourceStat.size > MAX_TEXT_BYTES) throw new Error('HTML 文件不能超过 20 MB')
  const html = await readFile(source, 'utf8')
  const id = fixedId || randomUUID()
  const dest = join(root(), id)
  const pending = [source]
  const queued = new Set(pending)
  const visited = new Set<string>()
  let bytes = 0
  try {
    // An index avoids repeatedly shifting a potentially large dependency list.
    for (let cursor = 0; cursor < pending.length; cursor++) {
      const current = pending[cursor]
      if (visited.has(current)) continue
      visited.add(current)
      if (visited.size > MAX_FILES) throw new Error('页面引用的文件超过 2000 个，请精简资源后重试')
      const info = await lstat(current).catch(() => null)
      if (!info || !info.isFile() || info.isSymbolicLink()) continue
      const physical = await realpath(current)
      if (!inside(base, physical)) continue
      bytes += info.size
      if (bytes > MAX_BYTES) throw new Error('页面及其引用资源超过 200 MB，请精简后重试')
      const target = join(dest, relative(base, current))
      await mkdir(dirname(target), { recursive: true })
      await copyFile(current, target)
      if (TEXT_EXT.test(current) && info.size <= MAX_TEXT_BYTES) {
        const text = current === source ? html : await readFile(current, 'utf8')
        for (const resource of references(text)) {
          const dependency = resolve(dirname(current), resource)
          if (inside(base, dependency) && !queued.has(dependency)) { queued.add(dependency); pending.push(dependency) }
        }
      }
    }
    const now = Date.now()
    return {
      id, kind: 'local', source: basename(source), entry: basename(source),
      title: safeTitle(html.match(/<title[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1], basename(source, extname(source))),
      createdAt: now, updatedAt: now
    }
  } catch (error) {
    // dest is constructed only from the private library root and a generated/constant ID.
    await rm(dest, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

async function initialize(): Promise<void> {
  if (store) return
  await mkdir(root(), { recursive: true })
  let raw: string
  try { raw = await readFile(join(root(), 'library.json'), 'utf8') } catch (error: any) {
    if (error.code !== 'ENOENT') throw error
    const next: SceneStore = { version: 1, items: [], activeId: null }
    for (const name of ['slope-letter', 'sunshower-harbor']) {
      for (const dir of [process.resourcesPath || '', app.getAppPath(), join(app.getAppPath(), '..')]) {
        const candidate = join(dir, 'runtime', 'scenes', name + '.html')
        if (!(await stat(candidate).catch(() => null))?.isFile()) continue
        const scene = await importLocal(candidate, 'demo-' + name)
        next.items.push(scene)
        next.activeId ??= scene.id
        break
      }
    }
    await save(next)
    return
  }
  const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as SceneStore
  if (parsed.version !== 1 || !Array.isArray(parsed.items)) throw new Error('HTML 收藏库索引损坏，请保留 scenes/library.json 后联系支持')
  parsed.items = parsed.items.filter((item) => {
    if (!item || !ID.test(item.id) || !['local', 'url'].includes(item.kind)) return false
    if (item.kind === 'url') { try { website(item.source); return true } catch { return false } }
    return !!item.entry && !isAbsolute(item.entry) && inside(join(root(), item.id), join(root(), item.id, item.entry))
  })
  if (!parsed.items.some((item) => item.id === parsed.activeId)) parsed.activeId = parsed.items[0]?.id || null
  store = parsed
}

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon', '.wasm': 'application/wasm',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.gltf': 'model/gltf+json', '.glb': 'model/gltf-binary'
}

async function startServer(): Promise<void> {
  if (server) return
  const next = createServer(async (req, res) => {
    try {
      if (req.headers.host !== new URL(serverOrigin).host || !['GET', 'HEAD'].includes(req.method || '')) {
        res.writeHead(403).end(); return
      }
      const url = new URL(req.url || '/', serverOrigin)
      const parts = decodeURIComponent(url.pathname).split('/')
      const id = parts[2]
      if (parts[1] !== token || !ID.test(id || '') || !store?.items.some((item) => item.id === id && item.kind === 'local')) {
        res.writeHead(404).end(); return
      }
      const base = join(root(), id)
      const file = resolve(base, ...parts.slice(3))
      if (!inside(base, file) || !inside(base, await realpath(file))) { res.writeHead(403).end(); return }
      const info = await stat(file)
      if (!info.isFile()) { res.writeHead(404).end(); return }
      res.setHeader('Content-Type', mime[extname(file).toLowerCase()] || 'application/octet-stream')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('Cache-Control', 'no-cache')
      res.setHeader('Accept-Ranges', 'bytes')
      res.setHeader('Content-Security-Policy', "default-src 'self' http: https: data: blob:; script-src 'self' http: https: 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' http: https: 'unsafe-inline'; connect-src 'self' http: https: ws: wss: blob: data:; object-src 'none'; base-uri 'self'; form-action 'none'")
      let start = 0
      let end = info.size - 1
      if (req.headers.range) {
        const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range)
        if (!range || (!range[1] && !range[2])) { res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }).end(); return }
        start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]))
        end = range[1] && range[2] ? Math.min(Number(range[2]), end) : end
        if (start > end || start >= info.size) { res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }).end(); return }
        res.statusCode = 206
        res.setHeader('Content-Range', `bytes ${start}-${end}/${info.size}`)
      }
      res.setHeader('Content-Length', Math.max(0, end - start + 1))
      if (req.method === 'HEAD' || info.size === 0) { res.end(); return }
      const stream = createReadStream(file, { start, end })
      stream.on('error', () => res.destroy())
      res.on('close', () => stream.destroy())
      stream.pipe(res)
    } catch {
      if (!res.headersSent) res.writeHead(404)
      res.end()
    }
  })
  await new Promise<void>((resolvePromise, reject) => {
    next.once('error', reject)
    next.listen(0, '127.0.0.1', () => {
      const addr = next.address()
      if (!addr || typeof addr === 'string') { reject(new Error('场景服务启动失败')); return }
      serverOrigin = `http://127.0.0.1:${addr.port}`
      next.removeListener('error', reject)
      resolvePromise()
    })
  })
  server = next
  server.on('error', (error) => console.error('[scenes]', error))
  server.unref()
}

/** Used by the main window's webview guard; call only for the scene partition. */
export function isSceneURL(value: string): boolean {
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false
    if (url.origin === serverOrigin) {
      const parts = decodeURIComponent(url.pathname).split('/')
      return parts[1] === token && !!store?.items.some((item) => item.kind === 'local' && item.id === parts[2])
    }
    return !!store?.items.some((item) => item.kind === 'url' && website(item.source).origin === url.origin)
  } catch { return false }
}

async function snapshot(): Promise<SceneLibraryState> {
  await initialize()
  if (store!.items.some((item) => item.kind === 'local')) await startServer()
  return {
    activeId: store!.activeId,
    items: store!.items.map(({ entry, ...item }) => ({
      ...item,
      url: item.kind === 'url' ? item.source : `${serverOrigin}/${token}/${item.id}/${entry!.split(/[\\/]/).map(encodeURIComponent).join('/')}`
    }))
  }
}
function find(id: string): StoredScene {
  const item = store!.items.find((entry) => entry.id === id)
  if (!item) throw new Error('这个页面已不在收藏中')
  return item
}

export function registerSceneIPC(): void {
  const guestSession = session.fromPartition(PARTITION)
  guestSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  guestSession.setPermissionCheckHandler(() => false)
  guestSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !/^(?:https?:|wss?:|data:|blob:|about:)/i.test(details.url) })
  })
  // Lifecycle changes must not wait behind a file import or a native dialog.
  ipcMain.handle('scenes:setSuspended', async (e, id: number, suspended: boolean) => {
    trusted(e)
    const contents = Number.isInteger(id) ? webContents.fromId(id) : undefined
    if (!contents || contents.isDestroyed()) return
    if (contents.getType() !== 'webview' || contents.hostWebContents !== e.sender || contents.session !== guestSession || typeof suspended !== 'boolean') {
      throw new Error('不能控制其他窗口的页面')
    }
    const entry = guestLifecycle(contents, BrowserWindow.fromWebContents(e.sender)!)
    entry.requested = suspended
    await entry.sync()
  })
  const handle = (channel: string, fn: (e: IpcMainInvokeEvent, ...args: any[]) => Promise<any>): void => {
    ipcMain.handle('scenes:' + channel, (e, ...args) => {
      trusted(e)
      return serial(async () => { await initialize(); return fn(e, ...args) })
    })
  }
  handle('list', async () => snapshot())
  handle('importFiles', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)!
    const result = await dialog.showOpenDialog(win, { title: '收藏本地 HTML 页面', properties: ['openFile', 'multiSelections'], filters: [{ name: 'HTML 页面', extensions: ['html', 'htm'] }] })
    if (result.canceled) return snapshot()
    const imported: StoredScene[] = []
    try {
      for (const file of result.filePaths) imported.push(await importLocal(file))
      await save({ ...store!, items: [...store!.items, ...imported], activeId: imported.at(-1)?.id || store!.activeId })
    } catch (error) {
      // This batch was never committed. Remove only its newly generated copies;
      // already collected pages and the user's original files remain untouched.
      for (const item of imported) {
        if (ID.test(item.id)) await rm(join(root(), item.id), { recursive: true, force: true }).catch(() => undefined)
      }
      throw error
    }
    return snapshot()
  })
  handle('addUrl', async (_e, raw: string, title?: string) => {
    const url = website(raw)
    const existing = store!.items.find((item) => item.kind === 'url' && item.source === url.href)
    if (existing) await save({ ...store!, activeId: existing.id })
    else {
      const now = Date.now()
      const item: StoredScene = { id: randomUUID(), kind: 'url', title: safeTitle(title, url.hostname), source: url.href, createdAt: now, updatedAt: now }
      await save({ ...store!, items: [...store!.items, item], activeId: item.id })
    }
    return snapshot()
  })
  handle('rename', async (_e, id: string, title: string) => {
    const item = find(id)
    const next = { ...item, title: safeTitle(title, item.title), updatedAt: Date.now() }
    await save({ ...store!, items: store!.items.map(entry => entry.id === id ? next : entry) })
    return snapshot()
  })
  handle('select', async (_e, id: string) => {
    await save({ ...store!, activeId: find(id).id })
    return snapshot()
  })
  handle('remove', async (_e, id: string) => {
    const item = find(id)
    const items = store!.items.filter((entry) => entry.id !== id)
    await save({ ...store!, items, activeId: store!.activeId === id ? items[0]?.id || null : store!.activeId })
    if (item.kind === 'local' && ID.test(id)) await rm(join(root(), id), { recursive: true, force: true }).catch((error) => console.warn('[scenes] 清理收藏副本失败', error))
    return snapshot()
  })
  handle('exportFile', async (e, id: string) => {
    const item = find(id)
    const win = BrowserWindow.fromWebContents(e.sender)!
    if (item.kind === 'url') {
      const result = await dialog.showSaveDialog(win, { title: '导出网址快捷方式', defaultPath: item.title.replace(/[\\/:*?"<>|]/g, '_') + '.url', filters: [{ name: '网址快捷方式', extensions: ['url'] }] })
      if (result.canceled || !result.filePath) return false
      await writeFile(result.filePath, '[InternetShortcut]\r\nURL=' + item.source + '\r\n', 'utf8')
      return true
    }
    const result = await dialog.showOpenDialog(win, { title: '选择导出目录（会创建独立页面文件夹）', properties: ['openDirectory', 'createDirectory'] })
    if (result.canceled || !result.filePaths[0]) return false
    const name = item.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || 'scene'
    const destination = join(result.filePaths[0], `${name}-${randomBytes(3).toString('hex')}`)
    if (inside(root(), destination)) throw new Error('请选择 HTML 收藏库以外的导出目录')
    await cp(join(root(), item.id), destination, { recursive: true, errorOnExist: true, force: false })
    return true
  })
}

export function stopScenes(): void {
  server?.closeAllConnections()
  server?.close()
  server = null
  serverOrigin = ''
}

import { BrowserWindow, clipboard, desktopCapturer, globalShortcut, ipcMain, nativeImage, screen, shell } from 'electron'
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appIcon, broadcast } from '../windows'
import { shotDir } from '../shotdir'
import { getSettings } from '../store'
import { checkAccelerator, ensureDir } from '../util'

// ---------------------------------------------------------------------------
// 屏幕截图：整屏抓取 → 透明覆盖层里框选 → 裁剪 → 复制 / 保存 / 贴图
// ---------------------------------------------------------------------------

let overlay: BrowserWindow | null = null
let sticker: BrowserWindow | null = null
let lastFull: Electron.NativeImage | null = null
let lastDisplay: Electron.Display | null = null

function preloadPath(): string {
  return join(__dirname, '../preload/index.js')
}

function loadPage(win: BrowserWindow, page: string): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) win.loadURL(devUrl + '/' + page)
  else win.loadFile(join(__dirname, '../renderer/' + page))
}

function getOverlay(): BrowserWindow | null {
  return overlay && !overlay.isDestroyed() ? overlay : null
}

function getSticker(): BrowserWindow | null {
  return sticker && !sticker.isDestroyed() ? sticker : null
}

/** 开始框选：抓取当前屏幕，弹一个覆盖层 */
async function beginShot(): Promise<{ ok: boolean; error?: string }> {
  // 覆盖层是复用的（预热 + 隐藏），只有它正显示着才算「已经在截图」
  const existing = getOverlay()
  if (existing && existing.isVisible()) return { ok: false, error: '已经在截图了' }
  try {
    const display = screen.getPrimaryDisplay()
    const w = createOverlayWindow(display)

    // 快路：覆盖层里常驻一路桌面直播流，直接抓当前帧（~50ms），不用每次重开抓屏管线
    if (liveReady && w.webContents && !w.webContents.isLoading()) {
      const grabbed = await requestGrab(w)
      if (grabbed) {
        w.show()
        w.focus()
        return { ok: true }
      }
    }

    // 慢路（兜底）：重新抓一次全屏位图
    const sf = Math.min(1.25, display.scaleFactor || 1)
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      fetchWindowIcons: false,
      thumbnailSize: {
        width: Math.round(display.size.width * sf),
        height: Math.round(display.size.height * sf)
      }
    })
    const src = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0]
    if (!src) return { ok: false, error: '没有拿到屏幕画面' }
    lastFull = src.thumbnail
    lastDisplay = display
    // 走磁盘 + 自定义协议，而不是 base64 走 IPC：
    // 全屏 PNG 转 base64 要几百毫秒（还要在渲染层再解码一次），
    // 直接写文件让 <img> 自己从 yuki://shot/ 读
    const dir = ensureDir(shotDir())
    const live = join(dir, LIVE_SHOT)
    writeFileSync(live, src.thumbnail.toPNG())
    const payload = {
      url: 'yuki://shot/' + LIVE_SHOT + '?t=' + Date.now(),
      width: display.size.width,
      height: display.size.height
    }
    const send = (): void => w.webContents.send('shot:image', payload)
    if (w.webContents.isLoading()) w.webContents.once('did-finish-load', send)
    else send()
    w.show()
    w.focus()
    return { ok: true }
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) }
  }
}

/** 让覆盖层用常驻直播流抓一帧；成功返回 true */
function requestGrab(w: BrowserWindow): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false
    const finish = (v: boolean): void => {
      if (done) return
      done = true
      ipcMain.removeListener('shot:grabbed', onDone)
      resolve(v)
    }
    const onDone = (_e: unknown, ok: boolean): void => finish(!!ok)
    ipcMain.on('shot:grabbed', onDone)
    setTimeout(() => finish(false), 700)
    try {
      w.webContents.send('shot:grab', {})
    } catch {
      finish(false)
    }
  })
}

/** 全屏快照的临时文件名（以 __ 开头，不会出现在截图历史里） */
const LIVE_SHOT = '__live.png'

/**
 * 覆盖层窗口只建一次，之后只做「隐藏 / 再显示」。
 * 每次点击都新建窗口要重新加载页面 + 初始化 React，那一下卡顿就是这么来的。
 */
function createOverlayWindow(display: Electron.Display): BrowserWindow {
  const exist = getOverlay()
  if (exist) return exist
  overlay = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.size.width,
    height: display.size.height,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    title: 'YumeChat 截图',
    icon: appIcon(256),
    webPreferences: {
      preload: preloadPath(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  overlay.on('closed', () => {
    overlay = null
  })
  overlay.once('ready-to-show', () => {
    // 预热时不要真的显示出来
    if (overlay && prewarm) return
    overlay?.show()
    overlay?.focus()
  })
  loadPage(overlay, 'shot.html')
  return overlay
}

let prewarm = false
/** 覆盖层里的桌面直播流是否就绪（就绪后截图几乎零延迟） */
let liveReady = false

/**
 * 应用启动后悄悄把截图覆盖层加载好，并让它常驻一路桌面直播流。
 * 这样点「截图」时只要从直播流里抓一帧（~50ms），不用每次重新开抓屏管线（~1s）。
 */
export function prewarmShotOverlay(): void {
  try {
    const display = screen.getPrimaryDisplay()
    prewarm = true
    const w = createOverlayWindow(display)
    w.once('ready-to-show', () => {
      prewarm = false
    })
    setTimeout(() => {
      prewarm = false
    }, 8000)

    // 1×1 缩略图：只要源 id，不要位图
    void desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })
      .then((sources) => {
        const src = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0]
        if (!src) return
        const send = (): void => {
          try {
            w.webContents.send('shot:source', { id: src.id })
          } catch {
            /* ignore */
          }
        }
        if (w.webContents.isLoading()) w.webContents.once('did-finish-load', send)
        else send()
      })
      .catch(() => undefined)
  } catch {
    prewarm = false
  }
}

/** 覆盖层报告直播流可用 */
export function markLiveReady(v: boolean): void {
  liveReady = v
}

function closeOverlay(): void {
  const w = getOverlay()
  if (!w) return
  try {
    // 只是藏起来：下次截图直接复用，省掉重新加载页面那一卡
    w.hide()
  } catch {
    /* ignore */
  }
}

function destroyOverlay(): void {
  const w = getOverlay()
  if (!w) return
  try {
    w.destroy()
  } catch {
    /* ignore */
  }
  overlay = null
}

/**
 * 框选完成：渲染层已经把「截图 + 标注」合成好并裁剪过，
 * 这里只负责写剪贴板 + 存盘 + 广播。
 */
function finishShot(payload: { dataUrl: string; width: number; height: number }): {
  ok: boolean
  url?: string
  error?: string
} {
  try {
    const dataUrl = String(payload?.dataUrl || '')
    if (!dataUrl.startsWith('data:image/')) {
      closeOverlay()
      return { ok: false, error: '没有有效的图片数据' }
    }
    const img = nativeImage.createFromDataURL(dataUrl)
    if (img.isEmpty()) {
      closeOverlay()
      return { ok: false, error: '图片解码失败' }
    }
    clipboard.writeImage(img)
    const dir = shotDir()
    ensureDir(dir)
    const name = 'shot-' + new Date().toISOString().replace(/[:.]/g, '-') + '.png'
    writeFileSync(join(dir, name), img.toPNG())
    const url = 'yuki://shot/' + encodeURIComponent(name)
    const size = img.getSize()
    closeOverlay()
    broadcast('shot:result', {
      url,
      dataUrl,
      width: payload?.width || size.width,
      height: payload?.height || size.height,
      path: join(dir, name)
    })
    return { ok: true, url }
  } catch (e: any) {
    closeOverlay()
    return { ok: false, error: String(e?.message || e) }
  }
}

/** 贴图：把一张图片做成桌面上的小窗，可拖动、右键复制、双击关闭 */
export function createSticker(dataUrl: string, width: number, height: number): void {
  if (!dataUrl) return
  const existing = getSticker()
  if (existing) existing.destroy()
  const wa = screen.getPrimaryDisplay().workArea
  const maxW = 420
  const scale = width > maxW ? maxW / width : 1
  const w = Math.max(60, Math.round(width * scale))
  const h = Math.max(40, Math.round(height * scale))
  stickerBase = { w, h }
  stickerScale = 1
  sticker = new BrowserWindow({
    x: Math.round(wa.x + wa.width - w - 60),
    y: Math.round(wa.y + 80),
    width: w + 8,
    height: h + 8,
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    title: 'YumeChat 贴图',
    icon: appIcon(256),
    webPreferences: {
      preload: preloadPath(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  sticker.on('closed', () => {
    sticker = null
  })
  // 用 'screen-saver' 层级：普通 alwaysOnTop 会被浏览器/播放器的置顶窗口盖住，
  // 贴图的意义就是「一直看得见」
  try {
    sticker.setAlwaysOnTop(true, 'screen-saver')
    sticker.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  } catch {
    /* ignore */
  }
  sticker.webContents.on('did-finish-load', () => {
    const sc = (getSettings().input.stickerShortcut || '').trim()
    sticker?.webContents.send('sticker:image', {
      dataUrl,
      width: w,
      height: h,
      hint: sc ? '按 ' + sc + ' 销毁' : ''
    })
  })
  sticker.once('ready-to-show', () => sticker?.showInactive())
  loadPage(sticker, 'sticker.html')
}

let stickerShortcut = ''
/** 贴图原始尺寸（未缩放）与当前缩放系数：滚轮缩放用 */
let stickerBase = { w: 0, h: 0 }
let stickerScale = 1

/** 注册/更新「销毁贴图」的全局快捷键（设置里可改） */
export function syncStickerShortcut(): void {
  const want = (getSettings().input.stickerShortcut || '').trim()
  if (stickerShortcut) {
    try {
      globalShortcut.unregister(stickerShortcut)
    } catch {
      /* ignore */
    }
    stickerShortcut = ''
  }
  if (!want) return
  const chk = checkAccelerator(want)
  if (!chk.ok) {
    broadcast('input:error', { message: '贴图快捷键无效（' + chk.reason + '）：' + want })
    return
  }
  try {
    if (globalShortcut.register(want, () => getSticker()?.destroy())) {
      stickerShortcut = want
    } else {
      broadcast('input:error', { message: '贴图快捷键 ' + want + ' 被其它软件占用，注册失败' })
    }
  } catch (e: any) {
    broadcast('input:error', { message: '贴图快捷键无效：' + String(e?.message || e) })
  }
}

export function registerShotIpc(): void {
  syncStickerShortcut()
  ipcMain.handle('shot:begin', async () => beginShot())
  /** 贴图窗口自己拖动（不用 -webkit-app-region，那个会吞掉滚轮事件） */
  ipcMain.on('shot:stickerMove', (_e, args: { x: number; y: number }) => {
    const w = getSticker()
    if (!w) return
    try {
      w.setPosition(Math.round(Number(args?.x) || 0), Math.round(Number(args?.y) || 0))
    } catch {
      /* ignore */
    }
  })
  /** 鼠标悬停在贴图上时把它设为活动窗口：Windows 的滚轮只发给活动窗口 */
  ipcMain.on('shot:stickerFocus', () => {
    const w = getSticker()
    if (!w) return
    try {
      if (!w.isFocused()) w.focus()
    } catch {
      /* ignore */
    }
  })
  ipcMain.handle('shot:finish', async (_e, payload: { dataUrl: string; width: number; height: number }) =>
    finishShot(payload)
  )
  ipcMain.handle('shot:cancel', async () => {
    closeOverlay()
    return { ok: true }
  })
  ipcMain.handle('shot:sticker', async (_e, args: { dataUrl: string; width: number; height: number }) => {
    createSticker(args?.dataUrl || '', args?.width || 200, args?.height || 200)
    // 贴图完成后收起截图遮罩，不然桌面上还盖着一层暗幕
    closeOverlay()
    return { ok: true }
  })
  ipcMain.handle('shot:closeSticker', async () => {
    getSticker()?.destroy()
    return { ok: true }
  })
  /** 贴图上滚轮缩放：保持窗口中心不动 */
  ipcMain.handle('shot:stickerZoom', async (_e, args: { delta: number }) => {    const w = getSticker()
    if (!w || !stickerBase.w) return { ok: false }
    const d = Number(args?.delta || 0)
    if (!d) return { ok: false }
    const next = Math.max(0.15, Math.min(8, stickerScale * (d < 0 ? 1.12 : 1 / 1.12)))
    if (Math.abs(next - stickerScale) < 0.001) return { ok: true }
    stickerScale = next
    try {
      const b = w.getBounds()
      const cx = b.x + b.width / 2
      const cy = b.y + b.height / 2
      const nw = Math.max(48, Math.round(stickerBase.w * next)) + 8
      const nh = Math.max(36, Math.round(stickerBase.h * next)) + 8
      const wa = screen.getDisplayMatching({ x: b.x, y: b.y, width: nw, height: nh }).workArea
      const x = Math.round(Math.min(Math.max(cx - nw / 2, wa.x), Math.max(wa.x, wa.x + wa.width - nw)))
      const y = Math.round(Math.min(Math.max(cy - nh / 2, wa.y), Math.max(wa.y, wa.y + wa.height - nh)))
      w.setBounds({ x, y, width: nw, height: nh })
      return { ok: true, scale: next }
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) }
    }
  })
  /** 贴图窗自己用：右键复制 / 关闭 */
  ipcMain.handle('shot:copySticker', async (_e, args: { dataUrl: string }) => {
    try {
      clipboard.writeImage(nativeImage.createFromDataURL(args?.dataUrl || ''))
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) }
    }
  })

  // ----------------------------- 截图历史 ---------------------------------
  /** 覆盖层自己报告：直播流就绪 / 抓帧结果 */
  ipcMain.on('shot:liveReady', (_e, ok: boolean) => markLiveReady(!!ok))
  ipcMain.handle('shot:history', async () => ({ entries: listShots() }))
  ipcMain.handle('shot:historyClear', async () => {
    let n = 0
    try {
      for (const it of listShots()) {
        rmSync(join(shotDir(), it.name), { force: true })
        n++
      }
    } catch {
      /* ignore */
    }
    return { ok: true, removed: n }
  })
  ipcMain.handle('shot:historyDelete', async (_e, args: { name: string }) => {
    const name = String(args?.name || '')
    if (!/^[\w.-]+\.(png|jpg|jpeg|webp)$/i.test(name)) return { ok: false, error: '文件名不合法' }
    try {
      rmSync(join(shotDir(), name), { force: true })
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) }
    }
  })
  ipcMain.handle('shot:historyCopy', async (_e, args: { name: string }) => {
    try {
      const p = join(shotDir(), String(args?.name || ''))
      if (!existsSync(p)) return { ok: false, error: '文件不存在' }
      const img = nativeImage.createFromPath(p)
      if (img.isEmpty()) return { ok: false, error: '图片解码失败' }
      clipboard.writeImage(img)
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) }
    }
  })
  ipcMain.handle('shot:historySticker', async (_e, args: { name: string }) => {
    try {
      const p = join(shotDir(), String(args?.name || ''))
      if (!existsSync(p)) return { ok: false, error: '文件不存在' }
      const img = nativeImage.createFromPath(p)
      if (img.isEmpty()) return { ok: false, error: '图片解码失败' }
      const size = img.getSize()
      createSticker(img.toDataURL(), size.width, size.height)
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) }
    }
  })
  ipcMain.handle('shot:historyReveal', async (_e, args: { name: string }) => {
    const p = join(shotDir(), String(args?.name || ''))
    if (!existsSync(p)) return { ok: false }
    shell.showItemInFolder(p)
    return { ok: true }
  })
}

/** 截图目录里的历史（新的在前） */
function listShots(): { name: string; url: string; size: number; mtime: number }[] {
  try {
    const dir = shotDir()
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((n) => /\.(png|jpg|jpeg|webp)$/i.test(n) && !n.startsWith('__'))
      .map((n) => {
        const st = statSync(join(dir, n))
        return { name: n, url: 'yuki://shot/' + encodeURIComponent(n), size: st.size, mtime: st.mtimeMs }
      })
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 200)
  } catch {
    return []
  }
}

export function stopShot(): void {
  destroyOverlay()
  getSticker()?.destroy()
  sticker = null
  if (stickerShortcut) {
    try {
      globalShortcut.unregister(stickerShortcut)
    } catch {
      /* ignore */
    }
    stickerShortcut = ''
  }
}
import { BrowserWindow, screen, shell, session } from 'electron'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { runtimeDir } from './util'
import { getSettings, saveSettings } from './store'
import type { PetLayer, PetWindowMode } from '../shared/types'
import { isSceneURL } from './ipc/scenes'
import type { ChromePlacement, ChromeSnapshot, ChromeTab } from '../shared/chrome'
import { nativeDipGrid, sameWindowBounds, snapWindowPosition } from './window-geometry'

let mainWin: BrowserWindow | null = null
let petWin: BrowserWindow | null = null
let cursorTimer: NodeJS.Timeout | null = null
let dragTimer: NodeJS.Timeout | null = null
let petMode: PetWindowMode = 'overlay'
let recreating = false
let chromeExpanded = false
let chromeWindow: BrowserWindow | null = null
let chromeReady = false
let chromePlacement: ChromePlacement = 'hidden'
let chromeSnapshot: ChromeSnapshot | null = null
let pendingTab: ChromeTab | null = null
let chromeTimer: NodeJS.Timeout | undefined
let chromeHoldUntil = 0
let chromeKeyboard = false
let positioningChrome = false
let mainClosing = false
let chromeBounds: Electron.Rectangle | null = null

export function getChromeWindow(): BrowserWindow | null {
  return chromeWindow && !chromeWindow.isDestroyed() ? chromeWindow : null
}

function placeChrome(): ChromePlacement {
  const w = getMainWindow()
  if (!w) return 'hidden'
  const b = w.getBounds()
  const display = screen.getDisplayMatching(b)
  const floating = chromeReady && !w.isMaximized() && !w.isFullScreen() && b.y - display.workArea.y >= 56
  const next: ChromePlacement = !chromeExpanded || mainClosing || !w.isVisible() || w.isMinimized() ? 'hidden' : floating ? 'floating' : 'inline'
  const child = getChromeWindow()
  if (next === 'floating' && child) {
    const grid = nativeDipGrid(display)
    const bounds = snapWindowPosition({ x: b.x, y: b.y - 56, width: Math.round(b.width / grid) * grid, height: 56 }, display)
    // Both move and resize can fire for one native update. Applying identical
    // bounds twice needlessly reallocates the navigation's compositor surface.
    if (!sameWindowBounds(chromeBounds, bounds)) {
      positioningChrome = true
      try { child.setBounds(bounds); chromeBounds = bounds } finally { positioningChrome = false }
    }
    if (!child.isVisible()) child.showInactive()
  } else if (child?.isVisible()) child.hide()
  if (chromePlacement !== next) {
    chromePlacement = next
    w.webContents.send('chrome:placement', next)
  }
  return next
}

/** A separate navigation surface keeps chat/WebGL content at exactly the same size. */
export function setMainChromeExpanded(expanded: boolean, keyboard = false): ChromePlacement {
  chromeExpanded = expanded
  chromeKeyboard = expanded && keyboard
  chromeHoldUntil = Date.now() + 500
  clearInterval(chromeTimer); chromeTimer = undefined
  if (expanded) {
    ensureChromeWindow()
    // Screen coordinates remain reliable across native webviews and both windows.
    chromeTimer = setInterval(() => {
      const w = getMainWindow()
      if (!w || !w.isVisible() || w.isMinimized()) { setMainChromeExpanded(false); return }
      if (chromeKeyboard) return
      const b = w.getBounds(), p = screen.getCursorScreenPoint()
      const top = chromePlacement === 'floating' ? b.y - 56 : b.y
      const bottom = b.y + (chromePlacement === 'inline' ? 68 : 12)
      if (p.x >= b.x && p.x <= b.x + b.width && p.y >= top && p.y <= bottom) chromeHoldUntil = Date.now() + 400
      else if (Date.now() >= chromeHoldUntil) setMainChromeExpanded(false)
    }, 80)
  }
  const placement = placeChrome()
  if (keyboard && placement === 'floating') getChromeWindow()?.focus()
  return placement
}

export function updateChromeSnapshot(snapshot: ChromeSnapshot): void {
  chromeSnapshot = snapshot
  if (pendingTab) {
    sendToMain('chrome:action', pendingTab)
    pendingTab = null
  }
  const child = ensureChromeWindow()
  if (chromeReady) child?.webContents.send('chrome:snapshot', snapshot)
}

export function readyChromeSnapshot(): ChromeSnapshot | null {
  return chromeSnapshot
}

export function presentChrome(): void {
  chromeReady = true
  if (chromeSnapshot) getChromeWindow()?.webContents.send('chrome:snapshot', chromeSnapshot)
  placeChrome()
}

function ensureChromeWindow(): BrowserWindow | null {
  const main = getMainWindow()
  if (!main) return null
  if (getChromeWindow()) return chromeWindow
  const child = new BrowserWindow({
    parent: main, width: main.getBounds().width, height: 56, show: false,
    frame: false, resizable: false, maximizable: false, minimizable: false,
    skipTaskbar: true, hasShadow: false, thickFrame: false,
    backgroundColor: '#070a14', title: 'YumeChat 导航', icon: appIcon(),
    webPreferences: { preload: preloadPath(), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  })
  chromeWindow = child
  chromeBounds = null
  hardenWebContents(child)
  child.webContents.on('did-start-navigation', (_e, _url, inPlace, isMainFrame) => {
    if (isMainFrame && !inPlace) { chromeReady = false; placeChrome() }
  })
  child.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && (input.key === 'Escape' || input.key === 'F10')) {
      e.preventDefault(); setMainChromeExpanded(false); main.focus()
    }
  })
  child.on('will-move', (e, next) => {
    if (positioningChrome) return
    e.preventDefault()
    if (main.isDestroyed() || main.isMaximized() || main.isFullScreen()) return
    const b = main.getBounds()
    const display = screen.getDisplayMatching({ ...b, x: next.x, y: next.y + 56 })
    const grid = nativeDipGrid(display)
    // Keep the grabbed navigation above the content while dragging along the
    // screen edge. Hiding it halfway through a native move cancels the gesture.
    const minY = display.bounds.y + Math.ceil((display.workArea.y + 56 - display.bounds.y) / grid) * grid
    const bounds = snapWindowPosition({
      x: next.x, y: Math.max(minY, next.y + 56),
      width: Math.round(b.width / grid) * grid,
      height: Math.round(b.height / grid) * grid
    }, display)
    // Whole physical pixel edges prevent getBounds -> setBounds rounding from
    // growing a Windows 150% DPI window one pixel on every mouse movement.
    if (!sameWindowBounds(b, bounds)) main.setBounds(bounds)
    chromeHoldUntil = Date.now() + 500
  })
  child.on('closed', () => { chromeWindow = null; chromeReady = false; chromeBounds = null; placeChrome() })
  child.on('close', e => {
    if (getMainWindow() && !mainClosing) { e.preventDefault(); main.close() }
  })
  child.on('blur', () => { chromeKeyboard = false; chromeHoldUntil = Date.now() + 400 })
  child.webContents.on('render-process-gone', () => { chromeReady = false; placeChrome(); child.reload() })
  loadPage(child, 'header.html')
  return child
}

/** 把窗口位置/尺寸夹回当前显示器的工作区，避免拖出屏幕后再也点不到 */
function clampToWorkArea(b: { x: number; y: number; width: number; height: number }): {
  x: number
  y: number
  width: number
  height: number
} {
  let wa = screen.getPrimaryDisplay().workArea
  try {
    wa = screen.getDisplayMatching(b).workArea
  } catch {
    /* ignore */
  }
  const width = Math.min(Math.max(80, Math.round(b.width)), wa.width)
  const height = Math.min(Math.max(80, Math.round(b.height)), wa.height)
  // 窗口能装下就整个塞进工作区；比工作区还大就贴左上角
  // （以前是拿左上角去 clamp，一个 1050px 高的窗口能停在 y=-40，大半截跑到屏幕外）
  const x = Math.round(Math.min(Math.max(b.x, wa.x), Math.max(wa.x, wa.x + wa.width - width)))
  const y = Math.round(Math.min(Math.max(b.y, wa.y), Math.max(wa.y, wa.y + wa.height - height)))
  return { x, y, width, height }
}

export function getMainWindow(): BrowserWindow | null {
  return mainWin && !mainWin.isDestroyed() ? mainWin : null
}
export function getPetWindow(): BrowserWindow | null {
  return petWin && !petWin.isDestroyed() ? petWin : null
}
export function currentPetMode(): PetWindowMode {
  return petMode
}

/** 除主窗口 / 挂件之外，还需要接收广播的窗口（悬浮输入框等） */
const extraWindows = new Set<BrowserWindow>()

export function registerBroadcastWindow(w: BrowserWindow): void {
  extraWindows.add(w)
  w.on('closed', () => extraWindows.delete(w))
}

export function broadcast(channel: string, payload?: unknown): void {
  for (const w of [getMainWindow(), getPetWindow()]) if (w) w.webContents.send(channel, payload)
  for (const w of extraWindows) {
    if (w.isDestroyed()) continue
    try {
      w.webContents.send(channel, payload)
    } catch {
      /* ignore */
    }
  }
}
export function sendToPet(channel: string, payload?: unknown): void {
  getPetWindow()?.webContents.send(channel, payload)
}
export function sendToMain(channel: string, payload?: unknown): void {
  getMainWindow()?.webContents.send(channel, payload)
}

export function appIcon(size = 256): string | undefined {
  const dir = runtimeDir()
  if (!dir) return undefined
  const p = join(dir, 'icons', 'app-' + size + '.png')
  return existsSync(p) ? p : undefined
}

function preloadPath(): string {
  return join(__dirname, '../preload/index.js')
}

function loadPage(win: BrowserWindow, page: string): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) win.loadURL(devUrl + '/' + page)
  else win.loadFile(join(__dirname, '../renderer/' + page))
}

/**
 * 外链只允许 http(s)，且禁止任何顶层导航。
 * 否则 window.open('file:///.../calc.exe') 会被 ShellExecute 执行，
 * 而导航到远程页面会让对方拿到注入的 window.yuki 桥。
 */
function hardenWebContents(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    const cur = win.webContents.getURL()
    if (url !== cur) e.preventDefault()
  })
}

/** 只允许挂本机的 Harness 官方界面（127.0.0.1 / localhost 上的 http 服务） */
const LOCAL_HARNESS = /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}(\/|$)/i

/**
 * <webview> 的安全护栏。
 *
 * 主窗口打开了 webviewTag（内嵌 Harness 官方界面用）。不加限制的话，任何能操纵页面的东西
 * 都可以挂一个指向任意网址、带 Node 能力的 webview。这里：
 *   - 只允许 src 是本机 Harness 服务；
 *   - 去掉 preload、强制 contextIsolation + sandbox、禁止 Node；
 *   - webview 里点到外部链接一律交给系统浏览器，不在软件里打开；
 *   - 不允许它把自己导航到别的站点。
 */
function guardWebviews(win: BrowserWindow): void {
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    const scene = params.partition === 'persist:yuki-scenes'
    if (!(scene ? isSceneURL(String(params.src || '')) : LOCAL_HARNESS.test(String(params.src || '')))) {
      e.preventDefault()
      return
    }
    delete (prefs as any).preload
    prefs.nodeIntegration = false
    prefs.nodeIntegrationInSubFrames = false
    prefs.contextIsolation = true
    prefs.sandbox = true
    prefs.webSecurity = true
  })
  win.webContents.on('did-attach-webview', (_e, wc) => {
    const scene = wc.session === session.fromPartition('persist:yuki-scenes')
    const allowed = (url: string): boolean => scene ? isSceneURL(url) : LOCAL_HARNESS.test(url)
    wc.setWindowOpenHandler(({ url }) => {
      if (!scene && /^https?:\/\//i.test(url) && !LOCAL_HARNESS.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    wc.on('will-navigate', (ev, url) => {
      if (allowed(url)) return
      ev.preventDefault()
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    })
    wc.on('will-redirect', (ev, url) => { if (!allowed(url)) ev.preventDefault() })
  })
}

/** 从托盘进入指定页面。主窗口重建时等导航已挂载再切页。 */
export function openMainTab(tab: ChromeTab): void {
  const main = createMainWindow()
  if (chromeSnapshot) main.webContents.send('chrome:action', tab)
  else pendingTab = tab
}

export function createMainWindow(): BrowserWindow {
  const existing = getMainWindow()
  if (existing) {
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
    return existing
  }

  mainClosing = false
  mainWin = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 1060,
    minHeight: 660,
    show: false,
    frame: false,
    backgroundColor: '#070a14',
    autoHideMenuBar: true,
    title: 'YumeChat',
    icon: appIcon(256),
    webPreferences: {
      preload: preloadPath(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: false,
      webgl: true,
      // Agent 页内嵌 DeepSeek Harness 官方界面要用 <webview>（见 dsh/web.ts）；
      // 能挂什么、挂上之后能做什么由 guardWebviews 严格限制
      webviewTag: true
    }
  })
  guardWebviews(mainWin)

  mainWin.on('ready-to-show', () => mainWin?.show())
  mainWin.on('move', placeChrome)
  mainWin.on('resize', placeChrome)
  mainWin.on('hide', () => setMainChromeExpanded(false))
  mainWin.on('minimize', () => setMainChromeExpanded(false))
  mainWin.on('blur', () => {
    if (chromePlacement === 'inline') { chromeKeyboard = false; chromeHoldUntil = Date.now() + 400 }
  })
  mainWin.on('close', () => { mainClosing = true; setMainChromeExpanded(false) })
  mainWin.on('maximize', () => { placeChrome(); mainWin?.webContents.send('win:state', { maximized: true }) })
  mainWin.on('unmaximize', () => {
    setMainChromeExpanded(chromeExpanded)
    mainWin?.webContents.send('win:state', { maximized: false })
  })
  mainWin.on('leave-full-screen', () => setMainChromeExpanded(chromeExpanded))
  mainWin.on('enter-full-screen', placeChrome)
  mainWin.on('closed', () => {
    chromeExpanded = false; chromePlacement = 'hidden'; chromeSnapshot = null
    pendingTab = null
    clearInterval(chromeTimer); chromeTimer = undefined
    mainWin = null
    getChromeWindow()?.destroy(); chromeWindow = null; chromeReady = false
  })
  mainWin.webContents.on('did-start-navigation', (_e, _url, inPlace, isMainFrame) => {
    if (isMainFrame && !inPlace) {
      chromeSnapshot = null
      setMainChromeExpanded(false)
    }
  })
  mainWin.webContents.on('render-process-gone', (_e, details) => {
    console.error('[main] renderer gone:', details.reason)
    try {
      mainWin?.reload()
    } catch {
      /* ignore */
    }
  })
  hardenWebContents(mainWin)

  loadPage(mainWin, 'index.html')
  return mainWin
}

export function petDisplayBounds(): { x: number; y: number; width: number; height: number } {
  return screen.getPrimaryDisplay().bounds
}

// ---------------------------------------------------------------------------
// 光标推送：坐标一律换算成挂件窗口内的相对坐标，两种窗口模式通用
// ---------------------------------------------------------------------------
export function startCursorFeed(hz = 60): void {
  stopCursorFeed()
  const interval = Math.max(8, Math.round(1000 / Math.max(10, Math.min(120, hz))))
  cursorTimer = setInterval(() => {
    try {
      const pet = getPetWindow()
      if (!pet) {
        stopCursorFeed()
        return
      }
      const p = screen.getCursorScreenPoint()
      const b = pet.getContentBounds()
      if (pet.webContents.isDestroyed()) {
        stopCursorFeed()
        return
      }
      pet.webContents.send('cursor:point', {
        x: p.x - b.x,
        y: p.y - b.y,
        sw: b.width,
        sh: b.height,
        inside: p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height
      })
    } catch {
      // 窗口正在销毁时 setInterval 里抛错会变成主进程未捕获异常，直接停掉
      stopCursorFeed()
    }
  }, interval)
}

export function stopCursorFeed(): void {
  if (cursorTimer) clearInterval(cursorTimer)
  cursorTimer = null
}

// ---------------------------------------------------------------------------
// 层级
// ---------------------------------------------------------------------------
export function applyPetLayer(layer: PetLayer): void {
  const w = getPetWindow()
  if (!w) return
  if (layer === 'top') {
    w.setFocusable(true)
    w.setAlwaysOnTop(true, 'screen-saver')
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  } else {
    // 贴桌面：不置顶且从不抢焦点，任何前台窗口都会盖在它上面
    w.setAlwaysOnTop(false)
    w.setFocusable(false)
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false })
    try {
      w.blur()
    } catch {
      /* ignore */
    }
  }
}

// ---------------------------------------------------------------------------
// 挂件窗口
// ---------------------------------------------------------------------------
export function createPetWindow(): BrowserWindow {
  const s = getSettings().live2d
  const existing = getPetWindow()
  if (existing) {
    if (petMode !== s.petWindowMode) {
      destroyPetWindow()
    } else {
      existing.showInactive()
      applyPetLayer(s.petLayer)
      startCursorFeed(60)
      return existing
    }
  }

  petMode = s.petWindowMode || 'overlay'
  const disp = petDisplayBounds()
  const isWindow = petMode === 'window'
  const w = Math.max(140, Math.round(s.petWinW || 380))
  const h = Math.max(160, Math.round(s.petWinH || 520))
  const x = isWindow ? Math.round(Math.min(Math.max(s.petWinX, disp.x - 40), disp.x + disp.width - 80)) : disp.x
  const y = isWindow ? Math.round(Math.min(Math.max(s.petWinY, disp.y - 40), disp.y + disp.height - 80)) : disp.y

  petWin = new BrowserWindow({
    x,
    y,
    width: isWindow ? w : disp.width,
    height: isWindow ? h : disp.height,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: s.petLayer !== 'desktop',
    focusable: s.petLayer !== 'desktop',
    show: false,
    backgroundColor: '#00000000',
    title: 'YumeChat Desktop',
    icon: appIcon(256),
    webPreferences: {
      preload: preloadPath(),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      webgl: true
    }
  })

  petWin.on('ready-to-show', () => {
    petWin?.showInactive()
    applyPetLayer(getSettings().live2d.petLayer)
  })
  petWin.on('closed', () => {
    petWin = null
    stopCursorFeed()
    stopPetDrag()
  })
  petWin.webContents.on('render-process-gone', () => {
    // 挂件渲染进程崩溃：默认穿透 + 关闭窗口，绝不留一个挡住整个桌面的透明层
    try {
      petWin?.setIgnoreMouseEvents(true, { forward: true })
    } catch {
      /* ignore */
    }
    destroyPetWindow()
  })
  petWin.webContents.on('did-fail-load', () => {
    try {
      petWin?.setIgnoreMouseEvents(true, { forward: true })
    } catch {
      /* ignore */
    }
  })
  hardenWebContents(petWin)

  // 默认完全穿透：渲染层在第一帧光标推送后会按需关闭穿透。
  // 万一渲染层没能启动，桌面也不会被一个全屏透明窗吃掉所有点击。
  petWin.setIgnoreMouseEvents(true, { forward: true })

  loadPage(petWin, 'pet.html')
  applyPetLayer(s.petLayer)
  startCursorFeed(60)
  return petWin
}

export function recreatePetWindow(): void {
  if (recreating) return
  recreating = true
  const shouldExist = !!getPetWindow() || getSettings().live2d.petEnabled
  destroyPetWindow()
  if (shouldExist) setTimeout(() => {
    recreating = false
    createPetWindow()
  }, 80)
  else recreating = false
}

export function destroyPetWindow(): void {
  stopCursorFeed()
  stopPetDrag()
  const w = getPetWindow()
  if (w) {
    try {
      w.setIgnoreMouseEvents(false)
      w.destroy()
    } catch {
      /* ignore */
    }
  }
  petWin = null
}

export function togglePetVisible(): boolean {
  const w = getPetWindow()
  if (!w) return false
  if (w.isVisible()) {
    w.hide()
    stopCursorFeed()
    return false
  }
  w.showInactive()
  applyPetLayer(getSettings().live2d.petLayer)
  startCursorFeed(60)
  return true
}

// ---------------------------------------------------------------------------
// 窗口模式下的拖动 / 缩放（overlay 模式由渲染层直接搬模型）
// ---------------------------------------------------------------------------
export function startPetDrag(): void {
  const w = getPetWindow()
  if (!w || petMode !== 'window') return
  stopPetDrag()
  const start = screen.getCursorScreenPoint()
  const b = w.getBounds()
  dragTimer = setInterval(() => {
    const win = getPetWindow()
    if (!win) {
      stopPetDrag()
      return
    }
    const p = screen.getCursorScreenPoint()
    const next = clampToWorkArea({
      x: b.x + (p.x - start.x),
      y: b.y + (p.y - start.y),
      width: b.width,
      height: b.height
    })
    win.setBounds(next)
  }, 16)
}

export function stopPetDrag(persist = false): void {
  if (dragTimer) clearInterval(dragTimer)
  dragTimer = null
  if (!persist) return
  const w = getPetWindow()
  if (!w) return
  const b = w.getBounds()
  const s = getSettings()
  saveSettings({ live2d: { ...s.live2d, petWinX: b.x, petWinY: b.y } })
}

/**
 * 独立小窗模式：把窗口「贴」在模型外面。
 *
 * 渲染层给出模型在画布中的矩形，这里换算成窗口位置与尺寸。
 * 关键点：窗口尺寸按模型 + 内边距计算（所以模型永远不会被透明画布裁掉）。
 *
 * 模型在画布里永远是居中的，所以「窗口内边距」只由窗口尺寸决定：
 *   左右边距 = (W - mw) / 2，上下边距 = (H - mh) / 2
 * 于是窗口尺寸取 mw + 2·pad、mh + 2·padTop，
 * 位置**以模型屏幕中心为锚点**——否则每帧都会把窗口往同一方向推一点（会漂移）。
 */
export function hugPetWindow(r: {
  x: number
  y: number
  w: number
  h: number
  pad?: number
  padTop?: number
}): void {
  const w = getPetWindow()
  if (!w || petMode !== 'window') return
  if (!r || !isFinite(r.w) || !isFinite(r.h) || r.w < 6 || r.h < 6) return
  const pad = Math.max(0, Math.min(160, r.pad ?? 26))
  // 顶部要多留出悬浮工具条的高度
  const padTop = Math.max(pad, Math.min(220, r.padTop ?? pad))
  let cur
  try {
    cur = w.getContentBounds()
  } catch {
    return
  }
  const width = Math.round(Math.min(4000, r.w + pad * 2))
  // 高度 = 内容 + 顶部工具条余量 + 底部内边距（以前写的是 padTop*2，等于把顶部
  // 余量上下各算一遍，窗口比模型高出一大截，模型在窗口里被顶到边上、看着像被裁）
  const height = Math.round(Math.min(4000, r.h + padTop + pad))
  const cx = cur.x + r.x + r.w / 2
  const cy = cur.y + r.y + r.h / 2
  let x = Math.round(cx - width / 2)
  let y = Math.round(cy - height / 2)
  if (
    Math.abs(x - cur.x) < 2 &&
    Math.abs(y - cur.y) < 2 &&
    Math.abs(width - cur.width) < 2 &&
    Math.abs(height - cur.height) < 2
  ) {
    return
  }
  try {
    const wa = screen.getDisplayMatching({ x, y, width, height }).workArea
    // 按「窗口完整放进工作区」来夹，而不是把中心点夹在工作区里 ——
    // 中心点合法时窗口仍可能有一半在屏幕外（高一点的模型就会顶到屏幕外面去）
    const nx = Math.round(Math.min(Math.max(x, wa.x), Math.max(wa.x, wa.x + wa.width - width)))
    const ny = Math.round(Math.min(Math.max(y, wa.y), Math.max(wa.y, wa.y + wa.height - height)))
    w.setContentBounds({ x: nx, y: ny, width, height })
  } catch {
    /* ignore */
  }
}

export function scalePetWindow(factor: number): { w: number; h: number } | null {
  const w = getPetWindow()
  if (!w || petMode !== 'window') return null
  const b = w.getBounds()
  const nw = Math.round(Math.min(2000, Math.max(120, b.width * factor)))
  const nh = Math.round(Math.min(2000, Math.max(140, b.height * factor)))
  // 以中心为基准缩放，视觉上不会跑位
  const cx = b.x + b.width / 2
  const cy = b.y + b.height / 2
  const next = clampToWorkArea({ x: Math.round(cx - nw / 2), y: Math.round(cy - nh / 2), width: nw, height: nh })
  w.setBounds(next)
  const s = getSettings()
  saveSettings({
    live2d: { ...s.live2d, petWinW: next.width, petWinH: next.height, petWinX: next.x, petWinY: next.y }
  })
  return { w: next.width, h: next.height }
}

export function setPetWindowSize(width: number, height: number): void {
  const w = getPetWindow()
  if (!w || petMode !== 'window') return
  const b = w.getBounds()
  w.setBounds(clampToWorkArea({ x: b.x, y: b.y, width, height }))
}

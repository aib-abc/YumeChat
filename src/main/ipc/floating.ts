import { BrowserWindow, globalShortcut, ipcMain, screen, shell } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { FloatingInputConfig } from '../../shared/types'
import { DEFAULT_INPUT } from '../../shared/defaults'
import { appIcon, broadcast, createMainWindow, getMainWindow, registerBroadcastWindow, sendToMain } from '../windows'
import { getSettings, saveSettings } from '../store'
import { setShotDir, shotDir } from '../shotdir'
import { ensureDir, checkAccelerator, userDir } from '../util'

// ---------------------------------------------------------------------------
// 独立的悬浮输入框
//   一个常驻桌面的小窗：输入 → 直接发到主窗口的对话里。
//   不启用 Live2D 也能用；启用独立窗口渲染时最舒服。
// ---------------------------------------------------------------------------

let inputWin: BrowserWindow | null = null
let persistTimer: NodeJS.Timeout | null = null
let registeredShortcut = ''
/** 截图历史快捷键 */
let registeredHistory = ''
/**
 * 抽屉展开之前的「紧凑高度」。
 * 打开记事本 / 剪贴板 / 设置时窗口会被撑高，收起抽屉必须回到这个高度，
 * 否则窗口会一直留着一个大空框（输入框只有一行字，下半屏全是空白）。
 */
let compactInputH = 0
/** 窗口是「快捷键唤起时新建的」→ ready-to-show 之后要把焦点给它 */
let focusOnReady = false

function preloadPath(): string {
  return join(__dirname, '../preload/index.js')
}

function loadPage(win: BrowserWindow, page: string): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) win.loadURL(devUrl + '/' + page)
  else win.loadFile(join(__dirname, '../renderer/' + page))
}

export function getInputWindow(): BrowserWindow | null {
  return inputWin && !inputWin.isDestroyed() ? inputWin : null
}

export function isInputVisible(): boolean {
  const w = getInputWindow()
  return !!w && w.isVisible()
}

/** 输入框窗口是否应该存在（用户开关 + 没被手动关掉） */
function shouldExist(): boolean {
  return getSettings().input.enabled
}

function defaultBounds(cfg: FloatingInputConfig): { x: number; y: number; width: number; height: number } {
  const wa = screen.getPrimaryDisplay().workArea
  const width = Math.max(300, Math.round(cfg.width || 470))
  const height = Math.max(96, Math.round(cfg.height || 128))
  const x = cfg.x >= 0 ? Math.round(cfg.x) : Math.round(wa.x + wa.width - width - 48)
  const y = cfg.y >= 0 ? Math.round(cfg.y) : Math.round(wa.y + wa.height - height - 120)
  return clampBounds({ x, y, width, height })
}

function clampBounds(b: { x: number; y: number; width: number; height: number }): {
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
  const width = Math.min(Math.max(200, Math.round(b.width)), wa.width)
  const height = Math.min(Math.max(60, Math.round(b.height)), wa.height)
  const x = Math.round(Math.min(Math.max(b.x, wa.x - 8), wa.x + wa.width - width + 8))
  const y = Math.round(Math.min(Math.max(b.y, wa.y - 8), wa.y + wa.height - height + 8))
  return { x, y, width, height }
}

function schedulePersist(): void {
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    persistTimer = null
    const w = getInputWindow()
    if (!w) return
    const b = w.getBounds()
    const s = getSettings()
    saveSettings({ input: { ...s.input, x: b.x, y: b.y, width: b.width, height: b.height } })
  }, 400)
}

function applyAlwaysOnTop(): void {
  const w = getInputWindow()
  if (!w) return
  const cfg = getSettings().input
  try {
    w.setAlwaysOnTop(!!cfg.alwaysOnTop, 'screen-saver')
    w.setVisibleOnAllWorkspaces(!!cfg.alwaysOnTop, { visibleOnFullScreen: true })
  } catch {
    /* ignore */
  }
}

export function createInputWindow(): BrowserWindow {
  const existing = getInputWindow()
  if (existing) {
    existing.showInactive()
    applyAlwaysOnTop()
    return existing
  }
  const cfg = getSettings().input
  const b = defaultBounds(cfg)
  inputWin = new BrowserWindow({
    ...b,
    minWidth: 320,
    minHeight: 60,
    frame: false,
    transparent: true,
    resizable: true,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    alwaysOnTop: !!cfg.alwaysOnTop,
    backgroundColor: '#00000000',
    title: 'YumeChat 输入框',
    icon: appIcon(256),
    webPreferences: {
      preload: preloadPath(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  inputWin.on('ready-to-show', () => {
    inputWin?.showInactive()
    applyAlwaysOnTop()
    if (focusOnReady) {
      focusOnReady = false
      setTimeout(() => focusInputWindow(), 60)
    }
  })
  inputWin.on('move', schedulePersist)
  inputWin.on('resize', schedulePersist)
  inputWin.on('closed', () => {
    inputWin = null
    compactInputH = 0
  })
  // 让悬浮窗也能收到 clip:changed / shot:result 这类广播
  registerBroadcastWindow(inputWin)
  inputWin.webContents.on('render-process-gone', () => destroyInputWindow())
  inputWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  inputWin.webContents.on('will-navigate', (e, url) => {
    if (url !== inputWin?.webContents.getURL()) e.preventDefault()
  })
  loadPage(inputWin, 'input.html')
  return inputWin
}

export function destroyInputWindow(): void {
  const w = getInputWindow()
  if (!w) return
  try {
    w.destroy()
  } catch {
    /* ignore */
  }
  inputWin = null
}

/**
 * 显示并**激活**悬浮输入框。
 * 以前用的是 showInactive()，窗口出来了但焦点还在原来的程序上，
 * 用户按完快捷键直接打字，字却进了别的软件 —— 必须把焦点抢过来。
 */
export function focusInputWindow(): void {
  const w = getInputWindow()
  if (!w) return
  try {
    w.show()
    w.focus()
    w.webContents.focus()
  } catch {
    /* ignore */
  }
  applyAlwaysOnTop()
  broadcast('input:focus', { at: Date.now() })
}

export function toggleInputWindow(): boolean {
  const w = getInputWindow()
  if (!w) {
    focusOnReady = true
    createInputWindow()
    return true
  }
  if (w.isVisible()) {
    w.hide()
    return false
  }
  focusInputWindow()
  return true
}

/** 设置变化时同步窗口（尺寸 / 置顶 / 快捷键） */
export function syncInputWindow(): void {
  const cfg = getSettings().input
  setShotDir(cfg.screenshotDir)
  if (!cfg.enabled) {
    destroyInputWindow()
    unregisterInputShortcut()
    unregisterHistoryShortcut()
    return
  }
  registerInputShortcut()
  registerHistoryShortcut()
  const w = getInputWindow()
  if (!w) return
  applyAlwaysOnTop()
  if (cfg.width > 0 && cfg.height > 0) {
    const cur = w.getBounds()
    if (Math.abs(cur.width - cfg.width) > 2 || Math.abs(cur.height - cfg.height) > 2) {
      // x / y 传 -1 表示「回到默认位置」（恢复布局用）
      const x = cfg.x >= 0 ? cfg.x : cur.x
      const y = cfg.y >= 0 ? cfg.y : cur.y
      w.setBounds(clampBounds({ x, y, width: cfg.width, height: cfg.height }))
      if (cfg.x < 0 || cfg.y < 0) {
        const def = defaultBounds({ ...cfg, x: cfg.x, y: cfg.y })
        w.setBounds(def)
      }
    }
  }
  broadcast('input:state', { cfg })
}

function unregisterInputShortcut(): void {
  if (!registeredShortcut) return
  try {
    globalShortcut.unregister(registeredShortcut)
  } catch {
    /* ignore */
  }
  registeredShortcut = ''
}

function registerInputShortcut(): void {
  const want = (getSettings().input.shortcut || '').trim()
  if (registeredShortcut === want) return
  unregisterInputShortcut()
  if (!want) return
  const chk = checkAccelerator(want)
  if (!chk.ok) {
    broadcast('input:error', { message: '悬浮输入框快捷键无效（' + chk.reason + '）：' + want })
    return
  }
  try {
    if (globalShortcut.register(want, () => toggleInputWindow())) {
      registeredShortcut = want
    } else {
      broadcast('input:error', { message: '快捷键 ' + want + ' 被其它软件占用，注册失败' })
    }
  } catch (e: any) {
    broadcast('input:error', { message: '快捷键无效：' + String(e?.message || e) })
  }
}

/** 截图历史快捷键：唤起悬浮输入框并切到「截图历史」抽屉 */
function registerHistoryShortcut(): void {
  const cfg = getSettings().input
  const want = cfg.shotHistoryEnabled ? (cfg.shotHistoryShortcut || '').trim() : ''
  if (registeredHistory === want) return
  if (registeredHistory) {
    try {
      globalShortcut.unregister(registeredHistory)
    } catch {
      /* ignore */
    }
    registeredHistory = ''
  }
  if (!want) return
  const chk = checkAccelerator(want)
  if (!chk.ok) {
    broadcast('input:error', { message: '截图历史快捷键无效（' + chk.reason + '）：' + want })
    return
  }
  try {
    if (globalShortcut.register(want, () => openInputTab('shot'))) {
      registeredHistory = want
    } else {
      broadcast('input:error', { message: '截图历史快捷键 ' + want + ' 被其它软件占用' })
    }
  } catch (e: any) {
    broadcast('input:error', { message: '截图历史快捷键无效：' + String(e?.message || e) })
  }
}

function unregisterHistoryShortcut(): void {
  if (!registeredHistory) return
  try {
    globalShortcut.unregister(registeredHistory)
  } catch {
    /* ignore */
  }
  registeredHistory = ''
}

/** 显示输入框并切到指定抽屉（'' = 回到输入） */
export function openInputTab(tab: string): void {
  if (!getInputWindow()) {
    focusOnReady = true
    createInputWindow()
  }
  focusInputWindow()
  setTimeout(() => broadcast('input:tab', { tab }), 260)
}

/** 把悬浮输入框里的内容发到主窗口的对话里（不抢焦点、不把主窗口提到最前） */
function sendToChat(text: string): { ok: boolean } {
  const t = (text || '').trim()
  if (!t) return { ok: false }
  // 主窗口不存在时必须先建出来，否则消息没有接收方；存在时绝不打扰它
  if (!getMainWindow()) createMainWindow()
  const w = getMainWindow()
  if (!w) return { ok: false }
  const deliver = (): void => sendToMain('input:send', { text: t })
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', deliver)
  else deliver()
  return { ok: true }
}

/** 记事本：读 / 写 / 选路径 */
function notepadPath(): string {
  const cfg = getSettings().input
  return (cfg.notepadPath || '').trim() || join(userDir('notes'), 'note.txt')
}

export function registerFloatingIpc(): void {
  const cfg0 = getSettings().input
  setShotDir(cfg0.screenshotDir)
  if (cfg0.enabled) {
    createInputWindow()
    registerInputShortcut()
  }

  ipcMain.handle('input:toggle', async () => ({ visible: toggleInputWindow() }))
  ipcMain.handle('input:focus', async () => {
    focusInputWindow()
    return { ok: true }
  })
  ipcMain.handle('input:close', async () => {
    destroyInputWindow()
    const s = getSettings()
    saveSettings({ input: { ...s.input, enabled: false } })
    broadcast('store:settingsChanged', getSettings())
    return { ok: true }
  })
  ipcMain.handle('input:show', async () => {
    if (!getInputWindow()) {
      focusOnReady = true
      createInputWindow()
      return { ok: true }
    }
    focusInputWindow()
    return { ok: true }
  })
  /** 打开抽屉时把窗口撑到足够高，避免抽屉内容被窗口边缘切掉 */
  ipcMain.handle('input:ensureHeight', async (_e, args: { min: number }) => {
    const w = getInputWindow()
    if (!w) return { ok: false }
    try {
      const b = w.getBounds()
      const min = Math.max(120, Math.min(900, Math.round(args?.min || 360)))
      if (b.height < min) {
        if (!compactInputH) compactInputH = b.height
        const next = clampBounds({ x: b.x, y: b.y, width: b.width, height: min })
        w.setBounds(next)
        const s = getSettings()
        // 只有当前高度看起来确实「紧凑」时才记下来，避免把抽屉高度当成紧凑高度
        const compact = b.height <= 260 ? b.height : s.input.compactHeight || DEFAULT_INPUT.compactHeight
        saveSettings({
          input: {
            ...s.input,
            compactHeight: compact,
            width: next.width,
            height: next.height,
            x: next.x,
            y: next.y
          }
        })
      }
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) }
    }
  })

  /** 抽屉收起 / 退出记事本：回到抽屉展开前的紧凑高度 */
  ipcMain.handle('input:shrink', async () => {
    const w = getInputWindow()
    if (!w) return { ok: false }
    try {
      const b = w.getBounds()
      const s = getSettings()
      const target = Math.max(96, Math.round(s.input.compactHeight || DEFAULT_INPUT.compactHeight))
      compactInputH = 0
      if (b.height > target) {
        const next = clampBounds({ x: b.x, y: b.y, width: b.width, height: target })
        w.setBounds(next)
        saveSettings({ input: { ...s.input, width: next.width, height: next.height, x: next.x, y: next.y } })
      }
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) }
    }
  })

  /** 恢复成「单独输入框」的默认尺寸与位置 */
  ipcMain.handle('input:resetLayout', async () => {
    const s = getSettings()
    const next = saveSettings({ input: { ...s.input, x: -1, y: -1, compactHeight: DEFAULT_INPUT.compactHeight } })
    broadcast('store:settingsChanged', next)
    compactInputH = 0
    const w = getInputWindow()
    if (w) {
      try {
        w.setBounds(defaultBounds(next.input))
      } catch {
        /* ignore */
      }
    }
    return { ok: true }
  })
  ipcMain.handle('input:send', async (_e, args: { text: string }) => sendToChat(args?.text || ''))
  ipcMain.handle('input:bounds', async () => getInputWindow()?.getBounds() || null)

  ipcMain.handle('input:noteRead', async () => {
    const p = notepadPath()
    try {
      if (!existsSync(p)) return { ok: true, text: '', path: p }
      return { ok: true, text: readFileSync(p, 'utf-8'), path: p }
    } catch (e: any) {
      return { ok: false, text: '', path: p, error: String(e?.message || e) }
    }
  })
  ipcMain.handle('input:noteWrite', async (_e, args: { text: string }) => {
    const p = notepadPath()
    try {
      mkdirSync(dirname(p), { recursive: true })
      writeFileSync(p, String(args?.text ?? ''), 'utf-8')
      return { ok: true, path: p }
    } catch (e: any) {
      return { ok: false, path: p, error: String(e?.message || e) }
    }
  })
  ipcMain.handle('input:notePath', async (_e, args: { path: string }) => {
    const p = String(args?.path || '').trim()
    const s = getSettings()
    saveSettings({ input: { ...s.input, notepadPath: p } })
    return { ok: true, path: notepadPath() }
  })
  ipcMain.handle('input:revealNote', async () => {
    const p = notepadPath()
    if (existsSync(p)) shell.showItemInFolder(p)
    else ensureDir(dirname(p))
    return { ok: true, path: p }
  })

  /** 保存一张截图，返回可供 <img> 使用的 yuki:// 地址 */
  ipcMain.handle('input:saveShot', async (_e, args: { dataUrl: string; name?: string }) => {
    try {
      const b64 = String(args?.dataUrl || '').replace(/^data:image\/[\w.+-]+;base64,/, '')
      if (!b64) return { ok: false, error: '空图片' }
      const dir = shotDir()
      ensureDir(dir)
      const name = (args?.name || 'shot-' + Date.now()).replace(/[^\w.-]+/g, '_')
      const file = join(dir, name.endsWith('.png') ? name : name + '.png')
      writeFileSync(file, Buffer.from(b64, 'base64'))
      return { ok: true, path: file, url: 'yuki://shot/' + encodeURIComponent(name.endsWith('.png') ? name : name + '.png') }
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) }
    }
  })

  ipcMain.handle('input:shotInfo', async () => ({ dir: shotDir() }))

  /** 打开配置好的目录（剪贴板 / 截图 / 记事本所在位置） */
  ipcMain.handle('input:openDir', async (_e, kind: 'clip' | 'shot' | 'note') => {
    try {
      let dir = ''
      if (kind === 'shot') dir = shotDir()
      else if (kind === 'note') dir = dirname(notepadPath())
      else dir = getSettings().input.clipboardDir || userDir('clipboard')
      ensureDir(dir)
      const r = await shell.openPath(dir)
      return { ok: !r, dir, message: r }
    } catch (e: any) {
      return { ok: false, dir: '', message: String(e?.message || e) }
    }
  })
}

export function stopFloating(): void {
  unregisterInputShortcut()
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = null
  destroyInputWindow()
}

/** 供托盘 / 主窗口调用 */
export function isInputEnabled(): boolean {
  return shouldExist()
}
import { app, dialog, ipcMain, shell } from 'electron'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { unzipSync, zipSync } from 'fflate'
import {
  applyPetLayer,
  broadcast,
  createPetWindow,
  currentPetMode,
  destroyPetWindow,
  getMainWindow,
  getChromeWindow,
  updateChromeSnapshot,
  readyChromeSnapshot,
  presentChrome,
  getPetWindow,
  hugPetWindow,
  petDisplayBounds,
  recreatePetWindow,
  scalePetWindow,
  sendToMain,
  sendToPet,
  setPetWindowSize,
  setMainChromeExpanded,
  startCursorFeed,
  startPetDrag,
  stopCursorFeed,
  stopPetDrag,
  togglePetVisible
} from '../windows'
import { chooseDir, dataEntries, getInfo, resetDataDir, setDataDir, usePortableDir } from '../datadir'
import { refreshTray } from '../tray'
import { setTTSKeepAlive } from './tts'
import { syncInputWindow } from './floating'
import { syncStickerShortcut } from './shot'
import { syncClipboardConfig } from './clipboard'
import {
  deleteSession,
  flushStore,
  getCharacters,
  getSettings,
  listSessions,
  resetStorePaths,
  saveCharacters,
  saveSession,
  saveSettings
} from '../store'
import { sha1, safeExt, resolveInside, userDir } from '../util'
import type { AppSettings, CharacterCard, ChatSession } from '../../shared/types'
import { CHROME_TABS, type ChromeAction, type ChromeSnapshot } from '../../shared/chrome'

export function registerSystemIpc(): void {
  // ----------------------------- 窗口控制 ---------------------------------
  ipcMain.on('win:minimize', () => getMainWindow()?.minimize())
  ipcMain.on('win:maximize', () => {
    const w = getMainWindow()
    if (!w) return
    setMainChromeExpanded(false)
    if (w.isMaximized()) w.unmaximize()
    else w.maximize()
  })
  ipcMain.on('win:close', () => getMainWindow()?.close())
  ipcMain.handle('win:isMaximized', async () => !!getMainWindow()?.isMaximized())
  ipcMain.handle('win:edgeChrome', (e, expanded: boolean, keyboard: boolean) => {
    if (e.sender !== getMainWindow()?.webContents || e.senderFrame !== e.sender.mainFrame) throw new Error('不允许的窗口请求')
    return setMainChromeExpanded(expanded === true, keyboard === true)
  })
  ipcMain.on('chrome:snapshot', (e, snapshot: ChromeSnapshot) => {
    if (e.sender !== getMainWindow()?.webContents || e.senderFrame !== e.sender.mainFrame || !snapshot || !CHROME_TABS.includes(snapshot.tab)) return
    updateChromeSnapshot(snapshot)
  })
  ipcMain.handle('chrome:ready', e => {
    if (e.sender !== getChromeWindow()?.webContents || e.senderFrame !== e.sender.mainFrame) throw new Error('不允许的窗口请求')
    return readyChromeSnapshot()
  })
  ipcMain.on('chrome:present', e => {
    if (e.sender === getChromeWindow()?.webContents && e.senderFrame === e.sender.mainFrame) presentChrome()
  })
  ipcMain.on('chrome:action', (e, action: ChromeAction) => {
    if (e.sender !== getChromeWindow()?.webContents || e.senderFrame !== e.sender.mainFrame) return
    if (![...CHROME_TABS, 'immersive', 'minimize', 'maximize', 'close', 'dismiss'].includes(action)) return
    if (action === 'dismiss') { setMainChromeExpanded(false); getMainWindow()?.focus(); return }
    getMainWindow()?.webContents.send('chrome:action', action)
    if ((CHROME_TABS as readonly string[]).includes(action)) getMainWindow()?.focus()
  })

  // ----------------------------- 桌面挂件 ---------------------------------
  ipcMain.handle('pet:enable', async (_e, on: boolean) => {
    if (on) createPetWindow()
    else destroyPetWindow()
    refreshTray()
    return { ok: true }
  })

  /** 强制关闭：同时落盘 petEnabled=false 并解除穿透，保证下次不会再变成关不掉的透明窗 */
  ipcMain.handle('pet:close', async () => {
    const s = getSettings()
    const next = saveSettings({ live2d: { ...s.live2d, petEnabled: false, petClickThrough: false } })
    destroyPetWindow()
    broadcast('store:settingsChanged', next)
    refreshTray()
    return { ok: true }
  })

  ipcMain.handle('pet:toggleVisible', async () => {
    const v = togglePetVisible()
    refreshTray()
    return { visible: v }
  })

  ipcMain.on('pet:setIgnoreMouse', (_e, ignore: boolean) => {
    getPetWindow()?.setIgnoreMouseEvents(!!ignore, { forward: true })
  })

  ipcMain.on('pet:setAlwaysOnTop', (_e, on: boolean) => {
    getPetWindow()?.setAlwaysOnTop(!!on, 'screen-saver')
  })

  ipcMain.handle('pet:bounds', async () => petDisplayBounds())
  ipcMain.handle('pet:mode', async () => currentPetMode())
  ipcMain.handle('pet:recreate', async () => {
    recreatePetWindow()
    return { ok: true }
  })
  ipcMain.on('pet:applyLayer', (_e, layer: 'top' | 'desktop') => applyPetLayer(layer))
  ipcMain.on('pet:dragStart', () => startPetDrag())
  ipcMain.on('pet:dragEnd', () => stopPetDrag(true))
  ipcMain.handle('pet:scaleWindow', async (_e, factor: number) => scalePetWindow(factor))
  ipcMain.on('pet:setWindowSize', (_e, s: { width: number; height: number }) =>
    setPetWindowSize(s.width, s.height)
  )
  /** 独立小窗：让窗口贴着模型（模型永远不被透明画布裁掉） */
  ipcMain.on(
    'pet:hug',
    (_e, r: { x: number; y: number; w: number; h: number; pad?: number; padTop?: number }) => hugPetWindow(r)
  )

  ipcMain.on('cursor:start', (_e, hz: number) => startCursorFeed(hz || 60))
  ipcMain.on('cursor:stop', () => stopCursorFeed())

  ipcMain.on('lipsync:push', (_e, value: number) => sendToPet('lipsync:value', value))
  ipcMain.on('face:push', (_e, params: unknown) => sendToPet('face:value', params))
  ipcMain.on('state:push', (_e, payload: unknown) => broadcast('state:sync', payload))
  ipcMain.on('pet:toMain', (_e, payload: unknown) => sendToMain('pet:message', payload))
  ipcMain.on('main:toPet', (_e, payload: unknown) => sendToPet('main:message', payload))
  ipcMain.on('main:focus', () => {
    const w = getMainWindow()
    if (!w) return
    if (w.isMinimized()) w.restore()
    w.show()
    w.focus()
  })

  // ----------------------------- 存储 -------------------------------------
  ipcMain.handle('store:getSettings', async () => getSettings())
  ipcMain.handle('store:saveSettings', async (_e, patch: Partial<AppSettings>) => {
    const next = saveSettings(patch)
    // 语音设置变了就重建保活定时器（否则会一直 ping 旧地址）
    if (patch && patch.tts) setTTSKeepAlive(next.tts)
    // 托盘菜单只在挂件相关字段变化时重建，避免拖拽时每秒重建几十次
    if (patch && patch.live2d) refreshTray()
    // 悬浮输入框的开关 / 快捷键 / 外观变化要立刻生效
    if (patch && patch.input) {
      syncInputWindow()
      syncClipboardConfig(next)
      syncStickerShortcut()
    }
    broadcast('store:settingsChanged', next)
    return next
  })
  ipcMain.handle('store:getCharacters', async () => getCharacters())
  ipcMain.handle('store:saveCharacters', async (_e, list: CharacterCard[]) => {
    const next = saveCharacters(list)
    broadcast('store:charactersChanged', next)
    return next
  })
  ipcMain.handle('store:listSessions', async () => listSessions())
  ipcMain.handle('store:saveSession', async (_e, s: ChatSession) => saveSession(s))
  ipcMain.handle('store:deleteSession', async (_e, id: string) => deleteSession(id))

  // ----------------------------- 资源 -------------------------------------
  const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp']
  const MAX_IMAGE_B64 = 32 * 1024 * 1024

  ipcMain.handle('asset:saveImage', async (_e, args: { dataUrl?: string; ext?: string }) => {
    try {
      // 扩展名必须白名单，否则 `ext` 里的 ../ 可以把文件写到任意位置
      const ext = safeExt(args?.ext, IMAGE_EXT, 'png')
      const b64 = String(args?.dataUrl || '').replace(/^data:image\/[\w.+-]+;base64,/, '')
      if (!b64) return { ok: false, error: '空图片数据' }
      if (b64.length > MAX_IMAGE_B64) return { ok: false, error: '图片过大' }
      const buf = Buffer.from(b64, 'base64')
      const name = sha1(b64.slice(0, 4096) + buf.length) + '.' + ext
      writeFileSync(join(userDir('assets'), name), buf)
      return { ok: true, url: 'yuki://asset/' + name }
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) }
    }
  })

  ipcMain.handle('asset:importImage', async (_e, args: { title?: string }) => {
    const r = await dialog.showOpenDialog({
      title: args?.title || '选择图片',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: IMAGE_EXT }]
    })
    if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true }
    try {
      const src = r.filePaths[0]
      const buf = readFileSync(src)
      const ext = safeExt(src.split('.').pop(), IMAGE_EXT, 'png')
      const name = sha1(src + buf.length + Date.now()) + '.' + ext
      writeFileSync(join(userDir('assets'), name), buf)
      return { ok: true, url: 'yuki://asset/' + name }
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) }
    }
  })

  ipcMain.handle('dialog:openFile', async (_e, args: { title?: string; filters?: any[]; multi?: boolean }) => {
    const r = await dialog.showOpenDialog({
      title: args?.title || '选择文件',
      properties: args?.multi ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: args?.filters || [{ name: '全部文件', extensions: ['*'] }]
    })
    return { canceled: r.canceled, paths: r.filePaths }
  })

  ipcMain.handle('dialog:saveText', async (_e, args: { title?: string; defaultName?: string; content: string }) => {
    const content = String(args?.content ?? '')
    if (content.length > 64 * 1024 * 1024) return { ok: false, error: '内容过大' }
    const r = await dialog.showSaveDialog({
      title: args?.title || '保存',
      defaultPath: args?.defaultName || 'export.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (r.canceled || !r.filePath) return { ok: false }
    writeFileSync(r.filePath, content, 'utf-8')
    return { ok: true, path: r.filePath }
  })

  ipcMain.handle('dialog:readText', async (_e, args: { title?: string }) => {
    const r = await dialog.showOpenDialog({
      title: args?.title || '选择 JSON 文件',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (r.canceled || !r.filePaths.length) return { ok: false, content: '' }
    const st = statSync(r.filePaths[0])
    if (st.size > 32 * 1024 * 1024) return { ok: false, content: '', error: '文件过大（>32MB）' }
    return { ok: true, content: readFileSync(r.filePaths[0], 'utf-8'), path: r.filePaths[0] }
  })

  ipcMain.handle('shell:openExternal', async (_e, url: string) => {
    if (!/^https?:\/\//i.test(String(url || ''))) return { ok: false }
    await shell.openExternal(url)
    return { ok: true }
  })

  /**
   * 只允许在数据目录内打开/定位。以前直接把渲染层传来的路径丢给 shell.openPath，
   * 等于「任意程序执行」（.exe/.bat/.lnk 会被 ShellExecute 跑起来）。
   */
  ipcMain.handle('shell:openPath', async (_e, p: string) => {
    const raw = String(p || '')
    if (!raw) return { ok: false }
    const root = app.getPath('userData')
    const inside = resolveInside(root, raw) || resolveInside(root, relative(root, raw))
    if (inside && existsSync(inside)) {
      shell.showItemInFolder(inside)
      return { ok: true }
    }
    return { ok: false, error: '仅允许打开数据目录内的路径' }
  })

  // ----------------------------- 数据目录 ---------------------------------
  ipcMain.handle('data:info', async () => getInfo())
  ipcMain.handle('data:choose', async () => chooseDir())
  ipcMain.handle('data:set', async (_e, args: { dir: string; migrate: boolean }) => {
    flushStore()
    return setDataDir(args.dir, !!args.migrate)
  })
  ipcMain.handle('data:reset', async () => resetDataDir())
  ipcMain.handle('data:usePortable', async (_e, migrate: boolean) => {
    flushStore()
    return usePortableDir(!!migrate)
  })
  let relaunching = false
  ipcMain.handle('app:relaunch', async () => {
    if (relaunching) return { ok: true }
    app.relaunch()
    relaunching = true
    // 正常退出会等待挂件保存，并触发 before-quit 中的落盘与后端清理。
    app.quit()
    return { ok: true }
  })

  ipcMain.handle('data:backup', async () => {
    const r = await dialog.showSaveDialog({
      title: '导出全部数据',
      defaultPath: 'yumechat-backup-' + new Date().toISOString().slice(0, 10) + '.zip',
      filters: [{ name: 'Zip', extensions: ['zip'] }]
    })
    if (r.canceled || !r.filePath) return { ok: false, canceled: true }
    try {
      flushStore()
      const root = app.getPath('userData')
      const files: Record<string, Uint8Array> = {}
      const walk = (p: string): void => {
        const st = statSync(p)
        if (st.isDirectory()) {
          for (const n of readdirSync(p)) walk(join(p, n))
        } else {
          files[relative(root, p).replace(/\\/g, '/')] = new Uint8Array(readFileSync(p))
        }
      }
      for (const name of dataEntries()) {
        const p = join(root, name)
        if (existsSync(p)) walk(p)
      }
      writeFileSync(r.filePath, Buffer.from(zipSync(files, { level: 6 })))
      return { ok: true, path: r.filePath, count: Object.keys(files).length }
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) }
    }
  })

  ipcMain.handle('data:restore', async () => {
    const r = await dialog.showOpenDialog({
      title: '从备份恢复（会覆盖同名文件）',
      properties: ['openFile'],
      filters: [{ name: 'Zip', extensions: ['zip'] }]
    })
    if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true }
    let restored = false
    try {
      const root = app.getPath('userData')
      const files = unzipSync(new Uint8Array(readFileSync(r.filePaths[0])))
      // 先完成旧的延迟保存，防止计时器在解压后把恢复的数据写回旧版本。
      flushStore()
      let n = 0
      for (const [name, data] of Object.entries(files)) {
        if (!data || !data.length) continue
        const safe = name.replace(/\\/g, '/').replace(/^\/+/, '')
        if (safe.includes('..')) continue
        const out = join(root, safe)
        mkdirSync(dirname(out), { recursive: true })
        writeFileSync(out, Buffer.from(data))
        restored = true
        n++
      }
      return { ok: true, count: n }
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) }
    } finally {
      if (restored) resetStorePaths()
    }
  })

  // ----------------------------- 开机自启 ---------------------------------
  ipcMain.handle('app:getAutoLaunch', async () => {
    try {
      return { enabled: app.getLoginItemSettings().openAtLogin }
    } catch {
      return { enabled: false }
    }
  })
  ipcMain.handle('app:setAutoLaunch', async (_e, on: boolean) => {
    try {
      app.setLoginItemSettings({ openAtLogin: !!on, args: ['--autostart'] })
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) }
    }
  })

  ipcMain.handle('app:info', async () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    userData: app.getPath('userData'),
    platform: process.platform,
    producer: producerName()
  }))
}

/** 让关于页与安装包的作者署名一致。 */
export function producerName(): string {
  try {
    const raw = readFileSync(join(app.getAppPath(), 'package.json'), 'utf-8')
    const j = JSON.parse(raw)
    const p = String(j?.author?.name || j?.producer || '').trim()
    if (p) return p
  } catch {
    /* ignore */
  }
  return 'aib-abc'
}

export function stopSystem(): void {
  stopCursorFeed()
}

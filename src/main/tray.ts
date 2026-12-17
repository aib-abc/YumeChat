import { app, Menu, Tray, nativeImage } from 'electron'
import {
  appIcon,
  applyPetLayer,
  createMainWindow,
  createPetWindow,
  destroyPetWindow,
  getPetWindow,
  openMainTab,
  recreatePetWindow,
  togglePetVisible
} from './windows'
import { getSettings, saveSettings } from './store'
import { broadcast } from './windows'
import { getInputWindow, toggleInputWindow, destroyInputWindow } from './ipc/floating'

let tray: Tray | null = null

function setPet(on: boolean): void {
  const s = getSettings()
  const next = saveSettings({ live2d: { ...s.live2d, petEnabled: on } })
  broadcast('store:settingsChanged', next)
  if (on) createPetWindow()
  else destroyPetWindow()
  rebuild()
}

function patchLive2D(patch: Record<string, unknown>): void {
  const s = getSettings()
  const next = saveSettings({ live2d: { ...s.live2d, ...patch } })
  broadcast('store:settingsChanged', next)
  rebuild()
}

function switchMode(mode: 'overlay' | 'window'): void {
  const s = getSettings()
  const next = saveSettings({ live2d: { ...s.live2d, petWindowMode: mode } })
  broadcast('store:settingsChanged', next)
  recreatePetWindow()
  rebuild()
}

function switchLayer(layer: 'top' | 'desktop'): void {
  const s = getSettings()
  const next = saveSettings({ live2d: { ...s.live2d, petLayer: layer } })
  broadcast('store:settingsChanged', next)
  applyPetLayer(layer)
  rebuild()
}

function setInput(on: boolean): void {
  const s = getSettings()
  const next = saveSettings({ input: { ...s.input, enabled: on } })
  broadcast('store:settingsChanged', next)
  if (on) toggleInputWindow()
  else destroyInputWindow()
  rebuild()
}

function rebuild(): void {
  if (!tray) return
  const s = getSettings()
  const petAlive = !!getPetWindow()
  const visible = petAlive && !!getPetWindow()?.isVisible()

  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开 YumeChat 主窗口', click: () => createMainWindow() },
      { label: '打开风景收藏', click: () => openMainTab('scenes') },
      { type: 'separator' },
      {
        label: petAlive ? (visible ? '隐藏桌面挂件' : '显示桌面挂件') : '启动桌面挂件',
        click: () => {
          if (!petAlive) setPet(true)
          else {
            togglePetVisible()
            rebuild()
          }
        }
      },
      {
        label: '关闭桌面挂件',
        enabled: petAlive,
        click: () => setPet(false)
      },
      { type: 'separator' },
      {
        label: '挂件窗口模式',
        enabled: petAlive,
        submenu: [
          {
            label: '全屏覆盖层（可在整个桌面自由摆放）',
            type: 'radio',
            checked: s.live2d.petWindowMode !== 'window',
            click: () => switchMode('overlay')
          },
          {
            label: '独立小窗（只占模型大小）',
            type: 'radio',
            checked: s.live2d.petWindowMode === 'window',
            click: () => switchMode('window')
          }
        ]
      },
      {
        label: '挂件层级',
        enabled: petAlive,
        submenu: [
          {
            label: '始终置顶（不被任何窗口遮挡）',
            type: 'radio',
            checked: s.live2d.petLayer !== 'desktop',
            click: () => switchLayer('top')
          },
          {
            label: '贴在桌面（会被其它窗口遮挡）',
            type: 'radio',
            checked: s.live2d.petLayer === 'desktop',
            click: () => switchLayer('desktop')
          }
        ]
      },
      {
        label: '挂件锁定位置',
        type: 'checkbox',
        checked: s.live2d.petLocked,
        enabled: petAlive,
        click: () => patchLive2D({ petLocked: !s.live2d.petLocked })
      },
      {
        label: '挂件完全鼠标穿透',
        type: 'checkbox',
        checked: s.live2d.petClickThrough,
        enabled: petAlive,
        click: () => patchLive2D({ petClickThrough: !s.live2d.petClickThrough })
      },
      { type: 'separator' },
      {
        label: getInputWindow() ? '显隐悬浮输入框' : '开启悬浮输入框',
        click: () => {
          if (getInputWindow()) {
            toggleInputWindow()
            rebuild()
          } else setInput(true)
        }
      },
      {
        label: '关闭悬浮输入框',
        enabled: !!getInputWindow(),
        click: () => setInput(false)
      },
      { type: 'separator' },
      { label: '快捷键：Alt+Shift+L 显隐挂件', enabled: false },
      { label: '快捷键：Alt+Shift+Q 关闭挂件', enabled: false },
      { label: '快捷键：Alt+Shift+Y 显隐主窗口', enabled: false },
      { label: '快捷键：' + s.input.shortcut + ' 显隐输入框', enabled: false },
      { type: 'separator' },
      { label: '退出 YumeChat', click: () => app.quit() }
    ])
  )
  tray.setToolTip(petAlive ? 'YumeChat · 桌面挂件运行中' : 'YumeChat')
}

export function createTray(): void {
  if (tray) return
  const iconPath = appIcon(32) || appIcon(64)
  const img = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty()
  tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : img)
  tray.on('click', () => createMainWindow())
  tray.on('double-click', () => createMainWindow())
  rebuild()
}

export function refreshTray(): void {
  rebuild()
}

export function destroyTray(): void {
  tray?.destroy()
  tray = null
}

export function trayTogglePet(on: boolean): void {
  setPet(on)
}

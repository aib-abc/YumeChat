import { app, dialog, webContents, screen, ipcMain } from 'electron'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { zipSync } from 'fflate'
import { dirname, join, resolve } from 'node:path'
import { runtimeDir } from './util'
import { createMainWindow, broadcast, getChromeWindow } from './windows'
import { stopScenes } from './ipc/scenes'
import { getSettings, saveSession, saveSettings, flushStore } from './store'
import type { ChatMessage, Live2DModelMeta } from '../shared/types'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
async function until(check: () => Promise<boolean> | boolean, label: string, timeout = 20000): Promise<void> {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (await check()) return; await sleep(100) }
  throw new Error('Timeout: ' + label)
}

/** Real Electron smoke checks; --selftest-desktop selects a fresh temporary data directory before boot. */
export async function runDesktopSelftest(): Promise<number> {
  const offlineModels = process.argv.includes('--offline-models')
  const out = join(app.isPackaged ? dirname(process.execPath) : app.getAppPath(), '.selftest', 'desktop', offlineModels ? 'offline-models' : '')
  await mkdir(out, { recursive: true })
  const lines: string[] = ['Isolated data: ' + app.getPath('userData')]
  let fail = 0
  app.on('web-contents-created', (_event, contents) => {
    contents.on('console-message', (_e, level, message) => {
      if (level >= 2 || message.startsWith('[hb]')) { const line = `CONSOLE ${contents.id}: ${message}`; lines.push(line); console.log(line) }
    })
  })
  function check(name: string, passed: boolean, detail?: unknown): void {
    const line = (passed ? 'PASS ' : 'FAIL ') + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail))
    lines.push(line); console.log(line); if (!passed) fail++
  }
  const s = getSettings()
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#527858"/><stop offset="1" stop-color="#e2c999"/></linearGradient></defs><rect width="1200" height="900" fill="url(#g)"/><circle cx="900" cy="150" r="100" fill="#f5e7a5"/><path d="M0 900L0 650L400 300L800 800L1200 500L1200 900Z" fill="#244f3b" opacity=".6"/></svg>'
  saveSettings({ tts: { ...s.tts, enabled: false }, live2d: { ...s.live2d, showInApp: false }, companion: { ...s.companion, idleChatEnabled: false, hourlyChime: false, greetOnLaunch: false }, ui: { ...s.ui, edgeChrome: true, layoutGap: 0, theme: 'mint', chatBg: { ...s.ui.chatBg, url: 'data:image/svg+xml,' + encodeURIComponent(svg), dim: 0, opacity: 1 } }, activeSessionId: 'desktop-check' })
  const messages: ChatMessage[] = Array.from({ length: 320 }, (_, i) => ({ id: 'check-' + i, role: i % 2 ? 'assistant' : 'user', content: i % 2 ? '林间的风吹过叶梢，背景图片应该完整显示。第 ' + i + ' 条。' : '查看聊天背景与长会话。第 ' + i + ' 条。', createdAt: Date.now() - (320 - i) * 1000, ...(i % 2 ? { voice: [{ url: 'yuki://asset/check-missing-' + i + '.wav', duration: 0, text: '历史语音' }] } : {}) }))
  saveSession({ id: 'desktop-check', characterId: s.activeCharacterId, title: '背景与长会话验证', createdAt: Date.now(), updatedAt: Date.now(), messages })
  const gallery = process.argv.includes('--gallery')
  if (gallery) {
    saveSettings({ ui: { ...s.ui, layoutGap: 12, edgeChrome: false, theme: 'greenhouse' }, live2d: { ...s.live2d, showInApp: true, bubbleEnabled: false } })
    saveSession({ id: 'desktop-check', characterId: s.activeCharacterId, title: '坂道来信 · 第一幕', createdAt: Date.now(), updatedAt: Date.now(), messages: [
      { id: 'g1', role: 'assistant', content: '窗台的薄荷又长出了两片新叶。\n你上次说的那封信，后来寄出去了吗？', createdAt: Date.now()-135000 },
      { id: 'g2', role: 'user', content: '还没有。想给故事留一个安静的开场。', createdAt: Date.now()-60000 },
      { id: 'g3', role: 'assistant', content: '那就从一阵风开始吧。\n\n镜头跟着信纸的一角，慢慢移向窗外。坡道尽头，一列电车正从树影里穿过去。', createdAt: Date.now()-15000 }
    ] })
  }
  if (offlineModels) {
    saveSettings({ ui: { ...getSettings().ui, layoutGap: 10, edgeChrome: false, theme: 'mint', motion: false },
      live2d: { ...getSettings().live2d, showInApp: s.live2d.showInApp, bubbleEnabled: false, extraModels: [] } })
  }
  const win = createMainWindow()
  let audioRequests = 0
  win.webContents.session.webRequest.onBeforeRequest((details, cb) => {
    if (/check-missing-.*\.wav/.test(details.url)) audioRequests++
    cb({ cancel: offlineModels && /^(https?|wss?):/i.test(details.url) })
  })
  const js = <T = any>(source: string): Promise<T> => win.webContents.executeJavaScript(source, true)
  const clickTab = async (label: string): Promise<void> => { await js(`Array.from(document.querySelectorAll('.tab-btn')).find(b=>b.querySelector('.lb')?.textContent.trim()===${JSON.stringify(label)})?.click()`); await sleep(300) }
  try {
    await until(() => js(`!!document.querySelector('.msg-scroll .msg-row')`), 'chat ready')
    if (offlineModels) {
      win.setContentSize(1350, 850)
      win.webContents.setAudioMuted(true)
      const core = await js('window.yuki.models.coreStatus()')
      if (!core.cubism2 || !core.cubism4 || !core.legacy || !core.purism) throw new Error('Both bundled engines are required')
      const root = runtimeDir()
      const modelRoot = join(app.getPath('userData'), 'models')
      if (!root || resolve(await js('window.yuki.models.rootDir()')) !== resolve(modelRoot)) throw new Error('Unexpected model directory')
      await until(() => js("!!document.querySelector('.stage-panel button[title^=\"展开动作\"]:not(:disabled)') && document.querySelector('.stage-panel').innerText.includes('Hiyori')"), 'offline first launch', 35000)
      check('offline engines and default model ready', !!core.purism && !!core.legacy)
      // Create a real nested ZIP from public fixtures in this isolated profile only.
      const files: Record<string, Uint8Array> = {}
      const collect = async (dir: string, prefix: string): Promise<void> => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const path = join(dir, entry.name)
          if (entry.isDirectory()) await collect(path, prefix + entry.name + '/')
          else if (entry.isFile()) files[prefix + entry.name] = await readFile(path)
        }
      }
      await collect(join(root, 'models', 'ATRI'), 'ATRI/')
      const archive = join(app.getPath('userData'), 'ATRI.zip')
      await writeFile(archive, zipSync(files, { level: 0 }))
      const fixtures = [
        { folder: '11', core: 'cubism2', label: 'v2', group: 'tap_body' },
        { folder: 'Hiyori', core: 'cubism4', label: 'v3', group: 'TapBody' },
        { folder: 'ATRI', core: 'cubism4', label: 'zip', group: 'mytalk' }
      ]
      for (const { folder, core: engine, label, group } of fixtures) {
        const prefix = 'Live2D ' + label
        const fixture = label === 'zip' ? archive : label === 'v3'
          ? join(root, 'models', folder, 'Hiyori.model3.json') : join(root, 'models', folder)
        const imported = await js<Live2DModelMeta & { error?: string }>('window.yuki.models.importPath(' + JSON.stringify(fixture) + ')')
        if (!imported?.id || imported.error || imported.bundled || imported.core !== engine ||
          resolve(imported.dir) !== resolve(modelRoot, imported.id)) throw new Error(prefix + ' import failed: ' + (imported?.error || 'invalid metadata'))
        const listed = await js<Live2DModelMeta[]>('window.yuki.models.list()')
        const copy = listed.find(m => m.id === imported.id)
        check(prefix + ' imported through model IPC', !!copy && !copy.bundled && copy.coreAvailable !== false && copy.motions.includes(group),
          { id: imported.id, entry: imported.entry, motions: imported.motions })
        await clickTab('模型')
        await until(() => js("!!document.querySelector('.model-card')"), prefix + ' model library')
        await js("Array.from(document.querySelectorAll('.center-col .panel-head button')).find(b=>b.textContent.trim()==='刷新')?.click()")
        const card = "Array.from(document.querySelectorAll('.model-card')).find(c=>!c.querySelector('.badge-core').textContent.includes('内置')&&c.querySelector('.mc-name').textContent===" + JSON.stringify(imported.name) + ")"
        await until(() => js('!!' + card), prefix + ' imported card')
        await js(card + '.click()')
        await until(() => js('window.yuki.store.getCharacters().then(list=>list.some(c=>c.stage?.modelId===' + JSON.stringify(imported.id) + '))'), prefix + ' character binding')
        broadcast('store:settingsChanged', saveSettings({ live2d: { ...getSettings().live2d, showInApp: true } }))
        await clickTab('对话')
        await until(() => js(`!!document.querySelector('.stage-panel button[title^="展开动作"]:not(:disabled)') &&
          document.querySelector('.stage-panel').innerText.includes(${JSON.stringify(imported.name)}) && !document.querySelector('.stage-empty')`), prefix + ' stage', 35000)
        await js(`document.querySelector('.stage-panel button[title^="展开动作"]').click()`)
        const action = "Array.from(document.querySelectorAll('.motion-drawer .md-row:first-child button')).find(b=>b.textContent.trim()===" + JSON.stringify(group) + ")"
        await until(() => js('!!' + action), prefix + ' action ' + group)
        await sleep(500)
        // Compare the real composited stage with and without its transparent canvas. This also
        // works with Pixi's preserveDrawingBuffer=false, where late readPixels can be blank.
        const region = await js(`(() => {
          const c=document.querySelector('.stage-host > canvas'), r=c.getBoundingClientRect()
          c.style.visibility='hidden'
          return {x: Math.ceil(r.x), y: Math.ceil(r.y), width: Math.floor(r.width)-1, height: Math.floor(r.height)-1}
        })()`)
        const snapshot = async (): Promise<Buffer> => {
          await win.webContents.capturePage(region)
          await sleep(145)
          return (await win.webContents.capturePage(region)).resize({ width: 240 }).toBitmap()
        }
        const background = await snapshot()
        await js("document.querySelector('.stage-host > canvas').style.visibility=''")
        await sleep(280)
        const still = await snapshot()
        const changed = (a: Buffer, b: Buffer): number => {
          if (!a.length || a.length !== b.length) return 0
          let count = 0
          for (let i = 0; i < a.length; i += 4) {
            if (Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]) > 45) count++
          }
          return count / (a.length / 4)
        }
        const coverage = changed(background, still)
        check(prefix + ' non-empty model pixels', coverage > 0.01, { coverage })
        await js(action + '.click()')
        let movement = 0
        for (let i = 0; i < 6; i++) {
          movement = Math.max(movement, changed(still, await snapshot()))
          if (movement > 0.004) break
        }
        check(prefix + ' action changes rendered pixels', movement > 0.0005 && !await js("!!document.querySelector('.stage-empty')"), { group, movement })
        await writeFile(join(out, 'model-' + label + '.png'), (await win.webContents.capturePage()).toPNG())
      }
      check('no offline stage errors', !lines.some(line => /Uncaught |\[live2d\] load failed|WebGL: INVALID/i.test(line)))
      return fail ? 1 : 0
    }
    if (gallery) {
      win.setContentSize(1460, 980)
      const capture = async (name: string): Promise<void> => {
        await sleep(850)
        const frame = (await win.webContents.capturePage()).resize({ width: 1460, quality: 'best' })
        check('gallery ' + name, !frame.isEmpty() && await js("document.documentElement.scrollWidth <= innerWidth + 1 && !document.querySelector('.stage-empty[role=alert]')"))
        await writeFile(join(out, name + '.png'), frame.toPNG())
      }
      const themes = ['greenhouse', 'aqua', 'letter', 'yuru', 'cyber'] as const
      const theme = (value: typeof themes[number]): void => {
        broadcast('store:settingsChanged', saveSettings({ ui: { ...getSettings().ui, theme: value } }))
      }
      const core = await js('window.yuki.models.coreStatus()')
      if (core.cubism4) await until(() => js("!!document.querySelector('.stage-panel')?.innerText.includes('Hiyori') && !document.querySelector('.stage-panel')?.innerText.includes('正在加载')"), 'first Live2D frame', 30000)
      if (!core.cubism2 && !core.cubism4) {
        await until(() => js("!!document.querySelector('.stage-empty button')?.textContent.includes('检查模型与引擎')"), 'setup prompt')
        check('no Core loads before installation', !lines.some(line => line.includes('[live2d] load failed')))
      }
      check('gallery bundled models', (await js('window.yuki.models.list()')).length >= 3)
      for(const value of themes) { theme(value); await capture('chat-' + value) }
      await clickTab('分镜')
      await until(() => js("!!document.querySelector('.sb-sample')"), 'sample')
      await js("document.querySelector('.sb-sample').click()")
      await until(() => js("!!document.querySelector('.sb-shot')"), 'storyboard')
      for(const value of themes) { theme(value); await capture('story-' + value) }
      await clickTab('教学')
      await until(() => js("!!document.querySelector('.lesson-main')"), 'lessons')
      for(const value of themes) { theme(value); await capture('lesson-' + value) }
      theme('aqua')
      await clickTab('模型')
      await capture('models')
      return fail ? 1 : 0
    }
    await sleep(800)
    const layout = await js(`(() => { const p=document.querySelector('.main-area'),c=document.querySelector('.msg-scroll'); return {padding:getComputedStyle(p).padding,gap:getComputedStyle(p).gap,top:p.getBoundingClientRect().top,bg:getComputedStyle(c).backgroundColor,image:document.querySelector('.center-col .custom-bg')?.style.backgroundImage,rows:c.querySelectorAll('.msg-row').length,header:getComputedStyle(document.querySelector('.titlebar')).opacity};})()`)
    check('zero-gap full-window layout', layout.padding === '0px' && layout.gap === '0px' && layout.top === 0, layout)
    check('chat background is visible through message surface', layout.bg === 'rgba(0, 0, 0, 0)' && !!layout.image)
    check('long history is paginated', layout.rows > 0 && layout.rows <= 100, layout.rows)
    check('old voice clips are not fetched on mount', audioRequests === 0, audioRequests)
    check('top bar is hidden away from edge', layout.header === '0')
    win.show(); win.focus()
    await until(() => win.isVisible(), 'visible test window')
    const area = screen.getDisplayMatching(win.getBounds()).workArea
    win.setBounds({ x: area.x + 20, y: area.y + 80, width: Math.min(area.width - 40, 1360), height: Math.max(660, Math.min(760, area.height - 100)) })
    const beforeChrome = win.getBounds()
    await until(() => !!getChromeWindow(), 'prewarmed navigation')
    await until(() => getChromeWindow()!.webContents.executeJavaScript("!!document.querySelector('.tab-btn')"), 'navigation rendered')
    const showChrome = async (): Promise<void> => {
      await sleep(120)
      win.webContents.sendInputEvent({ type: 'mouseMove', x: 500, y: 100 })
      await sleep(40)
      win.webContents.sendInputEvent({ type: 'mouseMove', x: 500, y: 10 })
      await until(() => js("document.querySelector('.edge-titlebar').dataset.placement !== 'hidden'"), 'header reveal')
      // Keep later geometry assertions independent of the user's physical mouse position.
      await js('window.yuki.win.edgeChrome(true, true)')
    }
    const hideChrome = async (): Promise<void> => {
      await js('window.yuki.win.edgeChrome(false)')
      await until(() => js("document.querySelector('.edge-titlebar').dataset.placement === 'hidden'"), 'header hide')
    }
    // Wait for the deliberate initial resize to reach the renderer even on a busy machine.
    const viewport = win.getContentBounds()
    await until(() => js(`innerWidth === ${viewport.width} && innerHeight === ${viewport.height}`), 'initial viewport size')
    await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
    await js('window.__chromeResizes=0; addEventListener("resize",()=>window.__chromeResizes++)')
    await showChrome()
    await until(() => !!getChromeWindow()?.isVisible() && js("document.querySelector('.edge-titlebar').dataset.placement === 'floating'"), 'floating navigation ready', 3000)
    const headerBounds = getChromeWindow()!.getBounds()
    check('top-edge hover opens above unchanged chat window', JSON.stringify(win.getBounds()) === JSON.stringify(beforeChrome) && headerBounds.y + headerBounds.height === beforeChrome.y && await js("document.querySelector('.main-area').getBoundingClientRect().top === 0"), { beforeChrome, headerBounds })
    check('detached navigation uses original theme', await getChromeWindow()!.webContents.executeJavaScript("document.documentElement.dataset.theme === 'mint' && document.querySelectorAll('.tab-btn').length === 8"))
    const navigation = getChromeWindow()!
    let headerDragResizes = 0
    const recordResize = (): void => { headerDragResizes++ }
    win.on('resize', recordResize)
    for (let i = 1; i <= 30; i++) {
      navigation.emit('will-move', { preventDefault() {} }, { ...headerBounds, x: headerBounds.x + i, y: headerBounds.y + i })
      await sleep(18)
    }
    win.removeListener('resize', recordResize)
    check('navigation dragging preserves native main-window size', headerDragResizes === 0 && win.getBounds().width === beforeChrome.width && win.getBounds().height === beforeChrome.height, { nativeResizes: headerDragResizes, bounds: win.getBounds() })
    win.setBounds(beforeChrome)
    await sleep(150)
    await writeFile(join(out, 'navigation-expanded.png'), (await getChromeWindow()!.webContents.capturePage()).toPNG())
    await hideChrome()
    for (let i = 0; i < 8; i++) { await js('window.yuki.win.edgeChrome(true,true)'); await js('window.yuki.win.edgeChrome(false)') }
    check('repeated navigation reveal causes no content resize', await js('window.__chromeResizes === 0') && JSON.stringify(win.getBounds()) === JSON.stringify(beforeChrome), { resizes: await js('window.__chromeResizes'), bounds: win.getBounds() })
    const cursorPoint = screen.getCursorScreenPoint
    let cursor = { x: beforeChrome.x + 500, y: beforeChrome.y + 10 }
    try {
      screen.getCursorScreenPoint = () => cursor
      await js("document.querySelector('.edge-reveal').dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}))")
      await sleep(650)
      check('mouse navigation remains open over the shared edge', !!getChromeWindow()?.isVisible())
      cursor = { x: beforeChrome.x + 500, y: beforeChrome.y + 250 }
      await until(() => !getChromeWindow()?.isVisible(), 'mouse navigation automatically closes')
      check('mouse click does not lock navigation open', true)
    } finally { screen.getCursorScreenPoint = cursorPoint }
    win.setBounds({ ...beforeChrome, y: area.y })
    await showChrome()
    check('top-aligned navigation reserves space without overlap', win.getBounds().y === area.y && await js("document.querySelector('.edge-titlebar').getBoundingClientRect().height===56 && document.querySelector('.edge-titlebar').getBoundingClientRect().bottom <= document.querySelector('.main-area').getBoundingClientRect().top"))
    await hideChrome()
    win.maximize()
    await until(() => win.isMaximized(), 'maximize')
    await showChrome()
    check('maximized navigation does not obscure content', await js("document.querySelector('.edge-titlebar').getBoundingClientRect().bottom <= document.querySelector('.main-area').getBoundingClientRect().top"))
    await hideChrome()
    win.unmaximize()
    await until(() => !win.isMaximized(), 'unmaximize')
    win.setBounds(beforeChrome)
    win.focus(); win.webContents.focus()
    await sleep(200)
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F10' })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F10' })
    await until(() => !!getChromeWindow()?.isVisible(), 'keyboard navigation')
    check('navigation supports keyboard reveal', true)
    getChromeWindow()!.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    getChromeWindow()!.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    await until(() => !getChromeWindow()?.isVisible(), 'keyboard close')
    const diagnostics = ['dsh:status','dsh:versions','teach:env','tts:cacheInfo','data:info','runtime:status']
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: any[]) => any> })._invokeHandlers
    const originals = new Map(diagnostics.map(key => [key, handlers.get(key)] as const))
    let diagnosticCalls = 0
    try {
      for (const [key, handler] of originals) handlers.set(key, (...args: any[]) => { diagnosticCalls++; return handler?.(...args) })
      await showChrome()
      const started = Date.now()
      await getChromeWindow()!.webContents.executeJavaScript("Array.from(document.querySelectorAll('.tab-btn')).find(b=>b.textContent.includes('设置')).click()")
      await until(() => js("!!document.querySelector('.settings-view') || !!document.querySelector('.settings-layout') || !!document.querySelector('.settings-nav') || Array.from(document.querySelectorAll('.card-item')).some(b=>b.textContent.includes('Live2D'))"), 'settings opened')
      await sleep(300)
      check('settings opens through detached navigation without unrelated diagnostics', diagnosticCalls === 0, { diagnosticCalls, elapsedMs: Date.now()-started })
      await js("Array.from(document.querySelectorAll('.card-item')).find(b=>b.textContent.includes('数据与备份')).click()")
      await until(() => diagnosticCalls > 0, 'selected settings diagnostics')
      check('selected data settings loads its diagnostics on demand', diagnosticCalls === 1, diagnosticCalls)
    } finally { for (const [key, handler] of originals) { if (handler) handlers.set(key, handler); else handlers.delete(key) } }
    await clickTab('对话')
    await hideChrome()
    const themeLines = await js(`(() => {const c=getComputedStyle(document.querySelector('.center-col')),h=getComputedStyle(document.querySelector('.chat-head'));return {theme:document.documentElement.dataset.theme,border:c.borderLeftWidth,color:c.borderLeftColor,line:h.borderBottomWidth,head:h.backgroundColor}})()`)
    check('original mint colors and chat ink lines remain', themeLines.theme === 'mint' && themeLines.border === '2px' && themeLines.line === '2px' && themeLines.color !== 'rgba(0, 0, 0, 0)', themeLines)
    await writeFile(join(out, 'chat-background.png'), (await win.webContents.capturePage()).toPNG())
    await js(`document.querySelector('.chat-history-more button')?.click()`)
    await sleep(200)
    check('earlier messages remain available', await js(`document.querySelectorAll('.msg-row').length`) > layout.rows)
    const current = getSettings()
    broadcast('store:settingsChanged', saveSettings({ ui: { ...current.ui, layoutGap: 18, edgeChrome: false } }))
    await sleep(250)
    check('custom spacing and persistent navigation', await js(`getComputedStyle(document.querySelector('.main-area')).padding==='18px' && !document.querySelector('.edge-chrome')`))
    check('edge and flush modes retain the same theme palette', await js(`getComputedStyle(document.querySelector('.center-col')).borderLeftColor === ${JSON.stringify(themeLines.color)} && getComputedStyle(document.querySelector('.chat-head')).backgroundColor === ${JSON.stringify(themeLines.head)}`))
    broadcast('store:settingsChanged', saveSettings({ ui: { ...current.ui, layoutGap: 0, edgeChrome: true } }))
    const sceneState = await js(`window.yuki.scenes.list()`)
    check('bundled harbor is available without original path', sceneState.items.some((v: any) => v.id === 'demo-sunshower-harbor'))
    check('slope letter is the default scene', sceneState.activeId === 'demo-slope-letter')
    await clickTab('HTML')
    await until(() => webContents.getAllWebContents().some(w => w.getType() === 'webview'), 'scene webview')
    const guest = webContents.getAllWebContents().find(w => w.getType() === 'webview')!
    await until(async () => !guest.isLoading() && await guest.executeJavaScript(`!!document.querySelector('canvas')`), 'harbor canvas', 30000)
    await until(() => guest.executeJavaScript(`window.__hbReady === true`), 'harbor first rendered frame', 90000)
    check('harbor renders its canvas scene', await guest.executeJavaScript(`window.__hbFrameStats?.n > 0`))
    const sceneIdentity = await guest.executeJavaScript('({origin:performance.timeOrigin,w:innerWidth,h:innerHeight})')
    for (let i=0;i<8;i++) { await js('window.yuki.win.edgeChrome(true,true)'); await js('window.yuki.win.edgeChrome(false)') }
    check('HTML navigation hover preserves guest and canvas viewport', JSON.stringify(await guest.executeJavaScript('({origin:performance.timeOrigin,w:innerWidth,h:innerHeight})')) === JSON.stringify(sceneIdentity))
    await js("window.__toolbarChanges=0; new MutationObserver(()=>window.__toolbarChanges++).observe(document.querySelector('.scene-topzone'),{attributes:true,attributeFilter:['class']}); document.querySelector('.scene-edge-hint').dispatchEvent(new PointerEvent('pointerover',{bubbles:true}))")
    await sleep(150)
    for(let i=0;i<6;i++) {
      await js("document.querySelector('.scene-topzone').dispatchEvent(new PointerEvent('pointerout',{bubbles:true,relatedTarget:document.body})); document.querySelector('.scene-edge-hint').dispatchEvent(new PointerEvent('pointerover',{bubbles:true,relatedTarget:document.body}))")
      await sleep(40)
    }
    check('HTML edge toolbar tolerates boundary jitter', await js("document.querySelector('.scene-topzone').classList.contains('is-open') && window.__toolbarChanges<=1"))
    await js("document.activeElement?.blur();document.querySelector('.scene-topzone').dispatchEvent(new PointerEvent('pointerout',{bubbles:true,relatedTarget:document.body}))")
    await sleep(550)
    check('hidden HTML toolbar leaves page clickable above its edge', await js("document.elementFromPoint(innerWidth/2,innerHeight-40)?.tagName === 'WEBVIEW' && document.elementFromPoint(innerWidth/2,innerHeight-4)?.classList.contains('scene-edge-hint')"))
    win.maximize()
    await until(() => win.isMaximized(), 'maximized HTML')
    let noOverlap = true
    for(let i=0;i<3;i++) {
      await js('window.yuki.win.edgeChrome(true,true)'); await sleep(100)
      noOverlap &&= await js("document.querySelector('.edge-titlebar').getBoundingClientRect().bottom <= document.querySelector('.main-area').getBoundingClientRect().top")
      await js('window.yuki.win.edgeChrome(false)'); await sleep(100)
    }
    check('maximized HTML navigation reserves space and preserves its document', noOverlap && await guest.executeJavaScript('performance.timeOrigin') === sceneIdentity.origin)
    win.unmaximize(); await until(() => !win.isMaximized(), 'restore HTML window')
    win.setBounds(beforeChrome)
    check('scene guest has no host bridge or Node', await guest.executeJavaScript(`typeof window.yuki==='undefined' && typeof require==='undefined' && typeof process==='undefined'`))
    await sleep(1200)
    check('GPU diagnostics', true, app.getGPUFeatureStatus())
    check('scene render diagnostics', true, await guest.executeJavaScript(`({ready:window.__hbReady,errors:window.__hbErrors,canvas:[...document.querySelectorAll('canvas')].map(c=>({w:c.width,h:c.height,display:getComputedStyle(c).display})),text:document.body.innerText.slice(0,300)})`))
    await writeFile(join(out, 'scene-guest.png'), (await guest.capturePage()).toPNG())
    await writeFile(join(out, 'scene-harbor.png'), (await win.webContents.capturePage()).toPNG())
    await js(`document.querySelector('[aria-label="全屏浏览"]')?.click()`)
    await until(() => js(`!!document.fullscreenElement`), 'scene fullscreen')
    check('scene supports fullscreen', await js(`document.fullscreenElement?.classList.contains('scene-library')`))
    await js(`document.exitFullscreen()`)
    await until(() => js(`!document.fullscreenElement`), 'exit fullscreen')
    check('HTML view suspends covered host decorations', await js(`!document.querySelector('.bg-root')`))
    check('HTML offers automatic and lightweight render quality', await js(`document.querySelector('[aria-label="HTML 画质"]')?.value === 'auto' && !!document.querySelector('[aria-label="HTML 画质"] option[value="low"]')`))
    await guest.executeJavaScript(`window.__pauseTicks=0;window.__pauseTimer=setInterval(()=>window.__pauseTicks++,50);window.__documentStamp=performance.timeOrigin`)
    await js(`document.querySelector('[aria-label="暂停页面"]')?.click()`)
    await until(() => guest.debugger.isAttached(), 'paused guest frozen')
    const ticks = async (): Promise<number> => (await guest.debugger.sendCommand('Runtime.evaluate', { expression: 'window.__pauseTicks', returnByValue: true })).result.value
    await sleep(200)
    const pausedTicks = await ticks()
    await sleep(550)
    check('pausing freezes HTML without discarding the document', !guest.isDestroyed() && await ticks() === pausedTicks, pausedTicks)
    await js(`document.querySelector('[aria-label="继续浏览"]')?.click()`)
    await until(() => !guest.debugger.isAttached(), 'guest resumed')
    await sleep(300)
    check('resuming reuses compiled scene and continues animation', await guest.executeJavaScript(`window.__pauseTicks > ${pausedTicks} && window.__documentStamp === performance.timeOrigin`))
    win.hide()
    await until(() => guest.debugger.isAttached(), 'hidden host freezes HTML')
    await sleep(150)
    const hiddenTicks = await ticks()
    await sleep(350)
    check('hidden main window freezes HTML CPU work', await ticks() === hiddenTicks)
    win.show(); win.focus()
    await until(() => !guest.debugger.isAttached(), 'shown host resumes HTML')
    await guest.executeJavaScript(`clearInterval(window.__pauseTimer)`)
    const renamed = await js(`window.yuki.scenes.rename('demo-sunshower-harbor','太阳雨 · 已保存')`)
    check('scene title persists', renamed.items.find((item: any) => item.id === 'demo-sunshower-harbor')?.title === '太阳雨 · 已保存')
    const fixture = join(app.getPath('userData'), 'scene-fixture')
    await mkdir(join(fixture, 'assets'), { recursive: true })
    await writeFile(join(fixture, 'index.html'), '<!doctype html><title>导入回归</title><img src="assets/tile.svg">')
    await writeFile(join(fixture, 'assets', 'tile.svg'), svg)
    const originalSceneDialog = dialog.showOpenDialog
    try {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [join(fixture, 'index.html')] })) as typeof dialog.showOpenDialog
      const imported = await js(`window.yuki.scenes.importFiles()`)
      const item = imported.items.find((v: any) => v.id === imported.activeId)
      const response = await fetch(new URL('assets/tile.svg', item.url))
      check('HTML import preserves relative resources', response.ok && (await response.text()) === svg)
      const exportedDir = join(app.getPath('userData'), 'exports')
      await mkdir(exportedDir)
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [exportedDir] })) as typeof dialog.showOpenDialog
      check('local page bundle exports', await js(`window.yuki.scenes.exportFile(${JSON.stringify(item.id)})`))
      await js(`window.yuki.scenes.remove(${JSON.stringify(item.id)})`)
      check('removing a copy preserves original HTML', (await readFile(join(fixture, 'index.html'), 'utf8')).includes('导入回归'))
    } finally { dialog.showOpenDialog = originalSceneDialog }
    const bookmark = await js(`window.yuki.scenes.addUrl('https://example.com/','网页收藏测试')`)
    check('website bookmarks save independently', bookmark.items.some((v: any) => v.kind === 'url' && v.title === '网页收藏测试'))
    await js(`window.yuki.scenes.remove(${JSON.stringify(bookmark.activeId)})`)
    await clickTab('对话')
    check('leaving HTML releases the guest renderer', guest.isDestroyed())
  } catch (error) {
    check('desktop smoke run', false, String((error as Error).stack || error))
  } finally {
    win.webContents.session.webRequest.onBeforeRequest(null)
    stopScenes(); flushStore()
    await writeFile(join(out, 'results.txt'), lines.join('\n') + '\n', 'utf8')
  }
  return fail ? 1 : 0
}

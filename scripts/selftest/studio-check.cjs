// After npm run build, run node scripts/selftest/studio-check.cjs [--chat-only] [--themes] [--pages].
// This entry point never imports the desktop main process, loads a real store or starts a model.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')
const { runInNewContext } = require('node:vm')
const root = path.resolve(__dirname, '../..')
const flags = new Set(process.argv.slice(2))
const results = path.join(root, '.studio-test')
const dist = flags.has('--isolated-build') ? path.join(results, 'build') : path.join(root, 'out')

if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process')
  const temp = path.resolve(os.tmpdir())
  const profile = fs.mkdtempSync(path.join(temp, 'yuki-studio-'))
  const env = { ...process.env, YUKI_TEST_PROFILE: profile }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawnSync(require('electron'), [__filename, ...flags], {
    windowsHide: true, stdio: 'inherit', cwd: root, timeout: 120000, env
  })
  if (path.dirname(profile) === temp && path.basename(profile).startsWith('yuki-studio-')) {
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }) }
    catch { console.warn('Chromium is still using the temporary test profile.') }
  }
  if (child.error) throw child.error
  process.exit(child.status ?? 1)
}

const { app, ipcMain, BrowserWindow } = require('electron')
const profile = process.env.YUKI_TEST_PROFILE || fs.mkdtempSync(path.join(os.tmpdir(), 'yuki-studio-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.commandLine.appendSwitch('force-device-scale-factor', '1')
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-background-timer-throttling')
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
let win
const errors = []

function fixtures() {
  const js = buildSync({
    stdin: {
      contents: ['defaults', 'storySample', 'storyboardFormat'].map(name => 'export * from "./src/shared/' + name + '"').join('\n'),
      resolveDir: root, loader: 'ts'
    },
    write: false, bundle: true, platform: 'node', format: 'cjs'
  }).outputFiles[0].text
  const mod = { exports: {} }
  runInNewContext(js, { module: mod, exports: mod.exports })
  return mod.exports
}

function installMocks() {
  const { DEFAULT_SETTINGS: settings, DEFAULT_CHARACTER: character, storySample, summarizeStory,
    storyboardHtml, storyboardMarkdown } = fixtures()
  settings.ui.edgeChrome = false
  settings.ui.theme = 'neon'
  settings.tts.enabled = false
  settings.companion.greetOnLaunch = settings.companion.idleChatEnabled = settings.companion.hourlyChime = false
  settings.llm.apiKey = ''
  settings.stt.apiKey = ''
  settings.activeSessionId = 'welcome'
  const now = Date.now()
  const session = (id, title, messages) => ({
    id, title, characterId: character.id, createdAt: now, updatedAt: now,
    messages: messages.map(([role, content], i) => ({
      id: id + '-' + i, role, content, createdAt: now - (messages.length - i) * 1000
    }))
  })
  const history = Array.from({ length: 220 }, (_, i) => i % 2 ?
    ['assistant', '把光留在水面上，镜头慢慢移向岸边。'] : ['user', '第 ' + (i / 2 + 1) + ' 版还有什么可以调整？'])
  const sessions = [
    session('welcome', '小雪 的对话', [['assistant', character.greeting]]),
    session('history', '分镜时长与节奏', [...history,
      ['user', '我想做一条 20 秒的短片，留几秒给最后的灯塔比较好？'],
      ['assistant', '最后可以留 4 秒，让船笛响过之后，画面再暗下来。\n\n前面的 16 秒从灯塔切到信箱、折纸和放飞，观众会记住主人公松手前那一点迟疑。' +
        '把前三个镜头放在一起试剪，注意纸张摩擦声和远处海浪之间的呼吸。\n\n```js\nconst cuts = [4, 2, 3, 4, 3, 4]\nconst seconds = cuts.reduce((total, cut) => total + cut, 0)\n```\n\n这六个镜头刚好是 **20 秒**。']
    ])
  ]
  const stories = []
  const exports = new Map()
  const create = (seed = {}) => {
    const project = {
      ...settings.storyboard, id: 'sb-test-' + stories.length, title: '未命名分镜', script: '', style: '',
      notes: '', clipSeconds: 0, characters: [], shots: [], shotColumns: [], prompts: [], output: '',
      status: seed.output ? 'ready' : 'draft', createdAt: Date.now(), updatedAt: Date.now(), ...seed,
      revisions: seed.output ? [{ at: Date.now(), instruction: '示例分镜', output: seed.output }] : []
    }
    stories.unshift(project)
    return project
  }
  const handlers = {
    'store:getSettings': () => settings,
    'store:saveSettings': patch => Object.assign(settings, patch),
    'store:getCharacters': () => [character],
    'store:listSessions': () => sessions,
    'store:saveSession': s => s,
    'models:list': () => [],
    'models:rootDir': () => '',
    'win:isMaximized': () => false,
    'win:edgeChrome': visible => visible ? 'inline' : 'hidden',
    'skills:list': () => ({ root: '', dshDir: '', skills: [
      { id: 'anime-wenxi', name: '文戏分镜', title: '文戏分镜', description: '镜头、表演与对白', enabled: true, bundled: true, kind: 'storyboard' }
    ] }),
    'sb:models': () => ['seedance-2.0', 'seedance-2.5', 'wan-3.0', 'generic'].map((id, i) =>
      ({ id, label: ['Seedance 2.0', 'Seedance 2.5', '万相 Wan 3.0', '通用'][i], hint: '' })),
    'sb:summaries': () => stories.map(summarizeStory),
    'sb:list': () => stories,
    'sb:sample': () => create(storySample()),
    'sb:new': create,
    'sb:get': id => stories.find(p => p.id === id) || null,
    'sb:save': next => Object.assign(stories.find(p => p.id === next.id), next, { updatedAt: Date.now() }),
    'sb:export': ({ id, kind }) => {
      const project = stories.find(p => p.id === id)
      assert.ok(project, 'Unknown storyboard')
      const format = { board: storyboardMarkdown, html: storyboardHtml }[kind]
      assert.equal(typeof format, 'function', 'Unsupported storyboard export')
      exports.set(kind, format(project))
      // No file picker, clipboard or outside file access in an isolated UI run.
      return { ok: false, canceled: true }
    },
    'scenes:list': () => ({ activeId: null, items: [] }),
    'teach:lessons': () => [],
    'models:coreStatus': () => ({ cubism2: true, cubism4: true, legacy: true, purism: true }),
    'teach:list': () => [],
    'teach:env': () => ({ ok: true, python: true, manim: true, latex: true }),
    'runtime:status': () => ({ mirror: '' }),
    'tts:edgeVoices': () => ({ voices: [] })
  }
  for (const [name, handle] of Object.entries(handlers)) ipcMain.handle(name, (_event, ...args) => handle(...args))
  return { settings, stories, exports }
}

const js = (fn, ...args) => win.webContents.executeJavaScript(
  '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')', true
)
async function until(label, check, timeout = 8000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (errors.length) throw new Error(errors.join('\n'))
    if (await check()) return
    await delay(70)
  }
  throw new Error('Timed out waiting for ' + label)
}
const visible = selector => until(selector, () => js(s =>
  Array.from(document.querySelectorAll(s)).some(el => el.getBoundingClientRect().width > 0), selector))
async function click(selector) {
  await visible(selector)
  const clicked = await js(s => {
    const el = Array.from(document.querySelectorAll(s)).find(item => item.getBoundingClientRect().width > 0)
    if (!el || el.disabled) return false
    el.click()
    return true
  }, selector)
  assert.ok(clicked, 'Button unavailable ' + selector)
}
async function enter(selector, value) {
  await visible(selector)
  await js((sel, text) => {
    const field = document.querySelector(sel)
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, text)
    field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  }, selector, value)
}
async function resize(width, height) {
  win.setContentSize(width, height)
  await until(width + ' × ' + height, () => js((w, h) => innerWidth === w && innerHeight === h, width, height))
}
async function capture(name) {
  await win.webContents.capturePage()
  // Hidden Electron windows may defer compositor frames. Finish finite UI transitions
  // before sampling a still, leaving decorative looping animations alone.
  await delay(360)
  await js(() => {
    for (const effect of document.getAnimations()) {
      if (Number.isFinite(effect.effect?.getComputedTiming().endTime)) effect.finish()
    }
  })
  await win.webContents.capturePage()
  await delay(110)
  const layout = await js(() => ({
    w: innerWidth, h: innerHeight,
    overflow: document.documentElement.scrollWidth - innerWidth,
    content: document.querySelector('.main-area')?.innerText.trim().length || 0
  }))
  const image = await win.webContents.capturePage()
  assert.ok(!image.isEmpty(), name + ' capture failed')
  fs.writeFileSync(path.join(results, name + '.png'), image.toPNG())
  assert.ok(layout.content, name + ' has no visible content')
  assert.ok(layout.overflow <= 1, name + ' has horizontal overflow')
  assert.equal(errors.length, 0, errors.join('\n'))
  console.log('PASS', name, layout.w + 'x' + layout.h)
}
async function tab(label) {
  const found = await js(t => {
    const button = Array.from(document.querySelectorAll('.tab-btn')).find(b => b.querySelector('.lb')?.textContent.trim() === t)
    if (!button || button.disabled || !button.getBoundingClientRect().width) return false
    button.click()
    return true
  }, label)
  assert.ok(found, 'Missing navigation tab ' + label)
  await until(label, () => js(t => document.querySelector('.tab-btn.active .lb')?.textContent.trim() === t, label))
}

async function verifyWriting(sample) {
  await click('.sb-top [data-tab="script"]')
  await until('sample script', () => js(text => document.querySelector('.sb-script')?.value === text, sample.script))
  const modelSettings = '.sb-form > details:first-of-type'
  const toggle = modelSettings + ' > summary'
  await visible(toggle)
  if (await js(s => document.querySelector(s).open, modelSettings)) await click(toggle)
  await visible(modelSettings + ':not([open])')
  await capture('page-script-collapsed')
  await click(toggle)
  await visible(modelSettings + '[open] select')
  await capture('page-script-expanded')
  assert.ok(await js(() => Array.from(document.querySelectorAll('.sb-form details[open] select'))
    .every(el => el.clientHeight >= 32 && el.offsetWidth <= el.parentElement.clientWidth)), 'Clipped generation controls')
  const focus = '.sb-paper header button[aria-pressed]'
  await click(focus)
  await visible('.sb-main.focused .sb-script')
  await capture('page-script-focus')
  await click(focus)
  await visible(modelSettings + '[open] select')
  assert.equal(await js(() => document.querySelector('.sb-script').value), sample.script)
  await click('.sb-top [data-tab="board"]')
  await visible('.sb-board .sb-shot')
}

async function verifyLayout(sample, exports, pickTheme) {
  const count = sample.shots.length
  const mode = async id => {
    await click('[data-mode="' + id + '"]')
    await until('layout ' + id, () => js((name, total) =>
      document.querySelector('[data-mode="' + name + '"]')?.getAttribute('aria-pressed') === 'true' &&
      document.querySelectorAll('.layout-' + name + ' .sb-shot').length === total, id, count))
  }
  await mode('timeline')
  await capture('11-timeline')
  await mode('table')
  assert.equal(await js(() => document.querySelectorAll('.sb-board tbody tr').length), count)
  await capture('12-table')
  await mode('cards')
  await click('.layout-trigger')
  await visible('.layout-menu')
  if (flags.has('--pages')) await capture('page-layout-menu')
  await enter('.layout-menu select:has(option[value="4"])', '2')
  await enter('.layout-menu select:not(:has(option[value="4"]))', '1')
  await enter('.layout-menu input[type=range][min="12"]', '17')
  await enter('.layout-menu input[type=range][min="6"]', '19')
  const dialogue = sample.shots.find(s => s.cells['台词'] && s.cells['台词'] !== '—').cells['台词']
  assert.ok(await js(s => document.querySelector('.sb-board').textContent.includes(s), dialogue))
  await js(() => Array.from(document.querySelectorAll('.layout-menu label'))
    .find(el => el.textContent.trim() === '对白')?.querySelector('input')?.click())
  const customized = () => js(line => {
    const root = document.querySelector('.shot-layout')
    if (!root) return false
    const style = getComputedStyle(root)
    return style.getPropertyValue('--shot-font').trim() === '17px' &&
      style.getPropertyValue('--shot-gap').trim() === '19px' &&
      style.getPropertyValue('--shot-cols').includes('repeat(2,') &&
      style.getPropertyValue('--shot-face').includes('SimSun') &&
      !root.querySelector('.sb-board').textContent.includes(line)
  }, dialogue)
  await until('edited card layout', customized)
  await capture('13-custom-layout')
  await click('.layout-trigger')
  await pickTheme('cyber')
  assert.ok(await customized(), 'Hot theme change reset the shot layout')
  if (flags.has('--pages')) await capture('page-layout-night')
  await pickTheme('neon')
  if (flags.has('--pages')) await verifyWriting(sample)
  assert.ok(await customized(), 'Returning to the board reset the shot layout')
  await tab('对话')
  await visible('.composer textarea')
  await tab('分镜')
  await visible('.sb-board .sb-shot')
  await until('saved card layout after remount', customized)
  for (const kind of ['board', 'html']) {
    await enter('.sb-export select', kind)
    await until('export ' + kind, () => exports.has(kind))
    const content = exports.get(kind)
    assert.ok(content.includes(sample.title) && content.includes(dialogue), 'Export omitted source fields')
    assert.ok(content.includes('00:20'), 'Export missing duration')
    if (kind === 'html') {
      assert.match(content, /@page\s*\{\s*size:\s*A4/i)
      assert.match(content, /@media print/)
      assert.equal((content.match(/<article>/g) || []).length, count)
      assert.doesNotMatch(content, /<script\b/i)
    } else assert.equal((content.match(/^### 镜号 /gm) || []).length, count)
  }
  await click('.layout-trigger')
  await click('.layout-menu header button')
  await until('default layout restored', () => js(s => {
    const style = getComputedStyle(document.querySelector('.shot-layout'))
    return document.querySelector('.sb-board').textContent.includes(s) &&
      style.getPropertyValue('--shot-font').trim() === '14px' &&
      style.getPropertyValue('--shot-gap').trim() === '14px' &&
      style.getPropertyValue('--shot-cols').includes('auto-fit') &&
      document.querySelector('.layout-menu select:not(:has(option[value="4"]))')?.value === '0'
  }, dialogue))
  await click('.layout-trigger')
  console.log('PASS saved layout, restored defaults and complete Markdown and A4 HTML exports')
}

async function verifyLibrary(stories, text) {
  const [draft, sample] = stories
  const library = '.sb-library[open]'
  const otherProject = library + ' .sb-projects > div:not(.active) > button:first-child'
  await click('.sb-folder')
  await visible(otherProject)
  assert.equal(await js(() => document.querySelectorAll('.sb-library .sb-projects > div').length), 2)
  if (flags.has('--pages')) await capture('page-library')
  const search = library + ' input[type=text]'
  await enter(search, sample.title)
  await until('library search', () => js(title => {
    const matches = document.querySelectorAll('.sb-projects > div strong')
    return matches.length === 1 && matches[0].textContent === title
  }, sample.title))
  await click(otherProject)
  await visible('.sb-board .sb-shot')
  assert.equal(await js(() => document.querySelector('.sb-title').value), sample.title)
  await click('.sb-folder')
  await visible(otherProject)
  await click(otherProject)
  await until('draft reopened from library', () => js((title, script) =>
    !document.querySelector('.sb-library[open]') &&
    document.querySelector('.sb-title')?.value === title &&
    document.querySelector('.sb-script')?.value === script, draft.title, text))
}

async function check() {
  fs.mkdirSync(results, { recursive: true })
  const preload = path.join(dist, 'preload/index.js')
  const page = path.join(dist, 'renderer/index.html')
  assert.ok(fs.existsSync(preload) && fs.existsSync(page), 'Run npm run build before the studio check.')
  const { settings, stories, exports } = installMocks()
  win = new BrowserWindow({
    show: false, frame: false, useContentSize: true, width: 1360, height: 820,
    webPreferences: {
      preload, sandbox: true, contextIsolation: true, nodeIntegration: false,
      partition: 'studio-check', backgroundThrottling: false
    }
  })
  const wc = win.webContents
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.session.setPermissionRequestHandler((_wc, _permission, cb) => cb(false))
  wc.session.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !/^(file|data|blob|about):/.test(url) }))
  wc.on('console-message', (_e, level, message) => {
    if (level >= 3 && /Uncaught|No handler registered|Error invoking remote|TypeError|ReferenceError/i.test(message)) errors.push(message.slice(0, 200))
  })
  wc.on('preload-error', () => errors.push('Preload failed'))
  await win.loadFile(page)
  // Capture an up-to-date compositor frame even when running without a visible desktop.
  await wc.executeJavaScript("Object.defineProperty(document,'hidden',{get:()=>false}); document.dispatchEvent(new Event('visibilitychange'))")
  await visible('.msg-scroll .msg-row')
  await visible('.composer textarea')
  assert.equal(await js(() => document.documentElement.dataset.theme), 'neon')
  assert.equal(await js(() => getComputedStyle(document.querySelector('.chat-head')).borderBottomWidth), '2px')
  await capture('01-home')
  for (const enabled of [false, true]) {
    settings.ui.frostedEdges = enabled
    wc.send('store:settingsChanged', settings)
    await until('frost switch ' + enabled, () => js(v =>
      document.documentElement.hasAttribute('data-frost') === v &&
      (getComputedStyle(document.querySelector('.titlebar')).backdropFilter !== 'none') === v, enabled))
    assert.equal(await js(() => getComputedStyle(document.querySelector('.msg-row .bubble')).backdropFilter), 'none')
  }
  await tab('设置')
  await visible('.center-col .card-item')
  await js(() => Array.from(document.querySelectorAll('.center-col .card-item'))
    .find(el => el.textContent.includes('外观主题'))?.click())
  const themeSelector = '.view-scroll select:has(option[value="neon"])'
  await visible(themeSelector)
  await capture('02-themes')
  await enter(themeSelector, 'cyber')
  await until('theme select', () => settings.ui.theme === 'cyber' && js(() => document.documentElement.dataset.theme === 'cyber'))
  await tab('对话')
  await visible('.composer textarea')
  const draft = '想把片尾留给海浪声。'
  await enter('.composer textarea', draft)
  const pickTheme = async theme => {
    settings.ui.theme = theme
    wc.send('store:settingsChanged', settings)
    await until('theme ' + theme, () => js(t => document.documentElement.dataset.theme === t, theme))
  }
  const pickChatTheme = async theme => {
    await pickTheme(theme)
    assert.equal(await js(() => document.querySelector('.composer textarea').value), draft, 'Hot theme change lost composer text')
  }
  await capture('03-night')
  if (flags.has('--themes')) {
    for (const theme of ['sakura', 'mint', 'violet', 'ember', 'yuru', 'greenhouse', 'aqua', 'letter']) {
      await pickChatTheme(theme)
      await capture('theme-' + theme)
    }
  }
  await pickChatTheme('neon')
  await enter('.composer textarea', '')
  await js(() => Array.from(document.querySelectorAll('.sidebar .card-item')).find(el => el.textContent.includes('分镜时长与节奏'))?.click())
  await visible('.msg-scroll pre code')
  const rows = await js(() => document.querySelectorAll('.msg-scroll .msg-row').length)
  assert.ok(rows > 0 && rows <= 100, 'Long history mounted ' + rows + ' of 222 messages')
  await capture('04-chat')
  await resize(1060, 660)
  await capture('05-chat-small')
  await resize(1360, 820)
  if (!flags.has('--chat-only')) {
    await tab('分镜')
    await visible('.sb-welcome')
    await capture('06-storyboard')
    await click('.sb-sample')
    await visible('.sb-board .sb-shot')
    assert.equal(await js(() => document.querySelectorAll('.sb-board .sb-shot').length), stories[0].shots.length)
    await capture('07-sample')
    for (const view of ['log','versions']) {
      await enter('.sb-more select', view)
      await visible('.panel-' + view)
    }
    await click('.sb-top [data-tab="board"]')
    await visible('.sb-board .sb-shot')
    await resize(1060, 660)
    await capture('08-sample-small')
    await resize(1360, 820)
    await verifyLayout(stories[0], exports, pickTheme)
    await resize(1060, 660)
    await click('.sb-new')
    await until('new blank storyboard', () => stories.length === 2 && js(() => document.querySelector('.sb-script')?.value === ''))
    const text = '黎明前的海边，最后一盏路灯熄灭。\n她合起笔记本，远处传来列车进站的声音。'
    const title = '黎明之前'
    await enter('.sb-title', title)
    await enter('.sb-script', text)
    await pickTheme('cyber')
    assert.equal(await js(() => document.querySelector('.sb-script')?.value), text, 'Hot theme change lost the script')
    await pickTheme('neon')
    await until('autosave', () => stories.length === 2 && stories[0].script === text && stories[0].title === title)
    await capture('09-write-small')
    await resize(1360, 820)
    await capture('10-write')
    await verifyLibrary(stories, text)
    await tab('对话')
    await visible('.composer textarea')
    await tab('分镜')
    await until('saved script after remount', () => js(t => document.querySelector('.sb-script')?.value === t, text))
    console.log('PASS live theme changes, autosave, project search, draft recovery and script reload')
  }
  if (flags.has('--pages')) {
    for (const [label, name] of [['角色', 'characters'], ['模型', 'models'], ['教学', 'teaching'], ['HTML', 'scenes'], ['设置', 'settings']]) {
      await tab(label)
      await capture('page-' + name)
    }
  }
}

app.whenReady().then(check).then(() => app.exit(0)).catch(async err => {
  console.error('FAIL studio check', err.message)
  if (win && !win.isDestroyed()) {
    const image = await win.webContents.capturePage().catch(() => null)
    if (image) fs.writeFileSync(path.join(results, 'failure.png'), image.toPNG())
  }
  app.exit(1)
})

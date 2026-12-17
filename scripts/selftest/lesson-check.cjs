// node scripts/selftest/lesson-check.cjs [--media]
// Isolated renderer, temporary profile, fake completion stream. No desktop bootstrap or user store.
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { pathToFileURL } = require('node:url')
const { buildSync } = require('esbuild')
const root = path.resolve(__dirname, '../..')
const results = path.join(root, '.studio-test', 'lessons')
const assets = path.join(root, 'runtime', 'lessons')
const media = process.argv.includes('--media')
fs.mkdirSync(results, { recursive: true })

function bundle(entry, name, browser = false) {
  const outfile = path.join(results, name)
  buildSync({
    stdin: { contents: entry, resolveDir: root, loader: 'tsx' },
    bundle: true, format: browser ? 'iife' : 'cjs', platform: browser ? 'browser' : 'node',
    define: { 'process.env.NODE_ENV': '"production"' }, outfile, logLevel: 'error'
  })
  return outfile
}
if (!process.versions.electron) {
  const { motion, interval, questions, parseQuiz } = require(bundle('export * from "./src/renderer/src/lib/lessons"', 'model.cjs'))
  const { lessonFiles } = require(bundle('export * from "./src/shared/lessonFiles"', 'files.cjs'))
  const keys = Object.keys(lessonFiles)
  assert.equal(keys.length, 7)
  if (media) for (const file of Object.values(lessonFiles)) assert.ok(fs.statSync(path.join(assets, file)).size)
  for (const [id, bank] of Object.entries(questions)) {
    assert.ok(bank.length >= 3)
    for (const quiz of bank) {
      const parse = patch => parseQuiz(JSON.stringify({ ...quiz, ...patch }), id)
      assert.deepEqual(parse({}), quiz)
      assert.equal(parse({ options: ['X','Y','X','Z'] }), null)
      assert.equal(parse({ answer: 4 }), null)
      assert.equal(parse({ scene: { x: 4, s: 7, t: 0.8 } }), null)
    }
  }
  assert.equal(parseQuiz('invalid', 'math'), null)
  assert.equal(interval({ x: 2, s: 4 }).inside, true)
  assert.equal(interval({ x: -1, s: -1 }).inside, true)
  assert.equal(interval({ x: 2, s: 4.01 }).possible, false)
  assert.ok(Math.abs(motion(0).gap - 1.9) < 1e-8)
  assert.ok(Math.abs(motion(0.4).gap - 0.3) < 1e-8)
  assert.ok(Math.abs(motion(0.6).vA) < 1e-8 && motion(0.6).relative < 0)
  assert.ok(Math.abs(motion(0.7).gap) < 1e-8 && Math.abs(motion(0.7).relative) < 1e-8)
  console.log('PASS equations, boundary conditions, quiz parsing and range validation')
  const entry = [
    'import React from "react"',
    'import { createRoot } from "react-dom/client"',
    'import LessonView from "./src/renderer/src/components/LessonView"',
    'import { useApp } from "./src/renderer/src/store/app"',
    'window.enableMock = () => {const st = useApp.getState().settings; useApp.setState({settings:{...st,llm:{...st.llm,baseUrl:"http://localhost:9876"}}})}',
    'let event; window.calls = 0',
    'window.yuki={ teach: { lessons: async () => ' + JSON.stringify(media ? keys : []) + ', saveCourse: async () => "saved" },',
    'llm: {onEvent: cb=>{event=cb;return ()=>{event=null}},abort:()=>{}, chat: async ({requestId,messages}) => {',
    'window.calls++; window.messages=messages;',
    'event({requestId:"other",type:"delta",delta:"unrelated"})',
    'const raw = JSON.stringify(' + JSON.stringify({ ...questions.physics[0], question: '模拟试题' }) + ')',
    'for(const delta of [raw.slice(0,20), raw.slice(20)])event({requestId,type:"delta",delta})',
    'event({requestId,type:"done"});return {ok:true}}}}',
    'createRoot(document.getElementById("root")).render(<LessonView onCreate={q=>{window.prepared=q}}/>)'
  ].join('\n')
  bundle(entry, 'render.js', true)
  const css = require('sass').compile(path.join(root, 'src/renderer/src/styles/index.scss'), { logger: require('sass').Logger.silent }).css
  fs.writeFileSync(path.join(results, 'style.css'), css)
  fs.writeFileSync(path.join(results, 'index.html'), '<!doctype html><html lang="zh-CN" data-theme="yuru"><meta charset="utf-8"><link rel="stylesheet" href="./style.css"><div class="main-area" id="root"></div><script src="./render.js"></script>')
  const tmp = path.resolve(os.tmpdir())
  const profile = fs.mkdtempSync(path.join(tmp, 'lesson-check-'))
  const env = { ...process.env, LESSON_PROFILE: profile }
  delete env.ELECTRON_RUN_AS_NODE
  const result = require('node:child_process').spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], {
    env, windowsHide: true, timeout: 90000, stdio: 'inherit'
  })
  if (path.dirname(profile) === tmp && path.basename(profile).startsWith('lesson-check-')) {
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 2 }) } catch {}
  }
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
}

const { app, BrowserWindow, protocol, net } = require('electron')
app.setPath('userData', process.env.LESSON_PROFILE)
app.setPath('sessionData', process.env.LESSON_PROFILE)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('force-device-scale-factor','1')
protocol.registerSchemesAsPrivileged([{ scheme: 'yuki', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }])
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function check() {
  const win = new BrowserWindow({
    width: 1280, height: 740, show: false, frame: false,
    webPreferences: { partition: 'test-lesson', sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false }
  })
  const wc = win.webContents
  wc.session.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !/^(file|yuki|data|blob|about):/.test(url) }))
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  const files = Object.values(require(path.join(results, 'files.cjs')).lessonFiles)
  wc.session.protocol.handle('yuki', request => {
    const name = decodeURIComponent(new URL(request.url).pathname).slice('/lessons/'.length)
    return files.includes(name) ? net.fetch(pathToFileURL(path.join(assets, name)).href) : new Response('', { status: 404 })
  })
  const js = (f,...args) => wc.executeJavaScript('(' + f.toString() + ')(...' + JSON.stringify(args) + ')', true)
  async function wait(label, check) {
    for(let i=0; i<100; i++) { if (await check()) return; await sleep(65) }
    throw new Error('Timeout: ' + label)
  }
  const click = async selector => {
    await wait(selector, () => js(q => {
      const el=document.querySelector(q)
      if (!el || !el.offsetWidth || el.disabled) return false
      el.click()
      return true
    },selector))
    await sleep(35)
  }
  const input = async (selector, value) => {
    await js((q,v) => {
      const field = document.querySelector(q)
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,v)
      field.dispatchEvent(new Event('input', {bubbles:true}))
    }, selector, value)
    await sleep(35)
  }
  const capture = async name => {
    await wc.capturePage()
    await sleep(320)
    await wc.capturePage()
    await sleep(130)
    const image = await wc.capturePage()
    assert.ok(!image.isEmpty())
    fs.writeFileSync(path.join(results, name+'.png'), image.toPNG())
    const overflow = await js(() => Array.from(document.querySelectorAll('.lesson-wrap,.lesson-scroll,.lesson-directory')).some(e => e.offsetWidth && e.scrollWidth > e.clientWidth+1))
    assert.ok(!overflow, name+' horizontal overflow')
    console.log('PASS', name)
  }
  await win.loadFile(path.join(results,'index.html'))
  await wait('guide', () => js(() => document.querySelectorAll('.lesson-figure').length === 2))
  assert.equal(await js(() => document.querySelectorAll('[data-resource]').length), media ? 7 : 0)
  assert.equal(await js(() => window.calls), 0)
  await capture(media ? 'math' : 'offline')
  await click('.lesson-play')
  await wait('advance', () => js(() => document.querySelectorAll('.lesson-steps button')[1].ariaPressed === 'true'))
  await click('.lesson-play')
  await click('[data-lesson-mode=lab]')
  await input('.lesson-sliders input', '4.1')
  assert.match(await js(() => document.querySelector('.lesson-readout').textContent), /无法覆盖/)
  await click('[data-course=physics]')
  await click('[data-lesson-mode=lab]')
  await input('.lesson-sliders input', '0.6')
  assert.match(await js(() => document.querySelector('.lesson-readout').textContent), /向左/)
  win.setContentSize(1060, 604)
  for (const theme of ['aqua','greenhouse','letter','cyber','yuru']) {
    await js(t => {document.documentElement.dataset.theme=t},theme)
    assert.equal(await js(() => document.querySelector('.lesson-sliders input').value), '0.6')
    await capture('physics-'+theme)
  }
  await click('[data-lesson-mode=quiz]')
  await click('.lesson-ai')
  assert.equal(await js(() => window.calls), 0)
  await click('.lesson-choices button')
  await capture('quiz')
  await click('.lesson-review')
  await wait('scene review', () => js(() => document.querySelector('.lesson-sliders input')?.value === '0.6'))
  await click('[data-lesson-mode=quiz]')
  await js(() => window.enableMock())
  await input('.lesson-toolbar input','相对速度')
  await click('.lesson-ai')
  await wait('AI quiz', () => js(() => document.querySelector('.lesson-quiz h2')?.textContent === '模拟试题'))
  assert.ok(await js(() => window.calls === 1 && window.messages[1].content.includes('相对速度')))
  await click('.lesson-quiz-body .lesson-actions button:last-child')
  assert.ok(await js(() => window.prepared.includes('模拟试题')))
  console.log('PASS offline quiz, answer, playback, isolated mock completion and studio handoff')
  if (media) {
    for (const file of ['math','physics','full']) {
      await click('[data-resource='+file+']')
      await wait('video '+file, () => js(() => document.querySelector('video')?.duration > 390))
    }
    for (const file of ['mathSheet','physicsSheet']) {
      await click('[data-resource='+file+']')
      await wait('sheet '+file, () => js(() => document.querySelector('.lesson-sheet img')?.naturalWidth > 0))
    }
    await click('[data-resource=lab]')
    await wait('interactive HTML', async () => {
      const frame = wc.mainFrame.frames[0]
      return frame && await frame.executeJavaScript('document.querySelectorAll("canvas").length===4 && Boolean(document.getElementById("result").textContent)')
    })
    await click('[data-resource=archive]')
    await wait('archive', () => js(() => document.querySelector('.lesson-directory [role=status]')?.textContent.includes('已保存')))
    console.log('PASS seven packaged resources including sandboxed interactive HTML and mock save')
  }
}
app.whenReady().then(check).then(() => app.exit(0)).catch(e=>{console.error(e);app.exit(1)})

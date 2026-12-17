import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'

// Exercise the real store and stage without starting Electron, loading user data,
// contacting an API or requiring a GPU.
function load(entry, context) {
  const code = buildSync({
    entryPoints: ['src/renderer/src/' + entry], platform: 'node', format: 'cjs', bundle: true,
    external: ['zustand', 'pixi.js', 'pixi-live2d-display'],
    supported: { 'dynamic-import': false }, write: false
  }).outputFiles[0].text
  const module = { exports: {} }
  runInNewContext(code, { module, exports: module.exports, console, performance, ...context })
  return module.exports
}

const jobs = new Map()
let timer = 0
const schedule = (fn, delay) => { jobs.set(++timer, { fn, delay }); return timer }
const cancel = id => jobs.delete(id)
function flush(delay) {
  const queue = Array.from(jobs.entries())
  for (const [id, job] of queue) {
    if (job.delay === delay) { jobs.delete(id); job.fn() }
  }
}
const doc = { hidden: false }
const saved = []
let deliver
const yuki = {
  llm: {
    onEvent: fn => { deliver = fn; return () => { deliver = undefined } },
    async chat() {}
  },
  store: { saveSession: s => saved.push(s) }
}
const { useApp } = load('store/app.ts', {
  require: createRequire(import.meta.url), document: doc,
  window: { yuki, setTimeout: schedule }, setTimeout: schedule, clearTimeout: cancel
})
const state = useApp.getState
const settings = state().settings
const history = Array.from({ length: 5000 }, (_, i) => ({
  id: String(i), content: 'Line ' + i, createdAt: i, role: i % 2 ? 'assistant' : 'user'
}))
const session = { id: 'a', characterId: state().characters[0].id, messages: history, title: 'test' }
const other = { ...session, id: 'b', messages: [] }
useApp.setState({
  settings: {
    ...settings, tts: { ...settings.tts, enabled: false }, live2d: { ...settings.live2d, petEnabled: false },
    memory: { ...settings.memory, enabled: false }
  },
  sessionId: session.id, sessions: [other, session]
})
let updates = 0
const unsubscribe = useApp.subscribe(() => updates++)
for (let i = 0; i < 1000; i++) state().noteActivity()
assert.equal(updates, 0, 'input activity does not wake the React subscription tree')
const send = (type, delta) => deliver({ type, delta, requestId: state().requestId })
await state().send('new message')
const pending = state().activeSession()
for (let i = 0; i < 100; i++) send('delta', 'x')
assert.equal(jobs.size, 1, 'one scheduled update per burst')
flush(42)
const partial = state().activeSession()
assert.equal(partial.messages.at(-1).content, 'x'.repeat(100))
assert.equal(pending.messages.at(-1).content, '', 'previous snapshot is immutable')
assert.equal(partial.messages[3000], history[3000], 'unchanged history keeps object identity')
useApp.setState({ sessionId: other.id })
assert.equal(state().activeSession(), other)
send('delta', 'y')
assert.equal([...jobs.values()][0].delay, 250, 'background session uses a slower flush cadence')
send('done')
assert.equal(jobs.size, 0, 'no trailing timer can overwrite edits after completion')
assert.equal(saved.length, 2, 'only the user input and final completion are persisted')
assert.equal(saved[1].messages.at(-1).content, 'x'.repeat(100) + 'y')
assert.equal(saved[1].messages.at(-1).pending, false)
assert.equal(state().generating, false)
assert.equal(state().activeSession(), other, 'late deltas stay in their original session')
useApp.setState({ sessionId: session.id, sessions: [saved[1], other] })
assert.equal(state().activeSession(), saved[1], 'session lookup tolerates reordered history')
await state().send('cancel me')
send('delta', 'partial')
send('aborted')
assert.equal(jobs.size, 0)
assert.equal(saved.at(-1).messages.at(-1).content, 'partial')
assert.equal(saved.at(-1).messages.at(-1).pending, false)
unsubscribe()

const { recentMessages } = load('lib/prompt.ts', {})
let reads = 0
const countReads = new Proxy(history, {
  get(target, prop) { if (/^[0-9]+$/.test(String(prop))) reads++; return target[prop] }
})
assert.equal(recentMessages(countReads, 24)[0], history[4976])
assert.equal(reads, 24, '24 turns of valid context require only the last 24 records')
const mixed = [...history.slice(-2), { pending: true }, { error: 'bad' }, { content: ' ' }, { role: 'system', content: 'system' }]
assert.equal(recentMessages(mixed, 2, true).at(-1), history.at(-1))
console.log('PASS 5,000-message history, bounded context, coalesced streaming, background updates, abort and input subscriptions')

let imports = 0
let engines = 0
const listeners = new Map()
const events = {
  addEventListener: (name, fn) => listeners.set(name, fn),
  removeEventListener: name => listeners.delete(name)
}
const canvas = { ...events, clientWidth: 400, clientHeight: 600 }
const document = { hidden: false, ...events }
const window = { ...events, Live2D: {}, Live2DCubismCore: {} }
let running = false
const models = []
class Application {
  constructor(options) { engines++; assert.equal(options.autoStart, false) }
  ticker = {}
  stage = { addChildAt() {}, addChild() {}, removeChild() {} }
  renderer = { width: 400, height: 600, resolution: 1, resize() {} }
  start() { running = true }
  stop() { running = false }
  destroy() { running = false }
  render() {}
}
const Live2DModel = {
  registerTicker() {},
  async from() {
    const model = {
      anchor: { set() {} }, scale: { set() {} }, autoUpdate: false,
      internalModel: { width: 160, height: 160, coreModel: {}, motionManager: { definitions: {} } },
      destroy() { this.autoUpdate = false }
    }
    models.push(model)
    return model
  }
}
const { Live2DStage } = load('live2d/stage.ts', {
  window, document, setTimeout: schedule, requestAnimationFrame: () => 0,
  ResizeObserver: class { observe() {} disconnect() {} },
  require(name) {
    if (name === 'pixi.js') { imports++; return { Application } }
    if (name === 'pixi-live2d-display/cubism2') return { Live2DModel, config: {} }
    throw new Error(name)
  }
})
const meta = { id: 'fixture', entry: 'model.json', core: 'cubism2', name: 'fixture' }
const stage = new Live2DStage()
await stage.init(canvas, canvas)
await stage.syncExtras([])
assert.equal(imports, 0, 'empty stage does not import Pixi')
assert.equal(engines, 0, 'empty stage allocates no WebGL renderer')
stage.setModelCatalog([meta])
const extra = { id: 'second', modelId: meta.id, x: 0.5, y: 0.5, alpha: 1, scale: 1 }
const [ok] = await Promise.all([stage.load(meta), stage.syncExtras([extra])])
assert.ok(ok && running && stage.hasModel && stage.extraCount() === 1)
assert.equal(engines, 1, 'parallel requests share one renderer')
document.hidden = true
listeners.get('visibilitychange')()
assert.ok(!running && models.every(m => !m.autoUpdate), 'hidden stage stops rendering and ticking')
document.hidden = false
listeners.get('visibilitychange')()
assert.ok(running && models.every(m => m.autoUpdate), 'visible stage resumes both models')
stage.unload()
assert.ok(!running && !stage.hasModel && !stage.extraCount())
stage.destroy()
assert.equal(listeners.size, 0)
const cancelled = new Live2DStage()
await cancelled.init(canvas, canvas)
const loading = cancelled.load(meta)
cancelled.destroy()
assert.equal(await loading, false)
assert.equal(engines, 1, 'destroy during import does not create a new renderer')
console.log('PASS lazy stage, shared startup, hidden/empty stage pause and teardown during load')


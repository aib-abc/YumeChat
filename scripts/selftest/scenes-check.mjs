import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'

// Run the actual IPC handlers with an isolated filesystem and an Electron stub.
// Fault injection covers commits that fail after a user has changed the library.
const directory = await fs.mkdtemp(join(tmpdir(), 'yuki-scenes-check-'))
const handlers = new Map()
const guestSession = {
  setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
  webRequest: { onBeforeRequest() {} }
}
const host = Object.assign(new EventEmitter(), {
  visible: true, minimized: false,
  isDestroyed: () => false,
  isVisible() { return this.visible },
  isMinimized() { return this.minimized }
})
const sender = { getType: () => 'window', mainFrame: {}, send() {} }
host.webContents = sender
const event = { sender, senderFrame: sender.mainFrame }
const commands = []
let releaseCommand
let holdCommand = false
let failCommand = false
let failSave = false
let failRename = false
let selectedPaths = []
const guest = {
  id: 17, session: guestSession, hostWebContents: sender,
  getType: () => 'webview', isDestroyed: () => false,
  muted: false,
  isAudioMuted() { return this.muted },
  setAudioMuted(value) { this.muted = value },
  once() {},
  debugger: {
    attached: false,
    isAttached() { return this.attached },
    attach() { this.attached = true },
    detach() { this.attached = false },
    async sendCommand(_method, args) {
      commands.push(args.state)
      if (failCommand) { failCommand = false; throw new Error('simulated debugger failure') }
      if (holdCommand) { holdCommand = false; await new Promise(resolve => { releaseCommand = resolve }) }
    }
  }
}
const electron = {
  app: { getPath: () => directory, getAppPath: () => directory },
  BrowserWindow: { fromWebContents: contents => contents === sender ? host : null },
  dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: selectedPaths }) },
  ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
  session: { fromPartition: () => guestSession },
  webContents: { fromId: id => id === guest.id ? guest : null }
}
const require = createRequire(import.meta.url)
const module = { exports: {} }
const built = buildSync({
  entryPoints: ['src/main/ipc/scenes.ts'], bundle: true, platform: 'node',
  format: 'cjs', external: ['electron'], write: false
}).outputFiles[0].text
runInNewContext(built, {
  module, exports: module.exports, console, URL,
  process: { resourcesPath: directory },
  require: name => name === 'electron' ? electron : name === 'node:fs/promises' ? {
    ...fs,
    writeFile: async (path, ...args) => {
      if (failSave && path === join(directory, 'scenes', 'library.json.tmp')) throw new Error('simulated disk full')
      return fs.writeFile(path, ...args)
    },
    rename: async (source, target) => {
      if (failRename && target === join(directory, 'scenes', 'library.json')) throw new Error('simulated commit failure')
      return fs.rename(source, target)
    }
  } : require(name)
})
const call = (method, ...args) => handlers.get('scenes:' + method)(event, ...args)
const plain = value => JSON.parse(JSON.stringify(value))
const tick = () => new Promise(resolve => setImmediate(resolve))

try {
  module.exports.registerSceneIPC()
  assert.deepEqual(plain(await call('list')), { activeId: null, items: [] })
  const first = plain(await call('addUrl', 'https://example.com/', 'First'))
  const id = first.activeId
  const committed = await fs.readFile(join(directory, 'scenes', 'library.json'), 'utf8')
  for (const [method, args] of [
    ['rename', [id, 'Uncommitted']], ['remove', [id]],
    ['addUrl', ['https://example.org/', 'Uncommitted']]
  ]) {
    failSave = true
    await assert.rejects(call(method, ...args), /simulated disk full/)
    failSave = false
    assert.deepEqual(plain(await call('list')), first, `${method} failure preserves the visible library`)
    assert.equal(await fs.readFile(join(directory, 'scenes', 'library.json'), 'utf8'), committed)
  }
  const second = plain(await call('addUrl', 'https://example.org/', 'Second'))
  failSave = true
  await assert.rejects(call('select', id), /simulated disk full/)
  failSave = false
  assert.deepEqual(plain(await call('list')), second, 'Failed selection preserves the active page')
  failRename = true
  await assert.rejects(call('remove', id), /simulated commit failure/)
  failRename = false
  assert.deepEqual(plain(await call('list')), second, 'Failed atomic rename preserves the in-memory library')
  // A subsequent successful commit replaces its stale temporary file normally.
  assert.deepEqual(plain(await call('select', second.activeId)), second)

  const fixture = join(directory, 'fixture')
  await fs.mkdir(fixture)
  const html = join(fixture, 'index.html')
  await fs.writeFile(html, '<!doctype html><title>Fixture</title><img src="tile.svg">')
  await fs.writeFile(join(fixture, 'tile.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  selectedPaths = [html, join(fixture, 'not-html.txt')]
  await assert.rejects(call('importFiles'), /HTML/)
  assert.deepEqual(plain(await call('list')), second, 'Partial batch import leaves no visible entries')
  assert.deepEqual((await fs.readdir(join(directory, 'scenes'))).filter(name => name !== 'library.json'), [], 'Partial imports leave no orphan copies')
  selectedPaths = [html]
  failSave = true
  await assert.rejects(call('importFiles'), /simulated disk full/)
  failSave = false
  assert.deepEqual((await fs.readdir(join(directory, 'scenes'))).filter(name => name !== 'library.json'), [], 'Failed commit cleans imported copies')
  const imported = plain(await call('importFiles'))
  assert.equal(imported.items.length, 3, 'Import retries succeed after a failed commit')
  await call('remove', imported.activeId)
  assert.equal(await fs.readFile(html, 'utf8'), '<!doctype html><title>Fixture</title><img src="tile.svg">', 'Removing imported copies preserves the original')

  holdCommand = true
  const freezing = call('setSuspended', guest.id, true)
  await tick()
  const resuming = call('setSuspended', guest.id, false)
  releaseCommand()
  await Promise.all([freezing, resuming])
  assert.deepEqual(commands, ['frozen', 'active'], 'In-flight freeze and resume remain ordered')
  assert.equal(guest.debugger.isAttached(), false, 'Resume releases only the debugger it attached')
  await call('setSuspended', guest.id, false)
  assert.equal(commands.length, 2, 'Unchanged lifecycle state does not attach repeatedly')
  failCommand = true
  await assert.rejects(call('setSuspended', guest.id, true), /simulated debugger failure/)
  assert.equal(guest.debugger.isAttached(), false, 'Failed suspension cleans up its debugger')
  await call('setSuspended', guest.id, true)
  await call('setSuspended', guest.id, false)
  assert.deepEqual(commands.slice(-2), ['frozen', 'active'], 'Suspension retries recover after a failure')
  host.visible = false
  host.emit('hide')
  await tick()
  assert.equal(commands.at(-1), 'frozen')
  assert.equal(guest.muted, true, 'Hiding the host mutes the guest')
  host.visible = true
  host.emit('show')
  await tick()
  assert.equal(commands.at(-1), 'active')
  assert.equal(guest.muted, false, 'Showing the host restores the previous mute state')
  guest.debugger.attached = true
  await call('setSuspended', guest.id, true)
  await call('setSuspended', guest.id, false)
  assert.equal(guest.debugger.isAttached(), true, 'Lifecycle does not detach a user-owned debugger')
  guest.debugger.attached = false

  let finishDialog
  electron.dialog.showOpenDialog = () => new Promise(resolve => { finishDialog = resolve })
  const waitingImport = call('importFiles')
  await tick()
  await call('setSuspended', guest.id, true)
  assert.equal(commands.at(-1), 'frozen', 'An open import dialog does not block suspension')
  finishDialog({ canceled: true, filePaths: [] })
  await waitingImport
  await call('setSuspended', guest.id, false)
  console.log('PASS scene atomic commits, import rollback, original preservation, lifecycle ordering, retry and host visibility')
} finally {
  module.exports.stopScenes()
  // directory is an absolute path returned by mkdtemp for this isolated fixture.
  await fs.rm(directory, { recursive: true, force: true })
}

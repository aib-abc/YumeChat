import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { runInNewContext } from 'node:vm'
import { buildSync, transformSync } from 'esbuild'
import { unzipSync, zipSync } from 'fflate'

// Use real store code and real isolated files, with deterministic timers. No
// Electron window or existing user directory is touched by this regression run.
const require = createRequire(import.meta.url)
const fixture = mkdtempSync(join(tmpdir(), 'yumechat-store-test-'))
let current = ''
const timers = new Map()
let timerId = 0
const handlers = new Map()
let relaunchCalls = 0
let quitCalls = 0
let backendStopped = false
let savePath = ''
let restorePath = ''
const electron = {
  app: {
    getPath: () => current,
    relaunch: () => { relaunchCalls++ },
    quit: () => {
      quitCalls++
      // Model the application's before-quit lifecycle, which app.exit bypasses.
      backendStopped = true
      store.flushStore()
    },
    exit: () => { throw new Error('Forced exit bypasses before-quit cleanup') }
  },
  ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} },
  dialog: {
    showSaveDialog: async () => ({ canceled: false, filePath: savePath }),
    showOpenDialog: async () => ({ canceled: false, filePaths: [restorePath] })
  }
}
function execute(code, dependencies = {}) {
  const module = { exports: {} }
  runInNewContext(code, {
    module, exports: module.exports, process, Buffer, Uint8Array, ArrayBuffer, console,
    setTimeout: (fn) => { const id = ++timerId; timers.set(id, fn); return id },
    clearTimeout: (id) => timers.delete(id),
    require: (name) => name === 'electron' ? electron : dependencies[name] ?? require(name)
  })
  return module.exports
}
const built = buildSync({
  entryPoints: ['src/main/store.ts'], bundle: true, platform: 'node',
  format: 'cjs', external: ['electron'], write: false
}).outputFiles[0].text
const store = execute(built)
const character = (id) => ({ id, name: id, systemPrompt: '', greeting: '', avatar: '' })
const ids = () => Array.from(store.getCharacters(), (card) => card.id)
const read = (name, dir = current) => JSON.parse(readFileSync(join(dir, name), 'utf8'))
function fresh(name) {
  store.flushStore()
  current = join(fixture, name)
  mkdirSync(current)
  store.resetStorePaths()
}
function copyData(target) {
  mkdirSync(target, { recursive: true })
  for (const name of ['settings.json', 'characters.json', 'sessions']) {
    const from = join(current, name)
    if (existsSync(from)) cpSync(from, join(target, name), { recursive: true })
  }
  return { ok: true }
}

try {
  fresh('first-save')
  store.saveCharacters([character('custom-first')])
  assert.deepEqual(ids(), ['custom-first'], 'First read must not seed over a pending first save')
  store.flushStore()
  assert.equal(read('characters.json')[0].id, 'custom-first')

  fresh('consecutive-imports')
  writeFileSync(join(current, 'characters.json'), JSON.stringify([character('old')]))
  assert.deepEqual(ids(), ['old'])
  store.saveCharacters([...store.getCharacters(), character('one')])
  store.saveCharacters([...store.getCharacters(), character('two')])
  assert.deepEqual(ids(), ['old', 'one', 'two'], 'Back-to-back edits must not lose the preceding edit')
  store.flushStore()
  assert.deepEqual(read('characters.json').map((card) => card.id), ['old', 'one', 'two'])
  store.saveCharacters([])
  assert.deepEqual(ids(), [], 'Removing every character must take effect before disk flush')
  store.flushStore()
  store.resetStorePaths()
  assert.deepEqual(ids(), [], 'An intentionally empty list must survive a fresh load')

  fresh('seed-then-save')
  assert.equal(store.getCharacters().length, 1)
  store.saveCharacters([character('replacement')])
  assert.deepEqual(ids(), ['replacement'])
  store.flushStore()
  assert.equal(read('characters.json')[0].id, 'replacement')
  fresh('other-directory')
  writeFileSync(join(current, 'characters.json'), JSON.stringify([character('other')]))
  assert.deepEqual(ids(), ['other'], 'Changing data directories must invalidate character memory')
  console.log('PASS character first-save, rapid edits, empty-list persistence, seed replacement, directory reset')

  const session = { id: 'fixture-chat', characterId: 'host', title: 'fixture', messages: [], createdAt: 1, updatedAt: 1 }
  store.saveSession(session)
  store.groupInvite(session.id, 'one', 'host')
  store.groupInvite(session.id, 'two', 'host')
  assert.deepEqual(Array.from(store.groupMembers(session.id)), ['host', 'one', 'two'])
  store.deleteSession(session.id)
  store.flushStore()
  assert.equal(existsSync(join(current, 'sessions', session.id + '.json')), false)
  assert.equal(store.getSession(session.id), null, 'Deleting a pending session must not resurrect it')
  console.log('PASS session rapid updates and deletion before pending save')

  const system = transformSync(readFileSync('src/main/ipc/system.ts', 'utf8'), {
    loader: 'ts', format: 'cjs', target: 'node20'
  }).code
  const portableTarget = join(fixture, 'portable-copy')
  execute(system, {
    '../store': store,
    '../datadir': {
      setDataDir: (target, migrate) => migrate ? copyData(target) : { ok: true },
      usePortableDir: (migrate) => migrate ? copyData(portableTarget) : { ok: true },
      dataEntries: () => ['settings.json', 'characters.json', 'sessions']
    },
    '../windows': {}, '../tray': {}, './tts': {}, './floating': {}, './shot': {},
    './clipboard': {}, '../util': {}, '../../shared/chrome': {}
  }).registerSystemIpc()

  fresh('migration-source')
  store.saveCharacters([character('latest-migration')])
  store.saveSettings({ activeCharacterId: 'latest-migration' })
  store.saveSession(session)
  const target = join(fixture, 'migration-target')
  await handlers.get('data:set')(null, { dir: target, migrate: true })
  assert.equal(read('characters.json', target)[0].id, 'latest-migration')
  assert.equal(read('settings.json', target).activeCharacterId, 'latest-migration')
  assert.equal(read('sessions/fixture-chat.json', target).id, session.id)
  store.saveCharacters([character('latest-portable')])
  await handlers.get('data:usePortable')(null, true)
  assert.equal(read('characters.json', portableTarget)[0].id, 'latest-portable')
  console.log('PASS data-directory and portable migration include pending changes')

  store.saveCharacters([character('latest-backup')])
  savePath = join(fixture, 'export.zip')
  assert.equal((await handlers.get('data:backup')()).ok, true)
  const archived = unzipSync(readFileSync(savePath))
  assert.equal(JSON.parse(Buffer.from(archived['characters.json']).toString())[0].id, 'latest-backup')

  store.saveCharacters([character('pending-before-restore')])
  store.saveSettings({ activeCharacterId: 'pending-before-restore' })
  store.saveSession({ ...session, title: 'pending-before-restore' })
  restorePath = join(fixture, 'restore.zip')
  writeFileSync(restorePath, zipSync({
    'characters.json': Buffer.from(JSON.stringify([character('restored')])),
    'settings.json': Buffer.from(JSON.stringify({ schemaVersion: 6, activeCharacterId: 'restored' })),
    'sessions/fixture-chat.json': Buffer.from(JSON.stringify({ ...session, title: 'restored' }))
  }))
  assert.equal((await handlers.get('data:restore')()).ok, true)
  assert.deepEqual(ids(), ['restored'], 'Restore must invalidate the old character cache')
  assert.equal(store.getSettings().activeCharacterId, 'restored')
  assert.equal(store.getSession(session.id).title, 'restored')
  store.flushStore()
  assert.equal(read('characters.json')[0].id, 'restored', 'Pending writes must not overwrite the restored archive')
  assert.equal(read('settings.json').activeCharacterId, 'restored')
  assert.equal(read('sessions/fixture-chat.json').title, 'restored')
  console.log('PASS backup includes pending changes; restore invalidates caches and survives pending timers')

  store.saveCharacters([character('before-relaunch')])
  await handlers.get('app:relaunch')()
  await handlers.get('app:relaunch')()
  assert.equal(relaunchCalls, 1, 'Double-clicking relaunch must not queue duplicate app launches')
  assert.equal(quitCalls, 1)
  assert.equal(backendStopped, true, 'Relaunch must run the normal quit lifecycle')
  assert.equal(read('characters.json')[0].id, 'before-relaunch')
  console.log('PASS relaunch normal cleanup, latest changes persisted, repeated clicks deduplicated')
} finally {
  store.flushStore()
  const absolute = resolve(fixture)
  assert.ok(absolute.startsWith(resolve(tmpdir()) + sep), 'Test cleanup must stay inside the system temp directory')
  assert.ok(absolute.split(sep).at(-1).startsWith('yumechat-store-test-'))
  rmSync(absolute, { recursive: true, force: true })
}

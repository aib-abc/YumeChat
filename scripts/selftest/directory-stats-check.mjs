import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'

// Exercise the same scanner used by settings diagnostics against isolated data.
const require = createRequire(import.meta.url)
const built = buildSync({
  entryPoints: ['src/main/directory-stats.ts'],
  bundle: true, platform: 'node', format: 'cjs', write: false
}).outputFiles[0].text
let active = 0
let maxActive = 0
let statCalls = 0
const tracked = Object.fromEntries(['lstat', 'readdir'].map(name => [name, async (...args) => {
  active++
  maxActive = Math.max(maxActive, active)
  if (name === 'lstat') statCalls++
  try { return await fs[name](...args) } finally { active-- }
}]))
const module = { exports: {} }
runInNewContext(built, {
  module, exports: module.exports,
  require: name => name === 'node:fs/promises' ? tracked : require(name)
})
const { directoryStats } = module.exports
const fixture = await fs.mkdtemp(join(tmpdir(), 'yumechat-directory-stats-'))
try {
  const root = join(fixture, 'data')
  const outside = join(fixture, 'outside')
  await fs.mkdir(join(root, 'nested'), { recursive: true })
  await fs.mkdir(outside)
  await Promise.all(Array.from({ length: 128 }, (_, i) => fs.writeFile(join(root, `${i}.txt`), 'abc')))
  await fs.writeFile(join(root, 'nested', 'child.txt'), '12345678')
  await fs.writeFile(join(outside, 'excluded.txt'), Buffer.alloc(1024))
  await fs.symlink(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  await fs.symlink(root, join(root, 'loop'), process.platform === 'win32' ? 'junction' : 'dir')

  let ticks = 0
  const timer = setInterval(() => ticks++, 0)
  const first = directoryStats(root)
  assert.equal(directoryStats(root), first, 'Concurrent requests share one disk traversal')
  let result
  try { result = await first } finally { clearInterval(timer) }
  assert.equal(result.exists, true)
  assert.equal(result.files, 129, 'Directory links and cycles are not followed')
  assert.equal(result.bytes, 392, 'Nested regular file sizes are counted')
  assert.equal(statCalls, 131, 'Shared diagnostics do not repeat file stats')
  assert.ok(maxActive > 1 && maxActive <= 32, 'File work has bounded parallelism')
  assert.ok(ticks > 0, 'Disk diagnostics yield to the event loop')

  const shallow = await directoryStats(root, 1)
  assert.equal(shallow.files, 128, 'Depth limit leaves nested directories untouched')
  assert.equal(shallow.bytes, 384)
  assert.equal((await directoryStats(root, 0)).files, 0)
  assert.equal((await directoryStats(join(root, 'missing'))).exists, false)
  const single = await directoryStats(join(root, 'nested', 'child.txt'))
  assert.equal(single.files, 1)
  assert.equal(single.bytes, 8)

  await fs.writeFile(join(root, 'new.txt'), 'changed')
  assert.equal((await directoryStats(root)).bytes, 399, 'Later diagnostics use fresh data')
  console.log('PASS asynchronous diagnostics: exact sizes, depth limits, junction safety, deduplication, bounded concurrency, responsiveness, fresh results')
} finally {
  // Delete only the isolated fixture created above, never a caller-supplied tree.
  assert.equal(dirname(resolve(fixture)), resolve(tmpdir()))
  assert.ok(basename(fixture).startsWith('yumechat-directory-stats-'))
  await fs.rm(fixture, { recursive: true, force: true })
}

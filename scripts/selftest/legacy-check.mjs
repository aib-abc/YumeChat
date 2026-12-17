import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

// Bundle just the geometry modules in memory so this check needs no DOM, GPU or proprietary runtime.
const directory = fileURLToPath(new URL('../../src/renderer/src/live2d/legacy/', import.meta.url))
const { outputFiles } = buildSync({
  stdin: { contents: "export * from './reader'; export * from './pose'", resolveDir: directory },
  platform: 'node', format: 'esm', bundle: true, write: false
})
const { readMoc, LegacyPose } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))

// A tiny original scene for each revision. Independent of the artwork shipped with the app.
function fixture(revision) {
  const bytes = []
  const offsets = {}
  function int(value) {
    const data = Buffer.alloc(4)
    data.writeInt32BE(value)
    bytes.push(...data)
  }
  function float(value) {
    const data = Buffer.alloc(4)
    data.writeFloatBE(value)
    bytes.push(...data)
  }
  function id(tag, label) {
    const utf8 = Buffer.from(label)
    if (tag >= 128) bytes.push(128 | (tag >>> 7))
    bytes.push(tag & 127, utf8.length, ...utf8)
  }
  function vector(values) {
    bytes.push(27, values.length)
    values.forEach(float)
  }
  function mesh(label, order) {
    bytes.push(70)
    id(50, label)
    id(51, 'spin')
    bytes.push(66, 15, 0)
    int(order)
    bytes.push(1)
    int(order)
    bytes.push(1)
    float(1)
    if (revision === 11) {
      if (order === 2) id(50, 'cutout')
      else if (order === 1) bytes.push(0)
      else {
        // The null mask of the first mesh is a regular entry in the reference table.
        bytes.push(33)
        offsets.maskReference = bytes.length
        int(22)
      }
    }
    int(0)
    int(3)
    int(1)
    bytes.push(25, 3)
    int(0)
    int(1)
    offsets.vertex = bytes.length
    int(2)
    bytes.push(15, 1)
    vector([0, 0, 1, 0, 0, 1])
    vector([0, 0, 1, 0, 0, 1])
    int(32)
  }

  bytes.push(109, 111, 99, revision, 129, 8, 129, 9, 15, 0) // Header, model, no parameters.
  bytes.push(15, 1, 129, 5, 64)
  id(134, 'part')
  bytes.push(15, 2, 65)
  id(51, 'grid')
  id(51, 'DST_BASE')
  int(1)
  int(2)
  bytes.push(66, 15, 0, 15, 1)
  vector([0, 0, 50, 0, 100, 0, 0, 80, 50, 80, 100, 80])
  if (revision >= 10) { bytes.push(1); float(0.75) }
  bytes.push(68)
  id(51, 'spin')
  id(51, 'grid')
  bytes.push(66, 15, 0, 15, 1, 69)
  offsets.x = bytes.length
  for (const field of [0, 0, 1, 1, 0]) float(field)
  if (revision >= 10) { bytes.push(1, 0, 1); float(1) }
  bytes.push(15, 3)
  mesh('cutout', 1)
  mesh('paint', 2)
  mesh('line', 3)
  int(100)
  int(80)
  bytes.push(136, 136, 136, 136)
  return { data: Buffer.from(bytes), offsets }
}

for (const version of [9, 10, 11]) {
  const { data } = fixture(version)
  const m = readMoc(Uint8Array.from(data).buffer)
  assert.deepEqual([m.width, m.height], [100, 80])
  assert.equal(m.deformers[0].columns, 2)
  assert.equal(m.deformers[0].rows, 1)
  assert.equal(m.deformers[0].opacity[0], version === 9 ? 1 : 0.75)
  assert.equal(m.deformers[1].transforms[0].flipX, version >= 10)
  assert.deepEqual(m.meshes[1].masks, version === 11 ? ['cutout'] : [])
  assert.deepEqual(m.meshes[2].masks, [])
  assert.deepEqual(Array.from(m.meshes[0].indices), [0, 1, 2])
}

const { data, offsets } = fixture(11)
for (const length of [0, 2, 4, 11, 32, data.length - 1]) {
  assert.throws(() => readMoc(data.subarray(0, length)), /MOC @/)
}
function invalid(change, reason) {
  const copy = Buffer.from(data)
  change(copy)
  assert.throws(() => readMoc(copy), reason)
}
invalid(b => { b[0] = 0 }, /header/)
invalid(b => { b[3] = 200 }, /revision/)
invalid(b => b.fill(255, 9, 13), /length/)
invalid(b => b.writeInt32BE(9999999, offsets.maskReference), /reference/)
invalid(b => b.writeFloatBE(NaN, offsets.x), /coordinate/)
invalid(b => b.writeInt32BE(3, offsets.vertex), /vertex index/)
invalid(b => { b[b.length - 1] = 0 }, /trailer/)
assert.throws(() => readMoc(Buffer.concat([data, Buffer.of(1)])), /trailer/)

// Check the approved model, including shared references and a view with a non-zero byteOffset.
const original = readFileSync(new URL('../../runtime/models/11/remu.moc', import.meta.url))
const wrapped = Buffer.concat([Buffer.of(123), original, Buffer.of(124)])
const model = readMoc(wrapped.subarray(1, -1))
assert.deepEqual([model.width, model.height], [2500, 2900])
assert.deepEqual([model.parameters.length, model.parts.length, model.deformers.length, model.meshes.length], [64, 22, 88, 120])
const pose = new LegacyPose(model)
const first = pose.update()
assert.ok(first.some(draw => draw.opacity > 0))
assert.ok(first.every((draw, i) => !i || first[i - 1].order <= draw.order))
const vertices = new Map(first.map(draw => [draw.id, draw.vertices.slice()]))
assert.equal(first, pose.update())
pose.setParameter('PARAM_ANGLE_X', 90)
assert.equal(pose.getParameter('PARAM_ANGLE_X'), 30)
const moved = pose.update()
assert.ok(moved.every(draw => draw.vertices.every(Number.isFinite)))
assert.ok(moved.some(draw => draw.vertices.some((n, i) => n !== vertices.get(draw.id)[i])))
assert.ok(original.equals(wrapped.subarray(1, -1)))
console.log('Legacy MOC reader, revisions 9–11, malformed input and live pose checks passed.')

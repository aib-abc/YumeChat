import { readFileSync } from 'node:fs'

function pngHeader(b) {
  if (b.readUInt32BE(0) !== 0x89504e47) return null
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), depth: b[24], color: b[25] }
}

const traySizes = [16, 24, 32, 64, 256]
const iconSizes = [16, 24, 32, 48, 64, 128, 256]
for (const p of [...traySizes.map(size => 'runtime/icons/app-' + size + '.png'), 'build/icon.png']) {
  const b = readFileSync(p)
  const d = pngHeader(b)
  const expected = Number(p.match(/-(\d+)\.png$/)?.[1] ?? 256)
  if (!d || d.w !== expected || d.h !== expected || d.depth !== 8 || d.color !== 6) {
    throw new Error('PNG 尺寸或 RGBA 格式错误: ' + p)
  }
  console.log(p.padEnd(28), d.w + 'x' + d.h, 'depth=' + d.depth, 'color=' + d.color, (b.length / 1024).toFixed(1) + 'KB')
}

const ico = readFileSync('build/icon.ico')
if (ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1) throw new Error('ICO 头非法')
const n = ico.readUInt16LE(4)
if (n !== iconSizes.length) throw new Error('ICO 缺少必要尺寸')
console.log('ICO 条目数:', n)
let ok = true
for (let i = 0; i < n; i++) {
  const b = 6 + i * 16
  const declared = ico[b] === 0 ? 256 : ico[b]
  const size = ico.readUInt32LE(b + 8)
  const off = ico.readUInt32LE(b + 12)
  const blob = ico.subarray(off, off + size)
  let kind = ''
  let good = off + size <= ico.length && size > 0 && declared === iconSizes[i]
  const png = pngHeader(blob)
  if (png) {
    kind = 'PNG'
    // 只允许 256 用 PNG 压缩，小尺寸必须是 DIB，否则老版 rcedit 会拒绝
    good = good && declared === 256 && png.w === 256 && png.h === 256
  } else {
    kind = 'DIB'
    const biSize = blob.readUInt32LE(0)
    const w = blob.readInt32LE(4)
    const h = blob.readInt32LE(8)
    const bits = blob.readUInt16LE(14)
    good = good && biSize === 40 && w === declared && h === declared * 2 && bits === 32
  }
  if (!good) ok = false
  console.log('  entry', String(i).padStart(2), declared + 'x' + declared, kind.padEnd(4), (size / 1024).toFixed(1) + 'KB', good ? 'OK' : 'BAD')
}
console.log(ok ? 'ICO 结构校验通过' : 'ICO 结构有问题')
process.exit(ok ? 0 : 1)

// Prepared portrait or an explicit PNG, rasterized for each Windows icon size.
import { deflateSync, inflateSync } from 'node:zlib'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// Detect the silhouette on the dark perimeter. Whiteness inside it is artwork.
function roundedPortrait({w,h,rgba}) {
  const ink = (x,y) => rgba[(y*w+x)*4] < 115
  const edge = test => { for (let i=0;i<Math.min(w,h)/3;i++) if(test(i)) return i; throw Error('没有找到深色轮廓') }
  const l=edge(x=>ink(x,h>>1)), r=w-edge(x=>ink(w-1-x,h>>1))
  const t=edge(y=>ink(w>>1,y)), b=h-edge(y=>ink(Math.floor(w*0.715),h-1-y))
  const diagonal=edge(i=>ink(l+i,t+i))
  const radius=diagonal/(1-Math.SQRT1_2)
  const dst = Buffer.alloc(512*512*4)
  for (let y=0;y<512;y++) for (let x=0;x<512;x++) {
    const sum=[0,0,0,0]
    for(let i=0;i<8;i++) for(let j=0;j<8;j++){
      const u=Math.floor(l+(r-l)*(x+(i+.5)/8)/512)
      const v=Math.floor(t+(b-t)*(y+(j+.5)/8)/512)
      const dx=Math.max(0,radius-Math.min(u-l,r-u-1))
      const dy=Math.max(0,radius-Math.min(v-t,b-v-1))
      if(dx*dx+dy*dy>(radius-3)**2) continue
      for(let k=0;k<3;k++) sum[k]+=rgba[(v*w+u)*4+k]
      sum[3]++
    }
    const offset=(y*512+x)*4
    if(sum[3]) for(let k=0;k<3;k++) dst[offset+k]=Math.round(sum[k]/sum[3])
    dst[offset+3]=Math.round(255*sum[3]/64)
  }
  return encodePng(512,512,dst)
}

// --------------------------------------------------------------------------- PNG 解码
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG 文件')
  let o = 8
  let w = 0
  let h = 0
  let depth = 0
  let color = 0
  let interlace = 0
  let palette = null
  let trns = null
  const idat = []
  while (o + 8 <= buf.length) {
    const len = buf.readUInt32BE(o)
    const type = buf.toString('ascii', o + 4, o + 8)
    const data = buf.subarray(o + 8, o + 8 + len)
    if (type === 'IHDR') {
      w = data.readUInt32BE(0)
      h = data.readUInt32BE(4)
      depth = data[8]
      color = data[9]
      interlace = data[12]
    } else if (type === 'PLTE') palette = Buffer.from(data)
    else if (type === 'tRNS') trns = Buffer.from(data)
    else if (type === 'IDAT') idat.push(Buffer.from(data))
    else if (type === 'IEND') break
    o += 12 + len
  }
  if (depth !== 8) throw new Error('仅支持 8 位深 PNG，当前为 ' + depth)
  if (interlace !== 0) throw new Error('不支持隔行 PNG')

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color]
  if (!channels) throw new Error('不支持的颜色类型 ' + color)
  const bpp = channels
  const stride = w * bpp
  const raw = inflateSync(Buffer.concat(idat))
  const out = Buffer.alloc(stride * h)

  let pos = 0
  for (let y = 0; y < h; y++) {
    const filter = raw[pos++]
    const line = raw.subarray(pos, pos + stride)
    pos += stride
    const cur = out.subarray(y * stride, (y + 1) * stride)
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0
      const b = prev ? prev[x] : 0
      const c = prev && x >= bpp ? prev[x - bpp] : 0
      let v = line[x]
      switch (filter) {
        case 0:
          break
        case 1:
          v = v + a
          break
        case 2:
          v = v + b
          break
        case 3:
          v = v + ((a + b) >> 1)
          break
        case 4: {
          const p = a + b - c
          const pa = Math.abs(p - a)
          const pb = Math.abs(p - b)
          const pc = Math.abs(p - c)
          v = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)
          break
        }
        default:
          throw new Error('未知过滤器 ' + filter)
      }
      cur[x] = v & 0xff
    }
  }

  // 统一转成 RGBA
  const rgba = Buffer.alloc(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    let r, g, b, a
    if (color === 6) {
      r = out[i * 4]
      g = out[i * 4 + 1]
      b = out[i * 4 + 2]
      a = out[i * 4 + 3]
    } else if (color === 2) {
      r = out[i * 3]
      g = out[i * 3 + 1]
      b = out[i * 3 + 2]
      a = 255
    } else if (color === 0) {
      r = g = b = out[i]
      a = 255
    } else if (color === 4) {
      r = g = b = out[i * 2]
      a = out[i * 2 + 1]
    } else {
      const idx = out[i]
      r = palette[idx * 3]
      g = palette[idx * 3 + 1]
      b = palette[idx * 3 + 2]
      a = trns && idx < trns.length ? trns[idx] : 255
    }
    rgba[i * 4] = r
    rgba[i * 4 + 1] = g
    rgba[i * 4 + 2] = b
    rgba[i * 4 + 3] = a
  }
  return { w, h, rgba }
}

// --------------------------------------------------------------------------- PNG 编码
const CRC = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  return t
})()
function crc32(b) {
  let c = -1
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}
function encodePng(w, h, rgba) {
  const stride = w * 4
  const raw = Buffer.alloc((stride + 1) * h)
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

// --------------------------------------------------------------------------- 重采样（预乘 alpha，避免边缘发灰）
function toPremul(src) {
  const out = new Float32Array(src.length)
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3] / 255
    out[i] = src[i] * a
    out[i + 1] = src[i + 1] * a
    out[i + 2] = src[i + 2] * a
    out[i + 3] = src[i + 3]
  }
  return out
}
function fromPremul(f, n) {
  const out = Buffer.alloc(n * 4)
  for (let i = 0; i < n * 4; i += 4) {
    const a = f[i + 3] / 255
    out[i] = Math.round(Math.min(255, a > 0.0001 ? f[i] / a : 0))
    out[i + 1] = Math.round(Math.min(255, a > 0.0001 ? f[i + 1] / a : 0))
    out[i + 2] = Math.round(Math.min(255, a > 0.0001 ? f[i + 2] / a : 0))
    out[i + 3] = Math.round(Math.min(255, Math.max(0, f[i + 3])))
  }
  return out
}

function cubic(t) {
  const x = Math.abs(t)
  if (x <= 1) return 1.5 * x * x * x - 2.5 * x * x + 1
  if (x < 2) return -0.5 * x * x * x + 2.5 * x * x - 4 * x + 2
  return 0
}

/** 放大用 Catmull-Rom 双三次，缩小用面积平均，都在预乘空间里做 */
function resize(src, sw, sh, dw, dh) {
  const p = toPremul(src)
  const dst = new Float32Array(dw * dh * 4)
  const scaleX = sw / dw
  const scaleY = sh / dh

  if (dw >= sw) {
    for (let y = 0; y < dh; y++) {
      const sy = (y + 0.5) * scaleY - 0.5
      const y0 = Math.floor(sy)
      for (let x = 0; x < dw; x++) {
        const sx = (x + 0.5) * scaleX - 0.5
        const x0 = Math.floor(sx)
        const acc = [0, 0, 0, 0]
        let wsum = 0
        for (let j = -1; j <= 2; j++) {
          const yy = Math.min(sh - 1, Math.max(0, y0 + j))
          const wy = cubic(sy - (y0 + j))
          for (let i = -1; i <= 2; i++) {
            const xx = Math.min(sw - 1, Math.max(0, x0 + i))
            const wx = cubic(sx - (x0 + i))
            const wgt = wx * wy
            if (!wgt) continue
            const o = (yy * sw + xx) * 4
            acc[0] += p[o] * wgt
            acc[1] += p[o + 1] * wgt
            acc[2] += p[o + 2] * wgt
            acc[3] += p[o + 3] * wgt
            wsum += wgt
          }
        }
        const o = (y * dw + x) * 4
        for (let k = 0; k < 4; k++) dst[o + k] = wsum ? acc[k] / wsum : 0
      }
    }
  } else {
    for (let y = 0; y < dh; y++) {
      const sy0 = Math.floor(y * scaleY)
      const sy1 = Math.min(sh, Math.ceil((y + 1) * scaleY))
      for (let x = 0; x < dw; x++) {
        const sx0 = Math.floor(x * scaleX)
        const sx1 = Math.min(sw, Math.ceil((x + 1) * scaleX))
        const acc = [0, 0, 0, 0]
        let n = 0
        for (let yy = sy0; yy < sy1; yy++) {
          for (let xx = sx0; xx < sx1; xx++) {
            const o = (yy * sw + xx) * 4
            acc[0] += p[o]
            acc[1] += p[o + 1]
            acc[2] += p[o + 2]
            acc[3] += p[o + 3]
            n++
          }
        }
        const o = (y * dw + x) * 4
        for (let k = 0; k < 4; k++) dst[o + k] = n ? acc[k] / n : 0
      }
    }
  }
  return fromPremul(dst, dw * dh)
}

// --------------------------------------------------------------------------- ICO
/**
 * 图标条目统一编码为经典 DIB（BITMAPINFOHEADER + BGRA 倒序位图 + AND 掩码）。
 * 注意：256x256 虽然允许用 PNG 压缩，但 NSIS 的 makensis 会以
 * "invalid icon file" 直接拒绝 PNG 条目，导致打不出安装包——所以这里全部用 DIB。
 */
function encodeDib(size, rgba) {
  const rowXor = size * 4
  const rowAnd = Math.ceil(size / 32) * 4
  const header = Buffer.alloc(40)
  header.writeUInt32LE(40, 0)
  header.writeInt32LE(size, 4)
  header.writeInt32LE(size * 2, 8) // 高度是两倍：XOR + AND
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(32, 14)
  header.writeUInt32LE(0, 16)
  header.writeUInt32LE(rowXor * size + rowAnd * size, 20)

  const xor = Buffer.alloc(rowXor * size)
  const and = Buffer.alloc(rowAnd * size)
  for (let y = 0; y < size; y++) {
    const src = (size - 1 - y) * size * 4
    const dst = y * rowXor
    for (let x = 0; x < size; x++) {
      const s = src + x * 4
      const d = dst + x * 4
      xor[d] = rgba[s + 2]
      xor[d + 1] = rgba[s + 1]
      xor[d + 2] = rgba[s]
      xor[d + 3] = rgba[s + 3]
      if (rgba[s + 3] < 8) and[y * rowAnd + (x >> 3)] |= 0x80 >> (x & 7)
    }
  }
  return Buffer.concat([header, xor, and])
}

function encodeIco(entries) {
  const head = Buffer.alloc(6)
  head.writeUInt16LE(0, 0)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(entries.length, 4)
  const dir = Buffer.alloc(16 * entries.length)
  let offset = head.length + dir.length
  const blobs = []
  entries.forEach((e, i) => {
    const b = i * 16
    dir[b] = e.size >= 256 ? 0 : e.size
    dir[b + 1] = e.size >= 256 ? 0 : e.size
    dir[b + 2] = 0
    dir[b + 3] = 0
    dir.writeUInt16LE(1, b + 4)
    dir.writeUInt16LE(32, b + 6)
    dir.writeUInt32LE(e.data.length, b + 8)
    dir.writeUInt32LE(offset, b + 12)
    offset += e.data.length
    blobs.push(e.data)
  })
  return Buffer.concat([head, dir, ...blobs])
}

// --------------------------------------------------------------------------- main
// 用法：
//   node scripts/make-icons.mjs [源图.png]                  写进 build/ 与 runtime/icons（改项目默认图标）
//   node scripts/make-icons.mjs <源图.png> --out <目录>     只写到指定目录（打包脚本用，不动项目文件）
export function makeIcons(src = null) {
  src ??= decodePng(readFileSync(resolve(root, 'build/yume.png')))
  const sizes = [16, 24, 32, 48, 64, 128, 256]
  const files = {}
  const entries = sizes.map(size => {
    const rgba = size === src.w && size === src.h ? src.rgba : resize(src.rgba, src.w, src.h, size, size)
    if (size !== 48 && size !== 128) {
      files['runtime/icons/app-' + size + '.png'] = encodePng(size, size, rgba)
    }
    return { size, data: encodeDib(size, rgba) }
  })
  files['build/icon.png'] = files['runtime/icons/app-256.png']
  files['build/icon.ico'] = encodeIco(entries)
  return files
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2)
  if (argv[0] === '--prepare-portrait') {
    const data=roundedPortrait(decodePng(readFileSync(argv[1])))
    writeFileSync(resolve(root,'build/yume.png'),data)
    argv.splice(0,2)
  }
  const outIndex = argv.indexOf('--out')
  if (outIndex >= 0 && !argv[outIndex + 1]) throw new Error('--out 缺少目标目录')
  const out = outIndex < 0 ? '' : resolve(argv.splice(outIndex, 2)[1])
  if (argv.length > 1) throw new Error('仅支持一张 PNG 源图')
  const [file] = argv
  const source = file && existsSync(file) ? resolve(file) : file ? resolve(root, file) : ''
  const files = makeIcons(source ? decodePng(readFileSync(source)) : null)
  for (const [name, data] of Object.entries(files)) {
    const target = out ? resolve(out, name.split('/').pop()) : resolve(root, name)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, data)
  }
  console.log((source ? '自定义' : 'YumeChat ') + '图标已生成，包含应用、托盘与安装包的 7 种尺寸。')
}

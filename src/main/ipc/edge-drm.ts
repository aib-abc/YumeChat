/**
 * Edge 在线语音的 Sec-MS-GEC 签名。
 *
 * 2026-10 起微软换了签名：旧版是「Windows 文件时间（5 分钟取整）+ token」的标准 SHA-256，
 * 新版（Sec-MS-GEC-Version 2-…）是一个改过常量的 SHA-256 变体，再拼一个 64 位校验（CS64），
 * 格式「<16 位十六进制>-<64 位十六进制>」。旧签名现在一律 403——这就是「Edge 没有返回音频」的原因。
 *
 * 算法移植自开源实现 rany2/edge-tts（src/edge_tts/drm.py，LGPL-3.0 / GPL-3.0）。
 * Python 里用的是任意精度整数，这里全部按 32 位无符号运算（Math.imul + >>> 0），
 * 结果已用 Python 原实现的输出逐字节核对。
 *
 * 所有魔数都收进 DrmConsts：微软下次如果只是换常量（这是最常见的改法），
 * edge-sign.ts 会从上游源码里自动解析出新常量，不用等 YumeChat 发版。
 */

export interface DrmConsts {
  shaInitial: number[]
  shaState: number[]
  shaSchedule: number[]
  /** SHA-256 的 64 个轮常量 */
  k: number[]
  shaAdj: number
  sigma0Adj: number
  sigma1Adj: number
  cs64Coeff: [number, number][]
  cs64Factor: number
  cs64Adj0: number
  cs64Adj1: number
  /** _cs64_digest 函数体里按出现顺序的 14 个乘数 */
  cs64Mul: number[]
}

export const BUILTIN_CONSTS: DrmConsts = {
  shaInitial: [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19],
  shaState: [0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2],
  shaSchedule: [
    0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6, 0xf0c31573, 0x7058ce4e,
    0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564
  ],
  k: [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
    0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
    0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
    0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ],
  shaAdj: 0xc9dc06a7,
  sigma0Adj: 0x059c0b80,
  sigma1Adj: 0x000b92c0,
  cs64Coeff: [
    [0xe82e91b1, 0xb32700d0],
    [0x44de24c6, 0x88dff51d],
    [0x3beb65bc, 0x29514038],
    [0xc89c5933, 0xb328cbdf],
    [0x8d1ec211, 0xd405b4d5],
    [0x314ef5d5, 0x26e55f3c],
    [0xe92491b1, 0x607801c6],
    [0xf0a5b9d5, 0x82b2c1fb],
    [0x06064cf3, 0xfa51a3da],
    [0xda79fa60, 0x207cc464],
    [0xbed20560, 0x3c3c74f3],
    [0x89f9c9f8, 0xd2d14b61],
    [0x35fa38c6, 0xbb04a2c1],
    [0xcb49e3c6, 0xc5626167]
  ],
  cs64Factor: 0x82893933,
  cs64Adj0: 0xf2f90b1a,
  cs64Adj1: 0x0b1a0000,
  cs64Mul: [
    0xef0569fb, 0xc31713db, 0x76f50f34, 0xc3efea97, 0x1881ce3c, 0x35bd1ec9, 0xcf98b111, 0x87085b9f, 0x12ceb96d, 0x257e1d83,
    0xa27416f5, 0xd38396ff, 0x7c932b89, 0xbfa49f69
  ]
}

/** 检查一组常量形状对不对（从网上解析来的必须先过这一关） */
export function validConsts(c: any): c is DrmConsts {
  const arr = (x: any, n: number): boolean => Array.isArray(x) && x.length === n && x.every((v: any) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff)
  return (
    !!c &&
    arr(c.shaInitial, 8) &&
    arr(c.shaState, 8) &&
    arr(c.shaSchedule, 14) &&
    arr(c.k, 64) &&
    arr(c.cs64Mul, 14) &&
    Array.isArray(c.cs64Coeff) &&
    c.cs64Coeff.length === 14 &&
    c.cs64Coeff.every((p: any) => arr(p, 2)) &&
    [c.shaAdj, c.sigma0Adj, c.sigma1Adj, c.cs64Factor, c.cs64Adj0, c.cs64Adj1].every((v) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff)
  )
}

const WIN_EPOCH = 11644473600

const u32 = (x: number): number => x >>> 0
const mul = (a: number, b: number): number => Math.imul(a, b) >>> 0
const rotr = (x: number, n: number): number => ((x >>> n) | (x << (32 - n))) >>> 0
const rol16 = (x: number): number => ((x << 16) | (x >>> 16)) >>> 0
const sigma0 = (v: number): number => (rotr(v, 7) ^ rotr(v, 18) ^ (v >>> 3)) >>> 0
const sigma1 = (v: number): number => (rotr(v, 17) ^ rotr(v, 19) ^ (v >>> 10)) >>> 0

function expand(words: number[], first = 16): void {
  for (let i = first; i < 64; i++) {
    words.push(u32(sigma1(words[i - 2]) + words[i - 7] + sigma0(words[i - 15]) + words[i - 16]))
  }
}

function rounds(c: DrmConsts, state: number[], words: number[], firstRound = 0): number[] {
  let [a, b, cc, d, e, f, g, h] = state
  const k = firstRound === 14 ? c.k.slice(0, 14).concat([c.shaAdj], c.k.slice(15)) : c.k
  for (let i = firstRound; i < 64; i++) {
    const s1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0
    const ch = (g ^ (e & (f ^ g))) >>> 0
    const t1 = u32(h + s1 + ch + k[i] + words[i])
    const s0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0
    const maj = ((a & b) | (cc & (a | b))) >>> 0
    const t2 = u32(s0 + maj)
    h = g
    g = f
    f = e
    e = u32(d + t1)
    d = cc
    cc = b
    b = a
    a = u32(t1 + t2)
  }
  return [a, b, cc, d, e, f, g, h]
}

function shaInit(c: DrmConsts, data: Uint8Array): number[] {
  const words: number[] = new Array(14).fill(0)
  words.push(((data[0] << 16) | (data[1] << 8) | data[2]) >>> 0)
  words.push(((data[3] << 24) | (data[4] << 16) | (data[5] << 8) | data[6]) >>> 0)
  for (let i = 16; i < 30; i++) {
    let v = c.shaSchedule[i - 16]
    if (i - 2 >= 14) v += i === 16 ? (sigma1(words[i - 2]) ^ c.sigma1Adj) >>> 0 : sigma1(words[i - 2])
    if (i - 7 >= 14) v += words[i - 7]
    if (i - 15 >= 14) v += i === 29 ? (sigma0(words[i - 15]) ^ c.sigma0Adj) >>> 0 : sigma0(words[i - 15])
    words.push(u32(v))
  }
  words.push(u32(sigma1(words[28]) + words[23] + sigma0(words[15]) + words[14] + c.shaAdj - c.k[14]))
  expand(words, 31)
  const working = rounds(c, c.shaState, words, 14)
  return c.shaInitial.map((x, i) => u32(x + working[i]))
}

function shaDigest(c: DrmConsts, data: Uint8Array): Uint8Array {
  if (data.length < 7) throw new Error('token salt must contain at least seven bytes')
  const length = 57 + data.length
  const padLen = (((55 - length) % 64) + 64) % 64
  const tail = data.subarray(7)
  const padded = new Uint8Array(tail.length + 1 + padLen + 8)
  padded.set(tail, 0)
  padded[tail.length] = 0x80
  const bits = length * 8
  const dv = new DataView(padded.buffer)
  dv.setUint32(padded.length - 8, Math.floor(bits / 0x100000000))
  dv.setUint32(padded.length - 4, bits >>> 0)
  let state = shaInit(c, data.subarray(0, 7))
  for (let off = 0; off < padded.length; off += 64) {
    const words: number[] = []
    for (let j = 0; j < 16; j++) words.push(dv.getUint32(off + j * 4))
    expand(words)
    const working = rounds(c, state, words)
    state = state.map((x, i) => u32(x + working[i]))
  }
  const out = new Uint8Array(32)
  const ov = new DataView(out.buffer)
  state.forEach((x, i) => ov.setUint32(i * 4, x))
  return out
}

function wordsLe4Even(data: Uint8Array): number[] {
  const len = Math.ceil(data.length / 4) * 4
  const buf = new Uint8Array(len)
  buf.set(data)
  const dv = new DataView(buf.buffer)
  const words: number[] = []
  for (let i = 0; i < len; i += 4) words.push(dv.getUint32(i, true))
  if (words.length % 2) words.push(0)
  return words
}

function cs64(c: DrmConsts, data: Uint8Array, digest: Uint8Array): [number, number] {
  const M = c.cs64Mul
  const dv = new DataView(digest.buffer, digest.byteOffset, digest.byteLength)
  const keyA = (dv.getUint32(0, true) | 1) >>> 0
  const keyB = (dv.getUint32(4, true) | 1) >>> 0
  const factors = [mul(keyA, c.cs64Factor), mul(keyB, c.cs64Factor)]
  const terms = c.cs64Coeff.map(([coef], i) => mul(coef, factors[i % 2]))
  const offsets = c.cs64Coeff.map(([, off]) => off)
  const withZero = new Uint8Array(data.length + 1)
  withZero.set(data, 1)
  wordsLe4Even(withZero).forEach((word, i) => {
    let term = mul(word, i % 2 === 0 ? keyA : keyB)
    let offset = mul(rol16(word), i % 2 === 0 ? M[0] : M[1])
    if (i === 0) {
      term = u32(term + mul(c.cs64Adj0, factors[0]))
      offset = u32(offset + c.cs64Adj1)
    }
    terms.push(term)
    offsets.push(offset)
  })
  let swapAcc = 0
  let swapLast = 0
  let state = 0
  let acc = 0
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i]
    const y = terms[i + 1]
    let t = rol16(u32(offsets[i] + x))
    let q = mul(t, M[2])
    swapAcc = u32(swapAcc + u32(mul(rol16(q), M[3]) + q))
    t = rol16(u32(offsets[i + 1] + y))
    q = mul(t, M[4])
    swapLast = u32(mul(rol16(q), M[5]) + q)
    swapAcc = u32(swapAcc + swapLast)

    state = u32(mul(state, keyA) + x)
    state = mul(rol16(state), M[6])
    state = mul(rol16(state), M[7])
    state = mul(rol16(state), M[8])
    state = mul(rol16(state), M[9])
    acc = u32(acc + state)
    t = u32(mul(state, keyB) + y)
    t = mul(rol16(t), M[10])
    t = mul(rol16(t), M[11])
    state = mul(rol16(mul(rol16(t), M[12])), M[13])
    acc = u32(acc + state)
  }
  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0]
}

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('').toUpperCase()

/** 本机时钟与微软服务器的偏差（秒）：签名按 5 分钟取整，本机时间偏太多也会 403 */
let clockSkewSeconds = 0

export function nowUnix(): number {
  return Date.now() / 1000 + clockSkewSeconds
}

export function currentSkew(): number {
  return clockSkewSeconds
}

/** Windows 文件时间（100ns 刻度），按 5 分钟取整——先用浮点算再取整，BigInt 整数算会差一点直接 403 */
function windowsTicks(unixSeconds: number): number {
  let ticks = unixSeconds + WIN_EPOCH
  ticks -= ticks % 300
  return Math.round(ticks * 1e7)
}

/** v2 签名；unixSeconds 不传就用当前时间（加上服务器时钟偏差修正） */
export function secMsGecV2(token: string, unixSeconds?: number, c: DrmConsts = BUILTIN_CONSTS): string {
  const data = new TextEncoder().encode(String(windowsTicks(unixSeconds ?? nowUnix())) + token)
  const digest = shaDigest(c, data)
  const [a, b] = cs64(c, data, digest)
  const cs = new Uint8Array(8)
  const dv = new DataView(cs.buffer)
  dv.setUint32(0, a, true)
  dv.setUint32(4, b, true)
  return hex(cs) + '-' + hex(digest)
}

/** v1 签名（标准 SHA-256）：2026-10 之前的版本，作为最后的兜底候选 */
export async function secMsGecV1(token: string, unixSeconds?: number): Promise<string> {
  const { createHash } = await import('node:crypto')
  return createHash('sha256')
    .update(String(windowsTicks(unixSeconds ?? nowUnix())) + token, 'ascii')
    .digest('hex')
    .toUpperCase()
}

export function adjustClockSkew(serverDate: string | null | undefined): boolean {
  const t = serverDate ? Date.parse(serverDate) : NaN
  if (!Number.isFinite(t)) return false
  // 和上游一样：只要服务器时间和我们算的不一样就校正（离 5 分钟边界很近时，偏几十秒也会落到另一个窗口）
  const skew = (t - Date.now()) / 1000
  if (Math.abs(skew - clockSkewSeconds) < 2) return false
  clockSkewSeconds = skew
  return true
}

/** 每次连接一个随机 MUID（新版服务端要求带 muid cookie） */
export function randomMuid(): string {
  const b = new Uint8Array(16)
  for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256)
  return hex(b)
}

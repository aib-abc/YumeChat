import { app } from 'electron'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { netFetch } from '../net-dns'
import { BUILTIN_CONSTS, validConsts, type DrmConsts } from './edge-drm'

/**
 * Edge 语音签名的「自动跟进」。
 *
 * 微软隔一段时间就会改一次在线语音的签名要求（版本号、令牌、签名常量），旧的一律 403。
 * 以前只能等 YumeChat 发新版。现在：
 *
 *   1. 签名所需的一切（令牌、Chromium 版本、Sec-MS-GEC-Version 前缀、地址、请求头、算法里的全部魔数）
 *      都收进一个「签名配置」，存在数据目录的 edge-sign.json；
 *   2. 每天从开源实现 rany2/edge-tts 的源码（GitHub / jsDelivr 镜像 / PyPI 发布包）里**解析**出最新配置
 *      ——只读数据，绝不执行下载来的代码；解析结果要过严格校验（类型、长度、取值范围、只能连微软的语音域名）；
 *   3. 只有上游 drm.py 的「代码结构」和我们移植的那一版完全一致（去掉常量后的指纹相同）时，才采用它的新常量；
 *      结构变了说明算法本身改了，这种情况只能更新软件，会明确提示，而不是瞎试；
 *   4. 新配置先用一个字的试合成验证，成功了才替换；
 *   5. 合成遇到 403 时立刻自愈：校正时钟 → 拉上游新配置 → 换成微软官方公布的最新 Edge 版本号 → 内置配置 → 旧版算法，
 *      哪个能通就用哪个并记下来。
 */

export interface EdgeProfile {
  /** v2 = 2026-10 起的新签名；v1 = 标准 SHA-256（旧版） */
  algo: 'v2' | 'v1'
  token: string
  chromium: string
  /** Sec-MS-GEC-Version 的前缀数字（"2-143.0..." 里的 2） */
  gecPrefix: string
  /** 合成 WebSocket 地址（不含参数） */
  wssBase: string
  /** 音色列表地址（不含参数） */
  voicesUrl: string
  /** WebSocket 握手头（不含 Cookie） */
  headers: Record<string, string>
  consts: DrmConsts
  /** builtin / upstream:<来源> / edge-api */
  source: string
  /** 上游源码的版本或提交信息（显示用） */
  upstream: string
  fetchedAt: number
  /** 最近一次用它合成成功的时间 */
  verifiedAt: number
}

/** 我们移植的那一版 drm.py 的结构指纹（去掉注释 / 文档串 / 十六进制常量 / 空白后的 SHA-256） */
export const DRM_FINGERPRINT = 'd79f3a9db1732b080d60ecc0b216165aa6a608c486d79abe96f93a7504ecccf0'

const SPEECH_HOST = 'speech.platform.bing.com'

function builtinHeaders(major: string): Record<string, string> {
  return {
    Pragma: 'no-cache',
    'Cache-Control': 'no-cache',
    Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
    'Sec-WebSocket-Version': '13',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + major + '.0.0.0 Safari/537.36 Edg/' + major + '.0.0.0',
    'Accept-Encoding': 'gzip, deflate, br, zstd',
    'Accept-Language': 'en-US,en;q=0.9'
  }
}

export const BUILTIN_PROFILE: EdgeProfile = {
  algo: 'v2',
  token: '6A5AA1D4EAFF4E9FB37E23D68491D6F4',
  chromium: '143.0.3650.75',
  gecPrefix: '2',
  wssBase: 'wss://' + SPEECH_HOST + '/consumer/speech/synthesize/readaloud/edge/v1',
  voicesUrl: 'https://' + SPEECH_HOST + '/consumer/speech/synthesize/readaloud/voices/list',
  headers: builtinHeaders('143'),
  consts: BUILTIN_CONSTS,
  source: 'builtin',
  upstream: 'edge-tts（2026-10 移植）',
  fetchedAt: 0,
  verifiedAt: 0
}

// ------------------------------------------------------------------ 存取
let cached: EdgeProfile | null = null

function file(): string {
  return join(app.getPath('userData'), 'edge-sign.json')
}

/** 校验一份签名配置（从磁盘或网络来的都要过） */
export function validProfile(p: any): p is EdgeProfile {
  if (!p || (p.algo !== 'v2' && p.algo !== 'v1')) return false
  if (!/^[0-9A-F]{32}$/i.test(String(p.token || ''))) return false
  if (!/^\d{2,4}\.\d+\.\d+\.\d+$/.test(String(p.chromium || ''))) return false
  if (!/^\d$/.test(String(p.gecPrefix || ''))) return false
  for (const u of [p.wssBase, p.voicesUrl]) {
    let url: URL
    try {
      url = new URL(String(u))
    } catch {
      return false
    }
    // 只允许连微软的语音服务，配置被篡改也不可能把请求发到别处
    if (url.hostname !== SPEECH_HOST || url.search || url.hash) return false
  }
  if (!String(p.wssBase).startsWith('wss://') || !String(p.voicesUrl).startsWith('https://')) return false
  if (!p.headers || typeof p.headers !== 'object') return false
  for (const [k, v] of Object.entries(p.headers)) {
    if (!SAFE_HEADER.test(k) || typeof v !== 'string' || !/^[\x20-\x7e]{0,400}$/.test(v)) return false
  }
  return validConsts(p.consts)
}

/** 允许出现的握手头（上游加了别的头也只认这些，防止被注入 Cookie / Host 之类） */
const SAFE_HEADER = /^(Pragma|Cache-Control|Origin|Sec-WebSocket-Version|User-Agent|Accept-Encoding|Accept-Language|Accept|Sec-CH-UA(-Mobile|-Platform)?|Sec-Fetch-(Site|Mode|Dest))$/i

export function getProfile(): EdgeProfile {
  if (cached) return cached
  try {
    const j = JSON.parse(readFileSync(file(), 'utf-8').replace(/^﻿/, ''))
    if (validProfile(j)) {
      cached = j
      return j
    }
  } catch {
    /* 没有或损坏：用内置 */
  }
  cached = { ...BUILTIN_PROFILE }
  return cached
}

function saveProfile(p: EdgeProfile): void {
  cached = p
  try {
    writeFileSync(file(), JSON.stringify(p, null, 2), 'utf-8')
  } catch {
    /* ignore */
  }
}

/** 合成成功：记下这份配置是好的 */
export function markProfileVerified(p: EdgeProfile): void {
  const cur = getProfile()
  if (sameProfile(cur, p)) {
    if (Date.now() - cur.verifiedAt > 3600 * 1000) saveProfile({ ...cur, verifiedAt: Date.now() })
    return
  }
  saveProfile({ ...p, verifiedAt: Date.now() })
}

export function sameProfile(a: EdgeProfile, b: EdgeProfile): boolean {
  return (
    a.algo === b.algo &&
    a.token === b.token &&
    a.chromium === b.chromium &&
    a.gecPrefix === b.gecPrefix &&
    a.wssBase === b.wssBase &&
    JSON.stringify(a.headers) === JSON.stringify(b.headers) &&
    JSON.stringify(a.consts) === JSON.stringify(b.consts)
  )
}

// ------------------------------------------------------------------ 解析上游源码（只读数据）
export function drmFingerprint(src: string): string {
  const norm = src
    .replace(/"""[\s\S]*?"""/g, '')
    .replace(/#[^\n]*/g, '')
    .replace(/0x[0-9a-fA-F]+/g, 'H')
    .replace(/\s+/g, '')
  return createHash('sha256').update(norm).digest('hex')
}

function hexList(src: string, name: string): number[] | null {
  const m = new RegExp('^' + name + '\\s*=\\s*\\(([\\s\\S]*?)\\)\\s*$', 'm').exec(src)
  if (!m) return null
  const hx = m[1].match(/0x[0-9A-Fa-f]+/g)
  return hx ? hx.map((h) => parseInt(h, 16) >>> 0) : null
}

function hexOne(src: string, name: string): number | null {
  const m = new RegExp('^' + name + '\\s*=\\s*(0x[0-9A-Fa-f]+)\\s*$', 'm').exec(src)
  return m ? parseInt(m[1], 16) >>> 0 : null
}

/** 从 drm.py 解析全部常量；结构指纹不对时返回 null（算法本身变了，不能硬套） */
export function parseDrm(src: string): { consts: DrmConsts | null; fingerprint: string } {
  const fingerprint = drmFingerprint(src)
  if (fingerprint !== DRM_FINGERPRINT) return { consts: null, fingerprint }
  const pairs = hexList(src, '_CS64_COEFFICIENTS')
  const body = /def _cs64_digest[\s\S]*?\n(?=def |@|\S)/.exec(src)?.[0] || ''
  const mulHex = (body.match(/0x[0-9A-Fa-f]+/g) || []).map((h) => parseInt(h, 16) >>> 0)
  const consts: any = {
    shaInitial: hexList(src, '_SHA256_INITIAL'),
    shaState: hexList(src, '_SHA256_STATE'),
    shaSchedule: hexList(src, '_SHA256_SCHEDULE'),
    k: hexList(src, '_SHA256_ROUND_CONSTANTS'),
    shaAdj: hexOne(src, '_SHA256_ADJUSTMENT'),
    sigma0Adj: hexOne(src, '_SHA256_SIGMA0_ADJUSTMENT'),
    sigma1Adj: hexOne(src, '_SHA256_SIGMA1_ADJUSTMENT'),
    cs64Coeff: pairs && pairs.length === 28 ? Array.from({ length: 14 }, (_, i) => [pairs[i * 2], pairs[i * 2 + 1]]) : null,
    cs64Factor: hexOne(src, '_CS64_FACTOR'),
    cs64Adj0: hexOne(src, '_CS64_ADJUSTMENT0'),
    cs64Adj1: hexOne(src, '_CS64_ADJUSTMENT1'),
    cs64Mul: mulHex
  }
  return { consts: validConsts(consts) ? consts : null, fingerprint }
}

function pyString(src: string, name: string): string {
  const m = new RegExp('^' + name + '\\s*=\\s*f?"([^"\\n]*)"', 'm').exec(src)
  return m ? m[1] : ''
}

/** 解析 Python 字典字面量里 "键": "值" / f"值" 的拼接（只认字符串，花括号变量只认 Chromium 版本） */
function pyDict(src: string, name: string, vars: Record<string, string>): Record<string, string> {
  const m = new RegExp('^' + name + '\\s*=\\s*\\{([\\s\\S]*?)\\n\\}', 'm').exec(src)
  const out: Record<string, string> = {}
  if (!m) return out
  const re = /"([A-Za-z-]+)"\s*:\s*((?:f?(?:"[^"\n]*"|'[^'\n]*')\s*)+),?/g
  let e: RegExpExecArray | null
  while ((e = re.exec(m[1]))) {
    const parts = e[2].match(/f?("[^"\n]*"|'[^'\n]*')/g) || []
    let v = parts.map((p) => p.replace(/^f/, '').slice(1, -1)).join('')
    v = v.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : '{' + k + '}'))
    if (!/\{/.test(v)) out[e[1]] = v
  }
  return out
}

/** 从 constants.py 解析令牌、版本、地址、握手头 */
export function parseConstants(src: string): Partial<EdgeProfile> | null {
  const token = pyString(src, 'TRUSTED_CLIENT_TOKEN')
  const chromium = pyString(src, 'CHROMIUM_FULL_VERSION')
  if (!/^[0-9A-F]{32}$/i.test(token) || !/^\d+\.\d+\.\d+\.\d+$/.test(chromium)) return null
  const major = chromium.split('.')[0]
  const gecTpl = pyString(src, 'SEC_MS_GEC_VERSION')
  const gecPrefix = /^(\d)-\{CHROMIUM_FULL_VERSION\}$/.exec(gecTpl)?.[1] || ''
  const base = pyString(src, 'BASE_URL').replace(/\{\w+\}/g, '')
  const wssTpl = pyString(src, 'WSS_URL')
  const voiceTpl = pyString(src, 'VOICE_LIST')
  const fill = (t: string): string => t.replace('{BASE_URL}', base).replace(/\?.*$/, '')
  const vars = { CHROMIUM_MAJOR_VERSION: major, CHROMIUM_FULL_VERSION: chromium }
  const headers = { ...pyDict(src, 'WSS_HEADERS', vars), ...pyDict(src, 'BASE_HEADERS', vars) }
  return {
    token: token.toUpperCase(),
    chromium,
    gecPrefix,
    wssBase: wssTpl ? fill(wssTpl) : '',
    voicesUrl: voiceTpl ? fill(voiceTpl) : '',
    headers
  }
}

// ------------------------------------------------------------------ 拉取上游
const GH_FILES = (f: string): string[] => [
  'https://cdn.jsdelivr.net/gh/rany2/edge-tts@master/src/edge_tts/' + f,
  'https://fastly.jsdelivr.net/gh/rany2/edge-tts@master/src/edge_tts/' + f,
  'https://raw.githubusercontent.com/rany2/edge-tts/master/src/edge_tts/' + f
]

async function getText(url: string, ms = 15000): Promise<string> {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), ms)
  try {
    const res = await netFetch(url, { signal: ctl.signal })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    return await res.text()
  } finally {
    clearTimeout(t)
  }
}

async function getBytes(url: string, ms = 20000): Promise<Buffer> {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), ms)
  try {
    const res = await netFetch(url, { signal: ctl.signal })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    return Buffer.from(await res.arrayBuffer())
  } finally {
    clearTimeout(t)
  }
}

/** 从 PyPI 的发布包（sdist .tar.gz）里取出 drm.py / constants.py（纯文本读取，不解包到磁盘） */
function filesFromSdist(tgz: Buffer): Record<string, string> {
  const tar = gunzipSync(tgz)
  const out: Record<string, string> = {}
  let off = 0
  while (off + 512 <= tar.length) {
    const name = tar.subarray(off, off + 100).toString('utf8').replace(/\0.*$/s, '')
    if (!name) break
    const prefix = tar.subarray(off + 345, off + 500).toString('utf8').replace(/\0.*$/s, '')
    const size = parseInt(tar.subarray(off + 124, off + 136).toString('utf8').replace(/\0.*$/s, '').trim() || '0', 8) || 0
    const full = (prefix ? prefix + '/' : '') + name
    const m = /src\/edge_tts\/(drm|constants)\.py$/.exec(full)
    if (m) out[m[1] + '.py'] = tar.subarray(off + 512, off + 512 + size).toString('utf8')
    off += 512 + Math.ceil(size / 512) * 512
  }
  return out
}

async function fromPypi(): Promise<{ files: Record<string, string>; label: string }> {
  const errors: string[] = []
  // 官方 JSON API；连不上时用清华镜像的 simple 索引
  try {
    const j = JSON.parse(await getText('https://pypi.org/pypi/edge-tts/json'))
    const ver = String(j?.info?.version || '')
    const sd = (j?.urls || []).find((u: any) => u?.packagetype === 'sdist' && /^https:\/\/files\.pythonhosted\.org\//.test(String(u?.url)))
    if (sd) return { files: filesFromSdist(await getBytes(sd.url)), label: 'PyPI edge-tts ' + ver }
    errors.push('pypi.org 没有 sdist')
  } catch (e: any) {
    errors.push('pypi.org ' + String(e?.message || e))
  }
  try {
    const base = 'https://pypi.tuna.tsinghua.edu.cn/simple/edge-tts/'
    const html = await getText(base)
    const links = Array.from(html.matchAll(/href="([^"]+edge_tts-(\d+(?:\.\d+)+)\.tar\.gz[^"]*)"/g))
    links.sort((a, b) => a[2].split('.').map(Number).reduce((s, x, i) => s || x - Number(b[2].split('.')[i] || 0), 0))
    const last = links[links.length - 1]
    if (last) {
      const u = new URL(last[1], base).toString()
      if (/^https:\/\/pypi\.tuna\.tsinghua\.edu\.cn\//.test(u)) return { files: filesFromSdist(await getBytes(u)), label: '清华 PyPI 镜像 edge-tts ' + last[2] }
    }
    errors.push('清华镜像没有找到发布包')
  } catch (e: any) {
    errors.push('清华镜像 ' + String(e?.message || e))
  }
  throw new Error(errors.join('；'))
}

export interface UpstreamResult {
  profile: EdgeProfile | null
  label: string
  /** 上游算法结构变了：常量不能直接套用，需要更新软件 */
  structureChanged: boolean
  error: string
}

/** 拉上游源码并解析出一份完整的签名配置（失败返回原因） */
export async function fetchUpstream(): Promise<UpstreamResult> {
  const errors: string[] = []
  let files: Record<string, string> | null = null
  let label = ''
  for (let i = 0; i < 3 && !files; i++) {
    try {
      const [drm, constants] = await Promise.all([getText(GH_FILES('drm.py')[i]), getText(GH_FILES('constants.py')[i])])
      files = { 'drm.py': drm, 'constants.py': constants }
      label = 'GitHub master（' + new URL(GH_FILES('drm.py')[i]).hostname + '）'
    } catch (e: any) {
      errors.push(new URL(GH_FILES('drm.py')[i]).hostname + ' ' + String(e?.message || e))
    }
  }
  if (!files) {
    try {
      const r = await fromPypi()
      files = r.files
      label = r.label
    } catch (e: any) {
      errors.push(String(e?.message || e))
    }
  }
  if (!files || !files['drm.py'] || !files['constants.py']) {
    return { profile: null, label: '', structureChanged: false, error: '拉取上游失败：' + errors.join('；') }
  }
  const { consts, fingerprint } = parseDrm(files['drm.py'])
  const c = parseConstants(files['constants.py'])
  if (!consts) {
    return {
      profile: null,
      label,
      structureChanged: fingerprint !== DRM_FINGERPRINT,
      error: fingerprint !== DRM_FINGERPRINT ? '上游的签名算法结构改了（不只是换常量），需要更新 YumeChat' : 'drm.py 常量解析失败'
    }
  }
  if (!c) return { profile: null, label, structureChanged: false, error: 'constants.py 解析失败' }
  const cur = getProfile()
  const p: EdgeProfile = {
    algo: 'v2',
    token: c.token || cur.token,
    chromium: c.chromium || cur.chromium,
    gecPrefix: c.gecPrefix || cur.gecPrefix,
    wssBase: c.wssBase || cur.wssBase,
    voicesUrl: c.voicesUrl || cur.voicesUrl,
    headers: c.headers && Object.keys(c.headers).length >= 4 ? c.headers : builtinHeaders((c.chromium || cur.chromium).split('.')[0]),
    consts,
    source: 'upstream',
    upstream: label,
    fetchedAt: Date.now(),
    verifiedAt: 0
  }
  return validProfile(p) ? { profile: p, label, structureChanged: false, error: '' } : { profile: null, label, structureChanged: false, error: '上游配置没通过校验' }
}

/** 微软官方公布的最新稳定版 Edge 版本号（edgeupdates.microsoft.com，纯数据） */
export async function latestEdgeVersion(): Promise<string> {
  try {
    const arr = JSON.parse(await getText('https://edgeupdates.microsoft.com/api/products?view=enterprise', 15000))
    const stable = (Array.isArray(arr) ? arr : []).find((p: any) => String(p?.Product).toLowerCase() === 'stable')
    const vers = (stable?.Releases || [])
      .filter((r: any) => r?.Platform === 'Windows' && r?.Architecture === 'x64' && /^\d+\.\d+\.\d+\.\d+$/.test(String(r?.ProductVersion)))
      .map((r: any) => String(r.ProductVersion))
    vers.sort((a: string, b: string) => {
      const x = a.split('.').map(Number)
      const y = b.split('.').map(Number)
      for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return y[i] - x[i]
      return 0
    })
    return vers[0] || ''
  } catch {
    return ''
  }
}

// ------------------------------------------------------------------ 自愈 / 定时维护
export interface SignStatus {
  profile: { algo: string; chromium: string; gecPrefix: string; source: string; upstream: string; fetchedAt: number; verifiedAt: number }
  lastCheckAt: number
  lastCheck: string
  lastHealAt: number
  lastHeal: string
}

const status = { lastCheckAt: 0, lastCheck: '', lastHealAt: 0, lastHeal: '' }

export function signStatus(): SignStatus {
  const p = getProfile()
  return {
    profile: { algo: p.algo, chromium: p.chromium, gecPrefix: p.gecPrefix, source: p.source, upstream: p.upstream, fetchedAt: p.fetchedAt, verifiedAt: p.verifiedAt },
    ...status
  }
}

/** 试一份配置能不能用（由 edge.ts 注入：用它合成一个字） */
type Probe = (p: EdgeProfile) => Promise<boolean>
let probe: Probe | null = null
export function setSignProbe(fn: Probe): void {
  probe = fn
}

let healing: Promise<boolean> | null = null

/**
 * 签名被拒（403）时自愈：按顺序试几种候选配置，第一个能合成的保存下来。
 * 自动触发时 10 分钟内只试一次（避免一直失败时疯狂请求）；用户在设置里点「立即检查」时不限。
 */
export function healSignature(force = false): Promise<boolean> {
  if (healing) return healing
  if (!force && Date.now() - status.lastHealAt < 10 * 60 * 1000) return Promise.resolve(false)
  healing = (async () => {
    status.lastHealAt = Date.now()
    if (!probe) return false
    const cur = getProfile()
    const tried: string[] = []
    const attempt = async (label: string, p: EdgeProfile | null): Promise<boolean> => {
      if (!p || !validProfile(p)) return false
      if (tried.some((t) => t === JSON.stringify([p.algo, p.token, p.chromium, p.gecPrefix, p.consts.cs64Factor, p.consts.shaAdj]))) return false
      tried.push(JSON.stringify([p.algo, p.token, p.chromium, p.gecPrefix, p.consts.cs64Factor, p.consts.shaAdj]))
      const ok = await probe!(p).catch(() => false)
      if (ok) {
        saveProfile({ ...p, verifiedAt: Date.now() })
        status.lastHeal = '已自动修复：改用' + label
      }
      return ok
    }
    const up = await fetchUpstream()
    if (await attempt('上游最新配置（' + up.label + '）', up.profile)) return true
    const edge = await latestEdgeVersion()
    if (edge) {
      if (await attempt('最新 Edge 版本号 ' + edge, { ...cur, chromium: edge, headers: { ...cur.headers, 'User-Agent': builtinHeaders(edge.split('.')[0])['User-Agent'] }, source: 'edge-api' })) return true
      if (up.profile && (await attempt('上游配置 + 最新 Edge 版本号', { ...up.profile, chromium: edge, headers: { ...up.profile.headers, 'User-Agent': builtinHeaders(edge.split('.')[0])['User-Agent'] }, source: 'edge-api' }))) return true
    }
    if (await attempt('内置配置', { ...BUILTIN_PROFILE })) return true
    if (await attempt('旧版签名算法', { ...BUILTIN_PROFILE, algo: 'v1', gecPrefix: '1', source: 'builtin-v1' })) return true
    status.lastHeal = up.structureChanged
      ? '微软改了签名算法的结构，自动跟进不了：请更新 YumeChat（或先改用 GPT-SoVITS 语音）'
      : '自动修复没成功：' + (up.error || '所有候选配置都被拒绝') + '（多半是网络连不上微软语音服务，或微软又改了协议）'
    return false
  })().finally(() => {
    healing = null
  })
  return healing
}

/**
 * 定时检查：上游配置和当前不一样就先试合成一个字，能用才换。
 * 当前配置照常能用、上游的新配置反而不行时，保持当前不动。
 */
export async function checkSignUpdate(): Promise<string> {
  status.lastCheckAt = Date.now()
  const up = await fetchUpstream()
  if (!up.profile) {
    status.lastCheck = up.error
    return status.lastCheck
  }
  const cur = getProfile()
  if (sameProfile(cur, up.profile)) {
    status.lastCheck = '签名配置已是最新（' + up.label + '）'
    if (cur.source === 'builtin') saveProfile({ ...cur, upstream: up.label, fetchedAt: Date.now() })
    return status.lastCheck
  }
  const ok = probe ? await probe(up.profile).catch(() => false) : false
  if (ok) {
    saveProfile({ ...up.profile, verifiedAt: Date.now() })
    status.lastCheck = '已更新签名配置（' + up.label + '，Chromium ' + up.profile.chromium + '）'
  } else {
    status.lastCheck = '上游有新配置（' + up.label + '），但试合成没通过，继续用当前配置'
  }
  return status.lastCheck
}

let timer: NodeJS.Timeout | null = null
export function startEdgeSignMaintenance(): void {
  setTimeout(() => void checkSignUpdate().catch(() => undefined), 90 * 1000)
  if (timer) clearInterval(timer)
  timer = setInterval(() => void checkSignUpdate().catch(() => undefined), 24 * 3600 * 1000)
}

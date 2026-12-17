/**
 * Edge 神经语音（微软 Edge 浏览器内置的那套在线 TTS）。
 *
 * 为什么选它当「其它 TTS」：不要 API Key、不装本地模型、开箱即用，
 * 中文音色质量接近商用，几十种语音，首包三百毫秒左右。
 *
 * 协议实录（踩坑记录，别改）：
 *  - 必须带 Sec-MS-GEC 签名：Windows 文件时间按 5 分钟取整后拼 token 再算摘要，
 *    且要**先用浮点算再取整**，用 BigInt 整数运算会丢精度直接 403。
 *  - Sec-MS-GEC-Version 要写成 `<前缀>-<完整版本号>`（2026-10 起前缀是 2），漏掉前缀也是 403。
 *  - URL 参数名是 TrustedClientToken（首字母大写）。
 *  - **服务端只认 MP3 输出**：请求 raw-24khz-16bit-mono-pcm 会被以
 *    code=1007（invalid payload）直接掐断，别问我怎么知道的。
 *    所以这里固定要 audio-24khz-48kbitrate-mono-mp3，落盘 .mp3 交给播放端解码。
 *
 * 令牌、版本号、签名常量、握手头都在「签名配置」里（edge-sign.ts），会自动跟进微软的改动：
 * 被拒（403）时先校正时钟，再按上游最新配置等候选自愈；每天也会检查一次。
 */
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { netFetch, robustLookup } from '../net-dns'
import { adjustClockSkew, randomMuid, secMsGecV1, secMsGecV2 } from './edge-drm'
import { getProfile, healSignature, markProfileVerified, setSignProbe, type EdgeProfile } from './edge-sign'

const OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3'

export interface EdgeVoice {
  name: string
  shortName: string
  gender: string
  locale: string
}

export interface EdgeSynthOptions {
  text: string
  voice: string
  /** 语速百分比，-100 ~ 100 */
  rate?: number
  /** 音调 */
  pitch?: number
  timeoutMs?: number
}

export interface EdgeSynthResult {
  ok: boolean
  mp3: Buffer
  duration: number
  ms: number
  firstChunkMs: number
  error?: string
  /** 握手被拒时的 HTTP 状态码 */
  status?: number
  /** 这次失败后已按服务器时间校正了时钟（值得马上重试一次） */
  skewFixed?: boolean
}

/** 当前配置下的签名（自检里显示前几位用） */
export async function secMsGec(p: EdgeProfile = getProfile()): Promise<string> {
  return p.algo === 'v1' ? secMsGecV1(p.token) : secMsGecV2(p.token, undefined, p.consts)
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function connectId(): string {
  return randomUUID().replace(/-/g, '')
}

async function buildUrl(p: EdgeProfile): Promise<string> {
  return (
    p.wssBase +
    '?TrustedClientToken=' + p.token +
    '&ConnectionId=' + connectId() +
    '&Sec-MS-GEC=' + (await secMsGec(p)) +
    '&Sec-MS-GEC-Version=' + p.gecPrefix + '-' + p.chromium
  )
}

async function loadWs(): Promise<any> {
  // 变量路径：避免打包器静态解析这个可选依赖
  const spec = 'w' + 's'
  const mod: any = await import(/* @vite-ignore */ spec)
  return mod.default || mod
}

function buildSsml(o: EdgeSynthOptions): string {
  const rate = o.rate ?? 0
  const pitch = o.pitch ?? 0
  const pct = (v: number): string => (v >= 0 ? '+' : '') + v + '%'
  return (
    "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>" +
    "<voice name='" + o.voice + "'>" +
    "<prosody pitch='" + (pitch >= 0 ? '+' : '') + pitch + "Hz' rate='" + pct(rate) + "' volume='+0%'>" +
    escapeXml(o.text) +
    '</prosody></voice></speak>'
  )
}

function ssmlFrame(requestId: string, ssml: string): string {
  const stamp = new Date().toISOString()
  return (
    'X-RequestId:' + requestId + '\r\n' +
    'Content-Type:application/ssml+xml\r\n' +
    'X-Timestamp:' + stamp + 'Z\r\n' +
    'Path:ssml\r\n\r\n' +
    ssml
  )
}

function configFrame(): string {
  const stamp = new Date().toISOString()
  const body = JSON.stringify({
    context: {
      synthesis: {
        audio: {
          metadataoptions: { sentenceBoundaryEnabled: false, wordBoundaryEnabled: false },
          outputFormat: OUTPUT_FORMAT
        }
      }
    }
  })
  return (
    'X-Timestamp:' + stamp + '\r\n' +
    'Content-Type:application/json; charset=utf-8\r\n' +
    'Path:speech.config\r\n\r\n' +
    body
  )
}

function toStr(d: any): string {
  if (typeof d === 'string') return d
  if (Buffer.isBuffer(d)) return d.toString('utf-8')
  if (Array.isArray(d)) return Buffer.concat(d).toString('utf-8')
  return String(d)
}

/**
 * 合成一段文本，返回 MP3 字节。
 *
 * 被拒（403）时：
 *   1. 服务器时间和本机差得多（签名按 5 分钟取整）→ 按服务器的 Date 校正一次再试；
 *   2. 还是被拒 → 签名配置可能过期了：自愈（拉上游最新配置 / 最新 Edge 版本号 / 内置 / 旧算法，逐个试），
 *      修好了用新配置再合成一次。用户几乎感觉不到，只是这一句慢了几秒。
 */
export async function edgeSynthesize(o: EdgeSynthOptions): Promise<EdgeSynthResult> {
  let p = getProfile()
  let r = await synthOnce(o, p)
  if (!r.ok && r.skewFixed) r = await synthOnce(o, p)
  if (!r.ok && r.status === 403) {
    if (await healSignature()) {
      p = getProfile()
      r = await synthOnce(o, p)
    }
  }
  if (r.ok) markProfileVerified(p)
  return r
}

// 自愈 / 定时检查时，用「合成一个字」来验证候选配置
setSignProbe(async (p) => {
  let r = await synthOnce({ text: '好', voice: 'zh-CN-XiaoxiaoNeural', timeoutMs: 12000 }, p)
  if (!r.ok && r.skewFixed) r = await synthOnce({ text: '好', voice: 'zh-CN-XiaoxiaoNeural', timeoutMs: 12000 }, p)
  return r.ok
})

async function synthOnce(o: EdgeSynthOptions, p: EdgeProfile): Promise<EdgeSynthResult> {
  const t0 = Date.now()
  const text = (o.text || '').trim()
  const fail = (error: string, extra: Partial<EdgeSynthResult> = {}): EdgeSynthResult => ({
    ok: false,
    mp3: Buffer.alloc(0),
    duration: 0,
    ms: Date.now() - t0,
    firstChunkMs: 0,
    error,
    ...extra
  })
  if (!text) return fail('空文本')

  let Ctor: any
  try {
    Ctor = (globalThis as any).WebSocket || (await loadWs())
  } catch (e: any) {
    return fail('WebSocket 不可用：' + String(e?.message || e))
  }

  const url = await buildUrl(p)
  return new Promise<EdgeSynthResult>((done) => {
    const chunks: Buffer[] = []
    let settled = false
    let firstChunkMs = 0

    const ws = new Ctor(url, {
      // 系统 DNS 解析不了 speech.platform.bing.com 时改问公共 DNS（见 net-dns.ts）
      lookup: robustLookup,
      headers: {
        ...p.headers,
        // 新版服务端要求带一个随机 MUID cookie
        Cookie: 'muid=' + randomMuid() + ';'
      }
    })
    // 握手被拒（403 等）：读一下服务器时间，偏差大就校正后让上层重试
    if (typeof ws.on === 'function') {
      ws.on('unexpected-response', (_req: any, res: any) => {
        const status = Number(res?.statusCode) || 0
        const fixed = status === 403 && adjustClockSkew(res?.headers?.date)
        try {
          res?.resume?.()
        } catch {
          /* ignore */
        }
        finish(
          fail('HTTP ' + (status || '?') + (fixed ? '（时钟已校正，重试）' : status === 403 ? '（签名被拒，正在自动更新签名配置）' : ''), {
            status,
            skewFixed: fixed
          })
        )
      })
    }

    const finish = (r: EdgeSynthResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        ws.close()
      } catch {
        /* ignore */
      }
      done(r)
    }

    const timer = setTimeout(() => finish(fail('合成超时')), Math.max(5000, o.timeoutMs || 30000))

    ws.on('open', () => {
      ws.send(configFrame())
      ws.send(ssmlFrame(connectId(), buildSsml({ ...o, text })))
    })

    ws.on('message', (data: any, isBinary: boolean) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data)
        if (buf.length < 2) return
        const headerLen = buf.readUInt16BE(0)
        const payload = buf.subarray(2 + headerLen)
        if (!payload.length) return
        if (!firstChunkMs) firstChunkMs = Date.now() - t0
        chunks.push(Buffer.from(payload))
        return
      }
      if (toStr(data).includes('Path:turn.end')) {
        const mp3 = Buffer.concat(chunks)
        if (!mp3.length) {
          finish(fail('服务端没有返回音频'))
          return
        }
        // 48kbps CBR：时长 = 字节数 * 8 / 48000
        finish({
          ok: true,
          mp3,
          duration: (mp3.length * 8) / 48000,
          ms: Date.now() - t0,
          firstChunkMs
        })
      }
    })

    ws.on('error', (e: any) => finish(fail(String(e?.message || e))))
    ws.on('close', (code: number) => {
      if (settled) return
      const mp3 = Buffer.concat(chunks)
      if (mp3.length) {
        finish({ ok: true, mp3, duration: (mp3.length * 8) / 48000, ms: Date.now() - t0, firstChunkMs })
      } else {
        finish(fail('连接被服务端关闭（code=' + code + '）'))
      }
    })
  })
}

/** 合成并直接写盘 */
export function edgeSynthToFile(o: EdgeSynthOptions, file: string): Promise<EdgeSynthResult> {
  return edgeSynthesize(o).then((r) => {
    if (r.ok) {
      try {
        writeFileSync(file, r.mp3)
      } catch (e: any) {
        return { ...r, ok: false, error: '写文件失败：' + String(e?.message || e) }
      }
    }
    return r
  })
}

/** 内置音色（离线可用，在线列表拉不到时用它） */
export const EDGE_BUILTIN_VOICES: EdgeVoice[] = [
  { name: '晓晓 · 温柔女声', shortName: 'zh-CN-XiaoxiaoNeural', gender: 'Female', locale: 'zh-CN' },
  { name: '晓伊 · 少女', shortName: 'zh-CN-XiaoyiNeural', gender: 'Female', locale: 'zh-CN' },
  { name: '云希 · 青年男声', shortName: 'zh-CN-YunxiNeural', gender: 'Male', locale: 'zh-CN' },
  { name: '云健 · 沉稳男声', shortName: 'zh-CN-YunjianNeural', gender: 'Male', locale: 'zh-CN' },
  { name: '云扬 · 解说男声', shortName: 'zh-CN-YunyangNeural', gender: 'Male', locale: 'zh-CN' },
  { name: '小北 · 东北腔', shortName: 'zh-CN-liaoning-XiaobeiNeural', gender: 'Female', locale: 'zh-CN-liaoning' },
  { name: '小妮 · 陕西腔', shortName: 'zh-CN-shaanxi-XiaoniNeural', gender: 'Female', locale: 'zh-CN-shaanxi' },
  { name: '七海 · 日语女声', shortName: 'ja-JP-NanamiNeural', gender: 'Female', locale: 'ja-JP' },
  { name: '圭 · 日语男声', shortName: 'ja-JP-KeitaNeural', gender: 'Male', locale: 'ja-JP' },
  { name: 'Aria · 英语女声', shortName: 'en-US-AriaNeural', gender: 'Female', locale: 'en-US' },
  { name: 'Guy · 英语男声', shortName: 'en-US-GuyNeural', gender: 'Male', locale: 'en-US' }
]

/** 在线拉取完整音色表，失败退回内置 */
export async function listEdgeVoices(): Promise<EdgeVoice[]> {
  try {
    const p = getProfile()
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), 15000)
    // 走 Chromium 网络栈（系统代理 + DNS 兜底），和合成用同一份配置里的版本号
    const res = await netFetch(p.voicesUrl + '?trustedclienttoken=' + p.token, {
      signal: ctl.signal,
      headers: { 'User-Agent': p.headers['User-Agent'] || '' }
    })
    clearTimeout(t)
    if (!res.ok) return EDGE_BUILTIN_VOICES
    const arr = (await res.json()) as any[]
    const list = (Array.isArray(arr) ? arr : [])
      .filter((v) => v && v.ShortName)
      .map((v) => ({
        name: String(v.FriendlyName || v.ShortName),
        shortName: String(v.ShortName),
        gender: String(v.Gender || ''),
        locale: String(v.Locale || '')
      }))
    return list.length ? list : EDGE_BUILTIN_VOICES
  } catch {
    return EDGE_BUILTIN_VOICES
  }
}

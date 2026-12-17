/**
 * 与 Electron 无关的音频工具，主进程与测试共用。
 */

/** 解析 WAV 头得到时长（秒）。遍历 RIFF chunk，兼容带 LIST/fact 等附加块的文件。 */
export function wavDuration(buf: Uint8Array): number {
  try {
    if (buf.length < 44) return 0
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    const ascii = (o: number, n: number): string => {
      let s = ''
      for (let i = 0; i < n; i++) s += String.fromCharCode(buf[o + i])
      return s
    }
    if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') return 0

    let offset = 12
    let byteRate = 0
    let channels = 0
    let bits = 0
    let rate = 0
    let dataSize = 0

    while (offset + 8 <= buf.length) {
      const id = ascii(offset, 4)
      const size = dv.getUint32(offset + 4, true)
      const body = offset + 8
      if (id === 'fmt ') {
        channels = dv.getUint16(body + 2, true)
        rate = dv.getUint32(body + 4, true)
        byteRate = dv.getUint32(body + 8, true)
        bits = dv.getUint16(body + 14, true)
      } else if (id === 'data') {
        dataSize = size > 0 && body + size <= buf.length ? size : buf.length - body
        break
      }
      offset = body + size + (size % 2)
    }

    if (!byteRate && rate && channels && bits) byteRate = (rate * channels * bits) / 8
    if (!byteRate || !dataSize) return 0
    return dataSize / byteRate
  } catch {
    return 0
  }
}

/** 读取 WAV 的采样率（用于自动探测 GPT-SoVITS 权重版本） */
export function wavSampleRate(buf: Uint8Array): number {
  try {
    if (buf.length < 44) return 0
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    const ascii = (o: number, n: number): string => {
      let s = ''
      for (let i = 0; i < n; i++) s += String.fromCharCode(buf[o + i])
      return s
    }
    if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') return 0
    let offset = 12
    while (offset + 8 <= buf.length) {
      const id = ascii(offset, 4)
      const size = dv.getUint32(offset + 4, true)
      const body = offset + 8
      if (id === 'fmt ') return dv.getUint32(body + 4, true)
      offset = body + size + (size % 2)
    }
    return 0
  } catch {
    return 0
  }
}

/**
 * 由 content-type 推断扩展名。**认不出来就返回空串**，
 * 不要回落到 'wav'——GPT-SoVITS 会返回 `raw` 之类的自定义类型，
 * 那其实是裸 PCM，写成 .wav 会得到一个永远播不出声、还被永久缓存的坏文件。
 */
export function extFromContentType(ct: string): string {
  const t = (ct || '').toLowerCase()
  if (t.includes('wav') || t.includes('x-wav') || t.includes('wave')) return 'wav'
  if (t.includes('ogg') || t.includes('opus')) return 'ogg'
  if (t.includes('mpeg') || t.includes('mp3')) return 'mp3'
  if (t.includes('aac')) return 'aac'
  if (t.includes('flac')) return 'flac'
  return ''
}

export function trimSlash(s: string): string {
  return (s || '').replace(/\/+$/, '')
}

/** 归一化服务地址：补协议、去尾部斜杠 */
export function normalizeBase(u: string, fallback: string): string {
  let b = trimSlash(u || '')
  if (!b) b = fallback
  if (!/^https?:\/\//i.test(b)) b = 'http://' + b
  return b
}

/** OpenAI 兼容端点：只填域名时自动补 /v1 */
export function openaiEndpoint(baseUrl: string, path: string): string {
  let b = trimSlash(baseUrl || '')
  if (!b) b = 'https://api.openai.com/v1'
  if (!/^https?:\/\//i.test(b)) b = 'http://' + b
  if (/\/v\d+$/.test(b) || /\/v\d+\/.+/.test(b)) return b + path
  return b + '/v1' + path
}

import { ipcMain } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sha1, userDir } from '../util'
import { edgeSynthesize, listEdgeVoices, secMsGec, type EdgeSynthResult } from './edge'
import { checkSignUpdate, healSignature, signStatus, startEdgeSignMaintenance } from './edge-sign'
import { setEdgeEngine } from './tts'
import type { SynthResult, TTSConfig } from '../../shared/types'

/**
 * Edge 神经语音的 IPC 层。
 * 复用 GPT-SoVITS 那套结果结构（SynthResult），这样播放端与语音条完全不用改：
 * 只是缓存文件从 .wav 变成 .mp3，播放端本来就走 decodeAudioData，两种都能解。
 */

function edgeCacheDir(): string {
  return userDir('tts-cache')
}

function keyOf(text: string, voice: string, rate: number, pitch: number): string {
  return sha1(['edge', voice, rate, pitch, text].join('\u0001'))
}

/** Edge 合成 + 写缓存，返回与 GPT-SoVITS 一致的 SynthResult */
async function synthEdge(text: string, cfg: TTSConfig): Promise<SynthResult> {
  const voice = cfg.edgeVoice || 'zh-CN-XiaoxiaoNeural'
  const rate = cfg.edgeRate ?? 0
  const pitch = cfg.edgePitch ?? 0
  const key = keyOf(text, voice, rate, pitch)
  const file = join(edgeCacheDir(), key + '.mp3')

  if (cfg.cacheEnabled && existsSync(file)) {
    try {
      const size = readFileSync(file).length
      return { ok: true, url: 'yuki://tts/' + key + '.mp3', duration: (size * 8) / 48000, text, cached: true, ms: 0 }
    } catch {
      /* 缓存坏了就重合成 */
    }
  }

  const r = await edgeSynthesize({
    text,
    voice,
    rate,
    pitch,
    timeoutMs: Math.max(5000, cfg.timeoutMs || 30000)
  })
  if (!r.ok) return { ok: false, url: '', duration: 0, text, cached: false, ms: r.ms, error: r.error }
  try {
    writeFileSync(file, r.mp3)
  } catch (e: any) {
    return { ok: false, url: '', duration: 0, text, cached: false, ms: r.ms, error: '写缓存失败：' + String(e?.message || e) }
  }
  return {
    ok: true,
    url: 'yuki://tts/' + key + '.mp3',
    duration: r.duration,
    text,
    cached: false,
    ms: r.ms,
    firstChunkMs: r.firstChunkMs
  }
}

/** 供 tts:synth 分流使用 */
export { synthEdge }

export function registerEdgeTtsIpc(): void {
  // 把 Edge 引擎挂到 tts:synth 的分流点上
  setEdgeEngine((text, cfg) => synthEdge(text, cfg))

  ipcMain.handle('tts:edgeVoices', async () => ({ ok: true, voices: await listEdgeVoices() }))

  // 签名配置：每天自动检查一次上游；被拒时 edgeSynthesize 会当场自愈
  startEdgeSignMaintenance()
  ipcMain.handle('tts:edgeSignStatus', async () => signStatus())
  /** 手动「立即检查」：先看上游有没有新配置，再试合成；不通就强制自愈一次 */
  ipcMain.handle('tts:edgeSignCheck', async () => {
    const msg = await checkSignUpdate()
    let r = await edgeSynthesize({ text: '好', voice: 'zh-CN-XiaoxiaoNeural', timeoutMs: 15000 })
    let healed = ''
    if (!r.ok) {
      const ok = await healSignature(true)
      healed = signStatus().lastHeal
      if (ok) r = await edgeSynthesize({ text: '好', voice: 'zh-CN-XiaoxiaoNeural', timeoutMs: 15000 })
    }
    return {
      ok: r.ok,
      message: r.ok ? 'Edge 语音签名正常（' + msg + '）' : 'Edge 语音仍不可用：' + (healed || r.error || msg),
      status: signStatus()
    }
  })

  /** 连通性自检：合成一个很短的字，验证签名与网络 */
  ipcMain.handle('tts:edgeProbe', async () => {
    const r = await edgeSynthesize({ text: '好', voice: 'zh-CN-XiaoxiaoNeural', timeoutMs: 15000 })
    return {
      ok: r.ok,
      ms: r.ms,
      message: r.ok
        ? 'Edge 语音可用（首包 ' + r.firstChunkMs + 'ms，共 ' + r.ms + 'ms）'
        : 'Edge 语音不可用：' + (r.error || '未知错误')
      ,
      gec: (await secMsGec()).slice(0, 12) + '...'
    }
  })

  /** 合成一段文本：命中缓存直接返回，否则现合成并写盘 */
  ipcMain.handle(
    'tts:edgeSynth',
    async (_e, args: { text: string; cfg: TTSConfig }): Promise<SynthResult> => {
      const t0 = Date.now()
      const text = (args.text || '').trim()
      if (!text) return { ok: false, url: '', duration: 0, text: '', cached: false, ms: 0, error: '空文本' }
      const cfg = args.cfg
      const voice = cfg.edgeVoice || 'zh-CN-XiaoxiaoNeural'
      const rate = cfg.edgeRate ?? 0
      const pitch = cfg.edgePitch ?? 0
      const dir = edgeCacheDir()
      const key = keyOf(text, voice, rate, pitch)
      const file = join(dir, key + '.mp3')

      if (cfg.cacheEnabled && existsSync(file)) {
        try {
          const size = readFileSync(file).length
          return {
            ok: true,
            url: 'yuki://tts/' + key + '.mp3',
            duration: (size * 8) / 48000,
            text,
            cached: true,
            ms: 0
          }
        } catch {
          /* 缓存读坏了就重合成 */
        }
      }

      const r: EdgeSynthResult = await edgeSynthesize({
        text,
        voice,
        rate,
        pitch,
        timeoutMs: Math.max(5000, cfg.timeoutMs || 30000)
      })
      if (!r.ok) {
        return { ok: false, url: '', duration: 0, text, cached: false, ms: r.ms, error: r.error }
      }
      try {
        const { writeFileSync } = await import('node:fs')
        writeFileSync(file, r.mp3)
      } catch (e: any) {
        return { ok: false, url: '', duration: 0, text, cached: false, ms: r.ms, error: '写缓存失败：' + String(e?.message || e) }
      }
      return {
        ok: true,
        url: 'yuki://tts/' + key + '.mp3',
        duration: r.duration,
        text,
        cached: false,
        ms: r.ms,
        firstChunkMs: r.firstChunkMs
      }
    }
  )

  /** 教学用：合成到指定文件，返回路径与实测时长 */
  ipcMain.handle(
    'tts:edgeToFile',
    async (_e, args: { text: string; file: string; voice: string; rate?: number; pitch?: number }) => {
      const r = await edgeSynthesize({
        text: args.text,
        voice: args.voice,
        rate: args.rate ?? 0,
        pitch: args.pitch ?? 0
      })
      if (!r.ok) return { ok: false, file: '', duration: 0, ms: r.ms, error: r.error }
      try {
        const { writeFileSync } = await import('node:fs')
        writeFileSync(args.file, r.mp3)
      } catch (e: any) {
        return { ok: false, file: '', duration: 0, ms: r.ms, error: String(e?.message || e) }
      }
      return { ok: true, file: args.file, duration: r.duration, ms: r.ms }
    }
  )
}

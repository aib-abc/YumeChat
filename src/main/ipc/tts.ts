import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import {
  copyFileSync,
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import type {
  ProbeResult,
  SynthResult,
  TTSConfig,
  TTSDetectResult,
  TTSModelVersion,
  VoicePreset
} from '../../shared/types'
import { sha1, userDir } from '../util'
import { extFromContentType, normalizeBase, wavDuration, wavSampleRate } from '../../shared/audio'
import { directoryStats } from '../directory-stats'

// ---------------------------------------------------------------------------
// 优先级调度器：seq 越小越先执行（第一句永远抢跑），限制并发数
// ---------------------------------------------------------------------------
interface Task {
  seq: number
  fire: () => void
}

class Scheduler {
  private queue: Task[] = []
  private active = 0
  limit = 3

  acquire(seq: number): Promise<void> {
    return new Promise((resolve) => {
      this.queue.push({ seq, fire: resolve })
      this.queue.sort((a, b) => a.seq - b.seq)
      this.drain()
    })
  }

  release(): void {
    this.active = Math.max(0, this.active - 1)
    this.drain()
  }

  private drain(): void {
    while (this.active < Math.max(1, this.limit) && this.queue.length) {
      const t = this.queue.shift()!
      this.active++
      t.fire()
    }
  }
}

const scheduler = new Scheduler()
const inflight = new Map<string, Promise<SynthResult>>()
const groupAborts = new Map<string, Set<AbortController>>()

// ---------------------------------------------------------------------------
// 缓存
// ---------------------------------------------------------------------------
const CACHE_LIMIT_BYTES = 600 * 1024 * 1024

function cacheDir(): string {
  return userDir('tts-cache')
}

function pruneCache(): void {
  try {
    const dir = cacheDir()
    const files = readdirSync(dir).map((n) => {
      const p = join(dir, n)
      const st = statSync(p)
      return { p, size: st.size, at: st.mtimeMs }
    })
    let total = files.reduce((s, x) => s + x.size, 0)
    if (total <= CACHE_LIMIT_BYTES) return
    files.sort((a, b) => a.at - b.at)
    for (const fl of files) {
      if (total <= CACHE_LIMIT_BYTES * 0.7) break
      try {
        unlinkSync(fl.p)
        total -= fl.size
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// 请求构造
// ---------------------------------------------------------------------------
function normUrl(u: string): string {
  return normalizeBase(u, 'http://127.0.0.1:9880')
}

function legacyBody(text: string, v: VoicePreset, cfg: TTSConfig): Record<string, unknown> {
  // 最旧版 api.py 只认这五个字段，多余字段部分版本直接 400
  const body: Record<string, unknown> = {
    refer_wav_path: v.referWavPath,
    prompt_text: v.promptText,
    prompt_language: v.promptLang || 'zh',
    text,
    text_language: v.textLang || 'zh'
  }
  if (cfg.sendAdvanced) {
    body.top_k = v.topK
    body.top_p = v.topP
    body.temperature = v.temperature
    body.speed = v.speed
    if (cfg.cutPunc) body.cut_punc = cfg.cutPunc
    const lg = cfg.legacy
    const refs = (lg?.inpRefs || '')
      .split(/[\r\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (refs.length) body.inp_refs = refs
    // 20250422v4 起才有；更早版本会被忽略
    if (lg?.sampleSteps) body.sample_steps = lg.sampleSteps
    if (lg?.ifSr) body.if_sr = true
  }
  return body
}

/** 语种归一化：api_v2 不做小写转换，且不接受未知语种（会 400） */
function normLang(raw: string, version: string): string {
  const v = (raw || 'zh').toLowerCase().trim()
  const alias: Record<string, string> = {
    chinese: 'zh',
    japanese: 'ja',
    english: 'en',
    korean: 'ko',
    cantonese: 'yue',
    中文: 'zh',
    日文: 'ja',
    英文: 'en',
    韩文: 'ko'
  }
  const out = alias[v] || v
  if (version === 'v1') {
    // v1 只支持这几种子集
    const ok = ['auto', 'en', 'zh', 'ja', 'all_zh', 'all_ja']
    return ok.includes(out) ? out : 'zh'
  }
  const ok = ['auto', 'auto_yue', 'en', 'zh', 'ja', 'yue', 'ko', 'all_zh', 'all_ja', 'all_yue', 'all_ko']
  return ok.includes(out) ? out : 'zh'
}

/** 各版本的输出采样率，用于流式播放对齐 */
export const VERSION_SAMPLE_RATE: Record<string, number> = {
  v1: 32000,
  v2: 32000,
  v2Pro: 32000,
  v2ProPlus: 32000,
  v3: 24000,
  v4: 48000
}

function v2Body(
  text: string,
  v: VoicePreset,
  cfg: TTSConfig,
  streaming: boolean,
  mediaType: string
): Record<string, unknown> {
  const a = cfg.v2
  const version = cfg.modelVersion && cfg.modelVersion !== 'auto' ? cfg.modelVersion : 'v2'
  const aux = (a?.auxRefAudioPaths || '')
    .split(/[\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean)

  const body: Record<string, unknown> = {
    text,
    text_lang: normLang(v.textLang, version),
    ref_audio_path: v.referWavPath,
    prompt_text: v.promptText,
    prompt_lang: normLang(v.promptLang, version),
    top_k: v.topK,
    top_p: v.topP,
    temperature: v.temperature,
    speed_factor: v.speed,
    text_split_method: a?.textSplitMethod || 'cut5',
    batch_size: Math.max(1, a?.batchSize || 1),
    batch_threshold: a?.batchThreshold ?? 0.75,
    split_bucket: a?.splitBucket ?? true,
    parallel_infer: a?.parallelInfer ?? true,
    repetition_penalty: a?.repetitionPenalty ?? 1.35,
    fragment_interval: a?.fragmentInterval ?? 0.3,
    media_type: mediaType,
    // 1 = return_fragment（全版本可用）；2/3 需要 main 分支的新版 api_v2.py
    streaming_mode: streaming ? Math.max(1, Math.min(3, a?.streamingMode ?? 1)) : false
  }
  if (aux.length) body.aux_ref_audio_paths = aux
  if (typeof a?.seed === 'number' && a.seed >= 0) body.seed = a.seed
  // 分块流式的两个参数只在 main 分支存在，其它版本会静默忽略
  if (streaming && (a?.streamingMode ?? 1) >= 2) {
    if (a?.overlapLength) body.overlap_length = a.overlapLength
    if (a?.minChunkLength) body.min_chunk_length = a.minChunkLength
  }
  // sample_steps 只对 v3/v4 生效；super_sampling 只对 v3 生效
  if ((version === 'v3' || version === 'v4') && a?.sampleSteps && a.sampleSteps !== 32) {
    body.sample_steps = a.sampleSteps
  }
  if (version === 'v3' && a?.superSampling) body.super_sampling = true
  return body
}

function keyOf(text: string, v: VoicePreset, cfg: TTSConfig, extra = ''): string {
  return sha1(
    [
      cfg.mode,
      normUrl(cfg.baseUrl),
      v.referWavPath,
      v.promptText,
      v.promptLang,
      v.textLang,
      `${v.speed}|${v.topK}|${v.topP}|${v.temperature}`,
      cfg.mode === 'v2' ? JSON.stringify(cfg.v2 ?? {}) : cfg.sendAdvanced ? JSON.stringify(cfg.legacy ?? {}) : 'base',
      cfg.mediaType,
      cfg.cutPunc,
      extra,
      text
    ].join('\u0001')
  )
}

function findCached(key: string): string | null {
  const dir = cacheDir()
  for (const ext of ['wav', 'ogg', 'mp3', 'aac', 'flac']) {
    const p = join(dir, key + '.' + ext)
    if (existsSync(p)) return p
  }
  return null
}

function trackAbort(group: string, ctl: AbortController): () => void {
  if (!group) return () => undefined
  if (!groupAborts.has(group)) groupAborts.set(group, new Set())
  const set = groupAborts.get(group)!
  set.add(ctl)
  // 顺手回收空集合：否则每说一句话就永久留下一个 Set（长挂机时无界增长）
  return () => {
    set.delete(ctl)
    if (!set.size) groupAborts.delete(group)
  }
}

/** 把裸 PCM(int16 单声道) 封装成标准 WAV，便于缓存与回放 */
function pcmToWav(pcm: Buffer, sampleRate: number): Buffer {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

/** 按文件头嗅探真实格式，比 content-type 可靠得多 */
function sniffFormat(buf: Buffer): string {
  if (buf.length < 4) return ''
  if (buf.toString('ascii', 0, 4) === 'RIFF') return 'wav'
  if (buf.toString('ascii', 0, 4) === 'OggS') return 'ogg'
  if (buf.toString('ascii', 0, 4) === 'fLaC') return 'flac'
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'mp3'
  if (buf[0] === 0xff && (buf[1] & 0xf0) === 0xf0) return 'aac'
  return ''
}

/** 当前权重版本对应的输出采样率 */
function versionRate(cfg: TTSConfig): number {
  const v = cfg.modelVersion && cfg.modelVersion !== 'auto' ? cfg.modelVersion : ''
  if (v && VERSION_SAMPLE_RATE[v]) return VERSION_SAMPLE_RATE[v]
  return Math.max(8000, Math.min(96000, cfg.streamSampleRate || 32000))
}

// ---------------------------------------------------------------------------
// 一次性合成（旧版 api.py / api_v2 非流式）
// ---------------------------------------------------------------------------
async function doSynth(text: string, voice: VoicePreset, cfg: TTSConfig, group: string): Promise<SynthResult> {
  const t0 = Date.now()
  const url = normUrl(cfg.baseUrl)
  const isV2 = cfg.mode === 'v2'
  const mediaType = isV2 ? (cfg.mediaType === 'raw' ? 'wav' : cfg.mediaType || 'wav') : 'wav'
  const target = isV2 ? url + '/tts' : url + '/'
  const body = isV2 ? v2Body(text, voice, cfg, false, mediaType) : legacyBody(text, voice, cfg)

  const ctl = new AbortController()
  const untrack = trackAbort(group, ctl)
  const timer = setTimeout(() => ctl.abort(), Math.max(3000, cfg.timeoutMs || 60000))

  try {
    const res = await fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctl.signal
    })
    const ct = res.headers.get('content-type') || ''
    if (!res.ok || ct.includes('application/json')) {
      const txt = await res.text().catch(() => '')
      return {
        ok: false,
        url: '',
        duration: 0,
        text,
        cached: false,
        ms: Date.now() - t0,
        error: 'HTTP ' + res.status + (txt ? ' :: ' + txt.slice(0, 320) : '')
      }
    }
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length < 128) {
      return { ok: false, url: '', duration: 0, text, cached: false, ms: Date.now() - t0, error: '返回音频为空' }
    }
    // 先嗅探真实格式：服务端可能忽略 media_type 直接吐裸 PCM，
    // 那样写成的 .wav 永远播不出声，还会被当成缓存命中一直用下去
    let ext = sniffFormat(buf) || extFromContentType(ct)
    let out = buf
    if (!ext) {
      out = pcmToWav(buf, versionRate(cfg))
      ext = 'wav'
    }
    const key = keyOf(text, voice, cfg)
    if (cfg.cacheEnabled) {
      writeFileSync(join(cacheDir(), key + '.' + ext), out)
    }
    return {
      ok: true,
      url: 'yuki://tts/' + key + '.' + ext,
      duration: ext === 'wav' ? wavDuration(out) : 0,
      text,
      cached: false,
      ms: Date.now() - t0
    }
  } catch (e: any) {
    const aborted = e?.name === 'AbortError'
    return {
      ok: false,
      url: '',
      duration: 0,
      text,
      cached: false,
      ms: Date.now() - t0,
      error: aborted ? '合成被取消或超时' : String(e?.message || e)
    }
  } finally {
    clearTimeout(timer)
    untrack()
  }
}

interface SynthArgs {
  text: string
  voice: VoicePreset
  cfg: TTSConfig
  seq?: number
  group?: string
}

/**
 * 引擎分流钩子。
 *
 * 所有合成请求（聊天、桌面挂件、点击台词、教学旁白……）最终都走 synthesize，
 * 所以引擎切换只在这一个地方判断即可，调用方一行都不用改。
 * 注册时机上 registerEdgeTtsIpc 晚于 registerTTSIpc，正好把钩子装上。
 */
let edgeEngine: ((text: string, cfg: TTSConfig) => Promise<SynthResult>) | null = null

export function setEdgeEngine(fn: (text: string, cfg: TTSConfig) => Promise<SynthResult>): void {
  edgeEngine = fn
}

async function synthesize(args: SynthArgs): Promise<SynthResult> {
  const text = (args.text || '').trim()
  if (!text) return { ok: false, url: '', duration: 0, text: '', cached: false, ms: 0, error: '空文本' }
  const { cfg, voice } = args

  // 选了 Edge 引擎就直接交给它，不碰 GPT-SoVITS 服务
  if (cfg.engine === 'edge' && edgeEngine) {
    return edgeEngine(text, cfg)
  }

  const key = keyOf(text, voice, cfg)

  if (cfg.cacheEnabled) {
    const hit = findCached(key)
    if (hit) {
      let dur = 0
      try {
        if (hit.endsWith('.wav')) dur = wavDuration(readFileSync(hit))
      } catch {
        /* ignore */
      }
      return { ok: true, url: 'yuki://tts/' + hit.split(/[\\/]/).pop(), duration: dur, text, cached: true, ms: 0 }
    }
    const running = inflight.get(key)
    if (running) return running
  }

  scheduler.limit = Math.max(1, Math.min(8, cfg.concurrency || 3))
  const job = (async (): Promise<SynthResult> => {
    await scheduler.acquire(args.seq ?? 999)
    try {
      let r = await doSynth(text, voice, cfg, args.group || '')
      let retry = Math.max(0, cfg.timeoutRetry || 0)
      while (!r.ok && retry > 0 && !/取消/.test(r.error || '')) {
        retry--
        r = await doSynth(text, voice, cfg, args.group || '')
      }
      if (r.ok) pruneCache()
      return r
    } finally {
      scheduler.release()
      inflight.delete(key)
    }
  })()

  inflight.set(key, job)
  return job
}

/**
 * 教学旁白：用 GPT-SoVITS 合成一段文本，落到 outBase.<ext>。
 * 与聊天走同一条合成 / 缓存 / 音色链路，所以音色、语速、参考音频完全一致。
 */
export async function synthGptSovitsToFile(
  text: string,
  voice: VoicePreset,
  cfg: TTSConfig,
  outBase: string
): Promise<{ ok: boolean; file: string; duration: number; error?: string }> {
  if (!voice) return { ok: false, file: '', duration: 0, error: '没有可用的音色' }
  // 教学旁白明确选了 GPT-SoVITS，就不要再被聊天里的 Edge 引擎分流掉
  const r = await synthesize({ text, voice, cfg: { ...cfg, engine: 'gpt-sovits' }, seq: 0 })
  if (!r.ok) return { ok: false, file: '', duration: 0, error: r.error || '合成失败' }
  const name = r.url.split('/').pop() || ''
  const m = name.match(/\.([a-z0-9]+)$/i)
  const ext = (m && m[1] ? m[1] : 'wav').toLowerCase()
  const file = outBase + '.' + ext
  try {
    cpSync(join(cacheDir(), name), file)
  } catch (e: any) {
    return { ok: false, file: '', duration: 0, error: '保存音频失败：' + String(e?.message || e) }
  }
  return { ok: true, file, duration: r.duration || 0 }
}

// ---------------------------------------------------------------------------
// 流式合成：api_v2 的 streaming_mode + media_type=raw
// 服务端边推理边吐裸 PCM，主进程收到就转发给渲染层排期播放
// ---------------------------------------------------------------------------
interface StreamArgs extends SynthArgs {
  streamId: string
}

async function synthStream(event: IpcMainInvokeEvent, args: StreamArgs): Promise<SynthResult> {
  const text = (args.text || '').trim()
  const { cfg, voice, streamId } = args
  if (!text) return { ok: false, url: '', duration: 0, text: '', cached: false, ms: 0, error: '空文本' }

  const rate = Math.max(8000, cfg.streamSampleRate || 32000)
  const key = keyOf(text, voice, cfg)
  const t0 = Date.now()
  const send = (channel: string, payload: Record<string, unknown>): void => {
    if (!event.sender.isDestroyed()) event.sender.send(channel, { streamId, ...payload })
  }

  // 缓存命中：直接按整段返回，渲染层走普通播放。
  // 流式会话里必须发 streamStart/streamClip/streamEnd 三连，
  // 否则渲染层的时间轴拿不到这一段，会出现「有语音条但没声音」。
  if (cfg.cacheEnabled) {
    const hit = findCached(key)
    if (hit) {
      let dur = 0
      try {
        if (hit.endsWith('.wav')) dur = wavDuration(readFileSync(hit))
      } catch {
        /* ignore */
      }
      const url = 'yuki://tts/' + hit.split(/[\\/]/).pop()
      send('tts:streamStart', { sampleRate: rate })
      send('tts:streamClip', { url, duration: dur })
      send('tts:streamEnd', { ok: true, cached: true, duration: dur })
      return { ok: true, url, duration: dur, text, cached: true, ms: 0 }
    }
  }

  const ctl = new AbortController()
  const untrack = trackAbort(args.group || '', ctl)
  // 空闲超时：每收到一块就重置。整段超时会把「还在持续输出」的长句拦腰砍断
  const idleMs = Math.max(3000, cfg.timeoutMs || 60000)
  let timer: NodeJS.Timeout | null = null
  const armTimer = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => ctl.abort(), idleMs)
  }
  armTimer()
  let firstChunkMs = 0
  const chunks: Buffer[] = []

  scheduler.limit = Math.max(1, Math.min(8, cfg.concurrency || 3))
  await scheduler.acquire(args.seq ?? 999)
  try {
    const res = await fetch(normUrl(cfg.baseUrl) + '/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(v2Body(text, voice, cfg, true, 'raw')),
      signal: ctl.signal
    })
    const ct = res.headers.get('content-type') || ''
    if (!res.ok || ct.includes('application/json') || !res.body) {
      const txt = await res.text().catch(() => '')
      send('tts:streamEnd', { ok: false })
      return {
        ok: false,
        url: '',
        duration: 0,
        text,
        cached: false,
        ms: Date.now() - t0,
        error: 'HTTP ' + res.status + (txt ? ' :: ' + txt.slice(0, 320) : '')
      }
    }

    send('tts:streamStart', { sampleRate: rate })
    const reader = res.body.getReader()
    let carry: Buffer = Buffer.alloc(0)

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || !value.length) continue
      armTimer()
      if (!firstChunkMs) firstChunkMs = Date.now() - t0
      let buf = Buffer.concat([carry, Buffer.from(value)])
      // int16 对齐，落单的字节留到下一块
      const usable = buf.length - (buf.length % 2)
      carry = buf.subarray(usable)
      buf = buf.subarray(0, usable)
      if (!buf.length) continue
      chunks.push(Buffer.from(buf))
      send('tts:pcm', { pcm: new Uint8Array(buf) })
    }

    const pcm = Buffer.concat(chunks)
    if (pcm.length < 256) {
      send('tts:streamEnd', { ok: false })
      return { ok: false, url: '', duration: 0, text, cached: false, ms: Date.now() - t0, error: '流式返回为空' }
    }

    const wav = pcmToWav(pcm, rate)
    if (cfg.cacheEnabled) writeFileSync(join(cacheDir(), key + '.wav'), wav)
    pruneCache()
    const duration = pcm.length / 2 / rate
    send('tts:streamEnd', { ok: true, duration })
    return {
      ok: true,
      url: 'yuki://tts/' + key + '.wav',
      duration,
      text,
      cached: false,
      ms: Date.now() - t0,
      firstChunkMs
    }
  } catch (e: any) {
    send('tts:streamEnd', { ok: false })
    const aborted = e?.name === 'AbortError'
    return {
      ok: false,
      url: '',
      duration: 0,
      text,
      cached: false,
      ms: Date.now() - t0,
      error: aborted ? '合成被取消或超时' : String(e?.message || e)
    }
  } finally {
    if (timer) clearTimeout(timer)
    timer = null
    untrack()
    scheduler.release()
  }
}

// ---------------------------------------------------------------------------
// 保活
// ---------------------------------------------------------------------------
let keepAliveTimer: NodeJS.Timeout | null = null

/** 语音服务保活：定期轻量 ping，避免推理进程被换出显存 */
export function setTTSKeepAlive(cfg: TTSConfig | null): void {
  if (keepAliveTimer) {
    clearInterval(keepAliveTimer)
    keepAliveTimer = null
  }
  if (!cfg || !cfg.enabled) return
  const base = normUrl(cfg.baseUrl)
  keepAliveTimer = setInterval(() => {
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), 4000)
    fetch(base + '/', { method: 'GET', signal: ctl.signal })
      .catch(() => undefined)
      .finally(() => clearTimeout(t))
  }, 45000)
}

async function getJson(url: string, ms = 20000): Promise<{ ok: boolean; status: number; body: string }> {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), ms)
  try {
    const res = await fetch(url, { signal: ctl.signal })
    return { ok: res.ok, status: res.status, body: (await res.text().catch(() => '')).slice(0, 300) }
  } catch (e: any) {
    return { ok: false, status: 0, body: String(e?.message || e) }
  } finally {
    clearTimeout(t)
  }
}

// ---------------------------------------------------------------------------
// GPT-SoVITS 本地服务：GPU 检测 / 启动 / 停止 / 把 config 的 device 改成 cuda
//
// 为什么要软件来管这件事：GPT-SoVITS 的推理设备是**服务进程启动时**决定的
// （tts_infer.yaml 里的 device，或 CUDA_VISIBLE_DEVICES），HTTP 接口改不了。
// 所以「开 CUDA」= 用正确的环境变量启动服务 + 把 config 写对，这里就做这两件事。
// ---------------------------------------------------------------------------

interface GsvStatus {
  running: boolean
  pid: number
  port: number
  log: string[]
}

let gsvChild: ChildProcess | null = null
let gsvLog: string[] = []

function pushLog(line: string): void {
  gsvLog.push(line.slice(0, 400))
  if (gsvLog.length > 300) gsvLog.splice(0, 100)
}

function run(cmd: string, args: string[], timeoutMs = 15000, cwd = ''): { ok: boolean; out: string } {
  try {
    const out = execFileSync(cmd, args, {
      timeout: timeoutMs,
      cwd: cwd || undefined,
      windowsHide: true,
      encoding: 'utf-8'
    })
    return { ok: true, out: String(out || '').trim() }
  } catch (e: any) {
    const msg = [e?.stdout, e?.stderr, e?.message].filter(Boolean).join(' ').trim()
    return { ok: false, out: String(msg).slice(0, 400) }
  }
}

/** 探测本机（以及 GPT-SoVITS 用的那个 python）有没有可用的 CUDA */
export function gpuProbe(cfg: TTSConfig): { nvidia: string; torch: string; configDevice: string; ok: boolean } {
  const svc = cfg?.service
  const nv = run('nvidia-smi', ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader'])
  const nvidia = nv.ok ? nv.out.split(/\r?\n/).slice(0, 4).join(' / ') : '未检测到 NVIDIA 驱动或 nvidia-smi'
  let torch = '未检测（没填 python 路径）'
  const py = (svc?.python || '').trim() || 'python'
  const tp = run(
    py,
    ['-c', 'import torch;print(("cuda" if torch.cuda.is_available() else "cpu"), (torch.cuda.get_device_name(0) if torch.cuda.is_available() else ""), torch.__version__)'],
    25000,
    svc?.dir || ''
  )
  torch = tp.ok ? tp.out.split(/\r?\n/).pop() || tp.out : '这台 python 没有 torch 或不可用：' + tp.out.slice(0, 160)
  let configDevice = ''
  try {
    const yamlPath = svc?.configFile
      ? join(svc.dir || '', svc.configFile)
      : ''
    if (yamlPath && existsSync(yamlPath)) {
      const m = readFileSync(yamlPath, 'utf-8').match(/^\s*device:\s*(\S+)/m)
      configDevice = m ? m[1] : '(config 里没写 device)'
    }
  } catch {
    /* ignore */
  }
  return {
    nvidia,
    torch,
    configDevice,
    ok: /cuda|cpu/.test(torch) ? torch.startsWith('cuda') : false
  }
}

/** 把 tts_infer.yaml 的 device 改成 cuda/cpu（改前自动备份 .bak） */
export function gsvWriteDevice(cfg: TTSConfig, device: 'cuda' | 'cpu'): { ok: boolean; message: string } {
  const svc = cfg?.service
  const path = svc?.dir && svc?.configFile ? join(svc.dir, svc.configFile) : ''
  if (!path || !existsSync(path)) return { ok: false, message: '找不到配置文件：' + (path || '(未填 GPT-SoVITS 目录)') }
  try {
    const src = readFileSync(path, 'utf-8')
    if (!/^\s*device:/m.test(src)) return { ok: false, message: '配置文件里没有 device 字段，请手动确认版本' }
    if (!existsSync(path + '.bak')) copyFileSync(path, path + '.bak')
    const out = src.replace(/^(\s*device:\s*)(\S+)/m, (_m, k) => k + device)
    writeFileSync(path, out, 'utf-8')
    return { ok: true, message: '已把 device 改成 ' + device + '（原文件备份为 .bak）' }
  } catch (e: any) {
    return { ok: false, message: '写入失败：' + String(e?.message || e) }
  }
}

export function gsvStatus(): GsvStatus {
  return {
    running: !!(gsvChild && gsvChild.exitCode === null && !gsvChild.killed),
    pid: gsvChild?.pid || 0,
    port: 0,
    log: gsvLog.slice(-80)
  }
}

export function gsvStop(): { ok: boolean; message: string } {
  if (!gsvChild) return { ok: true, message: '没有正在运行的服务' }
  try {
    gsvChild.kill()
  } catch {
    /* ignore */
  }
  gsvChild = null
  pushLog('[app] 已请求停止服务')
  return { ok: true, message: '已停止' }
}

/** 用（可选）CUDA 环境启动 api_v2.py */
export function gsvStart(cfg: TTSConfig): { ok: boolean; message: string; pid?: number } {
  const svc = cfg?.service
  if (!svc?.dir) return { ok: false, message: '先在设置里填 GPT-SoVITS 目录' }
  if (!existsSync(join(svc.dir, 'api_v2.py'))) {
    return { ok: false, message: '在 ' + svc.dir + ' 里找不到 api_v2.py' }
  }
  if (gsvChild && !gsvChild.killed) return { ok: false, message: '服务已经在运行（pid ' + gsvChild.pid + '）' }
  const py = (svc.python || '').trim() || 'python'
  const args = ['api_v2.py', '-a', svc.host || '127.0.0.1', '-p', String(svc.port || 9880)]
  if (svc.configFile) args.push('-c', svc.configFile)
  const extra = (svc.extraArgs || '').split(/\s+/).filter(Boolean)
  args.push(...extra)
  const env: Record<string, string> = { ...(process.env as any) }
  if (svc.gpuAccel) env.CUDA_VISIBLE_DEVICES = String(svc.gpuIndex ?? 0)
  else env.CUDA_VISIBLE_DEVICES = '-1'
  gsvLog = []
  pushLog('[app] ' + py + ' ' + args.join(' ') + '  (CUDA_VISIBLE_DEVICES=' + env.CUDA_VISIBLE_DEVICES + ')')
  try {
    gsvChild = spawn(py, args, { cwd: svc.dir, env, windowsHide: true })
  } catch (e: any) {
    return { ok: false, message: '启动失败：' + String(e?.message || e) }
  }
  const feed = (b: Buffer): void => {
    for (const l of String(b).split(/\r?\n/)) if (l.trim()) pushLog(l.trim())
  }
  gsvChild.stdout?.on('data', feed)
  gsvChild.stderr?.on('data', feed)
  gsvChild.on('exit', (code) => {
    pushLog('[app] 服务退出，code=' + code)
    gsvChild = null
  })
  return {
    ok: true,
    message:
      '已启动（' + (svc.gpuAccel ? 'CUDA 显卡 ' + (svc.gpuIndex ?? 0) : 'CPU') + '），端口 ' + (svc.port || 9880) +
      '；首次加载权重需要几十秒，可在下方日志里看进度',
    pid: gsvChild.pid
  }
}

export function registerTTSIpc(): void {
  ipcMain.handle('tts:synth', async (_e, args: SynthArgs): Promise<SynthResult> => synthesize(args))
  ipcMain.handle('tts:synthStream', async (e, args: StreamArgs): Promise<SynthResult> => synthStream(e, args))

  ipcMain.handle('tts:probe', async (_e, cfg: TTSConfig): Promise<ProbeResult> => {
    const t0 = Date.now()
    const u = normUrl(cfg.baseUrl)
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 6000)
    try {
      const res = await fetch(u + (cfg.mode === 'v2' ? '/tts' : '/'), { method: 'GET', signal: ctl.signal })
      const body = await res.text().catch(() => '')
      return {
        ok: true,
        status: res.status,
        ms: Date.now() - t0,
        message: '服务在线 (HTTP ' + res.status + ')' + (body ? ' ' + body.slice(0, 150) : '')
      }
    } catch (e: any) {
      return { ok: false, status: 0, ms: Date.now() - t0, message: String(e?.message || e) }
    } finally {
      clearTimeout(timer)
    }
  })

  ipcMain.handle('tts:warmup', async (_e, args: { voice: VoicePreset; cfg: TTSConfig }) => {
    setTTSKeepAlive(args.cfg)
    return synthesize({ text: '嗯。', voice: args.voice, cfg: args.cfg, seq: 0, group: 'warmup' })
  })

  /**
   * 探测服务：真发一次 media_type=wav 的短合成，从 WAV 头读出真实采样率，
   * 反推权重版本（v3=24k / v4=48k / 其余=32k）。比让用户猜准得多。
   */
  ipcMain.handle(
    'tts:detect',
    async (_e, args: { voice: VoicePreset; cfg: TTSConfig }): Promise<TTSDetectResult> => {
      const cfg = args.cfg
      const t0 = Date.now()
      const base = normUrl(cfg.baseUrl)
      const isV2 = cfg.mode === 'v2'
      const target = base + (isV2 ? '/tts' : '/')
      const body = isV2 ? v2Body('测试。', args.voice, cfg, false, 'wav') : legacyBody('测试。', args.voice, cfg)
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), 45000)
      try {
        const res = await fetch(target, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: ctl.signal
        })
        const ct = res.headers.get('content-type') || ''
        if (!res.ok || ct.includes('application/json')) {
          const txt = await res.text().catch(() => '')
          return {
            ok: false,
            sampleRate: 0,
            version: 'auto',
            languages: [],
            message: 'HTTP ' + res.status + (txt ? ' ' + txt.slice(0, 200) : ''),
            ms: Date.now() - t0
          }
        }
        const buf = Buffer.from(await res.arrayBuffer())
        const rate = wavSampleRate(buf)
        const version: TTSModelVersion = rate === 24000 ? 'v3' : rate === 48000 ? 'v4' : rate === 32000 ? 'v2' : 'auto'
        return {
          ok: true,
          sampleRate: rate,
          version,
          languages: [],
          message:
            rate > 0
              ? '采样率 ' + rate + ' Hz，推测权重版本 ' + version + (isV2 ? '' : '（旧版接口统一 32000）')
              : '合成成功，但没读到 WAV 采样率（服务端可能返回了其它格式）',
          ms: Date.now() - t0
        }
      } catch (e: any) {
        return {
          ok: false,
          sampleRate: 0,
          version: 'auto',
          languages: [],
          message: String(e?.message || e),
          ms: Date.now() - t0
        }
      } finally {
        clearTimeout(timer)
      }
    }
  )

  /** api_v2：直接设置服务端参考音频（不必每次请求都传 ref_audio_path） */
  ipcMain.handle('tts:setReferAudio', async (_e, args: { cfg: TTSConfig; path: string }) => {
    const u = normUrl(args.cfg.baseUrl)
    const r = await getJson(u + '/set_refer_audio?refer_audio_path=' + encodeURIComponent(args.path), 60000)
    return { ok: r.ok, message: 'HTTP ' + r.status + ' ' + r.body }
  })

  /** 旧版 api.py：热切换 GPT / SoVITS 权重（POST /set_model） */
  ipcMain.handle('tts:setModel', async (_e, args: { cfg: TTSConfig; gpt: string; sovits: string }) => {
    const u = normUrl(args.cfg.baseUrl)
    try {
      const res = await fetch(u + '/set_model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gpt_model_path: args.gpt, sovits_model_path: args.sovits })
      })
      const txt = await res.text().catch(() => '')
      return { ok: res.ok, message: 'HTTP ' + res.status + ' ' + txt.slice(0, 200) }
    } catch (e: any) {
      return { ok: false, message: String(e?.message || e) }
    }
  })

  ipcMain.handle('tts:changeRefer', async (_e, args: { voice: VoicePreset; cfg: TTSConfig }) => {
    try {
      const res = await fetch(normUrl(args.cfg.baseUrl) + '/change_refer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refer_wav_path: args.voice.referWavPath,
          prompt_text: args.voice.promptText,
          prompt_language: args.voice.promptLang
        })
      })
      const txt = await res.text().catch(() => '')
      return { ok: res.ok, message: 'HTTP ' + res.status + ' ' + txt.slice(0, 200) }
    } catch (e: any) {
      return { ok: false, message: String(e?.message || e) }
    }
  })

  /** api_v2：热切换 GPT / SoVITS 权重 */
  ipcMain.handle('tts:setWeights', async (_e, args: { cfg: TTSConfig; kind: 'gpt' | 'sovits'; path: string }) => {
    const u = normUrl(args.cfg.baseUrl)
    const ep = args.kind === 'gpt' ? '/set_gpt_weights' : '/set_sovits_weights'
    const r = await getJson(u + ep + '?weights_path=' + encodeURIComponent(args.path), 120000)
    return { ok: r.ok, message: 'HTTP ' + r.status + ' ' + r.body }
  })

  /** api_v2：重启 / 退出推理服务 */
  ipcMain.handle('tts:control', async (_e, args: { cfg: TTSConfig; command: 'restart' | 'exit' }) => {
    const u = normUrl(args.cfg.baseUrl)
    if (args.cfg.mode === 'v2') {
      const r = await getJson(u + '/control?command=' + args.command, 8000)
      return { ok: r.ok, message: 'HTTP ' + r.status + ' ' + r.body }
    }
    try {
      const res = await fetch(u + '/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: args.command })
      })
      return { ok: res.ok, message: 'HTTP ' + res.status }
    } catch (e: any) {
      return { ok: false, message: String(e?.message || e) }
    }
  })

  ipcMain.on('tts:cancelGroup', (_e, group: string) => {
    const set = groupAborts.get(group)
    if (!set) return
    for (const c of set) {
      try {
        c.abort()
      } catch {
        /* ignore */
      }
    }
    groupAborts.delete(group)
  })

  ipcMain.handle('tts:clearCache', async () => {
    try {
      let n = 0
      for (const name of readdirSync(cacheDir())) {
        try {
          unlinkSync(join(cacheDir(), name))
          n++
        } catch {
          /* ignore */
        }
      }
      return { ok: true, removed: n }
    } catch (e: any) {
      return { ok: false, removed: 0, message: String(e?.message || e) }
    }
  })

  ipcMain.handle('tts:gpuProbe', async (_e, cfg: TTSConfig) => gpuProbe(cfg))
  ipcMain.handle('tts:gsvStart', async (_e, cfg: TTSConfig) => gsvStart(cfg))
  ipcMain.handle('tts:gsvStop', async () => gsvStop())
  ipcMain.handle('tts:gsvStatus', async () => gsvStatus())
  ipcMain.handle('tts:gsvWriteDevice', async (_e, args: { cfg: TTSConfig; device: 'cuda' | 'cpu' }) =>
    gsvWriteDevice(args.cfg, args.device)
  )

  ipcMain.handle('tts:cacheInfo', async () => {
    const info = await directoryStats(cacheDir(), 1)
    return { count: info.files, sizeMB: +(info.bytes / 1024 / 1024).toFixed(2) }
  })
}

export function stopTTS(): void {
  if (keepAliveTimer) clearInterval(keepAliveTimer)
  keepAliveTimer = null
}

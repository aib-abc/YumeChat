import { Emitter, clamp, lerp } from './emitter'

export interface PlayClip {
  url: string
  duration: number
  text: string
  /** 从音频的第几秒开始播（拖动进度条后让声音对上画面） */
  startAt?: number
}

export interface PlayState {
  messageId: string | null
  index: number
  total: number
  playing: boolean
  currentTime: number
  duration: number
  streaming: boolean
}

export interface MouthParams {
  gain: number
  smooth: number
  max: number
  threshold: number
  enabled: boolean
}

type Mode = 'idle' | 'clips' | 'stream'

const SFX_LIMIT = 8
const BUFFER_LIMIT = 48
const BUFFER_BYTE_LIMIT = 64 * 1024 * 1024

/**
 * 全局音频总线
 *  - clips 模式：整段音频按序播放，带解码缓存与预取
 *  - stream 模式：GPT-SoVITS 的裸 PCM 边收边排期，首字延迟最低
 *  - sfx 通道：模型动作自带音效 / 点击音效 / 桌宠台词，**与主播放并行**
 *
 * 三条通道共用 gain -> analyser 链，所以任何声音都会驱动 Live2D 口型。
 * 这是「点了模型只出声音不动嘴」的根因修复点：以前只有主播放通道接 analyser，
 * 模型内音频与动作音效走的是 `new Audio()`，完全绕开了口型。
 */
class AudioBus {
  private ctx: AudioContext | null = null
  private gainNode: GainNode | null = null
  private analyser: AnalyserNode | null = null
  private source: AudioBufferSourceNode | null = null
  private buffers = new Map<string, AudioBuffer>()
  private bufferBytes = 0
  private decoding = new Map<string, Promise<AudioBuffer | null>>()
  private activeUrls = new Set<string>()
  private raf = 0
  private mouth = 0
  private startedAt = 0
  private lastEmit = 0
  private timeData: Uint8Array | null = null

  private mode: Mode = 'idle'
  private clips: PlayClip[] = []
  private idx = 0
  private msgId: string | null = null
  private stopped = true
  private pushToPet = false
  /** 重入保护：preload() 的 await 期间不允许再起一个源 */
  private starting = false
  /** await 期间被新请求顶替时，收尾后补跑最新的一次 */
  private pending = false
  /** 代数计数：每次 play/stop 递增，异步回来的旧任务直接丢弃 */
  private gen = 0

  /** 叠加音效通道（不打断主播放） */
  private sfx = new Set<AudioBufferSourceNode>()

  // ---- 流式 ----
  private streamRate = 32000
  private streamNextAt = 0
  private streamStartAt = 0
  private streamSources = new Set<AudioBufferSourceNode>()
  private activeStreams = new Set<string>()
  /** 整段回复结束时由调用方置位，最后一个音频块播完才收尾 */
  private streamSessionEnded = false
  private ipcBound = false

  private _volume = 1
  private _rate = 1

  params: MouthParams = { gain: 1.6, smooth: 0.45, max: 1, threshold: 0.02, enabled: true }

  get volume(): number {
    return this._volume
  }
  /** 音量作用于整条 gain 链，正在播放的音频也会立刻跟着变 */
  set volume(v: number) {
    this._volume = clamp(Number.isFinite(v) ? v : 1, 0, 2)
    if (this.gainNode) this.gainNode.gain.value = this._volume
  }

  get rate(): number {
    return this._rate
  }
  set rate(v: number) {
    this._rate = clamp(Number.isFinite(v) ? v : 1, 0.25, 4)
    for (const s of this.liveSources()) {
      try {
        s.playbackRate.value = this._rate
      } catch {
        /* ignore */
      }
    }
  }

  private *liveSources(): Generator<AudioBufferSourceNode> {
    if (this.source) yield this.source
    for (const s of this.streamSources) yield s
    for (const s of this.sfx) yield s
  }

  readonly onState = new Emitter<PlayState>()
  readonly onMouth = new Emitter<number>()
  readonly onClipEnd = new Emitter<{ messageId: string; index: number }>()
  /** 新挂载的语音条立即拿到当前状态，无需等下一帧。 */
  playState: PlayState = {
    messageId: null, index: 0, total: 0, playing: false,
    currentTime: 0, duration: 0, streaming: false
  }

  private ensureCtx(): AudioContext {
    if (!this.ctx) {
      const Ctor: typeof AudioContext = (window as any).AudioContext || (window as any).webkitAudioContext
      this.ctx = new Ctor({ latencyHint: 'interactive' })
      this.gainNode = this.ctx.createGain()
      this.gainNode.gain.value = this._volume
      this.analyser = this.ctx.createAnalyser()
      this.analyser.fftSize = 1024
      this.analyser.smoothingTimeConstant = 0.2
      this.gainNode.connect(this.analyser)
      this.analyser.connect(this.ctx.destination)
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume()
    return this.ctx
  }

  setPetBridge(on: boolean): void {
    this.pushToPet = on
  }

  /** 只需在应用启动时调用一次，接管主进程推来的流式音频块 */
  bindIpc(): void {
    if (this.ipcBound) return
    this.ipcBound = true
    try {
      window.yuki.tts.onStreamStart(({ streamId, sampleRate }) => this.streamStart(streamId, sampleRate))
      window.yuki.tts.onPcm(({ streamId, pcm }) => this.streamPcm(streamId, pcm))
      window.yuki.tts.onStreamClip?.(({ streamId, url }) => this.streamClip(streamId, url))
      window.yuki.tts.onStreamEnd(({ streamId }) => this.streamEnd(streamId))
    } catch {
      /* ignore */
    }
  }

  // ------------------------------------------------------------ 解码缓存
  preload(url: string): Promise<AudioBuffer | null> {
    if (!url) return Promise.resolve(null)
    const hit = this.buffers.get(url)
    if (hit) {
      this.buffers.delete(url)
      this.buffers.set(url, hit)
      return Promise.resolve(hit)
    }
    const running = this.decoding.get(url)
    if (running) return running
    const job = (async (): Promise<AudioBuffer | null> => {
      try {
        const res = await fetch(url)
        if (!res.ok) return null
        const ab = await res.arrayBuffer()
        const buf = await this.ensureCtx().decodeAudioData(ab)
        const bytes = buf.length * buf.numberOfChannels * Float32Array.BYTES_PER_ELEMENT
        // 解码后的 PCM 远大于压缩文件；同时限制条数和字节，长音频只用于本次播放。
        if (bytes <= BUFFER_BYTE_LIMIT) {
          this.buffers.set(url, buf)
          this.bufferBytes += bytes
          this.trimBuffers()
        }
        return buf
      } catch (e) {
        console.warn('[audio] decode failed', url, e)
        return null
      } finally {
        this.decoding.delete(url)
      }
    })()
    this.decoding.set(url, job)
    return job
  }

  durationOf(url: string): number {
    const clip = this.clips[this.idx]
    if (clip?.url === url && this.source?.buffer) return this.source.buffer.duration
    return this.buffers.get(url)?.duration ?? 0
  }

  private trimBuffers(): void {
    for (const [url, buffer] of this.buffers) {
      if (this.buffers.size <= BUFFER_LIMIT && this.bufferBytes <= BUFFER_BYTE_LIMIT) break
      if (this.activeUrls.has(url)) continue
      this.buffers.delete(url)
      this.bufferBytes -= buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT
    }
  }

  private markActive(url: string | undefined, on: boolean): void {
    if (!url) return
    if (on) this.activeUrls.add(url)
    else {
      this.activeUrls.delete(url)
      this.trimBuffers()
    }
  }

  // ------------------------------------------------------------ clips 模式
  async play(messageId: string, clips: PlayClip[], startIndex = 0): Promise<void> {
    const gen = ++this.gen
    this.stopInternal(false)
    if (!clips.length) return
    this.mode = 'clips'
    this.clips = clips.slice()
    this.idx = Math.max(0, Math.min(startIndex, clips.length - 1))
    this.msgId = messageId
    this.stopped = false
    await this.playCurrent(gen)
  }

  append(messageId: string, clip: PlayClip): void {
    if (this.msgId !== messageId || this.mode !== 'clips') return
    this.clips.push(clip)
    void this.preload(clip.url)
    if (this.stopped || (!this.source && !this.starting)) {
      this.stopped = false
      void this.playCurrent(this.gen)
    }
    this.emit()
  }

  private async playCurrent(gen: number): Promise<void> {
    // 重入保护：preload 的 await 期间又来新请求时先记下，收尾后再跑最新的一次。
    // 否则新请求会被直接丢掉——拖动进度条反复切段时就会「声音没了」。
    if (this.starting) {
      this.pending = true
      return
    }
    this.starting = true
    try {
      if (this.stopped || this.mode !== 'clips' || gen !== this.gen) return
      const clip = this.clips[this.idx]
      if (!clip) {
        this.finishAll()
        return
      }
      const buf = await this.preload(clip.url)
      // await 期间可能已经被 stop()/play() 抢占，这里必须重新校验
      if (this.stopped || this.mode !== 'clips' || gen !== this.gen || this.source) return
      if (!buf) {
        this.idx++
        this.starting = false
        await this.playCurrent(gen)
        return
      }
      const nxt = this.clips[this.idx + 1]
      if (nxt) void this.preload(nxt.url)

      const ctx = this.ensureCtx()
      const src = ctx.createBufferSource()
      src.buffer = buf
      src.playbackRate.value = this._rate
      src.connect(this.gainNode!)
      const myIdx = this.idx
      const myUrl = clip.url
      const off = Math.max(0, Math.min(clip.startAt || 0, Math.max(0, buf.duration - 0.05)))
      this.markActive(myUrl, true)
      src.onended = (): void => {
        this.markActive(myUrl, false)
        if (this.source !== src) return
        this.source = null
        if (this.stopped) return
        this.onClipEnd.emit({ messageId: this.msgId || '', index: myIdx })
        this.idx++
        if (this.idx < this.clips.length) void this.playCurrent(this.gen)
        else this.finishAll()
      }
      this.source = src
      this.startedAt = ctx.currentTime - off / Math.max(0.1, this._rate)
      try {
        src.start(0, off)
      } catch {
        this.source = null
        this.markActive(myUrl, false)
        return
      }
      this.startLoop()
      this.emit()
    } finally {
      this.starting = false
      if (this.pending) {
        this.pending = false
        void this.playCurrent(this.gen)
      }
    }
  }

  // ------------------------------------------------------------ sfx 叠加通道
  /**
   * 播放一段与主播放并行的音效 / 台词（模型动作自带音效、点击音效、桌宠台词）。
   * 走同一条 analyser 链，所以口型照样会动，而且不会打断正在朗读的回复。
   */
  async playSfx(url: string, volume = 1): Promise<void> {
    if (!url) return
    const buf = await this.preload(url)
    if (!buf) return
    const ctx = this.ensureCtx()
    if (this.sfx.size >= SFX_LIMIT) {
      const oldest = this.sfx.values().next().value as AudioBufferSourceNode | undefined
      if (oldest) {
        try {
          oldest.stop()
        } catch {
          /* ignore */
        }
        this.sfx.delete(oldest)
      }
    }
    const src = ctx.createBufferSource()
    src.buffer = buf
    src.playbackRate.value = this._rate
    const g = ctx.createGain()
    g.gain.value = clamp(volume, 0, 2)
    src.connect(g)
    g.connect(this.gainNode!)
    this.markActive(url, true)
    src.onended = (): void => {
      this.sfx.delete(src)
      this.markActive(url, false)
      try {
        src.disconnect()
        g.disconnect()
      } catch {
        /* ignore */
      }
      if (!this.isPlaying) this.stopLoop()
    }
    this.sfx.add(src)
    try {
      src.start()
    } catch {
      this.sfx.delete(src)
      this.markActive(url, false)
      return
    }
    // 只启动采样循环，绝不去改 mode/stopped——
    // 否则旧播放列表会被「复活」，语音条会莫名其妙亮起来
    this.startLoop()
  }

  private stopSfx(): void {
    for (const s of this.sfx) {
      try {
        s.onended = null
        s.stop()
      } catch {
        /* ignore */
      }
    }
    this.sfx.clear()
  }

  // ------------------------------------------------------------ stream 模式
  /** 一次回复开始：重置排期基准，后续多段流会首尾相接 */
  beginStreamSession(messageId: string): void {
    this.gen++
    this.stopInternal(false)
    this.ensureCtx()
    this.mode = 'stream'
    this.msgId = messageId
    this.stopped = false
    this.streamNextAt = 0
    this.streamStartAt = 0
    this.streamSessionEnded = false
    this.activeStreams.clear()
    this.emit()
  }

  /** 整段回复结束（LLM 与合成流水线都收尾了）：等最后一个块播完就归零 */
  endStreamSession(): void {
    if (this.mode !== 'stream') return
    this.streamSessionEnded = true
    this.maybeFinishStream()
  }

  private maybeFinishStream(): void {
    if (this.mode !== 'stream' || this.stopped) return
    if (this.streamSources.size > 0 || this.activeStreams.size > 0) return
    if (!this.streamSessionEnded) return
    const ctx = this.ctx
    if (ctx && this.streamNextAt > ctx.currentTime + 0.02) return
    this.finishAll()
  }

  private streamStart(streamId: string, sampleRate: number): void {
    if (this.mode !== 'stream' || this.stopped || !streamId) return
    this.streamRate = Math.max(8000, Math.min(96000, sampleRate || 32000))
    this.activeStreams.add(streamId)
  }

  /** 把一段音频排到流式时间轴上 */
  private scheduleBuffer(buf: AudioBuffer, url?: string): void {
    const ctx = this.ensureCtx()
    const src = ctx.createBufferSource()
    src.buffer = buf
    src.playbackRate.value = this._rate
    src.connect(this.gainNode!)
    if (url) this.markActive(url, true)

    const now = ctx.currentTime
    // 起播留一点点缓冲抗抖动；若已落后于当前时间则立即续上
    if (this.streamNextAt < now + 0.02) {
      this.streamNextAt = now + 0.09
      if (!this.streamStartAt) this.streamStartAt = this.streamNextAt
    }
    const at = this.streamNextAt
    this.streamNextAt += buf.duration / Math.max(0.1, this._rate)
    this.streamSources.add(src)
    src.onended = (): void => {
      this.streamSources.delete(src)
      if (url) this.markActive(url, false)
      this.maybeFinishStream()
    }
    try {
      src.start(at)
    } catch {
      this.streamSources.delete(src)
      if (url) this.markActive(url, false)
      return
    }
    this.startLoop()
    this.emit()
  }

  private streamPcm(streamId: string, pcm: Uint8Array): void {
    if (this.mode !== 'stream' || this.stopped || !pcm || pcm.byteLength < 2) return
    // 拒绝上一个请求的迟到数据，避免跨请求串音
    if (!this.activeStreams.has(streamId)) return
    const ctx = this.ensureCtx()
    const bytes = pcm.byteLength - (pcm.byteLength % 2)
    if (bytes <= 0) return

    // 复制一份，避免跨进程传来的内存被复用
    const copy = new Uint8Array(bytes)
    copy.set(pcm.subarray(0, bytes))
    const view = new DataView(copy.buffer)
    const n = bytes / 2
    const buf = ctx.createBuffer(1, n, this.streamRate)
    const ch = buf.getChannelData(0)
    for (let i = 0; i < n; i++) ch[i] = view.getInt16(i * 2, true) / 32768
    this.scheduleBuffer(buf)
  }

  /**
   * 缓存命中的流式片段：主进程直接给 WAV 地址，
   * 这里解码后按同一条时间轴排期，保证顺序与衔接不变。
   */
  private streamClip(streamId: string, url: string): void {
    if (this.mode !== 'stream' || this.stopped || !url) return
    if (!this.activeStreams.has(streamId)) return
    void this.preload(url).then((buf) => {
      if (!buf || this.mode !== 'stream' || this.stopped) return
      if (!this.activeStreams.has(streamId)) return
      this.scheduleBuffer(buf, url)
    })
  }

  private streamEnd(streamId: string): void {
    this.activeStreams.delete(streamId)
    this.maybeFinishStream()
  }

  get isStreaming(): boolean {
    return this.mode === 'stream' && !this.stopped
  }

  // ------------------------------------------------------------ 公共
  private finishAll(): void {
    if (this.stopped && this.mode === 'idle' && this.sfx.size === 0) return
    this.stopped = true
    this.mode = 'idle'
    this.source = null
    this.clips = []
    this.idx = 0
    this.streamSessionEnded = false
    this.setMouth(0)
    if (this.sfx.size === 0) this.stopLoop()
    this.emit(true)
  }

  stop(): void {
    this.gen++
    this.stopInternal(true)
  }

  private stopInternal(emit: boolean): void {
    this.stopped = true
    if (this.source) {
      try {
        this.source.onended = null
        this.source.stop()
      } catch {
        /* ignore */
      }
      this.source = null
    }
    for (const s of this.streamSources) {
      try {
        s.onended = null
        s.stop()
      } catch {
        /* ignore */
      }
    }
    this.streamSources.clear()
    this.activeStreams.clear()
    this.streamNextAt = 0
    this.streamStartAt = 0
    this.streamSessionEnded = false
    this.activeUrls.clear()
    // 播放列表一律清干净：否则 emit() 会拿着上一条消息的状态去点亮语音条
    this.clips = []
    this.idx = 0
    this.mode = 'idle'
    if (emit) this.msgId = null
    this.stopSfx()
    this.stopLoop()
    this.setMouth(0)
    if (emit) this.emit(true)
  }

  get isPlaying(): boolean {
    if (this.sfx.size > 0) return true
    if (this.stopped) return false
    if (this.mode === 'stream') return this.streamSources.size > 0 || this.activeStreams.size > 0
    return !!this.source
  }

  get currentMessageId(): string | null {
    return this.msgId
  }

  private startLoop(): void {
    if (this.raf) return
    const tick = (): void => {
      this.raf = requestAnimationFrame(tick)
      this.tickMouth()
      this.emit()
    }
    this.raf = requestAnimationFrame(tick)
  }

  private stopLoop(): void {
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  private tickMouth(): void {
    if (!this.analyser) return
    const playing = this.isPlaying
    if (!this.params.enabled || !playing) {
      this.mouth = lerp(this.mouth, 0, 0.25)
      if (this.mouth < 0.004) {
        this.mouth = 0
        this.setMouth(0)
        // 没有声音时彻底停掉采样循环，避免空转
        if (!playing) this.stopLoop()
      } else {
        this.setMouth(this.mouth)
      }
      return
    }
    const n = this.analyser.fftSize
    if (!this.timeData || this.timeData.length !== n) this.timeData = new Uint8Array(n)
    const data = this.timeData
    this.analyser.getByteTimeDomainData(data)
    let sum = 0
    for (let i = 0; i < n; i++) {
      const v = (data[i] - 128) / 128
      sum += v * v
    }
    const rms = Math.sqrt(sum / n)
    const raw = clamp((rms - this.params.threshold) * 3.2 * this.params.gain, 0, this.params.max)
    this.mouth = lerp(this.mouth, raw, clamp(1 - this.params.smooth, 0.05, 1))
    this.setMouth(this.mouth)
  }

  private petTick = 0
  private setMouth(v: number): void {
    this.mouth = v
    this.onMouth.emit(v)
    if (this.pushToPet) {
      const now = performance.now()
      if (now - this.petTick > 22) {
        this.petTick = now
        try {
          window.yuki.pet.pushLipSync(+v.toFixed(3))
        } catch {
          /* ignore */
        }
      }
    }
  }

  private emit(force = false): void {
    // 状态更新不需要 60Hz，压到 ~30Hz 减少 React 重渲染
    const now = performance.now()
    if (!force && now - this.lastEmit < 30) return
    this.lastEmit = now

    if (this.mode === 'stream') {
      const ctx = this.ctx
      const total = this.streamStartAt ? Math.max(0, this.streamNextAt - this.streamStartAt) : 0
      const cur = ctx && this.streamStartAt ? clamp(ctx.currentTime - this.streamStartAt, 0, total) : 0
      this.publishState({
        messageId: this.msgId,
        index: 0,
        total: 1,
        playing: this.isPlaying,
        currentTime: cur,
        duration: total,
        streaming: true
      })
      return
    }
    const clip = this.clips[this.idx]
    const dur = clip ? this.durationOf(clip.url) || clip.duration || 0 : 0
    const cur = this.source && this.ctx ? Math.min(dur, (this.ctx.currentTime - this.startedAt) * this._rate) : 0
    this.publishState({
      messageId: this.msgId,
      index: this.idx,
      total: this.clips.length,
      playing: this.isPlaying,
      currentTime: cur,
      duration: dur,
      streaming: false
    })
  }

  private publishState(state: PlayState): void {
    this.playState = state
    this.onState.emit(state)
  }
}

export const audioBus = new AudioBus()

import type { SynthResult, TTSConfig, VoicePreset } from '../../../shared/types'
const HARD = /[。！？!?…\n\r；;]/
const SOFT = /[，,、：:—～~]/
const TAIL = /["'”’」』）)\]】…。！？!?]/
const SPEAKABLE = /[\p{L}\p{N}]/u

/** 清洗文本：去除动作/心理描写、Markdown 记号，只保留可朗读内容 */
export function cleanForTTS(raw: string, cfg: TTSConfig): string {
  let t = raw
  if (cfg.stripMarkdown) {
    t = t.replace(/```[\s\S]*?```/g, ' ')
    t = t.replace(/`([^`]*)`/g, '$1')
    t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    t = t.replace(/^\s{0,3}#{1,6}\s+/gm, '')
    t = t.replace(/^\s{0,3}>\s?/gm, '')
    t = t.replace(/(\*\*|__)(.*?)\1/g, '$2')
  }
  if (cfg.skipActions) {
    // 注意不要给长度上限：超过上限的动作描写不会被剥掉，
    // 会被原样念出来（连星号一起）
    t = t.replace(/\*[^*]*\*/g, ' ')
    t = t.replace(/（\s*动作[^）]*）/g, ' ')
  } else {
    t = t.replace(/\*/g, '')
  }
  if (cfg.skipParentheses) {
    t = t.replace(/（[^）]*）/g, ' ')
    t = t.replace(/\([^)\n]*\)/g, ' ')
  }
  t = t.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
  t = t.replace(/[ \t]+/g, ' ')
  t = t.replace(/\s*\n\s*/g, '\n')
  return t.trim()
}

function balancedAsterisks(s: string): boolean {
  return (s.match(/\*/g) || []).length % 2 === 0
}

/** 增量断句器：优先尽快切出第一句，之后按标点/长度切分 */
export class SentenceSplitter {
  private buf = ''
  private first = true

  constructor(private cfg: TTSConfig) {}

  feed(chunk: string): string[] {
    this.buf += chunk
    return this.drain(false)
  }

  flush(): string[] {
    const out = this.drain(true)
    if (this.buf.trim()) {
      out.push(this.buf)
      this.buf = ''
    }
    return out
  }

  /**
   * 本次切分的最小长度。
   *  首句：firstSegmentChars —— 越小出声越快
   *  后续：minSegmentChars —— 越小越容易出现「短句先播、长句等半天」的割裂感
   * 两者都不允许超过 maxSegmentChars。
   */
  private minLen(): number {
    const maxLen = Math.max(16, this.cfg.maxSegmentChars || 60)
    if (this.first) return Math.max(2, Math.min(maxLen, this.cfg.firstSegmentChars || 10))
    const want = Math.max(6, this.cfg.minSegmentChars || 18)
    return Math.min(maxLen, want)
  }

  /**
   * 找到本次可切出的位置：
   *   句末标点 与 「达到最小长度后的第一个次级标点」两个候选取更靠前者，
   *   保证第一句能在逗号处抢跑；都没有则按最大长度硬切。
   *   候选片段必须星号成对且含有可朗读字符，避免切碎动作描写或产生纯标点段。
   */
  private findCut(maxLen: number): number {
    const buf = this.buf
    const minLen = this.minLen()
    const usable = (head: string): boolean => balancedAsterisks(head) && SPEAKABLE.test(head)

    let hard = -1
    for (let i = 0; i < buf.length; i++) {
      if (!HARD.test(buf[i])) continue
      let end = i + 1
      while (end < buf.length && TAIL.test(buf[end])) end++
      // 太短的片段不切：否则「……你好？」会单独成句先合成先播，
      // 后面那一大句还在生成，听起来就像卡了很久
      if (end < minLen) continue
      if (!usable(buf.slice(0, end))) continue
      hard = end
      break
    }

    let soft = -1
    if (buf.length >= minLen) {
      for (let i = minLen - 1; i < buf.length; i++) {
        if (!SOFT.test(buf[i])) continue
        if (!usable(buf.slice(0, i + 1))) continue
        soft = i + 1
        break
      }
    }

    let cut = -1
    if (hard >= 0 && soft >= 0) cut = Math.min(hard, soft)
    else if (hard >= 0) cut = hard
    else if (soft >= 0) cut = soft

    if (cut > 0 && cut <= maxLen) return cut

    // 首句抢跑：AI 开头如果迟迟没有标点（比如先写了半句动作描写），
    // 也必须在 firstSegmentChars×2 左右切一刀，否则「实时」会退化成等整段。
    if (this.first) {
      const rush = Math.max(6, Math.min(maxLen, (this.cfg.firstSegmentChars || 8) * 2))
      if (buf.length >= rush) {
        const early = this.boundedCut(buf, rush, usable)
        if (early > 0) return early
      }
    }

    // 超过上限：在 maxLen 附近找一个合法切点。
    // 以前这里找不到就直接 return -1，于是一整段（甚至整条回复）都憋到 flush() 才发声，
    // 「第一句快速出声」直接失效。
    const bounded = this.boundedCut(buf, maxLen, usable)
    if (bounded > 0) return bounded
    return cut > 0 ? cut : -1
  }

  /** 在 maxLen 附近寻找「星号成对 + 含可朗读字符」的切点 */
  private boundedCut(buf: string, maxLen: number, usable: (s: string) => boolean): number {
    const limit = Math.min(buf.length, maxLen + 24)
    for (let k = maxLen; k < limit; k++) {
      if (/[\s，,、：:—～~]/.test(buf[k]) && usable(buf.slice(0, k))) return k
    }
    for (let k = maxLen; k < limit; k++) {
      if (usable(buf.slice(0, k))) return k
    }
    return -1
  }

  private drain(final: boolean): string[] {
    const out: string[] = []
    const maxLen = Math.max(16, this.cfg.maxSegmentChars || 60)

    for (let guard = 0; guard < 512; guard++) {
      const cut = this.findCut(maxLen)
      if (cut <= 0) break
      const seg = this.buf.slice(0, cut)
      this.buf = this.buf.slice(cut)
      out.push(seg)
      this.first = false
    }

    if (final && this.buf.trim()) {
      out.push(this.buf)
      this.buf = ''
      this.first = false
    }
    return out
  }
}

export interface PipelineClip {
  index: number
  url: string
  duration: number
  text: string
  ms: number
  cached: boolean
}

export interface PipelineOptions {
  voice: VoicePreset
  cfg: TTSConfig
  group: string
  onClip: (clip: PipelineClip) => void
  onError?: (msg: string, text: string) => void
  /** 流式模式下第一段开始推流前触发，用于建立播放会话 */
  onStreamSessionStart?: () => void
}

export function isStreamMode(cfg: TTSConfig): boolean {
  return cfg.mode === 'v2' && !!cfg.streamPlayback
}

/** 给任意 promise 加兜底超时，超时按失败处理，避免整条流水线卡死 */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('合成超时（' + Math.round(ms / 1000) + 's）')), ms)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      }
    )
  })
}

/**
 * 流式语音流水线：
 *   LLM 增量文本 -> 断句 -> 并行提交 GPT-SoVITS -> 严格按序回调
 * 第一句以最高优先级抢占并发额度，配合缓存实现"几乎无延迟"。
 */
export class SpeechPipeline {
  private splitter: SentenceSplitter
  private seq = 0
  private results: (SynthResult | 'pending' | 'failed')[] = []
  private emitted = 0
  private jobs: Promise<void>[] = []
  private cancelled = false
  private stream = false
  private chain: Promise<void> = Promise.resolve()
  private sessionStarted = false

  constructor(private opts: PipelineOptions) {
    this.splitter = new SentenceSplitter(opts.cfg)
    this.stream = isStreamMode(opts.cfg)
  }

  feed(delta: string): void {
    if (this.cancelled) return
    for (const seg of this.splitter.feed(delta)) this.submit(seg)
  }

  async finish(): Promise<void> {
    if (this.cancelled) return
    for (const seg of this.splitter.flush()) this.submit(seg)
    if (this.stream) await this.chain.catch(() => undefined)
    await Promise.allSettled(this.jobs)
  }

  cancel(): void {
    this.cancelled = true
    try {
      window.yuki.tts.cancelGroup(this.opts.group)
    } catch {
      /* ignore */
    }
  }

  get count(): number {
    return this.seq
  }

  private submit(rawSeg: string): void {
    const text = cleanForTTS(rawSeg, this.opts.cfg)
    if (!text || !/[\p{L}\p{N}]/u.test(text)) return

    if (this.stream) {
      const index = this.seq++
      if (!this.sessionStarted) {
        this.sessionStarted = true
        this.opts.onStreamSessionStart?.()
      }
      // 流式必须串行，保证多段音频首尾相接且顺序正确
      this.chain = this.chain.then(async () => {
        if (this.cancelled) return
        try {
          const r = await window.yuki.tts.synthStream({
            text,
            voice: this.opts.voice,
            cfg: this.opts.cfg,
            streamId: this.opts.group + '#' + index,
            seq: index,
            group: this.opts.group
          })
          if (this.cancelled) return
          if (r.ok) {
            this.opts.onClip({
              index,
              url: r.url,
              duration: r.duration,
              text: r.text,
              ms: r.ms,
              cached: r.cached
            })
          } else if (this.opts.onError) {
            this.opts.onError(r.error || '合成失败', text)
          }
        } catch (e: any) {
          this.opts.onError?.(String(e?.message || e), text)
        }
      })
      return
    }

    const index = this.seq++
    this.results.push('pending')
    const job = (async (): Promise<void> => {
      try {
        // 合成调用必须带兜底超时：只要有一句永远不返回，
        // drain() 就会卡在 pending 上，整条回复永远不 finalize（generating 卡死）
        const r = await withTimeout<SynthResult>(
          window.yuki.tts.synth({
            text,
            voice: this.opts.voice,
            cfg: this.opts.cfg,
            seq: index,
            group: this.opts.group
          }) as Promise<SynthResult>,
          Math.max(8000, (this.opts.cfg.timeoutMs || 60000) + 8000)
        )
        this.results[index] = r.ok ? r : 'failed'
        if (!r.ok && this.opts.onError) this.opts.onError(r.error || '合成失败', text)
      } catch (e: any) {
        this.results[index] = 'failed'
        if (this.opts.onError) this.opts.onError(String(e?.message || e), text)
      } finally {
        this.drain()
      }
    })()
    this.jobs.push(job)
  }

  private drain(): void {
    if (this.cancelled) return
    while (this.emitted < this.results.length) {
      const r = this.results[this.emitted]
      if (r === 'pending') break
      const i = this.emitted
      this.emitted++
      if (r !== 'failed' && r.ok) {
        this.opts.onClip({
          index: i,
          url: r.url,
          duration: r.duration,
          text: r.text,
          ms: r.ms,
          cached: r.cached
        })
      }
    }
  }
}

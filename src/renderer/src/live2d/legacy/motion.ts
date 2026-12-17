// Independent adapter for the motion callbacks used by pixi-live2d-display.
// All queue, fade and physics timestamps are milliseconds.
type Param = string | number
interface Model {
  getParamFloat(id: Param): number
  setParamFloat(id: Param, value: number, weight?: number): void
}
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n))
const unit = (n: number) => clamp(n, 0, 1)
const fade = (elapsed: number, duration: number) =>
  duration <= 0 || elapsed >= duration ? 1 : (1 - Math.cos(Math.PI * unit(elapsed / duration))) / 2

export class UtSystem {
  private static manualTime: number | undefined
  static getUserTimeMSec(): number { return this.manualTime ?? performance.now() }
  static setUserTimeMSec(time: number): void { this.manualTime = time >= 0 && Number.isFinite(time) ? time : undefined }
  static resetUserTimeMSec(): void { this.manualTime = undefined }
}

class QueueEntry {
  private finished = false
  readonly startTimeMSec = UtSystem.getUserTimeMSec()
  endTimeMSec: number

  constructor(readonly motion: AMotion, readonly id: number) {
    const duration = motion.getDurationMSec()
    this.endTimeMSec = duration < 0 ? Infinity : this.startTimeMSec + duration
  }

  isFinished(): boolean { return this.finished }
  setFinished(value: boolean): void { this.finished = value }
  startFadeOut(ms: number): void {
    this.endTimeMSec = Math.min(this.endTimeMSec, UtSystem.getUserTimeMSec() + Math.max(0, ms))
  }
}

export class AMotion {
  private fadeIn = 1000
  private fadeOut = 1000
  private weight = 1

  getDurationMSec(): number { return -1 }
  getFadeIn(): number { return this.fadeIn }
  getFadeOut(): number { return this.fadeOut }
  getWeight(): number { return this.weight }
  setFadeIn(ms: number): void { if (Number.isFinite(ms)) this.fadeIn = Math.max(0, ms) }
  setFadeOut(ms: number): void { if (Number.isFinite(ms)) this.fadeOut = Math.max(0, ms) }
  setWeight(weight: number): void { if (Number.isFinite(weight)) this.weight = unit(weight) }

  protected blend(now: number, entry: QueueEntry, fadeIn = this.fadeIn, fadeOut = this.fadeOut): number {
    return this.weight * fade(now - entry.startTimeMSec, fadeIn) * fade(entry.endTimeMSec - now, fadeOut)
  }

  updateParam(model: Model, entry: QueueEntry): void {
    if (entry.isFinished()) return
    const now = UtSystem.getUserTimeMSec()
    this.updateParamExe(model, now, this.blend(now, entry), entry)
    if (now >= entry.endTimeMSec) entry.setFinished(true)
  }

  // Pixi expressions extend AMotion and implement this callback directly.
  updateParamExe(_model: Model, _now: number, _weight: number, _entry: QueueEntry): void {}
}

export class MotionQueueManager {
  private serial = 0
  private entries: QueueEntry[] = []

  startMotion(motion: AMotion, _disposeOnFinish = false): number {
    for (const current of this.entries) current.startFadeOut(current.motion.getFadeOut())
    const entry = new QueueEntry(motion, ++this.serial)
    this.entries.push(entry)
    return entry.id
  }

  stopAllMotions(): void {
    for (const entry of this.entries) entry.setFinished(true)
    this.entries = []
  }

  isFinished(id?: number): boolean {
    return !this.entries.some(entry => !entry.isFinished() && (id === undefined || id === entry.id))
  }

  updateParam(model: Model): boolean {
    if (!this.entries.length) return false
    // The Pixi finish callback may synchronously start another motion.
    const active = this.entries
    const count = active.length
    for (let i = 0; i < count; i++) {
      const entry = active[i]
      if (!entry.isFinished()) entry.motion.updateParam(model, entry)
    }
    if (this.entries.some(e => e.isFinished())) this.entries = this.entries.filter(e => !e.isFinished())
    return true
  }
}

interface Track {
  id: string
  values: Float32Array
  stepped: boolean
  fadeIn?: number
  fadeOut?: number
}

export class Live2DMotion extends AMotion {
  private tracks: Track[] = []
  private fps = 30
  private frames = 0
  private looping = false
  private loopFade = false
  onFinishHandler?: (motion: Live2DMotion) => void

  static loadMotion(data: ArrayBuffer | ArrayBufferView | string): Live2DMotion {
    const text = typeof data === 'string' ? data : new TextDecoder().decode(data)
    const motion = new Live2DMotion()
    const fades = new Map<string, number>()
    for (const row of text.split(/[\r\n]+/)) {
      const line = row.trim()
      const split = line.indexOf('=')
      if (split < 1 || line.startsWith('#') || line.startsWith('//')) continue
      const id = line.slice(0, split).trim()
      const raw = line.slice(split + 1).split('#', 1)[0].trim()
      if (id.startsWith('$')) {
        const value = Number(raw)
        if (!Number.isFinite(value)) continue
        if (id === '$fps' && value > 0 && value <= 1000) motion.fps = value
        else if (id === '$fadein') motion.setFadeIn(value)
        else if (id === '$fadeout') motion.setFadeOut(value)
        else if (id === '$loop') motion.setLoop(value !== 0)
        else if (/^\$fade(in|out):/.test(id) && value >= 0) fades.set(id, value)
        continue
      }
      const samples = raw.split(',').map(v => v.trim()).filter(Boolean).map(Number)
      if (!samples.length || !samples.every(v => Number.isFinite(Math.fround(v)))) continue
      motion.frames = Math.max(motion.frames, samples.length)
      motion.tracks.push({ id, values: Float32Array.from(samples), stepped: id.startsWith('VISIBLE:') })
    }
    if (!motion.frames) throw new Error('动作文件没有可播放的参数轨道')
    for (const track of motion.tracks) {
      track.fadeIn = fades.get('$fadein:' + track.id)
      track.fadeOut = fades.get('$fadeout:' + track.id)
    }
    return motion
  }

  getLoopDurationMSec(): number { return this.frames * 1000 / this.fps }
  override getDurationMSec(): number { return this.looping ? -1 : this.getLoopDurationMSec() }
  setLoop(loop: boolean): void { this.looping = loop }
  isLoop(): boolean { return this.looping }
  setLoopFadeIn(enabled: boolean): void { this.loopFade = enabled }

  override updateParamExe(model: Model, now: number, weight: number, entry: QueueEntry): void {
    const elapsed = Math.max(0, now - entry.startTimeMSec)
    const time = this.looping ? elapsed % this.getLoopDurationMSec() : elapsed
    const position = time * this.fps / 1000
    const frame = Math.floor(position)
    const fraction = position - frame
    for (const track of this.tracks) {
      const { values, id, stepped } = track
      const index = Math.min(frame, values.length - 1)
      const next = Math.min(index + 1, values.length - 1)
      const target = stepped ? values[index] : values[index] + (values[next] - values[index]) * fraction
      // Pose reads VISIBLE:* parameters as binary switches. Never interpolate them.
      if (stepped) { model.setParamFloat(id, target); continue }
      let mix = weight
      if (this.looping && this.loopFade) {
        mix = this.getWeight() * fade(time, track.fadeIn ?? this.getFadeIn()) *
          fade(entry.endTimeMSec - now, track.fadeOut ?? this.getFadeOut())
      } else if (track.fadeIn !== undefined || track.fadeOut !== undefined) {
        mix = this.blend(now, entry, track.fadeIn, track.fadeOut)
      }
      if (mix > 0) {
        const from = model.getParamFloat(id) || 0
        model.setParamFloat(id, mix >= 1 ? target : from + (target - from) * mix)
      }
    }
  }
}

interface Link { type: number; id: Param; scale: number; weight: number }

// Each hair strand is a damped pendulum. Moving the pivot shifts the tip's local
// coordinates, while the angle channel steers the equilibrium direction.
export class PhysicsHair {
  static readonly Src = { SRC_TO_X: 1, SRC_TO_Y: 2, SRC_TO_G_ANGLE: 3 }
  static readonly Target = { TARGET_FROM_ANGLE: 3, TARGET_FROM_ANGLE_V: 4 }
  private sources: Link[] = []
  private targets: Link[] = []
  private length = 0.2
  private damping = 4
  private previous?: number
  private x = 0
  private y = 0
  private angle = 0
  private velocity = 0

  setup(length: number, resistance: number, mass: number): void {
    this.length = clamp(length || 0.2, 0.01, 10)
    this.damping = clamp((resistance || 0.5) / (mass || 0.1), 0.5, 25)
    this.previous = undefined
    this.angle = this.velocity = 0
  }

  addSrcParam(type: number, id: Param, scale = 1, weight = 1): void {
    this.sources.push({ type, id, scale, weight: unit(weight) })
  }

  addTargetParam(type: number, id: Param, scale = 1, weight = 1): void {
    this.targets.push({ type, id, scale, weight: unit(weight) })
  }

  update(model: Model, elapsed = UtSystem.getUserTimeMSec()): void {
    let x = 0, y = 0, tilt = 0
    for (const link of this.sources) {
      const value = (model.getParamFloat(link.id) || 0) * link.scale * link.weight
      if (link.type === PhysicsHair.Src.SRC_TO_X) x += value
      else if (link.type === PhysicsHair.Src.SRC_TO_Y) y += value
      else tilt += value
    }
    const seconds = this.previous === undefined ? 0 : (elapsed - this.previous) / 1000
    const rest = clamp(tilt, -85, 85) * Math.PI / 180
    if (this.previous === undefined || seconds < 0 || seconds > 0.35) {
      this.angle = rest
      this.velocity = 0
    } else if (seconds > 0) {
      const steps = Math.ceil(seconds * 120)
      const dt = seconds / steps
      const dx = (x - this.x) / steps
      const dy = (y - this.y) / steps
      const decay = Math.exp(-this.damping * dt)
      for (let i = 0; i < steps; i++) {
        this.angle -= (dx * Math.cos(this.angle) - dy * Math.sin(this.angle)) / this.length
        this.velocity = (this.velocity + dt * 9.81 / this.length * Math.sin(rest - this.angle)) * decay
        this.angle = clamp(this.angle + dt * this.velocity, -Math.PI / 2, Math.PI / 2)
      }
    }
    this.x = x
    this.y = y
    this.previous = elapsed
    for (const link of this.targets) {
      const output = link.type === 1 ? this.length * Math.sin(this.angle) :
        link.type === 2 ? this.length * (1 - Math.cos(this.angle)) :
          (link.type === 4 ? this.velocity : this.angle) * 180 / Math.PI
      const old = model.getParamFloat(link.id) || 0
      model.setParamFloat(link.id, old + (output * link.scale - old) * link.weight)
    }
  }
}

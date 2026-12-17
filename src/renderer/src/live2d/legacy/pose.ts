import type { LegacyDeformer, LegacyMesh, LegacyModel, LegacyNode, LegacyPivot, LegacyWarp } from './reader'

/** 每个实例独立持有的画布坐标，纹理、索引及关键帧始终来自只读的模型。 */
export interface LegacyDrawable {
  readonly id: string
  readonly index: number
  readonly mesh: LegacyMesh
  readonly vertices: Float32Array
  opacity: number
  order: number
}

interface Channel {
  value: number
  min: number
  max: number
}

function clamp(x: number, lo = 0, hi = 1): number {
  return Math.max(lo, Math.min(x, hi))
}

function parameter(channels: Map<string, Channel>, id: string): Channel {
  let channel = channels.get(id)
  if (!channel) {
    channel = { value: 0, min: -Infinity, max: Infinity }
    channels.set(id, channel)
  }
  return channel
}

interface Axis extends LegacyPivot {
  channel: Channel
  stride: number
  last: number
}

/** 第一个参数在关键帧表中变化最快。每个维度只取包围当前值的两个采样点。 */
class Weights {
  private axes: Axis[]
  private initialized = false
  readonly frames: Uint32Array
  readonly coefficients: Float64Array
  count = 1

  constructor(node: LegacyNode, channels: Map<string, Channel>, frameCount: number) {
    let stride = 1
    let capacity = 1
    this.axes = []
    for (const axis of node.pivots) {
      if (axis.values.length < 2) continue
      this.axes.push({ ...axis, channel: parameter(channels, axis.id), stride, last: NaN })
      stride *= axis.values.length
      capacity *= 2
    }
    if (stride !== frameCount) throw new Error('模型关键帧数量不符 · ' + node.id)
    this.frames = new Uint32Array(capacity)
    this.coefficients = new Float64Array(capacity)
  }

  refresh(): boolean {
    let changed = !this.initialized
    for (const axis of this.axes) {
      if (axis.channel.value !== axis.last) changed = true
    }
    if (!changed) return false
    this.initialized = true
    this.count = 1
    this.frames[0] = 0
    this.coefficients[0] = 1
    for (const axis of this.axes) {
      const { values, stride } = axis
      const x = axis.last = axis.channel.value
      let a = 0
      let b = values.length - 1
      while (b - a > 1) {
        const mid = (a + b) >>> 1
        if (values[mid] <= x) a = mid
        else b = mid
      }
      const t = values[a] === values[b] ? 0 : clamp((x - values[a]) / (values[b] - values[a]))
      if (t === 0 || t === 1) {
        const offset = stride * (t === 0 ? a : b)
        for (let i = 0; i < this.count; i++) this.frames[i] += offset
      } else {
        for (let i = 0; i < this.count; i++) {
          const j = this.count + i
          this.frames[j] = this.frames[i] + b * stride
          this.frames[i] += a * stride
          this.coefficients[j] = this.coefficients[i] * t
          this.coefficients[i] *= 1 - t
        }
        this.count *= 2
      }
    }
    return true
  }

  scalar(samples: Float32Array | Int32Array, fallback: number): number {
    if (!samples.length) return fallback
    if (samples.length === 1) return samples[0]
    let value = 0
    for (let i = 0; i < this.count; i++) value += (samples[this.frames[i]] ?? fallback) * this.coefficients[i]
    return value
  }

  points(frames: Float32Array[], out: Float32Array): void {
    if (this.count === 1) {
      out.set(frames[this.frames[0]])
      return
    }
    for (let j = 0; j < out.length; j++) {
      let value = 0
      for (let i = 0; i < this.count; i++) value += frames[this.frames[i]][j] * this.coefficients[i]
      out[j] = value
    }
  }
}

/** 网格使用归一化坐标。边界外沿最近网格的切向延伸，不把越界顶点挤到轮廓线上。 */
function warp(points: Float32Array, grid: Float32Array, { columns, rows }: LegacyWarp): void {
  const stride = (columns + 1) * 2
  for (let i = 0; i < points.length; i += 2) {
    const u = points[i] * columns
    const v = points[i + 1] * rows
    const col = clamp(Math.floor(u), 0, columns - 1)
    const row = clamp(Math.floor(v), 0, rows - 1)
    const top = row * stride + col * 2
    const bottom = top + stride
    const x = u - col
    const y = v - row
    const xy = x * y - (x - clamp(x)) * (y - clamp(y))
    const w00 = 1 - x - y + xy
    const w10 = x - xy
    const w01 = y - xy
    for (let d = 0; d <= 1; d++) {
      points[i + d] = grid[top + d] * w00 + grid[top + 2 + d] * w10 +
        grid[bottom + d] * w01 + grid[bottom + 2 + d] * xy
    }
  }
}

/** 从父到子只变换一次控制网格，再供它的所有子网格共享。 */
class Deformer {
  readonly weights: Weights
  readonly points: Float32Array
  changed = false
  opacity = 1
  private scale = 1
  private mirrored = false

  constructor(readonly node: LegacyDeformer, readonly parent: Deformer | undefined, channels: Map<string, Channel>) {
    const isWarp = node.kind === 'warp'
    this.weights = new Weights(node, channels, isWarp ? node.points.length : node.transforms.length)
    this.points = new Float32Array(isWarp ? node.points[0].length : 6)
    if (isWarp && (node.columns < 1 || node.rows < 1 ||
      (node.columns + 1) * (node.rows + 1) * 2 !== this.points.length)) {
      throw new Error('变形网格尺寸不符 · ' + node.id)
    }
  }

  update(): void {
    const { weights, node, parent, points } = this
    this.changed = weights.refresh() || !!parent?.changed
    if (!this.changed) return
    this.opacity = clamp(weights.scalar(node.opacity, 1)) * (parent?.opacity ?? 1)
    this.scale = parent?.scale ?? 1
    this.mirrored = parent?.mirrored ?? false
    if (node.kind === 'warp') {
      weights.points(node.points, points)
      parent?.map(points)
      return
    }

    let x = 0, y = 0, sx = 0, sy = 0, degrees = 0
    for (let i = 0; i < weights.count; i++) {
      const key = node.transforms[weights.frames[i]]
      const weight = weights.coefficients[i]
      x += key.x * weight
      y += key.y * weight
      sx += key.scaleX * weight * (key.flipX ? -1 : 1)
      sy += key.scaleY * weight * (key.flipY ? -1 : 1)
      degrees += key.angle * weight
    }
    const angle = degrees * Math.PI / 180
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    // 用原点与两个单位向量描述局部坐标系。父网格的单位是 UV，子旋转器的单位是像素。
    const step = parent?.node.kind === 'warp' ? 0.0005 : 1
    points[0] = x
    points[1] = y
    points[2] = x + cos * step
    points[3] = y + sin * step
    points[4] = x - sin * step
    points[5] = y + cos * step
    parent?.map(points)
    for (let j = 2; j < 6; j += 2) {
      points[j] -= points[0]
      points[j + 1] -= points[1]
    }
    if (parent?.node.kind === 'warp') {
      const ratio = this.scale / (Math.hypot(points[2], points[3]) || 1)
      points[2] *= ratio
      points[3] *= ratio
      points[4] = this.mirrored ? points[3] : -points[3]
      points[5] = this.mirrored ? -points[2] : points[2]
    }
    points[2] *= sx
    points[3] *= sx
    points[4] *= sy
    points[5] *= sy
    this.scale *= Math.sqrt(Math.abs(sx * sy))
    if (sx * sy < 0) this.mirrored = !this.mirrored
  }

  map(vertices: Float32Array): void {
    const p = this.points
    if (this.node.kind === 'warp') return warp(vertices, p, this.node)
    for (let i = 0; i < vertices.length; i += 2) {
      const x = vertices[i]
      const y = vertices[i + 1]
      vertices[i] = p[0] + p[2] * x + p[4] * y
      vertices[i + 1] = p[1] + p[3] * x + p[5] * y
    }
  }
}

interface MeshState {
  parent?: Deformer
  weights: Weights
  drawable: LegacyDrawable
  part: Channel
  opacity: number
}

function compareDrawables(a: LegacyDrawable, b: LegacyDrawable): number {
  return a.order - b.order || a.index - b.index
}

export class LegacyPose {
  private readonly parameters = new Map<string, Channel>()
  private readonly parts = new Map<string, Channel>()
  private readonly deformers: Deformer[] = []
  private readonly meshes: MeshState[]
  private readonly sorted: LegacyDrawable[]
  private dirty = true

  constructor(readonly model: LegacyModel) {
    for (const p of model.parameters) this.parameters.set(p.id, { value: p.defaultValue, min: p.min, max: p.max })
    for (const p of model.parts) this.parts.set(p.id, { value: Number(p.visible), min: 0, max: 1 })

    // 文件顺序并不保证父级先出现，迭代回溯避免过深的层级耗尽调用栈。
    const pending = new Map(model.deformers.map(node => [node.id, node]))
    const resolved = new Map<string, Deformer>()
    for (const node of model.deformers) {
      if (resolved.has(node.id)) continue
      const chain: LegacyDeformer[] = []
      let next: LegacyDeformer | undefined = node
      while (next && !resolved.has(next.id)) {
        if (chain.length >= model.deformers.length) throw new Error('模型存在循环变形层级')
        chain.push(next)
        next = pending.get(next.parent)
      }
      while (chain.length) {
        const parent = chain.pop()!
        const frame = new Deformer(parent, resolved.get(parent.parent), this.parameters)
        resolved.set(parent.id, frame)
        this.deformers.push(frame)
      }
    }
    this.meshes = model.meshes.map((mesh, index) => ({
      parent: resolved.get(mesh.parent),
      weights: new Weights(mesh, this.parameters, mesh.points.length),
      drawable: { id: mesh.id, index, mesh, vertices: new Float32Array(mesh.points[0].length), opacity: 0, order: 0 },
      part: this.part(mesh.part),
      opacity: 1
    }))
    this.sorted = this.meshes.map(state => state.drawable)
  }

  private part(id: string): Channel {
    if (!this.parts.has(id)) this.parts.set(id, { value: 1, min: 0, max: 1 })
    return this.parts.get(id)!
  }

  private set(channel: Channel, value: number): void {
    if (!Number.isFinite(value)) return
    const next = clamp(value, channel.min, channel.max)
    if (next === channel.value) return
    channel.value = next
    this.dirty = true
  }

  getParameter(id: string): number { return this.parameters.get(id)?.value ?? 0 }
  setParameter(id: string, value: number): void { this.set(parameter(this.parameters, id), value) }
  getPartOpacity(id: string): number { return this.parts.get(id)?.value ?? 1 }
  setPartOpacity(id: string, opacity: number): void { this.set(this.part(id), opacity) }

  /** 返回复用的绘制列表。透明部件也保留，以便按 ID 查找蒙版。 */
  update(): LegacyDrawable[] {
    if (!this.dirty) return this.sorted
    let reorder = false
    for (const frame of this.deformers) frame.update()
    for (const state of this.meshes) {
      const { drawable, parent, weights } = state
      const { mesh, vertices } = drawable
      if (weights.refresh() || parent?.changed) {
        weights.points(mesh.points, vertices)
        parent?.map(vertices)
        state.opacity = clamp(weights.scalar(mesh.opacity, 1)) * (parent?.opacity ?? 1)
        const order = Math.round(weights.scalar(mesh.drawOrders, 0))
        if (order !== drawable.order) reorder = true
        drawable.order = order
      }
      drawable.opacity = state.opacity * state.part.value
    }
    if (reorder) this.sorted.sort(compareDrawables)
    this.dirty = false
    return this.sorted
  }
}

/** Read-only geometry shared by legacy model instances. The frame state lives separately. */
export interface LegacyParameter {
  id: string
  min: number
  max: number
  defaultValue: number
}

export interface LegacyPart {
  id: string
  visible: boolean
  locked: boolean
}

export interface LegacyPivot {
  id: string
  values: Float32Array
}

export interface LegacyNode {
  id: string
  parent: string
  part: string
  pivots: LegacyPivot[]
  opacity: Float32Array
}

export interface LegacyTransform {
  x: number
  y: number
  scaleX: number
  scaleY: number
  angle: number
  flipX: boolean
  flipY: boolean
}

export interface LegacyWarp extends LegacyNode {
  kind: 'warp'
  columns: number
  rows: number
  points: Float32Array[]
}

export interface LegacyRotation extends LegacyNode {
  kind: 'rotation'
  transforms: LegacyTransform[]
}

export type LegacyDeformer = LegacyWarp | LegacyRotation

export interface LegacyMesh extends LegacyNode {
  points: Float32Array[]
  drawOrders: Int32Array
  indices: Uint16Array
  uvs: Float32Array
  texture: number
  blend: number
  culling: boolean
  masks: string[]
}

export interface LegacyModel {
  width: number
  height: number
  parameters: LegacyParameter[]
  parts: LegacyPart[]
  deformers: LegacyDeformer[]
  meshes: LegacyMesh[]
}

/*
 * Big-endian MOC stream, distinct from the offset tables used by MOC3.
 * Tags and lengths use the same high-group-first, seven-bit encoding. A reference
 * counts completed tagged records, including lists, but not inline scalar arrays.
 * Keep the record table private so input cannot instantiate arbitrary objects.
 */
const tags = {
  emptyId: 0, list: 15, indices: 25, floats: 27, reference: 33,
  meshId: 50, deformerId: 51, parameterId: 60,
  warp: 65, pivots: 66, pivot: 67, rotation: 68, transform: 69, mesh: 70,
  parameter: 131, part: 133, partId: 134, model: 136, parameters: 137
} as const

type Stored = { tag: number; role: string; value: unknown }
type Group = LegacyPart & { deformers: LegacyDeformer[]; meshes: LegacyMesh[] }

class MocStream {
  private cursor = 0
  private version = 0
  private readonly bytes: Uint8Array
  private readonly view: DataView
  private readonly records: Stored[] = []
  private readonly utf8 = new TextDecoder('utf-8', { fatal: true })

  constructor(input: Uint8Array | ArrayBuffer) {
    this.bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength)
    if (this.view.byteLength > 64 * 1024 * 1024) this.fail('model too large')
  }

  private fail(reason: string): never {
    throw new Error('MOC @' + this.cursor + ': ' + reason)
  }

  private byte(): number {
    if (this.cursor >= this.view.byteLength) this.fail('unexpected end of stream')
    return this.bytes[this.cursor++]
  }

  private packed(max = 0xffff): number {
    let result = 0
    for (let i = 0; i < 4; i++) {
      const group = this.byte()
      result = result * 128 + (group & 127)
      if (result > max) this.fail('invalid length or tag')
      if (group < 128) return result
    }
    return this.fail('unterminated length')
  }

  private integer(): number {
    if (this.cursor + 4 > this.view.byteLength) this.fail('truncated integer')
    const x = this.view.getInt32(this.cursor)
    this.cursor += 4
    return x
  }

  private number(): number {
    if (this.cursor + 4 > this.view.byteLength) this.fail('truncated number')
    const x = this.view.getFloat32(this.cursor)
    this.cursor += 4
    if (!Number.isFinite(x)) this.fail('invalid coordinate')
    return x
  }

  private size(max: number, min = 1): number {
    const n = this.integer()
    if (n < min || n > max) this.fail('invalid dimension')
    return n
  }

  private record<T>(type: number | readonly number[], read: (tag: number) => T, role = ''): T {
    const tag = this.packed()
    const valid = (value: number) => typeof type === 'number' ? value === type : type.includes(value)
    if (tag === tags.reference) {
      const previous = this.records[this.integer()]
      if (!previous || previous.role !== role || !valid(previous.tag)) this.fail('invalid reference')
      return previous.value as T
    }
    if (!valid(tag)) this.fail('unexpected record type ' + tag)
    if (this.records.length >= 500000) this.fail('too many records')
    const value = read(tag)
    this.records.push({ tag, role, value })
    return value
  }

  private list<T>(role: string, read: () => T): T[] {
    return this.record(tags.list, () => {
      const n = this.packed(65536)
      if (n > this.view.byteLength - this.cursor) this.fail('truncated list')
      const items: T[] = []
      for (let i = 0; i < n; i++) items.push(read())
      return items
    }, role)
  }

  private id(tag: number, nullable = false): string {
    // A null mask has its own record number. Later meshes can share this exact ID.
    return this.record(nullable ? [tag, tags.emptyId] : tag, type => {
      if (type === tags.emptyId) return ''
      const length = this.packed(4096)
      const end = this.cursor + length
      if (end > this.view.byteLength) this.fail('truncated ID')
      const text = this.utf8.decode(this.bytes.subarray(this.cursor, end))
      this.cursor = end
      return text
    })
  }

  private fields(expected: number): void {
    if (this.packed(1048576) !== expected || this.cursor + expected * 4 > this.view.byteLength) {
      this.fail('inconsistent array size')
    }
  }

  private floats(n: number): Float32Array {
    this.fields(n)
    const result = new Float32Array(n)
    for (let j = 0; j < n; j++) result[j] = this.number()
    return result
  }

  private vector(n: number): Float32Array {
    const result = this.record(tags.floats, () => this.floats(n))
    if (result.length !== n) this.fail('invalid vector reference')
    return result
  }

  private parameter(): LegacyParameter {
    return this.record(tags.parameter, () => {
      const min = this.number()
      const max = this.number()
      const defaultValue = this.number()
      const id = this.id(tags.parameterId)
      if (min > max) this.fail('inverted parameter range')
      return { id, min, max, defaultValue }
    })
  }

  private keys(): { pivots: LegacyPivot[]; count: number } {
    const pivots = this.record(tags.pivots, () => this.list('pivots', () =>
      this.record(tags.pivot, () => {
        const id = this.id(tags.parameterId)
        const values = this.vector(this.size(65536))
        for (let i = 1; i < values.length; i++) {
          if (values[i] <= values[i - 1]) this.fail('unordered parameter keys')
        }
        return { id, values }
      })
    ))
    if (pivots.length > 32) this.fail('too many parameter dimensions')
    let count = 1
    for (const axis of pivots) {
      count *= axis.values.length
      if (count > 65536) this.fail('too many keyframes')
    }
    return { pivots, count }
  }

  private points(count: number, vertices: number): Float32Array[] {
    const points = this.list('points', () => this.vector(vertices * 2))
    if (points.length !== count || points.some(p => p.length !== vertices * 2)) this.fail('invalid point grid')
    return points
  }

  private parent(): string {
    const name = this.id(tags.deformerId, true)
    return name === 'DST_BASE' || name === 'DST_BASE_ID' ? '' : name
  }

  private deformerOpacity(count: number): Float32Array {
    return this.version >= 10 ? this.floats(count) : new Float32Array(count).fill(1)
  }

  private deformer(part: string): LegacyDeformer {
    return this.record<LegacyDeformer>([tags.warp, tags.rotation], tag => {
      const id = this.id(tags.deformerId)
      const parent = this.parent()
      if (tag === tags.warp) {
        const rows = this.size(1024)
        const columns = this.size(1024)
        const { pivots, count } = this.keys()
        const points = this.points(count, (rows + 1) * (columns + 1))
        return { kind: 'warp', id, parent, part, rows, columns, pivots, points, opacity: this.deformerOpacity(count) }
      }
      const { pivots, count } = this.keys()
      const transforms = this.list('transforms', () => this.record(tags.transform, () => ({
        x: this.number(), y: this.number(),
        scaleX: this.number(), scaleY: this.number(), angle: this.number(),
        flipX: this.version >= 10 && this.byte() !== 0, flipY: this.version >= 10 && this.byte() !== 0
      })))
      if (transforms.length !== count) this.fail('invalid transform count')
      return { kind: 'rotation', id, parent, part, pivots, transforms, opacity: this.deformerOpacity(count) }
    })
  }

  private mesh(part: string): LegacyMesh {
    return this.record(tags.mesh, () => {
      const id = this.id(tags.meshId)
      const parent = this.parent()
      const { pivots, count } = this.keys()
      this.integer() // Static display order. Animated orders below include the default pose.
      this.fields(count)
      const drawOrders = new Int32Array(count)
      for (let i = 0; i < count; i++) drawOrders[i] = this.integer()
      const opacity = this.floats(count)
      const maskList = this.version === 11 ? this.id(tags.meshId, true) : ''
      const masks = maskList.split(',').map(s => s.trim()).filter(Boolean)
      const texture = this.size(65535, 0)
      const vertices = this.size(65536)
      const triangles = this.size(262144)
      const indices = this.record(tags.indices, () => {
        this.fields(triangles * 3)
        const values = new Uint16Array(triangles * 3)
        for (let i = 0; i < values.length; i++) {
          const index = this.integer()
          if (index < 0 || index >= vertices) this.fail('invalid vertex index')
          values[i] = index
        }
        return values
      })
      if (indices.length !== triangles * 3 || indices.some(i => i >= vertices)) this.fail('invalid triangle reference')
      const points = this.points(count, vertices)
      const uvs = this.vector(vertices * 2)
      const flags = this.integer()
      const blend = (flags >>> 1) & 3
      const culling = (flags & 32) === 0
      return { id, parent, part, pivots, drawOrders, opacity, texture, indices, points, uvs, blend, culling, masks }
    })
  }

  private part(): Group {
    return this.record(tags.part, () => {
      const flags = this.byte()
      const id = this.id(tags.partId)
      const deformers = this.list('deformers', () => this.deformer(id))
      const meshes = this.list('meshes', () => this.mesh(id))
      return { id, locked: !!(flags & 128), visible: !!(flags & 64), deformers, meshes }
    })
  }

  parse(): LegacyModel {
    if (this.byte() !== 109 || this.byte() !== 111 || this.byte() !== 99) this.fail('expected moc header')
    this.version = this.byte()
    if (this.version < 9 || this.version > 11) this.fail('unsupported MOC revision ' + this.version)
    const model = this.record(tags.model, () => {
      const parameters = this.record(tags.parameters, () => this.list('parameters', () => this.parameter()))
      const groups = this.list('parts', () => this.part())
      const width = this.size(1048576)
      const height = this.size(1048576)
      const parts: LegacyPart[] = []
      const deformers: LegacyDeformer[] = []
      const meshes: LegacyMesh[] = []
      // A short file can reference one large grid repeatedly. Bound expanded
      // geometry too, before the pose and GPU layers allocate per-node buffers.
      let remaining = 16 * 1024 * 1024
      for (const { id, visible, locked, deformers: drivers, meshes: pieces } of groups) {
        if (deformers.length + drivers.length + meshes.length + pieces.length > 65536) this.fail('too many nodes')
        parts.push({ id, visible, locked })
        for (const driver of drivers) {
          remaining -= driver.opacity.length * (driver.kind === 'warp' ? driver.points[0].length : 7)
          if (remaining < 0) this.fail('oversized deformation data')
          deformers.push(driver)
        }
        for (const piece of pieces) {
          remaining -= piece.indices.length + piece.uvs.length * (1 + piece.points.length)
          if (remaining < 0) this.fail('oversized mesh data')
          meshes.push(piece)
        }
      }
      return { width, height, parameters, parts, deformers, meshes }
    })
    if ((this.integer() >>> 0) !== 0x88888888 || this.cursor !== this.view.byteLength) this.fail('invalid MOC trailer')
    return model
  }
}

export function readMoc(input: Uint8Array | ArrayBuffer): LegacyModel {
  return new MocStream(input).parse()
}

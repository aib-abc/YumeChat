import { LegacyPose, type LegacyDrawable } from './pose'
import { readMoc, type LegacyModel } from './reader'
import { LegacyRenderer } from './renderer'
import { AMotion, Live2DMotion, MotionQueueManager, PhysicsHair, UtSystem } from './motion'

type Key = string | number

/** Link our model and its per-instance parameter state to the Pixi v2 adapter. */
class Model {
  static loadModel(data: ArrayBuffer): Model { return new Model(readMoc(data)) }
  private readonly pose: LegacyPose
  private readonly names: string[]
  private readonly index = new Map<string, number>()
  private readonly saved: number[] = []
  private readonly drawIndex = new Map<string,number>()
  private readonly byIndex: LegacyDrawable[] = []
  private readonly textures: WebGLTexture[] = []
  private readonly context
  private readonly matrix = new Float32Array(16)
  private renderer?: LegacyRenderer
  private order: LegacyDrawable[]
  readonly drawParamWebGL = {
    culling: false,
    setGL: (gl: WebGLRenderingContext) => {
      this.release()
      this.renderer = new LegacyRenderer(gl, this.data)
    }
  }
  constructor(private readonly data: LegacyModel) {
    this.pose = new LegacyPose(data)
    this.names = data.parameters.map(p => p.id)
    this.names.forEach((name,i) => this.index.set(name,i))
    this.order = this.pose.update()
    for (const draw of this.order) {
      this.drawIndex.set(draw.id,draw.index)
      this.byIndex[draw.index]=draw
    }
    // pixi-live2d-display uses the context for picking and legacy stencil hooks.
    // Clipping is handled in LegacyRenderer, with no Pixi framebuffer ownership.
    this.context = {
      _$aS:data.meshes,
      getDrawData: (i:number) => ({getDrawDataID: () => ({id:data.meshes[i].id})}),
      clipManager: { setupClip() {}, getMaskRenderTexture() {} }
    }
  }
  release(): void { this.renderer?.destroy(); this.renderer=undefined }
  getModelContext() { return this.context }
  getCanvasWidth(): number { return this.data.width }
  getCanvasHeight(): number { return this.data.height }
  getDrawDataIndex(id:string): number { return this.drawIndex.get(id) ?? -1 }
  getTransformedPoints(index:number): Float32Array { return this.byIndex[index]?.vertices ?? new Float32Array() }
  getPartsDataIndex(id:string): number { return this.data.parts.findIndex(p=>p.id===id) }
  private part(key:Key): string { return typeof key==='string' ? key : this.data.parts[key]?.id }
  setPartsOpacity(key:Key, value:number): void {
    const name = this.part(key)
    if(name) this.pose.setPartOpacity(name, value)
  }
  getPartsOpacity(key:Key): number { return this.pose.getPartOpacity(this.part(key)) }
  getParamIndex(id:string): number {
    const i=this.index.get(id)
    if(i!==undefined) return i
    if (!id.startsWith('VISIBLE:')) return -1
    this.index.set(id,this.names.length)
    return this.names.push(id)-1
  }
  private name(key:Key): string { return typeof key==='string' ? key : this.names[key] }
  getParamFloat(key:Key): number { return this.pose.getParameter(this.name(key)) }
  setParamFloat(key:Key, value:number, weight=1): void {
    const name = this.name(key)
    if(!name || !Number.isFinite(value) || !Number.isFinite(weight)) return
    const prev = this.pose.getParameter(name)
    this.pose.setParameter(name,prev+(value-prev)*weight)
  }
  addToParamFloat(key:Key, delta:number, weight=1): void {
    this.setParamFloat(key,this.getParamFloat(key)+delta*weight)
  }
  multParamFloat(key:Key, factor:number, weight=1): void {
    this.setParamFloat(key,this.getParamFloat(key)*factor,weight)
  }
  saveParam(): void {
    for(let i=0;i<this.names.length;i++) this.saved[i]=this.pose.getParameter(this.names[i])
  }
  loadParam(): void {
    for(let i=0;i<this.saved.length;i++) this.pose.setParameter(this.names[i],this.saved[i])
  }
  update(): void { this.order=this.pose.update() }
  setTexture(index:number, texture:WebGLTexture): void { this.textures[index]=texture }
  setMatrix(matrix:Float32Array): void {this.matrix.set(matrix)}
  draw(): void { this.renderer?.draw(this.order, this.textures, this.matrix) }
}

export function installLegacy(): void {
  Object.assign(window, {
    AMotion, Live2DMotion, MotionQueueManager, PhysicsHair, UtSystem,
    PartsDataID: {getID: (id:string) => id},
    Live2DModelWebGL: Model,
    Live2D: {getError: () => null}
  })
}

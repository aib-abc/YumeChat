import type { Application } from 'pixi.js'
import type { Live2DModelMeta, Live2DExtraModel } from '../../../shared/types'
import { loadDisplay, modelSource } from './core'
import { makeParamBridge, SLOTS_C2, SLOTS_C4, type ParamBridge, type ParamSlots } from './params'
import { clamp, lerp } from '../lib/emitter'

export interface FaceParams {
  yaw: number
  pitch: number
  roll: number
  eyeL: number
  eyeR: number
  mouthOpen: number
  mouthForm: number
  browL: number
  browR: number
}

export interface StageCallbacks {
  onHit?: (areas: string[], point: { x: number; y: number }, extraKey?: string) => void
  onTransform?: (t: { scale: number; x: number; y: number }) => void
  /** externalTransform 模式下由宿主接管：缩放与移动改为操作窗口本身 */
  onZoomRequest?: (factor: number) => void
  onDragBegin?: () => void
  onDragEnd?: () => void
  onReady?: (info: { motions: string[]; expressions: string[]; hitAreas: string[]; params: string[] }) => void
  onError?: (msg: string) => void
  onDragState?: (dragging: boolean) => void
  /** 拖动额外模型（key，归一化坐标，是否结束） */
  onExtraMove?: (key: string, x: number, y: number, done: boolean) => void
  /**
   * 动作自带的音效。已关闭 pixi-live2d-display 内置SoundManager   * 由宿主用 audioBus.playSfx 播放，这样音效同样会驱动口型   */
  onSound?: (url: string) => void
  /**
   * 模型在画布中的位尺寸发生变化（拖动、缩放、窗口尺寸变化）   * 桌面挂件用它把窗口「贴」在模型外面，保证画布透明时模型也不会被裁掉   */
  onLayout?: (rect: { x: number; y: number; w: number; h: number }) => void
}

export interface StageConfig {
  userScale: number
  offsetX: number
  offsetY: number
  mouthParam: string
  trackStrength: number
  trackMode: 'none' | 'mouse' | 'face'
  autoBlink: boolean
  breathing: boolean
  idleMotionGroup: string
  interactive: boolean
  /** 锁定后仍可点击触发动作，但不能拖动与缩放 */
  locked: boolean
  /** 由宿主接管缩放与位移（独立小窗模式：搬的是窗口不是模型） */
  externalTransform: boolean
  opacity: number
  /** 关闭时完全不写嘴部参数，把嘴交还给模型自己的动作与表*/
  lipSyncEnabled: boolean
  /**
   * contain：按宿主尺寸自适应（软件内舞台，窗口多大模型就多大   * fixed：按固定参考尺寸渲染（桌面挂件小窗 —模型大小与窗口大小解耦，
   *        否则「窗口跟随模型」和「模型适应窗口」会互相打架   */
  fitMode: 'contain' | 'fixed'
  /** fixed 模式userScale = 1 时模型长边的像素*/
  fixedRefPx: number
  /**
   * 额外缩放上限.1~1）。桌面挂件用它把模型压到屏幕工作区里   * 免得窗口贴不住、模型被切掉半身   */
  clampScale: number
}

const DEFAULT_CFG: StageConfig = {
  userScale: 1,
  offsetX: 0.5,
  offsetY: 0.5,
  mouthParam: 'auto',
  trackStrength: 1,
  trackMode: 'mouse',
  autoBlink: true,
  breathing: true,
  idleMotionGroup: 'Idle',
  interactive: true,
  locked: false,
  externalTransform: false,
  opacity: 1,
  lipSyncEnabled: true,
  fitMode: 'contain',
  fixedRefPx: 560,
  clampScale: 1
}

export interface ExtraTransform {
  /** 画布相对坐标 0..1 */
  x: number
  y: number
  scale: number
  /** 角度（度*/
  rotation: number
  alpha: number
}

/**
 * 额外模型层：主模型之外再叠几个模型 * 每个层有自己的参数桥、口型参数、动作音效与变换，互不干扰 */
interface ExtraLayer {
  key: string
  meta: Live2DModelMeta
  model: any
  bridge: ParamBridge
  slots: ParamSlots
  kind: 'cubism2' | 'cubism4'
  baseScale: number
  refPx: number
  mouth: number
  mouthTarget: number
  mouthHoldUntil: number
  resolvedMouthId: string
  ids: Record<string, string>
  offOverride: (() => void) | null
  offMotionSound: (() => void) | null
  savedBlink: unknown
  savedBreath: unknown
  t: ExtraTransform
}

export class Live2DStage {
  private app: Application | null = null
  private pixi!: typeof import('pixi.js')
  private engine: Promise<void> | null = null
  private loadVersion = 0
  private host: HTMLElement | null = null
  private canvas: HTMLCanvasElement | null = null
  private model: any = null
  private bridge: ParamBridge | null = null
  private slots: ParamSlots = SLOTS_C4
  private kind: 'cubism2' | 'cubism4' = 'cubism4'
  private baseScale = 1
  private cfg: StageConfig = { ...DEFAULT_CFG }
  private cb: StageCallbacks = {}

  private mouth = 0
  private mouthTarget = 0
  /** 声音停止后继续写嘴部参数到这个时刻，之后释放给模型自身曲*/
  private mouthHoldUntil = 0
  /** 到这个时刻为止都不播放动作自带音效（文本映射动作时，避免和 TTS 语音叠在一起） */
  private silentUntil = 0
  private face: FaceParams | null = null
  private resolvedMouthId = ''
  private ids: Record<string, string> = {}
  private offOverride: (() => void) | null = null
  private savedBlink: unknown = null
  private savedBreath: unknown = null
  private dragging = false
  private dragStart = { x: 0, y: 0, mx: 0, my: 0, t: 0, moved: 0, tx: 0, ty: 0 }
  /** 本次拖拽的目标额外模型 key（空 = 主模型） */
  private dragExtra = ''
  private ro: ResizeObserver | null = null
  private disposed = false
  private booted = false
  private pending: Live2DModelMeta | null = null
  private lastW = 0
  private lastH = 0
  private resizeRaf = 0
  private loadingId = ''
  private offMotionSound: (() => void) | null = null
  /** 用户正在拖动/缩放：这段时间内忽略外部推来的位移与缩放，否则会被设置回写「拽回去*/
  private interactUntil = 0
  /** 额外模型层（多模型同屏） */
  private extras: ExtraLayer[] = []
  /** 正在加载的额外模型 key（防止并发重复加载出「分身」） */
  private extraLoading = new Set<string>()
  /** 模型元数据表（由宿主注入，供额外层解析模型） */
  private pendingExtras: Live2DModelMeta[] | null = null
  /** init 之前收到的「额外模型」请*/
  private pendingExtraList: Live2DExtraModel[] | null = null
  /** 当前交互目标' = 主模型，其它 = 额外层的 key */
  private target = ''
  /** 主模型自身的旋转（弧度） */
  private rotation = 0
  /** 模型可见内容在纹理框内的归一化范围（0~1），measureContent() 实测 */
  private contentNorm: { x0: number; y0: number; x1: number; y1: number } | null = null
  private contentTimer = 0
  /** 实测屏幕包围盒缓存（modelRect 用，避免每帧getBounds*/
  private boundsCache: { x: number; y: number; w: number; h: number } | null = null

  currentModelId = ''

  get isReady(): boolean {
    return this.booted
  }

  async init(canvas: HTMLCanvasElement, host: HTMLElement, cb: StageCallbacks = {}): Promise<void> {
    this.canvas = canvas
    this.host = host
    this.cb = cb
    this.booted = true
    if (this.pending) {
      const meta = this.pending
      this.pending = null
      await this.load(meta)
    } else if (this.pendingExtraList) {
      await this.syncExtras(this.pendingExtraList)
    }
  }

  // 没有模型时不加载 Pixi / Cubism、不申请 WebGL 上下文。主模型与同屏模型共享一次启动。
  private async ensureEngine(): Promise<void> {
    if (this.app || this.disposed || !this.canvas || !this.host) return
    if (!this.engine) {
      this.engine = this.createEngine(this.canvas, this.host).finally(() => { this.engine = null })
    }
    await this.engine
  }

  private async createEngine(canvas: HTMLCanvasElement, host: HTMLElement): Promise<void> {
    const PIXI = await import('pixi.js')
    // 切走页面或已取消加载时，避免创建无人持有的渲染器。
    if (this.disposed) return
    if (!this.loadingId && !this.pendingExtraList?.some((x) => x?.modelId)) return
    this.pixi = PIXI
    ;(window as any).PIXI = PIXI

    this.app = new PIXI.Application({
      view: canvas,
      autoStart: false,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(2, window.devicePixelRatio || 1),
      powerPreference: 'high-performance',
      width: Math.max(2, host.clientWidth),
      height: Math.max(2, host.clientHeight)
    })
    if (this.disposed) {
      try {
        this.app.destroy(false, { children: true })
      } catch {
        /* ignore */
      }
      this.app = null
      return
    }

    
    // 观察回调里不要同步改尺寸，否则会PIXI autoDensity 形成反馈
    this.ro = new ResizeObserver(() => {
      if (this.resizeRaf) return
      this.resizeRaf = requestAnimationFrame(() => {
        this.resizeRaf = 0
        this.resize()
      })
    })
    this.ro.observe(host)
    this.bindPointer(canvas)
    // 主窗口不可见时停止隐藏舞台的 GPU 和模型更新。
    this.app.ticker.maxFPS = 60
    document.addEventListener('visibilitychange', this.syncVisibility)
    this.syncVisibility()
  }

  private syncVisibility = (): void => {
    if (this.disposed || !this.app) return
    const visible = !document.hidden && (!!this.model || this.extras.length > 0)
    if (visible) this.app.start()
    else this.app.stop()
    // pixi-live2d-display 的 setter 每次赋 true 都会追加 ticker，重复同步不能重复注册。
    if (this.model && this.model.autoUpdate !== visible) this.model.autoUpdate = visible
    for (const layer of this.extras) {
      if (layer.model.autoUpdate !== visible) layer.model.autoUpdate = visible
    }
    if (!this.model && !this.extras.length && !document.hidden) this.app.render()
  }

  private bindPointer(canvas: HTMLCanvasElement): void {
    canvas.addEventListener('wheel', this.onWheel, { passive: false })
    canvas.addEventListener('pointerdown', this.onPointerDown)
    canvas.addEventListener('pointercancel', this.onPointerCancel)
    window.addEventListener('pointermove', this.onPointerMove)
    window.addEventListener('pointerup', this.onPointerUp)
    window.addEventListener('blur', this.onPointerCancel)
  }

  private unbindPointer(): void {
    const c = this.canvas
    if (c) {
      c.removeEventListener('wheel', this.onWheel)
      c.removeEventListener('pointerdown', this.onPointerDown)
      c.removeEventListener('pointercancel', this.onPointerCancel)
    }
    window.removeEventListener('pointermove', this.onPointerMove)
    window.removeEventListener('pointerup', this.onPointerUp)
    window.removeEventListener('blur', this.onPointerCancel)
  }

  private localPoint(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.canvas!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  private onWheel = (e: WheelEvent): void => {
    if (!this.model || !this.cfg.interactive || this.cfg.locked) return
    e.preventDefault()
    
    // Alt + 滚轮 = 旋转模型
    if (e.altKey) {
      const delta = e.deltaY < 0 ? 3 : -3
      this.setRotation(this.rotation + (delta * 180) / Math.PI)
      this.cb.onTransform?.({ scale: this.cfg.userScale, x: this.cfg.offsetX, y: this.cfg.offsetY })
      return
    }
    
    // 只有「舞台自己搬模型」时才需要屏蔽设置回写；externalTransform 下缩放由宿主决定
    if (!this.cfg.externalTransform) this.interactUntil = performance.now() + 900
    if (this.cfg.externalTransform) {
      this.cb.onZoomRequest?.(e.deltaY < 0 ? 1.08 : 1 / 1.08)
      return
    }
    const p = this.localPoint(e)
    const old = this.cfg.userScale
    const factor = e.deltaY < 0 ? 1.08 : 1 / 1.08
    const next = clamp(old * factor, 0.06, 6)
    if (Math.abs(next - old) < 1e-4) return
    const k = next / old
    const nx = p.x + (this.model.x - p.x) * k
    const ny = p.y + (this.model.y - p.y) * k
    this.cfg.userScale = next
    this.model.scale.set(this.baseScale * next)
    this.model.x = nx
    this.model.y = ny
    this.syncOffsetsFromModel()
    this.emitTransform()
    this.emitLayout()
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.model || !this.cfg.interactive) return
    if (e.button !== 0 && e.pointerType === 'mouse') return
    const p = this.localPoint(e)
    // 额外模型永远叠在主模型上面，所以命中判定也先看它 —— 否则点叠在一起的小模型
    // 会被主模型的大包围盒抢走（点了没反应）
    const ex = this.hitExtra(p.x, p.y)
    const hits: string[] = ex ? [] : this.safeHitTest(p.x, p.y)
    const inside = !!ex || this.pointInsideModel(p.x, p.y)
    if (!inside && !hits.length) return
    this.dragExtra = ex ? ex.key : ''
    const exLayer = ex ? this.extras.find((x) => x.key === ex.key) : null
    this.dragging = true
    this.dragStart = {
      x: this.model.x,
      y: this.model.y,
      mx: e.clientX,
      my: e.clientY,
      t: performance.now(),
      moved: 0,
      tx: exLayer?.t.x ?? 0,
      ty: exLayer?.t.y ?? 0
    }
    this.cb.onDragState?.(true)
    if (!this.cfg.locked && this.cfg.externalTransform && !this.dragExtra) this.cb.onDragBegin?.()
    
    // 捕获指针：窗口模式下把鼠标拖出小窗再松开也能收到 pointerup
    // 否则 dragging 会一直卡住（窗口会粘着鼠标
    try {
      this.canvas?.setPointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
  }

  private onPointerCancel = (): void => {
    if (!this.dragging) return
    this.dragging = false
    this.cb.onDragState?.(false)
    if (this.cfg.externalTransform) this.cb.onDragEnd?.()
    else this.emitTransform()
  }

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.model) return
    if (this.dragging) {
      
      // 鼠标按键已经松开（比如在窗口外释放）兜底结束拖拽
      if (e.pointerType === 'mouse' && e.buttons === 0) {
        this.onPointerCancel()
        return
      }
      const dx = e.clientX - this.dragStart.mx
      const dy = e.clientY - this.dragStart.my
      this.dragStart.moved = Math.max(this.dragStart.moved, Math.abs(dx) + Math.abs(dy))
      // 拖的是额外模型：改它的归一化坐标，主模型不动
      if (this.dragExtra) {
        const layer = this.extras.find((x) => x.key === this.dragExtra)
        if (layer && !this.cfg.locked) {
          const w = this.app ? this.app.renderer.width / this.app.renderer.resolution : 1
          const h = this.app ? this.app.renderer.height / this.app.renderer.resolution : 1
          layer.t = {
            ...layer.t,
            x: clamp(this.dragStart.tx + dx / Math.max(1, w), -0.5, 1.5),
            y: clamp(this.dragStart.ty + dy / Math.max(1, h), -0.5, 1.5)
          }
          this.placeExtras()
          this.cb.onExtraMove?.(this.dragExtra, layer.t.x, layer.t.y, false)
        }
        return
      }
      if (!this.cfg.locked && !this.cfg.externalTransform) {
        this.model.x = this.dragStart.x + dx
        this.model.y = this.dragStart.y + dy
        this.syncOffsetsFromModel()
        this.interactUntil = performance.now() + 900
        this.emitLayout()
      }
      return
    }
    if (this.cfg.trackMode === 'mouse') {
      const p = this.localPoint(e)
      this.focusAt(p.x, p.y)
    }
  }

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.model) return
    if (this.dragging) {
      const wasExtra = this.dragExtra
      this.dragging = false
      this.dragExtra = ''
      this.cb.onDragState?.(false)
      if (wasExtra) {
        const layer = this.extras.find((x) => x.key === wasExtra)
        if (layer) this.cb.onExtraMove?.(wasExtra, layer.t.x, layer.t.y, true)
      } else if (this.cfg.externalTransform) this.cb.onDragEnd?.()
      else this.emitTransform()
      try {
        this.canvas?.releasePointerCapture(e.pointerId)
      } catch {
        /* ignore */
      }
      const quick = performance.now() - this.dragStart.t < 320
      if (quick && this.dragStart.moved < 6) {
        const p = this.localPoint(e)
        // 同上：额外模型在更上层，先判它
        const ex = this.hitExtra(p.x, p.y)
        const hits = ex ? [] : this.safeHitTest(p.x, p.y)
        if (ex) this.cb.onHit?.(ex.areas, p, ex.key)
        else if (hits.length) this.cb.onHit?.(hits, p)
      }
    }
  }

  private safeHitTest(x: number, y: number): string[] {
    try {
      const r = this.model?.hitTest?.(x, y)
      return Array.isArray(r) ? r : []
    } catch {
      return []
    }
  }

  /** 命中额外模型（后加入的在上层，所以倒序找） */
  private hitExtra(x: number, y: number): { key: string; areas: string[] } | null {
    for (let i = this.extras.length - 1; i >= 0; i--) {
      const layer = this.extras[i]
      try {
        const r = layer.model?.hitTest?.(x, y)
        if (Array.isArray(r) && r.length) return { key: layer.key, areas: r }
        // 模型自己没有定义命中区时用包围盒兜底，否则点了完全没反应
        const hasAreas = (layer.meta?.hitAreas || []).length > 0
        if (!hasAreas) {
          const b = layer.model.getBounds(true)
          if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) {
            return { key: layer.key, areas: ['Body'] }
          }
        }
      } catch {
        /* ignore */
      }
    }
    return null
  }

  /** 点是否落在任意一个额外模型的可点击区域内 */
  pointInsideExtra(x: number, y: number): boolean {
    return !!this.hitExtra(x, y)
  }

  /** 模型在画布中的包围盒（CSS 像素），用于穿透判定与工具条锚定 */
  modelRect(): { x: number; y: number; w: number; h: number } | null {
    if (!this.model) return null
    // 用 Pixi 实测的屏幕包围盒，而不是「锚点 ± 宽高/2」。
    // Cubism 模型内部有自己的原点偏移，两者能差上百像素 —— 以前挂件窗口
    // 就是按错的框去贴边，结果模型下半身被窗口边缘切掉。
    const b = this.boundsCache
    let box: { x: number; y: number; w: number; h: number }
    if (b) {
      box = { x: b.x, y: b.y, w: b.w, h: b.h }
    } else {
      const r = this.model.getBounds(true)
      box = { x: r.x, y: r.y, w: r.width, h: r.height }
    }
    if (!(box.w > 0 && box.h > 0)) return null
    // 有实测的「可见内容」比例时用它，这样桌面挂件不会为了纹理透明边留一大圈空窗
    const n = this.contentNorm
    if (!n || this.rotation) return box
    const cw = (n.x1 - n.x0) * box.w
    const ch = (n.y1 - n.y0) * box.h
    if (!(cw > 8 && ch > 8)) return box
    return { x: box.x + n.x0 * box.w, y: box.y + n.y0 * box.h, w: cw, h: ch }
  }

  /** 刷新实测包围盒缓存（getBounds 会遍历子树，别每帧调） */
  private refreshBounds(): void {
    if (!this.model) {
      this.boundsCache = null
      return
    }
    try {
      const b = this.model.getBounds(true)
      this.boundsCache = { x: b.x, y: b.y, w: b.width, h: b.height }
    } catch {
      this.boundsCache = null
    }
  }

  /**
   * 量一次模型「真正画出来的部分」占纹理框的比例。
   * Cubism 模型的纹理通常留了很多透明边（Rem 是 3250×2900 的框里只画中间一块），
   * 直接按纹理框贴窗口会让挂件周围多出一圈看不见却挡鼠标的区域。
   */
  private measureContent(): void {
    const m = this.model
    // CPU 像素回读只用于桌宠的可见轮廓贴边；普通舞台无需此开销。
    if (!m || !this.app || !this.cb.onLayout || document.hidden) return
    try {
      // 注意：Pixi 的 getBounds() 返回的是**内部复用的同一个 Rectangle**，
      // 渲染一帧之后它的值会变。必须立刻把数字拷出来，否则后面算出来的
      // 归一化坐标全是错的（表现就是挂件窗口缩成一条）。
      const raw = m.getBounds(true)
      const b = { x: raw.x, y: raw.y, w: raw.width, h: raw.height }
      if (!(b.w > 4 && b.h > 4)) return
      // 关键：Cubism 模型的 getBounds 只是「纹理画布」的框，人物实际画在框里的
      // 某个位置（Rem 的图基本贴右下、左边一大片透明）。所以测量时四周留 100% 余量，
      // 归一化坐标允许小于 0 / 大于 1，再映射回 getBounds 才是真正画到哪儿。
      const M = 1
      const bx = b.x - b.w * M
      const by = b.y - b.h * M
      const bw = b.w * (1 + 2 * M)
      const bh = b.h * (1 + 2 * M)
      const scale = Math.min(1, 640 / Math.max(bw, bh))
      const rw = Math.max(1, Math.round(bw * scale))
      const rh = Math.max(1, Math.round(bh * scale))
      const rt = this.pixi.RenderTexture.create({ width: rw, height: rh })
      try {
        const mat = new this.pixi.Matrix()
        mat.scale(scale, scale)
        mat.translate(-bx, -by)
        this.app.renderer.render(this.app.stage, { renderTexture: rt, transform: mat, clear: true })
        const cvs = (this.app.renderer as any).plugins.extract.canvas(rt) as HTMLCanvasElement
        const ctx = cvs.getContext('2d', { willReadFrequently: true })
        if (!ctx) return
        const data = ctx.getImageData(0, 0, cvs.width, cvs.height).data
        let minX = cvs.width
        let minY = cvs.height
        let maxX = -1
        let maxY = -1
        for (let y = 0; y < cvs.height; y++) {
          for (let x = 0; x < cvs.width; x++) {
            if (data[(y * cvs.width + x) * 4 + 3] > 12) {
              if (x < minX) minX = x
              if (x > maxX) maxX = x
              if (y < minY) minY = y
              if (y > maxY) maxY = y
            }
          }
        }
        if (maxX < 0) return
        // RT 像素 → 画布坐标 → 相对 getBounds 的归一化（可能越界）
        const k = 1 / scale
        const toNormX = (px: number): number => (bx + px * k - b.x) / b.w
        const toNormY = (py: number): number => (by + py * k - b.y) / b.h
        const next = {
          x0: toNormX(minX),
          y0: toNormY(minY),
          x1: toNormX(maxX + 1),
          y1: toNormY(maxY + 1)
        }
        
        // 丢掉明显不合理的样本（模型还没摆好时量到的可能只有一角）
        const wRatio = (next.x1 - next.x0) / 1
        const hRatio = (next.y1 - next.y0) / 1
        if (!(wRatio > 0.12 && wRatio < 3 && hRatio > 0.12 && hRatio < 3)) return
        if (!(next.x1 > 0.2 && next.y1 > 0.2)) return
        
        // 只增不减：模型在待机动作里会换姿势，单次测量会漏掉「抬前倾」这类更大的范围
        // 一旦漏了挂件窗口就贴不住、模型又被切掉。取历史并集最稳
        const prev = this.contentNorm
        this.contentNorm = prev
          ? {
              x0: Math.min(prev.x0, next.x0),
              y0: Math.min(prev.y0, next.y0),
              x1: Math.max(prev.x1, next.x1),
              y1: Math.max(prev.y1, next.y1)
            }
          : next
        
        // 量完重新广播一次布局，桌面挂件才能按新尺寸把窗口收拢到模型边
        this.emitLayout()
      } finally {
        rt.destroy(true)
      }
    } catch {
      /* 量不出来就退回纹理框 */
    }
  }

  /** 周期性复测可见范围（挂件靠它兜住待机动作里的姿势变化*/
  private startContentWatch(): void {
    if (this.contentTimer) window.clearInterval(this.contentTimer)
    this.contentTimer = 0
    if (!this.cb.onLayout) return
    let n = 0
    this.contentTimer = window.setInterval(() => {
      n++
      if (!this.model) {
        if (this.contentTimer) window.clearInterval(this.contentTimer)
        this.contentTimer = 0
        return
      }
      
      // 30 秒密一点，之后8 秒补一
      if (n < 15 || n % 4 === 0) this.measureContent()
      if (n > 60 && this.contentTimer) {
        window.clearInterval(this.contentTimer)
        this.contentTimer = 0
      }
    }, 2000)
  }

  /** 命中模型包围盒（用于桌面挂件穿透判定与拖拽*/
  pointInsideModel(x: number, y: number): boolean {
    const r = this.modelRect()
    if (!r) return false
    return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h
  }

  private syncOffsetsFromModel(): void {
    if (!this.model || !this.app) return
    const w = this.app.renderer.width / this.app.renderer.resolution
    const h = this.app.renderer.height / this.app.renderer.resolution
    this.cfg.offsetX = w > 0 ? this.model.x / w : 0.5
    this.cfg.offsetY = h > 0 ? this.model.y / h : 0.5
  }

  private emitTransform(): void {
    this.cb.onTransform?.({ scale: this.cfg.userScale, x: this.cfg.offsetX, y: this.cfg.offsetY })
  }

  async load(meta: Live2DModelMeta, overrides: Partial<StageConfig> = {}): Promise<boolean> {
    if (this.disposed) return false
    if (!this.booted) {
      this.pending = meta
      this.applyConfig(overrides)
      return false
    }
    
    // 加载是异步的，多个入口可能同时请求同一个模型；已经在加载就直接视为已处
    if (this.loadingId === meta.id) return true
    if (this.currentModelId === meta.id && this.model) {
      if (Object.keys(overrides).length) this.applyConfig(overrides)
      return true
    }
    this.loadingId = meta.id
    const version = ++this.loadVersion
    this.currentModelId = meta.id
    if (Object.keys(overrides).length) this.cfg = { ...this.cfg, ...overrides }
    this.unload(false)
    try {
      const [display, source] = await Promise.all([loadDisplay(meta.core, meta.renderer), modelSource(meta), this.ensureEngine()])
      if (!this.app || version !== this.loadVersion) return false
      const Live2DModel: any = display.Live2DModel
      Live2DModel.registerTicker(this.pixi.Ticker)
      const model = await Live2DModel.from(source, { autoInteract: false, autoUpdate: false })
      if (this.disposed || version !== this.loadVersion) {
        model.destroy()
        return false
      }
      this.model = model
      this.kind = meta.core
      this.slots = meta.core === 'cubism4' ? SLOTS_C4 : SLOTS_C2
      model.anchor.set(0.5, 0.5)
      this.app.stage.addChildAt(model, 0)
      this.syncVisibility()

      const core = model.internalModel.coreModel
      if (meta.renderer === 'legacy') model.once('destroy', () => core.release())
      this.bridge = makeParamBridge(core, this.kind)
      this.resolveIds()
      this.resolvedMouthId = this.pickMouthParam()
      this.installOverride(model.internalModel, core)
      this.bindMotionSound()
      this.captureAutoModules()
      this.applyIdleGroup()

      this.lastW = 0
      this.resize()
      this.applyConfig({ ...this.cfg })
      
      // 容器在布局动画中可能仍在变化，随后再校正两
      requestAnimationFrame(() => this.resize())
      setTimeout(() => this.resize(), 320)
      
      // 量一次可见内容比例（挂件贴边用），放到下一帧避免和首帧渲染抢资
      setTimeout(() => this.measureContent(), 400)
      this.startContentWatch()

      const groups = Object.keys(model.internalModel.motionManager.definitions || {})
      console.info(
        '[live2d] loaded "' + meta.name + '" (' + meta.core + ') size=' +
          Math.round(model.internalModel.width) + 'x' + Math.round(model.internalModel.height) +
          ' baseScale=' + this.baseScale.toFixed(3) +
          ' mouthParam=' + (this.resolvedMouthId || 'none') +
          ' lipSync=' + (this.cfg.lipSyncEnabled ? 'on' : 'off') +
          ' motions=[' + groups.join(',') + ']'
      )
      this.cb.onReady?.({
        motions: groups,
        expressions: this.expressionNames(),
        hitAreas: meta.hitAreas,
        params: this.bridge.ids
      })
      
      // unload() 会清掉额外层，这里按最近的请求重新挂上（主模型切换时也要保住多模型
      if (this.pendingExtraList) await this.syncExtras(this.pendingExtraList)
      return true
    } catch (e: any) {
      if (version !== this.loadVersion) return false
      console.error('[live2d] load failed', e)
      
      // 只有当前这次加载失败才清id，避免把另一次正在进行的加载搞乱
      if (this.loadingId === meta.id) this.currentModelId = ''
      this.cb.onError?.(String(e?.message || e))
      return false
    } finally {
      if (version === this.loadVersion) this.loadingId = ''
    }
  }

  /**
   * 动作自带音效：pixi-live2d-display startMotion 时会派发 motionStart(group, index, audio)   * 因为已经关掉内置播放，audio 恒为 undefined，这里按 group/index 反查 Sound 字段   */
  private bindMotionSound(): void {
    this.offMotionSound?.()
    this.offMotionSound = null
    const mm = this.model?.internalModel?.motionManager
    if (!mm || typeof mm.on !== 'function') return
    const handler = (group: string, index: number): void => {
      try {
        if (performance.now() < this.silentUntil) return
        const def = mm.definitions?.[group]?.[index]
        if (!def) return
        const rel = mm.getSoundFile?.(def)
        if (!rel) return
        const abs = mm.settings?.resolveURL ? mm.settings.resolveURL(rel) : rel
        if (abs) this.cb.onSound?.(String(abs))
      } catch {
        /* ignore */
      }
    }
    mm.on('motionStart', handler)
    this.offMotionSound = () => {
      try {
        mm.off?.('motionStart', handler)
      } catch {
        /* ignore */
      }
    }
  }

  private expressionNames(): string[] {
    try {
      const em = this.model?.internalModel?.motionManager?.expressionManager
      const defs = em?.definitions || []
      return defs.map((d: any) => String(d?.Name ?? d?.name ?? '')).filter(Boolean)
    } catch {
      return []
    }
  }

  private pickMouthParam(): string {
    if (!this.bridge) return ''
    const want = (this.cfg.mouthParam || '').trim()
    if (want && want !== 'auto') {
      if (this.bridge.has(want)) return want
      
      // 指定的参数在当前模型里不存在（例如给 Cubism 2 模型选了 ParamMouthOpenY）：
      
      // 回退到自动识别，而不是静默失败
      console.warn('[live2d] 嘴型参数 "' + want + '" 不存在，回退自动识别')
    }
    const auto = this.bridge.resolve(this.slots.mouthOpen)
    if (!auto) console.warn('[live2d] 未找到嘴部参数，口型同步无法生效（可在设置里手动指定）')
    return auto
  }

  private resolveIds(): void {
    const b = this.bridge
    if (!b) return
    const s = this.slots
    this.ids = {
      angleX: b.resolve(s.angleX),
      angleY: b.resolve(s.angleY),
      angleZ: b.resolve(s.angleZ),
      eyeBallX: b.resolve(s.eyeBallX),
      eyeBallY: b.resolve(s.eyeBallY),
      eyeLOpen: b.resolve(s.eyeLOpen),
      eyeROpen: b.resolve(s.eyeROpen),
      mouthForm: b.resolve(s.mouthForm),
      bodyAngleX: b.resolve(s.bodyAngleX),
      browLY: b.resolve(s.browLY),
      browRY: b.resolve(s.browRY)
    }
  }

  /**
   * 参数写入时机：pixi-live2d-display 在提交前会派beforeModelUpdate   * 此刻写入才能压过动作、表情、物理与视线控制器的结果   * 事件不可用时退回到coreModel.update 打补丁   */
  private installOverride(internal: any, core: any): void {
    this.offOverride?.()
    this.offOverride = null
    const apply = (): void => {
      try {
        this.applyOverrides()
      } catch {
        /* ignore */
      }
    }
    if (internal && typeof internal.on === 'function') {
      internal.on('beforeModelUpdate', apply)
      this.offOverride = () => {
        try {
          internal.off?.('beforeModelUpdate', apply)
        } catch {
          /* ignore */
        }
      }
      return
    }
    if (!core || typeof core.update !== 'function') return
    const orig = core.update.bind(core)
    core.update = (...args: unknown[]): unknown => {
      apply()
      return orig(...args)
    }
  }

  private applyOverrides(): void {
    const b = this.bridge
    if (!b) return

    
    // 嘴部写入策略（这是「点了模型嘴巴不动」的完整修复）：
    
    //   1) 口型同步关闭 一个字节都不写，把嘴完全交还给模型自己的动表情曲线
    //   2) 有声每帧analyser 幅度
    //   3) 声音刚停 继续写一小段收尾（让嘴平滑闭上），随*停止写入**
    // 以前是「没有音源就每帧0」，等于把嘴钉死在闭合状态，
    
    // 连动作自带的 LipSync 曲线都被逐帧抹掉
    if (this.cfg.lipSyncEnabled) {
      this.mouth = lerp(this.mouth, this.mouthTarget, 0.55)
      const now = performance.now()
      if (this.mouthTarget > 0.001) this.mouthHoldUntil = now + 280
      if (this.resolvedMouthId && (this.mouthTarget > 0.001 || now < this.mouthHoldUntil)) {
        b.set(this.resolvedMouthId, clamp(this.mouth, 0, 2))
      }
    } else {
      this.mouth = 0
      this.mouthTarget = 0
      this.mouthHoldUntil = 0
    }

    const fp = this.face
    if (fp && this.cfg.trackMode === 'face') {
      const s = this.cfg.trackStrength
      const id = this.ids
      b.set(id.angleX, clamp(fp.yaw * 30 * s, -30, 30))
      b.set(id.angleY, clamp(fp.pitch * 30 * s, -30, 30))
      b.set(id.angleZ, clamp(fp.roll * 30 * s, -30, 30))
      b.set(id.eyeBallX, clamp(fp.yaw * 1.6 * s, -1, 1))
      b.set(id.eyeBallY, clamp(-fp.pitch * 1.6 * s, -1, 1))
      b.set(id.eyeLOpen, clamp(fp.eyeL, 0, 1))
      b.set(id.eyeROpen, clamp(fp.eyeR, 0, 1))
      b.set(id.bodyAngleX, clamp(fp.yaw * 10 * s, -10, 10))
      b.set(id.browLY, clamp(fp.browL, -1, 1))
      b.set(id.browRY, clamp(fp.browR, -1, 1))
      if (this.cfg.lipSyncEnabled && this.mouthTarget <= 0.001) {
        if (this.resolvedMouthId) b.set(this.resolvedMouthId, clamp(fp.mouthOpen, 0, 1))
        b.set(id.mouthForm, clamp(fp.mouthForm, -1, 1))
      }
    }
  }

  private captureAutoModules(): void {
    const im = this.model?.internalModel
    if (!im) return
    this.savedBlink = im.eyeBlink ?? null
    this.savedBreath = im.breath ?? null
  }

  private applyIdleGroup(): void {
    try {
      const mm = this.model?.internalModel?.motionManager
      if (!mm) return
      const defs: Record<string, unknown[]> = mm.definitions || {}
      const keys = Object.keys(defs).filter((k) => Array.isArray(defs[k]) && defs[k].length)
      if (!keys.length) return
      const want = (this.cfg.idleMotionGroup || '').trim()
      const pick =
        keys.find((k) => k === want) ||
        keys.find((k) => k.toLowerCase() === want.toLowerCase()) ||
        keys.find((k) => k.toLowerCase().includes('idle')) ||
        ''
      if (pick) mm.groups.idle = pick
    } catch {
      /* ignore */
    }
  }

  fit(): void {
    if (!this.model || !this.app) return
    const res = this.app.renderer.resolution
    const w = this.app.renderer.width / res
    const h = this.app.renderer.height / res
    const mw = this.model.internalModel?.width || this.model.width || 1
    const mh = this.model.internalModel?.height || this.model.height || 1
    if (this.cfg.fitMode === 'fixed') {
      
      // 固定参考尺寸：模型多大只由 fixedRefPx × userScale 决定
      // 和窗口尺寸完全解耦，这样窗口才能反过来「贴」在模型外面
      const ref = Math.max(120, this.cfg.fixedRefPx || 560)
      this.baseScale = ref / Math.max(1, Math.max(mw, mh))
    } else {
      
      // 取较小的缩放比，宽幅模型也能完整显示
      this.baseScale = Math.min(mh > 0 ? h / mh : 1, mw > 0 ? w / mw : 1)
    }
    this.model.scale.set(this.baseScale * this.cfg.userScale * this.clampK())
    this.model.rotation = this.rotation
    this.placeFromOffsets()
    this.placeExtras()
    this.emitLayout()
  }

  /** 额外缩放上限（桌面挂件把模型压进屏幕工作区用），1 表示不限*/
  private clampK(): number {
    const k = Number(this.cfg.clampScale)
    return k > 0 && k < 1 ? k : 1
  }

  /**
   * userScale = 1 时模型占多少 CSS 像素（不含额外缩放上限）   * 挂件用它反推「要把模型压多小才能在屏幕里放得下」   */
  scaleUnit(): { w: number; h: number } | null {
    if (!this.model) return null
    const mw = this.model.internalModel?.width || this.model.width || 1
    const mh = this.model.internalModel?.height || this.model.height || 1
    return { w: mw * this.baseScale, h: mh * this.baseScale }
  }

  /** 模型在画布中的当前渲染尺寸（CSS px*/
  modelSize(): { w: number; h: number } | null {
    if (!this.model) return null
    const mw = this.model.internalModel?.width || this.model.width || 1
    const mh = this.model.internalModel?.height || this.model.height || 1
    const s = this.baseScale * this.cfg.userScale * this.clampK()
    return { w: mw * s, h: mh * s }
  }

  /** 旋转主模型（角度制） */
  setRotation(deg: number): void {
    this.rotation = (deg * Math.PI) / 180
    if (this.model) this.model.rotation = this.rotation
  }

  getRotation(): number {
    return (this.rotation * 180) / Math.PI
  }

  // ------------------------------------------------------------ 额外模型
  /**
   * 声明式同步「额外模型」列表：
   * 列表里有而舞台上没有加载；舞台上多出来的 卸载；都在的 更新变换   */
  async syncExtras(list: Live2DExtraModel[]): Promise<void> {
    // 舞台还没初始化完（React effect 会比 async init 先跑）→ 先记下来，init 完再补
    this.pendingExtraList = list || []
    if (!this.booted || this.disposed) return
    if (!this.app) {
      if (!this.pendingExtraList.some((x) => x?.modelId)) return
      try {
        await this.ensureEngine()
      } catch (e) {
        if (!this.disposed && !this.loadingId) this.cb.onError?.(String(e))
        return
      }
      if (!this.app || this.pendingExtraList !== list) return
    }
    const want = new Map((list || []).filter((x) => x && x.modelId).map((x) => [x.id, x]))

    // 卸载不再需要的
    for (const layer of [...this.extras]) {
      if (!want.has(layer.key)) {
        this.disposeLayer(layer)
        this.extras = this.extras.filter((x) => x !== layer)
      }
    }

    // 更新已有 / 加载新增
    for (const [key, want2] of want) {
      const exist = this.extras.find((x) => x.key === key)
      if (exist && exist.meta.id === want2.modelId) {
        // 正在被拖动的那个不覆盖：拖拽期间由 stage 直接改 t，
        // 否则设置回写（异步）会把模型拽回上一帧的位置，看起来就是「拖不动/回弹」
        if (exist.key !== this.dragExtra) {
          exist.t = { x: want2.x, y: want2.y, scale: want2.scale, rotation: want2.rotation, alpha: want2.alpha }
        }
        continue
      }
      if (exist) {
        this.disposeLayer(exist)
        this.extras = this.extras.filter((x) => x !== exist)
      }
      // 同一个 key 正在加载就跳过：拖动滑块会连续触发很多次 syncExtras，
      // 上一次还没 await 完就再进一次，会加载出两份模型 —— 这就是「拖一下就分身」的原因
      if (this.extraLoading.has(key)) continue
      const meta = this.pendingExtras?.find((m) => m.id === want2.modelId) || null
      const resolved = meta || (await this.resolveMeta(want2.modelId))
      if (!resolved) continue
      this.extraLoading.add(key)
      const layer = await this.loadExtra(resolved, key, {
        x: want2.x,
        y: want2.y,
        scale: want2.scale,
        rotation: want2.rotation,
        alpha: want2.alpha
      })
      this.extraLoading.delete(key)
      if (!layer) continue
      // 加载期间列表可能已经把这个 key 删掉了 → 直接丢掉，别留在舞台上
      const stillWanted = (this.pendingExtraList || []).some((x) => x && x.id === key)
      if (!stillWanted) {
        this.disposeLayer(layer)
        continue
      }
      if (this.extras.some((x) => x.key === key)) {
        this.disposeLayer(layer)
        continue
      }
      this.extras.push(layer)
    }
    this.placeExtras()
    this.syncVisibility()
  }

  /** 由宿主注入模型元数据表，避免 stage 直接依赖 IPC */
  setModelCatalog(list: Live2DModelMeta[]): void {
    this.pendingExtras = list || []
  }

  private async resolveMeta(id: string): Promise<Live2DModelMeta | null> {
    return this.pendingExtras?.find((m) => m.id === id) || null
  }

  private async loadExtra(
    meta: Live2DModelMeta,
    key: string,
    t: ExtraTransform
  ): Promise<ExtraLayer | null> {
    if (!this.app) return null
    try {
      const [display, source] = await Promise.all([loadDisplay(meta.core, meta.renderer), modelSource(meta)])
      if (this.disposed || !this.app) return null
      const Live2DModel: any = display.Live2DModel
      Live2DModel.registerTicker(this.pixi.Ticker)
      const model = await Live2DModel.from(source, {
        autoInteract: false,
        autoUpdate: false
      })
      if (this.disposed) {
        model.destroy()
        return null
      }
      model.anchor.set(0.5, 0.5)
      this.app.stage.addChild(model)
      const core = model.internalModel.coreModel
      if (meta.renderer === 'legacy') model.once('destroy', () => core.release())
      const kind: 'cubism2' | 'cubism4' = meta.core
      const slots = kind === 'cubism4' ? SLOTS_C4 : SLOTS_C2
      const bridge = makeParamBridge(core, kind)
      const layer: ExtraLayer = {
        key,
        meta,
        model,
        bridge,
        slots,
        kind,
        baseScale: 1,
        refPx: 320,
        mouth: 0,
        mouthTarget: 0,
        mouthHoldUntil: 0,
        resolvedMouthId: bridge.resolve(slots.mouthOpen),
        ids: {
          angleX: bridge.resolve(slots.angleX),
          angleY: bridge.resolve(slots.angleY),
          eyeBallX: bridge.resolve(slots.eyeBallX),
          eyeBallY: bridge.resolve(slots.eyeBallY),
          eyeLOpen: bridge.resolve(slots.eyeLOpen),
          eyeROpen: bridge.resolve(slots.eyeROpen),
          mouthForm: bridge.resolve(slots.mouthForm),
          bodyAngleX: bridge.resolve(slots.bodyAngleX)
        },
        offOverride: null,
        offMotionSound: null,
        savedBlink: null,
        savedBreath: null,
        t: { ...t }
      }
      this.installLayerOverride(layer)
      this.placeExtras()
      console.info('[live2d] extra model "' + meta.name + '" 已加入（同屏 ' + (this.extras.length + 2) + ' 个模型）')
      return layer
    } catch (e) {
      console.warn('[live2d] 额外模型加载失败', meta.id, e)
      return null
    }
  }

  /** 额外层的口型/视线写入钩子 */
  private installLayerOverride(layer: ExtraLayer): void {
    const internal = layer.model?.internalModel
    const apply = (): void => {
      try {
        const b = layer.bridge
        if (this.cfg.lipSyncEnabled) {
          layer.mouth = lerp(layer.mouth, layer.mouthTarget, 0.55)
          const now = performance.now()
          if (layer.mouthTarget > 0.001) layer.mouthHoldUntil = now + 280
          if (layer.resolvedMouthId && (layer.mouthTarget > 0.001 || now < layer.mouthHoldUntil)) {
            b.set(layer.resolvedMouthId, clamp(layer.mouth, 0, 2))
          }
        } else {
          layer.mouth = 0
          layer.mouthTarget = 0
        }
        const fp = this.face
        if (fp && this.cfg.trackMode === 'face') {
          const s = this.cfg.trackStrength
          b.set(layer.ids.angleX, clamp(fp.yaw * 30 * s, -30, 30))
          b.set(layer.ids.angleY, clamp(fp.pitch * 30 * s, -30, 30))
          b.set(layer.ids.eyeLOpen, clamp(fp.eyeL, 0, 1))
          b.set(layer.ids.eyeROpen, clamp(fp.eyeR, 0, 1))
        }
      } catch {
        /* ignore */
      }
    }
    if (internal && typeof internal.on === 'function') {
      internal.on('beforeModelUpdate', apply)
      layer.offOverride = () => {
        try {
          internal.off?.('beforeModelUpdate', apply)
        } catch {
          /* ignore */
        }
      }
    }
    
    // 动作自带音效同样走总线
    const mm = internal?.motionManager
    if (mm && typeof mm.on === 'function') {
      const handler = (group: string, index: number): void => {
        try {
          if (performance.now() < this.silentUntil) return
          const def = mm.definitions?.[group]?.[index]
          const rel = def ? mm.getSoundFile?.(def) : ''
          if (!rel) return
          const abs = mm.settings?.resolveURL ? mm.settings.resolveURL(rel) : rel
          if (abs) this.cb.onSound?.(String(abs))
        } catch {
          /* ignore */
        }
      }
      mm.on('motionStart', handler)
      layer.offMotionSound = () => {
        try {
          mm.off?.('motionStart', handler)
        } catch {
          /* ignore */
        }
      }
    }
  }

  private placeExtras(): void {
    if (!this.app) return
    const w = this.app.renderer.width / this.app.renderer.resolution
    const h = this.app.renderer.height / this.app.renderer.resolution
    for (const layer of this.extras) {
      const mw = layer.model.internalModel?.width || layer.model.width || 1
      const mh = layer.model.internalModel?.height || layer.model.height || 1
      layer.baseScale = layer.refPx / Math.max(1, Math.max(mw, mh))
      layer.model.scale.set(layer.baseScale * (layer.t.scale || 1))
      layer.model.x = layer.t.x * w
      layer.model.y = layer.t.y * h
      layer.model.rotation = ((layer.t.rotation || 0) * Math.PI) / 180
      layer.model.alpha = clamp(layer.t.alpha ?? 1, 0.05, 1)
    }
  }

  private disposeLayer(layer: ExtraLayer): void {
    layer.offOverride?.()
    layer.offMotionSound?.()
    try {
      this.app?.stage.removeChild(layer.model)
      layer.model.destroy({ children: true })
    } catch {
      /* ignore */
    }
  }

  /** 让所有额外模型播同一个动作组（有就播*/
  playMotionAll(group: string, index?: number, priority = 3): void {
    for (const l of this.extras) {
      try {
        l.model.motion(group, index, priority)
      } catch {
        /* ignore */
      }
    }
  }

  /** 只让某一个额外模型播动作（点它的时候用） */
  playMotionOnExtra(key: string, group: string, priority = 3): boolean {
    const layer = this.extras.find((x) => x.key === key)
    if (!layer || !group) return false
    try {
      const idxs = this.soundIndexesOf(layer.model, group)
      const idx = idxs.length ? idxs[Math.floor(Math.random() * idxs.length)] : undefined
      layer.model.motion(group, idx, priority)
      return true
    } catch {
      return false
    }
  }

  /** 某个模型的动作组里带音效的下标（额外层复用） */
  private soundIndexesOf(model: any, group: string): number[] {
    try {
      const defs = model?.internalModel?.motionManager?.definitions?.[group]
      if (!Array.isArray(defs)) return []
      const out: number[] = []
      defs.forEach((d: any, i: number) => {
        if (d && (d.sound || d.Sound)) out.push(i)
      })
      return out
    } catch {
      return []
    }
  }

  /** 额外模型的可用动作组名 */
  extraMotions(key: string): string[] {
    const layer = this.extras.find((x) => x.key === key)
    if (!layer) return []
    try {
      return Object.keys(layer.model?.internalModel?.motionManager?.definitions || {})
    } catch {
      return []
    }
  }

  /** 额外模型在画布里的位置与包围盒（调试/命中判定用） */
  extrasInfo(): { key: string; x: number; y: number; w: number; h: number }[] {
    const out: { key: string; x: number; y: number; w: number; h: number }[] = []
    for (const l of this.extras) {
      try {
        const b = l.model.getBounds(true)
        out.push({ key: l.key, x: b.x, y: b.y, w: b.width, h: b.height })
      } catch {
        /* ignore */
      }
    }
    return out
  }

  /** 额外模型的可用表情名 */
  extraExpressions(key: string): string[] {
    const layer = this.extras.find((x) => x.key === key)
    if (!layer) return []
    try {
      const defs = layer.model?.internalModel?.motionManager?.expressionManager?.definitions || []
      return defs.map((d: any) => String(d?.Name ?? d?.name ?? '')).filter(Boolean)
    } catch {
      return []
    }
  }

  setExpressionOnExtra(key: string, name: string): boolean {
    const layer = this.extras.find((x) => x.key === key)
    if (!layer || !name) return false
    try {
      layer.model.expression(name)
      return true
    } catch {
      return false
    }
  }

  extraCount(): number {
    return this.extras.length
  }

  private emitLayout(): void {
    this.refreshBounds()
    if (!this.cb.onLayout) return
    const r = this.modelRect()
    if (r) this.cb.onLayout(r)
  }

  private placeFromOffsets(): void {
    if (!this.model || !this.app) return
    const w = this.app.renderer.width / this.app.renderer.resolution
    const h = this.app.renderer.height / this.app.renderer.resolution
    this.model.x = this.cfg.offsetX * w
    this.model.y = this.cfg.offsetY * h
  }

  resize(): void {
    if (!this.app || !this.host) return
    const w = Math.max(2, Math.round(this.host.clientWidth))
    const h = Math.max(2, Math.round(this.host.clientHeight))
    if (w === this.lastW && h === this.lastH) return
    
    // 宿主被隐藏（display:none / Tab）时尺寸0，此时不要把画布钉成 2×2
    if (w <= 2 || h <= 2) return
    this.lastW = w
    this.lastH = h
    this.app.renderer.resize(w, h)
    this.fit()
  }

  applyConfig(patch: Partial<StageConfig>): void {
    const prevMouthParam = this.cfg.mouthParam
    const prevFit = this.cfg.fitMode
    const prevRef = this.cfg.fixedRefPx
    const prevClamp = this.clampK()
    this.cfg = { ...this.cfg, ...patch }
    if (!this.model) return
    
    // 用户正在拖动/缩放时不要接受外部推来的位移与缩放：
    
    // 设置回写是异步的，回程会把模型「拽」回上一帧的位置，手感就是拖不动
    // externalTransform（小窗）由宿主决定缩放，不需要这层保护
    const interacting = !this.cfg.externalTransform && performance.now() < this.interactUntil
    const wantsTransform =
      patch.userScale !== undefined || patch.offsetX !== undefined || patch.offsetY !== undefined
    if ((wantsTransform || this.clampK() !== prevClamp) && !interacting) {
      this.model.scale.set(this.baseScale * this.cfg.userScale * this.clampK())
      this.placeFromOffsets()
      this.emitLayout()
    }
    if (patch.fitMode !== undefined && this.cfg.fitMode !== prevFit) this.fit()
    else if (patch.fixedRefPx !== undefined && this.cfg.fixedRefPx !== prevRef) this.fit()
    if (patch.opacity !== undefined) this.model.alpha = clamp(this.cfg.opacity, 0.1, 1)
    if (patch.mouthParam !== undefined && patch.mouthParam !== prevMouthParam) {
      this.resolvedMouthId = this.pickMouthParam()
    }
    if (patch.lipSyncEnabled !== undefined && !this.cfg.lipSyncEnabled) {
      this.mouth = 0
      this.mouthTarget = 0
    }
    const im = this.model.internalModel
    if (patch.autoBlink !== undefined) im.eyeBlink = this.cfg.autoBlink ? (this.savedBlink as any) : undefined
    if (patch.breathing !== undefined) im.breath = this.cfg.breathing ? (this.savedBreath as any) : undefined
    if (patch.idleMotionGroup !== undefined) this.applyIdleGroup()
    if (patch.trackMode !== undefined && this.cfg.trackMode !== 'mouse') this.centerFocus()
  }

  getConfig(): StageConfig {
    return { ...this.cfg }
  }

  setMouth(v: number): void {
    if (!this.cfg.lipSyncEnabled) {
      this.mouthTarget = 0
      return
    }
    this.mouthTarget = clamp(v, 0, 2)
  }

  /** 模型实际拥有的参ID，供设置界面列出可选嘴型参*/
  paramIds(): string[] {
    return this.bridge?.ids ?? []
  }

  hasParam(id: string): boolean {
    return !!this.bridge?.has(id)
  }

  get mouthParamId(): string {
    return this.resolvedMouthId
  }

  setFace(fp: FaceParams | null): void {
    this.face = fp
  }

  focusAt(x: number, y: number): void {
    if (!this.model || this.cfg.trackMode !== 'mouse') return
    const s = clamp(this.cfg.trackStrength, 0, 2)
    const cx = this.model.x
    const cy = this.model.y
    this.model.focus(cx + (x - cx) * s, cy + (y - cy) * s)
  }

  /** 供桌面挂件使用：以窗口坐标驱动视*/
  focusScreen(x: number, y: number): void {
    this.focusAt(x, y)
  }

  centerFocus(): void {
    if (!this.model) return
    this.model.focus(this.model.x, this.model.y - this.model.height * 0.18)
  }

  /**
   * 动作组里带音效的那些下标。
   * Cubism 的 model.json 里每个动作可以带 `sound` 字段（Rem 的 mytalk 有 12 段语音，
   * tap_head/tap_body 没有）。不指定 index 时库会随机挑一个，很可能挑到没音效的那个，
   * 表现就是「动作播了但没声音」。
   */
  private soundIndexes(group: string): number[] {
    try {
      const mm: any = this.model?.internalModel?.motionManager
      const defs = mm?.definitions?.[group]
      if (!Array.isArray(defs)) return []
      const out: number[] = []
      defs.forEach((d: any, i: number) => {
        if (d && (d.sound || d.Sound)) out.push(i)
      })
      return out
    } catch {
      return []
    }
  }

  /** 这个动作组里有没有带音效的变体 */
  hasSound(group: string): boolean {
    return this.soundIndexes(group).length > 0
  }

  /**
   * 播放动作。
   * @param silent 不播放模型自带的动作音效 —— 文本动作映射用（那时候正在放 TTS 语音，
   *               再叠一层模型自带的语音就变成两句话同时在说）
   */
  playMotion(group: string, index?: number, priority = 3, silent = false): boolean {
    try {
      if (!this.model || !group) return false
      let idx = index
      if (idx === undefined) {
        // 优先挑带音效的变体，这样「点击触发」也能听到模型自带的语音
        const voiced = this.soundIndexes(group)
        if (voiced.length) idx = voiced[Math.floor(Math.random() * voiced.length)]
      }
      if (silent) this.silentUntil = performance.now() + 1200
      this.model.motion(group, idx, priority)
      return true
    } catch {
      return false
    }
  }

  randomMotionFrom(candidates: string[]): string {
    const mm = this.model?.internalModel?.motionManager
    if (!mm) return ''
    const defs = mm.definitions || {}
    for (const c of candidates) {
      if (defs[c] && defs[c].length) {
        this.playMotion(c)
        return c
      }
      const lower = Object.keys(defs).find((k) => k.toLowerCase() === c.toLowerCase())
      if (lower && defs[lower]?.length) {
        this.playMotion(lower)
        return lower
      }
    }
    return ''
  }

  setExpression(name: string): boolean {
    try {
      if (!this.model || !name) return false
      this.model.expression(name)
      return true
    } catch {
      return false
    }
  }

  motionGroups(): Record<string, unknown[]> {
    return this.model?.internalModel?.motionManager?.definitions || {}
  }

  /**
   * 导出模型封面   * 注意：不能直extract.canvas(model)——那拿到的是模型*原始纹理尺寸**
   * （Cubism 2 模型常有 3000×2900），模型本身只按 baseScale 画在里面的一小块   * 缩到 320×320 之后就是角落里一个小人。这里先把舞台按模型屏幕包围   * 渲染RenderTexture，再等比缩放320×320   */
  /**
   * 整块画布渲染一遍，返回「真的画出来了」的像素范围（CSS px）。
   * 桌面挂件用它判断模型有没有被窗口边缘裁掉。
   */
  visibleBox(): { x: number; y: number; w: number; h: number } | null {
    if (!this.app) return null
    try {
      const res = this.app.renderer.resolution
      const w = Math.round(this.app.renderer.width / res)
      const h = Math.round(this.app.renderer.height / res)
      const rt = this.pixi.RenderTexture.create({ width: w, height: h })
      try {
        this.app.renderer.render(this.app.stage, { renderTexture: rt, clear: true })
        const cvs = (this.app.renderer as any).plugins.extract.canvas(rt) as HTMLCanvasElement
        const ctx = cvs.getContext('2d', { willReadFrequently: true })!
        const d = ctx.getImageData(0, 0, cvs.width, cvs.height).data
        let minX = cvs.width
        let minY = cvs.height
        let maxX = -1
        let maxY = -1
        for (let y = 0; y < cvs.height; y++) {
          for (let x = 0; x < cvs.width; x++) {
            if (d[(y * cvs.width + x) * 4 + 3] > 12) {
              if (x < minX) minX = x
              if (x > maxX) maxX = x
              if (y < minY) minY = y
              if (y > maxY) maxY = y
            }
          }
        }
        if (maxX < 0) return null
        const k = w / cvs.width
        return { x: minX * k, y: minY * k, w: (maxX - minX + 1) * k, h: (maxY - minY + 1) * k }
      } finally {
        rt.destroy(true)
      }
    } catch {
      return null
    }
  }

  /** 调试用：整块画布渲染一遍，返回「真的画出来了」的像素范围（CSS px*/
  snapshot(): string {
    try {
      if (!this.app || !this.model) return ''
      const b = this.model.getBounds(true)
      const w = Math.max(1, Math.round(b.width))
      const h = Math.max(1, Math.round(b.height))
      if (!w || !h || !isFinite(w) || !isFinite(h)) return ''
      const rt = this.pixi.RenderTexture.create({ width: w, height: h })
      try {
        const mat = new this.pixi.Matrix()
        mat.translate(-b.x, -b.y)
        this.app.renderer.render(this.app.stage, { renderTexture: rt, transform: mat, clear: true })
        const cvs = (this.app.renderer as any).plugins.extract.canvas(rt) as HTMLCanvasElement
        const out = document.createElement('canvas')
        out.width = 320
        out.height = 320
        const ctx = out.getContext('2d')!
        const r = Math.min(320 / cvs.width, 320 / cvs.height)
        const dw = cvs.width * r
        const dh = cvs.height * r
        ctx.drawImage(cvs, (320 - dw) / 2, (320 - dh) / 2, dw, dh)
        return out.toDataURL('image/png')
      } finally {
        rt.destroy(true)
      }
    } catch {
      return ''
    }
  }

  get hasModel(): boolean {
    return !!this.model
  }

  unload(clearId = true): void {
    this.offOverride?.()
    this.offOverride = null
    this.offMotionSound?.()
    this.offMotionSound = null
    this.contentNorm = null
    if (this.contentTimer) {
      window.clearInterval(this.contentTimer)
      this.contentTimer = 0
    }
    for (const l of this.extras) this.disposeLayer(l)
    this.extras = []
    if (this.model) {
      try {
        this.app?.stage.removeChild(this.model)
        this.model.destroy({ children: true })
      } catch {
        /* ignore */
      }
    }
    this.model = null
    this.bridge = null
    if (clearId) {
      ++this.loadVersion
      this.pending = null
      this.pendingExtraList = null
      this.currentModelId = ''
      this.loadingId = ''
    }
    this.syncVisibility()
    this.face = null
    this.mouth = 0
    this.mouthTarget = 0
  }

  destroy(): void {
    this.disposed = true
    this.booted = false
    document.removeEventListener('visibilitychange', this.syncVisibility)
    if (this.resizeRaf) cancelAnimationFrame(this.resizeRaf)
    this.resizeRaf = 0
    this.unbindPointer()
    this.ro?.disconnect()
    this.ro = null
    this.unload()
    try {
      this.app?.destroy(false, { children: true })
    } catch {
      /* ignore */
    }
    this.app = null
    this.canvas = null
    this.host = null
  }
}

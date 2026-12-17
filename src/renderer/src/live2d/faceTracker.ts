import type { FaceParams } from './stage'
import { clamp } from '../lib/emitter'

export interface FaceTrackerOptions {
  mirror: boolean
  onFrame: (p: FaceParams) => void
  onError: (msg: string) => void
  onStatus?: (s: string) => void
}

function blend(list: { categoryName: string; score: number }[], name: string): number {
  const it = list.find((x) => x.categoryName === name)
  return it ? it.score : 0
}

/** 基于 MediaPipe FaceLandmarker 的面部捕捉，驱动头部角度、眨眼与口型 */
export class FaceTracker {
  private landmarker: any = null
  private video: HTMLVideoElement | null = null
  private stream: MediaStream | null = null
  private raf = 0
  private running = false
  /** 启动令牌：stop() 会递增它，让「还在 await 中的 start()」自己退出 */
  private token = 0
  private lastTs = -1
  private smooth: FaceParams = {
    yaw: 0,
    pitch: 0,
    roll: 0,
    eyeL: 1,
    eyeR: 1,
    mouthOpen: 0,
    mouthForm: 0,
    browL: 0,
    browR: 0
  }

  constructor(private opts: FaceTrackerOptions) {}

  get videoEl(): HTMLVideoElement | null {
    return this.video
  }

  async start(): Promise<boolean> {
    if (this.running) return true
    const token = ++this.token
    const stale = (): boolean => token !== this.token
    try {
      this.opts.onStatus?.('正在加载面捕模型...')
      const vision = await import('@mediapipe/tasks-vision')
      const fileset = await vision.FilesetResolver.forVisionTasks('yuki://runtime/mediapipe')
      const landmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: 'yuki://runtime/mediapipe/face_landmarker.task',
          delegate: 'GPU'
        },
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
        runningMode: 'VIDEO',
        numFaces: 1
      })
      // 加载期间被 stop()（切模式 / 改镜像 / 关窗）→ 立刻释放，别把摄像头打开
      if (stale()) {
        try {
          landmarker.close?.()
        } catch {
          /* ignore */
        }
        return false
      }
      this.landmarker = landmarker

      this.opts.onStatus?.('正在打开摄像头...')
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 480, frameRate: { ideal: 30 } },
        audio: false
      })
      if (stale()) {
        stream.getTracks().forEach((t) => t.stop())
        return false
      }
      this.stream = stream
      const v = document.createElement('video')
      v.autoplay = true
      v.playsInline = true
      v.muted = true
      v.srcObject = stream
      await v.play()
      if (stale()) {
        v.srcObject = null
        stream.getTracks().forEach((t) => t.stop())
        this.stream = null
        return false
      }
      this.video = v
      this.running = true
      this.opts.onStatus?.('面部追踪运行中')
      this.loop()
      return true
    } catch (e: any) {
      if (stale()) return false
      this.opts.onError('面部追踪启动失败：' + String(e?.message || e))
      this.stop()
      return false
    }
  }

  private loop = (): void => {
    if (!this.running) return
    this.raf = requestAnimationFrame(this.loop)
    const v = this.video
    if (!v || v.readyState < 2 || !this.landmarker) return
    const ts = performance.now()
    if (ts - this.lastTs < 24) return
    this.lastTs = ts
    let res: any
    try {
      res = this.landmarker.detectForVideo(v, ts)
    } catch {
      return
    }
    if (!res) return

    const mats = res.facialTransformationMatrixes
    const shapes = res.faceBlendshapes
    let yaw = 0
    let pitch = 0
    let roll = 0
    if (mats && mats.length) {
      const m = mats[0].data as number[]
      // 列主序 4x4，提取欧拉角
      const r00 = m[0]
      const r01 = m[4]
      const r02 = m[8]
      const r12 = m[9]
      const r22 = m[10]
      pitch = Math.atan2(-r12, r22)
      yaw = Math.asin(clamp(r02, -1, 1))
      roll = Math.atan2(-r01, r00)
    }

    let eyeL = 1
    let eyeR = 1
    let mouthOpen = 0
    let mouthForm = 0
    let browL = 0
    let browR = 0
    if (shapes && shapes.length) {
      const cat = shapes[0].categories as { categoryName: string; score: number }[]
      eyeL = 1 - clamp(blend(cat, 'eyeBlinkLeft') * 1.6, 0, 1)
      eyeR = 1 - clamp(blend(cat, 'eyeBlinkRight') * 1.6, 0, 1)
      mouthOpen = clamp(blend(cat, 'jawOpen') * 1.5, 0, 1)
      const smile = (blend(cat, 'mouthSmileLeft') + blend(cat, 'mouthSmileRight')) / 2
      const frown = (blend(cat, 'mouthFrownLeft') + blend(cat, 'mouthFrownRight')) / 2
      mouthForm = clamp(smile * 2 - frown * 2, -1, 1)
      browL = clamp(blend(cat, 'browOuterUpLeft') - blend(cat, 'browDownLeft'), -1, 1)
      browR = clamp(blend(cat, 'browOuterUpRight') - blend(cat, 'browDownRight'), -1, 1)
    }

    const mir = this.opts.mirror ? -1 : 1
    const target: FaceParams = {
      yaw: clamp((yaw / 0.6) * mir, -1, 1),
      pitch: clamp(pitch / 0.5, -1, 1),
      roll: clamp((roll / 0.5) * mir, -1, 1),
      eyeL: this.opts.mirror ? eyeR : eyeL,
      eyeR: this.opts.mirror ? eyeL : eyeR,
      mouthOpen,
      mouthForm,
      browL,
      browR
    }

    const k = 0.35
    const s = this.smooth
    s.yaw += (target.yaw - s.yaw) * k
    s.pitch += (target.pitch - s.pitch) * k
    s.roll += (target.roll - s.roll) * k
    s.eyeL += (target.eyeL - s.eyeL) * 0.55
    s.eyeR += (target.eyeR - s.eyeR) * 0.55
    s.mouthOpen += (target.mouthOpen - s.mouthOpen) * 0.5
    s.mouthForm += (target.mouthForm - s.mouthForm) * 0.3
    s.browL += (target.browL - s.browL) * 0.3
    s.browR += (target.browR - s.browR) * 0.3
    this.opts.onFrame({ ...s })
  }

  setMirror(v: boolean): void {
    this.opts.mirror = v
  }

  stop(): void {
    // 递增令牌：让任何还在 await 中的 start() 自行放弃
    this.token++
    this.running = false
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
    try {
      this.stream?.getTracks().forEach((t) => t.stop())
    } catch {
      /* ignore */
    }
    this.stream = null
    if (this.video) {
      this.video.srcObject = null
      this.video = null
    }
    try {
      this.landmarker?.close?.()
    } catch {
      /* ignore */
    }
    this.landmarker = null
  }
}

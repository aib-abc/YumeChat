import { FaceTracker } from './faceTracker'
import type { FaceParams } from './stage'

/**
 * 全窗口只有一路摄像头。
 *
 * 以前主窗口的 Live2D 面板自己 new 一个 FaceTracker、桌面挂件再 new 一个，
 * 两个渲染进程同时开摄像头，Windows 上很容易互相抢设备 → 模型卡住不动。
 * 现在改成「引用计数式共享」：谁需要面捕就 add()，用完 release()，
 * 订阅者空了才真正关摄像头。
 */
export interface FaceConsumer {
  onFrame: (p: FaceParams | null) => void
  onStatus?: (s: string) => void
  onError?: (m: string) => void
}

const consumers = new Set<FaceConsumer>()
let tracker: FaceTracker | null = null
let mirror = true
let last: FaceParams | null = null
let starting = false

function broadcastStatus(s: string): void {
  for (const c of consumers) c.onStatus?.(s)
}

function ensureRunning(): void {
  if (tracker || starting || consumers.size === 0) return
  starting = true
  const t = new FaceTracker({
    mirror,
    onFrame: (p) => {
      last = p
      for (const c of consumers) c.onFrame(p)
    },
    onStatus: broadcastStatus,
    onError: (m) => {
      tracker = null
      starting = false
      for (const c of consumers) c.onError?.(m)
    }
  })
  tracker = t
  void t.start().then((ok) => {
    starting = false
    // 启动失败或被中途 stop()：把状态清干净，别让上层以为还在跑
    if (!ok) {
      if (tracker === t) tracker = null
      if (consumers.size) last = null
    }
  })
}

function stopAll(): void {
  const t = tracker
  tracker = null
  starting = false
  last = null
  try {
    t?.stop()
  } catch {
    /* ignore */
  }
}

export const faceFeed = {
  /** 加入一个消费者，返回「退出」函数（必须调用，否则摄像头不会关） */
  add(c: FaceConsumer, useMirror: boolean): () => void {
    mirror = useMirror
    consumers.add(c)
    ensureRunning()
    tracker?.setMirror(useMirror)
    if (last) c.onFrame(last)
    return () => {
      consumers.delete(c)
      if (consumers.size === 0) stopAll()
    }
  },
  setMirror(v: boolean): void {
    mirror = v
    tracker?.setMirror(v)
  },
  get active(): boolean {
    return !!tracker
  },
  get lastFrame(): FaceParams | null {
    return last
  },
  /** 摄像头预览用的 <video>（共享的那一个） */
  get videoEl(): HTMLVideoElement | null {
    return tracker?.videoEl || null
  }
}
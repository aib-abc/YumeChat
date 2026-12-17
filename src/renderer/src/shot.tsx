import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import Icon from './components/Icon'
import './styles/index.scss'

// ---------------------------------------------------------------------------
// 截图覆盖层
//   交互参考 Snipaste / Flameshot：
//     · 拖动框选，选完可以拖动选区、用八个手柄改大小
//     · 光标旁放大镜显示坐标与像素颜色
//     · 矩形 / 箭头 / 画笔 / 荧光笔 / 文字 / 马赛克，可撤销重做
//     · 回车或点 ✓ 完成（复制到剪贴板 + 存盘），Esc / 右键取消，双击全屏
//   所有绘制都在「原图分辨率」的画布上做，导出即无损。
// ---------------------------------------------------------------------------

type Tool = 'none' | 'rect' | 'arrow' | 'pen' | 'hl' | 'text' | 'mosaic'

type Shape =
  | { t: 'rect'; x1: number; y1: number; x2: number; y2: number; c: string; w: number }
  | { t: 'arrow'; x1: number; y1: number; x2: number; y2: number; c: string; w: number }
  | { t: 'pen'; pts: number[][]; c: string; w: number }
  | { t: 'hl'; pts: number[][]; c: string; w: number }
  | { t: 'text'; x: number; y: number; text: string; c: string; s: number }
  | { t: 'mosaic'; x1: number; y1: number; x2: number; y2: number; b: number }

const COLORS = ['#ff3b5c', '#ffb020', '#2fd07a', '#3aa0ff', '#a06bff', '#ffffff', '#2b2438']
const MIN = 6

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

function normRect(x1: number, y1: number, x2: number, y2: number): Rect {
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }
}

function ShotApp(): JSX.Element {
  const [img, setImg] = useState('')
  const [nat, setNat] = useState({ w: 1, h: 1 })
  const [view, setView] = useState({ w: 1, h: 1 })
  const [sel, setSel] = useState<Rect | null>(null)
  const [tool, setTool] = useState<Tool>('none')
  const [color, setColor] = useState(COLORS[0])
  const [shapes, setShapes] = useState<Shape[]>([])
  const [redo, setRedo] = useState<Shape[]>([])
  /** 正在拖拽绘制的形状（还没提交，单独渲染，避免和已提交的重复） */
  const [preview, setPreview] = useState<Shape | null>(null)
  const [cursor, setCursor] = useState({ x: 0, y: 0, inside: false })
  const [textBox, setTextBox] = useState<{ x: number; y: number; v: string } | null>(null)

  const baseRef = useRef<HTMLCanvasElement>(null)
  const annRef = useRef<HTMLCanvasElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  /** 常驻桌面直播流（快路抓帧用） */
  const videoRef = useRef<HTMLVideoElement | null>(null)

  /** 每次新截图都把上一张的选区 / 标注 / 工具状态清干净 */
  const resetAll = useCallback((): void => {
    setSel(null)
    setShapes([])
    setRedo([])
    setPreview(null)
    setTool('none')
    setTextBox(null)
  }, [])
  const drag = useRef<{
    kind: 'new' | 'move' | 'resize' | 'draw'
    handle?: string
    sx: number
    sy: number
    rect?: Rect
    pts?: number[][]
  } | null>(null)

  // 屏幕坐标 -> 原图坐标
  const toNat = useCallback(
    (x: number, y: number): [number, number] => {
      const sx = nat.w / Math.max(1, view.w)
      const sy = nat.h / Math.max(1, view.h)
      return [x * sx, y * sy]
    },
    [nat, view]
  )
  const toView = useCallback(
    (x: number, y: number): [number, number] => {
      const sx = Math.max(1, view.w) / nat.w
      const sy = Math.max(1, view.h) / nat.h
      return [x * sx, y * sy]
    },
    [nat, view]
  )

  // 收到截图（慢路兜底：主进程重新抓了一张全屏位图）
  useEffect(() => {
    return window.yuki.shot.onImage((p) => {
      const src = p.url || p.dataUrl || ''
      resetAll()
      setImg(src)
      const im = new Image()
      im.onload = () => {
        setNat({ w: im.naturalWidth, h: im.naturalHeight })
        setView({ w: window.innerWidth, h: window.innerHeight })
      }
      im.src = src
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /**
   * 快路：覆盖层里常驻一路桌面直播流，点截图时直接抓当前帧。
   * 抓屏管线每次重开要 ~1 秒（点下去那下卡顿就是它），直播流抓帧只要几十毫秒。
   */
  useEffect(() => {
    const offSource = window.yuki.shot.onSource(async (p) => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            mandatory: {
              chromeMediaSource: 'desktop',
              chromeMediaSourceId: p.id,
              maxWidth: 3840,
              maxHeight: 2160,
              maxFrameRate: 30
            }
          } as unknown as MediaTrackConstraints
        })
        const v = document.createElement('video')
        v.srcObject = stream
        v.muted = true
        v.playsInline = true
        await v.play()
        videoRef.current = v
        window.yuki.shot.liveReady(true)
      } catch {
        window.yuki.shot.liveReady(false)
      }
    })
    const offGrab = window.yuki.shot.onGrab(() => {
      const v = videoRef.current
      if (!v || v.videoWidth < 2) {
        window.yuki.shot.grabbed(false)
        return
      }
      const c = document.createElement('canvas')
      c.width = v.videoWidth
      c.height = v.videoHeight
      c.getContext('2d')!.drawImage(v, 0, 0)
      // toBlob 比 toDataURL 快一个数量级，而且是无损 PNG，标注/裁剪都用它
      c.toBlob((blob) => {
        if (!blob) {
          window.yuki.shot.grabbed(false)
          return
        }
        resetAll()
        const url = URL.createObjectURL(blob)
        setImg((old) => {
          if (old.startsWith('blob:')) URL.revokeObjectURL(old)
          return url
        })
        setNat({ w: c.width, h: c.height })
        setView({ w: window.innerWidth, h: window.innerHeight })
        window.yuki.shot.grabbed(true)
      }, 'image/png')
    })
    return () => {
      offSource()
      offGrab()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const onResize = (): void => setView({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // 底图
  useEffect(() => {
    const c = baseRef.current
    if (!c || !img) return
    c.width = nat.w
    c.height = nat.h
    const ctx = c.getContext('2d')!
    const im = new Image()
    im.onload = () => {
      ctx.clearRect(0, 0, c.width, c.height)
      ctx.drawImage(im, 0, 0, nat.w, nat.h)
      drawAll()
    }
    im.src = img
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [img, nat])

  // 标注层重绘
  const drawAll = useCallback((): void => {
    const c = annRef.current
    if (!c) return
    c.width = nat.w
    c.height = nat.h
    const ctx = c.getContext('2d')!
    ctx.clearRect(0, 0, c.width, c.height)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (const s of preview ? [...shapes, preview] : shapes) {
      if (s.t === 'mosaic') {
        const base = baseRef.current
        if (base) {
          const x = Math.min(s.x1, s.x2)
          const y = Math.min(s.y1, s.y2)
          const w = Math.abs(s.x2 - s.x1)
          const h = Math.abs(s.y2 - s.y1)
          if (w < 2 || h < 2) continue
          const b = Math.max(4, s.b)
          const tw = Math.max(1, Math.round(w / b))
          const th = Math.max(1, Math.round(h / b))
          const tmp = document.createElement('canvas')
          tmp.width = tw
          tmp.height = th
          const tctx = tmp.getContext('2d')!
          tctx.imageSmoothingEnabled = false
          tctx.drawImage(base, x, y, w, h, 0, 0, tw, th)
          ctx.imageSmoothingEnabled = false
          ctx.drawImage(tmp, 0, 0, tw, th, x, y, w, h)
          ctx.imageSmoothingEnabled = true
        }
        continue
      }
      ctx.strokeStyle = s.t === 'hl' ? s.c + '66' : s.c
      ctx.fillStyle = s.c
      ctx.lineWidth = s.t === 'text' ? 1 : s.w
      if (s.t === 'rect') {
        ctx.strokeRect(s.x1, s.y1, s.x2 - s.x1, s.y2 - s.y1)
      } else if (s.t === 'arrow') {
        const dx = s.x2 - s.x1
        const dy = s.y2 - s.y1
        const len = Math.hypot(dx, dy)
        if (len > 1) {
          const ux = dx / len
          const uy = dy / len
          const head = Math.max(10, s.w * 4)
          ctx.beginPath()
          ctx.moveTo(s.x1, s.y1)
          ctx.lineTo(s.x2, s.y2)
          ctx.stroke()
          ctx.beginPath()
          ctx.moveTo(s.x2, s.y2)
          ctx.lineTo(s.x2 - ux * head + uy * head * 0.5, s.y2 - uy * head - ux * head * 0.5)
          ctx.lineTo(s.x2 - ux * head - uy * head * 0.5, s.y2 - uy * head + ux * head * 0.5)
          ctx.closePath()
          ctx.fill()
        }
      } else if (s.t === 'pen' || s.t === 'hl') {
        if (s.pts.length > 1) {
          ctx.beginPath()
          ctx.moveTo(s.pts[0][0], s.pts[0][1])
          for (let i = 1; i < s.pts.length; i++) ctx.lineTo(s.pts[i][0], s.pts[i][1])
          ctx.stroke()
        }
      } else if (s.t === 'text') {
        ctx.font = '700 ' + s.s + 'px "Microsoft YaHei", sans-serif'
        ctx.textBaseline = 'top'
        ctx.fillText(s.text, s.x, s.y)
      }
    }
  }, [shapes, preview, nat])

  useEffect(() => {
    drawAll()
  }, [drawAll])

  const commit = useCallback((s: Shape) => {
    setShapes((list) => [...list, s])
    setRedo([])
  }, [])

  // ---------------------------------------------------------------- 键盘
  /** 把「底图 + 标注」按当前选区裁出来 */
  const composite = useCallback((): { dataUrl: string; w: number; h: number } | null => {
    const s = sel
    if (!s || s.w < 2 || s.h < 2) return null
    const base = baseRef.current
    const ann = annRef.current
    if (!base || !ann) return null
    const x = Math.round(s.x)
    const y = Math.round(s.y)
    const w = Math.max(1, Math.round(s.w))
    const h = Math.max(1, Math.round(s.h))
    const out = document.createElement('canvas')
    out.width = w
    out.height = h
    const ctx = out.getContext('2d')!
    ctx.drawImage(base, x, y, w, h, 0, 0, w, h)
    ctx.drawImage(ann, x, y, w, h, 0, 0, w, h)
    return { dataUrl: out.toDataURL('image/png'), w, h }
  }, [sel])

  const doFinish = useCallback(async (): Promise<void> => {
    const shot = composite()
    if (!shot) return
    await window.yuki.shot.finish({ dataUrl: shot.dataUrl, width: shot.w, height: shot.h })
  }, [composite])

  /** 贴到桌面：把选区做成一张可拖动、可右键复制的桌面贴图 */
  const doSticker = useCallback(async (): Promise<void> => {
    const shot = composite()
    if (!shot) return
    await window.yuki.shot.sticker(shot.dataUrl, shot.w, shot.h)
  }, [composite])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        void window.yuki.shot.cancel()
        return
      }
      if (e.key === 'Enter' && !textBox) {
        e.preventDefault()
        void doFinish()
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        setShapes((list) => {
          if (!list.length) return list
          const last = list[list.length - 1]
          setRedo((r) => [...r, last])
          return list.slice(0, -1)
        })
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        setRedo((r) => {
          if (!r.length) return r
          const last = r[r.length - 1]
          setShapes((list) => [...list, last])
          return r.slice(0, -1)
        })
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault()
        void doFinish()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [doFinish, textBox])

  // ---------------------------------------------------------------- 指针
  const hitHandle = (x: number, y: number): string | null => {
    const s = sel
    if (!s) return null
    const [vx, vy] = toView(s.x, s.y)
    const [vw, vh] = toView(s.w, s.h)
    const pts: [string, number, number][] = [
      ['nw', vx, vy],
      ['n', vx + vw / 2, vy],
      ['ne', vx + vw, vy],
      ['e', vx + vw, vy + vh / 2],
      ['se', vx + vw, vy + vh],
      ['s', vx + vw / 2, vy + vh],
      ['sw', vx, vy + vh],
      ['w', vx, vy + vh / 2]
    ]
    for (const [name, px, py] of pts) {
      if (Math.abs(x - px) <= 9 && Math.abs(y - py) <= 9) return name
    }
    return null
  }

  const inSel = (x: number, y: number): boolean => {
    const s = sel
    if (!s) return false
    const [vx, vy] = toView(s.x, s.y)
    const [vw, vh] = toView(s.w, s.h)
    return x >= vx && x <= vx + vw && y >= vy && y <= vy + vh
  }

  const onDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    const x = e.clientX
    const y = e.clientY
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)

    if (textBox) {
      setTextBox(null)
      return
    }

    const [nx, ny] = toNat(x, y)
    // 有选区 + 选了工具 + 点在选区内 → 开始画
    if (sel && tool !== 'none' && inSel(x, y)) {
      if (tool === 'text') {
        setTextBox({ x: nx, y: ny, v: '' })
        return
      }
      drag.current = { kind: 'draw', sx: nx, sy: ny, pts: [[nx, ny]] }
      return
    }
    // 手柄
    const h = hitHandle(x, y)
    if (h) {
      drag.current = { kind: 'resize', handle: h, sx: nx, sy: ny, rect: { ...sel! } }
      return
    }
    // 拖动已有选区
    if (sel && inSel(x, y)) {
      drag.current = { kind: 'move', sx: nx, sy: ny, rect: { ...sel } }
      return
    }
    drag.current = { kind: 'new', sx: nx, sy: ny }
    setSel({ x: nx, y: ny, w: 0, h: 0 })
  }

  const onMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    setCursor({ x: e.clientX, y: e.clientY, inside: true })
    const d = drag.current
    if (!d) return
    const [nx, ny] = toNat(e.clientX, e.clientY)
    if (d.kind === 'new') {
      setSel(normRect(d.sx, d.sy, nx, ny))
      return
    }
    if (d.kind === 'move' && d.rect) {
      const dx = nx - d.sx
      const dy = ny - d.sy
      setSel({ ...d.rect, x: d.rect.x + dx, y: d.rect.y + dy })
      return
    }
    if (d.kind === 'resize' && d.rect) {
      const r = d.rect
      let { x, y, w, h } = r
      const right = r.x + r.w
      const bottom = r.y + r.h
      if (d.handle!.includes('w')) {
        x = Math.min(nx, right - MIN)
        w = right - x
      }
      if (d.handle!.includes('e')) w = Math.max(MIN, nx - r.x)
      if (d.handle!.includes('n')) {
        y = Math.min(ny, bottom - MIN)
        h = bottom - y
      }
      if (d.handle!.includes('s')) h = Math.max(MIN, ny - r.y)
      setSel({ x, y, w, h })
      return
    }
    if (d.kind === 'draw') {
      d.pts!.push([nx, ny])
      const live = buildLive(d, nx, ny)
      if (live) setPreview(live)
    }
  }

  const buildLive = (d: NonNullable<typeof drag.current>, nx: number, ny: number): Shape | null => {
    const c = color
    if (d.kind !== 'draw') return null
    if (tool === 'rect') return { t: 'rect', x1: d.sx, y1: d.sy, x2: nx, y2: ny, c, w: 3 }
    if (tool === 'arrow') return { t: 'arrow', x1: d.sx, y1: d.sy, x2: nx, y2: ny, c, w: 3 }
    if (tool === 'pen') return { t: 'pen', pts: d.pts!, c, w: 3 }
    if (tool === 'hl') return { t: 'hl', pts: d.pts!, c, w: 14 }
    if (tool === 'mosaic') return { t: 'mosaic', x1: d.sx, y1: d.sy, x2: nx, y2: ny, b: 12 }
    return null
  }

  const onUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = drag.current
    drag.current = null
    try {
      ;(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
    if (!d) return
    if (d.kind === 'draw') {
      const [nx, ny] = toNat(e.clientX, e.clientY)
      const live = buildLive(d, nx, ny)
      setPreview(null)
      if (live) commit(live)
      return
    }
    if (d.kind === 'new') {
      const s = sel
      if (s && s.w < 3 && s.h < 3) setSel(null)
    }
  }

  const cursorStyle = tool !== 'none' && sel && inSel(cursor.x, cursor.y) ? 'crosshair' : undefined
  const [cxN, cyN] = toNat(cursor.x, cursor.y)
  const [selVx, selVy] = sel ? toView(sel.x, sel.y) : [0, 0]
  const [selVw, selVh] = sel ? toView(sel.w, sel.h) : [0, 0]
  const barTop = sel ? Math.max(8, selVy - 46) : 0
  const barLeft = sel ? Math.min(Math.max(8, selVx + selVw / 2 - 190), window.innerWidth - 420) : 0
  // 放大镜：只要鼠标在窗口里就显示（工具栏上方不显示，免得挡按钮）
  const magOn =
    !!img && cursor.inside && cursor.y > 4 && !(sel && cursor.y >= barTop - 8 && cursor.y <= barTop + 44)

  return (
    <div
      className="shot-root"
      ref={rootRef}
      style={{ cursor: cursorStyle }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onContextMenu={(e) => {
        e.preventDefault()
        if (sel) setSel(null)
        else void window.yuki.shot.cancel()
      }}
      onDoubleClick={() => {
        setSel({ x: 0, y: 0, w: nat.w, h: nat.h })
      }}
    >
      {img ? <img className="shot-bg" src={img} alt="" draggable={false} /> : null}
      {/* 没有选区时整体压暗；有选区时由 .shot-hole 的巨大外阴影压暗，中间保持原样 */}
      {!sel ? <div className="shot-dim" /> : null}

      <canvas ref={baseRef} style={{ display: 'none' }} />
      <canvas
        ref={annRef}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none'
        }}
      />

      {sel ? (
        <>
          <div className="shot-hole" style={{ left: selVx, top: selVy, width: selVw, height: selVh }} />
          {['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((h) => {
            const px = h.includes('w') ? selVx : h.includes('e') ? selVx + selVw : selVx + selVw / 2
            const py = h.includes('n') ? selVy : h.includes('s') ? selVy + selVh : selVy + selVh / 2
            return (
              <div
                key={h}
                className={'shot-handle ' + h}
                style={{ left: px - 6, top: py - 6 }}
                onPointerDown={(ev) => {
                  ev.stopPropagation()
                  const [nx, ny] = toNat(ev.clientX, ev.clientY)
                  drag.current = { kind: 'resize', handle: h, sx: nx, sy: ny, rect: { ...sel } }
                  ;(ev.currentTarget.parentElement as HTMLElement)?.setPointerCapture?.(ev.pointerId)
                }}
              />
            )
          })}
          <div className="shot-size" style={{ left: selVx, top: Math.max(2, selVy - 26) }}>
            {Math.round(sel.w)} × {Math.round(sel.h)}
          </div>
          {/* 工具条 / 色块必须吃掉 pointerdown：否则会冒泡到画布的 onDown，
              把选区重置成 0 尺寸，按钮还没等到 click 就被卸载了（表现就是「点了没反应」） */}
          <div
            className="shot-bar"
            style={{ left: barLeft, top: barTop }}
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
          >
            {(['rect', 'arrow', 'pen', 'hl', 'text', 'mosaic'] as Tool[]).map((t) => (
              <button
                key={t}
                className={'sb-btn' + (tool === t ? ' on' : '')}
                title={
                  t === 'rect'
                    ? '矩形'
                    : t === 'arrow'
                      ? '箭头'
                      : t === 'pen'
                        ? '画笔'
                        : t === 'hl'
                          ? '荧光笔'
                          : t === 'text'
                            ? '文字'
                            : '马赛克'
                }
                onClick={() => setTool(tool === t ? 'none' : t)}
              >
                <Icon
                  name={t === 'rect' ? 'maximize' : t === 'arrow' ? 'send' : t === 'pen' ? 'edit' : t === 'hl' ? 'wave' : t === 'text' ? 'book' : 'grid'}
                  size={14}
                />
              </button>
            ))}
            <button
              className="sb-btn"
              title="贴图：把选区钉在桌面上（可拖动、右键复制、双击关闭）"
              onClick={() => void doSticker()}
            >
              <Icon name="pin" size={14} />
            </button>
            <span className="sb-sep" />
            {COLORS.map((c) => (
              <button
                key={c}
                className="sb-color"
                style={{ background: c }}
                title="颜色"
                onClick={() => setColor(c)}
              />
            ))}
            <span className="sb-sep" />
            <button className="sb-btn" title="撤销 Ctrl+Z" onClick={() => setShapes((l) => { if (!l.length) return l; setRedo((r) => [...r, l[l.length - 1]]); return l.slice(0, -1) })}>
              <Icon name="chevronLeft" size={14} />
            </button>
            <button className="sb-btn" title="重做 Ctrl+Y" onClick={() => setRedo((r) => { if (!r.length) return r; setShapes((l) => [...l, r[r.length - 1]]); return r.slice(0, -1) })}>
              <Icon name="chevronRight" size={14} />
            </button>
            <span className="sb-sep" />
            <button className="sb-btn primary" title="完成并复制（回车）" onClick={() => void doFinish()}>
              <Icon name="check" size={15} />
            </button>
            <button className="sb-btn danger" title="取消（Esc）" onClick={() => void window.yuki.shot.cancel()}>
              <Icon name="close" size={14} />
            </button>
          </div>
        </>
      ) : (
        <div className="shot-hint">拖动框选 · 双击全屏 · Esc / 右键取消</div>
      )}

      {textBox ? (
        <input
          autoFocus
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            left: toView(textBox.x, textBox.y)[0],
            top: toView(textBox.x, textBox.y)[1],
            zIndex: 8,
            padding: '2px 6px',
            border: '2px solid #2b2438',
            borderRadius: 6,
            background: '#fffdf8',
            color: '#2b2438',
            fontWeight: 700
          }}
          value={textBox.v}
          placeholder="输入文字后回车"
          onChange={(e) => setTextBox({ ...textBox, v: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && textBox.v.trim()) {
              commit({ t: 'text', x: textBox.x, y: textBox.y, text: textBox.v, c: color, s: 20 })
              setTextBox(null)
            }
            if (e.key === 'Escape') setTextBox(null)
          }}
        />
      ) : null}

      {magOn && cursor.inside ? (
        <div
          className="shot-mag"
          style={{
            left: Math.min(window.innerWidth - 124, cursor.x + 20),
            top: Math.min(window.innerHeight - 124, cursor.y + 20),
            backgroundImage: img ? 'url(' + img + ')' : undefined,
            backgroundSize: (nat.w * 5) + 'px ' + (nat.h * 5) + 'px',
            backgroundPosition: (-cxN * 5 + 58) + 'px ' + (-cyN * 5 + 58) + 'px'
          }}
        >
          <div className="mag-info">
            {Math.round(cxN)},{Math.round(cyN)}
          </div>
        </div>
      ) : null}
    </div>
  )
}

document.documentElement.classList.add('shot-doc')
createRoot(document.getElementById('shot-root')!).render(<ShotApp />)
import React, { useEffect, useRef } from 'react'

/**
 * 电子脑主题的立绘区核心视觉：粒子线框颅骨 + 三道交错全息光环 + 扫描线。
 *
 * 为什么用 Canvas 而不是 SVG/DOM：这里有上万次逐帧点位投影与深度着色，
 * 只有 Canvas 2D 能在 60fps 下扛住；而且不需要任何外部模型/素材，点云是程序生成的。
 * 关掉「界面动效」时（data-motion=off）只渲染一帧静帧，不再跑动画。
 */
export default function HoloSkull(): JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const cv = ref.current
    if (!cv) return
    const ctx = cv.getContext('2d')
    if (!ctx) return

    // ---- 程序生成颅骨点云：颅腔椭球 + 下颌收窄 + 挖掉两个眼窝 + 鼻腔 ----
    const pts: number[][] = []
    for (let i = 0; i < 5200; i++) {
      const u = Math.random() * Math.PI * 2
      const v = Math.acos(2 * Math.random() - 1)
      let x = Math.sin(v) * Math.cos(u)
      let y = Math.cos(v) * 1.12
      let z = Math.sin(v) * Math.sin(u) * 1.02
      if (y < -0.62) continue
      const d1 = Math.hypot(x + 0.33, y - 0.14, z + 0.66)
      const d2 = Math.hypot(x - 0.33, y - 0.14, z + 0.66)
      if (d1 < 0.3 || d2 < 0.3) continue
      if (y > -0.3 && y < 0.02 && Math.abs(x) < 0.1 && z < -0.6) continue
      if (y < -0.34) {
        const k = Math.max(0.28, 1 - (-0.34 - y) * 1.05)
        x *= k
        z *= k * 0.92
      }
      pts.push([x, y, z])
    }
    // 颅腔内部神经走线：随视线缓慢游移的游离微粒
    const motes: number[][] = []
    for (let i = 0; i < 260; i++) {
      const a = Math.random() * Math.PI * 2
      const b = Math.random() * Math.PI
      const r = 0.55 + Math.random() * 0.5
      motes.push([Math.sin(b) * Math.cos(a) * r, Math.cos(b) * r, Math.sin(b) * Math.sin(a) * r])
    }

    const DPR = Math.min(2, window.devicePixelRatio || 1)
    const fit = (): void => {
      const w = cv.clientWidth || 320
      const h = cv.clientHeight || 380
      cv.width = Math.round(w * DPR)
      cv.height = Math.round(h * DPR)
    }
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    const motionOn = (): boolean => !reduced.matches && document.documentElement.getAttribute('data-motion') !== 'off'

    let raf = 0
    const t0 = performance.now()

    const draw = (now: number): void => {
      if (document.hidden) return
      const w = cv.width
      const h = cv.height
      const t = (now - t0) / 1000
      const cx = w / 2
      const cy = h * 0.5
      const S = Math.min(w, h) * 0.34
      ctx.clearRect(0, 0, w, h)

      // 背景辉光
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.6)
      g.addColorStop(0, 'rgba(79,227,245,0.10)')
      g.addColorStop(0.5, 'rgba(154,107,255,0.06)')
      g.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = g
      ctx.fillRect(0, 0, w, h)

      const ry = t * 0.42
      const rx = Math.sin(t * 0.28) * 0.22
      const cosY = Math.cos(ry)
      const sinY = Math.sin(ry)
      const cosX = Math.cos(rx)
      const sinX = Math.sin(rx)
      // 复用投影结果，避免每帧为数千个点分别分配数组。
      const projected = [0, 0, 0]
      const project = (p: number[]): number[] => {
        const x = p[0] * cosY + p[2] * sinY
        let z = -p[0] * sinY + p[2] * cosY
        const y = p[1] * cosX - z * sinX
        z = p[1] * sinX + z * cosX
        const persp = 1 / (1.9 - z * 0.42)
        projected[0] = cx + x * S * persp * 1.6
        projected[1] = cy - y * S * persp * 1.6
        projected[2] = z
        return projected
      }

      // 三道交错光环
      const rings: [number, number, number][] = [
        [0.2, 0.9, 1.25],
        [1.1, 0.3, 1.05],
        [0.6, 1.3, 0.95]
      ]
      for (let r = 0; r < rings.length; r++) {
        const [ax, ay, rr] = rings[r]
        ctx.beginPath()
        for (let i = 0; i <= 72; i++) {
          const a = (i / 72) * Math.PI * 2
          const p = project([Math.cos(a) * rr, Math.sin(a) * rr * 0.3, Math.sin(a) * rr * 0.5 + Math.cos(a) * 0.2])
          const px = p[0] + Math.cos(ay * 3 + t * 0.5 + r) * 0
          const py = p[1] + Math.sin(ax * 3 + t * 0.4 + r) * 0
          if (i === 0) ctx.moveTo(px, py)
          else ctx.lineTo(px, py)
        }
        ctx.strokeStyle = r === 0 ? 'rgba(79,227,245,0.5)' : r === 1 ? 'rgba(154,107,255,0.42)' : 'rgba(79,227,245,0.28)'
        ctx.lineWidth = 1.1 * DPR
        ctx.stroke()
      }

      // 点云（按深度着色：远紫近青）
      for (let i = 0; i < pts.length; i++) {
        const p = project(pts[i])
        const depth = (p[2] + 1.2) / 2.4
        const a = 0.14 + depth * 0.72
        const size = (0.6 + depth * 1.5) * DPR
        ctx.globalAlpha = a
        ctx.fillStyle = depth > 0.62 ? '#4fe3f5' : '#9a6bff'
        ctx.fillRect(p[0], p[1], size, size)
      }
      // 游离神经微粒
      ctx.fillStyle = '#ffe84d'
      for (let i = 0; i < motes.length; i++) {
        const m = motes[i]
        const wob = [m[0] + Math.sin(t * 0.6 + i) * 0.06, m[1] + Math.cos(t * 0.5 + i) * 0.06, m[2]]
        const p = project(wob)
        const depth = (p[2] + 1.2) / 2.4
        ctx.globalAlpha = 0.1 + depth * 0.45
        ctx.fillRect(p[0], p[1], 1.2 * DPR, 1.2 * DPR)
      }

      ctx.globalAlpha = 1
      // 扫描线（自上而下）
      const scanY = ((t * 0.22) % 1) * h
      const sg = ctx.createLinearGradient(0, scanY - 26 * DPR, 0, scanY + 26 * DPR)
      sg.addColorStop(0, 'rgba(79,227,245,0)')
      sg.addColorStop(0.5, 'rgba(79,227,245,0.35)')
      sg.addColorStop(1, 'rgba(79,227,245,0)')
      ctx.fillStyle = sg
      ctx.fillRect(0, scanY - 26 * DPR, w, 52 * DPR)

      // 十字瞄准锚点
      ctx.strokeStyle = 'rgba(79,227,245,0.5)'
      ctx.lineWidth = 1 * DPR
      const R = Math.min(w, h) * 0.42
      for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
        const x = cx + dx * R
        const y = cy + dy * R
        ctx.beginPath()
        ctx.moveTo(x - dx * 12 * DPR, y)
        ctx.lineTo(x, y)
        ctx.lineTo(x, y - dy * 12 * DPR)
        ctx.stroke()
      }

      if (motionOn()) raf = requestAnimationFrame(draw)
    }
    const refresh = (): void => {
      cancelAnimationFrame(raf)
      if (!document.hidden) raf = requestAnimationFrame(draw)
    }
    const ro = new ResizeObserver(() => { fit(); refresh() })
    ro.observe(cv)
    const motion = new MutationObserver(refresh)
    motion.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] })
    document.addEventListener('visibilitychange', refresh)
    reduced.addEventListener('change', refresh)
    fit()
    refresh()
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      motion.disconnect()
      document.removeEventListener('visibilitychange', refresh)
      reduced.removeEventListener('change', refresh)
    }
  }, [])

  return <canvas ref={ref} className="holo-skull" />
}

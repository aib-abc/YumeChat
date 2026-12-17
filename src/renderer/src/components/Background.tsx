import React, { useEffect, useRef } from 'react'
import { useApp } from '../store/app'

interface Mote {
  x: number
  y: number
  r: number
  vy: number
  vx: number
  a: number
  spin: number
  rot: number
  ph: number
}

/**
 * 背景：方眼纸格 + 漫画网点 + 斜线速度线 + 纸纤维 + 缓慢上浮的光尘。
 * 全部是「图案」，不是大块颜色渐变。
 */
export default function Background(): JSX.Element {
  const ui = useApp((s) => s.settings.ui)
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    if (!ui.particles || ui.motion === false) return
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    const cvs = ref.current
    if (!cvs) return
    const ctx = cvs.getContext('2d')!
    let raf = 0
    let w = 0
    let h = 0
    const motes: Mote[] = []

    const resize = (): void => {
      // 兜底：万一布局尺寸异常（比如父级塌陷），也不要生成一张天文数字的位图
      const nw = Math.max(1, Math.min(4096, Math.round(cvs.clientWidth)))
      const nh = Math.max(1, Math.min(4096, Math.round(cvs.clientHeight)))
      if (nw === w && nh === h) return
      w = nw
      h = nh
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const bw = Math.max(1, Math.round(w * dpr))
      const bh = Math.max(1, Math.round(h * dpr))
      if (cvs.width !== bw) cvs.width = bw
      if (cvs.height !== bh) cvs.height = bh
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    let roRaf = 0
    const ro = new ResizeObserver(() => {
      if (roRaf) return
      roRaf = requestAnimationFrame(() => {
        roRaf = 0
        resize()
      })
    })
    ro.observe(cvs)

    const accent = getComputedStyle(document.documentElement).getPropertyValue('--a1').trim() || '#ff7fa8'
    const accent2 = getComputedStyle(document.documentElement).getPropertyValue('--a3').trim() || '#ffcf5c'

    // 只保留细小的浮尘光点：樱花飘落已经按需求去掉
    for (let i = 0; i < 34; i++) {
      motes.push({
        x: Math.random() * 1800,
        y: Math.random() * 1000,
        r: 0.8 + Math.random() * 1.7,
        vy: -(0.05 + Math.random() * 0.26),
        vx: -0.22 + Math.random() * 0.44,
        a: 0.12 + Math.random() * 0.34,
        spin: -0.02 + Math.random() * 0.04,
        rot: Math.random() * Math.PI * 2,
        ph: Math.random() * Math.PI * 2
      })
    }

    /*
     * 交互件（待实施清单 B.5：「鱼群跟随 / HUD 响应」）
     *
     * 刻意不做成新的 DOM 图层或新的 canvas：复用这一个 canvas 与同一个 rAF 循环。
     * 主题卡顿的教训就在这里——每多一层持续重绘的合成层，切主题和日常操作都要多付一份代价。
     */
    const interactive = ui.theme === 'aqua' ? 'fish' : ui.theme === 'cyber' ? 'hud' : ''
    const ptr = { x: 0, y: 0, on: false }
    const onMove = (e: PointerEvent): void => {
      const r = cvs.getBoundingClientRect()
      ptr.x = e.clientX - r.left
      ptr.y = e.clientY - r.top
      ptr.on = true
    }
    if (interactive) window.addEventListener('pointermove', onMove, { passive: true })
    /* 露营风：飘落的树叶（绿/黄/褐），在同一个 canvas 里画，不加图层 */
    const leaves = Array.from({ length: 12 }, () => ({
      x: Math.random() * 1600,
      y: Math.random() * 1000,
      vy: 0.35 + Math.random() * 0.55,
      sway: 0.5 + Math.random() * 0.9,
      ph: Math.random() * Math.PI * 2,
      rot: Math.random() * Math.PI,
      spin: -0.012 + Math.random() * 0.024,
      hue: Math.random()
    }))
    const fish = Array.from({ length: 7 }, () => ({
      x: Math.random() * 1400,
      y: Math.random() * 900,
      vx: -0.6 - Math.random() * 0.8,
      vy: 0,
      wig: Math.random() * Math.PI * 2
    }))
    const hud = { x: 0, y: 0, ready: false }

    let t = 0

    const draw = (): void => {
      if (document.hidden || reduced.matches) return
      raf = requestAnimationFrame(draw)
      t += 0.016
      ctx.clearRect(0, 0, w, h)
      for (const m of motes) {
        m.y += m.vy
        m.x += m.vx + Math.sin(t * 0.5 + m.ph) * 0.5
        m.rot += m.spin
        if (m.y > h + 24) {
          m.y = -24
          m.x = Math.random() * w
        }
        if (m.y < -30) {
          m.y = h + 20
          m.x = Math.random() * w
        }
        if (m.x < -30) m.x = w + 20
        if (m.x > w + 30) m.x = -20
        const tw = 0.6 + 0.4 * Math.sin(t * 1.4 + m.ph)
        ctx.save()
        ctx.translate(m.x, m.y)
        ctx.rotate(m.rot)
        ctx.globalAlpha = m.a * tw
        ctx.fillStyle = accent2
        ctx.beginPath()
        ctx.arc(0, 0, m.r, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
      /* 露营风：落叶 */
      if (ui.theme === 'yuru') {
        for (const lf of leaves) {
          lf.y += lf.vy
          lf.x += Math.sin(t * 0.9 + lf.ph) * lf.sway
          lf.rot += lf.spin
          if (lf.y > h + 26) {
            lf.y = -26
            lf.x = Math.random() * w
          }
          if (lf.x < -30) lf.x = w + 20
          if (lf.x > w + 30) lf.x = -20
          ctx.save()
          ctx.translate(lf.x, lf.y)
          ctx.rotate(lf.rot)
          ctx.globalAlpha = 0.42
          ctx.fillStyle = lf.hue < 0.45 ? '#8fbf6a' : lf.hue < 0.78 ? '#d8a93c' : '#b9773c'
          ctx.beginPath()
          ctx.ellipse(0, 0, 7.5, 4, 0, 0, Math.PI * 2)
          ctx.fill()
          ctx.globalAlpha = 0.3
          ctx.strokeStyle = '#6b4f36'
          ctx.lineWidth = 1
          ctx.beginPath()
          ctx.moveTo(-7, 0)
          ctx.lineTo(7, 0)
          ctx.stroke()
          ctx.restore()
        }
      }
      /* 水族馆：鱼群跟随指针（远处被吸引、贴近反而躲开，像真的鱼） */
      if (interactive === 'fish') {
        for (const f of fish) {
          if (ptr.on) {
            const dx = ptr.x - f.x
            const dy = ptr.y - f.y
            const d = Math.max(1, Math.hypot(dx, dy))
            const pull = d > 170 ? 0.06 : d < 95 ? -0.05 : 0.015
            f.vx += (dx / d) * pull
            f.vy += (dy / d) * pull
          }
          f.wig += 0.08
          f.vx += Math.cos(f.wig) * 0.02
          f.vy += Math.sin(f.wig * 1.3) * 0.02
          const sp = Math.hypot(f.vx, f.vy)
          const max = 2.4
          if (sp > max) {
            f.vx = (f.vx / sp) * max
            f.vy = (f.vy / sp) * max
          }
          f.x += f.vx
          f.y += f.vy
          if (f.x < -40) f.x = w + 30
          if (f.x > w + 40) f.x = -30
          if (f.y < -40) f.y = h + 30
          if (f.y > h + 40) f.y = -30
          const near = ptr.on ? Math.max(0, 1 - Math.hypot(ptr.x - f.x, ptr.y - f.y) / 280) : 0
          ctx.save()
          ctx.translate(f.x, f.y)
          ctx.rotate(Math.atan2(f.vy, f.vx))
          ctx.globalAlpha = 0.26 + near * 0.3
          ctx.fillStyle = '#bfeaf6'
          ctx.beginPath()
          ctx.ellipse(0, 0, 13, 5.4, 0, 0, Math.PI * 2)
          ctx.fill()
          ctx.beginPath()
          ctx.moveTo(-11, 0)
          ctx.lineTo(-20, -5)
          ctx.lineTo(-20, 5)
          ctx.closePath()
          ctx.fill()
          ctx.restore()
        }
      } else if (interactive === 'hud') {
        /* 电子脑：准星跟着指针缓动，角标带一点呼吸 */
        if (!hud.ready) {
          hud.x = w / 2
          hud.y = h / 2
          hud.ready = true
        }
        if (ptr.on) {
          hud.x += (ptr.x - hud.x) * 0.08
          hud.y += (ptr.y - hud.y) * 0.08
        }
        const R = 26
        ctx.save()
        ctx.globalAlpha = 0.42
        ctx.strokeStyle = accent
        ctx.lineWidth = 1.5
        for (const sx of [-1, 1]) {
          for (const sy of [-1, 1]) {
            ctx.beginPath()
            ctx.moveTo(hud.x + sx * R, hud.y + sy * R - sy * 9)
            ctx.lineTo(hud.x + sx * R, hud.y + sy * R)
            ctx.lineTo(hud.x + sx * R - sx * 9, hud.y + sy * R)
            ctx.stroke()
          }
        }
        ctx.globalAlpha = 0.24
        ctx.beginPath()
        ctx.arc(hud.x, hud.y, R + 8 + Math.sin(t * 2) * 2, 0, Math.PI * 2)
        ctx.stroke()
        ctx.restore()
      }

      ctx.globalAlpha = 1
    }
    const resume = (): void => {
      cancelAnimationFrame(raf)
      if (reduced.matches) ctx.clearRect(0, 0, w, h)
      else draw()
    }
    document.addEventListener('visibilitychange', resume)
    reduced.addEventListener('change', resume)
    resume()
    return () => {
      cancelAnimationFrame(raf)
      if (roRaf) cancelAnimationFrame(roRaf)
      ro.disconnect()
      document.removeEventListener('visibilitychange', resume)
      reduced.removeEventListener('change', resume)
      if (interactive) window.removeEventListener('pointermove', onMove)
    }
  }, [ui.particles, ui.theme, ui.motion])

  return (
    <div className="bg-root">
      {ui.wallpaper ? (
        <div
          className="wallpaper"
          style={{ backgroundImage: 'url(' + ui.wallpaper + ')', opacity: 1 - ui.wallpaperDim }}
        />
      ) : null}
      {ui.aurora ? (
        <>
          <div className="shaft s1" />
          <div className="shaft s2" />
          <div className="shaft s3" />
        </>
      ) : null}
      {ui.halftone ? <div className="halftone" /> : null}
      {ui.gridLines ? <div className="grid" /> : null}
      {ui.particles && ui.motion !== false ? <canvas className="dust" ref={ref} /> : null}
      {ui.scanlines ? <div className="scanlines" /> : null}
      <div className="vignette" />
    </div>
  )
}

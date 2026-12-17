import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Live2DSettings } from '../../../shared/types'
import type { Live2DStage } from '../live2d/stage'
import { live2dBus } from '../store/bus'

interface Props {
  stage: React.RefObject<Live2DStage>
  position: Live2DSettings['bubblePosition']
}

/** 舞台和独立窗口共用的短时字幕。无台词时不监听窗口尺寸或指针事件。 */
export default function Live2DBubble({ stage, position = 'top' }: Props): JSX.Element | null {
  const box = useRef<HTMLDivElement>(null)
  const [line, setLine] = useState<{ text: string; name?: string }>()

  useEffect(() => {
    let timer = 0
    const off = live2dBus.on(cmd => {
      if (cmd.type === 'speakStart' || cmd.type === 'reset') {
        window.clearTimeout(timer)
        setLine(undefined)
      }
      if (cmd.type !== 'say' || !cmd.text) return
      window.clearTimeout(timer)
      setLine({ text: cmd.text, name: cmd.name })
      timer = window.setTimeout(() => setLine(undefined), Math.min(14000, 3600 + 115 * cmd.text.length))
    })
    return () => { off(); window.clearTimeout(timer) }
  }, [])

  useLayoutEffect(() => {
    const el = box.current
    const host = el?.parentElement
    if (!el || !host || !line) return
    const place = (): void => {
      const w = host.clientWidth
      const h = host.clientHeight
      const rect = stage.current?.modelRect() || { x: 0, y: 0, w, h }
      const bw = el.offsetWidth
      const bh = el.offsetHeight
      let x = rect.x + (rect.w - bw) / 2
      let y = rect.y + rect.h * 0.32 - bh / 2
      if (position === 'top') y = rect.y - bh - 12
      if (position === 'bottom') y = rect.y + rect.h + 12
      if (position === 'left') x = rect.x - bw - 12
      if (position === 'right') x = rect.x + rect.w + 12
      el.style.left = Math.round(Math.max(12, Math.min(x, w - bw - 12))) + 'px'
      el.style.top = Math.round(Math.max(12, Math.min(y, h - bh - 12))) + 'px'
    }
    let frame = 0
    const schedule = (): void => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; place() })
    }
    const drag = (event: PointerEvent): void => { if (event.buttons) schedule() }
    const observer = new ResizeObserver(schedule)
    observer.observe(host)
    observer.observe(el)
    host.addEventListener('wheel', schedule, { passive: true })
    window.addEventListener('pointermove', drag, { passive: true })
    window.addEventListener('pointerup', schedule)
    place()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      host.removeEventListener('wheel', schedule)
      window.removeEventListener('pointermove', drag)
      window.removeEventListener('pointerup', schedule)
    }
  }, [line, position, stage])

  if (!line) return null
  return (
    <div className="l2d-caption" data-position={position} ref={box} role="status">
      {line.name && <b>{line.name}</b>}
      <span>{line.text}</span>
    </div>
  )
}

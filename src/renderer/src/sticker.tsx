import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/index.scss'

/**
 * 贴图窗。
 *
 * 不用 `-webkit-app-region: drag`：那个会把整个客户区变成窗口标题栏，
 * 鼠标事件（尤其是滚轮）就传不到页面里，滚轮缩放会失效。
 * 这里改成自己算位移、由主进程 setPosition，这样拖动和滚轮都正常。
 */
function StickerApp(): JSX.Element {
  const [img, setImg] = useState('')
  const [hint, setHint] = useState('')
  const drag = useRef<{ sx: number; sy: number; wx: number; wy: number } | null>(null)
  const focusTimer = useRef(0)

  useEffect(() => {
    const off = window.yuki.shot.onSticker((p: { dataUrl: string; hint?: string }) => {
      setImg(p.dataUrl)
      if (p.hint) setHint(p.hint)
    })
    return off
  }, [])

  return (
    <div
      className="sticker-root"
      onContextMenu={(e) => {
        e.preventDefault()
        void window.yuki.shot.copySticker(img)
        void window.yuki.shot.closeSticker()
      }}
      onDoubleClick={() => void window.yuki.shot.closeSticker()}
      onWheel={(e) => {
        e.preventDefault()
        void window.yuki.shot.stickerZoom(e.deltaY)
      }}
      onPointerEnter={() => {
        // Windows 的滚轮只发给活动窗口：悬停一小会儿就把它激活，
        // 这样用户不用先点一下就能直接滚轮缩放
        if (focusTimer.current) window.clearTimeout(focusTimer.current)
        focusTimer.current = window.setTimeout(() => window.yuki.shot.stickerFocus(), 180)
      }}
      onPointerLeave={() => {
        if (focusTimer.current) window.clearTimeout(focusTimer.current)
        focusTimer.current = 0
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        drag.current = { sx: e.screenX, sy: e.screenY, wx: window.screenX, wy: window.screenY }
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d) return
        window.yuki.shot.stickerMove(d.wx + (e.screenX - d.sx), d.wy + (e.screenY - d.sy))
      }}
      onPointerUp={(e) => {
        if (!drag.current) return
        drag.current = null
        try {
          ;(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId)
        } catch {
          /* ignore */
        }
      }}
      title={'拖动移动 · 滚轮缩放 · 右键复制并关闭 · 双击关闭' + (hint ? ' · ' + hint : '')}
    >
      {img ? <img src={img} alt="" draggable={false} /> : null}
      <button
        className="sticker-x"
        title="销毁贴图"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          void window.yuki.shot.closeSticker()
        }}
      >
        ×
      </button>
    </div>
  )
}

document.documentElement.classList.add('sticker-doc')
createRoot(document.getElementById('sticker-root')!).render(<StickerApp />)

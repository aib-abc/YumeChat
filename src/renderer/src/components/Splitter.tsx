import React, { useCallback, useRef } from 'react'
import { useApp } from '../store/app'

const MIN = 260
const MAX = 760
/** 中间聊天列至少留这么多，避免把对话挤没 */
const CHAT_MIN = 320

/**
 * 舞台栏的拖拽分隔条：左右拖动即可改变角色舞台在主窗口里的宽度。
 * 拖动过程只改本地 DOM 宽度（不写设置），松手才落盘，避免每一帧都写一次配置。
 */
function Splitter(): JSX.Element {
  const width = useApp((s) => s.settings.ui.stageWidth || 420)
  const patch = useApp((s) => s.patchSettings)
  const colRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{ startX: number; startW: number; max: number } | null>(null)

  const maxFor = (col: HTMLElement): number => {
    const hostW = col.parentElement?.getBoundingClientRect().width || window.innerWidth
    const host = col.parentElement
    const chat = host?.querySelector('.center-col')
    const available = chat ? chat.clientWidth + col.clientWidth : hostW
    return Math.max(MIN, Math.min(MAX, Math.round(available - CHAT_MIN)))
  }

  const onDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const col = e.currentTarget.nextElementSibling as HTMLDivElement | null
      if (!col) return
      colRef.current = col
      dragRef.current = {
        startX: e.clientX,
        startW: col.getBoundingClientRect().width,
        max: maxFor(col)
      }
      e.currentTarget.setPointerCapture(e.pointerId)
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
    },
    []
  )

  const onMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    const col = colRef.current
    if (!d || !col) return
    const next = Math.round(Math.min(d.max, Math.max(MIN, d.startW - (e.clientX - d.startX))))
    col.style.width = next + 'px'
    col.style.flexBasis = next + 'px'
  }, [])

  const onUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const d = dragRef.current
      if (!d) return
      dragRef.current = null
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      try {
        e.currentTarget.releasePointerCapture(e.pointerId)
      } catch {
        /* ignore */
      }
      const col = colRef.current
      if (!col) return
      const w = Math.round(Math.min(d.max, Math.max(MIN, col.getBoundingClientRect().width)))
      const st = useApp.getState()
      const ui = { ...st.settings.ui, stageWidth: w }
      // 先把新宽度写进本地 state，并把内联样式钉成最终值。
      // 这里**不能**把内联样式清空：如果 w 和已保存的 stageWidth 相同（往左拖到底
      // 被 MAX 截住就是这种情况），React 的 style diff 认为没有变化、不会重新写入，
      // DOM 就永远停在「没有内联样式」的状态，掉回 CSS 里的默认 420px
      // —— 表现就是往左拖过头之后自己弹回原来的大小。
      useApp.setState({ settings: { ...st.settings, ui } })
      col.style.width = w + 'px'
      col.style.flexBasis = w + 'px'
      void patch({ ui })
    },
    [patch]
  )

  const reset = (): void => {
    void patch({ ui: { ...useApp.getState().settings.ui, stageWidth: 420 } })
  }

  return (
    <div
      className="col-splitter"
      title={'左右拖动调整角色舞台宽度（当前 ' + Math.round(width) + 'px，双击复位）'}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onDoubleClick={reset}
    >
      <i />
    </div>
  )
}

/**
 * 这些视图自身通过 zustand 订阅所需状态、不接 props。
 * App 会因为任何设置变化而重渲染，memo 之后它们不再被带着整棵树重渲染——
 * 切主题 / 改设置时的卡顿主要来自这里。
 */
export default React.memo(Splitter)

import React, { useEffect, useMemo, useRef, useState } from 'react'
import Icon from './Icon'
import Composer from './Composer'
import { useApp } from '../store/app'
import { audioBus } from '../lib/audioBus'

/**
 * 沉浸模式浮层：聊天区收起来之后，舞台铺满整个窗口。
 *   - 底部浮一个输入框（复用 Composer）
 *   - AI 的回复以气泡形式飘在舞台上，样式/位置/停留时间/透明度/逐句或整段都可配置
 *   - 气泡层 pointer-events: none，不会挡住模型的点击与拖动
 */

interface Bubble {
  id: string
  text: string
}

/** 把一段文本按句末标点切成句子（保留标点） */
function splitSentences(text: string): string[] {
  const out: string[] = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (/[。！？!?…\n]/.test(text[i])) {
      const seg = text.slice(start, i + 1).trim()
      if (seg) out.push(seg)
      start = i + 1
    }
  }
  const tail = text.slice(start).trim()
  if (tail) out.push(tail)
  return out
}

function ImmersiveLayer(): JSX.Element {
  const ui = useApp((s) => s.settings.ui)
  const patch = useApp((s) => s.patchSettings)
  const session = useApp((s) => s.activeSession())
  const generating = useApp((s) => s.generating)
  const stop = useApp((s) => s.stop)

  const [bubbles, setBubbles] = useState<Bubble[]>([])
  const timers = useRef<Map<string, number>>(new Map())
  /** 已经弹过的句子数（逐句模式用） */
  const emitted = useRef(0)
  const lastId = useRef('')
  const lastLen = useRef(0)
  const settleTimer = useRef(0)

  // 最后一条 AI 消息
  const lastAi = useMemo(() => {
    const msgs = session?.messages ?? []
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'assistant') return msgs[i]
    }
    return null
  }, [session?.messages])

  const push = (text: string): void => {
    const t = text.trim()
    if (!t) return
    const id = 'b' + Date.now() + '-' + Math.random().toString(36).slice(2, 6)
    setBubbles((list) => [...list.slice(-2), { id, text: t }])
    const ms = Math.max(1500, Math.min(60000, ui.stageBubbleDuration || 7000))
    const timer = window.setTimeout(() => {
      setBubbles((list) => list.filter((b) => b.id !== id))
      timers.current.delete(id)
    }, ms)
    timers.current.set(id, timer)
  }

  // 消息切换 / 内容增长时的气泡逻辑
  useEffect(() => {
    if (!ui.stageBubbleEnabled) {
      setBubbles([])
      return
    }
    if (!lastAi) return
    const id = lastAi.id
    const content = lastAi.content || ''
    if (id !== lastId.current) {
      lastId.current = id
      lastLen.current = 0
      emitted.current = 0
      setBubbles([])
      if (ui.stageBubbleMode === 'all' && !lastAi.pending) push(content)
    }
    if (ui.stageBubbleMode === 'sentence') {
      const segs = splitSentences(content)
      // 只有「已经确定说完」的句子才弹；最后一句如果还在流式生成就先留着
      const done = lastAi.pending ? segs.slice(0, -1) : segs
      for (let i = emitted.current; i < done.length; i++) push(done[i])
      emitted.current = Math.max(emitted.current, done.length)
    } else if (!lastAi.pending && content && content.length !== lastLen.current) {
      // 整段模式：等这条消息彻底结束再弹一次完整的
      if (settleTimer.current) window.clearTimeout(settleTimer.current)
      settleTimer.current = window.setTimeout(() => push(content), 180)
    }
    lastLen.current = content.length
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastAi?.id, lastAi?.content, lastAi?.pending, ui.stageBubbleEnabled, ui.stageBubbleMode, ui.stageBubbleDuration])

  useEffect(() => {
    return () => {
      for (const t of timers.current.values()) window.clearTimeout(t)
      timers.current.clear()
      if (settleTimer.current) window.clearTimeout(settleTimer.current)
    }
  }, [])

  const style: React.CSSProperties = { opacity: Math.max(0.3, Math.min(1, ui.stageBubbleOpacity ?? 1)) }
  const mode = ui.immInputMode || 'bottom'

  // 自定义位置：拖拽输入框时把中心点写回设置
  const dragRef = useRef<{ dx: number; dy: number } | null>(null)
  const onDragDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    const host = (e.currentTarget as HTMLElement).closest('.imm-custom') as HTMLElement | null
    if (!host) return
    const r = host.getBoundingClientRect()
    dragRef.current = { dx: e.clientX - (r.x + r.width / 2), dy: e.clientY - (r.y + r.height / 2) }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const onDragMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current
    const host = (e.currentTarget as HTMLElement).closest('.imm-custom') as HTMLElement | null
    const parent = host?.parentElement
    if (!d || !parent) return
    const pr = parent.getBoundingClientRect()
    const x = Math.max(0.06, Math.min(0.94, (e.clientX - d.dx - pr.x) / Math.max(1, pr.width)))
    const y = Math.max(0.06, Math.min(0.94, (e.clientY - d.dy - pr.y) / Math.max(1, pr.height)))
    const next = { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 }
    useApp.setState({ settings: { ...useApp.getState().settings, ui: { ...ui, immInputPos: next } } })
  }
  const onDragUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!dragRef.current) return
    dragRef.current = null
    try {
      ;(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
    void patch({ ui: { ...useApp.getState().settings.ui } })
  }

  const pos = ui.immInputPos || { x: 0.5, y: 0.86 }
  const width = Math.max(320, Math.min(1100, ui.immInputWidth || 660))

  return (
    <div className="imm-layer">
      {ui.stageBubbleEnabled ? (
        <div className={'stage-bubbles pos-' + (ui.stageBubblePos || 'tc')} style={style}>
          {bubbles.map((b) => (
            <div key={b.id} className={'stage-bubble st-' + (ui.stageBubbleStyle || 'paper')}>
              {b.text}
            </div>
          ))}
        </div>
      ) : null}

      {/* bottom 模式的输入框由舞台工具条那一行渲染（见 Live2DPanel） */}
      {mode === 'bottom' ? null : (
        <div
          className={'imm-bottom' + (mode === 'custom' ? ' imm-custom' : '')}
          style={
            mode === 'custom'
              ? {
                  left: (pos.x * 100).toFixed(2) + '%',
                  top: (pos.y * 100).toFixed(2) + '%',
                  bottom: 'auto',
                  transform: 'translate(-50%, -50%)',
                  width
                }
              : { width }
          }
        >
          <div className="imm-tools">
            {mode === 'custom' ? (
              <span
                className="imm-grip"
                title="按住拖动输入框位置"
                onPointerDown={onDragDown}
                onPointerMove={onDragMove}
                onPointerUp={onDragUp}
              >
                <Icon name="drag" size={12} />
              </span>
            ) : null}
            {generating ? (
              <button className="chip" onClick={stop} title="中断生成">
                <Icon name="stop" size={12} />
                停止
              </button>
            ) : null}
            <button
              className={'chip' + (ui.stageBubbleEnabled ? ' on' : '')}
              title="回复气泡开关"
              onClick={() => void patch({ ui: { ...ui, stageBubbleEnabled: !ui.stageBubbleEnabled } })}
            >
              <Icon name="chat" size={12} />
              气泡
            </button>
            <button
              className="chip"
              title="退出沉浸模式，回到聊天界面"
              onClick={() => void patch({ ui: { ...ui, immersive: false } })}
            >
              <Icon name="sidebar" size={12} />
              回到聊天
            </button>
          </div>
          <div className="imm-composer">
            <Composer compact />
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * 这些视图自身通过 zustand 订阅所需状态、不接 props。
 * App 会因为任何设置变化而重渲染，memo 之后它们不再被带着整棵树重渲染——
 * 切主题 / 改设置时的卡顿主要来自这里。
 */
export default React.memo(ImmersiveLayer)

import React, { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import Icon from './Icon'
import { useApp } from '../store/app'

export function Switch({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }): JSX.Element {
  return (
    <div
      className={'switch' + (on ? ' on' : '')}
      role="switch"
      aria-checked={on}
      tabIndex={0}
      onClick={() => onChange(!on)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onChange(!on)
      }}
    />
  )
}

export function SwitchRow({
  title,
  desc,
  on,
  onChange
}: {
  title: string
  desc?: string
  on: boolean
  onChange: (v: boolean) => void
}): JSX.Element {
  return (
    <div className="switch-row">
      <div className="sr-main">
        <div className="sr-title">{title}</div>
        {desc ? <div className="sr-desc">{desc}</div> : null}
      </div>
      <Switch on={on} onChange={onChange} />
    </div>
  )
}

export function Field({
  label,
  tip,
  children,
  row
}: {
  label?: string
  tip?: string
  children: React.ReactNode
  row?: boolean
}): JSX.Element {
  return (
    <div className={'field' + (row ? ' row' : '')}>
      {label ? (
        <div className="f-label">
          <span>{label}</span>
          {tip ? <span className="tip">{tip}</span> : null}
        </div>
      ) : null}
      <div className="f-ctrl">{children}</div>
    </div>
  )
}

export function Range({
  value,
  min,
  max,
  step = 0.01,
  onChange,
  format
}: {
  value: number
  min: number
  max: number
  step?: number
  onChange: (v: number) => void
  format?: (v: number) => string
}): JSX.Element {
  const pct = ((value - min) / (max - min)) * 100
  return (
    <div className="range-row">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ ['--pct' as string]: pct + '%' }}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
      <span className="rr-val">{format ? format(value) : value.toFixed(2)}</span>
    </div>
  )
}

export function Seg<T extends string>({
  value,
  options,
  onChange
}: {
  value: T
  options: { value: T; label: string; icon?: string; title?: string }[]
  onChange: (v: T) => void
}): JSX.Element {
  return (
    <div className="seg">
      {options.map((o) => (
        <button
          key={o.value}
          className={value === o.value ? 'on' : ''}
          title={o.title || o.label || undefined}
          onClick={() => onChange(o.value)}
        >
          {o.icon ? <Icon name={o.icon} size={13} /> : null}
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Modal({
  title,
  icon = 'sparkles',
  onClose,
  children,
  footer,
  width
}: {
  title: string
  icon?: string
  onClose: () => void
  children: React.ReactNode
  footer?: React.ReactNode
  width?: number
}): JSX.Element {
  useEffect(() => {
    const h = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])

  // 渲染到 body 上：面板用了 backdrop-filter，会成为 fixed 定位的包含块，
  // 在面板里打开的弹窗会被困在面板里、被裁掉一半（聊天背景、提示词透视都遇到过）
  return createPortal(
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal glass" style={width ? { width } : undefined}>
        <div className="m-head">
          <Icon name={icon} size={17} />
          <span>{title}</span>
          <span className="spacer" />
          <button className="icon-btn" onClick={onClose} title="关闭">
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="m-body">{children}</div>
        {footer ? <div className="m-foot">{footer}</div> : null}
      </div>
    </div>,
    document.body
  )
}

export function Toasts(): JSX.Element {
  const toasts = useApp((s) => s.toasts)
  const drop = useApp((s) => s.dropToast)
  return (
    <div className="toast-wrap">
      {toasts.map((t) => (
        <div key={t.id} className={'toast ' + t.kind} onClick={() => drop(t.id)}>
          <span className="t-ico">
            <Icon name={t.kind === 'ok' ? 'check' : t.kind === 'err' ? 'warn' : 'info'} size={15} />
          </span>
          <span className="t-msg">{t.msg}</span>
        </div>
      ))}
    </div>
  )
}

export function Avatar({
  name,
  src,
  size = 38,
  color,
  ring,
  speaking
}: {
  name: string
  src?: string
  size?: 24 | 28 | 38 | 44 | 60
  color?: string
  ring?: boolean
  speaking?: boolean
}): JSX.Element {
  const wrap = ['avatar-wrap', ring ? 'ring' : '', speaking ? 'speaking' : ''].filter(Boolean).join(' ')
  return (
    <div className={wrap}>
      <div
        className={'avatar s-' + size}
        style={color ? { background: 'linear-gradient(140deg,' + color + ',var(--a2))' } : undefined}
      >
        {src ? <img src={src} alt="" /> : <span>{(name || '?').slice(0, 1)}</span>}
      </div>
    </div>
  )
}

export function useAutoScroll(dep: unknown, resetKey?: unknown): React.RefObject<HTMLDivElement> {
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onScroll = (): void => {
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90
    }
    el.addEventListener('scroll', onScroll)
    return () => el.removeEventListener('scroll', onScroll)
  }, [])
  useEffect(() => {
    stick.current = true
    const el = ref.current
    if (el) el.scrollTop = el.scrollHeight
  }, [resetKey])
  useEffect(() => {
    const el = ref.current
    if (!el || !stick.current) return
    el.scrollTop = el.scrollHeight
  }, [dep])
  return ref
}

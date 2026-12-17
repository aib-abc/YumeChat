import React, { useEffect, useRef, useState } from 'react'
import Icon from './Icon'
import { checkAccelerator, keyEventToAccelerator, SHORTCUT_PRESETS } from '../../../shared/keys'

/**
 * 快捷键录入器。
 *
 * 比「让用户自己敲字符串」友好得多：点一下开始录制，直接按想用的组合键就行；
 * 下面还给一排常用预设（空格系 / 字母系 / 数字系 / 单键）。单键（比如 A、1、Space）
 * 也能用，但会全局抢占那个键，这里会给出提醒。
 */
export default function ShortcutField({
  value,
  onChange,
  placeholder = '点这里开始录制快捷键'
}: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
}): JSX.Element {
  const [recording, setRecording] = useState(false)
  const [msg, setMsg] = useState('')
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!recording) return
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        setRecording(false)
        setMsg('已取消')
        return
      }
      const acc = keyEventToAccelerator(e)
      if (!acc) {
        setMsg('这个键不能当快捷键，换一个（字母 / 数字 / 空格 / F1~F24 / 方向键等）')
        return
      }
      setRecording(false)
      onChange(acc)
      const chk = checkAccelerator(acc)
      setMsg(chk.warn || '')
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording, onChange])

  const chk = checkAccelerator(value)

  return (
    <div className="sc-field">
      <div
        ref={boxRef}
        className={'sc-box' + (recording ? ' recording' : '') + (!value ? ' empty' : '')}
        tabIndex={0}
        onClick={() => {
          setMsg('')
          setRecording(true)
        }}
      >
        <Icon name="keyboard" size={13} />
        <span className="sc-val">{recording ? '按下组合键…（Esc 取消）' : value || placeholder}</span>
        {value && !recording ? (
          <button
            className="sc-clear"
            title="清空（不注册快捷键）"
            onClick={(e) => {
              e.stopPropagation()
              onChange('')
              setMsg('')
            }}
          >
            <Icon name="close" size={11} />
          </button>
        ) : null}
      </div>
      <div className="sc-presets">
        {SHORTCUT_PRESETS.map((p) => (
          <button
            key={p.value}
            className={'chip' + (value === p.value ? ' on' : '')}
            title={p.hint || p.value}
            onClick={() => {
              onChange(p.value)
              setMsg(p.hint || '')
            }}
          >
            {p.label}
          </button>
        ))}
      </div>
      {msg ? <div className="sc-msg">{msg}</div> : null}
      {!msg && value && !chk.ok ? <div className="sc-msg err">{chk.reason}</div> : null}
    </div>
  )
}
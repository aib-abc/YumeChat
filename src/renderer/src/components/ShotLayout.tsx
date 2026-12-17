import React, { useEffect, useMemo, useRef, useState } from 'react'
import Icon from './Icon'
import {
  formatStoryboard,
  formatTimecode,
  shotMarkdown,
  storyboardMarkdown,
  type FormattedShot
} from '../../../shared/storyboardFormat'
import type { StoryboardProject } from '../../../shared/types'

const modes = [
  ['cards', '镜头卡', 'grid'],
  ['timeline', '时间线', 'clock'],
  ['table', '表格', 'layers']
] as const
const fields = [
  ['framing', '景别'],
  ['camera', '运镜'],
  ['duration', '时长'],
  ['dialogue', '对白'],
  ['sound', '声音'],
  ['group', '分组'],
  ['extras', '衔接和其他']
] as const
type Field = (typeof fields)[number][0]
interface Layout {
  mode: (typeof modes)[number][0]
  columns: number
  size: number
  gap: number
  serif: boolean
  hidden: Field[]
}
const defaults: Layout = { mode: 'cards', columns: 0, size: 14, gap: 14, serif: false, hidden: [] }
const key = 'sb.layout.v1'
function loadLayout(): Layout {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '{}') as Layout
    const value = (n: number, min: number, max: number, base: number) =>
      Number.isInteger(n) && n >= min && n <= max ? n : base
    return {
      mode: modes.some((m) => m[0] === raw.mode) ? raw.mode : defaults.mode,
      columns: value(raw.columns, 0, 4, 0),
      size: value(raw.size, 12, 22, 14),
      gap: value(raw.gap, 6, 28, 14),
      serif: raw.serif === true,
      hidden: Array.isArray(raw.hidden) ? raw.hidden.filter((f) => fields.some(([k]) => k === f)) : []
    }
  } catch {
    return defaults
  }
}

function LayoutMenu({ layout, change }: { layout: Layout; change: (patch: Partial<Layout>) => void }) {
  const [open, toggle] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent): void => {
      if (!root.current?.contains(e.target as Node)) toggle(false)
    }
    const escape = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') toggle(false)
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', escape)
    }
  }, [open])
  return (
    <div ref={root} className="layout-choice">
      <button className="chip layout-trigger" aria-expanded={open} onClick={() => toggle(!open)}>
        <Icon name="slider" size={14} />
        排版
      </button>
      {open && (
        <div className="layout-menu" role="group" aria-label="自定义分镜排版">
          <header>
            分镜排版
            <button className="link-btn" onClick={() => change(defaults)}>
              恢复默认
            </button>
          </header>
          {layout.mode === 'cards' && (
            <label>
              每行镜数
              <select value={layout.columns} onChange={(e) => change({ columns: Number(e.target.value) })}>
                {[0, 1, 2, 3, 4].map((n) => (
                  <option value={n} key={n}>
                    {n || '自动'}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            正文字体
            <select value={+layout.serif} onChange={(e) => change({ serif: e.target.value === '1' })}>
              <option value="0">跟随主题</option>
              <option value="1">宋体</option>
            </select>
          </label>
          <label>
            字号
            <input
              type="range"
              min={12}
              max={22}
              value={layout.size}
              onChange={(e) => change({ size: Number(e.target.value) })}
            />
            <output>{layout.size}px</output>
          </label>
          <label>
            间距
            <input
              type="range"
              min={6}
              max={28}
              value={layout.gap}
              onChange={(e) => change({ gap: Number(e.target.value) })}
            />
            <output>{layout.gap}px</output>
          </label>
          <h4>显示字段</h4>
          <div>
            {fields.map(([k, label]) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={!layout.hidden.includes(k)}
                  onChange={(e) =>
                    change({ hidden: e.target.checked ? layout.hidden.filter((h) => h !== k) : [...layout.hidden, k] })
                  }
                />
                {label}
              </label>
            ))}
          </div>
          <small>自动保存到本机，复制与导出保留全部内容。</small>
        </div>
      )}
    </div>
  )
}

const describe = (s: FormattedShot, f: Field): string =>
  f === 'extras' ? s.extras.map((x) => x.label + ' · ' + x.value).join('\n') : s[f]
export default React.memo(function ShotLayout({
  project,
  copy
}: {
  project: StoryboardProject
  copy: (text: string, msg?: string) => Promise<void>
}) {
  const [layout, setLayout] = useState(loadLayout)
  const board = useMemo(() => formatStoryboard(project), [project.shots])
  const { shots, totalSeconds } = board
  const [current, setCurrent] = useState(0)
  const cards = useRef<HTMLDivElement>(null)
  const show = (k: Field): boolean => !layout.hidden.includes(k)
  const change = (patch: Partial<Layout>): void => {
    const next = { ...layout, ...patch }
    setLayout(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {
      /* in-memory preference */
    }
  }
  const enabled = fields.filter(([k]) => show(k) && shots.some((s) => describe(s, k)))
  const rowCopy = (s: FormattedShot) => (
    <button className="icon-btn sm" title={'复制镜头 ' + s.no} onClick={() => void copy(shotMarkdown(s))}>
      <Icon name="copy" size={14} />
    </button>
  )
  const focus = (index: number): void => {
    setCurrent(index)
    cards.current?.querySelectorAll('.sb-shot')[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  return (
    <div
      className="shot-layout"
      style={
        {
          '--shot-font': layout.size + 'px',
          '--shot-gap': layout.gap + 'px',
          '--shot-face': layout.serif ? 'Georgia, SimSun, serif' : 'var(--font-story, var(--font-ui))',
          '--shot-cols': layout.columns
            ? 'repeat(' + layout.columns + ', minmax(min(204px,100%),1fr))'
            : 'repeat(auto-fit,minmax(min(clamp(280px,26vw,370px),100%),1fr))'
        } as React.CSSProperties
      }
    >
      <div className="board-tools">
        <div className="seg">
          {modes.map(([id, label, icon]) => (
            <button
              key={id}
              data-mode={id}
              className={layout.mode === id ? 'on' : ''}
              aria-pressed={layout.mode === id}
              onClick={() => change({ mode: id })}
            >
              <Icon name={icon} size={13} />
              {label}
            </button>
          ))}
        </div>
        <span className="board-total">
          {shots.length} 镜{show('duration') && totalSeconds != null ? '  /  ' + formatTimecode(totalSeconds) : ''}
        </span>
        <LayoutMenu layout={layout} change={change} />
        <button
          title="复制全部镜头（Markdown）"
          className="icon-btn"
          onClick={() => void copy(storyboardMarkdown(project), '已复制全部镜头')}
        >
          <Icon name="copy" size={15} />
        </button>
      </div>
      {show('duration') && (
        <div className="board-track" aria-label="镜头导航">
          {shots.map((s, i) => (
            <button
              key={i}
              aria-current={current === i ? 'step' : undefined}
              className={current === i ? 'active' : ''}
              style={{ flexGrow: totalSeconds ? (s.seconds ?? 1) : 1 }}
              title={'镜头 ' + s.no + ' ' + s.duration}
              onClick={() => focus(i)}
            >
              {s.no.padStart(2, '0')}
            </button>
          ))}
        </div>
      )}
      <div className={'sb-board layout-' + layout.mode} ref={cards}>
        {layout.mode === 'table' ? (
          <table>
            <thead>
              <tr>
                <th>镜号</th>
                <th>画面</th>
                {enabled.map(([k, label]) => (
                  <th key={k}>{label}</th>
                ))}
                <th>复制</th>
              </tr>
            </thead>
            <tbody>
              {shots.map((s, i) => (
                <tr key={i} className={'sb-shot' + (current === i ? ' current' : '')} onClick={() => setCurrent(i)}>
                  <th>{s.no}</th>
                  <td>{s.action || '—'}</td>
                  {enabled.map(([k]) => (
                    <td key={k}>{describe(s, k) || '—'}</td>
                  ))}
                  <td>{rowCopy(s)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          shots.map((s, i) => (
            <article key={i} className={'sb-shot' + (current === i ? ' current' : '')} onClick={() => setCurrent(i)}>
              <header>
                <b>{s.no.padStart(2, '0')}</b>
                {show('duration') && s.end != null && (
                  <time>
                    {formatTimecode(s.start)} – {formatTimecode(s.end)}
                  </time>
                )}
                {show('duration') && s.duration && <small>{s.duration}</small>}
                {rowCopy(s)}
              </header>
              <div className="shot-content">
                {((show('framing') && s.framing) || (show('camera') && s.camera)) && (
                  <h3>{[show('framing') && s.framing, show('camera') && s.camera].filter(Boolean).join('  ·  ')}</h3>
                )}
                {s.action && <p>{s.action}</p>}
                {show('dialogue') && s.dialogue && <blockquote>{s.dialogue}</blockquote>}
                <dl>
                  {show('sound') && s.sound && (
                    <div>
                      <dt>声音</dt>
                      <dd>{s.sound}</dd>
                    </div>
                  )}
                  {show('group') && s.group && (
                    <div>
                      <dt>分组</dt>
                      <dd>{s.group}</dd>
                    </div>
                  )}
                  {show('extras') &&
                    s.extras.map(({ label, value }, j) => (
                      <div key={j}>
                        <dt>{label}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                </dl>
              </div>
            </article>
          ))
        )}
      </div>
    </div>
  )
})

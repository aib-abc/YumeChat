import React, { useEffect, useState } from 'react'
import Icon from './Icon'

/**
 * 设置 →「运行时按需下载」面板。
 *
 * 安装包里不再带 Python+Manim / LaTeX（省约 875MB），首次用到时从镜像下载。
 * 这里给出：当前状态（装了没 / 多大）、手动下载、取消、实时进度。
 * 教学页那次用到时也会触发同一套下载，两边的进度来自同一个广播事件。
 */
interface PartInfo {
  id: string
  label: string
  installed: boolean
  sizeMB: number
}

export default function RuntimePanel(): JSX.Element {
  const [parts, setParts] = useState<PartInfo[]>([])
  const [mirror, setMirror] = useState('')
  const [prog, setProg] = useState<{ part: string; phase: string; percent: number; message: string } | null>(null)

  const refresh = async (): Promise<void> => {
    try {
      const s = await window.yuki.runtime.status()
      setParts(s.parts || [])
      setMirror(s.mirror || '')
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    void refresh()
    return window.yuki.runtime.onProgress((p) => {
      setProg(p)
      if (p.phase === 'done' || p.phase === 'error' || p.phase === 'cancelled') void refresh()
    })
  }, [])

  const running = !!prog && (prog.phase === 'downloading' || prog.phase === 'extracting' || prog.phase === 'checking')

  return (
    <div className="runtime-panel">
      <div className="rp-head">
        <span className="rp-title">
          <Icon name="server" size={13} /> 运行时按需下载
        </span>
        <span className="spacer" />
        <span className="rp-mirror" title={mirror || '未配置（可用环境变量 YUKI_RUNTIME_MIRROR）'}>
          {mirror ? '镜像已配置' : '镜像未配置'}
        </span>
      </div>
      <div className="rp-list">
        {(parts.length ? parts : [{ id: 'python', label: 'Python + Manim', installed: false, sizeMB: 0 }, { id: 'latex', label: 'LaTeX（TinyTeX）', installed: false, sizeMB: 0 }]).map((p) => (
          <span key={p.id} className={'rp-item' + (p.installed ? ' on' : '')}>
            <i className={'dot ' + (p.installed ? 'on' : 'off')} />
            {p.label}
            <em>{p.installed ? p.sizeMB + 'MB' : '未安装'}</em>
            <button
              className="chip"
              disabled={running}
              onClick={() => void window.yuki.runtime.ensure(p.id as 'python' | 'latex').then(() => refresh())}
            >
              {p.installed ? '重新下载' : '下载'}
            </button>
          </span>
        ))}
      </div>
      {prog ? (
        <div className={'rp-progress' + (prog.phase === 'error' ? ' err' : '')}>
          <span className="rb-msg">{prog.message}</span>
          {running ? (
            <>
              <span className="rb-bar">
                <i style={{ width: Math.max(3, prog.percent) + '%' }} />
              </span>
              <button className="chip" onClick={() => window.yuki.runtime.cancel(prog.part as 'python' | 'latex')}>
                取消
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      <div className="rp-hint">
        安装包不再内置这两块（省约 875MB）。第一次用到时自动下载，可随时取消；
        没配镜像时只影响 Manim / LaTeX，网页动画教学模式照常可用。
      </div>
    </div>
  )
}

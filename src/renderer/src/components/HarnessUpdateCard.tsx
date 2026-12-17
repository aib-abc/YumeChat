import React, { useEffect, useState } from 'react'
import Icon from './Icon'
import { useApp } from '../store/app'
import { compareVersions } from '../../../shared/semver'
import type { DshUpdateState } from '../../../shared/types'

const PHASE_LABEL: Record<string, string> = {
  idle: '空闲',
  checking: '确认版本',
  preparing: '准备内置版本',
  downloading: '下载中',
  installing: '安装依赖',
  verifying: '验证',
  switching: '切换',
  done: '完成',
  error: '失败',
  cancelled: '已取消'
}

const SOURCE_LABEL: Record<string, string> = {
  bundled: '安装包内置',
  managed: '在线更新',
  custom: '自定义目录',
  dev: '本机源码 checkout'
}

function clock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
}

function ago(t: number): string {
  if (!t) return ''
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return '刚刚'
  if (s < 3600) return Math.round(s / 60) + ' 分钟前'
  if (s < 86400) return Math.round(s / 3600) + ' 小时前'
  return Math.round(s / 86400) + ' 天前'
}

/** 订阅主进程的安装 / 更新状态（切页面、关掉面板再打开都还在） */
export function useDshUpdate(): DshUpdateState | null {
  const [st, setSt] = useState<DshUpdateState | null>(null)
  useEffect(() => {
    let alive = true
    void window.yuki.dsh.updateState().then((s) => alive && setSt(s))
    const off = window.yuki.dsh.onUpdateState((s) => setSt(s))
    return () => {
      alive = false
      off()
    }
  }, [])
  return st
}

/**
 * DeepSeek Harness 版本与更新。
 *
 * 状态全部在主进程：安装进行中时这里只显示进度、按钮全部禁用，
 * 绝不会再出现「看起来没反应 → 再点一次 → 两个 npm 抢一个目录」。
 */
export function HarnessUpdateCard({ compact }: { compact?: boolean }): JSX.Element {
  const st = useDshUpdate()
  const cfg = useApp((s) => s.settings.agent)
  const patch = useApp((s) => s.patchSettings)
  const toast = useApp((s) => s.toast)
  const [checking, setChecking] = useState(false)
  const [, setTick] = useState(0)
  const [showLog, setShowLog] = useState(false)

  const busy = !!st?.busy
  useEffect(() => {
    if (!busy) return
    const t = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [busy])

  const set = (p: Partial<typeof cfg>): void => void patch({ agent: { ...useApp.getState().settings.agent, ...p } })

  const check = async (): Promise<void> => {
    setChecking(true)
    try {
      const s = await window.yuki.dsh.checkUpdate()
      if (s.checkError) toast(s.checkError, 'err')
      else if (s.available) toast('有新版本 ' + s.available + '（当前 ' + (s.active.version || '未安装') + '）', 'ok')
      else toast('已是最新（' + (s.active.version || '—') + '，npm 正式版 ' + s.latest + '）', 'ok')
    } finally {
      setChecking(false)
    }
  }

  const install = async (v: string): Promise<void> => {
    const r = await window.yuki.dsh.install(v)
    toast(r.message, r.ok ? 'ok' : 'err')
  }

  if (!st) return <div className="hu-card">正在读取 Harness 状态…</div>

  const active = st.active
  const custom = !!String(cfg.dshPath || '').trim()
  const pct = st.expected ? Math.min(99, Math.max(1, Math.round((st.fetched / st.expected) * 100))) : 0
  const elapsed = st.startedAt ? (st.busy ? Date.now() : st.finishedAt || Date.now()) - st.startedAt : 0
  const preview = st.preview && (!active.version || compareVersions(st.preview, active.version) > 0) ? st.preview : ''
  const latestNewer = st.latest && (!active.version || compareVersions(st.latest, active.version) > 0) ? st.latest : ''

  return (
    <div className={'hu-card' + (compact ? ' compact' : '')}>
      <div className="hu-head">
        <Icon name="spark" size={14} />
        <span className="hu-title">DeepSeek Harness</span>
        <span className={'hu-ver' + (active.version ? '' : ' none')}>{active.version || '未就绪'}</span>
        {active.source ? <span className="hu-src">{SOURCE_LABEL[active.source] || active.source}</span> : null}
        <span className="spacer" />
        {!busy && st.checkedAt ? <span className="hu-when">检查于 {ago(st.checkedAt)}</span> : null}
      </div>

      {busy ? (
        <div className="hu-progress">
          <div className="hu-line">
            <span className="hu-phase">{PHASE_LABEL[st.phase] || st.phase}</span>
            <span className="hu-msg">{st.message}</span>
          </div>
          <div className={'hu-bar' + (pct ? '' : ' indeterminate')}>
            <i style={pct ? { width: pct + '%' } : undefined} />
          </div>
          <div className="hu-meta">
            {st.kind === 'npm' && st.progressText ? <span>{st.progressText}</span> : null}
            {st.currentPkg ? <span className="mono">{st.currentPkg}</span> : null}
            <span>已用 {clock(elapsed)}</span>
            {st.npm ? <span>{st.npm}</span> : null}
            <span className="spacer" />
            {st.kind === 'npm' ? (
              <button className="btn sm ghost" onClick={() => void window.yuki.dsh.cancelInstall()}>
                <Icon name="close" size={12} />
                取消
              </button>
            ) : null}
          </div>
          <div className="hu-hint">新版本装在独立目录里，装好、验证通过才会切换；安装期间正在用的版本照常可用。</div>
        </div>
      ) : (
        <>
          {st.phase === 'error' ? <div className="msg-err hu-status">{st.message}</div> : null}
          {st.phase === 'done' && st.message ? <div className="hu-status ok">{st.message}</div> : null}
          {st.phase === 'cancelled' ? <div className="hu-status">{st.message}</div> : null}
          {st.checkError ? <div className="msg-err hu-status">{st.checkError}</div> : null}
          {custom ? (
            <div className="hu-status warn">
              正在使用「自定义 dsh 目录」：在线更新装进托管目录，要清空自定义目录才会改用它。
              <button className="link-btn" onClick={() => set({ dshPath: '' })}>
                改用托管运行时
              </button>
            </div>
          ) : null}
        </>
      )}

      <div className="hu-actions">
        <button className="btn sm" onClick={() => void check()} disabled={busy || checking}>
          <Icon name="refresh" size={12} />
          {checking ? '检查中…' : '检查更新'}
        </button>
        {latestNewer ? (
          <button className="btn sm primary" disabled={busy} onClick={() => void install(latestNewer)}>
            <Icon name="download" size={12} />
            {active.version ? '更新到 ' : '安装 '}
            {latestNewer}
          </button>
        ) : st.latest ? (
          <span className="hu-ok">
            <Icon name="check" size={12} />
            正式版已是最新
          </span>
        ) : null}
        {preview ? (
          <button className="btn sm ghost" disabled={busy} onClick={() => void install(preview)} title="预览版功能更新，但可能不稳定">
            试用预览版 {preview}
          </button>
        ) : null}
      </div>

      <div className="hu-opts">
        <label>
          <span>有新版本时</span>
          <select value={cfg.dshAutoUpdate || 'auto'} onChange={(e) => set({ dshAutoUpdate: e.target.value as any })}>
            <option value="auto">自动在后台更新</option>
            <option value="notify">只提醒我</option>
            <option value="off">不检查</option>
          </select>
        </label>
        <label>
          <span>通道</span>
          <select value={cfg.dshChannel || 'stable'} onChange={(e) => set({ dshChannel: e.target.value as any })}>
            <option value="stable">正式版（latest）</option>
            <option value="preview">预览版（alpha）</option>
          </select>
        </label>
      </div>

      {!compact || st.installed.length > 1 ? (
        <details className="hu-versions">
          <summary>已安装的版本（{st.installed.length}）</summary>
          {st.installed.length ? (
            st.installed.map((v) => (
              <div key={v.version} className={'hu-vrow' + (v.current ? ' cur' : '')}>
                <span className="mono">{v.version}</span>
                <span className="hu-src">{v.source === 'bundled' ? '内置' : '在线'}</span>
                {!v.ok ? <span className="hu-bad">不完整</span> : null}
                <span className="spacer" />
                {v.current ? (
                  <span className="hu-ok">使用中</span>
                ) : v.ok ? (
                  <button
                    className="btn sm ghost"
                    disabled={busy}
                    onClick={async () => {
                      const r = await window.yuki.dsh.useVersion(v.version)
                      toast(r.message, r.ok ? 'ok' : 'err')
                    }}
                  >
                    切换
                  </button>
                ) : null}
              </div>
            ))
          ) : (
            <div className="empty-hint">托管目录里还没有版本</div>
          )}
        </details>
      ) : null}

      {st.log.length ? (
        <div className="hu-logwrap">
          <button className="link-btn" onClick={() => setShowLog((v) => !v)}>
            {showLog ? '收起日志' : '查看日志（' + st.log.length + ' 行）'}
          </button>
          {showLog ? (
            <div className="teach-log hu-log">
              {st.log.map((l, i) => (
                <div className="tl-line" key={i}>
                  {l}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export default HarnessUpdateCard

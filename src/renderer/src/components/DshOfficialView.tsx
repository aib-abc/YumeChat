import React, { useEffect, useRef, useState } from 'react'
import Icon from './Icon'
import { useApp } from '../store/app'
import { useDshUpdate } from './HarnessUpdateCard'
import type { DshWebState } from '../../../shared/types'

/**
 * 内嵌的 DeepSeek Harness 官方界面。
 *
 * Harness 0.2 起官方界面多了很多东西：插件页（智能体团队、自动授权审查、自动化任务、语音输入、
 * 终端、Agent 循环、子智能体、网页搜索）、Agent 预设（标准 / PTC / 极简 / 创造）、
 * 「+」指令（目标、计划、反馈、压缩、权限、模型、导出日志）、右侧文件与终端、完整的设置页……
 * 这些都走官方 Web API，SDK 协议够不着，所以直接把官方界面放进来：
 * Harness 一更新，这里看到的就是新界面。
 */
function DshOfficialView(): JSX.Element {
  const cfg = useApp((s) => s.settings.agent)
  const patch = useApp((s) => s.patchSettings)
  const toast = useApp((s) => s.toast)
  const upd = useDshUpdate()
  const [st, setSt] = useState<DshWebState | null>(null)
  const [loading, setLoading] = useState(true)
  const wvRef = useRef<any>(null)

  const back = (): void => void patch({ agent: { ...useApp.getState().settings.agent, dshView: 'yuki' } })

  useEffect(() => {
    let alive = true
    const off = window.yuki.dsh.web.onState((s) => alive && setSt(s))
    void window.yuki.dsh.web.state().then((s) => {
      if (!alive) return
      setSt(s)
      if (s.phase !== 'running' && s.phase !== 'starting') void window.yuki.dsh.web.start().then((r) => alive && setSt(r))
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  // 每次服务（重新）启动都会换一个一次性令牌：用新地址重新挂 webview
  const src = st?.phase === 'running' ? st.url : ''
  useEffect(() => {
    setLoading(true)
    const el = wvRef.current
    if (!el || !src) return
    const done = (): void => setLoading(false)
    const fail = (e: any): void => {
      // -3 是被重定向打断的正常情况（令牌换 Cookie 后会 303 到首页）
      if (e?.errorCode && e.errorCode !== -3) toast('官方界面加载失败：' + (e.errorDescription || e.errorCode), 'err')
    }
    el.addEventListener('did-finish-load', done)
    el.addEventListener('did-fail-load', fail)
    return () => {
      el.removeEventListener('did-finish-load', done)
      el.removeEventListener('did-fail-load', fail)
    }
  }, [src])

  const phase = st?.phase || 'starting'
  const updating = upd?.busy && upd.kind === 'npm'

  return (
    <div className="dshw-wrap">
      <div className="dshw-bar glass">
        <button className="btn sm ghost" onClick={back} title="回到 YumeChat 的 Agent 工作台">
          <Icon name="chevronLeft" size={13} />
          Yuki 工作台
        </button>
        <span className="dshw-title">
          <Icon name="spark" size={13} />
          DeepSeek Harness 官方界面
        </span>
        {st?.version ? <span className="hu-ver">{st.version}</span> : null}
        {updating ? <span className="dshw-note">后台正在更新到 {upd?.target}，装好后这里会自动切到新版本</span> : null}
        <span className="spacer" />
        <button className="icon-btn sm" title="刷新" disabled={phase !== 'running'} onClick={() => wvRef.current?.reload?.()}>
          <Icon name="refresh" size={13} />
        </button>
        <button
          className="icon-btn sm"
          title="在系统浏览器里打开"
          disabled={phase !== 'running'}
          onClick={() => void window.yuki.dsh.web.openExternal()}
        >
          <Icon name="link" size={13} />
        </button>
        <button className="icon-btn sm" title="重启官方界面服务" onClick={() => void window.yuki.dsh.web.restart()}>
          <Icon name="power" size={13} />
        </button>
      </div>

      <div className="dshw-body">
        {src ? (
          <webview
            key={src}
            ref={wvRef}
            src={src}
            partition="persist:dshweb"
            className={'dshw-view' + (loading ? ' loading' : '')}
          />
        ) : null}

        {phase === 'starting' || (src && loading) ? (
          <div className="dshw-cover">
            <div className="dshw-spin">
              <i />
              <i />
              <i />
            </div>
            <div className="dshw-big">正在打开 Harness 官方界面</div>
            <div className="dshw-sub">第一次启动要准备 Web 运行环境，大约 10~30 秒</div>
            {st?.log?.length ? (
              <div className="dshw-log">
                {st.log.slice(-4).map((l, i) => (
                  <div key={i}>{l}</div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {phase === 'error' || phase === 'stopped' ? (
          <div className="dshw-cover">
            <Icon name={phase === 'error' ? 'warn' : 'power'} size={28} />
            <div className="dshw-big">{phase === 'error' ? '官方界面没能启动' : '官方界面服务已停止'}</div>
            {st?.error ? <div className="dshw-err">{st.error}</div> : null}
            <div className="hu-actions" style={{ justifyContent: 'center' }}>
              <button className="btn sm primary" onClick={() => void window.yuki.dsh.web.start()}>
                <Icon name="refresh" size={12} />
                重新启动
              </button>
              <button className="btn sm ghost" onClick={back}>
                回到 Yuki 工作台
              </button>
            </div>
            {st?.log?.length ? (
              <div className="dshw-log">
                {st.log.slice(-8).map((l, i) => (
                  <div key={i}>{l}</div>
                ))}
              </div>
            ) : null}
            {cfg.dshPath ? <div className="dshw-sub">当前使用自定义 dsh 目录：{cfg.dshPath}</div> : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

export default React.memo(DshOfficialView)

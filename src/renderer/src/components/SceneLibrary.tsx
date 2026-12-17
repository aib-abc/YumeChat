import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { SceneItem, SceneLibraryState } from '../../../shared/scenes'
import Icon from './Icon'
import SceneToolbar from './SceneToolbar'
import './SceneLibrary.css'

type HarborQuality = 'auto' | 'high' | 'low'
const builtIn = (id?: string): boolean => id === 'demo-slope-letter' || id === 'demo-sunshower-harbor'
const qualityKey = 'yuki-html-harbor-quality'

/** Only one guest exists at a time. Pause preserves its document; leaving this
 * view destroys it and releases the WebGL renderer. */
export default function SceneLibrary(): JSX.Element {
  const [library, setLibrary] = useState<SceneLibraryState>({ items: [], activeId: null })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [shelf, setShelf] = useState(false)
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(false)
  const [address, setAddress] = useState('')
  const [siteName, setSiteName] = useState('')
  const [renaming, setRenaming] = useState<SceneItem | null>(null)
  const [name, setName] = useState('')
  const [paused, setPaused] = useState(false)
  const [documentHidden, setDocumentHidden] = useState(document.hidden)
  const [hostHidden, setHostHidden] = useState(false)
  // Chromium occlusion and native window visibility are independent signals.
  // A native 'shown' event must not resume a document that is still occluded.
  const hidden = documentHidden || hostHidden
  const [loading, setLoading] = useState(true)
  const [guestError, setGuestError] = useState('')
  const [generation, setGeneration] = useState(0)
  const [fullscreen, setFullscreen] = useState(false)
  const [muted, setMuted] = useState(false)
  const [quality, setQuality] = useState<HarborQuality>(() => {
    try { const value = localStorage.getItem(qualityKey); return value === 'high' || value === 'low' ? value : 'auto' } catch { return 'auto' }
  })
  const container = useRef<HTMLDivElement>(null)
  const guest = useRef<Electron.WebviewTag | null>(null)
  const alive = useRef(true)
  const operation = useRef(false)
  const playback = useRef({ muted, suspended: paused || hidden })
  playback.current = { muted, suspended: paused || hidden }
  const active = library.items.find((item) => item.id === library.activeId)
  const source = active && builtIn(active.id)
    ? active.url + (active.url.includes('?') ? '&' : '?') + 'quality=' + quality
    : active?.url

  const applyPlayback = useCallback((element: Electron.WebviewTag): void => {
    try {
      const { muted: silence, suspended } = playback.current
      element.setAudioMuted(silence || suspended)
      void window.yuki.scenes.setSuspended(element.getWebContentsId(), suspended).catch((e: Error) => {
        if (alive.current && guest.current === element) setError('页面暂停失败：' + e.message)
      })
    } catch { /* The guest may not have attached yet; dom-ready applies this again. */ }
  }, [])

  const update = useCallback(async (task: () => Promise<SceneLibraryState>): Promise<boolean> => {
    // React state updates are asynchronous; a ref also guards rapid double clicks.
    if (operation.current) return false
    operation.current = true
    setBusy(true)
    setError('')
    try {
      const next = await task()
      if (alive.current) setLibrary(next)
      return true
    } catch (e: any) {
      if (alive.current) setError(String(e?.message || e).replace(/^Error invoking remote method '[^']+': Error: /, ''))
      return false
    } finally {
      operation.current = false
      if (alive.current) setBusy(false)
    }
  }, [])

  useEffect(() => {
    alive.current = true
    void update(() => window.yuki.scenes.list())
    const changed = (): void => setFullscreen(document.fullscreenElement === container.current)
    const visibility = (): void => setDocumentHidden(document.hidden)
    const offVisibility = window.yuki.scenes.onVisibility(state => {
      try { if (guest.current?.getWebContentsId() === state.webContentsId) setHostHidden(state.hidden) } catch { /* guest attaching */ }
    })
    document.addEventListener('fullscreenchange', changed)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      alive.current = false
      document.removeEventListener('fullscreenchange', changed)
      document.removeEventListener('visibilitychange', visibility)
      offVisibility()
    }
  }, [update])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 4000)
    return () => window.clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    const element = guest.current
    setGuestError('')
    setLoading(!!active)
    if (!element || !active) return
    let timer: number | undefined
    let readyPoll: number | undefined
    let disposed = false
    let terminal = false
    let probing = false
    let elapsed = 0
    const stop = (): void => {
      terminal = true
      window.clearInterval(timer)
      window.clearTimeout(readyPoll)
    }
    const finish = (): void => { if (!disposed && !terminal) { stop(); setLoading(false); setGuestError('') } }
    const done = (): void => {
      if (!builtIn(active.id)) { finish(); return }
      if (probing || terminal || disposed) return
      probing = true
      // This bundled scene compiles its shaders after document load. Keep a loading
      // indicator until the scene itself has rendered, rather than showing an empty canvas.
      const probe = async (): Promise<void> => {
        if (disposed || terminal) return
        if (!playback.current.suspended) {
          try {
            if (await element.executeJavaScript('window.__hbReady === true && window.__hbFrameStats?.n > 0')) { finish(); return }
          } catch { /* attaching or closing */ }
        }
        if (!disposed && !terminal) readyPoll = window.setTimeout(() => void probe(), 400)
      }
      void probe()
    }
    const ready = (): void => { applyPlayback(element) }
    const fail = (event: Electron.DidFailLoadEvent): void => {
      if (disposed || event.errorCode === -3 || event.isMainFrame === false) return
      stop(); setLoading(false)
      setGuestError('页面加载失败：' + (event.errorDescription || event.errorCode))
    }
    const crashed = (): void => { stop(); setLoading(false); setGuestError('这个页面已停止运行，可以重新打开。') }
    const unresponsive = (): void => { stop(); setLoading(false); setGuestError('这个页面暂时没有响应。重新打开可释放它占用的资源。') }
    element.addEventListener('dom-ready', ready)
    element.addEventListener('did-finish-load', done)
    element.addEventListener('did-fail-load', fail)
    element.addEventListener('render-process-gone', crashed)
    element.addEventListener('unresponsive', unresponsive)
    timer = window.setInterval(() => {
      if (playback.current.suspended) return
      elapsed += 500
      if (elapsed < (builtIn(active.id) ? 90000 : 30000)) return
      stop(); setLoading(false)
      setGuestError('页面准备时间较长，可重新打开。')
    }, 500)
    return () => {
      disposed = true
      stop()
      element.removeEventListener('dom-ready', ready)
      element.removeEventListener('did-finish-load', done)
      element.removeEventListener('did-fail-load', fail)
      element.removeEventListener('render-process-gone', crashed)
      element.removeEventListener('unresponsive', unresponsive)
    }
    // Playback changes must preserve both the guest and its loading watchdog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id, source, generation, applyPlayback])

  useEffect(() => {
    if (guest.current) applyPlayback(guest.current)
  }, [muted, paused, hidden, applyPlayback])

  const changeQuality = (value: HarborQuality): void => {
    setQuality(value)
    try { localStorage.setItem(qualityKey, value) } catch { /* storage unavailable */ }
    setPaused(false)
  }

  const restart = (): void => {
    setGuestError('')
    setPaused(false)
    setGeneration((value) => value + 1)
  }
  const toggleFullscreen = async (): Promise<void> => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await container.current?.requestFullscreen()
    } catch (e: any) { setError('无法切换全屏：' + String(e?.message || e)) }
  }
  const choose = async (item: SceneItem): Promise<void> => {
    if (await update(() => window.yuki.scenes.select(item.id))) {
      setPaused(false)
      setShelf(false)
    }
  }
  const importFiles = async (): Promise<void> => {
    if (await update(() => window.yuki.scenes.importFiles())) setPaused(false)
  }
  const addUrl = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!address.trim()) return
    if (await update(() => window.yuki.scenes.addUrl(address.trim(), siteName.trim()))) {
      setAddress(''); setSiteName(''); setAdding(false); setPaused(false); setShelf(false)
    }
  }
  const rename = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (renaming && name.trim() && await update(() => window.yuki.scenes.rename(renaming.id, name))) setRenaming(null)
  }
  const exportFile = async (): Promise<void> => {
    if (!active || operation.current) return
    operation.current = true
    setBusy(true)
    try { if (await window.yuki.scenes.exportFile(active.id) && alive.current) setNotice('已导出到选择的位置') }
    catch (e: any) { if (alive.current) setError(String(e?.message || e)) }
    finally { operation.current = false; if (alive.current) setBusy(false) }
  }
  const filtered = library.items.filter((item) => (item.title + item.source).toLowerCase().includes(search.toLowerCase()))
  const showShelf = shelf || (!active && !busy)

  return (
    <div className={'scene-library' + (fullscreen ? ' is-fullscreen' : '')} ref={container}>
      <div className="scene-viewport">
        {active ? (
          <webview
            key={active.id + ':' + generation}
            ref={guest as React.RefObject<any>}
            src={source}
            partition="persist:yuki-scenes"
            className={'scene-webview' + (paused ? ' is-paused' : '')}
            webpreferences="contextIsolation=yes,sandbox=yes,nodeIntegration=no,webSecurity=yes"
          />
        ) : null}
        {!active || paused ? (
          <div className="scene-empty">
            <span className="scene-empty-mark"><Icon name={paused ? 'pause' : 'image'} size={36} /></span>
            <h2>{paused ? 'HTML 页面已暂停' : '收藏喜欢的 HTML 页面'}</h2>
            <p>{paused ? '动画与计时已暂停，页面和浏览位置会保留。' : '收藏 HTML 作品或网址，在这里自在浏览。'}</p>
            {paused ? <button className="scene-primary" onClick={() => setPaused(false)}><Icon name="play" size={15} />继续浏览</button> : null}
          </div>
        ) : null}
        {active && loading && !paused && !hidden ? <div className="scene-loading" role="status"><span />正在准备 HTML 页面…</div> : null}
        {guestError ? (
          <div className="scene-recovery" role="alert">
            <Icon name="warn" size={19} /><span>{guestError}</span>
            <button onClick={restart}>重新打开</button>
            <button onClick={() => { setGuestError(''); setPaused(true) }}>暂停</button>
            <button onClick={() => setGuestError('')} aria-label="收起提示"><Icon name="close" size={14} /></button>
          </div>
        ) : null}
      </div>

      <SceneToolbar pinned={showShelf || adding || !!renaming}>
          <button className={'scene-tool' + (showShelf ? ' selected' : '')} onClick={() => setShelf(!showShelf)} title="打开收藏库" aria-label="打开收藏库"><Icon name="grid" size={17} /><span>HTML 收藏</span></button>
          <span className="scene-toolbar-title">{active?.title || '我的页面'}</span>
          <div className="scene-toolbar-actions">
            {builtIn(active?.id) ? <select className="scene-quality" aria-label="HTML 画质" title="场景画质（切换后重新加载）" value={quality} onChange={event => changeQuality(event.target.value as HarborQuality)}><option value="auto">自适应画质</option><option value="low">流畅优先</option><option value="high">画质优先</option></select> : null}
            <button className="scene-tool" onClick={() => void importFiles()} disabled={busy} title="导入 HTML（自动保存副本）" aria-label="导入 HTML"><Icon name="folder" size={17} /></button>
            <button className="scene-tool" onClick={() => setAdding(true)} title="收藏网址" aria-label="收藏网址"><Icon name="plus" size={17} /></button>
            <span className="scene-toolbar-divider" />
            <button className="scene-tool" onClick={() => setPaused(!paused)} disabled={!active} title={paused ? '继续浏览' : '暂停动画并保留页面'} aria-label={paused ? '继续浏览' : '暂停页面'}><Icon name={paused ? 'play' : 'pause'} size={17} /></button>
            <button className="scene-tool" onClick={restart} disabled={!active} title="重新打开页面" aria-label="重新打开页面"><Icon name="refresh" size={17} /></button>
            <button className="scene-tool" onClick={() => setMuted(!muted)} disabled={!active} title={muted ? '开启页面声音' : '静音页面'} aria-label={muted ? '开启页面声音' : '静音页面'}><Icon name={muted ? 'mute' : 'volume'} size={17} /></button>
            <button className="scene-tool" onClick={() => void exportFile()} disabled={!active || busy} title="导出收藏" aria-label="导出收藏"><Icon name="download" size={17} /></button>
            <button className="scene-tool" onClick={() => void toggleFullscreen()} title={fullscreen ? '退出全屏 · Esc' : '全屏浏览'} aria-label={fullscreen ? '退出全屏' : '全屏浏览'}><Icon name={fullscreen ? 'restore' : 'scale'} size={17} /></button>
          </div>
      </SceneToolbar>

      {showShelf ? (
        <aside className="scene-shelf">
          <div className="scene-shelf-heading"><div><small>YOUR HTML LIBRARY</small><h2>HTML 收藏 <span>{library.items.length}</span></h2></div><button className="scene-tool" onClick={() => setShelf(false)} aria-label="收起收藏库"><Icon name="close" size={16} /></button></div>
          <div className="scene-import-actions"><button className="scene-primary" disabled={busy} onClick={() => void importFiles()}><Icon name="folder" size={15} />导入 HTML</button><button onClick={() => setAdding(true)}><Icon name="link" size={15} />收藏网址</button></div>
          <label className="scene-search"><Icon name="search" size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="寻找收藏的页面" aria-label="搜索收藏" /></label>
          <div className="scene-cards">
            {filtered.map((item, index) => (
              <div key={item.id} className={'scene-card' + (item.id === active?.id ? ' active' : '')}>
                <button className="scene-card-main" onClick={() => void choose(item)} disabled={busy}>
                  <span className="scene-card-art"><Icon name={item.kind === 'local' ? 'image' : 'link'} size={23} /><i>{String(index + 1).padStart(2, '0')}</i></span>
                  <span className="scene-card-text"><strong>{item.title}</strong><small>{item.kind === 'local' ? '本地珍藏 · 可离线' : '网页收藏'}</small><span>{item.source}</span></span>
                </button>
                <div className="scene-card-actions"><button className="scene-tool" onClick={() => { setRenaming(item); setName(item.title) }} title="重命名" aria-label={'重命名 ' + item.title}><Icon name="edit" size={14} /></button><button className="scene-tool" disabled={busy} onClick={() => void update(() => window.yuki.scenes.remove(item.id))} title="移除收藏（原文件保留）" aria-label={'移除 ' + item.title}><Icon name="trash" size={14} /></button></div>
              </div>
            ))}
            {!filtered.length ? <p className="scene-list-empty">{search ? '没有找到这个页面。' : '从一个喜欢的 HTML 页面开始。'}</p> : null}
          </div>
          <p className="scene-shelf-foot">本地页面及同目录中引用的资源会保存副本。移到下方边缘显示工具栏；暂停会保留浏览位置，离开此标签释放资源。</p>
        </aside>
      ) : null}

      {adding || renaming ? (
        <div className="scene-modal-shade" onClick={() => { if (!busy) { setAdding(false); setRenaming(null) } }}>
          <form className="scene-dialog" onSubmit={(event) => void (renaming ? rename(event) : addUrl(event))} onClick={(event) => event.stopPropagation()}>
            <div className="scene-dialog-title"><h2>{renaming ? '给页面起个名字' : '收藏一个网页'}</h2><button type="button" className="scene-tool" onClick={() => { setAdding(false); setRenaming(null) }} aria-label="关闭"><Icon name="close" size={18} /></button></div>
            {renaming ? <label>名称<input autoFocus value={name} maxLength={100} onChange={(event) => setName(event.target.value)} required /></label> : <><label>网址<input autoFocus value={address} onChange={(event) => setAddress(event.target.value)} placeholder="https://…" required /></label><label>名称（可选）<input value={siteName} onChange={(event) => setSiteName(event.target.value)} placeholder="给这扇窗一个名字" maxLength={100} /></label><p>网址会保存在收藏库中，打开时需要网络。</p></>}
            <button className="scene-primary" type="submit" disabled={busy}>{busy ? '正在保存…' : '保存收藏'}</button>
          </form>
        </div>
      ) : null}
      {error ? <div className="scene-feedback error" role="alert"><span>{error}</span><button onClick={() => setError('')} aria-label="关闭错误"><Icon name="close" size={14} /></button></div> : null}
      {notice ? <div className="scene-feedback" role="status"><Icon name="check" size={16} />{notice}</div> : null}
    </div>
  )
}

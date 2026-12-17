import React, { lazy, Suspense, useEffect, useLayoutEffect } from 'react'
import Background from './components/Background'
import EdgeTitleBar from './components/EdgeTitleBar'
import Sidebar from './components/Sidebar'
import ChatView from './components/ChatView'
import Splitter from './components/Splitter'
import Live2DPanel from './components/Live2DPanel'
import { Toasts } from './components/ui'
import { useApp, syncAudioBus } from './store/app'
import { audioBus } from './lib/audioBus'
import { faceFeed } from './live2d/faceFeed'

const CharactersView = lazy(() => import('./components/CharactersView'))
const ModelsView = lazy(() => import('./components/ModelsView'))
const SettingsView = lazy(() => import('./components/SettingsView'))
const AgentView = lazy(() => import('./components/AgentView'))
const TeachingView = lazy(() => import('./components/TeachingView'))
const StoryboardView = lazy(() => import('./components/StoryboardView'))
const SceneLibrary = lazy(() => import('./components/SceneLibrary'))
const ImmersiveLayer = lazy(() => import('./components/ImmersiveLayer'))
const CharacterEditor = lazy(() => import('./components/CharacterEditor'))

export default function App(): JSX.Element {
  const editing = useApp(s => s.editingCharacterId)
  const ready = useApp((s) => s.ready)
  const tab = useApp((s) => s.tab)
  const init = useApp((s) => s.init)
  const settings = useApp((s) => s.settings)
  const stagePanelOpen = useApp((s) => s.stagePanelOpen)
  const models = useApp((s) => s.models)
  const speaker = useApp((s) => s.activeCharacter())
  /** 摄像头是否已让给桌面挂件（主窗口隐藏时） */
  const petFaceOwner = useApp((s) => s.petFaceOwner)

  useEffect(() => {
    audioBus.bindIpc()
    void init()
  }, [init])


  useEffect(() => {
    if (settings.ui.edgeChrome === false) return
    let active: HTMLElement | null = null
    const move = (event: PointerEvent): void => {
      const panel = event.target instanceof Element ? event.target.closest<HTMLElement>('.main-area > .glass, .right-col > .glass') : null
      const rect = panel?.getBoundingClientRect()
      const atEdge = rect && Math.min(event.clientX - rect.left, rect.right - event.clientX, event.clientY - rect.top, rect.bottom - event.clientY) < 12
      const next = atEdge ? panel : null
      if (active === next) return
      active?.removeAttribute('data-edge-active'); active = next
      active?.setAttribute('data-edge-active', 'true')
    }
    document.addEventListener('pointermove', move, { passive: true })
    return () => { document.removeEventListener('pointermove', move); active?.removeAttribute('data-edge-active') }
  }, [settings.ui.edgeChrome, settings.ui.theme])

  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.ui.theme)
    document.documentElement.toggleAttribute('data-frost', settings.ui.frostedEdges !== false)
    document.documentElement.toggleAttribute('data-wallpaper', !!settings.ui.wallpaper)
    document.documentElement.setAttribute('data-motion', settings.ui.motion === false ? 'off' : 'on')
    document.documentElement.style.setProperty('--glass', String(settings.ui.glass))
    document.documentElement.style.setProperty('--font-scale', String(settings.ui.fontScale))
  }, [settings.ui.theme, settings.ui.glass, settings.ui.fontScale, settings.ui.motion, settings.ui.wallpaper, settings.ui.frostedEdges])

  useEffect(() => {
    const visibility = (): void => { document.documentElement.toggleAttribute('data-paused', document.hidden) }
    document.addEventListener('visibilitychange', visibility)
    visibility()
    return () => document.removeEventListener('visibilitychange', visibility)
  }, [])

  // 桌面挂件需要同步设置与角色信息
  useEffect(() => {
    if (!ready) return
    window.yuki.sys.pushState({
      from: 'main',
      live2d: settings.live2d,
      models,
      character: speaker
    })
  }, [ready, settings.live2d, models, speaker])

  useEffect(() => {
    return window.yuki.store.onSettingsChanged((s) => {
      const cur = useApp.getState().settings
      if (JSON.stringify(cur) !== JSON.stringify(s)) {
        useApp.setState({ settings: s })
        // 设置可能来自托盘或挂件窗口，必须把音频总线的音量/口型/桥接同步过来，
        // 否则那边改了设置这边还是旧值
        syncAudioBus(s)
      }
    })
  }, [])

  useEffect(() => {
    return window.yuki.pet.onFromPet((p: { action?: string }) => {
      if (p?.action === 'focusMain') window.yuki.win.focusMain()
      if (p?.action === 'stopVoice') audioBus.stop()
      if (p?.action === 'tapChat') {
        const st = useApp.getState()
        if (!st.generating) void st.spontaneous('tap')
      }
    })
  }, [])

  /**
   * 面捕：只要桌面挂件开着，主窗口就持续把面部数据推给挂件。
   * 以前这件事挂在 Live2D 面板里，切到别的标签页面板一卸载就断了，
   * 挂件那边收不到帧、又不敢自己开摄像头，表现就是「开了面捕模型卡住」。
   * 但主窗口被隐藏/最小化时 Chromium 会降频，推帧会变成 1~2fps，
   * 所以窗口一隐藏就**把摄像头让给挂件**（挂件自己跑满帧），恢复时再收回来。
   */
  useEffect(() => {
    const l2d = settings.live2d
    if (!l2d.petEnabled || l2d.trackMode !== 'face') return
    if (petFaceOwner) return
    let lastPush = 0
    return faceFeed.add(
      {
        onFrame: (p) => {
          if (!p) return
          const now = performance.now()
          if (now - lastPush < 30) return
          lastPush = now
          try {
            window.yuki.pet.pushFace(p)
          } catch {
            /* ignore */
          }
        }
      },
      l2d.faceMirror
    )
  }, [settings.live2d.petEnabled, settings.live2d.trackMode, settings.live2d.faceMirror, petFaceOwner])

  /** 主窗口隐藏 → 让出摄像头；重新显示 → 收回来 */
  useEffect(() => {
    const sync = (): void => {
      const hidden = document.hidden
      useApp.getState().setPetFaceOwner(hidden)
      try {
        window.yuki.pet.toPet({ kind: 'faceOwner', on: hidden })
      } catch {
        /* ignore */
      }
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('blur', sync)
    window.addEventListener('focus', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('blur', sync)
      window.removeEventListener('focus', sync)
    }
  }, [])

  // 悬浮输入框发来的消息（不抢焦点、不弹主窗口）
  useEffect(() => {
    return window.yuki.input.onSend((p) => {
      const st = useApp.getState()
      const text = (p?.text || '').trim()
      if (!text) return
      if (st.generating) {
        st.toast('正在回复中，稍等一下再发', 'err')
        return
      }
      void st.send(text)
    })
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      useApp.getState().noteActivity()
      if (e.ctrlKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        useApp.getState().setTab('settings')
      }
      // Ctrl+B 显隐角色与会话面板
      if (e.ctrlKey && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        const st = useApp.getState()
        void st.patchSettings({ ui: { ...st.settings.ui, showSidebar: st.settings.ui.showSidebar === false } })
      }
    }
    const onPointer = (): void => useApp.getState().noteActivity()
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onPointer)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onPointer)
    }
  }, [])

  // Harness 后台维护（内置版解压 / 自动更新）的结果：状态在主进程，所有页面共享，这里只负责提示一声
  useEffect(() => {
    let lastPhase = ''
    let lastAvail = ''
    return window.yuki.dsh.onUpdateState((s) => {
      const st = useApp.getState()
      if (s.phase !== lastPhase) {
        if (s.phase === 'done' && s.auto) st.toast('DeepSeek Harness 已在后台更新到 ' + s.target + '，下一个任务起生效', 'ok')
        if (s.phase === 'error' && s.auto) st.toast('Harness 自动更新没成功：' + s.message, 'err')
        if (s.phase === 'done' && s.kind === 'bundled') st.toast(s.message, 'ok')
        lastPhase = s.phase
      }
      if (s.available && s.available !== lastAvail && !s.busy && st.settings.agent.dshAutoUpdate === 'notify') {
        st.toast('DeepSeek Harness 有新版本 ' + s.available + '：到「Agent → Harness」一键更新', 'ok')
      }
      lastAvail = s.available
    })
  }, [])

  // 陪伴心跳：空闲主动搭话 / 整点报时
  useEffect(() => {
    if (!ready) return
    const t = setInterval(() => useApp.getState().companionTick(), 30000)
    return () => clearInterval(t)
  }, [ready])

  if (!ready) {
    return (
      <>
        <Background />
        <div className="app-shell" style={{ display: 'grid', placeItems: 'center' }}>
          <div className="empty-hint">
            <span className="big">YumeChat</span>
            正在唤醒...
          </div>
        </div>
      </>
    )
  }

  // 教学模式也把角色留在舞台上，陪在旁边讲课
  const showStage =
    settings.live2d.showInApp && stagePanelOpen && (tab === 'chat' || tab === 'teach')
  const showSidebar = settings.ui.showSidebar !== false
  // 沉浸模式：聊天区收起来，舞台铺满，输入框与气泡浮在舞台上
  const immersive = tab === 'chat' && showStage && !!settings.ui.immersive

  return (
    <>
      {tab !== 'scenes' && tab !== 'storyboard' ? <Background /> : null}
      <div className={'app-shell' + (settings.ui.edgeChrome !== false ? ' edge-chrome' : '') + (!settings.ui.layoutGap ? ' flush-layout' : '')}
        style={{ '--layout-gap': Math.max(0, Math.min(32, settings.ui.layoutGap || 0)) + 'px' } as React.CSSProperties}>
        <EdgeTitleBar />
        <div data-page={tab} className={'main-area' + (immersive ? ' immersive' : '')}>
          {tab === 'chat' && showSidebar && !immersive ? <Sidebar /> : null}
          {tab === 'chat' && !immersive ? <ChatView /> : null}
          <Suspense fallback={<div className="page-loading" role="status">正在载入…</div>}>
          {tab === 'characters' ? <CharactersView /> : null}
          {tab === 'models' ? <ModelsView /> : null}
          {tab === 'teach' ? <TeachingView /> : null}
          {tab === 'storyboard' ? <StoryboardView /> : null}
          {tab === 'agent' ? <AgentView /> : null}
          {tab === 'settings' ? <SettingsView /> : null}
          {tab === 'scenes' ? <SceneLibrary /> : null}
          </Suspense>
          {showStage && !immersive ? <Splitter /> : null}
          <div
            className={'right-col' + (showStage ? '' : ' collapsed') + (immersive ? ' immersive' : '')}
            style={
              showStage && !immersive
                ? { width: settings.ui.stageWidth || 420, flexBasis: settings.ui.stageWidth || 420 }
                : undefined
            }
          >
            {showStage ? <Live2DPanel /> : null}
            {immersive ? <Suspense fallback={null}><ImmersiveLayer /></Suspense> : null}
          </div>
        </div>
      </div>
      {editing && <Suspense fallback={null}><CharacterEditor /></Suspense>}
      <Toasts />
    </>
  )
}

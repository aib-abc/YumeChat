import { useEffect, useMemo, useState } from 'react'
import { useApp } from '../store/app'
import type { ChromeAction, ChromeSnapshot } from '../../../shared/chrome'

export function titleBarAction(action: ChromeAction): void {
  const s = useApp.getState()
  if (action === 'immersive') void s.patchSettings({ ui: { ...s.settings.ui, immersive: !s.settings.ui.immersive } })
  else if (action === 'minimize' || action === 'maximize' || action === 'close') window.yuki.win[action]()
  else if (action === 'dismiss') void window.yuki.win.edgeChrome(false)
  else s.setTab(action)
}

export function useTitleBarState(): { state: ChromeSnapshot; max: boolean } {
  const tab = useApp(s => s.tab)
  const generating = useApp(s => s.generating)
  const ttsOnline = useApp(s => s.ttsOnline)
  const lastLatency = useApp(s => s.lastLatency)
  const settings = useApp(s => s.settings)
  const [max, setMax] = useState(false)
  useEffect(() => {
    void window.yuki.win.isMaximized().then(setMax)
    return window.yuki.win.onState(s => setMax(s.maximized))
  }, [])
  const { ui, tts, live2d } = settings
  const state = useMemo<ChromeSnapshot>(() => ({ tab, generating, ttsOnline: !!ttsOnline, lastLatency,
    ttsEnabled: tts.enabled, streamOn: tts.enabled && tts.mode === 'v2' && tts.streamPlayback,
    petOn: live2d.petEnabled, showInApp: live2d.showInApp, immersive: ui.immersive,
    theme: ui.theme, glass: ui.glass, frostedEdges: ui.frostedEdges !== false, fontScale: ui.fontScale, motion: ui.motion !== false
  }), [tab, generating, ttsOnline, lastLatency, tts.enabled, tts.mode, tts.streamPlayback,
    live2d.petEnabled, live2d.showInApp, ui.immersive, ui.theme, ui.glass, ui.frostedEdges, ui.fontScale, ui.motion])
  return { state, max }
}

import React, { useEffect, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import TitleBarView from './components/TitleBarView'
import type { ChromeSnapshot } from '../../shared/chrome'
import './styles/index.scss'

function Header(): JSX.Element | null {
  const [state, setState] = useState<ChromeSnapshot | null>(null)
  useEffect(() => {
    const update = (s: ChromeSnapshot): void => {
      document.documentElement.dataset.theme = s.theme
      document.documentElement.toggleAttribute('data-frost', s.frostedEdges !== false)
      document.documentElement.dataset.motion = s.motion ? 'on' : 'off'
      document.documentElement.style.setProperty('--glass', String(s.glass))
      document.documentElement.style.setProperty('--font-scale', String(s.fontScale))
      setState(s)
    }
    const off = window.yuki.chrome.onSnapshot(update)
    void window.yuki.chrome.ready().then(s => { if (s) update(s) })
    return off
  }, [])
  const hasState = !!state
  // A hidden window may not get compositor frames until it is shown.
  // Notify the main process as soon as the first complete header is mounted.
  useLayoutEffect(() => {
    if (hasState) window.yuki.chrome.present()
  }, [hasState])
  return state && <TitleBarView state={state} max={false} action={window.yuki.chrome.action} />
}

document.body.classList.add('detached-header')
createRoot(document.getElementById('root')!).render(<Header />)

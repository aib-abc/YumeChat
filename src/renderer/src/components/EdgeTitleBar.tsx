import React, { useEffect, useRef, useState } from 'react'
import TitleBarView from './TitleBarView'
import { titleBarAction, useTitleBarState } from './TitleBar'
import { useApp } from '../store/app'
import type { ChromePlacement } from '../../../shared/chrome'

/** Keep the edge sensor mounted and stationary, including while the navigation is open. */
export default function EdgeTitleBar(): JSX.Element {
  const automatic = useApp(s => s.settings.ui.edgeChrome !== false)
  const { state, max } = useTitleBarState()
  const [placement, setPlacement] = useState<ChromePlacement>('hidden')
  const root = useRef<HTMLDivElement>(null)
  const requested = useRef(false)
  const generation = useRef(0)

  const change = (next: boolean, keyboard = false): void => {
    if (requested.current === next && !keyboard) return
    requested.current = next
    const version = ++generation.current
    void window.yuki.win.edgeChrome(next, keyboard).then(p => {
      if (version === generation.current) setPlacement(p)
    }).catch(() => { if (version === generation.current) setPlacement(next ? 'inline' : 'hidden') })
  }
  useEffect(() => window.yuki.chrome.onPlacement(p => {
    requested.current = p !== 'hidden'
    setPlacement(p)
  }), [])
  useEffect(() => { window.yuki.chrome.publish(state) }, [state])
  useEffect(() => window.yuki.chrome.onAction(titleBarAction), [])
  useEffect(() => {
    change(false)
    const keys = (e: KeyboardEvent): void => {
      if (!automatic) return
      if (e.key === 'F10' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault(); change(!requested.current, true)
      } else if (e.key === 'Escape' && requested.current) {
        if (document.activeElement instanceof HTMLElement && root.current?.contains(document.activeElement)) document.activeElement.blur()
        change(false)
      }
    }
    const visibility = (): void => { if (document.hidden) change(false) }
    window.addEventListener('keydown', keys)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      ++generation.current; requested.current = false
      void window.yuki.win.edgeChrome(false)
      window.removeEventListener('keydown', keys)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [automatic])

  return <>
    {automatic && <button className="edge-reveal" aria-label="展开导航栏" title="展开导航栏（F10）"
      onPointerOver={() => change(true)} onFocus={e => { if (e.target.matches(':focus-visible')) change(true, true) }}
      onClick={e => change(true, e.detail === 0)} />}
    <div ref={root} data-placement={placement} className={'edge-titlebar' + (automatic && placement === 'inline' ? ' is-open' : '')}
      onFocusCapture={e => { if (automatic && e.target.matches(':focus-visible')) change(true, true) }}>
      <TitleBarView state={state} max={max} action={titleBarAction} />
    </div>
  </>
}

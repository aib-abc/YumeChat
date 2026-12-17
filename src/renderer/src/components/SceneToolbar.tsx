import React, { useEffect, useRef, useState } from 'react'

/** The hit area stays still while the visual toolbar fades upward. Crossing the
 * webview boundary must not immediately flip :hover and start another animation. */
export default function SceneToolbar({ pinned, children }: { pinned: boolean; children: React.ReactNode }): JSX.Element {
  const [revealed, setRevealed] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const keyboardFocus = useRef(false)
  const cancel = (): void => { clearTimeout(timer.current); timer.current = undefined }
  const reveal = (): void => { cancel(); setRevealed(true) }
  const scheduleClose = (): void => {
    cancel()
    timer.current = setTimeout(() => {
      timer.current = undefined
      if (root.current?.contains(document.activeElement) && (keyboardFocus.current || document.activeElement?.tagName === 'SELECT')) return
      setRevealed(false)
    }, 320)
  }

  useEffect(() => () => { clearTimeout(timer.current) }, [])

  return <div ref={root} className={'scene-topzone' + (pinned || revealed ? ' is-open' : '')}
    onPointerEnter={reveal} onPointerLeave={scheduleClose}
    onPointerDownCapture={() => { keyboardFocus.current = false }}
    onFocusCapture={event => { keyboardFocus.current = event.target.matches(':focus-visible'); reveal() }}
    onBlurCapture={scheduleClose}
    onKeyDown={event => {
      if (event.key !== 'Escape' || pinned) return
      cancel()
      keyboardFocus.current = false
      if (document.activeElement instanceof HTMLElement && root.current?.contains(document.activeElement)) document.activeElement.blur()
      setRevealed(false)
      event.stopPropagation()
    }}>
    <button className="scene-edge-hint" type="button" aria-label="展开 HTML 工具栏" aria-expanded={pinned || revealed} onClick={reveal} />
    <div className="scene-toolbar">{children}</div>
  </div>
}

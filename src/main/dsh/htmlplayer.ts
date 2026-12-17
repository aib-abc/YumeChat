// 把浏览器端播放器（htmlplayer.js）以字符串形式打进主进程。
// @ts-ignore - Vite 的 ?raw 后缀在类型层面没有声明
import playerJs from './htmlplayer.player.js?raw'

export interface HtmlLesson {
  title: string
  /** 背景样式：default / cartoon / ink / anime / chalk */
  theme?: string
  segments: {
    section: string
    heading?: string
    lines?: string[]
    formulas?: string[]
    /** 公式逐步变形：每一帧 {tex, note?} */
    steps?: { tex: string; note?: string }[]
    figure?: unknown
    dur: number
  }[]
}

export function buildHtmlPlayer(data: HtmlLesson): string {
  const json = JSON.stringify(data)
  const head =
    '<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:#05070f;overflow:hidden}canvas{display:block}</style></head><body><canvas id="c" width="1280" height="720"></canvas>'
  return (
    head +
    '<script>window.__DATA=' +
    json +
    ';</script><script>' +
    String(playerJs) +
    '</script></body></html>'
  )
}

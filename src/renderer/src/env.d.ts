/// <reference types="vite/client" />
import type { YukiApi } from '../../preload'

declare global {
  namespace JSX {
    interface IntrinsicElements {
      /** Electron <webview>：Agent 页内嵌 Harness 官方界面用（主进程 guardWebviews 只放行本机地址） */
      webview: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        src?: string
        partition?: string
        allowpopups?: string
        webpreferences?: string
      }
    }
  }
  interface Window {
    yuki: YukiApi
    Live2DCubismCore?: unknown
    Live2D?: unknown
  }
}

export {}

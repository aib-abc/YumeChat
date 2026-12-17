export type ChromePlacement = 'hidden' | 'floating' | 'inline'
export const CHROME_TABS = ['chat', 'teach', 'storyboard', 'characters', 'models', 'agent', 'scenes', 'settings'] as const
export type ChromeTab = typeof CHROME_TABS[number]
export type ChromeAction = ChromeTab | 'immersive' | 'minimize' | 'maximize' | 'close' | 'dismiss'
/** Only presentation state crosses into the navigation window; never credentials or conversations. */
export interface ChromeSnapshot {
  tab: ChromeTab
  generating: boolean
  ttsOnline: boolean
  ttsEnabled: boolean
  streamOn: boolean
  petOn: boolean
  lastLatency: number
  showInApp: boolean
  immersive: boolean
  theme: string
  glass: number
  frostedEdges: boolean
  fontScale: number
  motion: boolean
}

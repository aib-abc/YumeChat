/**
 * 全局快捷键：校验、按键事件 → accelerator 字符串、常用预设。
 * 主进程（注册 globalShortcut）和渲染层（录入界面）共用同一套规则，
 * 免得「界面说能用、主进程一注册就抛 conversion failure」。
 */

const MODIFIERS = [
  'command',
  'cmd',
  'control',
  'ctrl',
  'commandorcontrol',
  'cmdorctrl',
  'alt',
  'option',
  'altgr',
  'shift',
  'super',
  'meta'
]

/** 允许作为「主键」的具名键 */
const KEY_NAMES = [
  'plus',
  'space',
  'tab',
  'capslock',
  'numlock',
  'scrolllock',
  'backspace',
  'delete',
  'insert',
  'return',
  'enter',
  'up',
  'down',
  'left',
  'right',
  'home',
  'end',
  'pageup',
  'pagedown',
  'escape',
  'esc',
  'printscreen',
  'num0',
  'num1',
  'num2',
  'num3',
  'num4',
  'num5',
  'num6',
  'num7',
  'num8',
  'num9',
  'numdec',
  'numadd',
  'numsub',
  'nummult',
  'numdiv',
  'medianexttrack',
  'mediaprevioustrack',
  'mediastop',
  'mediaplaypause'
]

/**
 * 判断一个 Electron accelerator 字符串是否可用。
 * 必须「至少一个修饰键 + 一个主键」，否则 `globalShortcut.register('Alt')` 会抛
 * 「Error processing argument at index 0, conversion failure from Alt」这种看不懂的错。
 * 单个字母/数字/空格本身是合法的全局快捷键（会全局抢占那个键），单独给出 warn 标记。
 */
export function checkAccelerator(input: unknown): { ok: boolean; reason?: string; warn?: string } {
  const raw = String(input ?? '').trim()
  if (!raw) return { ok: false, reason: 'empty' }
  const parts = raw.split('+').map((p) => p.trim()).filter(Boolean)
  let hasMod = false
  let hasKey = false
  for (const p of parts) {
    const low = p.toLowerCase()
    if (MODIFIERS.includes(low)) {
      hasMod = true
      continue
    }
    const isF = /^f([1-9]|1\d|2[0-4])$/.test(low)
    const isChar = /^[a-z0-9]$/.test(low) || /^[`~!@#$%^&*()\-_=[\]{}\\|;:'",.<>/?]$/.test(p)
    if (isF || isChar || KEY_NAMES.includes(low)) {
      hasKey = true
      continue
    }
    return { ok: false, reason: '不认识的主键：' + p }
  }
  if (!hasKey) return { ok: false, reason: '缺少主键，例如 Alt+Shift+X' }
  if (!hasMod) {
    return {
      ok: true,
      warn: '没有修饰键，这个键会被全局抢占（在别的软件里按它也会唤起），建议加 Alt 或 Ctrl'
    }
  }
  return { ok: true }
}

const CODE_KEYS: Record<string, string> = {
  Space: 'Space',
  Escape: 'Escape',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`'
}

/** 把一个 keydown 事件转成 Electron accelerator；返回 '' 表示「这个键不能当主键」 */
export function keyEventToAccelerator(e: {
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
  key: string
  code?: string
}): string {
  const k = e.key
  if (k === 'Control' || k === 'Alt' || k === 'Shift' || k === 'Meta') return ''
  const mods: string[] = []
  if (e.ctrlKey) mods.push('Ctrl')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')
  if (e.metaKey) mods.push('Super')

  let main = ''
  if (/^F([1-9]|1\d|2[0-4])$/.test(k)) main = k
  else if (k === ' ') main = 'Space'
  else if (/^[a-zA-Z]$/.test(k)) main = k.toUpperCase()
  else if (/^[0-9]$/.test(k)) main = k
  else if (CODE_KEYS[k]) main = CODE_KEYS[k]
  else if (e.code && /^Numpad[0-9]$/.test(e.code)) main = 'num' + e.code.slice(-1)
  else if (e.code && CODE_KEYS[e.code]) main = CODE_KEYS[e.code]
  else if (k.length === 1) main = k
  if (!main) return ''
  return [...mods, main].join('+')
}

/** 界面上的常用预设（按用户习惯排：先空格系，再字母系） */
export const SHORTCUT_PRESETS: { label: string; value: string; hint?: string }[] = [
  { label: 'Alt+Shift+Space', value: 'Alt+Shift+Space' },
  { label: 'Ctrl+Alt+Space', value: 'Ctrl+Alt+Space' },
  { label: 'Alt+Space', value: 'Alt+Space' },
  { label: 'Ctrl+Space', value: 'Ctrl+Space' },
  { label: 'Alt+Shift+A', value: 'Alt+Shift+A' },
  { label: 'Ctrl+Alt+A', value: 'Ctrl+Alt+A' },
  { label: 'Alt+Shift+Q', value: 'Alt+Shift+Q' },
  { label: 'Alt+Shift+1', value: 'Alt+Shift+1' },
  { label: 'Ctrl+Alt+1', value: 'Ctrl+Alt+1' },
  { label: 'Alt+F2', value: 'Alt+F2' },
  { label: 'F2', value: 'F2', hint: '单键会全局抢占 F2' },
  { label: 'Space', value: 'Space', hint: '单键会全局抢占空格，打字会受影响' },
  { label: 'A', value: 'A', hint: '单键会全局抢占字母 A' },
  { label: '1', value: '1', hint: '单键会全局抢占数字 1' }
]
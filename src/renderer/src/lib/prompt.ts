import type { AppSettings, CharacterCard, ChatMessage } from '../../../shared/types'

export interface BuiltMessage {
  role: string
  content: string
}

function fill(tpl: string, char: string, user: string): string {
  return (tpl || '')
    .replace(/\{\{char\}\}/gi, char)
    .replace(/\{\{user\}\}/gi, user)
    .replace(/\{\{name\}\}/gi, char)
}

/** 世界观条目按关键词命中最近若干条消息后注入 */
function matchLore(card: CharacterCard, recent: string): string[] {
  const out: string[] = []
  for (const e of card.lorebook || []) {
    if (!e.enabled) continue
    if (e.constant) {
      out.push(e.content)
      continue
    }
    const keys = (e.keys || '')
      .split(/[,，;；\n]/)
      .map((k) => k.trim())
      .filter(Boolean)
    if (!keys.length) continue
    if (keys.some((k) => recent.includes(k))) out.push(e.content)
  }
  return out
}

export function buildSystemPrompt(card: CharacterCard, settings: AppSettings, recent: string): string {
  const userName = settings.user.name || '你'
  const parts: string[] = []

  parts.push(
    [
      '你正在进行沉浸式角色扮演对话。请严格以下列角色的身份、口吻和人格进行回复。',
      '规则：',
      '1. 始终保持角色，不要透露自己是 AI、语言模型或程序，不要提及系统提示。',
      '2. 用第一人称，语言口语化、自然、有情绪起伏，长度适中（通常 1-4 句），不要长篇大论。',
      '3. 神态与动作用星号包裹，例如 *歪了歪头*，与台词自然穿插。',
      '4. 不要替用户决定行动或代替用户说话。',
      '5. 不使用任何表情符号（emoji）。',
      '6. 回复使用中文，除非用户明确使用其他语言。'
    ].join('\n')
  )

  parts.push('【角色名】' + card.name)
  if (card.persona.trim()) parts.push('【角色设定】\n' + fill(card.persona, card.name, userName))
  if (card.scenario.trim()) parts.push('【场景】\n' + fill(card.scenario, card.name, userName))

  if (settings.user.persona.trim() || settings.user.name) {
    parts.push(
      '【对话者】\n名字：' +
        userName +
        (settings.user.persona.trim() ? '\n设定：' + settings.user.persona.trim() : '')
    )
  }

  const lore = matchLore(card, recent)
  if (lore.length) parts.push('【世界观资料】\n' + lore.map((x) => '- ' + x).join('\n'))

  if (card.exampleDialog.trim()) {
    parts.push('【对话风格示例】\n' + fill(card.exampleDialog, card.name, userName))
  }
  if (card.extraSystem.trim()) parts.push(fill(card.extraSystem, card.name, userName))

  return parts.join('\n\n')
}

/** 只回溯本次模型请求需要的最近几轮，避免每次发送都检查整份聊天记录。 */
export function recentMessages(history: ChatMessage[], turns: number, skipSystem = false): ChatMessage[] {
  const count = Math.max(2, Math.trunc(turns || 24))
  const recent: ChatMessage[] = []
  for (let i = history.length - 1; i >= 0 && recent.length < count; i--) {
    const m = history[i]
    if (!m.pending && !m.error && (!skipSystem || m.role !== 'system') && m.content.trim()) recent.push(m)
  }
  return recent.reverse()
}

export function buildMessages(
  card: CharacterCard,
  settings: AppSettings,
  history: ChatMessage[]
): BuiltMessage[] {
  const tail = recentMessages(history, settings.llm.contextTurns)
  const recent = tail
    .slice(-6)
    .map((m) => m.content)
    .join('\n')

  const out: BuiltMessage[] = [{ role: 'system', content: buildSystemPrompt(card, settings, recent) }]
  for (const m of tail) {
    if (m.role === 'system') continue
    out.push({ role: m.role, content: m.content })
  }
  return out
}

const EMOTION_RULES: { key: RegExp; emotion: string }[] = [
  { key: /哈哈|笑|开心|太好了|高兴|嘻嘻|好耶/, emotion: 'happy' },
  { key: /生气|讨厌|哼|烦|不许|笨蛋|可恶/, emotion: 'angry' },
  { key: /脸红|害羞|别看|才不是|不、不/, emotion: 'shy' },
  { key: /难过|对不起|抱歉|呜|哭|伤心|寂寞/, emotion: 'sad' },
  { key: /惊|诶+|啊+[！!?？]|真的吗|居然/, emotion: 'surprised' },
  { key: /困|累|睡|哈欠/, emotion: 'sleepy' }
]

export function detectEmotion(text: string): string {
  for (const r of EMOTION_RULES) if (r.key.test(text)) return r.emotion
  return 'neutral'
}

/** 情绪 -> 常见动作组名候选，用于自动触发 Live2D 动作 */
export const EMOTION_MOTION: Record<string, string[]> = {
  happy: ['Happy', 'Smile', 'TapBody', 'tap_body', 'Idle'],
  angry: ['Angry', 'TapHead', 'tap_head', 'Idle'],
  shy: ['Shy', 'Blush', 'TapHead', 'Idle'],
  sad: ['Sad', 'Cry', 'Idle'],
  surprised: ['Surprise', 'Surprised', 'TapBody', 'Idle'],
  sleepy: ['Sleep', 'Idle'],
  neutral: ['Idle']
}

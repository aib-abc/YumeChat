import type { Live2DBinding, MotionMapRule } from '../../../shared/types'

// ---------------------------------------------------------------------------
// 文本 → 动作 / 表情 的映射
//
// 规则里存的是「语义类型 + 关键词」，运行时再从当前模型的动作组里挑一个真的存在的。
// 这样同一份默认规则在 Hiyori、Rem、自制模型上都能用，不会因为动作组叫法不同而失效。
// ---------------------------------------------------------------------------

/** 语义类型 -> 动作组候选名（大小写、中英日都覆盖） */
export const KIND_GROUPS: Record<string, string[]> = {
  happy: ['happy', 'smile', 'fun', 'joy', '笑', '嬉', '喜', 'niko', 'ニコ'],
  angry: ['angry', 'anger', 'mad', '怒', '生气', 'pui'],
  shy: ['shy', 'blush', 'embarrass', '照', '恥', '照れ', '害羞'],
  sad: ['sad', 'cry', 'sorrow', '泣', '悲', '难过'],
  surprised: ['surprise', 'surprised', 'shock', '惊', 'ビックリ', 'びっくり'],
  sleepy: ['sleep', 'sleepy', 'doze', '眠', '寝', '困'],
  tap: ['tap', 'touch', 'poke', '戳', '触'],
  taphead: ['taphead', 'tap_head', 'head', '头', '頭'],
  tapbody: ['tapbody', 'tap_body', 'body', '身体', '体'],
  nod: ['nod', '点头', 'うなず'],
  shake: ['shake', '摇头', '摇头'],
  idle: ['idle', 'standby', '待機', '待机']
}

/** 语义类型 -> 表情候选名 */
export const KIND_EXPRESSIONS: Record<string, string[]> = {
  happy: ['happy', 'smile', 'joy', '笑', '喜', 'ニコ'],
  angry: ['angry', 'anger', '怒', '生气'],
  shy: ['shy', 'blush', '照', '恥', '害羞'],
  sad: ['sad', 'cry', '泣', '悲'],
  surprised: ['surprise', 'shock', '惊', 'ビックリ'],
  sleepy: ['sleep', 'sleepy', '眠', '困'],
  neutral: ['normal', 'default', '普通', '通常']
}

/** 内置默认关键词（用户可在界面里改） */
export const DEFAULT_RULES: MotionMapRule[] = [
  { id: 'm-happy', keywords: '开心,高兴,笑,哈哈,太好了,好耶,嘻嘻,happy,smile', kind: 'happy', motion: '', expression: '', enabled: true },
  { id: 'm-angry', keywords: '生气,讨厌,哼,烦,笨蛋,可恶,angry', kind: 'angry', motion: '', expression: '', enabled: true },
  { id: 'm-shy', keywords: '害羞,脸红,才不是,别看,不好意思,shy,blush', kind: 'shy', motion: '', expression: '', enabled: true },
  { id: 'm-sad', keywords: '难过,对不起,抱歉,呜,哭,伤心,寂寞,sad,cry', kind: 'sad', motion: '', expression: '', enabled: true },
  { id: 'm-surprise', keywords: '惊,诶,诶诶,真的吗,居然,surprise', kind: 'surprised', motion: '', expression: '', enabled: true },
  { id: 'm-sleepy', keywords: '困,累了,睡,哈欠,sleepy', kind: 'sleepy', motion: '', expression: '', enabled: true },
  { id: 'm-nod', keywords: '点头,嗯,同意,好的,nod', kind: 'nod', motion: '', expression: '', enabled: true },
  { id: 'm-shake', keywords: '摇头,不要,不行,拒绝,shake', kind: 'shake', motion: '', expression: '', enabled: true }
]

/** 在候选名里挑一个模型真的有的动作组 */
function pickGroup(kind: string, motions: string[]): string {
  const cands = KIND_GROUPS[kind] || [kind]
  for (const c of cands) {
    const hit = motions.find((m) => m.toLowerCase() === c.toLowerCase())
    if (hit) return hit
  }
  for (const c of cands) {
    const hit = motions.find((m) => m.toLowerCase().includes(c.toLowerCase()))
    if (hit) return hit
  }
  return ''
}

function pickExpression(kind: string, expressions: string[]): string {
  const cands = KIND_EXPRESSIONS[kind] || [kind]
  for (const c of cands) {
    const hit = expressions.find((m) => m.toLowerCase() === c.toLowerCase())
    if (hit) return hit
  }
  for (const c of cands) {
    const hit = expressions.find((m) => m.toLowerCase().includes(c.toLowerCase()))
    if (hit) return hit
  }
  return ''
}

export interface MotionHit {
  ruleId: string
  kind: string
  group: string
  expression: string
  keyword: string
}

/**
 * 在一段文本里找匹配的规则。
 * 返回按「关键词出现位置」排序的命中列表，位置越靠前越优先。
 * 注意：命中但当前模型没有对应动作组时也会返回（group/expression 为空），
 * 这样调用方可以按 kind 做「兜底但稳定」的动作选择。
 */
export function matchMotionMap(
  text: string,
  rules: MotionMapRule[],
  motions: string[],
  expressions: string[]
): MotionHit[] {
  const t = (text || '').toLowerCase()
  if (!t) return []
  const hits: { hit: MotionHit; at: number }[] = []
  for (const r of rules) {
    if (!r.enabled) continue
    const keys = (r.keywords || '')
      .split(/[,，;；\s]+/)
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean)
    if (!keys.length) continue
    let best = -1
    let bestKey = ''
    for (const k of keys) {
      const i = t.indexOf(k)
      if (i < 0) continue
      if (best < 0 || i < best) {
        best = i
        bestKey = k
      }
    }
    if (best < 0) continue
    const group = r.motion || pickGroup(r.kind, motions)
    const expression = r.expression || pickExpression(r.kind, expressions)
    hits.push({ hit: { ruleId: r.id, kind: r.kind, group, expression, keyword: bestKey }, at: best })
  }
  return hits.sort((a, b) => a.at - b.at).map((x) => x.hit)
}

/**
 * 按当前模型的动作组 / 表情名生成一份默认映射：
 * 模型里有的语义类型用内置关键词，模型里没有的语义类型跳过；
 * 另外把模型独有的动作组也做成规则，关键词就是动作组名本身。
 */
export function buildDefaultMap(motions: string[], expressions: string[]): MotionMapRule[] {
  const out: MotionMapRule[] = []
  const used = new Set<string>()
  for (const r of DEFAULT_RULES) {
    const g = pickGroup(r.kind, motions)
    const e = pickExpression(r.kind, expressions)
    if (!g && !e) continue
    if (g) used.add(g.toLowerCase())
    out.push({ ...r, motion: g, expression: e })
  }
  // 模型独有动作：用动作组名当关键词，方便用户直接打字触发
  for (const g of motions) {
    if (used.has(g.toLowerCase())) continue
    if (/^(idle|start|new_msg|random|mouth)$/i.test(g)) continue
    out.push({
      id: 'auto-' + g.replace(/[^\w]+/g, '-').toLowerCase(),
      keywords: g.replace(/([a-z])([A-Z])/g, '$1,$2'),
      kind: g,
      motion: g,
      expression: '',
      enabled: true
    })
  }
  return out
}

/** 从点击绑定里也能复用同一套语义（保留给后续扩展） */
export function bindingFor(area: string, bindings: Live2DBinding[]): Live2DBinding | undefined {
  return bindings.find((b) => b.hitArea?.toLowerCase() === area.toLowerCase())
}
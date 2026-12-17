export type Subject = 'math' | 'physics'
export interface Scene {
  s: number
  x: number
  t: number
}
export interface Step extends Scene {
  title: string
  text: string
  label: string
}

const math = (s: number, x: number): Scene => ({ s, x, t: 0 })
const physics = (t: number): Scene => ({ s: 3, x: 1, t })

export const lessons = {
  math: {
    name: '存在型不等式', subject: '数学', duration: '06:33',
    premise: '已知 a > 0，x ∈ [−1, 2]。令 u = ln a − x，若存在 x 使 eᵘ ≤ 1 + (e² − 1)u / 2，求 a 的范围。',
    steps: [
      { ...math(3, -1), label: '转化', title: '把“存在”变成一次覆盖', text: '指数曲线严格凸，与这条直线交于 u = 0 和 2。两交点之间曲线不高于直线，因此只需满足 0 ≤ u ≤ 2。记 s = ln a，等价于 x ≤ s ≤ x + 2。' },
      { ...math(3, 1), label: '尝试', title: '一次没盖住，还可以换一个 x', text: '固定 s = 3。取 x = −1 会错过目标，但移动到 x = 1，区间 [1, 3] 的右端点就盖住了它。找到一个就够。' },
      { ...math(4, 2), label: '边界', title: '右端点最多能到哪里？', text: 'x 最大为 2，最右只能盖到 4。此时 u = 2，两边相等，边界也算。最左则可以盖到 −1。' },
      { ...math(4.1, 2), label: '结论', title: '合并所有窗口，再换回 a', text: '窗口连续移动，覆盖范围是 [−1, 4]。例如 s = 4.1，无论怎么选都不行。指数函数严格递增，所以 a ∈ [1/e, e⁴]。' }
    ]
  },
  physics: {
    name: '双滑块与木板', subject: '物理', duration: '10:34',
    premise: '取向右为正。B、A 初速度分别为 +3、−3 m/s，木板 P 初始静止。两块恰好在三者同速时相遇，求初始间距。',
    steps: [
      { ...physics(0), label: '出发', title: '先看两个滑块怎样靠近', text: '开始时 B 向右、A 向左，靠近速度为 6 m/s。第一段 B、A、P 的加速度分别是 −5、+5、+2.5 m/s²。' },
      { ...physics(0.4), label: '同速', title: 'B 先追上木板的速度', text: '解 3 − 5t = 2.5t，得到 t = 0.4 s。B 和板同速向右，随后一起以 −5/3 m/s² 减速，A 的加速度仍为 +5 m/s²。' },
      { ...physics(0.6), label: '掉头', title: '对地静止，仍相对木板滑动', text: 'A 对地速度变为零，板却仍以 2/3 m/s 向右。用 A 的速度减去板的速度，结果为负，说明 A 相对板向左滑。' },
      { ...physics(0.65), label: '辨向', title: '都向右，仍在靠近', text: 'A 已向右运动，但速度只有 0.25 m/s，仍慢于木板和 B。注意比较的是相对速度，不能只看各自对地的方向。' },
      { ...physics(0.7), label: '相遇', title: '用速度图下的面积求初始距离', text: '三者此时都为 0.5 m/s。两块靠近的距离等于速度差曲线下的面积，分段相加得 (6 + 2) × 0.4 / 2 + 2 × 0.3 / 2 = 1.9 m。' }
    ]
  }
} satisfies Record<Subject, { name: string; subject: string; duration: string; premise: string; steps: Step[] }>

export function interval({ s, x }: Scene) {
  const u = Math.round((s - x) * 1000) / 1000
  return { u, inside: u >= 0 && u <= 2, possible: s >= -1 && s <= 4 }
}

// Locations are measured at the facing edges of the blocks, in metres.
export function motion(t: number) {
  const first = Math.min(t, 0.4)
  const later = Math.max(0, t - 0.4)
  const shared = later - 5 * later ** 2 / 6
  const P = 1.25 * first ** 2 + shared
  const B = 3 * first - 2.5 * first ** 2 + shared
  const A = 1.9 - 3 * t + 2.5 * t ** 2
  const vP = 2.5 * first - 5 * later / 3
  const vB = 3 - 5 * first - 5 * later / 3
  const vA = -3 + 5 * t
  return { P, B, A, vP, vB, vA, gap: Math.max(0, A - B), relative: vA - vP }
}

export interface Quiz {
  question: string
  options: string[]
  answer: number
  hint: string
  explanation: string
  scene: Scene
}
export const questions: Record<Subject, Quiz[]> = {
  math: [
    { question: '当 ln a = 3 时，下面哪个 x 能使不等式成立？', options: ['−1', '0', '1', '3'], answer: 2, scene: math(3, 1),
      hint: '先排除不在 [−1, 2] 中的 x，再检查 x + 2。', explanation: '取 x = 1，得到 u = 3 − 1 = 2，恰好满足等号。x = 3 超过了取值上限。' },
    { question: '只改变 ln a 的值。以下哪一个值无法被任何窗口盖住？', options: ['−1', '0.5', '4', '4.1'], answer: 3, scene: math(4.1, 2),
      hint: '令窗口的左端点尽可能靠右。', explanation: 'x 最大为 2，因此 x + 2 ≤ 4。目标 4.1 超出所有窗口的并集。' },
    { question: '若 a = 1/e，可行的 x 有多少个？', options: ['0 个', '1 个', '2 个', '无穷多个'], answer: 1, scene: math(-1, -1),
      hint: '把 a 换成 s，再考虑最左端点。', explanation: 's = −1，要让 x ≤ −1 且 x ≥ −1，只有 x = −1 可行。' }
  ],
  physics: [
    { question: '在 0.6 s 这一刻，滑块 A 相对木板的运动方向是什么？', options: ['向左', '向右', '相对静止', '条件不足'], answer: 0, scene: physics(0.6),
      hint: '分别读出 A 和 P 的速度，计算 vA − vP。', explanation: 'A 对地静止，木板仍向右运动。A 相对板的速度是 −2/3 m/s，方向向左。' },
    { question: '从出发到 B 首次与木板同速，两块共靠近了多远？', options: ['0.3 m', '1.0 m', '1.6 m', '1.9 m'], answer: 2, scene: physics(0.4),
      hint: '取两块靠近速度的平均值，乘以第一段时间。', explanation: '第一段历时 0.4 s，靠近速度从 6 m/s 匀减到 2 m/s，所以距离是 (6 + 2) × 0.4 / 2 = 1.6 m。' },
    { question: '在 0.65 s 时，A 相对地面的速度是多少？', options: ['−0.25 m/s', '0', '0.25 m/s', '0.50 m/s'], answer: 2, scene: physics(0.65),
      hint: 'A 的加速度始终为 +5 m/s²。', explanation: 'vA = −3 + 5 × 0.65 = +0.25 m/s，它已经向右运动。' }
  ]
}

export function quizPrompt(subject: Subject, goal: string) {
  const lesson = lessons[subject]
  return [
    { role: 'system', content: '你是中文数理老师。基于给定模型设计一道可通过操作验证的原创单项选择题，题干自足。验算确保四项中仅有一个正确答案。不得修改模型参数范围。只返回 JSON，禁止代码、HTML、Markdown 和选项字母前缀。格式为 {"question":"题干","options":["项1","项2","项3","项4"],"answer":0,"hint":"不泄露答案的提示","explanation":"简明推导","scene":' +
      (subject === 'math' ? '{"s":3,"x":1}}。s = ln a 取 [−2,5]，x 取 [−1,2]，保留至多两位小数。' : '{"t":0.4}}。t 取 [0,0.7] 秒，保留至多三位小数。') +
      'answer 为正确选项从 0 开始的整数下标，scene 给出复盘演示所需的数值。' },
    { role: 'user', content: [lesson.premise, ...lesson.steps.map(s => s.text), '出题侧重点：' + (goal.trim().slice(0, 140) || '理解并迁移应用')].join('\n') }
  ]
}

export function parseQuiz(raw: string, subject: Subject): Quiz | null {
  if (!raw || raw.length > 10000) return null
  try {
    const item = JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/, ''))
    const text = (s: unknown, max = 320) => typeof s === 'string' && s.trim().length > 0 && s.length <= max
    const valid = (v: unknown, min: number, max: number, scale: number) =>
      typeof v === 'number' && v >= min && v <= max && Math.abs(v * scale - Math.round(v * scale)) < 1e-8
    if (!text(item.question) || !text(item.explanation, 800) || !text(item.hint) ||
        !Array.isArray(item.options) || item.options.length !== 4 || !item.options.every((v: unknown) => text(v, 150)) ||
        new Set(item.options.map((v: string) => v.trim())).size !== 4 || !Number.isInteger(item.answer) || item.answer < 0 || item.answer > 3) return null
    const { s, x, t } = item.scene
    if (subject === 'math' ? !valid(s, -2, 5, 100) || !valid(x, -1, 2, 100) : !valid(t, 0, 0.7, 1000)) return null
    return { question: item.question, options: item.options, answer: item.answer, hint: item.hint, explanation: item.explanation,
      scene: subject === 'math' ? math(s, x) : physics(t) }
  } catch { return null }
}

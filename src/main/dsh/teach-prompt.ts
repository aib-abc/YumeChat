/**
 * 教学脚本提示词。
 *
 * 写给「能力不如 Claude 的模型」也能稳定出好片子的版本，几条原则：
 *  1. 优先级明确：所选讲法 / skill 放在最前面并声明「最高优先级」，通用规则只做兜底；
 *     以前讲法只有一句话，埋在四十条通用规则中间，模型几乎感觉不到它（用户反馈「风格没生效」）。
 *  2. 规则只有一套：字数、段数、行数统一一个标准（以前 16 字 / 22 字、2 行 / 3 行、4~8 段 / 6~9 段互相打架）。
 *  3. 告诉模型画面是怎么排的：它知道有图时右栏只有 16 字宽，才会主动少写字。
 *  4. 工具箱不按学科藏起来：所有图形都给（数学题也能用流程 / 对照表），只是按学科排推荐顺序。
 *  5. 给一份完整的范例 JSON 和一张自检表：弱模型最需要「照着做」的样子。
 */
import { findSkill } from '../../shared/skills'
import type { TeachProject } from '../../shared/types'

const F = String.fromCharCode(96, 96, 96)

export type Subject = 'math' | 'japanese' | 'english' | 'science' | 'humanities' | 'general'

/** 从题目与所选讲法猜学科：提示词要按学科换范例和推荐图形 */
export function detectSubject(text: string, skillId: string): Subject {
  const s = String(text || '')
  const has = (re: RegExp): boolean => re.test(s)
  if (has(/日语|日文|日本語|助词|助詞|格助词|敬语|敬語|假名|平假名|片假名|五十音|动词变形|文法|[ぁ-んァ-ン]{2,}/)) return 'japanese'
  if (has(/英语|英文|English|时态|从句|单词|grammar|vocabulary/i)) return 'english'
  if (has(/导数|积分|函数|方程|不等式|三角|数列|向量|椭圆|双曲线|抛物线|概率|几何|数学|极值|单调/)) return 'math'
  if (has(/物理|化学|生物|力学|电路|化学式|细胞|基因|光合|牛顿|反应|实验|速度|加速度|能量/)) return 'science'
  if (has(/历史|语文|地理|政治|文言文|作文|朝代|战争|条约|诗歌|小说/)) return 'humanities'
  if (skillId === 'coach' || skillId === 'visual') return 'math'
  if (skillId === 'language' || skillId === 'contrast') return 'japanese'
  return 'general'
}

const ROLE: Record<Subject, string> = {
  math: '你是一位擅长「数形结合」的高中数学老师，正在为一段动画讲解写脚本：形要动起来，式子要一步一步变过来。',
  japanese:
    '你是一位日语语法老师，正在为一段日语讲解动画写脚本。你讲语法不靠背条文，而是把句子摆出来、把关系画出来，让学生一眼看到「这个助词在句子里干什么」。',
  english: '你是一位英语老师，正在为一段英语讲解动画写脚本。用图示把句子结构、时态关系摆清楚。',
  science: '你是一位理科老师，正在为一段科普动画写脚本。先给现象和直觉，再给原理，画面持续演示过程。',
  humanities: '你是一位文史老师，正在为一段讲解动画写脚本。用时间轴、关系图、对比卡片把脉络讲清楚。',
  general: '你是一位擅长把复杂知识讲清楚的老师，正在为一段讲解动画写脚本（不限学科）。'
}

const SUBJECT_NAME: Record<Subject, string> = {
  math: '数学',
  japanese: '日语',
  english: '英语',
  science: '理科',
  humanities: '文史',
  general: '通用'
}

/* ------------------------------------------------------------------ 工具箱 */
interface Tool {
  kind: string
  use: string
  json: string
}

const TOOLS: Record<string, Tool> = {
  axes: {
    kind: 'axes',
    use: '函数图像、单调性、极值、零点、切线、含参讨论。配 motion 才会「动」：一个点沿曲线滑动并带切线；含参时曲线随参数实时重画。',
    json: '{"kind":"axes","xRange":[-3,3],"yRange":[-4,4],"functions":["x**3-3*x"],"points":[[1,-2,"极小值"]],"motion":{"from":-2.2,"to":2.2,"loop":true,"readout":true}}  ← 含参：{"functions":["x**2-2*a*x"],"motion":{"param":"a","from":-1,"to":2}}'
  },
  ellipse: {
    kind: 'ellipse',
    use: '椭圆、焦点、弦。points 用坐标，chords 用参数角。',
    json: '{"kind":"ellipse","a":2,"b":1.732,"chords":[[0.6,2.2]],"points":[[2,0,"A"]]}'
  },
  sentence: {
    kind: 'sentence',
    use: '把一个例句拆成成分摆成一行，关键词高亮、上方标角色——讲助词 / 句型的主力图。',
    json: '{"kind":"sentence","tokens":[{"t":"雨","role":"原因"},{"t":"で","hl":true,"role":"原因格"},{"t":"試合が","role":"主体"},{"t":"中止になった","role":"结果"}],"caption":"で：客观原因 → 结果"}'
  },
  table: {
    kind: 'table',
    use: '两到三个易混点的对照（作用 / 例句 / 语感），最多 4 列 × 5 行，单元格 ≤ 12 字。',
    json: '{"kind":"table","columns":["","で","に"],"rows":[["表示","原因·手段","心理的起因"],["例句","風邪で休む","音に驚く"]]}'
  },
  cards: {
    kind: 'cards',
    use: '2 到 3 个并列概念 / 结论，每张卡一个标题 + 2~4 条短句。',
    json: '{"kind":"cards","items":[{"title":"が","lines":["新信息","焦点在它"]},{"title":"は","lines":["已知话题","后面是说明"]}]}'
  },
  flow: {
    kind: 'flow',
    use: '判定流程、解题步骤、因果链，3 到 5 步，每步 ≤ 16 字，最后一步是结论（会高亮）。',
    json: '{"kind":"flow","steps":["先找动词","动词要求什么角色？","选对应的格助词"]}'
  },
  arrows: {
    kind: 'arrows',
    use: '谁指向谁：动作的方向、修饰关系、力的作用、人物关系。节点 2~6 个，坐标 0~1（y 越大越靠上）。',
    json: '{"kind":"arrows","nodes":[{"id":"私","x":0.15,"y":0.3},{"id":"学校","x":0.85,"y":0.3},{"id":"行く","x":0.5,"y":0.8}],"edges":[{"from":"私","to":"行く","label":"が"},{"from":"学校","to":"行く","label":"に"}],"caption":"に：动作的终点"}'
  },
  panels: {
    kind: 'panels',
    use: '信息图四格：一组用法并排（每格 编号标题 + 假名 + 例句 + 释义 + 线稿 + 总结）。art 只能是 road / cross / bridge / loop / box 或留空。',
    json: '{"kind":"panels","subtitle":"場所 + を + 移動動詞","panels":[{"no":1,"title":"走过道路","kana":"みち あるく","jp":"道を歩く。","gloss":"沿着路走","art":"road","summary":"经过的路线"},{"no":2,"title":"过桥","kana":"はし わたる","jp":"橋を渡る。","gloss":"从桥上过去","art":"bridge","summary":"穿越的场所"}]}'
  },
  timeline: {
    kind: 'timeline',
    use: '先后顺序：历史事件、实验过程、故事情节，3~6 个节点，label ≤ 6 字，note ≤ 14 字。',
    json: '{"kind":"timeline","events":[{"label":"第一步","note":"加热到沸腾"},{"label":"第二步","note":"冷却后结晶"}]}'
  },
  bars: {
    kind: 'bars',
    use: '数量对比（实验组 / 对照组、频率高低），2~6 根。',
    json: '{"kind":"bars","items":[{"label":"实验组","value":7},{"label":"对照组","value":3}]}'
  }
}

const RECOMMEND: Record<Subject, string[]> = {
  math: ['axes', 'flow', 'table', 'cards', 'ellipse', 'bars'],
  japanese: ['sentence', 'table', 'arrows', 'panels', 'flow', 'cards'],
  english: ['sentence', 'table', 'flow', 'cards', 'timeline'],
  science: ['flow', 'arrows', 'timeline', 'bars', 'axes', 'cards'],
  humanities: ['timeline', 'arrows', 'cards', 'table'],
  general: ['cards', 'flow', 'arrows', 'table', 'timeline', 'bars']
}

/* ------------------------------------------------------------------ 范例 */
const EXAMPLE: Record<'math' | 'language' | 'other', string> = {
  math: [
    '{',
    '  "title": "含参导数：单调递增求 a 的范围",',
    '  "segments": [',
    '    { "section": "s1", "narration": "一道含参导数题：f(x) 等于 x 的三次方减三 x 方加 a x，在零到正无穷上单调递增，a 能取多大？我们先别急着算。", "seconds": 13,',
    '      "heading": "单调递增，a 取多少？", "emphasis": "", "lines": ["f(x)=x³-3x²+ax", "在 (0,+∞) 上递增"], "steps": [], "formulas": [], "figure": null },',
    '    { "section": "s2", "narration": "单调递增，翻译成图像语言，就是曲线从左往右一直不往下掉；每一点的切线都不朝下，也就是导数大于等于零。", "seconds": 12,',
    '      "heading": "把「递增」翻译成图", "emphasis": "切线不朝下就递增", "lines": ["不往下掉", "= 切线斜率 ≥ 0"],',
    '      "steps": [{"tex":"单调递增","note":"文字条件"},{"tex":"f\'(x) ≥ 0","note":"翻译成导数"}], "formulas": [],',
    '      "figure": {"kind":"axes","xRange":[0,3],"yRange":[-1,10],"functions":["x**3-3*x**2+3*x"],"motion":{"from":0.1,"to":2.9,"loop":true,"readout":true}} },',
    '    { "section": "s3", "narration": "导数是三 x 方减六 x 加 a，它是一条开口向上的抛物线。拖动 a 看看：a 越大，整条抛物线越往上抬。", "seconds": 13,',
    '      "heading": "导数是一条抛物线", "emphasis": "盯住抛物线最低点", "lines": ["开口向上", "a 变大 → 整体上移"], "steps": [], "formulas": ["f\'(x)=3x^2-6x+a"],',
    '      "figure": {"kind":"axes","xRange":[0,3],"yRange":[-6,8],"functions":["3*x**2-6*x+a"],"points":[[1,0,"x=1"]],"motion":{"param":"a","from":0,"to":5}} }',
    '  ]',
    '}'
  ].join('\n'),
  language: [
    '{',
    '  "title": "で和に：表示原因有什么不同",',
    '  "segments": [',
    '    { "section": "s1", "narration": "风邪で休んだ，和，ニュースに驚いた。两句都在说原因，为什么一个用で，一个用に？", "seconds": 11,',
    '      "heading": "で 和 に 都能表原因？", "emphasis": "", "lines": ["風邪で休んだ", "ニュースに驚いた"], "steps": [], "formulas": [], "figure": null },',
    '    { "section": "s2", "narration": "先看で。风邪で休んだ：生病这个客观原因，导致了请假这个结果。で连接的是原因和结果两件事。", "seconds": 12,',
    '      "heading": "で：客观原因 → 结果", "emphasis": "で 后面是结果事件", "lines": [], "steps": [], "formulas": [],',
    '      "figure": {"kind":"sentence","tokens":[{"t":"風邪","role":"原因"},{"t":"で","hl":true,"role":"原因格"},{"t":"休んだ","role":"结果"}],"caption":"原因 → 引起 → 结果"} },',
    '    { "section": "s3", "narration": "再看に。ニュースに驚いた：新闻是刺激，惊讶是心里的反应。に指向的是触发情绪的那个对象。", "seconds": 12,',
    '      "heading": "に：刺激 → 心理反应", "emphasis": "に 后面是情绪", "lines": [], "steps": [], "formulas": [],',
    '      "figure": {"kind":"table","columns":["","で","に"],"rows":[["连接","原因→结果","刺激→情绪"],["后接","休む・中止","驚く・困る"],["例","雨で中止","音に驚く"]]} }',
    '  ]',
    '}'
  ].join('\n'),
  other: [
    '{',
    '  "title": "光合作用：植物怎么「吃」阳光",',
    '  "segments": [',
    '    { "section": "s1", "narration": "植物不吃饭，却能长大。它的「饭」从哪来？答案就藏在叶子里。", "seconds": 9,',
    '      "heading": "植物的饭从哪来？", "emphasis": "", "lines": ["不吃饭也能长大"], "steps": [], "formulas": [], "figure": null },',
    '    { "section": "s2", "narration": "原料只有三样：阳光、水、二氧化碳。它们在叶绿体里汇合，被加工成糖，同时放出氧气。", "seconds": 12,',
    '      "heading": "三样原料，一个工厂", "emphasis": "叶绿体是加工厂", "lines": [], "steps": [], "formulas": [],',
    '      "figure": {"kind":"arrows","nodes":[{"id":"阳光","x":0.15,"y":0.85},{"id":"水","x":0.15,"y":0.5},{"id":"二氧化碳","x":0.15,"y":0.15},{"id":"叶绿体","x":0.55,"y":0.5},{"id":"糖+氧气","x":0.9,"y":0.5}],"edges":[{"from":"阳光","to":"叶绿体"},{"from":"水","to":"叶绿体"},{"from":"二氧化碳","to":"叶绿体"},{"from":"叶绿体","to":"糖+氧气","label":"产出"}]} }',
    '  ]',
    '}'
  ].join('\n')
}

/* ------------------------------------------------------------------ 组装 */
export interface SpecPromptInput {
  project: TeachProject
  retry: boolean
  /** 用户在设置里写的教练 / 系统提示词（已判断过开关） */
  coach: string
  /** 设置（manim 配置） */
  m: any
  /** 已安装 skill 的内联文本（选的是已安装 skill 时） */
  installedSkill?: { title: string; text: string } | null
}

export function buildTeachSpecPrompt(input: SpecPromptInput): string {
  const { project: p, retry, coach, m, installedSkill } = input
  const defs = (m || {}) as any
  const skill = findSkill(defs.skillId)
  const subject = detectSubject(p.question + ' ' + p.brief, String(defs.skillId || ''))
  const ja = defs.explainLanguage === 'ja'
  const mixed = defs.explainLanguage === 'zh+ja'

  const langRule = ja
    ? '旁白与画面文字全部用日语，不要出现英文单词或缩写（专业词用日语汉字或片假名）。'
    : mixed
      ? '旁白在中文与日语之间自然切换：解释与过渡用中文，例句、原文、术语用日语；一次切换至少持续一整句。不要出现英文。'
      : defs.explainLanguage === 'zh'
        ? '旁白与画面文字用中文；外语例句保留原文。'
        : '旁白语言按内容判断：讲中文内容用中文；讲外语时例句用原文、解释用中文，一次切换至少一整句。'
  const durRule =
    defs.durationMode === 'custom' && Number(defs.durationSeconds) > 0
      ? '整段讲解总时长约 ' + Math.round(Number(defs.durationSeconds)) + ' 秒：按每秒 4.5 个字估算每段 seconds，各段相加接近这个总时长；段数按总时长增减（约 15~25 秒一段）。'
      : '总时长按内容难度决定（一般 60 到 200 秒）；段数 5 到 10 段。不灌水，也不跳步。'

  const styleBlock: string[] = installedSkill
    ? [
        '# 本次讲法（最高优先级）',
        '用户选择了 skill「' + installedSkill.title + '」。讲法、节奏、画面组织以它为准；下面的通用规则只在 skill 没说到的地方生效。',
        'skill 里如果要求别的输出格式，一律以本提示词最后的「输出格式」为准（软件只认那个 json）。',
        '',
        '<skill>',
        installedSkill.text,
        '</skill>'
      ]
    : [
        '# 本次讲法（最高优先级）',
        '【' + skill.name + '】' + skill.desc,
        skill.prompt ? skill.prompt : '本次「自由发挥」：讲法由你决定，但要遵守下面的画面与节奏规则。',
        '下面的通用规则只在讲法没说到的地方生效；两者冲突时听讲法的。'
      ]

  const coachBlock: string[] =
    coach && coach.trim()
      ? [
          '',
          '# 额外的教学要求（用户在设置里写的教学系统提示词，同样要遵守）',
          coach.trim(),
          '（其中如果提到段数、字段或输出格式，以本提示词最后的「输出格式」与「每段字数上限」为准。）'
        ]
      : []

  const rec = RECOMMEND[subject]
  const allKinds = rec.concat(Object.keys(TOOLS).filter((k) => !rec.includes(k)))
  const toolLines = allKinds.map((k, i) => (i < rec.length ? '★ ' : '· ') + k + '：' + TOOLS[k].use + '\n    ' + TOOLS[k].json)

  const subjectRules: Record<Subject, string[]> = {
    math: [
      '- 只要涉及函数 / 图像 / 单调 / 极值 / 零点，就用 axes 画出来并带 motion；含参题用 motion.param 让曲线随参数变化。',
      '- functions 写 JavaScript 表达式：x**2、Math 函数直接写 sin(x)、exp(x)、log(x)；不要写 LaTeX。',
      '- 推导用 steps（2~5 帧，相邻两帧只改一处）；最终结论放 formulas 或 emphasis。',
      '- 先图后式：先让学生在图上「看见」结论，再用式子确认。'
    ],
    japanese: [
      '- 每讲一个用法，都给一个短例句并用 sentence 拆开（助词 hl:true 高亮，role 写它的角色）。',
      '- 讲区别（で/に、で/を、は/が…）必用 table 或 cards 对照，再配一个「错误例句 → 正确例句」的 steps。',
      '- 例句短而常用（≤ 12 个假名汉字），不要标注罗马音；日语大、中文解释小。',
      '- 讲「深层格」（动作主体 / 对象 / 场所 / 工具 / 原因 / 起点 / 终点…）时，用 arrows 把动词放中间、各成分指向它。'
    ],
    english: [
      '- 例句用 sentence 拆成分；时态 / 从句对比用 table；判断步骤用 flow。'
    ],
    science: [
      '- 过程用 flow 或 arrows 演示（谁 → 变成 → 谁）；数量对比用 bars；有时间先后用 timeline。',
      '- 先抛一个现象或反直觉的问题当开场。'
    ],
    humanities: ['- 先后关系用 timeline；人物 / 势力关系用 arrows；原因与结果用 cards 对照。'],
    general: ['- 并列概念用 cards，步骤用 flow，关系用 arrows，对比用 table。']
  }

  const example = subject === 'math' ? EXAMPLE.math : subject === 'japanese' || subject === 'english' ? EXAMPLE.language : EXAMPLE.other

  const hfBlock =
    defs.rendererMode === 'hyperframes'
      ? [
          '',
          '# 额外输出：HyperFrames 分镜 HTML',
          '在 json 代码块之后，再输出一个 ' + F + 'html 代码块：单文件、自包含（不要外链 / CDN / script），根节点 data-composition-id="lesson" data-width="1280" data-height="720"；',
          '每段一个 section.clip，写 data-start / data-duration（绝对秒）；入场动画用 @keyframes（淡入 + 上移 12px，0.35~0.6s，同屏错峰 0.06~0.12s）；',
          '每屏至少 2 个用 CSS 画的图形元素，文字最多 3 行、每行 ≤ 22 字；重点元素做 2.4s 循环的轻微呼吸。'
        ]
      : []

  return [
    '# 角色',
    ROLE[subject],
    '学科判定：' + SUBJECT_NAME[subject] + '（判错了以题目实际内容为准）。',
    '',
    ...styleBlock,
    ...coachBlock,
    '',
    '# 题目 / 要讲的内容',
    p.question,
    '',
    '# 讲解思路要求',
    p.brief || '（未指定：先给方法，再逐步推导，最后总结）',
    '',
    '# 语言与时长',
    '- ' + langRule,
    '- ' + durRule,
    defs.webSearch ? '- 事实性细节（数据、年份、冷门用法）没把握时，先用 web_search / web_fetch 查证再写，不要编造。' : null,
    '',
    '# 画面是怎么排的（排版由软件完成，你只管内容；了解它才知道该写多少字）',
    '- 画面 1280×720。顶部是 heading（小标题）。',
    '- 有 figure 时：左边约 2/3 画图，右边一窄栏放 lines / steps / formulas，每行只有约 16 个汉字宽。',
    '- 没有 figure 时：文字在中间一栏，每行约 30 个汉字。第一段如果只有 heading 和 ≤2 条 lines，会自动做成封面页。',
    '- emphasis 是底部的重点条；字幕由软件按 narration 自动生成——不要把旁白抄进 lines。',
    '- 放不下的字会被缩小或截断。所以：字越少越好看。',
    '',
    '# 每段字数上限（唯一标准）',
    '- heading ≤ 14 字；lines 0~3 条、每条 ≤ 18 字；emphasis ≤ 12 字（没有就空字符串）。',
    '- steps 0~5 帧：tex ≤ 24 个字符，note ≤ 12 字；formulas 0~2 条（LaTeX）。同一段里 lines / steps / formulas 最多用两样。',
    '- narration 30~70 字，口语化，像老师对着一个学生说话；seconds = narration 字数 ÷ 4.5（向上取整，最少 6）。',
    '',
    '# 图形工具箱（figure 只能用这些 kind；★ 是本学科优先推荐，其余也可以用）',
    ...toolLines,
    '- 需要真实照片时写 images（软件联网找图并标来源），最多 2 张：[{"query":"英文检索词","caption":"图注"}]；不要写 URL。',
    '',
    '# 节奏规则',
    '- 第一段：用一个问题或反直觉的现象开场（figure 可以为 null）。最后一段：总结，emphasis 写全片最该记住的一句话。',
    '- 中间每一段都必须有 figure 或 images，一段只讲一个点。',
    '- 相邻两段尽量换一种 figure，或者在同一张图上推进（新的点、新的参数、新的一步）；不要连续三段都是同一种静态卡片。',
    '- 有「容易错 / 容易混」的地方，单独给一段：错误说法 → 为什么错 → 正确说法。',
    ...subjectRules[subject],
    '',
    '# 参考范例（只示范结构与密度，内容按本题写，不要照抄）',
    F + 'json',
    example,
    F,
    '',
    '# 输出前自检（逐条对照，不合格先改再输出）',
    '1. 讲法：是否按「本次讲法」的结构在讲？（这是最高优先级）',
    '2. 中间每段都有 figure 或 images 吗？kind 都在工具箱里吗？json 字段名拼对了吗？',
    '3. heading ≤ 14 字、lines 每条 ≤ 18 字、emphasis ≤ 12 字？有没有把旁白抄进 lines？',
    '4. 相邻段落的画面有变化吗？数学函数题有 motion 吗？',
    '5. seconds 和 narration 字数匹配吗？section 是不是 s1、s2… 连续编号？',
    '',
    '# 输出格式（软件只认这个）',
    '只输出一个 ' + F + 'json 代码块，不要写 python、不要解释、不要提问、不要调用文件工具。结构：',
    '{"title": "讲解标题", "segments": [{"section":"s1","narration":"…","seconds":12,"heading":"…","emphasis":"…","lines":[],"steps":[],"formulas":[],"figure":null,"images":[]}]}',
    ...hfBlock,
    retry ? '\n注意：你上一次的回复不是可解析的 json。这次务必只输出一个完整闭合的 json 代码块。' : null
  ]
    .filter((x): x is string => x !== null)
    .join('\n')
}

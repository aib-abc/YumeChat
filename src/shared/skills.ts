/**
 * 教学「风格 skill」目录。
 *
 * 为什么把 skill 放在 shared：主进程要用它的 prompt 片段拼脚本提示词，
 * 渲染进程要拿它做选择器和悬浮说明，两边必须是同一份数据。
 *
 * 每个 skill = 讲法（prompt）+ 推荐的背景样式（theme）。
 * 用户不选时使用 general。
 */

export interface TeachSkill {
  id: string
  /** 选择器上的短名字 */
  name: string
  /** 鼠标悬浮时显示的简短说明 */
  desc: string
  /** 追加到脚本提示词里的讲法要求 */
  prompt: string
  /** 推荐的网页动画背景样式（用户仍可单独改） */
  theme: string
}

export const TEACH_SKILLS: TeachSkill[] = [
  {
    id: 'freestyle',
    name: '自由发挥',
    desc: '不加预设讲法，由模型按题目自己决定怎么讲（仍遵守画面与节奏规则）。',
    theme: 'default',
    prompt: ''
  },
  {
    id: 'visual',
    name: '数形结合（3Blue1Brown 风）',
    desc: '以图形演示为主：曲线画出来、点在动、参数在变，文字只做标注。',
    theme: 'default',
    prompt: [
      '目标：观众看完记住的是「画面」，不是文字。',
      '结构（按需增减）：',
      '  1. 开场：一个能画出来的问题（「这条曲线什么时候一直往上走？」），figure 可以为空。',
      '  2. 先画图：用 axes 把对象画出来，motion 让点沿曲线滑动 / 参数变化，让观众先「看见」现象。',
      '  3. 抓住关键量：在图上标出关键点（极值点、交点、焦点），用 points 标注，emphasis 说它为什么关键。',
      '  4. 式子跟着图走：steps 把图上看到的东西翻译成式子，每帧只改一处。',
      '  5. 反过来验证：换一个参数 / 换一个点，再看一次图，确认结论。',
      '  6. 总结：一句话结论放 emphasis。',
      '规则：',
      '  - 中间每段都要有 axes（或 ellipse），而且尽量带 motion；同一张图可以连续用，但每段要有新的东西出现（新点、新参数范围、新切线）。',
      '  - lines 每段最多 2 条，每条 ≤ 14 字；不写成段解释。',
      '  - 旁白用「你看…」「注意这里…」引导视线，描述画面正在发生什么。',
      '不要：把公式推导写成满屏 steps 却没有图；用 cards 代替图像。'
    ].join('\n')
  },
  {
    id: 'coach',
    name: '解题教练',
    desc: '先翻译题意、画出题目地图，再讲「为什么第一步想到这里」，推导用图形演示。',
    theme: 'chalk',
    prompt: [
      '目标：让基础弱的学生知道「为什么会想到这一步」，而不只是看到答案。',
      '结构：',
      '  1. 读题：题目给了什么、要什么——用 cards 两张卡（已知 / 目标）。',
      '  2. 题目地图：把条件和目标之间的关系画出来（flow 或 arrows），标出「缺的那一环」。',
      '  3. 卡点：单独一段讲「多数人第一步会怎么想、为什么走不通」（steps：错误思路 → 卡住的地方）。',
      '  4. 入口：题目的哪个特征逼出了正确方法（emphasis 写这个特征）。',
      '  5. 推导：steps 一步一步变，每一步 note 写「这步做了什么」；能画图的地方用 axes 验证。',
      '  6. 检查：定义域 / 正负 / 是否符合题意，用 flow 列检查项。',
      '  7. 迁移：「看到 ×× 特征 → 想到 ×× 方法」，放 emphasis。',
      '规则：旁白模拟真实思考（「我先试试…发现…所以换…」）；禁止「显然」「易得」「同理」这类跳步说法。'
    ].join('\n')
  },
  {
    id: 'contrast',
    name: '易错辨析',
    desc: '专讲容易混淆的一组概念：先给两句很像的例子，再对照、再判定流程，最后做错题分析。',
    theme: 'infographic',
    prompt: [
      '目标：讲完以后，学生遇到这组易混点能自己判断用哪个。',
      '结构：',
      '  1. 钩子：两句几乎一样、只差一个词的例子并排出现，问「差在哪？」（lines 放两句，figure 为空）。',
      '  2. 分别讲：每个概念一段，用 sentence（语言类）或 axes / arrows（理科类）把它在句子 / 图里的作用画出来，emphasis 写一句话本质。',
      '  3. 并排对照：table 列出「作用 / 后面接什么 / 例句」，最多 3 列 × 4 行。',
      '  4. 判定流程：flow 给出 3~4 步判断法，最后一步是结论。',
      '  5. 易错分析：至少两段「错误例句 → 为什么错 → 改正」，用 steps 演示（第一帧是错的句子，note 写「✗ 错在…」，第二帧是改正后的句子，note 写「✓」）。',
      '  6. 总结口诀：emphasis 一句口诀（≤ 12 字）。',
      '规则：例句要短、要常用；每段只讲一个区别点；对照表的单元格 ≤ 10 字。'
    ].join('\n')
  },
  {
    id: 'language',
    name: '语言课图解',
    desc: '讲句子结构与用法：把句子拆成成分摆出来，用对照表与判定流程说清区别。',
    theme: 'cartoon',
    prompt: [
      '目标：学生看到句子就能看出「这个词在这里干什么」。',
      '结构：',
      '  1. 开场例句（最常见的那句），问一个具体的问题。',
      '  2. 拆句子：sentence 把例句拆开，关键词 hl:true，上方 role 写语法角色（主体 / 对象 / 场所 / 工具 / 原因 …）。',
      '  3. 关系图：arrows 把动词放在中间，各成分指向它，边上写助词——让人看见「谁和谁连着」。',
      '  4. 一组用法：panels 四格或 cards 并列同一个词的几种用法，每格一个例句。',
      '  5. 区别与易错：table 对照 + 一段错例改正（steps）。',
      '  6. 总结：emphasis 一句记忆点。',
      '规则：外语例句用原文、解释用中文，一次切换至少一整句；例句 ≤ 12 个字；日语大、中文小。'
    ].join('\n')
  },
  {
    id: 'infographic',
    name: '分镜信息图',
    desc: '一屏一图：格子化排版（编号条 + 一句话 + 示意图 + 结论），适合知识梳理。',
    theme: 'infographic',
    prompt: [
      '目标：每一屏都像一张能单独截图分享的信息图。',
      '结构：开场一屏标题 → 每屏一个主题，用 panels（2~4 格）或 cards（2~3 张）组织 → 必要时插一屏 flow 讲顺序 → 最后一屏总结。',
      '规则：',
      '  - 每格只放「一个小标题 + 一句话 + 一个示意（art 或例句）+ 一句结论」。',
      '  - 同一屏的格子结构一致（都有例句或都有线稿），编号从 1 开始。',
      '  - lines 基本不用；信息全部进格子。',
      '不要：一屏塞超过 4 格；格子里写长句。'
    ].join('\n')
  },
  {
    id: 'science',
    name: '科普演示',
    desc: '先给现象和直觉，再用图形演示过程，最后给结论；画面一直在动。',
    theme: 'anime',
    prompt: [
      '目标：观众先「哇」一下，再「原来如此」。',
      '结构：',
      '  1. 现象：一个反直觉的问题或生活场景（可以配 images 真实照片）。',
      '  2. 直觉：用一个比喻讲清楚（cards：比喻 vs 真实）。',
      '  3. 过程：flow 或 arrows 一步步演示「什么 → 变成 → 什么」，每段推进一步。',
      '  4. 数据 / 规律：bars 对比或 axes 曲线。',
      '  5. 回到开头的问题，给出答案（emphasis）。',
      '规则：术语第一次出现时用一句大白话解释；数字要具体（不要「很多」「很快」）。'
    ].join('\n')
  },
  {
    id: 'story',
    name: '故事时间轴',
    desc: '按时间线推进，用时间轴与关系图串起先后关系。',
    theme: 'ink',
    prompt: [
      '目标：观众记住「先发生什么、后发生什么、为什么」。',
      '结构：开场一个悬念 → timeline 给出全貌 → 每个关键节点一段（arrows 讲人物 / 势力关系，cards 讲原因与结果）→ 回到时间轴总结影响。',
      '规则：timeline 的 label 写时间（≤ 6 字），note 写事件（≤ 14 字）；旁白像讲故事，有人物、有冲突。'
    ].join('\n')
  }
]

/** 旧版本默认值是 'general'（目录里从来没有这个 id），统一当成「自由发挥」 */
export function findSkill(id: string | undefined): TeachSkill {
  const key = String(id || '').trim()
  return TEACH_SKILLS.find((s) => s.id === key) || TEACH_SKILLS[0]
}

/** 内置讲法的 id；不在这里面的 skillId 就是用户安装的 skill（目录名） */
export function isBuiltinTeachSkill(id: string | undefined): boolean {
  const key = String(id || '').trim()
  return !key || key === 'general' || TEACH_SKILLS.some((s) => s.id === key)
}

// ------------------------------------------------------------------ 可安装 skill
/**
 * 用户安装的 skill：与 Claude Code / DeepSeek Harness 通用的 SKILL.md 目录格式。
 *
 *   my-skill/
 *   ├── SKILL.md          必需：YAML frontmatter（name / description）+ 正文指令
 *   ├── references/*.md   可选：参考资料，按需拼进提示词
 *   └── theme.json        可选：教学动画的配色（见 htmlplayer 的 customTheme）
 *
 * frontmatter 里 YumeChat 额外认的字段（都可省略）：
 *   kind: teach | storyboard | general   用在哪个功能里（省略时按描述自动判断）
 *   theme: default | cartoon | ink | anime | chalk | infographic   教学动画的底板样式
 *   title: 显示名（省略用 name）
 */
export type SkillKind = 'teach' | 'storyboard' | 'general'

export interface SkillFileInfo {
  /** 相对 skill 根目录的路径（/ 分隔） */
  path: string
  size: number
}

export interface SkillInfo {
  /** 目录名，也是 skillId */
  id: string
  name: string
  title: string
  description: string
  kind: SkillKind
  /** 随软件附带的预置 skill（可以卸载，卸载后不会自动装回来） */
  bundled: boolean
  enabled: boolean
  dir: string
  files: SkillFileInfo[]
  /** 教学动画底板样式（frontmatter.theme） */
  theme: string
  /** 带 theme.json 自定义配色 */
  hasCustomTheme: boolean
  version: string
  /** 从哪里装的：目录 / zip / 网址 */
  source: string
  installedAt: number
  sizeKB: number
  /** 同步到 DeepSeek Harness 的 skills 目录（智能体可以用 skill 工具按需加载） */
  syncedToDsh: boolean
  /** 解析时的警告（缺 description 等），不影响使用 */
  warnings: string[]
}

export interface SkillInstallResult {
  ok: boolean
  installed: string[]
  updated: string[]
  skipped: { name: string; reason: string }[]
  message: string
}

/** 按 kind 过滤：general 两边都能用 */
export function skillFits(s: Pick<SkillInfo, 'kind' | 'enabled'>, want: SkillKind): boolean {
  return s.enabled && (s.kind === want || s.kind === 'general')
}

export interface HtmlTheme {
  id: string
  name: string
  desc: string
}

/** 网页动画的背景样式（字体随样式切换） */
export const HTML_THEMES: HtmlTheme[] = [
  { id: 'default', name: '默认深色', desc: '樱纸深墨：深蓝墨底 + 樱粉/天蓝光晕 + 飘落花瓣，衬线字体，公式最清爽（不选就是这个）。' },
  { id: 'cartoon', name: '卡通', desc: '明亮糖果色 + 圆润色块与圆点，圆体字，适合语言课、低龄与对比讲解。' },
  { id: 'ink', name: '水墨', desc: '宣纸底 + 远山 + 飞白墨迹 + 朱砂印，楷体，适合文史与叙事类内容。' },
  { id: 'anime', name: '动漫', desc: '紫藤霓虹夜空 + 速度线 + 星点与暗角，加粗黑体，适合科普与燃向讲解。' },
  { id: 'chalk', name: '黑板', desc: '墨绿黑板 + 木框 + 粉笔灰，板书体，公式像写在黑板上。' },
  { id: 'infographic', name: '信息图', desc: '米白底 + 白色卡片 + 深墨绿主色，黑体标题，科普图解风（B 站信息图动画那种）。' }
]

export function findTheme(id: string | undefined): HtmlTheme {
  const key = String(id || '').trim()
  return HTML_THEMES.find((t) => t.id === key) || HTML_THEMES[0]
}

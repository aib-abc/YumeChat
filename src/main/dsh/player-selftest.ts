import { app } from 'electron'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
// @ts-ignore - Vite 的 ?raw 后缀在类型层面没有声明
import playerSrc from './htmlplayer.player.js?raw'

/**
 * 播放器自检：把「示例视频文字重叠 / 公式变成半成品」这一类问题挡在打包之前。
 *
 * 为什么需要它：上一轮我只校验了 spec 的段数 / axes / motion 就宣布演示通过，
 * 结果视频里步骤框叠在一起、公式显示成 "dfrac2√(21)7"、"OA☐•OB☐=0"。
 * 结构校验看不到画面，所以这里直接对**播放器源码**做两类断言：
 *   1. mathToText 的转换结果里不许残留 LaTeX 命令或豆腐块字符；
 *   2. drawSteps 必须保留「先定步距、再压字号」的重叠修复（源码级冒烟检查）。
 *
 * 命令行：electron . --selftest-player
 */

function extractFn(src: string, name: string): string {
  const start = src.indexOf('function ' + name + '(')
  if (start < 0) throw new Error('找不到函数 ' + name)
  let i = src.indexOf('{', start)
  let depth = 0
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++
    else if (src[j] === '}') {
      depth--
      if (depth === 0) return src.slice(start, j + 1)
    }
  }
  throw new Error('函数 ' + name + ' 没闭合')
}

const GREEK: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', theta: 'θ', pi: 'π', lambda: 'λ',
  mu: 'μ', varphi: 'φ', omega: 'ω', Delta: 'Δ', Sigma: 'Σ'
}

const BAD: { re: RegExp; why: string }[] = [
  { re: /\\/, why: '残留反斜杠' },
  { re: /[{}]/, why: '残留花括号' },
  { re: /(dfrac|tfrac|frac|sqrt|text|mathrm|operatorname|vec|overline|bar)\b/, why: '残留 LaTeX 命令名' },
  { re: /[\u20D7\u0304\u0305]/, why: '组合箭头/上划线（中文字体没有字形，会渲染成豆腐块）' },
  { re: /_\d/, why: '下标数字没转成 Unicode 下标' }
]

export function runPlayerSelfTest(): string {
  const lines: string[] = []
  let pass = 0
  let fail = 0
  const ok = (name: string, cond: boolean, detail = ''): void => {
    if (cond) pass++
    else fail++
    lines.push((cond ? '  OK   ' : '  FAIL ') + name + (detail ? '  [' + detail + ']' : ''))
  }

  lines.push('=== 1. mathToText 转换质量 ===')
  let mathToText: (s: string) => string
  try {
    const fn = extractFn(String(playerSrc), 'mathToText')
    mathToText = new Function('GREEK', fn + '; return mathToText;')(GREEK) as (s: string) => string
    ok('mathToText 可从打包后的播放器里取出', typeof mathToText === 'function')
  } catch (e: any) {
    lines.push('  FAIL 取 mathToText 失败：' + String(e?.message || e))
    lines.push('')
    lines.push('RESULT: FAILED')
    return lines.join(String.fromCharCode(10))
  }

  const samples: [string, string][] = [
    ['\\vec{OA}\\cdot\\vec{OB}=0', '向量点积'],
    ['x_1x_2+y_1y_2=0', '下标'],
    ['d=\\sqrt{\\dfrac{12}{7}}=\\dfrac{2\\sqrt{21}}{7}\\approx1.3093', '根号套分式'],
    ['S_{\\triangle AOB}=\\tfrac12 OA\\cdot OB', '三角形 + 简写分式'],
    ['P = \\dfrac{\\text{相交次数}}{\\text{总次数}}', '分式里带中文'],
    ['\\int_0^{\\pi}\\dfrac{L}{2}\\sin\\theta\\,d\\theta=L', '积分'],
    ['e^{x}-\\ln x>2', '指数/对数'],
    ['\\dfrac{\\cos^2\\theta}{4}+\\dfrac{\\sin^2\\theta}{3}', '三角分式']
  ]
  for (const [src, label] of samples) {
    const out = mathToText(src)
    const bad = BAD.filter((b) => b.re.test(out))
    ok('转换干净：' + label, bad.length === 0 && out.length > 0, bad.map((b) => b.why).join('；') || out)
  }

  lines.push('')
  lines.push('=== 2. 演示 spec 里的公式全部过一遍 ===')
  const demoRoot = join(app.getAppPath(), 'runtime', 'demo')
  let formulas = 0
  let dirty = 0
  if (existsSync(demoRoot)) {
    for (const name of readdirSync(demoRoot)) {
      const spec = join(demoRoot, name, 'spec.json')
      if (!existsSync(spec)) continue
      let j: any
      try {
        j = JSON.parse(readFileSync(spec, 'utf-8').replace(/^\uFEFF/, ''))
      } catch {
        continue
      }
      for (const seg of j.segments || []) {
        const list: string[] = []
        for (const f of seg.formulas || []) list.push(String(f))
        for (const st of seg.steps || []) if (st && st.tex) list.push(String(st.tex))
        for (const raw of list) {
          formulas++
          const out = mathToText(raw)
          const bad = BAD.filter((b) => b.re.test(out))
          if (bad.length) {
            dirty++
            lines.push('  FAIL ' + name + ' / ' + (seg.section || '?') + '：' + JSON.stringify(raw) + ' -> ' + JSON.stringify(out) + '  [' + bad.map((b) => b.why).join('；') + ']')
          }
        }
      }
    }
    ok('演示公式全部转换干净（共 ' + formulas + ' 条）', dirty === 0, dirty ? dirty + ' 条有问题' : '')
  } else {
    lines.push('  （开发环境没有 runtime/demo，跳过）')
  }

  lines.push('')
  lines.push('=== 3. 版面引擎（源码级冒烟检查）===')
  const src = String(playerSrc)
  ok('文字按实测宽度折行（wrapM / fitText）', src.includes('function wrapM(') && src.includes('function fitText('))
  ok('图形一律画在 clip 里（不会压到文字列）', /function drawFigure[\s\S]{0,600}ctx\.clip\(\)/.test(src))
  ok('文字列也有 clip 兜底', src.includes('ctx.rect(L.text.x - 16, L.text.y - 8, L.text.w + 32, L.text.h + 16); ctx.clip();'))
  ok('重点条 / 字幕带单独预留（内容区底线扣掉它们）', src.includes('var bottom = H - SUB_H - (L.emph ? 66 : 0) - 16;'))
  ok('暴露版面探针 __layoutReport', src.includes('window.__layoutReport = function'))

  lines.push('')
  lines.push('通过 ' + pass + ' / ' + (pass + fail))
  lines.push('RESULT: ' + (fail === 0 ? 'ALL PASS' : 'FAILED'))
  return lines.join(String.fromCharCode(10))
}

/** 页面里执行的探针：逐段取 10 个时刻量文字框，汇总重叠 / 越界 */
const PROBE_JS = [
  '(function(){',
  '  var segs = window.__DATA.segments, t = 0, frames = 0, bad = [];',
  '  for (var i = 0; i < segs.length; i++) {',
  '    var d = Math.max(1, segs[i].dur || 5);',
  '    for (var f = 0.05; f < 1; f += 0.1) {',
  '      frames++;',
  '      var r = window.__layoutReport(t + d * f);',
  '      for (var k = 0; k < r.bad.length && bad.length < 6; k++) {',
  '        var b = r.bad[k];',
  '        bad.push("s" + i + " " + b.why + ": " + b.a.s + (b.b ? " <> " + b.b.s : ""));',
  '      }',
  '    }',
  '    t += d;',
  '  }',
  '  return { frames: frames, bad: bad };',
  '})()'
].join('\n')

/**
 * 4. 版面实测：5 条演示 + 一份「每种图都用上、文字故意写很长」的压力稿，6 套主题全跑，
 * 每段取 10 个时刻，用播放器自带的探针量出所有文字框，断言不越出画面、不同元素之间不重叠。
 */
export async function runLayoutSelfTest(): Promise<string> {
  const { BrowserWindow } = await import('electron')
  const { buildHtmlPlayer } = await import('./htmlplayer')
  const lines: string[] = ['=== 4. 版面实测（逐帧量文字框）===']
  const L = '这是一句相当长的说明文字，用来测试自动折行与缩字号是否会把文字挤到别的区域里去，并且混有 English words 与公式 f(x)=x^2+1。'
  const segs: any[] = [
    { heading: '开场', lines: ['副标题', '第二行'] },
    {
      heading: '超长小标题'.repeat(8),
      lines: [L, L, L],
      formulas: ['\\dfrac{a}{b}+\\sqrt{x^2+1}'],
      steps: [{ tex: 'x^2+2x+1=0', note: L }, { tex: '(x+1)^2=0', note: '配方' }, { tex: 'x=-1' }],
      emphasis: '一个非常长的重点提醒，测试它会不会超出画面或压到字幕'
    },
    {
      heading: '图 + 步骤',
      lines: [L],
      steps: [{ tex: "f'(x)=3x^2-3", note: '求导' }],
      figure: { kind: 'axes', xRange: [-3, 3], yRange: [-4, 4], functions: ['x**3-3*x', 'x**2-2'], points: [[1, -2, '极小值点 P']], motion: { from: -2, to: 2, loop: true, readout: true } },
      emphasis: '导数为零不一定是极值'
    },
    { heading: '时间轴', figure: { kind: 'timeline', events: [1840, 1860, 1894, 1898, 1911, 1919].map((y) => ({ label: String(y), note: '一段比较长的事件说明文字' })) } },
    { heading: '句子', figure: { kind: 'sentence', tokens: [{ t: '私', role: '主题' }, { t: 'は', hl: true, role: '提示主题的助词' }, { t: '学生', role: '述题' }, { t: 'です', role: '断定' }], caption: L } },
    { heading: '表', figure: { kind: 'table', columns: ['', 'は', 'が'], rows: [['作用', L, '新信息'], ['例句', '私は学生です', '私が学生です']] } },
    { heading: '卡片', figure: { kind: 'cards', items: [{ title: L, lines: [L, 'b', 'c', 'd', 'e'] }, { title: 'が', lines: ['x'] }] }, emphasis: '已知用は' },
    { heading: '流程', figure: { kind: 'flow', steps: [L, '是', '否', '结论'] }, lines: ['判定'] },
    { heading: '关系', figure: { kind: 'arrows', nodes: [{ id: 'A', x: 0.1, y: 0.8 }, { id: 'B', x: 0.9, y: 0.8 }, { id: 'C', x: 0.5, y: 0.2 }], edges: [{ from: 'A', to: 'C', label: 'は' }, { from: 'B', to: 'C', label: 'に' }], caption: '说明' } },
    {
      heading: '四格',
      figure: { kind: 'panels', subtitle: '場所 + を', panels: [1, 2, 3, 4].map((n) => ({ no: n, title: '标题' + n, kana: 'かな', jp: '道路を歩きます。', gloss: L, art: 'road', summary: L })) },
      emphasis: 'を 表示经过'
    }
  ].map((s, i) => ({ section: 's' + (i + 1), dur: 8, ...s, subs: [{ text: i % 2 ? L : '短字幕', start: 0, dur: 8 }] }))
  const stress = { title: '压力测试：一个非常非常长的讲解标题，看看顶栏会不会和右边的进度点撞在一起', burnSubtitles: true, segments: segs }
  const decks: { name: string; data: any }[] = []
  for (const th of ['default', 'cartoon', 'ink', 'anime', 'chalk', 'infographic']) decks.push({ name: 'stress-' + th, data: { ...stress, theme: th } })
  const demoRoot = join(app.getAppPath(), 'runtime', 'demo')
  if (existsSync(demoRoot)) {
    for (const name of readdirSync(demoRoot)) {
      const f = join(demoRoot, name, 'spec.json')
      if (!existsSync(f)) continue
      try {
        const spec = JSON.parse(readFileSync(f, 'utf-8').replace(/^﻿/, ''))
        decks.push({
          name,
          data: {
            title: spec.title,
            theme: 'default',
            burnSubtitles: true,
            segments: (spec.segments || []).map((sp: any) => ({
              ...sp,
              dur: Math.max(4, Number(sp.seconds) || 8),
              subs: [{ text: String(sp.narration || '').slice(0, 60), start: 0, dur: 6 }]
            }))
          }
        })
      } catch {
        /* ignore */
      }
    }
  }
  const win = new BrowserWindow({ show: false, width: 1280, height: 720, webPreferences: { backgroundThrottling: false } })
  let pass = 0
  let fail = 0
  try {
    for (const d of decks) {
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(buildHtmlPlayer(d.data)))
      await win.webContents.executeJavaScript(
        'new Promise(function(r){var n=0;(function w(){if(window.__ready||n++>100)return r(1);setTimeout(w,50)})()})'
      )
      const res = await win.webContents.executeJavaScript(PROBE_JS)
      const good = !!res && Array.isArray(res.bad) && res.bad.length === 0
      if (good) pass++
      else fail++
      lines.push((good ? '  OK   ' : '  FAIL ') + d.name + '：' + (res ? res.frames : 0) + ' 帧' + (good ? '，无重叠 / 越界' : '：' + (res ? res.bad.join('；') : '探针没有返回')))
    }
  } finally {
    win.destroy()
  }
  lines.push('')
  lines.push('通过 ' + pass + ' / ' + (pass + fail))
  lines.push('RESULT: ' + (fail === 0 ? 'ALL PASS' : 'FAILED'))
  return lines.join(String.fromCharCode(10))
}

export function writePlayerSelfTest(text: string): void {
  writeFileSync(join(app.getPath('userData'), 'player-selftest.txt'), text, 'utf-8')
}

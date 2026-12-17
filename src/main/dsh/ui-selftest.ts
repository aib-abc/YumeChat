import { app } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { broadcast, createMainWindow } from '../windows'
import { getSettings, saveSettings } from '../store'
import type { ThemeName } from '../../shared/types'

/**
 * 界面自检：逐主题量帧 + 截图。
 *
 * 为什么要它：主题卡顿这种问题靠「感觉」说不清，必须量出来。
 * 这里用真实的 BrowserWindow 跑真实的界面，每个主题：
 *   1. 切过去（走 store:settingsChanged 广播，和用户点设置完全同一条路）
 *   2. 等稳定后用 requestAnimationFrame 采 150 帧，统计 p50 / p95 / max / 超 33ms 的掉帧数
 *   3. capturePage 存一张 PNG，方便肉眼看观感
 *
 * 结果写到 <数据目录>/ui-selftest.txt，截图写到 <数据目录>/ui-selftest/<theme>.png。
 * 命令行：electron . --selftest-ui
 */

const THEMES: ThemeName[] = [
  'neon',
  'sakura',
  'mint',
  'violet',
  'ember',
  'yuru',
  'greenhouse',
  'aqua',
  'letter',
  'cyber'
]

/** 采 150 帧的 rAF 间隔，返回分位数与掉帧数（60fps 下一帧 16.7ms） */
const MEASURE = `(async () => {
  const ds = []
  let last = performance.now()
  await new Promise((done) => {
    let n = 0
    const tick = (t) => {
      ds.push(t - last)
      last = t
      n++
      if (n < 150) requestAnimationFrame(tick)
      else done()
    }
    requestAnimationFrame(tick)
  })
  const sorted = ds.slice().sort((a, b) => a - b)
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]
  const mean = ds.reduce((a, b) => a + b, 0) / ds.length
  return {
    frames: ds.length,
    mean: +mean.toFixed(2),
    p50: +at(0.5).toFixed(2),
    p95: +at(0.95).toFixed(2),
    max: +sorted[sorted.length - 1].toFixed(2),
    jank: ds.filter((d) => d > 33.4).length,
    fps: +(1000 / mean).toFixed(1)
  }
})()`

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

export async function runUiSelfTest(): Promise<string> {
  const lines: string[] = []
  const outDir = join(app.getPath('userData'), 'ui-selftest')
  mkdirSync(outDir, { recursive: true })

  const win = createMainWindow()
  const original = getSettings().ui.theme
  lines.push('原始主题 = ' + original)

  if (win.webContents.isLoading()) {
    await new Promise<void>((r) => win.webContents.once('did-finish-load', () => r()))
  }
  // 等 React 首屏 + 模型列表 + Live2D 首帧稳定下来，否则第一项测的是启动开销
  await sleep(5000)
  lines.push('窗口内容尺寸 = ' + JSON.stringify(win.getContentBounds()))
  lines.push('')
  lines.push('theme        fps   mean   p50    p95    max    jank  切mean  切max  切jank')
  lines.push('---------------------------------------------------------------------------')

  const rows: { theme: string; fps: number; p95: number; max: number; jank: number; sw: number; swMax: number; swJank: number }[] = []
  for (const theme of THEMES) {
    const s = getSettings()
    const next = saveSettings({ ui: { ...s.ui, theme, motion: true } })
    broadcast('store:settingsChanged', next)
    // 切主题当下的这一段时间才是「切换很卡」的地方：立刻开始采，不等它
    const sw = (await win.webContents.executeJavaScript(MEASURE)) as {
      mean: number
      p95: number
      max: number
      jank: number
      fps: number
    }
    // 之后再量稳态
    await sleep(1200)
    const st = (await win.webContents.executeJavaScript(MEASURE)) as {
      mean: number
      p50: number
      p95: number
      max: number
      jank: number
      fps: number
    }
    rows.push({
      theme,
      fps: st.fps,
      p95: st.p95,
      max: st.max,
      jank: st.jank,
      sw: sw.mean,
      swMax: sw.max,
      swJank: sw.jank
    })
    lines.push(
      theme.padEnd(13) +
        String(st.fps).padStart(5) +
        String(st.mean).padStart(7) +
        String(st.p50).padStart(7) +
        String(st.p95).padStart(7) +
        String(st.max).padStart(7) +
        String(st.jank).padStart(9) +
        String(sw.mean).padStart(8) +
        String(sw.max).padStart(8) +
        String(sw.jank).padStart(8)
    )
    try {
      const img = await win.webContents.capturePage()
      writeFileSync(join(outDir, theme + '.png'), img.toPNG())
    } catch (e: any) {
      lines.push('  (截图失败：' + String(e?.message || e) + ')')
    }
    // 截图 + PNG 编码是主进程的同步重活，会顺带把渲染进程卡一帧。
    // 不等它过去就切下一个主题，会把「截图的账」算到下一次「切换」头上（实测能差 10 倍）。
    await sleep(2000)
  }

  /*
   * 成本拆分：直接在渲染层改 data-theme（绕过 React / zustand / Lottie），
   * 分别量「样式重算」「强制布局」「下一帧（绘制 + 合成）」。
   * 这样才能判断卡顿到底是 JS、样式，还是绘制。
   */
  lines.push('')
  lines.push('=== 直接改 data-theme 的成本拆分（ms） ===')
  lines.push('theme        样式重算   强制布局   下一帧(绘制+合成)')
  lines.push('-------------------------------------------------')
  for (const theme of THEMES) {
    const js =
      '(async () => {' +
      'const t0 = performance.now();' +
      'document.documentElement.setAttribute("data-theme", ' +
      JSON.stringify(theme) +
      ');' +
      'const t1 = performance.now();' +
      'void document.documentElement.offsetHeight;' +
      'const t2 = performance.now();' +
      'await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));' +
      'const t3 = performance.now();' +
      'return { s: +(t1 - t0).toFixed(1), l: +(t2 - t1).toFixed(1), f: +(t3 - t2).toFixed(1) };' +
      '})()'
    const r = (await win.webContents.executeJavaScript(js)) as { s: number; l: number; f: number }
    lines.push(
      theme.padEnd(13) + String(r.s).padStart(9) + String(r.l).padStart(11) + String(r.f).padStart(19)
    )
    await sleep(500)
  }

  /*
   * 露营风舞台篝火：不只是「挂上了」，还要确认画出来的东西真的落在容器里。
   * 这里踩过一个坑：生成 Lottie 时图元坐标和图层坐标叠加，图形被推到 240x240 视口外，
   * 结果 SVG 明明在、却什么都看不见。断言用「有填充的图形与容器矩形相交」来兜住这类问题。
   */
  lines.push('')
  lines.push('=== 露营风舞台篝火 ===')
  {
    const s = getSettings()
    broadcast('store:settingsChanged', saveSettings({ ui: { ...s.ui, theme: 'yuru', motion: true } }))
    await sleep(2500)
    const info = (await win.webContents.executeJavaScript(
      '(function(){' +
        'var f=document.querySelector(".stage-fire");' +
        'if(!f) return {missing:true};' +
        'var svg=f.querySelector("svg");' +
        'if(!svg) return {noSvg:true, children:f.children.length};' +
        'var box=f.getBoundingClientRect();' +
        'var shapes=svg.querySelectorAll("path,rect,ellipse,circle");' +
        'var visible=0, outside=0;' +
        'for(var i=0;i<shapes.length;i++){var e=shapes[i];' +
        'if(!e.getAttribute("fill")||e.getAttribute("fill")==="none")continue;' +
        'var b=e.getBoundingClientRect();' +
        'if(!b.width||!b.height){outside++;continue;}' +
        'if(b.right<box.left||b.left>box.right||b.bottom<box.top||b.top>box.bottom){outside++;continue;}' +
        'visible++;}' +
        'var g=svg.querySelector("g g");' +
        'return {children:f.children.length, svg:1, box:[Math.round(box.width),Math.round(box.height)],' +
        ' filledInView:visible, outside:outside,' +
        ' layerT:g?(g.getAttribute("transform")||"-"):"-"};' +
        '})()'
    )) as Record<string, unknown>
    const okFire = !info.missing && !info.noSvg && (info.filledInView as number) > 0
    lines.push('  .stage-fire => ' + JSON.stringify(info))
    lines.push('  ' + (okFire ? 'OK   ' : 'FAIL ') + '篝火动画的图形确实落在舞台容器里')
  }

  // 还原用户原本的主题
  const s2 = getSettings()
  broadcast('store:settingsChanged', saveSettings({ ui: { ...s2.ui, theme: original } }))

  lines.push('')
  const worst = rows.slice().sort((a, b) => b.p95 - a.p95)[0]
  const worstSwitch = rows.slice().sort((a, b) => b.swMax - a.swMax)[0]
  const avg = rows.reduce((a, b) => a + b.fps, 0) / rows.length
  lines.push('稳态最差 p95 = ' + worst.theme + ' ' + worst.p95 + 'ms')
  lines.push('切换最差单帧 = ' + worstSwitch.theme + ' ' + worstSwitch.swMax + 'ms')
  lines.push('平均 fps = ' + avg.toFixed(1))
  lines.push('截图目录 = ' + outDir)
  lines.push('RESULT: ' + (rows.every((r) => r.fps >= 30) ? 'ALL PASS（各主题都在 30fps 以上）' : 'FAILED（有主题低于 30fps）'))
  return lines.join(String.fromCharCode(10))
}

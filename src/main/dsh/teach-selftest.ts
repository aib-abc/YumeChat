import { app } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  detectEnv,
  narrate,
  newProject,
  planAndScript,
  projectDir,
  renderScene,
  renderWithFix,
  saveProject,
  syncSceneTimings,
} from './teach'
import { getCharacters, getSettings } from '../store'

const buf: string[] = []
function line(s: string): void {
  buf.push(s)
}

/**
 * 教学全链路自检：建项目 → 智能体写 Manim 脚本 → 渲染出 mp4。
 * 结果写到数据目录的 teach-selftest.txt。
 */
export async function runTeachSelfTest(question?: string): Promise<void> {
  const st = getSettings()
  const env = await detectEnv(st.manim)
  line('Manim 环境：' + env.message)
  line('  python = ' + env.python)
  line('  ffmpeg = ' + env.ffmpeg + '  latex = ' + env.latex)
  if (!env.ok) {
    line('RESULT: FAILED（没有可用的 manim）')
    writeFileSync(join(app.getPath('userData'), 'teach-selftest.txt'), buf.join('\n'), 'utf-8')
    return
  }

  const q = question || '求 1 到 100 的所有整数之和，用图形化的方式讲清楚为什么等于 5050'
  line('题目：' + q)
  const project = newProject(q, '用动画展示配对求和的思路，最后给出公式与结果')
  line('项目 id：' + project.id)

  const emit = (p: any): void => {
    line('  [' + p.phase + '] ' + String(p.message || '').slice(0, 160))
  }

  const t0 = Date.now()
  line('--- 阶段一：智能体生成脚本 ---')
  const afterPlan = await planAndScript(project, { agent: st.agent, manim: st.manim }, emit)
  line('脚本耗时 ' + (Date.now() - t0) + 'ms，状态=' + afterPlan.status)
  line('scene.py = ' + (afterPlan.sceneFile || '(无)'))
  line('分段数 = ' + afterPlan.segments.length)
  for (const s of afterPlan.segments) line('  ' + s.section + ' (' + s.seconds + 's) ' + s.narration.slice(0, 70))
  if (afterPlan.status === 'error') {
    line('错误：' + afterPlan.error)
    line('--- 智能体日志尾部 ---')
    line(afterPlan.log.slice(-1500))
    line('RESULT: FAILED')
    writeFileSync(join(app.getPath('userData'), 'teach-selftest.txt'), buf.join('\n'), 'utf-8')
    return
  }

  line('--- 阶段二：旁白配音 ---')
  const t2 = Date.now()
  let voiced = afterPlan
  try {
    voiced = await narrate(
      afterPlan,
      { agent: st.agent, manim: st.manim, chatEngine: st.tts.engine } as any,
      emit,
      (id: string) => {
        const ch = getCharacters().find((c) => c.id === st.activeCharacterId)
        const voice =
          ch?.voiceOverride ||
          st.voices.find((v) => v.id === (id || ch?.voicePresetId)) ||
          st.voices[0] ||
          null
        return { voice, cfg: st.tts }
      }
    )
    const withVoice = voiced.segments.filter((s) => s.measured)
    line('配音耗时 ' + (Date.now() - t2) + 'ms，成功 ' + withVoice.length + '/' + voiced.segments.length + ' 段')
    for (const sg of withVoice) line('  ' + sg.section + ' 实测 ' + sg.measured?.toFixed(2) + 's')
    if (!withVoice.length) line('（没有配出任何语音，检查 Edge 语音是否可用）')
  } catch (e: any) {
    line('配音抛错：' + String(e?.message || e))
  }
  void t2

  if (voiced.sceneFile && st.manim.syncTiming) {
    const sr = syncSceneTimings(voiced.sceneFile, voiced.segments, emit, voiced.id)
    line('时长回写：' + sr.message)
  }

  line('--- 阶段三：渲染与合流 ---')
  const t1 = Date.now()
  const rw = await renderWithFix(voiced, { agent: st.agent, manim: st.manim }, emit)
  const done = rw.project
  line('渲染耗时 ' + (Date.now() - t1) + 'ms，状态=' + done.status + '，尝试=' + rw.attempts + '，错误类型=' + rw.errorType)
  line('视频 = ' + (done.videoFile || '(无)'))
  if (done.status !== 'ready') {
    line('错误：' + done.error)
    line('--- 渲染日志尾部 ---')
    line(done.log.slice(-2000))
    line('RESULT: FAILED')
  } else {
    line('RESULT: ALL PASS')
  }
  writeFileSync(join(app.getPath('userData'), 'teach-selftest.txt'), buf.join('\n'), 'utf-8')
}


/**
 * 「教学渲染链路」自检：不依赖智能体，自己写一个三段 Manim 场景，
 * 完整跑一遍 配音 → 实测时长回写 → 渲染(--save_sections) → 合流。
 * 用来验证：内置 Manim 可用、scene.py 文件头不会被截断、成片取到主视频、
 * 分段真实时长写回成功。结果写到数据目录的 teach-render-selftest.txt。
 */
export async function runTeachRenderSelfTest(): Promise<void> {
  const st = getSettings()
  const buf: string[] = []
  const line = (s: string): void => {
    buf.push(s)
  }
  const emit = (p: any): void => {
    line('  [' + p.phase + '] ' + String(p.message || '').slice(0, 160))
  }
  const finish = (): void => {
    writeFileSync(join(app.getPath('userData'), 'teach-render-selftest.txt'), buf.join('\n'), 'utf-8')
  }

  const env = await detectEnv(st.manim)
  line('Manim 环境：' + env.message)
  line('  python = ' + env.python + '  source = ' + env.source)
  if (!env.ok) {
    line('RESULT: FAILED（没有可用的 manim）')
    finish()
    return
  }

  const project = newProject('自检：含参导数求参数范围', '验证配音与渲染全链路，不依赖智能体')
  const scene = [
    'from manim import *',
    '',
    '',
    'class TeachScene(Scene):',
    '    def construct(self):',
    '        self.next_section("s1")',
    '        self.play(Write(Text("含参导数求范围", font="Microsoft YaHei", font_size=40)))',
    '        self.wait(1)',
    '',
    '        self.next_section("s2")',
    '        self.play(Write(Text("f(x)=x³-3x²+ax", font="Microsoft YaHei", font_size=36)))',
    '        self.wait(1)',
    '',
    '        self.next_section("s3")',
    '        self.play(Write(Text("a ≥ 3", font="Microsoft YaHei", font_size=48)))',
    '        self.wait(1)'
  ].join('\n')
  const scenePath = join(projectDir(project.id), 'scene.py')
  writeFileSync(scenePath, scene, 'utf-8')
  project.sceneFile = scenePath
  project.segments = [
    { id: 'seg1', section: 's1', narration: '先看题目，这是一个含参数的导数问题。', seconds: 5 },
    { id: 'seg2', section: 's2', narration: '把函数求导，列出恒成立的不等式。', seconds: 5 },
    { id: 'seg3', section: 's3', narration: '最后得到参数的取值范围。', seconds: 5 }
  ]
  saveProject(project)
  line('项目 id：' + project.id)

  line('--- 阶段一：旁白配音 ---')
  const voiceOf = (id: string): { voice: any; cfg: any } => {
    const ch = getCharacters().find((c) => c.id === st.activeCharacterId)
    const voice =
      ch?.voiceOverride ||
      st.voices.find((v) => v.id === (id || ch?.voicePresetId)) ||
      st.voices[0] ||
      null
    return { voice, cfg: st.tts }
  }
  const voiced = await narrate(
    project,
    { agent: st.agent, manim: st.manim, chatEngine: st.tts.engine } as any,
    emit,
    voiceOf
  )
  const withVoice = voiced.segments.filter((s) => s.measured)
  line('配音成功 ' + withVoice.length + '/' + voiced.segments.length + ' 段')
  for (const sg of withVoice) line('  ' + sg.section + ' 实测 ' + sg.measured?.toFixed(2) + 's')

  line('--- 阶段二：实测时长回写 ---')
  const sr = syncSceneTimings(voiced.sceneFile, voiced.segments, emit, voiced.id)
  line('回写结果：' + sr.message)
  const after = readFileSync(voiced.sceneFile, 'utf-8')
  const headerOk = after.startsWith('from manim import *')
  line('scene.py 文件头保留：' + (headerOk ? 'YES' : 'NO（被截断）'))

  line('--- 阶段三：渲染与合流 ---')
  const done = await renderScene(voiced, { agent: st.agent, manim: st.manim }, emit)
  line('渲染状态：' + done.status)
  line('成片：' + (done.videoFile || '(无)'))
  line('分段真实时长：' + done.segments.map((s) => s.section + '=' + (s.videoDur ?? '-')).join(', '))
  // 合流后成片是 TeachScene-narrated.mp4；只要不是 sections / partial 里的碎片就算对
  const mainOk = !!done.videoFile && /TeachScene(-narrated)?\.mp4$/i.test(done.videoFile)
  line('成片为主视频：' + (mainOk ? 'YES' : 'NO'))
  line(done.status === 'ready' && mainOk && headerOk ? 'RESULT: ALL PASS' : 'RESULT: FAILED')
  finish()
}

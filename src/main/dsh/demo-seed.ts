import { app } from 'electron'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { teachRoot } from './teach'
import type { TeachProject, TeachSegment } from '../../shared/types'

/** 默认（内置）讲解的固定 id 前缀，界面据此显示「默认讲解」标记 */
export const DEMO_PREFIX = 'demo-'

/** 旧版本内置示例，升级时清理掉，避免列表里出现重复的默认讲解 */
const LEGACY_DEMO_IDS = ['demo-integral']

interface DemoItem {
  id: string
  dir: string
  title?: string
  question?: string
  brief?: string
}

/** 内置演示资源根目录（打包后在 resources/runtime/demo） */
function demoRoot(): string {
  const candidates = [
    join(process.resourcesPath || '', 'runtime', 'demo'),
    join(app.getAppPath(), 'runtime', 'demo'),
    join(app.getAppPath(), '..', 'runtime', 'demo')
  ]
  return candidates.find((p) => existsSync(join(p, 'index.json')) || existsSync(join(p, 'demo.mp4'))) || ''
}

/** 读内置清单；没有 index.json 时退回「单示例」的老结构 */
function readIndex(root: string): { version: string; items: DemoItem[] } {
  try {
    const j = JSON.parse(readFileSync(join(root, 'index.json'), 'utf-8').replace(/^\uFEFF/, ''))
    const items: DemoItem[] = Array.isArray(j?.items)
      ? j.items
          .filter((x: any) => x && x.id && x.dir)
          .map((x: any) => ({ id: String(x.id), dir: String(x.dir), title: x.title, question: x.question, brief: x.brief }))
      : []
    if (items.length) return { version: String(j.version || 'v1'), items }
  } catch {
    /* fallthrough */
  }
  return {
    version: 'legacy-v1',
    items: [{ id: 'demo-derivative', dir: '.', title: undefined, question: undefined, brief: undefined }]
  }
}

function voiceUrlOf(dir: string, id: string, section: string): string | undefined {
  for (const ext of ['mp3', 'wav', 'm4a', 'ogg']) {
    if (existsSync(join(dir, 'voice', section + '.' + ext))) {
      return 'yuki://teach/' + id + '/voice/' + section + '.' + ext
    }
  }
  return undefined
}

function buildProject(item: DemoItem, src: string, dir: string): TeachProject {
  let plan: any = null
  try {
    plan = JSON.parse(readFileSync(join(src, 'plan.json'), 'utf-8').replace(/^\uFEFF/, ''))
  } catch {
    plan = null
  }
  const segments: TeachSegment[] = (plan?.segments || []).map((s: any, i: number) => {
    const section = String(s.section || 's' + (i + 1))
    return {
      id: 'seg' + (i + 1),
      section,
      narration: String(s.narration || ''),
      seconds: Math.max(2, Number(s.seconds) || 5),
      measured: typeof s.measured === 'number' ? s.measured : undefined,
      videoStart: typeof s.videoStart === 'number' ? s.videoStart : undefined,
      videoDur: typeof s.videoDur === 'number' ? s.videoDur : undefined,
      voiceUrl: voiceUrlOf(dir, item.id, section)
    }
  })
  const total =
    typeof plan?.totalDuration === 'number'
      ? plan.totalDuration
      : segments.reduce((a, s) => a + (s.videoDur || s.measured || s.seconds || 0), 0)
  return {
    id: item.id,
    title: String(item.title || plan?.title || '默认讲解'),
    question: String(item.question || plan?.question || ''),
    brief: String(item.brief || '这是软件内置的默认讲解，打开就能看。'),
    segments,
    sceneFile: existsSync(join(dir, 'scene.py')) ? join(dir, 'scene.py') : '',
    videoFile: join(dir, 'demo.mp4'),
    status: 'ready',
    log: '内置默认讲解：无需配置 Manim，也无需联网，打开即可播放；分段语音与画面同步，可用于 Live2D 口型。',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    duration: total,
    // 新版演示把字幕烧进了画面：界面上就不再在视频下方重复显示一遍
    burnedSubs: plan?.burnedSubs === true
  }
}

/**
 * 首次启动时把内置的默认讲解放进教学目录，做到开箱即用。
 * 用清单里的版本号判断：内容升级后自动替换；用户删掉后不会反复重建。
 */
export function seedDemoLesson(): { ok: boolean; message: string } {
  const root = demoRoot()
  if (!root) return { ok: false, message: '没有内置示例资源' }
  const idx = readIndex(root)
  const teach = teachRoot()
  const seeded = join(teach, '.demo-seeded')
  let cur = ''
  try {
    cur = readFileSync(seeded, 'utf-8').trim()
  } catch {
    cur = ''
  }
  if (cur === idx.version) return { ok: false, message: '示例已是最新' }

  let ok = 0
  const errors: string[] = []
  for (const item of idx.items) {
    const src = item.dir === '.' ? root : join(root, item.dir)
    if (!existsSync(join(src, 'demo.mp4'))) {
      errors.push(item.id + ': 缺少 demo.mp4')
      continue
    }
    const dest = join(teach, item.id)
    try {
      if (existsSync(dest)) rmSync(dest, { recursive: true, force: true })
      mkdirSync(dest, { recursive: true })
      cpSync(join(src, 'demo.mp4'), join(dest, 'demo.mp4'))
      cpSync(join(src, 'plan.json'), join(dest, 'plan.json'))
      if (existsSync(join(src, 'scene.py'))) cpSync(join(src, 'scene.py'), join(dest, 'scene.py'))
      if (existsSync(join(src, 'voice'))) cpSync(join(src, 'voice'), join(dest, 'voice'), { recursive: true })
      const project = buildProject(item, src, dest)
      writeFileSync(join(dest, 'project.json'), JSON.stringify(project, null, 2), 'utf-8')
      ok++
    } catch (e: any) {
      errors.push(item.id + ': ' + String(e?.message || e))
    }
  }

  for (const old of LEGACY_DEMO_IDS) {
    try {
      const d = join(teach, old)
      if (existsSync(d)) rmSync(d, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
  // 内置示范换了一批：清单里已经没有的 demo-* 旧示范从列表里删掉（用户自己的讲解不是 demo- 开头，不受影响）
  const keep = new Set(idx.items.map((it) => it.id))
  try {
    for (const name of readdirSync(teach)) {
      if (!name.startsWith('demo-') || keep.has(name)) continue
      try {
        rmSync(join(teach, name), { recursive: true, force: true })
      } catch {
        /* 被占用就下次再删 */
      }
    }
  } catch {
    /* ignore */
  }

  if (ok === 0) return { ok: false, message: '复制内置示例失败：' + errors.join('；') }
  try {
    writeFileSync(seeded, idx.version, 'utf-8')
  } catch {
    /* ignore */
  }
  return {
    ok: true,
    message: '已放入 ' + ok + ' 个内置默认讲解' + (errors.length ? '（部分失败：' + errors.join('；') + '）' : '')
  }
}

/** 演示资源是否可用 */
export function demoAvailable(): boolean {
  return !!demoRoot()
}

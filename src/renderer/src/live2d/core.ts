import type { Live2DModelMeta } from '../../../shared/types'

type Core = Live2DModelMeta['core']
type Display = typeof import('pixi-live2d-display/cubism2')
const engines = new Map<Core, Promise<Display>>()

function inject(core: Core): Promise<void> {
  const available = (): boolean => !!(window as any)[core === 'cubism2' ? 'Live2D' : 'Live2DCubismCore']
  const file = core === 'cubism2' ? 'live2d.min.js' : 'live2dcubismcore.min.js'
  if (available()) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'yuki://runtime/core/' + file
    const finish = (): void => {
      clearTimeout(timer)
      script.remove()
      script.onerror = script.onload = null
      if (available()) resolve()
      else reject(new Error('无法载入 ' + file + '，请在「模型」页安装对应运行库后重试。'))
    }
    const timer = setTimeout(finish, 15000)
    script.onload = finish
    script.onerror = finish
    document.head.appendChild(script)
  })
}

/** 组合入口在求值时会同时访问两种全局对象，缺任意一个都将导致另一个不可用。 */
export function loadDisplay(core: Core): Promise<Display> {
  const existing = engines.get(core)
  if (existing) return existing
  const task = inject(core).then(async () => {
    const display = core === 'cubism2'
      ? await import('pixi-live2d-display/cubism2')
      : await import('pixi-live2d-display/cubism4')
    // 音效由宿主的 audioBus 播放并驱动口型，两种引擎有独立的配置对象。
    Object.assign(display.config, {
      sound: false, motionFadingDuration: 300, idleMotionFadingDuration: 1500, expressionFadingDuration: 300
    })
    return display
  }).catch(error => {
    // 用户补装引擎后允许在当前页面重试。
    engines.delete(core)
    throw error
  })
  engines.set(core, task)
  return task
}

/** 某些包会列出已经删除的动作。只过滤失效引用，绝不改动模型原文件。 */
export async function modelSource(meta: Live2DModelMeta): Promise<string | Record<string, unknown>> {
  const url = 'yuki://model/' + encodeURIComponent(meta.id) + '/' +
    meta.entry.split('/').map(encodeURIComponent).join('/')
  if (!meta.missingMotions?.length) return url
  const response = await fetch(url)
  if (!response.ok) throw new Error('无法读取 ' + meta.entry)
  const raw = await response.json()
  const groups = meta.core === 'cubism2' ? raw.motions : raw.FileReferences?.Motions
  const missing = new Set(meta.missingMotions)
  for (const [group, clips] of Object.entries(groups || {})) {
    if (!Array.isArray(clips)) continue
    groups[group] = clips.filter(clip => !missing.has(clip?.file || clip?.File))
    if (!groups[group].length) delete groups[group]
  }
  return { ...raw, url }
}

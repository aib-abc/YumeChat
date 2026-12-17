import type { Live2DModelMeta } from '../../../shared/types'

type Core = Live2DModelMeta['core']
type Display = typeof import('pixi-live2d-display/cubism2')
const engines = new Map<Core, Promise<Display>>()

// pixi-live2d-display 0.4 reads Cubism 4's per-drawable render order.
// Purism 1.1 exposes this same live WASM view on Model (including in its v5 build).
function adaptPurism(core: any): typeof window.Live2DCubismCore {
  const { Model } = core
  class PixiModel extends Model {
    static fromMoc(moc: unknown) {
      const model = Model.fromMoc(moc)
      if (!model) return model
      const { drawables } = model
      drawables.renderOrders ??= model.renderOrders
      // Pixi clears the clipping texture every frame, then draws only masks
      // marked as moved. Its update() resets flags *before* that draw pass.
      // Keep only mask sources dirty, including static eye and mouth masks.
      const sources = new Set<number>()
      for (const mask of drawables.masks) for (const index of mask) sources.add(index)
      if (sources.size) {
        const reset = drawables.resetDynamicFlags.bind(drawables)
        const vertexPositionsChanged = 1 << 5
        drawables.resetDynamicFlags = () => {
          reset()
          for (const index of sources) drawables.dynamicFlags[index] |= vertexPositionsChanged
        }
      }
      return model
    }
  }
  return Object.assign(Object.create(core), { Model: PixiModel })
}

function inject(core: Core, renderer?: Live2DModelMeta['renderer']): Promise<void> {
  if (core === 'cubism2' && renderer === 'legacy') {
    return import('./legacy/engine').then(module => module.installLegacy())
  }
  const purism = core === 'cubism4' && renderer === 'purism'
  const available = (): boolean => !!(window as any)[core === 'cubism2' ? 'Live2D' : 'Live2DCubismCore']
  const file = core === 'cubism2' ? 'live2d.min.js' : 'live2dcubismcore.min.js'
  if (available()) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = purism ? 'yuki://runtime/purism/purismcore.js' : 'yuki://runtime/core/' + file
    const finish = (): void => {
      clearTimeout(timer)
      script.remove()
      script.onerror = script.onload = null
      if (purism && (window as any).PurismCore) window.Live2DCubismCore = adaptPurism((window as any).PurismCore)
      if (available()) resolve()
      else reject(new Error('无法载入 ' + (purism ? 'Purism Core' : file) + '，请确认程序已经完整解压。'))
    }
    const timer = setTimeout(finish, 15000)
    script.onload = finish
    script.onerror = finish
    document.head.appendChild(script)
  })
}

/** 组合入口在求值时会同时访问两种全局对象，缺任意一个都将导致另一个不可用。 */
export function loadDisplay(core: Core, renderer?: Live2DModelMeta['renderer']): Promise<Display> {
  const existing = engines.get(core)
  if (existing) return existing
  const task = inject(core, renderer).then(async () => {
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

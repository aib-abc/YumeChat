import type { CharacterCard, Live2DBinding, Live2DModelMeta, Live2DSettings, TapBehavior } from '../../../shared/types'

/** 显式绑定优先。首次启动使用带待机动作的内置模型，跳过缺少引擎的候选。 */
export function pickStageModel(models: Live2DModelMeta[], preferred = ''): Live2DModelMeta | undefined {
  const bound = models.find(model => model.id === preferred)
  if (bound) return bound
  const builtins = models.filter(model => model.bundled)
  const ready = builtins.filter(model => model.coreAvailable !== false)
  const installed = models.filter(model => model.coreAvailable !== false)
  return ready.find(model => /^hiyori$/i.test(model.name))
    || ready.find(model => model.motions.some(group => /^idle$/i.test(group)))
    || ready[0]
    || (installed.length === 1 ? installed[0] : undefined)
    || builtins.find(model => /^hiyori$/i.test(model.name))
    || builtins[0]
    || (models.length === 1 ? models[0] : undefined)
}

export interface ResolvedStage {
  modelId: string
  scale: number
  offsetX: number
  offsetY: number
  mouthParam: string
  idleMotionGroup: string
  bindings: Live2DBinding[]
  tapBehavior: TapBehavior
  /** 该角色是否有专属模型（决定缩放/位置写回角色还是全局） */
  perCharacter: boolean
}

export const TAP_OPTIONS: { value: TapBehavior; label: string; icon: string; hint: string }[] = [
  { value: 'off', label: '关', icon: 'mute', hint: '点击模型不做任何反应' },
  { value: 'motion', label: '动作', icon: 'spark', hint: '只播动作与模型自带音效，不打扰对话' },
  { value: 'voice', label: '台词', icon: 'volume', hint: '播动作 + 说一句绑定台词（走语音合成，不进对话记录）' },
  { value: 'chat', label: 'AI 接话', icon: 'chat', hint: '让 AI 真的开口接话，会写进对话记录' }
]

/**
 * 合并「角色专属舞台」与全局 Live2D 设置。
 * 角色级配置优先，缺省项回落到全局，这样多角色可以各自一套模型 / 缩放 / 点击绑定 / 音色。
 */
export function resolveStage(character: CharacterCard | undefined, l2d: Live2DSettings): ResolvedStage {
  const st = character?.stage ?? null
  const modelId = st?.modelId || character?.modelId || l2d.modelId || ''
  return {
    modelId,
    scale: st?.scale ?? l2d.scale,
    offsetX: st?.offsetX ?? l2d.offsetX,
    offsetY: st?.offsetY ?? l2d.offsetY,
    mouthParam: st?.mouthParam || l2d.mouthParam,
    idleMotionGroup: st?.idleMotionGroup || l2d.idleMotionGroup,
    bindings: st && !st.useGlobalBindings ? st.bindings : l2d.bindings,
    tapBehavior: (st?.tapBehavior || l2d.tapBehavior || 'chat') as TapBehavior,
    perCharacter: !!(st && st.modelId)
  }
}

/** 点击行为是否要触发 AI 对话 */
export function tapTriggersChat(behavior: TapBehavior): boolean {
  return behavior === 'chat'
}

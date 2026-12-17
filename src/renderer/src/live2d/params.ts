export type CoreKind = 'cubism2' | 'cubism4'

export interface ParamSlots {
  angleX: string[]
  angleY: string[]
  angleZ: string[]
  eyeBallX: string[]
  eyeBallY: string[]
  eyeLOpen: string[]
  eyeROpen: string[]
  mouthOpen: string[]
  mouthForm: string[]
  bodyAngleX: string[]
  bodyAngleY: string[]
  browLY: string[]
  browRY: string[]
}

export const SLOTS_C4: ParamSlots = {
  angleX: ['ParamAngleX'],
  angleY: ['ParamAngleY'],
  angleZ: ['ParamAngleZ'],
  eyeBallX: ['ParamEyeBallX'],
  eyeBallY: ['ParamEyeBallY'],
  eyeLOpen: ['ParamEyeLOpen'],
  eyeROpen: ['ParamEyeROpen'],
  mouthOpen: ['ParamMouthOpenY', 'ParamMouthOpen', 'MouthOpenY', 'ParamMouthY'],
  mouthForm: ['ParamMouthForm'],
  bodyAngleX: ['ParamBodyAngleX'],
  bodyAngleY: ['ParamBodyAngleY'],
  browLY: ['ParamBrowLY'],
  browRY: ['ParamBrowRY']
}

export const SLOTS_C2: ParamSlots = {
  angleX: ['PARAM_ANGLE_X'],
  angleY: ['PARAM_ANGLE_Y'],
  angleZ: ['PARAM_ANGLE_Z'],
  eyeBallX: ['PARAM_EYE_BALL_X'],
  eyeBallY: ['PARAM_EYE_BALL_Y'],
  eyeLOpen: ['PARAM_EYE_L_OPEN'],
  eyeROpen: ['PARAM_EYE_R_OPEN'],
  mouthOpen: ['PARAM_MOUTH_OPEN_Y'],
  mouthForm: ['PARAM_MOUTH_FORM'],
  bodyAngleX: ['PARAM_BODY_ANGLE_X'],
  bodyAngleY: ['PARAM_BODY_ANGLE_Y'],
  browLY: ['PARAM_BROW_L_Y'],
  browRY: ['PARAM_BROW_R_Y']
}

/** 读取模型实际拥有的参数 ID 列表（Cubism 4 可枚举；Cubism 2 用标准名） */
export function listParamIds(coreModel: any, kind: CoreKind): string[] {
  if (kind === 'cubism4') {
    const ids = coreModel?._model?.parameters?.ids
    if (Array.isArray(ids)) return ids.map((x: unknown) => String(x))
    try {
      const n = coreModel.getParameterCount?.()
      if (typeof n === 'number') {
        const out: string[] = []
        for (let i = 0; i < n; i++) {
          const id = coreModel._parameterIds?.at?.(i)
          if (id) out.push(String(id.getString?.().s ?? id))
        }
        if (out.length) return out
      }
    } catch {
      /* ignore */
    }
    return []
  }
  return Object.values(SLOTS_C2).flat()
}

export interface ParamBridge {
  set(id: string, value: number): void
  add(id: string, value: number): void
  has(id: string): boolean
  resolve(candidates: string[]): string
  ids: string[]
}

export function makeParamBridge(coreModel: any, kind: CoreKind): ParamBridge {
  const ids = listParamIds(coreModel, kind)
  const known = new Set(ids)
  const cache = new Map<string, boolean>()

  /**
   * 是否真的拥有该参数。
   *
   * Cubism 4 可以直接枚举参数名（内核里 `parameters.ids` 是真实的字符串数组），
   * 所以优先查名单；拿不到名单才退回去探测。
   *
   * Cubism 2.1 **无法枚举**参数，`SLOTS_C2` 只是「常见参数名」，并不代表模型真的有；
   * 因此必须优先用 `getParamIndex()` 探测——否则会把一个不存在的参数当成已识别，
   * 写进去静默失效，表现就是「嘴型参数看起来对了，但嘴不动」。
   */
  const has = (id: string): boolean => {
    if (!id) return false
    const c = cache.get(id)
    if (c !== undefined) return c
    let ok = false
    try {
      if (kind === 'cubism4') {
        if (known.size) ok = known.has(id)
        else if (typeof coreModel.getParameterIndex === 'function') ok = coreModel.getParameterIndex(id) >= 0
        else ok = typeof coreModel.getParameterValueById === 'function'
      } else if (typeof coreModel.getParamIndex === 'function') {
        ok = coreModel.getParamIndex(id) >= 0
      } else if (typeof coreModel.getParamFloat === 'function') {
        ok = typeof coreModel.getParamFloat(id) === 'number'
      } else {
        ok = known.has(id)
      }
    } catch {
      ok = false
    }
    cache.set(id, ok)
    return ok
  }

  const set = (id: string, value: number): void => {
    if (!id || !has(id)) return
    try {
      if (kind === 'cubism4') coreModel.setParameterValueById(id, value)
      else coreModel.setParamFloat(id, value)
    } catch {
      /* ignore */
    }
  }

  const add = (id: string, value: number): void => {
    if (!id || !has(id)) return
    try {
      if (kind === 'cubism4') coreModel.addParameterValueById(id, value)
      else coreModel.addToParamFloat(id, value)
    } catch {
      /* ignore */
    }
  }

  const resolve = (candidates: string[]): string => {
    for (const c of candidates) if (has(c)) return c
    // 一个都不存在时返回空串：绝不能回落到 candidates[0]，
    // 那会得到一个「看起来解析成功、其实写不进去」的参数 id
    return ''
  }

  return { set, add, has, resolve, ids }
}

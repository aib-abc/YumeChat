import { Live2DStage } from '../../src/renderer/src/live2d/stage'
import { loadDisplay } from '../../src/renderer/src/live2d/core'
import React from 'react'
import { createRoot } from 'react-dom/client'
import Live2DBubble from '../../src/renderer/src/components/Live2DBubble'
import { live2dBus } from '../../src/renderer/src/store/bus'

const canvas = document.querySelector('canvas')
const stage = new Live2DStage()
let failure = ''
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

window.testBubble = async () => {
  const host = document.createElement('div')
  host.style.cssText = 'position:absolute; inset:0; width:320px; height:340px'
  document.body.appendChild(host)
  const root = createRoot(host)
  const ref = { current: stage }
  for (const pos of ['top', 'bottom', 'left', 'right']) {
    root.render(React.createElement(Live2DBubble, { stage: ref, position: pos }))
    for (let i = 0; !live2dBus.size && i < 30; i++) await delay(20)
    live2dBus.emit({ type: 'say', name: '测试角色', text: '台词'.repeat(90) })
    await delay(80)
    const bubble = host.querySelector('.l2d-caption')
    if (!bubble || bubble.dataset.position !== pos || getComputedStyle(bubble).pointerEvents !== 'none') {
      throw new Error('气泡显示异常 ' + pos)
    }
    const b = bubble.getBoundingClientRect()
    if (b.left < 0 || b.top < 0 || b.right > host.clientWidth || b.bottom > host.clientHeight) throw new Error('气泡超出舞台 ' + pos)
  }
  root.unmount()
  if (live2dBus.size) throw new Error('气泡组件未释放订阅')
  host.remove()
}

window.testEmpty = async () => {
  await stage.init(canvas, canvas.parentElement, { onError: text => { failure = text } })
  if (stage.hasModel || stage.app || stage.visibleBox()) throw new Error('空舞台错误地初始化了模型或渲染器')
  for (const type of ['cubism2', 'cubism4']) {
    const ok = await loadDisplay(type).then(() => true, () => false)
    if (ok) throw new Error('运行库被禁用后仍报告成功')
  }
}

window.addEventListener('error', e => { failure = e.error?.stack || e.message })
window.testModel = async meta => {
  const ok = await stage.load(meta, { offsetX: 0.5, offsetY: 0.5, userScale: 0.85 })
  if (!ok || !stage.hasModel) throw new Error(failure || '未加载模型')
  const groups = Object.keys(stage.motionGroups())
  const group = groups.find(g => /^tap_?body$/i.test(g)) || groups.find(g => !/^idle$/i.test(g)) || groups[0]
  let bounds = null
  for (let i = 0; i < 8 && !bounds; i++) {
    await delay(150)
    bounds = stage.visibleBox()
  }
  if (!bounds || bounds.w < 4 || bounds.h < 4) throw new Error('画布没有可见像素')
  if (meta.renderer === 'purism') {
    const model = stage.model.internalModel.coreModel
    const masks = model.getDrawableMasks()
    const sources = new Set(masks.flatMap(mask => Array.from(mask)))
    if (meta.name === 'Hiyori' && !sources.size) throw new Error('未读取眼部遮罩')
    for (const index of sources) {
      if (!model.getDrawableDynamicFlagVertexPositionsDidChange(index)) throw new Error('遮罩被错误跳过 ' + index)
    }
  }
  let animation = '无动作组'
  if (group) {
    const started = await stage.model.motion(group, 0, 3)
    if (!started) throw new Error('动作启动失败 ' + group)
    const initial = stage.snapshot()
    let changed = false
    for (let i = 0; i < 10; i++) {
      await delay(175)
      const next = stage.snapshot()
      if (next && initial && next !== initial) { changed = true; break }
    }
    if (!changed) throw new Error('动作期间渲染像素没有变化 ' + group)
    animation = group + ' 动作与像素变化通过'
  }
  stage.destroy()
  if (failure) throw new Error(failure)
  return [meta.name, meta.core, Math.round(bounds.w) + '×' + Math.round(bounds.h), animation].join(' · ')
}

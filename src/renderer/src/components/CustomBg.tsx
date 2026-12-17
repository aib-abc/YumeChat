import React from 'react'
import Icon from './Icon'
import { Field, Modal, Range, Seg } from './ui'
import { useApp } from '../store/app'
import type { BgSpec } from '../../../shared/types'
import { DEFAULT_BG } from '../../../shared/defaults'

/** 背景图在区域里怎么摆 */
const FITS: { value: BgSpec['fit']; label: string }[] = [
  { value: 'cover', label: '铺满' },
  { value: 'contain', label: '完整显示' },
  { value: 'stretch', label: '拉伸' },
  { value: 'tile', label: '平铺' },
  { value: 'custom', label: '自定义尺寸' }
]

function sizeOf(b: BgSpec): string {
  if (b.fit === 'cover') return 'cover'
  if (b.fit === 'contain') return 'contain'
  if (b.fit === 'stretch') return '100% 100%'
  if (b.fit === 'tile') return b.scale > 0 ? b.scale + '% auto' : 'auto'
  return Math.max(5, b.scale) + '% auto'
}

/**
 * 自定义背景层：铺在区域的最底下（父元素 isolation: isolate，这一层 z-index:-1），
 * 不挡点击、不影响原来的布局；url 为空时什么都不渲染 = 保持默认外观。
 */
export function CustomBg({ spec, className }: { spec: BgSpec | undefined; className?: string }): JSX.Element | null {
  const b = { ...DEFAULT_BG, ...(spec || {}) }
  if (!b.url) return null
  const dim = Math.max(0, Math.min(0.85, b.dim))
  return (
    <div
      className={'custom-bg' + (className ? ' ' + className : '')}
      aria-hidden
      style={{
        opacity: Math.max(0.05, Math.min(1, b.opacity)),
        filter: b.blur > 0 ? 'blur(' + b.blur + 'px)' : undefined,
        // 模糊会让边缘透出底色：放大一点把边缘藏到区域外
        inset: b.blur > 0 ? -b.blur * 2 + 'px' : 0,
        backgroundImage: 'linear-gradient(rgba(0,0,0,' + dim + '), rgba(0,0,0,' + dim + ')), url("' + b.url.replace(/"/g, '%22') + '")',
        backgroundSize: 'auto, ' + sizeOf(b),
        backgroundRepeat: 'no-repeat, ' + (b.fit === 'tile' ? 'repeat' : 'no-repeat'),
        backgroundPosition: '0 0, ' + b.posX + '% ' + b.posY + '%'
      }}
    />
  )
}

/** 背景编辑器：选图、摆放方式、尺寸、位置、透明度、压暗、模糊 */
export function BgEditor({ target }: { target: 'chatBg' | 'stageBg' }): JSX.Element {
  const ui = useApp((s) => s.settings.ui)
  const patch = useApp((s) => s.patchSettings)
  const b: BgSpec = { ...DEFAULT_BG, ...(ui[target] || {}) }
  const set = (p: Partial<BgSpec>): void => void patch({ ui: { ...ui, [target]: { ...b, ...p } } })
  const pick = async (): Promise<void> => {
    const r = await window.yuki.sys.importImage(target === 'chatBg' ? '选择聊天背景图' : '选择舞台背景图')
    if (r.ok && r.url) set({ url: r.url })
  }
  return (
    <div className="bg-editor">
      <div className="bg-preview">
        <CustomBg spec={b} />
        {!b.url ? <span className="bg-empty">未设置：使用当前主题的默认{target === 'chatBg' ? '聊天' : '舞台'}背景</span> : null}
      </div>
      <Field label="背景图">
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn sm primary" onClick={() => void pick()}>
            <Icon name="image" size={12} />
            {b.url ? '更换图片' : '选择图片'}
          </button>
          {b.url ? (
            <button className="btn sm ghost" onClick={() => set({ url: '' })}>
              恢复默认
            </button>
          ) : null}
        </div>
      </Field>
      {b.url ? (
        <>
          <Field label="摆放方式">
            <Seg value={b.fit} onChange={(v) => set({ fit: v as BgSpec['fit'] })} options={FITS} />
          </Field>
          {b.fit === 'custom' || b.fit === 'tile' ? (
            <Field label="图片宽度" tip="相对区域宽度的百分比，高度按比例">
              <Range value={b.scale} min={5} max={300} step={1} onChange={(v) => set({ scale: Math.round(v) })} format={(v) => Math.round(v) + '%'} />
            </Field>
          ) : null}
          {b.fit !== 'stretch' ? (
            <>
              <Field label="水平位置">
                <Range value={b.posX} min={0} max={100} step={1} onChange={(v) => set({ posX: Math.round(v) })} format={(v) => Math.round(v) + '%'} />
              </Field>
              <Field label="垂直位置">
                <Range value={b.posY} min={0} max={100} step={1} onChange={(v) => set({ posY: Math.round(v) })} format={(v) => Math.round(v) + '%'} />
              </Field>
            </>
          ) : null}
          <Field label="不透明度">
            <Range value={b.opacity} min={0.1} max={1} onChange={(v) => set({ opacity: v })} format={(v) => Math.round(v * 100) + '%'} />
          </Field>
          <Field label="压暗" tip="图太花时压暗一点，文字更清楚">
            <Range value={b.dim} min={0} max={0.8} onChange={(v) => set({ dim: v })} format={(v) => Math.round(v * 100) + '%'} />
          </Field>
          <Field label="模糊">
            <Range value={b.blur} min={0} max={20} step={1} onChange={(v) => set({ blur: Math.round(v) })} format={(v) => Math.round(v) + 'px'} />
          </Field>
        </>
      ) : null}
    </div>
  )
}

export function BgEditorModal({ target, onClose }: { target: 'chatBg' | 'stageBg'; onClose: () => void }): JSX.Element {
  return (
    <Modal title={target === 'chatBg' ? '聊天背景' : '舞台背景'} icon="image" onClose={onClose} width={560}>
      <BgEditor target={target} />
    </Modal>
  )
}

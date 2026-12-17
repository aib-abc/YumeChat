import React, { useEffect, useState } from 'react'
import Icon from './Icon'
import { Avatar, Field, Modal, Range, Seg, SwitchRow } from './ui'
import { useApp } from '../store/app'
import { uid } from '../lib/emitter'
import { DEFAULT_STAGE, DEFAULT_VOICE } from '../../../shared/defaults'
import type { CharacterCard, LoreEntry, TapBehavior } from '../../../shared/types'

const COLORS = ['#ff8fb1', '#b79cff', '#6ec6ff', '#6fe3bd', '#ffc46b', '#ff7a93', '#8ea8ff', '#f4a6ff']

function blank(): CharacterCard {
  return {
    id: uid('c'),
    name: '新角色',
    avatar: '',
    color: COLORS[Math.floor(Math.random() * COLORS.length)],
    persona: '',
    scenario: '',
    greeting: '',
    exampleDialog: '',
    extraSystem: '',
    tags: [],
    voicePresetId: 'default',
    voiceOverride: null,
    modelId: '',
    stage: { ...DEFAULT_STAGE },
    lorebook: [],
    createdAt: Date.now(),
    updatedAt: Date.now()
  }
}

export default function CharacterEditor(): JSX.Element | null {
  const editingId = useApp((s) => s.editingCharacterId)
  const characters = useApp((s) => s.characters)
  const models = useApp((s) => s.models)
  const voices = useApp((s) => s.settings.voices)
  const setEditing = useApp((s) => s.setEditingCharacter)
  const upsert = useApp((s) => s.upsertCharacter)
  const del = useApp((s) => s.deleteCharacter)
  const toast = useApp((s) => s.toast)
  const [draft, setDraft] = useState<CharacterCard | null>(null)
  const [tagInput, setTagInput] = useState('')

  useEffect(() => {
    if (!editingId) {
      setDraft(null)
      return
    }
    if (editingId === '__new__') setDraft(blank())
    else {
      const c = characters.find((x) => x.id === editingId)
      setDraft(c ? { ...c, tags: [...c.tags], lorebook: c.lorebook.map((l) => ({ ...l })) } : blank())
    }
  }, [editingId, characters])

  if (!draft) return null
  const up = (p: Partial<CharacterCard>): void => setDraft({ ...draft, ...p })

  const pickAvatar = async (): Promise<void> => {
    const r = await window.yuki.sys.importImage('选择头像')
    if (r.canceled) return
    if (r.ok && r.url) up({ avatar: r.url })
    else toast('头像读取失败：' + (r.error || '未知错误'), 'err')
  }

  const addLore = (): void => {
    const e: LoreEntry = { id: uid('l'), keys: '', content: '', enabled: true, constant: false }
    up({ lorebook: [...draft.lorebook, e] })
  }

  const exportCard = async (): Promise<void> => {
    await window.yuki.sys.saveText({
      title: '导出角色卡',
      defaultName: draft.name + '.json',
      content: JSON.stringify(draft, null, 2)
    })
    toast('已导出角色卡', 'ok')
  }

  const importCard = async (): Promise<void> => {
    const r = await window.yuki.sys.readText({ title: '导入角色卡 JSON' })
    if (!r.ok) return
    try {
      const j = JSON.parse(r.content)
      const data = j.data || j
      setDraft({
        ...draft,
        name: data.name ?? draft.name,
        persona: data.persona ?? data.description ?? draft.persona,
        scenario: data.scenario ?? draft.scenario,
        greeting: data.greeting ?? data.first_mes ?? draft.greeting,
        exampleDialog: data.exampleDialog ?? data.mes_example ?? draft.exampleDialog,
        extraSystem: data.extraSystem ?? data.system_prompt ?? draft.extraSystem,
        tags: Array.isArray(data.tags) ? data.tags : draft.tags
      })
      toast('已载入角色卡（兼容 SillyTavern 字段）', 'ok')
    } catch {
      toast('JSON 解析失败', 'err')
    }
  }

  return (
    <Modal
      title={editingId === '__new__' ? '创建角色' : '编辑角色 · ' + draft.name}
      icon="users"
      width={860}
      onClose={() => setEditing(null)}
      footer={
        <>
          <button className="btn ghost" onClick={() => void importCard()}>
            <Icon name="upload" size={13} />
            导入卡
          </button>
          <button className="btn ghost" onClick={() => void exportCard()}>
            <Icon name="download" size={13} />
            导出卡
          </button>
          <span style={{ flex: 1 }} />
          {editingId !== '__new__' ? (
            <button
              className="btn danger"
              onClick={() => {
                void del(draft.id)
                setEditing(null)
              }}
            >
              <Icon name="trash" size={13} />
              删除
            </button>
          ) : null}
          <button className="btn ghost" onClick={() => setEditing(null)}>
            取消
          </button>
          <button
            className="btn primary"
            onClick={() => {
              void upsert(draft)
              setEditing(null)
              toast('角色已保存', 'ok')
            }}
          >
            <Icon name="check" size={13} />
            保存
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', gap: 18, alignItems: 'flex-start', marginBottom: 6 }}>
        <div style={{ textAlign: 'center' }}>
          <Avatar name={draft.name} src={draft.avatar || undefined} size={60} color={draft.color} ring />
          <button className="btn sm ghost" style={{ marginTop: 8 }} onClick={() => void pickAvatar()}>
            <Icon name="image" size={12} />
            头像
          </button>
        </div>
        <div style={{ flex: 1 }}>
          <Field label="角色名" tip="会替换提示词中的 {{char}}">
            <input type="text" value={draft.name} onChange={(e) => up({ name: e.target.value })} />
          </Field>
          <Field label="主题色">
            <div className="theme-dots">
              {COLORS.map((c) => (
                <button
                  key={c}
                  className={draft.color === c ? 'on' : ''}
                  style={{ background: c }}
                  onClick={() => up({ color: c })}
                />
              ))}
            </div>
          </Field>
        </div>
      </div>

      <Field label="标签">
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {draft.tags.map((t) => (
            <span key={t} className="tag" style={{ cursor: 'pointer' }} onClick={() => up({ tags: draft.tags.filter((x) => x !== t) })}>
              {t} <Icon name="close" size={9} />
            </span>
          ))}
          <input
            type="text"
            value={tagInput}
            placeholder="回车添加"
            style={{ width: 130, height: 26, padding: '2px 9px' }}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && tagInput.trim()) {
                up({ tags: Array.from(new Set([...draft.tags, tagInput.trim()])) })
                setTagInput('')
              }
            }}
          />
        </div>
      </Field>

      <Field label="角色设定" tip="外貌 / 性格 / 口癖 / 背景，越具体越入戏">
        <textarea rows={7} value={draft.persona} onChange={(e) => up({ persona: e.target.value })} />
      </Field>

      <Field label="场景" tip="对话发生的时间地点">
        <textarea rows={2} value={draft.scenario} onChange={(e) => up({ scenario: e.target.value })} />
      </Field>

      <Field label="开场白" tip="新建会话时角色说的第一句话">
        <textarea rows={3} value={draft.greeting} onChange={(e) => up({ greeting: e.target.value })} />
      </Field>

      <Field label="对话示例" tip="用 {{user}} / {{char}} 标注双方，用来固定语气">
        <textarea rows={5} value={draft.exampleDialog} onChange={(e) => up({ exampleDialog: e.target.value })} />
      </Field>

      <Field label="追加系统指令" tip="附加在系统提示词末尾">
        <textarea rows={2} value={draft.extraSystem} onChange={(e) => up({ extraSystem: e.target.value })} />
      </Field>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
        <Field label="绑定 Live2D 模型" tip="选「跟随全局」时用设置里的全局模型">
          <select
            value={draft.stage?.modelId || draft.modelId || ''}
            onChange={(e) => {
              const id = e.target.value
              // 两处一起写，避免「编辑器换了模型但舞台没变」
              up({
                modelId: id,
                stage: { ...(draft.stage ?? DEFAULT_STAGE), modelId: id, scale: null, offsetX: null, offsetY: null }
              })
            }}
          >
            <option value="">跟随全局设置</option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="绑定音色预设" tip="也可以用下面的专属音色直接覆盖">
          <select
            value={draft.voicePresetId}
            onChange={(e) => up({ voicePresetId: e.target.value })}
            disabled={!!draft.voiceOverride}
          >
            {voices.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </Field>
      </div>

      {/* ------------------------------ 专属音色 ------------------------------ */}
      <div className="section-title">
        <Icon name="volume" size={12} />
        专属音色
      </div>
      <SwitchRow
        title="为这个角色单独设置音色"
        desc="开启后不再依赖全局音色预设，参考音频与语种只属于她"
        on={!!draft.voiceOverride}
        onChange={(v) => {
          if (v) {
            const base = voices.find((x) => x.id === draft.voicePresetId) || voices[0] || DEFAULT_VOICE
            up({ voiceOverride: { ...base, id: 'inline-' + draft.id, name: draft.name + ' 的音色' } })
          } else up({ voiceOverride: null })
        }}
      />
      {draft.voiceOverride ? (
        <>
          <Field label="参考音频路径" tip="3-10 秒干净人声，服务端能读到的绝对路径">
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                value={draft.voiceOverride.referWavPath}
                onChange={(e) => up({ voiceOverride: { ...draft.voiceOverride!, referWavPath: e.target.value } })}
              />
              <button
                className="btn sm ghost"
                onClick={async () => {
                  const r = await window.yuki.sys.openFile({
                    title: '选择参考音频',
                    filters: [{ name: '音频', extensions: ['wav', 'mp3', 'flac', 'ogg'] }]
                  })
                  if (!r.canceled && r.paths[0]) {
                    up({ voiceOverride: { ...draft.voiceOverride!, referWavPath: r.paths[0] } })
                  }
                }}
              >
                <Icon name="folder" size={12} />
              </button>
            </div>
          </Field>
          <Field label="参考音频对应文本">
            <input
              type="text"
              value={draft.voiceOverride.promptText}
              onChange={(e) => up({ voiceOverride: { ...draft.voiceOverride!, promptText: e.target.value } })}
            />
          </Field>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 14 }}>
            <Field label="参考语种">
              <select
                value={draft.voiceOverride.promptLang}
                onChange={(e) => up({ voiceOverride: { ...draft.voiceOverride!, promptLang: e.target.value } })}
              >
                <option value="zh">中文</option>
                <option value="ja">日本語</option>
                <option value="en">English</option>
                <option value="auto">自动</option>
              </select>
            </Field>
            <Field label="合成语种">
              <select
                value={draft.voiceOverride.textLang}
                onChange={(e) => up({ voiceOverride: { ...draft.voiceOverride!, textLang: e.target.value } })}
              >
                <option value="zh">中文</option>
                <option value="ja">日本語</option>
                <option value="en">English</option>
                <option value="auto">自动</option>
              </select>
            </Field>
            <Field label="语速">
              <Range
                value={draft.voiceOverride.speed}
                min={0.5}
                max={2}
                onChange={(v) => up({ voiceOverride: { ...draft.voiceOverride!, speed: v } })}
              />
            </Field>
          </div>
          <button
            className="btn sm primary"
            style={{ marginBottom: 14 }}
            onClick={async () => {
              const st = useApp.getState()
              const r = await window.yuki.tts.synth({
                text: '你好呀，我是' + draft.name + '，请多指教。',
                voice: draft.voiceOverride!,
                cfg: st.settings.tts,
                seq: 0,
                group: 'test-char'
              })
              if (r.ok) {
                const { audioBus } = await import('../lib/audioBus')
                void audioBus.playSfx(r.url, 1)
                toast('试听中（' + r.ms + 'ms' + (r.cached ? '，缓存命中' : '') + '）', 'ok')
              } else toast('合成失败：' + r.error, 'err')
            }}
          >
            <Icon name="play" size={12} />
            试听这个音色
          </button>
        </>
      ) : null}

      {/* ------------------------------ 舞台参数 ------------------------------ */}
      <div className="section-title">
        <Icon name="cube" size={12} />
        专属舞台参数
      </div>
      <div className="kv-note" style={{ marginBottom: 10 }}>
        这里的设置只对这个角色生效，优先级高于「设置 → Live2D」里的全局值。留空表示跟随全局。
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 14 }}>
        <Field label="缩放" tip={draft.stage?.scale === null || draft.stage?.scale === undefined ? '跟随全局' : undefined}>
          <Range
            value={draft.stage?.scale ?? 1}
            min={0.06}
            max={3}
            onChange={(v) => up({ stage: { ...(draft.stage ?? DEFAULT_STAGE), scale: v } })}
            format={(v) => Math.round(v * 100) + '%'}
          />
        </Field>
        <Field label="水平位置">
          <Range
            value={draft.stage?.offsetX ?? 0.5}
            min={-0.4}
            max={1.4}
            onChange={(v) => up({ stage: { ...(draft.stage ?? DEFAULT_STAGE), offsetX: v } })}
          />
        </Field>
        <Field label="垂直位置">
          <Range
            value={draft.stage?.offsetY ?? 0.62}
            min={-0.4}
            max={1.6}
            onChange={(v) => up({ stage: { ...(draft.stage ?? DEFAULT_STAGE), offsetY: v } })}
          />
        </Field>
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        <button
          className="btn sm ghost"
          onClick={() =>
            up({ stage: { ...(draft.stage ?? DEFAULT_STAGE), scale: null, offsetX: null, offsetY: null } })
          }
        >
          <Icon name="reset" size={12} />
          恢复为跟随全局
        </button>
      </div>
      <Field label="待机动作组" tip="留空则用全局值">
        <input
          type="text"
          value={draft.stage?.idleMotionGroup ?? ''}
          placeholder="Idle"
          onChange={(e) => up({ stage: { ...(draft.stage ?? DEFAULT_STAGE), idleMotionGroup: e.target.value } })}
        />
      </Field>
      <Field label="点击行为" tip="覆盖全局设置">
        <Seg<TapBehavior | ''>
          value={draft.stage?.tapBehavior ?? ''}
          onChange={(v) => up({ stage: { ...(draft.stage ?? DEFAULT_STAGE), tapBehavior: v } })}
          options={[
            { value: '', label: '跟随全局' },
            { value: 'off', label: '关', icon: 'mute' },
            { value: 'motion', label: '动作', icon: 'spark' },
            { value: 'voice', label: '台词', icon: 'volume' },
            { value: 'chat', label: 'AI 对话', icon: 'chat' }
          ]}
        />
      </Field>

      <SwitchRow
        title="使用全局点击绑定"
        desc="关闭后可以在下面为这个角色单独配置命中区对应的动作与台词"
        on={draft.stage?.useGlobalBindings !== false}
        onChange={(v) => up({ stage: { ...(draft.stage ?? DEFAULT_STAGE), useGlobalBindings: v } })}
      />
      {draft.stage?.useGlobalBindings === false ? (
        <>
          {(draft.stage?.bindings ?? []).map((b, i) => {
            const list = draft.stage?.bindings ?? []
            const set = (p: Partial<typeof b>): void => {
              const next = [...list]
              next[i] = { ...b, ...p }
              up({ stage: { ...(draft.stage ?? DEFAULT_STAGE), bindings: next } })
            }
            return (
              <div className="binding-row" key={b.id}>
                <input type="text" value={b.hitArea} placeholder="命中区 Head" onChange={(e) => set({ hitArea: e.target.value })} />
                <input type="text" value={b.motionGroup} placeholder="动作组 TapHead" onChange={(e) => set({ motionGroup: e.target.value })} />
                <input type="text" value={b.expression} placeholder="表情" onChange={(e) => set({ expression: e.target.value })} />
                <input type="text" value={b.line} placeholder="台词（走语音合成）" onChange={(e) => set({ line: e.target.value })} />
                <button
                  className="icon-btn danger"
                  onClick={() =>
                    up({
                      stage: {
                        ...(draft.stage ?? DEFAULT_STAGE),
                        bindings: list.filter((x) => x.id !== b.id)
                      }
                    })
                  }
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            )
          })}
          <button
            className="btn sm ghost"
            onClick={() =>
              up({
                stage: {
                  ...(draft.stage ?? DEFAULT_STAGE),
                  bindings: [
                    ...(draft.stage?.bindings ?? []),
                    { id: uid('b'), hitArea: 'Head', motionGroup: '', expression: '', line: '', soundFile: '' }
                  ]
                }
              })
            }
          >
            <Icon name="plus" size={12} />
            添加绑定
          </button>
        </>
      ) : null}

      <div className="section-title">
        <Icon name="book" size={12} />
        世界观 / 记忆条目
      </div>
      <div className="kv-note" style={{ marginBottom: 10 }}>
        条目在最近对话命中<b>关键词</b>时才会注入提示词，节省上下文。勾选<b>常驻</b>则始终注入。
      </div>
      {draft.lorebook.map((l, i) => (
        <div key={l.id} style={{ border: '1px solid var(--c-line-2)', borderRadius: 12, padding: 10, marginBottom: 8 }}>
          <div style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
            <input
              type="text"
              placeholder="关键词，逗号分隔"
              value={l.keys}
              onChange={(e) => {
                const list = [...draft.lorebook]
                list[i] = { ...l, keys: e.target.value }
                up({ lorebook: list })
              }}
            />
            <button
              className={'chip' + (l.constant ? ' on' : '')}
              onClick={() => {
                const list = [...draft.lorebook]
                list[i] = { ...l, constant: !l.constant }
                up({ lorebook: list })
              }}
            >
              常驻
            </button>
            <button
              className={'chip' + (l.enabled ? ' on' : '')}
              onClick={() => {
                const list = [...draft.lorebook]
                list[i] = { ...l, enabled: !l.enabled }
                up({ lorebook: list })
              }}
            >
              启用
            </button>
            <button className="icon-btn danger" onClick={() => up({ lorebook: draft.lorebook.filter((x) => x.id !== l.id) })}>
              <Icon name="trash" size={13} />
            </button>
          </div>
          <textarea
            rows={2}
            placeholder="条目内容"
            value={l.content}
            onChange={(e) => {
              const list = [...draft.lorebook]
              list[i] = { ...l, content: e.target.value }
              up({ lorebook: list })
            }}
          />
        </div>
      ))}
      <button className="btn sm ghost" onClick={addLore}>
        <Icon name="plus" size={12} />
        添加条目
      </button>
    </Modal>
  )
}

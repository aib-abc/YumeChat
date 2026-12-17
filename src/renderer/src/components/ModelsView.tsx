import React, { useEffect, useState } from 'react'
import Icon from './Icon'
import { useApp } from '../store/app'
import { DEFAULT_STAGE } from '../../../shared/defaults'
import { pickStageModel, resolveStage } from '../lib/stageConfig'

type EngineStatus = Awaited<ReturnType<typeof window.yuki.models.coreStatus>>

/** 无封面的模型使用轻量折纸标记，浏览模型库时不启动多个 WebGL 舞台。 */
function ModelMark({ shape }: { shape: number }): JSX.Element {
  return (
    <svg className="model-mark" viewBox="0 0 180 144" fill="none" aria-hidden="true">
      <ellipse cx="90" cy="128" rx="41" ry="4" fill="var(--ink)" opacity=".09" />
      <g className="model-fold" stroke="var(--mark-edge)" strokeWidth="1.4" strokeLinejoin="round">
        {shape === 0 ? (
          <>
            <path fill="var(--mark-light)" d="M89 18 39 54l51 68 51-68Z" />
            <path fill="var(--mark)" d="m39 54 51 12 51-12-51 68Z" />
            <path fill="var(--mark-deep)" d="m90 66 25-9-25 65Z" />
            <path fill="var(--mark-mid)" d="M39 54h102L90 66Z" />
            <path fill="var(--mark)" d="M65 54 89 18l26 36Z" />
            <path fill="var(--mark-light)" d="M65 54 89 18 84 54l6 68Z" />
          </>
        ) : shape === 1 ? (
          <>
            <path fill="var(--mark-mid)" d="M80 87 49 31l50 36 53-22-48 46Z" />
            <path fill="var(--mark-light)" d="m21 70 41-14 45 51-49-36Z" />
            <path fill="var(--mark)" d="m37 62 24-6 37 35-41-24Z" />
            <path fill="var(--mark-deep)" d="m60 68 50 38L152 45l-55 43Z" />
            <path fill="var(--mark)" d="M79 88 129 18l-19 88Z" />
            <path fill="var(--mark-light)" d="m79 88 50-70-35 77Z" />
          </>
        ) : (
          <>
            <path fill="var(--mark-deep)" d="m53 68 37 1 35 39-54 3Z" />
            <path fill="var(--mark)" d="m90 69 54-40-19 79Z" />
            <path fill="var(--mark-mid)" d="M36 29 90 69l-19 42Z" />
            <path fill="var(--mark-light)" d="M36 29 90 69H54Zm108 0L90 69h40Z" />
            <path fill="var(--mark)" d="m90 69-42 44 23-2Z" />
            <path fill="var(--mark-light)" d="m90 69 42 44-23-2Z" />
            <path d="M90 69Q85 46 76 44m14 25q5-23 14-25" strokeLinecap="round" />
          </>
        )}
      </g>
      <path d="M33 85v12m-6-6h12m96-75v14m-7-7h14m-1 77v8m-4-4h8" stroke="var(--mark-edge)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

function ModelsView(): JSX.Element {
  const models = useApp((s) => s.models)
  const refresh = useApp((s) => s.refreshModels)
  const live2d = useApp((s) => s.settings.live2d)
  const patch = useApp((s) => s.patchSettings)
  const toast = useApp((s) => s.toast)
  const character = useApp((s) => s.activeCharacter())
  const [busy, setBusy] = useState(false)
  const [root, setRoot] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const [cores, setCores] = useState<EngineStatus | null>()
  const selected = pickStageModel(models, resolveStage(character, live2d).modelId)
  const ready = cores?.cubism2 && cores.cubism4
  const characterModel = character.stage?.modelId || character.modelId

  const checkEngines = async (): Promise<void> => {
    try {
      setCores(await window.yuki.models.coreStatus())
    } catch {
      setCores(null)
    }
  }

  useEffect(() => {
    void window.yuki.models.rootDir().then(setRoot)
    void checkEngines()
  }, [])

  const refreshCatalog = async (): Promise<void> => {
    await Promise.all([refresh(), checkEngines()])
  }

  const installEngine = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await window.yuki.models.installCore()
      if (result.canceled) return
      if (result.error) return toast(result.error, 'err')
      await refreshCatalog()
      toast('已导入自备运行库。正在使用的引擎将在重启后切换。', 'ok')
    } catch {
      toast('无法导入自备运行库，请检查文件与目录权限。', 'err')
    } finally {
      setBusy(false)
    }
  }

  const importModels = async (source: 'file' | 'folder' | File[]): Promise<void> => {
    if (busy) return
    setBusy(true)
    const imported: string[] = []
    try {
      const importer = window.yuki.models
      const items = Array.isArray(source) ? source : [source]
      for (const item of items) {
        const path = typeof item === 'string' ? '' : window.yuki.skills.pathForFile(item) || (item as File & { path?: string }).path
        const result = item === 'file' ? await importer.importDialog()
          : item === 'folder' ? await importer.importFolderDialog()
          : path ? await importer.importPath(path) : { error: '无法读取拖入的文件，请用「导入模型」选择。' }
        if (result?.error) toast(result.error, 'err')
        else if (result?.id) imported.push(result.name || result.id)
      }
    } catch {
      toast('无法导入模型，请检查文件格式和读取权限。', 'err')
    } finally {
      setBusy(false)
    }
    if (!imported.length) return
    await refresh()
    toast(imported.length === 1 ? '已导入「' + imported[0] + '」' : '已导入 ' + imported.length + ' 个模型', 'ok')
  }

  const onDrop = async (e: React.DragEvent): Promise<void> => {
    e.preventDefault()
    setDragOver(false)
    const files = Array.from(e.dataTransfer.files || [])
    if (files.length) await importModels(files)
  }

  /** 绑定给当前角色（每个角色一套模型） */
  const useForCharacter = async (id: string): Promise<void> => {
    const st = useApp.getState()
    const ch = st.activeCharacter()
    if (id === (ch.stage?.modelId || ch.modelId)) return
    await st.upsertCharacter({
      ...ch,
      modelId: id,
      stage: { ...(ch.stage ?? DEFAULT_STAGE), modelId: id, scale: null, offsetX: null, offsetY: null }
    })
    toast('已把「' + (models.find((m) => m.id === id)?.name || id) + '」绑定给 ' + ch.name, 'ok')
  }

  /** 设为全局默认模型（未绑定专属模型的角色会用它） */
  const useGlobal = async (id: string): Promise<void> => {
    await patch({ live2d: { ...useApp.getState().settings.live2d, modelId: id } })
    toast('已设为全局默认模型', 'ok')
  }

  const removeModel = async (id: string): Promise<void> => {
    const result = await window.yuki.models.remove(id)
    if (!result.ok) return toast('无法删除这个模型。', 'err')
    const st = useApp.getState()
    if (st.settings.live2d.modelId === id) {
      await patch({ live2d: { ...st.settings.live2d, modelId: '' } })
    }
    const chars = st.characters.filter(c => c.modelId === id || c.stage?.modelId === id)
    for (const c of chars) {
      await st.upsertCharacter({
        ...c,
        modelId: c.modelId === id ? '' : c.modelId,
        stage: c.stage?.modelId === id ? { ...c.stage, modelId: '' } : c.stage
      })
    }
    await refresh()
    toast('已删除模型' + (chars.length ? '，并清理了 ' + chars.length + ' 个角色的绑定' : ''), 'ok')
  }

  return (
    <section className="center-col glass models-wrap">
      <div className="panel-head">
        <Icon name="cube" size={16} />
        <span>Live2D 模型库</span>
        <span className="model-count">{models.length}</span>
        <span className="spacer" />
        <button className="btn sm ghost" onClick={() => void refreshCatalog()} disabled={busy}>
          <Icon name="refresh" size={12} />刷新
        </button>
        <button className="btn sm ghost" onClick={() => void window.yuki.sys.openPath(root)} disabled={!root}>
          <Icon name="folder" size={13} />打开目录
        </button>
      </div>

      <div
        className={'view-scroll' + (dragOver ? ' drag-over' : '')}
        onDragOver={e => {
          e.preventDefault()
          if (!busy && e.dataTransfer.types.includes('Files')) {
            e.dataTransfer.dropEffect = 'copy'
            setDragOver(true)
          }
        }}
        onDragLeave={e => {
          if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDragOver(false)
        }}
        onDrop={e => void onDrop(e)}
        aria-busy={busy}
      >
        <div className="model-shelf">
          <div className="model-drop">
            <span className="model-import-mark"><Icon name="upload" size={22} /></span>
            <div className="model-import-copy">
              <strong>{dragOver ? '松开即可导入' : '把模型拖到这里'}</strong>
              <span>支持 ZIP、模型文件夹、.model3.json 和 .model.json</span>
            </div>
            <div className="model-import-actions">
              <button className="btn ghost" onClick={() => void importModels('folder')} disabled={busy}>
                <Icon name="folder" size={14} />导入文件夹
              </button>
              <button className="btn primary" onClick={() => void importModels('file')} disabled={busy}>
                <Icon name="plus" size={14} />导入模型
              </button>
            </div>
          </div>
          <div className="model-shelf-head">
            <strong title={character.name}>{character.name} 的舞台</strong>
            <span>{models.length ? '点选模型即可切换' : '导入第一个模型后，在这里为角色选择形象'}</span>
          </div>

          <div className="grid-cards">
            {models.map(m => {
              const bound = selected?.id === m.id
              const own = characterModel === m.id
              const global = live2d.modelId === m.id
              const available = m.coreAvailable !== false
              const shape = Array.from(m.name).reduce((h, c) => (h * 17 + c.charCodeAt(0)) % 3, 0)
              return (
                <div
                  key={m.id}
                  className={'model-card' + (bound ? ' active' : '')}
                  data-shape={shape}
                  data-unavailable={!available || undefined}
                  onClick={() => { if (available) void useForCharacter(m.id) }}
                >
                  <div className="thumb">
                    {m.thumbnail ? <img loading="lazy" decoding="async" src={m.thumbnail} alt="" /> : <ModelMark shape={shape} />}
                    <span className="badge-core">{m.bundled ? '内置 · ' : ''}{m.core === 'cubism4' ? 'Cubism 3+' : 'Cubism 2.1'}</span>
                    {bound && <span className="model-selected"><Icon name="check" size={12} />使用中</span>}
                  </div>
                  <div className="mc-body">
                    <div className="mc-name" title={m.name}>{m.name}</div>
                    <div className="mc-sub">
                      <span>{m.motions.length} 动作组</span>
                      <span>{m.expressions.length} 表情</span>
                      <span title={m.hitAreas.join(' / ')}>{m.hitAreas.length} 交互区</span>
                      <span>{(m.sizeKB / 1024).toFixed(1)} MB</span>
                    </div>
                    {!available && <span className="model-issue">引擎不可用，请检查应用文件是否完整。</span>}
                    <div className="mc-act" onClick={e => e.stopPropagation()}>
                      <button
                        className={'btn sm ' + (own ? 'ghost' : 'primary')}
                        title={'绑定给当前角色 ' + character.name}
                        aria-label={m.name + (own ? ' 已绑定给 ' : ' 绑定给 ') + character.name}
                        aria-pressed={own}
                        disabled={!available}
                        onClick={() => void useForCharacter(m.id)}
                      >
                        <Icon name={own ? 'check' : 'spark'} size={13} />{own ? '已绑定' : '绑定角色'}
                      </button>
                      <button
                        className="btn sm ghost"
                        title="没有专属模型的角色将使用这个模型"
                        aria-pressed={global}
                        disabled={!available}
                        onClick={() => void useGlobal(m.id)}
                      >
                        <Icon name="target" size={12} />{global ? '全局默认' : '设为默认'}
                      </button>
                      <button className="btn sm ghost model-tool" title={'打开 ' + m.name + ' 的目录'}
                        onClick={() => void window.yuki.models.reveal(m.id)}>
                        <Icon name="folder" size={14} />
                      </button>
                      {!m.bundled && (
                        <button className="btn sm ghost model-tool model-delete" title={'删除 ' + m.name}
                          onClick={() => void removeModel(m.id)}>
                          <Icon name="trash" size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
          <details className="model-engines">
            <summary>
              <span className="model-health" data-ready={!!ready} role="status">
                <Icon name={ready ? 'check' : 'info'} size={14} />
                {cores === undefined ? '正在检查引擎' : ready ? '离线引擎就绪' : '检查引擎状态'}
              </span>
              <span>引擎与许可</span><Icon name="chevronDown" size={14} />
            </summary>
            <div className="model-engine-info">
              <dl>
                <dt>Cubism 2.1</dt>
                <dd>{!cores ? '状态未知' : !cores.cubism2 ? '不可用' : cores.legacy ? '内置 · YumeChat MOC' : '自备 · Live2D 2.1'}</dd>
                <dt>Cubism 3+</dt>
                <dd>{!cores ? '状态未知' : !cores.cubism4 ? '不可用' : cores.purism ? '内置 · Purism Core 1.1.0（MIT）' : '自备 · Live2D Cubism Core'}</dd>
              </dl>
              <div className="model-licenses">
                <button onClick={() => void window.yuki.sys.openExternal('https://github.com/SakuraMotion/PurismCore/blob/v1.1.0/LICENSE')}>Purism Core 许可</button>
                <button onClick={() => void window.yuki.sys.openExternal('https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html')}>Live2D 许可协议</button>
                <button onClick={() => void window.yuki.sys.openExternal('https://www.live2d.com/en/sdk/license/')}>发布许可</button>
              </div>
              <div className="model-custom-engine">
                <span>如需切换到自备引擎，请仅导入来源可信且已获授权的运行库。</span>
                <button className="btn sm ghost" disabled={busy} onClick={() => void installEngine()}>
                  <Icon name="upload" size={13} />导入自备运行库
                </button>
              </div>
              {root && <details><summary>本机模型目录</summary><code>{root}</code></details>}
            </div>
          </details>
        </div>
      </div>
    </section>
  )
}

/**
 * 这些视图自身通过 zustand 订阅所需状态、不接 props。
 * App 会因为任何设置变化而重渲染，memo 之后它们不再被带着整棵树重渲染——
 * 切主题 / 改设置时的卡顿主要来自这里。
 */
export default React.memo(ModelsView)

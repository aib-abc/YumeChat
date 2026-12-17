import React, { useEffect, useState } from 'react'
import Icon from './Icon'
import { useApp } from '../store/app'
import { DEFAULT_STAGE } from '../../../shared/defaults'
import { pickStageModel, resolveStage } from '../lib/stageConfig'

function ModelsView(): JSX.Element {
  const models = useApp((s) => s.models)
  const refresh = useApp((s) => s.refreshModels)
  const settings = useApp((s) => s.settings)
  const patch = useApp((s) => s.patchSettings)
  const toast = useApp((s) => s.toast)
  const character = useApp((s) => s.activeCharacter())
  const [busy, setBusy] = useState(false)
  const [root, setRoot] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const [cores, setCores] = useState<{ cubism2: boolean; cubism4: boolean }>()
  const selected = pickStageModel(models, resolveStage(character, settings.live2d).modelId)

  useEffect(() => {
    void window.yuki.models.rootDir().then(setRoot)
    void window.yuki.models.coreStatus().then(setCores)
  }, [])

  const refreshCatalog = async (): Promise<void> => {
    await Promise.all([refresh(), window.yuki.models.coreStatus().then(setCores)])
  }

  const installEngine = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await window.yuki.models.installCore()
      if (result.canceled) return
      if (result.error) return toast(result.error, 'err')
      await refreshCatalog()
      toast('运行库已安装，可返回聊天加载模型。替换已运行的引擎时请重新启动应用。', 'ok')
    } catch {
      toast('无法安装运行库，请检查文件与目录权限。', 'err')
    } finally {
      setBusy(false)
    }
  }

  const handleResult = async (r: any): Promise<void> => {
    if (!r || r.canceled) return
    if (r.error) {
      toast(r.error, 'err')
      return
    }
    await refresh()
    toast('已导入模型：' + (r.name || ''), 'ok')
  }

  const importFile = async (): Promise<void> => {
    setBusy(true)
    try {
      await handleResult(await window.yuki.models.importDialog())
    } finally {
      setBusy(false)
    }
  }

  const importFolder = async (): Promise<void> => {
    setBusy(true)
    try {
      await handleResult(await window.yuki.models.importFolderDialog())
    } finally {
      setBusy(false)
    }
  }

  const onDrop = async (e: React.DragEvent): Promise<void> => {
    e.preventDefault()
    setDragOver(false)
    const files = Array.from(e.dataTransfer.files || [])
    if (!files.length) return
    setBusy(true)
    try {
      for (const file of files) {
        // Electron 32 起 File.path 被移除，拖拽导入必须用 webUtils 取路径（以前这里永远拿到 undefined）
        const p = window.yuki.skills.pathForFile(file) || (file as unknown as { path?: string }).path
        if (p) await handleResult(await window.yuki.models.importPath(p))
      }
    } finally {
      setBusy(false)
    }
  }

  /** 绑定给当前角色（每个角色一套模型） */
  const useForCharacter = async (id: string): Promise<void> => {
    const st = useApp.getState()
    const ch = st.activeCharacter()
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

  return (
    <section className="center-col glass">
      <div className="panel-head">
        <Icon name="cube" size={14} />
        <span>Live2D 模型库</span>
        <span className="spacer" />
        <button className="btn sm ghost" onClick={() => void refreshCatalog()}>
          <Icon name="refresh" size={12} />
          刷新
        </button>
        <button className="btn sm ghost" onClick={() => void window.yuki.sys.openPath(root)} disabled={!root}>
          <Icon name="folder" size={12} />
          打开目录
        </button>
        <button className="btn sm ghost" onClick={() => void importFolder()} disabled={busy}>
          <Icon name="folder" size={12} />
          导入文件夹
        </button>
        <button className="btn sm primary" onClick={() => void importFile()} disabled={busy}>
          <Icon name="upload" size={12} />
          导入模型
        </button>
      </div>

      <div
        className="view-scroll"
        onDragOver={(e) => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => void onDrop(e)}
        style={dragOver ? { outline: '2px dashed var(--c-accent)', outlineOffset: -12, borderRadius: 20 } : undefined}
      >
        <div className="kv-note" style={{ marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 9, marginBottom: 8 }}>
            <b>Live2D 运行库</b>
            <span className="tag">2.1 · {cores ? (cores.cubism2 ? '已安装' : '未安装') : '检测中'}</span>
            <span className="tag">3 / 4 / 5 · {cores ? (cores.cubism4 ? '已安装' : '未安装') : '检测中'}</span>
            <button className="btn sm ghost" onClick={() => void window.yuki.sys.openExternal('https://www.live2d.com/en/sdk/download/web/')}>
              官方 SDK
            </button>
            <button className="btn sm ghost" onClick={() => void window.yuki.sys.openExternal('https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html')}>
              许可协议
            </button>
            <button className="btn sm ghost" onClick={() => void window.yuki.sys.openExternal('https://www.live2d.com/en/sdk/license/')}>
              发布许可
            </button>
            <button className="btn sm primary" disabled={busy} onClick={() => void installEngine()}>
              <Icon name="upload" size={12} />安装运行库
            </button>
          </div>
          自动检测本地可信运行库。新版模型可直接选择官方 Web SDK 的 ZIP 包或 <code>live2dcubismcore.min.js</code>。
          旧版 2.1 模型需单独提供获授权的 <code>live2d.min.js</code>。
        </div>
        <div className="kv-note" style={{ marginBottom: 16 }}>
          支持三种导入方式：<b>整包 zip</b>、<b>模型文件夹</b>、直接选择 <code>*.model3.json</code>（Cubism 4/5）或{' '}
          <code>*.model.json</code>（Cubism 2.1）。也可以把文件<b>拖进这个区域</b>。模型会被复制进软件数据目录，随软件保存。
          <br />
          <details style={{ marginTop: 6 }}><summary style={{cursor:'pointer'}}>显示本机模型目录</summary><code>{root}</code></details>
        </div>

        {models.length === 0 ? (
          <div className="empty-hint">
            <span className="big">模型库还是空的</span>
            导入一个 Live2D 模型，就能在聊天界面和桌面上看到她了
          </div>
        ) : null}

        <div className="grid-cards">
          {models.map((m) => {
            const bound = selected?.id === m.id
            return (
              <div
                key={m.id}
                className={'model-card' + (bound ? ' active' : '')}
                onClick={() => void useForCharacter(m.id)}
              >
                <div className="thumb">
                  {m.thumbnail ? <img src={m.thumbnail} alt="" /> : <Icon name="cube" size={44} className="ph" />}
                  <span className="badge-core">{m.bundled ? '内置 · ' : ''}{m.core === 'cubism4' ? 'Cubism 3/4/5' : 'Cubism 2.1'}</span>
                </div>
                <div className="mc-body">
                  <div className="mc-name">{m.name}</div>
                  {m.coreAvailable === false ? <div className="mc-sub" style={{ color: 'var(--err)' }}>请先安装对应运行库</div> : null}
                  <div className="mc-sub">
                    <span>{m.motions.length} 动作组</span>
                    <span>{m.expressions.length} 表情</span>
                    <span>{(m.sizeKB / 1024).toFixed(1)} MB</span>
                  </div>
                  <div className="mc-sub" style={{ marginTop: 4 }}>
                    <span>命中区：{m.hitAreas.join(' / ') || '默认'}</span>
                  </div>
                  <div className="mc-act">
                    <button
                      className="btn sm primary"
                      title={'绑定给当前角色 ' + character.name}
                      onClick={(e) => {
                        e.stopPropagation()
                        void useForCharacter(m.id)
                      }}
                    >
                      <Icon name="check" size={12} />
                      给 {character.name}
                    </button>
                    <button
                      className="btn sm ghost"
                      title="设为全局默认模型（未绑定专属模型的角色会用它）"
                      onClick={(e) => {
                        e.stopPropagation()
                        void useGlobal(m.id)
                      }}
                    >
                      <Icon name="target" size={12} />
                      全局
                    </button>
                    <button
                      className="btn sm ghost"
                      onClick={(e) => {
                        e.stopPropagation()
                        void window.yuki.models.reveal(m.id)
                      }}
                    >
                      <Icon name="folder" size={12} />
                    </button>
                    {!m.bundled ? <button
                      className="btn sm danger"
                      onClick={async (e) => {
                        e.stopPropagation()
                        const result = await window.yuki.models.remove(m.id)
                        if (!result.ok) return toast('无法删除这个模型。', 'err')
                        const st = useApp.getState()
                        if (st.settings.live2d.modelId === m.id) {
                          await patch({ live2d: { ...st.settings.live2d, modelId: '' } })
                        }
                        // 同时清掉所有指向这个模型角色引用，避免留下悬空 id
                        const chars = st.characters.filter((c) => c.modelId === m.id || c.stage?.modelId === m.id)
                        for (const c of chars) {
                          await st.upsertCharacter({
                            ...c,
                            modelId: c.modelId === m.id ? '' : c.modelId,
                            stage: c.stage ? { ...c.stage, modelId: c.stage.modelId === m.id ? '' : c.stage.modelId } : c.stage
                          })
                        }
                        await refresh()
                        toast('已删除模型' + (chars.length ? '，并清理了 ' + chars.length + ' 个角色的绑定' : ''), 'ok')
                      }}
                    >
                      <Icon name="trash" size={12} />
                    </button> : null}
                  </div>
                </div>
              </div>
            )
          })}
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

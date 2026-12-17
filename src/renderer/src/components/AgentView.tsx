import React, { useEffect, useMemo, useRef, useState } from 'react'
import Icon from './Icon'
import MarkdownView from './MarkdownView'
import { Field, Range, SwitchRow } from './ui'
import { useAgent, PERMISSION_PRESETS, presetOf, applyPreset, type PermissionPreset } from '../store/agent'
import { useApp } from '../store/app'
import { fmtClock } from '../lib/emitter'
import DshOfficialView from './DshOfficialView'
import { HarnessUpdateCard } from './HarnessUpdateCard'
import type { AgentBackend, AgentConfig, AgentFileChange, AgentStep, AgentTask } from '../../../shared/types'

/*
 * Agent 页：布局与功能对齐 DeepSeek Harness 的 Web 界面（packages/client 的 ui-sidebar / ui-conversation /
 * ui-model-selection / ui-permission-presets / ui-sidebar-right）：
 *   左栏：新会话、按工作区分组的会话列表（可收成窄轨道）、底部设置入口；
 *   中栏：对话（你的消息 / 回复 / 可折叠的工具调用卡片）+ 审批卡 + 输入框（后端、模型、推理强度、权限预设、工作区）；
 *   右栏：文件树预览、改动 diff、Harness 运行时、设置——常用设置不用再跑去设置页。
 */

const BACKENDS: { id: AgentBackend; label: string; desc: string }[] = [
  { id: 'dsh', label: 'DeepSeek Harness', desc: '内置的 Harness 运行时：完整的工具、子智能体、技能（skill）' },
  { id: 'builtin', label: '内置工具循环', desc: '用「AI 接口」里的模型 + 软件自带的读写 / 搜索 / 命令工具' },
  { id: 'codex', label: 'Codex CLI', desc: '交给本机安装的 Codex CLI 执行' }
]
const EFFORTS = ['', 'minimal', 'low', 'medium', 'high', 'max']
const SUGGESTIONS = ['总结这个项目的结构，列出主要模块', '找出构建失败的原因并修复', '给这个函数补上单元测试', '检查最近改动有没有明显的 bug']

function baseName(p: string): string {
  const s = String(p || '').replace(/[\\/]+$/, '')
  return s.split(/[\\/]/).pop() || s || '未选择'
}

function relTime(t: number): string {
  const d = Date.now() - t
  if (d < 60000) return '刚刚'
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前'
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前'
  return Math.floor(d / 86400000) + ' 天前'
}

const STEP_ICON: Record<string, string> = { tool: 'cpu', result: 'check', error: 'warn', info: 'info', ask: 'chat' }

/** 工具调用 / 结果：默认折叠成一行，点开看参数与输出（DSH Web 的「工作步骤」展示） */
function ToolCard({ s }: { s: AgentStep }): JSX.Element {
  const [open, setOpen] = useState(s.kind === 'error' || !!s.pending)
  const hasBody = !!(s.args || s.detail)
  return (
    <div className={'ag-tool ' + s.kind + (s.pending ? ' pending' : '')}>
      <button className="ag-tool-h" onClick={() => hasBody && setOpen((v) => !v)}>
        <Icon name={STEP_ICON[s.kind] || 'info'} size={12} />
        <span className="ag-tool-t">{s.title}</span>
        {s.pending ? <span className="tag">等待确认</span> : null}
        <span className="ag-tool-time">{fmtClock(s.at)}</span>
        {hasBody ? <Icon name={open ? 'chevronDown' : 'chevronRight'} size={11} /> : null}
      </button>
      {open && hasBody ? (
        <div className="ag-tool-b">
          {s.args ? <pre>{JSON.stringify(s.args, null, 2)}</pre> : null}
          {s.detail ? <pre>{s.detail}</pre> : null}
        </div>
      ) : null}
    </div>
  )
}

function DiffBlock({ change }: { change: AgentFileChange }): JSX.Element {
  const [open, setOpen] = useState(false)
  const lines = useMemo(() => change.diff.split('\n').slice(0, 400), [change.diff])
  return (
    <div className="agent-diff">
      <div className="ad-head" style={{ cursor: 'pointer' }} onClick={() => setOpen((v) => !v)}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={11} />
        <span>{change.path}</span>
        <span className="tag">{change.action === 'create' ? '新建' : change.action === 'delete' ? '删除' : '修改'}</span>
        <span style={{ color: 'var(--ok)' }}>+{change.added}</span>
        <span style={{ color: 'var(--err)' }}>-{change.removed}</span>
      </div>
      {open
        ? lines.map((l, i) => (
            <div key={i} className={'ad-line ' + (l.startsWith('+ ') ? 'add' : l.startsWith('- ') ? 'del' : 'ctx')}>
              {l}
            </div>
          ))
        : null}
    </div>
  )
}

/** 一个会话的对话流：你的话 / 回复是气泡，中间的工具步骤是折叠卡片 */
function Conversation({ task }: { task: AgentTask }): JSX.Element {
  const toast = useApp((s) => s.toast)
  return (
    <>
      {task.steps.map((s) => {
        if (s.kind === 'user')
          return (
            <div key={s.id} className="ag-msg user">
              <div className="ag-bubble">{s.detail}</div>
            </div>
          )
        if (s.kind === 'think' || s.kind === 'done')
          return (
            <div key={s.id} className={'ag-msg bot' + (s.kind === 'done' ? ' final' : '')}>
              <div className="ag-bubble">
                <MarkdownView
                  text={s.detail || ''}
                  onCopy={(c) => void navigator.clipboard.writeText(c).then(() => toast('已复制', 'ok'))}
                />
              </div>
            </div>
          )
        return <ToolCard key={s.id} s={s} />
      })}
    </>
  )
}

/* ------------------------------------------------------------------ 右栏 */
function FilesPanel({ workspace }: { workspace: string }): JSX.Element {
  const [path, setPath] = useState('.')
  const [entries, setEntries] = useState<{ name: string; dir: boolean; size: number }[]>([])
  const [preview, setPreview] = useState<{ path: string; text: string } | null>(null)
  const load = async (p: string): Promise<void> => {
    const r = await window.yuki.agent.list({ workspace, path: p })
    setEntries(r.entries || [])
    setPath(p)
  }
  useEffect(() => {
    setPreview(null)
    if (workspace) void load('.')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace])
  if (!workspace) return <div className="empty-hint">先选择工作区</div>
  const parts = path === '.' ? [] : path.split('/')
  return (
    <div className="ag-files">
      <div className="ag-crumb">
        <button className="link-btn" onClick={() => void load('.')}>
          {baseName(workspace)}
        </button>
        {parts.map((p, i) => (
          <React.Fragment key={i}>
            <span>/</span>
            <button className="link-btn" onClick={() => void load(parts.slice(0, i + 1).join('/'))}>
              {p}
            </button>
          </React.Fragment>
        ))}
        <span className="spacer" />
        <button className="icon-btn sm" title="刷新" onClick={() => void load(path)}>
          <Icon name="refresh" size={12} />
        </button>
      </div>
      {preview ? (
        <div className="ag-preview">
          <div className="ag-crumb">
            <button className="link-btn" onClick={() => setPreview(null)}>
              ← 返回
            </button>
            <code>{preview.path}</code>
          </div>
          <pre>{preview.text}</pre>
        </div>
      ) : (
        <div className="ag-file-list">
          {entries.map((e) => {
            const rel = path === '.' ? e.name : path + '/' + e.name
            return (
              <button
                key={e.name}
                className="ag-file"
                onClick={async () => {
                  if (e.dir) void load(rel)
                  else {
                    const r = await window.yuki.agent.peek({ workspace, path: rel })
                    setPreview({ path: rel, text: r.text })
                  }
                }}
              >
                <Icon name={e.dir ? 'folder' : 'edit'} size={12} />
                <span className="nm">{e.name}</span>
                {!e.dir ? <span className="sz">{e.size > 1024 ? Math.round(e.size / 1024) + ' KB' : e.size + ' B'}</span> : null}
              </button>
            )
          })}
          {entries.length === 0 ? <div className="empty-hint">（空目录）</div> : null}
        </div>
      )}
    </div>
  )
}

function HarnessPanel(): JSX.Element {
  const toast = useApp((s) => s.toast)
  const patch = useApp((s) => s.patchSettings)
  const [st, setSt] = useState<any>(null)
  const [busy, setBusy] = useState(false)
  const [log, setLog] = useState<string[]>([])
  const [plugins, setPlugins] = useState<string[]>([])
  const [pluginInput, setPluginInput] = useState('')
  const [diag, setDiag] = useState<any>(null)
  const refresh = async (): Promise<void> => {
    setSt(await window.yuki.dsh.status())
    setPlugins((await window.yuki.dsh.profiles()).plugins)
  }
  useEffect(() => {
    void refresh()
    // 插件安装的日志还走这条通道；运行时安装 / 更新的进度在 HarnessUpdateCard 里
    const off = window.yuki.dsh.onInstallLog((p) => setLog((l) => [...l.slice(-200), p.line]))
    const off2 = window.yuki.dsh.onUpdateState((s) => {
      if (s.phase === 'done') void refresh()
    })
    return () => {
      off()
      off2()
    }
  }, [])
  return (
    <div className="ag-dock-body">
      <HarnessUpdateCard compact />
      <div className="ag-row" style={{ marginTop: 10 }}>
        <button
          className="btn sm primary"
          title="插件页、Agent 预设、目标 / 计划、终端、自动化任务……官方界面的全部功能"
          onClick={() => void patch({ agent: { ...useApp.getState().settings.agent, dshView: 'official' } })}
        >
          <Icon name="grid" size={12} />
          打开官方界面
        </button>
        <button
          className="btn sm ghost"
          onClick={async () => {
            await window.yuki.dsh.restart()
            toast('运行时将在下次任务时重新启动', 'ok')
            void refresh()
          }}
        >
          <Icon name="power" size={12} />
          重启运行时
        </button>
        <span className="tb-hint">{st ? (st.running ? '运行中' : '空闲') : ''}</span>
      </div>
      <div className="section-title">插件</div>
      <div className="ag-row">
        <input type="text" value={pluginInput} placeholder="插件包名" onChange={(e) => setPluginInput(e.target.value)} />
        <button
          className="btn sm primary"
          disabled={busy || !pluginInput.trim()}
          onClick={async () => {
            setBusy(true)
            try {
              const r = await window.yuki.dsh.addPlugin(pluginInput.trim())
              setPlugins(r.plugins)
              setLog((l) => [...l, r.message])
              setPluginInput('')
            } finally {
              setBusy(false)
            }
          }}
        >
          安装
        </button>
      </div>
      {plugins.map((p) => (
        <div key={p} className="dsh-plugin-row">
          <Icon name="cube" size={12} />
          <span className="dp-name">{p}</span>
          <button
            className="icon-btn sm danger"
            title="卸载"
            onClick={async () => {
              const r = await window.yuki.dsh.removePlugin(p)
              setPlugins(r.plugins)
            }}
          >
            <Icon name="trash" size={12} />
          </button>
        </div>
      ))}
      <div className="section-title">自检</div>
      <div className="ag-row">
        <button className="btn sm" onClick={async () => setDiag(await window.yuki.dsh.diagnostics(false))}>
          快速自检
        </button>
        <button className="btn sm ghost" onClick={async () => setDiag(await window.yuki.dsh.diagnostics(true))} title="会发一次真实模型请求">
          深度自检
        </button>
      </div>
      {diag ? (
        <div className="diag-list">
          {diag.items.map((it: any, i: number) => (
            <div key={i} className={'diag-row ' + it.status}>
              <span className="dr-badge">{it.status}</span>
              <span className="dr-name">{it.name}</span>
              <span className="dr-detail">{it.detail}</span>
            </div>
          ))}
        </div>
      ) : null}
      {log.length ? (
        <div className="teach-log" style={{ height: 160, marginTop: 10 }}>
          {log.map((l, i) => (
            <div className="tl-line" key={i}>
              {l}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function SettingsPanel({ cfg, set }: { cfg: AgentConfig; set: (p: Partial<AgentConfig>) => void }): JSX.Element {
  const setTab = useApp((s) => s.setTab)
  return (
    <div className="ag-dock-body">
      <SwitchRow title="启用 Agent" desc="关闭后不能发起任务" on={cfg.enabled} onChange={(v) => set({ enabled: v })} />
      {cfg.backend === 'builtin' ? (
        <>
          <SwitchRow title="每一步都确认" desc="包括只读操作" on={cfg.confirmEveryStep} onChange={(v) => set({ confirmEveryStep: v })} />
          <Field label="单任务步数上限">
            <Range value={cfg.maxSteps} min={4} max={80} step={1} onChange={(v) => set({ maxSteps: Math.round(v) })} format={(v) => String(Math.round(v))} />
          </Field>
          <Field label="命令超时">
            <Range value={cfg.shellTimeoutMs / 1000} min={10} max={600} step={10} onChange={(v) => set({ shellTimeoutMs: Math.round(v) * 1000 })} format={(v) => Math.round(v) + 's'} />
          </Field>
          <Field label="追加系统提示">
            <textarea rows={4} value={cfg.systemExtra} placeholder="例如：回复用中文；改代码前先说计划" onChange={(e) => set({ systemExtra: e.target.value })} />
          </Field>
        </>
      ) : null}
      {cfg.backend === 'dsh' ? (
        <>
          <Field label="Provider" tip="一般留空或填 deepseek-official；模型名不要填在这里">
            <input type="text" value={cfg.dshProvider} placeholder="deepseek-official" onChange={(e) => set({ dshProvider: e.target.value })} />
          </Field>
          <Field label="最大输出 Token">
            <Range value={cfg.dshMaxTokens} min={1024} max={131072} step={1024} onChange={(v) => set({ dshMaxTokens: Math.round(v) })} format={(v) => String(Math.round(v))} />
          </Field>
          <Field label="单次任务超时">
            <Range value={cfg.dshRequestTimeoutMs / 60000} min={1} max={60} step={1} onChange={(v) => set({ dshRequestTimeoutMs: Math.round(v) * 60000 })} format={(v) => Math.round(v) + ' 分钟'} />
          </Field>
        </>
      ) : null}
      {cfg.backend === 'codex' ? (
        <Field label="Codex 路径" tip="留空在 PATH 里找">
          <input type="text" value={cfg.codexPath} onChange={(e) => set({ codexPath: e.target.value })} />
        </Field>
      ) : null}
      <button className="btn sm ghost" style={{ marginTop: 10 }} onClick={() => setTab('settings')}>
        <Icon name="settings" size={12} />
        全部设置
      </button>
    </div>
  )
}

/* ------------------------------------------------------------------ 主视图 */
function AgentView(): JSX.Element {
  const tasks = useAgent((s) => s.tasks)
  const activeId = useAgent((s) => s.activeId)
  const running = useAgent((s) => s.running)
  const runningId = useAgent((s) => s.runningId)
  const approval = useAgent((s) => s.approval)
  const question = useAgent((s) => s.question)
  const send = useAgent((s) => s.send)
  const abort = useAgent((s) => s.abort)
  const approve = useAgent((s) => s.approve)
  const select = useAgent((s) => s.select)
  const newSession = useAgent((s) => s.newSession)
  const remove = useAgent((s) => s.remove)
  const rename = useAgent((s) => s.rename)
  const bind = useAgent((s) => s.bind)
  const cfg = useApp((s) => s.settings.agent)
  const llm = useApp((s) => s.settings.llm)
  const patch = useApp((s) => s.patchSettings)
  const toast = useApp((s) => s.toast)
  const character = useApp((s) => s.activeCharacter())
  const set = (p: Partial<AgentConfig>): void => void patch({ agent: { ...cfg, ...p } })

  const [draft, setDraft] = useState('')
  const [q, setQ] = useState('')
  const [collapsed, setCollapsed] = useState(false)
  const [dock, setDock] = useState<'' | 'files' | 'changes' | 'harness' | 'settings'>('')
  const [models, setModels] = useState<string[]>([])
  const [dshModels, setDshModels] = useState<{ provider: string; model: string; models: string[] }>({ provider: '', model: '', models: [] })
  const bodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    bind()
  }, [bind])
  useEffect(() => {
    if (cfg.backend === 'dsh') void window.yuki.agent.dshModels().then(setDshModels)
    else if (cfg.backend === 'builtin')
      void window.yuki.llm
        .models(llm)
        .then((r) => setModels(r.models || []))
        .catch(() => setModels([]))
  }, [cfg.backend, llm.baseUrl])

  const task = useMemo(() => tasks.find((t) => t.id === activeId) || null, [tasks, activeId])
  useEffect(() => {
    const el = bodyRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [task?.steps.length, approval, question])

  /** 左栏：按工作区分组；当前工作区排第一 */
  const groups = useMemo(() => {
    const map = new Map<string, AgentTask[]>()
    if (cfg.workspace) map.set(cfg.workspace, [])
    for (const t of tasks) {
      if (q && !(t.title + ' ' + t.prompt).toLowerCase().includes(q.toLowerCase())) continue
      if (!map.has(t.workspace)) map.set(t.workspace, [])
      map.get(t.workspace)!.push(t)
    }
    return Array.from(map.entries())
  }, [tasks, cfg.workspace, q])

  const preset = presetOf(cfg)

  const chooseWorkspace = async (): Promise<string> => {
    const d = await window.yuki.agent.chooseWorkspace()
    if (d) set({ workspace: d })
    return d
  }

  const submit = async (text?: string): Promise<void> => {
    const v = (text ?? draft).trim()
    if (!v || running) return
    let ws = cfg.workspace
    if (!ws) {
      ws = await chooseWorkspace()
      if (!ws) {
        toast('先选一个工作区（Agent 只能在这个目录里读写）', 'err')
        return
      }
    }
    if (!cfg.enabled) {
      // 不用跑去设置页：第一次发任务时直接启用
      await patch({ agent: { ...useApp.getState().settings.agent, enabled: true } })
      toast('已启用 Agent', 'ok')
    }
    setDraft('')
    await send(v)
  }

  const modelValue = cfg.backend === 'dsh' ? cfg.dshModel : cfg.backend === 'codex' ? cfg.codexModel : cfg.model
  const modelOptions = cfg.backend === 'dsh' ? dshModels.models : cfg.backend === 'builtin' ? models : []
  const setModel = (v: string): void =>
    cfg.backend === 'dsh' ? set({ dshModel: v }) : cfg.backend === 'codex' ? set({ codexModel: v }) : set({ model: v })
  const modelPlaceholder =
    cfg.backend === 'dsh' ? '默认：' + (dshModels.model || 'Harness 配置') : cfg.backend === 'codex' ? 'Codex 默认' : '跟随聊天：' + (llm.model || '未设置')

  return (
    <div className={'ag-wrap' + (collapsed ? ' rail' : '') + (dock ? ' docked' : '')}>
      {/* ------------------------------------------------ 左栏 */}
      <aside className="ag-side glass">
        <div className="ag-side-head">
          <Icon name="cpu" size={15} />
          {collapsed ? null : <span className="ag-brand">Agent</span>}
          <span className="spacer" />
          <button className="icon-btn sm" title={collapsed ? '展开侧栏' : '收起侧栏'} onClick={() => setCollapsed((v) => !v)}>
            <Icon name={collapsed ? 'chevronRight' : 'chevronLeft'} size={13} />
          </button>
        </div>
        <button className="ag-new" title="新会话" onClick={newSession}>
          <Icon name="plus" size={14} />
          {collapsed ? null : '新会话'}
        </button>
        {collapsed ? null : (
          <>
            <input className="ag-search" type="text" value={q} placeholder="搜索会话…" onChange={(e) => setQ(e.target.value)} />
            <div className="ag-side-scroll">
              {groups.map(([ws, list]) => (
                <div key={ws || '_'} className={'ag-ws' + (ws === cfg.workspace ? ' cur' : '')}>
                  <div className="ag-ws-h" title={ws} onClick={() => ws && set({ workspace: ws })}>
                    <Icon name="folder" size={12} />
                    <span className="nm">{baseName(ws)}</span>
                    <span className="spacer" />
                    <button
                      className="icon-btn sm"
                      title="在这个工作区开新会话"
                      onClick={(e) => {
                        e.stopPropagation()
                        if (ws) set({ workspace: ws })
                        newSession()
                      }}
                    >
                      <Icon name="plus" size={11} />
                    </button>
                  </div>
                  {list.map((t) => (
                    <div key={t.id} className={'ag-sess' + (t.id === activeId ? ' on' : '')} onClick={() => select(t.id)}>
                      <i className={'dot ' + (t.id === runningId ? 'run' : t.status)} />
                      <span className="nm">{t.title}</span>
                      <span className="tm">{relTime(t.updatedAt)}</span>
                      <span className="acts">
                        <button
                          className="icon-btn sm"
                          title="重命名"
                          onClick={(e) => {
                            e.stopPropagation()
                            const n = window.prompt('重命名会话', t.title)
                            if (n && n.trim()) rename(t.id, n.trim())
                          }}
                        >
                          <Icon name="edit" size={11} />
                        </button>
                        <button
                          className="icon-btn sm danger"
                          title="删除"
                          disabled={t.id === runningId}
                          onClick={(e) => {
                            e.stopPropagation()
                            remove(t.id)
                          }}
                        >
                          <Icon name="trash" size={11} />
                        </button>
                      </span>
                    </div>
                  ))}
                </div>
              ))}
              <button className="ag-add-ws" onClick={() => void chooseWorkspace()}>
                <Icon name="plus" size={12} />
                添加工作区
              </button>
            </div>
          </>
        )}
        <button className={'ag-side-foot' + (dock === 'settings' ? ' on' : '')} title="设置" onClick={() => setDock(dock === 'settings' ? '' : 'settings')}>
          <Icon name="settings" size={14} />
          {collapsed ? null : '设置'}
        </button>
      </aside>

      {/* ------------------------------------------------ 中栏 */}
      <section className="ag-center glass">
        <div className="ag-head">
          <span className="ag-title">{task ? task.title : '新会话'}</span>
          <span className="tag" title={BACKENDS.find((b) => b.id === cfg.backend)?.desc}>
            {BACKENDS.find((b) => b.id === cfg.backend)?.label}
          </span>
          <span className="spacer" />
          <button
            className="chip ag-official-chip"
            title="DeepSeek Harness 官方界面：插件、Agent 预设、目标 / 计划、终端、自动化任务……随 Harness 一起更新"
            onClick={() => set({ dshView: 'official' })}
          >
            <Icon name="grid" size={12} />
            官方界面
          </button>
          {(
            [
              ['files', 'folder', '文件'],
              ['changes', 'edit', '改动' + (task?.changes.length ? ' ' + task.changes.length : '')],
              ...(cfg.backend === 'dsh' ? [['harness', 'spark', 'Harness']] : [])
            ] as [typeof dock, string, string][]
          ).map(([id, icon, label]) => (
            <button key={id} className={'chip' + (dock === id ? ' on' : '')} onClick={() => setDock(dock === id ? '' : id)}>
              <Icon name={icon} size={12} />
              {label}
            </button>
          ))}
        </div>

        <div className="ag-body" ref={bodyRef}>
          {!task ? (
            <div className="ag-empty">
              <div className="big">让 {character.name} 帮你干活</div>
              <div className="sub">
                工作区：<code>{cfg.workspace || '还没选'}</code>
                {!cfg.workspace ? (
                  <button className="link-btn" onClick={() => void chooseWorkspace()}>
                    选择
                  </button>
                ) : null}
              </div>
              <div className="ag-sugs">
                {SUGGESTIONS.map((s) => (
                  <button key={s} className="chip" onClick={() => setDraft(s)}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <Conversation task={task} />
          )}
          {task && task.id === runningId && running ? (
            <div className="ag-working">
              <span className="dots">
                <i />
                <i />
                <i />
              </span>
              正在处理…
            </div>
          ) : null}
          {question && task && task.id === runningId ? (
            <div className="ag-msg bot">
              <div className="ag-bubble ask">{question}</div>
            </div>
          ) : null}
        </div>

        {/* 审批卡：接管输入框（与 DSH Web 一样） */}
        {approval ? (
          <div className="agent-approval ag-approval">
            <div className="aa-title">
              <Icon name="warn" size={15} />
              需要你确认：{approval.tool}
            </div>
            <div className="agent-code">{approval.argsText}</div>
            <div className="aa-actions">
              <button className="btn primary" onClick={() => approve(true)}>
                <Icon name="check" size={13} />
                允许这一次
              </button>
              <button className="btn ghost" onClick={() => approve(false)}>
                <Icon name="close" size={13} />
                跳过
              </button>
              <span className="spacer" />
              <button
                className="btn sm ghost"
                title="改成「完全权限」：之后不再逐个确认"
                onClick={() => {
                  set(applyPreset(cfg, 'full'))
                  approve(true)
                }}
              >
                允许并不再询问
              </button>
            </div>
          </div>
        ) : (
          <div className="ag-composer">
            <textarea
              rows={3}
              value={draft}
              placeholder={running ? '正在执行，可以随时停止…' : task ? '继续追问，或提出新的要求（Enter 发送，Shift+Enter 换行）' : '描述你想做的事（Enter 发送，Shift+Enter 换行）'}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void submit()
                }
              }}
              disabled={running}
            />
            <div className="ag-tools">
              <select className="ag-pick" value={cfg.backend} title="执行后端（对应 Harness 的 Agent 预设）" onChange={(e) => set({ backend: e.target.value as AgentBackend })}>
                {BACKENDS.map((b) => (
                  <option key={b.id} value={b.id} title={b.desc}>
                    {b.label}
                  </option>
                ))}
              </select>
              <input
                className="ag-pick model"
                list="ag-models"
                value={modelValue}
                placeholder={modelPlaceholder}
                title="模型（留空用默认）"
                onChange={(e) => setModel(e.target.value)}
              />
              <datalist id="ag-models">
                {modelOptions.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
              {cfg.backend === 'dsh' ? (
                <select className="ag-pick" value={cfg.dshReasoningEffort} title="推理强度" onChange={(e) => set({ dshReasoningEffort: e.target.value })}>
                  {EFFORTS.map((x) => (
                    <option key={x} value={x}>
                      {x ? '推理 ' + x : '推理：默认'}
                    </option>
                  ))}
                </select>
              ) : null}
              {cfg.backend !== 'dsh' ? (
                <select
                  className="ag-pick"
                  value={preset}
                  title={PERMISSION_PRESETS.find((p) => p.id === preset)?.desc}
                  onChange={(e) => set(applyPreset(cfg, e.target.value as PermissionPreset))}
                >
                  {PERMISSION_PRESETS.map((p) => (
                    <option key={p.id} value={p.id} title={p.desc}>
                      {p.label}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="ag-note" title="Harness 用它自己的权限策略（SDK 协议暂不把审批请求交给客户端）">权限：Harness 策略</span>
              )}
              <button className="chip ag-ws-chip" title={cfg.workspace || '选择工作区'} onClick={() => void chooseWorkspace()}>
                <Icon name="folder" size={12} />
                {baseName(cfg.workspace)}
              </button>
              <span className="spacer" />
              {running ? (
                <button className="send-btn stop" onClick={abort}>
                  <Icon name="stop" size={14} />
                  停止
                </button>
              ) : (
                <button className="send-btn" onClick={() => void submit()} disabled={!draft.trim()}>
                  <Icon name="send" size={14} />
                  发送
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* ------------------------------------------------ 右栏 */}
      {dock ? (
        <aside className="ag-dock glass">
          <div className="ag-dock-head">
            <span>{{ files: '文件', changes: '改动', harness: 'DeepSeek Harness', settings: '设置' }[dock]}</span>
            <span className="spacer" />
            <button className="icon-btn sm" title="关闭" onClick={() => setDock('')}>
              <Icon name="close" size={13} />
            </button>
          </div>
          {dock === 'files' ? <FilesPanel workspace={cfg.workspace} /> : null}
          {dock === 'changes' ? (
            <div className="ag-dock-body">
              {task?.changes.length ? task.changes.map((c) => <DiffBlock key={c.path} change={c} />) : <div className="empty-hint">这个会话还没有改动文件</div>}
            </div>
          ) : null}
          {dock === 'harness' ? <HarnessPanel /> : null}
          {dock === 'settings' ? <SettingsPanel cfg={cfg} set={set} /> : null}
        </aside>
      ) : null}
    </div>
  )
}

/** Agent 页：YumeChat 工作台，或者内嵌的 Harness 官方界面 */
function AgentPage(): JSX.Element {
  const view = useApp((s) => s.settings.agent.dshView)
  return view === 'official' ? <DshOfficialView /> : <AgentView />
}

export default React.memo(AgentPage)

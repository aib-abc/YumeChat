import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Icon from './Icon'
import MarkdownView from './MarkdownView'
import { SkillManagerModal, useSkills } from './SkillManager'
import { useApp } from '../store/app'
import { skillFits } from '../../../shared/skills'
import type { StoryboardProject, StoryCharacter } from '../../../shared/types'

import ShotLayout from './ShotLayout'
import { summarizeStory, type StorySummary, type StoryExportKind } from '../../../shared/storyboardFormat'

const CinemaCamera = React.lazy(() => import('./CinemaCamera'))
const formats: [StoryExportKind, string][] = [
  ['html', '打印稿 · HTML'],
  ['board', '分镜稿 · Markdown'],
  ['md', '原始全文 · Markdown'],
  ['csv', '镜头表 · CSV'],
  ['prompts', '提示词 · Markdown'],
  ['json', '项目 · JSON']
]
type ResultTab = 'script' | 'board' | 'prompts' | 'full' | 'log' | 'versions'

const RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']
const GEN_MODES: { id: string; label: string }[] = [
  { id: 'auto', label: '自动判断' },
  { id: 'multimodal', label: '多模态参考（有角色图）' },
  { id: 'firstframe', label: '首帧 / 首尾帧' },
  { id: 'text', label: '纯文生' }
]
const LANGS: { id: string; label: string }[] = [
  { id: 'zh', label: '中文台词' },
  { id: 'ja', label: '日语台词' },
  { id: 'en', label: '英语台词' },
  { id: 'none', label: '无台词' }
]
const STYLE_PRESETS = ['国风仙侠', '武侠', '日系热血战斗', '日系日常 / 恋爱 / 校园', '赛博朋克', '暗黑奇幻']

/** 图片文件 → 缩到 768px 以内的 JPEG data URL（参考图只用来定角色长相，不需要原图大小） */
function shrinkImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onerror = () => reject(new Error('读取图片失败'))
    fr.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('不是有效的图片'))
      img.onload = () => {
        const k = Math.min(1, 768 / Math.max(img.width, img.height))
        const c = document.createElement('canvas')
        c.width = Math.round(img.width * k)
        c.height = Math.round(img.height * k)
        c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
        resolve(c.toDataURL('image/jpeg', 0.88))
      }
      img.src = String(fr.result)
    }
    fr.readAsDataURL(file)
  })
}

function newChar(): StoryCharacter {
  return { id: Math.random().toString(36).slice(2, 10), name: '', look: '', voice: '' }
}

function fmtTime(t: number): string {
  const d = new Date(t)
  const p = (n: number): string => String(n).padStart(2, '0')
  return d.getMonth() + 1 + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

function StoryboardView(): JSX.Element {
  const toast = useApp((s) => s.toast)
  const settings = useApp((s) => s.settings)
  const patchSettings = useApp((s) => s.patchSettings)
  const { skills } = useSkills()
  const storySkills = useMemo(() => skills.filter((s) => skillFits(s, 'storyboard')), [skills])

  const [list, setList] = useState<StorySummary[]>([])
  const [cur, setCur] = useState<StoryboardProject | null>(null)
  const [models, setModels] = useState<{ id: string; label: string; hint: string }[]>([])
  const [q, setQ] = useState('')
  const [tab, setTab] = useState<ResultTab>('board')
  const [running, setRunning] = useState<Record<string, boolean>>({})
  const [logs, setLogs] = useState<Record<string, string[]>>({})
  const [live, setLive] = useState<Record<string, string>>({})
  const [instruction, setInstruction] = useState('')
  const [skillOpen, setSkillOpen] = useState(false)
  const [library, setLibrary] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saveState, setSaveState] = useState('已保存')
  const [focusMode, setFocusMode] = useState(false)
  const active = useRef('')
  const pending = useRef<StoryboardProject | null>(null)
  const inFlight = useRef<Promise<boolean> | null>(null)
  const saveTimer = useRef<number>()
  const logRef = useRef<HTMLDivElement>(null)
  const folder = useRef<HTMLDialogElement>(null)
  const navigation = useRef(0)
  const refresh = useCallback(async () => {
    const items = await window.yuki.storyboard.summaries()
    setList(items)
    return items
  }, [])
  const open = useCallback((p: StoryboardProject | null) => {
    active.current = p?.id || ''
    setCur(p)
    setTab(p?.status === 'running' ? 'log' : p?.shots.length ? 'board' : p?.output ? 'full' : 'script')
    setLibrary(false)
    setFocusMode(false)
    setInstruction('')
    setSaveState('已保存')
    setQ('')
  }, [])
  useEffect(() => {
    let stale = false
    void window.yuki.storyboard.models().then(setModels)
    void refresh()
      .then(async (items) => {
        const first = items[0] && (await window.yuki.storyboard.get(items[0].id))
        if (!stale) open(first || null)
      })
      .catch(() => toast('分镜目录读取失败', 'err'))
      .finally(() => {
        if (!stale) setLoading(false)
      })
    return () => {
      stale = true
    }
  }, [refresh, open, toast])
  useEffect(() => {
    const el = folder.current
    if (library) el?.showModal()
    else el?.close()
  }, [library])
  // Reconnect after navigating away while a generation was running.
  useEffect(() => {
    if (!cur || cur.status !== 'running' || running[cur.id]) return
    const id = cur.id
    const timer = window.setInterval(() => {
      void window.yuki.storyboard.get(id).then((p) => {
        if (active.current === id && p && p.status !== 'running') {
          open(p)
          void refresh()
        }
      })
    }, 1500)
    return () => window.clearInterval(timer)
  }, [cur, running, open, refresh])

  // Serialize writes and flush before project switches, version restores and exports.
  const flush = useCallback(async (): Promise<boolean> => {
    window.clearTimeout(saveTimer.current)
    if (inFlight.current) {
      const saved = await inFlight.current
      if (!saved) return false
    }
    const draft = pending.current
    if (!draft) return true
    pending.current = null
    const job = window.yuki.storyboard
      .save(draft)
      .then((saved) => {
        if (!saved) throw new Error()
        setList((l) => [summarizeStory(saved), ...l.filter((x) => x.id !== saved.id)])
        if (!pending.current && active.current === draft.id) setSaveState('已保存')
        return true
      })
      .catch(() => {
        pending.current ??= draft
        setSaveState('保存失败')
        toast('分镜保存失败，请检查存储空间后重试', 'err')
        return false
      })
      .finally(() => {
        inFlight.current = null
      })
    inFlight.current = job
    return job
  }, [toast])
  useEffect(() => {
    const persist = (): void => {
      void flush()
    }
    window.addEventListener('beforeunload', persist)
    return () => {
      window.removeEventListener('beforeunload', persist)
      persist()
    }
  }, [flush])
  const update = (patch: Partial<StoryboardProject>): void => {
    if (!cur || active.current !== cur.id || cur.status === 'running') return
    const next = { ...cur, ...patch }
    pending.current = next
    setCur(next)
    setSaveState('保存中…')
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => void flush(), 450)
  }
  const select = async (id: string): Promise<void> => {
    const token = ++navigation.current
    if (!(await flush())) return
    const p = await window.yuki.storyboard.get(id)
    if (p && navigation.current === token) open(p)
  }
  const create = async (sample = false): Promise<void> => {
    const token = ++navigation.current
    if (!(await flush())) return
    const p = sample ? await window.yuki.storyboard.sample() : await window.yuki.storyboard.create()
    if (navigation.current === token) open(p)
    await refresh()
  }
  useEffect(() => {
    return window.yuki.storyboard.onProgress((e) => {
      if (e.kind === 'delta') {
        setLive((s) => ({ ...s, [e.id]: e.text }))
        return
      }
      setLogs((s) => ({
        ...s,
        [e.id]: [
          ...(s[e.id] || []).slice(-300),
          (e.kind === 'tool' ? '[工具] ' : e.kind === 'error' ? '[出错] ' : '') + e.text
        ]
      }))
    })
  }, [])

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
  }, [logs, cur?.id, tab])

  const run = async (instr = ''): Promise<void> => {
    if (!cur || cur.status === 'running') return
    if (!cur.script.trim() && !instr) {
      toast('先写剧本或镜头想法', 'err')
      return
    }
    if (cur.engine === 'llm' && !settings.llm.model) {
      toast('直连模型需要先在「设置 → AI 接口」里配好', 'err')
      return
    }
    if (!(await flush()) || active.current !== cur.id) return
    const id = cur.id
    setRunning((s) => ({ ...s, [id]: true }))
    setLogs((s) => ({ ...s, [id]: [] }))
    setLive((s) => ({ ...s, [id]: '' }))
    setTab(cur.engine === 'llm' ? 'full' : 'log')
    setCur({ ...cur, status: 'running', error: undefined })
    try {
      const r = await window.yuki.storyboard.run(id, instr)
      if (r.project) {
        setCur((c) => (c && c.id === id ? r.project : c))
        await refresh()
      }
      if (r.ok) {
        toast(
          '分镜已生成：' +
            (r.project?.shots.length || 0) +
            ' 个镜头、' +
            (r.project?.prompts.length || 0) +
            ' 条提示词',
          'ok'
        )
        if (active.current === id) {
          setTab(r.project?.shots.length ? 'board' : 'full')
          if (instr) setInstruction('')
        }
      } else if (r.error) toast(r.error, 'err')
    } catch {
      toast('分镜请求中断，请检查模型连接后重试', 'err')
      setCur((c) => (c?.id === id ? { ...c, status: 'error' } : c))
    } finally {
      setRunning((s) => ({ ...s, [id]: false }))
    }
  }

  const copy = useCallback(
    async (text: string, what = '已复制'): Promise<void> => {
      try {
        await navigator.clipboard.writeText(text)
        toast(what, 'ok')
      } catch {
        toast('复制失败', 'err')
      }
    },
    [toast]
  )

  const exportAs = async (kind: StoryExportKind): Promise<void> => {
    if (!cur || !(await flush())) return
    const r = await window.yuki.storyboard.exportAs(cur.id, kind)
    if (r.ok) toast('已导出到 ' + r.path, 'ok')
    else if (!r.canceled) toast(r.error || '导出失败', 'err')
  }

  const shown = library ? list.filter((p) => !q || p.title.includes(q) || p.script.includes(q)) : []
  const isRunning = !!(cur && (running[cur.id] || cur.status === 'running'))
  const model = models.find((m) => m.id === cur?.targetModel)
  const curLogs = (cur && logs[cur.id]) || []
  const liveText = (cur && live[cur.id]) || ''

  const writing = tab === 'script'
  const tabs: [ResultTab, string][] = [
    ['script', '剧本'],
    ['board', '分镜板'],
    ['prompts', '提示词'],
    ['full', '全文']
  ]
  const hasResult = cur && (!!cur.output || isRunning || cur.error || !writing)
  return (
    <section className="sb-wrap" aria-label="分镜工作台">
      <dialog
        ref={folder}
        className="sb-library"
        onCancel={() => setLibrary(false)}
        onClick={(e) => {
          if (e.target === e.currentTarget) setLibrary(false)
        }}
      >
        <div>
          <header>
            <strong>分镜项目</strong>
            <span>{list.length}</span>
            <button className="icon-btn" title="关闭项目列表" onClick={() => setLibrary(false)}>
              <Icon name="close" />
            </button>
          </header>
          <input type="text" placeholder="搜索项目名或剧本" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="sb-projects">
            {!shown.length && <p>没有匹配的项目</p>}
            {shown.map((p) => (
              <div key={p.id} className={cur?.id === p.id ? 'active' : ''}>
                <button onClick={() => void select(p.id)}>
                  <Icon name={p.status === 'running' ? 'bolt' : p.shotCount ? 'film' : 'edit'} />
                  <span>
                    <strong>{p.title || '未命名分镜'}</strong>
                    <small>
                      {p.status === 'running'
                        ? '生成中'
                        : p.shotCount
                          ? p.shotCount + ' 镜 · ' + p.promptCount + ' 条提示词'
                          : '草稿'}
                      　{fmtTime(p.updatedAt)}
                    </small>
                  </span>
                </button>
                <button
                  className="icon-btn"
                  title="复制为新草稿"
                  onClick={async () => {
                    if (!(await flush())) return
                    const d = await window.yuki.storyboard.duplicate(p.id)
                    if (d) open(d)
                    await refresh()
                  }}
                >
                  <Icon name="copy" />
                </button>
                <button
                  className="icon-btn danger"
                  title="删除项目"
                  disabled={running[p.id] || p.status === 'running'}
                  onClick={async () => {
                    if (!window.confirm('删除分镜「' + (p.title || '未命名') + '」？') || !(await flush())) return
                    await window.yuki.storyboard.remove(p.id)
                    const items = await refresh()
                    if (active.current === p.id)
                      open(items.length ? await window.yuki.storyboard.get(items[0].id) : null)
                  }}
                >
                  <Icon name="trash" />
                </button>
              </div>
            ))}
          </div>
          <footer>
            <button className="link-btn" onClick={() => void create(true)}>
              载入示例
            </button>
            <button className="btn primary" onClick={() => void create()}>
              新建分镜
            </button>
          </footer>
        </div>
      </dialog>
      {loading ? (
        <div className="sb-loading">正在打开分镜项目…</div>
      ) : !cur ? (
        <div className="sb-welcome">
          <div className="sb-intro">
            <div className="sb-overline">
              <Icon name="film" size={17} /> STORYBOARD
            </div>
            <h1>分镜工作台</h1>
            <p>
              从一个场景开始，写下人物、动作和对白。
              <br />
              把剧本拆成镜头，再逐镜调整节奏。
            </p>
            <div className="sb-start">
              <button className="btn primary sb-new" onClick={() => void create()}>
                <Icon name="plus" size={16} />
                新建分镜
              </button>
              <button className="sb-sample link-btn" onClick={() => void create(true)}>
                打开示例《潮汐来信》
                <Icon name="chevronRight" size={14} />
              </button>
            </div>
          </div>
          <div className="sb-prop">
            <svg aria-hidden="true" className="sb-ribbon" viewBox="0 0 1300 620" fill="none" preserveAspectRatio="none">
              <defs>
                <path id="film-arc" d="M-90 530C375 690 625 493 793 313S1175 -80 1410 164" />
                <linearGradient id="film-light" x2="1" y2=".4">
                  <stop stopColor="var(--a2)" stopOpacity=".1" />
                  <stop offset=".52" stopColor="var(--a1)" stopOpacity=".65" />
                  <stop offset="1" stopColor="var(--a2)" stopOpacity=".45" />
                </linearGradient>
                <mask id="film-cut">
                  <use href="#film-arc" stroke="white" strokeWidth="116" />
                  {[-48, 48].map((y) => (
                    <use
                      key={y}
                      href="#film-arc"
                      stroke="black"
                      strokeWidth="8"
                      strokeDasharray="10 8"
                      transform={'translate(0 ' + y + ')'}
                    />
                  ))}
                  <use href="#film-arc" stroke="#333" strokeWidth="77" strokeDasharray="115 6" />
                </mask>
              </defs>
              <use href="#film-arc" stroke="url(#film-light)" strokeWidth="118" mask="url(#film-cut)" />
            </svg>
            <React.Suspense fallback={<Icon name="film" size={65} />}>
              <CinemaCamera theme={settings.ui.theme} motion={settings.ui.motion !== false} />
            </React.Suspense>
          </div>
        </div>
      ) : (
        <div className={'sb-main' + (focusMode ? ' focused' : '')}>
          <header className="sb-top">
            <button className="sb-folder" onClick={() => setLibrary(true)} title="切换、复制或删除项目">
              <Icon name="folder" size={17} />
              项目
              <Icon name="chevronDown" size={12} />
            </button>
            <button className="icon-btn sb-new" onClick={() => void create()} title="新建分镜">
              <Icon name="plus" size={17} />
            </button>
            <i />
            <input
              className="sb-title"
              aria-label="分镜标题"
              value={cur.title}
              onChange={(e) => update({ title: e.target.value })}
              placeholder="未命名分镜"
              disabled={isRunning}
            />
            <span className="sb-saved" role="status">
              {isRunning ? (
                '生成中…'
              ) : saveState === '保存失败' ? (
                <button className="link-btn" onClick={() => void flush()}>
                  重试保存
                </button>
              ) : (
                saveState
              )}
            </span>
            <span className="spacer" />
            {hasResult && (
              <nav aria-label="分镜页面">
                {tabs.map(([id, label]) => (
                  <button key={id} data-tab={id} aria-pressed={tab === id} onClick={() => setTab(id)}>
                    {label}
                  </button>
                ))}
                <label className="sb-more" data-active={tab === 'versions' || tab === 'log'}>
                  {tab === 'versions' ? '版本' : tab === 'log' ? '日志' : '更多'}
                  <Icon name="chevronDown" size={12} />
                  <select
                    aria-label="更多分镜视图"
                    value={tab === 'versions' || tab === 'log' ? tab : ''}
                    onChange={(e) => setTab(e.target.value as ResultTab)}
                  >
                    <option value="" disabled>
                      更多视图
                    </option>
                    <option value="versions">历史版本</option>
                    <option value="log">生成日志</option>
                  </select>
                </label>
              </nav>
            )}
            {cur.output && (
              <label className="sb-export">
                <Icon name="download" size={15} />
                导出
                <Icon name="chevronDown" size={12} />
                <select
                  aria-label="导出分镜"
                  value=""
                  onChange={(e) => {
                    if (e.target.value) void exportAs(e.target.value as StoryExportKind)
                  }}
                >
                  <option value="" disabled>
                    选择格式
                  </option>
                  {formats.map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {isRunning ? (
              <button className="btn" onClick={() => void window.yuki.storyboard.cancel(cur.id)}>
                取消生成
              </button>
            ) : null}
          </header>
          {writing ? (
            <div className="sb-workspace" key={cur.id}>
              <div className="sb-paper">
                <header>
                  <span>
                    <Icon name="edit" size={16} />
                    剧本
                  </span>
                  <small>{cur.script.trim().length} 字</small>
                  <button
                    className="icon-btn"
                    aria-pressed={focusMode}
                    title={focusMode ? '显示生成设置' : '专注写作'}
                    onClick={() => setFocusMode((v) => !v)}
                  >
                    <Icon name={focusMode ? 'restore' : 'maximize'} size={15} />
                  </button>
                </header>
                <textarea
                  className="sb-script"
                  aria-label="剧本"
                  value={cur.script}
                  readOnly={isRunning}
                  placeholder={
                    '写下一段剧本、小说片段，或一个镜头的想法…\n\n例如，黎明前的海边，最后一盏路灯熄灭。她合起笔记本，远处传来列车进站的声音。'
                  }
                  onChange={(e) => update({ script: e.target.value })}
                />
                <footer>
                  <span>{model?.label || cur.targetModel}</span>
                  <i />
                  {cur.ratio}
                  <i />
                  {cur.clipSeconds ? cur.clipSeconds + ' 秒 / 条' : '自动时长'}
                </footer>
              </div>
              <aside className="sb-options">
                <header>
                  <h2>生成设置</h2>
                  <button className="link-btn" onClick={() => setSkillOpen(true)}>
                    技能库
                  </button>
                </header>
                <fieldset disabled={isRunning} className="sb-form">
                  <details>
                    <summary>
                      <Icon name="cpu" />
                      模型与画幅<small>{model?.label || cur.targetModel}</small>
                      <Icon name="chevronRight" />
                    </summary>
                    <div>
                      <label
                        className="tb-sel"
                        title="DeepSeek Harness：智能体，会话可续写、支持角色参考图；直连模型：用「AI 接口」里的模型流式生成"
                      >
                        <span className="tb-k">生成引擎</span>
                        <select
                          value={cur.engine}
                          onChange={(e) => {
                            const v = e.target.value as 'dsh' | 'llm'
                            update({ engine: v })
                            void patchSettings({ storyboard: { ...settings.storyboard, engine: v } })
                          }}
                        >
                          <option value="dsh">DeepSeek Harness</option>
                          <option value="llm">直连模型（{settings.llm.model || '未配置'}）</option>
                        </select>
                      </label>
                      <div className="sb-row">
                        <label className="tb-sel" title={model?.hint}>
                          <span className="tb-k">目标模型</span>
                          <select value={cur.targetModel} onChange={(e) => update({ targetModel: e.target.value })}>
                            {models.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="tb-sel">
                          <span className="tb-k">生成方式</span>
                          <select value={cur.genMode} onChange={(e) => update({ genMode: e.target.value })}>
                            {GEN_MODES.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      {model ? <div className="tb-hint sb-hint">{model.hint}</div> : null}
                      <div className="sb-row">
                        <label className="tb-sel">
                          <span className="tb-k">画幅</span>
                          <select value={cur.ratio} onChange={(e) => update({ ratio: e.target.value })}>
                            {RATIOS.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="tb-sel">
                          <span className="tb-k">台词</span>
                          <select value={cur.dialogueLang} onChange={(e) => update({ dialogueLang: e.target.value })}>
                            {LANGS.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <span className="tb-num" title="单条生成的目标时长；0 = 按 skill 与目标模型默认">
                          单条
                          <input
                            type="number"
                            min={0}
                            max={30}
                            value={cur.clipSeconds}
                            onChange={(e) =>
                              update({ clipSeconds: Math.max(0, Math.min(30, Number(e.target.value) || 0)) })
                            }
                          />
                          秒
                        </span>
                      </div>
                      <label className="sb-label" htmlFor="sb-style">
                        画风 / 题材
                      </label>
                      <input
                        type="text"
                        id="sb-style"
                        list="story-styles"
                        value={cur.style}
                        placeholder="留空让 AI 从剧本判断"
                        onChange={(e) => update({ style: e.target.value })}
                      />

                      <datalist id="story-styles">
                        {STYLE_PRESETS.map((v) => (
                          <option value={v} key={v} />
                        ))}
                      </datalist>
                    </div>
                  </details>
                  <details>
                    <summary>
                      <Icon name="puzzle" />
                      分镜技能<small>{cur.skillIds.length ? '已选 ' + cur.skillIds.length + ' 项' : '未选择'}</small>
                      <Icon name="chevronRight" />
                    </summary>
                    <div>
                      <label className="sb-label">
                        分镜技能
                        <span className="spacer" />
                        <button className="link-btn" onClick={() => setSkillOpen(true)}>
                          安装 / 管理
                        </button>
                      </label>
                      <div className="sb-skills">
                        {storySkills.length === 0 ? (
                          <span className="tb-hint">可从技能库安装自己的分镜规则。</span>
                        ) : (
                          storySkills.map((s) => {
                            const on = cur.skillIds.includes(s.id)
                            return (
                              <button
                                key={s.id}
                                className={'chip' + (on ? ' on' : '')}
                                title={s.description}
                                onClick={() => {
                                  const ids = on ? cur.skillIds.filter((x) => x !== s.id) : [...cur.skillIds, s.id]
                                  update({ skillIds: ids })
                                  void patchSettings({ storyboard: { ...settings.storyboard, skillIds: ids } })
                                }}
                              >
                                <Icon name={on ? 'check' : 'puzzle'} size={12} />
                                {s.title}
                              </button>
                            )
                          })
                        )}
                      </div>
                    </div>
                  </details>
                  <details>
                    <summary>
                      <Icon name="users" />
                      角色与参考图<small>{cur.characters.length || '可选'}</small>
                      <Icon name="chevronRight" />
                    </summary>
                    <div>
                      <label className="sb-label">
                        角色
                        <span className="spacer" />
                        <button
                          className="link-btn"
                          onClick={() => update({ characters: [...cur.characters, newChar()] })}
                        >
                          + 添加角色
                        </button>
                      </label>
                      {cur.characters.length === 0 ? (
                        <div className="tb-hint">
                          可选。写清外貌与服装能减少换脸、跑形；有参考图时 Harness 引擎会把图一起发给模型。
                        </div>
                      ) : null}
                      {cur.characters.map((c, idx) => {
                        const setC = (p: Partial<StoryCharacter>): void =>
                          update({ characters: cur.characters.map((x, j) => (j === idx ? { ...x, ...p } : x)) })
                        return (
                          <div className="sb-char" key={c.id}>
                            <label
                              className="sb-avatar"
                              title={c.image ? '更换参考图' : '添加参考图（大头照 / 全身照）'}
                            >
                              {c.image ? <img src={c.image} alt="" /> : <Icon name="image" size={18} />}
                              <input
                                type="file"
                                accept="image/png,image/jpeg,image/webp"
                                onChange={async (e) => {
                                  const f = e.target.files?.[0]
                                  e.target.value = ''
                                  if (!f) return
                                  try {
                                    setC({ image: await shrinkImage(f) })
                                  } catch (err: any) {
                                    toast(String(err?.message || err), 'err')
                                  }
                                }}
                              />
                            </label>
                            <div className="sb-char-f">
                              <input
                                type="text"
                                value={c.name}
                                placeholder="角色名"
                                onChange={(e) => setC({ name: e.target.value })}
                              />
                              <input
                                type="text"
                                value={c.look}
                                placeholder="外貌 / 服装 / 气质，例如：银白长发、青色道袍、眼神清冷"
                                onChange={(e) => setC({ look: e.target.value })}
                              />
                              <input
                                type="text"
                                value={c.voice}
                                placeholder="声线（可选）：少年清亮 / 低沉沙哑…"
                                onChange={(e) => setC({ voice: e.target.value })}
                              />
                            </div>
                            <div className="sb-char-a">
                              {c.image ? (
                                <button
                                  className="icon-btn sm"
                                  title="去掉参考图"
                                  onClick={() => setC({ image: undefined })}
                                >
                                  <Icon name="close" size={12} />
                                </button>
                              ) : null}
                              <button
                                className="icon-btn sm danger"
                                title="删除角色"
                                onClick={() => update({ characters: cur.characters.filter((_, j) => j !== idx) })}
                              >
                                <Icon name="trash" size={12} />
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </details>
                  <label htmlFor="sb-notes" className="sb-label">
                    补充要求
                  </label>
                  <textarea
                    id="sb-notes"
                    rows={4}
                    value={cur.notes}
                    placeholder="节奏、画风、场景或其他要求…"
                    onChange={(e) => update({ notes: e.target.value })}
                  />
                </fieldset>
                {!isRunning && (
                  <footer>
                    <button className="btn primary" onClick={() => void run()}>
                      <Icon name="sparkles" size={17} />
                      {cur.output ? '重新生成' : '生成分镜'}
                    </button>
                  </footer>
                )}
              </aside>
            </div>
          ) : (
            <div className="sb-result">
              {cur.error && !isRunning && <div className="msg-err">{cur.error}</div>}
              <div key={tab + cur.id} className={'sb-panel panel-' + tab}>
                {tab === 'board' &&
                  (cur.shots.length ? (
                    <ShotLayout project={cur} copy={copy} />
                  ) : (
                    <div className="sb-empty">
                      <Icon name="film" size={30} />
                      {isRunning ? '正在生成分镜…' : '未解析出镜头表，可在「全文」中查看原稿。'}
                    </div>
                  ))}
                {tab === 'prompts' ? (
                  cur.prompts.length ? (
                    <div className="sb-prompts">
                      <div className="sb-prompts-bar">
                        <button
                          className="chip"
                          onClick={() =>
                            void copy(
                              cur.prompts.map((p) => p.text).join('\n\n'),
                              '已复制全部 ' + cur.prompts.length + ' 条提示词'
                            )
                          }
                        >
                          <Icon name="copy" size={12} />
                          复制全部
                        </button>
                      </div>
                      {cur.prompts.map((p, i) => (
                        <div className="sb-prompt" key={i}>
                          <div className="sb-prompt-h">
                            <b>{p.title || '第 ' + (i + 1) + ' 条'}</b>
                            <span className="spacer" />
                            <span className="tb-hint">{p.text.length} 字</span>
                            <button className="chip" onClick={() => void copy(p.text)}>
                              <Icon name="copy" size={12} />
                              复制
                            </button>
                          </div>
                          {p.params ? <div className="sb-params">参数：{p.params}</div> : null}
                          <pre>{p.text}</pre>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="tp-empty sb-empty">
                      <Icon name="copy" size={30} />
                      <div>{cur.output ? '这一版没有解析出独立的提示词代码块，看「全文」' : '还没有提示词'}</div>
                    </div>
                  )
                ) : null}

                {tab === 'full' ? (
                  isRunning && liveText ? (
                    <MarkdownView text={liveText} />
                  ) : cur.output ? (
                    <MarkdownView text={cur.output} onCopy={(c) => void copy(c)} />
                  ) : (
                    <div className="tp-empty sb-empty">
                      <Icon name="book" size={30} />
                      <div>
                        {isRunning
                          ? cur.engine === 'dsh'
                            ? 'Harness 智能体完成后一次性给出全文，进度看「日志」'
                            : '等待模型输出…'
                          : '还没有输出'}
                      </div>
                    </div>
                  )
                ) : null}

                {tab === 'log' ? (
                  <div className="teach-log" ref={logRef}>
                    {cur.lastPrompt ? (
                      <details className="prompt-box">
                        <summary>本次请求提示词（{cur.lastPrompt.length} 字，点击展开）</summary>
                        <pre>{cur.lastPrompt}</pre>
                      </details>
                    ) : null}
                    {curLogs.length === 0 ? <div className="tl-line dim">暂无日志</div> : null}
                    {curLogs.map((l, i) => (
                      <div className="tl-line" key={i}>
                        {l}
                      </div>
                    ))}
                  </div>
                ) : null}

                {tab === 'versions' ? (
                  <div className="sb-versions">
                    {cur.revisions.length === 0 ? <div className="tl-line dim">还没有版本</div> : null}
                    {cur.revisions
                      .map((r, i) => ({ r, i }))
                      .reverse()
                      .map(({ r, i }) => (
                        <div className={'sb-ver' + (r.output === cur.output ? ' on' : '')} key={i}>
                          <span className="sb-no">v{i + 1}</span>
                          <div className="ci-main">
                            <div className="ci-title">{r.instruction}</div>
                            <div className="ci-sub">
                              {fmtTime(r.at)} · {r.output.length} 字
                            </div>
                          </div>
                          {r.output === cur.output ? (
                            <span className="tb-hint">当前</span>
                          ) : (
                            <button
                              className="chip"
                              disabled={isRunning}
                              onClick={async () => {
                                if (isRunning || !(await flush())) return
                                const p = await window.yuki.storyboard.restore(cur.id, i)
                                if (p && active.current === cur.id) {
                                  setCur(p)
                                  setTab(p.shots.length ? 'board' : 'full')
                                  void refresh()
                                  toast('已切回 v' + (i + 1), 'ok')
                                }
                              }}
                            >
                              恢复此版
                            </button>
                          )}
                        </div>
                      ))}
                  </div>
                ) : null}
              </div>
              {/* 多轮修改 */}
              {cur.output ? (
                <div className="sb-refine">
                  <input
                    type="text"
                    value={instruction}
                    disabled={isRunning}
                    placeholder="修改分镜，例如在第 2 镜后增加一个反应镜头…"
                    onChange={(e) => setInstruction(e.target.value)}
                    onKeyDown={(e) => {
                      if (!e.nativeEvent.isComposing && e.key === 'Enter' && instruction.trim() && !isRunning)
                        void run(instruction.trim())
                    }}
                  />
                  <button
                    className="btn sm primary"
                    disabled={isRunning || !instruction.trim()}
                    onClick={() => void run(instruction.trim())}
                  >
                    <Icon name="send" size={12} />
                    按意见修改
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </div>
      )}
      {skillOpen && <SkillManagerModal kind="storyboard" onClose={() => setSkillOpen(false)} />}
    </section>
  )
}

export default React.memo(StoryboardView)

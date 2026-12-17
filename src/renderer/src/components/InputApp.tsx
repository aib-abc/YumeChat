import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Icon from './Icon'
import { Field, Range, Seg, SwitchRow } from './ui'
import { DEFAULT_INPUT } from '../../../shared/defaults'
import { fmtClock, fmtDay, uid } from '../lib/emitter'
import type { AppSettings, ClipEntry, FloatingStyle, NoteFormat } from '../../../shared/types'

type Tab = '' | 'clip' | 'cfg' | 'shot'

const CLIP_KINDS: { value: string; label: string }[] = [
  { value: '', label: '全部' },
  { value: 'text', label: '文字' },
  { value: 'link', label: '链接' },
  { value: 'image', label: '图片' },
  { value: 'code', label: '代码' },
  { value: 'html', label: '富文本' }
]

const KIND_ICON: Record<string, string> = {
  text: 'copy',
  link: 'link',
  image: 'image',
  code: 'cpu',
  html: 'book'
}

/** 常用字体清单（下拉选择，不让用户手打） */
const FONTS: { value: string; label: string }[] = [
  { value: '', label: '跟随界面字体' },
  { value: 'Microsoft YaHei', label: '微软雅黑' },
  { value: 'Microsoft YaHei UI', label: '微软雅黑 UI' },
  { value: 'DengXian', label: '等线' },
  { value: 'SimSun', label: '宋体' },
  { value: 'SimHei', label: '黑体' },
  { value: 'KaiTi', label: '楷体' },
  { value: 'FangSong', label: '仿宋' },
  { value: 'Source Han Sans SC', label: '思源黑体' },
  { value: 'Noto Sans SC', label: 'Noto Sans SC' },
  { value: 'HarmonyOS Sans SC', label: 'HarmonyOS Sans' },
  { value: 'PingFang SC', label: '苹方' },
  { value: 'Yu Gothic UI', label: 'Yu Gothic' },
  { value: 'Meiryo', label: 'Meiryo' },
  { value: 'JetBrains Mono', label: 'JetBrains Mono' },
  { value: 'Consolas', label: 'Consolas' }
]

const AI_QUICK: { label: string; prompt: string }[] = [
  { label: '润色', prompt: '润色这段文字，保持原意与语气，让表达更自然流畅。' },
  { label: '精简', prompt: '把这段文字精简到要点，去掉冗余，保持信息完整。' },
  { label: '扩写', prompt: '在不改变原意的前提下，把这段文字扩写得更充实具体。' },
  { label: '改语气', prompt: '把语气改成更温柔亲切的口吻。' },
  { label: '翻译成中文', prompt: '翻译成自然流畅的中文。' },
  { label: '翻译成英文', prompt: '翻译成地道的英文。' },
  { label: '排版为 HTML', prompt: '把内容整理成结构清晰的 HTML 片段（用 h2/p/ul/strong 等标签），只输出 HTML。' }
]

interface AiMsg {
  id: string
  role: 'user' | 'ai'
  text: string
}

export default function InputApp(): JSX.Element {
  const [cfg, setCfg] = useState<AppSettings['input']>(DEFAULT_INPUT)
  const [ready, setReady] = useState(false)
  const [tab, setTab] = useState<Tab>('')
  const [text, setText] = useState('')
  const [toast, setToast] = useState('')
  const [shot, setShot] = useState<{ url: string; dataUrl: string; width: number; height: number } | null>(null)
  const [charName, setCharName] = useState('')
  const [fonts, setFonts] = useState(FONTS)

  // 剪贴板
  const [clips, setClips] = useState<ClipEntry[]>([])
  const [clipQ, setClipQ] = useState('')
  const [clipKind, setClipKind] = useState('')
  const [clipInfo, setClipInfo] = useState({ dir: '', count: 0, sizeMB: 0, limit: 400 })
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  // 截图历史
  const [shots, setShots] = useState<{ name: string; url: string; size: number; mtime: number }[]>([])
  const [shotInfo, setShotInfo] = useState<{ dir: string } | null>(null)

  // 记事本
  const [noteText, setNoteText] = useState('')
  const [noteHtml, setNoteHtml] = useState('')
  const [noteDirty, setNoteDirty] = useState(false)
  const [aiLog, setAiLog] = useState<AiMsg[]>([])
  const [aiInput, setAiInput] = useState('')
  const [aiBusy, setAiBusy] = useState(false)

  const taRef = useRef<HTMLTextAreaElement>(null)
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const htmlRef = useRef<HTMLDivElement>(null)
  const noteTimer = useRef(0)
  const aiAbort = useRef<(() => void) | null>(null)

  const flash = useCallback((m: string): void => {
    setToast(m)
    window.setTimeout(() => setToast(''), 2600)
  }, [])

  /** 把光标放到当前该打字的地方：记事本编辑器 / 抽屉搜索框 / 输入框 */
  const focusTyping = useCallback((): void => {
    if (cfg.notepadEnabled) {
      if ((cfg.notepadFormat || 'text') === 'html') htmlRef.current?.focus()
      else noteRef.current?.focus()
      return
    }
    if (tab === 'clip') {
      const el = document.querySelector('.fl-drawer input[type="text"]') as HTMLInputElement | null
      if (el) {
        el.focus()
        return
      }
    }
    taRef.current?.focus()
  }, [cfg.notepadEnabled, cfg.notepadFormat, tab])

  const noteMode = !!cfg.notepadEnabled

  // ---------------------------------------------------------------- 初始化
  useEffect(() => {
    void (async () => {
      const s = await window.yuki.store.getSettings()
      setCfg(s.input ?? DEFAULT_INPUT)
      setReady(true)
      const r = await window.yuki.input.noteRead()
      setNoteText(r.text)
      if ((s.input?.notepadFormat || 'text') === 'html') setNoteHtml(r.text)
      const ci = await window.yuki.clip.info()
      setClipInfo(ci)
      try {
        const chars = await window.yuki.store.getCharacters()
        const c = chars.find((x) => x.id === s.activeCharacterId) || chars[0]
        if (c) setCharName(c.name)
      } catch {
        /* ignore */
      }
    })()
    const offSettings = window.yuki.store.onSettingsChanged((s) => setCfg(s.input ?? DEFAULT_INPUT))
    const offErr = window.yuki.input.onError((p) => flash(p.message))
    const offClip = window.yuki.clip.onChanged((p) => setClips(p.entries as ClipEntry[]))
    const offShot = window.yuki.shot.onResult((p) => setShot(p))
    const offFocus = window.yuki.input.onFocus(() => focusTyping())
    // 主进程（截图历史快捷键）要求切抽屉
    const offTab = window.yuki.input.onTab((p) => {
      if (p?.tab) setTab(p.tab as typeof tab)
    })
    // 刚打开就把光标放进去，用户按完快捷键可以直接打字
    const boot = setTimeout(() => focusTyping(), 120)
    return () => {
      clearTimeout(boot)
      offSettings()
      offErr()
      offClip()
      offShot()
      offFocus()
      offTab()
    }
  }, [flash, focusTyping])

  /**
   * 直接开打字：窗口拿到焦点后，如果光标不在任何输入控件上，
   * 第一个字符就应该落进输入框，而不是被丢掉。
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key.length !== 1) return
      const el = document.activeElement as HTMLElement | null
      const tag = el?.tagName?.toLowerCase()
      if (tag === 'input' || tag === 'textarea' || el?.isContentEditable) return
      if (noteMode) {
        noteRef.current?.focus()
        return
      }
      if (tab) return
      const ta = taRef.current
      if (!ta) return
      ta.focus()
      ta.setSelectionRange(ta.value.length, ta.value.length)
      setText((t) => t + e.key)
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [noteMode, tab])

  // 抽屉 / 记事本切换时调整窗口高度；收起时回到紧凑高度，不留大片空白
  useEffect(() => {
    if (noteMode) {
      void window.yuki.input.ensureHeight(560)
      return
    }
    if (tab) {
      void window.yuki.input.ensureHeight(tab === 'clip' ? 430 : tab === 'shot' ? 520 : 560)
      return
    }
    // 没有抽屉了：只有窗口还明显是「抽屉尺寸」才收回去，
    // 免得把用户自己拖高的输入框压回默认高度
    if (window.innerHeight > 260) void window.yuki.input.shrink()
  }, [tab, noteMode])

  const patch = useCallback(async (p: Partial<AppSettings['input']>): Promise<void> => {
    const s = await window.yuki.store.getSettings()
    const next = { ...s.input, ...p }
    setCfg(next)
    await window.yuki.store.saveSettings({ input: next })
  }, [])

  /** 一键恢复成「单独输入框」的默认布局 */
  const resetLayout = useCallback(async (): Promise<void> => {
    setTab('')
    await patch({
      notepadEnabled: false,
      width: DEFAULT_INPUT.width,
      height: DEFAULT_INPUT.height,
      compactHeight: DEFAULT_INPUT.compactHeight
    })
    await window.yuki.input.resetLayout()
    flash('已恢复默认布局')
  }, [patch, flash])

  // ---------------------------------------------------------------- 截图历史
  const loadShots = useCallback(async (): Promise<void> => {
    const r = await window.yuki.shot.history()
    setShots(r.entries || [])
    const info = await window.yuki.input.shotInfo()
    setShotInfo(info)
  }, [])

  useEffect(() => {
    if (tab !== 'shot') return
    void loadShots()
  }, [tab, loadShots])

  const copyShot = async (s: { name: string }): Promise<void> => {
    const r = await window.yuki.shot.historyCopy(s.name)
    flash(r.ok ? '已复制到剪贴板' : '复制失败：' + (r.error || ''))
  }

  // ---------------------------------------------------------------- 剪贴板
  const loadClips = useCallback(async (): Promise<void> => {
    const r = clipQ.trim() || clipKind ? await window.yuki.clip.search(clipQ, clipKind) : await window.yuki.clip.list()
    const list = (r.entries || []) as ClipEntry[]
    setClips(list)
    for (const e of list) {
      if (e.kind !== 'image' || thumbs[e.id]) continue
      void window.yuki.clip.imageDataUrl(e.id).then((x) => {
        if (x.ok) setThumbs((t) => ({ ...t, [e.id]: x.dataUrl }))
      })
    }
  }, [clipQ, clipKind, thumbs])

  useEffect(() => {
    if (tab !== 'clip') return
    void loadClips()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, clipQ, clipKind])

  const insertClip = async (e: ClipEntry): Promise<void> => {
    if (e.kind === 'image') {
      const r = await window.yuki.clip.imageDataUrl(e.id)
      if (r.ok) setShot({ url: e.imageFile, dataUrl: r.dataUrl, width: 0, height: 0 })
      return
    }
    if (noteMode) {
      if ((cfg.notepadFormat || 'text') === 'html') {
        setNoteHtml((h) => h + (e.html || e.text))
        markDirty()
      } else {
        setNoteText((t) => (t ? t + (t.endsWith('\n') ? '' : '\n') + e.text : e.text))
        markDirty()
      }
      return
    }
    setText((t) => (t ? t + (t.endsWith('\n') ? '' : '\n') + e.text : e.text))
    taRef.current?.focus()
  }

  // ---------------------------------------------------------------- 记事本
  const saveNote = useCallback(
    async (v?: string, html?: string): Promise<void> => {
      const fmt = cfg.notepadFormat || 'text'
      const body = fmt === 'html' ? html ?? noteHtml : v ?? noteText
      const r = await window.yuki.input.noteWrite(body)
      setNoteDirty(false)
      if (!r.ok) flash('记事本保存失败：' + (r.error || ''))
    },
    [noteText, noteHtml, cfg.notepadFormat, flash]
  )

  const markDirty = (): void => {
    setNoteDirty(true)
    if (!cfg.notepadAutoSave) return
    if (noteTimer.current) clearTimeout(noteTimer.current)
    noteTimer.current = window.setTimeout(() => void saveNote(), 800)
  }

  const applyToNote = (v: string): void => {
    if ((cfg.notepadFormat || 'text') === 'html') {
      setNoteHtml(v)
      if (htmlRef.current && htmlRef.current.innerHTML !== v) htmlRef.current.innerHTML = v
    } else {
      setNoteText(v)
    }
    markDirty()
    if (cfg.notepadAutoSave) void saveNote(v, v)
  }

  // ---------------------------------------------------------------- AI 改写
  const askAI = useCallback(
    async (instruction: string): Promise<void> => {
      const ins = instruction.trim()
      if (!ins || aiBusy) return
      const st = await window.yuki.store.getSettings()
      if (!st.llm?.baseUrl || !st.llm?.model) {
        flash('请先在主窗口设置 AI 接口')
        return
      }
      const fmt = cfg.notepadFormat || 'text'
      const current = fmt === 'html' ? noteHtml || noteText : noteText
      if (!current.trim()) {
        flash('记事本还是空的')
        return
      }
      setAiLog((l) => [...l, { id: uid('u'), role: 'user', text: ins }])
      setAiInput('')
      setAiBusy(true)
      const requestId = uid('noteai')
      let buf = ''
      let done = false
      const finish = (): void => {
        if (done) return
        done = true
        off()
        aiAbort.current = null
        setAiBusy(false)
        const out = buf.trim()
        if (!out) {
          setAiLog((l) => [...l, { id: uid('a'), role: 'ai', text: '（没有返回内容）' }])
          return
        }
        // 去掉模型可能带的代码块围栏
        const clean = out.replace(/^```[a-z]*\n?/i, '').replace(/```\s*$/, '').trim()
        applyToNote(clean)
        setAiLog((l) => [...l, { id: uid('a'), role: 'ai', text: '已按你的要求改写，全文已替换。' }])
      }
      const off = window.yuki.llm.onEvent((ev) => {
        if (ev.requestId !== requestId) return
        if (ev.type === 'delta' && ev.delta) buf += ev.delta
        else if (ev.type === 'done' || ev.type === 'error' || ev.type === 'aborted') {
          if (ev.type === 'error' && ev.message) {
            setAiLog((l) => [...l, { id: uid('a'), role: 'ai', text: '出错了：' + ev.message }])
            done = true
            off()
            aiAbort.current = null
            setAiBusy(false)
            return
          }
          finish()
        }
      })
      aiAbort.current = () => window.yuki.llm.abort(requestId)
      const system =
        '你是文本编辑助手。用户会给你一段文本和一条修改要求。' +
        '你只输出修改后的完整文本本身，不要解释、不要寒暄、不要用代码块包裹。' +
        (fmt === 'html' ? '输出必须是 HTML 片段。' : fmt === 'markdown' ? '输出使用 Markdown。' : '输出纯文本。')
      void window.yuki.llm.chat({
        requestId,
        config: { ...st.llm, stream: true },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: '【当前文本】\n' + current + '\n\n【修改要求】\n' + ins }
        ]
      })
    },
    [aiBusy, cfg.notepadFormat, noteHtml, noteText, flash]
  )

  // ---------------------------------------------------------------- 发送
  const doSend = useCallback(async (): Promise<void> => {
    const t = text.trim()
    if (!t) return
    const r = await window.yuki.input.send(t)
    if (r.ok) {
      setText('')
      flash('已发送')
    } else flash('发送失败，主窗口可能还在启动')
  }, [text, flash])

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key !== 'Enter') return
    const wantSend = cfg.sendOnEnter ? !e.shiftKey && !e.ctrlKey : e.ctrlKey || e.metaKey
    if (wantSend) {
      e.preventDefault()
      void doSend()
    }
  }

  const styleVars = useMemo(
    () => ({
      opacity: cfg.opacity ?? 1,
      fontSize: (13.5 * (cfg.fontScale || 1)).toFixed(2) + 'px',
      fontFamily: cfg.fontFamily || undefined
    }),
    [cfg.opacity, cfg.fontScale, cfg.fontFamily]
  )

  /** 尝试用 Local Font Access API 列出本机字体（拿不到就用内置清单） */
  const detectFonts = async (): Promise<void> => {
    try {
      const q = (window as any).queryLocalFonts
      if (typeof q !== 'function') {
        flash('当前环境不支持枚举本机字体，已使用内置清单')
        return
      }
      const list = (await q()) as { family: string }[]
      const set = new Map<string, string>()
      for (const f of list) if (f?.family) set.set(f.family, f.family)
      const merged = [...FONTS, ...[...set.keys()].sort().map((f) => ({ value: f, label: f }))]
      const uniq = new Map(merged.map((f) => [f.value, f]))
      setFonts([...uniq.values()])
      flash('已读取 ' + set.size + ' 个本机字体')
    } catch (e: any) {
      flash('读取字体失败：' + String(e?.message || e))
    }
  }

  if (!ready) return <div className="fl-root" />

  return (
    <div
      className={'fl-root style-' + cfg.style + (noteMode ? ' note-mode' : '') + (tab ? ' has-drawer' : '')}
      style={styleVars}
    >
      <div className="fl-head">
        <span className="fl-grip">
          <Icon name="drag" size={13} />
        </span>
        <span className="fl-title">
          {noteMode
            ? '记事本'
            : tab === 'clip'
              ? '剪贴板'
              : tab === 'shot'
                ? '截图历史'
                : tab === 'cfg'
                  ? '设置'
                  : '输入'}
        </span>
        <span className="fl-spacer" />
        <button
          className={'fl-btn' + (noteMode ? ' on' : '')}
          title={noteMode ? '回到输入框' : '打开记事本（输入框会变成侧边栏）'}
          onClick={() => void patch({ notepadEnabled: !noteMode })}
        >
          <Icon name="book" size={14} />
        </button>
        <button className={'fl-btn' + (tab === 'clip' ? ' on' : '')} title="剪贴板历史" onClick={() => setTab(tab === 'clip' ? '' : 'clip')}>
          <Icon name="copy" size={14} />
        </button>
        <button
          className={'fl-btn' + (tab === 'shot' ? ' on' : '')}
          title={'截图历史' + (cfg.shotHistoryEnabled && cfg.shotHistoryShortcut ? '（' + cfg.shotHistoryShortcut + '）' : '')}
          onClick={() => setTab(tab === 'shot' ? '' : 'shot')}
        >
          <Icon name="image" size={14} />
        </button>
        <button
          className="fl-btn"
          title="屏幕截图（框选后自动复制）"
          onClick={async () => {
            const r = await window.yuki.shot.begin()
            if (!r.ok) flash(r.error || '截图失败')
          }}
        >
          <Icon name="camera" size={14} />
        </button>
        <button className={'fl-btn' + (tab === 'cfg' ? ' on' : '')} title="输入框设置" onClick={() => setTab(tab === 'cfg' ? '' : 'cfg')}>
          <Icon name="settings" size={14} />
        </button>
        <button className="fl-btn" title="恢复默认布局（回到单独的输入框）" onClick={() => void resetLayout()}>
          <Icon name="reset" size={14} />
        </button>
        <button className="fl-btn danger" title="关闭悬浮输入框" onClick={() => void window.yuki.input.close()}>
          <Icon name="close" size={14} />
        </button>
      </div>

      {tab === 'shot' ? (
        <div className="fl-drawer">
          <div className="fl-row">
            <span className="fl-dim" style={{ flex: 1 }}>
              最近 {shots.length} 张 · 存在 {shotInfo?.dir || '数据目录/shots'}
            </span>
            <button
              className="fl-btn"
              title="在文件夹里打开"
              onClick={async () => {
                const r = await window.yuki.input.openDir('shot')
                if (r.message) flash(r.message)
              }}
            >
              <Icon name="folder" size={13} />
            </button>
            <button
              className="fl-btn danger"
              title="清空截图历史"
              onClick={async () => {
                const r = await window.yuki.shot.historyClear()
                flash('已清空 ' + r.removed + ' 张')
                void loadShots()
              }}
            >
              <Icon name="trash" size={13} />
            </button>
          </div>
          <div className="fl-list">
            {shots.length === 0 ? (
              <div className="fl-empty">还没有截图。按上面的相机按钮框选屏幕，或直接截图后回来这里。</div>
            ) : null}
            {shots.map((s) => (
              <div className="fl-clip" key={s.name}>
                <img className="fl-thumb" src={s.url} alt="" onClick={() => void window.yuki.shot.historySticker(s.name)} title="点击贴到桌面" />
                <div className="fl-clip-main" onClick={() => void copyShot(s)} title="点击复制到剪贴板">
                  <div className="fl-clip-text">{s.name}</div>
                  <div className="fl-clip-sub">
                    {fmtDay(s.mtime)} {fmtClock(s.mtime)} · {s.size > 1024 * 1024 ? (s.size / 1024 / 1024).toFixed(1) + ' MB' : Math.round(s.size / 1024) + ' KB'}
                  </div>
                </div>
                <div className="fl-clip-act">
                  <button className="fl-btn sm" title="复制到剪贴板" onClick={() => void copyShot(s)}>
                    <Icon name="copy" size={12} />
                  </button>
                  <button className="fl-btn sm" title="贴到桌面" onClick={() => void window.yuki.shot.historySticker(s.name)}>
                    <Icon name="pin" size={12} />
                  </button>
                  <button
                    className="fl-btn sm danger"
                    title="删除这一张"
                    onClick={async () => {
                      await window.yuki.shot.historyDelete(s.name)
                      void loadShots()
                    }}
                  >
                    <Icon name="trash" size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {tab === 'clip' ? (
        <div className="fl-drawer">
          <div className="fl-row">
            <input type="text" value={clipQ} placeholder="搜索复制过的内容…" onChange={(e) => setClipQ(e.target.value)} />
            <button
              className="fl-btn"
              title="清空（保留置顶）"
              onClick={async () => {
                const r = await window.yuki.clip.clear()
                flash('已清空 ' + r.removed + ' 条')
                void loadClips()
              }}
            >
              <Icon name="trash" size={13} />
            </button>
          </div>
          <div className="fl-chips">
            {CLIP_KINDS.map((k) => (
              <button key={k.value} className={'chip' + (clipKind === k.value ? ' on' : '')} onClick={() => setClipKind(k.value)}>
                {k.label}
              </button>
            ))}
            <span className="fl-dim">
              {clips.length} 条 · {clipInfo.sizeMB} MB
            </span>
          </div>
          <div className="fl-list">
            {clips.length === 0 ? <div className="fl-empty">还没有记录。复制点什么就会自动出现在这里。</div> : null}
            {clips.map((e) => (
              <div className="fl-clip" key={e.id}>
                <span className={'fl-kind k-' + e.kind}>
                  <Icon name={KIND_ICON[e.kind] || 'copy'} size={12} />
                </span>
                <div className="fl-clip-main" onClick={() => void insertClip(e)} title="点击插入">
                  {e.kind === 'image' && thumbs[e.id] ? (
                    <img className="fl-thumb" src={thumbs[e.id]} alt="" />
                  ) : (
                    <div className="fl-clip-text">{e.preview || e.text.slice(0, 120)}</div>
                  )}
                  <div className="fl-clip-sub">
                    {fmtDay(e.at)} {fmtClock(e.at)} · {e.kind}
                    {e.bytes ? ' · ' + (e.bytes > 1024 ? Math.round(e.bytes / 1024) + ' KB' : e.bytes + ' B') : ''}
                  </div>
                </div>
                <div className="fl-clip-act">
                  <button
                    className={'fl-btn sm' + (e.pinned ? ' on' : '')}
                    title="置顶"
                    onClick={() => void window.yuki.clip.pin(e.id, !e.pinned).then(() => loadClips())}
                  >
                    <Icon name="pin" size={12} />
                  </button>
                  <button className="fl-btn sm" title="复制回剪贴板（保持原格式）" onClick={() => void window.yuki.clip.copy(e.id).then(() => flash('已复制'))}>
                    <Icon name="copy" size={12} />
                  </button>
                  <button className="fl-btn sm danger" title="删除" onClick={() => void window.yuki.clip.remove(e.id).then(() => loadClips())}>
                    <Icon name="trash" size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {tab === 'cfg' ? (
        <div className="fl-drawer">
          <Field label="快捷键" tip="全局生效，改完立刻重新注册">
            <div className="fl-row">
              <input type="text" value={cfg.shortcut} onChange={(e) => setCfg({ ...cfg, shortcut: e.target.value })} onBlur={() => void patch({ shortcut: cfg.shortcut })} />
              <button className="fl-btn" title="应用" onClick={() => void patch({ shortcut: cfg.shortcut })}>
                <Icon name="check" size={13} />
              </button>
            </div>
          </Field>
          <Field label="透明度">
            <Range value={cfg.opacity} min={0.3} max={1} onChange={(v) => void patch({ opacity: v })} />
          </Field>
          <Field label="字号">
            <Range value={cfg.fontScale} min={0.8} max={1.6} onChange={(v) => void patch({ fontScale: v })} format={(v) => Math.round(v * 100) + '%'} />
          </Field>
          <Field label="字体">
            <div className="fl-row">
              <select value={cfg.fontFamily} onChange={(e) => void patch({ fontFamily: e.target.value })}>
                {fonts.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
              <button className="fl-btn" title="读取本机字体" onClick={() => void detectFonts()}>
                <Icon name="refresh" size={13} />
              </button>
            </div>
          </Field>
          <Field label="外观">
            <Seg<FloatingStyle>
              value={cfg.style}
              onChange={(v) => void patch({ style: v })}
              options={[
                { value: 'paper', label: '纸' },
                { value: 'glass', label: '玻璃' },
                { value: 'ink', label: '墨' },
                { value: 'sakura', label: '樱' }
              ]}
            />
          </Field>
          <SwitchRow title="永远固定在最上层" desc="不会被其它窗口遮挡" on={cfg.alwaysOnTop} onChange={(v) => void patch({ alwaysOnTop: v })} />
          <SwitchRow title="回车直接发送" desc="关闭后用 Ctrl+Enter 发送" on={cfg.sendOnEnter} onChange={(v) => void patch({ sendOnEnter: v })} />
          <SwitchRow title="记录剪贴板历史" on={cfg.clipboardEnabled} onChange={(v) => void patch({ clipboardEnabled: v })} />
          <Field label="剪贴板最多保留" tip={'当前 ' + clipInfo.count + ' 条 / ' + clipInfo.sizeMB + ' MB'}>
            <Range value={clipInfo.limit || cfg.clipboardLimit} min={50} max={2000} step={50} onChange={(v) => void window.yuki.clip.setLimit(Math.round(v))} format={(v) => Math.round(v) + ' 条'} />
          </Field>
          <Field label="剪贴板存储目录" tip={clipInfo.dir}>
            <div className="fl-row">
              <input type="text" value={cfg.clipboardDir} placeholder="默认在数据目录里" onChange={(e) => setCfg({ ...cfg, clipboardDir: e.target.value })} onBlur={() => void patch({ clipboardDir: cfg.clipboardDir })} />
              <button className="fl-btn" title="打开" onClick={() => void window.yuki.input.openDir('clip')}>
                <Icon name="folder" size={13} />
              </button>
            </div>
          </Field>
          <Field label="截图保存目录" tip="留空 = 数据目录下的 shots/">
            <input type="text" value={cfg.screenshotDir} placeholder="留空 = 数据目录 /shots" onChange={(e) => setCfg({ ...cfg, screenshotDir: e.target.value })} onBlur={() => void patch({ screenshotDir: cfg.screenshotDir })} />
          </Field>
          <Field label="记事本文件路径" tip="留空 = 数据目录下的 notes/note.txt">
            <div className="fl-row">
              <input type="text" value={cfg.notepadPath} placeholder="留空 = 数据目录 /notes/note.txt" onChange={(e) => setCfg({ ...cfg, notepadPath: e.target.value })} onBlur={() => void patch({ notepadPath: cfg.notepadPath })} />
              <button className="fl-btn" title="打开所在文件夹" onClick={() => void window.yuki.input.revealNote()}>
                <Icon name="folder" size={13} />
              </button>
            </div>
          </Field>
          <SwitchRow title="记事本自动保存" on={cfg.notepadAutoSave} onChange={(v) => void patch({ notepadAutoSave: v })} />
        </div>
      ) : null}

      {shot ? (
        <div className="fl-shotbar">
          <img src={shot.dataUrl} alt="" />
          <div className="fl-row">
            <button className="fl-btn" title="贴到桌面" onClick={() => void window.yuki.shot.sticker(shot.dataUrl, shot.width || 300, shot.height || 200)}>
              <Icon name="pin" size={13} />
            </button>
            <button className="fl-btn" title="复制到剪贴板" onClick={() => void window.yuki.shot.copySticker(shot.dataUrl).then(() => flash('已复制'))}>
              <Icon name="copy" size={13} />
            </button>
            <button className="fl-btn" title="收进剪贴板历史" onClick={() => void window.yuki.clip.add({ imageDataUrl: shot.dataUrl }).then(() => flash('已存入剪贴板历史'))}>
              <Icon name="download" size={13} />
            </button>
            <button className="fl-btn" title="丢掉" onClick={() => setShot(null)}>
              <Icon name="close" size={13} />
            </button>
          </div>
        </div>
      ) : null}

      {noteMode ? (
        <div className="fl-note-wrap">
          <div className="fl-note-main">
            <div className="fl-chips">
              <Seg<NoteFormat>
                value={cfg.notepadFormat || 'text'}
                onChange={(v) => void patch({ notepadFormat: v })}
                options={[
                  { value: 'text', label: '纯文本' },
                  { value: 'markdown', label: 'Markdown' },
                  { value: 'html', label: 'HTML' }
                ]}
              />
              <span className={'fl-dim' + (noteDirty ? ' warn' : '')}>{noteDirty ? '未保存' : '已保存'}</span>
              <span style={{ flex: 1 }} />
              <button className="fl-btn" title="立即保存" onClick={() => void saveNote()}>
                <Icon name="download" size={13} />
              </button>
              <button className="fl-btn" title="清空记事本" onClick={() => applyToNote('')}>
                <Icon name="trash" size={13} />
              </button>
            </div>
            {(cfg.notepadFormat || 'text') === 'html' ? (
              <div
                ref={htmlRef}
                className="fl-note-html"
                contentEditable
                suppressContentEditableWarning
                onInput={(e) => {
                  setNoteHtml((e.target as HTMLDivElement).innerHTML)
                  markDirty()
                }}
                onBlur={() => void saveNote(undefined, htmlRef.current?.innerHTML || '')}
              />
            ) : (
              <textarea
                ref={noteRef}
                className="fl-note"
                value={noteText}
                placeholder="随手记点什么，也可以把任意内容粘贴进来…"
                onChange={(e) => {
                  setNoteText(e.target.value)
                  markDirty()
                }}
              />
            )}
          </div>

          <aside className="fl-ai">
            <div className="fl-ai-head">
              <Icon name="sparkles" size={12} />
              AI 改写
              <span className="fl-spacer" />
              {aiBusy ? (
                <button className="fl-btn sm danger" title="停止" onClick={() => aiAbort.current?.()}>
                  <Icon name="stop" size={11} />
                </button>
              ) : null}
            </div>
            <div className="fl-ai-log">
              {aiLog.length === 0 ? (
                <div className="fl-ai-empty">
                  <div className="fl-empty">描述你想怎么改，或点下面的快捷指令。AI 会直接替换记事本内容。</div>
                  <div className="fl-ai-quick in-empty">
                    {AI_QUICK.map((q) => (
                      <button key={q.label} className="chip" disabled={aiBusy} onClick={() => void askAI(q.prompt)}>
                        {q.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              {aiLog.map((m) => (
                <div key={m.id} className={'fl-ai-msg ' + m.role}>
                  {m.text}
                </div>
              ))}
            </div>
            {aiLog.length ? (
              <div className="fl-ai-quick">
                {AI_QUICK.map((q) => (
                  <button key={q.label} className="chip" disabled={aiBusy} onClick={() => void askAI(q.prompt)}>
                    {q.label}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="fl-ai-input">
              <textarea
                value={aiInput}
                placeholder="例如：把第二段改得更口语一点"
                onChange={(e) => setAiInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault()
                    void askAI(aiInput)
                  }
                }}
              />
              <button className="fl-send" disabled={aiBusy || !aiInput.trim()} onClick={() => void askAI(aiInput)} title="Ctrl+Enter">
                <Icon name="send" size={14} />
              </button>
            </div>
          </aside>
        </div>
      ) : (
        <div className="fl-input">
          <textarea
            ref={taRef}
            value={text}
            placeholder={'对 ' + (charName || '她') + ' 说点什么…  (' + cfg.shortcut + ' 唤起)'}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
          />
          <button className="fl-send" onClick={() => void doSend()} disabled={!text.trim()} title="发送到对话">
            <Icon name="send" size={15} />
          </button>
        </div>
      )}

      {toast ? <div className="fl-toast">{toast}</div> : null}
    </div>
  )
}
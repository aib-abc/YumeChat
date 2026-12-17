import React, { useEffect, useMemo, useRef, useState } from 'react'
import Icon from './Icon'
import LessonView from './LessonView'
import { useTeach } from '../store/teach'
import { useApp } from '../store/app'
import { audioBus } from '../lib/audioBus'
import { HTML_THEMES, TEACH_SKILLS, findSkill, isBuiltinTeachSkill, skillFits } from '../../../shared/skills'
import { SkillManagerModal, useSkills } from './SkillManager'

/** 把项目里的绝对路径转成 yuki://teach/ 下的相对地址 */
function toTeachUrl(abs: string): string {
  const m = abs.replace(/\\/g, '/').match(/\/teaching\/(.+)$/)
  return m ? 'yuki://teach/' + m[1] : ''
}

/**
 * 运行时按需下载的横幅。
 *
 * 安装包不再带 Python+Manim / LaTeX，首次用到时联网下载：
 * 这里显示「正在下载 …　42%」并允许取消；没配下载源时顺手给一个填地址的入口。
 */
function RuntimeBanner(): JSX.Element | null {
  const [prog, setProg] = useState<{
    part: string
    label: string
    phase: string
    percent: number
    message: string
  } | null>(null)
  const [mirror, setMirror] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const off = window.yuki.runtime.onProgress((p) => setProg(p))
    void window.yuki.runtime.status().then((s) => setMirror(s.mirror || ''))
    return off
  }, [])

  if (!prog) return null
  const running = prog.phase === 'downloading' || prog.phase === 'extracting' || prog.phase === 'checking'
  if (prog.phase === 'done') {
    return (
      <div className="runtime-banner ok">
        <Icon name="check" size={13} />
        <span>{prog.message}</span>
        <span className="spacer" />
        <button className="icon-btn" title="收起" onClick={() => setProg(null)}>
          <Icon name="close" size={13} />
        </button>
      </div>
    )
  }
  const needMirror = prog.phase === 'error' && /下载源|mirror/i.test(prog.message)
  return (
    <div className={'runtime-banner' + (running ? '' : ' warn')}>
      <Icon name={running ? 'download' : 'warn'} size={13} />
      <span className="rb-msg">{prog.message}</span>
      {running ? <span className="rb-bar"><i style={{ width: Math.max(3, prog.percent) + '%' }} /></span> : null}
      <span className="spacer" />
      {needMirror ? (
        <>
          <input
            type="text"
            value={mirror}
            placeholder="运行时镜像地址，例如 http://127.0.0.1:8099"
            onChange={(e) => setMirror(e.target.value)}
            style={{ width: 260 }}
          />
          <button
            className="chip on"
            disabled={busy || !mirror.trim()}
            onClick={async () => {
              setBusy(true)
              try {
                await window.yuki.runtime.setMirror(mirror.trim())
                await window.yuki.runtime.ensure('python')
                await window.yuki.runtime.ensure('latex')
              } finally {
                setBusy(false)
              }
            }}
          >
            保存并下载
          </button>
        </>
      ) : null}
      {running ? (
        <button className="chip" onClick={() => window.yuki.runtime.cancel(prog.part as 'python' | 'latex')}>
          取消
        </button>
      ) : null}
      <button className="icon-btn" title="收起" onClick={() => setProg(null)}>
        <Icon name="close" size={13} />
      </button>
    </div>
  )
}

/** 把旁白按句子切开，供字幕逐句显示（过长句再按 44 字折行） */
function splitSents(text: string | undefined): string[] {
  const n = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!n) return []
  return n
    .split(/(?<=[。！？!?；;])/)
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap((s) => (s.length > 44 ? s.match(/.{1,44}/g) || [s] : [s]))
}

function TeachingView(): JSX.Element {
  const [draft, setDraft] = useState<string | null>(() => useTeach.getState().busy ? '' : null)
  return draft === null ? <LessonView onCreate={setDraft}/> :
    <TeachingStudio draft={draft} onBack={() => setDraft(null)}/>
}

function TeachingStudio({ draft, onBack }: { draft: string; onBack: () => void }): JSX.Element {
  const {
    projects,
    current,
    env,
    busy,
    progress,
    percent,
    playing,
    currentSeg,
    refresh,
    select,
    create,
    remove,
    rename,
    generate,
    render,
    checkEnv,
    installManim,
    setPlaying,
    setSeg
  } = useTeach()

  const character = useApp((s) => s.activeCharacter)
  const toast = useApp((s) => s.toast)
  const [question, setQuestion] = useState(draft)
  const [brief, setBrief] = useState('')
  const [tab, setTab] = useState<'video' | 'log'>('video')
  const videoRef = useRef<HTMLVideoElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const settings = useApp((s) => s.settings)
  const patchSettings = useApp((s) => s.patchSettings)
  const manim = settings.manim
  const setManim = (p: Partial<typeof settings.manim>): void => {
    void patchSettings({ manim: { ...manim, ...p } })
  }
  const [edgeVoices, setEdgeVoices] = useState<{ name: string; shortName: string; locale: string }[]>([])
  useEffect(() => {
    void window.yuki.tts
      .edgeVoices()
      .then((r) => setEdgeVoices(r.voices || []))
      .catch(() => undefined)
  }, [])
  /** 旁白分段面板是否展开 */
  const [segOpen, setSegOpen] = useState(true)
  /** 「更多」面板是否展开 */
  const [moreOpen, setMoreOpen] = useState(false)
  /** 项目列表搜索词 */
  const [pq, setPq] = useState('')
  /** Skill 库弹窗 */
  const [skillOpen, setSkillOpen] = useState(false)
  const { skills } = useSkills()
  const teachSkills = useMemo(() => skills.filter((s) => skillFits(s, 'teach')), [skills])
  const curInstalled = isBuiltinTeachSkill(manim.skillId) ? null : skills.find((s) => s.id === manim.skillId) || null
  /** 批量生成面板 */
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchText, setBatchText] = useState('')
  const [batchDir, setBatchDir] = useState('')
  const [batchRunning, setBatchRunning] = useState(false)
  const [batchLog, setBatchLog] = useState<string[]>([])
  const batchRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const off = window.yuki.teach.onBatch((e) => {
      setBatchLog((s) => [...s.slice(-200), '[' + (e.index + 1) + '/' + e.total + '] ' + e.message])
      if (e.phase === 'finish' || e.phase === 'stopped') {
        setBatchRunning(false)
        void refresh()
      }
    })
    return off
  }, [refresh])

  useEffect(() => {
    if (batchRef.current) batchRef.current.scrollTop = batchRef.current.scrollHeight
  }, [batchLog])

  const runBatch = async (): Promise<void> => {
    const items = batchText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!items.length) {
      toast('每行写一个题目', 'err')
      return
    }
    setBatchLog(['开始批量生成 ' + items.length + ' 条...'])
    setBatchRunning(true)
    try {
      await window.yuki.teach.batch(items, brief.trim(), batchDir)
    } catch (e: any) {
      setBatchLog((s) => [...s, '批量出错：' + String(e?.message || e)])
    } finally {
      setBatchRunning(false)
      void refresh()
    }
  }

  /** 内置示范（demo- 前缀）与自建讲解分开显示 */
  const myProjects = useMemo(
    () => projects.filter((p) => !p.id.startsWith('demo-') && (!pq || (p.title || '').includes(pq) || p.question.includes(pq))),
    [projects, pq]
  )
  const demoProjects = useMemo(
    () => projects.filter((p) => p.id.startsWith('demo-') && (!pq || (p.title || '').includes(pq))),
    [projects, pq]
  )

  /** 选项条上「语音」下拉的当前值 */
  const voicePick =
    manim.voicePick ||
    (manim.narrationEngine === 'inherit'
      ? 'inherit'
      : manim.narrationEngine === 'gpt-sovits'
        ? 'gpt:' + (manim.narrationVoicePreset || '')
        : 'edge-zh:' + (manim.narrationEdgeVoice || 'zh-CN-XiaoyiNeural'))

  const applyVoicePick = (v: string): void => {
    if (v === 'inherit') return setManim({ voicePick: v, narrationEngine: 'inherit' })
    if (v.startsWith('gpt:')) {
      return setManim({ voicePick: v, narrationEngine: 'gpt-sovits', narrationVoicePreset: v.slice(4) })
    }
    if (v.startsWith('edge-ja:')) {
      return setManim({ voicePick: v, narrationEngine: 'edge', narrationEdgeVoiceJa: v.slice(8) })
    }
    if (v.startsWith('edge-zh:')) {
      return setManim({ voicePick: v, narrationEngine: 'edge', narrationEdgeVoice: v.slice(8) })
    }
  }

  const pushProgress = useTeach((s) => s.pushProgress)
  const pushLog = useTeach((s) => s.pushLog)

  useEffect(() => {
    void refresh()
    void checkEnv()
  }, [refresh, checkEnv])

  useEffect(() => {
    const offP = window.yuki.teach.onProgress(pushProgress)
    const offL = window.yuki.teach.onLog((p) => pushLog(p.line))
    return () => {
      offP()
      offL()
    }
  }, [pushProgress, pushLog])

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }, [progress.length])

  const videoUrl = useMemo(() => (current?.videoFile ? toTeachUrl(current.videoFile) : ''), [current?.videoFile])

  /** 播放时按 Manim 分段时长切段，用 timeupdate 跟踪当前段，顺便驱动角色口型 */
  const segTimes = useMemo(() => {
    if (!current?.segments?.length) return [] as { start: number; end: number }[]
    // 优先用渲染后拿到的**真实分段边界**；老项目没有时退回「实测语音时长」累积
    const hasVideo = current.segments.every(
      (s) => typeof s.videoStart === 'number' && typeof s.videoDur === 'number' && (s.videoDur as number) > 0
    )
    if (hasVideo) {
      return current.segments.map((s) => ({
        start: s.videoStart as number,
        end: (s.videoStart as number) + (s.videoDur as number)
      }))
    }
    let t = 0
    return current.segments.map((s) => {
      const start = t
      t += Math.max(0.2, s.measured || s.seconds || 5)
      return { start, end: t }
    })
  }, [current?.segments])

  /**
   * 字幕单元：优先用配音时逐句实测出来的真实时间轴（units），
   * 老项目没有 units 时退回「按字数占比估算」。
   * 一句一条横排短句，不会堆成一整段。
   */
  const allUnits = useMemo(() => {
    const segs = current?.segments || []
    return segs.map((seg) => {
      if (seg.units && seg.units.length) {
        return seg.units.map((u) => ({ text: u.text, start: u.start, dur: u.dur }))
      }
      const sents = splitSents(seg.narration)
      const total = Math.max(1, seg.measured || seg.seconds || 5)
      const lens = sents.map((s) => s.length)
      const sum = lens.reduce((x, y) => x + y, 0) || 1
      let acc = 0
      return sents.map((s, i) => {
        const start = acc
        const dur = (lens[i] / sum) * total
        acc += dur
        return { text: s, start, dur }
      })
    })
  }, [current?.id, current?.segments])

  const subSents = useMemo(() => (allUnits[currentSeg] || []).map((u) => u.text), [allUnits, currentSeg])
  const [subIdx, setSubIdx] = useState(0)
  const subIdxRef = useRef(0)

  /** 当前该显示第几句：按这一句在语音里的真实时间区间判断 */
  const subIndexAt = (t: number, idx: number): number => {
    const us = allUnits[idx]
    const sg = segTimes[idx]
    if (!us || !us.length || !sg) return 0
    const local = t - sg.start
    let out = 0
    for (let i = 0; i < us.length; i++) {
      if (local + 1e-3 >= us[i].start) out = i
    }
    return Math.min(out, us.length - 1)
  }

  const setSubIndex = (i: number): void => {
    if (i !== subIdxRef.current) {
      subIdxRef.current = i
      setSubIdx(i)
    }
  }

  const onTime = (): void => {
    const v = videoRef.current
    if (!v || !segTimes.length) return
    const t = v.currentTime
    let idx = segTimes.findIndex((s) => t >= s.start && t < s.end)
    if (idx < 0) idx = t >= segTimes[segTimes.length - 1].end ? segTimes.length - 1 : 0
    if (idx !== currentSeg) setSeg(idx)
    setSubIndex(subIndexAt(t, idx))
  }

  /**
   * 教学播放的声画同步策略：
   *  - 视频里的整轨旁白**直接静音**（否则会和分段音频重叠成两个声音）；
   *  - 声音走每段独立的旁白音频，按 section 的真实边界切段，拖动后按段内偏移续播；
   *  - 音频经 audioBus → analyser，实时驱动 Live2D 嘴型。
   */
  /** 已经为哪一段起了声音；-1 表示当前没有声音 */
  const audioIdxRef = useRef(-1)
  /** 是否正在拖动进度条 */
  const seekingRef = useRef(false)

  const stopNarration = (): void => {
    audioIdxRef.current = -1
    audioBus.stop()
  }

  /** 当前时间落在第几段 */
  const segIndexAt = (t: number): number => {
    if (!segTimes.length) return 0
    let idx = segTimes.findIndex((sg) => t >= sg.start && t < sg.end)
    if (idx < 0) idx = t >= segTimes[segTimes.length - 1].end ? segTimes.length - 1 : 0
    return idx
  }

  const playSegmentAudio = (i: number, fromVideoTime: number): void => {
    const seg = current?.segments?.[i]
    if (!seg?.voiceUrl || !segTimes[i]) {
      stopNarration()
      return
    }
    // 从段内偏移开始播：拖动进度条后声音也能对上画面
    const offset = Math.max(0, fromVideoTime - segTimes[i].start)
    audioIdxRef.current = i
    audioBus.setPetBridge(true)
    void audioBus.play('teach-' + current!.id, [
      {
        url: seg.voiceUrl,
        duration: seg.measured || seg.seconds,
        text: seg.narration,
        startAt: offset
      }
    ])
  }

  /** 按当前画面时间重新对齐旁白（恢复播放 / 拖动结束后调用） */
  const syncAudio = (): void => {
    const v = videoRef.current
    if (!v || v.paused) return
    playSegmentAudio(segIndexAt(v.currentTime), v.currentTime)
  }

  useEffect(() => {
    const v = videoRef.current
    if (!v || !current?.segments?.length) return
    let raf = 0
    let last = -1
    const tick = (): void => {
      raf = window.setTimeout(tick, 80)
      const el = videoRef.current
      if (!el || el.paused) return
      const t = el.currentTime
      const idx = segIndexAt(t)
      if (idx !== last) {
        last = idx
        setSeg(idx)
      }
      setSubIndex(subIndexAt(t, idx))
      // 画面静音，实际声音走分段旁白：既能精确对齐字幕，也能驱动 Live2D 嘴型。
      // 是否动嘴由 lipSyncEnabled 控制，但声音本身始终要出。
      if (!seekingRef.current && idx !== audioIdxRef.current) playSegmentAudio(idx, t)
    }
    raf = window.setTimeout(tick, 80)
    return () => {
      window.clearTimeout(raf)
      // 视频被卸载（切到日志页 / 换项目）时别让旁白继续响
      stopNarration()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, current?.segments?.length, segTimes.length, tab, videoUrl])

  // 播放 / 暂停 / 拖动全部走 <video> 的 React 事件：
  // 不再用 addEventListener，避免切到「执行日志」再切回来时元素被重建、监听丢失。
  const doCreate = async (): Promise<void> => {
    const q = question.trim()
    if (!q) {
      toast('先写下要讲的题目', 'err')
      return
    }
    await create(q, brief.trim())
    setQuestion('')
  }

  const statusText: Record<string, string> = {
    draft: '草稿',
    planning: '规划中',
    scripting: '写脚本',
    voicing: '配音',
    rendering: '渲染中',
    ready: '已完成',
    error: '出错'
  }

  return (
    <section className={'teach-wrap' + (manim.compactUi ? ' compact' : '')}>
      {/* 左侧：题目列表 */}
      <aside className="teach-rail surface">
        <div className="panel-head">
          <Icon name="book" size={14} />
          <span>讲解项目</span>
          <span className="spacer" />
          <button className="icon-btn sm" title="刷新" onClick={() => void refresh()}>
            <Icon name="refresh" size={13} />
          </button>
        </div>
        <div style={{ padding: '0 10px 8px' }}>
          <input
            type="text"
            value={pq}
            placeholder="搜索讲解…"
            onChange={(e) => setPq(e.target.value)}
            style={{ height: 30, fontSize: 12 }}
          />
        </div>
        <div className="side-scroll">
          {projects.length === 0 ? (
            <div className="empty-hint">
              <span className="big">还没有讲解</span>
              在右边写下题目，让她给你做一段动画讲解
            </div>
          ) : null}
          {demoProjects.length ? <div className="section-title">内置示范</div> : null}
          {demoProjects.map((p) => (
            <div
              key={p.id}
              className={'card-item' + (current?.id === p.id ? ' active' : '')}
              onClick={() => void select(p.id)}
            >
              <Icon name={p.status === 'ready' ? 'play' : p.status === 'error' ? 'warn' : 'clock'} size={14} />
              <div className="ci-main">
                <div className="ci-title">{p.title || '未命名'}</div>
                <div className="ci-sub">
                  {p.id.startsWith('demo-') ? '默认讲解 · ' : ''}
                  {statusText[p.status] || p.status} · {p.segments?.length || 0} 段
                </div>
              </div>
              <div className="ci-act">
                <button
                  className="icon-btn sm"
                  title="重命名"
                  onClick={async (e) => {
                    e.stopPropagation()
                    const name = window.prompt('重命名讲解', p.title || '')
                    if (!name || !name.trim()) return
                    try {
                      await rename(p.id, name.trim())
                    } catch (err: any) {
                      toast(String(err?.message || err), 'err')
                    }
                  }}
                >
                  <Icon name="edit" size={13} />
                </button>
                <button
                  className="icon-btn sm danger"
                  title="删除"
                  onClick={async (e) => {
                    e.stopPropagation()
                    // 先释放正在播放的视频：Windows 上文件被 <video> 占用时删除会失败
                    const v = videoRef.current
                    if (v) {
                      try {
                        v.pause()
                        v.removeAttribute('src')
                        v.load()
                      } catch {
                        /* ignore */
                      }
                    }
                    audioBus.stop()
                    try {
                      await remove(p.id)
                      toast('已删除该讲解', 'ok')
                    } catch (err: any) {
                      toast(String(err?.message || err), 'err')
                    }
                  }}
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            </div>
          ))}
          {myProjects.length ? <div className="section-title">我的讲解</div> : null}
          {myProjects.map((p) => (
            <div
              key={p.id}
              className={'card-item' + (current?.id === p.id ? ' active' : '')}
              onClick={() => void select(p.id)}
            >
              <Icon name={p.status === 'ready' ? 'play' : p.status === 'error' ? 'warn' : 'clock'} size={14} />
              <div className="ci-main">
                <div className="ci-title">{p.title || '未命名'}</div>
                <div className="ci-sub">
                  {statusText[p.status] || p.status} · {p.segments?.length || 0} 段
                </div>
              </div>
              <div className="ci-act">
                <button
                  className="icon-btn sm"
                  title="重命名"
                  onClick={async (e) => {
                    e.stopPropagation()
                    const name = window.prompt('重命名讲解', p.title || '')
                    if (!name || !name.trim()) return
                    try {
                      await rename(p.id, name.trim())
                    } catch (err: any) {
                      toast(String(err?.message || err), 'err')
                    }
                  }}
                >
                  <Icon name="edit" size={13} />
                </button>
                <button
                  className="icon-btn sm danger"
                  title="删除"
                  onClick={async (e) => {
                    e.stopPropagation()
                    const v = videoRef.current
                    if (v) {
                      try {
                        v.pause()
                        v.removeAttribute('src')
                        v.load()
                      } catch {
                        /* ignore */
                      }
                    }
                    audioBus.stop()
                    try {
                      await remove(p.id)
                      toast('已删除该讲解', 'ok')
                    } catch (err: any) {
                      toast(String(err?.message || err), 'err')
                    }
                  }}
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      </aside>

      {/* 中间：讲解主区 */}
      <div className="teach-main surface">
        <div className="panel-head">
          <button className="btn sm ghost" onClick={onBack} disabled={busy || batchRunning}>
            <Icon name="chevronLeft" size={14} />返回课堂
          </button>
          <span className="hd-txt">
            教学模式
            <span className="jp">AI 動画レッスン</span>
          </span>
          <span className="spacer" />
          {manim.rendererMode === 'manim' ? (
            <span className={'stat-chip' + (env?.ok ? '' : ' warn')}>
              <i className={'dot ' + (env?.ok ? 'on' : 'off')} />
              {env?.ok ? 'Manim ' + env.version : '未装 Manim'}
            </span>
          ) : (
            <span className="stat-chip" title="网页动画：不需要 Manim / LaTeX，任意学科开箱即用">
              <i className="dot on" />
              {manim.rendererMode === 'hyperframes' ? 'HyperFrames 分镜' : '网页动画'}
            </span>
          )}
          <span
            className={'stat-chip' + (env?.aiSource ? '' : ' warn')}
            title={
              env?.aiSource
                ? '教学模式的 AI 凭据来自系统里已配置好的 DeepSeek Harness：\n' +
                  env.aiSource +
                  '\n（' +
                  (env.aiFiles || []).join('、') +
                  '）\n不会修改你的全局配置。'
                : '没有找到可用的 AI 凭据：教学模式需要 DeepSeek Harness 的配置。\n可以把系统里的 ~/.dsh（settings.yaml 与 .credentials.yaml）拷到软件数据目录的 dsh-home 下。'
            }
          >
            <i className={'dot ' + (env?.aiSource ? 'on' : 'off')} />
            {env?.aiSource ? 'AI 已就绪' : 'AI 未配置'}
          </span>
          {manim.compactUi ? (
            <select
              value={current?.id || ''}
              onChange={(e) => void select(e.target.value)}
              style={{ maxWidth: 210 }}
              title="切换讲解项目"
            >
              {projects.length === 0 ? <option value="">（暂无讲解）</option> : null}
              {projects.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.title || pr.id}
                </option>
              ))}
            </select>
          ) : null}
          {current ? (
            <button className="icon-btn" title="打开项目目录" onClick={() => void window.yuki.teach.openFolder(current.id)}>
              <Icon name="folder" size={15} />
            </button>
          ) : null}
        </div>

        <RuntimeBanner />

        <div className="teach-scroll">
          {/* 新题目 */}
          <div className="teach-new">
            <textarea
              rows={2}
              value={question}
              placeholder="粘贴或输入要讲解的题目 / 知识点（任意学科），例如：求 ∫₀¹ x² dx 并说明每一步为什么成立；日语助词 は 和 が 的区别"
              onChange={(e) => setQuestion(e.target.value)}
            />
            <div className="tn-row">
              <input
                type="text"
                value={brief}
                placeholder="讲解思路要求（可留空，让她自己设计）"
                onChange={(e) => setBrief(e.target.value)}
              />
              <button className="btn primary" onClick={() => void doCreate()} disabled={busy}>
                <Icon name="plus" size={13} />
                新建讲解
              </button>
            </div>
          </div>

          {/* 批量生成：一行一个题目，排队生成后统一导出到指定目录 */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <button className={'chip' + (batchOpen ? ' on' : '')} onClick={() => setBatchOpen((v) => !v)}>
              <Icon name="layers" size={12} />
              批量生成
              {batchRunning ? ' · 进行中' : ''}
            </button>
            {batchOpen ? null : (
              <span className="tb-hint">一次粘贴多个题目，排队生成并导出到一个文件夹</span>
            )}
          </div>
          {batchOpen ? (
            <div className="teach-new" style={{ marginBottom: 12 }}>
              <textarea
                rows={5}
                value={batchText}
                placeholder={'每行一个题目，例如：\n求 ∫₀¹ x² dx 并说明每一步\n证明 e^x - ln x > 2'}
                onChange={(e) => setBatchText(e.target.value)}
              />
              <div className="tn-row">
                <input
                  type="text"
                  value={batchDir}
                  placeholder="导出目录（留空 = 只留在软件里）"
                  onChange={(e) => setBatchDir(e.target.value)}
                />
                <button
                  className="btn sm ghost"
                  onClick={async () => {
                    const d = await window.yuki.teach.chooseDir()
                    if (d) setBatchDir(d)
                  }}
                >
                  <Icon name="folder" size={12} />
                  选择目录
                </button>
                {batchRunning ? (
                  <button className="btn sm" onClick={() => void window.yuki.teach.batchStop()}>
                    <Icon name="stop" size={12} />
                    停止
                  </button>
                ) : (
                  <button className="btn primary sm" onClick={() => void runBatch()}>
                    <Icon name="layers" size={12} />
                    开始批量
                  </button>
                )}
              </div>
              {batchLog.length ? (
                <div className="teach-log" ref={batchRef} style={{ maxHeight: 170, marginTop: 8 }}>
                  {batchLog.map((l, i) => (
                    <div className="tl-line" key={i}>
                      {l}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 教学选项条：所有「多选」都收成下拉，不常用的收进「更多」 */}
          <div className="teach-bar">
            <label className="tb-sel" title="讲解风格：决定讲法与画面组织方式">
              <span className="tb-k">风格</span>
              <select
                value={isBuiltinTeachSkill(manim.skillId) ? findSkill(manim.skillId).id : manim.skillId}
                onChange={(e) => {
                  const v = e.target.value
                  if (v === '__manage') {
                    setSkillOpen(true)
                    return
                  }
                  const inst = skills.find((s) => s.id === v)
                  if (inst) {
                    // 装的 skill 自带配色就用「Skill 配色」，否则用它声明的底板样式
                    setManim({ skillId: inst.id, htmlTheme: inst.hasCustomTheme ? 'skill' : inst.theme || manim.htmlTheme })
                    return
                  }
                  const sk = findSkill(v)
                  setManim({ skillId: sk.id, htmlTheme: sk.theme })
                }}
              >
                <optgroup label="内置讲法">
                  {TEACH_SKILLS.map((sk) => (
                    <option key={sk.id} value={sk.id} title={sk.desc}>
                      {sk.name}
                    </option>
                  ))}
                </optgroup>
                {teachSkills.length ? (
                  <optgroup label="已安装的 skill">
                    {teachSkills.map((s) => (
                      <option key={s.id} value={s.id} title={s.description}>
                        {s.title}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {curInstalled === null && !isBuiltinTeachSkill(manim.skillId) ? (
                  <option value={manim.skillId}>（已卸载：{manim.skillId}）</option>
                ) : null}
                <option value="__manage">＋ 安装 / 管理 skill…</option>
              </select>
            </label>
            <label className="tb-sel" title="画面样式：背景配色与配套字体（不选 = 默认深色）">
              <span className="tb-k">样式</span>
              <select value={manim.htmlTheme || 'default'} onChange={(e) => setManim({ htmlTheme: e.target.value })}>
                {curInstalled?.hasCustomTheme || manim.htmlTheme === 'skill' ? (
                  <option value="skill" title="使用所选 skill 自带的 theme.json 配色">
                    Skill 配色
                  </option>
                ) : null}
                {HTML_THEMES.map((th) => (
                  <option key={th.id} value={th.id} title={th.desc}>
                    {th.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="tb-sel" title="旁白声音：Edge 中文 / 日语音色、GPT-SoVITS 角色音色、跟随聊天">
              <span className="tb-k">语音</span>
              <select value={voicePick} onChange={(e) => applyVoicePick(e.target.value)}>
                <option value="inherit">跟随聊天</option>
                <optgroup label="GPT-SoVITS 角色音色">
                  <option value="gpt:">跟随当前角色</option>
                  {settings.voices.map((v) => (
                    <option key={v.id} value={'gpt:' + v.id}>
                      {v.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Edge 中文">
                  {(edgeVoices.length
                    ? edgeVoices.filter((v) => v.locale.startsWith('zh'))
                    : [{ name: '晓伊 · 少女', shortName: 'zh-CN-XiaoyiNeural', locale: 'zh-CN' }]
                  ).map((v) => (
                    <option key={v.shortName} value={'edge-zh:' + v.shortName}>
                      {v.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Edge 日语">
                  {(edgeVoices.length
                    ? edgeVoices.filter((v) => v.locale.startsWith('ja'))
                    : [{ name: 'ナナミ · 日语女声', shortName: 'ja-JP-NanamiNeural', locale: 'ja-JP' }]
                  ).map((v) => (
                    <option key={v.shortName} value={'edge-ja:' + v.shortName}>
                      {v.name}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>
            <div className="tb-gap" />
            <button
              className={'chip' + (manim.subtitles ? ' on' : '')}
              title="放映时显示旁白字幕（无黑底、贴底居中）；关掉就只有声音"
              onClick={() => setManim({ subtitles: !manim.subtitles })}
            >
              <Icon name="chat" size={13} />
              字幕
            </button>
            <button
              className={'chip' + (manim.webSearch !== false ? ' on' : '')}
              title="允许联网查找：遇到没把握的事实先查证，来源写进日志，并可加进视频结尾"
              onClick={() => setManim({ webSearch: !(manim.webSearch !== false) })}
            >
              <Icon name="search" size={13} />
              联网
            </button>
            <button
              className={'chip' + (manim.coachPromptEnabled ? ' on' : '')}
              title="教练讲法：先讲「为什么想到这一步」，再推导"
              onClick={() => setManim({ coachPromptEnabled: !manim.coachPromptEnabled })}
            >
              <Icon name="brain" size={13} />
              教练
            </button>
            <button
              className={'chip' + (moreOpen ? ' on' : '')}
              title="更多设置"
              onClick={() => setMoreOpen((v) => !v)}
            >
              <Icon name="slider" size={13} />
              更多
            </button>
          </div>

          {/* 更多：渲染方式 / 语言 / 时长 / 日语音色 / 同步 / 资料来源 / 专注模式 */}
          {moreOpen ? (
            <div className="teach-more">
              <label className="tb-sel" title="Manim 数学动画 / 网页动画（任意科目）">
                <span className="tb-k">渲染</span>
                <select
                  value={manim.rendererMode}
                  onChange={(e) =>
                    setManim({ rendererMode: e.target.value as 'manim' | 'html' | 'hyperframes' })
                  }
                >
                  <option value="manim">Manim 数学动画</option>
                  <option value="html">网页动画（任意科目）</option>
                  <option value="hyperframes">HyperFrames 分镜</option>
                </select>
              </label>
              <label className="tb-sel" title="自动 / 中文 / 日语 / 中日混合（逐句自动切换音色）">
                <span className="tb-k">语言</span>
                <select
                  value={manim.explainLanguage || 'auto'}
                  onChange={(e) => setManim({ explainLanguage: e.target.value as 'auto' | 'zh' | 'ja' | 'zh+ja' })}
                >
                  <option value="auto">自动判断</option>
                  <option value="zh">中文</option>
                  <option value="ja">日语</option>
                  <option value="zh+ja">中日混合</option>
                </select>
              </label>
              <label className="tb-sel" title="总时长由 AI 决定，或由你指定">
                <span className="tb-k">时长</span>
                <select
                  value={manim.durationMode || 'auto'}
                  onChange={(e) => setManim({ durationMode: e.target.value as 'auto' | 'custom' })}
                >
                  <option value="auto">AI 自动</option>
                  <option value="custom">自定义</option>
                </select>
              </label>
              {manim.durationMode === 'custom' ? (
                <span className="tb-num">
                  <input
                    type="number"
                    min={1}
                    max={30}
                    step={0.5}
                    value={Math.round((manim.durationSeconds || 120) / 6) / 10}
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      if (Number.isFinite(v) && v > 0) setManim({ durationSeconds: Math.round(v * 60) })
                    }}
                  />
                  分钟
                </span>
              ) : null}
              <label className="tb-sel" title="旁白里的日语用这个音色念；中文音色在上面「语音」里选">
                <span className="tb-k">日语音色</span>
                <select
                  value={manim.narrationEdgeVoiceJa}
                  onChange={(e) => setManim({ narrationEdgeVoiceJa: e.target.value, narrationEngine: 'edge' })}
                >
                  {(edgeVoices.length
                    ? edgeVoices.filter((v) => v.locale.startsWith('ja'))
                    : [{ name: 'ナナミ · 日语女声', shortName: 'ja-JP-NanamiNeural', locale: 'ja-JP' }]
                  ).map((v) => (
                    <option key={v.shortName} value={v.shortName}>
                      {v.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="tb-chk" title="按实测旁白时长调整画面停留，避免声画不同步">
                <input
                  type="checkbox"
                  checked={manim.syncTiming}
                  onChange={(e) => setManim({ syncTiming: e.target.checked })}
                />
                语音时长同步画面
              </label>
              <label className="tb-chk" title="网页动画把字幕直接画进视频（单独分享视频也有字幕）；关掉则只在软件里显示">
                <input
                  type="checkbox"
                  checked={manim.burnSubtitles !== false}
                  onChange={(e) => setManim({ burnSubtitles: e.target.checked })}
                />
                字幕烧进画面
              </label>
              <label className="tb-chk" title="视频结尾自动加一页「资料来源」，列出联网查到的网页">
                <input
                  type="checkbox"
                  checked={manim.showSources !== false}
                  onChange={(e) => setManim({ showSources: e.target.checked })}
                />
                结尾加资料来源
              </label>
              <button
                className={'chip' + (manim.compactUi ? ' on' : '')}
                title="专注模式：隐藏左侧列表与选项条，只留讲台"
                onClick={() => setManim({ compactUi: !manim.compactUi })}
              >
                <Icon name="eyeOff" size={13} />
                {manim.compactUi ? '退出专注' : '专注模式'}
              </button>
            </div>
          ) : null}

          {/* 只有选了 Manim 渲染才需要 Manim；网页动画不需要，之前不管什么模式都弹这条，容易让人以为用不了 */}
          {manim.rendererMode === 'manim' && env && !env.ok ? (
            <div className="kv-note" style={{ marginBottom: 14 }}>
              <b>当前选的是「Manim 数学动画」，但还没有可用的 Manim 环境。</b>
              <br />
              当前状态：{env?.message || '检测中...'}
              <br />
              可以直接改用不需要任何环境的「网页动画」（任意学科都能用），或者安装 Manim（约 200MB，不动你系统里的 Python）。
              <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="btn sm primary" onClick={() => setManim({ rendererMode: 'html' })}>
                  <Icon name="spark" size={12} />
                  改用网页动画
                </button>
                <button className="btn sm" onClick={() => void installManim()} disabled={busy}>
                  <Icon name="download" size={12} />
                  一键安装 Manim
                </button>
                <button className="btn sm ghost" onClick={() => void checkEnv()}>
                  <Icon name="refresh" size={12} />
                  重新检测
                </button>
              </div>
            </div>
          ) : null}

          {current ? (
            <>
              <div className="teach-title">
                <h3>{current.title}</h3>
                <span className="tag">{statusText[current.status] || current.status}</span>
                <span className="spacer" />
                {busy ? (
                  <button
                    className="btn sm"
                    title="停止正在进行的生成（会关闭智能体运行时，下次自动重新拉起）"
                    onClick={async () => {
                      const r = await window.yuki.teach.cancel()
                      toast(r.ok ? '已取消' : '当前没有可取消的任务', r.ok ? 'ok' : 'err')
                    }}
                  >
                    <Icon name="stop" size={12} />
                    取消
                  </button>
                ) : null}
                <button
                  className="btn sm primary"
                  onClick={() => void generate(brief || undefined)}
                  disabled={busy}
                >
                  <Icon name="spark" size={12} />
                  {current.sceneFile ? '重新生成脚本' : '生成讲解脚本'}
                </button>
                <button
                  className="btn sm"
                  onClick={() => void render()}
                  disabled={busy || (!current.sceneFile && manim.rendererMode !== 'html')}
                >
                  <Icon name="play" size={12} />
                  渲染动画
                </button>
              </div>

              <div className="teach-tabs">
                <button className={'chip' + (tab === 'video' ? ' on' : '')} onClick={() => setTab('video')}>
                  <Icon name="play" size={12} />
                  动画
                </button>
                <button className={'chip' + (tab === 'log' ? ' on' : '')} onClick={() => setTab('log')}>
                  <Icon name="grid" size={12} />
                  执行日志
                </button>
                {busy ? (
                  <span className="stream-badge" style={{ marginLeft: 'auto' }}>
                    <Icon name="bolt" size={11} />
                    {percent > 0 ? '渲染 ' + percent + '%' : '处理中'}
                  </span>
                ) : null}
              </div>

              {tab === 'video' ? (
                <div className="teach-player">
                  {videoUrl ? (
                    <video
                      ref={videoRef}
                      src={videoUrl}
                      controls
                      muted
                      playsInline
                      preload="auto"
                      onPlay={() => {
                        setPlaying(true)
                        // 从头开始 / 从暂停恢复：把当前段的声音接上
                        syncAudio()
                      }}
                      onPause={() => {
                        setPlaying(false)
                        stopNarration()
                      }}
                      onEnded={() => {
                        setPlaying(false)
                        stopNarration()
                      }}
                      onSeeking={() => {
                        // 拖动过程中先停声，避免旧声音与拖到的新位置重叠
                        seekingRef.current = true
                        stopNarration()
                      }}
                      onSeeked={() => {
                        seekingRef.current = false
                        syncAudio()
                      }}
                      onTimeUpdate={onTime}
                      onError={() => toast('视频加载失败，可在项目目录里直接打开', 'err')}
                    />
                  ) : (
                    <div className="tp-empty">
                      <Icon name="image" size={34} />
                      <div>
                        {current.status === 'rendering'
                          ? '正在渲染，稍等一下...'
                          : current.sceneFile
                            ? '脚本已就绪，点「渲染动画」生成视频'
                            : '先点「生成讲解脚本」'}
                      </div>
                    </div>
                  )}
                </div>
              ) : null}
              {/* 字幕放在视频下方，不再盖在画面上：盖在上面会和画面里的重点条、播放器控制条叠在一起。
                  成片已经烧进字幕时就不再重复显示 */}
              {tab === 'video' && videoUrl && manim.subtitles && !current.burnedSubs ? (
                <div className="teach-caption">{playing && subSents.length ? subSents[Math.min(subIdx, subSents.length - 1)] : ' '}</div>
              ) : null}
              {tab === 'video' ? null : (
                <div className="teach-log" ref={listRef}>
                  {current.prompt ? (
                    <details className="prompt-box">
                      <summary>本次请求提示词（{current.prompt.length} 字，点击展开全文）</summary>
                      <pre>{current.prompt}</pre>
                    </details>
                  ) : null}
                  {progress.length === 0 ? <div className="tl-line dim">暂无日志</div> : null}
                  {progress.map((l, i) => (
                    <div className="tl-line" key={i}>
                      {l}
                    </div>
                  ))}
                </div>
              )}

              {current.segments?.length ? (
                <div className="teach-segs">
                  <div
                    className="section-title seg-head"
                    style={{ marginTop: 4, cursor: 'pointer' }}
                    onClick={() => setSegOpen((v) => !v)}
                  >
                    <Icon name={segOpen ? 'chevronDown' : 'chevronRight'} size={12} />
                    旁白分段
                    <span className="spacer" />
                    <span className="seg-toggle">{segOpen ? '收起' : '展开'}</span>
                  </div>
                  {segOpen
                    ? current.segments.map((s, i) => (
                        <div
                          key={s.id}
                          className={'seg-row' + (playing && currentSeg === i ? ' on' : '')}
                          onClick={() => {
                            const v = videoRef.current
                            if (v && segTimes[i]) {
                              v.currentTime = segTimes[i].start
                              void v.play()
                            }
                          }}
                        >
                          <span className="seg-idx">{i + 1}</span>
                          <span className="seg-txt">{s.narration}</span>
                          <span className="seg-dur">{Math.round(s.measured || s.seconds)}s</span>
                        </div>
                      ))
                    : null}
                </div>
              ) : null}

              {current.error ? (
                <div className="msg-err" style={{ marginTop: 12 }}>
                  {current.error}
                  <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      className="btn sm ghost"
                      onClick={async () => {
                        const r = await window.yuki.dsh.status()
                        toast(r.message, r.available ? 'ok' : 'err')
                      }}
                    >
                      <Icon name="info" size={12} />
                      查看运行时状态
                    </button>
                    <button
                      className="btn sm ghost"
                      onClick={async () => {
                        await window.yuki.dsh.restart()
                        toast('运行时将在下次生成时重新拉起', 'ok')
                      }}
                    >
                      <Icon name="power" size={12} />
                      重启运行时
                    </button>
                    <button className="btn sm ghost" onClick={() => setTab('log')}>
                      <Icon name="grid" size={12} />
                      看执行日志
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          ) : (
            <div className="empty-hint" style={{ marginTop: 40 }}>
              <span className="big">教学模式</span>
              写下题目，{character.name} 会在旁边陪着你，
              <br />
              由内置的 DeepSeek Harness 按你选的讲法 / skill 编写脚本，并渲染成带旁白的动画讲解
            </div>
          )}
        </div>
      </div>
      {skillOpen ? <SkillManagerModal kind="teach" onClose={() => setSkillOpen(false)} /> : null}
    </section>
  )
}

/**
 * 这些视图自身通过 zustand 订阅所需状态、不接 props。
 * App 会因为任何设置变化而重渲染，memo 之后它们不再被带着整棵树重渲染——
 * 切主题 / 改设置时的卡顿主要来自这里。
 */
export default React.memo(TeachingView)

import React, { useCallback, useEffect, useRef, useState } from 'react'
import { type LessonFile, lessonFiles } from '../../../shared/lessonFiles'
import { interval, lessons, motion, type Scene, type Subject } from '../lib/lessons'
import Icon from './Icon'
import LessonDiagram from './LessonDiagram'
import LessonQuiz from './LessonQuiz'

const modes = [['guide','分步演示','play'], ['lab','自己操作','slider'], ['quiz','随堂练习','target']] as const
type Mode = (typeof modes)[number][0]
type Media = Exclude<LessonFile, 'archive'>
const names: Record<Media, string> = {
  math: '数学视频', mathSheet: '数学图解', physics: '物理视频', physicsSheet: '物理图解',
  full: '全课视频', lab: '原版互动实验'
}
const round = (v: number) => Math.round(v * 1000) / 1000
const num = (v: number) => String(round(v)).replace('-', '−')

function Controls({ subject, scene, change }: { subject: Subject; scene: Scene; change: (s: Scene) => void }) {
  const math = subject === 'math'
  const fields = math ? [['s', '目标 ln a', -2, 5, 0.01], ['x', '左端点 x', -1, 2, 0.01]] as const : [['t', '时间 / s', 0, 0.7, 0.001]] as const
  const { inside, possible } = interval(scene)
  const { relative, vA, vP } = motion(scene.t)
  return <div className="lesson-controls">
    <div className="lesson-sliders">
      {fields.map(([key, label, min, max, step]) => <label key={key}><span>{label}</span>
        <input type="range" aria-label={label} min={min} max={max} step={step} value={scene[key]}
          onChange={e => change({ ...scene, [key]: Number(e.target.value) })}/>
        <output>{num(scene[key])}</output>
      </label>)}
    </div>
    <div className="lesson-readout">{math ?
      <><span>a ≈ {Math.exp(scene.s).toFixed(3)}</span>
        <strong>{inside ? '这个 x 满足不等式' : possible ? '还没覆盖，试试其他 x' : '所有窗口都无法覆盖'}</strong>
        <button className="btn sm" disabled={!possible} onClick={() => change({ ...scene, x: Math.max(-1, Math.min(2, scene.s - 1)) })}>找一个可行的 x</button></> :
      <><span>A 对地 {num(vA)} m/s　木板 {num(vP)} m/s</span>
        <strong>{round(relative) === 0 ? 'A 与木板同速' : 'A 相对木板向左滑动'}</strong></>}
    </div>
  </div>
}

function Lesson({ subject, file, onCreate }: { subject: Subject; file: Media | null; onCreate: (q: string) => void }) {
  const course = lessons[subject]
  const [mode, setMode] = useState<Mode>('guide')
  const [step, setStep] = useState(0)
  const [scene, setScene] = useState<Scene>(course.steps[0])
  const [playing, setPlaying] = useState(false)
  const [review, setReview] = useState(false)
  const frame = useRef(0)
  const live = useRef(scene)
  const scroll = useRef<HTMLDivElement>(null)
  const current = course.steps[step]
  const last = step === course.steps.length - 1

  const move = useCallback((next: Scene, duration = 0) => {
    cancelAnimationFrame(frame.current)
    const write = (value: Scene) => { live.current = value; setScene(value) }
    if (!duration || matchMedia('(prefers-reduced-motion: reduce)').matches) { write(next); return }
    const from = live.current
    const start = performance.now()
    const animate = (now: number) => {
      const ratio = Math.max(0, Math.min((now - start) / duration, 1))
      if (ratio === 1) { write(next); return }
      const mix = (a: number, b: number) => round(a + (b-a) * ratio)
      write({ s: mix(from.s, next.s), x: mix(from.x, next.x), t: mix(from.t, next.t) })
      frame.current = requestAnimationFrame(animate)
    }
    frame.current = requestAnimationFrame(animate)
  }, [])

  const go = useCallback((i: number, play = false) => {
    setStep(i)
    setPlaying(play)
    move(course.steps[i], play ? 1450 : 450)
  }, [course, move])

  useEffect(() => {
    if (!playing || file || mode !== 'guide') return
    const timer = setTimeout(() => {
      if (last) setPlaying(false)
      else go(step + 1, true)
    }, step === 0 ? 3200 : 5000)
    return () => clearTimeout(timer)
  }, [playing, file, mode, last, step, go])
  useEffect(() => {
    if (file) { setPlaying(false); move(mode === 'guide' ? current : live.current) }
    return () => cancelAnimationFrame(frame.current)
  }, [file, move])

  const switchMode = (next: Mode) => {
    if (scroll.current) scroll.current.scrollTop = 0
    setPlaying(false)
    setMode(next)
    setReview(false)
    move(next === 'guide' ? current : live.current)
  }
  return <div className="lesson-class" hidden={!!file}>
    <header className="lesson-head">
      <h1>{course.name}</h1>
      <nav className="seg" aria-label="课堂模式">
        {modes.map(([id, label, icon]) => <button key={id} className={mode===id ? 'on' : ''} data-lesson-mode={id}
          aria-pressed={mode===id} onClick={() => switchMode(id)}><Icon name={icon} size={14}/>{label}</button>)}
      </nav>
    </header>
    <div className="lesson-scroll" ref={scroll}>
      <div className="lesson-content">
        <div className="lesson-premise"><Icon name="book" size={19}/><span>{course.premise}</span></div>
        <div hidden={mode !== 'quiz'}><LessonQuiz subject={subject} onCheck={next => {
          switchMode('lab')
          setReview(true)
          move(next, 480)
        }} onCreate={onCreate}/></div>
        {mode !== 'quiz' && <>
          <nav className="lesson-steps" aria-label={mode === 'guide' ? '演示步骤' : '预设状态'}>
            {course.steps.map((p, i) => <button key={p.label} aria-pressed={mode === 'guide' ? i === step :
              p.s === scene.s && p.x === scene.x && p.t === scene.t}
              onClick={() => mode === 'guide' ? go(i) : move(p, 360)}>
              <b>{mode === 'guide' ? '0' + (i + 1) : subject === 'math' ? 's=' + p.s : p.t + 's'}</b>{p.label}
            </button>)}
          </nav>
          <LessonDiagram subject={subject} scene={scene}/>
          {mode === 'guide' ? <div className="lesson-explanation" aria-live="polite" key={step}>
            <h2>{current.title}</h2>
            <p>{current.text}</p>
          </div> : <Controls subject={subject} scene={scene} change={next => move(next)}/>}
          <div className="lesson-actions">
            {mode === 'guide' ? <>
              <button className="btn primary lesson-play" aria-pressed={playing} onClick={() => {
                if (playing) { setPlaying(false); move(current) }
                else if (last) go(0, true)
                else setPlaying(true)
              }}><Icon name={playing ? 'pause' : 'play'}/>{playing ? '暂停演示' : last ? '重新演示' : '自动演示'}</button>
              <button className="btn ghost" disabled={!step} onClick={() => go(step-1)}><Icon name="chevronLeft"/>上一步</button>
              <button className="btn" onClick={() => last ? switchMode('lab') : go(step+1)}>{last ? '自己试试' : '下一步'}<Icon name="chevronRight"/></button>
            </> : <>
              <button className="btn primary" onClick={() => switchMode('quiz')}><Icon name="target"/>{review ? '返回本题' : '去做练习'}</button>
              <button className="btn ghost" onClick={() => move(course.steps[0])}><Icon name="refresh"/>重置参数</button>
            </>}
          </div>
        </>}
      </div>
    </div>
  </div>
}

function MediaView({ file, close }: { file: Media; close: () => void }) {
  const [error, setError] = useState(false)
  const [zoom, setZoom] = useState(false)
  const url = 'yuki://runtime/lessons/' + encodeURIComponent(lessonFiles[file])
  const sheet = file === 'mathSheet' || file === 'physicsSheet'
  return <div className="lesson-media">
    <header className="lesson-head">
      <button className="btn ghost" onClick={close}><Icon name="chevronLeft"/>返回课堂</button>
      <h1>{names[file]}</h1>
      {sheet && <button className="btn" onClick={() => setZoom(!zoom)}><Icon name={zoom ? 'zoomOut' : 'zoomIn'}/>{zoom ? '适应窗口' : '原图大小'}</button>}
    </header>
    {error ? <p role="alert">未能读取本地课程文件，请返回课堂使用内置演示。</p> :
      sheet ? <div className={'lesson-sheet' + (zoom ? ' zoom' : '')}><img src={url} alt={names[file]} onError={() => setError(true)}/></div> :
      file === 'lab' ? <iframe title="数形结合与滑块实验" sandbox="allow-scripts" src={url} onError={() => setError(true)}/> :
      <video aria-label={names[file]} src={url} controls preload="metadata" onError={() => setError(true)}/>}
  </div>
}

export default function LessonView({ onCreate }: { onCreate: (question: string) => void }) {
  const [subject, setSubject] = useState<Subject>('math')
  const [file, setFile] = useState<Media | null>(null)
  const [media, setMedia] = useState<LessonFile[]>([])
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let live = true
    void window.yuki.teach.lessons().then(list => { if (live) setMedia(list) }).catch(() => undefined)
    return () => { live = false }
  }, [])
  const save = async () => {
    try {
      const result = await window.yuki.teach.saveCourse()
      setNotice(result === 'saved' ? '离线课程已保存' : result === 'missing' ? '本机未找到课程包' : '')
    } catch { setNotice('保存失败，请检查目标目录。') }
  }
  const open = (id: Media) => {
    if (id === 'math' || id === 'mathSheet') setSubject('math')
    if (id === 'physics' || id === 'physicsSheet') setSubject('physics')
    setFile(id)
  }
  return <section className="teach-wrap lesson-wrap" aria-label="看图拆题">
    <aside className="lesson-rail surface">
      <div className="panel-head"><Icon name="book"/><span>看图拆题</span></div>
      <div className="lesson-directory">
        <h3>课程目录</h3>
        {(['math','physics'] as const).map((id, i) => <button className="lesson-course" data-course={id} key={id}
          aria-pressed={subject === id && !file} onClick={() => { setSubject(id); setFile(null) }}>
          <b>0{i+1}</b><span><small>{lessons[id].subject}　·　{lessons[id].steps.length} 步</small><strong>{lessons[id].name}</strong></span>
          <Icon name="chevronRight" size={15}/>
        </button>)}
        {media.length > 0 && <h3>原课资料</h3>}
        {(['math','mathSheet','physics','physicsSheet','full','lab'] as const).map(id => media.includes(id) &&
          <button className="lesson-resource" key={id} data-resource={id} aria-pressed={file === id} onClick={() => open(id)}>
            <Icon name={id === 'lab' ? 'slider' : id.endsWith('Sheet') ? 'image' : 'film'} size={16}/>{names[id]}
            <small>{id === 'full' ? '17:07' : id === 'math' || id === 'physics' ? lessons[id].duration : ''}</small>
          </button>)}
        {media.includes('archive') && <button className="lesson-resource" data-resource="archive" onClick={() => void save()}><Icon name="download" size={16}/>保存离线课程包</button>}
        {notice && <p role="status">{notice}</p>}
      </div>
      <footer><button className="btn lesson-create" onClick={() => onCreate('')}><Icon name="film"/>制作讲解</button></footer>
    </aside>
    <section className="lesson-main surface">
      <Lesson key={subject} subject={subject} file={file} onCreate={onCreate}/>
      {file && <MediaView file={file} key={file} close={() => setFile(null)}/>}
    </section>
  </section>
}

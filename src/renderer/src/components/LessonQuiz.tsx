import React, { useEffect, useRef, useState } from 'react'
import { lessons, parseQuiz, questions, quizPrompt, type Quiz, type Scene, type Subject } from '../lib/lessons'
import { useApp } from '../store/app'
import { uid } from '../lib/emitter'
import Icon from './Icon'

interface Props {
  subject: Subject
  onCheck: (scene: Scene) => void
  onCreate: (question: string) => void
}

export default function LessonQuiz({ subject, onCheck, onCreate }: Props) {
  const bank = questions[subject]
  const [index, setIndex] = useState(0)
  const [generated, setGenerated] = useState<Quiz | null>(null)
  const [answer, setAnswer] = useState(-1)
  const [hint, setHint] = useState(false)
  const [goal, setGoal] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const cancel = useRef<(() => void) | null>(null)
  const llm = useApp(s => s.settings.llm)
  const quiz = generated || bank[index]
  const reset = () => { setAnswer(-1); setHint(false); setMessage('') }
  useEffect(() => () => { cancel.current?.() }, [])

  const generate = () => {
    if (cancel.current) return
    if (!llm.model.trim() || !llm.baseUrl.trim() || (!llm.apiKey && !llm.extraHeaders.trim().replace(/^\{\}$/, '') &&
      !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(llm.baseUrl))) {
      setMessage('请先在「设置」配置 AI 接口，或直接完成下方离线练习。')
      return
    }
    setMessage('')
    setBusy(true)
    const requestId = uid('lesson')
    let raw = ''
    let active = true
    const finish = (result: 'done' | 'cancel' | 'error') => {
      if (!active) return
      active = false
      clearTimeout(timer)
      off()
      cancel.current = null
      if (result === 'cancel') return
      setBusy(false)
      const item = result === 'done' ? parseQuiz(raw, subject) : null
      if (item) {
        reset()
        setGenerated(item)
      } else setMessage(result === 'done' ? '模型返回的题目格式不完整，请重试。当前题目已保留。' : '出题失败，请检查模型和接口设置。当前题目已保留。')
    }
    const off = window.yuki.llm.onEvent(event => {
      if (event.requestId !== requestId || !active) return
      if (event.type === 'delta') {
        raw += event.delta || ''
        if (raw.length > 10000) { finish('error'); window.yuki.llm.abort(requestId) }
      }
      if (event.type === 'done') finish('done')
      if (event.type === 'aborted' || event.type === 'error') finish('error')
    })
    const timer = setTimeout(() => { finish('error'); window.yuki.llm.abort(requestId) }, 75000)
    cancel.current = () => { finish('cancel'); window.yuki.llm.abort(requestId) }
    void window.yuki.llm.chat({
      requestId, config: { ...llm, maxTokens: 1536 }, messages: quizPrompt(subject, goal)
    }).then(r => { if (!r.ok) finish('error') }).catch(() => finish('error'))
  }
  return <div className="lesson-quiz">
    <div className="lesson-toolbar">
      <input type="text" maxLength={140} value={goal} onChange={e => setGoal(e.target.value)} aria-label="出题要求"
        placeholder={subject === 'math' ? '出题要求（可选），例如考查边界取值' : '出题要求（可选），例如考查相对速度'} />
      {busy ? <button className="btn" onClick={() => { cancel.current?.(); setBusy(false) }}><Icon name="stop"/>停止出题</button> :
        <button className="btn primary lesson-ai" onClick={generate}><Icon name="sparkles"/>AI 出题</button>}
    </div>
    <small role="status">{busy ? '模型正在编写题目和演示参数…' : message || '仅在点击「AI 出题」时发送本课知识点和出题要求。'}</small>
    <div className="lesson-quiz-body">
      <div className="lesson-quiz-head">
        <strong>{generated ? 'AI 生成 · 单选题' : '离线练习　' + (index+1) + ' / ' + bank.length}</strong>
        <button className="link-btn" onClick={() => {
          if (!generated) setIndex((index + 1) % bank.length)
          setGenerated(null)
          reset()
        }} disabled={busy}><Icon name="refresh" size={14}/>{generated ? '回到离线题' : '换一题'}</button>
      </div>
      <h2>{quiz.question}</h2>
      <div className="lesson-choices">
        {quiz.options.map((choice, i) => <button key={i} onClick={() => setAnswer(i)} disabled={answer >= 0}
          className={answer < 0 ? '' : i === quiz.answer ? 'correct' : i === answer ? 'wrong' : ''}>
          <b>{'ABCD'[i]}</b><span>{choice}</span>
          {answer >= 0 && (i === quiz.answer || i === answer) && <Icon name={i === quiz.answer ? 'check' : 'close'}/>}
        </button>)}
      </div>
      {answer >= 0 ? <div className="lesson-feedback" role="status">
        <strong>{answer === quiz.answer ? '回答正确' : '再看一下选项 ' + 'ABCD'[quiz.answer]}</strong>
        <p>{quiz.explanation}</p>
        {generated && <small>AI 生成的内容可能有误，可调整参数自行核对。</small>}
      </div> : hint && <p className="lesson-feedback">{quiz.hint}</p>}
      <div className="lesson-actions">
        {answer < 0 ? <button className="btn ghost" aria-expanded={hint} onClick={() => setHint(!hint)}><Icon name="info"/>{hint ? '收起提示' : '看提示'}</button> :
          <button className="btn primary lesson-review" onClick={() => onCheck(quiz.scene)}><Icon name="play"/>演示验证</button>}
        {answer >= 0 && <button className="btn ghost" onClick={reset}>重做</button>}
        <button className="btn ghost" onClick={() => onCreate([lessons[subject].premise, quiz.question, ...quiz.options.map((s, i) => 'ABCD'[i] + '. ' + s)].join('\n'))}>
          <Icon name="film"/>制作这题的讲解</button>
      </div>
    </div>
  </div>
}

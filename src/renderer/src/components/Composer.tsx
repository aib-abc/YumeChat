import React, { useEffect, useRef, useState } from 'react'
import Icon from './Icon'
import { useApp } from '../store/app'
import { useAgent } from '../store/agent'
import { audioBus } from '../lib/audioBus'

function Composer({ compact = false }: { compact?: boolean } = {}): JSX.Element {
  const send = useApp((s) => s.send)
  const stop = useApp((s) => s.stop)
  const generating = useApp((s) => s.generating)
  const settings = useApp((s) => s.settings)
  const patch = useApp((s) => s.patchSettings)
  const regenerate = useApp((s) => s.regenerate)
  const character = useApp((s) => s.activeCharacter())
  const transcribe = useApp((s) => s.transcribe)
  const transcribing = useApp((s) => s.transcribing)
  const noteActivity = useApp((s) => s.noteActivity)
  const toast = useApp((s) => s.toast)
  const setTab = useApp((s) => s.setTab)
  const agentOn = useApp((s) => s.settings.agent.enabled)
  // 「交给 Agent」：开一个新会话（不接在 Agent 页当前会话后面）
  const startAgent = (v: string): Promise<void> => {
    useAgent.getState().newSession()
    return useAgent.getState().send(v)
  }

  const [text, setText] = useState('')
  const [recording, setRecording] = useState(false)
  const [secs, setSecs] = useState(0)
  const ref = useRef<HTMLTextAreaElement>(null)
  const recRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const timerRef = useRef(0)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(190, el.scrollHeight) + 'px'
  }, [text])

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
      try {
        recRef.current?.stream.getTracks().forEach((t) => t.stop())
      } catch {
        /* ignore */
      }
    }
  }, [])

  const doSend = (): void => {
    const v = text.trim()
    if (!v) return
    if (generating) {
      toast('正在回复中，先点「停止」或等一下', 'err')
      return
    }
    setText('')
    noteActivity()
    void send(v)
  }

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    const enterSends = settings.ui.sendOnEnter
    if (e.key === 'Enter') {
      const withMod = e.ctrlKey || e.metaKey
      if ((enterSends && !e.shiftKey && !withMod) || (!enterSends && withMod)) {
        e.preventDefault()
        doSend()
      }
    }
  }

  // ------------------------------------------------------------ 语音输入
  const startRec = async (): Promise<void> => {
    if (!settings.stt.enabled) {
      toast('请先在设置 → 语音输入里开启并配置识别服务', 'err')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : ''
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
      chunksRef.current = []
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size) chunksRef.current.push(e.data)
      }
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop())
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' })
        chunksRef.current = []
        if (blob.size < 1200) {
          toast('录音太短了', 'err')
          return
        }
        const out = await transcribe(blob)
        if (!out) return
        if (settings.stt.autoSend && !useApp.getState().generating) {
          noteActivity()
          void send(out)
        } else {
          // 正在生成时不能直接发送（会被丢弃），改为填进输入框
          setText((t) => (t ? t + ' ' + out : out))
          if (settings.stt.autoSend) toast('正在回复中，识别结果已放进输入框', 'info')
        }
      }
      rec.start()
      recRef.current = rec
      setRecording(true)
      setSecs(0)
      timerRef.current = window.setInterval(() => setSecs((s) => s + 1), 1000)
    } catch (e: any) {
      toast('无法打开麦克风：' + String(e?.message || e), 'err')
    }
  }

  const stopRec = (): void => {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = 0
    }
    setRecording(false)
    try {
      recRef.current?.stop()
    } catch {
      /* ignore */
    }
    recRef.current = null
  }

  const phrases = settings.ui.quickPhrases ?? []

  return (
    <div className={'composer' + (compact ? ' compact' : '')}>
      {compact ? null : (
      <div className="quick-row">
        <button
          className={'chip' + (settings.tts.enabled ? ' on' : '')}
          title="开启后回复自动合成语音"
          onClick={() => void patch({ tts: { ...settings.tts, enabled: !settings.tts.enabled } })}
        >
          <Icon name="volume" size={12} />
          语音
        </button>
        <button
          className={'chip' + (settings.tts.autoPlay ? ' on' : '')}
          title="收到语音后自动播放"
          onClick={() => void patch({ tts: { ...settings.tts, autoPlay: !settings.tts.autoPlay } })}
        >
          <Icon name="play" size={12} />
          自动播放
        </button>
        <button
          className={'chip' + (settings.live2d.lipSyncEnabled ? ' on' : '')}
          title="语音驱动 Live2D 嘴型"
          onClick={() =>
            void patch({ live2d: { ...settings.live2d, lipSyncEnabled: !settings.live2d.lipSyncEnabled } })
          }
        >
          <Icon name="face" size={12} />
          嘴型
        </button>
        <button className="chip" title="停止播放" onClick={() => audioBus.stop()}>
          <Icon name="stop" size={12} />
          停声
        </button>
        <button
          className={'chip' + (agentOn ? ' on' : '')}
          title={
            agentOn
              ? '把输入框里的内容当成任务交给 Agent 执行（会读代码、改文件、跑命令）'
              : 'Agent 未启用：到 设置 → Agent 执行体 打开'
          }
          onClick={() => {
            const v = text.trim()
            if (!agentOn) {
              setTab('agent')
              return
            }
            if (!v) {
              toast('先写一句要她做的事，比如「修一下构建报错」', 'err')
              return
            }
            setText('')
            void startAgent(v)
            setTab('agent')
          }}
        >
          <Icon name="cpu" size={12} />
          交给 Agent
        </button>
        <button
          className={'chip' + (settings.input.enabled ? ' on' : '')}
          title={
            settings.input.enabled
              ? '悬浮输入框已开启（' + settings.input.shortcut + ' 显隐）'
              : '开启常驻桌面的悬浮输入框'
          }
          onClick={async () => {
            const next = !settings.input.enabled
            await patch({ input: { ...settings.input, enabled: next } })
            if (next) await window.yuki.input.show()
            else await window.yuki.input.close()
          }}
        >
          <Icon name="chat" size={12} />
          悬浮输入
        </button>
        <button className="chip" title="框选屏幕并复制" onClick={() => void window.yuki.shot.begin()}>
          <Icon name="camera" size={12} />
          截图
        </button>
        <span style={{ flex: 1 }} />
        {phrases.map((q) => (
          <button key={q} className="chip" onClick={() => setText((t) => (t ? t + ' ' + q : q))}>
            {q}
          </button>
        ))}
      </div>
      )}

      <div className="box">
        <button
          className={'mic-btn' + (recording ? ' rec' : '')}
          title={recording ? '点击结束并识别' : '语音输入'}
          onClick={() => (recording ? stopRec() : void startRec())}
          disabled={transcribing}
        >
          <Icon name={transcribing ? 'refresh' : recording ? 'stop' : 'mic'} size={15} />
          {recording ? <span className="mic-time">{secs}s</span> : null}
        </button>
        <textarea
          ref={ref}
          rows={1}
          value={text}
          placeholder={
            transcribing ? '正在识别语音...' : recording ? '正在录音，说完点一下方块' : '对 ' + character.name + ' 说点什么...'
          }
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
        />
        {generating ? (
          <button className="send-btn stop" onClick={stop} title="中断生成">
            <Icon name="stop" size={15} />
            停止
          </button>
        ) : (
          <button className="send-btn" onClick={doSend} disabled={!text.trim()} title="发送">
            <Icon name="send" size={16} />
            发送
          </button>
        )}
      </div>

      {compact ? null : (
      <div className="hint">
        <span>
          <kbd>{settings.ui.sendOnEnter ? 'Enter' : 'Ctrl+Enter'}</kbd> 发送
          <span style={{ opacity: 0.5 }}> / </span>
          <kbd>{settings.ui.sendOnEnter ? 'Shift+Enter' : 'Enter'}</kbd> 换行
        </span>
        <button className="chip" onClick={() => void regenerate()} disabled={generating}>
          <Icon name="refresh" size={12} />
          重新生成
        </button>
      </div>
      )}
    </div>
  )
}

/**
 * 这些视图自身通过 zustand 订阅所需状态、不接 props。
 * App 会因为任何设置变化而重渲染，memo 之后它们不再被带着整棵树重渲染——
 * 切主题 / 改设置时的卡顿主要来自这里。
 */
export default React.memo(Composer)

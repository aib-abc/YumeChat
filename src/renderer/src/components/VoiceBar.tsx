import React, { useEffect, useState } from 'react'
import Icon from './Icon'
import { audioBus, type PlayState } from '../lib/audioBus'
import { fmtTime } from '../lib/emitter'
import type { VoiceClip } from '../../../shared/types'

const BAR_SEEDS = [0.4, 0.75, 0.5, 1, 0.62, 0.86, 0.42, 0.7, 0.95, 0.55, 0.78, 0.46, 0.9, 0.6]

const EMPTY: PlayState = {
  messageId: null,
  index: 0,
  total: 0,
  playing: false,
  currentTime: 0,
  duration: 0,
  streaming: false
}

/**
 * 订阅播放状态。
 * 只订阅当前消息；头像不订阅播放进度。比较上次真正发布的值，
 * 避免每次都拿相邻两帧比较导致进度永远达不到更新阈值。
 */
export function useAudioState(messageId: string, includeProgress = true): PlayState {
  const select = (next: PlayState): PlayState => {
    if (next.messageId !== messageId) return EMPTY
    return includeProgress ? next : { ...next, index: 0, total: 0, currentTime: 0, duration: 0 }
  }
  const [st, setSt] = useState<PlayState>(() => select(audioBus.playState))
  useEffect(() => {
    let prev = select(audioBus.playState)
    setSt(prev)
    return audioBus.onState.on((state) => {
      const next = select(state)
      const p = prev
      if (
        p.messageId === next.messageId &&
        p.index === next.index &&
        p.total === next.total &&
        p.playing === next.playing &&
        p.streaming === next.streaming &&
        Math.abs(p.currentTime - next.currentTime) < 0.08 &&
        p.duration === next.duration
      ) {
        return
      }
      prev = next
      setSt(next)
    })
  }, [messageId, includeProgress])
  return st.messageId === messageId ? st : EMPTY
}

export default function VoiceBar({
  messageId,
  clips,
  index
}: {
  messageId: string
  clips: VoiceClip[]
  index: number
}): JSX.Element {
  const st = useAudioState(messageId)
  const clip = clips[index]
  // 流式播放时没有「第几段」的概念，让最后一条语音条显示播放态
  const active =
    st.messageId === messageId &&
    st.playing &&
    (st.streaming ? index === clips.length - 1 : !st.streaming && st.index === index)
  const [knownDuration, setKnownDuration] = useState(clip?.duration || audioBus.durationOf(clip?.url || ''))

  useEffect(() => {
    setKnownDuration(clip?.duration || audioBus.durationOf(clip?.url || ''))
  }, [clip?.url, clip?.duration])
  useEffect(() => {
    if (active && !st.streaming && st.duration > 0) setKnownDuration(st.duration)
  }, [active, st.streaming, st.duration])

  if (!clip) return <></>

  // 展示历史语音条时不下载和解码音频；播放时再获取真实时长。
  const dur = active && st.streaming ? st.duration : knownDuration
  const progress = active && dur > 0 ? Math.min(1, st.currentTime / dur) : 0
  const width = Math.min(230, 96 + Math.min(28, dur) * 5)

  const toggle = (): void => {
    if (active) audioBus.stop()
    else void audioBus.play(messageId, clips, index)
  }
  return (
    <div
      className={'voice-bar' + (active ? ' playing' : '')}
      style={{ width }}
      onClick={toggle}
      title={clip.text}
    >
      <div className="vb-progress" style={{ transform: 'scaleX(' + progress + ')' }} />
      <span className="vb-ico">
        <Icon name={active ? 'pause' : 'play'} size={15} filled={!active} strokeWidth={1.4} />
      </span>
      <span className="wave">
        {BAR_SEEDS.map((s, i) => (
          <i
            key={i}
            style={{
              height: (active ? 5 + s * 14 : 4 + s * 8) + 'px',
              animationDelay: i * 0.06 + 's'
            }}
          />
        ))}
      </span>
      <span className="vb-dur">{dur > 0 ? fmtTime(dur) : '播放'}</span>
      {clips.length > 1 ? <span className="vb-idx">{index + 1}</span> : null}
    </div>
  )
}

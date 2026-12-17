import React, { memo, useState } from 'react'
import Icon from './Icon'
import { Avatar } from './ui'
import RichText from './RichText'
import VoiceBar, { useAudioState } from './VoiceBar'
import { useApp } from '../store/app'
import { fmtClock } from '../lib/emitter'
import type { ChatMessage, CharacterCard } from '../../../shared/types'

interface Props {
  msg: ChatMessage
  character: CharacterCard
  userName: string
  userAvatar: string
  bubbleStyle: string
  showTime: boolean
  ttsEnabled: boolean
  /** 隐藏自己的头像（只显示气泡） */
  hideUserAvatar?: boolean
  /** 群聊：这条消息是哪个角色说的；为空时用会话主角 */
  speaker?: CharacterCard | null
}

function MessageItemInner({
  msg,
  character,
  userName,
  userAvatar,
  bubbleStyle,
  showTime,
  ttsEnabled,
  hideUserAvatar,
  speaker
}: Props): JSX.Element {
  const me = msg.role === 'user'
  // 群聊里每条消息都带自己的角色卡：头像、名字、颜色都按说话人走
  const card = !me && speaker ? speaker : character
  const isGroup = !me && !!speaker && speaker.id !== character.id
  // 动作只在点击时调用，不给每条历史消息各挂六个全局状态订阅。
  const { speakMessage: speak, deleteMessage: del, editMessage, regenerate, toast } = useApp.getState()
  const audio = useAudioState(msg.id, false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(msg.content)

  const speaking = audio.messageId === msg.id && audio.playing
  const empty = !msg.content.trim()
  const showAvatar = !(me && hideUserAvatar)

  return (
    <div className={'msg-row' + (me ? ' me' : '') + (showAvatar ? '' : ' no-avatar')}>
      {showAvatar ? (
        <Avatar
          name={me ? userName : card.name}
          src={(me ? userAvatar : card.avatar) || undefined}
          size={38}
          color={me ? undefined : card.color}
          speaking={speaking}
        />
      ) : null}
      <div className="bubble-wrap">
        <div className="row-name">
          <span>{me ? userName : card.name}</span>
          {isGroup ? <span className="tag group-tag">群聊</span> : null}
          {showTime ? <span style={{ opacity: 0.6 }}>{fmtClock(msg.createdAt)}</span> : null}
          {msg.emotion && msg.emotion !== 'neutral' ? <span className="tag">{msg.emotion}</span> : null}
        </div>

        {editing ? (
          <div style={{ width: 'min(560px, 70vw)', maxWidth: '100%' }}>
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={4} />
            <div style={{ display: 'flex', gap: 6, marginTop: 6, justifyContent: 'flex-end' }}>
              <button className="btn sm ghost" onClick={() => setEditing(false)}>
                取消
              </button>
              <button
                className="btn sm primary"
                onClick={() => {
                  editMessage(msg.id, draft)
                  setEditing(false)
                }}
              >
                保存
              </button>
            </div>
          </div>
        ) : (
          <div className={'bubble ' + bubbleStyle}>
            <i className="bubble-trim" aria-hidden="true" />
            {empty && msg.pending ? (
              <span className="typing">
                <span />
                <span />
                <span />
              </span>
            ) : (
              <RichText text={msg.content} />
            )}
          </div>
        )}

        {audio.streaming && audio.messageId === msg.id && audio.playing ? (
          <span className="stream-badge">
            <Icon name="stream" size={11} />
            正在流式发声
          </span>
        ) : null}

        {msg.voice && msg.voice.length ? (
          <div className="voice-list">
            {msg.voice.map((_, i) => (
              <VoiceBar key={i} messageId={msg.id} clips={msg.voice!} index={i} />
            ))}
          </div>
        ) : null}

        {msg.error ? <div className="msg-err">{msg.error}</div> : null}

        {!msg.pending ? (
          <div className="msg-tools">
            {!me && ttsEnabled ? (
              <button title="朗读这条消息" onClick={() => void speak(msg.id)}>
                <Icon name="volume" size={14} />
              </button>
            ) : null}
            <button
              title="复制"
              onClick={() => {
                void navigator.clipboard.writeText(msg.content)
                toast('已复制', 'ok')
              }}
            >
              <Icon name="copy" size={14} />
            </button>
            <button
              title="编辑"
              onClick={() => {
                setDraft(msg.content)
                setEditing(true)
              }}
            >
              <Icon name="edit" size={14} />
            </button>
            {!me ? (
              <button title="重新生成" onClick={() => void regenerate()}>
                <Icon name="refresh" size={14} />
              </button>
            ) : null}
            <button title="删除" onClick={() => del(msg.id)}>
              <Icon name="trash" size={14} />
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}

export default memo(MessageItemInner)

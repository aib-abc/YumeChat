import { ChatBand } from './DecoLoops'
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import Icon from './Icon'
import { Avatar, useAutoScroll } from './ui'
import MessageItem from './MessageItem'
import Composer from './Composer'
import PromptInspector from './PromptInspector'
import { BgEditorModal, CustomBg } from './CustomBg'
import { useApp } from '../store/app'
import { fmtDay } from '../lib/emitter'
import { pickStageModel, resolveStage } from '../lib/stageConfig'
import type { AppSettings, CharacterCard, ChatMessage } from '../../../shared/types'

const HISTORY_PAGE_SIZE = 100

interface TranscriptProps {
  character: CharacterCard
  characters: CharacterCard[]
  settings: AppSettings
  isGroup: boolean
}

// 流式回复通常只改变末条消息。只对可见历史浅比较，保留其 React 节点、编辑状态和日期分隔符。
const Transcript = React.memo(function Transcript({ character, characters, settings, isGroup }: TranscriptProps) {
  const [visibleCount, setVisibleCount] = useState(HISTORY_PAGE_SIZE)
  const pendingScroll = useRef<{ height: number; top: number } | null>(null)
  const generating = useApp((s) => s.generating)
  const length = useApp((s) => s.activeSession()?.messages.length || 0)
  const hiddenCount = Math.max(0, length - visibleCount)
  const history = useApp(useShallow((s) => s.activeSession()?.messages.slice(-visibleCount, -1) || []))
  const last = useApp((s) => {
    const messages = s.activeSession()?.messages
    return messages?.[messages.length - 1]
  })
  const scrollRef = useAutoScroll(length + ':' + (last?.content.length || 0))

  // 展开较早的消息后保持阅读位置，不把用户推回列表顶端。
  useLayoutEffect(() => {
    const previous = pendingScroll.current
    const el = scrollRef.current
    if (previous && el) el.scrollTop = previous.top + el.scrollHeight - previous.height
    pendingScroll.current = null
  }, [hiddenCount, scrollRef])

  const today = new Date().toDateString()
  const renderMessage = React.useCallback((m: ChatMessage, previous?: ChatMessage) => {
    const day = fmtDay(m.createdAt)
    return (
      <React.Fragment key={m.id}>
        {!previous || fmtDay(previous.createdAt) !== day ? (
          <div className="day-sep">
            <i className="dia" />
            {day}
            <i className="dia" />
          </div>
        ) : null}
        <MessageItem
          msg={m}
          character={character}
          userName={settings.user.name}
          userAvatar={settings.user.avatar}
          bubbleStyle={settings.ui.bubbleStyle}
          showTime={settings.ui.showTimestamp}
          ttsEnabled={settings.tts.enabled}
          hideUserAvatar={settings.ui.showUserAvatar === false}
          speaker={isGroup ? characters.find((c) => c.id === m.speaker) || null : null}
        />
      </React.Fragment>
    )
  }, [character, characters, isGroup, settings, today])
  const rows = useMemo(() => history.map((m, i) => renderMessage(m, history[i - 1])), [history, renderMessage])

  return (
    <div className="msg-scroll" ref={scrollRef}>
      {hiddenCount > 0 ? (
        <div className="chat-history-more">
          <button
            className="btn sm ghost"
            onClick={() => {
              const el = scrollRef.current
              if (el) pendingScroll.current = { height: el.scrollHeight, top: el.scrollTop }
              setVisibleCount((count) => count + HISTORY_PAGE_SIZE)
            }}
          >
            查看更早的消息（还有 {hiddenCount} 条）
          </button>
        </div>
      ) : null}
      {length === 0 ? (
        <div className="empty-hint" style={{ marginTop: 60 }}>
          <span className="big">还没有开始对话</span>
          在下面输入第一句话，{character.name} 正等着你
        </div>
      ) : null}
      {last ? rows.concat(renderMessage(last, history[history.length - 1])) : rows}
      {generating ? <div style={{ height: 8 }} /> : null}
    </div>
  )
})

function ChatView(): JSX.Element {
  const session = useApp(useShallow((s) => {
    const active = s.activeSession()
    if (!active) return null
    const { id, title, members, isGroup } = active
    return { id, title, members, isGroup }
  }))
  const character = useApp((s) => s.activeCharacter())
  const settings = useApp((s) => s.settings)
  const models = useApp((s) => s.models)
  const stagePanelOpen = useApp((s) => s.stagePanelOpen)
  const setStagePanel = useApp((s) => s.setStagePanel)
  const newSession = useApp((s) => s.newSession)
  const setEditing = useApp((s) => s.setEditingCharacter)
  const exportSession = useApp((s) => s.exportSession)
  const characters = useApp((s) => s.characters)
  const groupSpeaker = useApp((s) => s.groupSpeaker)
  const inviteToGroup = useApp((s) => s.inviteToGroup)
  const kickFromGroup = useApp((s) => s.kickFromGroup)
  const toggleGroup = useApp((s) => s.toggleGroup)
  const [showPrompt, setShowPrompt] = useState(false)
  const [showInvite, setShowInvite] = useState(false)
  const [bgOpen, setBgOpen] = useState(false)
  const memberIds = session?.members || []
  const members = useMemo(
    () => memberIds.map((id) => characters.find((c) => c.id === id)).filter(Boolean) as CharacterCard[],
    [memberIds, characters]
  )
  const modelName = useMemo(() => {
    return pickStageModel(models, resolveStage(character, settings.live2d).modelId)?.name || ''
  }, [character, settings.live2d, models])

  return (
    <section className={'center-col glass' + (settings.ui.chatBg?.url ? ' has-custom-bg' : '')}>
      <CustomBg spec={settings.ui.chatBg} />
      <ChatBand theme={settings.ui.theme} />
      <div className="chat-head">
        <div className="who">
          <Avatar name={character.name} src={character.avatar || undefined} size={44} color={character.color} ring />
          <div>
            <div className="name">
              {character.name}
              {character.tags.slice(0, 2).map((t) => (
                <span key={t} className="tag">
                  {t}
                </span>
              ))}
            </div>
            <div className="meta">
              <span>{session?.title || '新的对话'}</span>
              {modelName ? (
                <>
                  <i className="sep" />
                  <span>
                    <Icon name="cube" size={11} /> {modelName}
                  </span>
                </>
              ) : null}
              <i className="sep" />
              <span>{settings.llm.model || '未设置模型'}</span>
            </div>
          </div>
        </div>
        <span className="spacer" />
        <div className="actions">
          <button
            className={'icon-btn' + (settings.ui.chatBg?.url ? ' on' : '')}
            title="聊天背景：自定义图片、尺寸、位置"
            onClick={() => setBgOpen(true)}
          >
            <Icon name="image" size={15} />
          </button>
          <button
            className={'icon-btn' + (settings.ui.showSidebar !== false ? ' on' : '')}
            title={settings.ui.showSidebar !== false ? '隐藏角色与会话面板（Ctrl+B）' : '显示角色与会话面板（Ctrl+B）'}
            onClick={() =>
              void useApp
                .getState()
                .patchSettings({ ui: { ...settings.ui, showSidebar: settings.ui.showSidebar === false } })
            }
          >
            <Icon name="layers" size={15} />
          </button>
          <button className="icon-btn" title="编辑角色" onClick={() => setEditing(character.id)}>
            <Icon name="edit" size={15} />
          </button>
          <button
            className={'icon-btn' + (session?.isGroup ? ' on' : '')}
            title={session?.isGroup ? '退出群聊模式' : '开启群聊：让多个角色同场对话，谁说话谁上台'}
            onClick={() => void toggleGroup(!session?.isGroup)}
          >
            <Icon name="users" size={15} />
          </button>
          <button className="icon-btn" title="开始新会话" onClick={() => void newSession(character.id)}>
            <Icon name="plus" size={15} />
          </button>
          <button
            className="icon-btn"
            title="提示词透视：看看这次到底给模型发了什么"
            onClick={() => setShowPrompt(true)}
          >
            <Icon name="book" size={15} />
          </button>
          <button
            className="icon-btn"
            title="导出这段对话为 Markdown"
            disabled={!session}
            onClick={() => session && void exportSession(session.id)}
          >
            <Icon name="download" size={15} />
          </button>
          <button
            className={'icon-btn' + (stagePanelOpen ? ' on' : '')}
            title={stagePanelOpen ? '隐藏角色舞台' : '显示角色舞台'}
            onClick={() => setStagePanel(!stagePanelOpen)}
          >
            <Icon name={stagePanelOpen ? 'eye' : 'eyeOff'} size={15} />
          </button>
        </div>
      </div>

      {session?.isGroup ? (
        <div className="group-bar">
          <span className="group-label">
            <Icon name="users" size={13} /> 群聊
          </span>
          {members.map((c, i) => (
            <span
              key={c.id}
              className={'group-member' + (groupSpeaker === c.id ? ' speaking' : '')}
              title={c.name + (i === 0 ? '（主持）' : '')}
            >
              <Avatar name={c.name} src={c.avatar || undefined} size={24} color={c.color} />
              <span className="gm-name">{c.name}</span>
              {i === 0 ? <span className="gm-host">主持</span> : null}
              {i === 0 ? null : (
                <button
                  className="gm-x"
                  title={'把 ' + c.name + ' 移出群聊'}
                  onClick={() => void kickFromGroup(c.id)}
                >
                  <Icon name="close" size={10} />
                </button>
              )}
            </span>
          ))}
          <button className="chip" title="邀请更多角色加入" onClick={() => setShowInvite(true)}>
            <Icon name="plus" size={12} /> 邀请角色
          </button>
          <span className="spacer" />
          <button className="chip" title="退出群聊，只保留主持角色" onClick={() => void toggleGroup(false)}>
            退出群聊
          </button>
        </div>
      ) : null}
      {showInvite ? (
        <div className="group-invite">
          <div className="gi-head">
            <span>邀请角色加入群聊</span>
            <span className="spacer" />
            <button className="icon-btn" title="关闭" onClick={() => setShowInvite(false)}>
              <Icon name="close" size={13} />
            </button>
          </div>
          <div className="gi-list">
            {characters.map((c) => {
              const inGroup = memberIds.includes(c.id)
              return (
                <button
                  key={c.id}
                  className={'gi-item' + (inGroup ? ' on' : '')}
                  disabled={inGroup}
                  onClick={() => void inviteToGroup(c.id)}
                >
                  <Avatar name={c.name} src={c.avatar || undefined} size={28} color={c.color} />
                  <span className="gi-name">{c.name}</span>
                  <span className="gi-state">{inGroup ? '在场' : '邀请'}</span>
                </button>
              )
            })}
            {characters.length < 2 ? (
              <div className="gi-empty">至少要有两个角色才能群聊，先去「角色」页新建一个。</div>
            ) : null}
          </div>
        </div>
      ) : null}

      <Transcript
        key={session?.id}
        character={character}
        characters={characters}
        settings={settings}
        isGroup={!!session?.isGroup}
      />
      <Composer />
      {showPrompt ? <PromptInspector onClose={() => setShowPrompt(false)} /> : null}
      {bgOpen ? <BgEditorModal target="chatBg" onClose={() => setBgOpen(false)} /> : null}
    </section>
  )
}

/**
 * 这些视图自身通过 zustand 订阅所需状态、不接 props。
 * App 会因为任何设置变化而重渲染，memo 之后它们不再被带着整棵树重渲染——
 * 切主题 / 改设置时的卡顿主要来自这里。
 */
export default React.memo(ChatView)

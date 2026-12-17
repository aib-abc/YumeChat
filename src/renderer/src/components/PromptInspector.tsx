import React, { useMemo } from 'react'
import Icon from './Icon'
import { Modal } from './ui'
import { useApp } from '../store/app'
import { buildMessages } from '../lib/prompt'

/**
 * 提示词透视：把「实际发给模型的请求」原样摊开。
 * 调角色卡、调世界观条目、排查「她为什么不按设定说话」时非常有用。
 */
export default function PromptInspector({ onClose }: { onClose: () => void }): JSX.Element {
  const session = useApp((s) => s.activeSession())
  const character = useApp((s) => s.activeCharacter())
  const settings = useApp((s) => s.settings)
  const characterName = character.name

  const built = useMemo(() => {
    const history = (session?.messages || []).filter((m) => !m.pending && !m.error && m.content.trim())
    return buildMessages(character, settings, history)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, character, settings])

  const chars = built.reduce((n, m) => n + m.content.length, 0)

  return (
    <Modal
      title={'提示词透视 · ' + characterName}
      icon="book"
      width={880}
      onClose={onClose}
      footer={
        <>
          <span style={{ fontSize: 11, color: 'var(--t3)' }}>
            共 {built.length} 条消息 / {chars} 字（约 {Math.round(chars / 1.6)} token，按中文粗估）
          </span>
          <span style={{ flex: 1 }} />
          <button
            className="btn sm ghost"
            onClick={() => {
              void navigator.clipboard.writeText(
                built.map((m) => '### ' + m.role + '\n' + m.content).join('\n\n')
              )
              useApp.getState().toast('已复制完整请求', 'ok')
            }}
          >
            <Icon name="copy" size={12} />
            复制全部
          </button>
          <button className="btn sm primary" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      <div className="kv-note" style={{ marginBottom: 14 }}>
        这是下一次请求会真实发送的内容。系统提示词由<b>角色卡 + 世界观条目 + 对话示例</b>拼成；
        历史消息按「携带历史条数」截断，长对话还会在最前面插入<b>记忆摘要</b>。
      </div>
      {built.map((m, i) => (
        <div key={i} style={{ marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
            <span className="tag" style={{ background: m.role === 'system' ? 'var(--a3)' : undefined }}>
              {m.role}
            </span>
            <span style={{ fontSize: 10.5, color: 'var(--t3)' }}>{m.content.length} 字</span>
          </div>
          <div className="agent-code" style={{ maxHeight: 320 }}>
            {m.content}
          </div>
        </div>
      ))}
    </Modal>
  )
}
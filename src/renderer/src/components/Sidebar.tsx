import { ShelfArt } from './DecoLoops'
import React, { useMemo, useState } from 'react'
import Icon from './Icon'
import { Avatar } from './ui'
import { useApp } from '../store/app'
import { fmtDay } from '../lib/emitter'

function Sidebar(): JSX.Element {
  const characters = useApp((s) => s.characters)
  const sessions = useApp((s) => s.sessions)
  const sessionId = useApp((s) => s.sessionId)
  const activeCharId = useApp((s) => s.settings.activeCharacterId)
  const selectCharacter = useApp((s) => s.selectCharacter)
  const selectSession = useApp((s) => s.selectSession)
  const removeSession = useApp((s) => s.removeSession)
  const togglePin = useApp((s) => s.togglePin)
  const newSession = useApp((s) => s.newSession)
  const setEditing = useApp((s) => s.setEditingCharacter)
  const setTab = useApp((s) => s.setTab)
  const searchAll = useApp((s) => s.searchAll)
  const [q, setQ] = useState('')
  const deepHits = useMemo(() => (q.trim().length >= 2 ? searchAll(q) : []), [q, searchAll])

  const shownChars = useMemo(
    () => characters.filter((c) => !q || c.name.includes(q) || c.tags.some((t) => t.includes(q))),
    [characters, q]
  )

  const grouped = useMemo(() => {
    const list = sessions.filter((s) => !q || s.title.includes(q))
    // 置顶的排在最前，其余按最近更新
    return list.slice().sort((a, b) => {
      const pa = a.pinned ? 1 : 0
      const pb = b.pinned ? 1 : 0
      if (pa !== pb) return pb - pa
      return b.updatedAt - a.updatedAt
    })
  }, [sessions, q])

  return (
    <aside className="sidebar glass">
      <div className="side-head">
        <h3>
          <Icon name="users" size={14} />
          <span>
            角色与会话
            <span className="jp">キャラクター / トーク</span>
          </span>
        </h3>
        <div style={{ display: 'flex', gap: 4 }}>
          <button className="icon-btn sm" title="新建角色" onClick={() => setEditing('__new__')}>
            <Icon name="plus" size={14} />
          </button>
          <button className="icon-btn sm" title="新建会话" onClick={() => void newSession()}>
            <Icon name="chat" size={14} />
          </button>
        </div>
      </div>

      <div style={{ padding: '0 12px 8px' }}>
        <div style={{ position: 'relative' }}>
          <Icon
            name="search"
            size={13}
            style={{ position: 'absolute', left: 10, top: 10, opacity: 0.5, pointerEvents: 'none' }}
          />
          <input
            type="text"
            value={q}
            placeholder="搜索角色 / 会话 / 聊天内容"
            onChange={(e) => setQ(e.target.value)}
            style={{ paddingLeft: 30, height: 33 }}
          />
        </div>
      </div>

      <div className="side-scroll">
        {deepHits.length ? (
          <>
            <div className="section-title">
              <Icon name="search" size={12} />
              内容命中 {deepHits.length}
            </div>
            {deepHits.map((h) => (
              <div key={h.sessionId + h.at} className="card-item" onClick={() => void selectSession(h.sessionId)}>
                <Icon name="chat" size={14} style={{ opacity: 0.6 }} />
                <div className="ci-main">
                  <div className="ci-title">{h.title}</div>
                  <div className="ci-sub">{h.hit}</div>
                </div>
              </div>
            ))}
          </>
        ) : null}

        <div className="section-title">
          <Icon name="heart" size={12} />
          角色
        </div>
        {shownChars.map((c) => (
          <div
            key={c.id}
            className={'card-item' + (activeCharId === c.id ? ' active' : '')}
            onClick={() => void selectCharacter(c.id)}
          >
            <Avatar name={c.name} src={c.avatar || undefined} size={38} color={c.color} ring={activeCharId === c.id} />
            <div className="ci-main">
              <div className="ci-title">
                {c.name}
                {c.modelId ? <Icon name="cube" size={11} style={{ opacity: 0.6 }} /> : null}
              </div>
              <div className="ci-sub">{c.tags.length ? c.tags.join(' / ') : c.persona.slice(0, 22) || '未填写设定'}</div>
            </div>
            <div className="ci-act">
              <button
                className="icon-btn sm"
                title="编辑角色"
                onClick={(e) => {
                  e.stopPropagation()
                  setEditing(c.id)
                }}
              >
                <Icon name="edit" size={13} />
              </button>
            </div>
          </div>
        ))}

        <div className="section-title">
          <Icon name="history" size={12} />
          会话记录
        </div>
        {grouped.length === 0 ? (
          <div className="empty-hint">
            <span className="big">还没有会话</span>
            点上面的对话图标开一个新的吧
          </div>
        ) : null}
        {grouped.map((s) => {
          const ch = characters.find((c) => c.id === s.characterId)
          const last = s.messages[s.messages.length - 1]
          return (
            <div
              key={s.id}
              className={'card-item' + (sessionId === s.id ? ' active' : '')}
              onClick={() => void selectSession(s.id)}
            >
              <Avatar name={ch?.name || '?'} src={ch?.avatar || undefined} size={28} color={ch?.color} />
              <div className="ci-main">
                <div className="ci-title">
                  {s.pinned ? <Icon name="pin" size={11} style={{ color: 'var(--a1)' }} /> : null}
                  {s.title || '未命名会话'}
                </div>
                <div className="ci-sub">
                  {fmtDay(s.updatedAt)} · {last ? last.content.replace(/\s+/g, ' ').slice(0, 20) : '空会话'}
                </div>
              </div>
              <div className="ci-act">
                <button
                  className="icon-btn sm"
                  title={s.pinned ? '取消置顶' : '置顶这个会话'}
                  onClick={(e) => {
                    e.stopPropagation()
                    void togglePin(s.id)
                  }}
                >
                  <Icon name="pin" size={13} />
                </button>
                <button
                  className="icon-btn sm danger"
                  title="删除会话"
                  onClick={(e) => {
                    e.stopPropagation()
                    void removeSession(s.id)
                  }}
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            </div>
          )
        })}

        <div style={{ height: 10 }} />
        <button className="btn block ghost sm" onClick={() => setTab('models')}>
          <Icon name="cube" size={13} />
          管理 Live2D 模型
        </button>
        <ShelfArt />
      </div>
    </aside>
  )
}

/**
 * 这些视图自身通过 zustand 订阅所需状态、不接 props。
 * App 会因为任何设置变化而重渲染，memo 之后它们不再被带着整棵树重渲染——
 * 切主题 / 改设置时的卡顿主要来自这里。
 */
export default React.memo(Sidebar)

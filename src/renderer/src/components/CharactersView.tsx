import React from 'react'
import Icon from './Icon'
import { Avatar } from './ui'
import { useApp } from '../store/app'

function CharactersView(): JSX.Element {
  const characters = useApp((s) => s.characters)
  const models = useApp((s) => s.models)
  const activeId = useApp((s) => s.settings.activeCharacterId)
  const setEditing = useApp((s) => s.setEditingCharacter)
  const select = useApp((s) => s.selectCharacter)

  return (
    <section className="center-col glass">
      <div className="panel-head">
        <Icon name="users" size={14} />
        <span>角色库</span>
        <span className="spacer" />
        <button className="btn sm primary" onClick={() => setEditing('__new__')}>
          <Icon name="plus" size={13} />
          新建角色
        </button>
      </div>
      <div className="view-scroll">
        <div className="grid-cards">
          {characters.map((c) => {
            const m = models.find((x) => x.id === c.modelId)
            return (
              <div
                key={c.id}
                className={'model-card' + (activeId === c.id ? ' active' : '')}
                onClick={() => void select(c.id)}
              >
                <div className="thumb">
                  {m?.thumbnail ? (
                    <img src={m.thumbnail} alt="" />
                  ) : (
                    <Avatar name={c.name} src={c.avatar || undefined} size={60} color={c.color} ring />
                  )}
                  <span className="badge-core">{c.tags[0] || '角色'}</span>
                </div>
                <div className="mc-body">
                  <div className="mc-name">{c.name}</div>
                  <div className="mc-sub">
                    <span>{m ? m.name : '未绑定模型'}</span>
                    <span>{c.lorebook.length ? c.lorebook.length + ' 条设定' : ''}</span>
                  </div>
                  <div className="mc-sub" style={{ marginTop: 6, opacity: 0.8, lineHeight: 1.6 }}>
                    {c.persona.slice(0, 52) || '还没有写设定'}
                  </div>
                  <div className="mc-act">
                    <button
                      className="btn sm ghost"
                      onClick={(e) => {
                        e.stopPropagation()
                        setEditing(c.id)
                      }}
                    >
                      <Icon name="edit" size={12} />
                      编辑
                    </button>
                    <button
                      className="btn sm ghost"
                      onClick={(e) => {
                        e.stopPropagation()
                        void select(c.id)
                      }}
                    >
                      <Icon name="chat" size={12} />
                      对话
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}

/**
 * 这些视图自身通过 zustand 订阅所需状态、不接 props。
 * App 会因为任何设置变化而重渲染，memo 之后它们不再被带着整棵树重渲染——
 * 切主题 / 改设置时的卡顿主要来自这里。
 */
export default React.memo(CharactersView)

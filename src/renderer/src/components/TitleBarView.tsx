import React from 'react'
import Icon from './Icon'
import type { ChromeAction, ChromeSnapshot, ChromeTab } from '../../../shared/chrome'

const TABS: { id: ChromeTab; label: string; jp: string; icon: string }[] = [
  { id: 'chat', label: '对话', jp: 'トーク', icon: 'chat' },
  { id: 'teach', label: '教学', jp: 'レッスン', icon: 'book' },
  { id: 'storyboard', label: '分镜', jp: 'コンテ', icon: 'film' },
  { id: 'characters', label: '角色', jp: 'キャラ', icon: 'users' },
  { id: 'models', label: '模型', jp: 'モデル', icon: 'cube' },
  { id: 'agent', label: 'Agent', jp: 'エージェント', icon: 'cpu' },
  { id: 'scenes', label: 'HTML', jp: 'ブラウザ', icon: 'image' },
  { id: 'settings', label: '设置', jp: 'セッテイ', icon: 'settings' }
]

export default function TitleBarView({ state, max, action }: { state: ChromeSnapshot; max: boolean; action: (action: ChromeAction) => void }): JSX.Element {
  const { tab, generating, ttsOnline, ttsEnabled, streamOn, petOn, lastLatency, showInApp, immersive } = state

  return (
    <div className="titlebar">
      <div className="brand">
        <span className="mark">
          <Icon name="spark" size={13} strokeWidth={2} />
        </span>
        <span className="txt">
          <span className="t">YUMECHAT</span>
          <span className="s">ユメチャット</span>
        </span>
      </div>

      <div className="tabs">
        {TABS.map((t) => (
          <button key={t.id} title={t.label} aria-current={tab === t.id ? 'page' : undefined} className={'tab-btn' + (tab === t.id ? ' active' : '')} onClick={() => action(t.id)}>
            <span className="lb">
              <Icon name={t.icon} size={13} />
              {t.label}
            </span>
            <span className="jp">{t.jp}</span>
          </button>
        ))}
      </div>

      <span className="spacer" />

      <div className="tb-status">
        {tab === 'chat' && showInApp ? (
          <button
            className={'stat-chip act' + (immersive ? ' on' : '')}
            title={immersive ? '退出沉浸模式（显示聊天界面）' : '沉浸模式：隐藏聊天界面，舞台铺满'}
            onClick={() => action('immersive')}
          >
            <Icon name={immersive ? 'sidebar' : 'maximize'} size={11} />
            {immersive ? '沉浸中' : '沉浸'}
          </button>
        ) : null}
        <span className="stat-chip" title={generating ? '正在生成回复' : '空闲'}>
          <i className={'dot ' + (generating ? 'busy' : 'on')} />
          {generating ? 'THINKING' : 'READY'}
        </span>
        <span className="stat-chip" title="GPT-SoVITS 语音服务">
          <i className={'dot ' + (!ttsEnabled ? 'off' : ttsOnline ? 'on' : 'busy')} />
          {!ttsEnabled ? 'VOICE OFF' : streamOn ? 'STREAM' : 'VOICE'}
        </span>
        {lastLatency > 0 ? (
          <span className="stat-chip" title="上次首句出声延迟">
            <Icon name="bolt" size={11} />
            <span className="num">{lastLatency}</span>ms
          </span>
        ) : null}
        {petOn ? (
          <span className="stat-chip" title="桌面挂件已开启（Alt+Shift+Q 关闭）">
            <Icon name="desktop" size={11} />
            DESKTOP
          </span>
        ) : null}
      </div>

      <div className="win-btns">
        <button onClick={() => action('minimize')} title="最小化">
          <Icon name="minimize" size={15} />
        </button>
        <button onClick={() => action('maximize')} title={max ? '还原' : '最大化'}>
          <Icon name={max ? 'restore' : 'maximize'} size={14} />
        </button>
        <button className="close" onClick={() => action('close')} title="关闭">
          <Icon name="close" size={15} />
        </button>
      </div>
    </div>
  )
}


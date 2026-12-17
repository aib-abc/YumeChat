import React, { useEffect, useState } from 'react'
import Icon from './Icon'
import { useApp } from '../store/app'

interface SignStatus {
  profile: { algo: string; chromium: string; gecPrefix: string; source: string; upstream: string; fetchedAt: number; verifiedAt: number }
  lastCheckAt: number
  lastCheck: string
  lastHealAt: number
  lastHeal: string
}

function when(t: number): string {
  if (!t) return '—'
  const d = new Date(t)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return d.getMonth() + 1 + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

const SOURCE: Record<string, string> = {
  builtin: '软件内置',
  'builtin-v1': '内置（旧版算法）',
  upstream: '自动跟进上游',
  'edge-api': '最新 Edge 版本号'
}

/**
 * Edge 语音的签名配置状态：微软改签名后会自动跟进（edge-sign.ts），
 * 这里让用户看得到「现在用的是哪份、什么时候验证过」，也可以手动立刻检查一次。
 */
export default function EdgeSignStatus(): JSX.Element {
  const toast = useApp((s) => s.toast)
  const [st, setSt] = useState<SignStatus | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void window.yuki.tts.edgeSignStatus().then(setSt)
  }, [])
  const p = st?.profile
  return (
    <div className="kv-note" style={{ marginBottom: 14 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Icon name="key" size={12} />
        <b>签名自动更新</b>
        {p ? (
          <span>
            Sec-MS-GEC {p.algo} · 版本 {p.gecPrefix}-{p.chromium} · {SOURCE[p.source] || p.source}
            {p.verifiedAt ? ' · 最近验证 ' + when(p.verifiedAt) : ''}
          </span>
        ) : (
          <span>读取中…</span>
        )}
        <span style={{ flex: 1 }} />
        <button
          className="btn sm ghost"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            try {
              const r = await window.yuki.tts.edgeSignCheck()
              setSt(r.status)
              toast(r.message, r.ok ? 'ok' : 'err')
            } finally {
              setBusy(false)
            }
          }}
        >
          <Icon name="refresh" size={12} />
          {busy ? '检查中…' : '立即检查签名'}
        </button>
      </div>
      <div style={{ marginTop: 6, color: 'var(--t3)' }}>
        微软改了在线语音的签名时，软件会自动从开源实现 edge-tts 的源码里读取新参数（只读数据，不执行下载的代码），试合成通过后才替换；
        合成被拒时也会当场自愈。每天自动检查一次。
        {st?.lastCheck ? <div>上次检查（{when(st.lastCheckAt)}）：{st.lastCheck}</div> : null}
        {st?.lastHeal ? <div>上次自愈（{when(st.lastHealAt)}）：{st.lastHeal}</div> : null}
      </div>
    </div>
  )
}

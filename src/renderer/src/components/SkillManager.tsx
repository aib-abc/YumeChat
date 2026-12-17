import React, { useCallback, useEffect, useMemo, useState } from 'react'
import Icon from './Icon'
import { Modal, Switch } from './ui'
import { useApp } from '../store/app'
import type { SkillInfo, SkillKind } from '../../../shared/skills'

const KIND_LABEL: Record<SkillKind, string> = { teach: '教学动画', storyboard: '漫剧分镜', general: '通用' }

/** 全局的「skill 库变了」通知：教学 / 分镜页的下拉框跟着刷新 */
const listeners = new Set<() => void>()
export function onSkillsChanged(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
function notifyChanged(): void {
  for (const fn of Array.from(listeners)) {
    try {
      fn()
    } catch {
      /* ignore */
    }
  }
}

/** 订阅 skill 列表（自动随安装 / 卸载刷新） */
export function useSkills(): { skills: SkillInfo[]; reload: () => Promise<void> } {
  const [skills, setSkills] = useState<SkillInfo[]>([])
  const reload = useCallback(async () => {
    try {
      const r = await window.yuki.skills.list()
      setSkills(r.skills || [])
    } catch {
      setSkills([])
    }
  }, [])
  useEffect(() => {
    void reload()
    return onSkillsChanged(() => void reload())
  }, [reload])
  return { skills, reload }
}

function SkillRow({ s, onChanged }: { s: SkillInfo; onChanged: () => void }): JSX.Element {
  const toast = useApp((st) => st.toast)
  const [open, setOpen] = useState(false)
  const [file, setFile] = useState('SKILL.md')
  const [text, setText] = useState('')

  useEffect(() => {
    if (!open) return
    void window.yuki.skills.read(s.id, file).then(setText)
  }, [open, file, s.id])

  const textFiles = s.files.filter((f) => /\.(md|txt|json|ya?ml|csv)$/i.test(f.path))

  return (
    <div className={'skill-row' + (s.enabled ? '' : ' off')}>
      <div className="sk-main">
        <div className="sk-top">
          <Icon name="puzzle" size={14} />
          <span className="sk-title" title={s.id}>
            {s.title}
          </span>
          {s.bundled ? <span className="sk-badge">预置</span> : null}
          {s.hasCustomTheme ? <span className="sk-badge accent" title="带 theme.json：教学动画可用它的配色">配色</span> : null}
          {s.version ? <span className="sk-ver">v{s.version}</span> : null}
          <span className="spacer" />
          <select
            className="sk-kind"
            value={s.kind}
            title="用在哪个功能里（通用 = 教学和分镜都能选）"
            onChange={async (e) => {
              await window.yuki.skills.setKind(s.id, e.target.value as SkillKind)
              onChanged()
            }}
          >
            {(Object.keys(KIND_LABEL) as SkillKind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
          <Switch
            on={s.enabled}
            onChange={async (v) => {
              await window.yuki.skills.setEnabled(s.id, v)
              onChanged()
            }}
          />
        </div>
        <div className="sk-desc">{s.description || '（没有 description）'}</div>
        <div className="sk-meta">
          <span>{s.files.length} 个文件 · {s.sizeKB} KB</span>
          {s.source ? <span title={s.source}>来源：{s.source.length > 40 ? s.source.slice(0, 40) + '…' : s.source}</span> : null}
          <span className={s.syncedToDsh ? 'ok' : ''} title="同步到 DeepSeek Harness 的 skills 目录后，智能体也能用 skill 工具按需加载它">
            {s.syncedToDsh ? '已同步到 Harness' : s.enabled ? '待同步' : '未启用'}
          </span>
          {s.warnings.map((w) => (
            <span key={w} className="warn">
              {w}
            </span>
          ))}
        </div>
        {open ? (
          <div className="sk-preview">
            <div className="sk-files">
              {textFiles.map((f) => (
                <button key={f.path} className={'chip' + (file === f.path ? ' on' : '')} onClick={() => setFile(f.path)}>
                  {f.path}
                </button>
              ))}
            </div>
            <pre>{text || '（空）'}</pre>
          </div>
        ) : null}
      </div>
      <div className="sk-act">
        <button className="icon-btn sm" title={open ? '收起' : '预览内容'} onClick={() => setOpen((v) => !v)}>
          <Icon name={open ? 'chevronDown' : 'eye'} size={13} />
        </button>
        <button className="icon-btn sm" title="打开所在文件夹" onClick={() => void window.yuki.skills.open(s.id)}>
          <Icon name="folder" size={13} />
        </button>
        <button
          className="icon-btn sm danger"
          title="卸载"
          onClick={async () => {
            if (!window.confirm('卸载 skill「' + s.title + '」？' + (s.bundled ? '\n（预置 skill 卸载后不会自动装回来，可以重新从文件夹安装）' : ''))) return
            const r = await window.yuki.skills.remove(s.id)
            toast(r.message, r.ok ? 'ok' : 'err')
            onChanged()
          }}
        >
          <Icon name="trash" size={13} />
        </button>
      </div>
    </div>
  )
}

export function SkillManager({ kind }: { kind?: SkillKind }): JSX.Element {
  const toast = useApp((st) => st.toast)
  const { skills, reload } = useSkills()
  const [filter, setFilter] = useState<'all' | SkillKind>(kind || 'all')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [drag, setDrag] = useState(false)

  const changed = useCallback(() => {
    void reload()
    notifyChanged()
  }, [reload])

  const report = (r: { ok: boolean; message: string; canceled?: boolean }): void => {
    if (r.canceled) return
    toast(r.message, r.ok ? 'ok' : 'err')
    changed()
  }

  const run = async (fn: () => Promise<{ ok: boolean; message: string; canceled?: boolean }>): Promise<void> => {
    setBusy(true)
    try {
      report(await fn())
    } catch (e: any) {
      toast(String(e?.message || e), 'err')
    } finally {
      setBusy(false)
    }
  }

  const shown = useMemo(
    () => skills.filter((s) => filter === 'all' || s.kind === filter || (s.kind === 'general' && filter !== 'general')),
    [skills, filter]
  )

  return (
    <div
      className={'skill-mgr' + (drag ? ' drag' : '')}
      onDragOver={(e) => {
        e.preventDefault()
        setDrag(true)
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        const paths = Array.from(e.dataTransfer.files || [])
          .map((f) => window.yuki.skills.pathForFile(f))
          .filter(Boolean)
        if (!paths.length) return
        void run(() => window.yuki.skills.installPaths(paths))
      }}
    >
      <div className="sk-toolbar">
        <button className="btn sm primary" disabled={busy} onClick={() => void run(() => window.yuki.skills.installDialog('dir'))}>
          <Icon name="folder" size={12} />
          从文件夹安装
        </button>
        <button className="btn sm" disabled={busy} onClick={() => void run(() => window.yuki.skills.installDialog('file'))}>
          <Icon name="upload" size={12} />
          从 zip / md 安装
        </button>
        <input
          type="text"
          value={url}
          placeholder="或粘贴网址：.zip 链接 / GitHub 仓库或子目录"
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && url.trim()) void run(() => window.yuki.skills.installUrl(url.trim()))
          }}
        />
        <button
          className="btn sm"
          disabled={busy || !url.trim()}
          onClick={() => void run(() => window.yuki.skills.installUrl(url.trim()))}
        >
          <Icon name="download" size={12} />
          {busy ? '安装中…' : '下载安装'}
        </button>
        <button className="icon-btn sm" title="打开 skill 库目录" onClick={() => void window.yuki.skills.open()}>
          <Icon name="folder" size={13} />
        </button>
        <button className="icon-btn sm" title="刷新" onClick={() => changed()}>
          <Icon name="refresh" size={13} />
        </button>
      </div>

      <div className="sk-filter">
        {(['all', 'teach', 'storyboard', 'general'] as const).map((k) => (
          <button key={k} className={'chip' + (filter === k ? ' on' : '')} onClick={() => setFilter(k)}>
            {k === 'all' ? '全部' : KIND_LABEL[k]}
            <span className="n">
              {k === 'all' ? skills.length : skills.filter((s) => s.kind === k).length}
            </span>
          </button>
        ))}
        <span className="spacer" />
        <span className="tb-hint">把 skill 文件夹 / zip / md 直接拖进来也能装</span>
      </div>

      <div className="sk-list">
        {shown.length === 0 ? (
          <div className="empty-hint" style={{ padding: '26px 0' }}>
            <span className="big">还没有 skill</span>
            选一个含 SKILL.md 的文件夹装进来，或者从 GitHub 地址下载
          </div>
        ) : (
          shown.map((s) => <SkillRow key={s.id} s={s} onChanged={changed} />)
        )}
      </div>

      <details className="sk-help">
        <summary>skill 是什么格式？怎么自己写？</summary>
        <div>
          和 Claude Code / DeepSeek Harness 通用的 <b>SKILL.md</b> 格式：一个文件夹，里面一个 <code>SKILL.md</code>
          （开头 YAML 写 <code>name</code>、<code>description</code>，正文写规则），可选 <code>references/</code> 放参考资料。
          <br />
          YumeChat 额外认这几个字段：<code>kind: teach | storyboard | general</code>（用在哪个功能），
          <code>theme: chalk</code>（教学动画底板样式），以及文件夹里的 <code>theme.json</code>（教学动画自定义配色）。
          <br />
          生成时会把 SKILL.md 和 references 一起拼进提示词；启用的 skill 还会同步到内置 DeepSeek Harness 的 skills 目录，
          智能体可以用它自带的 skill 工具按需加载。预置的「白板速讲」就是一个可以照着改的教学 skill 范例。
        </div>
      </details>
    </div>
  )
}

export function SkillManagerModal({ kind, onClose }: { kind?: SkillKind; onClose: () => void }): JSX.Element {
  return (
    <Modal title="Skill 库" icon="puzzle" onClose={onClose} width={880}>
      <SkillManager kind={kind} />
    </Modal>
  )
}

import React from 'react'

/**
 * 轻量 Markdown → React（不走 innerHTML）。
 * 模型输出里可能夹着任意 HTML / 链接，直接 innerHTML 进 Electron 渲染进程不安全；
 * 分镜输出只用到标题 / 表格 / 代码块 / 列表 / 引用 / 粗体，自己渲染就够了。
 */
function inline(s: string, key: string): React.ReactNode[] {
  const out: React.ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index))
    const t = m[0]
    if (t.startsWith('**')) out.push(<b key={key + '-' + i++}>{t.slice(2, -2)}</b>)
    else out.push(<code key={key + '-' + i++}>{t.slice(1, -1)}</code>)
    last = m.index + t.length
  }
  if (last < s.length) out.push(s.slice(last))
  // <br> 在表格单元格里很常见
  const res: React.ReactNode[] = []
  out.forEach((n, k) => {
    if (typeof n !== 'string') {
      res.push(n)
      return
    }
    const parts = n.split(/<br\s*\/?>/i)
    parts.forEach((p, j) => {
      res.push(p)
      if (j < parts.length - 1) res.push(<br key={key + 'br' + k + '-' + j} />)
    })
  })
  return res
}

function cells(line: string): string[] {
  let t = line.trim()
  if (t.startsWith('|')) t = t.slice(1)
  if (t.endsWith('|')) t = t.slice(0, -1)
  return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
}

interface MarkdownProps {
  text: string
  onCopy?: (code: string) => void
}

export default function MarkdownView({ text, onCopy }: MarkdownProps): JSX.Element {
  // 设定编辑、日志和 Agent 步骤更新会创建新的内联回调。保持复制行为最新，
  // 同时让已完成的长表格和历史消息跳过重复解析。
  const handler = React.useRef(onCopy)
  React.useLayoutEffect(() => { handler.current = onCopy }, [onCopy])
  const copy = React.useCallback((code: string) => handler.current?.(code), [])
  return <MarkdownBlocks text={text} onCopy={onCopy ? copy : undefined} />
}

const MarkdownBlocks = React.memo(function MarkdownBlocks({ text, onCopy }: MarkdownProps): JSX.Element {
  const lines = String(text || '').split(/\r?\n/)
  const blocks: React.ReactNode[] = []
  let i = 0
  let k = 0
  while (i < lines.length) {
    const l = lines[i]
    if (l.trim().startsWith('```')) {
      const body: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) body.push(lines[i++])
      i++
      const code = body.join('\n')
      blocks.push(
        <div className="md-pre" key={k++}>
          {onCopy ? (
            <button className="chip md-copy" onClick={() => onCopy(code)}>
              复制
            </button>
          ) : null}
          <pre>{code}</pre>
        </div>
      )
      continue
    }
    if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const head = cells(l)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]))
      blocks.push(
        <div className="md-table" key={k++}>
          <table>
            <thead>
              <tr>
                {head.map((h, j) => (
                  <th key={j}>{inline(h, 'h' + k + j)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {head.map((_, j) => (
                    <td key={j}>{inline(r[j] || '', 'c' + k + ri + j)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
      continue
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(l)
    if (h) {
      const lv = Math.min(6, h[1].length + 1)
      blocks.push(React.createElement('h' + lv, { key: k++, className: 'md-h' }, inline(h[2], 'hd' + k)))
      i++
      continue
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) {
      blocks.push(<hr key={k++} />)
      i++
      continue
    }
    if (/^\s*>/.test(l)) {
      const body: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''))
      blocks.push(<blockquote key={k++}>{inline(body.join(' '), 'q' + k)}</blockquote>)
      continue
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
      const ordered = /^\s*\d+[.)]/.test(l)
      const items: string[] = []
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*+]|\d+[.)])\s+/, ''))
      const lis = items.map((it, j) => <li key={j}>{inline(it.replace(/^\[( |x)\]\s*/i, (m) => (/x/i.test(m) ? '☑ ' : '☐ ')), 'li' + k + j)}</li>)
      blocks.push(ordered ? <ol key={k++}>{lis}</ol> : <ul key={k++}>{lis}</ul>)
      continue
    }
    if (!l.trim()) {
      i++
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|\s*\||\s*>|\s*([-*+]|\d+[.)])\s)/.test(lines[i])) para.push(lines[i++])
    if (!para.length) {
      para.push(l)
      i++
    }
    blocks.push(<p key={k++}>{inline(para.join(' '), 'p' + k)}</p>)
  }
  return <div className="md-view">{blocks}</div>
})

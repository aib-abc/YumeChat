import React from 'react'

type Node = { t: 'text' | 'action' | 'quote' | 'code' | 'pre' | 'bold'; v: string }

/** 轻量富文本：代码块 / 行内代码 / *动作* / “台词” / **强调** */
function tokenize(src: string): Node[] {
  const out: Node[] = []
  let i = 0
  const push = (t: Node['t'], v: string): void => {
    if (v) out.push({ t, v })
  }
  let buf = ''
  const flush = (): void => {
    push('text', buf)
    buf = ''
  }

  while (i < src.length) {
    if (src.startsWith('```', i)) {
      const end = src.indexOf('```', i + 3)
      if (end > 0) {
        flush()
        let body = src.slice(i + 3, end)
        const nl = body.indexOf('\n')
        if (nl >= 0 && !body.slice(0, nl).includes(' ')) body = body.slice(nl + 1)
        push('pre', body)
        i = end + 3
        continue
      }
    }
    const ch = src[i]
    if (ch === '`') {
      const end = src.indexOf('`', i + 1)
      if (end > i + 1 && end - i < 220) {
        flush()
        push('code', src.slice(i + 1, end))
        i = end + 1
        continue
      }
    }
    if (ch === '*' && src[i + 1] === '*') {
      const end = src.indexOf('**', i + 2)
      if (end > 0 && end - i < 260) {
        flush()
        push('bold', src.slice(i + 2, end))
        i = end + 2
        continue
      }
    }
    if (ch === '*') {
      const end = src.indexOf('*', i + 1)
      if (end > i + 1 && end - i < 200 && !src.slice(i + 1, end).includes('\n\n')) {
        flush()
        push('action', src.slice(i, end + 1))
        i = end + 1
        continue
      }
    }
    if (ch === '“' || ch === '「') {
      const close = ch === '“' ? '”' : '」'
      // 限制未配对引号的查找范围，避免每个引号都扫描到长回复末尾。
      const offset = src.slice(i + 1, i + 400).indexOf(close)
      if (offset >= 0) {
        const end = i + 1 + offset
        flush()
        push('quote', src.slice(i, end + 1))
        i = end + 1
        continue
      }
    }
    buf += ch
    i++
  }
  flush()
  return out
}

function RichText({ text }: { text: string }): JSX.Element {
  const nodes = tokenize(text)
  return (
    <>
      {nodes.map((n, idx) => {
        if (n.t === 'pre')
          return (
            <pre key={idx}>
              <code>{n.v}</code>
            </pre>
          )
        if (n.t === 'code') return <code key={idx}>{n.v}</code>
        if (n.t === 'bold') return <strong key={idx}>{n.v}</strong>
        if (n.t === 'action')
          return (
            <span key={idx} className="action-text">
              {n.v}
            </span>
          )
        if (n.t === 'quote')
          return (
            <span key={idx} className="quote-text">
              {n.v}
            </span>
          )
        return <React.Fragment key={idx}>{n.v}</React.Fragment>
      })}
    </>
  )
}

export default React.memo(RichText)

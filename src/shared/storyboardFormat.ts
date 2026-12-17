import type { StoryboardProject, StoryShot } from './types'

export type StoryExportKind = 'md' | 'csv' | 'json' | 'prompts' | 'board' | 'html'

/** Keep project search local without transferring reference images, prompts and revisions. */
export type StorySummary = Pick<StoryboardProject, 'id' | 'title' | 'script' | 'status' | 'updatedAt' | 'targetModel'> & {
  shotCount: number
  promptCount: number
}

export function summarizeStory(p: StoryboardProject): StorySummary {
  const { id, title, script, status, updatedAt, targetModel } = p
  return { id, title, script, status, updatedAt, targetModel, shotCount: p.shots.length, promptCount: p.prompts.length }
}

/** A presentation layer over the untouched source cells, shared by the editor and print exports. */
export interface FormattedShot {
  no: string
  framing: string
  camera: string
  duration: string
  action: string
  dialogue: string
  sound: string
  group: string
  extras: { label: string; value: string }[]
  seconds: number | null
  start: number | null
  end: number | null
}

export interface FormattedStoryboard {
  shots: FormattedShot[]
  totalSeconds: number | null
  durationCount: number
}

function plain(value: string): string {
  return value.trim().replace(/<br\s*\/?>/gi, '\n').replace(/^(\*\*|__|`)([\s\S]+)\1$/, '$2').trim()
}

function readClock(value: string): number | null {
  const decimal = /^(\d+(?:\.\d+)?)\s*(ms|毫秒|秒钟?|s|secs?|seconds?)?$/i.exec(value)
  if (decimal) return Number(decimal[1]) / (/^(ms|毫秒)$/i.test(decimal[2]) ? 1000 : 1)
  const minutes = /^(\d+)分(?:(\d+(?:\.\d+)?)秒)?$/.exec(value)
  if (minutes) return Number(minutes[1]) * 60 + Number(minutes[2] || 0)
  const clock = /^(?:(\d+):)?(\d{1,2}):([0-5]?\d(?:\.\d+)?)$/.exec(value)
  if (!clock || (clock[1] && Number(clock[2]) >= 60)) return null
  return Number(clock[1] || 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3])
}

/** Read time intervals and scalar durations, never guess the length of e.g. “约 2–5 秒”. */
function durationMs(label: string, value: string): number | null {
  const v = value.normalize('NFKC').replace(/\s+/g, '').replace(/^(?:约为?|≈|~)/, '').replace(/左右$/, '')
  const span = v.split(/(?:-->|→|[-~–—至])/)
  let seconds = readClock(v)
  if (span.length === 2) {
    const from = readClock(span[0])
    const to = readClock(span[1])
    if (from == null || to == null || to <= from) return null
    if (from !== 0 && !v.includes(':') && !/时间|时码|起止|time|in\s*\/\s*out/i.test(label)) return null
    seconds = to - from
  }
  if (seconds == null) return null
  const ms = Math.round(seconds * 1000)
  return Number.isSafeInteger(ms) && ms > 0 ? ms : null
}

export function formatTimecode(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—'
  const ms = Math.round(seconds * 1000)
  const pad = (n: number): string => String(n).padStart(2, '0')
  const hh = Math.floor(ms / 3600000)
  const fraction = ms % 1000 ? '.' + String(ms % 1000).padStart(3, '0').replace(/0+$/, '') : ''
  return (hh ? pad(hh) + ':' : '') + pad(Math.floor(ms / 60000) % 60) + ':' + pad(Math.floor(ms / 1000) % 60) + fraction
}

/** Resolve per row because separate scenes can use different table headings. */
function formatShot(shot: StoryShot, index: number, startMs: number | null): FormattedShot {
  const no = plain(shot.no)
  const fields = Object.entries(shot.cells)
    .map(([key, value]) => ({ label: plain(key), value: plain(value) }))
    .filter(({ value }, i) => !!value && !/^[-—–]+$/.test(value) && !(i === 0 && value === no))
  const take = (pattern: RegExp): string => {
    const i = fields.findIndex(({ label }) => pattern.test(label))
    return i < 0 ? '' : fields.splice(i, 1)[0].value
  }
  const time = fields.find(({ label }) => /时长|持续|秒数|秒\)?$|时间|时码|起止|duration|^time|^in\s*\/\s*out/i.test(label))
  if (time) fields.splice(fields.indexOf(time), 1)
  const ms = time ? durationMs(time.label, time.value) : null
  const framing = take(/景别|机位|构图|^镜头$|framing|shot\s*(size|type)|angle/i)
  const camera = take(/运镜|镜头运动|摄影机|camera|movement/i)
  const dialogue = take(/台词|对白|对话|旁白|独白|dialog|voice.?over/i)
  const sound = take(/声音|音效|音乐|声效|配乐|环境音|音响|audio|sound|sfx|bgm/i)
  const group = take(/归入|归属|第几[段条]|分组|^段落|^条目|group|clip|sequence/i)
  const action = take(/表演|动作|画面|内容|描述|招式|action|visual|description/i)
  return {
    no: no || String(index + 1), framing, camera, duration: time?.value || '', action, dialogue, sound, group,
    extras: fields,
    seconds: ms == null ? null : ms / 1000,
    start: startMs == null ? null : startMs / 1000,
    end: startMs == null || ms == null ? null : (startMs + ms) / 1000
  }
}

export function formatStoryboard(project: Pick<StoryboardProject, 'shots'>): FormattedStoryboard {
  let durationCount = 0
  // Keep integer milliseconds between cuts. An unknown duration breaks all following absolute timecodes.
  let elapsed: number | null = 0
  const shots = project.shots.map((raw, i) => {
    const shot = formatShot(raw, i, elapsed)
    if (shot.seconds != null) durationCount++
    elapsed = shot.end == null ? null : Math.round(shot.end * 1000)
    return shot
  })
  return { shots, totalSeconds: shots[shots.length - 1]?.end ?? null, durationCount }
}

function summary(p: StoryboardProject, board: FormattedStoryboard): string {
  const count = board.shots.length
  const length = board.totalSeconds == null
    ? board.durationCount ? board.durationCount + ' 镜已标时长' : ''
    : '预计 ' + formatTimecode(board.totalSeconds)
  return [p.targetModel, p.ratio, count ? count + ' 个镜头' : '', length].filter(Boolean).join('   /   ')
}

function timing(shot: FormattedShot): string {
  return shot.end == null ? '' : formatTimecode(shot.start) + ' – ' + formatTimecode(shot.end)
}

function details(shot: FormattedShot): { label: string; value: string }[] {
  return [
    { label: '对白', value: shot.dialogue },
    { label: '声音', value: shot.sound },
    { label: '分组', value: shot.group },
    ...shot.extras
  ].filter(({ value }) => !!value)
}

function md(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\`*_\[\]~|#]/g, '\\$&').replace(/\r?\n/g, '  \n')
}

export function shotMarkdown(shot: FormattedShot): string {
  const meta = [shot.framing, shot.camera, shot.duration].filter(Boolean).map(md)
  return [
    '### 镜号 ' + md(shot.no) + (timing(shot) ? ' · ' + timing(shot) : ''),
    meta.join(' · '),
    md(shot.action),
    ...details(shot).map(({ label, value }) => '**' + md(label) + '**　' + md(value))
  ].filter(Boolean).join('\n\n')
}

export function storyboardMarkdown(p: StoryboardProject): string {
  const board = formatStoryboard(p)
  return [
    '# ' + md(p.title || '未命名分镜'),
    md(summary(p, board)),
    board.shots.length ? board.shots.map(shotMarkdown).join('\n\n---\n\n') : md(p.output || p.script)
  ].filter(Boolean).join('\n\n') + '\n'
}

function html(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

const printStyles = `
  :root { --ink:#1d2330; --muted:#586473; --rule:#cdd1d7; --accent:#4646a1 }
  * { box-sizing:border-box }
  body { margin:0; color:var(--ink); background:#ececeb; font:15px/1.75 "PingFang SC","Microsoft YaHei",system-ui,sans-serif }
  main { margin:3vw auto; max-width:970px; padding:clamp(20px,5vw,68px); background:#fffefa; overflow-wrap:anywhere }
  header { border-top:3px solid var(--ink); padding:16px 0 24px; break-after:avoid }
  header div,aside,footer { font:600 12px/1.5 ui-monospace,Consolas,monospace; font-variant-numeric:tabular-nums }
  header div,footer { display:flex; justify-content:space-between; color:var(--accent); letter-spacing:.12em }
  h1 { margin:20px 0 10px; font:700 clamp(26px,4vw,40px)/1.32 "Songti SC",SimSun,serif }
  p { margin:0; white-space:pre-wrap }
  header p { font-size:13px; color:var(--muted); font-variant-numeric:tabular-nums }
  article { border-top:1px solid var(--rule); display:grid; grid-template-columns:minmax(146px,21%) minmax(0,1fr); gap:20px; padding:23px 0; break-inside:avoid }
  aside { color:var(--muted); font-weight:400 }
  svg { display:block; width:116px; height:4px; margin-top:12px; color:var(--accent) }
  h2 { font:600 23px/1.18 ui-monospace,Consolas,monospace; margin:0 0 8px; color:var(--accent) }
  h2 small { font-size:11px; vertical-align:middle; letter-spacing:.07em }
  strong { font-size:14px; display:block; margin:0 0 5px; white-space:pre-wrap }
  dl { margin:0; font-size:14px }
  dl div { display:grid; grid-template-columns:5.5em minmax(0,1fr); gap:12px; margin-top:10px }
  dt { color:var(--muted); font-size:.92em }
  dd { margin:0; white-space:pre-wrap }
  .voice dd { color:var(--accent); font-weight:600 }
  footer { border-top:1px solid var(--ink); padding-top:13px; color:var(--muted); margin-top:16px }
  @media screen and (max-width:560px) {
    main { margin:0 }
    article { grid-template-columns:1fr; gap:10px }
    aside { display:flex; align-items:center; justify-content:space-between; gap:10px }
    svg { display:none }
    h2 { margin:0 }
  }
  @page { size:A4; margin:16mm 17mm }
  @media print {
    body,main { margin:0; padding:0; max-width:none; background:white; font-size:10.5pt; line-height:1.58 }
    header { padding:8pt 0 11pt }
    h1 { margin:10pt 0 5pt; font-size:23pt }
    article { padding:10pt 0; grid-template-columns:38mm minmax(0,1fr); gap:5mm }
    article:last-of-type { break-after:avoid }
    aside { font-size:8pt }
    dl,strong { font-size:10pt }
    dl div { margin-top:4pt }
    p,dd { widows:2; orphans:2 }
  }
`

function timeMarker(shot: FormattedShot, total: number | null): string {
  if (shot.start == null || shot.seconds == null || !total) return ''
  const start = (shot.start / total * 100).toFixed(3)
  const width = (shot.seconds / total * 100).toFixed(3)
  return '<svg aria-hidden="true"><rect width="100%" height="4" fill="#e8e9ef"/>' +
    '<rect x="' + start + '%" width="' + width + '%" height="4" fill="currentColor"/></svg>'
}

/** Standalone, offline, script-free. Never interpolate raw model Markdown or the project JSON. */
export function storyboardHtml(p: StoryboardProject): string {
  const board = formatStoryboard(p)
  const title = html(p.title || '未命名分镜')
  const cards = board.shots.map(shot => {
    const meta = [shot.framing, shot.camera, shot.duration].filter(Boolean).join('   ·   ')
    const notes = details(shot).map(({ label, value }) =>
      (label === '对白' ? '<div class="voice">' : '<div>') + '<dt>' + html(label) + '</dt><dd>' + html(value) + '</dd></div>'
    ).join('')
    return '<article><aside><h2><small>CUT</small> ' + html(shot.no) + '</h2>' + timing(shot) +
      timeMarker(shot, board.totalSeconds) + '</aside><section>' +
      (meta ? '<strong>' + html(meta) + '</strong>' : '') +
      (shot.action ? '<p>' + html(shot.action) + '</p>' : '') +
      (notes ? '<dl>' + notes + '</dl>' : '') + '</section></article>'
  })
  return [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>' + title + ' · 分镜稿</title><style>' + printStyles + '</style></head><body><main>',
    '<header><div><span>YUMECHAT</span><span>STORYBOARD</span></div><h1>' + title + '</h1>',
    '<p>' + html(summary(p, board)) + '</p></header>',
    cards.length ? cards.join('\n') : '<p>' + html(p.output || p.script) + '</p>',
    '<footer><span>分镜稿</span><span>YUMECHAT</span></footer></main></body></html>'
  ].join('\n')
}

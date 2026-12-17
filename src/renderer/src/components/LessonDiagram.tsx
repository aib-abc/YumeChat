import React from 'react'
import { interval, motion, type Scene, type Subject } from '../lib/lessons'

const n = (v: number) => String(Math.round(v * 100) / 100).replace('-', '−')
const tick = (i: number) => 46 + (i + 2) * 59
const colors = { hot: 'var(--lesson-pink)', cool: 'var(--lesson-blue)', ink: 'var(--ink)', pale: 'var(--line-2)' }
const { hot, cool, ink, pale } = colors

function Coverage({ scene }: { scene: Scene }) {
  const { s, x } = scene
  const { u, inside, possible } = interval(scene)
  const start = tick(x)
  const end = tick(x + 2)
  const dot = tick(s)
  const pos = Math.min(440, Math.max(64, dot))
  const status = inside ? '已覆盖' : possible ? '还可移动窗口' : '超出可行范围'
  return <svg viewBox="0 0 504 268" role="img" aria-label={'目标 ' + n(s) + '，' + status} className="lesson-figure">
    <text x="22" y="28" textAnchor="start" className="figure-caption">滑动区间</text>
    <text x="479" y="28" textAnchor="end" className="figure-caption">{status}</text>
    <rect x={start} y="94" width={end-start} height="65" rx="10" fill="var(--a2)" fillOpacity=".23" stroke={cool} strokeWidth="2"/>
    <path d="M24 133H484m-6 -5 6 5-6 5" stroke={ink} fill="none" strokeWidth="1.7"/>
    {Array.from({length: 36}, (_, i) => <path key={i} d={'M' + tick(i / 5 - 2) + ' 133v' + (i % 5 ? 4 : 8)} stroke={ink}/>)}
    {[-2,-1,0,1,2,3,4,5].map(k => <text key={k} x={tick(k)} y="177">{n(k)}</text>)}
    <text x={start + 59} y="116" fill={cool} className="figure-num">[{n(x)}, {n(x + 2)}]</text>
    {[start, end].map(point => <circle key={point} cx={point} cy="133" r="5.7" fill={cool}/>)}
    <path d={'M' + dot + ' 75V201'} stroke={hot} strokeDasharray="4 5" strokeWidth="2"/>
    <rect x={pos - 44} y="45" width="88" height="31" rx="15" fill="var(--a1-dim)" stroke={hot} strokeWidth="1.5"/>
    <text x={pos} y="66" className="figure-num">s = {n(s)}</text>
    <circle cx={dot} cy="133" r="8.5" stroke={ink} strokeWidth="2" fill="var(--a1)"/>
    <path d={'M' + tick(-1) + ' 202H' + tick(4)} stroke={cool} strokeWidth="6" strokeLinecap="round"/>
    {[-1, 4].map(k => <circle key={k} cx={tick(k)} cy="202" r="6" fill={cool}/>)}
    <text x="252" y="235">全部窗口的并集 [−1, 4]　·　u = {n(u)}</text>
  </svg>
}

function Curve({ scene }: { scene: Scene }) {
  const { u } = interval(scene)
  const lo = Math.min(-0.36, u - 0.12)
  const hi = Math.max(2.24, u + 0.08)
  const line = (d: number) => 1 + Math.expm1(2) * d / 2
  const bottom = Math.min(-0.7, line(lo))
  const top = Math.exp(hi)
  const px = (d: number) => 30 + 307 * (d - lo) / (hi - lo)
  const py = (v: number) => 209 - 155 * (v - bottom) / (top - bottom)
  const point = (d: number) => px(d) + ',' + py(Math.exp(d))
  const curve = Array.from({length: 90}, (_, i) => point(lo + i * (hi - lo) / 89)).join(' ')
  return <svg viewBox="0 0 368 268" role="img" aria-label={'u = ' + n(u) + ' 时的函数高度比较'} className="lesson-figure">
    <text x="22" y="28" textAnchor="start" className="figure-caption">函数高度</text>
    <text x="260" y="28" fill={cool}>直线</text><text x="319" y="28" fill={hot}>指数</text>
    <path d={'M24 ' + py(0) + 'H346M' + px(0) + ' 48V213'} stroke={ink} opacity=".65" fill="none"/>
    <polygon points={Array.from({length: 40}, (_, i) => point(2 * i / 39)).join(' ')} fill="var(--a2)" opacity=".26"/>
    <polyline points={curve} fill="none" stroke={hot} strokeWidth="3.2" strokeLinejoin="round"/>
    <line x1={px(lo)} y1={py(line(lo))} x2={px(hi)} y2={py(line(hi))} stroke={cool} strokeWidth="3.2"/>
    {[0, 2].map(v => <g key={v}>
      <circle cx={px(v)} cy={py(line(v))} r="4" fill={ink}/>
      <text x={px(v)} y="226">{v}</text>
    </g>)}
    <path d={'M' + px(u) + ' 47V210'} stroke={ink} strokeDasharray="4 5"/>
    <circle cx={px(u)} cy={py(line(u))} r="6" fill={cool}/>
    <circle cx={px(u)} cy={py(Math.exp(u))} r="4.5" fill={hot}/>
    <text x="184" y="252" className="figure-num">{n(line(u))}　{u === 0 || u === 2 ? '=' : line(u) > Math.exp(u) ? '>' : '<'}　{n(Math.exp(u))}</text>
  </svg>
}

function Arrow({ x, velocity, y, color }: { x: number; velocity: number; y: number; color: string }) {
  const dx = velocity * 43
  const end = x + dx
  if (Math.abs(velocity) < 0.01) return <circle cx={x} cy={y} r="4" fill={color} />
  const wing = -Math.sign(velocity) * Math.min(8, Math.abs(dx))
  return <path d={'M' + x + ' ' + y + 'h' + dx + 'M' + end + ' ' + y + 'l' + wing + ' -5M' + end + ' ' + y + 'l' + wing + ' 5'}
    fill="none" stroke={color} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"/>
}

function Blocks({ scene }: { scene: Scene }) {
  const { B, A, P, vA, vB, vP, relative, gap } = motion(scene.t)
  const left = 102 + B * 142
  const right = 102 + A * 142
  const board = 35 + P * 142
  return <svg viewBox="0 0 504 268" role="img" aria-label={'两块间距 ' + n(gap * 100) + ' 厘米'} className="lesson-figure">
    <text x="22" y="28" textAnchor="start" className="figure-caption">相对运动</text>
    <text x="479" y="28" textAnchor="end" className="figure-caption">间距 {n(gap * 100)} cm</text>
    <line x1="21" x2="483" y1="179" y2="179" stroke={ink} strokeWidth="2"/>
    {Array.from({length: 29}, (_, i) => <path key={i} d={'M' + (31+i*16) + ' 179l-8 8'} stroke={pale} strokeWidth="2"/>)}
    <rect x={board} y="145" width="404" height="33" stroke={ink} rx="6" strokeWidth="2" fill="var(--a3)" fillOpacity=".72"/>
    {Array.from({length: 26}, (_, i) => <path key={i} d={'M' + (board + 12 + i * 15) + ' 145v' + (i%5?6:11)} stroke={ink}/>)}
    <text x={board + 202} y="170" className="figure-num" fill="var(--lesson-block-ink)">P</text>
    {([['B', left - 53, 'var(--a2)'], ['A', right, 'var(--a1)']] as const).map(([name, x, fill]) => <g key={name}>
      <rect x={x} y="96" width="53" height="48" stroke={ink} strokeWidth="2" rx="7" fill={fill}/>
      <text x={x+26.5} y="126" className="figure-num" fill="var(--lesson-block-ink)">{name}</text>
    </g>)}
    <Arrow x={left-26.5} velocity={vB} y={60} color={cool}/>
    <Arrow x={right+26.5} velocity={vA} y={82} color={hot}/>
    <Arrow x={board+202} velocity={vP} y={199} color={ink}/>
    <text x="252" y="236" className="figure-num">A 相对 P　{n(relative)} m/s</text>
  </svg>
}

function Speeds({ scene }: { scene: Scene }) {
  const now = motion(scene.t)
  const px = (t: number) => 40 + 423 * t
  const py = (v: number) => 131 - 25 * v
  const lines = [['vP', ink, 6], ['vB', cool, 3], ['vA', hot, 3]] as const
  return <svg viewBox="0 0 368 268" role="img" className="lesson-figure" aria-label="速度随时间变化，单位米每秒">
    <text x="22" y="28" textAnchor="start" className="figure-caption">速度 / m·s⁻¹</text>
    {[-3,0,3].map(v => <g key={v}>
      <line x1="40" x2="341" y1={py(v)} y2={py(v)} stroke={v ? pale : ink}/>
      <text x="22" y={py(v)+5}>{n(v)}</text>
    </g>)}
    {[0, 0.2, 0.4, 0.6, 0.7].map(t => <g key={t}>
      <line x1={px(t)} x2={px(t)} y1="48" y2="215" stroke={pale} />
      <text x={px(t)} y="232">{n(t)}</text>
    </g>)}
    <line x1={px(scene.t)} x2={px(scene.t)} y1="46" y2="213" stroke={ink} strokeDasharray="4 4"/>
    {lines.map(([key, color, width], i) => <g key={key}>
      <polyline points={[0, 0.4, 0.7].map(t => px(t) + ',' + py(motion(t)[key])).join(' ')} fill="none" stroke={color} strokeWidth={width} strokeLinejoin="round"/>
      <circle cx={px(scene.t)} cy={py(now[key])} r={width / 2 + 3} fill={color} />
      <text x={66 + 118*i} y="256" fill={color}>{key.slice(-1)} {n(now[key])}</text>
    </g>)}
    <text x="317" y="28">t / s</text>
  </svg>
}

export default function LessonDiagram({ subject, scene }: { subject: Subject; scene: Scene }) {
  return <div className="lesson-diagrams">
    {subject === 'math' ? <><Coverage scene={scene}/><Curve scene={scene}/></> : <><Blocks scene={scene}/><Speeds scene={scene}/></>}
  </div>
}

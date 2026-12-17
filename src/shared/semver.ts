/** 简单的 semver 比较（含 -alpha.N / -rc.N 预发布号）：a > b 返回正数。主进程与界面共用 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): { nums: number[]; pre: string[] } => {
    const s = String(v || '').trim().replace(/^v/, '')
    const dash = s.indexOf('-')
    const main = dash >= 0 ? s.slice(0, dash) : s
    const pre = dash >= 0 ? s.slice(dash + 1) : ''
    return { nums: main.split('.').map((x) => Number(x) || 0), pre: pre ? pre.split('.') : [] }
  }
  const A = parse(a)
  const B = parse(b)
  for (let i = 0; i < 3; i++) {
    const d = (A.nums[i] || 0) - (B.nums[i] || 0)
    if (d) return d
  }
  // 1.0.0 > 1.0.0-rc.1
  if (!A.pre.length || !B.pre.length) return A.pre.length ? -1 : B.pre.length ? 1 : 0
  for (let i = 0; i < Math.max(A.pre.length, B.pre.length); i++) {
    const x = A.pre[i]
    const y = B.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = Number(x)
    const ny = Number(y)
    if (!Number.isNaN(nx) && !Number.isNaN(ny)) {
      if (nx !== ny) return nx - ny
    } else if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

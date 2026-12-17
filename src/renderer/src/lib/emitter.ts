type Handler<T> = (payload: T) => void

export class Emitter<T> {
  private handlers = new Set<Handler<T>>()

  on(h: Handler<T>): () => void {
    this.handlers.add(h)
    return () => this.handlers.delete(h)
  }

  emit(payload: T): void {
    for (const h of Array.from(this.handlers)) {
      try {
        h(payload)
      } catch (e) {
        console.error('[emitter]', e)
      }
    }
  }

  get size(): number {
    return this.handlers.size
  }
}

export function uid(prefix = ''): string {
  const s = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)
  return prefix ? prefix + '-' + s : s
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

export function fmtTime(sec: number): string {
  if (!isFinite(sec) || sec <= 0) return "0''"
  return Math.max(1, Math.round(sec)) + "''"
}

export function fmtClock(ts: number): string {
  const d = new Date(ts)
  const p = (n: number): string => (n < 10 ? '0' + n : String(n))
  return p(d.getHours()) + ':' + p(d.getMinutes())
}

export function fmtDay(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const same = d.toDateString() === now.toDateString()
  if (same) return '今天'
  const y = new Date(now.getTime() - 86400000)
  if (d.toDateString() === y.toDateString()) return '昨天'
  return d.getMonth() + 1 + '月' + d.getDate() + '日'
}

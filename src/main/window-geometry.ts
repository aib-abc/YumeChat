import type { Display, Rectangle } from 'electron'

/** Integer DIP coordinates that also map to whole physical pixels. On Windows,
 * fractional pixel edges can make setBounds enlarge a frameless surface by a
 * pixel on every move (150% needs a 2 DIP grid; 125%/175% need 4 DIP).
 * Unusual custom scales fall back to 1 DIP instead of visibly coarse jumps.
 */
export function nativeDipGrid(display: Pick<Display, 'scaleFactor'>): number {
  const scale = display.scaleFactor
  if (!Number.isFinite(scale) || scale <= 0) return 1
  for (let step = 1; step <= 10; step++) {
    if (Math.abs(scale * step - Math.round(scale * step)) < 0.0001) return step
  }
  return 1
}

export function snapWindowPosition<T extends Rectangle>(bounds: T, display: Pick<Display, 'bounds' | 'scaleFactor'>): T {
  const grid = nativeDipGrid(display)
  return {
    ...bounds,
    x: display.bounds.x + Math.round((bounds.x - display.bounds.x) / grid) * grid,
    y: display.bounds.y + Math.round((bounds.y - display.bounds.y) / grid) * grid
  }
}

export function sameWindowBounds(a: Rectangle | null, b: Rectangle): boolean {
  return !!a && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

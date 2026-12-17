/**
 * 「内置 Harness 是否已经解压就绪」的闸门。
 *
 * 首次启动时，安装包里带的 Harness 要在后台解压（几百 MB、几万个小文件）。
 * 这段时间里如果用户立刻发起 Agent / 教学任务，运行时管理器要先等它，
 * 否则会退回本机一份旧的源码 checkout（或者直接报「未检测到运行时」）。
 *
 * 单独成文件：runtime.ts 和 updater.ts 都要用它，放在任一边都会循环引用。
 */
let pending: Promise<void> | null = null
let release: (() => void) | null = null

export function markBundledPreparing(): void {
  if (pending) return
  pending = new Promise<void>((r) => {
    release = r
  })
}

export function markBundledReady(): void {
  release?.()
  release = null
  pending = null
}

/** 正在解压内置 Harness 时等它（最多 maxMs）；没有在解压就立刻返回 */
export async function waitBundledReady(maxMs = 240000): Promise<void> {
  const p = pending
  if (!p) return
  await Promise.race([p, new Promise<void>((r) => setTimeout(r, maxMs))])
}

export function isBundledPreparing(): boolean {
  return !!pending
}

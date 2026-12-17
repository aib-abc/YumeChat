import { app } from 'electron'
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  cancelRuntimeDownload,
  ensureRuntimePart,
  mirrorBase,
  onRuntimeProgress,
  runtimeEntryPath,
  runtimeHome,
  runtimePartDir,
  type RuntimeProgress
} from './fetch-runtime'

/**
 * 运行时按需下载自检：把「取消」和「断点续传」这两条路径真的跑一遍。
 *
 * 之前的验证只覆盖了正常下载（下完 → 解压 → 能用），
 * 取消和续传都是「代码写了但没实测」。这里用本地镜像做一次：
 *   1. 删掉已装的 LaTeX，重新下载，中途取消 → 断言：进度回调有回调、
 *      返回 cancelled、磁盘上留下半截 .part；
 *   2. 立刻再调一次 → 断言：**续传是从半截文件继续的**（第二阶段首个进度值 > 0），
 *      下载完成、解压出入口文件、临时文件被清掉。
 *
 * 命令行：electron . --selftest-runtime（需要 YUKI_RUNTIME_MIRROR 或设置里的 runtimeMirror）
 */

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function partFileSize(): number {
  const dir = join(runtimeHome(), '.download')
  if (!existsSync(dir)) return 0
  try {
    for (const n of readdirSync(dir)) {
      if (n.endsWith('.part')) return statSync(join(dir, n)).size
    }
  } catch {
    /* ignore */
  }
  return 0
}

export async function runRuntimeSelfTest(): Promise<string> {
  const lines: string[] = []
  let pass = 0
  let fail = 0
  const ok = (name: string, cond: boolean, detail = ''): void => {
    if (cond) pass++
    else fail++
    lines.push((cond ? '  OK   ' : '  FAIL ') + name + (detail ? '  [' + detail + ']' : ''))
  }
  const mb = (n: number): string => (n / 1024 / 1024).toFixed(1) + 'MB'

  lines.push('=== 运行时按需下载：取消 / 断点续传 ===')
  const mirror = mirrorBase()
  lines.push('  镜像 = ' + (mirror || '(未配置)'))
  if (!mirror) {
    lines.push('  --- 跳过：没有配置运行时下载源 ---')
    lines.push('RESULT: FAILED（未配置镜像，无法验证）')
    return lines.join(String.fromCharCode(10))
  }

  const part = 'latex' as const
  const totalMB = 247.6
  lines.push('  探测接口 = ' + mirror + '/manifest.json')

  // 先清干净，保证是从零开始下
  rmSync(runtimePartDir(part), { recursive: true, force: true })
  rmSync(join(runtimeHome(), '.download'), { recursive: true, force: true })

  let phase1Max = 0
  const off1 = onRuntimeProgress((p: RuntimeProgress) => {
    if (p.part === part && p.phase === 'downloading') phase1Max = Math.max(phase1Max, p.received)
  })
  const first = ensureRuntimePart(part)
  await sleep(2600)
  const cancelAccepted = cancelRuntimeDownload(part)
  const r1 = await first
  off1()
  const partial1 = partFileSize()

  lines.push('  --- 阶段一：下载 2.6s 后取消 ---')
  ok('进度回调有数据', phase1Max > 0, mb(phase1Max))
  ok('取消接口返回 true', cancelAccepted)
  ok('取消后返回 not-ok 且原因是取消', r1.ok === false && /取消|cancel/i.test(String(r1.error || '')), String(r1.error || ''))
  ok('磁盘上留下半截文件（供续传）', partial1 > 0, mb(partial1))
  ok('半截文件确实没下完', partial1 < totalMB * 1024 * 1024 * 0.98, mb(partial1))
  ok('取消后没有留下“装好了”的假象', !runtimeEntryPath(part))

  lines.push('  --- 阶段二：立刻再跑一次，应当续传 ---')
  let phase2First = -1
  let phase2Last = 0
  const off2 = onRuntimeProgress((p: RuntimeProgress) => {
    if (p.part !== part || p.phase !== 'downloading') return
    if (phase2First < 0) phase2First = p.received
    phase2Last = Math.max(phase2Last, p.received)
  })
  const t0 = Date.now()
  const r2 = await ensureRuntimePart(part)
  const ms = Date.now() - t0
  off2()
  const entry = runtimeEntryPath(part)

  ok('续传后下载完成', r2.ok === true, String(r2.error || ''))
  ok('续传是从半截位置开始的（首个进度 > 0）', phase2First > 0, mb(Math.max(0, phase2First)))
  ok('续传起点与半截文件大小基本一致', Math.abs(phase2First - partial1) < 3 * 1024 * 1024, mb(phase2First) + ' vs ' + mb(partial1))
  ok('这次传输量小于整包（真的省了）', phase2Last - Math.max(0, phase2First) < totalMB * 1024 * 1024 * 0.99, mb(Math.max(0, phase2Last - phase2First)))
  ok('解压后入口文件存在', !!entry && existsSync(entry), entry || '(无)')
  ok('临时 .part 已清理', partFileSize() === 0)
  lines.push(
    '  阶段一：2.6s 下载了 ' + mb(phase1Max) + '（≈ ' + (phase1Max / 1024 / 1024 / 2.6).toFixed(1) + ' MB/s）'
  )
  lines.push(
    '  阶段二：' +
      (ms / 1000).toFixed(1) +
      's 完成（含下载 ' +
      mb(phase2Last - phase2First) +
      ' + 解压；解压几百 MB 小文件才是大头）'
  )

  lines.push('')
  lines.push('通过 ' + pass + ' / ' + (pass + fail))
  lines.push('RESULT: ' + (fail === 0 ? 'ALL PASS' : 'FAILED'))
  return lines.join(String.fromCharCode(10))
}

export function writeRuntimeSelfTest(text: string): void {
  writeFileSync(join(app.getPath('userData'), 'runtime-selftest.txt'), text, 'utf-8')
}

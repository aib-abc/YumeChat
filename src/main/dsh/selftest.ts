import { app } from 'electron'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dshService } from './service'
import { agentWorkspace, resolveRuntime, runtimeRoot } from './resolve'
import { detectEnv, projectDir, teachRoot } from './teach'
import { getSettings } from '../store'

const buffer: string[] = []

function line(s: string): void {
  buffer.push(s)
  try {
    process.stdout.write('[selftest] ' + s + '\n')
  } catch {
    /* GUI 子系统没有 stdout */
  }
}

function writeReport(fails: number): string {
  const p = join(app.getPath('userData'), 'dsh-selftest.txt')
  buffer.push('报告时间：' + new Date().toISOString())
  buffer.push(fails === 0 ? 'RESULT: ALL PASS' : 'RESULT: ' + fails + ' FAILED')
  try {
    writeFileSync(p, buffer.join('\n') + '\n', 'utf-8')
  } catch {
    /* ignore */
  }
  return p
}

export async function runDshSelfTest(): Promise<void> {
  const cfg = getSettings().agent
  let fails = 0
  const check = (name: string, ok: boolean, extra = ''): void => {
    if (!ok) fails++
    line((ok ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  ->  ' + extra : ''))
  }

  line('数据目录：' + app.getPath('userData'))
  line('托管运行时目录：' + runtimeRoot())
  line('是否打包运行：' + app.isPackaged)
  line(
    'provider=' + JSON.stringify(cfg.dshProvider) + '  model=' + JSON.stringify(cfg.dshModel) + '  effort=' + JSON.stringify(cfg.dshReasoningEffort)
  )

  const rt = resolveRuntime(cfg.dshPath)
  line('运行时解析：' + rt.message + '（source=' + rt.source + '）')
  line('  dshBin = ' + (rt.dshBin || '(空)'))
  line('  sdk    = ' + (rt.sdkPath || '(空)'))
  line('  patch  = ' + (rt.patches.join(' ; ') || '(空)'))
  check('解析到 dsh 运行时', rt.ok)
  if (!rt.ok) {
    line('提示：到 设置 → DeepSeek Harness 点「一键安装运行时」，或指定 dsh 目录')
    line('报告已写入：' + writeReport(fails))
    return
  }
  check('dsh 入口文件存在', existsSync(rt.dshBin))
  check('SDK 客户端入口存在', existsSync(rt.sdkPath))
  check('找到 sdk-app 补丁', rt.patches.length > 0)

  const st = dshService.status(cfg)
  line('Node 运行时：' + st.nodeKind + ' / ' + st.nodePath)
  line('工作目录：' + st.workspace)
  check('工作目录可用', existsSync(agentWorkspace(cfg.workspace)))

  const t0 = Date.now()
  const r = await dshService.run(cfg, '只回复四个字：连接成功', 'selftest')
  line('任务耗时 ' + (Date.now() - t0) + 'ms，收到 ' + r.events.length + ' 条事件')
  for (const e of r.events.slice(-14)) {
    const raw = e.raw ? JSON.stringify(e.raw).slice(0, 400) : ''
    line('  [' + e.kind + '] ' + String(e.text || '').slice(0, 120) + (raw ? '  RAW=' + raw : ''))
  }
  check('智能体任务执行成功', r.ok, r.error || '')
  check('拿到模型回复', !!r.text, JSON.stringify(r.text.slice(0, 80)))
  check('拿到 sessionId', !!r.sessionId)

  const env = await detectEnv(getSettings().manim, undefined, { autoDownload: false })
  line('Manim 环境：' + env.message)
  line('  python = ' + (env.python || '(未找到)') + '  latex=' + env.latex + '  ffmpeg=' + env.ffmpeg)
  line('教学目录：' + teachRoot())
  line('样例项目目录：' + projectDir('selftest'))

  line('报告已写入：' + writeReport(fails))
}


/**
 * 只验证 DeepSeek Harness 运行时能否拉起并完成 initialize，不做模型请求。
 * 结果写到数据目录的 dsh-start-selftest.txt。
 */
export async function runDshStartSelfTest(): Promise<void> {
  const cfg = getSettings().agent
  const rt = resolveRuntime(cfg.dshPath)
  line('数据目录：' + app.getPath('userData'))
  line('DSH_HOME(启动前) = ' + (process.env.DSH_HOME || '(未设置)'))
  line('运行时解析：' + rt.message + '（source=' + rt.source + '）')
  line('  dshBin = ' + (rt.dshBin || '(空)'))
  let ok = false
  try {
    await dshService.ensureReady(cfg)
    const h = dshService.healthCheck()
    line('运行时就绪：' + JSON.stringify(h))
    ok = h.ok
  } catch (e: any) {
    line('启动失败：' + String(e?.message || e))
  }
  line('DSH_HOME(启动后) = ' + (process.env.DSH_HOME || '(未设置)'))
  buffer.push(ok ? 'RESULT: ALL PASS' : 'RESULT: FAILED')
  try {
    writeFileSync(join(app.getPath('userData'), 'dsh-start-selftest.txt'), buffer.join('\n') + '\n', 'utf-8')
  } catch {
    /* ignore */
  }
  await dshService.dispose().catch(() => undefined)
}

import { app } from 'electron'
import { pathToFileURL } from 'node:url'
import { resolveRuntime } from './resolve'
import { getSettings } from '../store'

/** 直接驱动 HarnessClient，把初始化过程中的原始错误与 stderr 抓出来 */
export async function runClientDiagnose(): Promise<string> {
  const out: string[] = []
  const say = (s: string): void => {
    out.push(s)
  }

  const cfg = getSettings().agent
  say('配置里的 dshPath = ' + JSON.stringify(cfg.dshPath))
  say('app.isPackaged = ' + app.isPackaged)
  say('app.getAppPath() = ' + app.getAppPath())
  const probe = (await import('./resolve')).debugCandidates()
  for (const c of probe) say('候选 ' + c.dir + '  ->  ' + c.result)
  const rt = resolveRuntime(cfg.dshPath)
  say('dshBin = ' + rt.dshBin)
  say('sdk    = ' + rt.sdkPath)
  say('patches= ' + JSON.stringify(rt.patches))
  if (!rt.ok) return out.join('\n')

  const mod: any = await import(pathToFileURL(rt.sdkPath).href)
  say('导出: ' + Object.keys(mod).join(', '))

  const nodeExe = 'C:' + '\\' + 'Program Files' + '\\' + 'nodejs' + '\\' + 'node.exe'
  const cwd = app.getPath('userData')

  const profile = cfg.dshProfile || 'headless'
  const patchArgs: string[] = []
  for (const p of rt.patches) patchArgs.push('--patch', p)
  const args = [rt.dshBin, '--profile', profile, ...patchArgs]
  say('args = ' + JSON.stringify(args))
  say('cwd  = ' + cwd)

  const client = new mod.HarnessClient({
    command: nodeExe,
    args,
    cwd,
    env: { ...(process.env as any), DSH_HOME: app.getPath('userData') + '\\dsh-home' },
    initializeTimeoutMs: 60000
  })

  // 把子进程的原始输出挂出来
  try {
    const child = (client as any).child
    say('初始化前 child = ' + String(child))
  } catch {
    /* ignore */
  }

  try {
    await client.start()
    say('start() OK')
    const ch = (client as any).child
    if (ch) {
      ch.stderr?.on('data', (b: Buffer) => say('[child stderr] ' + b.toString().slice(0, 400)))
      ch.stdout?.on('data', (b: Buffer) => say('[child stdout] ' + b.toString().slice(0, 400)))
      ch.on('exit', (code: number) => say('[child exit] ' + code))
    }
    await client.initialize({})
    say('initialize() OK')
  } catch (e: any) {
    say('失败: ' + String(e?.message || e))
    if (e?.stack) say(String(e.stack).split('\n').slice(0, 6).join('\n'))
    const ch = (client as any).child
    if (ch) {
      say('child exitCode = ' + String(ch.exitCode) + ' killed=' + String(ch.killed))
    }
  } finally {
    try {
      await client.close()
    } catch {
      /* ignore */
    }
  }
  return out.join('\n')
}

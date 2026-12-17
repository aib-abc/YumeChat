import { app } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const out: string[] = []
const say = (s: string): void => {
  out.push(s)
}

async function tryOne(label: string, command: string, env: Record<string, string>): Promise<void> {
  const repo = join('D:', '1deepseek harness', 'deepseek-harness')
  const sdk = join(repo, 'packages', 'sdk', 'client', 'lib', 'index.js')
  const cli = join(repo, 'apps', 'cli', 'lib', 'bin.js')
  const patch = join(repo, 'packages', 'bundle', 'sdk-app', 'cordis.patch.yml')
  const data = app.getPath('userData')
  const mod: any = await import(pathToFileURL(sdk).href)
  const h = new mod.DeepSeekHarness({
    dshBin: cli,
    profile: 'headless',
    patches: [patch],
    processCwd: join(data, 'agent-workspace'),
    initializeTimeoutMs: 45000,
    requestTimeoutMs: 120000,
    env: { ...(process.env as any), ...env }
  })
  const t0 = Date.now()
  try {
    await h.start()
    say(label + ' 握手成功 ' + (Date.now() - t0) + 'ms')
    const r = await h.run('只回复四个字：连接成功')
    say(label + ' 任务完成 ' + (Date.now() - t0) + 'ms -> ' + JSON.stringify(String(r.finalResponse || '').slice(0, 60)))
  } catch (e: any) {
    say(label + ' 失败 ' + (Date.now() - t0) + 'ms: ' + String(e?.message || e).slice(0, 300))
  } finally {
    try {
      await h.close()
    } catch {
      /* ignore */
    }
  }
}

export async function runCompare(): Promise<string> {
  const nodeExe = join('C:', 'Program Files', 'nodejs', 'node.exe')
  say('node.exe 存在: ' + existsSync(nodeExe))
  try {
    await tryOne('[系统 node]', nodeExe, {})
  } catch (e: any) {
    say('[系统 node] 抛错: ' + String(e?.message || e))
  }
  try {
    await tryOne('[electron 当 node]', process.execPath, { ELECTRON_RUN_AS_NODE: '1' })
  } catch (e: any) {
    say('[electron 当 node] 抛错: ' + String(e?.message || e))
  }
  return out.join('\n')
}

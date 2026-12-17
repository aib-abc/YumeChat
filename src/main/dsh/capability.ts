import { app } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export async function runCapabilityProbe(): Promise<string> {
  const out: string[] = []
  const say = (s: string): void => {
    out.push(s)
  }
  say('electron = ' + process.versions.electron)
  say('node = ' + process.versions.node)
  say('chrome = ' + process.versions.chrome)
  say('globalThis.WebSocket = ' + typeof (globalThis as any).WebSocket)
  say('globalThis.fetch = ' + typeof (globalThis as any).fetch)
  try {
    // 用变量路径，避免打包器静态解析这个可选依赖
    const spec = 'w' + 's'
    const m: any = await import(/* @vite-ignore */ spec)
    say('ws 模块 = ' + typeof m.default)
  } catch (e: any) {
    say('ws 模块不可用: ' + String(e?.message || e).slice(0, 80))
  }
  say('app.isPackaged = ' + app.isPackaged)
  say('resourcesPath = ' + (process as any).resourcesPath)
  writeFileSync(join(app.getPath('userData'), 'capability.txt'), out.join('\n'), 'utf-8')
  return out.join('\n')
}

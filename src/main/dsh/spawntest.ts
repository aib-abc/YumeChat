import { app } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 诊断 Electron 主进程能否用管道 stdio 拉起子进程，以及能否以 Node 模式运行 electron 自身。
 * 用法：electron.exe . --selftest-spawn
 */
export async function runSpawnSelfTest(): Promise<string> {
  const out: string[] = []
  const say = (s: string): void => {
    out.push(s)
  }

  const nodeExe = 'C:' + '\\' + 'Program Files' + '\\' + 'nodejs' + '\\' + 'node.exe'
  say('node.exe 存在: ' + existsSync(nodeExe))
  say('process.execPath = ' + process.execPath)

  const trySpawn = (label: string, cmd: string, args: string[], env: Record<string, string>): Promise<void> => {
    return new Promise((done) => {
      let stdout = ''
      let stderr = ''
      let child
      const t0 = Date.now()
      try {
        child = spawn(cmd, args, { env: { ...(process.env as any), ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
      } catch (e: any) {
        say(label + ' -> spawn 抛异常: ' + String(e?.message || e))
        done()
        return
      }
      child.stdout?.on('data', (b: Buffer) => (stdout += b.toString()))
      child.stderr?.on('data', (b: Buffer) => (stderr += b.toString()))
      child.on('error', (e) => {
        say(label + ' -> error 事件: ' + e.message)
        done()
      })
      const timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
        say(label + ' -> 15s 超时（没有退出）')
        done()
      }, 15000)
      child.on('close', (code) => {
        clearTimeout(timer)
        say(
          label + ' -> code=' + code + ' ' + (Date.now() - t0) + 'ms  stdout=' + JSON.stringify(stdout.trim().slice(0, 120)) + ' stderr=' + JSON.stringify(stderr.trim().slice(0, 200))
        )
        done()
      })
    })
  }

  await trySpawn('系统 node + 管道 stdio', nodeExe, ['-e', 'console.log(42)'], {})
  await trySpawn('electron 以 Node 模式运行', process.execPath, ['-e', 'console.log(43)'], { ELECTRON_RUN_AS_NODE: '1' })

  const cli = 'D:' + '\\' + '1deepseek harness' + '\\' + 'deepseek-harness' + '\\' + 'apps' + '\\' + 'cli' + '\\' + 'lib' + '\\' + 'bin.js'
  await trySpawn('两者组合跑 dsh --version', nodeExe, [cli, '--version'], {})

  return out.join('\n')
}

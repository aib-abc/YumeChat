import { app } from 'electron'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * 找一个能跑 dsh 的 Node。
 *
 * 优先级：应用内置的 node.exe → 用户指定 → 系统安装 → electron 以 Node 模式。
 * 内置的排最前，是为了打包后**不依赖用户机器上装没装 Node**。
 */
export function findNode(): { path: string; kind: 'bundled' | 'system' | 'electron' } {
  const win = process.platform === 'win32'
  const exe = win ? 'node.exe' : 'node'
  const bundled = [
    join(process.resourcesPath || '', 'runtime', 'node', exe),
    join(app.getAppPath(), 'runtime', 'node', exe),
    join(app.getAppPath(), '..', 'runtime', 'node', exe)
  ]
  for (const p of bundled) {
    if (p && existsSync(p)) return { path: p, kind: 'bundled' }
  }
  const candidates = [
    process.env.DSH_NODE_PATH || '',
    win ? join('C:', 'Program Files', 'nodejs', 'node.exe') : '/usr/local/bin/node',
    win ? join('C:', 'Program Files (x86)', 'nodejs', 'node.exe') : '/usr/bin/node'
  ]
  for (const c of candidates) if (c && existsSync(c)) return { path: c, kind: 'system' }
  return { path: process.execPath, kind: 'electron' }
}

export interface NpmCommand {
  /** 可执行文件 */
  cmd: string
  /** 放在 npm 自己参数前面的参数（直接跑 npm-cli.js 时是它的路径） */
  pre: string[]
  /** 需要 shell（PATH 里的 npm.cmd） */
  shell: boolean
  /** 子进程环境：PATH 最前面是这个 node 的目录，安装脚本里的 `node xxx` 才会用同一个 node */
  env: Record<string, string>
  label: string
}

function prependPath(env: Record<string, string>, dir: string): Record<string, string> {
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH'
  return { ...env, [key]: dir + (process.platform === 'win32' ? ';' : ':') + (env[key] || '') }
}

/**
 * 找 npm。
 *
 * 软件自带 npm（runtime/node/node_modules/npm），配合内置 node 使用：
 * 用户机器上没装 Node.js 也能更新 Harness。找不到时才用系统的 npm。
 */
export function findNpm(): NpmCommand {
  const base: Record<string, string> = { ...(process.env as Record<string, string>) }
  const node = findNode()
  if (node.kind !== 'electron') {
    const nodeDir = dirname(node.path)
    const cli = join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
    if (existsSync(cli)) {
      return { cmd: node.path, pre: [cli], shell: false, env: prependPath(base, nodeDir), label: node.kind === 'bundled' ? '内置 npm' : '系统 npm' }
    }
  }
  if (process.platform === 'win32') {
    const sysDir = join('C:', 'Program Files', 'nodejs')
    const sysCli = join(sysDir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
    // 系统 npm 配系统 node（版本配套）；安装脚本里的 node 也用它
    if (existsSync(sysCli) && existsSync(join(sysDir, 'node.exe'))) {
      return { cmd: join(sysDir, 'node.exe'), pre: [sysCli], shell: false, env: prependPath(base, sysDir), label: '系统 npm' }
    }
  }
  // 最后才走 PATH 里的 npm（Windows 上是 npm.cmd，需要 shell）
  return { cmd: process.platform === 'win32' ? 'npm.cmd' : 'npm', pre: [], shell: process.platform === 'win32', env: base, label: 'PATH 中的 npm' }
}

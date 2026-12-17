import { spawn } from 'node:child_process'
import { installedPlugins, SDK_PROFILE } from './profile'
import { resolveRuntime } from './resolve'
import { findNode } from './node-bin'

export interface PluginOpResult {
  ok: boolean
  message: string
  plugins: string[]
}

/**
 * 用官方 `dsh plugin` 命令管理 profile 的插件。
 * 它内部转发给 pnpm，在 profile 目录里装/卸依赖，所以和 DSH Web GUI
 * 用的是同一套机制，装的插件两边都能用。
 */
function runDsh(
  cliBin: string,
  args: string[],
  onLine?: (s: string) => void
): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    let out = ''
    let child
    try {
      // 以前直接用 process.execPath：在 Electron 主进程里那是 YumeChat.exe 本身，
      // 不带 ELECTRON_RUN_AS_NODE 就会再开一个软件窗口而不是跑 dsh。改用和运行时同一个 node。
      const node = findNode()
      const env: Record<string, string> = { ...(process.env as Record<string, string>) }
      if (node.kind === 'electron') env.ELECTRON_RUN_AS_NODE = '1'
      child = spawn(node.path, [cliBin, ...args], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      })
    } catch (e: any) {
      done({ code: -1, out: String(e?.message || e) })
      return
    }
    const feed = (b: Buffer): void => {
      const s = b.toString('utf-8')
      out += s
      if (out.length > 40000) out = out.slice(-40000)
      if (onLine) for (const l of s.split(/\r?\n/)) if (l.trim()) onLine(l.trim().slice(0, 200))
    }
    child.stdout?.on('data', feed)
    child.stderr?.on('data', feed)
    child.on('error', (e) => done({ code: -1, out: String(e.message) }))
    child.on('close', (code) => done({ code: code ?? -1, out }))
  })
}

export async function listPlugins(profile = SDK_PROFILE): Promise<PluginOpResult> {
  const pkgs = installedPlugins(profile)
  return { ok: true, message: profile + ' 已装 ' + pkgs.length + ' 个包', plugins: pkgs }
}

export async function addPlugin(
  name: string,
  profile = SDK_PROFILE,
  onLine?: (s: string) => void
): Promise<PluginOpResult> {
  const pkg = name.trim()
  if (!pkg) return { ok: false, message: '请填写插件包名', plugins: installedPlugins(profile) }
  const rt = resolveRuntime()
  if (!rt.ok) return { ok: false, message: '运行时不可用：' + rt.message, plugins: installedPlugins(profile) }
  onLine?.('dsh plugin --profile ' + profile + ' add ' + pkg)
  const r = await runDsh(rt.dshBin, ['plugin', '--profile', profile, 'add', pkg], onLine)
  return {
    ok: r.code === 0,
    message: r.code === 0 ? '已安装 ' + pkg + '，重启运行时后生效' : '安装失败（退出码 ' + r.code + '）：' + r.out.slice(-600),
    plugins: installedPlugins(profile)
  }
}

export async function removePlugin(
  name: string,
  profile = SDK_PROFILE,
  onLine?: (s: string) => void
): Promise<PluginOpResult> {
  const pkg = name.trim()
  const rt = resolveRuntime()
  if (!rt.ok) return { ok: false, message: '运行时不可用：' + rt.message, plugins: installedPlugins(profile) }
  onLine?.('dsh plugin --profile ' + profile + ' remove ' + pkg)
  const r = await runDsh(rt.dshBin, ['plugin', '--profile', profile, 'remove', pkg], onLine)
  return {
    ok: r.code === 0,
    message: r.code === 0 ? '已卸载 ' + pkg : '卸载失败（退出码 ' + r.code + '）：' + r.out.slice(-600),
    plugins: installedPlugins(profile)
  }
}

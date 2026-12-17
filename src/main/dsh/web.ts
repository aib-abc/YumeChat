import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { linkCapableDir } from '../util'
import { agentWorkspace, resolveRuntime } from './resolve'
import { findNode } from './node-bin'
import { waitBundledReady } from './bundle-gate'
import { dshChildEnv, prepareDshHome } from './runtime'
import { onVersionSwitched } from './updater'
import type { AgentConfig, DshWebState } from '../../shared/types'

/**
 * 内嵌的 DeepSeek Harness 官方界面（dsh web）。
 *
 * 为什么嵌官方界面，而不是只在 YumeChat 里一个个仿做：
 *   - 官方 SDK 协议只有 initialize / session/prompt / shutdown 三个方法，
 *     插件页、Agent 预设（标准 / PTC / 极简 / 创造）、目标、计划模式、终端、自动化任务、
 *     语音输入、智能体团队……这些都只在 Web 界面那套 API 里，SDK 根本够不着；
 *   - Harness 每次更新都会加功能和标签：内嵌官方界面后，Harness 一更新，YumeChat 里看到的就是新界面，不用等 YumeChat 发版。
 *
 * 和运行时共用同一个 DSH_HOME：API Key、模型设置、会话记录两边互通。
 * 只监听 127.0.0.1；官方界面自带一次性令牌 → HttpOnly + SameSite=Strict 的 Cookie，
 * 所以界面里必须用 <webview>（独立的顶层页面）来嵌，普通 iframe 带不上这个 Cookie。
 */

export type { DshWebState }

const state: DshWebState = { phase: 'stopped', url: '', origin: '', port: 0, version: '', error: '', log: [], startedAt: 0 }
let proc: ChildProcess | null = null
let starting: Promise<DshWebState> | null = null
let lastCfg: AgentConfig | null = null
const listeners = new Set<(s: DshWebState) => void>()

export function onDshWebState(fn: (s: DshWebState) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function emit(): void {
  const snap = dshWebState()
  for (const fn of Array.from(listeners)) {
    try {
      fn(snap)
    } catch {
      /* ignore */
    }
  }
}

export function dshWebState(): DshWebState {
  return { ...state, log: state.log.slice() }
}

function log(line: string): void {
  const t = line.trim()
  if (!t) return
  state.log.push(t.slice(0, 300))
  if (state.log.length > 80) state.log.splice(0, state.log.length - 80)
}

function memoFile(): string {
  return join(linkCapableDir(), 'dsh-web.json')
}

function rememberedPort(): number {
  try {
    const p = Number(JSON.parse(readFileSync(memoFile(), 'utf-8')).port)
    return p > 1024 && p < 65535 ? p : 0
  } catch {
    return 0
  }
}

function rememberPort(port: number): void {
  try {
    writeFileSync(memoFile(), JSON.stringify({ port }), 'utf-8')
  } catch {
    /* ignore */
  }
}

function portFree(port: number): Promise<boolean> {
  return new Promise((done) => {
    const srv = createServer()
    srv.once('error', () => done(false))
    srv.once('listening', () => srv.close(() => done(true)))
    srv.listen(port, '127.0.0.1')
  })
}

/**
 * 端口尽量固定：官方界面把「上次打开的会话、侧栏宽度」等记在 localStorage 里，
 * 而 localStorage 按「协议 + 主机 + 端口」区分，端口一变这些就全丢了。
 */
async function pickPort(preferred: number): Promise<number> {
  const tries = [preferred, rememberedPort(), 47380, 47381, 47382, 47383, 47384, 47385].filter((p, i, a) => p > 0 && a.indexOf(p) === i)
  for (const p of tries) if (await portFree(p)) return p
  return 0
}

function killTree(pid: number | undefined): void {
  if (!pid) return
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15000 })
    else process.kill(pid, 'SIGTERM')
  } catch {
    /* ignore */
  }
}

export async function startDshWeb(cfg: AgentConfig): Promise<DshWebState> {
  lastCfg = cfg
  if (state.phase === 'running' && proc && proc.exitCode === null) return dshWebState()
  if (starting) return starting
  starting = (async () => {
    state.phase = 'starting'
    state.error = ''
    state.url = ''
    state.origin = ''
    state.startedAt = Date.now()
    state.log = []
    emit()
    try {
      await waitBundledReady()
      const rt = resolveRuntime(cfg.dshPath)
      if (!rt.ok) throw new Error(rt.message + '（到「Agent → Harness」安装或等待内置版本准备好）')
      state.version = rt.version
      const node = findNode()
      const home = prepareDshHome()
      const env = dshChildEnv(rt, node.kind, home)
      const port = await pickPort(Number(cfg.dshWebPort) || 0)
      const args = [rt.dshBin, 'web', '--no-open', '--host', '127.0.0.1', '--port', String(port)]
      log('启动：dsh web（' + rt.message + '，端口 ' + (port || '自动') + '）')
      const p = spawn(node.path, args, { cwd: agentWorkspace(cfg.workspace), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      proc = p
      const url = await new Promise<string>((resolve, reject) => {
        let buf = ''
        const timer = setTimeout(() => reject(new Error('官方界面启动超时（120 秒）')), 120000)
        const onData = (b: Buffer): void => {
          const s = b.toString('utf-8')
          buf = (buf + s).slice(-8000)
          for (const l of s.split(/\r?\n/)) log(l)
          const m = /dsh web:\s*(https?:\/\/\S+)/.exec(buf)
          if (m) {
            clearTimeout(timer)
            resolve(m[1])
          }
        }
        p.stdout?.on('data', onData)
        p.stderr?.on('data', onData)
        p.once('error', (e) => {
          clearTimeout(timer)
          reject(e)
        })
        p.once('exit', (code) => {
          clearTimeout(timer)
          reject(new Error('官方界面进程退出（code=' + code + '）：' + state.log.slice(-4).join(' | ')))
        })
      })
      const u = new URL(url)
      state.url = url
      state.origin = u.origin + '/'
      state.port = Number(u.port) || port
      state.phase = 'running'
      rememberPort(state.port)
      p.on('exit', (code) => {
        if (proc !== p) return
        proc = null
        state.phase = 'stopped'
        state.error = code ? '官方界面进程已退出（code=' + code + '）' : ''
        emit()
      })
      emit()
      return dshWebState()
    } catch (e: any) {
      killTree(proc?.pid)
      proc = null
      state.phase = 'error'
      state.error = String(e?.message || e)
      emit()
      return dshWebState()
    } finally {
      starting = null
    }
  })()
  return starting
}

export function stopDshWeb(): void {
  const p = proc
  proc = null
  if (p) killTree(p.pid)
  state.phase = 'stopped'
  state.url = ''
  emit()
}

export async function restartDshWeb(cfg?: AgentConfig): Promise<DshWebState> {
  stopDshWeb()
  await new Promise((r) => setTimeout(r, 600))
  const c = cfg || lastCfg
  if (!c) return dshWebState()
  return startDshWeb(c)
}

// Harness 换了版本（在线更新 / 切换回退 / 内置版解压完成）：正在开着的官方界面按新版本重启
onVersionSwitched(() => {
  if (state.phase === 'running' || state.phase === 'starting') void restartDshWeb()
})

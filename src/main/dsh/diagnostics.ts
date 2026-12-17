import { app } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { dshService } from './service'
import { resolveRuntime, runtimeRoot } from './resolve'
import { currentDshHome, listProfiles } from './profile'
import { bundledFfmpeg, bundledPython, detectEnv } from './teach'
import { describeError } from './runtime'
import { getSettings } from '../store'
import type { AgentConfig } from '../../shared/types'

export interface CheckItem {
  name: string
  status: 'PASS' | 'FAIL' | 'SKIP'
  detail: string
  ms?: number
}

export interface DiagnosticsReport {
  at: number
  items: CheckItem[]
  env: Record<string, string>
}

function paths(): Record<string, string> {
  return {
    '数据目录 userData': app.getPath('userData'),
    '应用目录 appPath': app.getAppPath(),
    '可执行文件 execPath': process.execPath,
    '资源目录 resourcesPath': process.resourcesPath || '(开发环境为空)',
    '是否打包 isPackaged': String(app.isPackaged),
    'DSH_HOME': currentDshHome() || process.env.DSH_HOME || '(未设置)',
    '托管运行时 runtimeRoot': runtimeRoot(),
    'TEMP': process.env.TEMP || '',
    'NODE_COMPILE_CACHE': process.env.NODE_COMPILE_CACHE || '(未设置)',
    'Node 版本': process.versions.node,
    'Electron 版本': process.versions.electron
  }
}

function ok(name: string, detail: string, ms?: number): CheckItem {
  return { name, status: 'PASS', detail, ms }
}
function bad(name: string, detail: string): CheckItem {
  return { name, status: 'FAIL', detail }
}
function skip(name: string, detail: string): CheckItem {
  return { name, status: 'SKIP', detail }
}

/**
 * 跑一遍完整自检，返回结构化结果。
 * 顺序刻意做成「由内到外」：先把 Runtime 打通，再验 Model，最后验 Manim。
 * 前面失败时后面标记 SKIP，避免把「下游没测」误报成失败。
 */
export async function runDiagnostics(deep: boolean): Promise<DiagnosticsReport> {
  const cfg: AgentConfig = getSettings().agent
  const items: CheckItem[] = []
  let runtimeOk = false
  let harnessOk = false

  // 1) 运行时解析
  try {
    const rt = resolveRuntime(cfg.dshPath)
    if (rt.ok) {
      items.push(ok('Runtime 解析', rt.message + '（' + rt.source + '）'))
      runtimeOk = true
      items.push(
        rt.patches.length ? ok('Profile 补丁', rt.patches.length + ' 个') : bad('Profile 补丁', '没有可用的 sdk-app 补丁')
      )
    } else {
      items.push(bad('Runtime 解析', rt.message))
    }
  } catch (e: any) {
    items.push(bad('Runtime 解析', describeError(e)))
  }

  // 2) 运行时文件
  if (runtimeOk) {
    const rt = resolveRuntime(cfg.dshPath)
    items.push(existsSync(rt.dshBin) ? ok('dsh 入口文件', rt.dshBin) : bad('dsh 入口文件', '不存在：' + rt.dshBin))
    items.push(existsSync(rt.sdkPath) ? ok('协议包', rt.sdkPath) : bad('协议包', '不存在：' + rt.sdkPath))
  }

  // 3) profile
  try {
    const home = currentDshHome()
    if (!home) {
      items.push(bad('DSH_HOME', '未设置（运行时管理器会先设置它）'))
    } else {
      const profiles = listProfiles()
      items.push(ok('DSH_HOME', home))
      items.push(ok('Profile 列表', profiles.length ? profiles.join(', ') : '(空)'))
    }
  } catch (e: any) {
    items.push(bad('DSH_HOME', describeError(e)))
  }

  // 4) Node
  const nodeKind = dshService.status(cfg).nodeKind
  const nodePath = dshService.status(cfg).nodePath
  items.push(
    nodeKind === 'bundled'
      ? ok('Node 运行时', '软件内置（' + nodePath + '）')
      : ok('Node 运行时', nodeKind + '：' + nodePath)
  )

  // 5) Harness 启动 + 健康检查（浅测到此为止）
  try {
    const t0 = Date.now()
    await dshService.ensureReady(cfg)
    const ms = Date.now() - t0
    const health = dshService.healthCheck()
    if (health.ok) {
      items.push(ok('Harness 启动', health.detail, ms))
      harnessOk = true
    } else {
      items.push(bad('Harness 启动', health.detail))
    }
  } catch (e: any) {
    items.push(bad('Harness 启动', describeError(e)))
  }

  if (!deep) {
    items.push(skip('Model 请求', '浅测模式未执行（会消耗额度）'))
    items.push(skip('Manim 渲染', '浅测模式未执行'))
    return { at: Date.now(), items, env: paths() }
  }

  // 6) Model 真实请求
  if (harnessOk) {
    try {
      const t0 = Date.now()
      const r = await dshService.run(cfg, '只回复两个字：正常', 'diagnostics')
      if (r.ok) items.push(ok('Model 请求', '回复：' + JSON.stringify(r.text.slice(0, 30)), Date.now() - t0))
      else items.push(bad('Model 请求', r.error || '未知错误'))
    } catch (e: any) {
      items.push(bad('Model 请求', describeError(e)))
    }
  } else {
    items.push(skip('Model 请求', 'Harness 未就绪'))
  }

  // 7) Manim 运行时 + 冒烟渲染
  const py = bundledPython()
  items.push(py ? ok('Python', py) : bad('Python', '没有找到内置 Python'))
  const ff = bundledFfmpeg()
  items.push(ff ? ok('FFmpeg', ff) : bad('FFmpeg', '没有找到内置 ffmpeg'))

  try {
    const env = await detectEnv(getSettings().manim, undefined, { autoDownload: false })
    items.push(env.ok ? ok('Manim 导入', env.message) : bad('Manim 导入', env.message))
    if (env.ok) {
      const t0 = Date.now()
      const smoke = await runManimSmoke(env.python)
      if (smoke.ok) items.push(ok('Manim 冒烟渲染', smoke.detail, Date.now() - t0))
      else items.push(bad('Manim 冒烟渲染', smoke.detail))
    } else {
      items.push(skip('Manim 冒烟渲染', 'Manim 不可用'))
    }
  } catch (e: any) {
    items.push(bad('Manim 导入', describeError(e)))
  }

  return { at: Date.now(), items, env: paths() }
}

/** 只用一个圆，不碰 LaTeX、不碰外部资源，验证核心渲染链路 */
async function runManimSmoke(python: string): Promise<{ ok: boolean; detail: string }> {
  const { spawn } = await import('node:child_process')
  const { mkdirSync, writeFileSync, readdirSync, statSync } = await import('node:fs')
  const dir = join(app.getPath('userData'), 'Temp', 'manim-smoke')
  mkdirSync(dir, { recursive: true })
  const src = join(dir, 'smoke.py')
  writeFileSync(
    src,
    [
      'from manim import *',
      '',
      'class SmokeTest(Scene):',
      '    def construct(self):',
      '        c = Circle()',
      '        self.play(Create(c), run_time=0.5)',
      '        self.wait(0.2)',
      ''
    ].join(String.fromCharCode(10)),
    'utf-8'
  )

  const ff = bundledFfmpeg()
  const env: Record<string, string> = { ...(process.env as any), PYTHONIOENCODING: 'utf-8' }
  const sp = join(python, '..', 'Lib', 'site-packages')
  if (existsSync(sp)) env.PYTHONPATH = sp
  if (ff) {
    env.IMAGEIO_FFMPEG_EXE = ff
    env.PATH = join(ff, '..') + ';' + (env.PATH || '')
  }

  return new Promise((done) => {
    let out = ''
    const child = spawn(python, ['-m', 'manim', '-ql', '--fps', '15', '--media_dir', join(dir, 'media'), src, 'SmokeTest'], {
      cwd: dir,
      env
    })
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      done({ ok: false, detail: '冒烟渲染超时（120s）' })
    }, 120000)
    child.stdout?.on('data', (b: Buffer) => (out += b.toString()))
    child.stderr?.on('data', (b: Buffer) => (out += b.toString()))
    child.on('error', (e) => {
      clearTimeout(timer)
      done({ ok: false, detail: '启动失败：' + e.message })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      // 真的去 media 目录里找 mp4，而不是只看退出码
      let found = ''
      const walk = (p: string, d = 0): void => {
        if (d > 6 || found) return
        let names: string[] = []
        try {
          names = readdirSync(p)
        } catch {
          return
        }
        for (const n of names) {
          const full = join(p, n)
          let st
          try {
            st = statSync(full)
          } catch {
            continue
          }
          if (st.isDirectory()) walk(full, d + 1)
          else if (n.endsWith('.mp4')) found = full
        }
      }
      walk(join(dir, 'media'))
      if (code === 0 && found) done({ ok: true, detail: '已产出 ' + found.split(/[\\/]/).pop() })
      else done({ ok: false, detail: '退出码 ' + code + '；' + out.slice(-400).replace(/\s+/g, ' ') })
    })
  })
}

import { app } from 'electron'
import { ensureRuntimePart, runtimeEntryPath, runtimeLatexRoot, type RuntimeProgress } from './fetch-runtime'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { get as httpGet } from 'node:https'
import { get as httpGetPlain } from 'node:http'
import { dshService } from '../dsh/service'
import { isBuiltinTeachSkill } from '../../shared/skills'
import { buildTeachSpecPrompt } from './teach-prompt'
import { composeSkillPrompt, getSkill, skillCustomTheme } from '../skills'
import { detectLang, pickEdgeVoice, splitLangRuns, splitSentenceUnits, type UnitLang } from './narration'
import { buildHtmlPlayer } from './htmlplayer'
import { edgeSynthesize } from '../ipc/edge'
import { synthGptSovitsToFile } from '../ipc/tts'
import { userDir } from '../util'
import { DEFAULT_COACH_PROMPT } from '../../shared/defaults'
import type { AgentConfig, ManimConfig, TeachProject, TeachSegment, TeachUnit } from '../../shared/types'

export interface TeachProgress {
  projectId: string
  phase: TeachProject['status']
  message: string
  percent?: number
}

type Emit = (p: TeachProgress) => void

export function teachRoot(): string {
  return userDir('teaching')
}

export function projectDir(id: string): string {
  const d = join(teachRoot(), id)
  mkdirSync(d, { recursive: true })
  mkdirSync(join(d, 'media'), { recursive: true })
  return d
}

function projectFile(id: string): string {
  return join(projectDir(id), 'project.json')
}

export function loadProject(id: string): TeachProject | null {
  try {
    return JSON.parse(readFileSync(projectFile(id), 'utf-8')) as TeachProject
  } catch {
    return null
  }
}

export function saveProject(p: TeachProject): TeachProject {
  p.updatedAt = Date.now()
  writeFileSync(projectFile(p.id), JSON.stringify(p, null, 2), 'utf-8')
  return p
}

function pendingFile(): string {
  return join(teachRoot(), '.pending-delete.json')
}

/** 删除失败（文件被占用）时登记的待删项目：列表里立刻隐藏，下次启动再清盘 */
export function readPendingDeletes(): string[] {
  try {
    const j = JSON.parse(readFileSync(pendingFile(), 'utf-8'))
    return Array.isArray(j) ? j.map(String) : []
  } catch {
    return []
  }
}

function writePendingDeletes(ids: string[]): void {
  try {
    writeFileSync(pendingFile(), JSON.stringify(ids, null, 2), 'utf-8')
  } catch {
    /* ignore */
  }
}

/** 启动时把上次没删掉的目录再删一遍 */
export function purgePendingDeletes(): number {
  const ids = readPendingDeletes()
  if (!ids.length) return 0
  const left: string[] = []
  let done = 0
  for (const id of ids) {
    const d = join(teachRoot(), id)
    if (!existsSync(d)) {
      done++
      continue
    }
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 })
    } catch {
      /* 还占用就留到下次 */
    }
    if (existsSync(d)) left.push(id)
    else done++
  }
  writePendingDeletes(left)
  return done
}

export function listProjects(): TeachProject[] {
  const root = teachRoot()
  if (!existsSync(root)) return []
  const pending = new Set(readPendingDeletes())
  const out: TeachProject[] = []
  for (const n of readdirSync(root)) {
    if (n.startsWith('.')) continue
    if (pending.has(n)) continue
    const p = loadProject(n)
    if (p) out.push(p)
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt)
}

export interface ManimEnv {
  ok: boolean
  python: string
  source: 'bundled' | 'venv' | 'system' | 'config' | 'none'
  version: string
  ffmpeg: boolean
  latex: boolean
  message: string
}

function venvPythonOf(cfg: ManimConfig): string {
  const dir = (cfg.venvDir || '').trim() || join(userDir('python-venv'), 'manim')
  return process.platform === 'win32' ? join(dir, 'Scripts', 'python.exe') : join(dir, 'bin', 'python')
}

export function venvDirOf(cfg: ManimConfig): string {
  return (cfg.venvDir || '').trim() || join(userDir('python-venv'), 'manim')
}

/**
 * 把 'py -3.12' 这种带参数的命令解析成真正的可执行文件路径。
 * spawn(..., { shell: true }) 会把参数数组直接拼成命令行，
 * 一旦命令里带空格（比如 'py -3.12'）参数就被切碎，Python 只收到半截 -c 代码，
 * 于是报 "SyntaxError: import"。所以这里先问 py 启动器要真实路径。
 */
async function resolvePython(spec: string): Promise<string> {
  const s = spec.trim()
  if (!s) return ''
  if (existsSync(s)) return s
  const m = s.match(/^(py)(?:\s+-([\d.]+))?$/)
  if (m) {
    const r = await tryCmd(s, ['-c', 'import sys;print(sys.executable)'], 30000)
    if (r.code === 0) {
      const p = r.out.trim().split(/\r?\n/).pop() || ''
      if (p && existsSync(p)) return p
    }
  }
  return s
}

/**
 * spawn 带 shell 时，Node 只是把 args 用空格拼起来，含空格的参数会被切碎。
 * 所以凡是可能带空格/特殊字符的参数都要自己加引号。
 */
function quoteArg(a: string): string {
  if (!/[\s"';&|<>^()]/.test(a)) return a
  return '"' + a.replace(/"/g, '\\"') + '"'
}

function tryCmd(
  cmd: string,
  args: string[],
  timeout = 20000,
  extraEnv: Record<string, string> = {}
): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    let out = ''
    let child
    const useShell = process.platform === 'win32'
    const finalArgs = useShell ? args.map(quoteArg) : args
    try {
      child = spawn(cmd, finalArgs, { shell: useShell, env: { ...process.env, ...extraEnv } })
    } catch (e: any) {
      done({ code: -1, out: String(e?.message || e) })
      return
    }
    const t = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      done({ code: -2, out: out + ' (timeout)' })
    }, timeout)
    child.stdout?.on('data', (b) => (out += b.toString()))
    child.stderr?.on('data', (b) => (out += b.toString()))
    child.on('error', (e) => {
      clearTimeout(t)
      done({ code: -1, out: String(e.message) })
    })
    child.on('close', (c) => {
      clearTimeout(t)
      done({ code: c ?? -1, out })
    })
  })
}

/**
 * 打包内置的独立 Python（含 Manim），位置无关，开箱即用。
 * 安装包已不再携带它，缺省时由 fetch-runtime 按需下载到数据目录，
 * 这里把「已下载的那一份」也当成内置候选，其余调用点无需改动。
 */
export function bundledPython(): string {
  const candidates = [
    join(process.resourcesPath || '', 'runtime', 'python', 'python.exe'),
    join(app.getAppPath(), 'runtime', 'python', 'python.exe'),
    join(app.getAppPath(), '..', 'runtime', 'python', 'python.exe'),
    runtimeEntryPath('python')
  ]
  return candidates.find((p) => p && existsSync(p)) || ''
}

/** 内置 Python 的 site-packages，需要通过 PYTHONPATH 指过去 */
function bundledSitePackages(py: string): string {
  const p = join(py, '..', 'Lib', 'site-packages')
  return existsSync(p) ? p : ''
}

/** 内置 ffmpeg —— manim 靠它把帧合成视频 */
export function bundledFfmpeg(): string {
  const candidates = [
    join(process.resourcesPath || '', 'runtime', 'ffmpeg', 'ffmpeg.exe'),
    join(app.getAppPath(), 'runtime', 'ffmpeg', 'ffmpeg.exe'),
    join(app.getAppPath(), '..', 'runtime', 'ffmpeg', 'ffmpeg.exe')
  ]
  return candidates.find((p) => existsSync(p)) || ''
}

function latexBinRel(): string {
  return process.platform === 'win32' ? join('bin', 'windows') : join('bin', 'x86_64-linux')
}

/** 打包内置的 TinyTeX 根目录；找不到（或没有 latex.exe）返回空 */
export function bundledLatexRoot(): string {
  const candidates = [
    join(process.resourcesPath || '', 'runtime', 'latex'),
    join(app.getAppPath(), 'runtime', 'latex'),
    join(app.getAppPath(), '..', 'runtime', 'latex'),
    // 按需下载到数据目录的那一份
    runtimeLatexRoot()
  ].filter(Boolean)
  return candidates.find((p) => existsSync(join(p, latexBinRel(), 'latex.exe'))) || ''
}

function isAsciiPath(p: string): boolean {
  return /^[\x00-\x7F]*$/.test(p)
}

let latexSubstDrive = ''

/**
 * TeX Live 的 kpathsea 在 Windows 上处理不了非 ASCII 路径：程序装在含中文的目录里时，
 * latex 会报 "I can't find the format file latex.fmt"。
 *
 * 处理：先用 subst 把一个空闲盘符映射到 TeX 根目录，让 latex / dvisvgm 从纯 ASCII
 * 路径启动（实测可行）；subst 不可用时退回把 TeX 复制到 LOCALAPPDATA 下的 ASCII 目录。
 */
export function ensureAsciiLatexRoot(root: string): string {
  if (!root) return ''
  if (isAsciiPath(root)) return root
  if (latexSubstDrive && existsSync(join(latexSubstDrive + '\\', latexBinRel(), 'latex.exe'))) {
    return latexSubstDrive + '\\'
  }
  for (let c = 'Z'.charCodeAt(0); c >= 'D'.charCodeAt(0); c--) {
    const drive = String.fromCharCode(c) + ':'
    if (existsSync(drive + '\\')) continue
    try {
      execFileSync('subst', [drive, root], { stdio: 'ignore', windowsHide: true })
    } catch {
      continue
    }
    if (existsSync(join(drive + '\\', latexBinRel(), 'latex.exe'))) {
      latexSubstDrive = drive
      return drive + '\\'
    }
    try {
      execFileSync('subst', [drive, '/D'], { stdio: 'ignore', windowsHide: true })
    } catch {
      /* ignore */
    }
  }
  try {
    const asciiBase = join(process.env.LOCALAPPDATA || app.getPath('appData'), 'YumeChat', 'latex')
    if (!existsSync(join(asciiBase, latexBinRel(), 'latex.exe'))) {
      mkdirSync(asciiBase, { recursive: true })
      cpSync(root, asciiBase, { recursive: true })
    }
    return asciiBase
  } catch {
    return ''
  }
}

/** 内置 LaTeX 的 bin 目录（可用才返回），没有返回空 */
export function bundledLatexBin(): string {
  const root = bundledLatexRoot()
  if (!root) return ''
  const ascii = ensureAsciiLatexRoot(root)
  if (!ascii) return ''
  const bin = join(ascii, latexBinRel())
  return existsSync(join(bin, 'latex.exe')) ? bin : ''
}

/** 退出时清掉 subst 映射 */
export function cleanupLatex(): void {
  if (!latexSubstDrive) return
  try {
    execFileSync('subst', [latexSubstDrive, '/D'], { stdio: 'ignore', windowsHide: true })
  } catch {
    /* ignore */
  }
  latexSubstDrive = ''
}

/** 内置 Python 需要的环境变量：site-packages、ffmpeg、LaTeX 的位置 */
function bundledEnv(py: string): Record<string, string> {
  const sp = bundledSitePackages(py)
  const env: Record<string, string> = { PYTHONIOENCODING: 'utf-8' }
  if (sp) env.PYTHONPATH = sp
  const sep = process.platform === 'win32' ? ';' : ':'
  const pathParts: string[] = []
  const ff = bundledFfmpeg()
  if (ff) {
    env.IMAGEIO_FFMPEG_EXE = ff
    // Manim 内部直接用 subprocess 调 ffmpeg，光设 IMAGEIO_FFMPEG_EXE 不够，
    // 必须把内置目录塞进 PATH，否则报「系统找不到指定的文件」。
    pathParts.push(join(ff, '..'))
  }
  // Manim 的 MathTex 需要 latex + dvisvgm，内置 TinyTeX 的 bin 也要进 PATH
  const tex = bundledLatexBin()
  if (tex) pathParts.push(tex)
  if (pathParts.length) env.PATH = pathParts.join(sep) + sep + (process.env.PATH || '')
  return env
}

export async function detectEnv(
  cfg: ManimConfig,
  onProgress?: (p: RuntimeProgress) => void,
  opts?: { autoDownload?: boolean }
): Promise<ManimEnv> {
  /*
   * 按需下载：安装包里不再带 Python+Manim / LaTeX。
   * 首次要用 Manim 时联网取一次（带进度、可取消）；取不到也不炸——
   * 继续往下走（系统里可能有 python），LaTeX 缺失时公式自动退回纯文本。
   */
  if (cfg?.runtimeAutoDownload !== false && opts?.autoDownload !== false) {
    // 用户自己指定过 python / venv 且确实存在时，不去白白下载 340MB
    const userPy = String(cfg?.pythonPath || '').trim()
    const venvPy = venvPythonOf(cfg)
    const hasLocal = (userPy && existsSync(userPy)) || (venvPy && existsSync(venvPy))
    if (!bundledPython() && !hasLocal) {
      const r = await ensureRuntimePart('python')
      if (!r.ok && r.error) {
        onProgress?.({ part: 'python', label: 'Python + Manim', phase: 'error', received: 0, total: 0, percent: 0, message: r.error })
      }
    }
    if (cfg?.latex && !bundledLatexRoot()) {
      const r = await ensureRuntimePart('latex')
      if (!r.ok && r.error) {
        onProgress?.({ part: 'latex', label: 'LaTeX（TinyTeX）', phase: 'error', received: 0, total: 0, percent: 0, message: r.error })
      }
    }
  }

  const candidates: { py: string; source: ManimEnv['source'] }[] = []
  // 内置的排在最前：打包后即为零配置可用
  const bundled = bundledPython()
  if (bundled) candidates.push({ py: bundled, source: 'bundled' })
  if (cfg.pythonPath) candidates.push({ py: cfg.pythonPath, source: 'config' })
  candidates.push({ py: venvPythonOf(cfg), source: 'venv' })
  if (process.platform === 'win32') {
    candidates.push({ py: 'py -3.12', source: 'system' })
    candidates.push({ py: 'py -3.11', source: 'system' })
    candidates.push({ py: 'python', source: 'system' })
  } else {
    candidates.push({ py: 'python3', source: 'system' })
  }
  let last = '未找到可用的 Python'
  for (const c of candidates) {
    // 自定/venv 路径必须真实存在；py 启动器这类命令交给 resolvePython 解析
    if (c.source !== 'system' && !existsSync(c.py)) continue
    const py = await resolvePython(c.py)
    if (!py) continue
    if (py !== c.py && !existsSync(py)) continue
    const extra = c.source === 'bundled' ? bundledEnv(py) : {}
    const r = await tryCmd(py, ['-c', 'import manim,sys;print(manim.__version__)'], 45000, extra)
    if (r.code === 0) {
      const version = (r.out.match(/[0-9]+\.[0-9]+[0-9.]*/) || [''])[0]
      const ffExe = extra.IMAGEIO_FFMPEG_EXE || 'ffmpeg'
      const ff = await tryCmd(ffExe, ['-version'], 15000)
      const tex = await tryCmd(
        py,
        ['-c', 'import shutil;print(1 if (shutil.which("latex") or shutil.which("pdflatex")) and shutil.which("dvisvgm") else 0)'],
        30000,
        extra
      )
      return {
        ok: true,
        python: py,
        source: c.source,
        version,
        ffmpeg: ff.code === 0,
        latex: tex.out.trim().endsWith('1'),
        message: 'manim ' + version + ' (' + c.source + ')'
      }
    }
    last = r.out.slice(-200)
  }
  return { ok: false, python: '', source: 'none', version: '', ffmpeg: false, latex: false, message: '未检测到 manim：' + last }
}

export async function installManim(cfg: ManimConfig, emit: (line: string) => void): Promise<{ ok: boolean; message: string }> {
  const dir = venvDirOf(cfg)
  mkdirSync(dir, { recursive: true })
  const baseSpec = cfg.pythonPath || (process.platform === 'win32' ? 'py -3.12' : 'python3')
  const base = (await resolvePython(baseSpec)) || baseSpec
  emit('创建虚拟环境 ' + dir)
  const mk = await tryCmd(base, ['-m', 'venv', dir], 240000)
  if (mk.code !== 0) return { ok: false, message: '创建虚拟环境失败：' + mk.out.slice(-400) }
  const py = venvPythonOf(cfg)
  if (!existsSync(py)) return { ok: false, message: '找不到虚拟环境里的 python：' + py }
  emit('升级 pip')
  await tryCmd(py, ['-m', 'pip', 'install', '--upgrade', 'pip'], 300000)
  emit('安装 manim，约 200MB，需要几分钟')
  const r = await new Promise<{ code: number; out: string }>((done) => {
    let out = ''
    const child = spawn(py, ['-m', 'pip', 'install', '-U', 'manim'], { env: { ...process.env } })
    const feed = (b: Buffer): void => {
      const s = b.toString()
      out += s
      for (const l of s.split(/\r?\n/)) if (l.trim()) emit(l.trim().slice(0, 200))
    }
    child.stdout?.on('data', feed)
    child.stderr?.on('data', feed)
    child.on('close', (c) => done({ code: c ?? -1, out }))
    child.on('error', (e) => done({ code: -1, out: String(e.message) }))
  })
  if (r.code !== 0) return { ok: false, message: '安装 manim 失败：' + r.out.slice(-600) }
  return { ok: true, message: 'manim 已安装到 ' + dir }
}

/** 三反引号；用它拼出代码围栏，避免在源码里直接写反引号 */
const F = String.fromCharCode(96, 96, 96)

/**
 * 教学脚本提示词已拆到 teach-prompt.ts（讲法优先、一套字数标准、完整范例、自检表）。
 * 这里只负责把已安装 skill 的内容取出来交给它。
 */
function buildSpecPrompt(p: TeachProject, retry: boolean, coach: string, m: any): string {
  const defs = (m || {}) as any
  const installed = !isBuiltinTeachSkill(defs.skillId) ? composeSkillPrompt(String(defs.skillId), 30000) : null
  const sk = installed ? getSkill(String(defs.skillId)) : null
  return buildTeachSpecPrompt({
    project: p,
    retry,
    coach,
    m,
    installedSkill: installed ? { title: sk?.title || String(defs.skillId), text: installed.text } : null
  })
}
/**
 * 从回复里抠出指定语言的代码块内容。
 *
 * 用「行首三反引号」来界定围栏，而不是裸的 indexOf：
 * 模型的正文里会写「用反引号结尾」这类句子（行中间出现反引号），
 * 而且回复经常在代码写完前被截断（没有闭合围栏）。行首识别 + 允许未闭合，
 * 才能既不被正文里的反引号带偏，又能在截断时救回代码。
 */
function extractFence(text: string, lang: string): string {
  const FENCE = String.fromCharCode(96, 96, 96)
  const lines = text.split(/\r?\n/)
  const isFence = (l: string): boolean => l.trim().startsWith(FENCE)
  const blocks: { tag: string; body: string }[] = []
  let i = 0
  while (i < lines.length) {
    if (!isFence(lines[i])) {
      i++
      continue
    }
    const tag = lines[i].trim().slice(3).trim().toLowerCase()
    const body: string[] = []
    i++
    while (i < lines.length && !isFence(lines[i])) {
      body.push(lines[i])
      i++
    }
    blocks.push({ tag, body: body.join("\n").trim() })
    if (i < lines.length) i++
  }
  const wantPy = /^(python|py)$/.test(lang)
  const wantJson = lang === "json"
  let bestExact = ""
  let bestLoose = ""
  const key = String.fromCharCode(34) + "segments" + String.fromCharCode(34)
  for (const blk of blocks) {
    if (!blk.body) continue
    const matches = wantPy ? blk.body.includes("TeachScene") : wantJson ? blk.body.includes(key) : false
    if (!matches) continue
    const exact = wantPy ? blk.tag === "python" || blk.tag === "py" : blk.tag === "json"
    // 模型经常先贴一个片段、再贴完整脚本；取最长的那一份，避免拿到半截
    if (exact) {
      if (blk.body.length > bestExact.length) bestExact = blk.body
    } else if (blk.body.length > bestLoose.length) {
      bestLoose = blk.body
    }
  }
  return bestExact || bestLoose
}
/** 手动括号配对，从 start 处取出一个完整的 JSON 对象 */
function balancedJson(text: string, start: number): string {
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') {
      inStr = true
      continue
    }
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return ''
}

/** 从回复里尽力取出一份带 segments 的分段计划 */
function extractJsonWithSegments(text: string): any | null {
  const fenced = extractFence(text, 'json')
  if (fenced) {
    try {
      const j = JSON.parse(fenced)
      if (j && Array.isArray(j.segments) && j.segments.length) return j
    } catch {
      /* 继续尝试别的路径 */
    }
  }
  const key = text.indexOf('"segments"')
  if (key >= 0) {
    let start = text.lastIndexOf('{', key)
    while (start >= 0) {
      const candidate = balancedJson(text, start)
      if (candidate) {
        try {
          const j = JSON.parse(candidate)
          if (j && Array.isArray(j.segments) && j.segments.length) return j
        } catch {
          /* 试外层对象 */
        }
      }
      start = text.lastIndexOf('{', start - 1)
    }
  }
  const a = text.indexOf('{')
  const b = text.lastIndexOf('}')
  if (a >= 0 && b > a) {
    try {
      const j = JSON.parse(text.slice(a, b + 1))
      if (j && Array.isArray(j.segments) && j.segments.length) return j
    } catch {
      /* ignore */
    }
  }
  return null
}

/**
 * 从回复里取完整的 python 场景。
 *
 * 不依赖开围栏：模型经常把开围栏粘在正文同一行（前言```python），也可能先贴一个草稿片段、
 * 再贴完整脚本。这里直接按「class TeachScene」定位每个候选块，取最完整、最长的那一份。
 */
function extractPythonScene(text: string): string {
  const FENCE = String.fromCharCode(96, 96, 96)
  const idxs: number[] = []
  let k = text.indexOf("class TeachScene")
  while (k >= 0) {
    idxs.push(k)
    k = text.indexOf("class TeachScene", k + 1)
  }
  let best = ""
  let bestScore = -1
  for (const ci of idxs) {
    const mi = text.lastIndexOf("from manim import", ci)
    const ni = text.lastIndexOf("import numpy", ci)
    let start = ci
    let cand = -1
    for (const x of [mi, ni]) if (x >= 0 && ci - x < 2000 && (cand < 0 || x < cand)) cand = x
    if (cand >= 0) start = cand
    const kept: string[] = []
    for (const l of text.slice(start).split(/\r?\n/)) {
      if (l.trim().startsWith(FENCE)) break
      if (kept.length && l.includes("class TeachScene")) break
      kept.push(l)
    }
    let body = kept.join("\n").replace(new RegExp(FENCE + "\\s*$"), "").trim()
    if (!body) continue
    const complete = body.includes("next_section") && body.includes("self.play(") && body.includes("self.wait(")
    const score = (complete ? 1000000 : 0) + body.length
    if (score > bestScore) {
      bestScore = score
      best = body
    }
  }
  if (best) return best
  // 实在没有：退回按围栏取
  const f = extractFence(text, "python")
  if (f) return f
  if (idxs.length) return text.slice(idxs[0]).trim()
  return ""
}
/** 兜底补齐场景头：模型（或被截断的回复）有时会丢掉 from manim import */
function ensureScenePreamble(code: string): string {
  let out = (code || "").trim()
  if (!out) return out
  const hasManim = /^\s*from\s+manim\s+import\s+\*/m.test(out)
  if (!hasManim) {
    out = "from manim import *\nimport numpy as np\n\n" + out
  } else if (/\bnp\./.test(out) && !/^\s*import\s+numpy/m.test(out)) {
    out = out.replace(/^(\s*from\s+manim\s+import[^\n]*\n)/, "$1import numpy as np\n")
  }
  return out
}

/** 粗略校验脚本是否完整：类名在、construct 在、每段 next_section 都在 */
function sceneLooksComplete(code: string, segs: TeachSegment[]): boolean {
  if (!/class\s+TeachScene\s*\(\s*Scene\s*\)/.test(code)) return false
  if (!/from\s+manim\s+import/.test(code)) return false
  if (!/def\s+construct\s*\(/.test(code)) return false
  // 一句都不动画的场景等于静态图，重试一次；实在没有也会在回写时长时补 wait
  if (!code.includes('self.play(')) return false
  for (const sg of segs) {
    if (!code.includes('next_section("' + sg.section + '"') && !code.includes("next_section('" + sg.section + "'")) {
      return false
    }
  }
  return true
}

function pyStr(s: unknown): string {
  return JSON.stringify(String(s ?? ""))
}
function pyNum(n: unknown, def = 0): string {
  const v = Number(n)
  return Number.isFinite(v) ? String(v) : String(def)
}

/** 把模型给的函数表达式限制成「数字 + 字母 + 运算符」，防止注入；顺手把 ^ 换成 **、ln 换成 log */
function safeExpr(raw: unknown): string {
  let e = String(raw ?? "").trim().replace(/π/g, "pi").replace(/\^/g, "**").replace(/\bln\s*\(/g, "log(")
  if (!/^[0-9a-zA-Z_+\-*/().,\s]*$/.test(e)) return "0*x"
  return e || "0*x"
}
/** 把 spec 里的图形字段翻译成安全的 Manim 绘图代码（全部用真实存在的 API） */
const THEME_STYLE: Record<string, any> = {
  infographic: { bg: '#f3f4f1', title: '#0f3d33', head: '#17635a', text: '#27423d', formula: '#0f3d33', curve: '#1f8a70', aux: '#3d7eaa', mark: '#d4693b', font: 'Microsoft YaHei' },
  default: { bg: '#0d1426', title: '#ff9ec4', head: '#7cc4ff', text: '#eef3ff', formula: '#7ff0d0', curve: '#ffb3d1', aux: '#7cc4ff', mark: '#ff9ec4', font: 'Microsoft YaHei' },
  cartoon: { bg: '#fff8ee', title: '#e0447a', head: '#3b6ff0', text: '#2b3550', formula: '#7c3aed', curve: '#ff8552', aux: '#3b6ff0', mark: '#e0447a', font: 'YouYuan' },
  ink: { bg: '#f4efe3', title: '#1f1f1f', head: '#2b2b2b', text: '#333333', formula: '#1a1a1a', curve: '#3a3a3a', aux: '#6b6b6b', mark: '#a4262c', font: 'KaiTi' },
  anime: { bg: '#120a2c', title: '#ff9ae0', head: '#6fe6ff', text: '#f0f4ff', formula: '#ffd166', curve: '#6fe6ff', aux: '#ff9ae0', mark: '#ffd166', font: 'Microsoft YaHei' },
  chalk: { bg: '#1f3029', title: '#ffe9a8', head: '#a8e6a3', text: '#f2f8f2', formula: '#ffffff', curve: '#ffe9a8', aux: '#a8e6a3', mark: '#ff9aa2', font: 'KaiTi' }
}

/** 从 spec.figure 生成 Manim 图形代码：fig = 需要「画出来」的线，figp = 直接出现的点/标签 */
function figureCode(fig: any): string[] {
  const out: string[] = []
  if (!fig || typeof fig !== 'object') return out
  const kind = String(fig.kind || '')
  // 用数组判断而不是字面量比较：否则 TS 会把 kind 收窄成四个字面量，
  // 后面新增的 sentence / table / cards / flow 分支会被判成「不可能相等」
    const KINDS: string[] = ['ellipse', 'axes', 'bars', 'timeline', 'sentence', 'table', 'cards', 'flow', 'arrows', 'panels']
  if (!KINDS.includes(kind)) return out
  out.push('            fig = VGroup()')
  out.push('            figp = VGroup()')
  out.push('            fig_anim = "create"')
  if (kind === 'arrows') {

    const nodes = Array.isArray(fig.nodes)
      ? fig.nodes.slice(0, 6).map((x: any) => ({ id: String(x?.id ?? ''), label: String(x?.label ?? x?.id ?? ''), x: Number(x?.x) || 0.5, y: Number(x?.y) || 0.5 }))
      : []
    const edges = Array.isArray(fig.edges)
      ? fig.edges.slice(0, 6).map((x: any) => ({ from: String(x?.from ?? ''), to: String(x?.to ?? ''), label: String(x?.label ?? '') }))
      : []
    out.push('            _nodes = ' + JSON.stringify(nodes))
    out.push('            _edges = ' + JSON.stringify(edges))
    out.push('            _pos = {}')
    out.push('            _grp = VGroup()')
    out.push('            for _nd in _nodes:')
    out.push('                _px = (_nd.get("x", 0.5) - 0.5) * 4.8')
    out.push('                _py = (0.5 - _nd.get("y", 0.5)) * 3.0')
    out.push('                _t = safe_text(str(_nd.get("label", "")), 22, C_TEXT)')
    out.push('                _box = RoundedRectangle(corner_radius=0.1, width=max(1.0, _t.width + 0.36), height=0.7, color=C_AUX, stroke_width=2)')
    out.push('                _box.move_to([_px, _py, 0])')
    out.push('                _t.move_to(_box.get_center())')
    out.push('                _grp.add(_box)')
    out.push('                _grp.add(_t)')
    out.push('                _pos[str(_nd.get("id", ""))] = _box.get_center()')
    out.push('            for _ed in _edges:')
    out.push('                if str(_ed.get("from", "")) in _pos and str(_ed.get("to", "")) in _pos:')
    out.push('                    _a = _pos[str(_ed.get("from", ""))]')
    out.push('                    _b = _pos[str(_ed.get("to", ""))]')
    out.push('                    _grp.add(Arrow(_a, _b, color=C_MARK, buff=0.4, stroke_width=2.5, tip_length=0.18))')
    out.push('                    if _ed.get("label"):')
    out.push('                        _grp.add(safe_text(str(_ed.get("label")), 17, C_MARK).move_to((_a + _b) / 2 + UP * 0.2))')
    out.push('            _grp.move_to(LEFT * 2.4)')
    out.push('            fig.add(_grp)')
    out.push('            return out')
    return out
  }

  if (kind === 'panels') {
    const items = Array.isArray(fig.panels) ? fig.panels.slice(0, 4).map((x: any) => ({
      no: String(x?.no ?? ''),
      title: String(x?.title ?? ''),
      jp: String(x?.jp ?? ''),
      gloss: String(x?.gloss ?? ''),
      summary: String(x?.summary ?? '')
    })) : []
    out.push('            _items = ' + JSON.stringify(items))
    out.push('            _n = max(1, len(_items))')
    out.push('            _cols = 1 if _n <= 2 else 2')
    out.push('            _cw = 4.6 if _cols == 2 else 6.2')
    out.push('            _ch = 2.6 if _n > 2 else 3.0')
    out.push('            _grid = VGroup()')
    out.push('            for _i in range(_n):')
    out.push('                _it = _items[_i]')
    out.push('                _px = (-(_cols - 1) / 2 + (_i % _cols)) * (_cw + 0.3)')
    out.push('                _py = (0.5 if _n > 2 else 0) - ((_i // _cols) - 0.5) * (_ch + 0.3)')
    out.push('                _box = RoundedRectangle(corner_radius=0.1, width=_cw, height=_ch, color=C_AUX, stroke_width=2).move_to([_px, _py, 0])')
    out.push('                _grid.add(_box)')
    out.push('                _grid.add(safe_text(str(_it.get("title", "")), 19, C_HEAD).next_to(_box.get_top(), DOWN, buff=0.14))')
    out.push('                _grid.add(safe_text(str(_it.get("jp", "")), 22, C_TEXT).move_to(_box.get_center()))')
    out.push('                if _it.get("gloss"):')
    out.push('                    _grid.add(safe_text(str(_it.get("gloss")), 15, C_AUX).next_to(_box.get_center(), DOWN, buff=0.3))')
    out.push('                if _it.get("summary"):')
    out.push('                    _grid.add(safe_text(str(_it.get("summary")), 15, C_MARK).next_to(_box.get_bottom(), UP, buff=0.1))')
    out.push('            _grid.move_to(LEFT * 2.2)')
    out.push('            fig.add(_grid)')
    return out
  }

  if (kind === 'sentence') {
    const toks = Array.isArray(fig.tokens) ? fig.tokens.slice(0, 10) : []
    out.push('            _toks = ' + JSON.stringify(toks.map((x: any) => ({ t: String(x?.t || ''), role: String(x?.role || ''), hl: !!x?.hl }))))
    out.push('            _row = VGroup()')
    out.push('            _x = 0.0')
    out.push('            for _tk in _toks:')
    out.push('                _col = C_MARK if _tk.get("hl") else C_TEXT')
    out.push('                _t = safe_text(str(_tk.get("t", "")), 36, _col).move_to([_x, 0.1, 0])')
    out.push('                _row.add(_t)')
    out.push('                if _tk.get("hl"):')
    out.push('                    _row.add(SurroundingRectangle(_t, color=C_MARK, buff=0.1))')
    out.push('                if _tk.get("role"):')
    out.push('                    _row.add(Line(_t.get_top(), _t.get_top() + UP * 0.32, color=C_AUX, stroke_width=1.5))')
    out.push('                    _row.add(safe_text(str(_tk.get("role")), 15, C_AUX).move_to([_x, 0.82, 0]))')
    out.push('                _x += 0.92')
    out.push('            _row.move_to(ORIGIN)')
    out.push('            fig.add(_row)')
    out.push('            fig.move_to(LEFT * 2.6)')
    return out
  }
  if (kind === 'table') {
    const cols = Array.isArray(fig.columns) ? fig.columns.slice(0, 4).map((x: any) => String(x)) : []
    const rows = Array.isArray(fig.rows) ? fig.rows.slice(0, 5).map((r: any) => (Array.isArray(r) ? r.slice(0, 4).map((x: any) => String(x)) : [])) : []
    out.push('            _cols = ' + JSON.stringify(cols))
    out.push('            _rows = ' + JSON.stringify(rows))
    out.push('            _n = max(1, len(_cols))')
    out.push('            _cw = 5.4 / _n')
    out.push('            _rh = 0.72')
    out.push('            _grid = VGroup()')
    out.push('            for _c in range(_n):')
    out.push('                _x = (-(_n - 1) / 2 + _c) * _cw')
    out.push('                _h = Rectangle(width=_cw, height=_rh, color=C_AUX, stroke_width=2)')
    out.push('                _h.move_to([_x, 1.1, 0])')
    out.push('                _grid.add(_h)')
    out.push('                _grid.add(safe_text(str(_cols[_c]), 20, C_HEAD).move_to(_h.get_center()))')
    out.push('            for _r in range(len(_rows)):')
    out.push('                for _c in range(_n):')
    out.push('                    _x = (-(_n - 1) / 2 + _c) * _cw')
    out.push('                    _cell = Rectangle(width=_cw, height=_rh, color=C_AUX, stroke_width=1.2)')
    out.push('                    _cell.move_to([_x, 1.1 - (_r + 1) * _rh, 0])')
    out.push('                    _grid.add(_cell)')
    out.push('                    _v = _rows[_r][_c] if _c < len(_rows[_r]) else ""')
    out.push('                    _grid.add(safe_text(str(_v), 16, C_TEXT).move_to(_cell.get_center()))')
    out.push('            _grid.move_to(LEFT * 2.4)')
    out.push('            fig.add(_grid)')
    return out
  }
  if (kind === 'cards') {
    const items = Array.isArray(fig.items) ? fig.items.slice(0, 3).map((x: any) => ({ title: String(x?.title || ''), lines: Array.isArray(x?.lines) ? x.lines.slice(0, 4).map((y: any) => String(y)) : [] })) : []
    out.push('            _items = ' + JSON.stringify(items))
    out.push('            _n = max(1, len(_items))')
    out.push('            _cw = min(1.9, 5.6 / _n)')
    out.push('            _ch = 2.5')
    out.push('            _cards = VGroup()')
    out.push('            for _i in range(_n):')
    out.push('                _it = _items[_i]')
    out.push('                _box = RoundedRectangle(corner_radius=0.12, width=_cw, height=_ch, color=C_AUX, stroke_width=2)')
    out.push('                _box.move_to([(-(_n - 1) / 2 + _i) * (_cw + 0.25), 0, 0])')
    out.push('                _cards.add(_box)')
    out.push('                _cards.add(safe_text(str(_it.get("title", "")), 22, C_HEAD).next_to(_box.get_top(), DOWN, buff=0.18))')
    out.push('                _ls = _it.get("lines", [])')
    out.push('                _t = VGroup(*[safe_text(str(_x2), 16, C_TEXT) for _x2 in _ls])')
    out.push('                _t.arrange(DOWN, buff=0.12)')
    out.push('                _t.next_to(_box.get_center(), DOWN, buff=0.12)')
    out.push('                _cards.add(_t)')
    out.push('            _cards.move_to(LEFT * 2.6)')
    out.push('            fig.add(_cards)')
    return out
  }
  if (kind === 'flow') {
    const steps = Array.isArray(fig.steps) ? fig.steps.slice(0, 5).map((x: any) => String(x)) : []
    out.push('            _steps = ' + JSON.stringify(steps))
    out.push('            _n = max(1, len(_steps))')
    out.push('            _bh = 0.78')
    out.push('            _flow = VGroup()')
    out.push('            for _i in range(_n):')
    out.push('                _b = RoundedRectangle(corner_radius=0.1, width=5.6, height=_bh, color=(C_MARK if _i == _n - 1 else C_AUX), stroke_width=2)')
    out.push('                _b.move_to([0, (_n - 1) / 2 * 1.05 - _i * 1.05, 0])')
    out.push('                _flow.add(_b)')
    out.push('                _flow.add(safe_text(str(_steps[_i]), 18, C_TEXT).move_to(_b.get_center()))')
    out.push('                if _i < _n - 1:')
    out.push('                    _flow.add(Line(_b.get_bottom(), _b.get_bottom() + DOWN * 0.24, color=C_AUX, stroke_width=2))')
    out.push('            _flow.move_to(LEFT * 2.6)')
    out.push('            fig.add(_flow)')
    return out
  }
  if (kind === 'ellipse') {
    const a = Math.max(0.3, Number(fig.a) || 2)
    const b = Math.max(0.3, Number(fig.b) || 1)
    const S = Math.min(5.0 / (2 * a), 3.4 / (2 * b), 1.6)
    out.push('            fig.add(Ellipse(width=' + pyNum(2 * a * S, 4) + ', height=' + pyNum(2 * b * S, 3) + ', color=C_AUX))')
    const chords = Array.isArray(fig.chords) ? fig.chords : []
    for (const ch of chords.slice(0, 4)) {
      const t1 = Number(ch?.[0]) || 0
      const t2 = Number(ch?.[1]) || 0
      const x1 = a * Math.cos(t1) * S, y1 = b * Math.sin(t1) * S
      const x2 = a * Math.cos(t2) * S, y2 = b * Math.sin(t2) * S
      out.push('            fig.add(Line([' + pyNum(x1) + ',' + pyNum(y1) + ',0], [' + pyNum(x2) + ',' + pyNum(y2) + ',0], color=C_CURVE, stroke_width=3))')
    }
    const pts = Array.isArray(fig.points) ? fig.points : []
    for (const pt of pts.slice(0, 6)) {
      const x = Number(pt?.[0]) || 0, y = Number(pt?.[1]) || 0
      const lab = pt?.[2] !== undefined ? String(pt[2]) : ''
      out.push('            _p = Dot([' + pyNum(x * S) + ',' + pyNum(y * S) + ',0], color=C_MARK, radius=0.07)')
      out.push('            figp.add(_p)')
      if (lab) out.push('            figp.add(safe_text(' + pyStr(lab) + ', 22, C_MARK).next_to(_p, UP, buff=0.08))')
    }
    // 位置由场景统一摆放（VGroup(fig, figp).move_to），这里不动
    return out
  }
  if (kind === 'bars') {
    const items = Array.isArray(fig.items) ? fig.items.slice(0, 6) : []
    const vals = items.map((x: any) => Number(x?.value) || 0)
    const labs = items.map((x: any) => String(x?.label || ''))
    out.push('            fig_anim = "grow"')
    out.push('            _vals = ' + JSON.stringify(vals))
    out.push('            _labs = ' + JSON.stringify(labs))
    out.push('            _mx = max([abs(v) for v in _vals] + [1])')
    out.push('            for _i, _v in enumerate(_vals):')
    out.push('                _h = max(0.12, 3.0 * abs(_v) / _mx)')
    out.push('                _r = Rectangle(width=0.7, height=_h, color=(C_CURVE if _i % 2 == 0 else C_AUX), fill_opacity=0.8, stroke_width=0)')
    out.push('                _r.move_to(RIGHT * (1.1 * _i - 1.1 * (len(_vals) - 1) / 2) + UP * (_h / 2 - 1.4))')
    out.push('                fig.add(_r)')
    out.push('                figp.add(safe_text(str(_v), 22, C_TEXT).next_to(_r, UP, buff=0.12))')
    out.push('                if _labs[_i]:')
    out.push('                    figp.add(safe_text(_labs[_i], 20, C_TEXT).next_to(_r, DOWN, buff=0.12))')
    // 位置由场景统一摆放（VGroup(fig, figp).move_to），这里不动
    return out
  }
  if (kind === 'timeline') {
    const evs = Array.isArray(fig.events) ? fig.events.slice(0, 6) : []
    const labs = evs.map((x: any) => String(x?.label || ''))
    const notes = evs.map((x: any) => String(x?.note || ''))
    out.push('            _labs = ' + JSON.stringify(labs))
    out.push('            _notes = ' + JSON.stringify(notes))
    out.push('            _n = max(1, len(_labs))')
    out.push('            fig.add(Line([-3.2, 0, 0], [3.2, 0, 0], color=C_AUX, stroke_width=5))')
    out.push('            for _i in range(_n):')
    out.push('                _x = -3.2 + 6.4 * (_i + 0.5) / _n')
    out.push('                _up = (_i % 2 == 0)')
    out.push('                figp.add(Dot([_x, 0, 0], color=(C_MARK if _up else C_CURVE), radius=0.09))')
    out.push('                _lab = safe_text(_labs[_i], 22, C_HEAD).move_to([_x, 0.85 if _up else -0.85, 0])')
    out.push('                figp.add(_lab)')
    out.push('                if _notes[_i]:')
    out.push('                    figp.add(safe_text(_notes[_i], 17, C_TEXT).next_to(_lab, UP if _up else DOWN, buff=0.1))')
    // 位置由场景统一摆放（VGroup(fig, figp).move_to），这里不动
    return out
  }
  if (kind === 'axes') {
    const xr = Array.isArray(fig.xRange) && fig.xRange.length >= 2 ? fig.xRange : [-3, 3]
    const yr = Array.isArray(fig.yRange) && fig.yRange.length >= 2 ? fig.yRange : [-2, 3]
    let x0 = Number(xr[0]), x1 = Number(xr[1]), y0 = Number(yr[0]), y1 = Number(yr[1])
    if (!Number.isFinite(x0) || !Number.isFinite(x1) || x1 - x0 < 0.5) { x0 = -3; x1 = 3 }
    if (!Number.isFinite(y0) || !Number.isFinite(y1) || y1 - y0 < 0.5) { y0 = -2; y1 = 3 }
    const stepX = Math.max(0.5, Math.round(((x1 - x0) / 4) * 10) / 10)
    const stepY = Math.max(0.5, Math.round(((y1 - y0) / 4) * 10) / 10)
    out.push('            _ax = Axes(x_range=[' + pyNum(x0) + ',' + pyNum(x1) + ',' + pyNum(stepX) + '], y_range=[' + pyNum(y0) + ',' + pyNum(y1) + ',' + pyNum(stepY) + '], x_length=4.4, y_length=3.3, tips=False, axis_config={"color": C_AUX})')
    out.push('            fig.add(_ax)')
    const fns = Array.isArray(fig.functions) ? fig.functions : []
    fns.slice(0, 3).forEach((fn: any, fi: number) => {
      const expr = safeExpr(typeof fn === 'string' ? fn : fn?.expr)
      const fr = Array.isArray(fn?.xRange) && fn.xRange.length >= 2 ? fn.xRange : null
      const fx0 = fr ? Number(fr[0]) : x0
      const fx1 = fr ? Number(fr[1]) : x1
      out.push('            _f' + fi + ' = lambda x: (' + expr + ')')
      out.push('            fig.add(_ax.plot(_f' + fi + ', x_range=[' + pyNum(fx0, x0) + ',' + pyNum(fx1, x1) + '], color=C_CURVE))')
    })
    const curves = Array.isArray(fig.curves) ? fig.curves : []
    for (const cv of curves.slice(0, 3)) {
      if (!Array.isArray(cv) || cv.length < 2) continue
      const xs = cv.map((q: any) => pyNum(Number(q?.[0]))).join(', ')
      const ys = cv.map((q: any) => pyNum(Number(q?.[1]))).join(', ')
      out.push('            fig.add(make_smooth(_ax, np.array([' + xs + ']), np.array([' + ys + ']), C_CURVE))')
    }
    if (fns.length) {
      const tans = Array.isArray(fig.tangents) ? fig.tangents : []
      tans.slice(0, 3).forEach((t0: any) => {
        const xv = Array.isArray(t0) ? Number(t0[0]) : Number(t0)
        if (!Number.isFinite(xv)) return
        out.push('            fig.add(add_tangent(_ax, _f0, ' + pyNum(xv) + ', C_MARK))')
      })
    }
    const lines = Array.isArray(fig.lines) ? fig.lines : []
    for (const ln of lines.slice(0, 4)) {
      if (!Array.isArray(ln) || ln.length < 2) continue
      out.push('            fig.add(Line(_ax.c2p(' + pyNum(Number(ln[0]?.[0])) + ',' + pyNum(Number(ln[0]?.[1])) + '), _ax.c2p(' + pyNum(Number(ln[1]?.[0])) + ',' + pyNum(Number(ln[1]?.[1])) + '), color=C_AUX, stroke_width=3))')
    }
    const pts = Array.isArray(fig.points) ? fig.points : []
    for (const pt of pts.slice(0, 6)) {
      const x = Number(pt?.[0]) || 0, y = Number(pt?.[1]) || 0
      const lab = pt?.[2] !== undefined ? String(pt[2]) : ''
      out.push('            _p = Dot(_ax.c2p(' + pyNum(x) + ',' + pyNum(y) + '), color=C_MARK, radius=0.07)')
      out.push('            figp.add(_p)')
      if (lab) out.push('            figp.add(safe_text(' + pyStr(lab) + ', 22, C_MARK).next_to(_p, UP, buff=0.08))')
    }
    // 位置由场景统一摆放（VGroup(fig, figp).move_to），这里不动
    return out
  }
  return out
}

/**
 * 由结构化 spec 生成 Manim 场景。
 *
 * 关键点：Python 由本软件生成，语法一定正确；每段都包在 try/except 里，
 * 图形参数写坏也不会让整段渲染失败（退化成文字），因此只要 spec 能解析出来，
 * 就一定能渲染出带声音的视频。
 *
 * 动画原则：能「演过程」的绝不直接给结果——文本逐条出现、曲线画出来、
 * 公式用 TransformMatchingTex 一步步变形过去。
 *
 * 注意：一段里只能有一个 self.wait()。时长回写（applySectionWaits）会把段内
 * 每一个 self.wait 都改成同一目标值，多个 wait 会把这一段拉长好几倍。
 */
/** Manim 场景的配色：「Skill 配色」时用 skill 声明的底板 */
function manimThemeOf(m: ManimConfig): string {
  if (m.htmlTheme !== 'skill') return m.htmlTheme || 'default'
  const ct = skillCustomTheme(String(m.skillId || ''))
  return String((ct && ct.base) || getSkill(String(m.skillId || ''))?.theme || 'default')
}

function buildSceneFromSpec(spec: any, themeId = 'default'): string {
  const title = String(spec?.title || '数学讲解')
  const segs: any[] = Array.isArray(spec?.segments) ? spec.segments : []
  const st = THEME_STYLE[String(themeId)] || THEME_STYLE.default
  const out: string[] = []
  out.push('from manim import *')
  out.push('import numpy as np')
  out.push('from numpy import sin, cos, tan, log, exp, sqrt, pi, e')
  out.push('')
  out.push('CN = ' + pyStr(st.font))
  out.push('C_TITLE = ' + pyStr(st.title))
  out.push('C_HEAD = ' + pyStr(st.head))
  out.push('C_TEXT = ' + pyStr(st.text))
  out.push('C_FORMULA = ' + pyStr(st.formula))
  out.push('C_CURVE = ' + pyStr(st.curve))
  out.push('C_AUX = ' + pyStr(st.aux))
  out.push('C_MARK = ' + pyStr(st.mark))
  out.push('config.background_color = ' + pyStr(st.bg))
  out.push('')
  out.push('def make_smooth(ax, xs, ys, color=None):')
  out.push('    color = color or C_CURVE')
  out.push('    try:')
  out.push('        from scipy.interpolate import make_interp_spline')
  out.push('        k = min(3, len(xs) - 1)')
  out.push('        if k >= 1:')
  out.push('            sp = make_interp_spline(xs, ys, k=k)')
  out.push('            return ax.plot(lambda x: sp(x), x_range=[float(np.min(xs)), float(np.max(xs))], color=color)')
  out.push('    except Exception:')
  out.push('        pass')
  out.push('    return ax.plot_line_graph(xs, ys, add_vertex_dots=False, line_color=color)')
  out.push('')
  out.push('def add_tangent(ax, f, x0, color=None):')
  out.push('    color = color or C_MARK')
  out.push('    h = 1e-4')
  out.push('    m = (f(x0 + h) - f(x0 - h)) / (2 * h)')
  out.push('    return ax.plot(lambda x: f(x0) + m * (x - x0), x_range=[x0 - 1.0, x0 + 1.0], color=color)')
  out.push('')
  out.push('def safe_tex(s, scale=1.0, color=None):')
  out.push('    color = color or C_FORMULA')
  out.push('    try:')
  out.push('        m = MathTex(s, color=color)')
  out.push('        m.scale(scale)')
  out.push('        return m')
  out.push('    except Exception:')
  out.push('        return Text(s, font=CN, font_size=int(30 * scale), color=color)')
  out.push('')
  out.push('def safe_text(s, size=28, color=None):')
  out.push('    color = color or C_TEXT')
  out.push('    return Text(s, font=CN, font_size=size, color=color)')
  out.push('')
  out.push('class TeachScene(Scene):')
  out.push('    def construct(self):')
  segs.forEach((seg, i) => {
    const seconds = Math.max(2, Number(seg?.seconds) || 8)
    const heading = String(seg?.heading || '')
    const lines: string[] = Array.isArray(seg?.lines) ? seg.lines.slice(0, 3).map((x: any) => String(x)) : []
    const formulas: string[] = Array.isArray(seg?.formulas) ? seg.formulas.slice(0, 3).map((x: any) => String(x)) : []
    const steps: any[] = Array.isArray(seg?.steps) ? seg.steps.filter((s: any) => s && s.tex).slice(0, 6) : []
    const figLines = figureCode(seg?.figure)
    const images: any[] = Array.isArray(seg?.images) ? seg.images.slice(0, 2) : []
    if (images.length) {
      figLines.push('            fig = VGroup()')
      figLines.push('            figp = VGroup()')
      figLines.push('            fig_anim = "fade"')
      figLines.push('            _img = Group()')
      images.forEach((im: any) => {
        figLines.push('            try:')
        figLines.push('                _im = ImageMobject(' + pyStr(String(im.file)) + ')')
        figLines.push('                _im.set_height(2.15)')
        figLines.push('                _img.add(_im)')
        if (im && im.caption) {
          figLines.push('                _img.add(safe_text(' + pyStr(String(im.caption)) + ', 20, C_TEXT))')
        }
        figLines.push('            except Exception:')
        figLines.push('                pass')
      })
      figLines.push('            if len(_img):')
      figLines.push('                _img.arrange(DOWN, buff=0.18)')
      figLines.push('                fig.add(_img)')
      figLines.push('                figp.add(Rectangle(width=3.9, height=2.7, color=C_AUX, stroke_width=2).move_to(_img.get_center()))')
    }
    const hasFig = figLines.length > 0
    const animCount = steps.length > 0 ? steps.length + 1 : lines.length + formulas.length + 3
    const rt = Math.max(0.45, Math.min(1.3, (seconds - 1.2) / Math.max(2, animCount)))
    out.push('        self.next_section(' + pyStr(seg?.section || 's' + (i + 1)) + ')')
    out.push('        try:')
    out.push('            if self.mobjects:')
    out.push('                self.play(*[FadeOut(m) for m in self.mobjects], run_time=0.3)')
    out.push('            parts = []')
    if (i === 0) out.push('            parts.append(safe_text(' + pyStr(title) + ', 38, C_TITLE))')
    if (heading) out.push('            parts.append(safe_text(' + pyStr(heading) + ', 30, C_HEAD))')
    const topParts: string[] = []
    for (const l of lines) topParts.push('            parts.append(safe_text(' + pyStr(l) + ', 25, C_TEXT))')
    // 有推导步骤时：公式不进文字块，改用 TransformMatchingTex 逐帧变形
    if (!steps.length) {
      for (const f of formulas) topParts.push('            parts.append(safe_tex(' + pyStr(f) + ', 1.0, C_FORMULA))')
    }
    for (const line of topParts) out.push(line)
    if (hasFig) {
      for (const fl of figLines) out.push(fl)
      out.push('            VGroup(fig, figp).move_to(LEFT * 3.3)')
      out.push('            if fig_anim == "fade":')
      out.push('                self.play(FadeIn(fig, shift=UP * 0.15), FadeIn(figp), run_time=' + pyNum(Math.min(1.4, rt + 0.4), 1.2) + ')')
      out.push('            elif fig_anim == "grow":')
      out.push('                self.play(LaggedStart(*[GrowFromEdge(_m, DOWN) for _m in fig], lag_ratio=0.15), FadeIn(figp), run_time=' + pyNum(Math.min(1.6, rt + 0.5), 1.2) + ')')
      out.push('            else:')
      out.push('                self.play(Create(fig), FadeIn(figp, shift=UP * 0.2), run_time=' + pyNum(Math.min(1.6, rt + 0.5), 1.2) + ')')
      out.push('            content = VGroup(*parts) if parts else VGroup()')
      out.push('            if len(content):')
      out.push('                content.scale(0.9).next_to(VGroup(fig, figp), RIGHT, buff=0.5)')
      out.push('                self.play(LaggedStart(*[FadeIn(p, shift=UP * 0.15) for p in content], lag_ratio=0.35), run_time=' + pyNum(Math.min(2.0, rt * 2), 1.4) + ')')
    } else {
      out.push('            content = VGroup(*parts)')
      out.push('            content.scale(0.95).move_to(UP * 0.6 if ' + (steps.length ? 'True' : 'False') + ' else UP * 0.2)')
      out.push('            self.play(LaggedStart(*[FadeIn(p, shift=UP * 0.15) for p in content], lag_ratio=0.3), run_time=' + pyNum(Math.min(2.0, rt * 2), 1.4) + ')')
    }
    if (steps.length) {
      out.push('            _steps = [')
      for (const s of steps) {
        const note = s?.note ? pyStr(String(s.note)) : "''"
        out.push('                (' + pyStr(String(s.tex)) + ', ' + note + '),')
      }
      out.push('            ]')
      out.push('            _rt = ' + pyNum(Math.max(0.5, Math.min(1.3, (seconds - 1.4) / Math.max(2, steps.length + 1))), 1.2))
      out.push('            _cur = safe_tex(_steps[0][0], 1.05, C_FORMULA)')
      if (hasFig) {
        out.push('            _cur.next_to(VGroup(fig, figp), RIGHT, buff=0.6)')
      } else {
        out.push('            _cur.next_to(content, DOWN, buff=0.55) if len(content) else _cur.move_to(DOWN * 1.6)')
      }
      out.push('            self.play(Write(_cur), run_time=_rt)')
      out.push('            if _steps[0][1]:')
      out.push('                _n0 = safe_text(_steps[0][1], 22, C_TEXT).next_to(_cur, DOWN, buff=0.28)')
      out.push('                self.play(FadeIn(_n0, shift=UP * 0.1), run_time=0.35)')
      out.push('            for _k in range(1, len(_steps)):')
      out.push('                _nx = safe_tex(_steps[_k][0], 1.05, C_FORMULA)')
      out.push('                _nx.move_to(_cur)')
      out.push('                try:')
      out.push('                    self.play(TransformMatchingTex(_cur, _nx, transform_mismatches=True), run_time=_rt)')
      out.push('                except Exception:')
      out.push('                    self.play(ReplacementTransform(_cur, _nx), run_time=_rt)')
      out.push('                _cur = _nx')
      out.push('                if _steps[_k][1]:')
      out.push('                    _nk = safe_text(_steps[_k][1], 22, C_TEXT).next_to(_cur, DOWN, buff=0.28)')
      out.push('                    self.play(FadeIn(_nk, shift=UP * 0.1), run_time=0.3)')
    }
    out.push('            self.wait(' + pyNum(seconds, 8) + ')')
    out.push('        except Exception:')
    out.push('            _fb = safe_text(' + pyStr(String(seg?.narration || '')) + ', 26, C_TEXT)')
    out.push('            self.play(FadeIn(_fb), run_time=0.8)')
    out.push('            self.wait(' + pyNum(seconds, 8) + ')')
  })
  if (!segs.length) out.push('        self.wait(1)')
  return out.join(String.fromCharCode(10))
}
/**
 * 联网配图：按关键词去 Wikimedia Commons 检索并下载第一张可用图片。
 *
 * 之所以不用「本地插图」：教学视频里的配图应该是内容相关的真实图片，
 * 由 AI 在生成脚本时提出检索词，这里负责取图 + 记录来源（可写进资料来源页）。
 * Commons 的内容可自由使用（多为 CC 许可），且提供来源页与作者信息。
 */
/**
 * 用 Node 的 https 抓取（不要用全局 fetch：Electron 主进程里它走 Chromium 网络栈，
 * 在本机代理环境下会直接 fetch failed，而 node:https 不受影响）。
 */
function nodeGet(url: string, redirects = 0): Promise<{ status: number; body: Buffer; type: string }> {
  return new Promise((resolve, reject) => {
    if (redirects > 4) return reject(new Error('too many redirects'))
    const isHttps = /^https:/i.test(url)
    const go = isHttps ? httpGet : httpGetPlain
    const req = go(
      url,
      { headers: { 'User-Agent': 'YumeChat/1.12 (teaching mode)', Accept: '*/*' }, timeout: 20000 },
      (res) => {
        const code = res.statusCode || 0
        if (code >= 300 && code < 400 && res.headers.location) {
          res.resume()
          const next = new URL(String(res.headers.location), url).toString()
          resolve(nodeGet(next, redirects + 1))
          return
        }
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({ status: code, body: Buffer.concat(chunks), type: String(res.headers['content-type'] || '') })
        )
      }
    )
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

/** 优先走 Electron 的 net.fetch：它用 Chromium 网络栈，会读取系统代理设置（本机是 127.0.0.1:10090） */
async function netGet(url: string): Promise<{ status: number; body: Buffer; type: string }> {
  const { net } = await import('electron')
  const res = await net.fetch(url, { headers: { 'User-Agent': 'YumeChat/1.12 (teaching mode)' } })
  const ab = await res.arrayBuffer()
  return { status: res.status, body: Buffer.from(ab), type: String(res.headers.get('content-type') || '') }
}

/** 取一个 URL：先试 Chromium（吃系统代理），失败再退回 node:https */
async function fetchUrl(url: string): Promise<{ status: number; body: Buffer; type: string }> {
  try {
    const r = await netGet(url)
    if (r.status > 0) return r
  } catch {
    /* 换 node */
  }
  return nodeGet(url)
}

async function fetchOpenverseImage(
  query: string,
  outDir: string,
  idx: number
): Promise<{ file: string; page: string; credit: string } | null> {
  const api = 'https://api.openverse.org/v1/images/?page_size=10&mature=false&q=' + encodeURIComponent(query)
  let j: any = null
  try {
    const r = await fetchUrl(api)
    if (r.status < 200 || r.status >= 300) return null
    j = JSON.parse(r.body.toString('utf-8'))
  } catch {
    return null
  }
  const items: any[] = Array.isArray(j?.results) ? j.results : []
  for (const it of items) {
    const url = String(it?.url || '')
    if (!/^https?:\/\//.test(url)) continue
    if (!/\.(jpe?g|png|webp)(\?|$)/i.test(url)) continue
    // 许可过滤：只收 CC0 / PDM / BY / BY-SA；排除 NC（非商用）与 ND（禁止演绎），
    // 否则用户把讲解视频发到平台上会有版权风险。
    const licRaw = String(it?.license || '').toLowerCase()
    const licOk = /^(cc0|pdm|by|by-sa)$/.test(licRaw) || licRaw === 'pdm'
    if (licRaw && !licOk) continue
    try {
      const img = await fetchUrl(url)
      if (img.status < 200 || img.status >= 300) continue
      const buf = img.body
      if (buf.length < 3000 || buf.length > 9 * 1024 * 1024) continue
      const ext = /\.png(\?|$)/i.test(url) ? '.png' : /\.webp(\?|$)/i.test(url) ? '.webp' : '.jpg'
      const file = join(outDir, 'img' + idx + ext)
      writeFileSync(file, buf)
      const creator = String(it?.creator || '').trim()
      const lic = String(it?.license || 'CC').toUpperCase()
      return { file, page: String(it?.foreign_landing_url || it?.url || url), credit: (creator ? creator + ' / ' : '') + lic }
    } catch {
      /* next */
    }
  }
  return null
}

/** 统一配图入口：Openverse → Wikimedia Commons → 拆词重试；失败明确告知 */
async function resolveOneImage(
  query: string,
  outDir: string,
  idx: number,
  emit: Emit,
  projectId: string
): Promise<{ file: string; page: string; credit: string } | null> {
  const tries = [query]
  const brief = String(query).split(/[\s,，、;；]+/).filter(Boolean).slice(0, 3).join(' ')
  if (brief && brief !== query) tries.push(brief)
  for (const q of tries) {
    const a = await fetchOpenverseImage(q, outDir, idx)
    if (a) return a
    const b = await fetchCommonsImage(q, outDir, idx)
    if (b) return b
  }
  emit({ projectId, phase: 'scripting', message: '配图没找到（已试 Openverse + Commons）：' + query })
  return null
}

async function fetchCommonsImage(
  query: string,
  outDir: string,
  idx: number
): Promise<{ file: string; page: string; credit: string } | null> {
  const api =
    'https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search' +
    '&gsrsearch=' + encodeURIComponent(query) +
    '&gsrnamespace=6&gsrlimit=6&prop=imageinfo&iiprop=url|extmetadata|mime&iiurlwidth=1280'
  const r = await fetchUrl(api)
  const j: any = JSON.parse(r.body.toString('utf-8'))
  const pages: any[] = j?.query?.pages ? (Object.values(j.query.pages) as any[]) : []
  for (const pg of pages) {
    const info = pg?.imageinfo?.[0]
    if (!info) continue
    const mime = String(info.mime || '')
    if (!/^image\/(jpeg|png|webp)$/.test(mime)) continue
    const url = String(info.thumburl || info.url || '')
    if (!/^https?:\/\//.test(url)) continue
    try {
      const img = await fetchUrl(url)
      if (img.status < 200 || img.status >= 300) continue
      const buf = img.body
      if (buf.length < 3000 || buf.length > 9 * 1024 * 1024) continue
      const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg'
      const file = join(outDir, 'img' + idx + ext)
      writeFileSync(file, buf)
      const md = info.extmetadata || {}
      const credit =
        String(md?.Artist?.value || '')
          .replace(/<[^>]+>/g, '')
          .trim()
          .slice(0, 60) || 'Wikimedia Commons'
      return { file, page: String(info.descriptionurl || pg?.title || url), credit }
    } catch {
      /* 换下一张 */
    }
  }
  return null
}

/** 把 spec 里请求的配图都抓下来，写回 spec.segments[i].images 与 project.sources */
async function resolveSpecImages(project: TeachProject, spec: any, cfg: any, emit: Emit): Promise<void> {
  if (!cfg?.referenceImages) return
  const dir = projectDir(project.id)
  const assets = join(dir, 'assets')
  try {
    mkdirSync(assets, { recursive: true })
  } catch {
    /* ignore */
  }
  const sources: { title?: string; url: string }[] = Array.isArray(project.sources) ? project.sources : []
  let idx = 0
  let ok = 0
  for (let i = 0; i < (spec?.segments || []).length; i++) {
    const seg = spec.segments[i]
    const want: any[] = Array.isArray(seg?.images) ? seg.images.slice(0, 2) : []
    if (!want.length) continue
    const got: any[] = []
    for (const w of want) {
      const query = String(w?.query || w?.caption || '').trim()
      const direct = String(w?.url || '').trim()
      idx++
      emit({ projectId: project.id, phase: 'scripting', message: '正在联网找配图：' + (query || direct) })
      try {
        if (/^https?:\/\//.test(direct)) {
          const r = await fetchUrl(direct)
          if (r.status >= 200 && r.status < 300) {
            const buf = r.body
            if (buf.length >= 3000 && buf.length <= 9 * 1024 * 1024) {
              const file = join(assets, 'img' + idx + '.jpg')
              writeFileSync(file, buf)
              got.push({ file, caption: String(w?.caption || ''), page: direct, credit: '' })
              sources.push({ title: String(w?.caption || '配图'), url: direct })
              ok++
            }
          }
        } else if (query) {
          const found = await resolveOneImage(query, assets, idx, emit, project.id)
          if (found) {
            got.push({ file: found.file, caption: String(w?.caption || query), page: found.page, credit: found.credit })
            sources.push({ title: String(w?.caption || query), url: found.page })
            ok++
          }
        }
      } catch (e: any) {
        emit({ projectId: project.id, phase: 'scripting', message: '配图失败（跳过）：' + String(e?.message || e).slice(0, 80) })
      }
    }
    if (got.length) seg.images = got
    else delete seg.images
  }
  project.sources = sources
  if (ok) emit({ projectId: project.id, phase: 'scripting', message: '已引用 ' + ok + ' 张网图（来源会写进视频结尾）' })
}

/**
 * 用一份写好的 spec 直接生成一条内置演示（不走智能体）：
 * 配音 → 网页动画渲染 → 合流 → 把产物写回 runtime/demo/<id>。
 *
 * 这样内置示范既能展示最新渲染器（含配图、分步公式、资料来源），
 * 又不需要用户机器上装 Manim 或联网。
 */
export async function buildDemoLesson(id: string, cfg: ManimConfig): Promise<string> {
  const lines: string[] = []
  const src = join(app.getAppPath(), 'runtime', 'demo-src', id, 'plan.json')
  const outDir = join(app.getAppPath(), 'runtime', 'demo', id)
  if (!existsSync(src)) return '找不到演示脚本：' + src
  const spec = JSON.parse(readFileSync(src, 'utf-8').replace(/^\uFEFF/, ''))
  const project: TeachProject = {
    id: 'demo-' + id,
    title: String(spec.title || id),
    question: String(spec.question || ''),
    brief: String(spec.brief || ''),
    segments: (spec.segments || []).map((s: any, i: number) => ({
      id: 'seg' + (i + 1),
      section: String(s.section || 's' + (i + 1)),
      narration: String(s.narration || ''),
      seconds: Math.max(2, Number(s.seconds) || 8)
    })),
    sceneFile: '',
    videoFile: '',
    status: 'draft',
    log: '',
    createdAt: Date.now(),
    updatedAt: Date.now()
  }
  const emit = (e: any): void => {
    lines.push('[' + e.phase + '] ' + String(e.message || '').slice(0, 120))
  }
  const dir = projectDir(project.id)
  mkdirSync(dir, { recursive: true })
  saveProject(project)

  // 配图（联网抓一张，失败也不影响）——必须在写 spec.json 之前，
  // 因为渲染器是读磁盘上的 spec.json 来决定画不画图的
  try {
    await resolveSpecImages(project, spec, { ...cfg, referenceImages: true }, emit)
  } catch (e: any) {
    lines.push('配图失败：' + String(e?.message || e))
  }
  writeFileSync(join(dir, 'spec.json'), JSON.stringify(spec, null, 2), 'utf-8')

  // 每条演示可以在 plan.json 里指定自己的画面样式（日语用信息图、数学用默认深色、物理用黑板）
  const theme = String(spec.theme || 'infographic')
  const deps = { agent: {} as any, manim: { ...cfg, rendererMode: 'html' as const, htmlTheme: theme, narration: true, subtitles: true, burnSubtitles: true } }
  const voiced = await narrate(project, { ...deps, chatEngine: 'edge' } as any, emit, () => ({ voice: null, cfg: {} }))
  const out = await renderHtmlScene(voiced, deps, emit)
  lines.push('渲染状态：' + out.status + (out.error ? ' / ' + out.error : ''))
  if (out.status !== 'ready' || !out.videoFile || !existsSync(out.videoFile)) {
    lines.push('RESULT: FAILED')
    return lines.join(String.fromCharCode(10))
  }

  // 写回内置演示目录
  mkdirSync(outDir, { recursive: true })
  mkdirSync(join(outDir, 'voice'), { recursive: true })
  cpSync(out.videoFile, join(outDir, 'demo.mp4'))
  for (const seg of out.segments) {
    const name = seg.voiceUrl ? seg.voiceUrl.split('/').pop() || '' : ''
    if (!name) continue
    const from = join(dir, 'voice', name)
    if (existsSync(from)) cpSync(from, join(outDir, 'voice', seg.section + '.mp3'))
  }
  let acc = 0
  const planOut: any = {
    title: spec.title,
    question: spec.question,
    brief: spec.brief,
    totalDuration: out.duration || 0,
    burnedSubs: !!out.burnedSubs,
    segments: (spec.segments || []).map((s: any, i: number) => {
      const seg = out.segments[i] || ({} as any)
      const dur = Math.max(1, seg.videoDur || seg.measured || s.seconds || 5)
      const o = {
        section: s.section,
        narration: s.narration,
        seconds: s.seconds,
        heading: s.heading,
        lines: s.lines,
        formulas: s.formulas,
        steps: s.steps,
        figure: s.figure,
        images: s.images,
        measured: seg.measured,
        videoStart: acc,
        videoDur: dur
      }
      acc += dur
      return o
    })
  }
  writeFileSync(join(outDir, 'plan.json'), JSON.stringify(planOut, null, 2), 'utf-8')
  cpSync(join(dir, 'spec.json'), join(outDir, 'spec.json'))
  lines.push('演示已生成：' + outDir)
  lines.push('总时长：' + (out.duration || 0).toFixed(1) + 's')
  lines.push('RESULT: ALL PASS')
  return lines.join(String.fromCharCode(10))
}

export interface TeachDeps {
  agent: AgentConfig
  manim: ManimConfig
}

export async function planAndScript(project: TeachProject, deps: TeachDeps, emit: Emit): Promise<TeachProject> {
  const dir = projectDir(project.id)
  const env = await detectEnv(deps.manim)
  emit({ projectId: project.id, phase: "planning", message: "环境：" + env.message })

  project.status = "scripting"
  saveProject(project)

  /*
   * 只让智能体产出「结构化脚本 JSON」，Manim 的 python 由本软件生成。
   * 这样模型不再需要写 Manim API，从根上避免语法错误 / 不存在的 API / 回复被截断。
   */
  // 教练提示词：设置里的内容如果太短/为空，就用内置完整版，避免"没传完"
  const coachRaw = (deps.manim.coachPrompt || "").trim()
  // 只使用用户自己写的内容；内置默认提示词不再自动注入（用户可改用 skill 或自由发挥）
  const coach = deps.manim.coachPromptEnabled ? coachRaw : ""
  project.log = (project.log + "\n[coach] enabled=" + deps.manim.coachPromptEnabled + " len=" + coach.length + "\n").slice(-20000)

  let spec: any = null
  let hfHtml = ''
  /*
   * 每次「生成讲解脚本」都用全新的会话。
   *
   * 以前会话键 teach-spec-<id> 会被记住，重新生成时接着上一次的对话往下聊：模型看得到自己上一版的回答，
   * 会照着它写——用户换了讲法 / 风格 / 教练提示词也「不生效」。只有同一次生成里的格式重试才共用会话。
   */
  const specAgent: AgentConfig = { ...deps.agent, dshSessionMap: {} }
  for (let attempt = 0; attempt < 2; attempt++) {
    emit({
      projectId: project.id,
      phase: "scripting",
      message: attempt === 0 ? "智能体正在设计分段讲解脚本" : "脚本不可解析，重试一次"
    })
    const promptText = buildSpecPrompt(project, attempt > 0, coach, deps.manim)
    // 完整提示词单独留一份：执行日志是滚动窗口，长提示词会被截断/滚掉
    project.prompt = promptText
    try {
      writeFileSync(join(dir, 'prompt.txt'), promptText, 'utf-8')
    } catch {
      /* ignore */
    }
    emit({
      projectId: project.id,
      phase: 'scripting',
      message: '本次请求提示词共 ' + promptText.length + ' 字，可在上方「本次请求提示词」查看全文'
    })
    const run = await dshService.run(specAgent, promptText, "teach-spec-" + project.id, { cwd: dir, cwdOptional: true })
    if (run.cancelled) {
      project.status = "error"
      project.error = "已取消"
      saveProject(project)
      emit({ projectId: project.id, phase: "error", message: "已取消" })
      return project
    }
    project.log = (project.log + "\n--- spec agent ---\n" + (run.error || run.text || "")).slice(-20000)
    if (!run.ok) {
      project.status = "error"
      project.error = run.error || "智能体执行失败"
      saveProject(project)
      emit({ projectId: project.id, phase: "error", message: project.error })
      return project
    }
    spec = extractJsonWithSegments(run.text)
    if (!spec) {
      const planPath = join(dir, "plan.json")
      if (existsSync(planPath)) {
        try {
          const j = JSON.parse(readFileSync(planPath, "utf-8").replace(/^\uFEFF/, ""))
          if (j && Array.isArray(j.segments) && j.segments.length) spec = j
        } catch {
          /* ignore */
        }
      }
    }
    if (deps.manim.rendererMode === 'hyperframes') {
      const hf = extractFence(run.text, 'html')
      if (hf && /data-(composition-id|start|duration)/i.test(hf)) hfHtml = hf
    }
    if (spec && Array.isArray(spec.segments) && spec.segments.length) break
    project.log = (project.log + "\n--- 脚本回复尾部 ---\n" + String(run.text || "").slice(-1200)).slice(-20000)
    spec = null
  }
  if (!spec || !Array.isArray(spec.segments) || !spec.segments.length) {
    project.status = "error"
    project.error = "智能体没有给出可用的分段脚本（json 代码块）"
    saveProject(project)
    emit({ projectId: project.id, phase: "error", message: project.error })
    return project
  }

  // 讲日语时把混进来的英文单词清掉（用户明确要求：日语讲解里不要出现英文）。
  // 公式与 steps.tex 不动，那里本来就需要拉丁字母。
  if (deps.manim.explainLanguage === 'ja') {
    const stripEn = (s: any): string =>
      String(s == null ? '' : s)
        .replace(/[A-Za-z][A-Za-z'’-]{1,}/g, '')
        .replace(/\s{2,}/g, ' ')
        .replace(/\s+([，。、！？）」』])/g, '$1')
        .trim()
    let hit = 0
    for (const sg of spec.segments || []) {
      const n0 = String(sg?.narration || '')
      sg.narration = stripEn(n0)
      if (sg.narration !== n0) hit++
      if (sg?.heading) sg.heading = stripEn(sg.heading)
      if (Array.isArray(sg?.lines)) sg.lines = sg.lines.map(stripEn).filter(Boolean)
      const fg = sg?.figure
      if (fg && typeof fg === 'object') {
        if (fg.caption) fg.caption = stripEn(fg.caption)
        if (Array.isArray(fg.tokens)) fg.tokens = fg.tokens.map((x: any) => ({ ...x, role: stripEn(x?.role) }))
        if (Array.isArray(fg.columns)) fg.columns = fg.columns.map(stripEn)
        if (Array.isArray(fg.rows)) fg.rows = fg.rows.map((r: any) => (Array.isArray(r) ? r.map(stripEn) : r))
        if (Array.isArray(fg.items)) fg.items = fg.items.map((x: any) => ({ title: stripEn(x?.title), lines: (x?.lines || []).map(stripEn) }))
        if (Array.isArray(fg.steps)) fg.steps = fg.steps.map(stripEn)
      }
      if (Array.isArray(sg?.images)) sg.images = sg.images.map((x: any) => ({ ...x, caption: stripEn(x?.caption) }))
    }
    if (hit) emit({ projectId: project.id, phase: 'scripting', message: '日语讲解：已清理 ' + hit + ' 段旁白里混进来的英文' })
  }

  // 联网配图：按脚本里的检索词取图，并把来源记进 project.sources
  if (deps.manim.referenceImages) {
    try {
      await resolveSpecImages(project, spec, deps.manim, emit)
    } catch (e: any) {
      project.log = (project.log + "\n[img] " + String(e?.message || e)).slice(-20000)
      emit({ projectId: project.id, phase: "scripting", message: "配图出错（跳过）：" + String(e?.message || e).slice(0, 90) })
    }
  }

  const segs: TeachSegment[] = spec.segments.map((sg: any, i: number) => ({
    id: "seg" + (i + 1),
    section: String(sg.section || "s" + (i + 1)),
    narration: String(sg.narration || ""),
    seconds: Math.max(2, Number(sg.seconds) || 5),
    images: Array.isArray(sg.images) ? sg.images : undefined
  }))

  // 结尾「资料来源」页：只在有来源且用户没关掉时加
  if (deps.manim.showSources !== false && (project.sources || []).length) {
    const host = (u: string): string => {
      try {
        return String(new URL(u).host)
      } catch {
        return String(u).replace(/^https?:\/\//, '').split('/')[0]
      }
    }
    const lines = (project.sources || []).slice(0, 6).map((s) => {
      const name = String(s.title || host(s.url)).replace(/\s+/g, ' ').trim()
      return (name.length > 16 ? name.slice(0, 16) + '…' : name) + ' · ' + host(s.url)
    })
    spec.segments.push({
      section: 'sources',
      heading: '资料来源',
      lines,
      formulas: [],
      figure: null,
      seconds: Math.max(5, lines.length * 1.4)
    })
    segs.push({ id: 'seg' + (segs.length + 1), section: 'sources', narration: '', seconds: Math.max(5, lines.length * 1.4) })
    emit({ projectId: project.id, phase: 'scripting', message: '已在结尾加入「资料来源」页（' + lines.length + ' 条）' })
  }
  // 用户自定义了总时长：把各段按比例缩放到目标（每段至少 2.5 秒），并写回 spec，
  // 因为 Manim 场景与网页动画都直接读 spec 里的 seconds。
  if (deps.manim.durationMode === 'custom') {
    const target = Math.max(20, Number(deps.manim.durationSeconds) || 0)
    const sum = segs.reduce((a2, s2) => a2 + s2.seconds, 0)
    if (target > 0 && sum > 0 && Math.abs(sum - target) / target > 0.1) {
      const k = target / sum
      for (const s2 of segs) s2.seconds = Math.max(2.5, Math.round(s2.seconds * k * 10) / 10)
      let now = segs.reduce((a2, s2) => a2 + s2.seconds, 0)
      let guard = 0
      while (Math.abs(now - target) > 1 && guard++ < 400 && segs.length) {
        const fix = (target - now) / segs.length
        for (const s2 of segs) s2.seconds = Math.max(2.5, s2.seconds + fix)
        now = segs.reduce((a2, s2) => a2 + s2.seconds, 0)
      }
      segs.forEach((s2, i2) => {
        if (spec.segments[i2]) spec.segments[i2].seconds = s2.seconds
      })
      emit({
        projectId: project.id,
        phase: 'scripting',
        message: '已按自定义时长（约 ' + Math.round(target) + ' 秒）重新分配各段节奏'
      })
    }
  }

  project.title = String(spec.title || project.title)
  project.segments = segs
  project.status = "draft"
  project.error = undefined
  saveProject(project)

  try {
    writeFileSync(join(dir, "spec.json"), JSON.stringify(spec, null, 2), "utf-8")
  } catch {
    /* ignore */
  }
  if (deps.manim.rendererMode === 'hyperframes') {
    if (hfHtml) {
      writeFileSync(join(dir, "scene.html"), hfHtml, "utf-8")
      emit({ projectId: project.id, phase: project.status, message: "分镜 HTML 已就绪（HyperFrames 时间轴）" })
    } else {
      emit({
        projectId: project.id,
        phase: project.status,
        message: "这次没有拿到可用的分镜 HTML，渲染时会自动用内置播放器，不影响出片"
      })
    }
  }

  const scenePath = join(dir, "scene.py")
  writeFileSync(scenePath, buildSceneFromSpec(spec, manimThemeOf(deps.manim)), "utf-8")
  project.sceneFile = scenePath
  saveProject(project)
  emit({ projectId: project.id, phase: project.status, message: "脚本就绪，共 " + segs.length + " 段" })
  return project
}

const QUALITY_FLAG: Record<string, string> = { low: '-ql', medium: '-qm', high: '-qh', production: '-qk' }

export function findLatestVideo(dir: string): string {
  // 不能只按 mtime 取「最新」：sections/ 的分段视频与 partial_movie_files/
  // 的中间产物都可能比成片更晚写盘，取错就会把整段讲解变成一小节。
  // 规则：排除中间目录与分段文件，优先 scene 的主产物 TeachScene.mp4。
  const cands: { file: string; score: number; mtime: number }[] = []
  const walk = (p: string, d = 0): void => {
    if (d > 6) return
    let st
    try {
      st = statSync(p)
    } catch {
      return
    }
    if (st.isDirectory()) {
      let names: string[] = []
      try {
        names = readdirSync(p)
      } catch {
        return
      }
      for (const n of names) walk(join(p, n), d + 1)
      return
    }
    if (!/\.(mp4|mov|mkv|webm)$/i.test(p)) return
    if (/(^|[\\/])(sections|partial_movie_files)([\\/]|$)/i.test(p)) return
    const base = basename(p).toLowerCase()
    let score = 2
    if (base === 'teachscene.mp4') score = 3
    else if (/_\d{4}_/.test(base)) return
    cands.push({ file: p, score, mtime: st.mtimeMs })
  }
  walk(dir)
  cands.sort((a, b) => b.score - a.score || b.mtime - a.mtime)
  return cands[0]?.file || ''
}

/**
 * 把旁白的**实测时长**写回 scene.py 的等待时长，让画面节奏与语音对齐。
 *
 * 之前不同步的根因：scene.py 里的 self.wait(N) 用的是 LLM **估算**的秒数，
 * 而旁白是后合的，两者天然对不上。配音完成后必须回来改脚本再渲染。
 *
 * 做法：按 self.next_section("sN") 切块，把每块里第一个 self.wait(x)
 * 的 x 换成该段的实测时长；找不到 next_section 时退回按段顺序替换 wait。
 */
/** 把每段里的 self.wait(...) 统一改成给定值；保留文件头（import/class/def） */
export function applySectionWaits(
  scenePath: string,
  waits: Map<string, number>,
  emit?: Emit,
  projectId = ''
): { ok: boolean; replaced: number; message: string } {
  if (!existsSync(scenePath)) return { ok: false, replaced: 0, message: '找不到 scene.py' }
  if (!waits.size) return { ok: false, replaced: 0, message: '没有可用的时长' }
  let src = readFileSync(scenePath, 'utf-8')
  let replaced = 0
  const waitRe = /self\.wait\(\s*([0-9]*\.?[0-9]+)\s*\)/g
  const parts: { section: string; text: string }[] = []
  const secRe = /next_section\(\s*['\"]([^'\"]+)['\"]\s*\)/g
  const marks: { name: string; index: number; end: number }[] = []
  let m: RegExpExecArray | null
  while ((m = secRe.exec(src))) marks.push({ name: m[1], index: m.index, end: m.index + m[0].length })
  if (marks.length) {
    for (let i = 0; i < marks.length; i++) {
      const stop = i + 1 < marks.length ? marks[i + 1].index : src.length
      parts.push({ section: marks[i].name, text: src.slice(marks[i].end, stop) })
    }
  }
  if (parts.length) {
    // ⚠️ 必须保留第一处 next_section 之前的文件头，否则渲染时报 IndentationError
    const prefix = src.slice(0, marks[0].index)
    const rebuilt = marks.map((mk, i) => {
      const d = waits.get(mk.name)
      let body = parts[i].text
      if (d !== undefined) {
        let hit = 0
        body = body.replace(waitRe, () => {
          hit++
          replaced++
          return 'self.wait(' + d + ')'
        })
        // 模型可能写成 self.wait(seconds) 这种变量参数，数字正则匹配不到；
        // 这时在段尾补一个可回写的 self.wait(时长)，保证节奏能被同步、也一定有画面帧。
        if (hit === 0) {
          body = body.replace(/\s*$/, '\n        self.wait(' + d + ')\n')
          replaced++
        }
      }
      return src.slice(mk.index, mk.end) + body
    })
    src = prefix + rebuilt.join('')
  } else {
    let i = 0
    const order = Array.from(waits.values())
    src = src.replace(waitRe, () => {
      const d = order[Math.min(i, order.length - 1)]
      i++
      if (d === undefined) return 'self.wait(1)'
      replaced++
      return 'self.wait(' + d + ')'
    })
  }
  if (replaced > 0) writeFileSync(scenePath, src, 'utf-8')
  const msg = replaced > 0 ? '已把 ' + replaced + ' 处等待时长改成目标值' : '没有找到可替换的 self.wait()'
  if (emit) emit({ projectId, phase: 'voicing', message: msg })
  return { ok: replaced > 0, replaced, message: msg }
}

export function syncSceneTimings(
  scenePath: string,
  segments: TeachSegment[],
  emit?: Emit,
  projectId = ''
): { ok: boolean; replaced: number; message: string } {
  const waits = new Map<string, number>()
  for (const s of segments) {
    const d = s.measured || s.seconds
    if (d > 0) waits.set(s.section, d)
  }
  const r = applySectionWaits(scenePath, waits, emit, projectId)
  return {
    ok: r.ok,
    replaced: r.replaced,
    message: r.replaced > 0 ? '已把 ' + r.replaced + ' 处等待时长改成实测值' : r.message
  }
}

/**
 * 给每段旁白配音。
 *
 * 引擎可以独立于聊天设置：讲解用一种、聊天用另一种。
 *  - edge      ：免配置在线神经语音，秒级出音，适合讲解
 *  - gpt-sovits：本地服务，可以用角色的音色念讲解
 *  - inherit   ：跟随聊天设置
 *
 * 拿到实测时长后会回填 segments[].measured；渲染完成后还会按 --save_sections
 * 的真实分段时长写回 segments[].videoStart / videoDur，字幕与口型按真实边界对齐。
 * 最后用 ffmpeg 把各段拼成整轨并与画面合流，方便直接打开 mp4 观看。
 */
export async function narrate(
  project: TeachProject,
  deps: TeachDeps,
  emit: Emit,
  ttsOf: (voicePresetId: string) => { voice: any; cfg: any }
): Promise<TeachProject> {
  const m = deps.manim
  if (!m.narration || !project.segments.length) return project
  const dir = projectDir(project.id)
  const voiceDir = join(dir, 'voice')
  mkdirSync(voiceDir, { recursive: true })

  const engine = m.narrationEngine === 'inherit' ? (deps as any).chatEngine || 'edge' : m.narrationEngine
  project.status = 'voicing'
  saveProject(project)
  emit({ projectId: project.id, phase: 'voicing', message: '正在合成旁白（' + engine + '）' })

  const files: string[] = []
  const presetId = (m.narrationVoicePreset || '').trim()
  for (let i = 0; i < project.segments.length; i++) {
    const seg = project.segments[i]
    const text = (seg.narration || '').trim()
    if (!text) continue
    const outBase = join(voiceDir, seg.section)
    let ok = false
    let duration = 0
    let file = ''
    let units: TeachUnit[] = []

    if (engine === 'edge') {
      /*
       * 逐句合成，而不是整段一次合成：
       *  - 中日英混排时每一句各用各的音色（中文音色念日语会变味）；
       *  - 拿到每句的真实时间轴，字幕可以精确跟着语音走。
       */
      /*
       * 两层切分：
       *  句子（units，字幕用）→ 语言片段（实际合成用）。
       * 片段级切分是为了「日语片段只由日语音色念、中文片段只由中文音色念」，
       * 避免中文长句里夹一句日语就被整句读成日语腔。
       */
      const sentences = splitSentenceUnits(text)
      const parts: { file: string; dur: number; text: string; lang: UnitLang }[] = []
      let acc = 0
      let fidx = 0
      for (let k = 0; k < sentences.length; k++) {
        const s = sentences[k]
        const runs = splitLangRuns(s)
        const list = runs.length ? runs : [{ text: s, lang: detectLang(s) }]
        let sentDur = 0
        for (let q = 0; q < list.length; q++) {
          const run = list[q]
          const txt = String(run.text || '').trim()
          if (!txt) continue
          fidx++
          const uf = join(voiceDir, seg.section + '-u' + fidx + '.mp3')
          const r = await edgeSynthesize({ text: txt, voice: pickEdgeVoice(m, run.lang) })
          if (r.ok && r.mp3 && r.mp3.length) {
            writeFileSync(uf, r.mp3)
            const d = r.duration > 0 ? r.duration : await probeAudioDuration(uf)
            parts.push({ file: uf, dur: d, text: txt, lang: run.lang })
            sentDur += d
          }
        }
        if (sentDur > 0) {
          units.push({ text: s, lang: detectLang(s), start: +acc.toFixed(3), dur: +sentDur.toFixed(3) })
          acc += sentDur
        }
      }
      if (parts.length) {
        if (parts.length === 1) {
          file = parts[0].file
        } else {
          const merged = join(voiceDir, seg.section + '.mp3')
          const okMerge = await concatAudio(bundledFfmpeg() || 'ffmpeg', parts.map((x) => x.file), merged, project, emit)
          if (okMerge) {
            file = merged
          } else {
            // 拼不起来就退化成第一句，至少不静音
            file = parts[0].file
            units = units.slice(0, 1)
          }
        }
        duration = units.reduce((a, u) => a + u.dur, 0)
        if (!(duration > 0) && file) duration = await probeAudioDuration(file)
        ok = true
      } else {
        emit({ projectId: project.id, phase: 'voicing', message: '第 ' + (i + 1) + ' 段配音失败：Edge 没有返回音频' })
      }
    } else {
      /*
       * GPT-SoVITS：也按「句子 → 语言片段」拆开合成，但换的是 text_lang 而不是音色。
       * 音色来自同一段参考音频，中日共用；text_lang 决定用哪套文本前端（g2p）——
       * 这正好解决「中日混排时长句被当成一种语言读」的问题。
       */
      const picked = ttsOf(presetId)
      if (!picked?.voice || !picked?.cfg) {
        emit({
          projectId: project.id,
          phase: 'voicing',
          message: '第 ' + (i + 1) + ' 段配音失败：没有可用的 GPT-SoVITS 音色，请先在「语音」里配置音色与参考音频'
        })
      } else {
        const langOfRun = (l: UnitLang): string => (l === 'ja' ? 'ja' : l === 'en' ? 'en' : 'zh')
        const sentences = splitSentenceUnits(text)
        const parts: { file: string; dur: number; text: string; lang: UnitLang }[] = []
        let acc = 0
        let fidx = 0
        for (const s of sentences) {
          const runs = splitLangRuns(s)
          const list = runs.length ? runs : [{ text: s, lang: detectLang(s) }]
          let sentDur = 0
          for (const run of list) {
            const txt = String(run.text || '').trim()
            if (!txt) continue
            fidx++
            const base = join(voiceDir, seg.section + '-u' + fidx)
            const r = await synthGptSovitsToFile(
              txt,
              { ...picked.voice, textLang: langOfRun(run.lang) } as any,
              picked.cfg,
              base
            )
            if (r.ok && r.file) {
              const d = r.duration > 0 ? r.duration : await probeAudioDuration(r.file)
              parts.push({ file: r.file, dur: d, text: txt, lang: run.lang })
              sentDur += d
            }
          }
          if (sentDur > 0) {
            units.push({ text: s, lang: detectLang(s), start: +acc.toFixed(3), dur: +sentDur.toFixed(3) })
            acc += sentDur
          }
        }
        if (parts.length) {
          if (parts.length === 1) {
            file = parts[0].file
          } else {
            const ext = (parts[0].file.match(/\.[a-z0-9]+$/i) || ['.wav'])[0]
            const merged = join(voiceDir, seg.section + ext)
            const okMerge = await concatAudio(bundledFfmpeg() || 'ffmpeg', parts.map((x) => x.file), merged, project, emit)
            file = okMerge ? merged : parts[0].file
            if (!okMerge) units = units.slice(0, 1)
          }
          duration = units.reduce((a2, u) => a2 + u.dur, 0)
          if (!(duration > 0) && file) duration = await probeAudioDuration(file)
          ok = true
        } else {
          emit({ projectId: project.id, phase: 'voicing', message: '第 ' + (i + 1) + ' 段配音失败：GPT-SoVITS 没有返回音频' })
        }
      }
    }

    if (ok && file) {
      files.push(file)
      seg.voiceUrl = 'yuki://teach/' + project.id + '/voice/' + basename(file)
      seg.measured = duration
      seg.units = units
      seg.lang = units.length ? units[0].lang : undefined
      const langs = Array.from(new Set(units.map((u) => u.lang))).join('+')
      emit({
        projectId: project.id,
        phase: 'voicing',
        message:
          '第 ' + (i + 1) + '/' + project.segments.length + ' 段配音完成（' + duration.toFixed(1) + 's' +
          (langs ? '，' + langs : '') + '）'
      })
    }
  }
  saveProject(project)
  emit({ projectId: project.id, phase: 'voicing', message: '旁白完成，共 ' + files.length + ' 段' })
  return project
}

/** 把同一段里的逐句音频拼成整段音频（先尝试不重编码，失败再重编码） */
async function concatAudio(
  ff: string,
  parts: string[],
  out: string,
  project: TeachProject,
  emit: Emit
): Promise<boolean> {
  const list = out + '.list.txt'
  const lines = parts.map((f) => "file '" + f.replace(/\\/g, '/').replace(/'/g, "'\\''") + "'")
  writeFileSync(list, lines.join(String.fromCharCode(10)) + String.fromCharCode(10), 'utf-8')
  const isWav = /\.wav$/i.test(out)
  let code = await runFfmpeg(ff, ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', out], project, emit)
  if (code !== 0 || !existsSync(out)) {
    code = await runFfmpeg(
      ff,
      isWav
        ? ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c:a', 'pcm_s16le', out]
        : ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c:a', 'libmp3lame', '-b:a', '96k', out],
      project,
      emit
    )
  }
  return code === 0 && existsSync(out)
}

/** 用 ffmpeg concat 把各段旁白拼成一条音轨 */
async function mergeNarration(project: TeachProject, dir: string, emit: Emit): Promise<string> {
  const ff = bundledFfmpeg() || 'ffmpeg'
  const listFile = join(dir, 'voice', 'list.txt')
  const lines: string[] = []
  for (const s of project.segments) {
    if (!s.measured) continue
    const name = s.voiceUrl ? s.voiceUrl.split('/').pop() || '' : ''
    const f = join(dir, 'voice', name || s.section + '.mp3')
    if (!existsSync(f)) continue
    lines.push("file '" + f.replace(/\\/g, '/').replace(/'/g, "'\\''") + "'")
  }
  if (!lines.length) return ''
  writeFileSync(listFile, lines.join('\n') + '\n', 'utf-8')
  const out = join(dir, 'voice', 'narration.mp3')
  const code = await runFfmpeg(
    ff,
    ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c:a', 'libmp3lame', '-b:a', '96k', out],
    project,
    emit
  )
  return code === 0 && existsSync(out) ? out : ''
}

/** 把整轨音轨合进视频：画面是主时间轴，不加 -shortest，避免把尾部画面裁掉 */
async function mux(audio: string, video: string, out: string, emit: Emit): Promise<boolean> {
  const ff = bundledFfmpeg() || 'ffmpeg'
  const code = await runFfmpeg(
    ff,
    ['-y', '-i', video, '-i', audio, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out],
    null,
    emit
  )
  return code === 0 && existsSync(out)
}

function runFfmpeg(
  ff: string,
  args: string[],
  project: TeachProject | null,
  emit: Emit
): Promise<number> {
  return new Promise((done) => {
    let child
    try {
      child = spawn(ff, args, { env: { ...process.env } })
    } catch {
      done(-1)
      return
    }
    const feed = (b: Buffer): void => {
      const s = b.toString()
      if (project) project.log = (project.log + s).slice(-20000)
      for (const l of s.split(/\r?\n/)) {
        const t = l.trim()
        if (t && /error|Error|Invalid/.test(t)) {
          emit({ projectId: project?.id || '', phase: 'voicing', message: t.slice(0, 160) })
        }
      }
    }
    child.stdout?.on('data', feed)
    child.stderr?.on('data', feed)
    child.on('error', () => done(-1))
    child.on('close', (c) => done(c ?? -1))
  })
}

/** 用内置 ffmpeg 读取任意音频/视频的时长（秒），失败返回 0 */
export function probeAudioDuration(file: string): Promise<number> {
  const ff = bundledFfmpeg() || 'ffmpeg'
  return new Promise((done) => {
    let out = ''
    let child
    try {
      child = spawn(ff, ['-i', file], { env: { ...process.env } })
    } catch {
      done(0)
      return
    }
    const feed = (b: Buffer): void => {
      out += b.toString()
    }
    child.stdout?.on('data', feed)
    child.stderr?.on('data', feed)
    child.on('error', () => done(0))
    child.on('close', () => {
      const m = out.match(/Duration:\s*(\d+):(\d+):(\d+\.\d+)/)
      done(m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + parseFloat(m[3]) : 0)
    })
  })
}

/** manim --save_sections 生成的分段视频，按 0000/0001... 前缀排好序 */
export function findSectionVideos(mediaDir: string): string[] {
  const out: string[] = []
  const walk = (p: string, d = 0): void => {
    if (d > 6) return
    let names: string[] = []
    try {
      const st = statSync(p)
      if (!st.isDirectory()) {
        if (/TeachScene_\d+_.*\.(mp4|mov|mkv|webm)$/i.test(p)) out.push(p)
        return
      }
      names = readdirSync(p)
    } catch {
      return
    }
    for (const n of names) walk(join(p, n), d + 1)
  }
  if (existsSync(mediaDir)) walk(mediaDir)
  return out.sort()
}

/**
 * 渲染完成后，把每一段的**真实视频时长**写回 segments。
 * 只有拿到真实边界，播放时的字幕切换与嘴型驱动才不会随段数累积漂移。
 */
async function applySectionTimings(project: TeachProject): Promise<number> {
  const dir = projectDir(project.id)
  const secs = findSectionVideos(join(dir, 'media'))
  if (!secs.length) return 0
  let t = 0
  for (let i = 0; i < project.segments.length; i++) {
    const seg = project.segments[i]
    const byName = secs.find((f) => basename(f).toLowerCase().indexOf('_' + seg.section.toLowerCase() + '.') >= 0)
    const f = byName || secs[i]
    const d = f ? await probeAudioDuration(f) : 0
    seg.videoStart = +t.toFixed(2)
    seg.videoDur = +d.toFixed(2)
    t += d
  }
  return +t.toFixed(2)
}

/**
 * 「开箱即用」自检：只验证内置 Manim 环境能否真的渲染出一段视频，
 * 不依赖智能体、不联网。结果写到数据目录的 manim-selftest.txt。
 */
export async function runManimSelfTest(cfg: ManimConfig): Promise<string> {
  const lines: string[] = []
  const env = await detectEnv(cfg)
  lines.push('Manim 环境：' + env.message)
  lines.push('  python = ' + env.python)
  lines.push('  source = ' + env.source + '  ffmpeg = ' + env.ffmpeg + '  latex = ' + env.latex)
  if (!env.ok) {
    lines.push('RESULT: FAILED（没有可用的 manim）')
    return lines.join('\n')
  }
  const dir = join(userDir('manim-selftest'), 'work')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const math = env.latex
    ? [
        '        m = MathTex(r"\\int_0^1 x^2\\,dx=\\frac{1}{3}")',
        '        self.play(Write(m))',
        '        self.wait(0.2)'
      ]
    : []
  const scene = [
    'from manim import *',
    '',
    'class TeachScene(Scene):',
    '    def construct(self):',
    '        self.next_section("s1")',
    '        t = Text("开箱即用自检", font="Microsoft YaHei", font_size=40)',
    '        self.play(Write(t))',
    ...math,
    '        self.wait(0.4)'
  ].join('\n')
  const f = join(dir, 'scene.py')
  writeFileSync(f, scene, 'utf-8')
  const args = [
    '-m', 'manim', '-ql', '--fps', '15',
    '--media_dir', join(dir, 'media'), '--disable_caching',
    '--save_sections', f, 'TeachScene'
  ]
  const code = await new Promise<number>((done) => {
    let child
    try {
      const pyEnv = {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        ...(env.source === 'bundled' ? bundledEnv(env.python) : {})
      }
      child = spawn(env.python, args, { cwd: dir, env: pyEnv })
    } catch (e: any) {
      lines.push('spawn 失败：' + String(e?.message || e))
      done(-1)
      return
    }
    child.stdout?.on('data', () => undefined)
    child.stderr?.on('data', () => undefined)
    child.on('error', () => done(-1))
    child.on('close', (c) => done(c ?? -1))
  })
  const video = findLatestVideo(join(dir, 'media'))
  const sections = findSectionVideos(join(dir, 'media'))
  lines.push('渲染退出码 = ' + code)
  lines.push('视频 = ' + (video || '(无)'))
  lines.push('分段视频 = ' + sections.length + ' 个')
  lines.push('LaTeX(MathTex) = ' + (env.latex ? '已启用' : '未启用'))
  lines.push(video && code === 0 ? 'RESULT: ALL PASS' : 'RESULT: FAILED')
  return lines.join('\n')
}

/**
 * 结构化脚本自检：不依赖智能体，直接用一份 spec 生成场景并渲染。
 * 用来验证「由 spec 确定性生成 Manim 代码」这条链路。
 */
export async function runSpecSelfTest(cfg: ManimConfig): Promise<string> {
  const lines: string[] = []
  const env = await detectEnv(cfg)
  if (!env.ok) {
    lines.push("RESULT: FAILED（没有可用的 manim）")
    return lines.join(String.fromCharCode(10))
  }
  const spec = {
    title: "自检：椭圆中的定值问题",
    segments: [
      { section: "s1", narration: "先看题目，椭圆四分之x方加y方等于一。", seconds: 5, heading: "题目", lines: ["已知椭圆 x^2/4 + y^2/3 = 1"], formulas: ["x^2/4 + y^2/3 = 1"], figure: null },
      { section: "s2", narration: "把它画出来，再取两条互相垂直的弦。", seconds: 6, heading: "数形结合", lines: ["取 A、B 使 OA 垂直于 OB"], formulas: [], figure: { kind: "ellipse", a: 2, b: 1.732, chords: [[0.5, 2.1]], points: [[2, 0, "A"], [0, 1.732, "B"]] } },
      { section: "s3", narration: "用坐标系看函数图像与切线更直观。", seconds: 6, heading: "坐标系与切线", lines: ["曲线用函数表达式才是光滑的"], formulas: [], figure: { kind: "axes", xRange: [-3, 3], yRange: [-4, 4], functions: ["x**3-3*x"], tangents: [1], points: [[1, -2, "P"]], lines: [] } },
      { section: "s4", narration: "把式子一步步变形，就能看出它是什么形状。", seconds: 8, heading: "公式逐步变形", lines: ["每一步都演出来"], formulas: [], steps: [
        { tex: "\\frac{x^2}{4}+\\frac{y^2}{3}=1", note: "原式" },
        { tex: "x^2+\\frac{4y^2}{3}=4", note: "两边同乘 4" },
        { tex: "3x^2+4y^2=12", note: "两边同乘 3" }
      ], figure: null },
      { section: "s5", narration: "对比两种方案，条形的长短一眼就能看出来。", seconds: 6, heading: "对比", lines: ["条形代表数值大小"], formulas: [], figure: { kind: "bars", items: [{ label: "方案 A", value: 3 }, { label: "方案 B", value: 7 }] } },
      { section: "s5b", narration: "讲句子结构时，把每个成分摆出来。", seconds: 6, heading: "句子成分", lines: ["谁修饰谁一眼看清"], formulas: [], figure: { kind: "sentence", tokens: [{ t: "私", role: "主题" }, { t: "は", hl: true, role: "提示主题" }, { t: "学生", role: "述题" }], caption: "助词高亮" } },
      { section: "s5c", narration: "再用一张对照表把区别列清楚。", seconds: 6, heading: "对照表", lines: ["区别一目了然"], formulas: [], figure: { kind: "table", columns: ["", "は", "が"], rows: [["作用", "提示已知话题", "标示新信息"]] } },
      { section: "s5d", narration: "最后用一个判定流程收束。", seconds: 6, heading: "判定流程", lines: ["一步步判断"], formulas: [], figure: { kind: "flow", steps: ["看到 は → 是已知的东西吗？", "是 → 用 は", "看到疑问词 → 用 が"] } },
      { section: "s6", narration: "按时间线把事件排开，先后顺序很清楚。", seconds: 6, heading: "时间轴", lines: ["事件按时间排列"], formulas: [], figure: { kind: "timeline", events: [{ label: "1840", note: "开端" }, { label: "1911", note: "转折" }, { label: "1949", note: "结果" }] } }
    ]
  }
  const dir = join(userDir("spec-selftest"), "work")
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const f = join(dir, "scene.py")
  writeFileSync(f, buildSceneFromSpec(spec, cfg.htmlTheme), "utf-8")
  const args = ["-m", "manim", "-ql", "--fps", "15", "--media_dir", join(dir, "media"), "--disable_caching", "--save_sections", f, "TeachScene"]
  const code = await new Promise<number>((done) => {
    let child
    try {
      const pyEnv = { ...process.env, PYTHONIOENCODING: "utf-8", ...(env.source === "bundled" ? bundledEnv(env.python) : {}) }
      child = spawn(env.python, args, { cwd: dir, env: pyEnv })
    } catch (e: any) {
      lines.push("spawn 失败：" + String(e?.message || e))
      done(-1)
      return
    }
    child.stdout?.on("data", () => undefined)
    child.stderr?.on("data", () => undefined)
    child.on("error", () => done(-1))
    child.on("close", (c) => done(c ?? -1))
  })
  const video = findLatestVideo(join(dir, "media"))
  lines.push("渲染退出码 = " + code)
  lines.push("视频 = " + (video || "(无)"))
  lines.push(video && code === 0 ? "RESULT: ALL PASS" : "RESULT: FAILED")
  return lines.join(String.fromCharCode(10))
}


/**
 * 非 Manim 的「网页动画」模式：用离屏窗口逐帧截图 Canvas 动画，再交给 ffmpeg 编码。
 * 不依赖 Manim / LaTeX，任意科目（文字 + 简单图形）都能出片。
 */
/** 把项目里的图片转成 data URL：data: 页面直接引用本地文件会被拦，只能内联 */
function imgDataUrl(f: string): string {
  try {
    const b = readFileSync(f)
    if (!b.length || b.length > 6 * 1024 * 1024) return ''
    const lower = f.toLowerCase()
    const mime = lower.endsWith('.png') ? 'image/png' : lower.endsWith('.webp') ? 'image/webp' : lower.endsWith('.gif') ? 'image/gif' : 'image/jpeg'
    return 'data:' + mime + ';base64,' + b.toString('base64')
  } catch {
    return ''
  }
}

/** 复用的离屏渲染窗口（避免反复创建/销毁 BrowserWindow 导致 Electron 崩溃） */
let HTML_WIN: any = null

async function htmlCaptureWindow(): Promise<any> {
  const { BrowserWindow } = await import("electron")
  try {
    if (HTML_WIN && !HTML_WIN.isDestroyed()) return HTML_WIN
  } catch {
    HTML_WIN = null
  }
  try {
    HTML_WIN = new BrowserWindow({
      show: false,
      frame: false,
      useContentSize: true,
      width: 1280,
      height: 720,
      webPreferences: { backgroundThrottling: false, offscreen: false }
    })
    return HTML_WIN
  } catch {
    HTML_WIN = null
    return null
  }
}

/** 把 HyperFrames 风格分镜 HTML 里的 clip 时间轴变成可 seek 的确定性动画 */
function withHfDriver(html: string): string {
  const driver =
    '<scr' + 'ipt>' +
    '(function(){' +
    'function all(){try{return document.getAnimations();}catch(e){return [];}}' +
    'var anims=[];var total=0;' +
    'var clips=Array.prototype.slice.call(document.querySelectorAll("[data-start]"));' +
    'clips.forEach(function(c){var s=parseFloat(c.getAttribute("data-start"))||0;var d=parseFloat(c.getAttribute("data-duration"))||0;if(s+d>total)total=s+d;});' +
    'if(!clips.length){clips=[document.body];}' +
    'if(!total)total=5;' +
    'function prep(){anims=all();anims.forEach(function(a){try{a.pause();}catch(e){}});}' +
    'window.__total=total;' +
    'window.__seek=function(t){var ms=Math.max(0,t)*1000;for(var i=0;i<anims.length;i++){try{anims[i].currentTime=ms;}catch(e){}}' +
    'for(var k=0;k<clips.length;k++){var c=clips[k];var s=parseFloat(c.getAttribute("data-start"))||0;var d=parseFloat(c.getAttribute("data-duration"))||total;' +
    'c.style.visibility=(t>=s-0.001&&t<s+d)?"visible":"hidden";}};' +
    'function boot(){prep();window.__seek(0);window.__ready=true;}' +
    'if(document.readyState==="complete"){setTimeout(boot,80);}else{window.addEventListener("load",function(){setTimeout(boot,80);});}' +
    '})();' +
    '</scr' + 'ipt>'
  /*
   * 注入一层「保险 CSS」：模型手写的分镜 HTML 容易把字挤在一起，
   * 这里用最低限度的约束保证：行高、最大行数、不越界、不重叠。
   */
  const guard =
    '<style>' +
    'html,body{margin:0;padding:0;overflow:hidden;}' +
    '.clip{overflow:hidden;}' +
    '.clip p,.clip li,.clip .line{max-width:92%;line-height:1.5;}' +
    '.clip .line,.clip p{margin:0 0 .35em;}' +
    'img{max-width:52%;height:auto;border-radius:8px;}' +
    'h1,h2,h3{margin:.1em 0 .3em;}' +
    '</style>'
  if (/<\/head>/i.test(html)) html = html.replace(/<\/head>/i, guard + '</head>')
  else html = guard + html
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, driver + '</body>')
  return html + driver
}

/** 网页动画（内置 Canvas 播放器） */
export async function renderHtmlScene(project: TeachProject, deps: TeachDeps, emit: Emit): Promise<TeachProject> {
  return renderBrowserScene(project, deps, emit, 'canvas')
}

/** HyperFrames 分镜（模型写的 clip 时间轴 HTML，内置驱动器确定性出片；缺失时回退 Canvas 播放器） */
export async function renderHfScene(project: TeachProject, deps: TeachDeps, emit: Emit): Promise<TeachProject> {
  return renderBrowserScene(project, deps, emit, 'hf')
}

async function renderBrowserScene(
  project: TeachProject,
  deps: TeachDeps,
  emit: Emit,
  kind: 'canvas' | 'hf'
): Promise<TeachProject> {
  const dir = projectDir(project.id)
  project.status = "rendering"
  saveProject(project)
  emit({
    projectId: project.id,
    phase: "rendering",
    message: kind === 'hf' ? "HyperFrames 分镜：准备渲染" : "网页动画模式：准备渲染"
  })

  let spec: any = null
  try {
    spec = JSON.parse(readFileSync(join(dir, "spec.json"), "utf-8").replace(/^\uFEFF/, ""))
  } catch {
    spec = null
  }
  if (!spec || !Array.isArray(spec.segments) || !spec.segments.length || !project.segments.length) {
    project.status = "error"
    project.error = "缺少可用的脚本（spec.json），请先点「重新生成脚本」"
    saveProject(project)
    emit({ projectId: project.id, phase: "error", message: project.error })
    return project
  }

  const fps = Math.min(24, Math.max(10, deps.manim.fps || 15))
  // 「Skill 配色」：用所选 skill 自带的 theme.json；skill 没带就退回它声明的底板样式
  let theme = String(deps.manim.htmlTheme || "default")
  let customTheme: Record<string, unknown> | null = null
  if (theme === 'skill') {
    customTheme = skillCustomTheme(String(deps.manim.skillId || ''))
    theme = String((customTheme && customTheme.base) || getSkill(String(deps.manim.skillId || ''))?.theme || 'default')
  }
  // 字幕烧进画面：成片单独拿出去也有字幕；播放器在底部留了专门的字幕带，不会和画面内容重叠
  const burn = deps.manim.subtitles !== false && deps.manim.burnSubtitles !== false
  const subsOf = (seg: TeachSegment): { text: string; start: number; dur: number }[] => {
    if (seg.units && seg.units.length) return seg.units.map((u) => ({ text: u.text, start: u.start, dur: u.dur }))
    const sents = String(seg.narration || '')
      .split(/(?<=[。！？!?；;])/)
      .map((s) => s.trim())
      .filter(Boolean)
    const total = Math.max(1, seg.measured || seg.seconds || 5)
    const sum = sents.reduce((a, s) => a + s.length, 0) || 1
    let acc = 0
    return sents.map((s) => {
      const d = (s.length / sum) * total
      const o = { text: s, start: acc, dur: d }
      acc += d
      return o
    })
  }
  const data = {
    title: String(spec.title || project.title || "讲解"),
    theme,
    customTheme,
    burnSubtitles: burn,
    segments: project.segments.map((seg, i) => {
      const sp = spec.segments[i] || {}
      return {
        subs: burn ? subsOf(seg) : undefined,
        section: seg.section,
        heading: sp.heading ? String(sp.heading) : "",
        lines: Array.isArray(sp.lines) ? sp.lines.map(String) : [],
        formulas: Array.isArray(sp.formulas) ? sp.formulas.map(String) : [],
        steps: Array.isArray(sp.steps)
          ? sp.steps
              .filter((x: any) => x && x.tex)
              .map((x: any) => ({ tex: String(x.tex), note: x.note ? String(x.note) : "" }))
              .slice(0, 6)
          : undefined,
        figure: sp.figure || null,
        emphasis: sp.emphasis ? String(sp.emphasis) : '',
        images: Array.isArray(sp.images)
          ? sp.images
              .map((im: any) => ({ src: imgDataUrl(String(im?.file || '')), caption: im?.caption ? String(im.caption) : '' }))
              .filter((x: any) => x.src)
              .slice(0, 2)
          : [],
        dur: Math.max(1, seg.measured || seg.seconds || 5)
      }
    })
  }
  let html = buildHtmlPlayer(data)
  let usedHf = false
  if (kind === 'hf') {
    const hfPath = join(dir, "scene.html")
    try {
      const raw = existsSync(hfPath) ? readFileSync(hfPath, "utf-8") : ""
      if (raw && /data-(composition-id|start|duration)/i.test(raw)) {
        html = withHfDriver(raw)
        usedHf = true
      } else {
        emit({ projectId: project.id, phase: "rendering", message: "没有可用的分镜 HTML，改用内置播放器" })
      }
    } catch {
      emit({ projectId: project.id, phase: "rendering", message: "分镜 HTML 读取失败，改用内置播放器" })
    }
  }

  const win = await htmlCaptureWindow()
  if (!win) {
    project.status = "error"
    project.error = "无法创建离屏渲染窗口"
    saveProject(project)
    return project
  }
  let code = -1
  try {
    await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html))
    // 等到播放器把配图都解码完（或超时）再开始截图，否则前几帧是空图
    await win.webContents.executeJavaScript(
      "new Promise(function(r){ var n=0; (function w(){ if (window.__ready || n++ > 100) return r(1); setTimeout(w, 100); })(); })"
    )
    const total = Number(await win.webContents.executeJavaScript("window.__total")) || 0
    if (!(total > 0)) throw new Error("播放器没有拿到总时长")
    const n = Math.max(1, Math.ceil(total * fps))
    const ff = bundledFfmpeg() || "ffmpeg"
    const raw = join(dir, "html-silent.mp4")
    /*
     * 提速关键：不再「逐帧存 PNG 再让 ffmpeg 解码」。
     * 直接把截下来的 BGRA 原始像素通过 stdin 喂给 ffmpeg 编码，
     * 省掉 PNG 编码/解码与几百个临时文件，实测快 2~3 倍。
     */
    const ffArgs = [
      "-y",
      "-f", "rawvideo",
      "-pix_fmt", "bgra",
      "-s", "1280x720",
      "-framerate", String(fps),
      "-i", "-",
      "-vf", "setsar=1",
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-pix_fmt", "yuv420p",
      "-r", "30",
      raw
    ]
    code = await new Promise<number>((done) => {
      const child = spawn(ff, ffArgs, { env: { ...process.env } })
      let err = ""
      child.stderr?.on("data", (b: Buffer) => {
        err = (err + b.toString()).slice(-4000)
      })
      child.on("error", () => {
        project.log = (project.log + "\n[ffmpeg] 无法启动：" + ff).slice(-20000)
        done(-1)
      })
      child.on("close", (c) => {
        if (c !== 0 && err) project.log = (project.log + "\n[ffmpeg] " + err).slice(-20000)
        done(c ?? -1)
      })
      void (async () => {
        try {
          for (let i = 0; i < n; i++) {
            const t0 = i / fps
            await win.webContents.executeJavaScript(
              "window.__seek(" + t0.toFixed(4) + "); new Promise(function(r){ requestAnimationFrame(function(){ requestAnimationFrame(function(){ setTimeout(function(){ r(1); }, 12); }); }); })"
            )
            const img = await win.webContents.capturePage({ x: 0, y: 0, width: 1280, height: 720 })
            const sized = img.resize({ width: 1280, height: 720, quality: "good" })
            const buf = sized.toBitmap()
            if (!child.stdin || !child.stdin.writable) break
            child.stdin.write(buf)
            if (i % 15 === 0) {
              emit({ projectId: project.id, phase: "rendering", message: "录制画面 " + i + "/" + n, percent: Math.round((i / n) * 100) })
            }
          }
        } catch (e: any) {
          project.log = (project.log + "\n[html] 录制中断：" + String(e?.message || e)).slice(-20000)
        }
        try {
          child.stdin?.end()
        } catch {
          /* ignore */
        }
      })()
    })
    if (code === 0 && existsSync(raw)) {
      project.videoFile = raw
    }
  } catch (e: any) {
    project.log = (project.log + "\n[html] " + String(e?.message || e)).slice(-20000)
  } finally {
    // 窗口复用：重复 new BrowserWindow / destroy 在部分机器上会让 Electron 崩溃，
    // 所以这里只把它藏起来等下一次渲染，进程退出时一起销毁。
  }

  let video = project.videoFile && existsSync(project.videoFile) ? project.videoFile : ""
  if (video && deps.manim.narration && project.segments.some((s) => s.measured)) {
    emit({ projectId: project.id, phase: "voicing", message: "合并旁白音轨..." })
    const merged = await mergeNarration(project, dir, emit)
    if (merged) {
      const finalMp4 = join(dir, "TeachScene-narrated.mp4")
      if (await mux(merged, video, finalMp4, emit)) video = finalMp4
    }
  }

  let t0 = 0
  project.segments.forEach((seg) => {
    const d = Math.max(1, seg.measured || seg.seconds || 5)
    seg.videoStart = +t0.toFixed(2)
    seg.videoDur = +d.toFixed(2)
    t0 += d
  })
  project.duration = +t0.toFixed(2)
  if (video) {
    project.videoFile = video
    project.status = "ready"
    project.error = undefined
    project.burnedSubs = usedHf ? false : burn
    emit({ projectId: project.id, phase: "ready", message: "渲染完成（网页动画）" })
  } else {
    project.status = "error"
    project.error = "网页动画渲染失败" + (code >= 0 ? "（编码退出码 " + code + "）" : "")
    emit({ projectId: project.id, phase: "error", message: project.error })
  }
  saveProject(project)
  return project
}

/** 网页动画模式自检：不依赖智能体，验证 Canvas 逐帧截图 → ffmpeg 出片 */
export async function runHtmlSelfTest(cfg: ManimConfig, theme = 'default'): Promise<string> {
  const lines: string[] = []
  const id = "html-selftest"
  const project: TeachProject = {
    id,
    title: "网页动画自检",
    question: "",
    brief: "",
    segments: [
      { id: "s1", section: "s1", narration: "第一段", seconds: 3, measured: 3 },
      { id: "s2", section: "s2", narration: "第二段", seconds: 4, measured: 4 },
      { id: "s3", section: "s3", narration: "第三段", seconds: 4, measured: 4 },
      { id: "s4", section: "s4", narration: "第四段", seconds: 5, measured: 5 },
      { id: "s5", section: "s5", narration: "第五段", seconds: 4, measured: 4 },
      { id: "s6", section: "s6", narration: "第六段", seconds: 4, measured: 4 },
      { id: "s7", section: "s7", narration: "第七段", seconds: 4, measured: 4 },
      { id: "s8", section: "s8", narration: "第八段", seconds: 4, measured: 4 },
    ],
    sceneFile: "",
    videoFile: "",
    status: "draft",
    log: "",
    createdAt: Date.now(),
    updatedAt: Date.now()
  }
  const dir = projectDir(id)
  mkdirSync(dir, { recursive: true })
  const spec = {
    title: "网页动画自检",
    segments: [
            { section: "s1", heading: "压力测试：文字很多的一屏", lines: ["第一行说明文字写得比较长用来测试换行以后会不会和下面的公式叠在一起", "第二行说明文字", "第三行说明文字"], formulas: ["x^2/4 + y^2/3 = 1", "\\frac{a}{b} = \\sqrt{c}"], emphasis: "一个字都不许重叠", figure: null, seconds: 3 },      { section: "s2", heading: "公式逐步变形", lines: ["每一步都演出来"], formulas: [], steps: [
        { tex: "\\frac{x^2}{4}+\\frac{y^2}{3}=1", note: "原式" },
        { tex: "x^2+\\frac{4y^2}{3}=4", note: "同乘 4" },
        { tex: "3x^2+4y^2=12", note: "同乘 3" }
      ], figure: null, seconds: 4 },
      { section: "s3", heading: "函数与切线", lines: ["曲线用函数表达式画出来"], formulas: [], figure: { kind: "axes", xRange: [-3, 3], yRange: [-4, 4], functions: ["x**3-3*x"], tangents: [1], points: [[1, -2, "P"]] }, seconds: 4 },
      { section: "s4", heading: "句子成分", lines: ["讲语言课时用这一张"], formulas: [], figure: { kind: "sentence", tokens: [{ t: "私", role: "主题" }, { t: "は", hl: true, role: "提示主题" }, { t: "学生", role: "述题" }, { t: "です", role: "断定" }], caption: "は 把已知的 私 提出来当话题" }, seconds: 5 },
      { section: "s5", heading: "双卡片", lines: ["两个概念对着摆"], formulas: [], figure: { kind: "cards", items: [{ title: "は", lines: ["已知 → 话题", "后面是说明"] }, { title: "が", lines: ["未知 → 焦点", "重点在它身上"] }] }, seconds: 4 },
      { section: "s6", heading: "对照表", lines: ["区别一目了然"], formulas: [], figure: { kind: "table", columns: ["", "は", "が"], rows: [["作用", "提示已知话题", "标示新信息"], ["例句", "私は学生です", "私が学生です"]] }, seconds: 4 },
      { section: "s7", heading: "指代箭头", lines: ["助词管谁一目了然"], formulas: [], figure: { kind: "arrows", nodes: [{ id: "私", x: 0.2, y: 0.78 }, { id: "学校", x: 0.78, y: 0.78 }, { id: "行きます", x: 0.5, y: 0.22 }], edges: [{ from: "私", to: "行きます", label: "は" }, { from: "学校", to: "行きます", label: "に" }], caption: "に 指向目的地" }, seconds: 4 },
      { section: "s8", heading: "信息图四格", lines: ["一屏四格，每格都有线稿"], formulas: [], emphasis: "场所 + を + 動詞", figure: { kind: "panels", title: "助詞 を の常見用法", subtitle: "場所 + を + 動詞", panels: [{ no: 1, title: "走在道路上", kana: "どうろ ある", jp: "道路を歩きます。", gloss: "道路上行走", art: "road", summary: "道路为行经通过的地方" }, { no: 2, title: "过马路", kana: "どうろ わた", jp: "道路を渡ります。", gloss: "穿过马路", art: "cross", summary: "穿越过马路" }, { no: 3, title: "过桥", kana: "はし わた", jp: "橋を渡ります。", gloss: "穿过桥", art: "bridge", summary: "去到桥的另一边" }, { no: 4, title: "在公园跑步", kana: "こうえん はし", jp: "公園を走ります。", gloss: "在公园里跑", art: "loop", summary: "范围不限定的移动" }] }, seconds: 4 },
    ]
  }
  writeFileSync(join(dir, "spec.json"), JSON.stringify(spec, null, 2), "utf-8")
  saveProject(project)

  const themes = String(theme || 'default') === 'all'
    ? ['default', 'cartoon', 'ink', 'anime', 'chalk', 'infographic']
    : [String(theme || 'default')]
  let pass = 0
  for (const th of themes) {
    const out = await renderHtmlScene(
      { ...project, videoFile: "", status: "draft" } as TeachProject,
      { agent: {} as any, manim: { ...cfg, narration: false, rendererMode: "html", htmlTheme: th } },
      () => undefined
    )
    const src = out.videoFile
    let dst = ""
    if (out.status === 'ready' && src && existsSync(src)) {
      dst = join(dir, 'theme-' + th + '.mp4')
      cpSync(src, dst)
      pass++
    }
    lines.push(th + " -> " + (dst || "FAILED: " + (out.error || "无视频")))
  }
  lines.push(pass === themes.length ? "RESULT: ALL PASS" : "RESULT: FAILED（" + pass + "/" + themes.length + "）")
  return lines.join(String.fromCharCode(10))
}

export async function renderScene(project: TeachProject, deps: TeachDeps, emit: Emit): Promise<TeachProject> {
  const dir = projectDir(project.id)
  // 网页动画模式：完全不碰 Manim，连环境都不用检测
  if (deps.manim.rendererMode === 'html' || deps.manim.rendererMode === 'hyperframes') {
    return deps.manim.rendererMode === 'hyperframes'
      ? renderHfScene(project, deps, emit)
      : renderHtmlScene(project, deps, emit)
  }
  const env = await detectEnv(deps.manim)
  if (!env.ok) {
    project.status = 'error'
    project.error = env.message
    saveProject(project)
    emit({ projectId: project.id, phase: 'error', message: env.message })
    return project
  }

  if (!project.sceneFile || !existsSync(project.sceneFile)) {
    project.status = 'error'
    project.error = '缺少 scene.py'
    saveProject(project)
    emit({ projectId: project.id, phase: 'error', message: project.error })
    return project
  }

  project.status = 'rendering'
  saveProject(project)
  emit({ projectId: project.id, phase: 'rendering', message: '开始渲染动画' })

  const args = [
    '-m', 'manim',
    QUALITY_FLAG[deps.manim.quality] || '-qm',
    '--fps', String(deps.manim.fps || 30),
    '--media_dir', join(dir, 'media'),
    '--disable_caching',
    // 保存分段视频：渲染完成后可以拿到每一段的真实时长，字幕与口型据此对齐
    '--save_sections',
    join(dir, 'scene.py'),
    'TeachScene'
  ]

  const runOnce = (): Promise<number> =>
    new Promise<number>((done) => {
      let child
      try {
        const pyEnv = {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          ...(env.source === 'bundled' ? bundledEnv(env.python) : {})
        }
        child = spawn(env.python, args, { cwd: dir, env: pyEnv })
      } catch (e: any) {
        project.log += '\n' + String(e?.message || e)
        done(-1)
        return
      }
      const timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
        emit({ projectId: project.id, phase: 'rendering', message: '渲染超时，已中断' })
      }, Math.max(60000, deps.manim.renderTimeoutMs || 900000))
      const feed = (b: Buffer): void => {
        const s = b.toString()
        project.log = (project.log + s).slice(-20000)
        for (const l of s.split(/\r?\n/)) {
          const t = l.trim()
          if (!t) continue
          const m = t.match(/(\d{1,3})%/)
          emit({ projectId: project.id, phase: 'rendering', message: t.slice(0, 160), percent: m ? Number(m[1]) : undefined })
        }
      }
      child.stdout?.on('data', feed)
      child.stderr?.on('data', feed)
      child.on('error', (e) => {
        clearTimeout(timer)
        project.log += '\n' + e.message
        done(-1)
      })
      child.on('close', (c) => {
        clearTimeout(timer)
        done(c ?? -1)
      })
    })

  let code = await runOnce()
  let video = findLatestVideo(join(dir, 'media'))
  // 分段边界来自真实渲染结果，字幕 / 口型都按它对齐
  if (code === 0 && video) {
    project.duration = await applySectionTimings(project)
  }

  /**
   * 收紧段间停顿。
   *
   * 第一轮渲染时每段的 self.wait 用的是「旁白实测时长」，所以
   *   section = 动画时长 + measured，
   * 旁白念完后画面还要空等「动画时长」才进下一段——听起来就是每段之间停顿几秒。
   *
   * 这里用上一轮的真实分段时长反推动画耗时 anim = videoDur - measured，
   * 把 wait 改成 max(0.05, measured - anim)，让 section ≈ measured，
   * 这样上一段旁白结束正好接上下一段，全程连贯。
   */
  if (code === 0 && video && deps.manim.syncTiming) {
    const waits = new Map<string, number>()
    let saved = 0
    for (const seg of project.segments) {
      const measured = seg.measured || 0
      const dur = seg.videoDur || 0
      if (!measured || !dur) continue
      const anim = Math.max(0, dur - measured)
      const tight = Math.max(0.05, +(measured - anim).toFixed(2))
      if (measured - tight > 0.25) saved += measured - tight
      waits.set(seg.section, tight)
    }
    if (waits.size && saved > 1.0) {
      emit({
        projectId: project.id,
        phase: 'rendering',
        message: '收紧段间停顿（约 ' + saved.toFixed(1) + 's），重新渲染一次让旁白首尾相接'
      })
      const r = applySectionWaits(project.sceneFile, waits, emit, project.id)
      if (r.replaced > 0) {
        code = await runOnce()
        const v2 = findLatestVideo(join(dir, 'media'))
        if (code === 0 && v2) {
          video = v2
          project.duration = await applySectionTimings(project)
        }
      }
    }
  }

  // 有旁白就把各段拼成整轨，再与画面合流（画面是主时间轴，不做 -shortest 截断）
  if (code === 0 && video && deps.manim.narration) {
    const voiced = project.segments.filter((s) => s.measured)
    if (voiced.length) {
      emit({ projectId: project.id, phase: 'voicing', message: '合并旁白音轨...' })
      const merged = await mergeNarration(project, dir, emit)
      if (merged) {
        const finalMp4 = join(dir, 'TeachScene-narrated.mp4')
        const okMux = await mux(merged, video, finalMp4, emit)
        if (okMux) video = finalMp4
      }
    }
  }

  if (code === 0 && video) {
    project.videoFile = video
    project.status = 'ready'
    project.error = undefined
    emit({ projectId: project.id, phase: 'ready', message: '渲染完成' })
  } else {
    project.status = 'error'
    project.error = code === 0
      ? '渲染结束但没找到视频（场景里可能没有任何 self.play 动画）'
      : '渲染失败（退出码 ' + code + '）' + project.log.slice(-400)
    emit({ projectId: project.id, phase: 'error', message: project.error })
  }
  saveProject(project)
  return project
}

export function newProject(question: string, brief: string): TeachProject {
  const id = 'tp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  const p: TeachProject = {
    id,
    title: question.slice(0, 24) || '新讲解',
    question,
    brief,
    segments: [],
    sceneFile: '',
    videoFile: '',
    status: 'draft',
    log: '',
    createdAt: Date.now(),
    updatedAt: Date.now()
  }
  projectDir(id)
  return saveProject(p)
}

export function deleteProject(id: string): boolean {
  const d = join(teachRoot(), id)
  if (existsSync(d)) {
    // Windows 上视频/音频可能还被 <video> 或流持有句柄；多试几次
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch {
      /* 下面登记为待删 */
    }
  }
  if (!existsSync(d)) {
    const ids = readPendingDeletes()
    if (ids.includes(id)) writePendingDeletes(ids.filter((x) => x !== id))
    return true
  }
  // 删不掉（多数是文件被占用）：先从列表隐藏，下次启动再清盘
  const ids = readPendingDeletes()
  if (!ids.includes(id)) {
    ids.push(id)
    writePendingDeletes(ids)
  }
  return true
}


/** 删除功能自检：验证删除后目录消失且列表隐藏 */
export async function runDeleteSelfTest(): Promise<string> {
  const lines: string[] = []
  const root = teachRoot()
  const id = 'tp-selftest-del-' + Date.now().toString(36)
  const d = join(root, id)
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, 'x.txt'), 'x', 'utf-8')
  const ok = deleteProject(id)
  lines.push('删除返回=' + ok + '，目录已消失=' + !existsSync(d))
  lines.push('列表中仍可见=' + listProjects().some((x) => x.id === id))
  const pass = ok && !existsSync(d) && !listProjects().some((x) => x.id === id)
  lines.push(pass ? 'RESULT: ALL PASS' : 'RESULT: FAILED')
  return lines.join(String.fromCharCode(10))
}

/**
 * 生成 → 渲染 → 失败则把 stderr 交给智能体修复 → 再渲染。
 *
 * 之前是「第一次生成的代码直接拿去渲染」，模型一个笔误整段就废了。
 * 现在给模型看真实报错，最多修 MAX_FIX 轮。
 * 只对「模型写错代码」重试；环境缺失类错误重试没意义，直接返回。
 */
const MAX_FIX = 3

/** 环境/依赖类错误：重试无意义，也不该让模型去改代码 */
const RUNTIME_ERROR_HINT = /找不到指定的文件|WinError 2|No module named|ffmpeg|dvisvgm|Permission denied|磁盘空间/

/**
 * 兜底场景：只用 Text + self.play/self.wait，把每段旁白做成文字讲解。
 * 智能体脚本多轮修复仍渲染失败时用它，保证一定能产出讲解视频。
 */
function buildFallbackScene(p: TeachProject): string {
  const out: string[] = ["from manim import *", "", "class TeachScene(Scene):", "    def construct(self):"]
  const q = (s: string): string => JSON.stringify(s)
  p.segments.forEach((seg, i) => {
    const dur = Math.max(2, Number(seg.measured || seg.seconds) || 5)
    out.push("        self.next_section(" + q(seg.section) + ")")
    if (i === 0) {
      out.push("        title = Text(" + q(p.title || "数学讲解") + ", font=\"Microsoft YaHei\", font_size=38, color=YELLOW)")
      out.push("        title.to_edge(UP, buff=0.6)")
      out.push("        self.play(Write(title), run_time=1.0)")
    }
    const text = (seg.narration || "").slice(0, 80)
    const parts = text.match(/.{1,20}/g) || [""]
    out.push("        body = Text(" + q(parts.join('\n')) + ", font=\"Microsoft YaHei\", font_size=28, line_spacing=1.4)")
    out.push("        body.move_to(DOWN * 0.2)")
    out.push("        self.play(FadeIn(body, shift=UP * 0.2), run_time=0.8)")
    out.push("        self.wait(" + dur + ")")
    out.push("        self.play(FadeOut(body), run_time=0.4)")
  })
  out.push("        self.wait(0.5)")
  return out.join('\n')
}

function buildFixPrompt(sceneCode: string, stderr: string, hasLatex: boolean): string {
  const F = String.fromCharCode(96, 96, 96)
  const mathRule = hasLatex
    ? '- LaTeX 可用：公式优先用 MathTex(r"...")（Python 原始字符串）。'
    : '- 本机没有 LaTeX：禁止 MathTex、Tex、get_axis_labels()，公式改用 Text 或几何图形自绘。'
  return [
    '你上一轮生成的 Manim 场景运行失败了。请根据真实报错修好它。',
    '',
    '运行时抛出的报错（原样摘录）：',
    F,
    stderr.slice(-2500),
    F,
    '',
    '你上一轮写的代码：',
    F + 'python',
    sceneCode.slice(0, 8000),
    F,
    '',
    '修复要求：',
    '- 只修真正导致报错的地方，不要重写整个思路。',
    '- 保持类名 TeachScene，保持 self.next_section 的分段与原有 section 名称。',
    '- 使用 Manim Community 0.21 里真实存在的 API：没有 Polyline（折线用 Polygon / Line / VMobject），没有 get_axis_labels()。',
    '- 每一段都要有 self.play(...) 动画，段尾保留 self.wait(秒数)。',
    mathRule,
    '- 中文必须写成 Text("中文", font="Microsoft YaHei")。',
    '',
    '请在回复里给出一个 python 代码块，内容是修好后的完整脚本。',
    '不要解释、不要提问、不要调用文件工具。'
  ].join(String.fromCharCode(10))
}

export interface RenderWithFixResult {
  ok: boolean
  project: TeachProject
  attempts: number
  errorType: 'NONE' | 'AI_CODE_ERROR' | 'RUNTIME_ERROR'
}

export async function renderWithFix(
  project: TeachProject,
  deps: TeachDeps,
  emit: Emit
): Promise<RenderWithFixResult> {
  // 网页动画模式：不需要 Manim，也不需要「报错交给智能体修」的循环
  if (deps.manim.rendererMode === 'html' || deps.manim.rendererMode === 'hyperframes') {
    const rendered =
      deps.manim.rendererMode === 'hyperframes'
        ? await renderHfScene(project, deps, emit)
        : await renderHtmlScene(project, deps, emit)
    return {
      ok: rendered.status === 'ready',
      project: rendered,
      attempts: 1,
      errorType: rendered.status === 'ready' ? 'NONE' : 'RUNTIME_ERROR'
    }
  }

  let attempts = 0
  let current = project
  let hasLatex = deps.manim.latex
  // 修复轮次只在这一次渲染里共用会话（看得到上一轮报错），不带进下一次渲染
  const fixAgent: AgentConfig = { ...deps.agent, dshSessionMap: {} }
  try {
    hasLatex = (await detectEnv(deps.manim)).latex || hasLatex
  } catch {
    /* 用设置里的值兜底 */
  }

  for (let round = 0; round <= MAX_FIX; round++) {
    attempts++
    const rendered = await renderScene(current, deps, emit)
    if (rendered.status === 'ready') {
      return { ok: true, project: rendered, attempts, errorType: 'NONE' }
    }
    current = rendered
    const lastError = rendered.error || '未知渲染错误'

    if (RUNTIME_ERROR_HINT.test(lastError)) {
      emit({
        projectId: current.id,
        phase: 'error',
        message: '这是运行时环境问题而非代码问题，已停止重试：' + lastError.slice(0, 160)
      })
      return { ok: false, project: current, attempts, errorType: 'RUNTIME_ERROR' }
    }

    if (round >= MAX_FIX) break
    emit({
      projectId: current.id,
      phase: 'rendering',
      message: '第 ' + (round + 1) + ' 次失败，把报错交给智能体修复（最多 ' + MAX_FIX + ' 轮）'
    })

    let sceneCode = ''
    try {
      sceneCode = readFileSync(current.sceneFile || '', 'utf-8')
    } catch {
      sceneCode = ''
    }
    const fixPrompt = buildFixPrompt(sceneCode, current.log || lastError, hasLatex)
    const fixed = await dshService.run(fixAgent, fixPrompt, 'fix-' + current.id, { cwd: projectDir(current.id), cwdOptional: true })
    if (fixed.cancelled) break
    const newCode = ensureScenePreamble(extractPythonScene(fixed.text))
    if (!newCode || !current.sceneFile) {
      emit({ projectId: current.id, phase: 'rendering', message: '智能体没有给出可用修复代码，停止重试' })
      break
    }
    writeFileSync(current.sceneFile, newCode, 'utf-8')
    current.log = (current.log + '\n--- 第 ' + (round + 1) + ' 轮修复 ---\n').slice(-40000)
    if (deps.manim.syncTiming) syncSceneTimings(current.sceneFile, current.segments, emit, current.id)
  }

  // 兜底：模型脚本多轮修复仍失败时，改用「旁白文字版」讲解，保证一定能出视频
  if (current.sceneFile && current.segments.length) {
    emit({ projectId: current.id, phase: 'rendering', message: '智能体脚本仍无法渲染，改用旁白文字版讲解兜底' })
    try {
      writeFileSync(current.sceneFile, buildFallbackScene(current), 'utf-8')
      if (deps.manim.syncTiming) syncSceneTimings(current.sceneFile, current.segments, emit, current.id)
      const rendered = await renderScene(current, deps, emit)
      if (rendered.status === 'ready') {
        rendered.log = (rendered.log + '\n[fallback] 智能体脚本多次修复仍失败，已改用旁白文字版讲解。').slice(-20000)
        saveProject(rendered)
        return { ok: true, project: rendered, attempts: attempts + 1, errorType: 'AI_CODE_ERROR' }
      }
      current = rendered
    } catch {
      /* 兜底也失败就按原样返回 */
    }
  }
  return { ok: false, project: current, attempts, errorType: 'AI_CODE_ERROR' }
}

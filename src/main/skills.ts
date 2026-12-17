/**
 * Skill 库：安装 / 卸载 / 启用 / 组装提示词 / 同步给 DeepSeek Harness。
 *
 * skill 用的是业界通用的 SKILL.md 目录格式（Claude Code、DeepSeek Harness 都认），
 * 用户手里现成的 skill 文件夹不用改就能装进来：
 *
 *   <数据目录>/skills/<id>/SKILL.md (+ references/、theme.json …)
 *   <数据目录>/skills/.state.json      启用状态、kind 覆盖、来源、已卸载的预置 skill
 *
 * 两条使用路径：
 *  1. 本软件拼提示词时直接把 SKILL.md + references 内联进去（直连 LLM、DSH 都适用，最稳）；
 *  2. 同时镜像到 DSH 的 <DSH_HOME>/skills/<id>：DSH 的 skill-filesystem 会把它们登记进会话目录，
 *     智能体可以用 skill 工具按需加载（官方约定的 user-dsh 根，rank 400）。
 *     镜像目录里放一个 .yuki-managed 标记，清理时只删带标记的，绝不碰用户自己放进去的 skill。
 */
import { app } from 'electron'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, extname, join, normalize, relative, resolve, sep } from 'node:path'
import { linkCapableDir, runtimeDir, userDir } from './util'
import { netFetch } from './net-dns'
import type { SkillInfo, SkillInstallResult, SkillKind } from '../shared/skills'

const STATE = '.state.json'
const MARK = '.yuki-managed'
const MAX_FILE = 4 * 1024 * 1024
const MAX_TOTAL = 40 * 1024 * 1024
const TEXT_EXT = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.csv'])

interface SkillState {
  enabled: Record<string, boolean>
  kind: Record<string, SkillKind>
  source: Record<string, string>
  installedAt: Record<string, number>
  /** 用户卸载过的预置 skill：不再自动装回来 */
  removedBundled: string[]
  /** 已经装过的预置 skill 版本指纹（预置内容更新时覆盖） */
  bundledSeen: Record<string, string>
}

export function skillsRoot(): string {
  return userDir('skills')
}

function stateFile(): string {
  return join(skillsRoot(), STATE)
}

function readState(): SkillState {
  const empty: SkillState = { enabled: {}, kind: {}, source: {}, installedAt: {}, removedBundled: [], bundledSeen: {} }
  try {
    const j = JSON.parse(readFileSync(stateFile(), 'utf-8').replace(/^﻿/, ''))
    return { ...empty, ...j }
  } catch {
    return empty
  }
}

function writeState(s: SkillState): void {
  try {
    writeFileSync(stateFile(), JSON.stringify(s, null, 2), 'utf-8')
  } catch {
    /* ignore */
  }
}

// ------------------------------------------------------------------ frontmatter
/** 够用的 YAML 子集：key: value、引号字符串、[a, b] 行内数组、- 列表、| / > 块 */
export function parseFrontmatter(text: string): { meta: Record<string, any>; body: string } {
  const src = String(text || '').replace(/^﻿/, '')
  const m = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/.exec(src)
  if (!m) return { meta: {}, body: src }
  const meta: Record<string, any> = {}
  const lines = m[1].split(/\r?\n/)
  let i = 0
  const unq = (v: string): string => {
    const t = v.trim()
    if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
      try {
        return t.startsWith('"') ? JSON.parse(t) : t.slice(1, -1).replace(/''/g, "'")
      } catch {
        return t.slice(1, -1)
      }
    }
    return t
  }
  while (i < lines.length) {
    const line = lines[i]
    const km = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line)
    if (!km) {
      i++
      continue
    }
    const key = km[1]
    const rest = km[2]
    if (/^[|>][+-]?\s*$/.test(rest)) {
      const fold = rest.startsWith('>')
      const buf: string[] = []
      i++
      while (i < lines.length && (/^\s+/.test(lines[i]) || lines[i] === '')) {
        buf.push(lines[i].replace(/^\s{1,4}/, ''))
        i++
      }
      meta[key] = fold ? buf.join(' ').replace(/\s+/g, ' ').trim() : buf.join('\n').trim()
      continue
    }
    if (rest.trim() === '') {
      const arr: string[] = []
      const obj: Record<string, string> = {}
      i++
      while (i < lines.length && /^\s+/.test(lines[i])) {
        const li = /^\s+-\s*(.*)$/.exec(lines[i])
        const ko = /^\s+([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(lines[i])
        if (li) arr.push(unq(li[1]))
        else if (ko) obj[ko[1]] = unq(ko[2])
        i++
      }
      meta[key] = arr.length ? arr : obj
      continue
    }
    const v = rest.trim()
    if (v.startsWith('[') && v.endsWith(']')) {
      meta[key] = v
        .slice(1, -1)
        .split(',')
        .map((x) => unq(x))
        .filter(Boolean)
    } else {
      meta[key] = unq(v)
    }
    i++
  }
  return { meta, body: src.slice(m[0].length) }
}

// ------------------------------------------------------------------ 扫描
function slug(s: string): string {
  const t = String(s || '')
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 64)
  return t || 'skill-' + Date.now().toString(36)
}

function walk(dir: string, base = dir, out: { path: string; size: number }[] = [], depth = 0): { path: string; size: number }[] {
  if (depth > 6) return out
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return out
  }
  for (const n of names) {
    if (n === MARK || n === 'node_modules' || n === '.git' || n === '__pycache__') continue
    const p = join(dir, n)
    let st
    try {
      st = statSync(p)
    } catch {
      continue
    }
    if (st.isDirectory()) walk(p, base, out, depth + 1)
    else out.push({ path: relative(base, p).split(sep).join('/'), size: st.size })
  }
  return out
}

const STORY_HINT = /分镜|镜头|漫剧|动漫视频|短剧|storyboard|seedance|万相|即梦|可灵|文戏|打戏|运镜/i
const TEACH_HINT = /教学|讲解|课程|讲课|学科|习题|解题|teach|lesson|tutor|manim/i

function inferKind(meta: Record<string, any>, body: string): SkillKind {
  const k = String(meta.kind || meta.type || '').toLowerCase()
  if (k === 'teach' || k === 'storyboard' || k === 'general') return k
  const head = String(meta.name || '') + ' ' + String(meta.description || '') + ' ' + body.slice(0, 600)
  const s = STORY_HINT.test(head)
  const t = TEACH_HINT.test(head)
  if (s && !t) return 'storyboard'
  if (t && !s) return 'teach'
  return 'general'
}

function readSkill(id: string, st: SkillState, bundledIds: Set<string>): SkillInfo | null {
  const dir = join(skillsRoot(), id)
  const md = join(dir, 'SKILL.md')
  if (!existsSync(md)) return null
  let text = ''
  try {
    text = readFileSync(md, 'utf-8')
  } catch {
    return null
  }
  const { meta, body } = parseFrontmatter(text)
  const warnings: string[] = []
  if (!meta.name) warnings.push('frontmatter 缺少 name，已用目录名代替')
  if (!meta.description) warnings.push('frontmatter 缺少 description（智能体靠它判断什么时候用）')
  const files = walk(dir)
  const size = files.reduce((a, f) => a + f.size, 0)
  return {
    id,
    name: String(meta.name || id),
    title: String(meta.title || meta.name || id),
    description: String(meta.description || '').trim(),
    kind: st.kind[id] || inferKind(meta, body),
    bundled: bundledIds.has(id),
    enabled: st.enabled[id] !== false,
    dir,
    files,
    theme: String(meta.theme || '').trim(),
    hasCustomTheme: existsSync(join(dir, 'theme.json')),
    version: String(meta.version || (meta.metadata && meta.metadata.version) || ''),
    source: st.source[id] || (bundledIds.has(id) ? '随软件附带' : ''),
    installedAt: st.installedAt[id] || 0,
    sizeKB: Math.round(size / 102.4) / 10,
    syncedToDsh: existsSync(join(dshSkillsDir(), id, 'SKILL.md')),
    warnings
  }
}

function bundledRoot(): string {
  const r = runtimeDir()
  return r ? join(r, 'skills') : ''
}

function bundledIdsOnDisk(): string[] {
  const r = bundledRoot()
  if (!r || !existsSync(r)) return []
  try {
    return readdirSync(r).filter((n) => existsSync(join(r, n, 'SKILL.md')))
  } catch {
    return []
  }
}

export function listSkills(): SkillInfo[] {
  const root = skillsRoot()
  const st = readState()
  const bundled = new Set(bundledIdsOnDisk())
  const out: SkillInfo[] = []
  let names: string[] = []
  try {
    names = readdirSync(root)
  } catch {
    names = []
  }
  for (const n of names) {
    if (n.startsWith('.')) continue
    const s = readSkill(n, st, bundled)
    if (s) out.push(s)
  }
  return out.sort((a, b) => Number(b.bundled) - Number(a.bundled) || a.title.localeCompare(b.title, 'zh'))
}

export function getSkill(id: string): SkillInfo | null {
  const key = String(id || '').trim()
  if (!key || key.includes('/') || key.includes('\\') || key.startsWith('.')) return null
  return readSkill(key, readState(), new Set(bundledIdsOnDisk()))
}

// ------------------------------------------------------------------ 安装
/** 找出一个目录里的所有 skill：自己就是一个，或者两层以内的子目录里各有一个 */
function findSkillDirs(dir: string): string[] {
  if (existsSync(join(dir, 'SKILL.md'))) return [dir]
  const out: string[] = []
  const scan = (d: string, depth: number): void => {
    let names: string[] = []
    try {
      names = readdirSync(d)
    } catch {
      return
    }
    for (const n of names) {
      if (n.startsWith('.') || n === 'node_modules') continue
      const p = join(d, n)
      try {
        if (!statSync(p).isDirectory()) continue
      } catch {
        continue
      }
      if (existsSync(join(p, 'SKILL.md'))) out.push(p)
      else if (depth < 2) scan(p, depth + 1)
    }
  }
  scan(dir, 0)
  return out
}

function copySkillDir(src: string, dest: string): void {
  const files = walk(src)
  const total = files.reduce((a, f) => a + f.size, 0)
  if (total > MAX_TOTAL) throw new Error('skill 太大（' + Math.round(total / 1048576) + 'MB），上限 40MB')
  rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  for (const f of files) {
    if (f.size > MAX_FILE && TEXT_EXT.has(extname(f.path).toLowerCase())) continue
    const to = join(dest, ...f.path.split('/'))
    mkdirSync(dirname(to), { recursive: true })
    cpSync(join(src, ...f.path.split('/')), to)
  }
}

function emptyResult(message: string): SkillInstallResult {
  return { ok: false, installed: [], updated: [], skipped: [], message }
}

function installDirs(dirs: string[], source: string, opts: { bundled?: boolean } = {}): SkillInstallResult {
  const r = emptyResult('')
  const st = readState()
  for (const d of dirs) {
    let meta: Record<string, any> = {}
    try {
      meta = parseFrontmatter(readFileSync(join(d, 'SKILL.md'), 'utf-8')).meta
    } catch (e: any) {
      r.skipped.push({ name: basename(d), reason: '读不出 SKILL.md：' + String(e?.message || e) })
      continue
    }
    const id = slug(String(meta.name || basename(d)))
    const dest = join(skillsRoot(), id)
    if (resolve(d) === resolve(dest)) {
      r.skipped.push({ name: id, reason: '已经在 skill 库里' })
      continue
    }
    const existed = existsSync(join(dest, 'SKILL.md'))
    try {
      copySkillDir(d, dest)
    } catch (e: any) {
      r.skipped.push({ name: id, reason: String(e?.message || e) })
      continue
    }
    ;(existed ? r.updated : r.installed).push(id)
    st.source[id] = source
    st.installedAt[id] = Date.now()
    if (st.enabled[id] === undefined) st.enabled[id] = true
    if (!opts.bundled) st.removedBundled = st.removedBundled.filter((x) => x !== id)
  }
  writeState(st)
  r.ok = r.installed.length + r.updated.length > 0
  const parts: string[] = []
  if (r.installed.length) parts.push('已安装 ' + r.installed.join('、'))
  if (r.updated.length) parts.push('已更新 ' + r.updated.join('、'))
  if (r.skipped.length) parts.push('跳过 ' + r.skipped.map((s) => s.name + '（' + s.reason + '）').join('；'))
  r.message = parts.join('；') || '没有找到 SKILL.md（skill 目录里必须有一个 SKILL.md）'
  if (r.ok) syncSkillsToDsh()
  return r
}

export function installFromDir(dir: string): SkillInstallResult {
  const dirs = findSkillDirs(dir)
  if (!dirs.length) return emptyResult('这个文件夹里没有 SKILL.md（也没有含 SKILL.md 的子文件夹）')
  return installDirs(dirs, '文件夹：' + dir)
}

function tempDir(tag: string): string {
  const d = join(app.getPath('userData'), 'Temp', 'skill-' + tag + '-' + Date.now().toString(36))
  mkdirSync(d, { recursive: true })
  return d
}

/** 解 zip 到临时目录：拒绝 ../ 和绝对路径（zip-slip），限制总大小 */
async function unzipTo(buf: Buffer, dest: string, subPath = ''): Promise<void> {
  const { unzipSync } = await import('fflate')
  const files = unzipSync(new Uint8Array(buf))
  let total = 0
  const want = subPath.replace(/^\/+|\/+$/g, '')
  const root = normalize(dest) + sep
  for (const [name, data] of Object.entries(files)) {
    if (name.endsWith('/')) continue
    let rel = name.replace(/\\/g, '/')
    if (want) {
      // GitHub 归档带一层 repo-branch/ 前缀；子目录过滤在去掉前缀之后做
      const noTop = rel.split('/').slice(1).join('/')
      if (!(noTop === want || noTop.startsWith(want + '/'))) continue
      rel = noTop
    }
    const target = normalize(join(dest, ...rel.split('/')))
    if (!target.startsWith(root)) continue
    total += data.length
    if (total > MAX_TOTAL) throw new Error('压缩包解开后超过 40MB')
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, data)
  }
}

export async function installFromZip(file: string): Promise<SkillInstallResult> {
  const tmp = tempDir('zip')
  try {
    await unzipTo(readFileSync(file), tmp)
    const dirs = findSkillDirs(tmp)
    if (!dirs.length) return emptyResult('压缩包里没有 SKILL.md')
    return installDirs(dirs, 'zip：' + basename(file))
  } catch (e: any) {
    return emptyResult('解压失败：' + String(e?.message || e))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/** 单个 .md：当作 SKILL.md 装成一个只有一个文件的 skill（没有 frontmatter 时自动补上） */
export function installFromMd(file: string): SkillInstallResult {
  const tmp = tempDir('md')
  try {
    const text = readFileSync(file, 'utf-8')
    const { meta } = parseFrontmatter(text)
    const name = slug(String(meta.name || basename(file, extname(file))))
    const d = join(tmp, name)
    mkdirSync(d, { recursive: true })
    const withMeta = meta.name
      ? text
      : '---\nname: ' + name + '\ndescription: ' + JSON.stringify('从 ' + basename(file) + ' 导入') + '\n---\n\n' + text
    writeFileSync(join(d, 'SKILL.md'), withMeta, 'utf-8')
    return installDirs([d], '文件：' + file)
  } catch (e: any) {
    return emptyResult(String(e?.message || e))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

export async function installFromPath(p: string): Promise<SkillInstallResult> {
  try {
    const st = statSync(p)
    if (st.isDirectory()) return installFromDir(p)
    const ext = extname(p).toLowerCase()
    if (ext === '.zip') return installFromZip(p)
    if (ext === '.md' || ext === '.markdown') return installFromMd(p)
    return emptyResult('只支持文件夹、.zip 或 .md')
  } catch (e: any) {
    return emptyResult(String(e?.message || e))
  }
}

/**
 * 从网址安装：
 *  - 直接的 .zip 链接；
 *  - GitHub 仓库 / 子目录：github.com/owner/repo[/tree/<branch>/<path>]
 *    → 用 codeload 拉整仓 zip，只解出那个子目录。
 */
export async function installFromUrl(url: string): Promise<SkillInstallResult> {
  let u: URL
  try {
    u = new URL(String(url || '').trim())
  } catch {
    return emptyResult('网址格式不对')
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return emptyResult('只支持 http / https')
  let zipUrl = u.href
  let sub = ''
  if (/^(www\.)?github\.com$/i.test(u.hostname)) {
    const seg = u.pathname.split('/').filter(Boolean)
    if (seg.length < 2) return emptyResult('GitHub 地址需要包含 owner/repo')
    const owner = seg[0]
    const repo = seg[1].replace(/\.git$/, '')
    let branch = ''
    if (seg[2] === 'tree' || seg[2] === 'blob') {
      branch = seg[3] || ''
      sub = seg.slice(4).join('/')
      if (seg[2] === 'blob') sub = sub.split('/').slice(0, -1).join('/')
    }
    zipUrl = 'https://codeload.github.com/' + owner + '/' + repo + '/zip/' + (branch ? 'refs/heads/' + branch : 'HEAD')
  } else if (!/\.zip$/i.test(u.pathname)) {
    return emptyResult('请填 .zip 下载地址，或 GitHub 仓库 / 子目录地址')
  }
  const tmp = tempDir('url')
  try {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 90000)
    let res = await netFetch(zipUrl, { signal: ctl.signal, redirect: 'follow' })
    // tree 地址里的分支名拉不到时（例如分支名里带 /），退回默认分支
    if (!res.ok && zipUrl.includes('/refs/heads/')) {
      res = await netFetch(zipUrl.replace(/\/zip\/refs\/heads\/.*$/, '/zip/HEAD'), { signal: ctl.signal })
    }
    if (!res.ok) {
      clearTimeout(timer)
      return emptyResult('下载失败：HTTP ' + res.status)
    }
    const len = Number(res.headers.get('content-length') || 0)
    if (len > MAX_TOTAL) {
      clearTimeout(timer)
      return emptyResult('文件太大（' + Math.round(len / 1048576) + 'MB）')
    }
    const buf = Buffer.from(await res.arrayBuffer())
    clearTimeout(timer)
    if (buf.length > MAX_TOTAL) return emptyResult('文件太大')
    await unzipTo(buf, tmp, sub)
    const dirs = findSkillDirs(tmp)
    if (!dirs.length) return emptyResult('下载的内容里没有 SKILL.md' + (sub ? '（子目录：' + sub + '）' : ''))
    return installDirs(dirs, '网址：' + url)
  } catch (e: any) {
    return emptyResult('下载 / 解压失败：' + String(e?.name === 'AbortError' ? '超时' : e?.message || e))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

export function removeSkill(id: string): { ok: boolean; message: string } {
  const s = getSkill(id)
  if (!s) return { ok: false, message: '找不到这个 skill' }
  try {
    rmSync(s.dir, { recursive: true, force: true })
  } catch (e: any) {
    return { ok: false, message: '删除失败：' + String(e?.message || e) }
  }
  const st = readState()
  delete st.enabled[id]
  delete st.kind[id]
  delete st.source[id]
  delete st.installedAt[id]
  if (s.bundled && !st.removedBundled.includes(id)) st.removedBundled.push(id)
  writeState(st)
  syncSkillsToDsh()
  return { ok: true, message: '已卸载 ' + s.title }
}

export function setSkillEnabled(id: string, on: boolean): void {
  const st = readState()
  st.enabled[id] = !!on
  writeState(st)
  syncSkillsToDsh()
}

export function setSkillKind(id: string, kind: SkillKind): void {
  if (kind !== 'teach' && kind !== 'storyboard' && kind !== 'general') return
  const st = readState()
  st.kind[id] = kind
  writeState(st)
}

/** 读 skill 里的一个文本文件（给界面预览用），拒绝越界路径 */
export function readSkillFile(id: string, rel = 'SKILL.md'): string {
  const s = getSkill(id)
  if (!s) return ''
  const p = normalize(join(s.dir, ...String(rel || 'SKILL.md').split('/')))
  if (!p.startsWith(normalize(s.dir) + sep)) return ''
  try {
    if (statSync(p).size > MAX_FILE) return '（文件太大，不预览）'
    return readFileSync(p, 'utf-8')
  } catch {
    return ''
  }
}

/** 教学动画用的自定义配色（theme.json），格式见 htmlplayer 的 customTheme */
export function skillCustomTheme(id: string): Record<string, unknown> | null {
  const s = getSkill(id)
  if (!s || !s.hasCustomTheme) return null
  try {
    const j = JSON.parse(readFileSync(join(s.dir, 'theme.json'), 'utf-8').replace(/^﻿/, ''))
    return j && typeof j === 'object' ? j : null
  } catch {
    return null
  }
}

// ------------------------------------------------------------------ 组装提示词
export interface ComposedSkill {
  text: string
  chars: number
  included: string[]
  truncated: string[]
}

/**
 * 把 skill 内联成一段提示词：SKILL.md 正文 + references 下的文本资料。
 *
 * 为什么内联而不是只给路径：直连 LLM 根本没有读文件的工具；DSH 的文件工具也只在工作区里，
 * 内联是唯一对两种引擎都成立的做法。超出预算的资料按「SKILL.md 里提到的先放」排序后截断，
 * 并在末尾告诉模型哪些没放进来。
 */
export function composeSkillPrompt(id: string, budget = 60000): ComposedSkill | null {
  const s = getSkill(id)
  if (!s) return null
  const main = readSkillFile(id, 'SKILL.md')
  const { body } = parseFrontmatter(main)
  const parts: string[] = []
  const included = ['SKILL.md']
  const truncated: string[] = []
  parts.push('# Skill：' + s.title + '\n' + (s.description ? '> ' + s.description + '\n' : '') + '\n' + body.trim())
  let used = parts[0].length
  const refs = s.files
    .filter((f) => f.path !== 'SKILL.md' && f.path !== 'theme.json' && TEXT_EXT.has(extname(f.path).toLowerCase()))
    .filter((f) => !/^(LICENSE|README)/i.test(basename(f.path)))
  // SKILL.md 里提到过的资料排前面（通常是「必读」）
  const pos = (p: string): number => {
    const a = body.indexOf(p)
    const b = body.indexOf(basename(p))
    const v = a >= 0 ? a : b
    return v < 0 ? 1e9 : v
  }
  refs.sort((a, b) => pos(a.path) - pos(b.path))
  for (const f of refs) {
    const t = readSkillFile(id, f.path).trim()
    if (!t) continue
    const block = '\n\n---\n## 参考资料：' + f.path + '\n\n' + t
    if (used + block.length > budget) {
      const room = budget - used - 200
      if (room > 2000) {
        parts.push(block.slice(0, room) + '\n…（此文件后续内容超出长度预算，已截断）')
        used += room
        included.push(f.path + '（部分）')
      } else {
        truncated.push(f.path)
      }
      continue
    }
    parts.push(block)
    used += block.length
    included.push(f.path)
  }
  if (truncated.length) {
    parts.push('\n\n（以下参考资料因长度预算没有放进来：' + truncated.join('、') + '。按 SKILL.md 的规则和你的专业知识完成即可。）')
  }
  const text = parts.join('')
  return { text, chars: text.length, included, truncated }
}

// ------------------------------------------------------------------ DSH 同步
export function dshSkillsDir(): string {
  return join(linkCapableDir(), 'dsh-home', 'skills')
}

/** 把启用的 skill 镜像到 DSH_HOME/skills；只清理带 .yuki-managed 标记的旧目录 */
export function syncSkillsToDsh(): { synced: number; removed: number } {
  const target = dshSkillsDir()
  let synced = 0
  let removed = 0
  try {
    mkdirSync(target, { recursive: true })
  } catch {
    return { synced, removed }
  }
  const skills = listSkills()
  const want = new Set(skills.filter((s) => s.enabled).map((s) => s.id))
  for (const s of skills) {
    if (!s.enabled) continue
    const dest = join(target, s.id)
    if (existsSync(dest) && !existsSync(join(dest, MARK))) continue // 用户自己的同名 skill，不覆盖
    try {
      copySkillDir(s.dir, dest)
      writeFileSync(join(dest, MARK), 'managed by YumeChat\n', 'utf-8')
      synced++
    } catch {
      /* ignore */
    }
  }
  try {
    for (const n of readdirSync(target)) {
      const d = join(target, n)
      if (want.has(n) || !existsSync(join(d, MARK))) continue
      rmSync(d, { recursive: true, force: true })
      removed++
    }
  } catch {
    /* ignore */
  }
  return { synced, removed }
}

/**
 * 启动时装上随软件附带的预置 skill（runtime/skills）。
 * 用户卸载过的不再装回来；预置内容更新（指纹变了）时覆盖安装。
 */
export function seedBundledSkills(): string[] {
  const root = bundledRoot()
  const ids = bundledIdsOnDisk()
  if (!ids.length) return []
  const done: string[] = []
  for (const id of ids) {
    const st = readState()
    if (st.removedBundled.includes(id)) continue
    const src = join(root, id)
    const fp = walk(src)
      .map((f) => f.path + ':' + f.size)
      .join('|')
    if (st.bundledSeen[id] === fp && existsSync(join(skillsRoot(), id, 'SKILL.md'))) continue
    const r = installDirs([src], '随软件附带', { bundled: true })
    if (r.ok) {
      const s2 = readState()
      s2.bundledSeen[id] = fp
      writeState(s2)
      done.push(id)
    }
  }
  return done
}

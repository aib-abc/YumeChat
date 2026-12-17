import { dialog, ipcMain, shell } from 'electron'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { unzipSync } from 'fflate'
import type { Live2DModelMeta } from '../../shared/types'
import { bytesToKB, isSafeId, runtimeDir, sha1, userDir } from '../util'
import { bundledModelDirs, coreStatus, installCore } from '../live2d'

const META = 'yuki.model.json'
/** 单个模型包解压后的体积上限，防 zip 炸弹把主进程打爆 */
const MAX_UNZIP_BYTES = 512 * 1024 * 1024
const MAX_UNZIP_FILES = 20000

function modelsRoot(): string {
  return userDir('models')
}

/** 模型目录必须落在 modelsRoot 内 */
function modelDir(id: unknown): string | null {
  if (!isSafeId(id) || bundledModelDirs.has(id)) return null
  const root = resolve(modelsRoot())
  const dir = resolve(join(root, id))
  return dir.startsWith(root + sep) ? dir : null
}

/** 压缩包条目名必须能安全落盘：不允许盘符、UNC、绝对路径、控制字符 */
function safeEntryName(name: string): string | null {
  const safe = name.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!safe) return null
  if (safe.includes('..')) return null
  if (/^[a-zA-Z]:/.test(safe)) return null
  if (/[:*?"<>|]/.test(safe)) return null
  if (/[\u0000-\u001f]/.test(safe)) return null
  return safe
}

function walk(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 8) return out
  try {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, item.name)
      if (item.isDirectory()) walk(p, out, depth + 1)
      else if (item.isFile()) out.push(p)
    }
  } catch {
    return out
  }
  return out
}

function dirSizeKB(dir: string): number {
  let total = 0
  for (const p of walk(dir)) {
    try {
      total += statSync(p).size
    } catch {
      /* ignore */
    }
  }
  return bytesToKB(total)
}

function findEntry(dir: string): { entry: string; core: 'cubism2' | 'cubism4' } | null {
  const files = walk(dir)
  const c4 = files.filter((p) => p.toLowerCase().endsWith('.model3.json'))
  if (c4.length) {
    c4.sort((a, b) => a.length - b.length)
    return { entry: relative(dir, c4[0]).replace(/\\/g, '/'), core: 'cubism4' }
  }
  const c2 = files.filter((p) => /\.model\.json$/i.test(p) && basename(p) !== META)
  if (c2.length) {
    c2.sort((a, b) => a.length - b.length)
    return { entry: relative(dir, c2[0]).replace(/\\/g, '/'), core: 'cubism2' }
  }
  return null
}

function parseDefinition(dir: string, entry: string, core: 'cubism2' | 'cubism4') {
  const motions: string[] = []
  const missingMotions = new Set<string>()
  const expressions: string[] = []
  const hitAreas: string[] = []
  try {
    const file = join(dir, entry)
    const raw = JSON.parse(readFileSync(file, 'utf-8').replace(/^\uFEFF/, '')) as any
    const groups = core === 'cubism4' ? raw.FileReferences?.Motions : raw.motions
    for (const [group, clips] of Object.entries(groups || {})) {
      if (!Array.isArray(clips)) continue
      let valid = false
      for (const clip of clips) {
        const ref = clip?.File || clip?.file
        if (typeof ref !== 'string') continue
        const path = resolve(dirname(file), ref)
        if (!path.startsWith(resolve(dir) + sep) || !existsSync(path)) missingMotions.add(ref)
        else valid = true
      }
      if (valid) motions.push(group)
    }
    if (core === 'cubism4') {
      const fr = raw.FileReferences || {}
      for (const e of fr.Expressions || []) if (e?.Name) expressions.push(String(e.Name))
      for (const h of raw.HitAreas || []) if (h?.Name) hitAreas.push(String(h.Name))
    } else {
      for (const e of raw.expressions || []) if (e?.name) expressions.push(String(e.name))
      for (const h of raw.hit_areas || []) if (h?.name) hitAreas.push(String(h.name))
    }
  } catch {
    /* ignore */
  }
  if (!hitAreas.length) hitAreas.push('Head', 'Body')
  return { motions, expressions, hitAreas, missingMotions: [...missingMotions] }
}

/** 缩略图查找结果缓存：每次 models:list 都要遍历整棵目录树，模型多了会明显卡顿 */
const thumbCache = new Map<string, { at: number; url: string }>()

function findThumbnail(dir: string, id: string): string {
  const hit = thumbCache.get(dir)
  if (hit && Date.now() - hit.at < 5000) return hit.url
  const files = walk(dir)
  let url = ''
  const custom = files.find((p) => basename(p) === '__thumb.png')
  if (custom) url = 'yuki://model/' + id + '/' + relative(dir, custom).replace(/\\/g, '/')
  else {
    const pic = files.find((p) => /(preview|thumb|icon|cover)\.(png|jpg|jpeg|webp)$/i.test(p))
    if (pic) url = 'yuki://model/' + id + '/' + relative(dir, pic).replace(/\\/g, '/')
  }
  thumbCache.set(dir, { at: Date.now(), url })
  return url
}

/** 模型被删除或重新导入时清掉缓存 */
function dropThumbCache(id?: string): void {
  if (!id) {
    thumbCache.clear()
    return
  }
  const dir = modelDir(id)
  if (dir) thumbCache.delete(dir)
}

function writeMeta(dir: string, meta: Live2DModelMeta): void {
  writeFileSync(join(dir, META), JSON.stringify(meta, null, 2), 'utf-8')
}

function buildMeta(id: string, dir: string, name: string, bundled = false): Live2DModelMeta | null {
  const found = findEntry(dir)
  if (!found) return null
  const def = parseDefinition(dir, found.entry, found.core)
  const meta: Live2DModelMeta = {
    id,
    name,
    entry: found.entry,
    dir,
    core: found.core,
    ...def,
    thumbnail: findThumbnail(dir, id),
    importedAt: bundled ? 0 : Date.now(),
    sizeKB: dirSizeKB(dir)
  }
  if (bundled) meta.bundled = true
  else writeMeta(dir, meta)
  return meta
}

/** 内置目录不复制、不写入元数据。ID 跨电脑、安装目录和升级保持稳定。 */
export function listBundledModels(dirs: string[]): Live2DModelMeta[] {
  const models: Live2DModelMeta[] = []
  bundledModelDirs.clear()
  for (const dir of dirs) {
    const name = basename(dir)
    const id = 'builtin-' + sha1(name).slice(0, 16)
    try {
      const meta = buildMeta(id, dir, name, true)
      if (!meta) continue
      const cover = id + '.png'
      if (existsSync(join(userDir('assets'), cover))) meta.thumbnail = 'yuki://asset/' + cover
      bundledModelDirs.set(id, dir)
      models.push(meta)
    } catch {
      // 单个目录无权访问时继续发现其他模型。
    }
  }
  return models
}

export function listModels(runtime = runtimeDir()): Live2DModelMeta[] {
  const root = modelsRoot()
  const bundled = runtime && join(runtime, 'models')
  let builtins: string[] = []
  if (bundled && existsSync(bundled)) {
    try {
      builtins = readdirSync(bundled, { withFileTypes: true })
        .filter(d => d.isDirectory() && !d.name.startsWith('.')).map(d => join(bundled, d.name))
    } catch { /* 缺少内置目录时仍可导入个人模型 */ }
  }
  const out = listBundledModels(builtins)
  let dirs: string[] = []
  try {
    dirs = readdirSync(root)
  } catch {
    // 保留已发现的内置模型。
  }
  for (const id of dirs) {
    if (!isSafeId(id) || bundledModelDirs.has(id)) continue
    const dir = join(root, id)
    try {
      if (!statSync(dir).isDirectory()) continue
    } catch {
      continue
    }
    const metaFile = join(dir, META)
    if (existsSync(metaFile)) {
      try {
        const m = JSON.parse(readFileSync(metaFile, 'utf-8')) as Live2DModelMeta
        if (!safeEntryName(m.entry) || !/\.model3?\.json$/i.test(m.entry) || m.entry === META) throw new Error('无效入口')
        m.dir = dir
        m.id = id
        delete m.bundled
        if (!m.missingMotions) Object.assign(m, parseDefinition(dir, m.entry, m.core))
        m.thumbnail = findThumbnail(dir, id)
        out.push(m)
        continue
      } catch {
        /* fall through to rebuild */
      }
    }
    try {
      const rebuilt = buildMeta(id, dir, id)
      if (rebuilt) out.push(rebuilt)
    } catch { /* 单个模型不可读时，继续加载其他模型。 */ }
  }
  const cores = coreStatus()
  for (const meta of out) {
    meta.coreAvailable = cores[meta.core]
    meta.renderer = meta.core === 'cubism2'
      ? cores.legacy ? 'legacy' : 'cubism'
      : cores.purism ? 'purism' : 'cubism'
  }
  out.sort((a, b) => b.importedAt - a.importedAt)
  return out
}

/** 若压缩包/目录只有一层根目录，向下钻取，避免多余嵌套 */
function flattenSingleRoot(dir: string): string {
  let cur = dir
  for (let i = 0; i < 4; i++) {
    let entries: string[]
    try {
      entries = readdirSync(cur).filter((n) => n !== '__MACOSX' && !n.startsWith('.'))
    } catch {
      return cur
    }
    if (entries.length !== 1) return cur
    const only = join(cur, entries[0])
    try {
      if (!statSync(only).isDirectory()) return cur
    } catch {
      return cur
    }
    cur = only
  }
  return cur
}

function importFromDir(sourceDir: string, name?: string): Live2DModelMeta | { error: string } {
  const probe = flattenSingleRoot(sourceDir)
  if (!findEntry(probe)) return { error: '目录中没有找到 .model3.json 或 .model.json' }
  const label = name || basename(probe) || 'model'
  const id = label.replace(/[^\w\u4e00-\u9fa5.-]+/g, '_').slice(0, 40) + '-' + sha1(probe + Date.now()).slice(0, 6)
  const dest = join(modelsRoot(), id)
  try {
    mkdirSync(dest, { recursive: true })
    // dereference: true —— 否则源目录里的符号链接会被原样复制，
    // 之后 yuki://model/<id>/<link> 就能读到链接指向的任意文件
    cpSync(probe, dest, { recursive: true, dereference: true })
    const meta = buildMeta(id, dest, label)
    if (!meta) {
      rmSync(dest, { recursive: true, force: true })
      return { error: '导入失败：模型入口解析异常' }
    }
    return meta
  } catch (e: any) {
    try {
      rmSync(dest, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    return { error: '导入失败：' + String(e?.message || e) }
  }
}

function importFromZip(zipPath: string): Live2DModelMeta | { error: string } {
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(new Uint8Array(readFileSync(zipPath)))
  } catch (e: any) {
    return { error: '解压失败：' + String(e?.message || e) }
  }
  const label = basename(zipPath, extname(zipPath))
  const id = label.replace(/[^\w\u4e00-\u9fa5.-]+/g, '_').slice(0, 40) + '-' + sha1(zipPath + Date.now()).slice(0, 6)
  const dest = join(modelsRoot(), id)
  let total = 0
  let count = 0
  try {
    mkdirSync(dest, { recursive: true })
    for (const [name, data] of Object.entries(files)) {
      if (!data || !data.length) continue
      if (name.includes('__MACOSX')) continue
      const safe = safeEntryName(name)
      if (!safe) continue
      total += data.length
      count++
      if (total > MAX_UNZIP_BYTES || count > MAX_UNZIP_FILES) {
        throw new Error('压缩包内容过大（解压后超过 ' + Math.round(MAX_UNZIP_BYTES / 1024 / 1024) + 'MB）')
      }
      const out = join(dest, safe)
      mkdirSync(dirname(out), { recursive: true })
      writeFileSync(out, Buffer.from(data))
    }
    const inner = flattenSingleRoot(dest)
    if (inner !== dest) {
      const tmp = dest + '__inner'
      cpSync(inner, tmp, { recursive: true, dereference: true })
      rmSync(dest, { recursive: true, force: true })
      cpSync(tmp, dest, { recursive: true, dereference: true })
      rmSync(tmp, { recursive: true, force: true })
    }
    const meta = buildMeta(id, dest, label)
    if (!meta) {
      rmSync(dest, { recursive: true, force: true })
      return { error: '压缩包中没有找到 .model3.json 或 .model.json' }
    }
    return meta
  } catch (e: any) {
    try {
      rmSync(dest, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    return { error: '导入失败：' + String(e?.message || e) }
  }
}

export function registerModelIpc(): void {
  ipcMain.handle('models:coreStatus', () => coreStatus())
  ipcMain.handle('models:installCore', () => installCore())
  ipcMain.handle('models:list', async () => listModels())

  ipcMain.handle('models:importDialog', async () => {
    const r = await dialog.showOpenDialog({
      title: '选择 Live2D 模型（压缩包 / 模型定义文件 / 文件夹）',
      properties: ['openFile'],
      filters: [
        { name: 'Live2D 模型', extensions: ['zip', 'json'] },
        { name: '全部文件', extensions: ['*'] }
      ]
    })
    if (r.canceled || !r.filePaths.length) return { canceled: true }
    return importPath(r.filePaths[0])
  })

  ipcMain.handle('models:importFolderDialog', async () => {
    const r = await dialog.showOpenDialog({
      title: '选择 Live2D 模型所在文件夹',
      properties: ['openDirectory']
    })
    if (r.canceled || !r.filePaths.length) return { canceled: true }
    return importFromDir(r.filePaths[0])
  })

  ipcMain.handle('models:importPath', async (_e, p: string) => importPath(p))

  ipcMain.handle('models:delete', async (_e, id: string) => {
    const dir = modelDir(id)
    if (!dir) return { ok: false, error: '非法模型 ID' }
    try {
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
      dropThumbCache(id)
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) }
    }
  })

  ipcMain.handle('models:rename', async (_e, args: { id: string; name: string }) => {
    const dir = modelDir(args?.id)
    if (!dir) return { ok: false }
    const metaFile = join(dir, META)
    if (!existsSync(metaFile)) return { ok: false }
    try {
      const m = JSON.parse(readFileSync(metaFile, 'utf-8')) as Live2DModelMeta
      m.name = String(args.name || '').slice(0, 80)
      writeMeta(dir, m)
      return { ok: true }
    } catch {
      return { ok: false }
    }
  })

  ipcMain.handle('models:reveal', async (_e, id: string) => {
    const dir = bundledModelDirs.get(id) || modelDir(id)
    if (dir && existsSync(dir)) shell.showItemInFolder(dir)
    return { ok: !!dir }
  })

  ipcMain.handle('models:saveThumb', async (_e, args: { id: string; dataUrl: string }) => {
    const builtin = bundledModelDirs.has(args?.id)
    const dir = builtin ? userDir('assets') : modelDir(args?.id)
    if (!dir || !existsSync(dir)) return { ok: false }
    try {
      const b64 = String(args.dataUrl || '').replace(/^data:image\/[\w.+-]+;base64,/, '')
      if (!b64 || b64.length > 16 * 1024 * 1024) return { ok: false }
      writeFileSync(join(dir, builtin ? args.id + '.png' : '__thumb.png'), Buffer.from(b64, 'base64'))
      dropThumbCache(args?.id)
      return { ok: true }
    } catch {
      return { ok: false }
    }
  })

  ipcMain.handle('models:rootDir', async () => modelsRoot())
}

/** 从模型定义 JSON 里收集它真正引用到的文件（避免把整个桌面/父目录复制进来） */
function collectRefs(raw: any, core: 'cubism2' | 'cubism4'): string[] {
  const out: string[] = []
  const push = (v: unknown): void => {
    if (typeof v === 'string' && v.trim()) out.push(v.trim().replace(/\\/g, '/'))
  }
  try {
    if (core === 'cubism4') {
      const fr = raw.FileReferences || {}
      push(fr.Moc)
      for (const t of fr.Textures || []) push(t)
      push(fr.Physics)
      push(fr.Pose)
      push(fr.DisplayInfo)
      push(fr.UserData)
      for (const arr of Object.values(fr.Motions || {}) as any[]) {
        for (const m of arr || []) {
          push(m?.File)
          push(m?.Sound)
        }
      }
      for (const e of fr.Expressions || []) push(e?.File)
    } else {
      push(raw.model)
      for (const t of raw.textures || []) push(t)
      push(raw.physics)
      push(raw.pose)
      for (const arr of Object.values(raw.motions || {}) as any[]) {
        for (const m of arr || []) {
          push(m?.file)
          push(m?.sound)
        }
      }
      for (const e of raw.expressions || []) push(e?.file)
    }
  } catch {
    /* ignore */
  }
  return Array.from(new Set(out))
}

/** 只复制被引用的文件；解析失败时退回整目录复制 */
function importFromJsonEntry(jsonPath: string): Live2DModelMeta | { error: string } {
  const dir = dirname(jsonPath)
  const base = basename(jsonPath)
  const core: 'cubism2' | 'cubism4' = /\.model3\.json$/i.test(base) ? 'cubism4' : 'cubism2'
  let raw: any = null
  try {
    raw = JSON.parse(readFileSync(jsonPath, 'utf-8'))
  } catch {
    return { error: '模型定义 JSON 解析失败' }
  }
  const refs = collectRefs(raw, core)
  if (!refs.length) return importFromDir(dir, basename(dir))

  const label = basename(base.replace(/\.model3?\.json$/i, '')) || basename(dir) || 'model'
  const id = label.replace(/[^\w\u4e00-\u9fa5.-]+/g, '_').slice(0, 40) + '-' + sha1(jsonPath + Date.now()).slice(0, 6)
  const dest = join(modelsRoot(), id)
  try {
    mkdirSync(dest, { recursive: true })
    const copyOne = (rel: string): void => {
      const safe = safeEntryName(rel)
      if (!safe) return
      const from = join(dir, safe)
      if (!existsSync(from)) return
      const to = join(dest, safe)
      mkdirSync(dirname(to), { recursive: true })
      cpSync(from, to, { dereference: true })
    }
    writeFileSync(join(dest, base), JSON.stringify(raw, null, 2), 'utf-8')
    for (const r of refs) copyOne(r)
    // Cubism 4 的显示信息文件与 JSON 同名不同后缀，一并带上
    const cdi = base.replace(/\.model3\.json$/i, '.cdi3.json')
    if (cdi !== base) copyOne(cdi)
    const meta = buildMeta(id, dest, label)
    if (!meta) {
      rmSync(dest, { recursive: true, force: true })
      return { error: '导入失败：模型入口解析异常' }
    }
    return meta
  } catch (e: any) {
    try {
      rmSync(dest, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    return { error: '导入失败：' + String(e?.message || e) }
  }
}

function importPath(p: string): Live2DModelMeta | { error: string } | { canceled: true } {
  try {
    const st = statSync(p)
    if (st.isDirectory()) return importFromDir(p)
    if (/\.zip$/i.test(p)) return importFromZip(p)
    if (/\.model3?\.json$/i.test(p)) return importFromJsonEntry(p)
    if (/\.json$/i.test(p)) return importFromDir(dirname(p), basename(dirname(p)))
    return { error: '不支持的文件类型：' + basename(p) }
  } catch (e: any) {
    return { error: String(e?.message || e) }
  }
}

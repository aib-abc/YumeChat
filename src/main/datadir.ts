import { app, dialog } from 'electron'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { directoryStats } from './directory-stats'

/**
 * 数据目录策略：**默认放在软件自己所在目录**，不写 C 盘。
 *
 * 打包成便携版后，软件目录可能被放到 U 盘 / 移动硬盘 / 任意盘符，
 * 数据跟着软件走最符合直觉，也不会撑爆系统盘。
 * 只有在软件目录不可写（比如装在 Program Files 且没提权）时，
 * 才退到用户目录下的 YumeChatData。
 *
 * 目录指针文件放在软件目录里，和系统盘完全无关。
 */
function appRootDir(): string {
  // 便携版（electron-builder portable）会把程序解压到临时目录再运行，
  // process.execPath 指向的是临时目录，数据放那儿每次退出就没了。
  // PORTABLE_EXECUTABLE_DIR 是便携版真正的 exe 所在目录，优先用它。
  const portableDir = (process.env.PORTABLE_EXECUTABLE_DIR || '').trim()
  if (portableDir) return resolve(portableDir)
  // 打包后 = 可执行文件所在目录；开发时 = 项目根目录
  return app.isPackaged ? resolve(process.execPath, '..') : resolve(app.getAppPath())
}

function pointerPath(): string {
  return join(appRootDir(), 'YumeChat.datadir.json')
}

/** 便携模式下的默认数据目录：软件目录下的 YumeChatData */
export function portableDataDir(): string {
  const current = join(appRootDir(), 'YumeChatData')
  const legacy = join(appRootDir(), 'YukiChatData')
  return !existsSync(current) && existsSync(legacy) ? legacy : current
}

/** 用户目录下的兜底位置（软件目录不可写时用） */
function homeDataDir(): string {
  return join(app.getPath('home'), 'YumeChatData')
}

function probeWritable(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true })
    const probe = join(dir, '.write-test')
    writeFileSync(probe, 'ok', 'utf-8')
    rmSync(probe, { force: true })
    return true
  } catch {
    return false
  }
}

let defaultDir = ''
let resolvedDir = ''
let portable = true

export function readPointer(): string {
  // 指针文件可能还在旧位置（历史版本写在 appData），两个都看一眼
  const candidates = [pointerPath(), join(app.getPath('appData'), 'YumeChat.datadir.json')]
  if (!existsSync(join(appRootDir(), 'YumeChatData'))) candidates.push(join(appRootDir(), 'YukiChat.datadir.json'), join(app.getPath('appData'), 'YukiChat.datadir.json'))
  for (const p of candidates) {
    try {
      const j = JSON.parse(readFileSync(p, 'utf-8')) as { dir?: string }
      if (j?.dir) return String(j.dir)
    } catch {
      /* 继续找下一个 */
    }
  }
  return ''
}

/**
 * 必须在 app ready 之前调用。
 * 解析顺序：指针指定的自定义目录 → 软件目录下的 YumeChatData → 用户目录兜底。
 */
export function applyCustomDataDir(): void {
  defaultDir = app.getPath('userData')
  const custom = readPointer()
  let target = ''

  if (custom) {
    target = custom
    portable = false
  } else {
    const local = portableDataDir()
    if (probeWritable(local)) {
      target = local
      portable = true
    } else {
      target = homeDataDir()
      portable = false
    }
  }

  try {
    mkdirSync(target, { recursive: true })
    app.setPath('userData', target)
    app.setPath('sessionData', target)
    // Chromium 的 GPU / 代码缓存也挪过去，否则它照样往系统盘写
    app.setPath('cache', join(target, 'Cache'))
    app.setPath('temp', join(target, 'Temp'))
    app.setPath('logs', join(target, 'Logs'))
    resolvedDir = target
  } catch (e) {
    console.error('[datadir] 数据目录不可用，回退系统默认', e)
    resolvedDir = defaultDir
  }
}

/** 当前实际使用的数据目录 */
export function currentDataDir(): string {
  return resolvedDir || app.getPath('userData')
}

/**
 * ⚠️ 重要约定：本函数**只复制，绝不删除**。
 *
 * 历史教训：早期版本在把数据搬到软件目录后清理了旧目录，
 * 结果用户的 Live2D 模型被一起清掉了。旧数据一律保留在原地，
 * 只在旧目录里写一个 .migrated-to 标记，由用户自己决定何时清理
 * （软件提供的清理脚本也只删缓存，不碰 models / sessions）。
 *
 * 从旧版本的 C 盘数据目录（appData）搬一次家。
 *
 * 只在「便携目录还是空的 + 旧目录里有真东西」时搬，搬完在旧目录留一个标记，
 * 避免用户下次又切回去时重复搬运。
 */
export function migrateFromLegacy(): { moved: boolean; from: string; message: string } {
  const legacy = defaultDir
  const target = currentDataDir()
  if (!legacy || resolve(legacy) === resolve(target)) {
    return { moved: false, from: '', message: '无需迁移' }
  }
  const legacySettings = join(legacy, 'settings.json')
  if (!existsSync(legacySettings)) return { moved: false, from: legacy, message: '旧目录没有数据' }
  if (existsSync(join(target, 'settings.json'))) {
    return { moved: false, from: legacy, message: '新目录已有数据，跳过迁移' }
  }

  let moved = 0
  const copyOne = (name: string): void => {
    const from = join(legacy, name)
    if (!existsSync(from)) return
    // 递归复制前必须确认不是链接：cpSync 会跟随 junction，
    // 把目标目录的内容整个拷过来（历史事故的同类风险）
    if (isReparsePoint(from)) {
      console.warn('[datadir] 跳过链接目录 ' + from)
      return
    }
    try {
      cpSync(from, join(target, name), { recursive: true })
      moved++
    } catch (e) {
      console.error('[datadir] 迁移 ' + name + ' 失败', e)
    }
  }

  for (const name of DATA_ENTRIES) copyOne(name)
  // 顺手把运行时与工作目录也带过来（体积大但省得重下）
  for (const name of ['dsh-runtime', 'agent-workspace', 'teaching', 'clipboard', 'notes', 'shots']) copyOne(name)
  try {
    writeFileSync(join(legacy, '.migrated-to'), target, 'utf-8')
  } catch {
    /* ignore */
  }
  return {
    moved: moved > 0,
    from: legacy,
    message: moved > 0 ? '已从 ' + legacy + ' 迁移 ' + moved + ' 项数据到软件目录' : '没有可迁移的数据'
  }
}

/** 是否处于便携模式（数据跟着软件走） */
export function isPortable(): boolean {
  return portable
}

/**
 * 判断路径是不是重解析点（Windows junction / 符号链接）。
 *
 * ⚠️ 这是防误删护栏的核心。Windows 上目录 junction 在普通 stat 看来就是目录，
 * 递归复制/删除会**顺着链接操作目标目录**。我在 %USERPROFILE%\.dsh\profiles 下
 * 建过这样的链接，结果一次递归删除把 DSH 源码仓库删掉 4511 个文件。
 * 任何递归操作前都要先过这一关。
 */
export function isReparsePoint(p: string): boolean {
  try {
    const st = lstatSync(p)
    if (st.isSymbolicLink()) return true
    // Windows 下 junction 带 FILE_ATTRIBUTE_REPARSE_POINT
    const REPARSE = 0x400
    return ((st as unknown as { attributes?: number }).attributes ?? 0) & REPARSE ? true : false
  } catch {
    return false
  }
}

export interface DataDirInfo {
  current: string
  defaultDir: string
  isCustom: boolean
  sizeMB: number
  items: { name: string; sizeMB: number }[]
}

const DATA_ENTRIES = ['settings.json', 'characters.json', 'sessions', 'models', 'assets', 'tts-cache', 'scenes']

export async function getInfo(): Promise<DataDirInfo & { portable: boolean; appDir: string; homeDir: string }> {
  const current = currentDataDir()
  const items: DataDirInfo['items'] = []
  for (const name of DATA_ENTRIES) {
    const info = await directoryStats(join(current, name), 11)
    if (info.exists) items.push({ name, sizeMB: +(info.bytes / 1024 / 1024).toFixed(2) })
  }
  return {
    current,
    defaultDir: defaultDir || current,
    isCustom: !!readPointer(),
    sizeMB: +(items.reduce((s, x) => s + x.sizeMB, 0)).toFixed(2),
    items,
    portable,
    appDir: appRootDir(),
    homeDir: homeDataDir()
  }
}

/** 一键把数据搬回「软件所在目录」，用于从旧版本迁过来 */
export function usePortableDir(migrate: boolean): { ok: boolean; message: string } {
  const target = portableDataDir()
  if (resolve(currentDataDir()) === resolve(target)) {
    return { ok: false, message: '当前已经是便携模式（数据就在软件目录）' }
  }
  return setDataDir(target, migrate)
}

export async function chooseDir(): Promise<string> {
  const r = await dialog.showOpenDialog({
    title: '选择新的数据存储目录',
    properties: ['openDirectory', 'createDirectory']
  })
  return r.canceled || !r.filePaths.length ? '' : r.filePaths[0]
}

export function setDataDir(target: string, migrate: boolean): { ok: boolean; message: string } {
  const dir = resolve(target)
  const current = app.getPath('userData')
  if (!dir) return { ok: false, message: '目录为空' }
  if (resolve(dir) === resolve(current)) return { ok: false, message: '与当前目录相同' }
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '.yumechat-write-test'), 'ok')
    rmSync(join(dir, '.yumechat-write-test'), { force: true })
  } catch (e: any) {
    return { ok: false, message: '目录不可写：' + String(e?.message || e) }
  }

  if (migrate) {
    try {
      for (const name of DATA_ENTRIES) {
        const from = join(current, name)
        if (!existsSync(from)) continue
        cpSync(from, join(dir, name), { recursive: true })
      }
    } catch (e: any) {
      return { ok: false, message: '迁移失败：' + String(e?.message || e) }
    }
  }

  try {
    writeFileSync(pointerPath(), JSON.stringify({ dir, updatedAt: Date.now() }, null, 2), 'utf-8')
  } catch (e: any) {
    return { ok: false, message: '写入目录指针失败：' + String(e?.message || e) }
  }
  return {
    ok: true,
    message: (migrate ? '已迁移数据并' : '已') + '切换到 ' + dir + '，重启后生效（建议立即重启，否则之后的改动会写进旧目录）'
  }
}

export function resetDataDir(): { ok: boolean; message: string } {
  try {
    if (existsSync(pointerPath())) rmSync(pointerPath(), { force: true })
    return { ok: true, message: '已恢复默认目录，重启后生效' }
  } catch (e: any) {
    return { ok: false, message: String(e?.message || e) }
  }
}

export function dataEntries(): string[] {
  return DATA_ENTRIES.slice()
}

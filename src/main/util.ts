import { app } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { join, normalize, resolve, sep } from 'node:path'

export function userDir(...parts: string[]): string {
  const p = join(app.getPath('userData'), ...parts)
  ensureDir(p)
  return p
}

/**
 * 目标目录所在的卷是否支持 NTFS 链接（junction）。
 *
 * 不是所有盘都支持：exFAT 上 `fs.symlinkSync(..., 'junction')` 会直接 EISDIR。
 * DeepSeek Harness 的 profile 模块回退必须在 profiles/node_modules 下建 junction，
 * 所以它的 DSH_HOME 必须放在支持链接的卷上（见 linkCapableDir）。
 */
export function supportsLinks(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true })
    const target = join(dir, '.link-probe-target')
    const link = join(dir, '.link-probe-link')
    try {
      rmSync(link, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    rmSync(target, { recursive: true, force: true })
    mkdirSync(target, { recursive: true })
    let ok = false
    try {
      symlinkSync(target, link, 'junction')
      ok = true
    } catch {
      ok = false
    }
    try {
      rmSync(link, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    rmSync(target, { recursive: true, force: true })
    return ok
  } catch {
    return false
  }
}

let linkBase: string | null = null

/**
 * 返回一个**确定支持 NTFS 链接**的 YumeChat 数据根目录。
 *
 * 优先用软件自己的数据目录；当它所在的卷不支持链接（例如便携版放在 exFAT 的 U 盘
 * 或移动硬盘上）时，退到 %LOCALAPPDATA%\YumeChat，再退到用户目录 / 系统临时目录。
 * 只有 DeepSeek Harness 相关（dsh-home / dsh-runtime / 各类缓存）需要走这里，
 * 其它数据仍然留在软件自己的数据目录。
 */
export function linkCapableDir(): string {
  if (linkBase) return linkBase
  const primary = app.getPath('userData')
  if (supportsLinks(primary)) {
    linkBase = primary
    return primary
  }
  const candidates = [
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'YumeChat') : '',
    join(app.getPath('home'), 'YumeChatData'),
    join(app.getPath('temp'), 'YumeChatData')
  ].filter(Boolean)
  for (const c of candidates) {
    if (supportsLinks(c)) {
      linkBase = c
      return c
    }
  }
  linkBase = primary
  return primary
}

export function ensureDir(p: string): string {
  if (!existsSync(p)) mkdirSync(p, { recursive: true })
  return p
}

/**
 * 打包后 runtime 资源位于 process.resourcesPath/runtime，开发期位于项目根 runtime。
 * 注意：这里**不能**有副作用，也**不能**抛异常——它在创建窗口时被调用，
 * 一旦抛错会导致「没有窗口、没有托盘、没有任何提示」的假死启动。
 */
export function runtimeDir(): string {
  const packed = join(process.resourcesPath || '', 'runtime')
  if (packed && existsSync(packed)) return packed
  try {
    const root = app.getAppPath()
    // 1) 常规开发/预览：项目根/runtime
    // 2) 直接用 electron out/main/index.js 启动时 appPath 会指向 out/main，
    //    这里再往上找两级，免得 Cubism Core 404 之后模型一片空白
    const candidates = [resolve(root, 'runtime'), resolve(root, '..', '..', 'runtime')]
    for (const c of candidates) {
      if (existsSync(c)) return c
    }
    return ''
  } catch {
    return ''
  }
}

export function sha1(input: string): string {
  return createHash('sha1').update(input).digest('hex')
}

export function nowMs(): number {
  return Date.now()
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

export function safeJson<T>(raw: string, fallback: T): T {
  try {
    const v = JSON.parse(raw)
    return (v ?? fallback) as T
  } catch {
    return fallback
  }
}

// ---------------------------------------------------------------------------
// 路径安全：所有由渲染层传进来的 id / 文件名都必须过这两关
// ---------------------------------------------------------------------------

/** 合法标识符：字母数字、下划线、点、连字符、中日文，1-80 字符，不允许路径分隔与 .. */
const ID_RE = /^[\w\u4e00-\u9fa5.-]{1,80}$/

export function isSafeId(id: unknown): id is string {
  return typeof id === 'string' && ID_RE.test(id) && !id.includes('..')
}

/** 文件名白名单（扩展名） */
export function safeExt(ext: unknown, allowed: string[], fallback = 'png'): string {
  const e = String(ext ?? '')
    .toLowerCase()
    .replace(/^\./, '')
  return allowed.includes(e) ? e : fallback
}

/**
 * 把 rel 解析到 base 之下；越界（.. / 绝对路径 / 盘符 / UNC）返回 null。
 * 调用方在删除、写入之前必须先过这一关。
 */
export function resolveInside(base: string, rel: unknown): string | null {
  if (typeof rel !== 'string' || !rel) return null
  if (/^[a-zA-Z]:/.test(rel) || rel.startsWith('\\\\') || rel.startsWith('//')) return null
  const root = normalize(resolve(base))
  const target = normalize(resolve(root, rel))
  if (target === root) return null
  return target.startsWith(root.endsWith(sep) ? root : root + sep) ? target : null
}

export { wavDuration, extFromContentType, trimSlash, normalizeBase, openaiEndpoint } from '../shared/audio'

export function bytesToKB(n: number): number {
  return Math.round(n / 1024)
}

// ---------------------------------------------------------------------------
// 全局快捷键校验（规则在 shared/keys.ts，主进程与界面共用）
// ---------------------------------------------------------------------------

export { checkAccelerator } from '../shared/keys'

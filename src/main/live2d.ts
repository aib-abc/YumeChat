import { app, dialog } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { unzipSync } from 'fflate'
import { runtimeDir, userDir } from './util'

const engines = {
  cubism2: { file: 'live2d.min.js', symbol: 'Live2DModelWebGL', hash: 'e4ea1f18bdd44b65394ffd5a1bab16982e88757d45134d1bd0737c8a6b3ddd08' },
  cubism4: { file: 'live2dcubismcore.min.js', symbol: 'Live2DCubismCore', hash: '25ae938cb4fe282ce189b357bcc97e603d1e1f7ec78bf04150d401c23cdc792f' }
}

const maxBytes = 10 * 1024 * 1024
const digest = (data: Buffer): string => createHash('sha256').update(data).digest('hex')

/** 返回已经验证的同一份字节。外部目录只接受固定摘要，个人安装目录允许已确认的其他版本。 */
export function readCubismCore(file: string): Buffer | undefined {
  if (process.env.YUMECHAT_OPEN_ENGINES_ONLY === '1') return
  const engine = Object.values(engines).find(e => e.file === file)
  if (!engine) return
  const runtime = runtimeDir()
  const personal = join(app.getPath('userData'), 'core')
  const paths = new Set([
    personal,
    runtime && join(runtime, 'core'),
    join(dirname(app.getPath('exe')), 'runtime', 'core'),
    process.env.YUMECHAT_LIVE2D_CORE_DIR,
    process.env.YUKI_LIVE2D_CORE_DIR
  ])
  for (const dir of paths) {
    if (!dir || !isAbsolute(dir)) continue
    const path = join(dir, file)
    try {
      const fileStat = statSync(path)
      if (!fileStat.isFile() || fileStat.size === 0 || fileStat.size > maxBytes) continue
      const contents = readFileSync(path)
      const hash = digest(contents)
      if (hash === engine.hash || (dir === personal && hash === readFileSync(path + '.sha256', 'utf8'))) return contents
    } catch {
      // 按文件分别回退，两个版本可以放在不同位置。
    }
  }
}

// Purism Core 1.1.0, Web v5 ABI. The self-contained WebAssembly module is picked
// from packaged resources only. Never execute an unverified replacement.
let verifiedPurism: Buffer | undefined
export function readPurism(): Buffer | undefined {
  if (verifiedPurism) return verifiedPurism
  const root = runtimeDir() || (!app.isPackaged ? join(process.cwd(), 'runtime') : '')
  if (!root) return
  try {
    const path = join(root, 'purism', 'purismcore.js')
    if (statSync(path).size !== 256528) return
    const data = readFileSync(path)
    if (digest(data) === '3eec0b1e6cd20bab0773744228aac21f4c882dbef708c28379ba6315a11b15f4') verifiedPurism = data
    return verifiedPurism
  } catch { return }
}

export function coreStatus() {
  const original2 = !!readCubismCore(engines.cubism2.file)
  const original4 = !!readCubismCore(engines.cubism4.file)
  return {
    cubism2: true,
    cubism4: original4 || !!readPurism(),
    legacy: !original2,
    purism: !original4
  }
}

/** 只接受原生文件选择器返回的路径，渲染进程不能提供脚本或指定写入位置。 */
export async function installCore() {
  const result = await dialog.showOpenDialog({
    title: '选择官方或获授权的 Live2D 核心库文件',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Cubism SDK / Live2D Core', extensions: ['zip', 'js'] }]
  })
  if (result.canceled || !result.filePaths.length) return { canceled: true }
  const pending = new Map<string, Buffer>()
  const unknown: string[] = []
  try {
    for (const path of result.filePaths) {
      const archive = /\.zip$/i.test(path)
      const info = await stat(path)
      if (!info.isFile() || info.size > (archive ? 256 * 1024 * 1024 : maxBytes)) return { error: '文件无效或过大。' }
      const source = await readFile(path)
      let count = 0
      const files = archive ? unzipSync(source, {
        filter: entry => /(^|\/)live2d(cubismcore)?\.min\.js$/i.test(entry.name)
          && entry.originalSize <= maxBytes && ++count <= 2
      }) : { [basename(path)]: source }
      if (!Object.keys(files).length) return { error: '压缩包内未找到 Web 版 Live2D 运行库。' }
      for (const [entry, data] of Object.entries(files)) {
        const engine = Object.values(engines).find(e => e.file === basename(entry).toLowerCase())
        if (!engine || pending.has(engine.file)) return { error: '请选择 SDK 压缩包或单独的运行库，每种只选一个。' }
        const contents = Buffer.from(data)
        if (!contents.includes(engine.symbol)) return { error: engine.file + ' 缺少对应版本的引擎接口。' }
        const hash = digest(contents)
        if (hash !== engine.hash) unknown.push(engine.file + '\nSHA-256  ' + hash)
        pending.set(engine.file, contents)
      }
    }
    if (unknown.length) {
      const check = await dialog.showMessageBox({
        type: 'warning', title: '确认运行库来源', message: '选中的脚本与本版本验证过的文件不同。',
        detail: '安装后脚本会在应用中运行。请确认文件来自官方 SDK 或你信任的授权来源，并核对摘要。\n\n' + unknown.join('\n\n'),
        buttons: ['取消', '信任并安装'], defaultId: 0, cancelId: 0
      })
      if (check.response !== 1) return { canceled: true }
    }
    const dir = userDir('core')
    for (const [name, bytes] of pending) {
      const temp = join(dir, randomUUID() + '.tmp')
      try {
        await writeFile(temp, bytes, { flag: 'wx' })
        await rename(temp, join(dir, name))
        await writeFile(join(dir, name + '.sha256'), digest(bytes), 'utf8')
      } finally {
        await unlink(temp).catch(() => {})
      }
    }
    return { installed: [...pending.keys()] }
  } catch {
    return { error: '安装失败，请检查文件是否可读以及用户数据目录的写入权限。' }
  }
}

// 只登记 runtime/models 下扫描到的模型目录。客户端无需知道安装位置。
export const bundledModelDirs = new Map<string, string>()

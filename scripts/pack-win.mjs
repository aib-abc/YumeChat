/**
 * Windows 打包流水线（可指定图标与输出目录）。
 *
 * 用法：
 *   node scripts/pack-win.mjs [选项]
 *   npm run pack:win -- --icon D:\art\logo.png --out D:\发布\YumeChat
 *
 * 选项：
 *   --icon <文件>       应用图标：.png / .jpg / .ico 都行。会同时用于 exe、安装包、卸载程序、托盘与窗口图标。
 *                       不指定就用项目自带的 build/icon.ico。
 *   --out <目录>        产物输出目录（不存在会自动创建）。默认 release/
 *   --targets <列表>    要出的包，逗号分隔：nsis（安装包）, portable（免安装单文件）, zip（免安装压缩包）, dir（只出文件夹）
 *                       默认 nsis,portable,zip
 *   --producer <名字>   手动指定署名，默认使用 package.json 中的作者名
 *   --suffix <后缀>     产物文件名后缀，避免不同版本互相覆盖（也可用环境变量 YUKI_SUFFIX）
 *   --local-core        Local test only. Requires --targets dir and an unused --out path.
 *   --skip-build        跳过 electron-vite 编译（刚编译过、只想换图标重新出包时用）
 *
 * 先在内存中生成带有图标和版本资源的完整程序，校验通过后更新构建目录中的程序。
 * 仅在 Windows 锁定目标文件时重试，保留 electron-builder 写入的 ASAR 完整性数据。
 *
 * 流程：检查输出目录占用 -> 暂存 win-unpacked 里的用户数据 -> 准备图标 -> 编译 -> 只出 win-unpacked
 *       -> 换托盘/窗口图标 -> 写 exe 图标与版本信息 -> 由已就绪目录产出安装包 / 免安装版 / zip -> 放回用户数据
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'))

// ------------------------------------------------------------------ 参数
function parseArgs(argv) {
  const out = { icon: '', out: '', targets: '', producer: '', suffix: '', skipBuild: false, localCore: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      const v = argv[i + 1]
      if (v === undefined || v.startsWith('--')) {
        console.error('参数 ' + a + ' 后面缺少值')
        process.exit(2)
      }
      i++
      return v
    }
    if (a === '--icon') out.icon = next()
    else if (a === '--out' || a === '--output') out.out = next()
    else if (a === '--targets' || a === '--target') out.targets = next()
    else if (a === '--producer') out.producer = next()
    else if (a === '--suffix') out.suffix = next()
    else if (a === '--local-core') out.localCore = true
    else if (a === '--skip-build') out.skipBuild = true
    else if (a === '-h' || a === '--help') out.help = true
    else if (a.startsWith('--icon=')) out.icon = a.slice(7)
    else if (a.startsWith('--out=')) out.out = a.slice(6)
    else if (a.startsWith('--targets=')) out.targets = a.slice(10)
    else {
      console.error('不认识的参数：' + a + '（--help 查看用法）')
      process.exit(2)
    }
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
if (args.help) {
  const src = readFileSync(fileURLToPath(import.meta.url), 'utf-8')
  console.log(src.slice(src.indexOf('用法：'), src.indexOf('为什么不直接')).replace(/^ \* ?/gm, ''))
  process.exit(0)
}

const abs = (p) => (isAbsolute(p) ? p : resolve(process.cwd(), p))
const OUT = args.out ? abs(args.out) : join(root, 'release')
const UNPACKED = join(OUT, 'win-unpacked')
const STAGE = join(root, '.pack-tmp')
const PRODUCER = args.producer.trim() || pkg.author?.name?.trim() || 'aib-abc'
const SUFFIX = (args.suffix || process.env.YUKI_SUFFIX || '').trim()
const tag = SUFFIX ? '-' + SUFFIX : ''
const ARTIFACT = '${productName}-${version}' + tag + '-${arch}.${ext}'
const VALID_TARGETS = ['nsis', 'portable', 'zip', 'dir']
const TARGETS = (args.targets || 'nsis,portable,zip')
  .split(/[,\s]+/)
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean)
for (const t of TARGETS) {
  if (!VALID_TARGETS.includes(t)) {
    console.error('不支持的打包目标：' + t + '（可选：' + VALID_TARGETS.join(' / ') + '）')
    process.exit(2)
  }
}

// 输出目录不能是项目源码目录本身或它的上级：electron-builder 清理 win-unpacked 时会删东西
if (resolve(OUT) === resolve(root) || resolve(root).startsWith(resolve(OUT) + (process.platform === 'win32' ? '\\' : '/'))) {
  console.error('输出目录不能是项目目录本身或它的上级目录：' + OUT)
  process.exit(2)
}

const env = {
  ...process.env,
  ELECTRON_BUILDER_BINARIES_MIRROR:
    process.env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://npmmirror.com/mirrors/electron-builder-binaries/',
  ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/'
}

function run(cmd, cmdArgs, label) {
  console.log('\n> ' + label)
  const r = spawnSync(cmd, cmdArgs, { cwd: root, env, stdio: 'inherit', shell: false, windowsHide: true })
  if (r.status !== 0) {
    console.error('步骤失败：' + label)
    process.exit(r.status ?? 1)
  }
}

// 直接启动本地 Node CLI，保留中文、空格和 shell 特殊字符路径，不经 cmd 二次解析。
const tscCLI = join(root, 'node_modules', 'typescript', 'bin', 'tsc')
const viteCLI = join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')
const builderCLI = join(root, 'node_modules', 'electron-builder', 'cli.js')

// 先检查源码/内置资源，再触碰输出目录。
// Verify exactly the assets that will ship, including pre-compressed media.
const manifest = JSON.parse(readFileSync(join(root,'public-assets.json'),'utf8'))
const assets = Object.keys(manifest).filter(key => key.startsWith('runtime/'))
const runtime = pkg.build.extraResources[0]
if (runtime.from !== 'runtime' || runtime.to !== 'runtime' || pkg.build.extraResources.length !== 1 ||
    JSON.stringify(assets) !== JSON.stringify(runtime.filter.map(name => 'runtime/' + name))) throw Error('Unexpected bundle filter')
for (const file of assets) {
  if (!/^runtime\/(icons|models|lessons|scenes|purism)\//.test(file) || file.includes('..') ||
      createHash('sha256').update(readFileSync(join(root,file))).digest('hex') !== manifest[file]) {
    throw Error('Resource mismatch: ' + file)
  }
}
if (args.localCore) {
  if (!args.out || existsSync(OUT) || TARGETS.join() !== 'dir') throw Error('--local-core requires --targets dir and a new --out directory')
  for (const file of ['live2d.min.js','live2dcubismcore.min.js']) {
    if (!existsSync(join(root,'runtime','core',file))) throw Error('Missing local ' + file)
    runtime.filter.push('core/' + file)
  }
  console.warn('For local testing only. Do not distribute proprietary Core files.')
}

if (!existsSync(join(root, 'runtime', 'scenes', 'sunshower-harbor.html'))) {
  console.error('缺少内置 HTML，请使用完整项目后再打包。')
  process.exit(1)
}
if (!args.skipBuild) run(process.execPath, [tscCLI, '--noEmit', '-p', 'tsconfig.node.json'], '检查主进程类型')
if (!args.skipBuild) run(process.execPath, [tscCLI, '--noEmit', '-p', 'tsconfig.web.json'], '检查界面类型')

// ------------------------------------------------------------------ 输出目录占用
/**
 * 只检查本次将覆盖的可执行文件，不强杀用户正在使用的程序。
 * 其他目录里的 YumeChat 可以继续运行；本目录被占用时，用户可关闭它或换 --out。
 */
function checkOutputAvailable() {
  if (process.platform !== 'win32') return
  const exe = join(UNPACKED, pkg.build.productName + '.exe')
  if (!existsSync(exe)) return
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$target = [IO.Path]::GetFullPath($env:YUKI_PACK_TARGET)',
    '$exeName = [IO.Path]::GetFileName($target)',
    '$active = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq $exeName -and $_.ExecutablePath -and [String]::Equals([IO.Path]::GetFullPath($_.ExecutablePath), $target, [StringComparison]::OrdinalIgnoreCase) })',
    'if ($active.Count -gt 0) { exit 3 }'
  ].join('; ')
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: 'pipe', encoding: 'utf-8', windowsHide: true,
    env: { ...process.env, YUKI_PACK_TARGET: exe }
  })
  if (r.status !== 0) {
    console.error(r.status === 3 ? '目标程序正在运行：' + exe : '无法确认输出目录占用状态，已停止以保护当前程序。')
    console.error('请退出这个目录中的 YumeChat，或使用 --out 指定新的输出目录。不会自动结束其他程序。')
    process.exit(1)
  }
}

// ------------------------------------------------------------------ 用户数据
/**
 * 便携版的数据默认就在 win-unpacked\YumeChatData（设置、API Key、会话、角色都在里面），
 * 自定义数据目录的指针 YumeChat.datadir.json 也放在 exe 旁边。
 * electron-builder 生成 win-unpacked 时会清空整个目录（实测连 YumeChatData 一起删掉）；
 * 就算没删，后面出的安装包 / zip 也会把它们原样打进去。
 * 所以打包全程把它们挪到输出目录下的 .yumechat-keep（同一个盘，只是改名），进程退出时再放回去。
 */
const KEEP = join(OUT, '.yumechat-keep')
const USER_FILES = ['YumeChatData', 'YumeChat.datadir.json', 'YukiChatData', 'YukiChat.datadir.json']

function parkUserData() {
  for (const name of USER_FILES) {
    const live = join(UNPACKED, name)
    const parked = join(KEEP, name)
    if (existsSync(parked)) {
      // 上次打包中途被强行关掉，数据还停在暂存区：继续保管，打完一起放回
      if (existsSync(live)) {
        console.error('上次打包暂存的 ' + name + ' 还在 ' + parked + '，而 win-unpacked 里又有一份。')
        console.error('请先确认要保留哪一份（把另一份移走）再打包，免得覆盖数据。')
        process.exit(2)
      }
      console.log('  ' + name + ' 还在暂存区（上次打包被中断），打完会放回')
      continue
    }
    if (!existsSync(live)) continue
    try {
      mkdirSync(KEEP, { recursive: true })
      renameSync(live, parked)
    } catch (e) {
      console.error('无法暂存 ' + live + '：' + e.message)
      console.error('可能有程序正占用里面的文件（比如 YumeChat 还没退出）。已停止打包，数据没有改动。')
      process.exit(1)
    }
    console.log('  已暂存 ' + name + ' -> ' + parked)
  }
}

function restoreUserData() {
  for (const name of USER_FILES) {
    const parked = join(KEEP, name)
    if (!existsSync(parked)) continue
    const live = join(UNPACKED, name)
    try {
      if (existsSync(live)) throw new Error('win-unpacked 里已经有一份 ' + name)
      mkdirSync(UNPACKED, { recursive: true })
      renameSync(parked, live)
      console.log('  已放回 ' + live)
    } catch (e) {
      console.error('  ' + name + ' 没能放回（' + e.message + '），数据完整保存在 ' + parked)
    }
  }
  try {
    if (existsSync(KEEP) && !readdirSync(KEEP).length) rmSync(KEEP, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}

// ------------------------------------------------------------------ 图标
/** 用 PowerShell 的 System.Drawing 把 jpg / ico / 非常规 png 转成 256x256 的 32 位 PNG */
function toPngViaPowerShell(src, dest) {
  const isIco = extname(src).toLowerCase() === '.ico'
  const ps = [
    'Add-Type -AssemblyName System.Drawing',
    '$src = $env:YUKI_ICON_SRC; $dst = $env:YUKI_ICON_DST',
    isIco
      ? '$ico = New-Object System.Drawing.Icon($src, 256, 256); $img = $ico.ToBitmap()'
      : '$img = [System.Drawing.Image]::FromFile($src)',
    '$side = 256',
    '$bmp = New-Object System.Drawing.Bitmap($side, $side, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)',
    '$g = [System.Drawing.Graphics]::FromImage($bmp)',
    '$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
    '$g.Clear([System.Drawing.Color]::Transparent)',
    '$k = [Math]::Min($side / $img.Width, $side / $img.Height)',
    '$w = [int]($img.Width * $k); $h = [int]($img.Height * $k)',
    '$g.DrawImage($img, [int](($side - $w) / 2), [int](($side - $h) / 2), $w, $h)',
    '$bmp.Save($dst, [System.Drawing.Imaging.ImageFormat]::Png)',
    '$g.Dispose(); $bmp.Dispose(); $img.Dispose()'
  ].join('; ')
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
    stdio: 'pipe',
    encoding: 'utf-8',
    env: { ...process.env, YUKI_ICON_SRC: src, YUKI_ICON_DST: dest }
  })
  return r.status === 0 && existsSync(dest)
}

function makeIconSet(srcPng, dir) {
  const r = spawnSync(process.execPath, [join(root, 'scripts', 'make-icons.mjs'), srcPng, '--out', dir], { stdio: 'pipe', encoding: 'utf-8' })
  return r.status === 0 && existsSync(join(dir, 'icon.ico'))
}

/**
 * 准备这次打包用的图标，返回 { ico, pngDir }：
 *  - ico：写进 exe / 安装包 / 卸载程序；用户给的就是 .ico 时原样使用（保留它自带的多尺寸）
 *  - pngDir：托盘 / 窗口用的 app-*.png（打完包替换进 resources/runtime/icons），为空表示沿用项目自带的
 * 不改动项目里的 build/ 与 runtime/icons。
 */
function prepareIcon() {
  const fallback = { ico: join(root, 'build', 'icon.ico'), pngDir: '' }
  if (!args.icon) {
    console.log('  未指定 --icon，使用项目图标 build/icon.ico')
    return fallback
  }
  const src = abs(args.icon)
  if (!existsSync(src) || !statSync(src).isFile()) {
    console.error('找不到图标文件：' + src)
    process.exit(2)
  }
  const ext = extname(src).toLowerCase()
  if (!['.png', '.ico', '.jpg', '.jpeg', '.bmp'].includes(ext)) {
    console.error('图标只支持 .png / .ico / .jpg / .bmp：' + src)
    process.exit(2)
  }
  const dir = join(STAGE, 'icons')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })

  // 1) 先得到一张能被 make-icons 解码的 PNG
  let png = ''
  if (ext === '.png' && makeIconSet(src, dir)) png = src
  if (!png) {
    const conv = join(dir, 'source-256.png')
    if (toPngViaPowerShell(src, conv) && makeIconSet(conv, dir)) png = conv
  }
  if (!png) {
    if (ext === '.ico') {
      console.warn('  无法从 ico 里取出位图生成托盘图标：exe 与安装包用这个 ico，托盘 / 窗口图标沿用项目自带的')
      copyFileSync(src, join(dir, 'icon.ico'))
      return { ico: join(dir, 'icon.ico'), pngDir: '' }
    }
    console.error('图标转换失败：' + src + '\n（PNG 需要 8 位色深、非隔行；也可以先另存为普通 PNG 再试）')
    process.exit(1)
  }
  // 2) 用户给的本来就是 .ico：exe / 安装包直接用原文件
  if (ext === '.ico') copyFileSync(src, join(dir, 'icon.ico'))
  console.log('  图标：' + src)
  return { ico: join(dir, 'icon.ico'), pngDir: dir }
}

// ------------------------------------------------------------------ 构建配置
/**
 * 生成一份临时构建配置：出品人写进 extraMetadata（打包后进包内 package.json，「关于」页读它显示），
 * 输出目录、图标都在这里覆盖，不改 package.json。
 * 用文件而不是命令行参数，是因为日文/中文在 Windows 的 shell 参数里容易被转码搞坏。
 */
function writeConfig(ico) {
  const cfg = {
    ...pkg.build,
    // electron-builder 在出包时会用它自己的 copyright / author 重写 exe 的版本信息，
    // 所以这两项也必须跟着出品人走，否则 写好的版权会被覆盖回默认值
    copyright: PRODUCER,
    directories: { ...(pkg.build.directories || {}), output: OUT },
    extraMetadata: {
      ...(pkg.build.extraMetadata || {}),
      producer: PRODUCER,
      author: { ...(pkg.author || {}), name: PRODUCER }
    },
    win: { ...pkg.build.win, icon: ico, artifactName: ARTIFACT },
    nsis: {
      ...pkg.build.nsis,
      installerIcon: ico,
      uninstallerIcon: ico,
      installerHeaderIcon: ico
    },
    portable: {
      ...pkg.build.portable,
      artifactName: '${productName}-${version}' + tag + '-portable.${ext}'
    }
  }
  mkdirSync(STAGE, { recursive: true })
  const p = join(STAGE, 'pack-config' + (tag || '') + '.json')
  writeFileSync(p, JSON.stringify(cfg, null, 2), 'utf-8')
  return p
}

async function brandExe(ico) {
  const name = pkg.build.productName
  const path = join(UNPACKED, name + '.exe')
  const app = NtExecutable.from(readFileSync(path))
  const resources = NtExecutableResource.from(app)
  const entries = resources.entries
  const [group] = Resource.IconGroupEntry.fromEntries(entries)
  const [version] = Resource.VersionInfo.fromEntries(entries)
  const integrity = entries.find(entry => entry.type === 'INTEGRITY' && entry.id === 'ELECTRONASAR')
  if (!group || !version || !integrity) throw Error('Electron 缺少图标、版本或完整性资源')
  const icons = Data.IconFile.from(readFileSync(ico)).icons.map(item => item.data)
  if (!icons.length) throw Error('无法读取应用图标')
  Resource.IconGroupEntry.replaceIconsForResource(entries, group.id, group.lang, icons)
  for (const language of version.getAllLanguagesForStringValues()) {
    version.setStringValues(language, {
      ProductName: name,
      FileDescription: pkg.description,
      CompanyName: PRODUCER,
      LegalCopyright: '【' + PRODUCER + '】',
      InternalName: name,
      OriginalFilename: name + '.exe'
    })
    version.setFileVersion(pkg.version, language.lang)
    version.setProductVersion(pkg.version, language.lang)
  }
  version.outputToResourceEntries(entries)
  resources.outputResource(app)
  const data = Buffer.from(app.generate())
  const check = NtExecutableResource.from(NtExecutable.from(data)).entries
  const preserved = check.find(entry => entry.type === integrity.type && entry.id === integrity.id)
  if (!preserved || !Buffer.from(preserved.bin).equals(Buffer.from(integrity.bin)) ||
      Resource.IconGroupEntry.fromEntries(check)[0]?.icons.length !== icons.length ||
      !Resource.VersionInfo.fromEntries(check)[0]?.getAllLanguagesForStringValues().length) {
    throw Error('打包后校验失败，保留原文件')
  }
  // The target is the fresh unsigned build in win-unpacked. Some Windows
  // filesystems allow write access while denying replacement by rename.
  for (let attempt = 0; ; attempt++) {
    try {
      writeFileSync(path, data)
      break
    } catch (err) {
      if (attempt >= 12 || err.syscall !== 'open' || !['EACCES', 'EPERM', 'EBUSY', 'UNKNOWN'].includes(err.code)) throw err
      await delay(800)
    }
  }
  if (!readFileSync(path).equals(data)) throw Error('应用文件写入不完整，已停止打包')
  console.log('  已写入图标和版本信息，ASAR 完整性资源校验通过')
}

/** 托盘 / 窗口图标来自 resources/runtime/icons：换成这次指定的图标 */
function replaceRuntimeIcons(pngDir) {
  if (!pngDir) return
  const dest = join(UNPACKED, 'resources', 'runtime', 'icons')
  if (!existsSync(dest)) {
    console.warn('  win-unpacked 里没有 runtime/icons，跳过托盘图标替换')
    return
  }
  let n = 0
  for (const s of [16, 24, 32, 64, 256]) {
    const f = join(pngDir, 'app-' + s + '.png')
    if (existsSync(f)) {
      copyFileSync(f, join(dest, 'app-' + s + '.png'))
      n++
    }
  }
  console.log('  托盘 / 窗口图标已替换（' + n + ' 个尺寸）')
}

// ------------------------------------------------------------------ 主流程
console.log('YumeChat Windows 打包【' + PRODUCER + '】')
console.log('  输出目录：' + OUT)
console.log('  打包目标：' + TARGETS.join(', '))
mkdirSync(OUT, { recursive: true })

console.log('\n> 检查本次输出目录是否正在使用')
checkOutputAvailable()

console.log('\n> 暂存 win-unpacked 里的用户数据')
// 先挂好「退出时放回」：之后任何一步失败（run 里 process.exit）、Ctrl+C、关窗口都会走到
process.on('exit', restoreUserData)
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(sig, () => process.exit(130))
parkUserData()

console.log('\n> 准备图标')
const icon = prepareIcon()
const cfgPath = writeConfig(icon.ico)

if (!args.skipBuild) run(process.execPath, [viteCLI, 'build'], '编译源码')
else console.log('\n> 跳过编译（--skip-build）')
run(process.execPath, [join(root, 'scripts', 'check-desktop-build.mjs')], '检查桌面与 HTML 打包资源')

run(process.execPath, ['-r', join(root, 'scripts', 'pack-retry.cjs'), builderCLI, '--win', '--x64', '--dir', '-c', cfgPath], '生成 win-unpacked')
console.log('\n> 写入应用图标与版本信息')
replaceRuntimeIcons(icon.pngDir)
await brandExe(icon.ico)

const installers = TARGETS.filter((t) => t === 'nsis' || t === 'portable')
if (installers.length) {
  run(
    process.execPath,
    [builderCLI, '--win', ...installers, '--x64', '--prepackaged', UNPACKED, '-c', cfgPath],
    '生成' + installers.map((t) => (t === 'nsis' ? '安装包' : '免安装单文件')).join(' + ')
  )
}

/*
 * zip 单独再跑一次。
 * 历史事故：把三个 target 一次性交给 electron-builder 时，zip 有时会被静默跳过
 * （exe/portable 是新写的，zip 还是上一次的旧文件，肉眼几乎看不出来）。
 * 所以这里先删掉旧 zip 再单独构建，并在最后断言它确实更新了。
 */
if (TARGETS.includes('zip')) {
  const zipName = pkg.build.productName + '-' + pkg.version + tag + '-x64.zip'
  rmSync(join(OUT, zipName), { force: true })
  run(process.execPath, [builderCLI, '--win', 'zip', '--x64', '--prepackaged', UNPACKED, '-c', cfgPath], '生成免安装 zip')
  if (!existsSync(join(OUT, zipName))) {
    console.error('zip 没有生成：' + zipName)
    process.exit(1)
  }
  const zipStat = statSync(join(OUT, zipName))
  const exeStat = statSync(join(UNPACKED, pkg.build.productName + '.exe'))
  if (zipStat.mtimeMs < exeStat.mtimeMs) {
    console.error('警告：zip 比 win-unpacked 里的 exe 还旧，可能没有真正重建')
    process.exit(1)
  }
  console.log('  zip 已更新：' + zipName + '  ' + (zipStat.size / 1024 / 1024).toFixed(1) + ' MB')
}

console.log('\n完成，产物位于 ' + OUT)
for (const n of readdirSync(OUT)) {
  const p = join(OUT, n)
  const st = statSync(p)
  if (st.isFile() && !/\.(yml|yaml|blockmap|json)$/i.test(n)) console.log('  ' + n + '  ' + (st.size / 1024 / 1024).toFixed(1) + ' MB')
}
if (TARGETS.includes('dir') || TARGETS.length === 0) console.log('  win-unpacked/  （免安装文件夹，直接运行里面的 ' + pkg.build.productName + '.exe）')
console.log('  图标：' + (args.icon ? basename(abs(args.icon)) : 'build/icon.ico（项目默认）'))

/**
 * 把 DeepSeek Harness 打成安装包内置的归档：runtime/dsh/dsh-<版本>.zip + manifest.json，
 * 顺便把 npm 放进 runtime/node/node_modules/npm（用户机器没装 Node.js 也能在线更新 Harness）。
 *
 * 用法：
 *   node scripts/bundle-dsh.mjs                       装 npm 上的 latest（6 个包钉在同一版本）
 *   node scripts/bundle-dsh.mjs --version 0.2.1-alpha.3
 *   node scripts/bundle-dsh.mjs --from <目录>          复用一份已经装好的（目录下有 node_modules/@deepseek-ai/dsh）
 *   node scripts/bundle-dsh.mjs --keep-office         保留 LibreOffice 预编译包（Office 文档预览，+182MB）
 *   node scripts/bundle-dsh.mjs --no-npm              不复制 npm
 *
 * 软件第一次启动时会在后台把归档解压到支持链接的数据目录（dsh-runtime/versions/<版本>），
 * 验证能启动后切过去（见 src/main/dsh/updater.ts ensureBundled）。之后在线更新的版本更新时，内置版不会覆盖它。
 *
 * 为什么是 zip 而不是直接放一个展开的目录：便携版每次启动都要把资源解压到临时目录，
 * 两万多个小文件会让启动慢到几十秒；一个归档文件只是一次顺序读写。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PACKAGES = [
  '@deepseek-ai/dsh',
  '@deepseek-ai/dsh-sdk-client',
  '@deepseek-ai/dsh-headless',
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-sdk-app',
  '@deepseek-ai/dsh-sdk-jsonrpc-server'
]
const REGISTRIES = ['https://registry.npmmirror.com/', 'https://registry.npmjs.org/']

const args = process.argv.slice(2)
const opt = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] || '' : ''
}
const flag = (name) => args.includes(name)

const log = (...a) => console.log('[bundle-dsh]', ...a)
const fail = (msg) => {
  console.error('[bundle-dsh] 失败：' + msg)
  process.exit(1)
}

async function resolveVersion(spec) {
  if (/^\d+\.\d+\.\d+/.test(spec)) return spec
  for (const base of REGISTRIES) {
    try {
      const res = await fetch(base + '@deepseek-ai%2Fdsh', { signal: AbortSignal.timeout(20000) })
      if (!res.ok) continue
      const j = await res.json()
      const v = j['dist-tags']?.[spec || 'latest']
      if (v) return v
    } catch {
      /* 换下一个源 */
    }
  }
  fail('无法从 npm 确定版本 ' + (spec || 'latest'))
}

function nodeExe() {
  const bundled = join(root, 'runtime', 'node', 'node.exe')
  return existsSync(bundled) ? bundled : process.execPath
}

function npmCli() {
  const own = join(root, 'runtime', 'node', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  if (existsSync(own)) return own
  const sys = join('C:', 'Program Files', 'nodejs', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  if (existsSync(sys)) return sys
  fail('找不到 npm（runtime/node/node_modules/npm 或 C:\\Program Files\\nodejs）')
}

function walk(dir, fn) {
  let names = []
  try {
    names = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const d of names) {
    const p = join(dir, d.name)
    if (d.isSymbolicLink()) continue
    if (d.isDirectory()) walk(p, fn)
    else fn(p)
  }
}

function countPackages(nm) {
  let n = 0
  const scan = (dir) => {
    let names = []
    try {
      names = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const d of names) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue
      const p = join(dir, d.name)
      if (d.name.startsWith('@')) {
        scan(p)
        continue
      }
      if (existsSync(join(p, 'package.json'))) n++
      if (existsSync(join(p, 'node_modules'))) scan(join(p, 'node_modules'))
    }
  }
  scan(nm)
  return n
}

function sha256(file) {
  return new Promise((done, reject) => {
    const h = createHash('sha256')
    createReadStream(file)
      .on('data', (b) => h.update(b))
      .on('error', reject)
      .on('end', () => done(h.digest('hex')))
  })
}

// ------------------------------------------------------------------ 1. npm 放进 runtime/node
if (!flag('--no-npm')) {
  const dest = join(root, 'runtime', 'node', 'node_modules', 'npm')
  if (!existsSync(join(dest, 'bin', 'npm-cli.js'))) {
    const src = join('C:', 'Program Files', 'nodejs', 'node_modules', 'npm')
    if (!existsSync(join(src, 'bin', 'npm-cli.js'))) fail('本机没有可复制的 npm：' + src)
    log('复制 npm → ' + dest)
    cpSync(src, dest, { recursive: true, filter: (p) => !/[\\/](docs|man)([\\/]|$)/.test(p.slice(src.length)) })
  }
  const v = JSON.parse(readFileSync(join(dest, 'package.json'), 'utf-8')).version
  log('内置 npm ' + v)
}

// ------------------------------------------------------------------ 2. 准备一份完整安装
const from = opt('--from')
let version = ''
const stageRoot = join(root, '.dsh-bundle')
let stage = ''
if (from) {
  const pkg = join(resolve(from), 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
  if (!existsSync(pkg)) fail('--from 目录里没有 node_modules/@deepseek-ai/dsh')
  version = JSON.parse(readFileSync(pkg, 'utf-8')).version
  for (const p of PACKAGES) {
    const f = join(resolve(from), 'node_modules', ...p.split('/'), 'package.json')
    const v = existsSync(f) ? JSON.parse(readFileSync(f, 'utf-8')).version : ''
    if (v !== version) fail('--from 目录里 ' + p + ' 的版本是 ' + (v || '缺失') + '，不是 ' + version)
  }
  stage = join(stageRoot, version)
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(stage, { recursive: true })
  log('复用 ' + from + '（' + version + '）→ ' + stage)
  cpSync(resolve(from, 'package.json'), join(stage, 'package.json'))
  // robocopy 比 cpSync 快得多（几万个小文件）
  const r = spawnSync('robocopy', [join(resolve(from), 'node_modules'), join(stage, 'node_modules'), '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/MT:16'], { stdio: 'inherit' })
  if ((r.status ?? 16) >= 8) fail('robocopy 失败（退出码 ' + r.status + '）')
} else {
  version = await resolveVersion(opt('--version') || 'latest')
  stage = join(stageRoot, version)
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(stage, { recursive: true })
  writeFileSync(join(stage, 'package.json'), JSON.stringify({ name: 'yumechat-dsh-runtime', private: true, version: '1.0.0' }, null, 2))
  const spec = PACKAGES.map((p) => p + '@' + version)
  let ok = false
  for (const reg of REGISTRIES) {
    log('npm install ' + version + '（' + reg + '）…')
    const r = spawnSync(nodeExe(), [npmCli(), 'install', '--no-audit', '--no-fund', '--save-exact', '--loglevel=error', '--registry=' + reg, ...spec], {
      cwd: stage,
      stdio: 'inherit',
      env: { ...process.env, PATH: dirname(nodeExe()) + ';' + process.env.PATH }
    })
    if (r.status === 0) {
      ok = true
      break
    }
    rmSync(join(stage, 'node_modules'), { recursive: true, force: true })
  }
  if (!ok) fail('npm install 失败')
}

// ------------------------------------------------------------------ 3. 精简
const omitted = []
if (!flag('--keep-office')) {
  const lo = join(stage, 'node_modules', '@deepseek-ai', 'libreoffice-kit-win32-x64')
  if (existsSync(lo)) {
    rmSync(lo, { recursive: true, force: true })
    omitted.push('@deepseek-ai/libreoffice-kit-win32-x64')
    log('去掉 LibreOffice 预编译包（Office 文档预览要用时在线更新一次 Harness 即可装上）')
  }
}
let maps = 0
walk(join(stage, 'node_modules'), (p) => {
  if (p.endsWith('.map')) {
    rmSync(p, { force: true })
    maps++
  }
})
log('去掉 source map ' + maps + ' 个')

// ------------------------------------------------------------------ 4. 验证
const bin = join(stage, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
const vr = spawnSync(nodeExe(), [bin, '--version'], { cwd: stage, encoding: 'utf8', env: { ...process.env, DSH_HOME: join(stageRoot, '.verify-home') } })
rmSync(join(stageRoot, '.verify-home'), { recursive: true, force: true })
if (vr.status !== 0 || !String(vr.stdout).includes(version)) fail('dsh --version 验证失败：' + (vr.stdout || '') + (vr.stderr || ''))
log('验证通过：dsh --version → ' + String(vr.stdout).trim())
writeFileSync(join(stage, '.yuki-source'), 'bundled')

let files = 0
let bytes = 0
walk(stage, (p) => {
  files++
  bytes += statSync(p).size
})
const packages = countPackages(join(stage, 'node_modules'))
log('展开后 ' + (bytes / 1048576).toFixed(1) + ' MB，' + files + ' 个文件，' + packages + ' 个包')

// ------------------------------------------------------------------ 5. 打包
const outDir = join(root, 'runtime', 'dsh')
mkdirSync(outDir, { recursive: true })
for (const n of readdirSync(outDir)) if (/^dsh-.*\.zip$/.test(n)) rmSync(join(outDir, n), { force: true })
const archive = 'dsh-' + version + '.zip'
const out = join(outDir, archive)
// 必须用 Windows 自带的 bsdtar（System32\tar.exe）：Git Bash 里的 GNU tar 不会写 zip
const tarExe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
log('压缩 → ' + out)
const tr = spawnSync(tarExe, ['-a', '-c', '-f', out, '--options', 'zip:compression-level=9', '-C', stage, '.'], { stdio: 'inherit' })
if (tr.status !== 0 || !existsSync(out)) fail('tar 压缩失败（' + tarExe + '）')
const size = statSync(out).size
const manifest = {
  version,
  archive,
  sha256: await sha256(out),
  bytes,
  zipBytes: size,
  files,
  packages,
  omitted,
  createdAt: new Date().toISOString()
}
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2))
log('完成：' + archive + '（' + (size / 1048576).toFixed(1) + ' MB）')

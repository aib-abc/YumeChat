/**
 * Build a standalone source repository from public inputs only.
 * Never enumerate the development root, user data or completed installs.
 * Pass --check to run all content and archive checks without writing files.
 */
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync, zipSync } from 'fflate'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sha256 = data => createHash('sha256').update(data).digest('hex')
const modelEntries = [
  'runtime/models/11/11.model.json',
  'runtime/models/ATRI/ATRI.model3.json',
  'runtime/models/Hiyori/Hiyori.model3.json'
]
const lessonFolder = 'runtime/lessons/'
const lessonArchive = lessonFolder + '看图拆题_全课与互动练习.zip'
const lessonContents = [
  '看图拆题_数学与物理全课.mp4',
  '01_数学_存在型不等式_图解.png',
  '02_物理_双滑块与木板_图解.png',
  '拖一拖_数形结合与滑块实验.html'
]
const approved = new Set([
  'docs/community.jpg', 'runtime/purism/LICENSE', 'runtime/purism/purismcore.js',
  'build/yume.png', 'build/icon.png', 'build/icon.ico',
  ...[16, 24, 32, 64, 256].map(size => 'runtime/icons/app-' + size + '.png'),
  'runtime/scenes/sunshower-harbor.html', 'runtime/scenes/slope-letter.html',
  ...lessonContents.map(name => lessonFolder + name), lessonArchive,
  lessonFolder + '01_数学_存在型不等式.mp4', lessonFolder + '02_物理_双滑块与木板.mp4',
  ...modelEntries
])

// Follow only model file references. Names, messages and configuration directories
// are not paths. Never scan the model folders for other files.
function modelReferences(entry, input) {
  const doc = JSON.parse(input.toString('utf8').replace(/^\uFEFF/, ''))
  const refs = doc.FileReferences
  const folder = entry.slice(0, entry.lastIndexOf('/') + 1)
  const include = file => {
    if (!file) return
    if (typeof file !== 'string' || !/^(?:(?:motions|sounds|voice|remu2048|Hiyori\.2048)\/)?[\w.-]+\.(?:moc3?|mtn|png|wav|json)$/.test(file)) {
      throw Error('Invalid model reference in ' + entry)
    }
    approved.add(folder + file)
  }
  const files = refs
    ? [refs.Moc, ...refs.Textures, refs.Physics, refs.PhysicsV2?.File, refs.Pose, refs.UserData, refs.DisplayInfo]
    : [doc.model, ...doc.textures, doc.physics, doc.pose]
  files.forEach(include)
  for (const expression of refs?.Expressions || []) include(expression.File)
  for (const motion of Object.values(refs ? refs.Motions : doc.motions).flat()) {
    // Both files for one optional tap_head motion are absent from model 11.
    if (entry === modelEntries[0] && motion.file === 'motions/my.mtn' && motion.sound === 'sounds/5.wav') continue
    include(motion.File || motion.file)
    include(motion.Sound || motion.sound)
  }
}

const paths = new Set([
  '.github/workflows/check.yml', '.gitignore', 'README.md', 'LICENSE',
  'package.json', 'package-lock.json', 'electron.vite.config.ts',
  'tsconfig.json', 'tsconfig.node.json', 'tsconfig.web.json',
  'public-assets.json', 'scripts/export-source.mjs', 'scripts/selftest/tsconfig.json',
  'scripts/live2d-selftest.mjs',
  'scripts/bundle-dsh.mjs', 'scripts/check-desktop-build.mjs', 'scripts/fetch-runtime.mjs',
  'scripts/make-icons.mjs', 'scripts/make-runtime-archives.mjs',
  'scripts/pack-win.mjs', 'scripts/pack-both.mjs', 'scripts/pack-retry.cjs',
  'src/main/dsh/htmlplayer.player.js'
])

function local(path) {
  let current = root
  for (const part of path.split('/')) {
    if (!part || part === '.' || part === '..' || /[:\\]/.test(part)) throw Error('Invalid export path')
    current = join(current, part)
    if (lstatSync(current).isSymbolicLink()) throw Error('Refusing linked input: ' + path)
  }
  return current
}

// Only code modules from named folders. Never walk arbitrary subdirectories.
function modules(dir, extension) {
  for (const name of readdirSync(local(dir))) {
    if (/^[a-z_][\w-]*(?:\.d)?\.[a-z]+$/i.test(name) && extension.test(name)) paths.add(dir + '/' + name)
  }
}
for (const dir of ['main', 'main/ipc', 'main/dsh', 'preload', 'shared', 'renderer/src',
  'renderer/src/lib', 'renderer/src/live2d', 'renderer/src/live2d/legacy', 'renderer/src/store', 'renderer/src/components',
  'renderer/src/styles']) {
  modules('src/' + dir, /\.(ts|tsx|css|scss)$/)
}
modules('src/renderer', /\.html$/)
modules('scripts/selftest', /\.(mjs|cjs|js|ts)$/)

const sensitive = [
  /\b(?:sk[-_]|rk-live-|gh[pousr]_|github_pat_|xox[baprs]-|hf_|AIza|AKIA|ASIA)[\w-]{12,}/i,
  /\bnpm_[a-zA-Z\d]{32,}/,
  /\b(?:Bearer|Basic)\s+[a-z\d._+\/=-]{12,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:api[_-]?key|access[_-]?key|password|secret|token|authorization|authToken)['"\x60]?\s*[:=]\s*['"\x60][\w.\/+=-]{8,}['"\x60]/i,
  /\b\w*(?:API_?KEY|ACCESS_TOKEN|PRIVATE_KEY|CLIENT_SECRET|PASSWORD)\s*=\s*[\w.+\/=-]{8,}\b/i,
  /https?:\/\/[^/@\s"']+:[^/@\s"']+@/i,
  /[?&](?:api[_-]?key|access_token|token|key)=[\w.+\/=-]{8,}/i,
  /[a-z]:[\\/]+Users[\\/]+(?!x[\\/])[^\\/\s'"]+[\\/]/i
]

function scan(path, data) {
  let text = new TextDecoder('utf-8', { fatal: true }).decode(data)
  if (path === 'src/main/ipc/edge-sign.ts') {
    // Only the existing public Edge speech protocol constant is exempt.
    text = text.replace(/^  token: '([\dA-F]{32})',/im, (line, value) =>
      sha256(value) === '558d7c6a7f7db444895946fe23a54ad172fd6d159f46cb34dd4db21bb27c07d7' ? '' : line)
  }
  if (text.includes('\0') || sensitive.some(pattern => pattern.test(text))) {
    throw Error('Possible sensitive data, export stopped: ' + path)
  }
}

const args = process.argv.slice(2)
const refresh = args[0] === '--refresh-assets'
if ((refresh && args.length < 2) || (!refresh && args.length && (args.length !== 1 || args[0] !== '--check'))) {
  throw Error('Usage: node scripts/export-source.mjs [--check | --refresh-assets <approved scene or screenshot paths...>]')
}
const bytes = (path, limit) => {
  const file = local(path)
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size === 0 || stat.size > limit) throw Error('Unexpected file type or size: ' + path)
  return readFileSync(file)
}
const manifest = 'public-assets.json'
const hashes = JSON.parse(bytes(manifest, 256 * 1024))
const screenshot = /^docs\/screenshots\/[a-zA-Z0-9][\w-]*\.png$/
const update = new Set(refresh ? args.slice(1).map(path => path.replaceAll('\\', '/')) : [])
for (const path of update) {
  if (path !== 'runtime/scenes/slope-letter.html' && !screenshot.test(path)) {
    throw Error('Only explicitly reviewed screenshots or slope-letter.html can be refreshed')
  }
}
for (const path of [...Object.keys(hashes), ...update]) if (screenshot.test(path)) approved.add(path)
for (const entry of modelEntries) {
  const data = bytes(entry, 1024 * 1024)
  if (hashes[entry] !== sha256(data)) throw Error('Unapproved model manifest: ' + entry)
  modelReferences(entry, data)
}
for (const path of Object.keys(hashes)) if (!approved.has(path)) throw Error('Unapproved asset path in ' + manifest)

const files = {}
for (const path of [...approved].sort()) {
  const data = bytes(path, (path.startsWith(lessonFolder) ? 64 : 16) * 1024 * 1024)
  const digest = sha256(data)
  if (!update.has(path) && digest !== hashes[path]) throw Error('Unexpected or missing asset hash: ' + path)
  if (/\.(?:html|json|mtn)$/.test(path)) scan(path, data)
  if (path.endsWith('.png') && data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw Error('Invalid PNG: ' + path)
  }
  if (update.has(path)) hashes[path] = digest
  files[path] = data
}
// Check the nested classroom download against the same four independently pinned inputs.
const lessonFiles = unzipSync(files[lessonArchive])
if (Object.keys(lessonFiles).length !== lessonContents.length || lessonContents.some(name =>
  !lessonFiles[name] || !files[lessonFolder + name].equals(lessonFiles[name]))) {
  throw Error('Unexpected classroom archive contents')
}
if (refresh) {
  const next = Object.fromEntries([...approved].sort().map(path => [path, hashes[path]]))
  writeFileSync(local(manifest), JSON.stringify(next, null, 2) + '\n')
  console.log('Updated ' + update.size + ' reviewed asset hashes. Run --check before export.')
  process.exit(0)
}
for (const path of [...paths].sort()) {
  // A clean checkout already contains the public README and license.
  const template = path === 'README.md' ? 'docs/GITHUB.md' : path === 'LICENSE' ? 'docs/LICENSE' : ''
  const source = template && existsSync(join(root, template)) ? template : path
  let data = bytes(source, 8 * 1024 * 1024)
  scan(path, data)
  if (path === 'package-lock.json') {
    const lock = JSON.parse(data)
    for (const dep of Object.values(lock.packages)) {
      if (!dep.resolved) continue
      if (!/^https:\/\/registry\.(npmjs\.org|npmmirror\.com)\/[^?#]+\.tgz$/.test(dep.resolved) || !dep.integrity) {
        throw Error('Check dependency integrity and registry in package-lock.json')
      }
      dep.resolved = dep.resolved.replace('https://registry.npmmirror.com/', 'https://registry.npmjs.org/')
    }
    data = Buffer.from(JSON.stringify(lock, null, 2) + '\n')
  }
  files[path] = data
}

// Preserve pinned asset bytes across Windows checkouts with core.autocrlf enabled.
files['.gitattributes'] = Buffer.from('runtime/** -text\nbuild/** -text\ndocs/screenshots/** -text\n')
paths.add('.gitattributes')
for (const path of approved) paths.add(path)
const version = JSON.parse(files['package.json']).version
if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) throw Error('Invalid package version')
const base = 'YumeChat-' + version + '-GitHub'
// Pre-compressed media dominates this archive. Avoid a second compression pass.
const entries = Object.fromEntries(Object.entries(files).map(([name, data]) => [
  name, /\.(?:png|mp4|zip)$/.test(name) ? [data, { level: 0 }] : data
]))
const archive = zipSync(entries, { level: 6, mtime: new Date(2020, 0, 1) })
const unpacked = unzipSync(archive)
if (Object.keys(unpacked).length !== paths.size) throw Error('Archive entry count mismatch')
for (const [path, data] of Object.entries(unpacked)) {
  if (!paths.has(path) || !files[path].equals(data)) throw Error('Archive verification failed')
}
console.log('Source checks passed: ' + paths.size + ' files, SHA-256 ' + sha256(archive))
if (!process.argv.includes('--check')) {
  const out = join(root, 'release')
  if (!existsSync(out)) mkdirSync(out)
  local('release')
  let name = base
  for (let i = 2; ['', '.zip', '.zip.sha256'].some(suffix => existsSync(join(out, name + suffix))); i++) {
    name = base + '-' + i
  }
  const dest = join(out, name)
  mkdirSync(dest)
  for (const [path, data] of Object.entries(files)) {
    const target = join(dest, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, data, { flag: 'wx' })
  }
  writeFileSync(dest + '.zip', archive, { flag: 'wx' })
  writeFileSync(dest + '.zip.sha256', sha256(archive) + '  ' + name + '.zip\n', { flag: 'wx' })
  console.log('Clean repository: ' + dest)
  console.log('Verified archive: ' + dest + '.zip')
}

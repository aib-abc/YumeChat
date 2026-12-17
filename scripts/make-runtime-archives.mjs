/**
 * 把 runtime/latex 与 runtime/python 打成可上传的 zip 归档，并生成 manifest.json。
 *
 * 为什么需要它：安装包里已经不带 LaTeX / Python+Manim（省约 875MB），
 * 首次用到时由 src/main/dsh/fetch-runtime.ts 从「运行时镜像」下载。
 * 本脚本从本机已经准备好的 runtime/ 生成归档 + 校验和，上传到任意静态存储后，
 * 在软件「设置 → Manim → 运行时镜像」里填入该目录地址即可。
 *
 * 用法：
 *   node scripts/make-runtime-archives.mjs            生成 runtime-archives/
 *   node scripts/make-runtime-archives.mjs --serve    生成后用本地 HTTP 服务起来（默认 8099），
 *                                                     方便直接验证按需下载
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RT = join(root, 'runtime')
const OUT = join(root, 'runtime-archives')

const PARTS = [
  { id: 'python', dir: 'python', entry: 'python.exe', label: 'Python + Manim' },
  { id: 'latex', dir: 'latex', entry: 'bin/windows/latex.exe', label: 'LaTeX（TinyTeX）' }
]

const args = process.argv.slice(2)
const serve = args.includes('--serve')
const port = Number(args[args.indexOf('--port') + 1]) || 8099

function sha256(file) {
  return new Promise((done, fail) => {
    const h = createHash('sha256')
    const rs = createReadStream(file)
    rs.on('data', (b) => h.update(b))
    rs.on('error', fail)
    rs.on('end', () => done(h.digest('hex')))
  })
}

/** 用系统 bsdtar 打 zip（流式，不吃内存）；失败再退回 PowerShell Compress-Archive */
function zipDir(srcDir, zipFile) {
  rmSync(zipFile, { force: true })
  const r = spawnSync('tar', ['-a', '-cf', zipFile, '-C', RT, srcDir], { stdio: 'inherit', windowsHide: true })
  if (r.status === 0 && existsSync(zipFile)) return true
  console.warn('tar 打包失败，改用 Compress-Archive')
  const ps = spawnSync(
    'powershell',
    ['-NoProfile', '-Command', `Compress-Archive -Path '${join(RT, srcDir)}' -DestinationPath '${zipFile}' -Force`],
    { stdio: 'inherit', windowsHide: true }
  )
  return ps.status === 0 && existsSync(zipFile)
}

mkdirSync(OUT, { recursive: true })
const reuse = args.includes('--reuse')
const manifestFile0 = join(OUT, 'manifest.json')
const canReuse =
  reuse && existsSync(manifestFile0) && PARTS.every((x) => existsSync(join(OUT, x.id + '.zip')))
const manifest = canReuse ? JSON.parse(readFileSync(manifestFile0, 'utf-8')) : { version: 1, parts: {} }
if (canReuse) console.log('--reuse：归档已存在，跳过重新打包')
for (const p of canReuse ? [] : PARTS) {
  const src = join(RT, p.dir)
  if (!existsSync(src)) {
    console.log('[skip] runtime/' + p.dir + ' 不存在')
    continue
  }
  const zip = join(OUT, p.id + '.zip')
  console.log('打包 ' + p.label + ' -> ' + zip)
  if (!zipDir(p.dir, zip)) {
    console.error('打包失败：' + p.dir)
    process.exit(1)
  }
  const size = statSync(zip).size
  manifest.parts[p.id] = {
    label: p.label,
    file: p.id + '.zip',
    sha256: await sha256(zip),
    size,
    entry: p.entry
  }
  console.log('  ' + (size / 1024 / 1024).toFixed(1) + 'MB  sha256=' + manifest.parts[p.id].sha256.slice(0, 12) + '...')
}
const manifestFile = manifestFile0
if (!canReuse) {
  writeFileSync(manifestFile, JSON.stringify(manifest, null, 2), 'utf-8')
  console.log('清单已写入：' + manifestFile)
}
console.log('上传后把该目录地址填进「设置 → Manim → 运行时镜像」，或用环境变量 YUKI_RUNTIME_MIRROR 指定。')

if (serve) {
  const types = { '.zip': 'application/zip', '.json': 'application/json' }
  const server = createServer((req, res) => {
    const name = decodeURIComponent((req.url || '/').split('?')[0].replace(/^\/+/, '')) || 'manifest.json'
    const file = join(OUT, name)
    if (!file.startsWith(OUT) || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404)
      res.end('not found')
      return
    }
    const size = statSync(file).size
    const ext = name.slice(name.lastIndexOf('.'))
    const headers = {
      'Content-Type': types[ext] || 'application/octet-stream',
      'Accept-Ranges': 'bytes'
    }
    // 既然声明了 Accept-Ranges，就必须真的认 Range：否则续传永远拿不到 206
    let start = 0
    let end = size - 1
    let code = 200
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''))
    if (m && (m[1] || m[2])) {
      if (m[1]) {
        start = parseInt(m[1], 10)
        if (m[2]) end = parseInt(m[2], 10)
      } else {
        start = size - parseInt(m[2], 10)
      }
      end = Math.min(end, size - 1)
      if (start >= 0 && start <= end) code = 206
    }
    headers['Content-Length'] = end - start + 1
    if (code === 206) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size
    res.writeHead(code, headers)
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    createReadStream(file, { start, end }).pipe(res)
  })
  server.listen(port, '127.0.0.1', () => {
    console.log('本地镜像已启动：http://127.0.0.1:' + port + '  （目录 ' + OUT + '）')
    console.log('测试时设置 YUKI_RUNTIME_MIRROR=http://127.0.0.1:' + port)
  })
}

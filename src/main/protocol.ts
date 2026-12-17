import { net, protocol } from 'electron'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, normalize, sep } from 'node:path'
import { Readable } from 'node:stream'
import { runtimeDir, userDir } from './util'
import { shotDir } from './shotdir'
import { bundledModelDirs, readCubismCore, readPurism } from './live2d'

export function registerPrivilegedSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'yuki',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        bypassCSP: true,
        corsEnabled: true
      }
    }
  ])
}

function resolveSafe(baseDir: string, rel: string): string | null {
  const target = normalize(join(baseDir, rel))
  const guard = normalize(baseDir).endsWith(sep) ? normalize(baseDir) : normalize(baseDir) + sep
  if (!target.startsWith(guard)) return null
  return target
}

/** 常见资源类型。视频/音频必须给对，否则 <video> 可能不认。 */
const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.moc3': 'application/octet-stream',
  '.bin': 'application/octet-stream'
}

function contentTypeOf(file: string): string {
  return MIME[extname(file).toLowerCase()] || 'application/octet-stream'
}

/**
 * yuki://model/<modelId>/<相对路径>   Live2D 模型资源
 * yuki://tts/<文件名>                 语音缓存
 * yuki://asset/<文件名>               头像 / 壁纸
 * yuki://teach/<项目>/<相对路径>      教学视频与分段旁白
 * yuki://runtime/<相对路径>           Cubism Core、MediaPipe wasm
 *
 * ⚠️ 必须实现 HTTP Range（206）：
 * 自定义协议如果只会整段返回 200，Chromium 的 <video> 会认为资源不可 seek，
 * 表现就是「进度条拖不动 / 拖回原点」。教学视频尤其依赖这一点。
 */
export function registerAppProtocol(): void {
  protocol.handle('yuki', async (request) => {
    try {
      const url = new URL(request.url)
      const host = url.hostname
      let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '')
      let baseDir: string
      switch (host) {
        case 'model': {
          const [id, ...path] = rel.split('/')
          baseDir = bundledModelDirs.get(id) || resolveSafe(userDir('models'), id) || ''
          rel = path.join('/')
          if (!baseDir || !rel || id.includes('\\')) return new Response('not found', { status: 404 })
          break
        }
        case 'tts':
          baseDir = userDir('tts-cache')
          break
        case 'asset':
          baseDir = userDir('assets')
          break
        case 'shot':
          baseDir = shotDir()
          break
        case 'teach':
          baseDir = userDir('teaching')
          break
        case 'runtime': {
          if (rel === 'purism/purismcore.js' || rel === 'core/live2d.min.js' || rel === 'core/live2dcubismcore.min.js') {
            const core = rel === 'purism/purismcore.js' ? readPurism() : readCubismCore(rel.slice(5))
            if (!core) return new Response('missing Live2D core', { status: 404 })
            return new Response(request.method === 'HEAD' ? null : Uint8Array.from(core), {
              headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'Content-Type': 'text/javascript' }
            })
          }
          baseDir = runtimeDir()
          if (!baseDir) return new Response('missing runtime', { status: 404 })
          break
        }
        default:
          return new Response('unknown host', { status: 404 })
      }
      const file = resolveSafe(baseDir, rel)
      if (!file || !existsSync(file)) return new Response('not found: ' + rel, { status: 404 })

      let st
      try {
        st = statSync(file)
      } catch {
        return new Response('not found: ' + rel, { status: 404 })
      }
      if (!st.isFile()) return new Response('not a file: ' + rel, { status: 404 })

      const total = st.size
      const headers: Record<string, string> = {
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-cache',
        'Accept-Ranges': 'bytes',
        'Content-Type': contentTypeOf(file)
      }

      if (request.method === 'HEAD') {
        return new Response(null, { status: 200, headers: { ...headers, 'Content-Length': String(total) } })
      }

      const range = request.headers.get('range')
      if (range) {
        const m = /bytes=(\d*)-(\d*)/i.exec(range)
        let start = m && m[1] ? parseInt(m[1], 10) : 0
        let end = m && m[2] ? parseInt(m[2], 10) : total - 1
        if (!Number.isFinite(start) || start < 0) start = 0
        if (!Number.isFinite(end) || end >= total) end = total - 1
        if (start > end || start >= total) {
          return new Response('range not satisfiable', {
            status: 416,
            headers: { ...headers, 'Content-Range': 'bytes */' + total }
          })
        }
        const stream = Readable.toWeb(createReadStream(file, { start, end })) as unknown as ReadableStream
        return new Response(stream, {
          status: 206,
          headers: {
            ...headers,
            'Content-Range': 'bytes ' + start + '-' + end + '/' + total,
            'Content-Length': String(end - start + 1)
          }
        })
      }

      const stream = Readable.toWeb(createReadStream(file)) as unknown as ReadableStream
      return new Response(stream, {
        status: 200,
        headers: { ...headers, 'Content-Length': String(total) }
      })
    } catch (e) {
      return new Response('error: ' + String(e), { status: 500 })
    }
  })
}


/**
 * 自定义协议自检：验证 yuki:// 支持 HTTP Range（教学视频能否拖动进度条）。
 * 结果写到数据目录的 protocol-selftest.txt。
 */
export async function runProtocolSelfTest(): Promise<string> {
  const lines: string[] = []
  registerAppProtocol()
  const url = 'yuki://teach/demo-derivative/demo.mp4'
  const tryOne = async (label: string, init?: RequestInit): Promise<Response | null> => {
    try {
      return await net.fetch(url, init)
    } catch (e: any) {
      lines.push(label + ' 失败：' + String(e?.message || e))
      return null
    }
  }
  const head = await tryOne('HEAD', { method: 'HEAD' })
  if (head) {
    lines.push(
      'HEAD status=' + head.status +
        ' accept-ranges=' + head.headers.get('accept-ranges') +
        ' content-length=' + head.headers.get('content-length')
    )
  }
  const full = await tryOne('GET')
  if (full) {
    const buf = Buffer.from(await full.arrayBuffer())
    lines.push('GET status=' + full.status + ' bytes=' + buf.length + ' type=' + full.headers.get('content-type'))
  }
  let rangeOk = false
  const part = await tryOne('RANGE', { headers: { Range: 'bytes=100-199' } })
  if (part) {
    const buf = Buffer.from(await part.arrayBuffer())
    const cr = part.headers.get('content-range')
    lines.push('RANGE status=' + part.status + ' content-range=' + cr + ' bytes=' + buf.length)
    rangeOk = part.status === 206 && buf.length === 100 && !!cr
  }
  lines.push(rangeOk ? 'RESULT: ALL PASS' : 'RESULT: FAILED')
  return lines.join('\n')
}

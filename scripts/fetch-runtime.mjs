// 获取可选的面捕资源。两代模型引擎均随应用发布。
import { mkdir, writeFile, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RT = resolve(root, 'runtime')

const TARGETS = [
  {
    file: 'mediapipe/vision_wasm_internal.js',
    urls: ['https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm/vision_wasm_internal.js']
  },
  {
    file: 'mediapipe/vision_wasm_internal.wasm',
    urls: ['https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm/vision_wasm_internal.wasm']
  },
  {
    file: 'mediapipe/vision_wasm_nosimd_internal.js',
    urls: ['https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm/vision_wasm_nosimd_internal.js']
  },
  {
    file: 'mediapipe/vision_wasm_nosimd_internal.wasm',
    urls: ['https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm/vision_wasm_nosimd_internal.wasm']
  },
  {
    file: 'mediapipe/face_landmarker.task',
    urls: [
      'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
      'https://cdn.jsdelivr.net/gh/googlesamples/mediapipe@main/examples/face_landmarker/js/face_landmarker.task'
    ]
  }
]

async function exists(p) { try { await stat(p); return true } catch { return false } }

async function grab(t) {
  const out = resolve(RT, t.file)
  if (await exists(out)) { console.log('[skip] ' + t.file); return true }
  for (const url of t.urls) {
    try {
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), 60000)
      const res = await fetch(url, { signal: ctl.signal })
      clearTimeout(timer)
      if (!res.ok) { console.log('  ' + res.status + ' ' + url); continue }
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length < 512) { console.log('  too small ' + url); continue }
      await mkdir(dirname(out), { recursive: true })
      await writeFile(out, buf)
      console.log('[ok]   ' + t.file + '  (' + (buf.length / 1024).toFixed(0) + ' KB)')
      return true
    } catch (e) {
      console.log('  fail ' + url + ' :: ' + (e && e.message))
    }
  }
  console.log('[opt]  ' + t.file)
  return false
}

for (const target of TARGETS) await grab(target)

console.log('模型引擎已内置。请在「模型」中直接导入模型。')

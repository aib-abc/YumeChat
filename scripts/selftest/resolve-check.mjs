import { existsSync, readFileSync, statSync } from 'node:fs'
const requireRuntime = process.argv.includes('--with-runtime')

const checks = [
  ['pixi-live2d-display', 'node_modules/pixi-live2d-display/dist/index.es.js'],
  ['@mediapipe/tasks-vision', 'node_modules/@mediapipe/tasks-vision/vision_bundle.mjs'],
  ['pixi.js', 'node_modules/pixi.js/dist/browser/pixi.min.mjs'],
  ['@pixi/core', 'node_modules/@pixi/core/package.json'],
  ['@pixi/display', 'node_modules/@pixi/display/package.json'],
  ['@pixi/math', 'node_modules/@pixi/math/package.json'],
  ['@pixi/utils', 'node_modules/@pixi/utils/package.json'],
  ['@pixi/ticker', 'node_modules/@pixi/ticker/package.json'],
  ['@pixi/extract', 'node_modules/@pixi/extract/package.json'],
  ['zustand', 'node_modules/zustand/package.json'],
  ['react', 'node_modules/react/package.json'],
  ['fflate', 'node_modules/fflate/package.json'],
  ['electron', 'node_modules/electron/dist/electron.exe'],
  ['runtime cubism4', 'runtime/core/live2dcubismcore.min.js'],
  ['runtime cubism2', 'runtime/core/live2d.min.js'],
  ['runtime facemodel', 'runtime/mediapipe/face_landmarker.task'],
  ['runtime SIMD JS', 'runtime/mediapipe/vision_wasm_internal.js'],
  ['runtime SIMD wasm', 'runtime/mediapipe/vision_wasm_internal.wasm'],
  ['runtime fallback JS', 'runtime/mediapipe/vision_wasm_nosimd_internal.js'],
  ['runtime fallback wasm', 'runtime/mediapipe/vision_wasm_nosimd_internal.wasm'],
  ['renderer entry', 'src/renderer/index.html'],
  ['pet entry', 'src/renderer/pet.html'],
  ['main entry src', 'src/renderer/src/main.tsx'],
  ['pet entry src', 'src/renderer/src/pet.tsx']
]

let bad = 0, skipped = 0
for (const [name, p] of checks) {
  const runtime = p.startsWith('runtime/')
  if (runtime && !requireRuntime && !existsSync(p)) {
    skipped++
    console.log('  SKIP ' + name.padEnd(26) + p)
    continue
  }
  const stat = statSync(p, { throwIfNoEntry: false })
  const ok = !!stat?.isFile() && stat.size >= (runtime ? 512 : 1)
  if (!ok) bad++
  console.log((ok ? '  OK   ' : '  MISS ') + name.padEnd(26) + p)
}

// pixi.js v6 的 ESM 入口以 package.json 的 module/exports 为准
const px = JSON.parse(readFileSync('node_modules/pixi.js/package.json', 'utf8'))
console.log('  pixi.js module entry :', px.module || px.exports?.['.']?.import || px.main)
console.log('  pixi.js exists       :', existsSync('node_modules/pixi.js/' + (px.module || px.main)))

// HTML 中引用的脚本路径
for (const [html, want] of [['src/renderer/index.html', '/src/main.tsx'], ['src/renderer/pet.html', '/src/pet.tsx']]) {
  const s = readFileSync(html, 'utf8')
  const has = s.includes(want)
  if (!has) bad++
  console.log((has ? '  OK   ' : '  MISS ') + html + ' -> ' + want)
}

if (skipped) console.log(skipped + ' optional runtime files missing. Run npm run fetch and node scripts/selftest/resolve-check.mjs --with-runtime to verify.')
console.log(bad === 0 ? '\nRESOLVE REQUIRED FILES OK' : '\n' + bad + ' MISSING OR INVALID')
process.exit(bad === 0 ? 0 : 1)

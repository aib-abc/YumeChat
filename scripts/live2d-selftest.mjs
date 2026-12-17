// node scripts/live2d-selftest.mjs [模型文件夹 ...]
// 临时目录只存测试入口与 Chromium 沙盒，无需复制用户模型或读取应用设置。
import { build } from 'esbuild'
import { compileString } from 'sass'
import electron from 'electron'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const cwd = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const output = mkdtempSync(join(tmpdir(), 'yumechat-live2d-'))
const models = process.argv.slice(2).map(p => resolve(p))
const defaults = join(cwd, 'runtime', 'models')
if (!models.length && existsSync(defaults)) {
  for (const dir of readdirSync(defaults, { withFileTypes: true })) {
    if (dir.isDirectory() && !dir.name.startsWith('.')) models.push(join(defaults, dir.name))
  }
}
try {
  const common = { bundle: true, absWorkingDir: cwd, outdir: output }
  await build({
    ...common, platform: 'node', external: ['electron'], entryPoints: ['scripts/selftest/live2d-main.cjs'],
    outExtension: { '.js': '.cjs' }
  })
  await build({
    ...common, platform: 'browser', format: 'esm', splitting: true,
    entryPoints: ['scripts/selftest/live2d-renderer.js']
  })
  const css = compileString('@use "tokens"; @use "pet";', { loadPaths: [join(cwd, 'src/renderer/src/styles')] }).css
  writeFileSync(join(output, 'test.html'), '<!doctype html><meta charset="utf-8"><style>* { box-sizing:border-box; }' + css + '</style><div style="width:400px;height:550px"><canvas></canvas></div><script type="module" src="./live2d-renderer.js"></script>')
  const env = { ...process.env, YUMECHAT_OPEN_ENGINES_ONLY: process.env.YUMECHAT_OPEN_ENGINES_ONLY || '1', YUMECHAT_TEST_MODELS: JSON.stringify(models), YUMECHAT_TEST_BUNDLED: process.argv.length === 2 ? '1' : '0' }
  delete env.ELECTRON_RUN_AS_NODE
  const run = spawnSync(electron, [join(output, 'live2d-main.cjs'), '--user-data-dir=' + join(output, 'profile')], {
    cwd, env, stdio: 'inherit', timeout: Math.max(60000, 24000 * models.length), windowsHide: true
  })
  if (run.error) throw run.error
  process.exitCode = run.status ?? 1
} finally {
  rmSync(output, { recursive: true, force: true, maxRetries: 5 })
}

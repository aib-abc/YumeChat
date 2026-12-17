import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const renderer = join(root, 'out', 'renderer')
const required = ['index.html', 'header.html', 'pet.html', 'input.html', 'shot.html', 'sticker.html']
for (const name of required) {
  const path = join(renderer, name)
  if (!existsSync(path)) throw new Error(`缺少构建入口 ${name}，请先 npm run build，不能使用旧的 --skip-build 产物。`)
  const html = readFileSync(path, 'utf8')
  for (const [, resource] of html.matchAll(/(?:src|href)="(\.\/assets\/[^"?#]+)/g)) {
    if (!existsSync(resolve(renderer, resource))) throw new Error(`${name} 引用了缺失的资源：${resource}`)
  }
}
const slope = join(root,'runtime','scenes','slope-letter.html')
if (!existsSync(slope) || statSync(slope).size < 1000) throw Error('缺少内置三维漫步')
const harbor = join(root, 'runtime', 'scenes', 'sunshower-harbor.html')
if (!existsSync(harbor) || statSync(harbor).size < 1000) throw new Error('缺少内置风景 runtime/scenes/sunshower-harbor.html')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
if (!pkg.build.extraResources.some(r => r.from === 'runtime' && r.to === 'runtime' && !r.filter?.some(f => f.startsWith('!scenes')))) {
  throw new Error('打包配置未包含内置风景资源')
}
const manifest = JSON.parse(readFileSync(join(root, 'public-assets.json'), 'utf8'))
for (const file of ['purism/purismcore.js', 'purism/LICENSE']) {
  const digest = createHash('sha256').update(readFileSync(join(root, 'runtime', file))).digest('hex')
  if (manifest['runtime/' + file] !== digest || !pkg.build.extraResources.some(r => r.to === 'runtime' && r.filter?.includes(file))) {
    throw new Error('缺失或未验证的离线引擎资源 ' + file)
  }
}
console.log('桌面资源检查通过，包含 6 个窗口入口、离线引擎、坂道来信与小渔港。')

import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'

// Exercise the real IPC exporter and renderer-facing formatters without opening
// Electron, reading saved projects, or connecting to either generation engine.
const built = buildSync({
  stdin: {
    contents: [
      'export * from "./src/main/storyboard"',
      'export * from "./src/main/ipc/storyboard"',
      'export * from "./src/shared/storyboardFormat"'
    ].join('\n'), resolveDir: process.cwd(), loader: 'ts'
  },
  bundle: true, write: false, format: 'cjs', platform: 'node',
  external: ['electron', './util', './skills', './net-dns', './dsh/service', '../store']
}).outputFiles[0].text
const handlers = new Map()
let saved, options, canceled = false
let reads = 0, mtimeMs = 1
const electron = {
  ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
  BrowserWindow: { fromWebContents: () => null },
  dialog: { showSaveDialog: async opts => { options = opts; return { canceled, filePath: opts.defaultPath } } }
}
const require = createRequire(import.meta.url)
const module = { exports: {} }
runInNewContext(built, {
  module, exports: module.exports,
  require: name => {
    if (name === 'node:fs') return {
      readFileSync: () => JSON.stringify(project),
      writeFileSync: (name, content) => { saved = { name, content } }
    }
    if (name === 'node:fs/promises') return {
      readdir: async () => ['sb-mock.json', 'ignore.txt', 'sb-malformed.json'],
      stat: async () => ({ mtimeMs, size: 128 }),
      readFile: async file => {
        if (file.endsWith('sb-malformed.json')) return '{'
        reads++
        return JSON.stringify({ ...project, status: 'running' })
      }
    }
    if (name === 'electron') return electron
    if (name.endsWith('/util')) return { userDir: () => 'memory' }
    if (name === '../store') return { getSettings: () => ({ storyboard: { skillIds: [] } }) }
    if (name === 'node:path' || name === 'node:crypto') return require(name)
    return {}
  }
})
const {
  parseShots, parsePrompts, formatStoryboard, formatTimecode, shotMarkdown,
  storyboardMarkdown, storyboardHtml, exportStory, registerStoryboardIpc
} = module.exports

const beat = ['### 招式表', '|节拍|动作|', '|---|---|', '|A|开场|']
const script = [
  '````markdown',
  '## 素材清单', '|素材|说明|', '|---|---|', '|A|不要重复计算|', '',
  ...beat, '',
  '### 镜头表',
  '| **镜号** | 景别 / 机位 | 运镜 | 时长 | 表演 | 台词 | 音效 | 归入第几条 | 素材 | 素材 |',
  '|:--|---|---|--:|---|---|---|---|---|---|',
  '|**01**|近景|推|约 2.5 秒|看向窗外<br />抬头|雨\\|停了|`雨|声`|A|1|2|',
  '',
  'Shot | Action | 时间 | Sound',
  '---|---|---|---',
  'B | 天光渐暗 | 2.5–6秒 | wind',
  'C | 路灯亮起 | 00:06→00:08.25 | 门铃',
  '',
  '### 提示词', '#### 第 1 条', '**参数：** 16:9',
  '```text', '窗外的雨停了。', '```',
  '#### 第 二 段', '参数：2.25 秒', '~~~', '|镜号|不应解析|', '|---|---|', '|1|忽略|', '~~~',
  '### 附注', '```json', '{"test":true}', '```',
  '````'
].join('\r\n')
const { shots, columns } = parseShots(script)
assert.equal(shots.length, 3, 'exclude beat and code tables when a shot list is present')
assert.equal(parseShots(beat.join('\n')).shots.length, 1, 'keep standalone beat tables')
assert.ok(columns.includes('Action') && columns.includes('镜号'))
assert.equal(shots[0].no, '01')
assert.equal(shots[0].cells['素材 (2)'], '2')
const prompts = parsePrompts(script)
assert.equal(prompts.length, 2)
assert.equal(prompts[0].params, '16:9')
assert.equal(prompts[1].title, '第 二 段')
assert.equal(parsePrompts('#### 第 1 段\n~~~text\n独立提示\n~~~')[0].text, '独立提示')
const board = formatStoryboard({ shots })
const first = board.shots[0]
assert.equal(first.action, '看向窗外\n抬头')
assert.equal(first.dialogue, '雨|停了')
assert.equal(first.sound, '雨|声')
assert.equal(first.group, 'A')
assert.equal(first.extras.length, 2)
assert.equal(board.shots[1].action, '天光渐暗')
assert.equal(board.shots[1].start, 2.5)
assert.equal(board.shots[2].end, 8.25)
assert.equal(board.totalSeconds, 8.25)
assert.equal(board.durationCount, 3)
assert.equal(formatTimecode(3599.9999), '01:00:00')
assert.equal(formatTimecode(60.035), '01:00.035')
assert.equal(formatTimecode(null), '—')
const durations = values => formatStoryboard({ shots: values.map(value => ({ no: '1', cells: { 镜号: '1', 时长: value } })) })
assert.equal(durations(['100ms', '0.2s', '１分３秒']).totalSeconds, 63.3)
for (const unknown of ['约 2–5 秒', '未定', '1帧', '00:04-00:02', '']) {
  const incomplete = durations(['2s', unknown, '3s'])
  assert.equal(incomplete.durationCount, 2)
  assert.equal(incomplete.totalSeconds, null)
  assert.equal(incomplete.shots[2].start, null)
}
assert.equal(formatStoryboard({ shots: [] }).totalSeconds, null)

const project = {
  id: 'sb-mock', title: '雨 / 后', ratio: '16:9', targetModel: 'generic',
  output: script, shots, shotColumns: columns, prompts,
  characters: [{ image: 'test-reference' }], lastPrompt: 'test-private-context'
}
const before = JSON.stringify(project)
const markdown = storyboardMarkdown(project)
const html = storyboardHtml(project)
assert.match(markdown, /00:02\.5 – 00:06/)
assert.match(markdown, /素材 \(2\)/)
assert.ok(markdown.includes(shotMarkdown(first)))
assert.match(html, /@page \{ size:A4/)
assert.equal(html.match(/<article>/g)?.length, 3)
assert.doesNotMatch(html + markdown, /test-private-context|test-reference/)
const untrusted = '</style><img src="x"><script>oops()<\/script>'
const injected = {
  ...project, title: untrusted, targetModel: untrusted, ratio: untrusted,
  shots: [{ no: untrusted, cells: { 镜号: untrusted, 动作: untrusted, [untrusted]: untrusted } }]
}
assert.doesNotMatch(storyboardHtml(injected) + storyboardMarkdown(injected), /<(script|img)\b/i)
assert.match(storyboardHtml(injected), /&lt;script&gt;/)
assert.match(storyboardHtml({ ...injected, shots: [], output: untrusted }), /&lt;img/)
assert.equal(exportStory(project, 'md'), '# 雨 / 后\n\n' + script)
assert.match(exportStory(project, 'csv'), /^\ufeff镜号,/)
assert.match(exportStory(project, 'prompts'), /窗外的雨/)
assert.doesNotMatch(exportStory(project, 'json'), /test-reference/)
assert.equal(JSON.stringify(project), before)

registerStoryboardIpc()
const sample = await handlers.get('sb:sample')()
assert.equal(sample.status, 'ready')
assert.equal(sample.output, sample.revisions[0].output)
assert.notEqual(sample.id, project.id)
assert.equal(parseShots(sample.output).shots.length, sample.shots.length)
assert.equal(parsePrompts(sample.output).length, sample.prompts.length)
assert.equal(formatStoryboard(sample).totalSeconds, 20)
const list = handlers.get('sb:summaries')
const [item, extra] = await list()
assert.equal(extra, undefined)
assert.equal(item.shotCount, 3)
assert.equal(item.promptCount, 2)
assert.equal(item.status, 'ready')
assert.doesNotMatch(JSON.stringify(item), /test-reference|test-private-context|窗外的雨/)
await list()
assert.equal(reads, 1)
mtimeMs++
await list()
assert.equal(reads, 2)
const save = kind => handlers.get('sb:export')({ sender: {} }, { id: project.id, kind })
for (const [kind, ext, expected] of [['board', 'md', markdown], ['html', 'html', html]]) {
  assert.ok((await save(kind)).ok)
  assert.equal(options.filters[0].extensions[0], ext)
  assert.equal(saved.name, '雨 _ 后-分镜稿.' + ext)
  assert.equal(saved.content, expected)
}
canceled = true
saved = null
assert.ok((await save('board')).canceled)
assert.equal(saved, null)
console.log('PASS storyboard tables, prompts, timecodes, sample import, cached summaries, safe HTML, Markdown and IPC exports')

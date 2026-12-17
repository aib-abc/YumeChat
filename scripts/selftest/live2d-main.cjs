const { app, BrowserWindow, session } = require('electron')
const { join, resolve } = require('node:path')
const { registerAppProtocol, registerPrivilegedSchemes } = require('../../src/main/protocol')
const { listBundledModels, listModels } = require('../../src/main/ipc/models')
const { pickStageModel } = require('../../src/renderer/src/lib/stageConfig')
const { coreStatus } = require('../../src/main/live2d')

const models = JSON.parse(process.env.YUMECHAT_TEST_MODELS)
process.env.YUMECHAT_LIVE2D_CORE_DIR ||= resolve('runtime/core')
app.setPath('userData', __dirname)
app.commandLine.appendSwitch('use-angle', 'swiftshader')
app.commandLine.appendSwitch('enable-unsafe-swiftshader')
app.on('window-all-closed', () => {})
registerPrivilegedSchemes()

async function check(meta) {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } })
  if (process.env.YUMECHAT_TEST_DEBUG) {
    win.webContents.on('console-message', (_e, _level, message) => console.log(message.slice(0, 300)))
  }
  const coreFile = meta?.renderer === 'purism' ? '/purism/purismcore.js' :
    meta?.core === 'cubism4' ? '/core/live2dcubismcore.min.js' : '/core/live2d.min.js'
  let block = true
  session.defaultSession.webRequest.onBeforeRequest((req, callback) => {
    const url = new URL(req.url)
    const allowed = ['file:', 'blob:', 'data:', 'yuki:'].includes(url.protocol)
    const denied = url.hostname === 'runtime' && (block || !meta || url.pathname !== coreFile)
    callback({ cancel: !allowed || denied })
  })
  try {
    await win.loadFile(join(__dirname, 'test.html'))
    const execute = js => win.webContents.executeJavaScript(js)
    await execute('window.testEmpty()')
    block = false
    if (meta) console.log('PASS', await execute('window.testModel(' + JSON.stringify(meta) + ')'))
    else {
      await execute('window.testBubble()')
      console.log('PASS 空舞台未占用 WebGL、双引擎缺失可恢复、四向气泡与清理')
    }
  } finally {
    win.destroy()
  }
}

app.whenReady().then(async () => {
  registerAppProtocol()
  const catalog = process.env.YUMECHAT_TEST_BUNDLED === '1' ? listModels(resolve('runtime')) : listBundledModels(models)
  const available = coreStatus()
  await check(null)
  if (catalog.length !== models.length) throw new Error('部分目录没有找到模型定义文件')
  if (catalog.length) {
    for (const meta of catalog) {
      meta.coreAvailable = available[meta.core]
      meta.renderer = meta.core === 'cubism2' ? (available.legacy ? 'legacy' : 'cubism') : (available.purism ? 'purism' : 'cubism')
      console.log('Engine', meta.name, meta.renderer)
    }
    const disabled = catalog.map(m => ({...m,coreAvailable:false}))
    if (pickStageModel(disabled) || pickStageModel(disabled,disabled[0].id)) throw Error('Missing Core should not start a stage')
    for (const m of disabled) {
      const single = disabled.map(v => ({...v,coreAvailable:v.core === m.core}))
      if (pickStageModel(single)?.core !== m.core) throw Error('Must select only the available engine')
    }
    console.log('PASS empty and single engine selection')
    const automatic = pickStageModel(catalog)
    if (!automatic || (!automatic.coreAvailable && catalog.some(m => m.coreAvailable))) throw new Error('首次启动选模失败')
    console.log('PASS 自动选择', automatic.name)
  }
  let failures = 0
  for (const meta of catalog) {
    try {
      if (!available[meta.core]) throw new Error('对应的模型引擎不可用')
      await check(meta)
    } catch (error) {
      console.error('FAIL', meta.name, error.message)
      failures++
    }
  }
  app.exit(failures ? 1 : 0)
}).catch(error => {
  console.error('FAIL', error.message)
  app.exit(1)
})

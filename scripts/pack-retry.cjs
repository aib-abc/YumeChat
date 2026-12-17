// Only loaded by electron-builder --dir. Windows can hold a newly renamed
// executable briefly. Retry the builder's own integrity step on failed opens
// only, never after a partial write and never by skipping the integrity data.
const { createRequire } = require('node:module')
const builder = createRequire(require.resolve('electron-builder'))
const win = builder('app-builder-lib/out/electron/electronWin')
const embed = win.addWinAsarIntegrity
if (typeof embed !== 'function') throw Error('Check electron-builder Windows integration before packaging')
win.addWinAsarIntegrity = async (exe, integrity) => {
  for (let i = 0; ; i++) {
    try {
      return await embed(exe, integrity)
    } catch (err) {
      if (i >= 10 || err.syscall !== 'open' || err.path !== exe || !['EPERM', 'EBUSY', 'UNKNOWN'].includes(err.code)) throw err
      await new Promise(resolve => setTimeout(resolve, 900))
    }
  }
}

import { ipcMain } from 'electron'
import { broadcast } from '../windows'
import {
  cancelRuntimeDownload,
  ensureRuntimePart,
  onRuntimeProgress,
  runtimeStatus,
  setRuntimeMirror,
  type RuntimePartId
} from '../dsh/fetch-runtime'

/**
 * 运行时（Python+Manim / LaTeX）按需下载的 IPC。
 * 进度统一广播成 runtime:progress，教学页据此显示「正在下载 LaTeX（535MB）…」并可取消。
 */
export function registerRuntimeIpc(): void {
  ipcMain.handle('runtime:status', () => runtimeStatus())

  ipcMain.handle('runtime:ensure', async (_e, part: RuntimePartId) => {
    const id: RuntimePartId = part === 'latex' ? 'latex' : 'python'
    return await ensureRuntimePart(id)
  })

  ipcMain.on('runtime:cancel', (_e, part?: RuntimePartId) => {
    cancelRuntimeDownload(part)
  })

  ipcMain.handle('runtime:mirror', (_e, url: string) => {
    setRuntimeMirror(String(url || ''))
    return runtimeStatus()
  })

  // 下载过程中的进度只在主进程产生，这里转成广播事件给所有窗口
  onRuntimeProgress((p) => broadcast('runtime:progress', p))
}

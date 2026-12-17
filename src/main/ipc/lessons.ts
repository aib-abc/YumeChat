import { dialog, ipcMain } from 'electron'
import { copyFile, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { lessonFiles, type LessonFile } from '../../shared/lessonFiles'
import { runtimeDir } from '../util'

async function locate(id: LessonFile): Promise<string | null> {
  const root = runtimeDir()
  if (!root) return null
  const file = join(root, 'lessons', lessonFiles[id])
  const stat = await lstat(file).catch(() => null)
  return stat?.isFile() && stat.size ? file : null
}

export function registerLessonIpc(): void {
  ipcMain.handle('teach:lessons', async () => {
    const ids = Object.keys(lessonFiles) as LessonFile[]
    const paths = await Promise.all(ids.map(locate))
    return ids.filter((_, i) => paths[i])
  })
  ipcMain.handle('teach:saveCourse', async () => {
    const source = await locate('archive')
    if (!source) return 'missing'
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: '保存离线课程', defaultPath: lessonFiles.archive, filters: [{ name: 'ZIP', extensions: ['zip'] }]
    })
    if (canceled || !filePath) return 'canceled'
    await copyFile(source, filePath)
    return 'saved'
  })
}

import { dialog, ipcMain, shell, BrowserWindow } from 'electron'
import {
  dshSkillsDir,
  getSkill,
  installFromPath,
  installFromUrl,
  listSkills,
  readSkillFile,
  removeSkill,
  setSkillEnabled,
  setSkillKind,
  skillsRoot,
  syncSkillsToDsh
} from '../skills'
import type { SkillKind } from '../../shared/skills'

export function registerSkillIpc(): void {
  ipcMain.handle('skills:list', async () => ({ skills: listSkills(), root: skillsRoot(), dshDir: dshSkillsDir() }))

  /** 弹窗选择：dir = 选文件夹（可以一次选含多个 skill 的父目录）；file = 选 .zip / .md */
  ipcMain.handle('skills:installDialog', async (e, kind: 'dir' | 'file') => {
    const win = BrowserWindow.fromWebContents(e.sender) || undefined
    const opts: Electron.OpenDialogOptions =
      kind === 'dir'
        ? { title: '选择 skill 文件夹（含 SKILL.md，或包含多个 skill 的上级文件夹）', properties: ['openDirectory', 'multiSelections'] }
        : {
            title: '选择 skill 压缩包或 Markdown',
            properties: ['openFile', 'multiSelections'],
            filters: [{ name: 'Skill', extensions: ['zip', 'md', 'markdown'] }]
          }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true, installed: [], updated: [], skipped: [], message: '' }
    return installMany(r.filePaths)
  })

  ipcMain.handle('skills:installPaths', async (_e, paths: string[]) => installMany((paths || []).map(String).filter(Boolean)))
  ipcMain.handle('skills:installUrl', async (_e, url: string) => installFromUrl(String(url || '')))
  ipcMain.handle('skills:remove', async (_e, id: string) => removeSkill(String(id)))
  ipcMain.handle('skills:setEnabled', async (_e, args: { id: string; on: boolean }) => {
    setSkillEnabled(String(args?.id), !!args?.on)
    return { ok: true }
  })
  ipcMain.handle('skills:setKind', async (_e, args: { id: string; kind: SkillKind }) => {
    setSkillKind(String(args?.id), args?.kind)
    return { ok: true }
  })
  ipcMain.handle('skills:read', async (_e, args: { id: string; path?: string }) => readSkillFile(String(args?.id), args?.path || 'SKILL.md'))
  ipcMain.handle('skills:open', async (_e, id?: string) => {
    const s = id ? getSkill(id) : null
    await shell.openPath(s ? s.dir : skillsRoot())
    return { ok: true }
  })
  ipcMain.handle('skills:sync', async () => syncSkillsToDsh())
}

async function installMany(paths: string[]): Promise<{ ok: boolean; installed: string[]; updated: string[]; skipped: { name: string; reason: string }[]; message: string }> {
  const all = { ok: false, installed: [] as string[], updated: [] as string[], skipped: [] as { name: string; reason: string }[], message: '' }
  const msgs: string[] = []
  for (const p of paths) {
    const r = await installFromPath(p)
    all.installed.push(...r.installed)
    all.updated.push(...r.updated)
    all.skipped.push(...r.skipped)
    if (!r.ok) msgs.push(r.message)
  }
  all.ok = all.installed.length + all.updated.length > 0
  const parts: string[] = []
  if (all.installed.length) parts.push('已安装 ' + all.installed.join('、'))
  if (all.updated.length) parts.push('已更新 ' + all.updated.join('、'))
  if (all.skipped.length) parts.push('跳过 ' + all.skipped.map((s) => s.name + '（' + s.reason + '）').join('；'))
  all.message = parts.join('；') || msgs.join('；') || '没有找到可安装的 skill'
  return all
}

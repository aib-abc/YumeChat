import { dialog, ipcMain, BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import {
  STORY_MODELS,
  STORY_SESSIONS,
  cancelStory,
  deleteStory,
  exportStory,
  isStoryRunning,
  listStories,
  listStorySummaries,
  loadStory,
  newStory,
  restoreRevision,
  runStory,
  saveStory
} from '../storyboard'
import { getSettings, saveSettings } from '../store'
import { storySample } from '../../shared/storySample'
import type { StoryExportKind } from '../../shared/storyboardFormat'
import type { StoryboardProject } from '../../shared/types'

export function registerStoryboardIpc(): void {
  ipcMain.handle('sb:models', async () => STORY_MODELS)
  ipcMain.handle('sb:list', async () => listStories())
  ipcMain.handle('sb:summaries', async () => listStorySummaries())
  ipcMain.handle('sb:sample', async () => {
    const sample = storySample()
    return newStory(getSettings().storyboard, {
      ...sample,
      status: 'ready',
      revisions: [{ at: Date.now(), instruction: '示例分镜', output: sample.output }]
    })
  })
  ipcMain.handle('sb:get', async (_e, id: string) => loadStory(String(id)))
  ipcMain.handle('sb:new', async (_e, init?: Partial<StoryboardProject>) => {
    const s = getSettings()
    const safe: Partial<StoryboardProject> = {}
    if (init && typeof init.script === 'string') safe.script = init.script
    if (init && typeof init.title === 'string' && init.title.trim()) safe.title = init.title.trim().slice(0, 60)
    return newStory(s.storyboard, safe)
  })
  ipcMain.handle('sb:save', async (_e, p: StoryboardProject) => {
    const cur = loadStory(p?.id)
    if (!cur) return null
    // 只接受界面能编辑的字段；输出 / 解析结果 / 版本历史由主进程维护
    const editable: (keyof StoryboardProject)[] = [
      'title', 'script', 'skillIds', 'targetModel', 'genMode', 'style', 'ratio', 'clipSeconds', 'dialogueLang', 'characters', 'notes', 'engine'
    ]
    for (const k of editable) if (p[k] !== undefined) (cur as any)[k] = p[k]
    return saveStory(cur)
  })
  ipcMain.handle('sb:delete', async (_e, id: string) => {
    if (isStoryRunning(id)) await cancelStory(id)
    return { ok: deleteStory(String(id)) }
  })
  ipcMain.handle('sb:duplicate', async (_e, id: string) => {
    const p = loadStory(String(id))
    if (!p) return null
    const s = getSettings()
    const { id: _old, ...rest } = p
    return newStory(s.storyboard, {
      ...rest,
      title: p.title + ' 副本',
      output: '',
      shots: [],
      shotColumns: [],
      prompts: [],
      revisions: [],
      status: 'draft',
      error: undefined
    } as Partial<StoryboardProject>)
  })

  ipcMain.handle('sb:run', async (e, args: { id: string; instruction?: string }) => {
    const s = getSettings()
    const send = (payload: unknown): void => {
      if (!e.sender.isDestroyed()) e.sender.send('sb:progress', payload)
    }
    try {
      const p = await runStory(String(args?.id), String(args?.instruction || '').trim(), { agent: s.agent, llm: s.llm, cfg: s.storyboard }, send)
      // 记住这个项目的 DSH 会话：之后「再改改」会 resume 同一个会话，保留上下文
      const key = 'story-' + p.id
      const sid = STORY_SESSIONS.get(key)
      if (sid) {
        const cur = getSettings()
        saveSettings({ agent: { ...cur.agent, dshSessionMap: { ...(cur.agent.dshSessionMap || {}), [key]: sid } } })
      }
      return { ok: p.status === 'ready' && !p.error, project: p, error: p.error }
    } catch (err: any) {
      return { ok: false, error: String(err?.message || err), project: loadStory(String(args?.id)) }
    }
  })
  ipcMain.handle('sb:cancel', async (_e, id: string) => ({ ok: await cancelStory(String(id)) }))
  ipcMain.handle('sb:restore', async (_e, args: { id: string; index: number }) => restoreRevision(String(args?.id), Number(args?.index)))

  ipcMain.handle('sb:export', async (e, args: { id: string; kind: StoryExportKind }) => {
    const p = loadStory(String(args?.id))
    if (!p) return { ok: false, error: '项目不存在' }
    const kind = args.kind
    const ext = kind === 'csv' || kind === 'json' || kind === 'html' ? kind : 'md'
    const suffix = kind === 'prompts' ? '-提示词' : kind === 'board' || kind === 'html' ? '-分镜稿' : ''
    const name = (p.title || 'storyboard').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) + suffix + '.' + ext
    const win = BrowserWindow.fromWebContents(e.sender) || undefined
    const opts: Electron.SaveDialogOptions = { title: '导出分镜', defaultPath: name, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return { ok: false, canceled: true }
    try {
      writeFileSync(r.filePath, exportStory(p, kind), 'utf-8')
      return { ok: true, path: r.filePath }
    } catch (err: any) {
      return { ok: false, error: String(err?.message || err) }
    }
  })
}

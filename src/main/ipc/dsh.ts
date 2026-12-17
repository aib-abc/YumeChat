import { BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dshService } from '../dsh/service'
import { registerLessonIpc } from './lessons'
import { availableVersions, resolveRuntime, runtimeRoot, runtimeSizeMB } from '../dsh/resolve'
import {
  cancelInstall,
  checkForUpdates,
  installVersion,
  onUpdateState,
  refreshUpdateState,
  useInstalledVersion
} from '../dsh/updater'
import { dshWebState, onDshWebState, restartDshWeb, startDshWeb, stopDshWeb } from '../dsh/web'
import {
  deleteProject,
  detectEnv,
  installManim,
  listProjects,
  loadProject,
  newProject,
  narrate,
  planAndScript,
  projectDir,
  renderScene,
  renderWithFix,
  saveProject,
  syncSceneTimings,
  teachRoot,
  venvDirOf
} from '../dsh/teach'
import { ensureSdkProfile, installedPlugins, listProfiles, profileDir, SDK_PROFILE } from '../dsh/profile'
import { addPlugin, listPlugins, removePlugin } from '../dsh/plugins'
import { getCharacters, getSettings, saveSettings } from '../store'
import type { AgentConfig, TeachProject } from '../../shared/types'

function agentCfg(): AgentConfig {
  return getSettings().agent
}

/**
 * 解析教学旁白要用的 GPT-SoVITS 音色。
 * presetId 为空时跟随当前角色：优先角色自带的 voiceOverride，其次角色的 voicePresetId，最后第一个预设。
 */
function narrationVoice(presetId: string): { voice: any; cfg: any } {
  const s = getSettings()
  const ch = getCharacters().find((c) => c.id === s.activeCharacterId)
  if (ch?.voiceOverride && (!presetId || presetId === ch.voicePresetId)) {
    return { voice: ch.voiceOverride, cfg: s.tts }
  }
  const byId = presetId ? s.voices.find((v) => v.id === presetId) : undefined
  const byChar = ch ? s.voices.find((v) => v.id === ch.voicePresetId) : undefined
  return { voice: byId || byChar || s.voices[0] || null, cfg: s.tts }
}

function rememberSession(key: string, sessionId: string): void {
  const s = getSettings()
  saveSettings({
    agent: { ...s.agent, dshSessionMap: { ...(s.agent.dshSessionMap || {}), [key]: sessionId } }
  })
}

export function registerDshIpc(): void {
  ipcMain.handle('dsh:status', async () => {
    const cfg = agentCfg()
    return { ...dshService.status(cfg), sizeMB: await runtimeSizeMB(), root: runtimeRoot() }
  })

  ipcMain.handle('dsh:versions', async () => availableVersions())

  /*
   * 安装 / 更新的状态在主进程（updater.ts），所有窗口实时收到同一份状态。
   * 以前「正在安装」只记在某个面板的组件里，切页面就忘了，用户以为没反应再点一次，
   * 结果两个 npm 同时往一个目录装。
   */
  onUpdateState((s) => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('dsh:updateState', s)
    }
  })
  ipcMain.handle('dsh:updateState', async () => refreshUpdateState())
  ipcMain.handle('dsh:checkUpdate', async () => checkForUpdates({ auto: false }))
  ipcMain.handle('dsh:cancelInstall', async () => ({ ok: cancelInstall() }))
  ipcMain.handle('dsh:useVersion', async (_e, version: string) => {
    const r = await useInstalledVersion(String(version || ''))
    return { ...r, status: dshService.status(agentCfg()) }
  })

  // ---------------------------------------------------------- 内嵌官方界面
  onDshWebState((s) => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('dshweb:state', s)
    }
  })
  ipcMain.handle('dshweb:state', async () => dshWebState())
  ipcMain.handle('dshweb:start', async () => startDshWeb(agentCfg()))
  ipcMain.handle('dshweb:restart', async () => restartDshWeb(agentCfg()))
  ipcMain.handle('dshweb:stop', async () => {
    stopDshWeb()
    return dshWebState()
  })
  /** 在系统浏览器里打开（带一次性令牌的地址，浏览器里也能直接登录进去） */
  ipcMain.handle('dshweb:openExternal', async () => {
    const s = dshWebState()
    if (s.phase !== 'running' || !s.url) return { ok: false }
    await shell.openExternal(s.url)
    return { ok: true }
  })

  ipcMain.handle('dsh:install', async (_e: IpcMainInvokeEvent, args: { version?: string }) => {
    // 不再在这里 dispose：新版本装在独立目录，updater 切换时会在空闲时关掉旧进程
    const r = await installVersion(args?.version || 'latest')
    return { ...r, status: dshService.status(agentCfg()) }
  })

  ipcMain.handle('dsh:restart', async () => {
    await dshService.dispose()
    return { ok: true }
  })

  /** 取消正在进行的智能体任务（官方协议没有单轮取消：关闭运行时，下次自动拉起） */
  ipcMain.handle('dsh:cancel', async () => ({ ok: await dshService.cancel() }))

  ipcMain.handle('dsh:openRoot', async () => {
    const root = runtimeRoot()
    mkdirSync(root, { recursive: true })
    await shell.openPath(root)
    return { ok: true }
  })

  // ------------------------------------------------------------- profile / 插件
  ipcMain.handle('dsh:profiles', async () => ({
    profiles: listProfiles(),
    active: SDK_PROFILE,
    dir: profileDir(SDK_PROFILE),
    plugins: installedPlugins()
  }))

  ipcMain.handle('dsh:ensureProfile', async () => ensureSdkProfile())

  ipcMain.handle('dsh:plugins', async () => listPlugins())

  ipcMain.handle('dsh:addPlugin', async (e: IpcMainInvokeEvent, name: string) => {
    const send = (line: string): void => {
      if (!e.sender.isDestroyed()) e.sender.send('dsh:installLog', { line })
    }
    return addPlugin(name, SDK_PROFILE, send)
  })

  ipcMain.handle('dsh:removePlugin', async (e: IpcMainInvokeEvent, name: string) => {
    const send = (line: string): void => {
      if (!e.sender.isDestroyed()) e.sender.send('dsh:installLog', { line })
    }
    return removePlugin(name, SDK_PROFILE, send)
  })

  // ------------------------------------------------------------- 诊断
  ipcMain.handle('dsh:diagnostics', async (_e, deep: boolean) => {
    const { runDiagnostics } = await import('../dsh/diagnostics')
    try {
      return await runDiagnostics(!!deep)
    } catch (e: any) {
      return { at: Date.now(), items: [{ name: '诊断自身', status: 'FAIL', detail: String(e?.message || e) }], env: {} }
    }
  })

  ipcMain.handle('dsh:chooseRepo', async () => {
    const { dialog } = await import('electron')
    const r = await dialog.showOpenDialog({
      title: '选择 DeepSeek Harness 目录',
      properties: ['openDirectory']
    })
    if (r.canceled || !r.filePaths.length) return { ok: false }
    const dir = r.filePaths[0]
    const rt = resolveRuntime(dir)
    return { ok: rt.ok, dir, message: rt.message, version: rt.version }
  })

  ipcMain.handle('dsh:run', async (e: IpcMainInvokeEvent, args: { prompt: string; key?: string }) => {
    const key = args?.key || 'default'
    const off = dshService.onEvent((ev) => {
      if (!e.sender.isDestroyed()) e.sender.send('dsh:event', ev)
    })
    try {
      const r = await dshService.run(agentCfg(), String(args?.prompt || ''), key)
      if (r.sessionId) rememberSession(key, r.sessionId)
      return r
    } finally {
      off()
    }
  })

  // ---------------------------------------------------------------- 教学
  registerLessonIpc()
  ipcMain.handle('teach:env', async () => {
    const cfg = getSettings().manim
    const { aiConfigSource } = await import('../dsh/runtime')
    const ai = aiConfigSource()
    // 只看状态：不要在这里触发 340MB 的按需下载（真正要渲染时才下）
    return {
      ...(await detectEnv(cfg, undefined, { autoDownload: false })),
      venvDir: venvDirOf(cfg),
      aiSource: ai.source,
      aiFiles: ai.files
    }
  })

  ipcMain.handle('teach:installManim', async (e: IpcMainInvokeEvent) => {
    const cfg = getSettings().manim
    const send = (line: string): void => {
      if (!e.sender.isDestroyed()) e.sender.send('teach:log', { line })
    }
    const r = await installManim(cfg, send)
    if (r.ok) {
      const env = await detectEnv(cfg)
      const s = getSettings()
      saveSettings({ manim: { ...s.manim, enabled: true, pythonPath: env.python, latex: env.latex } })
    }
    return r
  })

  ipcMain.handle('teach:list', async () => listProjects())
  ipcMain.handle('teach:get', async (_e, id: string) => loadProject(id))
  ipcMain.handle('teach:new', async (_e, args: { question: string; brief?: string }) =>
    newProject(String(args?.question || ''), String(args?.brief || ''))
  )
  ipcMain.handle('teach:delete', async (_e, id: string) => ({ ok: deleteProject(id) }))
  ipcMain.handle('teach:save', async (_e, p: TeachProject) => saveProject(p))

  ipcMain.handle('teach:generate', async (e: IpcMainInvokeEvent, args: { id: string; brief?: string }) => {
    const st = getSettings()
    let p = loadProject(args.id)
    if (!p) return { ok: false, error: '项目不存在' }
    if (args.brief !== undefined) p.brief = String(args.brief)
    const send = (payload: unknown): void => {
      if (!e.sender.isDestroyed()) e.sender.send('teach:progress', payload)
    }
    // 运行时事件是全局广播：只转发这个项目自己的任务，以及运行时本身的状态
    const off = dshService.onEvent((ev) => {
      if (ev.key && !ev.key.endsWith(args.id)) return
      if (!ev.text) return
      send({ projectId: args.id, phase: 'scripting', message: (ev.kind === 'tool' ? '[工具] ' : '') + ev.text, kind: ev.kind })
    })
    try {
      p = await planAndScript(p, { agent: st.agent, manim: st.manim }, send)
      // 脚本就绪后立刻配音，再把**实测时长**写回 scene.py 的 self.wait()。
      // 不这么做的话，画面节奏用的是 LLM 估算的秒数，和语音必然对不上。
      if (p.status !== 'error' && st.manim.narration) {
        p = await narrate(
          p,
          { agent: st.agent, manim: st.manim, chatEngine: st.tts.engine } as any,
          send,
          (id) => narrationVoice(id)
        )
        if (p.sceneFile && st.manim.syncTiming) {
          const r = syncSceneTimings(p.sceneFile, p.segments, send, p.id)
          p.log = (p.log + '\n[sync] ' + r.message).slice(-20000)
        }
        saveProject(p)
      }
      return { ok: p.status !== 'error', project: p, error: p.error }
    } finally {
      off()
    }
  })

  ipcMain.handle('teach:render', async (e: IpcMainInvokeEvent, args: { id: string }) => {
    const st = getSettings()
    const p = loadProject(args.id)
    if (!p) return { ok: false, error: '项目不存在' }
    const send = (payload: unknown): void => {
      if (!e.sender.isDestroyed()) e.sender.send('teach:progress', payload)
    }
    // 渲染失败时把真实 stderr 交给智能体修，最多 3 轮
    const r = await renderWithFix(p, { agent: st.agent, manim: st.manim }, send)
    return {
      ok: r.ok,
      project: r.project,
      error: r.ok ? undefined : r.project.error,
      attempts: r.attempts,
      errorType: r.errorType
    }
  })

  ipcMain.handle('teach:openFolder', async (_e, id: string) => {
    const d = projectDir(id)
    await shell.openPath(d)
    return { ok: true, dir: d }
  })

  ipcMain.handle('teach:readScene', async (_e, id: string) => {
    const p = loadProject(id)
    if (!p?.sceneFile || !existsSync(p.sceneFile)) return { ok: false, code: '' }
    return { ok: true, code: readFileSync(p.sceneFile, 'utf-8') }
  })

  ipcMain.handle('teach:writeScene', async (_e, args: { id: string; code: string }) => {
    const p = loadProject(args.id)
    if (!p?.sceneFile) return { ok: false }
    writeFileSync(p.sceneFile, args.code, 'utf-8')
    return { ok: true }
  })

  ipcMain.handle('teach:rename', async (_e, args: { id: string; title: string }) => {
    const p = loadProject(args.id)
    if (!p) return { ok: false }
    const title = String(args.title || '').trim().slice(0, 60)
    if (!title) return { ok: false }
    p.title = title
    p.updatedAt = Date.now()
    saveProject(p)
    return { ok: true, project: p }
  })

  ipcMain.handle('teach:chooseDir', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    return r.canceled || !r.filePaths.length ? '' : r.filePaths[0]
  })

  ipcMain.handle('teach:batchStop', async () => {
    batchAbort = true
    // 正在跑的那一条也立刻停下，而不是等它做完
    await dshService.cancel().catch(() => false)
    return { ok: true }
  })

  /** 取消正在生成的讲解脚本 / 修复 */
  ipcMain.handle('teach:cancel', async () => ({ ok: await dshService.cancel() }))

  /**
   * 批量生成：把一组题目排队做完（建项 → 脚本 → 配音 → 渲染），
   * 完成后把成片复制到用户指定的目录。进度走独立的 teach:batch 事件。
   */
  ipcMain.handle(
    'teach:batch',
    async (
      e: IpcMainInvokeEvent,
      args: { items: string[]; brief?: string; outDir?: string }
    ): Promise<{ ok: boolean; results: { id: string; title: string; ok: boolean; video: string }[] }> => {
      const st = getSettings()
      const send = (payload: unknown): void => {
        if (!e.sender.isDestroyed()) e.sender.send('teach:batch', payload)
      }
      const items = (args.items || []).map((x) => String(x || '').trim()).filter(Boolean)
      const outDir = String(args.outDir || '').trim()
      const results: { id: string; title: string; ok: boolean; video: string }[] = []
      batchAbort = false
      const safeName = (s: string): string =>
        String(s || '')
          .replace(/[\\/:*?"<>|]/g, '_')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60) || 'lesson'
      for (let i = 0; i < items.length; i++) {
        if (batchAbort) {
          send({ index: i, total: items.length, phase: 'stopped', message: '已停止' })
          break
        }
        const q = items[i]
        const tag = { index: i, total: items.length }
        send({ ...tag, phase: 'new', message: '新建：' + q.slice(0, 40) })
        let p = newProject(q, String(args.brief || ''))
        try {
          p = await planAndScript(p, { agent: st.agent, manim: st.manim }, (ev: any) =>
            send({ ...tag, phase: ev.phase, message: ev.message })
          )
          if (p.status !== 'error' && st.manim.narration) {
            p = await narrate(
              p,
              { agent: st.agent, manim: st.manim, chatEngine: st.tts.engine } as any,
              (ev: any) => send({ ...tag, phase: ev.phase, message: ev.message }),
              (id) => narrationVoice(id)
            )
            if (p.sceneFile && st.manim.syncTiming) syncSceneTimings(p.sceneFile, p.segments, undefined, p.id)
          }
          if (p.status !== 'error') {
            const r = await renderWithFix(p, { agent: st.agent, manim: st.manim }, (ev: any) =>
              send({ ...tag, phase: ev.phase, message: ev.message })
            )
            p = r.project
          }
        } catch (err: any) {
          p.status = 'error'
          p.error = String(err?.message || err)
          saveProject(p)
        }
        let video = p.videoFile && existsSync(p.videoFile) ? p.videoFile : ''
        if (video && outDir) {
          try {
            mkdirSync(outDir, { recursive: true })
            const dst = join(outDir, safeName(p.title || 'lesson') + '.mp4')
            cpSync(video, dst)
            video = dst
          } catch (err: any) {
            send({ ...tag, phase: 'warn', message: '导出失败：' + String(err?.message || err).slice(0, 80) })
          }
        }
        results.push({ id: p.id, title: p.title, ok: p.status === 'ready', video })
        send({
          ...tag,
          phase: 'done',
          message: (p.status === 'ready' ? '完成：' : '失败：') + p.title + (video ? '  ->  ' + video : ''),
          ok: p.status === 'ready',
          video
        })
      }
      send({ index: items.length, total: items.length, phase: 'finish', message: '批量结束，成功 ' + results.filter((r) => r.ok).length + '/' + results.length })
      return { ok: true, results }
    }
  )

  ipcMain.handle('teach:root', async () => teachRoot())
}

/** 批量生成的中断标志 */
let batchAbort = false

export async function stopDsh(): Promise<void> {
  stopDshWeb()
  await dshService.dispose().catch(() => undefined)
}

import { app, BrowserWindow, globalShortcut } from 'electron'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { applyCustomDataDir, migrateFromLegacy } from './datadir'
import { registerAppProtocol, registerPrivilegedSchemes } from './protocol'
import {
  createMainWindow,
  openMainTab,
  createPetWindow,
  destroyPetWindow,
  getMainWindow,
  getPetWindow,
  togglePetVisible,
  broadcast
} from './windows'
import { CHROME_TABS, type ChromeTab } from '../shared/chrome'
import { createTray, destroyTray, refreshTray } from './tray'
import { registerLLMIpc } from './ipc/llm'
import { registerGroupIpc } from './ipc/group'
import { registerRuntimeIpc } from './ipc/runtime'
import { registerTTSIpc, stopTTS } from './ipc/tts'
import { registerEdgeTtsIpc } from './ipc/edge-ipc'
import { registerModelIpc } from './ipc/models'
import { registerSystemIpc, stopSystem } from './ipc/system'
import { registerAgentIpc } from './ipc/agent'
import { registerDshIpc, stopDsh } from './ipc/dsh'
import { registerSkillIpc } from './ipc/skills'
import { seedBundledSkills } from './skills'
import { registerStoryboardIpc } from './ipc/storyboard'
import { seedDemoLesson } from './dsh/demo-seed'
import { cleanupLatex, purgePendingDeletes } from './dsh/teach'
import { runDshSelfTest } from './dsh/selftest'
import { registerFloatingIpc, stopFloating, syncInputWindow } from './ipc/floating'
import { registerShotIpc, stopShot, prewarmShotOverlay } from './ipc/shot'
import { registerClipboardIpc, stopClipboard, flushClipboard } from './ipc/clipboard'
import { flushStore, getSettings, saveSettings } from './store'
import { shutdownUpdater, startDshMaintenance } from './dsh/updater'
import { registerSceneIPC, stopScenes } from './ipc/scenes'

const desktopSelftest = process.argv.includes('--selftest-desktop')
if (desktopSelftest) {
  const dir = mkdtempSync(join(app.getPath('temp'), 'YumeChat-desktop-check-'))
  app.setPath('userData', dir)
  app.setPath('sessionData', dir)
  if (process.argv.includes('--offline-models')) {
    process.env.YUMECHAT_OPEN_ENGINES_ONLY = '1'
    delete process.env.YUMECHAT_LIVE2D_CORE_DIR
    delete process.env.YUKI_LIVE2D_CORE_DIR
    app.commandLine.appendSwitch('disable-background-networking')
  }
} else applyCustomDataDir()
registerPrivilegedSchemes()
app.commandLine.appendSwitch('enable-features', 'CanvasOopRasterization')
app.commandLine.appendSwitch('force_high_performance_gpu')
// 主窗口最小化/被遮挡时也要继续跑 rAF —— 桌面挂件的面捕靠主窗口推帧，
// 一旦 Chromium 把隐藏窗口的渲染降频，挂件那边就会「模型卡死」
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
// Windows 通知与任务栏分组需要固定的 AUMID
if (process.platform === 'win32') app.setAppUserModelId('moe.yume.chat')

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  const openFromArgs = (args: readonly string[]): void => {
    const arg = args.find(value => value.startsWith('--yume-open='))?.slice('--yume-open='.length)
    const tab = arg === 'live2d' ? 'models' : arg
    if (tab && CHROME_TABS.includes(tab as ChromeTab)) openMainTab(tab as ChromeTab)
    else createMainWindow()
  }
  app.on('second-instance', (_event, argv) => openFromArgs(argv))

  app.whenReady().then(() => {
    if (desktopSelftest) {
      registerAppProtocol(); registerSystemIpc(); registerModelIpc(); registerSceneIPC()
      if (process.argv.includes('--gallery')) { registerStoryboardIpc(); registerDshIpc(); registerSkillIpc() }
      void import('./desktop-selftest').then(m => m.runDesktopSelftest()).then(code => app.exit(code)).catch(e => { console.error(e); app.exit(1) })
      return
    }
    // 运行能力探测（WebSocket / node 版本 / 打包路径）
    if (process.argv.includes('--probe')) {
      void import('./dsh/capability').then(async (m) => {
        await m.runCapabilityProbe()
        app.exit(0)
      })
      return
    }

    // 生成内置演示（不走智能体）：--build-demo <id>
    if (process.argv.includes('--build-demo')) {
      const bi = process.argv.indexOf('--build-demo')
      const demoId = process.argv[bi + 1] || ''
      void import('./dsh/teach').then(async (m) => {
        let text = ''
        try {
          text = await m.buildDemoLesson(demoId, getSettings().manim)
        } catch (e: any) {
          text = '生成演示抛错: ' + String(e?.stack || e)
        }
        writeFileSync(join(app.getPath('userData'), 'build-demo.txt'), text, 'utf-8')
        app.exit(0)
      })
      return
    }

    // 教学全链路自检
    if (process.argv.includes('--selftest-teach')) {
      const idx = process.argv.indexOf('--question')
      // argv 里传中文容易被 shell 转坏，兜底读环境变量
      const q = idx >= 0 ? process.argv[idx + 1] : process.env.YUKI_TEACH_QUESTION || undefined
      void import('./dsh/teach-selftest').then(async (m) => {
        try {
          await m.runTeachSelfTest(q)
        } catch (e: any) {
          writeFileSync(
            join(app.getPath('userData'), 'teach-selftest.txt'),
            '自检抛错: ' + String(e?.stack || e),
            'utf-8'
          )
        }
        app.exit(0)
      })
      return
    }

    // 自定义协议 Range 自检：验证教学视频能拖动进度条
    if (process.argv.includes('--selftest-protocol')) {
      void (async () => {
        let text = ''
        try {
          const { seedDemoLesson } = await import('./dsh/demo-seed')
          seedDemoLesson()
          const m = await import('./protocol')
          text = await m.runProtocolSelfTest()
        } catch (e: any) {
          text = '自检抛错: ' + String(e?.stack || e)
        }
        writeFileSync(join(app.getPath('userData'), 'protocol-selftest.txt'), text, 'utf-8')
        app.exit(0)
      })()
      return
    }

    // DSH 运行时启动自检：只验证能否拉起并 initialize，不做模型请求
    if (process.argv.includes('--selftest-dsh-start')) {
      void import('./dsh/selftest').then(async (m) => {
        try {
          await m.runDshStartSelfTest()
        } catch (e: any) {
          writeFileSync(
            join(app.getPath('userData'), 'dsh-start-selftest.txt'),
            '自检抛错: ' + String(e?.stack || e),
            'utf-8'
          )
        }
        await stopDsh()
        app.exit(0)
      })
      return
    }

    // 教学渲染链路自检：不依赖智能体，跑通 配音 → 时长回写 → 渲染 → 合流
    if (process.argv.includes('--selftest-teach-render')) {
      void import('./dsh/teach-selftest').then(async (m) => {
        try {
          await m.runTeachRenderSelfTest()
        } catch (e: any) {
          writeFileSync(
            join(app.getPath('userData'), 'teach-render-selftest.txt'),
            '自检抛错: ' + String(e?.stack || e),
            'utf-8'
          )
        }
        cleanupLatex()
        app.exit(0)
      })
      return
    }

    // 网页动画模式自检
    if (process.argv.includes('--selftest-html')) {
      void import('./dsh/teach').then(async (m) => {
        let text = ''
        try {
          text = await m.runHtmlSelfTest(getSettings().manim, process.env.YUKI_HTML_THEME || 'default')
        } catch (e: any) {
          text = '自检抛错: ' + String(e?.stack || e)
        }
        writeFileSync(join(app.getPath('userData'), 'html-selftest.txt'), text, 'utf-8')
        app.exit(0)
      })
      return
    }

    // 删除功能自检
    if (process.argv.includes('--selftest-delete')) {
      void import('./dsh/teach').then(async (m) => {
        let text = ''
        try {
          text = await m.runDeleteSelfTest()
        } catch (e: any) {
          text = '自检抛错: ' + String(e?.stack || e)
        }
        writeFileSync(join(app.getPath('userData'), 'delete-selftest.txt'), text, 'utf-8')
        app.exit(0)
      })
      return
    }

    // 结构化脚本自检：不依赖智能体，验证 spec → Manim 代码 → 渲染
    if (process.argv.includes('--selftest-spec')) {
      void import('./dsh/teach').then(async (m) => {
        let text = ''
        try {
          text = await m.runSpecSelfTest(getSettings().manim)
        } catch (e: any) {
          text = '自检抛错: ' + String(e?.stack || e)
        }
        writeFileSync(join(app.getPath('userData'), 'spec-selftest.txt'), text, 'utf-8')
        app.exit(0)
      })
      return
    }

    // Manim 开箱即用自检：只验证内置环境能否渲染，不依赖智能体与网络
    if (process.argv.includes('--selftest-manim')) {
      void import('./dsh/teach').then(async (m) => {
        let text = ''
        try {
          text = await m.runManimSelfTest(getSettings().manim)
        } catch (e: any) {
          text = '自检抛错: ' + String(e?.stack || e)
        }
        writeFileSync(join(app.getPath('userData'), 'manim-selftest.txt'), text, 'utf-8')
        cleanupLatex()
        app.exit(0)
      })
      return
    }

    // 系统 node 与 electron-as-node 的对比诊断
    if (process.argv.includes('--selftest-compare')) {
      void import('./dsh/compare').then(async (m) => {
        let text = ''
        try {
          text = await m.runCompare()
        } catch (e: any) {
          text = '对比诊断抛错: ' + String(e?.stack || e)
        }
        writeFileSync(join(app.getPath('userData'), 'compare-selftest.txt'), text, 'utf-8')
        app.exit(0)
      })
      return
    }

    // SDK 客户端诊断
    if (process.argv.includes('--selftest-client')) {
      void import('./dsh/clienttest').then(async (m) => {
        let text = ''
        try {
          text = await m.runClientDiagnose()
        } catch (e: any) {
          text = '诊断自身抛错: ' + String(e?.stack || e)
        }
        writeFileSync(join(app.getPath('userData'), 'client-selftest.txt'), text, 'utf-8')
        app.exit(0)
      })
      return
    }

    // 子进程能力诊断
    if (process.argv.includes('--selftest-spawn')) {
      void import('./dsh/spawntest').then(async (m) => {
        const text = await m.runSpawnSelfTest()
        const p = join(app.getPath('userData'), 'spawn-selftest.txt')
        writeFileSync(p, text, 'utf-8')
        app.exit(0)
      })
      return
    }

    // 命令行自检：不打开窗口，跑完 DSH 全链路后退出
    if (process.argv.includes('--selftest-dsh')) {
      registerDshIpc()
      void runDshSelfTest()
        .catch((e) => process.stdout.write('[selftest] ERROR ' + String(e) + '\n'))
        .finally(async () => {
          await stopDsh()
          app.exit(0)
        })
      return
    }

    // 首次以便携模式启动时，把旧版本留在系统盘的数据搬过来
    try {
      const m = migrateFromLegacy()
      if (m.moved) console.info('[datadir] ' + m.message)
    } catch (e) {
      console.error('[datadir] 迁移失败', e)
    }

    // 首次启动放入内置示例讲解，让教学页开箱即用
    try {
      const seeded = seedDemoLesson()
      if (seeded.ok) console.info('[teach] ' + seeded.message)
      // 清掉上次因文件占用没删成功的讲解
      try {
        purgePendingDeletes()
      } catch (e) {
        console.error('[teach] 清理待删讲解失败', e)
      }
    } catch (e) {
      console.error('[teach] 放入示例失败', e)
    }

    // 随软件附带的预置 skill（漫剧文戏 / 打戏、白板速讲示例）：首次启动装进 skill 库
    try {
      const seededSkills = seedBundledSkills()
      if (seededSkills.length) console.info('[skills] 预置 skill 已安装：' + seededSkills.join(', '))
    } catch (e) {
      console.error('[skills] 预置 skill 安装失败', e)
    }

    registerAppProtocol()
    registerSkillIpc()
    registerStoryboardIpc()
    registerLLMIpc()
    registerGroupIpc()
    registerRuntimeIpc()
    registerTTSIpc()
    registerEdgeTtsIpc()
    registerModelIpc()
    registerSystemIpc()
    registerSceneIPC()
    registerAgentIpc()
    registerDshIpc()
    registerClipboardIpc()
    registerShotIpc()
    registerFloatingIpc()

    // 运行时按需下载自检：取消 / 断点续传（不需要窗口，需要本地镜像或已配镜像）
    if (process.argv.includes('--selftest-runtime')) {
      void import('./dsh/runtime-selftest').then(async (m) => {
        let text = ''
        try {
          text = await m.runRuntimeSelfTest()
        } catch (e: any) {
          text = '自检抛错: ' + String(e?.stack || e)
        }
        m.writeRuntimeSelfTest(text)
        app.exit(0)
      })
      return
    }

    // 播放器自检：公式转换是否干净 + 步骤框重叠防护是否还在（不需要窗口）
    if (process.argv.includes('--selftest-player')) {
      void import('./dsh/player-selftest').then(async (m) => {
        let text = ''
        try {
          text = m.runPlayerSelfTest()
          // 版面自检要真的把播放器跑起来逐帧量文字框，需要一个隐藏窗口
          text += '\n\n' + (await m.runLayoutSelfTest())
        } catch (e: any) {
          text = '自检抛错: ' + String(e?.stack || e)
        }
        m.writePlayerSelfTest(text)
        app.exit(0)
      })
      return
    }

    // 群聊自检：解析容错 / 轮询降级 / 成员 CRUD（不需要窗口）
    if (process.argv.includes('--selftest-group')) {
      void import('./dsh/group-selftest').then(async (m) => {
        let text = ''
        try {
          text = await m.runGroupSelfTest()
        } catch (e: any) {
          text = '自检抛错: ' + String(e?.stack || e)
        }
        m.writeGroupSelfTest(text)
        app.exit(0)
      })
      return
    }

    // 界面自检：逐主题量帧 + 截图（在真实窗口里跑，测完自动还原主题）
    if (process.argv.includes('--selftest-ui')) {
      void import('./dsh/ui-selftest').then(async (m) => {
        let text = ''
        try {
          text = await m.runUiSelfTest()
        } catch (e: any) {
          text = '自检抛错: ' + String(e?.stack || e)
        }
        writeFileSync(join(app.getPath('userData'), 'ui-selftest.txt'), text, 'utf-8')
        app.exit(0)
      })
      return
    }

    openFromArgs(process.argv)
    createTray()
    // 提前把截图覆盖层加载好，第一次点截图也不会卡一下
    setTimeout(() => prewarmShotOverlay(), 1500)
    // Harness 后台维护：清理上次没装完的残留 → 首次启动解压内置版 → 定时检查更新
    startDshMaintenance(() => getSettings().agent)

    // 彻底关闭挂件：无论挂件是否穿透、是否可见，这条路永远可用
    const killPet = (): void => {
      const s = getSettings()
      const next = saveSettings({ live2d: { ...s.live2d, petEnabled: false, petClickThrough: false } })
      destroyPetWindow()
      broadcast('store:settingsChanged', next)
      refreshTray()
    }

    // 快捷键被别的软件占用时 register 只返回 false、不抛异常，必须检查返回值
    const bind = (accel: string, fn: () => void): void => {
      try {
        if (!globalShortcut.register(accel, fn)) console.warn('[shortcut] 注册失败（可能已被占用）:', accel)
      } catch (e) {
        console.warn('[shortcut] 注册异常:', accel, e)
      }
    }
    bind('Alt+Shift+L', () => {
      if (!getPetWindow()) {
        // 与托盘路径保持一致：落盘 petEnabled，否则重启后挂件又不见了
        const s = getSettings()
        broadcast('store:settingsChanged', saveSettings({ live2d: { ...s.live2d, petEnabled: true } }))
        createPetWindow()
      } else {
        togglePetVisible()
      }
      refreshTray()
    })
    bind('Alt+Shift+Q', killPet)
    bind('Alt+Shift+Y', () => {
      const w = getMainWindow()
      if (!w) {
        createMainWindow()
        return
      }
      if (w.isVisible() && !w.isMinimized()) w.hide()
      else {
        w.show()
        w.focus()
      }
    })

    let petBootTimer: NodeJS.Timeout | null = null
    try {
      if (getSettings().live2d.petEnabled) {
        petBootTimer = setTimeout(() => {
          petBootTimer = null
          createPetWindow()
          refreshTray()
        }, 900)
      }
    } catch {
      /* ignore */
    }
    app.on('before-quit', () => {
      if (petBootTimer) clearTimeout(petBootTimer)
      petBootTimer = null
    })

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
    })
  })

  // 主窗口关掉后如果挂件还开着，程序继续驻留托盘
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !getPetWindow()) app.quit()
  })

  app.on('before-quit', () => {
    // npm 是独立进程树：不结束它会在后台继续装，下次启动和新的安装打架
    shutdownUpdater()
    cleanupLatex()
    stopSystem()
    stopTTS()
    void stopDsh()
    stopShot()
    stopFloating()
    stopClipboard()
    stopScenes()
    flushClipboard()
    destroyPetWindow()
    destroyTray()
    flushStore()
  })

  app.on('will-quit', () => globalShortcut.unregisterAll())
}

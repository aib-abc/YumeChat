import React, { useCallback, useEffect, useRef, useState } from 'react'
import Icon from './components/Icon'
import { Live2DStage } from './live2d/stage'
import { FaceTracker } from './live2d/faceTracker'
import { audioBus } from './lib/audioBus'
import { pickStageModel, resolveStage } from './lib/stageConfig'
import Live2DBubble from './components/Live2DBubble'
import { live2dBus } from './store/bus'
import type { AppSettings, CharacterCard, Live2DModelMeta, TapBehavior } from '../../shared/types'
import { DEFAULT_SETTINGS, DEFAULT_CHARACTER } from '../../shared/defaults'

type Region = '' | 'model' | 'toolbar' | 'escape' | 'fallback' | 'corner'

const CORNER_W = 220
const CORNER_H = 64
/** 工具条实际宽度：7 个 30px 按钮 + 分隔条 + 间隙 + 内边距 + 边框 = 260 */
const TOOLBAR_W = 262
const TOOLBAR_H = 36

export default function PetApp(): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stageRef = useRef<Live2DStage | null>(null)
  const trackerRef = useRef<FaceTracker | null>(null)
  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS)
  const modelsRef = useRef<Live2DModelMeta[]>([])
  const charRef = useRef<CharacterCard>(DEFAULT_CHARACTER)
  const ignoreRef = useRef(true)
  const lastFaceRef = useRef(0)
  /** 主窗口当前是否希望自己持有摄像头（隐藏/最小化时会交给我） */
  const mainWantsFace = useRef(true)
  /** 由「主窗口让出摄像头」的消息直接触发一次接管 */
  const faceTakeoverRef = useRef<((force: boolean) => void) | null>(null)
  const hideTimer = useRef(0)
  const barRef = useRef<HTMLDivElement>(null)
  const escRef = useRef<HTMLDivElement>(null)
  const fbRef = useRef<HTMLDivElement>(null)

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)
  const [character, setCharacter] = useState<CharacterCard>(DEFAULT_CHARACTER)
  const [anchor, setAnchor] = useState({ left: 20, top: 20 })
  const [showBar, setShowBar] = useState(false)
  const [showEscape, setShowEscape] = useState(false)
  const [hasModel, setHasModel] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [winMode, setWinMode] = useState<'overlay' | 'window'>('overlay')

  const l2d = settings.live2d

  const quitPet = useCallback(async (): Promise<void> => {
    try {
      await window.yuki.pet.close()
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') void quitPet()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [quitPet])

  useEffect(() => {
    void window.yuki.pet.mode().then(setWinMode)
  }, [])

  // ------------------------------------------------------------ 工具条锚点
  const updateAnchor = useCallback((): void => {
    const r = stageRef.current?.modelRect()
    if (!r) {
      setAnchor({ left: Math.round(window.innerWidth / 2 - TOOLBAR_W / 2), top: 20 })
      return
    }
    const left = Math.round(Math.min(Math.max(8, r.x + r.w / 2 - TOOLBAR_W / 2), window.innerWidth - TOOLBAR_W - 8))
    const top = Math.round(Math.min(Math.max(8, r.y - TOOLBAR_H - 10), window.innerHeight - TOOLBAR_H - 8))
    setAnchor((a) => (Math.abs(a.left - left) < 2 && Math.abs(a.top - top) < 2 ? a : { left, top }))
  }, [])

  // ------------------------------------------------------------ 舞台
  /** 独立小窗模式：模型长边在 userScale=1 时的像素数 */
  const WINDOW_REF_PX = 560
  const HUG_PAD = 26
  /** 顶部还要放悬浮工具条（36px + 间距），否则会被窗口边缘裁掉 */
  const HUG_PAD_TOP = HUG_PAD + 46
  const hugTimer = useRef(0)
  const hugBusy = useRef(false)
  const measureRef = useRef<() => void>(() => {})
  /** 二分法区间：lo=确定装不下，hi=确定装得下 */
  const bisectRef = useRef({ w: { lo: 0, hi: 0 }, h: { lo: 0, hi: 0 } })
  /** 本轮贴合已经调了几次（防止收敛不了时窗口无限漂移） */
  const hugTries = useRef(0)

  /**
   * 把窗口贴到模型外面。
   *
   * 不能用「getBounds ± 内边距」来算：Cubism 模型的 getBounds 只是纹理画布的框，
   * 人物在框里什么位置、有没有画到框外，各家模型都不一样（Rem 就画到框右下角外面）。
   * 这里改成**以画面为准**：把当前画布整块渲染出来扫 alpha，得到「真的画出来了」的
   * 像素范围；如果范围贴到了画布边缘，说明模型被裁了，就把窗口再撑大一截，
   * 反复几次直到不再贴边 —— 这样任何模型都能自动收拢到刚好装下。
   */
  const measureHug = useCallback((): void => {
    if (hugBusy.current) return
    const stage = stageRef.current
    const s = settingsRef.current.live2d
    if (!stage || s.petWindowMode !== 'window') return
    const box = stage.visibleBox()
    if (!box || !(box.w > 4 && box.h > 4)) return
    const W = window.innerWidth
    const H = window.innerHeight
    const pad = HUG_PAD
    const padTop = s.petShowToolbar ? HUG_PAD_TOP : HUG_PAD
    const clipX = box.x <= 1 || box.x + box.w >= W - 1
    const clipY = box.y <= 1 || box.y + box.h >= H - 1
    // 测量有 1~2px 的抖动（待机呼吸、抗锯齿边缘），再留一点余量，
    // 否则刚好贴边时看起来就像被切了一小条
    const SLACK = 28
    const wantW = Math.ceil(box.w + 2 * pad + SLACK)
    const wantH = Math.ceil(box.h + padTop + pad + SLACK)
    const availW = Math.max(200, (window.screen?.availWidth || W) - 12)
    const availH = Math.max(200, (window.screen?.availHeight || H) - 12)
    // 二分法：lo 是「确定装不下」的尺寸，hi 是「确定装得下」的尺寸，
    // 每轮取中点；区间收敛到 6px 以内就停。单纯「每次 ×1.25」会来回震荡。
    const bisect = (cur: number, want: number, clipped: boolean, st: { lo: number; hi: number }, max: number): number => {
      if (clipped) {
        st.lo = Math.max(st.lo, cur)
        if (st.hi > 0 && st.hi - st.lo > 6) return Math.round((st.lo + st.hi) / 2)
        return Math.min(max, Math.max(cur + 40, Math.round(cur * 1.25)))
      }
      st.hi = st.hi > 0 ? Math.min(st.hi, cur) : cur
      if (Math.abs(want - cur) <= 3) return cur
      if (want < cur && st.lo > 0 && st.hi - st.lo > 6) return Math.round((st.lo + st.hi) / 2)
      return Math.min(max, want)
    }
    const targetW = bisect(W, wantW, clipX, bisectRef.current.w, availW)
    const targetH = bisect(H, wantH, clipY, bisectRef.current.h, availH)
    if (targetW === W && targetH === H) {
      // 已经顶到工作区上限、模型还是被裁 → 把模型再压小一档重新量
      const atLimit = W >= availW - 4 || H >= availH - 4
      if (atLimit && (clipX || clipY) && clampRef.current > 0.16) {
        clampRef.current = Math.max(0.15, clampRef.current * 0.85)
        stage.applyConfig({ clampScale: baseClampFor(settingsRef.current, true) * clampRef.current })
        bisectRef.current = { w: { lo: 0, hi: 0 }, h: { lo: 0, hi: 0 } }
        window.setTimeout(() => measureRef.current(), 320)
      }
      return
    }
    const innerW = Math.max(80, targetW - 2 * pad)
    const innerH = Math.max(80, targetH - padTop - pad)
    // 锚点必须用**画布中心**，不能用实测画面的中心。
    // 小窗模式下模型始终按 offset 0.5/0.5 居中，而「被裁掉的那一边」会让实测中心
    // 偏到另一边去；于是「测量 → 移窗 → 裁切范围变化 → 再测量」形成正反馈，
    // 窗口就一直朝屏幕右下角爬。用画布中心是恒定的，只会原地撑大/缩小。
    const cx = W / 2
    const cy = H / 2
    if (hugTries.current > 30) return
    hugTries.current++
    hugBusy.current = true
    try {
      window.yuki.pet.hug({
        x: cx - innerW / 2,
        y: cy - innerH / 2,
        w: innerW,
        h: innerH,
        pad,
        padTop
      })
    } catch {
      /* ignore */
    }
    // 窗口尺寸变化会再触发一轮测量；这里只是防重入
    window.setTimeout(() => {
      hugBusy.current = false
    }, 120)
    window.setTimeout(() => measureRef.current(), 320)
  }, [])
  measureRef.current = measureHug

  /** 节流：尺寸还在变的时候别每个事件都测一遍（整块画布 getImageData 不便宜） */
  const scheduleHug = useCallback((): void => {
    if (hugTimer.current) return
    hugTimer.current = window.setTimeout(() => {
      hugTimer.current = 0
      measureHug()
    }, 260)
  }, [measureHug])

  /**
   * 自适应缩放系数：窗口已经顶到屏幕工作区、模型还在被裁，就再压小一点。
   * 配合 measureHug 的循环，任何比例的模型最终都能完整放进屏幕。
   */
  const clampRef = useRef(1)

  /** 按「模型框 × userScale」先估一个缩放上限，避免一上来就大得离谱 */
  const baseClampFor = useCallback((s: AppSettings, windowMode: boolean): number => {
    const unit = stageRef.current?.scaleUnit()
    if (!unit || unit.w < 1 || unit.h < 1) return 1
    const pad = HUG_PAD
    const padTop = s.live2d.petShowToolbar ? HUG_PAD_TOP : HUG_PAD
    const availW = Math.max(200, (window.screen?.availWidth || window.innerWidth || 1280) - 24)
    const availH = Math.max(200, (window.screen?.availHeight || window.innerHeight || 720) - 24)
    const userScale = windowMode ? (s.live2d.petWinScale ?? 1) : resolveStage(charRef.current, s.live2d).scale
    const roomW = windowMode ? availW - 2 * pad : availW
    const roomH = windowMode ? availH - padTop - pad : availH
    const k = Math.min(roomW / (unit.w * userScale), roomH / (unit.h * userScale))
    return Math.max(0.15, Math.min(1, k))
  }, [])

  const applyStage = useCallback(
    (s: AppSettings, models: Live2DModelMeta[], ch?: CharacterCard): void => {
      const stage = stageRef.current
      if (!stage) return
      const cfg = resolveStage(ch, s.live2d)
      const windowMode = s.live2d.petWindowMode === 'window'
      stage.applyConfig({
        // 小窗模式：模型尺寸由 petWinScale 决定（固定参考尺寸），窗口反过来贴着模型；
        // 覆盖层模式：仍然按屏幕自适应，位置用保存的 petX/petY
        userScale: windowMode ? s.live2d.petWinScale ?? 1 : cfg.scale,
        offsetX: windowMode ? 0.5 : cfg.offsetX,
        offsetY: windowMode ? 0.5 : cfg.offsetY,
        fitMode: windowMode ? 'fixed' : 'contain',
        fixedRefPx: WINDOW_REF_PX,
        // 屏幕放不下就把模型压进去，保证挂件里能看到全身
        clampScale: baseClampFor(s, windowMode) * clampRef.current,
        mouthParam: cfg.mouthParam,
        trackMode: s.live2d.trackMode,
        trackStrength: s.live2d.trackStrength,
        autoBlink: s.live2d.autoBlink,
        breathing: s.live2d.breathing,
        idleMotionGroup: cfg.idleMotionGroup,
        // 必须下发：否则挂件进程里始终是默认 true，静音时会把嘴钉死在闭合状态
        lipSyncEnabled: s.live2d.lipSyncEnabled,
        interactive: !s.live2d.petClickThrough,
        locked: s.live2d.petLocked,
        externalTransform: windowMode,
        opacity: s.live2d.petOpacity
      })
      const meta = pickStageModel(models, cfg.modelId)
      if (meta && stage.currentModelId !== meta.id) {
        setLoadError('')
        void stage.load(meta).then((ok) => {
          if (stageRef.current !== stage || (stage.currentModelId && stage.currentModelId !== meta.id)) return
          setHasModel(ok)
          // 模型加载完才知道它的原始尺寸，这时再算一次缩放上限并重新贴合。
          if (ok) {
            clampRef.current = 1
            bisectRef.current = { w: { lo: 0, hi: 0 }, h: { lo: 0, hi: 0 } }
            hugTries.current = 0
            stage.applyConfig({ clampScale: baseClampFor(settingsRef.current, windowMode) })
            scheduleHug()
          }
          updateAnchor()
        })
      } else if (!meta) {
        stage.unload()
        setHasModel(false)
        setLoadError('')
      }
      setTimeout(updateAnchor, 60)
      if (windowMode) scheduleHug()
    },
    [updateAnchor, baseClampFor, scheduleHug]
  )

  useEffect(() => {
    const stage = new Live2DStage()
    stageRef.current = stage
    let alive = true
    void (async () => {
      if (!canvasRef.current || !hostRef.current) return
      await stage.init(canvasRef.current, hostRef.current, {
        onError: text => { if (alive) setLoadError(text) },
        onTransform: (t) => {
          const s = settingsRef.current
          if (s.live2d.petWindowMode === 'window') return
          void window.yuki.store.saveSettings({
            live2d: { ...s.live2d, petScale: t.scale, petX: t.x, petY: t.y }
          })
          updateAnchor()
        },
        onHit: (areas) => handleHit(areas),
        // 动作自带音效走音频总线，这样桌面挂件里的音效同样会驱动口型
        onSound: (url) => void audioBus.playSfx(url, 1),
        // 模型在画布里的位置/尺寸变了 → 重新量一次，让窗口贴着它
        onLayout: () => scheduleHug(),
        onDragBegin: () => window.yuki.pet.dragStart(),
        onDragEnd: () => {
          window.yuki.pet.dragEnd()
          setTimeout(updateAnchor, 40)
          scheduleHug()
        },
        onZoomRequest: (factor) => {
          // 小窗模式：滚轮缩放的是**模型本身**，窗口随后自动贴合
          const s = settingsRef.current
          const next = Math.min(4, Math.max(0.1, (s.live2d.petWinScale ?? 1) * factor))
          void window.yuki.store.saveSettings({ live2d: { ...s.live2d, petWinScale: next } })
        }
      })
      if (!alive) return
      const [s, models, chars] = await Promise.all([
        window.yuki.store.getSettings(),
        window.yuki.models.list(),
        window.yuki.store.getCharacters()
      ])
      if (!alive) return
      settingsRef.current = s
      modelsRef.current = models
      setSettings(s)
      const ch = chars.find((c) => c.id === s.activeCharacterId) || chars[0]
      if (ch) {
        charRef.current = ch
        setCharacter(ch)
      }
      applyStage(s, models, ch)
    })()
    return () => {
      alive = false
      trackerRef.current?.stop()
      stage.destroy()
      stageRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const onResize = (): void => {
      setTimeout(updateAnchor, 30)
      // 尺寸变了就重新给一次收敛机会（用户手动拖动窗口后也要能重新贴合）
      hugTries.current = 0
      scheduleHug()
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [updateAnchor, scheduleHug])

  // ------------------------------------------------------------ 状态同步
  useEffect(() => {
    const offSettings = window.yuki.store.onSettingsChanged((s) => {
      const prevMode = settingsRef.current.live2d.petWindowMode
      settingsRef.current = s
      setSettings(s)
      if (prevMode !== s.live2d.petWindowMode) {
        void window.yuki.pet.recreate()
        return
      }
      applyStage(s, modelsRef.current, charRef.current)
    })
    const offState = window.yuki.sys.onState((p: any) => {
      if (!p || p.from !== 'main') return
      if (p.models) modelsRef.current = p.models
      if (p.character) {
        charRef.current = p.character
        setCharacter(p.character)
      }
      if (p.live2d) {
        const s = { ...settingsRef.current, live2d: p.live2d }
        settingsRef.current = s
        setSettings(s)
      }
      applyStage(settingsRef.current, modelsRef.current, p.character || charRef.current)
    })
    const offMsg = window.yuki.pet.onFromMain((p: any) => {
      if (p?.kind === 'motion' && p.group) stageRef.current?.playMotion(p.group)
      if (p?.kind === 'say' && typeof p.text === 'string') {
        live2dBus.emit({ type: 'say', text: p.text, name: p.name })
      }
      // 主窗口告诉我「摄像头归谁」：它隐藏/最小化时会把摄像头让给我
      if (p?.kind === 'faceOwner') {
        mainWantsFace.current = !p.on
        if (p.on) faceTakeoverRef.current?.(true)
      }
    })
    return () => {
      offSettings()
      offState()
      offMsg()
    }
  }, [applyStage])

  // ------------------------------------------------------------ 口型：两个来源
  // 主窗口推来的口型只在「本窗口没有自己放声音」时生效，避免两个写入者互相打架
  useEffect(() => {
    return window.yuki.pet.onLipSync((v: number) => {
      if (audioBus.isPlaying) return
      stageRef.current?.setMouth(settingsRef.current.live2d.lipSyncEnabled ? v : 0)
    })
  }, [])

  useEffect(() => {
    return audioBus.onMouth.on((v) => {
      if (!audioBus.isPlaying) return
      stageRef.current?.setMouth(settingsRef.current.live2d.lipSyncEnabled ? v : 0)
    })
  }, [])

  // ------------------------------------------------------------ 命中与穿透
  const regionAt = useCallback((x: number, y: number, inside: boolean): Region => {
    const s = settingsRef.current.live2d
    if (!inside) return ''
    if (s.petWindowMode !== 'window' && x > window.innerWidth - CORNER_W && y < CORNER_H) return 'corner'
    const rects: [Region, HTMLElement | null][] = [
      ['escape', escRef.current],
      ['toolbar', barRef.current],
      ['fallback', fbRef.current]
    ]
    for (const [name, el] of rects) {
      if (!el) continue
      const r = el.getBoundingClientRect()
      if (r.width > 0 && x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8) return name
    }
    // 穿透模式下也要报告「指针在模型上」，否则工具条永远不会出现
    if (stageRef.current?.pointInsideModel(x, y)) return 'model'
    return ''
  }, [])

  const updatePointer = useCallback(
    (x: number, y: number, inside: boolean): void => {
      const region = regionAt(x, y, inside)
      const s = settingsRef.current.live2d
      const onChrome = region === 'toolbar' || region === 'escape' || region === 'corner' || region === 'fallback'
      // 穿透模式下只有指针落在界面控件上才接管鼠标，其余一律放行
      const capture = s.petClickThrough ? onChrome : region !== ''
      if (capture === ignoreRef.current) {
        ignoreRef.current = !capture
        window.yuki.pet.setIgnoreMouse(!capture)
      }
      const near = region === 'model' || region === 'toolbar'
      if (near && s.petShowToolbar) {
        if (hideTimer.current) {
          clearTimeout(hideTimer.current)
          hideTimer.current = 0
        }
        updateAnchor()
        setShowBar(true)
      } else if (!hideTimer.current) {
        hideTimer.current = window.setTimeout(() => {
          hideTimer.current = 0
          setShowBar(false)
        }, 420)
      }
      setShowEscape(region === 'corner' || region === 'escape' || near)
    },
    [regionAt, updateAnchor]
  )

  useEffect(() => {
    const off = window.yuki.pet.onCursor((p: any) => {
      if (settingsRef.current.live2d.trackMode === 'mouse') stageRef.current?.focusScreen(p.x, p.y)
      updatePointer(p.x, p.y, p.inside !== false)
    })
    const onMove = (e: MouseEvent): void => updatePointer(e.clientX, e.clientY, true)
    window.addEventListener('mousemove', onMove)
    return () => {
      off()
      window.removeEventListener('mousemove', onMove)
    }
  }, [updatePointer])

  // ------------------------------------------------------------ 面捕（复用主窗结果）
  useEffect(() => {
    return window.yuki.pet.onFace((p) => {
      if (settingsRef.current.live2d.trackMode === 'face') stageRef.current?.setFace(p)
    })
  }, [])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    if (l2d.trackMode !== 'face') {
      trackerRef.current?.stop()
      trackerRef.current = null
      stage.setFace(null)
      return
    }
    let cancelled = false
    // 主窗口在推面部数据时就用它的（同一个摄像头不能两边都开）。
    // 但主窗口被隐藏/最小化时 Chromium 会把它的渲染降频甚至停掉，
    // 推来的帧会变成 1fps 甚至没有 —— 只看「最近有没有帧」会误判成还活着，
    // 模型就卡在那里。所以这里看的是**帧率**：掉到 6fps 以下就自己接管摄像头，
    // 恢复稳定后再交还给主窗口。
    let frames = 0
    let fps = 60
    let lowStreak = 0
    let highStreak = 0
    const ensure = (force = false): void => {
      if (cancelled) return
      const now = performance.now()
      const fresh = now - lastFaceRef.current < 1500
      if (fresh) {
        fps = frames
        frames = 0
      } else {
        fps = 0
        frames = 0
      }
      // 主窗口明确把摄像头让出来 → 立刻接管，不用等帧率掉下来
      const tooSlow = !mainWantsFace.current || force || !fresh || fps < 6
      if (tooSlow) {
        lowStreak++
        highStreak = 0
      } else {
        highStreak++
        lowStreak = 0
      }
      // 主窗口还想用摄像头（可见）时多等一会儿再抢，避免它刚启动 tracker 的 1~2 秒里
      // 挂件也去开摄像头，两边来回抢设备
      const needStreak = mainWantsFace.current && !force ? 3 : 1
      if (lowStreak >= needStreak && !trackerRef.current) {
        // 主窗口跟不上了 → 自己开摄像头
        console.info('[pet] 主窗口帧率 ' + fps + 'fps，挂件自己接管面捕')
        window.yuki.pet.toMain({ action: 'faceYield', on: true })
        const t = new FaceTracker({
          mirror: settingsRef.current.live2d.faceMirror,
          onFrame: (p) => stage.setFace(p),
          onError: () => {
            trackerRef.current = null
            // 起不来就把脸交还给模型自己的待机动画，别把上一次的表情僵在那里
            stage.setFace(null)
          }
        })
        trackerRef.current = t
        void t.start().then((ok) => {
          if (!ok && trackerRef.current === t) {
            trackerRef.current = null
            stage.setFace(null)
          }
        })
      } else if (highStreak >= 3 && trackerRef.current) {
        // 主窗口恢复了 → 把摄像头交回去，避免两边抢设备
        console.info('[pet] 主窗口恢复 ' + fps + 'fps，挂件交回面捕')
        trackerRef.current.stop()
        trackerRef.current = null
        window.yuki.pet.toMain({ action: 'faceYield', on: false })
      }
    }
    const onFrame = (): void => {
      frames++
      lastFaceRef.current = performance.now()
    }
    const off = window.yuki.pet.onFace(onFrame)
    faceTakeoverRef.current = (f: boolean) => ensure(f)
    const timer = setTimeout(() => ensure(false), 2600)
    const iv = setInterval(() => ensure(false), 1200)
    return () => {
      cancelled = true
      faceTakeoverRef.current = null
      clearTimeout(timer)
      clearInterval(iv)
      off()
      if (trackerRef.current) window.yuki.pet.toMain({ action: 'faceYield', on: false })
      trackerRef.current?.stop()
      trackerRef.current = null
      stage.setFace(null)
    }
  }, [l2d.trackMode, l2d.faceMirror])

  // ------------------------------------------------------------ 交互
  const speak = useCallback(async (line: string): Promise<void> => {
    const s = settingsRef.current
    if (!s.tts.enabled) return
    const voice = charRef.current.voiceOverride?.referWavPath
      ? charRef.current.voiceOverride
      : s.voices.find((v) => v.id === charRef.current.voicePresetId) || s.voices[0]
    const r = await window.yuki.tts.synth({ text: line, voice, cfg: s.tts, seq: 0, group: 'pet' })
    if (r.ok) await audioBus.playSfx(r.url, 1)
  }, [])

  const handleHit = useCallback(
    (areas: string[]): void => {
      const stage = stageRef.current
      const s = settingsRef.current.live2d
      if (!stage || !s.tapMotionEnabled) return
      const cfg = resolveStage(charRef.current, s)
      const behavior: TapBehavior = cfg.tapBehavior
      if (behavior === 'off') return

      const area = areas[0] || 'Body'
      const b = cfg.bindings.find((x) => x.hitArea?.toLowerCase() === area.toLowerCase())
      if (b) {
        if (b.motionGroup) stage.playMotion(b.motionGroup)
        if (b.expression) stage.setExpression(b.expression)
        if (b.soundFile && stage.currentModelId) {
          void audioBus.playSfx('yuki://model/' + stage.currentModelId + '/' + b.soundFile, 1)
        }
        if (b.line && behavior !== 'motion') void speak(b.line)
        if (behavior === 'chat') window.yuki.pet.toMain({ action: 'tapChat' })
        return
      }
      stage.randomMotionFrom(
        /head|face/i.test(area) ? ['TapHead', 'tap_head', 'Tap', 'Idle'] : ['TapBody', 'tap_body', 'Tap', 'Idle']
      )
      if (behavior === 'chat') window.yuki.pet.toMain({ action: 'tapChat' })
    },
    [speak]
  )

  const saveL2D = (patch: Record<string, unknown>): void => {
    void window.yuki.store.saveSettings({ live2d: { ...settingsRef.current.live2d, ...patch } })
  }

  return (
    <div className="pet-stage" ref={hostRef}>
      <canvas ref={canvasRef} />
      {l2d.bubbleEnabled && hasModel ? <Live2DBubble stage={stageRef} position={l2d.bubblePosition} /> : null}

      {winMode === 'overlay' ? (
        <div className={'pet-escape' + (showEscape ? ' show' : '')} ref={escRef}>
          <Icon name="desktop" size={13} />
          <span>桌面挂件</span>
          <kbd>Esc</kbd>
          <button onClick={() => void quitPet()}>
            <Icon name="exit" size={12} /> 退出
          </button>
        </div>
      ) : null}

      {!hasModel ? (
        <div className="pet-fallback" ref={fbRef}>
          <Icon name="warn" size={18} />
          <div className="pf-txt">
            <b>没有可显示的模型</b>
            <div>{loadError || '请在主窗口「模型」页导入并绑定'}</div>
          </div>
          <button className="btn sm" onClick={() => window.yuki.pet.toMain({ action: 'focusMain' })}>
            主窗口
          </button>
          <button className="btn sm danger" onClick={() => void quitPet()}>
            退出
          </button>
        </div>
      ) : null}

      <div
        className={'pet-toolbar' + (showBar ? ' show' : '')}
        style={{ left: anchor.left, top: anchor.top, width: TOOLBAR_W }}
        ref={barRef}
      >
        <button title="回到主窗口" onClick={() => window.yuki.pet.toMain({ action: 'focusMain' })}>
          <Icon name="chat" size={15} />
        </button>
        <button title="随机动作" onClick={() => stageRef.current?.randomMotionFrom(['TapBody', 'Tap', 'Idle'])}>
          <Icon name="spark" size={15} />
        </button>
        <button title={l2d.petLocked ? '解除锁定' : '锁定位置'} onClick={() => saveL2D({ petLocked: !l2d.petLocked })}>
          <Icon name={l2d.petLocked ? 'lock' : 'unlock'} size={15} />
        </button>
        <button
          title={l2d.petClickThrough ? '关闭鼠标穿透' : '开启鼠标穿透'}
          onClick={() => saveL2D({ petClickThrough: !l2d.petClickThrough })}
        >
          <Icon name={l2d.petClickThrough ? 'eyeOff' : 'mouse'} size={15} />
        </button>
        <button
          title={l2d.petLayer === 'desktop' ? '切换为始终置顶' : '切换为贴桌面（会被遮挡）'}
          onClick={() => {
            const next = l2d.petLayer === 'desktop' ? 'top' : 'desktop'
            saveL2D({ petLayer: next })
            window.yuki.pet.applyLayer(next)
          }}
        >
          <Icon name={l2d.petLayer === 'desktop' ? 'layers' : 'pin'} size={15} />
        </button>
        <button title="停止说话" onClick={() => window.yuki.pet.toMain({ action: 'stopVoice' })}>
          <Icon name="mute" size={15} />
        </button>
        <span className="tb-sep" />
        <button className="quit" title="退出桌面挂件" onClick={() => void quitPet()}>
          <Icon name="power" size={15} />
        </button>
      </div>
    </div>
  )
}

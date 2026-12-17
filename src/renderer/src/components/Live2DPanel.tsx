import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Icon from './Icon'
import HoloSkull from './HoloSkull'
import { Seg, Range } from './ui'
import Composer from './Composer'
import { BgEditorModal, CustomBg } from './CustomBg'
import { useApp, emotionMotionCandidates } from '../store/app'
import { uid } from '../lib/emitter'
import { live2dBus } from '../store/bus'
import { Live2DStage } from '../live2d/stage'
import { faceFeed } from '../live2d/faceFeed'
import { audioBus } from '../lib/audioBus'
import { pickStageModel, resolveStage, TAP_OPTIONS } from '../lib/stageConfig'
import Live2DBubble from './Live2DBubble'
import { DEFAULT_RULES, matchMotionMap } from '../lib/motionMap'
import { DEFAULT_STAGE } from '../../../shared/defaults'
import type { TapBehavior, TrackMode } from '../../../shared/types'
import { StageArt } from './DecoLoops'

function Live2DPanel(): JSX.Element {
  const theme = useApp((s) => s.settings.ui.theme)
  const settings = useApp((s) => s.settings)
  const [stageBgOpen, setStageBgOpen] = useState(false)
  const patch = useApp((s) => s.patchSettings)
  const models = useApp((s) => s.models)
  const character = useApp((s) => s.activeCharacter())
  const upsertCharacter = useApp((s) => s.upsertCharacter)
  const toast = useApp((s) => s.toast)
  const setTab = useApp((s) => s.setTab)
  const petFaceOwner = useApp((s) => s.petFaceOwner)
  const uiCfg = useApp((s) => s.settings.ui)
  /** 沉浸模式 + 「输入框贴底」→ 输入框并进这条工具条 */
  const inlineComposer = !!uiCfg.immersive && (uiCfg.immInputMode || 'bottom') === 'bottom'

  const hostRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stageRef = useRef<Live2DStage | null>(null)
  const camRef = useRef<HTMLDivElement>(null)
  const mouthMeterRef = useRef<HTMLElement>(null)
  const sceneRef = useRef<HTMLDivElement>(null)
  const charRef = useRef(character)
  charRef.current = character

  const [ready, setReady] = useState(false)
  const [info, setInfo] = useState<{ motions: string[]; expressions: string[]; hitAreas: string[]; params: string[] }>(
    { motions: [], expressions: [], hitAreas: [], params: [] }
  )
  const [status, setStatus] = useState('')
  const [loadError, setLoadError] = useState('')
  const [zoom, setZoom] = useState(settings.live2d.scale)
  const [showMotions, setShowMotions] = useState(false)
  const [showAdjust, setShowAdjust] = useState(false)

  const l2d = settings.live2d
  const stageCfg = useMemo(() => resolveStage(character, l2d), [character, l2d])
  const wantedModel = useMemo(() => pickStageModel(models, stageCfg.modelId), [models, stageCfg.modelId])
  const wantedModelId = wantedModel?.id || ''
  const missingEngine = wantedModel ? undefined : models.find(m => m.coreAvailable === false && m.id === stageCfg.modelId)
  const setupNeeded = !wantedModel && (missingEngine || models.some(m => m.coreAvailable === false))
  const setupLabel = missingEngine?.core === 'cubism2' ? 'Cubism 2.1' : missingEngine ? 'Cubism 3+' : 'Live2D'

  // ------------------------------------------------------------- 初始化舞台
  useEffect(() => {
    let alive = true
    const stage = new Live2DStage()
    stageRef.current = stage
    void (async () => {
      if (!canvasRef.current || !hostRef.current) return
      await stage.init(canvasRef.current, hostRef.current, {
        onTransform: (t) => {
          setZoom(t.scale)
          const cur = charRef.current
          const cur2 = useApp.getState().settings.live2d
          // 角色绑定了独立模型时写回角色，否则写全局 —— 语义统一，
          // 不再出现「拖动改全局、工具栏改角色」的割裂
          if (cur?.stage?.modelId) {
            void upsertCharacter({
              ...cur,
              stage: { ...(cur.stage ?? DEFAULT_STAGE), scale: t.scale, offsetX: t.x, offsetY: t.y }
            })
          } else {
            void patch({ live2d: { ...cur2, scale: t.scale, offsetX: t.x, offsetY: t.y } })
          }
        },
        onHit: (areas, point, extraKey) => handleHit(areas, point, extraKey),
        onSound: (url) => void audioBus.playSfx(url, 1),
        // 直接拖动额外模型：拖动中只改本地 state（避免每帧写盘），松手才落盘
        onExtraMove: (key, x, y, done) => {
          const st = useApp.getState()
          const cur = st.settings.live2d
          const list = cur.extraModels || []
          const i = list.findIndex((e) => e.id === key)
          if (i < 0) return
          const next = [...list]
          next[i] = { ...next[i], x, y }
          const l2dNext = { ...cur, extraModels: next }
          if (done) void st.patchSettings({ live2d: l2dNext })
          else useApp.setState({ settings: { ...st.settings, live2d: l2dNext } })
        },
        onReady: (i) => {
          if (!alive) return
          setInfo({ motions: i.motions, expressions: i.expressions, hitAreas: i.hitAreas, params: i.params })
          // 把真实参数名同步给设置界面，嘴型参数下拉就能列出当前模型真正拥有的参数
          useApp.getState().setStageParams(i.params)
          useApp.getState().setStageMotions(i.motions, i.expressions)
          setReady(true)
        },
        onError: (m) => {
          if (!alive) return
          setLoadError(m)
          setStatus('加载失败')
        }
      })
      if (!alive) return
      stage.applyConfig({
        userScale: stageCfg.scale,
        offsetX: stageCfg.offsetX ?? 0.5,
        offsetY: stageCfg.offsetY ?? 0.62,
        mouthParam: stageCfg.mouthParam,
        trackMode: l2d.trackMode,
        trackStrength: l2d.trackStrength,
        autoBlink: l2d.autoBlink,
        breathing: l2d.breathing,
        idleMotionGroup: stageCfg.idleMotionGroup,
        lipSyncEnabled: l2d.lipSyncEnabled,
        interactive: true,
        opacity: 1
      })
    })()
    return () => {
      alive = false
      stage.destroy()
      stageRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ------------------------------------------------------------- 加载模型
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    if (!wantedModel) {
      stage.unload()
      setLoadError('')
      setStatus(setupNeeded ? '待设置' : '未绑定')
      setReady(false)
      setInfo({ motions: [], expressions: [], hitAreas: [], params: [] })
      return
    }
    if (stage.currentModelId === wantedModelId) {
      stage.applyConfig({
        userScale: stageCfg.scale,
        offsetX: stageCfg.offsetX,
        offsetY: stageCfg.offsetY,
        mouthParam: stageCfg.mouthParam,
        idleMotionGroup: stageCfg.idleMotionGroup
      })
      return
    }
    const meta = wantedModel
    setLoadError('')
    setStatus('正在加载 ' + meta.name)
    setReady(false)
    void stage
      .load(meta, {
        userScale: stageCfg.scale,
        offsetX: stageCfg.offsetX,
        offsetY: stageCfg.offsetY,
        mouthParam: stageCfg.mouthParam,
        idleMotionGroup: stageCfg.idleMotionGroup
      })
      .then((ok) => {
        if (ok && stage.currentModelId === meta.id) setStatus(meta.name)
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedModelId, models, setupNeeded])

  // ------------------------------------------------------------- 配置同步
  useEffect(() => {
    stageRef.current?.applyConfig({
      userScale: stageCfg.scale,
      offsetX: stageCfg.offsetX,
      offsetY: stageCfg.offsetY,
      mouthParam: stageCfg.mouthParam,
      trackMode: l2d.trackMode,
      trackStrength: l2d.trackStrength,
      autoBlink: l2d.autoBlink,
      breathing: l2d.breathing,
      idleMotionGroup: stageCfg.idleMotionGroup,
      lipSyncEnabled: l2d.lipSyncEnabled
    })
    stageRef.current?.setRotation(l2d.rotation || 0)
    setZoom(stageCfg.scale)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    stageCfg.scale,
    stageCfg.offsetX,
    stageCfg.offsetY,
    stageCfg.mouthParam,
    stageCfg.idleMotionGroup,
    l2d.trackMode,
    l2d.trackStrength,
    l2d.autoBlink,
    l2d.breathing,
    l2d.lipSyncEnabled,
    l2d.rotation
  ])

  /*
   * 露营风：场景插画跟随指针做一点视差。
   * 直接把 transform 写在元素上（不经过 React state），而且只动 transform，
   * 所以是合成器在跑，不会触发面板重绘。
   */
  useEffect(() => {
    if (theme !== 'yuru' || settings.ui.motion === false || settings.ui.stageBg?.url) return
    const host = hostRef.current
    const scene = sceneRef.current
    if (!host || !scene) return
    let raf = 0
    let tx = 0
    let ty = 0
    const apply = (): void => {
      raf = 0
      scene.style.transform = 'translate3d(' + tx.toFixed(1) + 'px,' + ty.toFixed(1) + 'px,0) scale(1.07)'
    }
    const onMove = (e: PointerEvent): void => {
      const b = host.getBoundingClientRect()
      if (b.width < 10 || b.height < 10) return
      const nx = Math.max(-1, Math.min(1, ((e.clientX - b.left) / b.width) * 2 - 1))
      const ny = Math.max(-1, Math.min(1, ((e.clientY - b.top) / b.height) * 2 - 1))
      tx = -nx * 9
      ty = -ny * 7
      if (!raf) raf = requestAnimationFrame(apply)
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    return () => {
      window.removeEventListener('pointermove', onMove)
      if (raf) cancelAnimationFrame(raf)
      scene.style.transform = ''
    }
  }, [theme, settings.ui.motion, settings.ui.stageBg?.url])

  // ------------------------------------------------------------- 多模型
  /*
   * 依赖里放 extraModels 的「内容指纹」而不是数组本身：
   * 设置每次经 IPC 过来都是结构化克隆出来的新对象，数组身份必然变化，
   * 直接依赖它会导致**任何**设置改动（包括只换主题）都去重建一遍舞台上的附加模型。
   */
  const extrasKey = useMemo(() => JSON.stringify(l2d.extraModels || []), [l2d.extraModels])
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    stage.setModelCatalog(models)
    void stage.syncExtras(l2d.extraModels || [])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, extrasKey])

  // ------------------------------------------------------------- 口型
  useEffect(() => {
    return audioBus.onMouth.on((v) => {
      // 音频每帧采样，只更新仪表；不要每秒让整个舞台 React 树重渲染 60 次。
      if (mouthMeterRef.current) mouthMeterRef.current.style.width = Math.min(100, Math.max(0, v * 100)) + '%'
      // stage 内部会判断 lipSyncEnabled，关掉时把嘴交还给模型自己的动作
      stageRef.current?.setMouth(v)
    })
  }, [])

  // ------------------------------------------------------------- 情绪动作
  useEffect(() => {
    return live2dBus.on((cmd) => {
      const stage = stageRef.current
      if (!stage || !stage.hasModel) return
      if (cmd.type === 'emotion' && cmd.emotion) {
        stage.randomMotionFrom(emotionMotionCandidates(cmd.emotion))
        const exp = info.expressions.find((e) => e.toLowerCase().includes(cmd.emotion!.slice(0, 4)))
        if (exp) stage.setExpression(exp)
      } else if (cmd.type === 'motion' && cmd.group) {
        stage.playMotion(cmd.group)
      } else if (cmd.type === 'expression' && cmd.name) {
        stage.setExpression(cmd.name)
      } else if (cmd.type === 'react' && cmd.text) {
        // 文本 → 动作映射：跟着合成好的语音走，每句音频开播时切一次动作，
        // 用 FORCE 优先级打断上一个动作；silent=true 是因为这时候正在放 TTS 语音，
        // 不能再叠模型自带的动作音效
        const cur = useApp.getState().settings.live2d
        if (!cur.autoMotionEnabled) return
        const rules = cur.motionMap && cur.motionMap.length ? cur.motionMap : DEFAULT_RULES
        const groups = Object.keys(stage.motionGroups())
        const motions = groups.length ? groups : info.motions
        const hits = matchMotionMap(cmd.text, rules, motions, info.expressions)
        const hit = hits[0]
        if (hit?.group) stage.playMotion(hit.group, undefined, cmd.force ? 3 : 2, true)
        if (hit?.expression) stage.setExpression(hit.expression)
        // 很多模型（比如 Rem）根本没有 happy/angry 这类动作组，语义规则会落空。
        // 这种情况下按 kind 稳定地挑一个模型里真有的动作——同一种情绪每次都换到同一个动作，
        // 至少看起来「对得上」，也不会像随机那样乱跳。
        if (!hit?.group && !hit?.expression) {
          const pool = motions.filter((g) => !/^(idle|start|mouth|new_msg|random)$/i.test(g))
          if (pool.length) {
            const seed = (hit?.kind || cmd.text).split('').reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)
            const pick = pool[seed % pool.length]
            stage.playMotion(pick, undefined, cmd.force ? 3 : 2, true)
            console.info('[live2d] 动作映射：' + (hit ? hit.kind + ' 无对应动作组' : '无匹配规则') + ' → 兜底播 ' + pick)
            return
          }
        }
      }
    })
  }, [info.expressions, info.motions])

  // ------------------------------------------------------------- 面部追踪
  // 用共享的 faceFeed：主窗口里任何一处要面捕都只是「加入订阅」，
  // 摄像头只有一路（以前主窗面板和桌面挂件各开一个，会互相抢设备导致卡住）
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    // 摄像头让给挂件了（主窗口隐藏中）→ 别去抢设备
    if (l2d.trackMode !== 'face' || petFaceOwner) {
      stage.setFace(null)
      if (camRef.current) camRef.current.innerHTML = ''
      return
    }
    const off = faceFeed.add(
      {
        onFrame: (p) => {
          stage.setFace(p)
          // App 统一向桌宠推送；面板只消费，避免同一帧跨 IPC 重复发送。
        },
        onError: (m) => {
          toast(m, 'err')
          void patch({ live2d: { ...useApp.getState().settings.live2d, trackMode: 'mouse' } })
        },
        onStatus: (s) => setStatus(s)
      },
      l2d.faceMirror
    )
    const attach = (): void => {
      const v = faceFeed.videoEl
      if (v && camRef.current && v.parentElement !== camRef.current) {
        camRef.current.innerHTML = ''
        const tag = document.createElement('span')
        tag.className = 'cam-tag'
        tag.textContent = '面捕'
        camRef.current.appendChild(v)
        camRef.current.appendChild(tag)
      }
    }
    const t = setTimeout(attach, 1200)
    const iv = setInterval(attach, 2000)
    return () => {
      clearTimeout(t)
      clearInterval(iv)
      off()
      stage.setFace(null)
      if (camRef.current) camRef.current.innerHTML = ''
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [l2d.trackMode, l2d.faceMirror, petFaceOwner])

  // ------------------------------------------------------------- 台词合成
  const speakLine = useCallback(async (line: string): Promise<void> => {
    const st = useApp.getState()
    if (!st.settings.tts.enabled) return
    const voice = st.voiceFor(charRef.current)
    const r = await window.yuki.tts.synth({
      text: line,
      voice,
      cfg: st.settings.tts,
      seq: 0,
      group: 'tap'
    })
    if (r.ok) await audioBus.playSfx(r.url, 1)
  }, [])

  // ------------------------------------------------------------- 点击响应
  const handleHit = useCallback(
    (areas: string[], _point?: { x: number; y: number }, extraKey?: string) => {
      const stage = stageRef.current
      const cur = useApp.getState().settings.live2d
      if (!stage) return
      const cfg = resolveStage(charRef.current, cur)
      const behavior: TapBehavior = cur.tapMotionEnabled ? cfg.tapBehavior : 'off'
      if (behavior === 'off') return

      const area = areas[0] || 'Body'
      const binding = cfg.bindings.find(
        (b) => b.hitArea && (b.hitArea === area || b.hitArea.toLowerCase() === area.toLowerCase())
      )

      // 点在「额外模型」上：动作/表情要作用在那个模型上，不然点了没反应
      if (extraKey) {
        const exMotions = stage.extraMotions(extraKey)
        const wanted = area.toLowerCase().includes('head') || area.toLowerCase().includes('face')
          ? ['TapHead', 'tap_head', 'Tap', 'Idle']
          : ['TapBody', 'tap_body', 'Tap', 'Body', 'Idle']
        const pick = wanted.find((g) => exMotions.some((m) => m.toLowerCase() === g.toLowerCase()))
        if (pick) stage.playMotionOnExtra(extraKey, pick)
        else if (binding?.motionGroup) stage.playMotionOnExtra(extraKey, binding.motionGroup)
        else {
          const pool = exMotions.filter((g) => !/^(idle|start|mouth|new_msg|random)$/i.test(g))
          if (pool.length) stage.playMotionOnExtra(extraKey, pool[Math.floor(Math.random() * pool.length)])
        }
        if (binding?.expression) stage.setExpressionOnExtra(extraKey, binding.expression)
        if (binding?.line && behavior !== 'motion') void speakLine(binding.line)
        if (behavior === 'chat') {
          const st = useApp.getState()
          if (!st.generating) void st.spontaneous('tap')
        }
        return
      }

      if (binding) {
        if (binding.motionGroup) stage.playMotion(binding.motionGroup)
        if (binding.expression) stage.setExpression(binding.expression)
        if (binding.soundFile) {
          const meta = useApp.getState().models.find((m) => m.id === stage.currentModelId)
          if (meta) void audioBus.playSfx('yuki://model/' + meta.id + '/' + binding.soundFile, 1)
        }
        if (binding.line && behavior !== 'motion') void speakLine(binding.line)
        if (behavior === 'chat') {
          const st = useApp.getState()
          if (!st.generating) void st.spontaneous('tap')
        }
        return
      }

      // 无绑定时按命中区域猜常见动作组
      const guess =
        area.toLowerCase().includes('head') || area.toLowerCase().includes('face')
          ? ['TapHead', 'tap_head', 'Tap', 'Idle']
          : ['TapBody', 'tap_body', 'Tap', 'Body', 'Idle']
      const played = stage.randomMotionFrom(guess)
      if (!played) stage.randomMotionFrom(['Idle', 'idle'])
      if (behavior === 'chat') {
        const st = useApp.getState()
        if (!st.generating) void st.spontaneous('tap')
      }
    },
    [speakLine]
  )

  // ------------------------------------------------------------- 小工具
  const setL2D = (p: Partial<typeof l2d>): void => {
    void patch({ live2d: { ...useApp.getState().settings.live2d, ...p } })
  }

  const setTapBehavior = (v: TapBehavior): void => {
    if (character?.stage?.modelId) {
      void upsertCharacter({ ...character, stage: { ...(character.stage ?? DEFAULT_STAGE), tapBehavior: v } })
    } else {
      setL2D({ tapBehavior: v })
    }
  }

  const zoomBy = (k: number): void => {
    const next = Math.min(6, Math.max(0.06, stageCfg.scale * k))
    if (character?.stage?.modelId) {
      void upsertCharacter({ ...character, stage: { ...(character.stage ?? DEFAULT_STAGE), scale: next } })
    } else {
      setL2D({ scale: next })
    }
  }

  const resetView = (): void => {
    if (character?.stage?.modelId) {
      void upsertCharacter({
        ...character,
        stage: { ...(character.stage ?? DEFAULT_STAGE), scale: 1, offsetX: 0.5, offsetY: 0.5 }
      })
    } else {
      setL2D({ scale: 1, offsetX: 0.5, offsetY: 0.5 })
    }
  }

  const bindModelToCharacter = (id: string): void => {
    if (!character) return
    void upsertCharacter({
      ...character,
      modelId: id,
      stage: { ...(character.stage ?? DEFAULT_STAGE), modelId: id, scale: null, offsetX: null, offsetY: null }
    })
    toast(id ? '已为 ' + character.name + ' 绑定独立模型' : '已改为跟随全局模型', 'ok')
  }

  const togglePet = async (): Promise<void> => {
    const next = !l2d.petEnabled
    setL2D({ petEnabled: next })
    await window.yuki.pet.enable(next)
    audioBus.setPetBridge(next)
    toast(next ? '桌面挂件已开启（Alt+Shift+L 快速显隐）' : '桌面挂件已关闭', 'ok')
  }

  const saveThumb = async (): Promise<void> => {
    const stage = stageRef.current
    if (!stage || !stage.currentModelId) return
    const data = stage.snapshot()
    if (!data) return
    await window.yuki.models.saveThumb(stage.currentModelId, data)
    await useApp.getState().refreshModels()
    toast('封面已更新', 'ok')
  }

  const lipOn = l2d.lipSyncEnabled

  return (
    <div className="stage-panel glass">
      <div className="panel-head">
        <Icon name="cube" size={14} />
        <span>角色舞台</span>
        <span className="spacer" />
        <button
          className={'chip' + (showAdjust ? ' on' : '')}
          title="旋转模型、同时显示多个模型、换主模型"
          onClick={() => setShowAdjust((v) => !v)}
        >
          <Icon name="slider" size={12} />
          调整
          <Icon name={showAdjust ? 'chevronDown' : 'chevronRight'} size={11} />
        </button>
        <button
          className={'chip' + (showMotions ? ' on' : '')}
          title="展开动作与表情（在舞台下方，不遮挡模型）"
          onClick={() => setShowMotions((v) => !v)}
          disabled={!ready}
        >
          <Icon name="spark" size={12} />
          动作
          <Icon name={showMotions ? 'chevronDown' : 'chevronRight'} size={11} />
        </button>
        <span style={{ fontSize: 11, color: 'var(--t3)', fontWeight: 400 }}>{status}</span>
      </div>

      <div className={'stage-host' + (settings.ui.stageBg?.url ? ' has-custom-bg' : '')} ref={hostRef}>
        {/* 用户自定义舞台背景：在所有主题装饰的下面、Live2D 画布的下面（画布是透明的） */}
        <CustomBg spec={settings.ui.stageBg} />
        <div className="stage-scene" ref={sceneRef}>
          {!settings.ui.stageBg?.url && <StageArt theme={theme} />}
        </div>
        <canvas ref={canvasRef} />
        {l2d.bubbleEnabled && wantedModelId && !loadError ? (
          <Live2DBubble stage={stageRef} position={l2d.bubblePosition} />
        ) : null}
        {loadError ? (
          <div className="stage-empty" role="alert">
            <span className="big">未能显示 {wantedModel?.name}</span>
            <span style={{ overflowWrap: 'anywhere' }}>{loadError}</span>
            <button className="btn sm" style={{ pointerEvents: 'auto' }} onClick={() => setTab('models')}>
              检查运行库和模型
            </button>
          </div>
        ) : null}
        {!wantedModelId && theme === 'cyber' ? <HoloSkull /> : null}
        {!wantedModelId ? (
          <div className={'stage-empty' + (theme === 'cyber' ? ' holo' : '')}>
            <span className="big">{setupNeeded ? '启用 ' + setupLabel + ' 舞台' : '让角色来到舞台'}</span>
            <button className="btn sm" style={{ pointerEvents: 'auto' }} onClick={() => setTab('models')}>
              {setupNeeded ? '查看协议与安装运行库' : '模型与运行库'}
            </button>
          </div>
        ) : null}
        <div className="cam-preview" ref={camRef} style={{ display: l2d.trackMode === 'face' ? 'block' : 'none' }} />
      </div>

      <div className="stage-bar">
        <button className="icon-btn" title="缩小" onClick={() => zoomBy(1 / 1.12)}>
          <Icon name="zoomOut" size={15} />
        </button>
        <span className="zoom-txt">{Math.round(zoom * 100)}%</span>
        <button className="icon-btn" title="放大" onClick={() => zoomBy(1.12)}>
          <Icon name="zoomIn" size={15} />
        </button>
        <button className="icon-btn" title="复位位置与缩放" onClick={resetView}>
          <Icon name="reset" size={15} />
        </button>
        <button
          className={'icon-btn' + (settings.ui.stageBg?.url ? ' on' : '')}
          title="舞台背景：自定义图片、尺寸、位置"
          onClick={() => setStageBgOpen(true)}
        >
          <Icon name="image" size={15} />
        </button>
        {stageBgOpen ? <BgEditorModal target="stageBg" onClose={() => setStageBgOpen(false)} /> : null}

        <span className="tb-sep" />
        <Seg<TrackMode>
          value={l2d.trackMode}
          onChange={(v) => setL2D({ trackMode: v })}
          options={[
            { value: 'none', label: '', icon: 'moon', title: '静止：不跟随任何输入' },
            { value: 'mouse', label: '', icon: 'mouse', title: '鼠标：视线跟随指针' },
            { value: 'face', label: '', icon: 'camera', title: '面捕：摄像头驱动头部' }
          ]}
        />

        <span className="spacer" />
      </div>

      <div className="stage-bar" style={{ borderTop: 0, paddingTop: 0 }}>
        <span className="bar-label">点击</span>
        <Seg<TapBehavior>
          value={stageCfg.tapBehavior}
          onChange={setTapBehavior}
          options={TAP_OPTIONS.map((o) => ({ value: o.value, label: o.label, icon: o.icon, title: o.hint }))}
        />

        {/* 沉浸模式 + 输入框贴底：直接和这一排工具条并排居中 */}
        {inlineComposer ? (
          <div className="imm-inline">
            <Composer compact />
          </div>
        ) : null}

        <span className="spacer" />
        <button
          className={'icon-btn' + (lipOn ? ' on' : '')}
          title={lipOn ? '嘴型同步：开（点击关闭）' : '嘴型同步：关 —— 模型嘴巴不会随声音动，点击开启'}
          onClick={() => setL2D({ lipSyncEnabled: !lipOn })}
        >
          <Icon name="wave" size={15} />
        </button>
        <span className={'mouth-level' + (lipOn ? ' on' : '')} title="实时口型幅度">
          <i ref={mouthMeterRef} style={{ width: '0%' }} />
        </span>
        <button
          className={'icon-btn' + (l2d.petEnabled ? ' on' : '')}
          title="渲染到桌面挂件"
          onClick={() => void togglePet()}
        >
          <Icon name="desktop" size={15} />
        </button>
      </div>

      {showAdjust ? (
        <div className="motion-drawer">
          <div className="md-row">
            <span className="bar-label">主模型</span>
            <select
              className="mini-select"
              value={character?.stage?.modelId || character?.modelId || ''}
              onChange={(e) => bindModelToCharacter(e.target.value)}
            >
              <option value="">跟随全局</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
            <span className="spacer" />
            <button className="chip" title="用当前画面做封面" onClick={() => void saveThumb()} disabled={!ready}>
              <Icon name="image" size={11} />
              封面
            </button>
            <button className="chip" title="打开模型库" onClick={() => setTab('models')}>
              <Icon name="folder" size={11} />
              模型库
            </button>
          </div>

          <div className="md-row">
            <span className="bar-label">旋转</span>
            <div style={{ flex: 1, minWidth: 120 }}>
              <Range
                value={l2d.rotation || 0}
                min={-180}
                max={180}
                step={1}
                onChange={(v) => setL2D({ rotation: Math.round(v) })}
                format={(v) => Math.round(v) + '°'}
              />
            </div>
            <button className="chip" title="回正" onClick={() => setL2D({ rotation: 0 })}>
              <Icon name="reset" size={11} />
            </button>
          </div>
          <div className="md-hint">按住 Alt 滚轮也能转；左右拖拽画面可以移动模型。</div>

          <div className="md-row">
            <span className="bar-label">其它模型</span>
            {(l2d.extraModels || []).length === 0 ? (
              <span className="fl-dim">还没添加。点右边「添加模型」可以同屏显示多个角色。</span>
            ) : null}
            <select
              className="mini-select"
              value=""
              onChange={(e) => {
                const id = e.target.value
                if (!id) return
                const next = [
                  ...(l2d.extraModels || []),
                  {
                    id: uid('ex'),
                    modelId: id,
                    x: 0.22 + Math.random() * 0.12,
                    y: 0.55,
                    scale: 0.6,
                    rotation: 0,
                    alpha: 1
                  }
                ]
                setL2D({ extraModels: next })
              }}
            >
              <option value="">添加模型…</option>
              {models
                .filter((m) => m.id !== (character?.stage?.modelId || character?.modelId || l2d.modelId))
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
            </select>
          </div>

          {(l2d.extraModels || []).map((ex, i) => {
            const list = l2d.extraModels || []
            const set = (p: Partial<typeof ex>): void => {
              const next = [...list]
              next[i] = { ...ex, ...p }
              setL2D({ extraModels: next })
            }
            const name = models.find((m) => m.id === ex.modelId)?.name || ex.modelId
            return (
              <div className="extra-model" key={ex.id}>
                <div className="em-head">
                  <Icon name="cube" size={12} />
                  <span className="em-name">{name}</span>
                  <span className="spacer" />
                  <button
                    className="icon-btn sm danger"
                    title="移除"
                    onClick={() => setL2D({ extraModels: list.filter((x) => x.id !== ex.id) })}
                  >
                    <Icon name="trash" size={12} />
                  </button>
                </div>
                <div className="em-grid">
                  <label>
                    左右
                    <Range value={ex.x} min={-0.2} max={1.2} onChange={(v) => set({ x: v })} />
                  </label>
                  <label>
                    上下
                    <Range value={ex.y} min={-0.2} max={1.4} onChange={(v) => set({ y: v })} />
                  </label>
                  <label>
                    缩放
                    <Range value={ex.scale} min={0.1} max={3} onChange={(v) => set({ scale: v })} format={(v) => Math.round(v * 100) + '%'} />
                  </label>
                  <label>
                    旋转
                    <Range value={ex.rotation} min={-180} max={180} step={1} onChange={(v) => set({ rotation: Math.round(v) })} format={(v) => Math.round(v) + '°'} />
                  </label>
                  <label>
                    不透明
                    <Range value={ex.alpha} min={0.1} max={1} onChange={(v) => set({ alpha: v })} />
                  </label>
                </div>
              </div>
            )
          })}
        </div>
      ) : null}

      {showMotions && ready ? (
        <div className="motion-drawer">
          {info.motions.length ? (
            <div className="md-row">
              <span className="bar-label">动作</span>
              {info.motions.map((g) => (
                <button key={g} className="chip" onClick={() => stageRef.current?.playMotion(g)}>
                  {g}
                </button>
              ))}
            </div>
          ) : null}
          {info.expressions.length ? (
            <div className="md-row">
              <span className="bar-label">表情</span>
              {info.expressions.map((e) => (
                <button key={e} className="chip" onClick={() => stageRef.current?.setExpression(e)}>
                  {e}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * 这些视图自身通过 zustand 订阅所需状态、不接 props。
 * App 会因为任何设置变化而重渲染，memo 之后它们不再被带着整棵树重渲染——
 * 切主题 / 改设置时的卡顿主要来自这里。
 */
export default React.memo(Live2DPanel)

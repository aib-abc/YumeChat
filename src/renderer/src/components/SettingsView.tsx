import React, { useEffect, useRef, useState } from 'react'
import Icon from './Icon'
import RuntimePanel from './RuntimePanel'
import { HarnessUpdateCard } from './HarnessUpdateCard'
import EdgeSignStatus from './EdgeSignStatus'
import { SkillManager } from './SkillManager'
import { BgEditor } from './CustomBg'
import ShortcutField from './ShortcutField'
import { Avatar, Field, Range, Seg, SwitchRow } from './ui'
import { useApp } from '../store/app'
import { uid } from '../lib/emitter'
import { audioBus } from '../lib/audioBus'
import { DEFAULT_RULES, KIND_GROUPS, buildDefaultMap } from '../lib/motionMap'
import { DEFAULT_INPUT, DEFAULT_MANIM, DEFAULT_SETTINGS } from '../../../shared/defaults'
import { HTML_THEMES, TEACH_SKILLS, findSkill } from '../../../shared/skills'
import { compareVersions } from '../../../shared/semver'
import type {
  AgentBackend,
  AgentConfig,
  ManimConfig,
  FloatingStyle,
  NoteFormat,
  ThemeName,
  TrackMode,
  TapBehavior,
  TTSMode,
  TTSModelVersion,
  VoicePreset
} from '../../../shared/types'

type Sec =
  | 'look'
  | 'me'
  | 'llm'
  | 'tts'
  | 'stt'
  | 'live2d'
  | 'pet'
  | 'input'
  | 'companion'
  | 'agent'
  | 'dsh'
  | 'skills'
  | 'manim'
  | 'data'
  | 'about'

const SECTIONS: { id: Sec; label: string; icon: string }[] = [
  { id: 'look', label: '外观主题', icon: 'palette' },
  { id: 'me', label: '我的身份', icon: 'user' },
  { id: 'llm', label: 'AI 接口', icon: 'brain' },
  { id: 'tts', label: '语音合成', icon: 'volume' },
  { id: 'stt', label: '语音输入', icon: 'mic' },
  { id: 'live2d', label: 'Live2D', icon: 'cube' },
  { id: 'pet', label: '桌面挂件', icon: 'desktop' },
  { id: 'input', label: '悬浮输入框', icon: 'chat' },
  { id: 'companion', label: '陪伴与记忆', icon: 'heart' },
  { id: 'agent', label: 'Agent 执行体', icon: 'cpu' },
  { id: 'dsh', label: 'DeepSeek Harness', icon: 'spark' },
  { id: 'skills', label: 'Skill 库 / 分镜', icon: 'puzzle' },
  { id: 'manim', label: 'Manim 渲染', icon: 'book' },
  { id: 'data', label: '数据与备份', icon: 'server' },
  { id: 'about', label: '关于', icon: 'info' }
]

/** 纸与墨的五套配色 */
const THEMES: { id: ThemeName; label: string; jp: string; color: string }[] = [
  { id: 'neon', label: '樱纸', jp: 'サクラ', color: 'linear-gradient(135deg,#ff7fa8,#6cb8ff)' },
  { id: 'sakura', label: '绯樱', jp: 'モモイロ', color: 'linear-gradient(135deg,#f4628f,#b98cff)' },
  { id: 'mint', label: '薄荷', jp: 'ミント', color: 'linear-gradient(135deg,#3fc9a0,#58b6ff)' },
  { id: 'violet', label: '紫藤', jp: 'フジ', color: 'linear-gradient(135deg,#9a7bff,#ff8fd0)' },
  { id: 'ember', label: '蜜橘', jp: 'ミカン', color: 'linear-gradient(135deg,#ff9b45,#ff6f8b)' },
  { id: 'yuru', label: '悠哉露营', jp: 'キャンプ', color: 'linear-gradient(135deg,#f4f1ea,#f77e21 60%,#4a7c59)' },
  { id: 'greenhouse', label: '温室植物园', jp: '温室', color: 'linear-gradient(135deg,#f0f8ff,#355e3b 60%,#e2725b)' },
  { id: 'aqua', label: '治愈水族馆', jp: 'アクア', color: 'linear-gradient(135deg,#e0f7fa,#0277bd 60%,#ff7f50)' },
  { id: 'letter', label: '自动手记人偶局', jp: '手紙', color: 'linear-gradient(135deg,#f9f6f0,#c41e3a 55%,#4b9cd3)' },
  { id: 'cyber', label: '电子脑神经拟态', jp: 'サイバー', color: 'linear-gradient(135deg,#04101c,#4fe3f5 60%,#9a6bff)' }
]

const TAP_HINTS: { value: TapBehavior; label: string; icon: string; hint: string }[] = [
  { value: 'off', label: '关', icon: 'mute', hint: '点击模型不做任何反应' },
  { value: 'motion', label: '动作', icon: 'spark', hint: '只播动作与模型自带音效，不会打扰对话' },
  { value: 'voice', label: '台词', icon: 'volume', hint: '播动作并说一句绑定台词，走语音合成，不进对话记录' },
  { value: 'chat', label: 'AI 对话', icon: 'chat', hint: '让 AI 真的开口接话，会写进对话记录' }
]

/** 合成速度预设：一键套用一组互相配合的参数 */
const SPEED_PRESETS: {
  id: string
  label: string
  desc: string
  tts: Record<string, unknown>
  v2?: Record<string, unknown>
}[] = [
  {
    id: 'realtime',
    label: '实时优先',
    desc: '首句 6 字、最短片段 12 字、并发 4 —— 出声最快，偶尔会有轻微换气感',
    tts: { firstSegmentChars: 6, minSegmentChars: 12, maxSegmentChars: 40, concurrency: 4, streamPlayback: true },
    v2: { sampleSteps: 8, batchSize: 4, parallelInfer: true, fragmentInterval: 0, textSplitMethod: 'cut5' }
  },
  {
    id: 'balanced',
    label: '均衡（推荐）',
    desc: '首句 10 字、最短片段 18 字、并发 3 —— 又快又连贯',
    tts: { firstSegmentChars: 10, minSegmentChars: 18, maxSegmentChars: 60, concurrency: 3, streamPlayback: true },
    v2: { sampleSteps: 16, batchSize: 2, parallelInfer: true, fragmentInterval: 0.1, textSplitMethod: 'cut5' }
  },
  {
    id: 'quality',
    label: '连贯优先',
    desc: '首句 14 字、最短片段 26 字、并发 2 —— 整句更完整，第一声稍慢',
    tts: { firstSegmentChars: 14, minSegmentChars: 26, maxSegmentChars: 80, concurrency: 2, streamPlayback: true },
    v2: { sampleSteps: 32, batchSize: 1, parallelInfer: true, fragmentInterval: 0.3, textSplitMethod: 'cut5' }
  }
]

const TTS_VERSIONS: { value: TTSModelVersion; label: string }[] = [  { value: 'auto', label: '自动 / 未知' },
  { value: 'v1', label: 'v1（32 kHz）' },
  { value: 'v2', label: 'v2（32 kHz）' },
  { value: 'v3', label: 'v3（24 kHz）' },
  { value: 'v4', label: 'v4（48 kHz）' },
  { value: 'v2Pro', label: 'v2Pro（32 kHz）' },
  { value: 'v2ProPlus', label: 'v2ProPlus（32 kHz）' }
]

function SettingsView(): JSX.Element {
  const settings = useApp((s) => s.settings)
  const patch = useApp((s) => s.patchSettings)
  const models = useApp((s) => s.models)
  const toast = useApp((s) => s.toast)
  const character = useApp((s) => s.activeCharacter())
  const voiceFor = useApp((s) => s.voiceFor)
  const [sec, setSec] = useState<Sec>('live2d')
  const [modelList, setModelList] = useState<string[]>([])
  const [probing, setProbing] = useState(false)
  const [cache, setCache] = useState({ count: 0, sizeMB: 0 })
  const [about, setAbout] = useState<Record<string, string>>({})
  const [showKey, setShowKey] = useState(false)
  const [gpuInfo, setGpuInfo] = useState('')
  const [gsvLog, setGsvLog] = useState<string[]>([])
  const [sectionError, setSectionError] = useState('')
  const activeSection = useRef(sec)
  activeSection.current = sec
  const mounted = useRef(true)
  const gsvPoll = useRef(0)

  const { llm, tts, live2d, ui, user } = settings
  const stt = settings.stt ?? DEFAULT_SETTINGS.stt
  const companion = settings.companion ?? DEFAULT_SETTINGS.companion
  const memory = settings.memory ?? DEFAULT_SETTINGS.memory
  const agent = settings.agent ?? DEFAULT_SETTINGS.agent
  const finput = settings.input ?? DEFAULT_INPUT
  const setInput = (p: Partial<typeof finput>): void => void patch({ input: { ...finput, ...p } })
  const stageParams = useApp((s) => s.stageParams)
  const stageMotions = useApp((s) => s.stageMotions)
  const stageExpressions = useApp((s) => s.stageExpressions)
  const [detecting, setDetecting] = useState(false)
  const [detected, setDetected] = useState('')
  const [dataInfo, setDataInfo] = useState<{
    current: string
    defaultDir: string
    isCustom: boolean
    sizeMB: number
    items: { name: string; sizeMB: number }[]
  } | null>(null)
  const [autoLaunch, setAutoLaunch] = useState(false)
  const [phraseInput, setPhraseInput] = useState('')
  const [dshStatus, setDshStatus] = useState<{
    available: boolean
    running: boolean
    version: string
    source: string
    message: string
    workspace: string
    nodePath: string
    nodeKind: string
    sizeMB: number
    root: string
  } | null>(null)
  const [dshVersions, setDshVersions] = useState<{ latest: string; preview?: string; versions: string[]; error?: string }>({
    latest: '',
    versions: []
  })
  const [dshLog, setDshLog] = useState<string[]>([])
  const [dshBusy, setDshBusy] = useState(false)
  const [edgeVoices, setEdgeVoices] = useState<{ name: string; shortName: string; locale: string }[]>([])
  const [edgeStatus, setEdgeStatus] = useState('')
  const characters = useApp((s) => s.characters)
  const testEdge = async (): Promise<void> => {
    setDshBusy(true)
    try {
      const r = await window.yuki.tts.edgeProbe()
      setEdgeStatus(r.message)
      toast(r.message, r.ok ? 'ok' : 'err')
    } finally {
      setDshBusy(false)
    }
  }

  const [manimEnv, setManimEnv] = useState<{
    ok: boolean
    python: string
    source: string
    version: string
    ffmpeg: boolean
    latex: boolean
    message: string
    venvDir: string
  } | null>(null)
  const manim = settings.manim ?? DEFAULT_MANIM
  const setManim = (p: Partial<ManimConfig>): void => void patch({ manim: { ...manim, ...p } })
  const story = settings.storyboard ?? DEFAULT_SETTINGS.storyboard
  const setStory = (p: Partial<typeof story>): void => void patch({ storyboard: { ...story, ...p } })
  const [plugins, setPlugins] = useState<string[]>([])
  const [pluginInput, setPluginInput] = useState('')
  const [dshProfile, setDshProfile] = useState('sdk')
  const [dshProfileDir, setDshProfileDir] = useState('')
  const refreshPlugins = async (): Promise<void> => {
    const r = await window.yuki.dsh.profiles()
    setPlugins(r.plugins)
    setDshProfile(r.active)
    setDshProfileDir(r.dir)
  }
  const addPlugin = async (name: string): Promise<void> => {
    if (!name) return
    setDshBusy(true)
    setDshLog((l) => [...l, '安装插件 ' + name + ' ...'])
    try {
      const r = await window.yuki.dsh.addPlugin(name)
      setDshLog((l) => [...l, r.message])
      toast(r.message, r.ok ? 'ok' : 'err')
      setPlugins(r.plugins)
      setPluginInput('')
    } finally {
      setDshBusy(false)
    }
  }
  const removePlugin = async (name: string): Promise<void> => {
    setDshBusy(true)
    try {
      const r = await window.yuki.dsh.removePlugin(name)
      setDshLog((l) => [...l, r.message])
      toast(r.message, r.ok ? 'ok' : 'err')
      setPlugins(r.plugins)
    } finally {
      setDshBusy(false)
    }
  }
  const refreshDsh = async (): Promise<void> => setDshStatus(await window.yuki.dsh.status())
  const refreshManim = async (): Promise<void> => setManimEnv(await window.yuki.teach.env())
  /** 「检查更新」：以前只是静默刷新一下数据，失败或已最新都没有任何提示，看起来像按钮没用 */
  const checkUpdate = async (silent = false): Promise<void> => {
    const v = await window.yuki.dsh.versions()
    setDshVersions(v)
    const st = await window.yuki.dsh.status()
    setDshStatus(st)
    if (silent) return
    if (v.error || !v.latest) {
      toast(v.error || '没有查到版本信息', 'err')
      return
    }
    const local = st.version
    if (!st.available || !local) toast('npm 上最新正式版 ' + v.latest + '，本地还没有可用的运行时，可以一键安装', 'ok')
    else if (compareVersions(v.latest, local) > 0) toast('有新版本：' + v.latest + '（本地 ' + local + '）', 'ok')
    else toast('已是最新（本地 ' + local + '，npm 正式版 ' + v.latest + '）', 'ok')
  }
  const installDsh = async (version: string): Promise<void> => {
    setDshBusy(true)
    setDshLog(['开始安装 DeepSeek Harness 运行时...'])
    try {
      const r = await window.yuki.dsh.install(version)
      setDshLog((l) => [...l, r.message])
      toast(r.message, r.ok ? 'ok' : 'err')
      await refreshDsh()
      await checkUpdate(true)
      // 设置里指定了自定义 dsh 目录时，它的优先级比托管运行时高，新装的版本不会生效
      if (r.ok && (agent.dshPath || '').trim()) {
        setDshLog((l) => [...l, '注意：设置里指定了自定义 dsh 目录，它优先于刚装好的托管运行时。点「改用托管运行时」切过去。'])
      }
    } finally {
      setDshBusy(false)
    }
  }
  const installManimEnv = async (): Promise<void> => {
    setDshBusy(true)
    setDshLog(['开始安装 Manim 渲染环境...'])
    try {
      const r = await window.yuki.teach.installManim()
      setDshLog((l) => [...l, r.message])
      toast(r.message, r.ok ? 'ok' : 'err')
      await refreshManim()
    } finally {
      setDshBusy(false)
    }
  }

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; gsvPoll.current++ }
  }, [])

  useEffect(() => {
    let alive = true
    setSectionError('')
    // 先显示当前分区，再按需读取它的数据。打开 Live2D 不应同时扫描
    // 全部模型/运行时、启动 Python 探测并访问 npm 与 Edge 服务。
    const read = <T,>(task: () => Promise<T>, apply: (value: T) => void): void => {
      void task().then(value => { if (alive) apply(value) }).catch((error: unknown) => {
        if (alive) setSectionError('部分状态暂时无法读取：' + String((error as Error)?.message || error))
      })
    }
    const timer = window.setTimeout(() => {
      if (sec === 'dsh') {
        read(() => window.yuki.dsh.status(), setDshStatus)
        read(() => window.yuki.dsh.versions(), setDshVersions)
        read(() => window.yuki.dsh.profiles(), r => { setPlugins(r.plugins); setDshProfile(r.active); setDshProfileDir(r.dir) })
      } else if (sec === 'manim') {
        read(() => window.yuki.teach.env(), setManimEnv)
        read(() => window.yuki.tts.edgeVoices(), r => setEdgeVoices(r.voices))
      } else if (sec === 'tts') {
        read(() => window.yuki.tts.edgeVoices(), r => setEdgeVoices(r.voices))
        read(() => window.yuki.tts.cacheInfo(), setCache)
        read(() => window.yuki.tts.gsvStatus(), r => setGsvLog(r.log || []))
      } else if (sec === 'data') {
        read(() => window.yuki.data.info(), setDataInfo)
        read(() => window.yuki.sys.getAutoLaunch(), r => setAutoLaunch(r.enabled))
      } else if (sec === 'about') {
        read(() => window.yuki.sys.info(), setAbout)
      }
    }, 100)
    const log = (p: { line: string }): void => { if (alive) setDshLog(l => [...l.slice(-300), p.line]) }
    const offDsh = sec === 'dsh' ? window.yuki.dsh.onInstallLog(log) : undefined
    const offTeach = sec === 'manim' ? window.yuki.teach.onLog(log) : undefined
    return () => {
      alive = false; clearTimeout(timer); offDsh?.(); offTeach?.(); gsvPoll.current++
    }
  }, [sec])

  const setLLM = (p: Partial<typeof llm>): void => void patch({ llm: { ...llm, ...p } })
  const setTTS = (p: Partial<typeof tts>): void => void patch({ tts: { ...tts, ...p } })
  const svc = tts.service ?? {
    dir: '',
    python: '',
    configFile: 'GPT_SoVITS/configs/tts_infer.yaml',
    host: '127.0.0.1',
    port: 9880,
    gpuAccel: true,
    gpuIndex: 0,
    extraArgs: ''
  }
  const setSvc = (pp: Partial<typeof svc>): void => setTTS({ service: { ...svc, ...pp } })
  const svcCfg = (): typeof tts => ({ ...tts, service: svc })

  const doProbeGpu = async (): Promise<void> => {
    setGpuInfo('检测中…')
    try {
      const r = await window.yuki.tts.gpuProbe(svcCfg())
      setGpuInfo(
        'NVIDIA：' + r.nvidia + '\n' +
          'torch：' + r.torch + '\n' +
          'config 里的 device：' + (r.configDevice || '(未读到)') + '\n' +
          (r.ok ? '✅ 可以用 CUDA 跑' : '⚠️ 没检测到可用的 CUDA，会用 CPU（慢很多）')
      )
    } catch (e: any) {
      setGpuInfo('检测失败：' + String(e?.message || e))
    }
  }
  const doWriteCuda = async (): Promise<void> => {
    const r = await window.yuki.tts.gsvWriteDevice(svcCfg(), svc.gpuAccel ? 'cuda' : 'cpu')
    toast(r.message, r.ok ? 'ok' : 'err')
  }
  const doGsvStart = async (): Promise<void> => {
    const generation = ++gsvPoll.current
    try {
      const r = await window.yuki.tts.gsvStart(svcCfg())
      if (!mounted.current || generation !== gsvPoll.current) return
      toast(r.message, r.ok ? 'ok' : 'err')
      if (r.ok) {
        // 轮询服务日志；切换分区或重新启动后，旧请求不能覆盖新日志。
        for (let i = 0; i < 600; i++) {
          await new Promise((res) => setTimeout(res, 1000))
          if (!mounted.current || activeSection.current !== 'tts' || generation !== gsvPoll.current) return
          const st = await window.yuki.tts.gsvStatus()
          if (!mounted.current || generation !== gsvPoll.current) return
          setGsvLog(st.log || [])
          if (!st.running) break
        }
      }
    } catch (error) {
      if (mounted.current && generation === gsvPoll.current) toast('读取语音服务状态失败：' + String((error as Error)?.message || error), 'err')
    }
  }
  const doGsvStop = async (): Promise<void> => {
    const generation = ++gsvPoll.current
    try {
      const r = await window.yuki.tts.gsvStop()
      if (!mounted.current || generation !== gsvPoll.current) return
      toast(r.message, 'ok')
      const st = await window.yuki.tts.gsvStatus()
      if (mounted.current && generation === gsvPoll.current) setGsvLog(st.log || [])
    } catch (error) {
      if (mounted.current && generation === gsvPoll.current) toast('停止语音服务失败：' + String((error as Error)?.message || error), 'err')
    }
  }
  const setL2D = (p: Partial<typeof live2d>): void => void patch({ live2d: { ...live2d, ...p } })
  const setUI = (p: Partial<typeof ui>): void => void patch({ ui: { ...ui, ...p } })
  const setUser = (p: Partial<typeof user>): void => void patch({ user: { ...user, ...p } })
  const setStt = (p: Partial<typeof stt>): void => void patch({ stt: { ...stt, ...p } })
  const setCompanion = (p: Partial<typeof companion>): void => void patch({ companion: { ...companion, ...p } })
  const setMemory = (p: Partial<typeof memory>): void => void patch({ memory: { ...memory, ...p } })
  const setAgent = (p: Partial<AgentConfig>): void => void patch({ agent: { ...agent, ...p } })
  const v2 = tts.v2 ?? DEFAULT_SETTINGS.tts.v2
  const setV2 = (p: Partial<typeof v2>): void => void patch({ tts: { ...tts, v2: { ...v2, ...p } } })
  const legacyAdv = tts.legacy ?? DEFAULT_SETTINGS.tts.legacy
  const setLegacy = (p: Partial<typeof legacyAdv>): void =>
    void patch({ tts: { ...tts, legacy: { ...legacyAdv, ...p } } })

  /** 探测服务端真实采样率并回推权重版本 */
  const detectTTS = async (): Promise<void> => {
    setDetecting(true)
    try {
      const r = await window.yuki.tts.detect({ voice: activeVoice, cfg: tts })
      setDetected(r.message)
      if (r.ok && r.sampleRate) {
        void patch({ tts: { ...tts, streamSampleRate: r.sampleRate, modelVersion: r.version } })
      }
      toast(r.message, r.ok ? 'ok' : 'err')
    } finally {
      setDetecting(false)
    }
  }

  const activeVoice = voiceFor(character)
  const setVoice = (p: Partial<VoicePreset>): void => {
    const list = settings.voices.map((v) => (v.id === activeVoice.id ? { ...v, ...p } : v))
    void patch({ voices: list })
  }

  const fetchModels = async (): Promise<void> => {
    const r = await window.yuki.llm.models(llm)
    if (r.ok) {
      setModelList(r.models)
      toast('取到 ' + r.models.length + ' 个模型', 'ok')
    } else toast('拉取模型失败：' + r.message, 'err')
  }

  const probeTTS = async (): Promise<void> => {
    setProbing(true)
    const r = await window.yuki.tts.probe(tts)
    setProbing(false)
    useApp.setState({ ttsOnline: r.ok })
    toast(r.ok ? '连接成功 (' + r.ms + 'ms) ' + r.message : '连接失败：' + r.message, r.ok ? 'ok' : 'err')
  }

  const warmTTS = async (): Promise<void> => {
    const t0 = performance.now()
    const r = await window.yuki.tts.warmup({ voice: activeVoice, cfg: tts })
    const ms = Math.round(performance.now() - t0)
    toast(r.ok ? '预热完成，用时 ' + ms + 'ms，之后首句会更快' : '预热失败：' + r.error, r.ok ? 'ok' : 'err')
  }

  const testVoice = async (): Promise<void> => {
    const r = await window.yuki.tts.synth({
      text: '你好呀，这是一次试听。今天也要打起精神来哦。',
      voice: activeVoice,
      cfg: tts,
      seq: 0,
      group: 'test'
    })
    if (r.ok) {
      void audioBus.play('test-' + Date.now(), [{ url: r.url, duration: r.duration, text: r.text }])
      toast('合成耗时 ' + r.ms + 'ms' + (r.cached ? '（缓存命中）' : ''), 'ok')
    } else toast('合成失败：' + r.error, 'err')
  }

  const pickWav = async (): Promise<void> => {
    const r = await window.yuki.sys.openFile({
      title: '选择参考音频（3-10 秒的干净人声）',
      filters: [{ name: '音频', extensions: ['wav', 'mp3', 'flac', 'ogg'] }]
    })
    if (!r.canceled && r.paths[0]) setVoice({ referWavPath: r.paths[0] })
  }

  const pickWallpaper = async (): Promise<void> => {
    const r = await window.yuki.sys.importImage('选择背景图')
    if (r.ok && r.url) setUI({ wallpaper: r.url })
  }

  const curModel = models.find((m) => m.id === (character.modelId || live2d.modelId))

  return (
    <section className="center-col glass">
      <div className="panel-head">
        <Icon name="settings" size={14} />
        <span>设置</span>
        <span className="spacer" />
        <span style={{ fontSize: 11, color: 'var(--c-text-3)', fontWeight: 400 }}>改动即时生效并自动保存</span>
      </div>

      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <div className="settings-nav" style={{ width: 172, borderRight: '1px solid var(--c-line-2)', padding: 12, overflowY: 'auto' }}>
          {SECTIONS.map((s) => (
            <div key={s.id} className={'card-item' + (sec === s.id ? ' active' : '')} onClick={() => setSec(s.id)}>
              <Icon name={s.icon} size={15} />
              <div className="ci-main">
                <div className="ci-title">{s.label}</div>
              </div>
            </div>
          ))}
        </div>

        <div className="view-scroll" style={{ flex: 1 }}>
          {sectionError ? <div className="kv-note" role="status">{sectionError}</div> : null}
          {/* ------------------------------ 外观 ------------------------------ */}
          {sec === 'look' ? (
            <>
              <div className="section-title">窗口布局</div>
              <SwitchRow title="边缘悬停显示顶栏" desc="靠近顶部向上展开导航；贴顶时自动让出空间，不遮挡正文。F10 展开，Esc 收起；保留主题配色与线条" on={ui.edgeChrome !== false} onChange={v => setUI({ edgeChrome: v })} />
              <Field label="留白 / 面板间距" tip="0 px 铺满窗口，可按喜好调整">
                <Range value={ui.layoutGap || 0} min={0} max={32} step={1} onChange={v => setUI({ layoutGap: v })} format={v => v + ' px'} />
              </Field>
              <div className="section-title">主题</div>
              <Field label="配色" tip={THEMES.find((t) => t.id === ui.theme)?.label}>
                <select value={ui.theme} onChange={(e) => setUI({ theme: e.target.value as ThemeName })}>
                  {(
                    [
                      { g: '纸与墨（经典）', ids: ['neon', 'sakura', 'mint', 'violet', 'ember'] },
                      { g: '实物材质', ids: ['yuru', 'greenhouse', 'aqua', 'letter'] },
                      { g: '电子 / 全息', ids: ['cyber'] }
                    ] as const
                  ).map((grp) => (
                    <optgroup key={grp.g} label={grp.g}>
                      {grp.ids
                        .map((id) => THEMES.find((t) => t.id === id))
                        .filter((t): t is (typeof THEMES)[number] => !!t)
                        .map((t) => (
                          <option key={t.id} value={t.id} title={t.jp}>
                            {t.label} / {t.jp}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
              </Field>
              <SwitchRow
                title="界面动效"
                desc="控制场景、气泡和页面切换动画，跟随系统减少动态效果偏好"
                on={ui.motion !== false}
                onChange={(v) => setUI({ motion: v })}
              />
              <Field label="气泡样式">
                <Seg
                  value={ui.bubbleStyle}
                  onChange={(v) => setUI({ bubbleStyle: v })}
                  options={[
                    { value: 'anime', label: '动漫' },
                    { value: 'flat', label: '简约' },
                    { value: 'card', label: '卡片' }
                  ]}
                />
              </Field>
              <SwitchRow title="磨砂玻璃边缘" desc="给面板和对话气泡增加柔和的透光边缘。关掉可恢复原版质感。"
                on={ui.frostedEdges !== false} onChange={v => setUI({ frostedEdges: v })} />
              <Field label="玻璃通透度">
                <Range value={ui.glass} min={0.2} max={1} onChange={(v) => setUI({ glass: v })} />
              </Field>
              <Field label="字号缩放">
                <Range
                  value={ui.fontScale}
                  min={0.85}
                  max={1.35}
                  onChange={(v) => setUI({ fontScale: v })}
                  format={(v) => Math.round(v * 100) + '%'}
                />
              </Field>
              <Field label="背景图">
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="btn sm ghost" onClick={() => void pickWallpaper()}>
                    <Icon name="image" size={12} />
                    选择
                  </button>
                  <button className="btn sm ghost" onClick={() => setUI({ wallpaper: '' })}>
                    清除
                  </button>
                </div>
              </Field>
              {ui.wallpaper ? (
                <Field label="背景压暗">
                  <Range value={ui.wallpaperDim} min={0} max={0.9} onChange={(v) => setUI({ wallpaperDim: v })} />
                </Field>
              ) : null}

              <div className="section-title">聊天背景</div>
              <BgEditor target="chatBg" />
              <div className="section-title" style={{ marginTop: 18 }}>
                舞台背景
              </div>
              <BgEditor target="stageBg" />

              <div className="section-title">氛围效果</div>
              <SwitchRow
                title="光尘粒子"
                desc="缓慢上浮并明灭的微尘，给画面加一层空气感"
                on={ui.particles}
                onChange={(v) => setUI({ particles: v })}
              />
              <SwitchRow
                title="斜向光带"
                desc="背景缓慢移动的光束，营造舞台侧逆光"
                on={ui.aurora}
                onChange={(v) => setUI({ aurora: v })}
              />
              <SwitchRow
                title="漫画网点"
                desc="日式漫画的分色网点纹理"
                on={ui.halftone}
                onChange={(v) => setUI({ halftone: v })}
              />
              <SwitchRow title="HUD 网格" on={ui.gridLines} onChange={(v) => setUI({ gridLines: v })} />
              <SwitchRow
                title="扫描线"
                desc="极细的 CRT 横线，进一步压住背景亮度"
                on={ui.scanlines}
                onChange={(v) => setUI({ scanlines: v })}
              />
              <SwitchRow title="显示时间戳" on={ui.showTimestamp} onChange={(v) => setUI({ showTimestamp: v })} />
              <SwitchRow
                title="显示角色与会话面板"
                desc="左侧栏；也可以用聊天页的图层按钮或 Ctrl+B 随时显隐"
                on={ui.showSidebar !== false}
                onChange={(v) => setUI({ showSidebar: v })}
              />
              <SwitchRow
                title="显示我的头像"
                desc="关闭后聊天里只看到你的消息气泡"
                on={ui.showUserAvatar !== false}
                onChange={(v) => setUI({ showUserAvatar: v })}
              />
              <Field label="角色舞台宽度" tip="也可以直接拖动舞台左侧的分隔条">
                <Range
                  value={ui.stageWidth || 420}
                  min={260}
                  max={760}
                  step={10}
                  onChange={(v) => setUI({ stageWidth: Math.round(v) })}
                  format={(v) => Math.round(v) + 'px'}
                />
              </Field>
              <SwitchRow
                title="回车直接发送"
                desc="关闭后用 Ctrl+Enter 发送，回车换行"
                on={ui.sendOnEnter}
                onChange={(v) => setUI({ sendOnEnter: v })}
              />

              <div className="section-title">沉浸模式与气泡</div>
              <div className="kv-note" style={{ marginBottom: 10 }}>
                打开沉浸模式后聊天界面收起来，舞台铺满窗口；AI 的回复用气泡飘在舞台上。
                标题栏右上角的「沉浸」小徽章可以随时切换。
              </div>
              <SwitchRow
                title="沉浸模式"
                desc="隐藏聊天界面，让角色舞台占满窗口"
                on={ui.immersive}
                onChange={(v) => setUI({ immersive: v })}
              />
              {ui.immersive ? (
                <>
                  <Field
                    label="输入框位置"
                    tip="贴底 = 和舞台底部那排工具条（点击 / 动作 / 台词 / AI 接话）并排居中；自由 = 在舞台上按住把手拖"
                  >
                    <Seg
                      value={ui.immInputMode || 'bottom'}
                      onChange={(v) => setUI({ immInputMode: v })}
                      options={[
                        { value: 'bottom', label: '贴底居中' },
                        { value: 'float', label: '浮在工具条上方' },
                        { value: 'custom', label: '自由拖拽' }
                      ]}
                    />
                  </Field>
                  {(ui.immInputMode || 'bottom') !== 'bottom' ? (
                    <Field label="输入框宽度">
                      <Range
                        value={ui.immInputWidth || 660}
                        min={320}
                        max={1100}
                        step={20}
                        onChange={(v) => setUI({ immInputWidth: Math.round(v) })}
                        format={(v) => Math.round(v) + 'px'}
                      />
                    </Field>
                  ) : null}
                </>
              ) : null}
              <SwitchRow
                title="回复气泡"
                desc="沉浸模式下把 AI 的回复显示成舞台上的气泡"
                on={ui.stageBubbleEnabled}
                onChange={(v) => setUI({ stageBubbleEnabled: v })}
              />
              {ui.stageBubbleEnabled ? (
                <>
                  <Field label="气泡样式">
                    <Seg
                      value={ui.stageBubbleStyle || 'paper'}
                      onChange={(v) => setUI({ stageBubbleStyle: v })}
                      options={[
                        { value: 'paper', label: '纸' },
                        { value: 'glass', label: '玻璃' },
                        { value: 'ink', label: '墨' },
                        { value: 'cloud', label: '云' }
                      ]}
                    />
                  </Field>
                  <Field label="出现位置">
                    <Seg
                      value={ui.stageBubblePos || 'tc'}
                      onChange={(v) => setUI({ stageBubblePos: v })}
                      options={[
                        { value: 'tl', label: '左上' },
                        { value: 'tc', label: '上中' },
                        { value: 'tr', label: '右上' },
                        { value: 'bl', label: '左下' },
                        { value: 'bc', label: '下中' },
                        { value: 'br', label: '右下' }
                      ]}
                    />
                  </Field>
                  <Field label="出现方式" tip="逐句 = AI 每说完一句就弹一个气泡；整段 = 全部说完再弹">
                    <Seg
                      value={ui.stageBubbleMode || 'sentence'}
                      onChange={(v) => setUI({ stageBubbleMode: v })}
                      options={[
                        { value: 'sentence', label: '一句一句' },
                        { value: 'all', label: '整段一次' }
                      ]}
                    />
                  </Field>
                  <Field label="停留时间" tip="气泡显示多久后自动消失">
                    <Range
                      value={ui.stageBubbleDuration || 7000}
                      min={2000}
                      max={30000}
                      step={500}
                      onChange={(v) => setUI({ stageBubbleDuration: Math.round(v) })}
                      format={(v) => (v / 1000).toFixed(1) + 's'}
                    />
                  </Field>
                  <Field label="不透明度">
                    <Range
                      value={ui.stageBubbleOpacity ?? 1}
                      min={0.3}
                      max={1}
                      step={0.05}
                      onChange={(v) => setUI({ stageBubbleOpacity: Math.round(v * 100) / 100 })}
                      format={(v) => Math.round(v * 100) + '%'}
                    />
                  </Field>
                </>
              ) : null}

              <div className="section-title">快捷短语</div>
              <Field label="输入框上方的一键短语" tip="点标签删除，回车添加">
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  {(ui.quickPhrases ?? []).map((p) => (
                    <span
                      key={p}
                      className="tag"
                      style={{ cursor: 'pointer' }}
                      onClick={() => setUI({ quickPhrases: (ui.quickPhrases ?? []).filter((x) => x !== p) })}
                    >
                      {p} <Icon name="close" size={9} />
                    </span>
                  ))}
                  <input
                    type="text"
                    value={phraseInput}
                    placeholder="回车添加"
                    style={{ width: 140, height: 26, padding: '2px 9px' }}
                    onChange={(e) => setPhraseInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && phraseInput.trim()) {
                        setUI({
                          quickPhrases: Array.from(new Set([...(ui.quickPhrases ?? []), phraseInput.trim()]))
                        })
                        setPhraseInput('')
                      }
                    }}
                  />
                </div>
              </Field>
            </>
          ) : null}

          {/* ------------------------------ 我 -------------------------------- */}
          {sec === 'me' ? (
            <>
              <div className="section-title">你的身份</div>
              <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', marginBottom: 14 }}>
                <div style={{ textAlign: 'center' }}>
                  <Avatar name={user.name || '你'} src={user.avatar || undefined} size={60} />
                  <div style={{ marginTop: 8, display: 'flex', gap: 6 }}>
                    <button
                      className="btn sm ghost"
                      onClick={async () => {
                        const r = await window.yuki.sys.importImage('选择你的头像')
                        if (r.canceled) return
                        if (r.ok && r.url) setUser({ avatar: r.url })
                        else toast('头像读取失败：' + (r.error || '未知错误'), 'err')
                      }}
                    >
                      <Icon name="image" size={12} />
                      选择图片
                    </button>
                    {user.avatar ? (
                      <button className="btn sm ghost" onClick={() => setUser({ avatar: '' })}>
                        清除
                      </button>
                    ) : null}
                  </div>
                </div>
                <div style={{ flex: 1 }}>
                  <Field label="头像地址" tip="可以粘贴图片 URL、data: 或 yuki:// 地址；留空则用名字首字">
                    <input
                      type="text"
                      value={user.avatar}
                      placeholder="留空 = 用名字第一个字"
                      onChange={(e) => setUser({ avatar: e.target.value })}
                    />
                  </Field>
                  <SwitchRow
                    title="在聊天里显示我的头像"
                    desc="关闭后只有你的消息气泡，不占头像位置"
                    on={ui.showUserAvatar !== false}
                    onChange={(v) => setUI({ showUserAvatar: v })}
                  />
                </div>
              </div>
              <Field label="称呼" tip="提示词里的 {{user}}">
                <input type="text" value={user.name} onChange={(e) => setUser({ name: e.target.value })} />
              </Field>
              <Field label="你的设定" tip="让角色知道「你」是谁">
                <textarea rows={5} value={user.persona} onChange={(e) => setUser({ persona: e.target.value })} />
              </Field>
            </>
          ) : null}

          {/* ------------------------------ LLM ------------------------------- */}
          {sec === 'llm' ? (
            <>
              <div className="section-title">OpenAI 兼容接口</div>
              <div className="kv-note" style={{ marginBottom: 14 }}>
                填写任意兼容 <b>OpenAI Chat Completions</b> 的服务地址即可，例如
                <code> https://api.openai.com/v1</code>、<code>https://api.deepseek.com/v1</code>、
                <code>http://127.0.0.1:11434/v1</code>（Ollama）、<code>http://127.0.0.1:1234/v1</code>（LM Studio）。
                只填域名时会自动补 <code>/v1</code>。
              </div>
              <Field label="Base URL">
                <input type="text" value={llm.baseUrl} onChange={(e) => setLLM({ baseUrl: e.target.value })} />
              </Field>
              <Field label="API Key">
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type={showKey ? 'text' : 'password'}
                    value={llm.apiKey}
                    placeholder="本地服务可留空"
                    onChange={(e) => setLLM({ apiKey: e.target.value })}
                  />
                  <button className="icon-btn" onClick={() => setShowKey(!showKey)} title="显示/隐藏">
                    <Icon name={showKey ? 'eyeOff' : 'eye'} size={15} />
                  </button>
                </div>
              </Field>
              <Field label="模型">
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="text"
                    value={llm.model}
                    list="model-list"
                    onChange={(e) => setLLM({ model: e.target.value })}
                  />
                  <datalist id="model-list">
                    {modelList.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                  <button className="btn sm ghost" onClick={() => void fetchModels()}>
                    <Icon name="download" size={12} />
                    拉取
                  </button>
                </div>
              </Field>

              <div className="section-title">采样参数</div>
              <Field label="Temperature" tip="越高越发散">
                <Range value={llm.temperature} min={0} max={2} onChange={(v) => setLLM({ temperature: v })} />
              </Field>
              <Field label="Top P">
                <Range value={llm.topP} min={0.05} max={1} onChange={(v) => setLLM({ topP: v })} />
              </Field>
              <Field label="最大输出 Token">
                <Range
                  value={llm.maxTokens}
                  min={128}
                  max={8192}
                  step={64}
                  onChange={(v) => setLLM({ maxTokens: Math.round(v) })}
                  format={(v) => String(Math.round(v))}
                />
              </Field>
              <Field label="重复惩罚 (presence)">
                <Range value={llm.presencePenalty} min={-2} max={2} onChange={(v) => setLLM({ presencePenalty: v })} />
              </Field>
              <Field label="重复惩罚 (frequency)">
                <Range value={llm.frequencyPenalty} min={-2} max={2} onChange={(v) => setLLM({ frequencyPenalty: v })} />
              </Field>
              <Field label="携带历史条数" tip="过大可能超出上下文">
                <Range
                  value={llm.contextTurns}
                  min={4}
                  max={80}
                  step={1}
                  onChange={(v) => setLLM({ contextTurns: Math.round(v) })}
                  format={(v) => String(Math.round(v))}
                />
              </Field>
              <SwitchRow
                title="流式输出"
                desc="逐字返回，语音也会边说边合成（推荐开启）"
                on={llm.stream}
                onChange={(v) => setLLM({ stream: v })}
              />
              <Field label="额外请求头 (JSON)">
                <textarea rows={2} value={llm.extraHeaders} onChange={(e) => setLLM({ extraHeaders: e.target.value })} />
              </Field>
              <Field label="额外请求体 (JSON)">
                <textarea rows={2} value={llm.extraBody} onChange={(e) => setLLM({ extraBody: e.target.value })} />
              </Field>
            </>
          ) : null}

          {/* ------------------------------ TTS ------------------------------- */}
          {sec === 'tts' ? (
            <>
              <div className="section-title">合成引擎</div>
              <div className="kv-note" style={{ marginBottom: 12 }}>
                <b>Edge 神经语音</b>：微软 Edge 浏览器内置的那套，<b>不需要装任何东西、不需要 API Key</b>，
                联网即用，首包三百毫秒左右，几十种中英日音色。想在没配 GPT-SoVITS 时也能出声，选它。
                <br />
                <b>GPT-SoVITS</b>：跑你自己的本地服务，音色可以完全自定义（见下方）。
              </div>
              <Field label="引擎">
                <Seg
                  value={tts.engine || 'edge'}
                  onChange={(v) => setTTS({ engine: v as any })}
                  options={[
                    { value: 'edge', label: 'Edge 神经语音（免配置）' },
                    { value: 'gpt-sovits', label: 'GPT-SoVITS' }
                  ]}
                />
              </Field>
              {tts.engine === 'edge' ? (
                <>
                  <Field label="音色">
                    <select value={tts.edgeVoice} onChange={(e) => setTTS({ edgeVoice: e.target.value })}>
                      {edgeVoices.map((v) => (
                        <option key={v.shortName} value={v.shortName}>
                          {v.name}（{v.locale}）
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="语速">
                    <Range
                      value={tts.edgeRate}
                      min={-50}
                      max={50}
                      step={5}
                      onChange={(v) => setTTS({ edgeRate: Math.round(v) })}
                      format={(v) => (v > 0 ? '+' : '') + Math.round(v) + '%'}
                    />
                  </Field>
                  <Field label="音调">
                    <Range
                      value={tts.edgePitch}
                      min={-50}
                      max={50}
                      step={5}
                      onChange={(v) => setTTS({ edgePitch: Math.round(v) })}
                      format={(v) => (v > 0 ? '+' : '') + Math.round(v) + 'Hz'}
                    />
                  </Field>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14 }}>
                    <button className="btn sm primary" onClick={() => void testEdge()} disabled={dshBusy}>
                      <Icon name="link" size={12} />
                      测试 Edge 语音
                    </button>
                    {edgeStatus ? <span style={{ fontSize: 11.5, color: 'var(--t3)' }}>{edgeStatus}</span> : null}
                  </div>
                  <EdgeSignStatus />
                  <div className="kv-note" style={{ marginBottom: 14 }}>
                    试听一下：
                    <div style={{ marginTop: 8 }}>
                      <button
                        className="btn sm ghost"
                        onClick={async () => {
                          const r = await window.yuki.tts.edgeSynth({
                            text: '你好呀，我是小雪。今天也要打起精神来哦。',
                            cfg: { ...tts, enabled: true, engine: 'edge' }
                          })
                          if (r.ok) {
                            const a = new Audio(r.url)
                            a.volume = tts.volume ?? 1
                            void a.play()
                            toast('合成耗时 ' + r.ms + 'ms' + (r.cached ? '（缓存命中）' : ''), 'ok')
                          } else toast('合成失败：' + r.error, 'err')
                        }}
                      >
                        <Icon name="play" size={12} />
                        试听当前音色
                      </button>
                    </div>
                  </div>
                </>
              ) : null}
              <div className="section-title">GPT-SoVITS 服务</div>
              <div className="kv-note" style={{ marginBottom: 14 }}>
                <b>旧版</b>对应 <code>api.py</code>，接口是 <code>POST /</code>；
                <b>新版</b>对应 <code>api_v2.py</code>（v2 / v3 / v4 / v2Pro 全系列），接口是 <code>POST /tts</code>，
                支持流式边合成边播。参考音频路径必须是<b>服务端能读到的绝对路径</b>。
                <br />
                不确定用哪个版本时，先选「新版」，点下面的<b>检测服务</b>，软件会真合成一句并从 WAV 头读出真实采样率。
              </div>
              <SwitchRow title="启用语音合成" on={tts.enabled} onChange={(v) => setTTS({ enabled: v })} />
              <Field label="接口版本" tip={tts.mode === 'legacy' ? '兼容最旧的 api.py' : '兼容 v2 / v3 / v4 / v2Pro 的 api_v2.py'}>
                <Seg<TTSMode>
                  value={tts.mode}
                  onChange={(v) => setTTS({ mode: v })}
                  options={[
                    { value: 'legacy', label: '旧版 api.py' },
                    { value: 'v2', label: '新版 api_v2.py' }
                  ]}
                />
              </Field>
              <Field
                label="权重版本"
                tip={tts.mode === 'legacy' ? '旧版接口固定 32 kHz' : '决定采样率与可用参数'}
              >
                <div style={{ display: 'flex', gap: 8 }}>
                  <select
                    value={tts.modelVersion ?? 'auto'}
                    onChange={(e) => setTTS({ modelVersion: e.target.value as TTSModelVersion })}
                  >
                    {TTS_VERSIONS.map((x) => (
                      <option key={x.value} value={x.value}>
                        {x.label}
                      </option>
                    ))}
                  </select>
                  <button className="btn sm ghost" onClick={() => void detectTTS()} disabled={detecting}>
                    <Icon name="target" size={12} />
                    {detecting ? '检测中' : '检测服务'}
                  </button>
                </div>
              </Field>
              {detected ? (
                <div className="kv-note" style={{ marginBottom: 14 }}>
                  {detected}
                </div>
              ) : null}
              <Field label="服务地址">
                <div style={{ display: 'flex', gap: 8 }}>
                  <input type="text" value={tts.baseUrl} onChange={(e) => setTTS({ baseUrl: e.target.value })} />
                  <button className="btn sm ghost" onClick={() => void probeTTS()} disabled={probing}>
                    <Icon name="link" size={12} />
                    测试
                  </button>
                  <button className="btn sm ghost" onClick={() => void warmTTS()}>
                    <Icon name="bolt" size={12} />
                    预热
                  </button>
                </div>
              </Field>

              <div className="section-title">音色（当前角色：{character.name}）</div>
              <Field label="预设名">
                <div style={{ display: 'flex', gap: 8 }}>
                  <input type="text" value={activeVoice.name} onChange={(e) => setVoice({ name: e.target.value })} />
                  <button
                    className="btn sm ghost"
                    onClick={() =>
                      void patch({
                        voices: [
                          ...settings.voices,
                          { ...activeVoice, id: uid('v'), name: activeVoice.name + ' 副本' }
                        ]
                      })
                    }
                  >
                    <Icon name="plus" size={12} />
                    复制
                  </button>
                </div>
              </Field>
              <Field label="参考音频路径" tip="3-10 秒干净人声，服务端可读">
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="text"
                    value={activeVoice.referWavPath}
                    placeholder="D:/GPT-SoVITS/ref/sample.wav"
                    onChange={(e) => setVoice({ referWavPath: e.target.value })}
                  />
                  <button className="btn sm ghost" onClick={() => void pickWav()}>
                    <Icon name="folder" size={12} />
                  </button>
                </div>
              </Field>
              <Field label="参考音频对应文本">
                <input
                  type="text"
                  value={activeVoice.promptText}
                  onChange={(e) => setVoice({ promptText: e.target.value })}
                />
              </Field>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 14 }}>
                <Field label="参考音频语种">
                  <select value={activeVoice.promptLang} onChange={(e) => setVoice({ promptLang: e.target.value })}>
                    <option value="zh">中文</option>
                    <option value="en">English</option>
                    <option value="ja">日本語</option>
                    <option value="auto">自动</option>
                  </select>
                </Field>
                <Field label="合成语种">
                  <select value={activeVoice.textLang} onChange={(e) => setVoice({ textLang: e.target.value })}>
                    <option value="zh">中文</option>
                    <option value="en">English</option>
                    <option value="ja">日本語</option>
                    <option value="auto">自动</option>
                  </select>
                </Field>
              </div>
              <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
                <button className="btn sm primary" onClick={() => void testVoice()}>
                  <Icon name="play" size={12} />
                  试听
                </button>
                <button
                  className="btn sm ghost"
                  onClick={async () => {
                    const r = await window.yuki.tts.changeRefer({ voice: activeVoice, cfg: tts })
                    toast(r.message, r.ok ? 'ok' : 'err')
                  }}
                >
                  <Icon name="refresh" size={12} />
                  设为服务端默认参考
                </button>
                {tts.mode === 'v2' ? (
                  <button
                    className="btn sm ghost"
                    onClick={async () => {
                      const r = await window.yuki.tts.setReferAudio({ cfg: tts, path: activeVoice.referWavPath })
                      toast(r.message, r.ok ? 'ok' : 'err')
                    }}
                  >
                    <Icon name="link" size={12} />
                    /set_refer_audio
                  </button>
                ) : null}
              </div>

              {tts.mode === 'v2' ? (
                <>
                  <div className="section-title">流式播放（新版专属）</div>
                  <div className="kv-note" style={{ marginBottom: 12 }}>
                    开启后请求 <code>streaming_mode=true</code> 且 <code>media_type=raw</code>，服务端边推理边吐裸 PCM，
                    主进程收到即转发给播放器排期，<b>不必等整句合成完</b>。这是目前延迟最低的方案，
                    通常在服务端产出第一帧后 100ms 内就能听到声音。合成结束仍会写入 WAV 缓存供语音条回放。
                  </div>
                  <SwitchRow
                    title="边合成边播放"
                    desc="关闭则退回整句合成后播放"
                    on={tts.streamPlayback}
                    onChange={(v) => setTTS({ streamPlayback: v })}
                  />
                  <Field label="流式采样率" tip="v1/v2/v2Pro 通常 32000，v3 为 24000，v4 为 48000；点上方「检测服务」可自动填">
                    <Seg
                      value={String(tts.streamSampleRate)}
                      onChange={(v) => setTTS({ streamSampleRate: parseInt(v, 10) })}
                      options={[
                        { value: '32000', label: '32000 Hz' },
                        { value: '24000', label: '24000 Hz' },
                        { value: '48000', label: '48000 Hz' }
                      ]}
                    />
                  </Field>
                  <Field
                    label="流式模式 streaming_mode"
                    tip="1 所有版本可用；2 / 3 需要较新的 api_v2.py（main 分支）"
                  >
                    <Seg
                      value={String(v2.streamingMode ?? 1)}
                      onChange={(x) => setV2({ streamingMode: parseInt(x, 10) as 1 | 2 | 3 })}
                      options={[
                        { value: '1', label: '1 逐片段（稳）' },
                        { value: '2', label: '2 分块' },
                        { value: '3', label: '3 定长分块（最快）' }
                      ]}
                    />
                  </Field>
                  {(v2.streamingMode ?? 1) >= 2 ? (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 14 }}>
                      <Field label="overlap_length">
                        <Range
                          value={v2.overlapLength ?? 2}
                          min={0}
                          max={16}
                          step={1}
                          onChange={(x) => setV2({ overlapLength: Math.round(x) })}
                          format={(x) => String(Math.round(x))}
                        />
                      </Field>
                      <Field label="min_chunk_length">
                        <Range
                          value={v2.minChunkLength ?? 16}
                          min={4}
                          max={64}
                          step={1}
                          onChange={(x) => setV2({ minChunkLength: Math.round(x) })}
                          format={(x) => String(Math.round(x))}
                        />
                      </Field>
                    </div>
                  ) : null}
                  <Field label="非流式音频格式">
                    <Seg
                      value={tts.mediaType === 'raw' ? 'wav' : tts.mediaType}
                      onChange={(v) => setTTS({ mediaType: v as any })}
                      options={[
                        { value: 'wav', label: 'wav' },
                        { value: 'ogg', label: 'ogg' },
                        { value: 'aac', label: 'aac' }
                      ]}
                    />
                  </Field>

                  <div className="section-title">GPU 加速（GPT-SoVITS）</div>
              <div className="kv-note" style={{ marginBottom: 12 }}>
                推理设备是<b>服务进程启动时</b>决定的（<code>tts_infer.yaml</code> 的 device 或环境变量），HTTP 接口改不了。
                所以这里帮你做三件事：①检测本机有没有可用的 CUDA；②把 config 的 device 写成 cuda；
                ③用 CUDA 环境（<code>CUDA_VISIBLE_DEVICES</code>）启动 <code>api_v2.py</code>。
                <br />
                <b>中文/日语混排</b>已经支持：软件会把长句拆成语言片段，分别用 <code>text_lang=zh / ja</code> 合成，
                音色仍来自同一段参考音频，所以中日共用同一个声音。
              </div>
              <Field label="GPT-SoVITS 目录" tip="里面要有 api_v2.py，例如 D:/GPT-SoVITS">
                <input type="text" value={svc.dir} onChange={(e) => setSvc({ dir: e.target.value })} />
              </Field>
              <Field label="python.exe" tip="该仓库用的 python（装了 torch + CUDA 版）；留空用 PATH 里的 python">
                <input type="text" value={svc.python} onChange={(e) => setSvc({ python: e.target.value })} />
              </Field>
              <Field label="config 文件" tip="相对 GPT-SoVITS 目录">
                <input type="text" value={svc.configFile} onChange={(e) => setSvc({ configFile: e.target.value })} />
              </Field>
              <Field label="监听地址 / 端口">
                <div style={{ display: 'flex', gap: 8 }}>
                  <input type="text" value={svc.host} onChange={(e) => setSvc({ host: e.target.value })} />
                  <input
                    type="number"
                    style={{ width: 110 }}
                    value={svc.port}
                    onChange={(e) => setSvc({ port: Number(e.target.value) || 9880 })}
                  />
                </div>
              </Field>
              <SwitchRow
                title="用 CUDA 启动服务"
                desc="启动时把 CUDA_VISIBLE_DEVICES 指向所选显卡；关掉会强制 CPU（CUDA_VISIBLE_DEVICES=-1），CPU 推理会慢很多"
                on={svc.gpuAccel}
                onChange={(v) => setSvc({ gpuAccel: v })}
              />
              <Field label="显卡序号" tip="多卡时选第几张，默认 0">
                <input
                  type="number"
                  min={0}
                  value={svc.gpuIndex}
                  onChange={(e) => setSvc({ gpuIndex: Math.max(0, Number(e.target.value) || 0) })}
                />
              </Field>
              <Field label="额外启动参数" tip="不同版本支持的不一样，例如 --half；不确定就留空">
                <input type="text" value={svc.extraArgs} onChange={(e) => setSvc({ extraArgs: e.target.value })} />
              </Field>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                <button className="btn sm" onClick={() => void doProbeGpu()}>
                  <Icon name="gauge" size={12} />
                  检测 GPU / CUDA
                </button>
                <button className="btn sm" onClick={() => void doWriteCuda()}>
                  <Icon name="slider" size={12} />
                  把 config 的 device 改成 {svc.gpuAccel ? 'cuda' : 'cpu'}
                </button>
                <button className="btn sm primary" onClick={() => void doGsvStart()}>
                  <Icon name="power" size={12} />
                  用 {svc.gpuAccel ? 'CUDA' : 'CPU'} 启动服务
                </button>
                <button className="btn sm ghost" onClick={() => void doGsvStop()}>
                  停止服务
                </button>
              </div>
              {gpuInfo ? (
                <div className="kv-note" style={{ whiteSpace: 'pre-wrap', marginBottom: 10 }}>
                  {gpuInfo}
                </div>
              ) : null}
              {gsvLog.length ? (
                <div className="teach-log" style={{ maxHeight: 170, marginBottom: 12 }}>
                  {gsvLog.map((l, i) => (
                    <div className="tl-line" key={i}>
                      {l}
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="section-title">推理参数（api_v2）</div>
                  <Field label="切分方式 text_split_method">
                    <select value={v2.textSplitMethod} onChange={(e) => setV2({ textSplitMethod: e.target.value })}>
                      <option value="cut0">cut0 不切</option>
                      <option value="cut1">cut1 四句一切</option>
                      <option value="cut2">cut2 50 字一切</option>
                      <option value="cut3">cut3 按中文句号</option>
                      <option value="cut4">cut4 按英文句号</option>
                      <option value="cut5">cut5 按标点（推荐）</option>
                    </select>
                  </Field>
                  <Field label="batch_size" tip="显存充足可调大，长文本更快">
                    <Range
                      value={v2.batchSize}
                      min={1}
                      max={24}
                      step={1}
                      onChange={(x) => setV2({ batchSize: Math.round(x) })}
                      format={(x) => String(Math.round(x))}
                    />
                  </Field>
                  <Field label="batch_threshold">
                    <Range value={v2.batchThreshold} min={0.1} max={1} onChange={(x) => setV2({ batchThreshold: x })} />
                  </Field>
                  <Field label="repetition_penalty">
                    <Range
                      value={v2.repetitionPenalty}
                      min={0.8}
                      max={2}
                      onChange={(x) => setV2({ repetitionPenalty: x })}
                    />
                  </Field>
                  <Field label="片段间隔 fragment_interval（秒）">
                    <Range value={v2.fragmentInterval} min={0} max={1} onChange={(x) => setV2({ fragmentInterval: x })} />
                  </Field>
                  <Field label="sample_steps" tip="v3 / v4 扩散步数，越大越精细也越慢">
                    <Seg
                      value={String(v2.sampleSteps)}
                      onChange={(x) => setV2({ sampleSteps: parseInt(x, 10) })}
                      options={[
                        { value: '4', label: '4' },
                        { value: '8', label: '8' },
                        { value: '16', label: '16' },
                        { value: '32', label: '32' }
                      ]}
                    />
                  </Field>
                  <Field label="随机种子 seed" tip="-1 为随机">
                    <input
                      type="number"
                      value={v2.seed}
                      onChange={(e) => setV2({ seed: parseInt(e.target.value || '-1', 10) })}
                    />
                  </Field>
                  <SwitchRow title="split_bucket 分桶" on={v2.splitBucket} onChange={(x) => setV2({ splitBucket: x })} />
                  <SwitchRow title="parallel_infer 并行推理" on={v2.parallelInfer} onChange={(x) => setV2({ parallelInfer: x })} />
                  <SwitchRow
                    title="super_sampling 音频超采样"
                    desc="v4 可用，提升音质但更慢"
                    on={v2.superSampling}
                    onChange={(x) => setV2({ superSampling: x })}
                  />
                  <Field label="辅助参考音频" tip="每行一个绝对路径，用于融合多条参考音色">
                    <textarea
                      rows={2}
                      value={v2.auxRefAudioPaths}
                      onChange={(e) => setV2({ auxRefAudioPaths: e.target.value })}
                    />
                  </Field>

                  <div className="section-title">权重热切换</div>
                  <Field label="GPT 权重路径 (.ckpt)">
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input type="text" value={v2.gptWeights} onChange={(e) => setV2({ gptWeights: e.target.value })} />
                      <button
                        className="btn sm ghost"
                        onClick={async () => {
                          const r = await window.yuki.tts.setWeights({ cfg: tts, kind: 'gpt', path: v2.gptWeights })
                          toast(r.message, r.ok ? 'ok' : 'err')
                        }}
                      >
                        应用
                      </button>
                    </div>
                  </Field>
                  <Field label="SoVITS 权重路径 (.pth)">
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        type="text"
                        value={v2.sovitsWeights}
                        onChange={(e) => setV2({ sovitsWeights: e.target.value })}
                      />
                      <button
                        className="btn sm ghost"
                        onClick={async () => {
                          const r = await window.yuki.tts.setWeights({
                            cfg: tts,
                            kind: 'sovits',
                            path: v2.sovitsWeights
                          })
                          toast(r.message, r.ok ? 'ok' : 'err')
                        }}
                      >
                        应用
                      </button>
                    </div>
                  </Field>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
                    <button
                      className="btn sm ghost"
                      onClick={async () => {
                        const r = await window.yuki.tts.control({ cfg: tts, command: 'restart' })
                        toast(r.message, r.ok ? 'ok' : 'err')
                      }}
                    >
                      <Icon name="refresh" size={12} />
                      重启推理服务
                    </button>
                  </div>
                </>
              ) : null}

              <div className="section-title">合成速度与连贯度</div>
              <div className="kv-note" style={{ marginBottom: 12 }}>
                回复会被<b>实时断句</b>，每一句独立并发提交合成，第一句优先级最高；先到先播、严格按序。
                <br />
                <b>首句字数</b>越小，第一声越快；<b>最短片段</b>越大，越不容易出现
                「『你好？』先合成先播，剩下那句等半天」的割裂感。
                {tts.mode === 'legacy' ? (
                  <>
                    <br />
                    <b>提示：</b>旧版 <code>api.py</code> 不支持流式，做不到边合成边播；
                    换成新版 <code>api_v2.py</code> 并打开「边合成边播放」，延迟还能再降一截。
                  </>
                ) : null}
              </div>
              <Field label="速度预设" tip="一键套用一组参数，套用后仍可单独微调">
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {SPEED_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      className="btn sm ghost"
                      title={p.desc}
                      onClick={() => {
                        void patch({
                          tts: { ...tts, ...(p.tts as object), v2: { ...v2, ...(p.v2 || {}) } }
                        })
                        toast('已套用「' + p.label + '」：' + p.desc, 'ok')
                      }}
                    >
                      <Icon name="bolt" size={12} />
                      {p.label}
                    </button>
                  ))}
                </div>
              </Field>
              <Field label="首句触发字数" tip="越小越快出声">
                <Range
                  value={tts.firstSegmentChars}
                  min={4}
                  max={40}
                  step={1}
                  onChange={(v) => setTTS({ firstSegmentChars: Math.round(v) })}
                  format={(v) => Math.round(v) + ' 字'}
                />
              </Field>
              <Field
                label="最短合成片段"
                tip="除首句外，每段至少攒够这么多字才提交合成。调大更连贯，调小更快"
              >
                <Range
                  value={tts.minSegmentChars ?? 18}
                  min={6}
                  max={60}
                  step={1}
                  onChange={(v) => setTTS({ minSegmentChars: Math.round(v) })}
                  format={(v) => Math.round(v) + ' 字'}
                />
              </Field>
              <Field label="单句最大字数" tip="超过就硬切，避免一句话拖太久">
                <Range
                  value={tts.maxSegmentChars}
                  min={20}
                  max={160}
                  step={2}
                  onChange={(v) => setTTS({ maxSegmentChars: Math.round(v) })}
                  format={(v) => Math.round(v) + ' 字'}
                />
              </Field>
              <Field label="并发合成数">
                <Range
                  value={tts.concurrency}
                  min={1}
                  max={8}
                  step={1}
                  onChange={(v) => setTTS({ concurrency: Math.round(v) })}
                  format={(v) => String(Math.round(v))}
                />
              </Field>
              <Field label="超时 (秒)">
                <Range
                  value={tts.timeoutMs / 1000}
                  min={5}
                  max={180}
                  step={1}
                  onChange={(v) => setTTS({ timeoutMs: Math.round(v) * 1000 })}
                  format={(v) => Math.round(v) + 's'}
                />
              </Field>
              <SwitchRow
                title="启动时预热"
                desc="开机先合成一个短句，把模型推进显存，首句更快"
                on={tts.warmupOnStart}
                onChange={(v) => setTTS({ warmupOnStart: v })}
              />
              <SwitchRow
                title="磁盘缓存"
                desc={'相同文本与音色秒出。当前 ' + cache.count + ' 条 / ' + cache.sizeMB + ' MB'}
                on={tts.cacheEnabled}
                onChange={(v) => setTTS({ cacheEnabled: v })}
              />
              <div style={{ margin: '6px 0 14px' }}>
                <button
                  className="btn sm ghost"
                  onClick={async () => {
                    const r = await window.yuki.tts.clearCache()
                    setCache({ count: 0, sizeMB: 0 })
                    toast('已清空 ' + r.removed + ' 个缓存文件', 'ok')
                  }}
                >
                  <Icon name="trash" size={12} />
                  清空语音缓存
                </button>
              </div>

              <div className="section-title">朗读内容与播放</div>
              <SwitchRow
                title="自动播放"
                desc="回复生成时即时出声"
                on={tts.autoPlay}
                onChange={(v) => setTTS({ autoPlay: v })}
              />
              <SwitchRow
                title="跳过动作描写"
                desc="不朗读 *括在星号里* 的神态动作"
                on={tts.skipActions}
                onChange={(v) => setTTS({ skipActions: v })}
              />
              <SwitchRow
                title="跳过括号内心话"
                on={tts.skipParentheses}
                onChange={(v) => setTTS({ skipParentheses: v })}
              />
              <SwitchRow
                title="清理 Markdown 记号"
                on={tts.stripMarkdown}
                onChange={(v) => setTTS({ stripMarkdown: v })}
              />
              <Field label="音量">
                <Range
                  value={tts.volume}
                  min={0}
                  max={1.5}
                  onChange={(v) => {
                    setTTS({ volume: v })
                    audioBus.volume = v
                  }}
                />
              </Field>
              <Field label="语速（播放端）">
                <Range
                  value={tts.playbackRate}
                  min={0.6}
                  max={1.6}
                  onChange={(v) => {
                    setTTS({ playbackRate: v })
                    audioBus.rate = v
                  }}
                />
              </Field>

              <div className="section-title">高级（旧版 api.py 可能不支持）</div>
              <SwitchRow
                title="发送高级参数"
                desc="top_k / top_p / temperature / speed / cut_punc / inp_refs。最旧版本 api.py 不认这些字段，若报 400 请关闭"
                on={tts.sendAdvanced}
                onChange={(v) => setTTS({ sendAdvanced: v })}
              />
              {tts.sendAdvanced ? (
                <>
                  <Field label="语速 speed">
                    <Range value={activeVoice.speed} min={0.5} max={2} onChange={(v) => setVoice({ speed: v })} />
                  </Field>
                  <Field label="top_k">
                    <Range
                      value={activeVoice.topK}
                      min={1}
                      max={30}
                      step={1}
                      onChange={(v) => setVoice({ topK: Math.round(v) })}
                      format={(v) => String(Math.round(v))}
                    />
                  </Field>
                  <Field label="top_p">
                    <Range value={activeVoice.topP} min={0.1} max={1} onChange={(v) => setVoice({ topP: v })} />
                  </Field>
                  <Field label="temperature">
                    <Range
                      value={activeVoice.temperature}
                      min={0.1}
                      max={1.5}
                      onChange={(v) => setVoice({ temperature: v })}
                    />
                  </Field>
                  <Field label="切分符 cut_punc" tip="留空表示不传">
                    <input type="text" value={tts.cutPunc} onChange={(e) => setTTS({ cutPunc: e.target.value })} />
                  </Field>
                  <Field label="辅助参考音频 inp_refs" tip="每行一个绝对路径，音色融合（2025 起的 api.py 支持）">
                    <textarea rows={2} value={legacyAdv.inpRefs} onChange={(e) => setLegacy({ inpRefs: e.target.value })} />
                  </Field>
                  <Field label="sample_steps" tip="仅 v3 / v4 生效；更早版本会忽略">
                    <Seg
                      value={String(legacyAdv.sampleSteps)}
                      onChange={(x) => setLegacy({ sampleSteps: parseInt(x, 10) })}
                      options={[
                        { value: '4', label: '4' },
                        { value: '8', label: '8' },
                        { value: '16', label: '16' },
                        { value: '32', label: '32' },
                        { value: '64', label: '64' },
                        { value: '128', label: '128' }
                      ]}
                    />
                  </Field>
                  <SwitchRow
                    title="if_sr 音频超分"
                    desc="仅 v3 生效，24 kHz → 48 kHz"
                    on={legacyAdv.ifSr}
                    onChange={(v) => setLegacy({ ifSr: v })}
                  />
                  <div className="section-title">权重热切换（旧版 /set_model）</div>
                  <Field label="GPT 权重 (.ckpt)">
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input type="text" value={legacyAdv.gptWeights} onChange={(e) => setLegacy({ gptWeights: e.target.value })} />
                    </div>
                  </Field>
                  <Field label="SoVITS 权重 (.pth)">
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        type="text"
                        value={legacyAdv.sovitsWeights}
                        onChange={(e) => setLegacy({ sovitsWeights: e.target.value })}
                      />
                      <button
                        className="btn sm ghost"
                        onClick={async () => {
                          const r = await window.yuki.tts.setModel({
                            cfg: tts,
                            gpt: legacyAdv.gptWeights,
                            sovits: legacyAdv.sovitsWeights
                          })
                          toast(r.message, r.ok ? 'ok' : 'err')
                        }}
                      >
                        应用
                      </button>
                    </div>
                  </Field>
                </>
              ) : null}
            </>
          ) : null}

          {/* ------------------------------ Live2D ---------------------------- */}
          {sec === 'live2d' ? (
            <>
              <div className="section-title">模型</div>
              <Field label="全局模型" tip="角色可单独绑定，优先级更高">
                <select value={live2d.modelId} onChange={(e) => setL2D({ modelId: e.target.value })}>
                  <option value="">不显示</option>
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="旋转" tip="也可以用 Alt + 滚轮在舞台上直接转">
                <Range
                  value={live2d.rotation || 0}
                  min={-180}
                  max={180}
                  step={1}
                  onChange={(v) => setL2D({ rotation: Math.round(v) })}
                  format={(v) => Math.round(v) + '°'}
                />
              </Field>
              <SwitchRow
                title="在软件内显示"
                desc="聊天界面右侧的角色舞台"
                on={live2d.showInApp}
                onChange={(v) => setL2D({ showInApp: v })}
              />
              <SwitchRow
                title="Live2D 文字气泡"
                desc="在角色身边显示最新回复"
                on={!!live2d.bubbleEnabled}
                onChange={(v) => setL2D({ bubbleEnabled: v })}
              />
              {live2d.bubbleEnabled && <Field label="气泡位置">
                <select className="select" value={live2d.bubblePosition || 'top'} onChange={e => setL2D({ bubblePosition: e.target.value as typeof live2d.bubblePosition })}>
                  <option value="top">上方</option><option value="bottom">下方</option>
                  <option value="left">左侧</option><option value="right">右侧</option>
                </select>
              </Field>}
              <Field label="缩放">
                <Range
                  value={live2d.scale}
                  min={0.06}
                  max={3}
                  onChange={(v) => setL2D({ scale: v })}
                  format={(v) => Math.round(v * 100) + '%'}
                />
              </Field>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 14 }}>
                <Field label="水平位置">
                  <Range value={live2d.offsetX} min={-0.4} max={1.4} onChange={(v) => setL2D({ offsetX: v })} />
                </Field>
                <Field label="垂直位置">
                  <Range value={live2d.offsetY} min={-0.4} max={1.6} onChange={(v) => setL2D({ offsetY: v })} />
                </Field>
              </div>

              <div className="section-title">嘴型同步</div>
              <SwitchRow
                title="启用嘴型同步"
                desc="用合成语音的实时音量驱动嘴部参数。关闭后嘴部完全交还给模型自己的动作与表情曲线"
                on={live2d.lipSyncEnabled}
                onChange={(v) => setL2D({ lipSyncEnabled: v })}
              />
              <Field
                label="嘴型参数"
                tip={
                  stageParams.length
                    ? '可直接输入，也可以从当前模型的 ' + stageParams.length + ' 个参数里选'
                    : 'auto 会自动挑选；加载模型后会列出该模型真实拥有的参数'
                }
              >
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="text"
                    list="l2d-params"
                    value={live2d.mouthParam}
                    onChange={(e) => setL2D({ mouthParam: e.target.value })}
                  />
                  <datalist id="l2d-params">
                    <option value="auto" />
                    {stageParams
                      .filter((p) => /mouth/i.test(p))
                      .map((p) => (
                        <option key={p} value={p} />
                      ))}
                    {stageParams.length ? null : (
                      <>
                        <option value="ParamMouthOpenY" />
                        <option value="ParamMouthOpen" />
                        <option value="PARAM_MOUTH_OPEN_Y" />
                      </>
                    )}
                  </datalist>
                  <button className="btn sm ghost" onClick={() => setL2D({ mouthParam: 'auto' })}>
                    自动
                  </button>
                </div>
              </Field>
              <Field label="张嘴幅度" tip="放大或缩小口型开合">
                <Range
                  value={live2d.mouthGain}
                  min={0.2}
                  max={4}
                  onChange={(v) => setL2D({ mouthGain: v })}
                  format={(v) => 'x' + v.toFixed(2)}
                />
              </Field>
              <Field label="最大开口">
                <Range value={live2d.mouthMax} min={0.2} max={2} onChange={(v) => setL2D({ mouthMax: v })} />
              </Field>
              <Field label="平滑" tip="越大越柔和，越小越跟手">
                <Range value={live2d.mouthSmooth} min={0} max={0.9} onChange={(v) => setL2D({ mouthSmooth: v })} />
              </Field>
              <Field label="静音阈值" tip="低于该音量视为不说话">
                <Range
                  value={live2d.mouthThreshold}
                  min={0}
                  max={0.2}
                  step={0.002}
                  onChange={(v) => setL2D({ mouthThreshold: v })}
                  format={(v) => v.toFixed(3)}
                />
              </Field>

              <div className="section-title">追踪与动作</div>
              <Field label="追踪模式">
                <Seg<TrackMode>
                  value={live2d.trackMode}
                  onChange={(v) => setL2D({ trackMode: v })}
                  options={[
                    { value: 'none', label: '静止' },
                    { value: 'mouse', label: '鼠标追踪' },
                    { value: 'face', label: '面部追踪' }
                  ]}
                />
              </Field>
              <Field label="追踪强度">
                <Range value={live2d.trackStrength} min={0} max={2} onChange={(v) => setL2D({ trackStrength: v })} />
              </Field>
              {live2d.trackMode === 'face' ? (
                <SwitchRow
                  title="镜像画面"
                  desc="像照镜子一样跟随"
                  on={live2d.faceMirror}
                  onChange={(v) => setL2D({ faceMirror: v })}
                />
              ) : null}
              <SwitchRow title="自动眨眼" on={live2d.autoBlink} onChange={(v) => setL2D({ autoBlink: v })} />
              <SwitchRow title="呼吸起伏" on={live2d.breathing} onChange={(v) => setL2D({ breathing: v })} />
              <SwitchRow
                title="点击触发动作"
                desc="总开关：关掉后点模型完全没反应"
                on={live2d.tapMotionEnabled}
                onChange={(v) => setL2D({ tapMotionEnabled: v })}
              />
              <Field label="点击行为" tip={TAP_HINTS.find((t) => t.value === (live2d.tapBehavior ?? 'chat'))?.hint}>
                <Seg<TapBehavior>
                  value={(live2d.tapBehavior ?? 'chat') as TapBehavior}
                  onChange={(v) => setL2D({ tapBehavior: v })}
                  options={TAP_HINTS.map((t) => ({ value: t.value, label: t.label, icon: t.icon }))}
                />
              </Field>
              <div className="kv-note" style={{ marginBottom: 14 }}>
                点击模型的行为分四档：<b>关</b>（不响应）、<b>动作</b>（只播动作与模型自带音效，不打扰对话）、
                <b>台词</b>（播动作并说一句绑定台词，不进对话记录）、<b>AI 对话</b>（真的开口接话，会写进对话记录）。
                角色可以在角色编辑里单独覆盖这一项。
              </div>
              <Field label="待机动作组">
                <input
                  type="text"
                  value={live2d.idleMotionGroup}
                  onChange={(e) => setL2D({ idleMotionGroup: e.target.value })}
                />
              </Field>

              <div className="section-title">动作映射</div>
              <div className="kv-note" style={{ marginBottom: 10 }}>
                按台词内容自动触发动作与表情：文本里出现关键词就播对应动作。
                规则里的动作组留空时，会按「语义类型」从当前模型的动作里自动挑一个存在的
                （所以同一份规则在不同模型上都能用）。动作是**可打断**的——下一句命中时立刻切换，不用等播完。
              </div>
              <SwitchRow
                title="启用文本动作映射"
                desc="每合成出一句台词就按关键词切换动作与表情"
                on={live2d.autoMotionEnabled}
                onChange={(v) => setL2D({ autoMotionEnabled: v })}
              />
              {live2d.autoMotionEnabled ? (
                <>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                    <button
                      className="btn sm primary"
                      disabled={!stageMotions.length}
                      onClick={() => {
                        const rules = buildDefaultMap(stageMotions, stageExpressions)
                        setL2D({ motionMap: rules })
                        toast('已按当前模型生成 ' + rules.length + ' 条映射', 'ok')
                      }}
                    >
                      <Icon name="sparkles" size={12} />
                      从当前模型生成
                    </button>
                    <button
                      className="btn sm ghost"
                      onClick={() => {
                        setL2D({ motionMap: DEFAULT_RULES })
                        toast('已恢复内置默认规则', 'ok')
                      }}
                    >
                      <Icon name="reset" size={12} />
                      内置默认
                    </button>
                    <span style={{ fontSize: 11, color: 'var(--t3)', alignSelf: 'center' }}>
                      当前模型动作：{stageMotions.join(' / ') || '（未加载）'}
                    </span>
                  </div>
                  {(live2d.motionMap || []).map((r, i) => {
                    const list = live2d.motionMap || []
                    const set = (p: Partial<typeof r>): void => {
                      const next = [...list]
                      next[i] = { ...r, ...p }
                      setL2D({ motionMap: next })
                    }
                    return (
                      <div className="motion-map-row" key={r.id}>
                        <input
                          type="text"
                          value={r.keywords}
                          placeholder="关键词，逗号分隔"
                          onChange={(e) => set({ keywords: e.target.value })}
                        />
                        <select value={r.kind} onChange={(e) => set({ kind: e.target.value })}>
                          {Object.keys(KIND_GROUPS).map((k) => (
                            <option key={k} value={k}>
                              {k}
                            </option>
                          ))}
                        </select>
                        <select value={r.motion} onChange={(e) => set({ motion: e.target.value })}>
                          <option value="">动作（自动）</option>
                          {stageMotions.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                        <select value={r.expression} onChange={(e) => set({ expression: e.target.value })}>
                          <option value="">表情（自动）</option>
                          {stageExpressions.map((x) => (
                            <option key={x} value={x}>
                              {x}
                            </option>
                          ))}
                        </select>
                        <button
                          className={'chip' + (r.enabled ? ' on' : '')}
                          title="启用/停用这条规则"
                          onClick={() => set({ enabled: !r.enabled })}
                        >
                          <Icon name={r.enabled ? 'eye' : 'eyeOff'} size={12} />
                        </button>
                        <button
                          className="icon-btn danger"
                          title="删除"
                          onClick={() => setL2D({ motionMap: list.filter((x) => x.id !== r.id) })}
                        >
                          <Icon name="trash" size={13} />
                        </button>
                      </div>
                    )
                  })}
                  <button
                    className="btn sm ghost"
                    style={{ marginBottom: 14 }}
                    onClick={() =>
                      setL2D({
                        motionMap: [
                          ...(live2d.motionMap || []),
                          { id: uid('mm'), keywords: '', kind: 'happy', motion: '', expression: '', enabled: true }
                        ]
                      })
                    }
                  >
                    <Icon name="plus" size={12} />
                    添加规则
                  </button>
                </>
              ) : null}

              <div className="section-title">点击绑定</div>
              <div className="kv-note" style={{ marginBottom: 10 }}>
                命中区来自模型定义（常见 <code>Head</code> / <code>Body</code>）。可为每个区域指定动作组、表情、模型内音频文件（相对模型目录），
                以及一句会走 GPT-SoVITS 合成的<b>台词</b>。
                {curModel ? (
                  <>
                    <br />
                    当前模型命中区：<b>{curModel.hitAreas.join(' / ')}</b>；动作组：<b>{curModel.motions.join(' / ') || '无'}</b>
                  </>
                ) : null}
              </div>
              {live2d.bindings.map((b, i) => (
                <div className="binding-row" key={b.id}>
                  <select
                    value={b.hitArea}
                    onChange={(e) => {
                      const list = [...live2d.bindings]
                      list[i] = { ...b, hitArea: e.target.value }
                      setL2D({ bindings: list })
                    }}
                  >
                    <option value="">选择命中区</option>
                    {(curModel?.hitAreas ?? ['Head', 'Body']).map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                  <select
                    value={b.motionGroup}
                    onChange={(e) => {
                      const list = [...live2d.bindings]
                      list[i] = { ...b, motionGroup: e.target.value }
                      setL2D({ bindings: list })
                    }}
                  >
                    <option value="">不播动作</option>
                    {(curModel?.motions ?? []).map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  <select
                    value={b.expression}
                    onChange={(e) => {
                      const list = [...live2d.bindings]
                      list[i] = { ...b, expression: e.target.value }
                      setL2D({ bindings: list })
                    }}
                  >
                    <option value="">不换表情</option>
                    {(curModel?.expressions ?? []).map((x) => (
                      <option key={x} value={x}>
                        {x}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    placeholder="台词（走语音合成）"
                    value={b.line}
                    onChange={(e) => {
                      const list = [...live2d.bindings]
                      list[i] = { ...b, line: e.target.value }
                      setL2D({ bindings: list })
                    }}
                  />
                  <button
                    className="icon-btn danger"
                    onClick={() => setL2D({ bindings: live2d.bindings.filter((x) => x.id !== b.id) })}
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </div>
              ))}
              <button
                className="btn sm ghost"
                onClick={() =>
                  setL2D({
                    bindings: [
                      ...live2d.bindings,
                      { id: uid('b'), hitArea: 'Head', motionGroup: 'TapHead', expression: '', line: '', soundFile: '' }
                    ]
                  })
                }
              >
                <Icon name="plus" size={12} />
                添加绑定
              </button>
            </>
          ) : null}

          {/* ------------------------------ 桌宠 ------------------------------ */}
          {sec === 'pet' ? (
            <>
              <div className="section-title">桌面挂件</div>
              <div className="kv-note" style={{ marginBottom: 14 }}>
                开启后模型会渲染在<b>桌面最上层</b>，窗口全屏透明且默认鼠标穿透，只有指针落在模型身上才会接管。
                拖动移动、滚轮缩放、点击触发动作与语音，说话时会弹出气泡。
                <br />
                <b>两种模式都能直接操作模型</b>：<b>全屏覆盖层</b>里模型可以摆在桌面任意位置；
                <b>独立小窗</b>里画布是完全透明的，滚轮缩放的是模型本身、拖动搬的是模型，
                窗口会自动贴着模型（所以模型永远不会被透明画布裁掉）。
                <br />
                <b>随时可退出</b>：把鼠标移到<b>屏幕右上角</b>会弹出退出条；模型悬浮工具条最右也有电源键；
                任务栏托盘图标右键有「关闭桌面挂件」；快捷键 <code>Alt+Shift+Q</code> 强制关闭，
                <code>Alt+Shift+L</code> 显隐，<code>Alt+Shift+Y</code> 显隐主窗口，挂件获得焦点时按 <code>Esc</code> 也可退出。
              </div>
              <SwitchRow
                title="启用桌面挂件"
                on={live2d.petEnabled}
                onChange={async (v) => {
                  setL2D({ petEnabled: v })
                  await window.yuki.pet.enable(v)
                  audioBus.setPetBridge(v)
                }}
              />

              <Field
                label="窗口模式"
                tip={live2d.petWindowMode === 'window' ? '只占模型大小的小窗' : '全屏透明覆盖层'}
              >
                <Seg
                  value={live2d.petWindowMode ?? 'overlay'}
                  onChange={async (v) => {
                    setL2D({ petWindowMode: v as any })
                    await window.yuki.pet.recreate()
                  }}
                  options={[
                    { value: 'overlay', label: '全屏覆盖层', icon: 'grid' },
                    { value: 'window', label: '独立小窗', icon: 'hexagon' }
                  ]}
                />
              </Field>
              <div className="kv-note" style={{ marginBottom: 14 }}>
                <b>全屏覆盖层</b>：铺满整个屏幕的透明窗，模型可以在桌面任意位置自由摆放，非模型区域完全穿透。
                <br />
                <b>独立小窗</b>：窗口只有模型那么大，拖动模型 = 搬动窗口，滚轮 = 缩放窗口。占用更小，也不会盖住全屏。
              </div>

              <Field label="层级" tip={live2d.petLayer === 'desktop' ? '会被其它窗口遮挡' : '永远在最上层'}>
                <Seg
                  value={live2d.petLayer ?? 'top'}
                  onChange={(v) => {
                    setL2D({ petLayer: v as any })
                    window.yuki.pet.applyLayer(v as any)
                  }}
                  options={[
                    { value: 'top', label: '始终置顶', icon: 'pin' },
                    { value: 'desktop', label: '贴在桌面', icon: 'layers' }
                  ]}
                />
              </Field>
              <div className="kv-note" style={{ marginBottom: 14 }}>
                <b>始终置顶</b>：不管你打开网页还是别的软件，模型都压在最上面不会被挡住。
                配合下面的「完全鼠标穿透」可选是否让鼠标穿过模型：关闭穿透时可以拖拽模型、点击互动；开启穿透则纯观赏，点击会落到底下的窗口。
                <br />
                <b>贴在桌面</b>：模型待在桌面层，一旦你打开网页或软件窗口，模型就被盖住看不见了，只有回到桌面才会露出来。
              </div>

              {live2d.petWindowMode === 'window' ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 14 }}>
                  <Field label="小窗宽度">
                    <Range
                      value={live2d.petWinW}
                      min={140}
                      max={1200}
                      step={10}
                      onChange={(v) => {
                        setL2D({ petWinW: Math.round(v) })
                        window.yuki.pet.setWindowSize(Math.round(v), live2d.petWinH)
                      }}
                      format={(v) => Math.round(v) + 'px'}
                    />
                  </Field>
                  <Field label="小窗高度">
                    <Range
                      value={live2d.petWinH}
                      min={160}
                      max={1400}
                      step={10}
                      onChange={(v) => {
                        setL2D({ petWinH: Math.round(v) })
                        window.yuki.pet.setWindowSize(live2d.petWinW, Math.round(v))
                      }}
                      format={(v) => Math.round(v) + 'px'}
                    />
                  </Field>
                </div>
              ) : null}
              {live2d.petWindowMode === 'window' ? (
                <Field
                  label="模型缩放"
                  tip="小窗模式滚轮缩放的是模型本身，窗口会自动贴着模型变大变小"
                >
                  <Range
                    value={live2d.petWinScale ?? 1}
                    min={0.1}
                    max={4}
                    onChange={(v) => setL2D({ petWinScale: v })}
                    format={(v) => Math.round(v * 100) + '%'}
                  />
                </Field>
              ) : (
                <Field label="桌面缩放">
                  <Range
                    value={live2d.petScale}
                    min={0.06}
                    max={3}
                    onChange={(v) => setL2D({ petScale: v })}
                    format={(v) => Math.round(v * 100) + '%'}
                  />
                </Field>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 14 }}>
                <Field label="水平位置">
                  <Range value={live2d.petX} min={0} max={1} onChange={(v) => setL2D({ petX: v })} />
                </Field>
                <Field label="垂直位置">
                  <Range value={live2d.petY} min={0} max={1} onChange={(v) => setL2D({ petY: v })} />
                </Field>
              </div>
              <Field label="不透明度">
                <Range value={live2d.petOpacity} min={0.2} max={1} onChange={(v) => setL2D({ petOpacity: v })} />
              </Field>
              <SwitchRow
                title="锁定位置"
                desc="防止误拖动"
                on={live2d.petLocked}
                onChange={(v) => setL2D({ petLocked: v })}
              />
              <SwitchRow
                title="完全鼠标穿透"
                desc="开启后连模型也不响应点击，纯观赏"
                on={live2d.petClickThrough}
                onChange={(v) => setL2D({ petClickThrough: v })}
              />
              <SwitchRow
                title="显示悬浮工具条"
                on={live2d.petShowToolbar}
                onChange={(v) => setL2D({ petShowToolbar: v })}
              />
            </>
          ) : null}

          {/* ------------------------------ 语音输入 -------------------------- */}
          {sec === 'stt' ? (
            <>
              <div className="section-title">语音输入（说话代替打字）</div>
              <div className="kv-note" style={{ marginBottom: 14 }}>
                走任何 <b>OpenAI 兼容</b>的 <code>/audio/transcriptions</code> 接口：官方 Whisper、
                本地 <code>faster-whisper-server</code>、<code>whisper.cpp server</code>、以及各家兼容网关都可以。
                地址留空时复用「AI 接口」。不同域名、协议或端口的服务请独立填写密钥。录音在输入框左侧的麦克风按钮，点一下开始，再点一下结束并识别。
              </div>
              <SwitchRow title="启用语音输入" on={stt.enabled} onChange={(v) => setStt({ enabled: v })} />
              <Field label="服务地址" tip="留空 = 复用 AI 接口地址">
                <input
                  type="text"
                  value={stt.baseUrl}
                  placeholder={llm.baseUrl}
                  onChange={(e) => setStt({ baseUrl: e.target.value })}
                />
              </Field>
              <Field label="API Key" tip="留空时仅同源服务复用 AI 接口密钥">
                <input type="password" value={stt.apiKey} onChange={(e) => setStt({ apiKey: e.target.value })} />
              </Field>
              <Field label="识别模型">
                <input type="text" value={stt.model} onChange={(e) => setStt({ model: e.target.value })} />
              </Field>
              <Field label="语言" tip="留空为自动检测">
                <select value={stt.language} onChange={(e) => setStt({ language: e.target.value })}>
                  <option value="">自动</option>
                  <option value="zh">中文</option>
                  <option value="en">English</option>
                  <option value="ja">日本語</option>
                </select>
              </Field>
              <Field label="识别提示词" tip="给模型的专有名词提示，可留空">
                <input type="text" value={stt.prompt} onChange={(e) => setStt({ prompt: e.target.value })} />
              </Field>
              <SwitchRow
                title="识别完直接发送"
                desc="关闭则把结果填进输入框，你可以先改再发"
                on={stt.autoSend}
                onChange={(v) => setStt({ autoSend: v })}
              />
            </>
          ) : null}

          {/* ------------------------------ 陪伴与记忆 ------------------------ */}
          {sec === 'companion' ? (
            <>
              <div className="section-title">主动陪伴</div>
              <div className="kv-note" style={{ marginBottom: 14 }}>
                让角色不只是「你问她答」：安静久了会自己找话说，整点会提一句时间，久别重逢会先打招呼。
                这些话会正常进入对话记录，也会走语音合成，桌面挂件上还会弹气泡。
              </div>
              <SwitchRow
                title="空闲主动搭话"
                desc="你一段时间没动静时，她会自己开个话题"
                on={companion.idleChatEnabled}
                onChange={(v) => setCompanion({ idleChatEnabled: v })}
              />
              <Field label="空闲多久开口">
                <Range
                  value={companion.idleMinutes}
                  min={1}
                  max={120}
                  step={1}
                  onChange={(v) => setCompanion({ idleMinutes: Math.round(v) })}
                  format={(v) => Math.round(v) + ' 分钟'}
                />
              </Field>
              <Field label="每小时最多几次" tip="防止话太多">
                <Range
                  value={companion.idleMaxPerHour}
                  min={1}
                  max={10}
                  step={1}
                  onChange={(v) => setCompanion({ idleMaxPerHour: Math.round(v) })}
                  format={(v) => Math.round(v) + ' 次'}
                />
              </Field>
              <SwitchRow
                title="仅在桌面挂件开启时搭话"
                on={companion.idleOnlyWithPet}
                onChange={(v) => setCompanion({ idleOnlyWithPet: v })}
              />
              <SwitchRow
                title="整点报时"
                desc="每到整点用她自己的方式提一句"
                on={companion.hourlyChime}
                onChange={(v) => setCompanion({ hourlyChime: v })}
              />
              <SwitchRow
                title="启动时打招呼"
                desc="距上次对话超过 30 分钟才触发"
                on={companion.greetOnLaunch}
                onChange={(v) => setCompanion({ greetOnLaunch: v })}
              />
              <div className="kv-note" style={{ marginBottom: 14 }}>
                「点击模型时是否和 AI 互动」已经统一到 <b>Live2D → 点击行为</b> 里（关 / 动作 / 台词 / AI 对话），
                每个角色还能在角色编辑里单独覆盖。
              </div>

              <div className="section-title">长对话记忆</div>
              <div className="kv-note" style={{ marginBottom: 14 }}>
                聊得久了上下文会超限。开启后会把早期对话<b>自动压缩成记忆笔记</b>（事实、约定、称呼、情绪、未完的话题），
                之后只带笔记 + 最近若干条，既省 token 又不会「失忆」。笔记跟着会话保存，导出对话时也会带上。
              </div>
              <SwitchRow title="启用自动记忆摘要" on={memory.enabled} onChange={(v) => setMemory({ enabled: v })} />
              <Field label="超过多少条开始压缩">
                <Range
                  value={memory.triggerMessages}
                  min={12}
                  max={200}
                  step={2}
                  onChange={(v) => setMemory({ triggerMessages: Math.round(v) })}
                  format={(v) => Math.round(v) + ' 条'}
                />
              </Field>
              <Field label="保留最近多少条原文">
                <Range
                  value={memory.keepRecent}
                  min={4}
                  max={60}
                  step={2}
                  onChange={(v) => setMemory({ keepRecent: Math.round(v) })}
                  format={(v) => Math.round(v) + ' 条'}
                />
              </Field>
              <Field label="笔记长度上限">
                <Range
                  value={memory.maxChars}
                  min={200}
                  max={2000}
                  step={50}
                  onChange={(v) => setMemory({ maxChars: Math.round(v) })}
                  format={(v) => Math.round(v) + ' 字'}
                />
              </Field>
            </>
          ) : null}

          {/* ------------------------------ 悬浮输入框 ------------------------ */}
          {sec === 'input' ? (
            <>
              <div className="section-title">悬浮输入框</div>
              <div className="kv-note" style={{ marginBottom: 14 }}>
                一个常驻桌面的小输入框：随时敲一句话直接发到对话里，不用切回主窗口。
                启用「独立小窗」渲染 Live2D 时最顺手，不启用 Live2D 也能单独用。
                <br />
                上面还有<b>剪贴板历史</b>（自动分类、可搜索、保持原格式）、
                <b>屏幕截图</b>（框选后自动复制，可贴到桌面）和<b>记事本</b>（可自定义路径与自动保存）。
              </div>
              <SwitchRow
                title="启用悬浮输入框"
                desc="开启后会常驻桌面；用下面的快捷键随时显隐"
                on={finput.enabled}
                onChange={async (v) => {
                  setInput({ enabled: v })
                  if (v) await window.yuki.input.show()
                  else await window.yuki.input.close()
                }}
              />
              <Field label="唤起 / 关闭快捷键" tip="点一下开始录制：直接按想用的组合键即可；下面还有常用预设">
                <ShortcutField value={finput.shortcut} onChange={(v) => setInput({ shortcut: v })} />
              </Field>
              <Field label="透明度">
                <Range value={finput.opacity} min={0.3} max={1} onChange={(v) => setInput({ opacity: v })} />
              </Field>
              <Field label="字号">
                <Range
                  value={finput.fontScale}
                  min={0.8}
                  max={1.6}
                  onChange={(v) => setInput({ fontScale: v })}
                  format={(v) => Math.round(v * 100) + '%'}
                />
              </Field>
              <Field label="字体" tip="点右侧按钮可以读取本机字体">
                <select value={finput.fontFamily} onChange={(e) => setInput({ fontFamily: e.target.value })}>
                  <option value="">跟随界面字体</option>
                  {['Microsoft YaHei', 'Microsoft YaHei UI', 'DengXian', 'SimSun', 'SimHei', 'KaiTi', 'FangSong',
                    'Source Han Sans SC', 'Noto Sans SC', 'HarmonyOS Sans SC', 'PingFang SC', 'Yu Gothic UI',
                    'Meiryo', 'JetBrains Mono', 'Consolas'].map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="外观风格">
                <Seg<FloatingStyle>
                  value={finput.style}
                  onChange={(v) => setInput({ style: v })}
                  options={[
                    { value: 'paper', label: '纸' },
                    { value: 'glass', label: '玻璃' },
                    { value: 'ink', label: '墨' },
                    { value: 'sakura', label: '樱' }
                  ]}
                />
              </Field>
              <SwitchRow
                title="永远固定在最上层"
                desc="不会被其它窗口遮挡（主窗口、浏览器都盖不住它）"
                on={finput.alwaysOnTop}
                onChange={(v) => setInput({ alwaysOnTop: v })}
              />
              <SwitchRow title="回车直接发送" on={finput.sendOnEnter} onChange={(v) => setInput({ sendOnEnter: v })} />

              <div className="section-title">剪贴板历史</div>
              <SwitchRow
                title="记录复制过的内容"
                desc="文字、链接、代码、图片与富文本会自动分类保存，可在悬浮输入框里搜索"
                on={finput.clipboardEnabled}
                onChange={(v) => setInput({ clipboardEnabled: v })}
              />
              <Field label="最多保留条数">
                <Range
                  value={finput.clipboardLimit}
                  min={50}
                  max={2000}
                  step={50}
                  onChange={(v) => setInput({ clipboardLimit: Math.round(v) })}
                  format={(v) => Math.round(v) + ' 条'}
                />
              </Field>
              <Field label="存储目录" tip="留空 = 数据目录下的 clipboard/">
                <input
                  type="text"
                  value={finput.clipboardDir}
                  placeholder="留空 = 数据目录 /clipboard"
                  onChange={(e) => setInput({ clipboardDir: e.target.value })}
                />
              </Field>

              <div className="section-title">截图与记事本</div>
              <Field label="截图保存目录" tip="留空 = 数据目录下的 shots/">
                <input
                  type="text"
                  value={finput.screenshotDir}
                  placeholder="留空 = 数据目录 /shots"
                  onChange={(e) => setInput({ screenshotDir: e.target.value })}
                />
              </Field>
              <Field
                label="销毁贴图快捷键"
                tip="贴图会一直浮在桌面上（含其它应用的置顶窗口），按这个快捷键销毁；留空 = 不注册"
              >
                <ShortcutField value={finput.stickerShortcut ?? ''} onChange={(v) => setInput({ stickerShortcut: v })} />
              </Field>
              <SwitchRow
                title="截图历史"
                desc="在悬浮输入框里回溯最近的截图，可以复制、贴到桌面、单张删除或一键清空"
                on={finput.shotHistoryEnabled !== false}
                onChange={(v) => setInput({ shotHistoryEnabled: v })}
              />
              {finput.shotHistoryEnabled !== false ? (
                <Field label="截图历史快捷键" tip="按下就弹出悬浮窗并切到截图历史">
                  <ShortcutField
                    value={finput.shotHistoryShortcut ?? ''}
                    onChange={(v) => setInput({ shotHistoryShortcut: v })}
                  />
                </Field>
              ) : null}
              <SwitchRow
                title="启用记事本"
                desc="开启后悬浮窗变成记事本：左边编辑、右边和 AI 对话改文本"
                on={finput.notepadEnabled}
                onChange={(v) => setInput({ notepadEnabled: v })}
              />
              <Field label="记事本格式" tip="HTML 模式支持粘贴带样式的富文本">
                <Seg<NoteFormat>
                  value={finput.notepadFormat || 'text'}
                  onChange={(v) => setInput({ notepadFormat: v })}
                  options={[
                    { value: 'text', label: '纯文本' },
                    { value: 'markdown', label: 'Markdown' },
                    { value: 'html', label: 'HTML' }
                  ]}
                />
              </Field>
              <Field label="记事本文件路径" tip="留空 = 数据目录下的 notes/note.txt">
                <input
                  type="text"
                  value={finput.notepadPath}
                  placeholder="留空 = 数据目录 /notes/note.txt"
                  onChange={(e) => setInput({ notepadPath: e.target.value })}
                />
              </Field>
              <SwitchRow
                title="记事本自动保存"
                desc="关闭后需要手动点保存按钮"
                on={finput.notepadAutoSave}
                onChange={(v) => setInput({ notepadAutoSave: v })}
              />
              <SwitchRow
                title="记事本固定在最上层"
                desc="配合悬浮输入框的「永远固定」一起用，随时可以记两笔"
                on={finput.notepadPin}
                onChange={(v) => {
                  setInput({ notepadPin: v, alwaysOnTop: v ? true : finput.alwaysOnTop })
                }}
              />
            </>
          ) : null}

          {/* --------------------- DeepSeek Harness ------------------------- */}
          {sec === 'dsh' ? (
            <>
              <div className="section-title">DeepSeek Harness 运行时</div>
              <div className="kv-note" style={{ marginBottom: 14 }}>
                YumeChat 可连接 DeepSeek Harness。请先在下方配置或安装智能体运行时：
                它能读写文件、跑命令、调用工具、派生子智能体，是「教学模式」生成 Manim 讲解脚本的执行核心。
                <br />
                运行时会装进你的<b>数据目录</b>，可以随时检查更新；也可以指向你自己的 dsh 仓库做开发调试。
              </div>

              <div className="dsh-status">
                <div className="ds-row">
                  <span className="ds-k">状态</span>
                  <span className={'ds-v' + (dshStatus?.available ? ' ok' : ' bad')}>
                    {dshStatus ? dshStatus.message : '检测中...'}
                  </span>
                </div>
                <div className="ds-row">
                  <span className="ds-k">来源</span>
                  <span className="ds-v">
                    {dshStatus?.source === 'custom'
                      ? '自定义目录'
                      : dshStatus?.source === 'dev'
                        ? '开发目录（当前 checkout）'
                        : dshStatus?.source === 'bundled'
                          ? '安装包内置'
                          : '在线更新（托管）'}{' '}
                    {dshStatus?.version ? 'v' + dshStatus.version : ''}
                  </span>
                </div>
                <div className="ds-row">
                  <span className="ds-k">Node</span>
                  <span className="ds-v">
                    {dshStatus?.nodeKind === 'electron' ? 'electron 内置 Node' : dshStatus?.nodePath}
                  </span>
                </div>
                <div className="ds-row">
                  <span className="ds-k">工作目录</span>
                  <span className="ds-v mono">{dshStatus?.workspace}</span>
                </div>
                <div className="ds-row">
                  <span className="ds-k">占用</span>
                  <span className="ds-v">{dshStatus?.sizeMB ? dshStatus.sizeMB + ' MB' : '—'}</span>
                </div>
              </div>

              <div style={{ margin: '14px 0 10px' }}>
                <HarnessUpdateCard />
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '0 0 14px' }}>
                <button
                  className="btn sm primary"
                  onClick={() => {
                    setAgent({ dshView: 'official' })
                    useApp.getState().setTab('agent')
                  }}
                >
                  <Icon name="grid" size={12} />
                  打开 Harness 官方界面
                </button>
                <button className="btn sm ghost" onClick={() => void window.yuki.dsh.openRoot()}>
                  <Icon name="folder" size={12} />
                  打开运行时目录
                </button>
                <button
                  className="btn sm ghost"
                  onClick={async () => {
                    const r = await window.yuki.dsh.chooseRepo()
                    if (!r.ok) {
                      toast(r.message || '该目录里没有找到 dsh 运行时', 'err')
                      return
                    }
                    setAgent({ dshPath: r.dir || '' })
                    toast('已切换到 ' + r.message, 'ok')
                    void refreshDsh()
                  }}
                >
                  <Icon name="folder" size={12} />
                  指定 dsh 目录
                </button>
                <button
                  className="btn sm ghost"
                  onClick={async () => {
                    await window.yuki.dsh.restart()
                    toast('运行时将在下次任务时重新启动', 'ok')
                    void refreshDsh()
                  }}
                >
                  <Icon name="power" size={12} />
                  重启运行时
                </button>
              </div>


              {dshLog.length ? (
                <div className="teach-log" style={{ height: 200, marginBottom: 14 }}>
                  {dshLog.map((l, i) => (
                    <div className="tl-line" key={i}>
                      {l}
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="section-title">运行时参数</div>
              <Field label="自定义 dsh 目录" tip="留空则用 YumeChat 托管的运行时">
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="text"
                    value={agent.dshPath || ''}
                    placeholder="例如 D:\\1deepseek harness\\deepseek-harness"
                    onChange={(e) => setAgent({ dshPath: e.target.value })}
                  />
                  <button className="btn sm ghost" onClick={() => void refreshDsh()}>
                    检测
                  </button>
                </div>
              </Field>
              <Field label="Profile" tip="默认 headless：纯核心，不挂 Web，不会和 DSH Web GUI 抢端口">
                <input type="text" value={agent.dshProfile} onChange={(e) => setAgent({ dshProfile: e.target.value })} />
              </Field>
              <Field label="Provider" tip="一般留空或填 deepseek-official；账号登录填 deepseek-account。deepseek-flash 这类是模型名，填在下面的「模型」栏">
                <input
                  type="text"
                  value={agent.dshProvider}
                  placeholder="例如 deepseek-official"
                  onChange={(e) => setAgent({ dshProvider: e.target.value })}
                />
              </Field>
              <Field label="模型" tip="留空用 DSH 自己的默认模型（都没配时用 deepseek-flash）">
                <input
                  type="text"
                  value={agent.dshModel}
                  placeholder="例如 deepseek-flash"
                  onChange={(e) => setAgent({ dshModel: e.target.value })}
                />
              </Field>
              <Field label="推理强度" tip="minimal / low / medium / high / max">
                <input
                  type="text"
                  value={agent.dshReasoningEffort}
                  placeholder="留空用模型默认"
                  onChange={(e) => setAgent({ dshReasoningEffort: e.target.value })}
                />
              </Field>
              <Field label="最大输出 Token">
                <Range
                  value={agent.dshMaxTokens}
                  min={1024}
                  max={131072}
                  step={1024}
                  onChange={(v) => setAgent({ dshMaxTokens: Math.round(v) })}
                  format={(v) => String(Math.round(v))}
                />
              </Field>
              <Field label="初始化超时" tip="冷启动要拉起整个运行时">
                <Range
                  value={agent.dshInitTimeoutMs / 1000}
                  min={10}
                  max={300}
                  step={5}
                  onChange={(v) => setAgent({ dshInitTimeoutMs: Math.round(v) * 1000 })}
                  format={(v) => Math.round(v) + 's'}
                />
              </Field>
              <Field label="单次任务超时">
                <Range
                  value={agent.dshRequestTimeoutMs / 60000}
                  min={1}
                  max={60}
                  step={1}
                  onChange={(v) => setAgent({ dshRequestTimeoutMs: Math.round(v) * 60000 })}
                  format={(v) => Math.round(v) + ' 分钟'}
                />
              </Field>
            </>
          ) : null}

          {/* ------------------------------ Skill 库 / 分镜 -------------------- */}
          {sec === 'skills' ? (
            <>
              <div className="section-title">Skill 库</div>
              <div className="kv-note" style={{ marginBottom: 14 }}>
                skill 是一份可复用的「做法说明」（SKILL.md 文件夹，Claude Code / DeepSeek Harness 通用格式）。
                <b>教学模式</b>用它决定讲法与动画配色，<b>漫剧分镜</b>用它决定怎么拆镜头、怎么写各视频模型的提示词。
                启用的 skill 会同步到内置 DeepSeek Harness，智能体也能自己按需加载。
              </div>
              <SkillManager />
              <div className="section-title" style={{ marginTop: 22 }}>
                漫剧分镜
              </div>
              <Field label="skill 内联字数上限" tip="每次生成会把所选 skill 的 SKILL.md 与 references 拼进提示词；超出部分按「SKILL.md 里提到的先放」截断">
                <Range
                  value={story.skillBudget / 1000}
                  min={10}
                  max={120}
                  step={5}
                  onChange={(v) => setStory({ skillBudget: Math.round(v) * 1000 })}
                  format={(v) => Math.round(v) + 'k 字'}
                />
              </Field>
              <Field label="直连模型最大输出" tip="分镜表 + 多条提示词很长，聊天用的 1024 token 远远不够">
                <Range
                  value={story.llmMaxTokens}
                  min={2048}
                  max={65536}
                  step={1024}
                  onChange={(v) => setStory({ llmMaxTokens: Math.round(v) })}
                  format={(v) => String(Math.round(v))}
                />
              </Field>
            </>
          ) : null}

          {/* ------------------------------ Manim ----------------------------- */}
          {sec === 'manim' ? (
            <>
              <div className="section-title">Manim 渲染环境</div>
              <div className="kv-note" style={{ marginBottom: 14 }}>
                教学模式用 Manim 把数学讲解渲染成动画视频。YumeChat 会在数据目录里建一个
                <b>独立虚拟环境</b>安装它，不动你系统里的 Python。
                <br />
                安装 LaTeX（MiKTeX）之后可以用 MathTex 渲染真正排版的公式；没有时脚本会自动改用文本与几何图形。
              </div>
              <div className="dsh-status">
                <div className="ds-row">
                  <span className="ds-k">状态</span>
                  <span className={'ds-v' + (manimEnv?.ok ? ' ok' : ' bad')}>
                    {manimEnv ? manimEnv.message : '检测中...'}
                  </span>
                </div>
                <div className="ds-row">
                  <span className="ds-k">Python</span>
                  <span className="ds-v mono">{manimEnv?.python || '—'}</span>
                </div>
                <div className="ds-row">
                  <span className="ds-k">ffmpeg</span>
                  <span className="ds-v">{manimEnv?.ffmpeg ? '已就绪' : '未找到'}</span>
                </div>
                <div className="ds-row">
                  <span className="ds-k">LaTeX</span>
                  <span className="ds-v">{manimEnv?.latex ? '已安装（可用公式排版）' : '未安装（公式走文本回退）'}</span>
                </div>
                <div className="ds-row">
                  <span className="ds-k">虚拟环境</span>
                  <span className="ds-v mono">{manimEnv?.venvDir}</span>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, margin: '14px 0' }}>
                <button className="btn sm primary" onClick={() => void installManimEnv()} disabled={dshBusy}>
                  <Icon name="download" size={12} />
                  {manimEnv?.ok ? '重装 / 升级 Manim' : '一键安装 Manim'}
                </button>
                <button className="btn sm ghost" onClick={() => void refreshManim()}>
                  <Icon name="refresh" size={12} />
                  重新检测
                </button>
              </div>
              <Field label="Python 路径" tip="留空自动探测 py -3.12 / venv">
                <input
                  type="text"
                  value={manim.pythonPath}
                  placeholder="例如 D:\\Python\\python.exe"
                  onChange={(e) => setManim({ pythonPath: e.target.value })}
                />
              </Field>
              <Field label="虚拟环境目录" tip="留空用数据目录下的 python-venv/manim">
                <input
                  type="text"
                  value={manim.venvDir}
                  onChange={(e) => setManim({ venvDir: e.target.value })}
                />
              </Field>
              <Field label="渲染质量">
                <Seg
                  value={manim.quality}
                  onChange={(v) => setManim({ quality: v as any })}
                  options={[
                    { value: 'low', label: '480p 草稿' },
                    { value: 'medium', label: '720p' },
                    { value: 'high', label: '1080p' },
                    { value: 'production', label: '4K' }
                  ]}
                />
              </Field>
              <Field label="帧率">
                <Seg
                  value={String(manim.fps)}
                  onChange={(v) => setManim({ fps: parseInt(v, 10) })}
                  options={[
                    { value: '15', label: '15' },
                    { value: '30', label: '30' },
                    { value: '60', label: '60' }
                  ]}
                />
              </Field>
              <Field label="渲染超时">
                <Range
                  value={manim.renderTimeoutMs / 60000}
                  min={1}
                  max={60}
                  step={1}
                  onChange={(v) => setManim({ renderTimeoutMs: Math.round(v) * 60000 })}
                  format={(v) => Math.round(v) + ' 分钟'}
                />
              </Field>
              <div className="section-title">讲解旁白</div>
              <div className="kv-note" style={{ marginBottom: 12 }}>
                教学视频的旁白可选两种引擎：<b>Edge 在线语音</b>免配置、开箱即用；
                <b>GPT-SoVITS</b> 用你本地服务与角色音色，需要先在「语音」里配好。
                <br />
                生成脚本时会自动配音，并把每段语音的实测时长写回动画节奏，保证声画同步。
              </div>
              <SwitchRow
                title="生成讲解时自动配音"
                desc="关闭后只渲染画面，不合成旁白"
                on={manim.narration}
                onChange={(v) => setManim({ narration: v })}
              />
              <Field label="旁白引擎">
                <Seg
                  value={manim.narrationEngine}
                  onChange={(v) => setManim({ narrationEngine: v as ManimConfig['narrationEngine'] })}
                  options={[
                    { value: 'edge', label: 'Edge 在线' },
                    { value: 'gpt-sovits', label: 'GPT-SoVITS' },
                    { value: 'inherit', label: '跟随聊天' }
                  ]}
                />
              </Field>
              {manim.narrationEngine === 'edge' ? (
                <Field label="Edge 音色" tip="微软 Edge 神经语音，中文音色都可用">
                  <select
                    value={manim.narrationEdgeVoice}
                    onChange={(e) => setManim({ narrationEdgeVoice: e.target.value })}
                  >
                    {(edgeVoices.length
                      ? edgeVoices.filter((v) => v.locale.startsWith('zh') || v.locale.startsWith('ja'))
                      : [{ name: '晓伊 · 少女', shortName: 'zh-CN-XiaoyiNeural', locale: 'zh-CN' }]
                    ).map((v) => (
                      <option key={v.shortName} value={v.shortName}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                </Field>
              ) : null}
              {manim.narrationEngine === 'gpt-sovits' ? (
                <Field label="讲解音色" tip="留空跟随当前角色；需要先在「语音」里配置 GPT-SoVITS 服务与参考音频">
                  <select
                    value={manim.narrationVoicePreset}
                    onChange={(e) => setManim({ narrationVoicePreset: e.target.value })}
                  >
                    <option value="">跟随当前角色</option>
                    {settings.voices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                </Field>
              ) : null}
              <SwitchRow
                title="用语音时长回填动画节奏"
                desc="按实测旁白时长调整每段画面停留，避免声画不同步"
                on={manim.syncTiming}
                onChange={(v) => setManim({ syncTiming: v })}
              />
              <SwitchRow
                title="播放时显示旁白字幕"
                desc="关闭后播放时只有语音、不显示字幕，旁白分段面板仍可折叠查看"
                on={manim.subtitles}
                onChange={(v) => setManim({ subtitles: v })}
              />
              <SwitchRow
                title="数学教练提示词"
                desc="开启后，生成脚本时会先讲「为什么想到这一步」、预测卡点、先直觉后数学；内容可在下方编辑"
                on={manim.coachPromptEnabled}
                onChange={(v) => setManim({ coachPromptEnabled: v })}
              />
              <Field label="教练提示词内容" tip="留空则不附加任何额外提示；只影响新生成的讲解">
                <textarea
                  rows={8}
                  value={manim.coachPrompt}
                  onChange={(e) => setManim({ coachPrompt: e.target.value })}
                />
              </Field>

              <div className="section-title">运行时按需下载</div>
              <SwitchRow
                title="首次使用时自动下载"
                desc="安装包不再内置 Python+Manim / LaTeX；开启后第一次用到会自动从下面的镜像下载（教学页会显示进度，可取消）"
                on={manim.runtimeAutoDownload !== false}
                onChange={(v) => setManim({ runtimeAutoDownload: v })}
              />
              <Field
                label="运行时镜像地址"
                tip="存放 manifest.json + python.zip + latex.zip 的目录地址，例如 https://your-host/yumechat-runtime；也可以用环境变量 YUKI_RUNTIME_MIRROR"
              >
                <input
                  type="text"
                  value={manim.runtimeMirror || ''}
                  placeholder="https://your-host/yumechat-runtime"
                  onChange={(e) => setManim({ runtimeMirror: e.target.value })}
                />
              </Field>
              <RuntimePanel />

              <div className="section-title">讲解风格与画面</div>
              <Field label="渲染方式" tip="Manim 适合数学（图形/公式最精细）；网页动画不依赖 Manim / LaTeX，任何科目都能出片">
                <select
                  value={manim.rendererMode}
                  onChange={(e) => setManim({ rendererMode: e.target.value as 'manim' | 'html' })}
                >
                  <option value="manim">Manim 数学动画</option>
                  <option value="html">网页动画（任意科目）</option>
                </select>
              </Field>
              <Field label="讲解风格 skill" tip="决定讲法与画面组织方式；鼠标悬浮在下拉项上可看说明">
                <select
                  value={manim.skillId || 'general'}
                  onChange={(e) => setManim({ skillId: e.target.value, htmlTheme: findSkill(e.target.value).theme })}
                >
                  {TEACH_SKILLS.map((s) => (
                    <option key={s.id} value={s.id} title={s.desc}>
                      {s.name} — {s.desc}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="画面样式" tip="网页动画的背景配色与配套字体；不选就是「默认深色」">
                <select value={manim.htmlTheme || 'default'} onChange={(e) => setManim({ htmlTheme: e.target.value })}>
                  {HTML_THEMES.map((t) => (
                    <option key={t.id} value={t.id} title={t.desc}>
                      {t.name} — {t.desc}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="讲解语言" tip="自动 = 中文讲解 + 外语例句用原文；日语 = 全片日语；中日混合 = 逐句自动切换音色">
                <select
                  value={manim.explainLanguage || 'auto'}
                  onChange={(e) => setManim({ explainLanguage: e.target.value as 'auto' | 'zh' | 'ja' | 'zh+ja' })}
                >
                  <option value="auto">自动判断</option>
                  <option value="zh">中文</option>
                  <option value="ja">日语</option>
                  <option value="zh+ja">中日混合</option>
                </select>
              </Field>
              <Field label="Edge 日语音色" tip="旁白里的日语用这个音色念；中文音色在上面的「讲解配音」处选">
                <input
                  type="text"
                  value={manim.narrationEdgeVoiceJa}
                  onChange={(e) => setManim({ narrationEdgeVoiceJa: e.target.value })}
                />
              </Field>
              <SwitchRow
                title="允许联网查找"
                desc="AI 遇到没把握的事实（最新事件、具体数据等）时，先调用 web_search 查证再写脚本"
                on={manim.webSearch !== false}
                onChange={(v) => setManim({ webSearch: v })}
              />
              <SwitchRow
                title="由 AI 自动决定视频时长"
                desc="关闭后可以在下面指定总分钟数，AI 会按这个时长安排每段的详略"
                on={(manim.durationMode || 'auto') === 'auto'}
                onChange={(v) => setManim({ durationMode: v ? 'auto' : 'custom' })}
              />
              {manim.durationMode === 'custom' ? (
                <Field label="总时长（分钟）" tip="按每秒约 4.5 个汉字估算，各段相加接近这个值">
                  <input
                    type="number"
                    min={1}
                    max={30}
                    step={0.5}
                    value={Math.round((manim.durationSeconds || 120) / 6) / 10}
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      if (Number.isFinite(v) && v > 0) setManim({ durationSeconds: Math.round(v * 60) })
                    }}
                  />
                </Field>
              ) : null}

              <div className="section-title">插件</div>
              <div className="kv-note" style={{ marginBottom: 12 }}>
                这里的插件走官方 <code>dsh plugin</code> 命令，装在 YumeChat 使用的
                <b> {dshProfile} </b>profile 里，和 DSH 本身的插件机制完全一致；装完点「重启运行时」生效。
                <br />
                profile 目录：<code>{dshProfileDir}</code>
              </div>
              <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                <input
                  type="text"
                  value={pluginInput}
                  placeholder="插件包名，例如 @icelily/dsh-gitbash-preset"
                  onChange={(e) => setPluginInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && pluginInput.trim()) void addPlugin(pluginInput.trim())
                  }}
                />
                <button className="btn sm primary" onClick={() => void addPlugin(pluginInput.trim())} disabled={dshBusy}>
                  <Icon name="plus" size={12} />
                  安装
                </button>
                <button className="btn sm ghost" title="刷新" onClick={() => void refreshPlugins()}>
                  <Icon name="refresh" size={12} />
                </button>
              </div>
              {plugins.length === 0 ? (
                <div className="empty-hint" style={{ padding: '14px 0' }}>还没有安装插件</div>
              ) : (
                plugins.map((p) => (
                  <div key={p} className="dsh-plugin-row">
                    <Icon name="cube" size={13} />
                    <span className="dp-name">{p}</span>
                    <button className="icon-btn sm danger" title="卸载" onClick={() => void removePlugin(p)}>
                      <Icon name="trash" size={12} />
                    </button>
                  </div>
                ))
              )}

              <SwitchRow
                title="保留生成的 scene.py"
                desc="方便你手动改完再渲染"
                on={manim.keepSources}
                onChange={(v) => setManim({ keepSources: v })}
              />
            </>
          ) : null}

          {/* ------------------------------ Agent ----------------------------- */}
          {sec === 'agent' ? (
            <>
              <div className="section-title">Agent 执行体</div>
              <div className="kv-note" style={{ marginBottom: 14 }}>
                开启后，AI 不只是聊天：它能在你指定的项目目录里<b>读文件、搜代码、改文件、跑命令</b>，
                像 Codex 一样把活干完，并把每一步和改动内容摊开给你看。
                <br />
                默认<b>每一步都要你确认</b>，且只在工作目录内操作；写入与执行命令都需要你显式打开。
              </div>
              <SwitchRow
                title="启用 Agent"
                desc="关闭后聊天界面不会出现「交给 Agent」入口，也不会执行任何工具"
                on={agent.enabled}
                onChange={(v) => setAgent({ enabled: v })}
              />
              <Field
                label="执行后端"
                tip={
                  agent.backend === 'codex'
                    ? '驱动本机安装的 Codex CLI（openai/codex）'
                    : agent.backend === 'dsh'
                      ? '内置完整的 DeepSeek Harness 运行时'
                      : '软件内置的工具循环，不依赖外部程序'
                }
              >
                <Seg<AgentBackend>
                  value={agent.backend || 'builtin'}
                  onChange={(v) => setAgent({ backend: v })}
                  options={[
                    { value: 'builtin', label: '内置' },
                    { value: 'dsh', label: 'DeepSeek Harness' },
                    { value: 'codex', label: 'Codex CLI' }
                  ]}
                />
              </Field>
              {agent.backend === 'dsh' ? (
                <div className="kv-note" style={{ marginBottom: 12 }}>
                  <b>DeepSeek Harness 已内置。</b>它在软件内部以 JSON-RPC 子进程运行（用的是不监听端口的 sdk profile），
                  <b>不会另开一个网页</b>；文件读写、命令执行、工具调用、子智能体、目标管理全都可用，插件也能装。
                  运行时的安装、更新与插件管理在 设置 → DeepSeek Harness 里。
                </div>
              ) : null}
              {agent.backend === 'codex' ? (
                <>
                  <div className="kv-note" style={{ marginBottom: 12 }}>
                    Codex 后端会直接调用你机器上的 <code>codex</code> 命令（<code>npm i -g @openai/codex</code>），
                    用它自己的模型与认证跑任务；本软件只负责把每一步、每处改动摊开给你看。
                    <br />
                    首次使用请先在终端里执行一次 <code>codex login</code> 完成登录。
                  </div>
                  <Field label="Codex 可执行文件" tip="留空自动在 PATH 里查找">
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        type="text"
                        value={agent.codexPath}
                        placeholder="留空 = 自动查找"
                        onChange={(e) => setAgent({ codexPath: e.target.value })}
                      />
                      <button
                        className="btn sm ghost"
                        onClick={async () => {
                          const r = await window.yuki.agent.probeCodex(agent)
                          toast(r.message, r.ok ? 'ok' : 'err')
                          if (r.ok && r.path) setAgent({ codexPath: agent.codexPath || r.path })
                        }}
                      >
                        <Icon name="target" size={12} />
                        检测
                      </button>
                    </div>
                  </Field>
                  <Field label="模型" tip="留空用 Codex 自己的配置">
                    <input
                      type="text"
                      value={agent.codexModel}
                      placeholder="例如 gpt-5-codex / o4-mini"
                      onChange={(e) => setAgent({ codexModel: e.target.value })}
                    />
                  </Field>
                  <Field label="沙箱级别" tip="workspace-write 只能改工作目录；danger-full-access 不限制">
                    <Seg
                      value={agent.codexSandbox || 'workspace-write'}
                      onChange={(v) => setAgent({ codexSandbox: v as typeof agent.codexSandbox })}
                      options={[
                        { value: 'read-only', label: '只读' },
                        { value: 'workspace-write', label: '可写工作目录' },
                        { value: 'danger-full-access', label: '完全不限制' }
                      ]}
                    />
                  </Field>
                  <Field label="额外参数" tip="按空格分隔，直接追加到 codex exec 后面">
                    <input
                      type="text"
                      value={agent.codexArgs}
                      placeholder="例如 --full-auto"
                      onChange={(e) => setAgent({ codexArgs: e.target.value })}
                    />
                  </Field>
                </>
              ) : null}
              <Field label="工作目录" tip="Agent 只能在这个目录里读写；留空则不可执行任何文件操作">
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="text"
                    value={agent.workspace}
                    placeholder="例如 E:\\projects\\my-app"
                    onChange={(e) => setAgent({ workspace: e.target.value })}
                  />
                  <button
                    className="btn sm ghost"
                    onClick={async () => {
                      const r = await window.yuki.agent.chooseWorkspace()
                      if (r) setAgent({ workspace: r })
                    }}
                  >
                    <Icon name="folder" size={12} />
                    选择
                  </button>
                </div>
              </Field>

              <div className="section-title">权限</div>
              <SwitchRow
                title="只读操作免确认"
                desc="读文件、列目录、搜索内容直接执行，不再逐条询问"
                on={agent.autoApproveRead}
                onChange={(v) => setAgent({ autoApproveRead: v })}
              />
              <SwitchRow
                title="允许写入与修改文件"
                desc="关闭时 Agent 只能读，不能动你的代码"
                on={agent.allowWrite}
                onChange={(v) => setAgent({ allowWrite: v })}
              />
              <SwitchRow
                title="允许执行命令"
                desc="在项目目录里运行 npm / git / 构建等命令，风险自负"
                on={agent.allowShell}
                onChange={(v) => setAgent({ allowShell: v })}
              />
              <SwitchRow
                title="每次工具调用都确认"
                desc="最安全；关掉后只读操作自动执行，写文件和命令仍需确认"
                on={agent.confirmEveryStep}
                onChange={(v) => setAgent({ confirmEveryStep: v })}
              />

              <div className="section-title">运行参数</div>
              <Field label="单任务最大步数" tip="防止跑飞，一次任务的工具调用上限">
                <Range
                  value={agent.maxSteps}
                  min={4}
                  max={80}
                  step={1}
                  onChange={(v) => setAgent({ maxSteps: Math.round(v) })}
                  format={(v) => Math.round(v) + ' 步'}
                />
              </Field>
              <Field label="命令超时">
                <Range
                  value={agent.shellTimeoutMs / 1000}
                  min={10}
                  max={600}
                  step={10}
                  onChange={(v) => setAgent({ shellTimeoutMs: Math.round(v) * 1000 })}
                  format={(v) => Math.round(v) + ' 秒'}
                />
              </Field>
              <Field label="Agent 使用的模型" tip="留空 = 复用「AI 接口」里的模型">
                <input
                  type="text"
                  value={agent.model}
                  placeholder={llm.model}
                  onChange={(e) => setAgent({ model: e.target.value })}
                />
              </Field>
              <Field label="追加系统提示" tip="比如「用中文回答」「不要动 public 目录」">
                <textarea rows={3} value={agent.systemExtra} onChange={(e) => setAgent({ systemExtra: e.target.value })} />
              </Field>
            </>
          ) : null}

          {/* ------------------------------ 数据与备份 ------------------------ */}
          {sec === 'data' ? (
            <>
              <div className="section-title">数据存储目录</div>
              <div className="kv-note" style={{ marginBottom: 14 }}>
                设置、角色、会话记录、Live2D 模型、头像壁纸、语音缓存全都放在这个目录里。
                可以换到<b>任意位置</b>（比如放到大容量盘或跟着 U 盘走），切换时可选择把现有数据一起搬过去。
                <b>切换后需要重启软件</b>才生效。
              </div>
              <Field label="当前目录">
                <div style={{ display: 'flex', gap: 8 }}>
                  <input type="text" readOnly value={dataInfo?.current || ''} />
                  <button className="btn sm ghost" onClick={() => void window.yuki.sys.openPath(dataInfo?.current || '')}>
                    <Icon name="folder" size={12} />
                    打开
                  </button>
                </div>
              </Field>
              {dataInfo ? (
                <div className="kv-note" style={{ marginBottom: 14 }}>
                  状态：{dataInfo.isCustom ? '自定义目录' : '默认目录'} · 合计 <b>{dataInfo.sizeMB} MB</b>
                  <br />
                  {dataInfo.items.map((i) => i.name + ' ' + i.sizeMB + 'MB').join(' · ') || '暂无数据'}
                  {dataInfo.isCustom ? (
                    <>
                      <br />
                      默认目录：<code>{dataInfo.defaultDir}</code>
                    </>
                  ) : null}
                </div>
              ) : null}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
                <button
                  className="btn sm primary"
                  onClick={async () => {
                    const dir = await window.yuki.data.choose()
                    if (!dir) return
                    const r = await window.yuki.data.set(dir, true)
                    toast(r.message, r.ok ? 'ok' : 'err')
                    if (r.ok) setDataInfo(await window.yuki.data.info())
                  }}
                >
                  <Icon name="folder" size={12} />
                  更换目录并迁移数据
                </button>
                <button
                  className="btn sm ghost"
                  onClick={async () => {
                    const dir = await window.yuki.data.choose()
                    if (!dir) return
                    const r = await window.yuki.data.set(dir, false)
                    toast(r.message, r.ok ? 'ok' : 'err')
                    if (r.ok) setDataInfo(await window.yuki.data.info())
                  }}
                >
                  仅切换目录（不迁移）
                </button>
                <button
                  className="btn sm ghost"
                  onClick={async () => {
                    const r = await window.yuki.data.reset()
                    toast(r.message, r.ok ? 'ok' : 'err')
                    setDataInfo(await window.yuki.data.info())
                  }}
                >
                  <Icon name="reset" size={12} />
                  恢复默认目录
                </button>
                <button className="btn sm danger" onClick={() => void window.yuki.sys.relaunch()}>
                  <Icon name="power" size={12} />
                  立即重启生效
                </button>
              </div>

              <div className="section-title">备份与恢复</div>
              <div className="kv-note" style={{ marginBottom: 12 }}>
                备份包含 API 密钥、聊天记录、模型与语音缓存。请妥善保管，切勿上传到 GitHub 或分享给他人。恢复时同名文件会被覆盖，建议先备份当前状态。
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  className="btn sm"
                  onClick={async () => {
                    toast('正在打包，模型较大时需要一会儿...', 'info')
                    const r = await window.yuki.data.backup()
                    if (r.canceled) return
                    toast(r.ok ? '已备份 ' + r.count + ' 个文件到 ' + r.path : '备份失败：' + r.error, r.ok ? 'ok' : 'err')
                  }}
                >
                  <Icon name="download" size={12} />
                  导出备份 zip
                </button>
                <button
                  className="btn sm"
                  onClick={async () => {
                    const r = await window.yuki.data.restore()
                    if (r.canceled) return
                    toast(
                      r.ok ? '已恢复 ' + r.count + ' 个文件，重启后生效' : '恢复失败：' + r.error,
                      r.ok ? 'ok' : 'err'
                    )
                  }}
                >
                  <Icon name="upload" size={12} />
                  从备份恢复
                </button>
              </div>

              <div className="section-title">启动</div>
              <SwitchRow
                title="开机自动启动"
                desc="登录系统后自动运行 YumeChat"
                on={autoLaunch}
                onChange={async (v) => {
                  await window.yuki.sys.setAutoLaunch(v)
                  setAutoLaunch(v)
                }}
              />
            </>
          ) : null}

          {/* ------------------------------ 关于 ------------------------------ */}
          {sec === 'about' ? (
            <>
              <div className="section-title">关于 YumeChat</div>
              <div className="kv-note">
                <b>【{about.producer || 'aib-abc'}】</b>
                <br />
                版本 <b>{about.version}</b>
                <br />
                Electron {about.electron} / Chromium {about.chrome} / Node {about.node}
                <br />
                数据目录：<code>{about.userData}</code>
                <br />
                <br />
                <b>快捷键</b>
                <br />
                Alt+Shift+L 显隐桌面挂件 · Alt+Shift+Q 关闭桌面挂件 · Alt+Shift+Y 显隐主窗口 · Ctrl+K 打开设置
                <br />
                桌面挂件还可以从<b>屏幕右上角热区</b>、模型悬浮工具条的电源键、<b>任务栏托盘图标</b>右键菜单退出。
                <br />
                <br />
                <b>Live2D 运行时</b>
                <br />
                Cubism Core 位于 <code>runtime/core/</code>，若模型加载失败请确认该目录存在
                <code> live2dcubismcore.min.js</code> 与 <code>live2d.min.js</code>。
                <br />
                面捕模型位于 <code>runtime/mediapipe/face_landmarker.task</code>。
              </div>
              <div style={{ marginTop: 14, display: 'flex', gap: 8 }}>
                <button className="btn sm ghost" onClick={() => void window.yuki.sys.openPath(about.userData)}>
                  <Icon name="folder" size={12} />
                  打开数据目录
                </button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </section>
  )
}

/**
 * 这些视图自身通过 zustand 订阅所需状态、不接 props。
 * App 会因为任何设置变化而重渲染，memo 之后它们不再被带着整棵树重渲染——
 * 切主题 / 改设置时的卡顿主要来自这里。
 */
export default React.memo(SettingsView)

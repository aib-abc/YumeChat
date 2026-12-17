import { create } from 'zustand'
import type { TeachProject } from '../../../shared/types'
import { audioBus } from '../lib/audioBus'

export interface TeachEnv {
  ok: boolean
  python: string
  source: string
  version: string
  ffmpeg: boolean
  latex: boolean
  message: string
  venvDir: string
  /** 教学模式的 AI 凭据来自哪个目录（一般是系统里的 ~/.dsh） */
  aiSource?: string
  aiFiles?: string[]
}

export interface TeachProgressMsg {
  projectId: string
  phase: TeachProject['status']
  message: string
  kind?: string
  percent?: number
}

interface TeachState {
  projects: TeachProject[]
  current: TeachProject | null
  env: TeachEnv | null
  busy: boolean
  progress: string[]
  percent: number
  playing: boolean
  currentSeg: number

  refresh: () => Promise<void>
  select: (id: string) => Promise<void>
  create: (question: string, brief: string) => Promise<void>
  remove: (id: string) => Promise<void>
  rename: (id: string, title: string) => Promise<void>
  generate: (brief?: string) => Promise<void>
  render: () => Promise<void>
  checkEnv: () => Promise<void>
  installManim: () => Promise<void>
  setPlaying: (v: boolean) => void
  setSeg: (i: number) => void
  saveScene: (code: string) => Promise<void>
  pushProgress: (p: TeachProgressMsg) => void
  pushLog: (line: string) => void
}

/**
 * 把生成 / 渲染的结果落到界面上：
 *  - IPC 在「项目不存在」时只返回 { ok:false, error }，以前直接 set({ current: undefined }) 把整页清空；
 *  - 生成要几分钟，用户中途切到别的项目时，不能用旧项目的结果把当前选中顶掉。
 */
let settle: (id: string, r: { ok?: boolean; project?: TeachProject | null; error?: string }) => void = () => undefined

export const useTeach = create<TeachState>((set, get) => {
  settle = (id, r) => {
    if (r?.project && get().current?.id === id) set({ current: r.project })
    if (r && r.ok === false && r.error) set((s) => ({ progress: [...s.progress, '失败：' + r.error] }))
  }
  return {
  projects: [],
  current: null,
  env: null,
  busy: false,
  progress: [],
  percent: 0,
  playing: false,
  currentSeg: -1,

  refresh: async () => {
    const list = await window.yuki.teach.list()
    set({ projects: list })
    const cur = get().current
    if (!cur && list.length) await get().select(list[0].id)
  },

  select: async (id) => {
    const p = await window.yuki.teach.get(id)
    audioBus.stop()
    set({ current: p, progress: [], percent: 0, currentSeg: -1, playing: false })
  },

  create: async (question, brief) => {
    const p = await window.yuki.teach.create(question, brief)
    set({ current: p, progress: [], percent: 0 })
    await get().refresh()
  },

  remove: async (id) => {
    const r = await window.yuki.teach.remove(id)
    if (!r || r.ok === false) {
      // 删除失败（多半是视频文件还被占用）：抛出去让界面提示
      throw new Error('删除失败：文件可能正在被播放占用，请先停止播放再试')
    }
    audioBus.stop()
    if (get().current?.id === id) set({ current: null })
    await get().refresh()
  },

  rename: async (id, title) => {
    const r = await window.yuki.teach.rename(id, title)
    if (!r?.ok) throw new Error('重命名失败')
    await get().refresh()
    if (get().current?.id === id) set({ current: await window.yuki.teach.get(id) })
  },

  generate: async (brief) => {
    const cur = get().current
    if (!cur) return
    set({ busy: true, progress: [], percent: 0 })
    try {
      const r = await window.yuki.teach.generate(cur.id, brief)
      settle(cur.id, r)
      await get().refresh()
    } catch (e: any) {
      set((s) => ({ progress: [...s.progress, '出错：' + String(e?.message || e)] }))
    } finally {
      set({ busy: false })
    }
  },

  render: async () => {
    const cur = get().current
    if (!cur) return
    set({ busy: true, progress: [], percent: 0 })
    try {
      const r = await window.yuki.teach.render(cur.id)
      settle(cur.id, r)
      await get().refresh()
    } catch (e: any) {
      set((s) => ({ progress: [...s.progress, '出错：' + String(e?.message || e)] }))
    } finally {
      set({ busy: false })
    }
  },

  checkEnv: async () => set({ env: await window.yuki.teach.env() }),

  installManim: async () => {
    set({ busy: true, progress: ['开始安装 Manim...'] })
    try {
      const r = await window.yuki.teach.installManim()
      set((s) => ({ progress: [...s.progress, r.message] }))
      await get().checkEnv()
    } finally {
      set({ busy: false })
    }
  },

  setPlaying: (v) => set({ playing: v }),
  setSeg: (i) => set({ currentSeg: i }),

  saveScene: async (code) => {
    const cur = get().current
    if (!cur) return
    await window.yuki.teach.writeScene(cur.id, code)
  },

  pushProgress: (p) => {
    if (get().current && p.projectId !== get().current!.id) return
    // phase 里还混着 warn / done / stopped 这类非状态值，只认真正的项目状态
    const STATUSES = ['draft', 'planning', 'scripting', 'voicing', 'rendering', 'ready', 'error']
    set((s) => ({
      progress: [...s.progress.slice(-260), p.message].filter(Boolean) as string[],
      percent: typeof p.percent === 'number' ? p.percent : s.percent,
      current:
        s.current && STATUSES.includes(String(p.phase)) ? { ...s.current, status: p.phase as TeachProject['status'] } : s.current
    }))
  },

  pushLog: (line) => set((s) => ({ progress: [...s.progress.slice(-260), line] }))
  }
})

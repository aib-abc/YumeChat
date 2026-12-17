import { create } from 'zustand'
import type { AgentConfig, AgentFileChange, AgentStep, AgentTask } from '../../../shared/types'
import { uid } from '../lib/emitter'
import { useApp } from './app'

interface Approval {
  taskId: string
  step: AgentStep
  tool: string
  args: Record<string, unknown>
  argsText: string
}

/** 权限预设：和 DeepSeek Harness Web 的三档一致 */
export type PermissionPreset = 'readonly' | 'workspace' | 'full'

export const PERMISSION_PRESETS: { id: PermissionPreset; label: string; desc: string }[] = [
  { id: 'readonly', label: '仅可查看', desc: '只读文件、搜索；不写文件、不执行命令' },
  { id: 'workspace', label: '工作区内修改', desc: '可以改工作区里的文件、执行命令；每次写入 / 执行前问你' },
  { id: 'full', label: '完全权限', desc: '写文件、执行命令都不再询问（请只在信任的项目里用）' }
]

export function presetOf(cfg: AgentConfig): PermissionPreset {
  if (!cfg.allowWrite && !cfg.allowShell) return 'readonly'
  if (cfg.allowWrite && cfg.allowShell && !cfg.confirmEveryStep && cfg.codexSandbox === 'danger-full-access') return 'full'
  return 'workspace'
}

export function applyPreset(cfg: AgentConfig, p: PermissionPreset): Partial<AgentConfig> {
  if (p === 'readonly') return { allowWrite: false, allowShell: false, autoApproveRead: true, confirmEveryStep: false, codexSandbox: 'read-only' }
  if (p === 'full') return { allowWrite: true, allowShell: true, autoApproveRead: true, confirmEveryStep: false, codexSandbox: 'danger-full-access' }
  return { allowWrite: true, allowShell: true, autoApproveRead: true, confirmEveryStep: false, codexSandbox: 'workspace-write' }
}

interface AgentState {
  /** 会话（一个会话里可以多轮追问） */
  tasks: AgentTask[]
  /** 当前会话；空 = 新会话草稿 */
  activeId: string
  running: boolean
  runningId: string
  approval: Approval | null
  question: string
  bound: boolean

  bind: () => void
  /** 发消息：有当前会话就是追问，没有就新建会话 */
  send: (prompt: string) => Promise<void>
  newSession: () => void
  abort: () => void
  approve: (ok: boolean) => void
  select: (id: string) => void
  remove: (id: string) => void
  rename: (id: string, title: string) => void
  clearAll: () => void
  active: () => AgentTask | null
}

const STORE_KEY = 'agent.sessions.v2'
const MAX_SAVED = 60

function load(): AgentTask[] {
  try {
    const raw = localStorage.getItem(STORE_KEY)
    const arr = raw ? (JSON.parse(raw) as AgentTask[]) : []
    // 上次没跑完就关了软件：标成中断，别永远显示「执行中」
    return Array.isArray(arr)
      ? arr.map((t) => (t.status === 'running' || t.status === 'waiting' ? { ...t, status: 'aborted' as const } : t))
      : []
  } catch {
    return []
  }
}

let saveTimer: number | null = null
function save(tasks: AgentTask[]): void {
  if (saveTimer) window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    try {
      const slim = tasks.slice(0, MAX_SAVED).map((t) => ({
        ...t,
        steps: t.steps.slice(-200).map((s) => ({ ...s, detail: s.detail ? s.detail.slice(0, 4000) : s.detail })),
        changes: t.changes.map((c) => ({ ...c, diff: c.diff.slice(0, 20000) }))
      }))
      localStorage.setItem(STORE_KEY, JSON.stringify(slim))
    } catch {
      /* 存不下就算了：只是历史记录 */
    }
  }, 400)
}

function userStep(text: string): AgentStep {
  return { id: uid('s'), kind: 'user', title: '你', detail: text, at: Date.now() }
}

function newTask(prompt: string, workspace: string, characterId: string, backend: string): AgentTask {
  return {
    id: uid('t'),
    title: prompt.replace(/\s+/g, ' ').slice(0, 28) || '新会话',
    prompt,
    status: 'idle',
    steps: [userStep(prompt)],
    changes: [],
    summary: '',
    error: '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    workspace,
    characterId,
    backend
  } as AgentTask
}

/** 一个会话里的历史轮次：你说的话 + 每一轮的最终回复（发给后端当上下文） */
function historyOf(t: AgentTask): { role: string; content: string }[] {
  const out: { role: string; content: string }[] = []
  for (const s of t.steps) {
    if (s.kind === 'user') out.push({ role: 'user', content: s.detail || '' })
    else if (s.kind === 'done' && s.detail) out.push({ role: 'assistant', content: s.detail })
  }
  return out
}

export const useAgent = create<AgentState>((set, get) => {
  const patchTask = (id: string, p: Partial<AgentTask> | ((t: AgentTask) => Partial<AgentTask>)): void => {
    set((s) => {
      const tasks = s.tasks.map((t) => (t.id === id ? { ...t, ...(typeof p === 'function' ? p(t) : p), updatedAt: Date.now() } : t))
      save(tasks)
      return { tasks }
    })
  }
  const pushStep = (id: string, st: AgentStep): void =>
    patchTask(id, (t) => ({
      steps: t.steps.some((x) => x.id === st.id) ? t.steps.map((x) => (x.id === st.id ? st : x)) : [...t.steps, st]
    }))

  return {
    tasks: load(),
    activeId: '',
    running: false,
    runningId: '',
    approval: null,
    question: '',
    bound: false,

    bind: () => {
      if (get().bound) return
      set({ bound: true })
      window.yuki.agent.onEvent((e: any) => {
        const id: string = e?.taskId || get().runningId
        if (!id || !get().tasks.some((t) => t.id === id)) return
        switch (e?.type) {
          case 'status':
            patchTask(id, { status: 'running' })
            set({ running: true, runningId: id })
            break
          case 'step':
            pushStep(id, e.step as AgentStep)
            break
          case 'change': {
            const c: AgentFileChange = e.change
            patchTask(id, (t) => ({ changes: [...t.changes.filter((x) => x.path !== c.path), c] }))
            break
          }
          case 'approval':
            set({ approval: { taskId: id, step: e.step, tool: e.tool, args: e.args || {}, argsText: e.argsText || '' } })
            patchTask(id, { status: 'waiting' })
            break
          case 'approvalDone':
            set({ approval: null })
            patchTask(id, { status: 'running' })
            break
          case 'ask':
            set({ question: String(e.question || '') })
            break
          case 'dshSession': {
            // 记住 Harness 会话：同一个对话的追问沿用它
            const st = useApp.getState()
            const ag = st.settings.agent
            void st.patchSettings({ agent: { ...ag, dshSessionMap: { ...(ag.dshSessionMap || {}), [e.key]: e.sessionId } } })
            break
          }
          case 'done': {
            set({ running: false, runningId: '', approval: null })
            const summary = String(e.summary || '')
            patchTask(id, (t) => ({
              status: e.ok ? (e.waiting ? 'waiting' : 'done') : e.error === '已中断' ? 'aborted' : 'failed',
              summary,
              error: String(e.error || ''),
              steps: e.ok && summary
                ? [...t.steps, { id: uid('s'), kind: 'done', title: '回复', detail: summary, at: Date.now() } as AgentStep]
                : !e.ok && e.error
                  ? [...t.steps, { id: uid('s'), kind: 'error', title: e.error === '已中断' ? '已中断' : '出错了', detail: e.error === '已中断' ? '' : String(e.error), at: Date.now() } as AgentStep]
                  : t.steps
            }))
            if (e.ok && summary) {
              // 结果回灌到聊天里，这样对话记录里能看到 Agent 干了什么
              const st = useApp.getState()
              const sess = st.activeSession()
              if (sess) {
                const msg = { id: uid('m'), role: 'assistant' as const, content: '*放下手里的活，转头看你*\n' + summary, createdAt: Date.now() }
                const updated = { ...sess, messages: [...sess.messages, msg], updatedAt: Date.now() }
                useApp.setState({ sessions: st.sessions.map((s) => (s.id === sess.id ? updated : s)) })
                void window.yuki.store.saveSession(updated)
              }
            }
            break
          }
          default:
            break
        }
      })
    },

    send: async (prompt) => {
      const st = useApp.getState()
      const cfg = st.settings.agent
      const cur = get().active()
      // 有当前会话、且工作目录没换：追问；否则新建会话
      const follow = !!cur && cur.workspace === cfg.workspace
      let task: AgentTask
      if (follow && cur) {
        task = cur
        patchTask(cur.id, (t) => ({ steps: [...t.steps, userStep(prompt)], status: 'running', error: '' }))
      } else {
        task = newTask(prompt, cfg.workspace, st.settings.activeCharacterId, cfg.backend)
        set((s) => {
          const tasks = [task, ...s.tasks]
          save(tasks)
          return { tasks, activeId: task.id }
        })
      }
      set({ running: true, runningId: task.id, question: '', approval: null })
      const history = follow ? historyOf(get().tasks.find((t) => t.id === task.id) || task).slice(0, -1) : []
      const chatSess = st.activeSession()
      const chatHistory = follow
        ? []
        : (chatSess?.messages || [])
            .filter((m) => !m.pending && m.content.trim())
            .slice(-6)
            .map((m) => ({ role: m.role, content: m.content }))
      const r = await window.yuki.agent.start({
        taskId: task.id,
        prompt,
        history: [...chatHistory, ...history],
        cfg,
        llm: st.settings.llm,
        sessionKey: task.id
      })
      if (!r.ok) {
        set({ running: false, runningId: '' })
        patchTask(task.id, (t) => ({
          status: 'failed',
          error: r.error || '无法启动',
          steps: [...t.steps, { id: uid('s'), kind: 'error', title: '无法启动', detail: r.error || '', at: Date.now() } as AgentStep]
        }))
        useApp.getState().toast(r.error || '无法启动 Agent', 'err')
      }
    },

    newSession: () => set({ activeId: '', question: '' }),

    abort: () => {
      void window.yuki.agent.abort()
      set({ approval: null })
    },

    approve: (ok) => {
      void window.yuki.agent.approve(ok)
      set({ approval: null })
    },

    select: (id) => set({ activeId: id, question: '' }),

    remove: (id) =>
      set((s) => {
        const tasks = s.tasks.filter((t) => t.id !== id)
        save(tasks)
        return { tasks, activeId: s.activeId === id ? '' : s.activeId }
      }),

    rename: (id, title) => patchTask(id, { title: title.slice(0, 60) }),

    clearAll: () => {
      save([])
      set({ tasks: [], activeId: '', question: '', approval: null })
    },

    active: () => {
      const s = get()
      return s.tasks.find((t) => t.id === s.activeId) || null
    }
  }
})

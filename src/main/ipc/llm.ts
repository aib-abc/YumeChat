import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { LLMConfig } from '../../shared/types'
import { safeJson } from '../util'
// 走 Chromium 网络栈（系统代理 / 自己的 DNS）：Node 的 fetch 在只能走代理的网络里会直接 ENOTFOUND
import { netFetch } from '../net-dns'
import { openaiEndpoint } from '../../shared/audio'

interface ChatPayload {
  requestId: string
  config: LLMConfig
  messages: { role: string; content: string }[]
}

const controllers = new Map<string, AbortController>()

const endpoint = openaiEndpoint

function buildHeaders(cfg: LLMConfig): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream'
  }
  if (cfg.apiKey) h['Authorization'] = 'Bearer ' + cfg.apiKey
  const extra = safeJson<Record<string, string>>(cfg.extraHeaders || '{}', {})
  for (const [k, v] of Object.entries(extra)) if (typeof v === 'string') h[k] = v
  return h
}

function buildBody(payload: ChatPayload): Record<string, unknown> {
  const c = payload.config
  const body: Record<string, unknown> = {
    model: c.model,
    messages: payload.messages,
    stream: c.stream !== false,
    temperature: c.temperature,
    top_p: c.topP,
    presence_penalty: c.presencePenalty,
    frequency_penalty: c.frequencyPenalty
  }
  if (c.maxTokens > 0) body.max_tokens = c.maxTokens
  const extra = safeJson<Record<string, unknown>>(c.extraBody || '{}', {})
  for (const [k, v] of Object.entries(extra)) body[k] = v
  return body
}

export function registerLLMIpc(): void {
  ipcMain.handle('llm:chat', async (event: IpcMainInvokeEvent, payload: ChatPayload) => {
    const { requestId } = payload
    // 同一个 requestId 重复进入会互相覆盖 controller，导致谁都停不掉
    if (controllers.has(requestId)) return { ok: false, error: 'duplicate requestId' }
    const ctl = new AbortController()
    controllers.set(requestId, ctl)
    const send = (type: string, data: Record<string, unknown> = {}): void => {
      if (!event.sender.isDestroyed()) event.sender.send('llm:event', { requestId, type, ...data })
    }
    // 渲染进程没了就取消请求，避免主进程挂着一条永远不结束的流
    const onGone = (): void => ctl.abort()
    try {
      event.sender.once('destroyed', onGone)
    } catch {
      /* ignore */
    }
    // 兜底总超时：接口挂住时不能让界面一直显示「生成中」
    const totalMs = Math.max(60000, (payload.config.maxTokens || 1024) * 220)
    const deadline = setTimeout(() => ctl.abort(), totalMs)

    const started = Date.now()
    try {
      const res = await netFetch(endpoint(payload.config.baseUrl, '/chat/completions'), {
        method: 'POST',
        headers: buildHeaders(payload.config),
        body: JSON.stringify(buildBody(payload)),
        signal: ctl.signal
      })

      if (!res.ok) {
        const txt = await res.text().catch(() => '')
        send('error', { message: 'HTTP ' + res.status + ' ' + res.statusText + (txt ? ' :: ' + txt.slice(0, 600) : '') })
        return { ok: false }
      }

      // 非流式
      if (payload.config.stream === false) {
        const j = (await res.json()) as any
        const content = j?.choices?.[0]?.message?.content ?? ''
        if (content) send('delta', { delta: content })
        send('done', { ms: Date.now() - started, usage: j?.usage ?? null })
        return { ok: true }
      }

      if (!res.body) {
        send('error', { message: '响应没有可读流' })
        return { ok: false }
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder('utf-8')
      let buf = ''
      let usage: unknown = null

      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let idx: number
        while ((idx = buf.indexOf('\n')) >= 0) {
          const rawLine = buf.slice(0, idx).replace(/\r$/, '')
          buf = buf.slice(idx + 1)
          if (!rawLine) continue
          if (rawLine.startsWith(':')) continue
          if (!rawLine.startsWith('data:')) continue
          const data = rawLine.slice(5).trim()
          if (data === '[DONE]') continue
          let j: any
          try {
            j = JSON.parse(data)
          } catch {
            continue
          }
          if (j?.usage) usage = j.usage
          if (j?.error) {
            send('error', { message: typeof j.error === 'string' ? j.error : JSON.stringify(j.error).slice(0, 600) })
            continue
          }
          const delta = j?.choices?.[0]?.delta
          if (!delta) continue
          const reasoning = delta.reasoning_content ?? delta.reasoning
          if (typeof reasoning === 'string' && reasoning) send('reasoning', { delta: reasoning })
          if (typeof delta.content === 'string' && delta.content) send('delta', { delta: delta.content })
        }
      }
      send('done', { ms: Date.now() - started, usage })
      return { ok: true }
    } catch (e: any) {
      if (e?.name === 'AbortError') {
        send('aborted', {})
        return { ok: false, aborted: true }
      }
      send('error', { message: String(e?.message || e) })
      return { ok: false }
    } finally {
      clearTimeout(deadline)
      try {
        event.sender.off('destroyed', onGone)
      } catch {
        /* ignore */
      }
      // 只有自己还是当前 controller 时才删，避免删掉后来者的
      if (controllers.get(requestId) === ctl) controllers.delete(requestId)
    }
  })

  ipcMain.on('llm:abort', (_e, requestId: string) => {
    const c = controllers.get(requestId)
    if (c) {
      c.abort()
      controllers.delete(requestId)
    }
  })

  /** OpenAI 兼容的语音转写：POST /audio/transcriptions（multipart） */
  ipcMain.handle(
    'stt:transcribe',
    async (_e, args: { audio: Uint8Array; mime: string; stt: any; llm: LLMConfig }) => {
      const t0 = Date.now()
      try {
        const base = (args.stt?.baseUrl || '').trim() || args.llm.baseUrl
        // Never forward the chat credential to a different transcription service.
        const explicit = (args.stt?.apiKey || '').trim()
        let key = explicit
        if (!key && args.llm.baseUrl) {
          try {
            const origin = new URL(base).origin
            if (origin !== 'null' && origin === new URL(args.llm.baseUrl).origin) key = args.llm.apiKey
          } catch { /* independent STT service with an unconfigured chat endpoint */ }
        }
        const url = endpoint(base, '/audio/transcriptions')
        const ext = /ogg/i.test(args.mime) ? 'ogg' : /wav/i.test(args.mime) ? 'wav' : 'webm'
        const form = new FormData()
        form.append('file', new Blob([args.audio], { type: args.mime || 'audio/webm' }), 'speech.' + ext)
        form.append('model', args.stt?.model || 'whisper-1')
        if (args.stt?.language) form.append('language', args.stt.language)
        if (args.stt?.prompt) form.append('prompt', args.stt.prompt)
        form.append('response_format', 'json')
        const res = await fetch(url, {
          method: 'POST',
          headers: key ? { Authorization: 'Bearer ' + key } : undefined,
          body: form
        })
        const txt = await res.text()
        if (!res.ok) return { ok: false, text: '', ms: Date.now() - t0, error: 'HTTP ' + res.status + ' ' + txt.slice(0, 300) }
        let out = ''
        try {
          out = (JSON.parse(txt) as any)?.text ?? ''
        } catch {
          out = txt
        }
        return { ok: true, text: String(out || '').trim(), ms: Date.now() - t0 }
      } catch (e: any) {
        return { ok: false, text: '', ms: Date.now() - t0, error: String(e?.message || e) }
      }
    }
  )

  ipcMain.handle('llm:models', async (_e, cfg: LLMConfig) => {
    try {
      const res = await netFetch(endpoint(cfg.baseUrl, '/models'), {
        headers: cfg.apiKey ? { Authorization: 'Bearer ' + cfg.apiKey } : {}
      })
      if (!res.ok) return { ok: false, message: 'HTTP ' + res.status, models: [] as string[] }
      const j = (await res.json()) as any
      const arr: string[] = Array.isArray(j?.data)
        ? j.data.map((m: any) => String(m?.id ?? '')).filter(Boolean)
        : []
      arr.sort()
      return { ok: true, models: arr, message: '' }
    } catch (e: any) {
      return { ok: false, message: String(e?.message || e), models: [] as string[] }
    }
  })
}

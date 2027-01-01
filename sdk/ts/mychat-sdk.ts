/**
 * @mychat/sdk — zero-dependency TypeScript/JavaScript client for the my-chat external API (`/ext/v1`).
 *
 * Works on Node ≥ 18 (global fetch + web streams), modern browsers, Deno and Bun: only `fetch`,
 * `TextDecoder`, `AbortController` and (optionally) `WebSocket` are used. One file, no build step needed
 * (Node ≥ 22.6 can `import` it directly with type stripping; otherwise transpile with your bundler).
 *
 *   const client = new MychatClient({ baseUrl: 'http://127.0.0.1:52341', token: 'mcx_…' })
 *   await client.health()
 *   const { conversationId } = await client.createConversation({ title: 'From SDK' })
 *   const result = await client.chat(conversationId, 'Hello!')            // wait for the full reply
 *   for await (const ev of client.stream(conversationId, 'Stream it')) {  // SSE: delta | tool | done | error
 *     if (ev.event === 'delta') process.stdout.write(String(ev.data.text ?? ''))
 *   }
 *   for await (const ev of client.events()) console.log(ev.name, ev.payload) // app events (SSE)
 *
 * The external API is disabled by default: enable it in Settings → External API (or `extTokens.setConfig
 * {enabled:true}`), create a token with the scopes you need (`read|write|chat|admin`) and pass its base URL
 * `http://127.0.0.1:<port>`. Errors raise `MychatError { code, status, requestId, details }`.
 */

export type Scope = 'read' | 'write' | 'chat' | 'admin'

export interface MychatClientOptions {
  /** `http://127.0.0.1:<port>` (a trailing `/ext/v1` is optional and filled in automatically). */
  baseUrl: string
  /** Bearer token `mcx_…` (created via Settings → External API or `extTokens.createToken`). */
  token: string
  /** Custom fetch implementation (defaults to `globalThis.fetch`). */
  fetch?: typeof fetch
  /** Extra headers sent with every request. */
  headers?: Record<string, string>
  /** Default timeout for non-streaming requests in milliseconds (default 30 000). */
  timeoutMs?: number
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined | null>
  body?: unknown
  headers?: Record<string, string>
  idempotencyKey?: string
  timeoutMs?: number
  signal?: AbortSignal
}

export interface HealthResult {
  status: 'ok'
  version: string
  dshVersion: string
  uptimeMs: number
  service: string
}

export interface ModelInfo {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  inputModalities?: string[]
}

export interface ProviderModels {
  id: string
  name?: string
  models: ModelInfo[]
}

export interface ModelsResult {
  default: { provider: string; model: string } | null
  providers: ProviderModels[]
}

export interface Conversation {
  id: string
  title: string
  preset: string
  cwd?: string | null
  createdAt: string
  updatedAt: string
  running: boolean
  pinned?: boolean
  archived?: boolean
  project?: string | null
  messageCount?: number
  source?: string
  available?: boolean
}

export interface Message {
  id: string | null
  role: 'user' | 'assistant' | 'tool'
  text: string
  seq: number
  time: number | null
  type: string
  toolCallId?: string
  name?: string
}

export interface Page<T> {
  items: T[]
  nextCursor: string | null
}

export interface CreateConversationInput {
  title?: string
  preset?: string
  model?: { provider: string; model: string }
  cwd?: string
  metadata?: Record<string, unknown>
}

export interface SendMessageInput {
  text: string
  wait?: 'none' | 'done'
  timeoutMs?: number
}

export interface MessageResult {
  runId: string
  messageId: string | null
  status: 'accepted' | 'running' | 'completed' | 'failed' | 'cancelled' | 'timeout'
  text?: string
  replyMessageId?: string | null
  error?: { code: string; message: string }
}

export interface RunStreamEvent {
  event: 'delta' | 'tool' | 'error' | 'done' | string
  data: Record<string, any>
  id?: number
}

export interface AppEvent {
  name: string
  payload: Record<string, any>
  ts: number
  seq: number
}

export interface TokenRecord {
  id: string
  label: string
  scopes: Scope[]
  prefix: string
  createdAt: string
  lastUsedAt: string | null
  requestCount: number
  revoked: boolean
  revokedAt: string | null
}

export interface SseMessage {
  event: string
  data: string
  id?: string
}

/** Error raised for HTTP error envelopes `{error:{code,message,requestId}}` and transport failures. */
export class MychatError extends Error {
  readonly code: string
  readonly status: number
  readonly requestId: string | null
  readonly details?: unknown

  constructor(code: string, message: string, status = 0, requestId: string | null = null, details?: unknown) {
    super(message)
    this.name = 'MychatError'
    this.code = code
    this.status = status
    this.requestId = requestId
    this.details = details
  }

  static async fromResponse(res: Response): Promise<MychatError> {
    const text = await res.text().catch(() => '')
    let parsed: any = null
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
    const err = parsed?.error
    if (err !== null && typeof err === 'object') {
      return new MychatError(String(err.code ?? 'http_error'), String(err.message ?? res.statusText), res.status, err.requestId ?? res.headers.get('x-request-id') ?? null, err.details)
    }
    return new MychatError(`http_${res.status}`, text.slice(0, 300) || res.statusText || `HTTP ${res.status}`, res.status, res.headers.get('x-request-id') ?? null)
  }
}

/**
 * Incremental SSE parser: feed decoded text chunks, receive complete messages `{event, data, id}`.
 * Exported for reuse/testing; handles `\n\n` and `\r\n\r\n` frame boundaries, `:` comments and multi-line `data:`.
 */
export function createSseParser(onMessage: (message: SseMessage) => void): { push: (chunk: string) => void; flush: () => void } {
  let buffer = ''
  let event = 'message'
  let id: string | undefined
  let dataLines: string[] = []
  const emit = (): void => {
    if (dataLines.length > 0) onMessage({ event, data: dataLines.join('\n'), ...(id === undefined ? {} : { id }) })
    event = 'message'
    dataLines = []
  }
  const handleLine = (line: string): void => {
    if (line === '') {
      emit()
      return
    }
    if (line.startsWith(':')) return
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') event = value
    else if (field === 'data') dataLines.push(value)
    else if (field === 'id') id = value
  }
  return {
    push(chunk: string): void {
      buffer += chunk
      for (;;) {
        const match = /\r?\n/.exec(buffer)
        if (match === null) break
        const line = buffer.slice(0, match.index)
        buffer = buffer.slice(match.index + match[0].length)
        handleLine(line)
      }
    },
    flush(): void {
      if (buffer.length > 0) {
        handleLine(buffer.replace(/\r$/, ''))
        buffer = ''
      }
      emit()
    },
  }
}

/** Parse a fetch `Response.body` stream as SSE messages. */
export async function* parseSseStream(body: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array> | null, signal?: AbortSignal): AsyncGenerator<SseMessage> {
  if (body === null || body === undefined) return
  const queue: SseMessage[] = []
  // `any` on purpose: the waker is reassigned from the consumer side while the pump closure reads it.
  let notify: any = null
  const parser = createSseParser((message) => {
    queue.push(message)
    if (notify !== null) {
      const fn = notify
      notify = null
      fn()
    }
  })
  const decoder = new TextDecoder()
  let done = false
  let failure: unknown = null
  const reader: ReadableStreamDefaultReader<Uint8Array> | null = typeof (body as any).getReader === 'function' ? (body as ReadableStream<Uint8Array>).getReader() : null
  const iterator: AsyncIterator<Uint8Array> | null = reader === null ? (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]() : null
  const pump = (async (): Promise<void> => {
    try {
      for (;;) {
        if (signal?.aborted) break
        const next: IteratorResult<Uint8Array> = reader !== null ? await reader.read() : await (iterator as AsyncIterator<Uint8Array>).next()
        if (next.done === true) break
        parser.push(decoder.decode(next.value as Uint8Array, { stream: true }))
      }
      parser.push(decoder.decode())
      parser.flush()
    } catch (error) {
      failure = error
    } finally {
      done = true
      if (notify !== null) {
        const fn = notify
        notify = null
        fn()
      }
    }
  })()
  try {
    for (;;) {
      while (queue.length > 0) yield queue.shift() as SseMessage
      if (done) {
        if (failure !== null) throw failure
        return
      }
      await new Promise<void>((resolve) => {
        notify = resolve
      })
    }
  } finally {
    try {
      if (reader !== null) await reader.cancel().catch(() => {})
      else if (iterator !== null && typeof iterator.return === 'function') await iterator.return()
    } catch {
      /* ignore */
    }
    await pump.catch(() => {})
  }
}

function joinUrl(base: string, path: string, query?: RequestOptions['query']): string {
  let url = base + (path.startsWith('/') ? path : '/' + path)
  const params: string[] = []
  if (query !== undefined) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue
      params.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(value)))
    }
  }
  if (params.length > 0) url += (url.includes('?') ? '&' : '?') + params.join('&')
  return url
}

const enc = (value: string): string => encodeURIComponent(value)

export class MychatClient {
  readonly baseUrl: string
  readonly token: string
  private readonly fetchImpl: typeof fetch
  private readonly headers: Record<string, string>
  private readonly timeoutMs: number

  constructor(options: MychatClientOptions) {
    if (typeof options?.baseUrl !== 'string' || options.baseUrl.length === 0) throw new MychatError('invalid_argument', 'baseUrl is required')
    if (typeof options?.token !== 'string' || options.token.length === 0) throw new MychatError('invalid_argument', 'token is required')
    let base = options.baseUrl.trim().replace(/\/+$/, '')
    if (!/\/ext\/v1$/.test(base)) base += '/ext/v1'
    this.baseUrl = base
    this.token = options.token.trim()
    const fetchFn = options.fetch ?? (globalThis as any).fetch
    if (typeof fetchFn !== 'function') throw new MychatError('invalid_argument', 'no fetch implementation available; pass options.fetch')
    this.fetchImpl = fetchFn.bind(globalThis)
    this.headers = { ...(options.headers ?? {}) }
    this.timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 30_000
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return { Authorization: `Bearer ${this.token}`, Accept: 'application/json', ...this.headers, ...(extra ?? {}) }
  }

  private async fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, outerSignal?: AbortSignal): Promise<Response> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    ;(timer as any).unref?.()
    const signals: AbortSignal[] = [controller.signal]
    if (outerSignal !== undefined) signals.push(outerSignal)
    const signal = typeof (AbortSignal as any).any === 'function' ? (AbortSignal as any).any(signals) : (outerSignal ?? controller.signal)
    try {
      return await this.fetchImpl(url, { ...init, signal })
    } catch (error: any) {
      if (outerSignal?.aborted === true) throw new MychatError('cancelled', 'request was aborted', 0)
      if (error?.name === 'AbortError' || controller.signal.aborted) throw new MychatError('timeout', `request timed out after ${timeoutMs} ms`, 0)
      throw new MychatError('network_error', String(error?.message ?? error), 0)
    } finally {
      clearTimeout(timer)
    }
  }

  /** Perform a JSON request; throws MychatError on non-2xx or transport failure. */
  async request<T = any>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const url = joinUrl(this.baseUrl, path, options.query)
    const headers = this.authHeaders(options.headers)
    let body: string | undefined
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(options.body)
    }
    if (options.idempotencyKey !== undefined) headers['Idempotency-Key'] = options.idempotencyKey
    const res = await this.fetchWithTimeout(url, { method, headers, ...(body === undefined ? {} : { body }) }, options.timeoutMs ?? this.timeoutMs, options.signal)
    if (!res.ok) throw await MychatError.fromResponse(res)
    const text = await res.text()
    if (text.length === 0) return undefined as unknown as T
    try {
      return JSON.parse(text) as T
    } catch {
      return text as unknown as T
    }
  }

  private async *sse(method: string, path: string, options: { body?: unknown; signal?: AbortSignal; timeoutMs?: number } = {}): AsyncGenerator<SseMessage> {
    const url = joinUrl(this.baseUrl, path)
    const headers = this.authHeaders({ Accept: 'text/event-stream', ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }) })
    // Streaming requests may legitimately stay open for minutes: only an explicit signal (or none) cancels them.
    const controller = new AbortController()
    const signals: AbortSignal[] = [controller.signal]
    if (options.signal !== undefined) signals.push(options.signal)
    const signal = typeof (AbortSignal as any).any === 'function' ? (AbortSignal as any).any(signals) : (options.signal ?? controller.signal)
    let res: Response
    try {
      res = await this.fetchImpl(url, { method, headers, ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }), signal })
    } catch (error: any) {
      if (options.signal?.aborted === true) throw new MychatError('cancelled', 'stream was aborted', 0)
      throw new MychatError('network_error', String(error?.message ?? error), 0)
    }
    if (!res.ok) throw await MychatError.fromResponse(res)
    try {
      for await (const message of parseSseStream(res.body as any, options.signal)) yield message
    } finally {
      try {
        controller.abort()
      } catch {
        /* ignore */
      }
    }
  }

  // ── system / models ─────────────────────────────────────────────────────────────────────────

  health(): Promise<HealthResult> {
    return this.request<HealthResult>('GET', '/health')
  }

  models(): Promise<ModelsResult> {
    return this.request<ModelsResult>('GET', '/models')
  }

  openapi(): Promise<Record<string, any>> {
    return this.request<Record<string, any>>('GET', '/openapi.json')
  }

  // ── conversations ───────────────────────────────────────────────────────────────────────────

  async listConversations(options: { limit?: number; cursor?: string } = {}): Promise<Page<Conversation>> {
    return this.request<Page<Conversation>>('GET', '/conversations', { query: { limit: options.limit, cursor: options.cursor } })
  }

  async createConversation(input: CreateConversationInput = {}): Promise<{ conversationId: string; conversation: Conversation }> {
    return this.request('POST', '/conversations', { body: input })
  }

  getConversation(conversationId: string): Promise<{ conversation: Conversation; messages: Message[] }> {
    return this.request('GET', `/conversations/${enc(conversationId)}`)
  }

  /**
   * Send a message. With `wait: 'done'` (default) the promise resolves when the turn finished and carries the
   * concatenated assistant text. Use `stream()` for incremental output.
   */
  sendMessage(conversationId: string, input: string | SendMessageInput, options: { signal?: AbortSignal; idempotencyKey?: string } = {}): Promise<MessageResult> {
    const payload: SendMessageInput = typeof input === 'string' ? { text: input, wait: 'done' } : { wait: 'done', ...input }
    const timeoutMs = (payload.timeoutMs ?? 60_000) + 15_000
    return this.request<MessageResult>('POST', `/conversations/${enc(conversationId)}/messages`, { body: payload, timeoutMs, signal: options.signal, idempotencyKey: options.idempotencyKey })
  }

  /** Convenience: `sendMessage(conversationId, { text })` returning the result object. */
  chat(conversationId: string, text: string, options: { timeoutMs?: number; signal?: AbortSignal; idempotencyKey?: string } = {}): Promise<MessageResult> {
    return this.sendMessage(conversationId, { text, wait: 'done', ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }) }, options)
  }

  /** Convenience: create a conversation, send `text`, return the final assistant text. */
  async ask(text: string, options: { title?: string; preset?: string; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<{ conversationId: string; result: MessageResult; text: string }> {
    const created = await this.createConversation({ ...(options.title === undefined ? {} : { title: options.title }), ...(options.preset === undefined ? {} : { preset: options.preset }) })
    const result = await this.chat(created.conversationId, text, options)
    return { conversationId: created.conversationId, result, text: String(result.text ?? '') }
  }

  /** Stream a turn over SSE (`POST /conversations/:id/messages` with `Accept: text/event-stream`). */
  async *stream(conversationId: string, text: string, options: { signal?: AbortSignal } = {}): AsyncGenerator<RunStreamEvent> {
    for await (const message of this.sse('POST', `/conversations/${enc(conversationId)}/messages`, { body: { text, wait: 'done' }, signal: options.signal })) {
      let data: Record<string, any> = {}
      try {
        data = JSON.parse(message.data)
      } catch {
        data = { raw: message.data }
      }
      yield { event: message.event, data, ...(message.id === undefined ? {} : { id: Number(message.id) }) }
    }
  }

  /** Replay / follow a run's buffered events (`GET /runs/:runId/events`, SSE). */
  async *runEvents(runId: string, options: { signal?: AbortSignal } = {}): AsyncGenerator<RunStreamEvent> {
    for await (const message of this.sse('GET', `/runs/${enc(runId)}/events`, { signal: options.signal })) {
      let data: Record<string, any> = {}
      try {
        data = JSON.parse(message.data)
      } catch {
        data = { raw: message.data }
      }
      yield { event: message.event, data, ...(message.id === undefined ? {} : { id: Number(message.id) }) }
    }
  }

  cancelConversation(conversationId: string): Promise<{ cancelled: boolean }> {
    return this.request('POST', `/conversations/${enc(conversationId)}/cancel`, { body: {} })
  }

  /** Subscribe to app events (`GET /events`, SSE): `task.completed`, `note.saved`, `session.finished`, … */
  async *events(options: { signal?: AbortSignal; filter?: string[] } = {}): AsyncGenerator<AppEvent> {
    const filter = options.filter === undefined ? null : new Set(options.filter)
    for await (const message of this.sse('GET', '/events', { signal: options.signal })) {
      if (message.event === 'ready') continue
      let payload: Record<string, any> = {}
      try {
        payload = JSON.parse(message.data)
      } catch {
        payload = {}
      }
      const ev: AppEvent = { name: String(payload.name ?? message.event), payload: payload.payload ?? {}, ts: Number(payload.ts ?? 0), seq: Number(payload.seq ?? 0) }
      if (filter !== null && !filter.has(ev.name)) continue
      yield ev
    }
  }

  // ── notes / tasks / workflows ──────────────────────────────────────────────────────────────

  listNotes(query: { q?: string; folder?: string; limit?: number; cursor?: string } = {}): Promise<{ items: any[]; nextCursor: string | null }> {
    return this.request('GET', '/notes', { query })
  }
  getNote(id: string): Promise<any> {
    return this.request('GET', `/notes/${enc(id)}`)
  }
  createNote(note: Record<string, unknown>): Promise<any> {
    return this.request('POST', '/notes', { body: note })
  }
  updateNote(id: string, patch: Record<string, unknown>): Promise<any> {
    return this.request('PATCH', `/notes/${enc(id)}`, { body: patch })
  }
  deleteNote(id: string): Promise<{ deleted: boolean; id: string }> {
    return this.request('DELETE', `/notes/${enc(id)}`)
  }

  listTasks(query: { status?: string; project?: string; limit?: number; cursor?: string } = {}): Promise<{ items: any[]; nextCursor: string | null }> {
    return this.request('GET', '/tasks', { query })
  }
  getTask(id: string): Promise<any> {
    return this.request('GET', `/tasks/${enc(id)}`)
  }
  createTask(task: Record<string, unknown>): Promise<any> {
    return this.request('POST', '/tasks', { body: task })
  }
  updateTask(id: string, patch: Record<string, unknown>): Promise<any> {
    return this.request('PATCH', `/tasks/${enc(id)}`, { body: patch })
  }
  completeTask(id: string, body: Record<string, unknown> = {}): Promise<any> {
    return this.request('POST', `/tasks/${enc(id)}/complete`, { body })
  }
  deleteTask(id: string): Promise<{ deleted: boolean; id: string }> {
    return this.request('DELETE', `/tasks/${enc(id)}`)
  }

  listWorkflows(): Promise<{ workflows: any[]; total: number }> {
    return this.request('GET', '/workflows')
  }
  runWorkflow(id: string, payload?: Record<string, unknown>): Promise<{ run: any }> {
    return this.request('POST', `/workflows/${enc(id)}/run`, { body: payload === undefined ? {} : { payload } })
  }

  // ── admin (token must carry the `admin` scope) ─────────────────────────────────────────────

  adminStatus(): Promise<Record<string, any>> {
    return this.request('GET', '/admin/status')
  }
  listTokens(): Promise<{ tokens: TokenRecord[]; total: number }> {
    return this.request('GET', '/admin/tokens')
  }
  createToken(input: { label?: string; scopes: Scope[] }): Promise<{ token: string; record: TokenRecord }> {
    return this.request('POST', '/admin/tokens', { body: input })
  }
  revokeToken(id: string): Promise<{ revoked: boolean; id: string; alreadyRevoked?: boolean }> {
    return this.request('DELETE', `/admin/tokens/${enc(id)}`)
  }
}

export default MychatClient

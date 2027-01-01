/**
 * @mychat/kernel-ext-api — the loopback HTTP/SSE/WebSocket server for `/ext/v1` (00-FREEZE FC-09, 03 §6.3).
 *
 * Only `node:*` imports (plus ./core and ./ws), so the package unit tests exercise the real server over
 * 127.0.0.1:0 with an in-memory store and a fake backend; `src/index.ts` supplies the DSH-backed store
 * (storage domain `mychat_ext`) and backend (DSH sessions, chat metadata, notes/todo/workflows services).
 *
 * Behaviour (frozen):
 *  - listens on 127.0.0.1:<OS-assigned port> only while enabled (default: disabled, no listener);
 *  - `Authorization: Bearer mcx_<43 base64url>` — only sha256(token) is stored; revoked = immediately invalid;
 *  - scopes `read | write | chat | admin` (health needs any valid token); `admin` is separate from `write`;
 *  - bodies ≤ 10 MB → 413 `payload_too_large`; sliding-window rate limit 60 req/min per token → 429;
 *  - browser requests (Origin header) are refused unless the origin is in `allowOrigins` AND the token is admin;
 *  - JSON errors `{error:{code,message,requestId}}`, `X-Request-Id` echoed, `Idempotency-Key` on POST (24 h);
 *  - `POST /conversations/:id/messages` streams SSE (`event: delta|tool|done|error`) on `Accept: text/event-stream`;
 *  - `GET /runs/:runId/events` replays a run's buffered events (10 min after finish);
 *  - `GET /events` upgrades to WebSocket (or `Accept: text/event-stream`) and fans out app events.
 */
import http from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import {
  CodedError,
  DEFAULT_RATE_LIMIT_PER_MIN,
  DEFAULT_WAIT_TIMEOUT_MS,
  EventBus,
  IdempotencyStore,
  MAX_BODY_BYTES,
  MAX_MESSAGE_CHARS,
  MAX_TOKENS,
  MAX_WAIT_TIMEOUT_MS,
  PACKAGE,
  ROUTES,
  RateLimiter,
  RunRegistry,
  VERSION,
  allowedMethods,
  corsDecision,
  defaultConfig,
  errorEnvelope,
  generateToken,
  hashToken,
  hasScope,
  isCodedError,
  isLoopbackAddress,
  isValidCursor,
  isValidTokenFormat,
  jsonSafe,
  matchRoute,
  newRequestId,
  newTokenId,
  normalizeConfig,
  normalizeLabel,
  normalizeScopes,
  openapiDocument,
  parseBearer,
  publicToken,
} from './core'
import type { ExtConfig, ExtStore, PublicTokenRecord, RunEvent, RunState, TokenRecord } from './core'
import { WsConnection, acceptKey, encodeFrame } from './ws'

// ── backend contract (implemented by ./backend.ts against DSH services) ──────────────────────────

export interface ExtConversation {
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

export interface ExtMessage {
  id: string | null
  role: 'user' | 'assistant' | 'tool'
  text: string
  seq: number
  time: number | null
  type: string
  toolCallId?: string
  name?: string
}

export interface ExtModel {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  inputModalities?: string[]
}

export interface ExtProviderModels {
  id: string
  name?: string
  models: ExtModel[]
}

export interface RunHooks {
  /** Publish a run event (`delta` / `tool` / `error`); ignored once the run finished. */
  emit: (event: 'delta' | 'tool' | 'error', data: Record<string, unknown>) => void
  /** Finish the run (`completed` / `failed` / `cancelled` / `timeout`); publishes the terminal `done` event. */
  finish: (status: 'completed' | 'failed' | 'cancelled' | 'timeout', data: Record<string, unknown>) => void
  /** Report the admitted user message id once it becomes visible in the session log (may arrive after admission). */
  userMessage?: (messageId: string) => void
  signal: AbortSignal
}

export interface ExtNotesResource {
  list(query: Record<string, unknown>): Promise<unknown> | unknown
  get(id: string): Promise<unknown> | unknown
  create(body: Record<string, unknown>): Promise<unknown> | unknown
  update(id: string, patch: Record<string, unknown>): Promise<unknown> | unknown
  /** `options.permanent === true` → kernel-notes `delete(id, true)` (hard delete); otherwise soft delete. */
  remove(id: string, options?: { permanent?: boolean }): Promise<unknown> | unknown
}

export interface ExtTasksResource extends ExtNotesResource {
  complete(id: string, body: Record<string, unknown>): Promise<unknown> | unknown
}

export interface ExtWorkflowsResource {
  list(): Promise<unknown> | unknown
  run(id: string, body: Record<string, unknown>): Promise<unknown> | unknown
}

export interface ExtBackend {
  listModels?(): Promise<{ default: { provider: string; model: string } | null; providers: ExtProviderModels[] }>
  listConversations?(query: { limit: number; cursor: string | null }): Promise<{ items: ExtConversation[]; nextCursor: string | null }>
  createConversation?(input: { title?: string; preset?: string; model?: { provider: string; model: string }; cwd?: string; metadata?: Record<string, unknown> }): Promise<ExtConversation>
  getConversation?(id: string): Promise<{ conversation: ExtConversation; messages: ExtMessage[] } | null>
  startRun?(input: { conversationId: string; runId: string; text: string; requestId: string; hooks: RunHooks }): Promise<{ messageId: string | null }>
  cancelRun?(conversationId: string): Promise<{ cancelled: boolean }>
  notes?: ExtNotesResource
  tasks?: ExtTasksResource
  workflows?: ExtWorkflowsResource
  diagnosticsStatus?(): Promise<unknown> | unknown
}

// ── small validators ─────────────────────────────────────────────────────────────────────────────

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

function requireString(value: unknown, field: string, opts: { max: number; min?: number; trim?: boolean }): string {
  if (typeof value !== 'string') throw new CodedError('invalid_argument', `${field} must be a string`)
  const text = opts.trim === false ? value : value.trim()
  if (text.length < (opts.min ?? 1)) throw new CodedError('invalid_argument', `${field} must not be empty`)
  if (text.length > opts.max) throw new CodedError('invalid_argument', `${field} must be at most ${opts.max} characters`)
  if (CONTROL_CHARS.test(text)) throw new CodedError('invalid_argument', `${field} must not contain control characters`)
  return text
}

function optionalString(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined
  return requireString(value, field, { max })
}

function validateIdParam(value: string, field = 'id'): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128 || CONTROL_CHARS.test(value)) {
    throw new CodedError('invalid_argument', `${field} is invalid`)
  }
  return value
}

function sanitizeRequestId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return /^[A-Za-z0-9._:-]{1,64}$/.test(trimmed) ? trimmed : null
}

function parseLimit(raw: unknown, fallback: number, max = 100): number {
  if (raw === undefined || raw === null || raw === '') return fallback
  const n = typeof raw === 'number' ? raw : Number(String(raw))
  if (!Number.isInteger(n) || n < 1 || n > max) throw new CodedError('invalid_argument', `limit must be an integer between 1 and ${max}`)
  return n
}

/** Origin pre-check (before authentication): the origin must be listed in allowOrigins; admin scope is verified after auth. */
function isListedOrigin(origin: string, config: ExtConfig): boolean {
  return config.allowOrigins.includes(origin.trim().toLowerCase())
}

function nowIso(now: number): string {
  return new Date(now).toISOString()
}

const SSE_HEADERS: Record<string, string> = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
}

// ── server ───────────────────────────────────────────────────────────────────────────────────────

export interface ExtServerOptions {
  backend: ExtBackend
  store: ExtStore
  clock?: () => number
  maxBodyBytes?: number
  dshVersion?: string
  /** Observe non-fatal errors (persistence touch failures, bad stored config). Never receives tokens. */
  onError?: (message: string) => void
}

export interface ExtState {
  enabled: boolean
  listening: boolean
  port: number | null
  baseUrl: string | null
  allowOrigins: string[]
  rateLimitPerMin: number
  tokenCount: number
  totalTokens: number
  uptimeMs: number
  version: string
  dshVersion: string
  service: string
}

interface SseEntry {
  res: ServerResponse
  close: () => void
}

type Query = Record<string, string>

export class ExtApiServer {
  private readonly backend: ExtBackend
  private readonly store: ExtStore
  private readonly clock: () => number
  private readonly maxBodyBytes: number
  private readonly dshVersion: string
  private readonly onError: (message: string) => void

  private config: ExtConfig = defaultConfig()
  private readonly byHash = new Map<string, TokenRecord>()
  private readonly byId = new Map<string, TokenRecord>()
  private readonly limiter = new RateLimiter(DEFAULT_RATE_LIMIT_PER_MIN)
  private readonly idempotency = new IdempotencyStore()
  private readonly runs = new RunRegistry()
  private readonly bus = new EventBus()
  private readonly openSse = new Set<SseEntry>()
  private readonly wsConns = new Set<WsConnection>()

  private server: http.Server | null = null
  private port: number | null = null
  private listening = false
  private startedAt: number | null = null
  private initPromise: Promise<void> | null = null
  private disposed = false

  constructor(options: ExtServerOptions) {
    this.backend = options.backend
    this.store = options.store
    this.clock = options.clock ?? (() => Date.now())
    this.maxBodyBytes = typeof options.maxBodyBytes === 'number' && options.maxBodyBytes > 0 ? Math.trunc(options.maxBodyBytes) : MAX_BODY_BYTES
    this.dshVersion = typeof options.dshVersion === 'string' && options.dshVersion.length > 0 ? options.dshVersion : 'unknown'
    this.onError = options.onError ?? (() => {})
  }

  // ── lifecycle ─────────────────────────────────────────────────────────────────────────────────

  /** Load persisted config/tokens (idempotent). Never listens by itself — call start()/applyConfig({enabled:true}). */
  init(): Promise<void> {
    if (this.initPromise === null) {
      this.initPromise = this.loadState().catch((error) => {
        this.initPromise = null
        throw error
      })
    }
    return this.initPromise
  }

  private async loadState(): Promise<void> {
    const loaded = await this.store.load()
    let config: ExtConfig
    try {
      config = normalizeConfig(undefined, { ...loaded.config, port: null })
    } catch (error) {
      this.onError(`stored mychat_ext.config was invalid and was reset to defaults: ${String((error as Error)?.message ?? error)}`)
      config = defaultConfig()
    }
    this.config = { ...config, port: null }
    this.limiter.setLimit(config.rateLimitPerMin)
    this.byHash.clear()
    this.byId.clear()
    for (const token of loaded.tokens ?? []) {
      if (typeof token?.id !== 'string' || typeof token?.hash !== 'string' || token.id.length === 0 || token.hash.length === 0) continue
      const record: TokenRecord = {
        id: token.id,
        label: typeof token.label === 'string' ? token.label : 'External token',
        scopes: Array.isArray(token.scopes) ? token.scopes.filter(scope => typeof scope === 'string') : [],
        hash: token.hash,
        prefix: typeof token.prefix === 'string' ? token.prefix : '',
        createdAt: typeof token.createdAt === 'string' ? token.createdAt : nowIso(this.clock()),
        lastUsedAt: typeof token.lastUsedAt === 'string' ? token.lastUsedAt : null,
        requestCount: typeof token.requestCount === 'number' ? token.requestCount : 0,
        revokedAt: typeof token.revokedAt === 'string' ? token.revokedAt : null,
      }
      this.byId.set(record.id, record)
      if (record.revokedAt === null) this.byHash.set(record.hash, record)
    }
  }

  private snapshotConfig(): ExtConfig {
    return { ...this.config, port: this.listening ? this.port : null }
  }

  /** Start listening on 127.0.0.1:<OS-assigned port>. Idempotent. */
  async start(): Promise<ExtState> {
    if (this.disposed) throw new CodedError('internal_error', 'ext api server was disposed')
    if (this.listening) return this.getState()
    await this.init()
    const server = http.createServer((req, res) => {
      void this.handle(req, res)
    })
    server.on('upgrade', (req, socket, head) => {
      try {
        this.handleUpgrade(req, socket as Duplex, head)
      } catch {
        try {
          ;(socket as Duplex).destroy()
        } catch {
          /* ignore */
        }
      }
    })
    server.on('clientError', (_error, socket) => {
      try {
        socket.destroy()
      } catch {
        /* ignore */
      }
    })
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => reject(error)
      server.once('error', onError)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', onError)
        resolve()
      })
    })
    const address = server.address()
    if (address === null || typeof address === 'string') {
      server.close()
      throw new CodedError('internal_error', 'listener did not return an IPv4 port')
    }
    this.server = server
    this.port = address.port
    this.listening = true
    this.config = { ...this.config, enabled: true, port: address.port }
    this.startedAt = this.clock()
    try {
      await this.store.saveConfig(this.snapshotConfig())
    } catch (error) {
      this.onError(`could not persist mychat_ext.config.port: ${String((error as Error)?.message ?? error)}`)
    }
    return this.getState()
  }

  /** Stop listening (closes SSE streams and WebSocket connections). Idempotent. */
  async stop(): Promise<ExtState> {
    this.closeClients()
    const server = this.server
    this.server = null
    this.listening = false
    const previousPort = this.port
    this.port = null
    this.config = { ...this.config, enabled: false, port: null }
    if (server !== null) {
      await new Promise<void>((resolve) => {
        try {
          server.close(() => resolve())
          ;(server as any).closeAllConnections?.()
        } catch {
          resolve()
        }
        const timer = setTimeout(resolve, 1500)
        timer.unref?.()
      })
    }
    this.startedAt = null
    try {
      await this.store.saveConfig(this.snapshotConfig())
    } catch (error) {
      this.onError(`could not persist mychat_ext.config after stop: ${String((error as Error)?.message ?? error)}`)
    }
    if (previousPort !== null) this.runs.prune(this.clock())
    return this.getState()
  }

  /** Persist a validated config patch and reconcile the listener (enable → listen; disable → stop). */
  async applyConfig(patch: unknown): Promise<ExtState> {
    if (this.disposed) throw new CodedError('internal_error', 'ext api server was disposed')
    await this.init()
    const next = normalizeConfig(patch, this.config)
    this.config = { ...next, port: this.listening ? this.port : null }
    this.limiter.setLimit(next.rateLimitPerMin)
    if (next.enabled && !this.listening) {
      await this.start()
    } else if (!next.enabled && this.listening) {
      await this.stop()
    } else {
      await this.store.saveConfig(this.snapshotConfig())
    }
    return this.getState()
  }

  private closeClients(): void {
    for (const entry of [...this.openSse]) {
      try {
        entry.close()
      } catch {
        /* ignore */
      }
    }
    this.openSse.clear()
    for (const conn of [...this.wsConns]) {
      try {
        conn.close(1001, 'server stopping')
      } catch {
        /* ignore */
      }
    }
    this.wsConns.clear()
  }

  /** Stop listening and release every resource. */
  async close(): Promise<void> {
    if (this.disposed) return
    await this.stop().catch(() => {})
    this.disposed = true
  }

  // ── state / token management (used by the `extTokens` Remote namespace) ────────────────────────

  getState(): ExtState {
    const now = this.clock()
    let active = 0
    for (const record of this.byId.values()) if (record.revokedAt === null || record.revokedAt === undefined) active += 1
    const port = this.listening ? this.port : null
    return {
      enabled: this.config.enabled,
      listening: this.listening,
      port,
      baseUrl: port === null ? null : `http://127.0.0.1:${port}`,
      allowOrigins: [...this.config.allowOrigins],
      rateLimitPerMin: this.config.rateLimitPerMin,
      tokenCount: active,
      totalTokens: this.byId.size,
      uptimeMs: this.startedAt === null ? 0 : Math.max(0, now - this.startedAt),
      version: VERSION,
      dshVersion: this.dshVersion,
      service: PACKAGE,
    }
  }

  async createToken(input: { label?: unknown; scopes?: unknown }): Promise<{ token: string; record: PublicTokenRecord }> {
    await this.init()
    const label = normalizeLabel(input?.label)
    const scopes = normalizeScopes(input?.scopes)
    let active = 0
    for (const record of this.byId.values()) if (record.revokedAt === null || record.revokedAt === undefined) active += 1
    if (active >= MAX_TOKENS) throw new CodedError('token_limit', `at most ${MAX_TOKENS} active tokens are allowed; revoke one first`, 409)
    const generated = generateToken()
    const record: TokenRecord = {
      id: newTokenId(),
      label,
      scopes,
      hash: generated.hash,
      prefix: generated.prefix,
      createdAt: nowIso(this.clock()),
      lastUsedAt: null,
      requestCount: 0,
      revokedAt: null,
    }
    await this.store.putToken({ ...record, scopes: [...record.scopes] })
    this.byId.set(record.id, record)
    this.byHash.set(record.hash, record)
    return { token: generated.token, record: publicToken(record) }
  }

  listTokens(): { tokens: PublicTokenRecord[]; total: number } {
    const tokens = [...this.byId.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)).map(publicToken)
    return { tokens, total: tokens.length }
  }

  async revokeToken(id: string): Promise<{ revoked: boolean; id: string; alreadyRevoked?: boolean }> {
    await this.init()
    const record = this.byId.get(typeof id === 'string' ? id : '')
    if (record === undefined) throw new CodedError('token_not_found', `token ${JSON.stringify(String(id))} does not exist`)
    this.byHash.delete(record.hash)
    if (record.revokedAt !== null && record.revokedAt !== undefined) return { revoked: true, id: record.id, alreadyRevoked: true }
    record.revokedAt = nowIso(this.clock())
    await this.store.updateToken(record.id, { revokedAt: record.revokedAt })
    return { revoked: true, id: record.id }
  }

  /** Publish an app event to `/ext/v1/events` subscribers (fed by `mychat/app-event` from the kernel). */
  publishEvent(name: string, payload: unknown): void {
    if (typeof name !== 'string' || name.length === 0 || name.length > 100 || CONTROL_CHARS.test(name)) return
    this.bus.publish(name, payload, this.clock())
  }

  // ── HTTP handling ─────────────────────────────────────────────────────────────────────────────

  private sendJson(res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>): void {
    if (res.headersSent || res.writableEnded) return
    const text = JSON.stringify(body === undefined ? null : body)
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      ...(headers ?? {}),
    })
    res.end(text)
  }

  private sendError(res: ServerResponse, requestId: string, error: unknown, extraHeaders?: Record<string, string>): void {
    if (res.headersSent || res.writableEnded) {
      try {
        res.end()
      } catch {
        /* ignore */
      }
      return
    }
    let code: string
    let message: string
    let status: number
    let details: Record<string, unknown> | undefined
    if (isCodedError(error)) {
      code = error.code
      message = error.message
      status = error.status
      details = error.details
    } else {
      code = 'internal_error'
      message = 'internal server error'
      status = 500
    }
    const text = JSON.stringify(errorEnvelope(code, message, requestId, details))
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      ...(extraHeaders ?? {}),
    })
    res.end(text)
  }

  private async readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    const maxBytes = this.maxBodyBytes
    const declared = Number(req.headers['content-length'])
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new CodedError('payload_too_large', `request body exceeds ${maxBytes} bytes`)
    }
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const chunks: Buffer[] = []
      let total = 0
      let done = false
      req.on('data', (chunk: Buffer | string) => {
        if (done) return
        const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
        total += buf.length
        if (total > maxBytes) {
          done = true
          reject(new CodedError('payload_too_large', `request body exceeds ${maxBytes} bytes`))
          return
        }
        chunks.push(buf)
      })
      req.on('end', () => {
        if (done) return
        done = true
        const text = Buffer.concat(chunks).toString('utf8').trim()
        if (text.length === 0) {
          resolve({})
          return
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(text)
        } catch (error) {
          reject(new CodedError('invalid_json', `malformed JSON body: ${String((error as Error)?.message ?? error).slice(0, 120)}`))
          return
        }
        if (!isPlainObject(parsed)) {
          reject(new CodedError('invalid_argument', 'JSON body must be an object'))
          return
        }
        resolve(parsed)
      })
      req.on('error', (error) => {
        if (done) return
        done = true
        reject(new CodedError('invalid_argument', `request stream error: ${String((error as Error)?.message ?? error).slice(0, 120)}`))
      })
    })
  }

  private touchToken(record: TokenRecord, now: number): void {
    record.lastUsedAt = nowIso(now)
    record.requestCount = (record.requestCount ?? 0) + 1
    const persist = this.store.updateToken(record.id, { lastUsedAt: record.lastUsedAt, requestCount: record.requestCount })
    void Promise.resolve(persist).catch((error) => {
      this.onError(`could not persist token usage: ${String((error as Error)?.message ?? error)}`)
    })
  }

  private authenticate(req: IncomingMessage): TokenRecord {
    const raw = parseBearer(req.headers.authorization)
    if (raw === null || !isValidTokenFormat(raw)) throw new CodedError('unauthorized', 'missing or malformed bearer token (expected Authorization: Bearer mcx_…)')
    const record = this.byHash.get(hashToken(raw))
    if (record === undefined || (record.revokedAt !== null && record.revokedAt !== undefined)) throw new CodedError('unauthorized', 'invalid or revoked token')
    return record
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const now = this.clock()
    const requestId = sanitizeRequestId(req.headers['x-request-id']) ?? newRequestId()
    try {
      res.setHeader('X-Request-Id', requestId)
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')

      // 1) loopback only
      if (!isLoopbackAddress(req.socket?.remoteAddress)) {
        throw new CodedError('forbidden_remote', 'only loopback clients (127.0.0.1 / ::1) may call the external API')
      }

      // 2) Origin pre-check (browser cross-site requests are refused before authentication)
      const originHeader = req.headers.origin
      const origin = typeof originHeader === 'string' && originHeader.length > 0 ? originHeader : undefined
      // (admin scope is verified after authentication: allowOrigins only lists candidate origins)
      if (origin !== undefined && !isListedOrigin(origin, this.config)) throw new CodedError('forbidden_origin', 'browser Origin is not allowed for this API')
      const method = String(req.method ?? 'GET').toUpperCase()
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const pathname = url.pathname

      if (method === 'OPTIONS') {
        if (origin === undefined) {
          res.writeHead(204)
          res.end()
          return
        }
        res.writeHead(204, {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, Idempotency-Key, X-Request-Id',
          'Access-Control-Max-Age': '600',
          Vary: 'Origin',
        })
        res.end()
        return
      }

      // 3) route
      const match = matchRoute(method, pathname)
      if (match === null) {
        const allowed = allowedMethods(pathname)
        if (allowed.length > 0) {
          throw Object.assign(new CodedError('method_not_allowed', `method ${method} is not allowed for ${pathname}`, 405, { allowed }), { headers: { Allow: allowed.join(', ') } })
        }
        throw new CodedError('not_found', `no such endpoint: ${method} ${pathname}`)
      }
      const { route, params } = match

      // 4) authentication
      let record: TokenRecord
      try {
        record = this.authenticate(req)
      } catch (error) {
        throw Object.assign(error as CodedError, { headers: { 'WWW-Authenticate': 'Bearer realm="mychat-ext-api"' } })
      }

      // 5) Origin decision with the token's scopes (admin token + listed origin → CORS)
      const decision = corsDecision(origin, this.config, record.scopes)
      if (!decision.allowed) throw new CodedError('forbidden_origin', 'browser Origin requires a listed allowOrigins entry and an admin-scoped token')
      if (decision.cors && origin !== undefined) {
        res.setHeader('Access-Control-Allow-Origin', origin)
        res.setHeader('Vary', 'Origin')
        res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id, X-RateLimit-Limit, X-RateLimit-Remaining, Retry-After')
      }

      // 6) rate limit (per token, sliding window)
      const rate = this.limiter.check(record.id, now)
      res.setHeader('X-RateLimit-Limit', String(rate.limit))
      res.setHeader('X-RateLimit-Remaining', String(rate.remaining))
      res.setHeader('X-RateLimit-Reset', String(Math.ceil(rate.resetAt / 1000)))
      if (!rate.allowed) {
        throw Object.assign(new CodedError('rate_limited', `rate limit exceeded (${rate.limit} requests per minute); retry in ${rate.retryAfterSec}s`), {
          headers: { 'Retry-After': String(rate.retryAfterSec) },
        })
      }

      // 7) scope
      if (!hasScope(record.scopes, route.scope)) {
        throw Object.assign(new CodedError('insufficient_scope', `token lacks the required scope "${route.scope}"`), {
          headers: { 'WWW-Authenticate': `Bearer error="insufficient_scope", scope="${route.scope}"` },
        })
      }

      this.touchToken(record, now)

      // 8) body for write methods
      const wantsBody = method === 'POST' || method === 'PATCH' || method === 'PUT'
      let body: Record<string, unknown> = {}
      if (wantsBody) {
        try {
          body = await this.readJsonBody(req)
        } catch (error) {
          if (isCodedError(error) && error.code === 'payload_too_large') {
            res.setHeader('Connection', 'close')
            this.sendError(res, requestId, error)
            res.once('finish', () => {
              try {
                req.socket?.destroy()
              } catch {
                /* ignore */
              }
            })
            return
          }
          throw error
        }
      }

      // 9) Idempotency-Key (POST only, 24 h, per token)
      let idemCacheKey: string | null = null
      if (method === 'POST') {
        const rawKey = req.headers['idempotency-key']
        if (typeof rawKey === 'string' && rawKey.length > 0) {
          if (!/^[\x21-\x7e]{1,255}$/.test(rawKey)) throw new CodedError('invalid_argument', 'Idempotency-Key must be 1..255 printable ASCII characters')
          idemCacheKey = `${record.id}:${rawKey}`
          const hit = this.idempotency.get(idemCacheKey, now)
          if (hit !== undefined) {
            this.sendJson(res, hit.status, hit.body, { 'Idempotent-Replayed': 'true' })
            return
          }
        }
      }

      const query: Query = {}
      for (const [key, value] of url.searchParams.entries()) query[key] = value

      const outcome = await this.dispatch(route.op, {
        req,
        res,
        method,
        pathname,
        params,
        query,
        body,
        record,
        requestId,
        now,
      })

      if (outcome !== null) {
        // `outcome === null` means the handler already wrote the response (SSE / stream).
        if (idemCacheKey !== null && outcome.status >= 200 && outcome.status < 300) this.idempotency.set(idemCacheKey, outcome.status, outcome.body, now)
        this.sendJson(res, outcome.status, outcome.body, outcome.headers)
      }
    } catch (error) {
      const headers = (error as { headers?: Record<string, string> } | null)?.headers
      this.sendError(res, requestId, error, headers)
    }
  }

  // ── operation dispatch ────────────────────────────────────────────────────────────────────────

  private async callBackend<T>(fn: () => Promise<T> | T): Promise<T> {
    try {
      return await fn()
    } catch (error) {
      if (isCodedError(error)) throw error
      const message = String((error as Error)?.message ?? error).slice(0, 500)
      throw new CodedError('upstream_error', `kernel service error: ${message}`)
    }
  }

  private requireBackend<K extends keyof ExtBackend>(key: K): NonNullable<ExtBackend[K]> {
    const value = this.backend[key]
    if (value === undefined || value === null) throw new CodedError('not_available', `${String(key)} is not available in this kernel`)
    return value as NonNullable<ExtBackend[K]>
  }

  private async dispatch(
    op: string,
    ctx: {
      req: IncomingMessage
      res: ServerResponse
      method: string
      pathname: string
      params: Record<string, string>
      query: Query
      body: Record<string, unknown>
      record: TokenRecord
      requestId: string
      now: number
    },
  ): Promise<{ status: number; body: unknown; headers?: Record<string, string> } | null> {
    const { res, params, query, body, requestId, now } = ctx
    switch (op) {
      case 'health': {
        const nowMs = this.clock()
        return {
          status: 200,
          body: { status: 'ok', version: VERSION, dshVersion: this.dshVersion, uptimeMs: this.startedAt === null ? 0 : Math.max(0, nowMs - this.startedAt), service: PACKAGE },
        }
      }
      case 'models': {
        const backend = this.requireBackend('listModels')
        const result = await this.callBackend(() => backend())
        const providers = Array.isArray(result?.providers) ? result.providers : []
        const safeProviders = providers.map(provider => ({
          id: String(provider.id ?? ''),
          ...(typeof provider.name === 'string' ? { name: provider.name } : {}),
          models: (Array.isArray(provider.models) ? provider.models : []).map(model => ({
            id: String(model.id ?? ''),
            ...(typeof model.name === 'string' ? { name: model.name } : {}),
            ...(typeof model.contextWindow === 'number' ? { contextWindow: model.contextWindow } : {}),
            ...(typeof model.maxTokens === 'number' ? { maxTokens: model.maxTokens } : {}),
            ...(Array.isArray(model.inputModalities) ? { inputModalities: model.inputModalities.map(String) } : {}),
          })),
        }))
        const def = result?.default !== null && typeof result?.default === 'object' ? { provider: String(result.default.provider ?? ''), model: String(result.default.model ?? '') } : null
        return { status: 200, body: { default: def, providers: safeProviders } }
      }
      case 'listConversations': {
        const backend = this.requireBackend('listConversations')
        const limit = parseLimit(query.limit, 20, 100)
        const cursor = typeof query.cursor === 'string' && query.cursor.length > 0 ? query.cursor.slice(0, 64) : null
        if (cursor !== null && !isValidCursor(cursor)) throw new CodedError('invalid_argument', 'invalid cursor')
        const page = await this.callBackend(() => backend({ limit, cursor }))
        const items = Array.isArray(page?.items) ? page.items : []
        return { status: 200, body: { items: jsonSafe(items), nextCursor: typeof page?.nextCursor === 'string' ? page.nextCursor : null } }
      }
      case 'createConversation': {
        const backend = this.requireBackend('createConversation')
        const input: { title?: string; preset?: string; model?: { provider: string; model: string }; cwd?: string; metadata?: Record<string, unknown> } = {}
        const title = optionalString(body.title, 'title', 200)
        if (title !== undefined) input.title = title
        if (body.preset !== undefined && body.preset !== null) {
          const preset = requireString(body.preset, 'preset', { max: 40 })
          if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(preset)) throw new CodedError('invalid_argument', 'preset must match ^[a-z0-9][a-z0-9-]{0,39}$')
          input.preset = preset
        }
        if (body.model !== undefined && body.model !== null) {
          if (!isPlainObject(body.model)) throw new CodedError('invalid_argument', 'model must be an object {provider, model}')
          for (const key of Object.keys(body.model)) if (key !== 'provider' && key !== 'model') throw new CodedError('invalid_argument', `unknown model field ${JSON.stringify(key)}`)
          input.model = {
            provider: requireString(body.model.provider, 'model.provider', { max: 120 }),
            model: requireString(body.model.model, 'model.model', { max: 160 }),
          }
        }
        const cwd = optionalString(body.cwd, 'cwd', 1024)
        if (cwd !== undefined) input.cwd = cwd
        if (body.metadata !== undefined && body.metadata !== null) {
          if (!isPlainObject(body.metadata)) throw new CodedError('invalid_argument', 'metadata must be an object')
          if (Buffer.byteLength(JSON.stringify(body.metadata), 'utf8') > 4096) throw new CodedError('invalid_argument', 'metadata must be at most 4096 bytes of JSON')
          input.metadata = jsonSafe(body.metadata) as Record<string, unknown>
        }
        const conversation = await this.callBackend(() => backend(input))
        return { status: 201, body: { conversationId: conversation.id, conversation: jsonSafe(conversation) } }
      }
      case 'getConversation': {
        const id = validateIdParam(params.id)
        const backend = this.requireBackend('getConversation')
        const found = await this.callBackend(() => backend(id))
        if (found === null || found === undefined) throw new CodedError('conversation_not_found', `conversation ${JSON.stringify(id)} was not found`)
        return { status: 200, body: { conversation: jsonSafe(found.conversation), messages: jsonSafe(found.messages ?? []) } }
      }
      case 'postMessage':
        return await this.handlePostMessage(params.id, body, ctx.req, res, requestId, now)
      case 'cancelConversation': {
        const id = validateIdParam(params.id)
        const backend = this.requireBackend('cancelRun')
        const result = await this.callBackend(() => backend(id))
        if (result?.cancelled === true) {
          const active = this.runs.activeFor(id)
          if (active !== undefined) this.runs.finish(active.id, 'cancelled', { text: active.text }, this.clock())
        }
        return { status: 200, body: { cancelled: result?.cancelled === true } }
      }
      case 'runEvents': {
        const runId = validateIdParam(params.runId, 'runId')
        const run = this.runs.get(runId, now)
        if (run === undefined) throw new CodedError('run_not_found', `run ${JSON.stringify(runId)} was not found or its buffer expired`)
        this.streamRunSse(res, runId, requestId)
        return null
      }
      case 'listNotes':
      case 'getNote':
      case 'createNote':
      case 'updateNote':
      case 'deleteNote':
        return await this.handleNotes(op, params, query, body)
      case 'listTasks':
      case 'getTask':
      case 'createTask':
      case 'updateTask':
      case 'deleteTask':
      case 'completeTask':
        return await this.handleTasks(op, params, query, body)
      case 'listWorkflows': {
        const backend = this.requireBackend('workflows')
        const result = await this.callBackend(() => backend.list())
        if (Array.isArray(result)) return { status: 200, body: { workflows: jsonSafe(result), total: result.length } }
        const safe = jsonSafe(result) as Record<string, unknown> | null
        if (isPlainObject(safe)) {
          const workflows = Array.isArray(safe.workflows) ? safe.workflows : []
          return { status: 200, body: { ...safe, workflows, total: typeof safe.total === 'number' ? safe.total : workflows.length } }
        }
        return { status: 200, body: { workflows: [], total: 0 } }
      }
      case 'runWorkflow': {
        const id = validateIdParam(params.id)
        const backend = this.requireBackend('workflows')
        const payload = isPlainObject(body.payload) ? (jsonSafe(body.payload) as Record<string, unknown>) : undefined
        const run = await this.callBackend(() => backend.run(id, payload === undefined ? {} : { payload }))
        if (run === null || run === undefined) throw new CodedError('workflow_not_found', `workflow ${JSON.stringify(id)} was not found`)
        return { status: 200, body: { run: jsonSafe(run) } }
      }
      case 'events': {
        const accept = String(ctx.req.headers.accept ?? '')
        if (!accept.includes('text/event-stream')) {
          throw new CodedError('upgrade_required', 'subscribe with a WebSocket Upgrade request or send Accept: text/event-stream', 426)
        }
        this.streamEventsSse(res, requestId)
        return null
      }
      case 'openapi': {
        return { status: 200, body: openapiDocument({ version: VERSION, dshVersion: this.dshVersion }) }
      }
      case 'adminStatus': {
        let backendStatus: unknown = null
        if (typeof this.backend.diagnosticsStatus === 'function') {
          try {
            backendStatus = await this.backend.diagnosticsStatus()
          } catch (error) {
            backendStatus = { error: String((error as Error)?.message ?? error).slice(0, 200) }
          }
        }
        return {
          status: 200,
          body: { ...this.getState(), backend: jsonSafe(backendStatus) },
        }
      }
      case 'adminListTokens':
        return { status: 200, body: this.listTokens() }
      case 'adminCreateToken': {
        const created = await this.createToken({ label: body.label, scopes: body.scopes })
        return { status: 201, body: created }
      }
      case 'adminRevokeToken': {
        const id = validateIdParam(params.id)
        const result = await this.revokeToken(id)
        return { status: 200, body: result }
      }
      default:
        throw new CodedError('not_found', `no such endpoint: ${op}`)
    }
  }

  // ── messages / runs ──────────────────────────────────────────────────────────────────────────

  private async handlePostMessage(idParam: string, body: Record<string, unknown>, req: IncomingMessage, res: ServerResponse, requestId: string, now: number): Promise<{ status: number; body: unknown } | null> {
    const id = validateIdParam(idParam)
    const text = requireString(body.text, 'text', { max: MAX_MESSAGE_CHARS, trim: false })
    if (text.trim().length === 0) throw new CodedError('invalid_argument', 'text must contain non-whitespace characters')
    if (body.attachments !== undefined && body.attachments !== null) {
      if (!Array.isArray(body.attachments)) throw new CodedError('invalid_argument', 'attachments must be an array')
      if (body.attachments.length > 0) throw new CodedError('invalid_argument', 'attachments are not supported by the 0.6.0 external API; send text only')
    }
    const wait = body.wait === undefined || body.wait === null ? 'done' : body.wait
    if (wait !== 'none' && wait !== 'done') throw new CodedError('invalid_argument', 'wait must be "none" or "done"')
    let timeoutMs = DEFAULT_WAIT_TIMEOUT_MS
    if (body.timeoutMs !== undefined && body.timeoutMs !== null) {
      const n = body.timeoutMs
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 1000 || n > MAX_WAIT_TIMEOUT_MS) throw new CodedError('invalid_argument', `timeoutMs must be an integer between 1000 and ${MAX_WAIT_TIMEOUT_MS}`)
      timeoutMs = n
    }
    const getConversation = this.requireBackend('getConversation')
    const startRun = this.requireBackend('startRun')
    const found = await this.callBackend(() => getConversation.call(this.backend, id))
    if (found === null || found === undefined) throw new CodedError('conversation_not_found', `conversation ${JSON.stringify(id)} was not found`)

    const run = this.runs.create({ conversationId: id, now })
    const controller = new AbortController()
    let finished = false
    const hooks: RunHooks = {
      emit: (event, data) => {
        if (!finished) this.runs.publish(run.id, event, data, this.clock())
      },
      finish: (status, data) => {
        if (finished) return
        finished = true
        this.runs.finish(run.id, status, data, this.clock())
      },
      userMessage: (userMessageId) => {
        this.runs.setUserMessageId(run.id, userMessageId)
      },
      signal: controller.signal,
    }
    // Hard lifetime cap: finish('timeout') and abort the watcher.
    const lifetime = setTimeout(() => {
      if (!finished) {
        controller.abort()
        hooks.finish('timeout', { error: { code: 'run_timeout', message: 'run exceeded the maximum lifetime' } })
      }
    }, 10 * 60_000)
    lifetime.unref?.()

    let messageId: string | null = null
    try {
      const started = await this.callBackend(() => startRun.call(this.backend, { conversationId: id, runId: run.id, text, requestId, hooks }))
      messageId = typeof started?.messageId === 'string' ? started.messageId : null
      this.runs.setUserMessageId(run.id, messageId)
    } catch (error) {
      clearTimeout(lifetime)
      if (!finished) {
        finished = true
        this.runs.finish(run.id, 'failed', { error: { code: isCodedError(error) ? error.code : 'run_failed', message: String((error as Error)?.message ?? error).slice(0, 300) } }, this.clock())
      }
      throw error
    }

    const accept = String(req.headers.accept ?? '')
    if (accept.includes('text/event-stream')) {
      this.streamRunSse(res, run.id, requestId)
      return null
    }
    if (wait === 'none') {
      return { status: 200, body: { runId: run.id, messageId, status: 'accepted' } }
    }
    const settled = await this.waitForRun(run.id, timeoutMs)
    const current = this.runs.peek(run.id)
    if (current === undefined) return { status: 200, body: { runId: run.id, messageId, status: settled ? 'completed' : 'running', text: '' } }
    if (current.status !== 'running') clearTimeout(lifetime)
    return {
      status: 200,
      body: {
        runId: run.id,
        messageId: messageId ?? current.userMessageId,
        status: current.status === 'running' ? 'running' : current.status,
        text: current.text,
        replyMessageId: current.replyMessageId,
        ...(current.error === null ? {} : { error: current.error }),
      },
    }
  }

  private waitForRun(runId: string, timeoutMs: number): Promise<boolean> {
    const run = this.runs.peek(runId)
    if (run === undefined || run.status !== 'running') return Promise.resolve(true)
    return new Promise<boolean>((resolve) => {
      let sub: { unsubscribe: () => void } | undefined
      let done = false
      const finish = (value: boolean): void => {
        if (done) return
        done = true
        clearTimeout(timer)
        sub?.unsubscribe()
        resolve(value)
      }
      const timer = setTimeout(() => finish(false), Math.max(1, timeoutMs))
      timer.unref?.()
      const subscription = this.runs.subscribe(runId, (ev) => {
        if (ev.event === 'done') finish(true)
      })
      sub = subscription
      if (subscription.replay.some(ev => ev.event === 'done')) finish(true)
    })
  }

  private sseWrite(res: ServerResponse, event: string, data: unknown, id?: number): void {
    let frame = ''
    if (id !== undefined) frame += `id: ${id}\n`
    frame += `event: ${event}\ndata: ${JSON.stringify(data ?? {})}\n\n`
    try {
      res.write(frame)
    } catch {
      /* client went away */
    }
  }

  /** Stream a run's buffered events (replay from the run's start) and continue live until `done`. */
  private streamRunSse(res: ServerResponse, runId: string, requestId: string): void {
    const run = this.runs.peek(runId)
    if (run === undefined) throw new CodedError('run_not_found', `run ${JSON.stringify(runId)} was not found or its buffer expired`)
    res.writeHead(200, { ...SSE_HEADERS, 'X-Request-Id': requestId })
    res.flushHeaders?.()
    let closed = false
    let sub: { unsubscribe: () => void } | undefined
    const entry: SseEntry = { res, close: () => finish() }
    const finish = (): void => {
      if (closed) return
      closed = true
      clearInterval(keepAlive)
      sub?.unsubscribe()
      this.openSse.delete(entry)
      try {
        res.end()
      } catch {
        /* ignore */
      }
    }
    const keepAlive = setInterval(() => {
      if (closed) return
      try {
        res.write(': keep-alive\n\n')
      } catch {
        /* ignore */
      }
    }, 15_000)
    keepAlive.unref?.()
    res.on('close', () => {
      if (!closed) {
        closed = true
        clearInterval(keepAlive)
        sub?.unsubscribe()
        this.openSse.delete(entry)
      }
    })
    this.openSse.add(entry)
    const subscription = this.runs.subscribe(runId, (ev) => {
      if (closed) return
      this.sseWrite(res, ev.event, ev.data, ev.seq)
      if (ev.event === 'done') finish()
    })
    sub = subscription
    for (const ev of subscription.replay) {
      this.sseWrite(res, ev.event, ev.data, ev.seq)
    }
    if (run.status !== 'running' || subscription.replay.some(ev => ev.event === 'done')) finish()
  }

  // ── /events (SSE + WebSocket) ────────────────────────────────────────────────────────────────

  private streamEventsSse(res: ServerResponse, requestId: string): void {
    res.writeHead(200, { ...SSE_HEADERS, 'X-Request-Id': requestId })
    res.flushHeaders?.()
    let closed = false
    let unsub: (() => void) | undefined
    const entry: SseEntry = { res, close: () => finish() }
    const finish = (): void => {
      if (closed) return
      closed = true
      clearInterval(keepAlive)
      unsub?.()
      this.openSse.delete(entry)
      try {
        res.end()
      } catch {
        /* ignore */
      }
    }
    const keepAlive = setInterval(() => {
      if (closed) return
      try {
        res.write(': keep-alive\n\n')
      } catch {
        /* ignore */
      }
    }, 15_000)
    keepAlive.unref?.()
    res.on('close', () => {
      if (!closed) {
        closed = true
        clearInterval(keepAlive)
        unsub?.()
        this.openSse.delete(entry)
      }
    })
    this.openSse.add(entry)
    this.sseWrite(res, 'ready', { ts: nowIso(this.clock()), version: VERSION })
    unsub = this.bus.subscribe((ev) => {
      if (closed) return
      this.sseWrite(res, ev.name, { name: ev.name, payload: ev.payload, ts: ev.ts, seq: ev.seq })
    })
  }

  private rejectUpgrade(socket: Duplex, status: number, statusText: string, code: string, message: string): void {
    const body = JSON.stringify(errorEnvelope(code, message, newRequestId()))
    try {
      socket.write(`HTTP/1.1 ${status} ${statusText}\r\nConnection: close\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
    } catch {
      /* ignore */
    }
    try {
      socket.destroy()
    } catch {
      /* ignore */
    }
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const now = this.clock()
    try {
      if (!isLoopbackAddress(req.socket?.remoteAddress)) {
        this.rejectUpgrade(socket, 403, 'Forbidden', 'forbidden_remote', 'only loopback clients are allowed')
        return
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname !== '/ext/v1/events') {
        this.rejectUpgrade(socket, 404, 'Not Found', 'not_found', 'no WebSocket endpoint at this path')
        return
      }
      if (String(req.method ?? 'GET').toUpperCase() !== 'GET') {
        this.rejectUpgrade(socket, 405, 'Method Not Allowed', 'method_not_allowed', 'WebSocket upgrades must use GET')
        return
      }
      const originHeader = req.headers.origin
      const origin = typeof originHeader === 'string' && originHeader.length > 0 ? originHeader : undefined
      if (origin !== undefined && !isListedOrigin(origin, this.config)) {
        this.rejectUpgrade(socket, 403, 'Forbidden', 'forbidden_origin', 'browser Origin is not allowed for this API')
        return
      }
      let record: TokenRecord
      try {
        record = this.authenticate(req)
      } catch (error) {
        this.rejectUpgrade(socket, 401, 'Unauthorized', 'unauthorized', (error as CodedError).message)
        return
      }
      if (!corsDecision(origin, this.config, record.scopes).allowed) {
        this.rejectUpgrade(socket, 403, 'Forbidden', 'forbidden_origin', 'browser Origin requires a listed allowOrigins entry and an admin-scoped token')
        return
      }
      const rate = this.limiter.check(record.id, now)
      if (!rate.allowed) {
        this.rejectUpgrade(socket, 429, 'Too Many Requests', 'rate_limited', `rate limit exceeded; retry in ${rate.retryAfterSec}s`)
        return
      }
      if (!hasScope(record.scopes, 'read')) {
        this.rejectUpgrade(socket, 403, 'Forbidden', 'insufficient_scope', 'token lacks the required scope "read"')
        return
      }
      const key = req.headers['sec-websocket-key']
      const version = req.headers['sec-websocket-version']
      if (typeof key !== 'string' || key.length === 0 || version !== '13') {
        this.rejectUpgrade(socket, 400, 'Bad Request', 'invalid_argument', 'Sec-WebSocket-Key and Sec-WebSocket-Version: 13 are required')
        return
      }
      this.touchToken(record, now)
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`)
      let eventFilter: Set<string> | null = null
      let unsub: (() => void) | null = null
      const conn = new WsConnection(socket, head, {
        onMessage: (text) => {
          let message: unknown
          try {
            message = JSON.parse(text)
          } catch {
            return
          }
          if (!isPlainObject(message)) return
          if (message.type === 'ping') {
            conn.sendJson({ type: 'pong', ts: nowIso(this.clock()) })
            return
          }
          if (message.type === 'subscribe') {
            if (Array.isArray(message.events)) {
              const names = message.events.filter((name): name is string => typeof name === 'string' && name.length > 0 && name.length <= 100)
              eventFilter = new Set(names)
              conn.sendJson({ type: 'subscribed', events: [...eventFilter] })
            }
            return
          }
          if (message.type === 'unsubscribe') {
            eventFilter = null
            conn.sendJson({ type: 'subscribed', events: null })
          }
        },
        onClose: () => {
          unsub?.()
          unsub = null
          this.wsConns.delete(conn)
        },
      })
      this.wsConns.add(conn)
      conn.sendJson({ type: 'ready', ts: nowIso(this.clock()), version: VERSION, service: PACKAGE })
      unsub = this.bus.subscribe((ev) => {
        if (eventFilter !== null && !eventFilter.has(ev.name)) return
        conn.sendJson({ type: 'event', event: ev.name, name: ev.name, payload: ev.payload, ts: ev.ts, seq: ev.seq })
      })
    } catch {
      try {
        socket.destroy()
      } catch {
        /* ignore */
      }
    }
  }

  // ── notes / tasks / workflows resources ──────────────────────────────────────────────────────

  private normalizePage(result: unknown): Record<string, unknown> {
    if (Array.isArray(result)) return { items: jsonSafe(result) as unknown[], nextCursor: null }
    if (isPlainObject(result)) {
      const safe = jsonSafe(result) as Record<string, unknown>
      if (Array.isArray(safe.items)) return { ...safe, items: safe.items, nextCursor: typeof safe.nextCursor === 'string' ? safe.nextCursor : null }
      for (const key of ['notes', 'tasks', 'workflows', 'runs']) {
        if (Array.isArray(safe[key])) {
          const arr = safe[key] as unknown[]
          return { items: arr, total: typeof safe.total === 'number' ? safe.total : arr.length, nextCursor: typeof safe.nextCursor === 'string' ? safe.nextCursor : null }
        }
      }
      return { items: [], nextCursor: null }
    }
    return { items: [], nextCursor: null }
  }

  private pickQuery(query: Query, allowed: readonly string[]): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const key of allowed) {
      if (typeof query[key] === 'string' && query[key].length > 0) out[key] = query[key].slice(0, 500)
    }
    return out
  }

  private async handleNotes(op: string, params: Record<string, string>, query: Query, body: Record<string, unknown>): Promise<{ status: number; body: unknown } | null> {
    const resource = this.backend.notes
    if (resource === undefined) throw new CodedError('not_available', 'notes service is not available in this kernel')
    switch (op) {
      case 'listNotes': {
        // ext-api query keys (mapped onto kernel-notes options by the backend): q (full-text search),
        // folder|folderId, tag, includeDeleted, limit, cursor.
        const q = this.pickQuery(query, ['q', 'folder', 'folderId', 'tag', 'includeDeleted', 'limit', 'cursor'])
        if (q.limit !== undefined) q.limit = parseLimit(q.limit, 50, 500)
        const result = await this.callBackend(() => resource.list(q))
        return { status: 200, body: this.normalizePage(result) }
      }
      case 'getNote': {
        const id = validateIdParam(params.id)
        const result = await this.callBackend(() => resource.get(id))
        if (result === null || result === undefined) throw new CodedError('note_not_found', `note ${JSON.stringify(id)} was not found`)
        return { status: 200, body: jsonSafe(result) }
      }
      case 'createNote': {
        const result = await this.callBackend(() => resource.create(body))
        return { status: 201, body: jsonSafe(result) }
      }
      case 'updateNote': {
        const id = validateIdParam(params.id)
        const result = await this.callBackend(() => resource.update(id, body))
        if (result === null || result === undefined) throw new CodedError('note_not_found', `note ${JSON.stringify(id)} was not found`)
        return { status: 200, body: jsonSafe(result) }
      }
      case 'deleteNote': {
        const id = validateIdParam(params.id)
        const permanent = query.permanent === 'true' || query.permanent === '1'
        const result = await this.callBackend(() => resource.remove(id, permanent ? { permanent: true } : undefined))
        if (result === false || result === null || result === undefined) throw new CodedError('note_not_found', `note ${JSON.stringify(id)} was not found`)
        return { status: 200, body: { deleted: true, id } }
      }
      default:
        throw new CodedError('not_found', 'unknown note operation')
    }
  }

  private async handleTasks(op: string, params: Record<string, string>, query: Query, body: Record<string, unknown>): Promise<{ status: number; body: unknown } | null> {
    const resource = this.backend.tasks
    if (resource === undefined) throw new CodedError('not_available', 'todo service is not available in this kernel')
    switch (op) {
      case 'listTasks': {
        // ext-api query keys (mapped onto kernel-todo options by the backend): status (string|"a,b"),
        // project|projectId, tag, hideDone, from, to, limit, cursor.
        const q = this.pickQuery(query, ['status', 'project', 'projectId', 'tag', 'hideDone', 'from', 'to', 'limit', 'cursor'])
        if (q.limit !== undefined) q.limit = parseLimit(q.limit, 100, 500)
        const result = await this.callBackend(() => resource.list(q))
        return { status: 200, body: this.normalizePage(result) }
      }
      case 'getTask': {
        const id = validateIdParam(params.id)
        const result = await this.callBackend(() => resource.get(id))
        if (result === null || result === undefined) throw new CodedError('task_not_found', `task ${JSON.stringify(id)} was not found`)
        return { status: 200, body: jsonSafe(result) }
      }
      case 'createTask': {
        const result = await this.callBackend(() => resource.create(body))
        return { status: 201, body: jsonSafe(result) }
      }
      case 'updateTask': {
        const id = validateIdParam(params.id)
        const result = await this.callBackend(() => resource.update(id, body))
        if (result === null || result === undefined) throw new CodedError('task_not_found', `task ${JSON.stringify(id)} was not found`)
        return { status: 200, body: jsonSafe(result) }
      }
      case 'completeTask': {
        const id = validateIdParam(params.id)
        if (typeof resource.complete !== 'function') throw new CodedError('not_available', 'todo.complete is not available in this kernel')
        const result = await this.callBackend(() => resource.complete!(id, body))
        if (result === null || result === undefined) throw new CodedError('task_not_found', `task ${JSON.stringify(id)} was not found`)
        return { status: 200, body: jsonSafe(result) }
      }
      case 'deleteTask': {
        const id = validateIdParam(params.id)
        const result = await this.callBackend(() => resource.remove(id))
        if (result === false || result === null || result === undefined) throw new CodedError('task_not_found', `task ${JSON.stringify(id)} was not found`)
        return { status: 200, body: { deleted: true, id } }
      }
      default:
        throw new CodedError('not_found', 'unknown task operation')
    }
  }
}

/** Re-exported so tests can assert the frozen route table / WS codec without importing ./core directly. */
export { ROUTES, acceptKey, encodeFrame, WsConnection }

export function createExtApiServer(options: ExtServerOptions): ExtApiServer {
  return new ExtApiServer(options)
}

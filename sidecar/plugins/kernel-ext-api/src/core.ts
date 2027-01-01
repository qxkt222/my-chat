/**
 * @mychat/kernel-ext-api — pure core (00-FREEZE FC-09 / 03 §6.3; owner W6-B).
 *
 * No DSH imports: this module only depends on `node:crypto`, so esbuild bundles it into both
 * `lib/core.js` (imported directly by the package's unit tests) and `lib/server.js` / `lib/index.js`.
 * Everything security-relevant about the external API lives here as small, testable pieces:
 * token generation/hashing (`mcx_` + 32 random bytes base64url; only sha256 is ever stored),
 * scope vocabulary (`read|write|chat|admin`), config normalisation, loopback/Origin decisions,
 * the per-token sliding-window rate limiter (60 req/min default), the 10 MB body cap, the 24 h
 * idempotency cache, the 10 min run-event buffer and the OpenAPI 3.1 description.
 */
import { createHash, randomBytes } from 'node:crypto'

export const PACKAGE = '@mychat/kernel-ext-api'
export const VERSION = '0.6.0'
export const NAMESPACE = 'extTokens'
export const API_PREFIX = '/ext/v1'
export const TOKEN_PREFIX = 'mcx_'
export const TOKEN_BYTES = 32
export const TOKEN_PATTERN = /^mcx_[A-Za-z0-9_-]{43}$/
export const SCOPES = ['read', 'write', 'chat', 'admin'] as const
export type Scope = (typeof SCOPES)[number]
export const DEFAULT_RATE_LIMIT_PER_MIN = 60
export const MAX_RATE_LIMIT_PER_MIN = 6000
export const RATE_WINDOW_MS = 60_000
export const MAX_BODY_BYTES = 10 * 1024 * 1024
export const RUN_BUFFER_TTL_MS = 10 * 60_000
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60_000
export const MAX_TOKENS = 64
export const MAX_LABEL_LENGTH = 80
export const MAX_ALLOW_ORIGINS = 16
export const MAX_MESSAGE_CHARS = 200_000
export const DEFAULT_WAIT_TIMEOUT_MS = 60_000
export const MAX_WAIT_TIMEOUT_MS = 10 * 60_000
/** Hard cap on one background run watcher (also bounds buffered run lifetime while running). */
export const MAX_RUN_LIFETIME_MS = 10 * 60_000

/** A coded error; the HTTP layer maps `code` → status via ERROR_STATUS and emits the frozen error envelope. */
export class CodedError extends Error {
  readonly code: string
  readonly status: number
  readonly details: Record<string, unknown> | undefined

  constructor(code: string, message: string, status?: number, details?: Record<string, unknown>) {
    super(message)
    this.name = 'CodedError'
    this.code = code
    this.status = status ?? ERROR_STATUS[code] ?? 400
    this.details = details
  }
}

export const ERROR_STATUS: Record<string, number> = {
  unauthorized: 401,
  forbidden_remote: 403,
  forbidden_origin: 403,
  insufficient_scope: 403,
  rate_limited: 429,
  payload_too_large: 413,
  invalid_json: 400,
  invalid_argument: 400,
  not_found: 404,
  method_not_allowed: 405,
  upgrade_required: 426,
  conversation_not_found: 404,
  run_not_found: 404,
  note_not_found: 404,
  task_not_found: 404,
  workflow_not_found: 404,
  token_not_found: 404,
  not_available: 501,
  upstream_error: 502,
  backend_error: 502,
  internal_error: 500,
}

export function isCodedError(error: unknown): error is CodedError {
  if (error instanceof CodedError) return true
  // Duck-typed fallback: lib/server.js and lib/backend.js each bundle their own copy of this class, so a
  // CodedError thrown by the backend adapter is not `instanceof` the server's copy (in the kernel build
  // everything is bundled into one file; split entries are used by the unit tests).
  const candidate = error as { name?: unknown; code?: unknown; status?: unknown; message?: unknown } | null
  return candidate !== null && typeof candidate === 'object' && candidate.name === 'CodedError' && typeof candidate.code === 'string' && typeof candidate.status === 'number' && typeof candidate.message === 'string'
}

// ── tokens ───────────────────────────────────────────────────────────────────────────────────────

export interface GeneratedToken {
  token: string
  hash: string
  prefix: string
}

export interface TokenRecord {
  id: string
  label: string
  scopes: string[]
  /** sha256 hex of the full `mcx_…` token. The plaintext is never stored or logged. */
  hash: string
  /** First 6 random characters (display only: `mcx_<prefix>…`); insufficient to guess the token. */
  prefix: string
  createdAt: string
  lastUsedAt: string | null
  requestCount: number
  revokedAt?: string | null
}

export interface PublicTokenRecord {
  id: string
  label: string
  scopes: string[]
  prefix: string
  createdAt: string
  lastUsedAt: string | null
  requestCount: number
  revoked: boolean
  revokedAt: string | null
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

export function generateToken(): GeneratedToken {
  const random = randomBytes(TOKEN_BYTES).toString('base64url')
  const token = TOKEN_PREFIX + random
  return { token, hash: hashToken(token), prefix: random.slice(0, 6) }
}

export function isValidTokenFormat(token: unknown): token is string {
  return typeof token === 'string' && TOKEN_PATTERN.test(token)
}

/** Extract the bearer credential from an Authorization header value (`Bearer mcx_…`). */
export function parseBearer(headerValue: unknown): string | null {
  if (typeof headerValue !== 'string') return null
  const match = /^Bearer\s+(\S+)\s*$/i.exec(headerValue.trim())
  return match === null ? null : match[1]
}

export function newTokenId(): string {
  return 'tok_' + randomBytes(9).toString('hex')
}

/** Validate + canonicalise scopes (`read|write|chat|admin`, non-empty, deduplicated). */
export function normalizeScopes(input: unknown): Scope[] {
  let list: unknown[]
  if (typeof input === 'string') list = input.split(',').map(part => part.trim()).filter(Boolean)
  else if (Array.isArray(input)) list = input
  else throw new CodedError('invalid_argument', 'scopes must be an array of: read, write, chat, admin')
  const picked = new Set<string>()
  for (const item of list) {
    if (typeof item !== 'string' || !(SCOPES as readonly string[]).includes(item)) {
      throw new CodedError('invalid_argument', `unknown scope ${JSON.stringify(item)} (allowed: ${SCOPES.join(', ')})`)
    }
    picked.add(item)
  }
  if (picked.size === 0) throw new CodedError('invalid_argument', 'at least one scope is required')
  return SCOPES.filter(scope => picked.has(scope))
}

export function normalizeLabel(input: unknown): string {
  if (input === undefined || input === null) return 'External token'
  if (typeof input !== 'string') throw new CodedError('invalid_argument', 'label must be a string')
  const label = input.trim()
  if (label.length === 0) return 'External token'
  if (label.length > MAX_LABEL_LENGTH) throw new CodedError('invalid_argument', `label must be at most ${MAX_LABEL_LENGTH} characters`)
  if (/[\u0000-\u001f\u007f]/.test(label)) throw new CodedError('invalid_argument', 'label must not contain control characters')
  return label
}

export function hasScope(scopes: readonly string[], required: string): boolean {
  return required === 'none' || scopes.includes(required)
}

export function publicToken(record: TokenRecord): PublicTokenRecord {
  return {
    id: record.id,
    label: record.label,
    scopes: [...record.scopes],
    prefix: TOKEN_PREFIX + record.prefix + '…',
    createdAt: record.createdAt,
    lastUsedAt: record.lastUsedAt ?? null,
    requestCount: record.requestCount ?? 0,
    revoked: record.revokedAt !== undefined && record.revokedAt !== null,
    revokedAt: record.revokedAt ?? null,
  }
}

// ── config ───────────────────────────────────────────────────────────────────────────────────────

export interface ExtConfig {
  enabled: boolean
  /** OS-assigned port while listening; null when stopped. Owned by the server, never by a config patch. */
  port: number | null
  allowOrigins: string[]
  rateLimitPerMin: number
}

export function defaultConfig(): ExtConfig {
  return { enabled: false, port: null, allowOrigins: [], rateLimitPerMin: DEFAULT_RATE_LIMIT_PER_MIN }
}

const ORIGIN_PATTERN = /^https?:\/\/[a-z0-9][a-z0-9.-]*(?::\d{1,5})?$/

export function normalizeOrigin(value: unknown): string {
  if (typeof value !== 'string') throw new CodedError('invalid_argument', 'allowOrigins entries must be strings')
  const origin = value.trim().toLowerCase()
  if (origin.length === 0 || origin.length > 200 || !ORIGIN_PATTERN.test(origin)) {
    throw new CodedError('invalid_argument', `invalid origin ${JSON.stringify(value)} (expected http(s)://host[:port])`)
  }
  return origin
}

/** Merge a config patch over `base`; validates every field, rejects unknown fields. `port` is server-owned. */
export function normalizeConfig(patch: unknown, base?: Partial<ExtConfig> | null): ExtConfig {
  const current = { ...defaultConfig(), ...(base ?? {}) }
  const next: ExtConfig = {
    enabled: current.enabled === true,
    port: typeof current.port === 'number' && Number.isInteger(current.port) && current.port > 0 ? current.port : null,
    allowOrigins: Array.isArray(current.allowOrigins) ? current.allowOrigins.map(origin => normalizeOrigin(origin)) : [],
    rateLimitPerMin:
      typeof current.rateLimitPerMin === 'number' && Number.isInteger(current.rateLimitPerMin) && current.rateLimitPerMin >= 1 && current.rateLimitPerMin <= MAX_RATE_LIMIT_PER_MIN
        ? current.rateLimitPerMin
        : DEFAULT_RATE_LIMIT_PER_MIN,
  }
  if (patch === undefined || patch === null) return next
  if (typeof patch !== 'object' || Array.isArray(patch)) throw new CodedError('invalid_argument', 'config patch must be an object')
  const p = patch as Record<string, unknown>
  for (const key of Object.keys(p)) {
    if (!['enabled', 'allowOrigins', 'rateLimitPerMin', 'port'].includes(key)) {
      throw new CodedError('invalid_argument', `unknown config field ${JSON.stringify(key)} (allowed: enabled, allowOrigins, rateLimitPerMin)`)
    }
  }
  if (p.enabled !== undefined) {
    if (typeof p.enabled !== 'boolean') throw new CodedError('invalid_argument', 'enabled must be a boolean')
    next.enabled = p.enabled
  }
  if (p.rateLimitPerMin !== undefined) {
    const n = p.rateLimitPerMin
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_RATE_LIMIT_PER_MIN) {
      throw new CodedError('invalid_argument', `rateLimitPerMin must be an integer between 1 and ${MAX_RATE_LIMIT_PER_MIN}`)
    }
    next.rateLimitPerMin = n
  }
  if (p.allowOrigins !== undefined) {
    if (!Array.isArray(p.allowOrigins)) throw new CodedError('invalid_argument', 'allowOrigins must be an array of origins')
    const list: string[] = []
    for (const raw of p.allowOrigins) {
      const origin = normalizeOrigin(raw)
      if (!list.includes(origin)) list.push(origin)
    }
    if (list.length > MAX_ALLOW_ORIGINS) throw new CodedError('invalid_argument', `allowOrigins may hold at most ${MAX_ALLOW_ORIGINS} entries`)
    next.allowOrigins = list
  }
  // `port` in a patch is ignored on purpose: only the OS-assigned listener port is ever persisted.
  return next
}

// ── network origin / CORS decisions ──────────────────────────────────────────────────────────────

export function isLoopbackAddress(address: unknown): boolean {
  if (typeof address !== 'string') return false
  const addr = address.trim().toLowerCase()
  if (addr === '::1' || addr === '::ffff:127.0.0.1' || addr === '::ffff:7f00:1') return true
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(addr)
}

export interface CorsDecision {
  allowed: boolean
  cors: boolean
  reason?: 'forbidden_origin'
}

/**
 * Browser requests (any `Origin` header) are refused unless the origin is listed in `allowOrigins`
 * AND the presented token carries the `admin` scope (03 §6.3). Non-browser clients (no Origin) pass.
 */
export function corsDecision(origin: unknown, config: ExtConfig, scopes: readonly string[] | null): CorsDecision {
  if (origin === undefined || origin === null || origin === '') return { allowed: true, cors: false }
  if (typeof origin !== 'string') return { allowed: false, cors: false, reason: 'forbidden_origin' }
  const normalized = origin.trim().toLowerCase()
  if (!config.allowOrigins.includes(normalized)) return { allowed: false, cors: false, reason: 'forbidden_origin' }
  if (scopes === null || !scopes.includes('admin')) return { allowed: false, cors: false, reason: 'forbidden_origin' }
  return { allowed: true, cors: true }
}

// ── rate limiting / idempotency ──────────────────────────────────────────────────────────────────

export interface RateDecision {
  allowed: boolean
  limit: number
  remaining: number
  resetAt: number
  retryAfterSec: number
}

/** Per-token sliding-window limiter (default 60 requests / 60 s). */
export class RateLimiter {
  private readonly windows = new Map<string, number[]>()
  private limit: number
  private readonly windowMs: number

  constructor(limit = DEFAULT_RATE_LIMIT_PER_MIN, windowMs = RATE_WINDOW_MS) {
    this.limit = limit
    this.windowMs = windowMs
  }

  setLimit(limit: number): void {
    this.limit = limit
  }

  getLimit(): number {
    return this.limit
  }

  check(key: string, now: number): RateDecision {
    const cutoff = now - this.windowMs
    const prior = this.windows.get(key) ?? []
    const list = prior.filter(t => t > cutoff)
    if (list.length >= this.limit) {
      this.windows.set(key, list)
      const oldest = list[0] ?? now
      const resetAt = oldest + this.windowMs
      return { allowed: false, limit: this.limit, remaining: 0, resetAt, retryAfterSec: Math.max(1, Math.ceil((resetAt - now) / 1000)) }
    }
    list.push(now)
    this.windows.set(key, list)
    if (this.windows.size > 10_000) this.prune(cutoff)
    return { allowed: true, limit: this.limit, remaining: Math.max(0, this.limit - list.length), resetAt: (list[0] ?? now) + this.windowMs, retryAfterSec: 0 }
  }

  prune(cutoff: number): void {
    for (const [key, list] of this.windows) {
      const kept = list.filter(t => t > cutoff)
      if (kept.length === 0) this.windows.delete(key)
      else this.windows.set(key, kept)
    }
  }

  reset(key?: string): void {
    if (key === undefined) this.windows.clear()
    else this.windows.delete(key)
  }
}

export interface IdempotentResponse {
  status: number
  body: unknown
  createdAt: number
}

/** `Idempotency-Key` cache for POST (24 h TTL, in memory, scoped per token by the caller's key). */
export class IdempotencyStore {
  private readonly entries = new Map<string, IdempotentResponse>()
  private readonly ttlMs: number

  constructor(ttlMs = IDEMPOTENCY_TTL_MS) {
    this.ttlMs = ttlMs
  }

  get(key: string, now: number): IdempotentResponse | undefined {
    const hit = this.entries.get(key)
    if (hit === undefined) return undefined
    if (now - hit.createdAt >= this.ttlMs) {
      this.entries.delete(key)
      return undefined
    }
    return hit
  }

  set(key: string, status: number, body: unknown, now: number): void {
    if (this.entries.size >= 5000) this.prune(now)
    this.entries.set(key, { status, body, createdAt: now })
  }

  prune(now: number): void {
    for (const [key, entry] of this.entries) if (now - entry.createdAt >= this.ttlMs) this.entries.delete(key)
  }

  get size(): number {
    return this.entries.size
  }
}

// ── run event buffer ─────────────────────────────────────────────────────────────────────────────

export type RunStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'timeout'
export type RunEventName = 'delta' | 'tool' | 'error' | 'done'

export interface RunEvent {
  /** Monotonic per-run SSE id. */
  seq: number
  event: RunEventName
  data: Record<string, unknown>
  ts: number
}

export interface RunState {
  id: string
  conversationId: string
  status: RunStatus
  createdAt: number
  finishedAt: number | null
  events: RunEvent[]
  text: string
  replyMessageId: string | null
  userMessageId: string | null
  error: { code: string; message: string } | null
}

export type RunListener = (event: RunEvent) => void

/** Buffers each run's SSE events from the run's start for 10 minutes after it finishes. */
export class RunRegistry {
  private readonly runs = new Map<string, RunState>()
  private readonly listeners = new Map<string, Set<RunListener>>()
  private readonly ttlMs: number

  constructor(ttlMs = RUN_BUFFER_TTL_MS) {
    this.ttlMs = ttlMs
  }

  newRunId(): string {
    return 'run_' + randomBytes(9).toString('base64url')
  }

  create(input: { id?: string; conversationId: string; now: number; userMessageId?: string | null }): RunState {
    const run: RunState = {
      id: input.id ?? this.newRunId(),
      conversationId: input.conversationId,
      status: 'running',
      createdAt: input.now,
      finishedAt: null,
      events: [],
      text: '',
      replyMessageId: null,
      userMessageId: input.userMessageId ?? null,
      error: null,
    }
    this.runs.set(run.id, run)
    return run
  }

  peek(id: string): RunState | undefined {
    return this.runs.get(id)
  }

  get(id: string, now: number): RunState | undefined {
    const run = this.runs.get(id)
    if (run === undefined) return undefined
    if (run.finishedAt !== null && now - run.finishedAt >= this.ttlMs) {
      this.runs.delete(id)
      this.listeners.delete(id)
      return undefined
    }
    return run
  }

  activeFor(conversationId: string): RunState | undefined {
    for (const run of this.runs.values()) {
      if (run.conversationId === conversationId && run.status === 'running') return run
    }
    return undefined
  }

  setUserMessageId(runId: string, messageId: string | null): void {
    const run = this.runs.get(runId)
    if (run !== undefined) run.userMessageId = messageId
  }

  publish(runId: string, event: Exclude<RunEventName, 'done'>, data: Record<string, unknown>, now: number): RunEvent | undefined {
    const run = this.runs.get(runId)
    if (run === undefined || run.finishedAt !== null) return undefined
    const ev: RunEvent = { seq: run.events.length, event, data: { runId, ...data }, ts: now }
    run.events.push(ev)
    if (event === 'delta' && typeof data.text === 'string') run.text += data.text
    if (event === 'error') {
      const err = (data.error ?? {}) as { code?: unknown; message?: unknown }
      run.error = { code: typeof err.code === 'string' ? err.code : 'run_error', message: typeof err.message === 'string' ? err.message : 'run failed' }
    }
    if (typeof data.messageId === 'string' && data.messageId.length > 0) run.replyMessageId = data.messageId
    this.notify(runId, ev)
    return ev
  }

  finish(runId: string, status: Exclude<RunStatus, 'running'>, data: Record<string, unknown>, now: number): RunEvent | undefined {
    const run = this.runs.get(runId)
    if (run === undefined || run.finishedAt !== null) return undefined
    run.status = status
    run.finishedAt = now
    if (typeof data.text === 'string' && data.text.length > run.text.length) run.text = data.text
    if (typeof data.messageId === 'string' && data.messageId.length > 0) run.replyMessageId = data.messageId
    if (status === 'failed' && run.error === null) {
      const err = (data.error ?? {}) as { code?: unknown; message?: unknown }
      run.error = { code: typeof err.code === 'string' ? err.code : 'run_failed', message: typeof err.message === 'string' ? err.message : 'run failed' }
    }
    const ev: RunEvent = { seq: run.events.length, event: 'done', data: { runId, status, text: run.text, replyMessageId: run.replyMessageId, userMessageId: run.userMessageId, ...(run.error === null ? {} : { error: run.error }) }, ts: now }
    run.events.push(ev)
    this.notify(runId, ev)
    this.listeners.delete(runId)
    return ev
  }

  /** Snapshot the buffered events and register a live listener atomically (single-threaded JS, no gap). */
  subscribe(runId: string, listener: RunListener): { replay: RunEvent[]; unsubscribe: () => void } {
    const run = this.runs.get(runId)
    const replay = run === undefined ? [] : [...run.events]
    let set = this.listeners.get(runId)
    if (set === undefined) {
      set = new Set()
      this.listeners.set(runId, set)
    }
    set.add(listener)
    return {
      replay,
      unsubscribe: () => {
        const current = this.listeners.get(runId)
        if (current !== undefined) {
          current.delete(listener)
          if (current.size === 0) this.listeners.delete(runId)
        }
      },
    }
  }

  private notify(runId: string, ev: RunEvent): void {
    const set = this.listeners.get(runId)
    if (set === undefined) return
    for (const listener of [...set]) {
      try {
        listener(ev)
      } catch {
        /* a broken subscriber must never break the run */
      }
    }
  }

  prune(now: number): void {
    for (const [id, run] of this.runs) {
      if (run.finishedAt !== null && now - run.finishedAt >= this.ttlMs) {
        this.runs.delete(id)
        this.listeners.delete(id)
      }
    }
  }

  get size(): number {
    return this.runs.size
  }
}

// ── application event bus (relayed by GET /ext/v1/events) ────────────────────────────────────────

export interface AppEvent {
  name: string
  payload: Record<string, unknown>
  ts: number
  seq: number
}

export type AppEventListener = (event: AppEvent) => void

/** In-memory fan-out for the 7 frozen app events (task.completed, note.saved, session.finished, …). */
export class EventBus {
  private readonly subs = new Set<AppEventListener>()
  private seq = 0

  subscribe(listener: AppEventListener): () => void {
    this.subs.add(listener)
    return () => {
      this.subs.delete(listener)
    }
  }

  publish(name: string, payload: unknown, now: number): AppEvent {
    const safe = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : { value: payload ?? null }
    const ev: AppEvent = { name, payload: safe, ts: now, seq: ++this.seq }
    for (const listener of [...this.subs]) {
      try {
        listener(ev)
      } catch {
        /* ignore subscriber errors */
      }
    }
    return ev
  }

  get size(): number {
    return this.subs.size
  }
}

// ── persistent store adapters ────────────────────────────────────────────────────────────────────

export interface ExtStore {
  load(): Promise<{ config: ExtConfig; tokens: TokenRecord[] }>
  saveConfig(config: ExtConfig): Promise<void>
  putToken(record: TokenRecord): Promise<void>
  deleteToken(id: string): Promise<void>
  updateToken(id: string, patch: Partial<TokenRecord>): Promise<void>
}

/** In-memory store used by unit tests (same contract as the DSH storage-domain adapter in index.ts). */
export class MemoryExtStore implements ExtStore {
  config: ExtConfig = defaultConfig()
  tokens = new Map<string, TokenRecord>()
  writes = { config: 0, putToken: 0, deleteToken: 0, updateToken: 0 }

  async load(): Promise<{ config: ExtConfig; tokens: TokenRecord[] }> {
    return { config: { ...this.config, allowOrigins: [...this.config.allowOrigins] }, tokens: [...this.tokens.values()].map(t => ({ ...t, scopes: [...t.scopes] })) }
  }

  async saveConfig(config: ExtConfig): Promise<void> {
    this.config = { ...config, allowOrigins: [...config.allowOrigins] }
    this.writes.config += 1
  }

  async putToken(record: TokenRecord): Promise<void> {
    this.tokens.set(record.id, { ...record, scopes: [...record.scopes] })
    this.writes.putToken += 1
  }

  async deleteToken(id: string): Promise<void> {
    this.tokens.delete(id)
    this.writes.deleteToken += 1
  }

  async updateToken(id: string, patch: Partial<TokenRecord>): Promise<void> {
    const current = this.tokens.get(id)
    if (current === undefined) return
    this.tokens.set(id, { ...current, ...patch, id: current.id, hash: current.hash })
    this.writes.updateToken += 1
  }
}

/** 02 §4 key escape (`A-Za-z0-9-` verbatim, any other UTF-16 code unit → `_<4 uppercase hex>`). */
export function escapeKey(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    const ch = raw[i]
    if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || ch === '-') out += ch
    else out += '_' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

// ── routing table ────────────────────────────────────────────────────────────────────────────────

export interface RouteDef {
  method: string
  pattern: string
  scope: 'none' | Scope
  op: string
}

export const ROUTES: readonly RouteDef[] = Object.freeze([
  { method: 'GET', pattern: '/ext/v1/health', scope: 'none', op: 'health' },
  { method: 'GET', pattern: '/ext/v1/models', scope: 'read', op: 'models' },
  { method: 'GET', pattern: '/ext/v1/conversations', scope: 'read', op: 'listConversations' },
  { method: 'POST', pattern: '/ext/v1/conversations', scope: 'write', op: 'createConversation' },
  { method: 'GET', pattern: '/ext/v1/conversations/:id', scope: 'read', op: 'getConversation' },
  { method: 'POST', pattern: '/ext/v1/conversations/:id/messages', scope: 'chat', op: 'postMessage' },
  { method: 'POST', pattern: '/ext/v1/conversations/:id/cancel', scope: 'chat', op: 'cancelConversation' },
  { method: 'GET', pattern: '/ext/v1/runs/:runId/events', scope: 'chat', op: 'runEvents' },
  { method: 'GET', pattern: '/ext/v1/notes', scope: 'read', op: 'listNotes' },
  { method: 'POST', pattern: '/ext/v1/notes', scope: 'write', op: 'createNote' },
  { method: 'GET', pattern: '/ext/v1/notes/:id', scope: 'read', op: 'getNote' },
  { method: 'PATCH', pattern: '/ext/v1/notes/:id', scope: 'write', op: 'updateNote' },
  { method: 'PUT', pattern: '/ext/v1/notes/:id', scope: 'write', op: 'updateNote' },
  { method: 'DELETE', pattern: '/ext/v1/notes/:id', scope: 'write', op: 'deleteNote' },
  { method: 'GET', pattern: '/ext/v1/tasks', scope: 'read', op: 'listTasks' },
  { method: 'POST', pattern: '/ext/v1/tasks', scope: 'write', op: 'createTask' },
  { method: 'GET', pattern: '/ext/v1/tasks/:id', scope: 'read', op: 'getTask' },
  { method: 'PATCH', pattern: '/ext/v1/tasks/:id', scope: 'write', op: 'updateTask' },
  { method: 'PUT', pattern: '/ext/v1/tasks/:id', scope: 'write', op: 'updateTask' },
  { method: 'DELETE', pattern: '/ext/v1/tasks/:id', scope: 'write', op: 'deleteTask' },
  { method: 'POST', pattern: '/ext/v1/tasks/:id/complete', scope: 'write', op: 'completeTask' },
  { method: 'GET', pattern: '/ext/v1/workflows', scope: 'read', op: 'listWorkflows' },
  { method: 'POST', pattern: '/ext/v1/workflows/:id/run', scope: 'write', op: 'runWorkflow' },
  { method: 'GET', pattern: '/ext/v1/events', scope: 'read', op: 'events' },
  { method: 'GET', pattern: '/ext/v1/openapi.json', scope: 'read', op: 'openapi' },
  { method: 'GET', pattern: '/ext/v1/admin/status', scope: 'admin', op: 'adminStatus' },
  { method: 'GET', pattern: '/ext/v1/admin/tokens', scope: 'admin', op: 'adminListTokens' },
  { method: 'POST', pattern: '/ext/v1/admin/tokens', scope: 'admin', op: 'adminCreateToken' },
  { method: 'DELETE', pattern: '/ext/v1/admin/tokens/:id', scope: 'admin', op: 'adminRevokeToken' },
] as const)

export interface RouteMatch {
  route: RouteDef
  params: Record<string, string>
}

function splitPath(pathname: string): string[] | null {
  let path = pathname
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1)
  if (!path.startsWith('/')) return null
  return path.split('/').filter((segment, index) => index > 0)
}

function segmentMatches(template: string, actual: string): boolean {
  if (template.startsWith(':')) return actual.length > 0 && !actual.includes('/') && !/[\u0000-\u001f\u007f]/.test(actual)
  return template === actual
}

export function matchRoute(method: string, pathname: string): RouteMatch | null {
  const actual = splitPath(pathname)
  if (actual === null) return null
  const upper = method.toUpperCase()
  for (const route of ROUTES) {
    if (route.method !== upper) continue
    const expected = splitPath(route.pattern)
    if (expected === null || expected.length !== actual.length) continue
    let ok = true
    const params: Record<string, string> = {}
    for (let i = 0; i < expected.length; i += 1) {
      const tpl = expected[i]
      let seg: string
      try {
        seg = decodeURIComponent(actual[i])
      } catch {
        ok = false
        break
      }
      if (!segmentMatches(tpl, seg)) {
        ok = false
        break
      }
      if (tpl.startsWith(':')) params[tpl.slice(1)] = seg
    }
    if (ok) return { route, params }
  }
  return null
}

export function allowedMethods(pathname: string): string[] {
  const methods: string[] = []
  for (const route of ROUTES) {
    if (matchRoute(route.method, pathname) !== null && !methods.includes(route.method)) methods.push(route.method)
  }
  return methods
}

// ── response / error envelopes ───────────────────────────────────────────────────────────────────

export function errorEnvelope(code: string, message: string, requestId: string, details?: Record<string, unknown>): { error: Record<string, unknown> } {
  return { error: { code, message, requestId, ...(details === undefined ? {} : { details }) } }
}

/** Opaque pagination cursor used by the external API (base64url of \`off:<offset>\`). */
export function isValidCursor(cursor: unknown): boolean {
  if (cursor === null) return true
  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 64) return false
  return /^off:\d{1,9}$/.test(Buffer.from(cursor, 'base64url').toString('utf8'))
}

export function newRequestId(): string {
  return 'req_' + randomBytes(8).toString('hex')
}

// ── session-log projection (pure; tolerant to unknown event shapes) ──────────────────────────────

export interface ProjectedMessage {
  id: string | null
  role: 'user' | 'assistant' | 'tool'
  text: string
  seq: number
  time: number | null
  type: string
  toolCallId?: string
  name?: string
}

export function extractText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block)
      continue
    }
    if (block === null || typeof block !== 'object') continue
    const b = block as Record<string, unknown>
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
    else if (b.type === undefined && typeof b.text === 'string') parts.push(b.text)
  }
  return parts.join('')
}

function eventOf(record: unknown): { seq: number | null; type: string; time: number | null; data: Record<string, unknown> } | null {
  if (record === null || typeof record !== 'object') return null
  const r = record as Record<string, unknown>
  const ev = r.event !== null && typeof r.event === 'object' ? (r.event as Record<string, unknown>) : r
  if (typeof ev.type !== 'string') return null
  const seq = typeof ev.seq === 'number' && Number.isFinite(ev.seq) ? ev.seq : null
  const time = typeof ev.time === 'number' && Number.isFinite(ev.time) ? ev.time : null
  const data = ev.data !== null && typeof ev.data === 'object' && !Array.isArray(ev.data) ? (ev.data as Record<string, unknown>) : {}
  return { seq, type: ev.type, time, data }
}

/** Project DSH session-log records into the ext API's flat message list (user / assistant / tool). */
export function projectMessages(records: unknown): ProjectedMessage[] {
  const out: ProjectedMessage[] = []
  if (!Array.isArray(records)) return out
  let lastSeq = -1
  for (const rec of records) {
    const ev = eventOf(rec)
    if (ev === null) continue
    const seq = ev.seq ?? lastSeq + 1
    if (ev.seq !== null) lastSeq = ev.seq
    const data = ev.data
    if (ev.type === 'user/message') {
      out.push({ id: typeof data.id === 'string' ? data.id : null, role: 'user', text: extractText(data.content), seq, time: ev.time, type: ev.type })
    } else if (ev.type === 'assistant/message') {
      const message = (data.message ?? {}) as Record<string, unknown>
      out.push({ id: typeof message.id === 'string' ? message.id : null, role: 'assistant', text: extractText(message.content), seq, time: ev.time, type: ev.type })
    } else if (ev.type === 'tool/result') {
      const message = (data.message ?? {}) as Record<string, unknown>
      out.push({
        id: typeof message.id === 'string' ? message.id : null,
        role: 'tool',
        text: extractText(message.content),
        seq,
        time: ev.time,
        type: ev.type,
        ...(typeof message.toolCallId === 'string' ? { toolCallId: message.toolCallId } : {}),
        ...(typeof data.name === 'string' ? { name: data.name } : {}),
      })
    }
  }
  return out
}

export interface RunSignal {
  event: 'delta' | 'tool'
  data: Record<string, unknown>
}

/**
 * Translate session-log records newer than `afterSeq` into ext run events:
 *   assistant/message → delta `{text, messageId, seq}`; tool/call → tool `{phase:'call', callId, name, arguments}`;
 *   tool/result → tool `{phase:'result', callId, name, text}`; turn/end is reported via `sawTurnEnd`.
 */
export function runSignalsFromEvents(records: unknown, afterSeq: number): { signals: RunSignal[]; lastSeq: number; sawTurnEnd: boolean } {
  let lastSeq = afterSeq
  let sawTurnEnd = false
  const signals: RunSignal[] = []
  if (!Array.isArray(records)) return { signals, lastSeq, sawTurnEnd }
  for (const rec of records) {
    const ev = eventOf(rec)
    if (ev === null || ev.seq === null || ev.seq <= afterSeq) continue
    if (ev.seq > lastSeq) lastSeq = ev.seq
    const data = ev.data
    if (ev.type === 'assistant/message') {
      const message = (data.message ?? {}) as Record<string, unknown>
      const text = extractText(message.content)
      if (text.length > 0) {
        signals.push({
          event: 'delta',
          data: { text, messageId: typeof message.id === 'string' ? message.id : null, seq: ev.seq, ...(typeof data.turn === 'number' ? { turn: data.turn } : {}), ...(typeof data.step === 'number' ? { step: data.step } : {}) },
        })
      }
    } else if (ev.type === 'tool/call') {
      signals.push({
        event: 'tool',
        data: {
          phase: 'call',
          callId: data.callId ?? data.id ?? null,
          name: data.name ?? data.tool ?? data.toolName ?? null,
          arguments: data.arguments ?? data.input ?? null,
          seq: ev.seq,
        },
      })
    } else if (ev.type === 'tool/result') {
      const message = (data.message ?? {}) as Record<string, unknown>
      signals.push({
        event: 'tool',
        data: {
          phase: 'result',
          callId: message.toolCallId ?? data.callId ?? null,
          name: typeof data.name === 'string' ? data.name : null,
          text: extractText(message.content).slice(0, 4000),
          seq: ev.seq,
        },
      })
    } else if (ev.type === 'turn/end') {
      sawTurnEnd = true
    }
  }
  return { signals, lastSeq, sawTurnEnd }
}

/** Extract the latest assistant text and its message id from session-log records. */
export function lastAssistantText(records: unknown, afterSeq = -1): { text: string; messageId: string | null; lastSeq: number } {
  let text = ''
  let messageId: string | null = null
  let lastSeq = afterSeq
  if (!Array.isArray(records)) return { text, messageId, lastSeq }
  for (const rec of records) {
    const ev = eventOf(rec)
    if (ev === null || ev.seq === null || ev.seq <= afterSeq) continue
    if (ev.seq > lastSeq) lastSeq = ev.seq
    if (ev.type === 'assistant/message') {
      const message = (ev.data.message ?? {}) as Record<string, unknown>
      const chunk = extractText(message.content)
      if (chunk.length > 0) {
        text += chunk
        if (typeof message.id === 'string') messageId = message.id
      }
    }
  }
  return { text, messageId, lastSeq }
}

// ── OpenAPI 3.1 description (frozen endpoint table; SDK generation source) ──────────────────────

type Json = Record<string, unknown>

function jsonResponse(description: string, schema: Json = { type: 'object' }): Json {
  return { description, content: { 'application/json': { schema } } }
}

const ERROR_RESPONSES: Json = {
  '401': jsonResponse('Missing/invalid/revoked bearer token', { $ref: '#/components/schemas/Error' }),
  '403': jsonResponse('Forbidden origin / insufficient scope', { $ref: '#/components/schemas/Error' }),
  '429': jsonResponse('Per-token rate limit exceeded (60 req/min by default)', { $ref: '#/components/schemas/Error' }),
}

const ID_PARAM = (name: string, description: string): Json => ({ name, in: 'path', required: true, description, schema: { type: 'string', minLength: 1, maxLength: 128 } })

export function openapiDocument(options: { version?: string; dshVersion?: string } = {}): Json {
  const version = options.version ?? VERSION
  const dshVersion = options.dshVersion ?? 'unknown'
  const ok = (description: string, schema: Json = { type: 'object' }): Json => ({ '200': jsonResponse(description, schema) })
  const secured: Json[] = [{ bearerAuth: [] }]
  const paths: Record<string, Json> = {
    '/health': {
      get: {
        operationId: 'health', tags: ['system'], summary: 'Liveness + version', security: secured,
        description: 'Any valid token (no scope required).',
        responses: { ...ok('Service health', { $ref: '#/components/schemas/Health' }), '401': ERROR_RESPONSES['401'] },
      },
    },
    '/models': {
      get: {
        operationId: 'models', tags: ['models'], summary: 'Available primary/auxiliary models (redacted, no keys)', security: secured, 'x-required-scope': 'read',
        responses: { ...ok('Models', { $ref: '#/components/schemas/Models' }), ...ERROR_RESPONSES },
      },
    },
    '/conversations': {
      get: {
        operationId: 'listConversations', tags: ['conversations'], summary: 'List conversations', security: secured, 'x-required-scope': 'read',
        parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } }, { name: 'cursor', in: 'query', schema: { type: 'string' } }],
        responses: { ...ok('Conversation page', { type: 'object', properties: { items: { type: 'array', items: { $ref: '#/components/schemas/Conversation' } }, nextCursor: { type: ['string', 'null'] } } }), ...ERROR_RESPONSES },
      },
      post: {
        operationId: 'createConversation', tags: ['conversations'], summary: 'Create a conversation', security: secured, 'x-required-scope': 'write',
        requestBody: { required: false, content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateConversation' } } } },
        responses: { '201': jsonResponse('Created', { type: 'object', properties: { conversationId: { type: 'string' }, conversation: { $ref: '#/components/schemas/Conversation' } } }), ...ERROR_RESPONSES },
      },
    },
    '/conversations/{id}': {
      get: {
        operationId: 'getConversation', tags: ['conversations'], summary: 'Conversation detail + messages', security: secured, 'x-required-scope': 'read',
        parameters: [ID_PARAM('id', 'Conversation (DSH session) id')],
        responses: { ...ok('Conversation + messages', { type: 'object', properties: { conversation: { $ref: '#/components/schemas/Conversation' }, messages: { type: 'array', items: { $ref: '#/components/schemas/Message' } } } }), ...ERROR_RESPONSES },
      },
    },
    '/conversations/{id}/messages': {
      post: {
        operationId: 'sendMessage', tags: ['conversations'], summary: 'Send a message (JSON or SSE when Accept: text/event-stream)', security: secured, 'x-required-scope': 'chat',
        parameters: [ID_PARAM('id', 'Conversation id')],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/SendMessage' } } } },
        responses: {
          '200': { description: 'Run accepted / completed (JSON) or SSE stream (event: delta|tool|done|error)', content: { 'application/json': { schema: { $ref: '#/components/schemas/MessageResult' } }, 'text/event-stream': { schema: { type: 'string', description: 'SSE frames: event: delta|tool|done|error, data: JSON' } } } },
          ...ERROR_RESPONSES,
        },
      },
    },
    '/conversations/{id}/cancel': {
      post: {
        operationId: 'cancelConversation', tags: ['conversations'], summary: 'Cancel the current turn', security: secured, 'x-required-scope': 'chat',
        parameters: [ID_PARAM('id', 'Conversation id')], responses: { ...ok('Cancel result', { type: 'object', properties: { cancelled: { type: 'boolean' } } }), ...ERROR_RESPONSES },
      },
    },
    '/runs/{runId}/events': {
      get: {
        operationId: 'runEvents', tags: ['runs'], summary: 'Replay/poll a run as SSE (buffer: 10 minutes)', security: secured, 'x-required-scope': 'chat',
        parameters: [ID_PARAM('runId', 'Run id returned by sendMessage')],
        responses: { '200': { description: 'SSE stream', content: { 'text/event-stream': { schema: { type: 'string' } } } }, '404': jsonResponse('run_not_found', { $ref: '#/components/schemas/Error' }), ...ERROR_RESPONSES },
      },
    },
    '/notes': {
      get: {
        operationId: 'listNotes', tags: ['notes'], summary: 'List / search notes', security: secured, 'x-required-scope': 'read',
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string' }, description: 'Full-text search (notes.search); results carry score/snippet; window capped at 100 results' },
          { name: 'folder', in: 'query', schema: { type: 'string' }, description: 'Folder id filter (alias of folderId → notes option folderId)' },
          { name: 'folderId', in: 'query', schema: { type: 'string' } },
          { name: 'tag', in: 'query', schema: { type: 'string' } },
          { name: 'includeDeleted', in: 'query', schema: { type: 'boolean' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 500, default: 50 } },
          { name: 'cursor', in: 'query', schema: { type: 'string' } },
        ],
        responses: { ...ok('Notes page'), ...ERROR_RESPONSES },
      },
      post: {
        operationId: 'createNote', tags: ['notes'], summary: 'Create a note', security: secured, 'x-required-scope': 'write',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } },
        responses: { '201': jsonResponse('Created note'), ...ERROR_RESPONSES },
      },
    },
    '/notes/{id}': {
      get: { operationId: 'getNote', tags: ['notes'], summary: 'Read a note', security: secured, 'x-required-scope': 'read', parameters: [ID_PARAM('id', 'Note id')], responses: { ...ok('Note'), ...ERROR_RESPONSES } },
      patch: {
        operationId: 'updateNote', tags: ['notes'], summary: 'Update a note', security: secured, 'x-required-scope': 'write', parameters: [ID_PARAM('id', 'Note id')],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } }, responses: { ...ok('Updated note'), ...ERROR_RESPONSES },
      },
      delete: { operationId: 'deleteNote', tags: ['notes'], summary: 'Delete a note', security: secured, 'x-required-scope': 'write', parameters: [ID_PARAM('id', 'Note id')], responses: { ...ok('Deletion result'), ...ERROR_RESPONSES } },
    },
    '/tasks': {
      get: {
        operationId: 'listTasks', tags: ['tasks'], summary: 'List tasks', security: secured, 'x-required-scope': 'read',
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string' }, description: 'One status or a comma-separated list (todo options status string|string[])' },
          { name: 'project', in: 'query', schema: { type: 'string' }, description: 'Project id filter (alias of projectId → todo option projectId)' },
          { name: 'projectId', in: 'query', schema: { type: 'string' } },
          { name: 'tag', in: 'query', schema: { type: 'string' } },
          { name: 'hideDone', in: 'query', schema: { type: 'boolean' } },
          { name: 'from', in: 'query', schema: { type: 'string' }, description: 'dueAt lower bound (ISO)' },
          { name: 'to', in: 'query', schema: { type: 'string' }, description: 'dueAt upper bound (ISO)' },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 500, default: 100 } },
          { name: 'cursor', in: 'query', schema: { type: 'string' } },
        ],
        responses: { ...ok('Tasks page'), ...ERROR_RESPONSES },
      },
      post: {
        operationId: 'createTask', tags: ['tasks'], summary: 'Create a task', security: secured, 'x-required-scope': 'write',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } }, responses: { '201': jsonResponse('Created task'), ...ERROR_RESPONSES },
      },
    },
    '/tasks/{id}': {
      get: { operationId: 'getTask', tags: ['tasks'], summary: 'Read a task', security: secured, 'x-required-scope': 'read', parameters: [ID_PARAM('id', 'Task id')], responses: { ...ok('Task'), ...ERROR_RESPONSES } },
      patch: {
        operationId: 'updateTask', tags: ['tasks'], summary: 'Update a task', security: secured, 'x-required-scope': 'write', parameters: [ID_PARAM('id', 'Task id')],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } }, responses: { ...ok('Updated task'), ...ERROR_RESPONSES },
      },
      delete: { operationId: 'deleteTask', tags: ['tasks'], summary: 'Delete a task', security: secured, 'x-required-scope': 'write', parameters: [ID_PARAM('id', 'Task id')], responses: { ...ok('Deletion result'), ...ERROR_RESPONSES } },
    },
    '/tasks/{id}/complete': {
      post: {
        operationId: 'completeTask', tags: ['tasks'], summary: 'Mark a task complete', security: secured, 'x-required-scope': 'write', parameters: [ID_PARAM('id', 'Task id')],
        requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } }, responses: { ...ok('Completion result'), ...ERROR_RESPONSES },
      },
    },
    '/workflows': {
      get: { operationId: 'listWorkflows', tags: ['workflows'], summary: 'List workflows', security: secured, 'x-required-scope': 'read', responses: { ...ok('Workflows', { type: 'object', properties: { workflows: { type: 'array', items: { type: 'object' } }, total: { type: 'integer' } } }), ...ERROR_RESPONSES } },
    },
    '/workflows/{id}/run': {
      post: {
        operationId: 'runWorkflow', tags: ['workflows'], summary: 'Trigger a workflow run', security: secured, 'x-required-scope': 'write', parameters: [ID_PARAM('id', 'Workflow id')],
        requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', properties: { payload: { type: 'object' } } } } } },
        responses: { ...ok('Run record', { type: 'object' }), ...ERROR_RESPONSES },
      },
    },
    '/events': {
      get: {
        operationId: 'events', tags: ['events'], summary: 'Subscribe to app events (WebSocket Upgrade, or Accept: text/event-stream)', security: secured, 'x-required-scope': 'read',
        description: 'WebSocket frames: {"type":"ready"}, {"type":"event","event":"<name>","payload":{…},"ts":…,"seq":…}; SSE: event: <name>\\ndata: {"name","payload","ts","seq"}.',
        responses: { '101': { description: 'WebSocket upgrade (switching protocols)' }, '200': { description: 'SSE stream', content: { 'text/event-stream': { schema: { type: 'string' } } } }, '426': jsonResponse('Upgrade or Accept: text/event-stream required', { $ref: '#/components/schemas/Error' }), ...ERROR_RESPONSES },
      },
    },
    '/openapi.json': {
      get: { operationId: 'openapi', tags: ['system'], summary: 'This OpenAPI 3.1 document', security: secured, 'x-required-scope': 'read', responses: { ...ok('OpenAPI 3.1 document'), ...ERROR_RESPONSES } },
    },
    '/admin/status': {
      get: { operationId: 'adminStatus', tags: ['admin'], summary: 'External API + kernel status (no credentials / raw logs)', security: secured, 'x-required-scope': 'admin', responses: { ...ok('Status'), ...ERROR_RESPONSES } },
    },
    '/admin/tokens': {
      get: { operationId: 'adminListTokens', tags: ['admin'], summary: 'List tokens (hashes never returned)', security: secured, 'x-required-scope': 'admin', responses: { ...ok('Tokens', { type: 'object', properties: { tokens: { type: 'array', items: { $ref: '#/components/schemas/Token' } }, total: { type: 'integer' } } }), ...ERROR_RESPONSES } },
      post: {
        operationId: 'adminCreateToken', tags: ['admin'], summary: 'Create a token (plaintext returned once)', security: secured, 'x-required-scope': 'admin',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['scopes'], properties: { label: { type: 'string', maxLength: MAX_LABEL_LENGTH }, scopes: { type: 'array', items: { type: 'string', enum: [...SCOPES] }, minItems: 1 } } } } } },
        responses: { '201': jsonResponse('Token created', { type: 'object', properties: { token: { type: 'string', pattern: '^mcx_[A-Za-z0-9_-]{43}$' }, record: { $ref: '#/components/schemas/Token' } } }), ...ERROR_RESPONSES },
      },
    },
    '/admin/tokens/{id}': {
      delete: { operationId: 'adminRevokeToken', tags: ['admin'], summary: 'Revoke a token (immediately invalid)', security: secured, 'x-required-scope': 'admin', parameters: [ID_PARAM('id', 'Token id')], responses: { ...ok('Revocation result', { type: 'object', properties: { revoked: { type: 'boolean' }, id: { type: 'string' } } }), '404': ERROR_RESPONSES['401'] && jsonResponse('token_not_found', { $ref: '#/components/schemas/Error' }), ...ERROR_RESPONSES } },
    },
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'my-chat External API',
      version,
      description: `Local-only external API of the my-chat ${version} desktop app (kernel DSH ${dshVersion}). Listens on 127.0.0.1 only while enabled; Bearer tokens (mcx_…) carry scopes read|write|chat|admin. Requests are limited to 60/min per token by default and bodies to 10 MB.`,
      license: { name: 'MIT' },
    },
    servers: [{ url: 'http://127.0.0.1:{port}/ext/v1', description: 'Loopback listener; port is OS-assigned while enabled', variables: { port: { default: '0', description: 'mychat_ext.config.port' } } }],
    security: [{ bearerAuth: [] }],
    tags: [
      { name: 'system' },
      { name: 'models' },
      { name: 'conversations' },
      { name: 'runs' },
      { name: 'notes' },
      { name: 'tasks' },
      { name: 'workflows' },
      { name: 'events' },
      { name: 'admin' },
    ],
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'mcx_<43 base64url chars>' } },
      schemas: {
        Error: {
          type: 'object',
          required: ['error'],
          properties: { error: { type: 'object', required: ['code', 'message', 'requestId'], properties: { code: { type: 'string' }, message: { type: 'string' }, requestId: { type: 'string' }, details: { type: 'object' } } } },
        },
        Health: { type: 'object', properties: { status: { const: 'ok' }, version: { type: 'string' }, dshVersion: { type: 'string' }, uptimeMs: { type: 'integer' }, service: { const: PACKAGE } } },
        Models: { type: 'object', properties: { default: { type: ['object', 'null'], properties: { provider: { type: 'string' }, model: { type: 'string' } } }, providers: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, models: { type: 'array', items: { type: 'object' } } } } } } },
        Conversation: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, preset: { type: 'string' }, cwd: { type: ['string', 'null'] }, createdAt: { type: 'string' }, updatedAt: { type: 'string' }, running: { type: 'boolean' } } },
        CreateConversation: { type: 'object', properties: { title: { type: 'string', maxLength: 200 }, preset: { type: 'string' }, model: { type: 'object', properties: { provider: { type: 'string' }, model: { type: 'string' } } }, cwd: { type: 'string' }, metadata: { type: 'object' } } },
        Message: { type: 'object', properties: { id: { type: ['string', 'null'] }, role: { type: 'string', enum: ['user', 'assistant', 'tool'] }, text: { type: 'string' }, seq: { type: 'integer' }, time: { type: ['integer', 'null'] }, type: { type: 'string' } } },
        SendMessage: { type: 'object', required: ['text'], properties: { text: { type: 'string', maxLength: MAX_MESSAGE_CHARS }, attachments: { type: 'array', maxItems: 0, items: {} }, wait: { type: 'string', enum: ['none', 'done'], default: 'done' }, timeoutMs: { type: 'integer', minimum: 1000, maximum: MAX_WAIT_TIMEOUT_MS, default: DEFAULT_WAIT_TIMEOUT_MS } } },
        MessageResult: { type: 'object', properties: { runId: { type: 'string' }, messageId: { type: ['string', 'null'] }, status: { type: 'string', enum: ['accepted', 'running', 'completed', 'failed', 'cancelled', 'timeout'] }, text: { type: 'string' } } },
        Token: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' }, scopes: { type: 'array', items: { type: 'string', enum: [...SCOPES] } }, prefix: { type: 'string' }, createdAt: { type: 'string' }, lastUsedAt: { type: ['string', 'null'] }, requestCount: { type: 'integer' }, revoked: { type: 'boolean' }, revokedAt: { type: ['string', 'null'] } } },
      },
    },
  }
}

export function jsonSafe(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value === undefined ? null : value))
  } catch {
    return null
  }
}

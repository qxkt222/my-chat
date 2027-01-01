/**
 * @mychat/kernel-mcp — pure policy / audit / naming logic (00-FREEZE R24, FR-MCP-1, §5.1 mychat_mcp).
 *
 * No DSH or cordis imports: this module is a standalone esbuild entry (`lib/pure.js`) so unit tests can
 * exercise the R24 decision table (allow / ask / deny, grants, lite whitelist, audit redaction, reference
 * naming) without an assembled kernel. The runtime plugin (`src/index.ts` → `lib/index.js`) imports the
 * same functions.
 *
 * Source of truth for every rule here is the legacy Rust MCP modules (0.5.0 `src-tauri/src/commands/mcp/`
 * permissions.rs / grants.rs / audit.rs / lite.rs / servers.rs) and the frozen R24 decision:
 *   tool name `mcp__<serverName>__<rawTool>` → policies (default ask) → active grant → allow, else ask.
 */
import { createHash } from 'node:crypto'

export type PolicyAction = 'allow' | 'ask' | 'deny'
/** Outcome of the policy table (before the approval round-trip for `ask`). */
export type PermissionDecision = 'allow' | 'ask' | 'deny'

/** Legacy grant cap: 365 days (grants.rs MAX_GRANT_MINUTES). */
export const MAX_GRANT_MINUTES = 525_600
/** Legacy audit ring size (audit.rs: rolling ≤ 500 entries). */
export const AUDIT_RING_LIMIT = 500
/** Legacy audit args preview cap (audit.rs: redact_args_preview(args, 200)). */
export const AUDIT_PREVIEW_MAX_CHARS = 200
/** Env vars an MCP server may never override (servers.rs BLOCKED_ENV_KEYS, case-insensitive; `DYLD_` prefix too). */
export const BLOCKED_ENV_KEYS: readonly string[] = [
  'PATH',
  'NODE_OPTIONS',
  'NODE_PATH',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'PYTHONPATH',
  'PYTHONHOME',
  'PYTHONSTARTUP',
  'BASH_ENV',
  'ENV',
  'RUBYOPT',
  'PERL5OPT',
]
/** DSH `serverName` grammar (dsh-mcp-client SERVER_NAME_PATTERN). */
export const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/
/** Persisted secret marker inside `mychat_mcp.servers[].env` (02 §4.8). */
export const SECRET_MARKER_PREFIX = '@@secret:'
/** DSH MCP client template token (dsh-mcp-client templates.ts). */
export const CREDENTIAL_TOKEN = /^\$\{credential:([A-Za-z_][A-Za-z0-9_]*)\}$/
/** Vault reference grammar for MCP env references (FR-CRED-2). */
export const MCP_REF_PATTERN = /^MYCHAT_MCP_[A-Z0-9_]+$/

// ── key escape (identical to kernel-migrate src/util.ts k()/unk()) ────────────────────────────────

/** Escape a per-record storage key into `[a-zA-Z0-9_-]` (02 §4 `k()`). */
export function k(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    const code = value.charCodeAt(i)
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-') {
      out += ch
    } else {
      out += '_' + code.toString(16).toUpperCase().padStart(4, '0')
    }
  }
  return out
}

/** Inverse of {@link k}. */
export function unk(escaped: string): string {
  let out = ''
  for (let i = 0; i < escaped.length; i += 1) {
    if (escaped[i] === '_' && i + 5 <= escaped.length && /^[0-9A-F]{4}$/.test(escaped.slice(i + 1, i + 5))) {
      out += String.fromCharCode(parseInt(escaped.slice(i + 1, i + 5), 16))
      i += 4
    } else {
      out += escaped[i]!
    }
  }
  return out
}

/** Table key of `policies` / `grants` / `lite_tools`: `k(serverId)__k(tool)` (02 §4.8). */
export function policyKey(serverId: string, tool: string): string {
  return `${k(serverId)}__${k(tool)}`
}

// ── reference naming (R18 / FR-CRED-2; mirrors Rust legacy_migration util.rs) ───────────────────

/** Uppercase ASCII alphanumerics; every other run collapses to one `_`, trimmed (util.rs sanitize_upper). */
export function sanitizeUpper(raw: string): string {
  let out = ''
  let lastUs = false
  for (const ch of String(raw)) {
    if (/^[A-Za-z0-9]$/.test(ch)) {
      out += ch.toUpperCase()
      lastUs = false
    } else if (!lastUs) {
      out += '_'
      lastUs = true
    }
  }
  return out.replace(/^_+|_+$/g, '')
}

function sha1Hex(data: string): string {
  return createHash('sha1').update(data, 'utf8').digest('hex')
}

function withHashSuffix(prefix: string, body: string, hashSource: string): string {
  const suffix = `_${sha1Hex(hashSource).slice(0, 6).toUpperCase()}`
  const maxBody = Math.max(0, 64 - prefix.length - suffix.length)
  const trimmed = body.slice(0, maxBody).replace(/_+$/g, '')
  return `${prefix}${trimmed}${suffix}`
}

/** `MYCHAT_MCP_<ID>_<VARHASH>` vault reference for one server env var (≤64 chars; util.rs mcp_ref). */
export function mcpRef(serverId: string, varName: string): string {
  const rawId = sanitizeUpper(serverId) || 'SERVER'
  const rawVar = sanitizeUpper(varName) || 'VAR'
  const candidate = `MYCHAT_MCP_${rawId}_${rawVar}`
  if (candidate.length <= 64) return candidate
  return withHashSuffix(`MYCHAT_MCP_${rawId}_`, rawVar, `${serverId}\u001f${varName}`)
}

/** Normalise an old display name/id into the DSH `serverName` grammar `[A-Za-z0-9_-]{1,32}` (same as migrate). */
export function normalizeServerName(oldName: string, id: string, taken: Set<string>): string {
  let base = String(oldName ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
  if (base === '') base = `mcp-${sha1Hex(id).slice(0, 8)}`
  if (base.length > 32) base = base.slice(0, 32)
  let candidate = base
  if (taken.has(candidate)) candidate = `${base.slice(0, 25)}-${sha1Hex(id).slice(0, 6)}`.slice(0, 32)
  let n = 2
  const root = candidate
  while (taken.has(candidate)) candidate = `${root.slice(0, 28)}-${n++}`
  taken.add(candidate)
  return candidate
}

/** True when an env key would change dynamic-library / interpreter resolution of the MCP child. */
export function isBlockedEnvKey(key: string): boolean {
  const upper = String(key).toUpperCase()
  return BLOCKED_ENV_KEYS.includes(upper) || upper.startsWith('DYLD_')
}

/** Validate the command/args/env half of a server input. Returns an error message or null. */
export function validateServerFields(input: { command?: unknown; args?: unknown; env?: unknown }): string | null {
  if (typeof input.command !== 'string' || input.command.trim() === '') return 'command 不能为空'
  if (input.args !== undefined) {
    if (!Array.isArray(input.args) || input.args.some(a => typeof a !== 'string')) return 'args 必须是字符串数组'
  }
  if (input.env !== undefined) {
    if (input.env === null || typeof input.env !== 'object' || Array.isArray(input.env)) return 'env 必须是字符串键值对象'
    for (const [name, value] of Object.entries(input.env as Record<string, unknown>)) {
      if (name.trim() === '') return 'env 变量名不能为空'
      if (isBlockedEnvKey(name)) {
        return `env 不允许覆盖高危变量 ${name}：它会改变子进程的库/模块/解释器搜索路径，可能导致任意代码执行；如确需请直接写进 command`
      }
      if (typeof value !== 'string') return `env.${name} 必须是字符串`
    }
  }
  return null
}

export type EnvStorageResult = { kind: 'empty' } | { kind: 'marker'; ref: string } | { kind: 'plaintext'; ref: string }

/**
 * Classify one submitted env value: empty stays empty; `@@secret:REF` and `${credential:REF}` keep the
 * reference; anything else is a new plaintext secret to be stored in the vault under `mcpRef(serverId, name)`.
 */
export function classifyEnvValue(serverId: string, name: string, value: string): EnvStorageResult {
  if (value === '') return { kind: 'empty' }
  if (value.startsWith(SECRET_MARKER_PREFIX)) {
    const ref = value.slice(SECRET_MARKER_PREFIX.length)
    if (!MCP_REF_PATTERN.test(ref)) throw new TypeError(`env.${name}: 不是合法的 @@secret: 引用`)
    return { kind: 'marker', ref }
  }
  const token = CREDENTIAL_TOKEN.exec(value)
  if (token !== null) return { kind: 'marker', ref: token[1]! }
  return { kind: 'plaintext', ref: mcpRef(serverId, name) }
}

/** Turn one stored env value (`@@secret:REF` / plain) into the DSH client template (`${credential:REF}`). */
export function envValueToTemplate(value: string): string {
  if (typeof value !== 'string' || value === '') return ''
  if (value.startsWith(SECRET_MARKER_PREFIX)) return `\${credential:${value.slice(SECRET_MARKER_PREFIX.length)}}`
  return value
}

/**
 * Project one stored `mychat_mcp.servers` record onto the `mcp-manager.config.servers.<serverName>` entry
 * that the pre-boot overlay compiler (`@mychat/kernel-overlay`, 00-FREEZE §3.1) must emit (FR-MCP-1).
 */
export function toOverlayServerEntry(record: any): {
  transport: 'stdio'
  command: string
  args: string[]
  env: Record<string, string>
} {
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries((record?.env ?? {}) as Record<string, string>)) {
    env[name] = envValueToTemplate(String(value))
  }
  return {
    transport: 'stdio',
    command: String(record?.command ?? ''),
    args: Array.isArray(record?.args) ? record.args.map(String) : [],
    env,
  }
}

// ── tool-name parsing ───────────────────────────────────────────────────────────────────────────

export interface McpToolNameParts {
  serverName: string
  tool: string
}

/** Split `mcp__<serverName>__<rawTool>` at the first `__` after the prefix. Non-MCP names → null. */
export function parseMcpToolName(name: unknown): McpToolNameParts | null {
  if (typeof name !== 'string' || !name.startsWith('mcp__')) return null
  const rest = name.slice('mcp__'.length)
  const sep = rest.indexOf('__')
  if (sep <= 0 || sep + 2 >= rest.length) return null
  return { serverName: rest.slice(0, sep), tool: rest.slice(sep + 2) }
}

/**
 * Resolve an MCP public tool name against the configured `serverName`s. Server names may themselves
 * contain `__`, so the longest matching `mcp__<serverName>__` prefix wins; otherwise the first-`__` split.
 */
export function resolveMcpToolName(name: unknown, serverNames: readonly string[]): McpToolNameParts | null {
  if (typeof name !== 'string' || !name.startsWith('mcp__')) return null
  let best: McpToolNameParts | null = null
  for (const serverName of serverNames) {
    if (typeof serverName !== 'string' || serverName === '') continue
    const prefix = `mcp__${serverName}__`
    if (name.startsWith(prefix) && name.length > prefix.length) {
      if (best === null || serverName.length > best.serverName.length) {
        best = { serverName, tool: name.slice(prefix.length) }
      }
    }
  }
  return best ?? parseMcpToolName(name)
}

// ── R24 decision table ──────────────────────────────────────────────────────────────────────────

export interface PolicyLike {
  serverId: string
  tool: string
  action: string
}
export interface GrantLike {
  serverId: string
  tool: string
  expiresAt: number
  /** One-time grant: authorizes exactly one call and is consumed by it. */
  oneTime?: boolean
}

/** A grant is active when it never expires (`expiresAt === 0`, legacy permanent) or has not expired yet. */
export function isGrantActive(grant: Pick<GrantLike, 'expiresAt'>, nowSecs: number): boolean {
  if (typeof grant.expiresAt !== 'number' || !Number.isFinite(grant.expiresAt)) return false
  if (grant.expiresAt === 0) return true
  return grant.expiresAt > nowSecs
}

/**
 * Legacy three-state permission table (permissions.rs decide_permission), highest priority first:
 *   1. tool-level `deny` or server-level `*` deny → deny (deny always wins)
 *   2. tool-level `allow` → allow
 *   3. tool-level `ask` → ask (a more specific policy beats the wildcard)
 *   4. server-level `*` allow → allow
 *   5. server-level `*` ask → ask
 *   6. an active grant for the tool or `*` → allow
 *   7. otherwise (including no policy at all) → ask
 */
export function decidePermission(
  policies: readonly PolicyLike[],
  grants: readonly GrantLike[],
  serverId: string,
  tool: string,
  nowSecs: number,
): PermissionDecision {
  const hit = (wantTool: string, action: PolicyAction): boolean =>
    policies.some(p => p.serverId === serverId && p.tool === wantTool && p.action === action)
  if (hit(tool, 'deny') || hit('*', 'deny')) return 'deny'
  if (hit(tool, 'allow')) return 'allow'
  if (hit(tool, 'ask')) return 'ask'
  if (hit('*', 'allow')) return 'allow'
  if (hit('*', 'ask')) return 'ask'
  if (grants.some(g => g.serverId === serverId && (g.tool === '*' || g.tool === tool) && isGrantActive(g, nowSecs))) return 'allow'
  return 'ask'
}

/**
 * Which grant (if any) a call will consume: only one-time grants that are still active and whose tool
 * matches; permanent/temporary grants and explicit allow policies are never consumed.
 */
export function consumableOneTimeGrants(grants: readonly GrantLike[], serverId: string, tool: string, nowSecs: number): GrantLike[] {
  return grants.filter(
    g => g.serverId === serverId && (g.tool === '*' || g.tool === tool) && g.oneTime === true && isGrantActive(g, nowSecs),
  )
}

/**
 * Expiry instant (unix seconds; 0 = permanent) of a grant lasting `grantMinutes` (grants.rs grant_expiry_secs).
 * Throws RangeError for negative/over-limit minutes and for overflow.
 */
export function computeGrantExpiry(nowSecs: number, grantMinutes: number): number {
  if (typeof grantMinutes !== 'number' || !Number.isInteger(grantMinutes) || grantMinutes < 0 || grantMinutes > MAX_GRANT_MINUTES) {
    throw new RangeError(`grantMinutes 必须在 0..=${MAX_GRANT_MINUTES} 之间（收到 ${String(grantMinutes)}）`)
  }
  if (grantMinutes === 0) return 0
  const expiresAt = nowSecs + grantMinutes * 60
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= nowSecs) throw new RangeError('授权过期时间计算溢出')
  return expiresAt
}

// ── conversation lite whitelist (lite.rs) ───────────────────────────────────────────────────────

export interface LiteLike {
  serverId: string
  tool: string
  on: boolean
}

/**
 * Whether the conversation lite whitelist admits `(serverId, tool)`:
 * an explicit exclusion (`on:false`, exact or `*`) wins over everything; otherwise an allow entry
 * (`on:true`, exact tool or the server wildcard `*`) admits it. Empty whitelist → nothing allowed.
 */
export function isLiteAllowed(liteEntries: readonly LiteLike[], serverId: string, tool: string): boolean {
  const match = (want: boolean): boolean =>
    liteEntries.some(e => e.serverId === serverId && e.on === want && (e.tool === tool || e.tool === '*'))
  if (match(false)) return false
  return match(true)
}

/** Split lite entries into the visible allow list and the explicit exclusion tombstones. */
export function liteLists(liteEntries: readonly LiteLike[]): { allows: Array<{ serverId: string; tool: string }>; excludes: Array<{ serverId: string; tool: string }> } {
  const allows: Array<{ serverId: string; tool: string }> = []
  const excludes: Array<{ serverId: string; tool: string }> = []
  for (const e of liteEntries) {
    if (e.on === true) allows.push({ serverId: e.serverId, tool: e.tool })
    else excludes.push({ serverId: e.serverId, tool: e.tool })
  }
  allows.sort((a, b) => (a.serverId === b.serverId ? a.tool.localeCompare(b.tool) : a.serverId.localeCompare(b.serverId)))
  excludes.sort((a, b) => (a.serverId === b.serverId ? a.tool.localeCompare(b.tool) : a.serverId.localeCompare(b.serverId)))
  return { allows, excludes }
}

/**
 * Next lite table state after `setLiteTool(serverId, tool, allowed)` (lite.rs set_lite_tool):
 *  - allowing writes/overwrites an allow entry;
 *  - disallowing a specific tool while the server wildcard `*` is on leaves an explicit exclusion (`on:false`);
 *  - disallowing `*` (or a tool without a wildcard) removes the entry, and removing `*` clears old exclusions.
 * Pure: returns the full next entry list.
 */
export function applyLiteSet(liteEntries: readonly LiteLike[], serverId: string, tool: string, allowed: boolean): LiteLike[] {
  const others = liteEntries.filter(e => !(e.serverId === serverId && e.tool === tool)).map(e => ({ ...e }))
  if (allowed) {
    others.push({ serverId, tool, on: true })
    return others
  }
  const wildcardOn = liteEntries.some(e => e.serverId === serverId && e.tool === '*' && e.on === true)
  if (tool !== '*' && wildcardOn) {
    others.push({ serverId, tool, on: false })
    return others
  }
  if (tool === '*') return others.filter(e => !(e.serverId === serverId && e.on === false))
  return others
}

// ── audit redaction / keys (audit.rs) ───────────────────────────────────────────────────────────

/** Key names that redact wholesale (case-insensitive substring). */
export function isSensitiveAuditKey(key: string): boolean {
  const lower = String(key).toLowerCase()
  return ['key', 'token', 'secret', 'password', 'auth'].some(needle => lower.includes(needle))
}

function containsPrefixedToken(lower: string, prefix: string): boolean {
  let from = 0
  for (;;) {
    const i = lower.indexOf(prefix, from)
    if (i < 0) return false
    let n = 0
    for (let j = i + prefix.length; j < lower.length; j += 1) {
      const c = lower[j]!
      if (/[a-z0-9_-]/.test(c)) n += 1
      else break
    }
    if (n >= 8) return true
    from = i + 1
  }
}

function containsLongBase64Run(value: string): boolean {
  let run = 0
  for (const c of value) {
    if (/[A-Za-z0-9+/=_-]/.test(c)) {
      run += 1
      if (run >= 40) return true
    } else run = 0
  }
  return false
}

function containsUrlCredentials(value: string): boolean {
  const schemeEnd = value.indexOf('://')
  if (schemeEnd < 0) return false
  const authority = value.slice(schemeEnd + 3).split(/[/?#]/)[0] ?? ''
  const at = authority.lastIndexOf('@')
  if (at < 0) return false
  return authority.slice(0, at).includes(':')
}

/** Value-level secret heuristics (audit.rs looks_like_secret). */
export function looksLikeSecret(value: string): boolean {
  const lower = value.toLowerCase()
  return (
    lower.includes('bearer ') ||
    containsPrefixedToken(lower, 'sk-') ||
    containsPrefixedToken(lower, 'ghp_') ||
    containsLongBase64Run(value) ||
    containsUrlCredentials(value)
  )
}

/** Recursively redact a JSON value: sensitive keys → `***`, secret-looking strings → `***`. */
export function redactAuditValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactAuditValue)
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out[key] = isSensitiveAuditKey(key) ? '***' : redactAuditValue(inner)
    }
    return out
  }
  if (typeof value === 'string' && looksLikeSecret(value)) return '***'
  return value
}

/** Args preview for the audit log: redact, serialise with JSON.stringify, truncate to `maxChars` chars. */
export function redactArgsPreview(args: unknown, maxChars: number = AUDIT_PREVIEW_MAX_CHARS): string {
  let text: string
  try {
    text = JSON.stringify(redactAuditValue(args ?? {}))
  } catch {
    text = '"[unserializable]"'
  }
  if (typeof text !== 'string') text = 'null'
  return [...text].slice(0, maxChars).join('')
}

/** Audit record key: `k('<ts13>_<seq6>_<tool>')` — fixed width so key order is chronological (02 §4.8). */
export function auditKey(tsSecs: number, seq: number, tool: string): string {
  const ts = String(Math.max(0, Math.trunc(tsSecs))).padStart(13, '0')
  const s = String(((Math.trunc(seq) % 1_000_000) + 1_000_000) % 1_000_000).padStart(6, '0')
  return k(`${ts}_${s}_${tool}`)
}

/** Keys of audit entries to drop so that at most `limit` newest entries remain (sorted oldest-first input). */
export function auditKeysToTrim(sortedKeysAscending: readonly string[], limit: number = AUDIT_RING_LIMIT): string[] {
  const excess = sortedKeysAscending.length - limit
  return excess > 0 ? sortedKeysAscending.slice(0, excess) : []
}

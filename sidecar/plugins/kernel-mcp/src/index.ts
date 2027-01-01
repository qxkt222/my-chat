/**
 * @mychat/kernel-mcp — `mcpPolicy` Remote namespace + R24 enforcement (W5-D).
 *
 * 00-FREEZE R24 / FR-MCP-1 / §5.1 `mychat_mcp` (single: servers, policies, grants, audit, lite_tools):
 *   - authority = the my-chat domain `mychat_mcp` (NOT DSH `mcpManager.updatePermissions`);
 *   - `tools/pre-execute` waterfall: tool names `mcp__<serverName>__<tool>` → policies (default `ask`)
 *     → active grants (permanent / temporary / one-time) → `allow`, else `ask` → `ctx.approval.request`
 *     and, once approved, a one-time grant is written and consumed by that call (old 「允许一次」; the
 *     DSH approval vocabulary is `allowed-once` only, permanent grants come from `grantTool(…, 0)`);
 *   - every decision (allow / deny / approval outcome) appends an audit record; ring keeps 500;
 *   - conversation lite whitelist: `tools.restrict({allow})` on the session scope for lite sessions
 *     (preset `chat`, or a work session whose `mychat_chat` metadata says `workMode: 'chat'`) plus a
 *     defense-in-depth check in `tools/pre-execute`;
 *   - config bridge: `servers.*` CRUD writes `mychat_mcp.servers` in the overlay input shape
 *     (`serverName`, `@@secret:REF` env markers) and emits `kernel.configChanged {reason:'mcp'}` over
 *     the host pipe so Rust recompiles `$DSH_HOME/cordis.patch.yml` and restarts the sidecar;
 *     the pre-boot overlay compiler (`@mychat/kernel-overlay`) turns enabled rows into
 *     `mcp-manager.config.servers.<serverName>` (`toOverlayServerEntry`);
 *   - `mcpManager` passthrough: `managerList` / `managerRestart` / `managerProbe`.
 */
import { randomBytes } from 'node:crypto'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { markRemoteMethods } from './remote-marker'
import {
  AUDIT_RING_LIMIT,
  SECRET_MARKER_PREFIX,
  SERVER_NAME_PATTERN,
  applyLiteSet,
  auditKey,
  auditKeysToTrim,
  classifyEnvValue,
  computeGrantExpiry,
  consumableOneTimeGrants,
  decidePermission,
  isGrantActive,
  isLiteAllowed,
  k,
  liteLists,
  normalizeServerName,
  policyKey,
  redactArgsPreview,
  resolveMcpToolName,
  toOverlayServerEntry,
  validateServerFields,
} from './pure'

export * from './pure'

const PACKAGE = '@mychat/kernel-mcp'
const SERVICE = 'mcpPolicy'
const DOMAIN = 'mychat_mcp'
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

// ── domain spec (frozen §5.1 / 02 §4.8; passthrough so unknown old fields survive) ───────────────

const mcpSpec = defineDomain({
  name: 'mychat_mcp',
  version: 1,
  tables: {
    servers: domainTable(
      z
        .object({
          id: z.string(),
          name: z.string(),
          serverName: z.string(),
          transport: z.literal('stdio'),
          command: z.string(),
          args: z.array(z.string()),
          env: z.record(z.string(), z.string()),
          enabled: z.boolean(),
          createdAt: z.string().nullable(),
          legacy: z.record(z.string(), z.any()).optional(),
        })
        .passthrough(),
    ),
    policies: domainTable(
      z
        .object({
          serverId: z.string(),
          tool: z.string(),
          action: z.enum(['allow', 'ask', 'deny']),
          legacyKey: z.string().optional(),
        })
        .passthrough(),
    ),
    grants: domainTable(z.object({ serverId: z.string(), tool: z.string(), expiresAt: z.number() }).passthrough()),
    audit: domainTable(
      z
        .object({
          ts: z.number(),
          serverId: z.string(),
          serverName: z.string(),
          tool: z.string(),
          argsPreview: z.string(),
          ok: z.boolean(),
        })
        .passthrough(),
    ),
    lite_tools: domainTable(z.object({ serverId: z.string(), tool: z.string(), on: z.boolean() }).passthrough()),
  },
  global: {
    schema: z.object({ schemaVersion: z.literal(1), route: z.literal('dsh-mcp-client') }).passthrough(),
    initial: { schemaVersion: 1 as const, route: 'dsh-mcp-client' as const },
  },
})

function fail(code: string, message: string): never {
  throw new RemoteError(code, message, {})
}

function nowIso(): string {
  return new Date().toISOString()
}

function nowSecs(): number {
  return Math.floor(Date.now() / 1000)
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export class McpKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']

  private domainPromise: Promise<any> | null = null
  private auditSeq: number
  private readonly pendingAudit = new Map<string, string>()
  private readonly liteScoped = new Set<object>()
  private readonly liteState = new Map<object, { allowKey: string; dispose: () => void }>()
  private liteReapplying = false

  constructor(ctx: any) {
    super(ctx, SERVICE)
    const own: any = (this as any).ctx
    this.auditSeq = Math.floor(Math.random() * 1_000_000)
    own.effect(() => () => {
      const pending = this.domainPromise
      this.domainPromise = null
      for (const state of this.liteState.values()) {
        try {
          state.dispose()
        } catch {
          /* already disposed */
        }
      }
      this.liteState.clear()
      this.liteScoped.clear()
      this.pendingAudit.clear()
      if (pending !== null) {
        pending
          .then((domain: any) => domain?.close?.())
          .catch(() => {})
      }
    })
    // R24 enforcement hooks (cordis auto-disposes listeners registered on this plugin context).
    own.on('tools/pre-execute', (exec: any, next: any) => this.onPreExecute(exec, next))
    own.on('tools/result', (exec: any, result: any) => this.onToolResult(exec, result))
    own.on('agent/created', (payload: any) => this.onAgentCreated(payload?.agent))
    own.on('agent/pre-step', async (payload: any, next: any) => {
      await this.refreshLiteScope(payload?.agent).catch(() => {})
      return next()
    })
    own.on('agent/disposed', (payload: any) => this.onAgentDisposed(payload?.agent))
  }

  // ── helpers ─────────────────────────────────────────────────────────────────────────────────

  private get c(): any {
    return (this as any).ctx
  }

  private warn(message: string): void {
    try {
      const logger = this.c?.logger
      if (logger && typeof logger.warn === 'function') logger.warn(`kernel-mcp: ${message}`)
    } catch {
      /* logging must never break the pipeline */
    }
  }

  private getService(name: string): any {
    try {
      const ctx = this.c
      if (ctx && typeof ctx.get === 'function') return ctx.get(name)
    } catch {
      /* absent */
    }
    return undefined
  }

  private domain(): Promise<any> {
    if (this.domainPromise === null) {
      const storage = this.getService('storageDomain')
      if (storage === undefined || typeof storage.open !== 'function') {
        return Promise.reject(new RemoteError('mcp/storage-unavailable', 'storage-domain service is not available', {}))
      }
      this.domainPromise = Promise.resolve()
        .then(() => storage.open(mcpSpec))
        .catch((error: any) => {
          this.domainPromise = null
          throw new RemoteError('mcp/storage-unavailable', `mychat_mcp domain could not be opened: ${String(error?.message ?? error)}`, {})
        })
      this.domainPromise.catch(() => {})
    }
    return this.domainPromise
  }

  private notifyConfigChanged(reason: 'mcp' | 'providers' = 'mcp'): void {
    const pipe = this.getService('mychatHost')
    if (pipe && typeof pipe.notify === 'function') {
      try {
        pipe.notify('kernel.configChanged', { reason })
      } catch (error) {
        this.warn(`kernel.configChanged notify failed: ${String((error as Error)?.message ?? error)}`)
      }
    }
  }

  private records(domain: any, table: string): any[] {
    const out: any[] = []
    for (const [, record] of domain.table(table).entries()) out.push(record)
    return out
  }

  // ── servers (config bridge → overlay input) ─────────────────────────────────────────────────

  private async resolveServerName(input: any, id: string, domain: any, servers: any[]): Promise<string> {
    const taken = new Set(servers.filter(s => s.id !== id).map(s => s.serverName))
    if (input.serverName !== undefined && input.serverName !== null && input.serverName !== '') {
      if (typeof input.serverName !== 'string' || !SERVER_NAME_PATTERN.test(input.serverName)) {
        fail('mcp/invalid-argument', `serverName 必须匹配 [A-Za-z0-9_-]{1,32}（收到 ${JSON.stringify(input.serverName)}）`)
      }
      if (taken.has(input.serverName)) fail('mcp/conflict', `serverName "${input.serverName}" 已被其它服务器占用`)
      return input.serverName
    }
    const existing = servers.find(s => s.id === id)
    if (existing && typeof existing.serverName === 'string' && SERVER_NAME_PATTERN.test(existing.serverName)) return existing.serverName
    return normalizeServerName(typeof input.name === 'string' && input.name.trim() !== '' ? input.name : id, id, taken)
  }

  private async buildServerRecord(input: any, domain: any, servers: any[]): Promise<any> {
    if (!isPlainObject(input)) fail('mcp/invalid-argument', 'putServer: server 必须是对象')
    const fieldError = validateServerFields(input)
    if (fieldError !== null) fail('mcp/invalid-argument', fieldError)
    let id: string
    if (input.id !== undefined && input.id !== null && input.id !== '') {
      if (typeof input.id !== 'string' || !ID_PATTERN.test(input.id)) fail('mcp/invalid-argument', 'id 必须匹配 [A-Za-z0-9_-]{1,64}')
      id = input.id
    } else {
      id = `mcp-${randomBytes(4).toString('hex')}`
      while (servers.some(s => s.id === id)) id = `mcp-${randomBytes(4).toString('hex')}`
    }
    const existing = servers.find(s => s.id === id)
    const name = typeof input.name === 'string' ? input.name : String(existing?.name ?? '')
    if (name.trim() === '') fail('mcp/invalid-argument', 'name 不能为空')
    const serverName = await this.resolveServerName(input, id, domain, servers)
    const args = input.args === undefined ? [] : (input.args as string[]).map(String)
    const enabled = input.enabled === undefined ? (existing ? existing.enabled === true : true) : input.enabled === true
    const envIn = input.env === undefined ? {} : (input.env as Record<string, string>)
    const env: Record<string, string> = {}
    for (const [varName, rawValue] of Object.entries(envIn)) {
      const value = String(rawValue ?? '')
      let classified: ReturnType<typeof classifyEnvValue>
      try {
        classified = classifyEnvValue(id, varName, value)
      } catch (error) {
        fail('mcp/invalid-argument', String((error as Error)?.message ?? error))
      }
      if (classified.kind === 'empty') {
        env[varName] = ''
      } else if (classified.kind === 'marker') {
        env[varName] = `${SECRET_MARKER_PREFIX}${classified.ref}`
      } else {
        // New plaintext secret: store in the DPAPI vault through ctx.credentials, keep only the marker.
        const credentials = this.getService('credentials')
        if (credentials === undefined || typeof credentials.set !== 'function') {
          fail('mcp/credentials-unavailable', `无法保存 env.${varName}：凭据服务不可用`)
        }
        try {
          await credentials.set(classified.ref, value)
        } catch (error) {
          fail('mcp/credentials-unavailable', `无法把 env.${varName} 写入凭据库：${String((error as Error)?.message ?? error)}`)
        }
        env[varName] = `${SECRET_MARKER_PREFIX}${classified.ref}`
      }
    }
    const record: Record<string, any> = {
      id,
      name,
      serverName,
      transport: 'stdio',
      command: input.command,
      args,
      env,
      enabled,
      createdAt: typeof input.createdAt === 'string' && input.createdAt !== '' ? input.createdAt : (existing?.createdAt ?? nowIso()),
      ...(existing?.legacy !== undefined ? { legacy: existing.legacy } : {}),
    }
    return record
  }

  /** CRUD + config bridge. Any change that affects the DSH server table emits `kernel.configChanged {reason:'mcp'}`. */
  async putServer(server: any): Promise<any> {
    const domain = await this.domain()
    const table = domain.table('servers')
    const servers = this.records(domain, 'servers')
    const record = await this.buildServerRecord(server, domain, servers)
    await table.put(k(record.id), record)
    this.notifyConfigChanged('mcp')
    return record
  }

  async setServerEnabled(id: string, enabled: boolean): Promise<any> {
    if (typeof id !== 'string' || id === '') fail('mcp/invalid-argument', 'id 不能为空')
    const domain = await this.domain()
    const table = domain.table('servers')
    const existing = table.get(k(id))
    if (existing === undefined) fail('mcp/not-found', `MCP 服务器不存在：${id}`)
    const next = { ...existing, enabled: enabled === true }
    await table.put(k(id), next)
    this.notifyConfigChanged('mcp')
    return next
  }

  async deleteServer(id: string): Promise<{ deleted: boolean }> {
    if (typeof id !== 'string' || id === '') fail('mcp/invalid-argument', 'id 不能为空')
    const domain = await this.domain()
    const key = k(id)
    const deleted = await domain.table('servers').delete(key)
    if (deleted) {
      // Drop the server's policy / grant / lite rows (audit history is kept).
      for (const tableName of ['policies', 'grants', 'lite_tools']) {
        const rows = this.records(domain, tableName).filter(r => r.serverId === id)
        if (rows.length > 0) await domain.table(tableName).deleteMany(rows.map(r => policyKey(r.serverId, r.tool)))
      }
      this.notifyConfigChanged('mcp')
    }
    return { deleted: Boolean(deleted) }
  }

  async listServers(): Promise<any[]> {
    const domain = await this.domain()
    return this.records(domain, 'servers').map(r => ({ ...r }))
  }

  async getServer(id: string): Promise<any | null> {
    const domain = await this.domain()
    const record = domain.table('servers').get(k(String(id)))
    return record === undefined ? null : { ...record }
  }

  /** Preview the overlay rows the compiler would emit for the currently enabled servers (FR-MCP-1). */
  async overlayServers(): Promise<Record<string, any>> {
    const domain = await this.domain()
    const out: Record<string, any> = {}
    for (const record of this.records(domain, 'servers')) {
      if (record.enabled !== true) continue
      out[record.serverName] = toOverlayServerEntry(record)
    }
    return out
  }

  // ── policies ────────────────────────────────────────────────────────────────────────────────

  async listPolicies(): Promise<any[]> {
    const domain = await this.domain()
    return this.records(domain, 'policies').map(r => ({ ...r }))
  }

  async setPolicy(serverId: string, tool: string, action: string): Promise<any | null> {
    if (typeof serverId !== 'string' || serverId === '') fail('mcp/invalid-argument', 'serverId 不能为空')
    if (typeof tool !== 'string' || tool === '') fail('mcp/invalid-argument', 'tool 不能为空（整台服务器用 *）')
    if (!['allow', 'ask', 'deny', 'clear'].includes(action)) {
      fail('mcp/invalid-argument', `权限 action 只能是 allow / ask / deny / clear（收到 ${String(action)}）`)
    }
    const domain = await this.domain()
    const table = domain.table('policies')
    const key = policyKey(serverId, tool)
    if (action === 'clear') {
      await table.delete(key)
      return null
    }
    const record = { serverId, tool, action }
    await table.put(key, record)
    return { ...record }
  }

  // ── grants (permanent / temporary / one-time) ───────────────────────────────────────────────

  async listGrants(): Promise<any[]> {
    const domain = await this.domain()
    const now = nowSecs()
    return this.records(domain, 'grants')
      .filter(g => isGrantActive(g, now))
      .map(g => ({ ...g }))
  }

  /** `grantMinutes`: 1..525600 → temporary grant; 0 → permanent grant (legacy `mcp_grant_tool`). */
  async grantTool(serverId: string, tool: string, grantMinutes: number): Promise<any> {
    if (typeof serverId !== 'string' || serverId === '') fail('mcp/invalid-argument', 'serverId 不能为空')
    if (typeof tool !== 'string' || tool === '') fail('mcp/invalid-argument', 'tool 不能为空')
    let expiresAt: number
    try {
      expiresAt = computeGrantExpiry(nowSecs(), grantMinutes)
    } catch (error) {
      fail('mcp/invalid-argument', String((error as Error)?.message ?? error))
    }
    const domain = await this.domain()
    const record = { serverId, tool, expiresAt }
    await domain.table('grants').put(policyKey(serverId, tool), record)
    return { ...record }
  }

  /** Write a one-time grant (old 「允许一次」 semantics): consumed by the next authorized call. */
  async grantOnce(serverId: string, tool: string): Promise<any> {
    if (typeof serverId !== 'string' || serverId === '') fail('mcp/invalid-argument', 'serverId 不能为空')
    if (typeof tool !== 'string' || tool === '') fail('mcp/invalid-argument', 'tool 不能为空')
    const domain = await this.domain()
    const record = { serverId, tool, expiresAt: 0, oneTime: true }
    await domain.table('grants').put(policyKey(serverId, tool), record)
    return { ...record }
  }

  async revokeTool(serverId: string, tool: string): Promise<{ revoked: boolean }> {
    if (typeof serverId !== 'string' || serverId === '') fail('mcp/invalid-argument', 'serverId 不能为空')
    if (typeof tool !== 'string' || tool === '') fail('mcp/invalid-argument', 'tool 不能为空')
    const domain = await this.domain()
    const revoked = await domain.table('grants').delete(policyKey(serverId, tool))
    return { revoked: Boolean(revoked) }
  }

  // ── lite whitelist (conversation scope) ─────────────────────────────────────────────────────

  async listLiteTools(): Promise<{ allows: Array<{ serverId: string; tool: string }>; excludes: Array<{ serverId: string; tool: string }> }> {
    const domain = await this.domain()
    return liteLists(this.records(domain, 'lite_tools'))
  }

  async setLiteTool(serverId: string, tool: string, allowed: boolean): Promise<{ allows: Array<{ serverId: string; tool: string }>; excludes: Array<{ serverId: string; tool: string }> }> {
    if (typeof serverId !== 'string' || serverId.trim() === '') fail('mcp/invalid-argument', 'MCP 对话白名单: serverId 不能为空')
    if (typeof tool !== 'string' || tool.trim() === '') fail('mcp/invalid-argument', 'MCP 对话白名单: tool 不能为空')
    const domain = await this.domain()
    const table = domain.table('lite_tools')
    const current = this.records(domain, 'lite_tools')
    const next = applyLiteSet(current, serverId, tool, allowed === true)
    const before = new Map(current.map(e => [policyKey(e.serverId, e.tool), e.on]))
    const after = new Map(next.map(e => [policyKey(e.serverId, e.tool), e.on]))
    const removed: string[] = []
    for (const [key, on] of before) if (!after.has(key) || after.get(key) !== on) removed.push(key)
    if (removed.length > 0) await table.deleteMany(removed)
    for (const entry of next) {
      if (after.get(policyKey(entry.serverId, entry.tool)) !== entry.on) continue
      if (before.get(policyKey(entry.serverId, entry.tool)) === entry.on) continue
      await table.put(policyKey(entry.serverId, entry.tool), { serverId: entry.serverId, tool: entry.tool, on: entry.on })
    }
    return liteLists(next)
  }

  // ── audit ───────────────────────────────────────────────────────────────────────────────────

  private nextAuditSeq(): number {
    this.auditSeq = (this.auditSeq + 1) % 1_000_000
    return this.auditSeq
  }

  private async writeAudit(serverId: string, serverName: string, tool: string, args: unknown, ok: boolean): Promise<string | null> {
    try {
      const domain = await this.domain()
      const ts = nowSecs()
      const key = auditKey(ts, this.nextAuditSeq(), tool)
      const record = {
        ts,
        serverId: String(serverId ?? ''),
        serverName: String(serverName ?? ''),
        tool: String(tool ?? '').slice(0, 200),
        argsPreview: redactArgsPreview(args ?? {}, 200),
        ok: ok === true,
      }
      const table = domain.table('audit')
      await table.put(key, record)
      const sorted = [...table.keys()].sort()
      const trim = auditKeysToTrim(sorted, AUDIT_RING_LIMIT)
      if (trim.length > 0) await table.deleteMany(trim)
      return key
    } catch (error) {
      this.warn(`audit write failed: ${String((error as Error)?.message ?? error)}`)
      return null
    }
  }

  async listAudit(limit: number): Promise<any[]> {
    const domain = await this.domain()
    const rows: Array<{ key: string; record: any }> = []
    for (const [key, record] of domain.table('audit').entries()) rows.push({ key, record })
    rows.sort((a, b) => {
      if (b.record.ts !== a.record.ts) return b.record.ts - a.record.ts
      return a.key < b.key ? 1 : a.key > b.key ? -1 : 0
    })
    const max = typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), AUDIT_RING_LIMIT) : 100
    return rows.slice(0, max).map(r => ({ ...r.record }))
  }

  // ── decision preview for the MCP panel ──────────────────────────────────────────────────────

  async evaluateTool(toolName: string): Promise<any> {
    const name = String(toolName ?? '')
    const domain = await this.domain()
    const servers = this.records(domain, 'servers')
    const parsed = resolveMcpToolName(name, servers.map(s => s.serverName))
    if (parsed === null) return { isMcp: false, decision: 'not-mcp' }
    const server = servers.find(s => s.serverName === parsed.serverName)
    const serverId = server?.id ?? parsed.serverName
    const policies = this.records(domain, 'policies')
    const grants = this.records(domain, 'grants')
    const now = nowSecs()
    const decision = decidePermission(policies, grants, serverId, parsed.tool, now)
    const explicit = decidePermission(policies, [], serverId, parsed.tool, now)
    const viaGrant = decision === 'allow' && explicit !== 'allow'
    const out: Record<string, unknown> = {
      isMcp: true,
      serverName: parsed.serverName,
      serverId,
      serverNameKnown: server !== undefined,
      tool: parsed.tool,
      decision,
      viaGrant,
    }
    return out
  }

  // ── mcpManager passthrough (DSH native client; not the policy authority) ───────────────────

  async managerList(): Promise<{ available: boolean; servers: any[] }> {
    const manager = this.getService('mcpManager')
    if (manager === undefined || typeof manager.list !== 'function') return { available: false, servers: [] }
    try {
      const servers = manager.list()
      return { available: true, servers: Array.isArray(servers) ? servers : [] }
    } catch (error) {
      this.warn(`mcpManager.list failed: ${String((error as Error)?.message ?? error)}`)
      return { available: true, servers: [], error: String((error as Error)?.message ?? error) }
    }
  }

  async managerRestart(name: string): Promise<{ available: boolean; ok: boolean; error?: string }> {
    const manager = this.getService('mcpManager')
    if (manager === undefined || typeof manager.restart !== 'function') return { available: false, ok: false, error: 'mcpManager service is not available' }
    try {
      await manager.restart(String(name))
      return { available: true, ok: true }
    } catch (error) {
      return { available: true, ok: false, error: String((error as Error)?.message ?? error) }
    }
  }

  async managerProbe(name: string): Promise<{ available: boolean; result?: any; error?: string }> {
    const manager = this.getService('mcpManager')
    if (manager === undefined || typeof manager.probeFromClient !== 'function') {
      return { available: false, error: 'mcpManager service is not available' }
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('probe timeout')), 20_000)
    if (typeof (timer as any).unref === 'function') (timer as any).unref()
    try {
      const result = await manager.probeFromClient(String(name), controller.signal)
      return { available: true, result }
    } catch (error) {
      return { available: true, error: String((error as Error)?.message ?? error) }
    } finally {
      clearTimeout(timer)
    }
  }

  /** Liveness probe (kept from the W3-A stub; the wire contract tests `ping` on every namespace). */
  ping() {
    return { pong: true, namespace: SERVICE, package: PACKAGE, stub: false }
  }

  // ── R24 enforcement ─────────────────────────────────────────────────────────────────────────

  private onToolResult(exec: any, result: any): void {
    try {
      const callId = exec?.callId === undefined ? undefined : String(exec.callId)
      if (callId === undefined) return
      const key = this.pendingAudit.get(callId)
      if (key === undefined) return
      this.pendingAudit.delete(callId)
      const ok = result?.isError !== true
      this.domain()
        .then((domain: any) => {
          const table = domain.table('audit')
          const existing = table.get(key)
          if (existing === undefined || existing.ok === ok) return undefined
          return table.put(key, { ...existing, ok })
        })
        .catch((error: any) => this.warn(`audit result update failed: ${String(error?.message ?? error)}`))
    } catch (error) {
      this.warn(`tools/result observer failed: ${String((error as Error)?.message ?? error)}`)
    }
  }

  private async onPreExecute(exec: any, next: () => Promise<any>): Promise<any> {
    const name = typeof exec?.name === 'string' ? exec.name : ''
    if (!name.startsWith('mcp__')) return next()
    try {
      return await this.gateMcpTool(exec, name)
    } catch (error) {
      // Fail closed: a policy evaluation failure must never let an MCP tool through unexamined.
      const message = String((error as Error)?.message ?? error)
      this.warn(`policy evaluation failed for ${name}: ${message}`)
      try {
        await this.writeAudit('', '', name.slice('mcp__'.length), exec?.arguments, false)
      } catch {
        /* best effort */
      }
      return { kind: 'deny', reason: `MCP policy evaluation failed for "${name}": ${message}` }
    }
  }

  private async gateMcpTool(exec: any, name: string): Promise<any> {
    const domain = await this.domain()
    const servers = this.records(domain, 'servers')
    const parsed = resolveMcpToolName(name, servers.map(s => s.serverName))
    if (parsed === null) {
      await this.writeAudit('', '', name.slice('mcp__'.length), exec?.arguments, true)
      return { kind: 'allow' }
    }
    const server = servers.find(s => s.serverName === parsed.serverName)
    const serverId = server?.id ?? parsed.serverName
    const displayName = server?.name ?? parsed.serverName
    const now = nowSecs()

    // Conversation lite whitelist (defense in depth; the same rule narrows the session scope via tools.restrict).
    if (exec?.agent !== undefined && this.liteScoped.has(exec.agent)) {
      const lite = this.records(domain, 'lite_tools')
      if (!isLiteAllowed(lite, serverId, parsed.tool)) {
        await this.writeAudit(serverId, displayName, parsed.tool, exec.arguments, false)
        return { kind: 'deny', reason: `MCP tool "${parsed.tool}" is not on the conversation lite allowlist for server "${parsed.serverName}"` }
      }
    }

    const policies = this.records(domain, 'policies')
    const grants = this.records(domain, 'grants')
    const decision = decidePermission(policies, grants, serverId, parsed.tool, now)

    if (decision === 'deny') {
      await this.writeAudit(serverId, displayName, parsed.tool, exec.arguments, false)
      return { kind: 'deny', reason: `MCP tool "${parsed.tool}" on server "${parsed.serverName}" is denied by policy` }
    }

    if (decision === 'allow') {
      const explicit = decidePermission(policies, [], serverId, parsed.tool, now)
      if (explicit !== 'allow') {
        const consumable = consumableOneTimeGrants(grants, serverId, parsed.tool, now)
        const persistent = grants.some(g => g.serverId === serverId && (g.tool === parsed.tool || g.tool === '*') && g.oneTime !== true && isGrantActive(g, now))
        if (consumable.length > 0 && !persistent) {
          // One-time grant (old 「允许一次」): consume it regardless of the tool outcome.
          await domain.table('grants').deleteMany(consumable.map(g => policyKey(g.serverId, g.tool)))
        }
      }
      const audit = await this.writeAudit(serverId, displayName, parsed.tool, exec.arguments, true)
      if (audit !== null && exec?.callId !== undefined) {
        this.pendingAudit.set(String(exec.callId), audit)
        if (this.pendingAudit.size > 2000) {
          const oldest = this.pendingAudit.keys().next().value
          if (oldest !== undefined) this.pendingAudit.delete(oldest)
        }
      }
      return { kind: 'allow' }
    }

    // decision === 'ask' → route through ctx.approval (same request shape as dsh-tools serviceAsk).
    const approval = this.getService('approval')
    if (approval === undefined || typeof approval.request !== 'function') {
      await this.writeAudit(serverId, displayName, parsed.tool, exec.arguments, false)
      return { kind: 'deny', reason: `MCP tool "${parsed.tool}" requires approval, but no approval service is available` }
    }
    if (exec?.agent === undefined) {
      await this.writeAudit(serverId, displayName, parsed.tool, exec.arguments, false)
      return { kind: 'deny', reason: `MCP tool "${parsed.tool}" requires approval, but the call has no agent to route it through` }
    }
    let outcome: string
    try {
      outcome = await approval.request({
        agent: exec.agent,
        toolName: name,
        callId: exec.callId,
        reason: `MCP tool "${parsed.tool}" on server "${displayName}" requires your approval (policy: ask)`,
        signal: exec.signal,
      })
    } catch (error) {
      await this.writeAudit(serverId, displayName, parsed.tool, exec.arguments, false)
      return { kind: 'deny', reason: `approval for MCP tool "${parsed.tool}" failed: ${String((error as Error)?.message ?? error)}` }
    }
    if (outcome === 'allowed-once') {
      // R24: after approval write a grant (old 「允许一次」 = one-time) — consumed by this very call.
      try {
        const key = policyKey(serverId, parsed.tool)
        await domain.table('grants').put(key, { serverId, tool: parsed.tool, expiresAt: 0, oneTime: true, grantedAt: nowIso() })
        await domain.table('grants').delete(key)
      } catch (error) {
        this.warn(`one-time grant bookkeeping failed: ${String((error as Error)?.message ?? error)}`)
      }
      const audit = await this.writeAudit(serverId, displayName, parsed.tool, exec.arguments, true)
      if (audit !== null && exec?.callId !== undefined) this.pendingAudit.set(String(exec.callId), audit)
      return { kind: 'allow' }
    }
    await this.writeAudit(serverId, displayName, parsed.tool, exec.arguments, false)
    const why =
      outcome === 'rejected'
        ? 'the user rejected'
        : outcome === 'cancelled'
          ? 'approval was cancelled'
          : 'no approval channel is available'
    return { kind: 'deny', reason: `MCP tool "${parsed.tool}" was not approved: ${why}` }
  }

  // ── lite whitelist → tools.restrict({allow}) per lite session ───────────────────────────────

  private onAgentCreated(agent: any): void {
    if (agent === undefined || agent === null) return
    this.refreshLiteScope(agent).catch((error: any) => this.warn(`lite scope setup failed: ${String(error?.message ?? error)}`))
  }

  private onAgentDisposed(agent: any): void {
    if (agent === undefined || agent === null) return
    this.dropLiteScope(agent)
  }

  private dropLiteScope(agent: any): void {
    this.liteScoped.delete(agent)
    const state = this.liteState.get(agent)
    if (state !== undefined) {
      this.liteState.delete(agent)
      try {
        state.dispose()
      } catch {
        /* already disposed */
      }
    }
  }

  private async scopeNeedsLite(agent: any): Promise<boolean> {
    const preset = agent?.session?.header?.agentPreset
    if (preset === 'chat') return true
    const sessionId = typeof agent?.session?.id === 'string' ? agent.session.id : typeof agent?.id === 'string' ? agent.id : undefined
    if (sessionId === undefined) return false
    const chat = this.getService('chat')
    if (chat === undefined || typeof chat.getConversation !== 'function') return false
    try {
      const record = await chat.getConversation(sessionId)
      return record?.workMode === 'chat'
    } catch {
      return false
    }
  }

  private async refreshLiteScope(agent: any): Promise<void> {
    if (agent === undefined || agent === null || this.liteReapplying) return
    const needs = await this.scopeNeedsLite(agent)
    if (!needs) {
      this.dropLiteScope(agent)
      return
    }
    this.liteScoped.add(agent)
    const domain = await this.domain()
    this.applyLiteRestriction(agent, domain)
  }

  private applyLiteRestriction(agent: any, domain: any): void {
    const tools = this.getService('tools')
    if (tools === undefined || typeof tools.names !== 'function') return
    let restrictable: string[]
    try {
      restrictable = [...tools.names(agent).restrictable]
    } catch (error) {
      this.warn(`tools.names() failed: ${String((error as Error)?.message ?? error)}`)
      return
    }
    const lite = this.records(domain, 'lite_tools')
    const servers = this.records(domain, 'servers')
    const serverNames = servers.map(s => s.serverName)
    const allow = restrictable
      .filter(name => {
        const parsed = resolveMcpToolName(name, serverNames)
        if (parsed === null) return true // non-MCP tools are not governed by the lite whitelist
        const serverId = servers.find(s => s.serverName === parsed.serverName)?.id ?? parsed.serverName
        return isLiteAllowed(lite, serverId, parsed.tool)
      })
      .sort()
    const allowKey = JSON.stringify(allow)
    const state = this.liteState.get(agent)
    if (state !== undefined && state.allowKey === allowKey) return
    if (state !== undefined) {
      this.liteState.delete(agent)
      try {
        state.dispose()
      } catch {
        /* already disposed */
      }
    }
    const scopedCtx = agent?.ctx
    const scopedTools = scopedCtx?.tools
    if (scopedTools === undefined || typeof scopedTools.restrict !== 'function') return
    this.liteReapplying = true
    try {
      const dispose = scopedTools.restrict({ allow })
      this.liteState.set(agent, { allowKey, dispose: typeof dispose === 'function' ? dispose : () => {} })
    } catch (error) {
      this.warn(`tools.restrict() failed for lite session: ${String((error as Error)?.message ?? error)}`)
    } finally {
      this.liteReapplying = false
    }
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'putServer', invocation: { kind: 'direct' } },
      { method: 'setServerEnabled', invocation: { kind: 'direct' } },
      { method: 'deleteServer', invocation: { kind: 'direct' } },
      { method: 'listServers', invocation: { kind: 'direct' } },
      { method: 'getServer', invocation: { kind: 'direct' } },
      { method: 'overlayServers', invocation: { kind: 'direct' } },
      { method: 'listPolicies', invocation: { kind: 'direct' } },
      { method: 'setPolicy', invocation: { kind: 'direct' } },
      { method: 'listGrants', invocation: { kind: 'direct' } },
      { method: 'grantTool', invocation: { kind: 'direct' } },
      { method: 'grantOnce', invocation: { kind: 'direct' } },
      { method: 'revokeTool', invocation: { kind: 'direct' } },
      { method: 'listLiteTools', invocation: { kind: 'direct' } },
      { method: 'setLiteTool', invocation: { kind: 'direct' } },
      { method: 'listAudit', invocation: { kind: 'direct' } },
      { method: 'evaluateTool', invocation: { kind: 'direct' } },
      { method: 'managerList', invocation: { kind: 'direct' } },
      { method: 'managerRestart', invocation: { kind: 'direct' } },
      { method: 'managerProbe', invocation: { kind: 'direct' } },
    ])
  }
}

export default McpKernel

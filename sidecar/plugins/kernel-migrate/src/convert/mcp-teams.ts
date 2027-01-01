/** Converters: MCP (5 sled trees → mychat_mcp 5 tables) and teams (sled `teams`/`team_messages` → mychat_teams). */
import type { MigrateEnv } from './env'
import { clone, isObjectJson, putTyped, setGlobalIdempotent, treeLines } from './env'
import {
  normalizeSourceMcpAudit,
  normalizeSourceMcpGrant,
  normalizeSourceMcpPolicy,
  normalizeSourceMcpServer,
  reconstructMcpAudit,
  reconstructMcpGrant,
  reconstructMcpLite,
  reconstructMcpPolicy,
  reconstructMcpServer,
  reconstructTeam,
  reconstructTeamMessage,
} from '../inverse/domains'
import {
  asString,
  canonicalEqual,
  decodeEscapedComponent,
  isPlainObject,
  k,
  parseSecretMarker,
  sha1Hex,
} from '../util'

const US = '\u001f'

/** Normalise an old MCP server name/id into the DSH `serverName` grammar `[A-Za-z0-9_-]{1,32}`. */
export function normalizeServerName(oldName: string, id: string, taken: Set<string>): string {
  let base = oldName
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

function splitMcpKey(rest: string): { serverId: string; tool: string } {
  const us = rest.indexOf(US)
  if (us >= 0) return { serverId: rest.slice(0, us), tool: rest.slice(us + 1) }
  const colon = rest.indexOf(':')
  if (colon >= 0) return { serverId: rest.slice(0, colon), tool: rest.slice(colon + 1) }
  return { serverId: rest, tool: '' }
}

export async function convertMcp(env: MigrateEnv): Promise<void> {
  const domain = await env.store.openDomain('mychat_mcp')
  try {
    // ── servers ─────────────────────────────────────────────────────────────
    const serverLines = treeLines(env, 'mcp_servers')
    const statServers = env.report.stat('mcp_servers', 'sled:mcp_servers')
    const takenNames = new Set<string>()
    let done = 0
    for (const line of serverLines) {
      statServers.srcCount += 1
      const parsed = isObjectJson(line.value)
      if (!parsed.ok) {
        statServers.rawArchived += 1
        env.report.warn('corrupt-json', 'mcp_servers/' + line.key)
        done += 1
        continue
      }
      const raw = parsed.value
      const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : line.key.replace(/^ms:/, '')
      const envMap: Record<string, string> = {}
      let unredacted = false
      if (isPlainObject(raw.env)) {
        for (const [varName, varValue] of Object.entries(raw.env)) {
          const value = asString(varValue)
          if (value !== '' && parseSecretMarker(value) === null) unredacted = true
          envMap[varName] = value
        }
      }
      if (unredacted) {
        statServers.rawArchived += 1
        env.report.warn('staging-unredacted-sensitive', `mcp_servers:${id}`)
        done += 1
        env.progress.tick('mcp_servers', done, serverLines.length, id)
        continue
      }
      const serverName = normalizeServerName(asString(raw.name) || id, id, takenNames)
      const record: Record<string, unknown> = {
        id,
        name: asString(raw.name),
        serverName,
        transport: 'stdio',
        command: asString(raw.command),
        args: Array.isArray(raw.args) ? raw.args.map((a: unknown) => asString(a)) : [],
        env: envMap,
        enabled: raw.enabled === undefined ? true : raw.enabled === true,
        createdAt: typeof raw.created_at === 'string' ? raw.created_at : null,
        legacy: clone(raw),
      }
      const key = k(id)
      try {
        const result = await putTyped(env, domain, 'mychat_mcp', 'servers', key, record)
        statServers.dstCount += 1
        if (result === 'skipped') statServers.skipped += 1
        const stored = domain.table('servers').get(key)
        if (canonicalEqual(reconstructMcpServer(stored), normalizeSourceMcpServer(raw))) statServers.roundtripOk += 1
        else {
          statServers.roundtripFail += 1
          env.report.fail('mcp_servers', id, 'd2-roundtrip', 'reconstructed MCP server differs from source')
        }
      } catch (error) {
        env.report.fail('mcp_servers', id, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('mcp_servers', done, serverLines.length, id)
    }
    env.progress.tick('mcp_servers', done, serverLines.length, undefined, true)

    // ── policies ────────────────────────────────────────────────────────────
    const permLines = treeLines(env, 'mcp_permissions')
    const statPolicies = env.report.stat('mcp_permissions', 'sled:mcp_permissions')
    done = 0
    for (const line of permLines) {
      statPolicies.srcCount += 1
      const parsed = isObjectJson(line.value)
      if (!parsed.ok) {
        statPolicies.rawArchived += 1
        env.report.warn('corrupt-json', 'mcp_permissions/' + line.key)
        done += 1
        env.progress.tick('mcp_permissions', done, permLines.length, line.key)
        continue
      }
      const raw = parsed.value
      const rest = line.key.startsWith('mp:') ? line.key.slice(3) : line.key
      const fromKey = splitMcpKey(rest)
      const action = asString(raw.action)
      if (!['allow', 'ask', 'deny'].includes(action)) {
        statPolicies.rawArchived += 1
        env.report.warn('mcp-bad-action', `${fromKey.serverId}/${fromKey.tool}`.slice(0, 60))
        done += 1
        env.progress.tick('mcp_permissions', done, permLines.length, line.key)
        continue
      }
      const serverId = typeof raw.server_id === 'string' ? raw.server_id : fromKey.serverId
      const tool = typeof raw.tool === 'string' ? raw.tool : fromKey.tool
      const legacyKey = rest.includes(US) ? undefined : line.key
      const record: Record<string, unknown> = { serverId, tool, action, ...(legacyKey !== undefined ? { legacyKey } : {}) }
      const dstKey = `${k(serverId)}__${k(tool)}`
      try {
        const result = await putTyped(env, domain, 'mychat_mcp', 'policies', dstKey, record)
        statPolicies.dstCount += 1
        if (result === 'skipped') statPolicies.skipped += 1
        const stored = domain.table('policies').get(dstKey)
        if (canonicalEqual(reconstructMcpPolicy(stored), normalizeSourceMcpPolicy(raw, fromKey))) statPolicies.roundtripOk += 1
        else {
          statPolicies.roundtripFail += 1
          env.report.fail('mcp_permissions', line.key, 'd2-roundtrip', 'reconstructed MCP permission differs from source')
        }
      } catch (error) {
        env.report.fail('mcp_permissions', line.key, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('mcp_permissions', done, permLines.length, line.key)
    }
    env.progress.tick('mcp_permissions', done, permLines.length, undefined, true)

    // ── grants ──────────────────────────────────────────────────────────────
    const grantLines = treeLines(env, 'mcp_grants')
    const statGrants = env.report.stat('mcp_grants', 'sled:mcp_grants')
    done = 0
    for (const line of grantLines) {
      statGrants.srcCount += 1
      const parsed = isObjectJson(line.value)
      if (!parsed.ok) {
        statGrants.rawArchived += 1
        env.report.warn('corrupt-json', 'mcp_grants/' + line.key)
        done += 1
        env.progress.tick('mcp_grants', done, grantLines.length, line.key)
        continue
      }
      const raw = parsed.value
      const rest = line.key.startsWith('mg:') ? line.key.slice(3) : line.key
      const fromKey = splitMcpKey(rest)
      const serverId = typeof raw.server_id === 'string' ? raw.server_id : fromKey.serverId
      const tool = typeof raw.tool === 'string' ? raw.tool : fromKey.tool
      const record = { serverId, tool, expiresAt: typeof raw.expires_at === 'number' ? raw.expires_at : 0 }
      const dstKey = `${k(serverId)}__${k(tool)}`
      try {
        const result = await putTyped(env, domain, 'mychat_mcp', 'grants', dstKey, record)
        statGrants.dstCount += 1
        if (result === 'skipped') statGrants.skipped += 1
        const stored = domain.table('grants').get(dstKey)
        if (canonicalEqual(reconstructMcpGrant(stored), normalizeSourceMcpGrant(raw, fromKey))) statGrants.roundtripOk += 1
        else {
          statGrants.roundtripFail += 1
          env.report.fail('mcp_grants', line.key, 'd2-roundtrip', 'reconstructed MCP grant differs from source')
        }
      } catch (error) {
        env.report.fail('mcp_grants', line.key, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('mcp_grants', done, grantLines.length, line.key)
    }
    env.progress.tick('mcp_grants', done, grantLines.length, undefined, true)

    // ── audit ───────────────────────────────────────────────────────────────
    const auditLines = treeLines(env, 'mcp_audit')
    const statAudit = env.report.stat('mcp_audit', 'sled:mcp_audit')
    done = 0
    for (const line of auditLines) {
      statAudit.srcCount += 1
      const parsed = isObjectJson(line.value)
      if (!parsed.ok) {
        statAudit.rawArchived += 1
        env.report.warn('corrupt-json', 'mcp_audit/' + line.key)
        done += 1
        env.progress.tick('mcp_audit', done, auditLines.length, line.key)
        continue
      }
      const raw = parsed.value
      const ts = typeof raw.ts === 'number' ? raw.ts : null
      if (ts === null) {
        statAudit.rawArchived += 1
        env.report.warn('mcp-audit-bad-ts', line.key.slice(0, 60))
        done += 1
        env.progress.tick('mcp_audit', done, auditLines.length, line.key)
        continue
      }
      const rest = line.key.startsWith('ma:') ? line.key.slice(3) : line.key
      const m = /^(\d{13})[_:](\d{1,6})[_:](.*)$/.exec(rest)
      const seq = m !== null ? m[2]! : '000000'
      const tool = asString(raw.tool)
      const record = {
        ts,
        serverId: asString(raw.server_id),
        serverName: asString(raw.server_name),
        tool,
        argsPreview: asString(raw.args_preview),
        ok: raw.ok === true,
      }
      const dstKey = k(`${String(ts).padStart(13, '0')}_${seq.padStart(6, '0')}_${tool}`)
      try {
        const result = await putTyped(env, domain, 'mychat_mcp', 'audit', dstKey, record)
        statAudit.dstCount += 1
        if (result === 'skipped') statAudit.skipped += 1
        const stored = domain.table('audit').get(dstKey)
        if (canonicalEqual(reconstructMcpAudit(stored), normalizeSourceMcpAudit(raw))) statAudit.roundtripOk += 1
        else {
          statAudit.roundtripFail += 1
          env.report.fail('mcp_audit', line.key, 'd2-roundtrip', 'reconstructed MCP audit entry differs from source')
        }
      } catch (error) {
        env.report.fail('mcp_audit', line.key, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('mcp_audit', done, auditLines.length, line.key)
    }
    env.progress.tick('mcp_audit', done, auditLines.length, undefined, true)

    // ── lite tools (session whitelist) ──────────────────────────────────────
    const liteLines = treeLines(env, 'mcp_lite_tools')
    const statLite = env.report.stat('mcp_lite_tools', 'sled:mcp_lite_tools')
    done = 0
    for (const line of liteLines) {
      statLite.srcCount += 1
      const us = line.key.indexOf(US)
      if (us < 0) {
        statLite.rawArchived += 1
        env.report.warn('mcp-lite-bad-key', line.key.slice(0, 60))
        done += 1
        env.progress.tick('mcp_lite_tools', done, liteLines.length, line.key)
        continue
      }
      const serverId = line.key.slice(0, us)
      const tool = line.key.slice(us + 1)
      const record = { serverId, tool, on: line.value === '1' }
      const dstKey = `${k(serverId)}__${k(tool)}`
      try {
        const result = await putTyped(env, domain, 'mychat_mcp', 'lite_tools', dstKey, record)
        statLite.dstCount += 1
        if (result === 'skipped') statLite.skipped += 1
        const stored = domain.table('lite_tools').get(dstKey)
        if (reconstructMcpLite(stored) === line.value) statLite.roundtripOk += 1
        else {
          statLite.roundtripFail += 1
          env.report.fail('mcp_lite_tools', line.key, 'd2-roundtrip', 'reconstructed lite tool differs from source')
        }
      } catch (error) {
        env.report.fail('mcp_lite_tools', line.key, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('mcp_lite_tools', done, liteLines.length, line.key)
    }
    env.progress.tick('mcp_lite_tools', done, liteLines.length, undefined, true)

    await setGlobalIdempotent(env, domain, 'mychat_mcp', { schemaVersion: 1, route: 'dsh-mcp-client' })
  } finally {
    await env.store.closeDomain(domain)
  }
}

// ── teams ───────────────────────────────────────────────────────────────────

export async function convertTeams(env: MigrateEnv): Promise<void> {
  const domain = await env.store.openDomain('mychat_teams')
  try {
    const teamLines = treeLines(env, 'teams')
    const statTeams = env.report.stat('teams', 'sled:teams')
    let done = 0
    for (const line of teamLines) {
      statTeams.srcCount += 1
      const parsed = isObjectJson(line.value)
      if (!parsed.ok) {
        statTeams.rawArchived += 1
        env.report.warn('corrupt-json', 'teams/' + line.key)
        done += 1
        env.progress.tick('teams', done, teamLines.length, line.key)
        continue
      }
      const raw = parsed.value
      const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : line.key.replace(/^team:/, '')
      const record = clone(raw)
      if (record.id !== id) record.id = id
      const key = k(id)
      try {
        const result = await putTyped(env, domain, 'mychat_teams', 'teams', key, record)
        statTeams.dstCount += 1
        if (result === 'skipped') statTeams.skipped += 1
        const stored = domain.table('teams').get(key)
        if (canonicalEqual(reconstructTeam(stored), raw)) statTeams.roundtripOk += 1
        else {
          statTeams.roundtripFail += 1
          env.report.fail('teams', id, 'd2-roundtrip', 'reconstructed team differs from source')
        }
      } catch (error) {
        env.report.fail('teams', id, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('teams', done, teamLines.length, id)
    }
    env.progress.tick('teams', done, teamLines.length, undefined, true)

    const msgLines = treeLines(env, 'team_messages')
    const statMsgs = env.report.stat('team_messages', 'sled:team_messages')
    done = 0
    for (const line of msgLines) {
      statMsgs.srcCount += 1
      const parsed = isObjectJson(line.value)
      if (!parsed.ok) {
        statMsgs.rawArchived += 1
        env.report.warn('corrupt-json', 'team_messages/' + line.key)
        done += 1
        env.progress.tick('team_messages', done, msgLines.length, line.key)
        continue
      }
      const raw = parsed.value
      // Only the frozen `tm:<escaped teamId>:<20-digit seq>` key layout is a team message; anything else is raw-only.
      if (!line.key.startsWith('tm:')) {
        statMsgs.rawArchived += 1
        env.report.warn('team-messages-legacy-key', line.key.slice(0, 60))
        done += 1
        env.progress.tick('team_messages', done, msgLines.length, line.key)
        continue
      }
      const rest = line.key.slice(3)
      const sep = rest.lastIndexOf(':')
      const seqNum = sep >= 0 ? Number(rest.slice(sep + 1)) : NaN
      if (sep <= 0 || !Number.isFinite(seqNum)) {
        statMsgs.rawArchived += 1
        env.report.warn('team-messages-bad-key', line.key.slice(0, 60))
        done += 1
        env.progress.tick('team_messages', done, msgLines.length, line.key)
        continue
      }
      const teamId = decodeEscapedComponent(rest.slice(0, sep))
      const seq = seqNum
      const record = {
        teamId,
        seq,
        role: asString(raw.role),
        content: asString(raw.content),
        createdAt: asString(raw.created_at),
      }
      const dstKey = `${k(teamId)}__${String(seq).padStart(6, '0')}`
      try {
        const result = await putTyped(env, domain, 'mychat_teams', 'messages', dstKey, record)
        statMsgs.dstCount += 1
        if (result === 'skipped') statMsgs.skipped += 1
        const stored = domain.table('messages').get(dstKey)
        if (canonicalEqual(reconstructTeamMessage(stored), raw)) statMsgs.roundtripOk += 1
        else {
          statMsgs.roundtripFail += 1
          env.report.fail('team_messages', line.key, 'd2-roundtrip', 'reconstructed team message differs from source')
        }
      } catch (error) {
        env.report.fail('team_messages', line.key, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('team_messages', done, msgLines.length, line.key)
    }
    env.progress.tick('team_messages', done, msgLines.length, undefined, true)
    await setGlobalIdempotent(env, domain, 'mychat_teams', { schemaVersion: 1 })
  } finally {
    await env.store.closeDomain(domain)
  }
}

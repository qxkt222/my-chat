/**
 * @mychat/kernel-teams — dependency-free core for the `teams` namespace (00-FREEZE §5.1 #9, §5.2 #4).
 *
 * The storage domain `mychat_teams` (single layout) holds:
 *   teams       key = k(id)              -> legacy v0.5.0 TeamConfig verbatim (READ-ONLY history, 02 §3.3/§4.9)
 *   messages    key = k(teamId)__<seq6>  -> legacy TeamMessage { teamId, seq, role, content, createdAt } (read-only)
 *   agent_teams key = k(teamId)          -> 0.6.0 agent-team config: member ↔ preset mapping + budgets + launch template
 *                                          (stored table name is snake_case because DSH domain table names must match
 *                                          /^[a-z][a-z0-9_]*$/; the ns surface still speaks of agent teams)
 *   global      { schemaVersion: 1 }
 *
 * Legacy records came from the old Rust multi-agent "team" engine (removed in 0.6.0). They are surfaced
 * read-only; new teams are DSH agent teams (subagent tree + task board) configured through `agentTeams`
 * and projected from the live DSH `agentTeams` / `subagents` services by `getTaskboard` in index.ts.
 */

export const PACKAGE = '@mychat/kernel-teams'

export const DEFAULT_ROOT_PRESET = 'mychat-work'
/** Presets frozen by 00-FREEZE R6 / §6.1 that an agent-team member may reference. */
export const KNOWN_PRESETS = [
  'mychat-work',
  'chat',
  'mychat-code',
  'mychat-tavern',
  'mychat-sim',
  'mychat-companion',
  'minimal',
] as const

const PRESET_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const MAX_ID_LENGTH = 200
const MAX_TEXT_LENGTH = 8000

export interface KvTableLike<T = any> {
  get(key: string): T | undefined
  put(key: string, value: T): Promise<void> | void
  delete(key: string): Promise<boolean> | boolean
  entries(): Iterable<[string, T]>
}

export interface GlobalLike<T = any> {
  get(): T
  set(value: T): Promise<void> | void
}

export interface TeamBudget {
  maxTokens: number | null
  maxTurns: number | null
  maxCostUsd: number | null
}

export interface AgentTeamMember {
  id: string
  name: string
  /** Agent preset id (`agentPresets` registry) this member runs as. */
  preset: string
  role: string
  prompt: string
  enabled: boolean
  budget: TeamBudget
  skills: string[]
  tools: string[]
}

export interface AgentTeam {
  id: string
  name: string
  description: string
  /** DSH session id of the lead/root session bound to this config (optional). */
  rootSessionId: string | null
  /** Preset for the root agent. */
  rootPreset: string
  members: AgentTeamMember[]
  /** Team-level budget ceiling (null field = unlimited). */
  budget: TeamBudget
  /** Launch instruction template shown in the team panel. */
  launchTemplate: string
  createdAt: string
  updatedAt: string
}

export interface LegacyTeamMessage {
  teamId: string
  seq: number
  role: string
  content: string
  createdAt: string
}

export interface TeamsTables {
  teams: KvTableLike<any>
  messages: KvTableLike<any>
  agentTeams: KvTableLike<AgentTeam>
}

export function teamsError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.name = 'TeamsError'
  error.code = code
  return error
}

/** Storage-domain key escaping (02 §4): `[A-Za-z0-9-]` verbatim, else `_<4 hex>` (same as kernel-migrate util.k). */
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
export function unk(key: string): string {
  let out = ''
  for (let i = 0; i < key.length; i += 1) {
    if (key[i] === '_' && i + 4 < key.length && /^[0-9A-Fa-f]{4}$/.test(key.slice(i + 1, i + 5))) {
      out += String.fromCharCode(parseInt(key.slice(i + 1, i + 5), 16))
      i += 4
    } else {
      out += key[i]
    }
  }
  return out
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function assertId(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ID_LENGTH) {
    throw teamsError('teams/invalid-id', `${field} must be a non-empty string (≤${MAX_ID_LENGTH} chars)`)
  }
  return value
}

function assertPreset(value: unknown, field: string): string {
  if (typeof value !== 'string' || !PRESET_ID_RE.test(value)) {
    throw teamsError('teams/invalid-preset', `${field} must be an agent preset id matching ${String(PRESET_ID_RE)}`)
  }
  return value
}

function optionalText(value: unknown, field: string, max = MAX_TEXT_LENGTH): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw teamsError('teams/invalid-field', `${field} must be a string`)
  if (value.length > max) throw teamsError('teams/invalid-field', `${field} must be at most ${max} characters`)
  return value
}

function stringList(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw teamsError('teams/invalid-field', `${field} must be an array of strings`)
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0 || item.length > 120) throw teamsError('teams/invalid-field', `${field} entries must be non-empty strings (≤120 chars)`)
    out.push(item)
  }
  return out
}

/** Validate/normalize a budget object: each field is a non-negative finite number or null (unlimited). */
export function normalizeBudget(value: unknown, field = 'budget'): TeamBudget {
  const empty: TeamBudget = { maxTokens: null, maxTurns: null, maxCostUsd: null }
  if (value === undefined || value === null) return empty
  if (!isPlainObject(value)) throw teamsError('teams/invalid-budget', `${field} must be an object`)
  for (const key of Object.keys(value)) {
    if (!['maxTokens', 'maxTurns', 'maxCostUsd'].includes(key)) throw teamsError('teams/invalid-budget', `${field} has unknown field "${key}"`)
  }
  for (const key of ['maxTokens', 'maxTurns', 'maxCostUsd'] as const) {
    const v = value[key]
    if (v === undefined || v === null) continue
    if (!isFiniteNumber(v) || v < 0) throw teamsError('teams/invalid-budget', `${field}.${key} must be a non-negative finite number or null`)
    if ((key === 'maxTokens' || key === 'maxTurns') && (!Number.isInteger(v) || !Number.isSafeInteger(v))) {
      throw teamsError('teams/invalid-budget', `${field}.${key} must be a non-negative integer or null`)
    }
    empty[key] = v
  }
  return empty
}

/** Validate/normalize one member (member ↔ preset mapping + per-member budget). */
export function normalizeMember(raw: unknown, index: number): AgentTeamMember {
  if (!isPlainObject(raw)) throw teamsError('teams/invalid-member', `members[${index}] must be an object`)
  const id = raw.id === undefined || raw.id === null || raw.id === '' ? `member-${index + 1}` : assertId(raw.id, `members[${index}].id`)
  const name = raw.name === undefined || raw.name === null || raw.name === '' ? id : assertId(raw.name, `members[${index}].name`)
  return {
    id,
    name,
    preset: assertPreset(raw.preset, `members[${index}].preset`),
    role: optionalText(raw.role, `members[${index}].role`, 200),
    prompt: optionalText(raw.prompt, `members[${index}].prompt`),
    enabled: raw.enabled === undefined ? true : raw.enabled === true,
    budget: normalizeBudget(raw.budget, `members[${index}].budget`),
    skills: stringList(raw.skills, `members[${index}].skills`),
    tools: stringList(raw.tools, `members[${index}].tools`),
  }
}

/**
 * Validate + normalize an agent-team config for `putAgentTeam`. Unknown top-level fields are dropped
 * (strict new-shell record); `createdAt` is preserved from `existing` when present.
 */
export function normalizeAgentTeam(input: unknown, now: string, existing?: AgentTeam): AgentTeam {
  if (!isPlainObject(input)) throw teamsError('teams/invalid-team', 'team must be an object')
  const id = assertId(input.id, 'id')
  if (existing !== undefined && existing.id !== id) throw teamsError('teams/invalid-team', 'id mismatch')
  const membersRaw = input.members === undefined || input.members === null ? [] : input.members
  if (!Array.isArray(membersRaw)) throw teamsError('teams/invalid-member', 'members must be an array')
  if (membersRaw.length > 32) throw teamsError('teams/invalid-member', 'members allows at most 32 entries')
  const members = membersRaw.map((m, i) => normalizeMember(m, i))
  const seen = new Set<string>()
  for (const member of members) {
    if (seen.has(member.id)) throw teamsError('teams/invalid-member', `duplicate member id "${member.id}"`)
    seen.add(member.id)
  }
  const rootSessionId = input.rootSessionId === undefined || input.rootSessionId === null || input.rootSessionId === '' ? null : assertId(input.rootSessionId, 'rootSessionId')
  const rootPreset = input.rootPreset === undefined || input.rootPreset === null || input.rootPreset === '' ? DEFAULT_ROOT_PRESET : assertPreset(input.rootPreset, 'rootPreset')
  const name = input.name === undefined || input.name === null || input.name === '' ? id : assertId(input.name, 'name')
  return {
    id,
    name,
    description: optionalText(input.description, 'description', 2000),
    rootSessionId,
    rootPreset,
    members,
    budget: normalizeBudget(input.budget, 'budget'),
    launchTemplate: optionalText(input.launchTemplate, 'launchTemplate'),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
}

/** Member ↔ preset mapping projection (for panels / prompt assembly). */
export function memberPresetMap(team: AgentTeam): Array<{ memberId: string; name: string; preset: string; enabled: boolean }> {
  return team.members.map(m => ({ memberId: m.id, name: m.name, preset: m.preset, enabled: m.enabled }))
}

function addNullable(left: number | null, right: number | null): number | null {
  if (left === null && right === null) return null
  return (left ?? 0) + (right ?? 0)
}

/**
 * Effective budget of a team: team-level ceiling plus the sum of enabled members' budgets
 * (null component on both sides = unlimited; a null ceiling with a member cap still caps at the member side).
 */
export function effectiveBudget(team: AgentTeam): { team: TeamBudget; members: TeamBudget; total: TeamBudget } {
  const members: TeamBudget = { maxTokens: null, maxTurns: null, maxCostUsd: null }
  for (const member of team.members) {
    if (!member.enabled) continue
    members.maxTokens = addNullable(members.maxTokens, member.budget.maxTokens)
    members.maxTurns = addNullable(members.maxTurns, member.budget.maxTurns)
    members.maxCostUsd = addNullable(members.maxCostUsd, member.budget.maxCostUsd)
  }
  const cap = (teamCap: number | null, memberSum: number | null): number | null => {
    if (teamCap === null) return memberSum
    if (memberSum === null) return teamCap
    return Math.min(teamCap, memberSum)
  }
  return {
    team: { ...team.budget },
    members,
    total: {
      maxTokens: cap(team.budget.maxTokens, members.maxTokens),
      maxTurns: cap(team.budget.maxTurns, members.maxTurns),
      maxCostUsd: cap(team.budget.maxCostUsd, members.maxCostUsd),
    },
  }
}

/** Find the agent-team config bound to a root session (explicit rootSessionId first, then id equality). */
export function findAgentTeamForSession(teams: AgentTeam[], sessionId: string): AgentTeam | undefined {
  return teams.find(t => t.rootSessionId === sessionId) ?? teams.find(t => t.id === sessionId)
}

/** Project the live DSH task board / subagent tree into a plain JSON view (pure; no DSH types). */
export function projectTaskboard(input: {
  sessionId: string
  config?: AgentTeam | undefined
  enabled: boolean
  available: boolean
  reason?: string | undefined
  tasks?: unknown[] | undefined
  descendants?: unknown[] | undefined
}): {
  available: boolean
  reason: string | null
  sessionId: string
  enabled: boolean
  teamId: string | null
  config: AgentTeam | null
  budget: ReturnType<typeof effectiveBudget> | null
  taskCount: number
  tasks: unknown[]
  members: unknown[]
  memberPresets: Array<{ memberId: string; name: string; preset: string; enabled: boolean }>
} {
  const tasks = Array.isArray(input.tasks) ? input.tasks : []
  const members = Array.isArray(input.descendants) ? input.descendants : []
  const config = input.config ?? null
  return {
    available: input.available,
    reason: input.reason ?? null,
    sessionId: input.sessionId,
    enabled: input.enabled === true,
    teamId: config?.id ?? null,
    config,
    budget: config ? effectiveBudget(config) : null,
    taskCount: tasks.length,
    tasks,
    members,
    memberPresets: config ? memberPresetMap(config) : [],
  }
}

export interface TeamsCore {
  listLegacyTeams(): Promise<any[]>
  getLegacyTeam(teamId: string): Promise<any | null>
  listLegacyMessages(teamId: string): Promise<LegacyTeamMessage[]>
  listAgentTeams(): Promise<AgentTeam[]>
  getAgentTeam(teamId: string): Promise<AgentTeam | null>
  putAgentTeam(team: unknown, now?: string): Promise<AgentTeam>
  deleteAgentTeam(teamId: string): Promise<{ deleted: boolean }>
}

export function createTeamsCore(tables: Pick<TeamsTables, 'teams' | 'messages' | 'agentTeams'>, clock: () => string = () => new Date().toISOString()): TeamsCore {
  const { teams, messages, agentTeams } = tables

  const legacyMessages = (teamId: string): LegacyTeamMessage[] => {
    const prefix = k(teamId) + '__'
    const out: LegacyTeamMessage[] = []
    for (const [key, raw] of messages.entries()) {
      if (!isPlainObject(raw)) continue
      const match = raw.teamId === teamId || key.startsWith(prefix)
      if (!match) continue
      out.push({
        teamId: typeof raw.teamId === 'string' ? raw.teamId : teamId,
        seq: isFiniteNumber(raw.seq) ? raw.seq : 0,
        role: typeof raw.role === 'string' ? raw.role : '',
        content: typeof raw.content === 'string' ? raw.content : '',
        createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
      })
    }
    out.sort((a, b) => a.seq - b.seq)
    return out
  }

  return {
    async listLegacyTeams() {
      const out: any[] = []
      for (const [key, raw] of teams.entries()) {
        if (!isPlainObject(raw)) continue
        const record = { ...raw }
        if (typeof record.id !== 'string' || record.id === '') record.id = unk(key)
        out.push(record)
      }
      out.sort((a, b) => (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0))
      return out
    },

    async getLegacyTeam(teamId) {
      const id = assertId(teamId, 'teamId')
      const raw = teams.get(k(id))
      if (!isPlainObject(raw)) {
        // Tolerate legacy records stored under an unescaped key (defensive read only).
        const fallback = teams.get(id)
        if (!isPlainObject(fallback)) return null
        return { ...fallback, id: typeof fallback.id === 'string' ? fallback.id : id }
      }
      return { ...raw, id: typeof raw.id === 'string' ? raw.id : id }
    },

    async listLegacyMessages(teamId) {
      const id = assertId(teamId, 'teamId')
      return legacyMessages(id)
    },

    async listAgentTeams() {
      const out: AgentTeam[] = []
      for (const [, raw] of agentTeams.entries()) {
        if (isPlainObject(raw) && typeof raw.id === 'string') out.push(raw as AgentTeam)
      }
      out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      return out
    },

    async getAgentTeam(teamId) {
      const id = assertId(teamId, 'teamId')
      const raw = agentTeams.get(k(id))
      return isPlainObject(raw) ? (raw as AgentTeam) : null
    },

    async putAgentTeam(team, now = clock()) {
      const input = isPlainObject(team) ? team : {}
      const id = assertId(input.id, 'id')
      const key = k(id)
      const existingRaw = agentTeams.get(key)
      const existing = isPlainObject(existingRaw) ? (existingRaw as AgentTeam) : undefined
      const normalized = normalizeAgentTeam(input, now, existing)
      await agentTeams.put(key, normalized)
      return normalized
    },

    async deleteAgentTeam(teamId) {
      const id = assertId(teamId, 'teamId')
      const deleted = await agentTeams.delete(k(id))
      return { deleted: deleted === true }
    },
  }
}

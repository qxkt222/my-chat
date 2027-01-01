/**
 * @mychat/kernel-teams — `teams` Remote namespace (00-FREEZE §5.2 #4; owner W5-E).
 *
 * Owns the `mychat_teams` storage domain: legacy v0.5.0 `teams` / `messages` (read-only history) plus the
 * 0.6.0 `agentTeams` table (member ↔ preset mapping, budgets, launch template). `getTaskboard` projects
 * the live DSH agent-team services (`agentTeams` task board + `subagents` tree) together with the stored
 * config. All rules live in ./core.ts; this file opens the domain and exposes the Remote surface.
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { markRemoteMethods } from './remote-marker'
import { createTeamsCore, findAgentTeamForSession, PACKAGE, projectTaskboard } from './core'
import type { AgentTeam, TeamsCore } from './core'

const budgetSchema = z
  .object({ maxTokens: z.number().nullable(), maxTurns: z.number().nullable(), maxCostUsd: z.number().nullable() })
  .strict()
const memberSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    preset: z.string(),
    role: z.string(),
    prompt: z.string(),
    enabled: z.boolean(),
    budget: budgetSchema,
    skills: z.array(z.string()),
    tools: z.array(z.string()),
  })
  .strict()
const agentTeamSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    rootSessionId: z.string().nullable(),
    rootPreset: z.string(),
    members: z.array(memberSchema),
    budget: budgetSchema,
    launchTemplate: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strict()
const globalV1 = z.object({ schemaVersion: z.literal(1) }).passthrough()
const initialV1 = { schemaVersion: 1 as const }

/**
 * `mychat_teams` spec — `teams`/`messages` shapes mirror kernel-migrate's 02 §4.9 spec (migrated records
 * validate on open); `agent_teams` is the 0.6.0 addition (00-FREEZE §5.1 #9 「+ agentTeams」).
 * NOTE: DSH `defineDomain` only accepts table names matching /^[a-z][a-z0-9_]*$/ (no upper-case), so the
 * design's `agentTeams` table is persisted as `agent_teams` (frozen-contract deviation reported by W5-E).
 */
export const teamsDomainSpec = defineDomain({
  name: 'mychat_teams',
  version: 1,
  tables: {
    teams: domainTable(z.object({ id: z.string() }).passthrough()),
    messages: domainTable(
      z
        .object({
          teamId: z.string(),
          seq: z.number(),
          role: z.string(),
          content: z.string(),
          createdAt: z.string(),
        })
        .passthrough(),
    ),
    agent_teams: domainTable(agentTeamSchema),
  },
  global: { schema: globalV1, initial: initialV1 },
})

function jsonSafe(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value === undefined ? null : value))
  } catch {
    return null
  }
}


/** Re-throw a core validation error as a RemoteError so the gateway keeps its stable `code`. */
function asRemote<T>(promise: Promise<T>): Promise<T> {
  return Promise.resolve(promise).catch((error: any) => {
    if (error && error.isDSHRemoteError === true) throw error
    const code = typeof error?.code === 'string' && error.code !== '' ? error.code : 'teams/internal'
    throw new RemoteError(code, String(error?.message ?? error), {})
  })
}

export class TeamsKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']
  private core!: TeamsCore

  constructor(ctx: Context) {
    super(ctx, 'teams')
  }

  async [Service.init]() {
    const ctx = this.ctx as any
    const domain = await ctx.storageDomain.open(teamsDomainSpec)
    ctx.effect(() => async () => {
      await domain.close()
    }, 'kernel-teams.domainClose')
    this.core = createTeamsCore({
      teams: domain.table('teams'),
      messages: domain.table('messages'),
      agentTeams: domain.table('agent_teams'),
    })
  }

  /** Liveness probe (W3 S1 contract): `{pong, namespace, package}`. */
  ping() {
    return { pong: true, namespace: 'teams', package: PACKAGE }
  }

  // ── legacy v0.5.0 history (read-only; never written by 0.6.0 code) ─────────

  listLegacyTeams() {
    return this.core.listLegacyTeams()
  }

  getLegacyTeam(teamId: string) {
    return asRemote(this.core.getLegacyTeam(teamId))
  }

  listLegacyMessages(teamId: string) {
    return asRemote(this.core.listLegacyMessages(teamId))
  }

  // ── agent-team configs (mychat_teams.agentTeams) ───────────────────────────

  listAgentTeams() {
    return this.core.listAgentTeams()
  }

  getAgentTeam(teamId: string) {
    return asRemote(this.core.getAgentTeam(teamId))
  }

  putAgentTeam(team: Record<string, unknown>) {
    return asRemote(this.core.putAgentTeam(team))
  }

  deleteAgentTeam(teamId: string) {
    return asRemote(this.core.deleteAgentTeam(teamId))
  }

  /** Read-only projection of the DSH agent-preset registry (`agentPresets.list`) for member ↔ preset pickers. */
  async listPresets() {
    const ctx = this.ctx as any
    try {
      const registry = ctx.get('agentPresets')
      if (registry === undefined || typeof registry.list !== 'function') return []
      const list = await registry.list()
      return Array.isArray(list) ? list.map(row => jsonSafe(row)) : []
    } catch {
      return []
    }
  }

  /**
   * Project the live DSH team state for a root session: task board (`agentTeams.listTasks`), enabled flag
   * (`agentTeams.isEnabled`), subagent tree (`subagents.listDescendants`) and the stored agent-team config
   * (+ effective budget). Never throws for a cold/unknown session: returns `{available:false, reason}`.
   */
  async getTaskboard(rootSessionId: string) {
    if (typeof rootSessionId !== 'string' || rootSessionId.length === 0) {
      return projectTaskboard({ sessionId: '', available: false, reason: 'teams/invalid-session-id', enabled: false })
    }
    const ctx = this.ctx as any
    const stored = await this.core.listAgentTeams()
    const config: AgentTeam | undefined = findAgentTeamForSession(stored, rootSessionId)
    const agents = ctx.get('agents')
    const teamService = ctx.get('agentTeams')
    const agent = agents !== undefined && typeof agents.get === 'function' ? agents.get(rootSessionId) : undefined
    if (agent === undefined) {
      return projectTaskboard({ sessionId: rootSessionId, config, available: false, reason: 'session-not-live', enabled: false })
    }
    if (teamService === undefined) {
      return projectTaskboard({ sessionId: rootSessionId, config, available: false, reason: 'agentTeams-unavailable', enabled: false })
    }
    let enabled = false
    try {
      enabled = teamService.isEnabled(agent) === true
    } catch {
      enabled = false
    }
    let tasks: unknown[] = []
    let reason: string | undefined
    try {
      const listed = teamService.listTasks(agent)
      tasks = Array.isArray(listed) ? listed.map(jsonSafe) : []
    } catch (error) {
      reason = `taskboard-error: ${String((error as Error)?.message ?? error)}`
    }
    let descendants: unknown[] = []
    try {
      const subagents = ctx.get('subagents')
      if (subagents !== undefined && typeof subagents.listDescendants === 'function') {
        const listed = await subagents.listDescendants(rootSessionId)
        descendants = Array.isArray(listed) ? listed.map(jsonSafe) : []
      }
    } catch {
      descendants = []
    }
    return projectTaskboard({ sessionId: rootSessionId, config, available: true, reason, enabled, tasks, descendants })
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'listLegacyTeams', invocation: { kind: 'direct' } },
      { method: 'getLegacyTeam', invocation: { kind: 'direct' } },
      { method: 'listLegacyMessages', invocation: { kind: 'direct' } },
      { method: 'listAgentTeams', invocation: { kind: 'direct' } },
      { method: 'getAgentTeam', invocation: { kind: 'direct' } },
      { method: 'putAgentTeam', invocation: { kind: 'direct' } },
      { method: 'deleteAgentTeam', invocation: { kind: 'direct' } },
      { method: 'listPresets', invocation: { kind: 'direct' } },
      { method: 'getTaskboard', invocation: { kind: 'direct' } },
    ])
  }
}

export default TeamsKernel

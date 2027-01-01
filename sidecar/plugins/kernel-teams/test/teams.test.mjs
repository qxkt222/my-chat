// @mychat/kernel-teams — unit tests for the dependency-free core (lib/pure.js): legacy read-only team
// history, the 0.6.0 agentTeams config table (member ↔ preset mapping + budgets) and the task-board projection.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const core = await import(pathToFileURL(path.join(here, '..', 'lib', 'pure.js')).href)
const {
  k,
  unk,
  createTeamsCore,
  normalizeAgentTeam,
  normalizeBudget,
  normalizeMember,
  memberPresetMap,
  effectiveBudget,
  findAgentTeamForSession,
  projectTaskboard,
  DEFAULT_ROOT_PRESET,
  KNOWN_PRESETS,
} = core

function fakeTable(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    get: (key) => map.get(key),
    async put(key, value) {
      map.set(key, value)
    },
    async delete(key) {
      return map.delete(key)
    },
    entries: () => map.entries(),
  }
}

function makeCore({ teams = {}, messages = {}, agentTeams = {} } = {}) {
  const tables = { teams: fakeTable(teams), messages: fakeTable(messages), agentTeams: fakeTable(agentTeams) }
  let tick = 0
  const clock = () => `2027-01-01T00:00:${String(tick++).padStart(2, '0')}.000Z`
  return { tables, core: createTeamsCore(tables, clock) }
}

const sampleTeam = {
  id: 'team-1',
  name: '研究组',
  description: '调研 + 写作',
  rootSessionId: 'sess-root-1',
  rootPreset: 'mychat-work',
  members: [
    { id: 'researcher', name: '研究员', preset: 'mychat-work', role: 'research', budget: { maxTokens: 50000 } },
    { id: 'writer', preset: 'chat', enabled: false, budget: { maxTokens: 20000 } },
  ],
  budget: { maxTokens: 60000, maxTurns: 12 },
  launchTemplate: '先拆解任务,再分配成员。',
}

test('teams: k()/unk() escape non-grammar characters and round-trip arbitrary team ids', () => {
  for (const id of ['team-1', '队伍:甲', 'a_b', 'x/y', 'id.with.dots']) {
    assert.match(k(id), /^[a-zA-Z0-9_-]+$/)
    assert.equal(unk(k(id)), id)
  }
  // Migrated message keys are `${k(teamId)}__${seq6}`; unk() is only meaningful on a pure k() payload.
  assert.equal(unk(k('队伍:甲')), '队伍:甲')
  assert.equal(k('队伍:甲'), '_961F_4F0D_003A_7532')
})

test('teams: listLegacyTeams returns migrated TeamConfig records sorted, decoding ids and skipping junk', async () => {
  const { core: t } = makeCore({
    teams: {
      [k('t-b')]: { id: 't-b', name: 'B', manager: { model: 'm', system_prompt: 's', temperature: 0.7 }, workers: [{ id: 'w1', budget: { tokens: 100 } }], created_at: 'c1', updated_at: 'u1' },
      [k('t:a')]: { name: 'A-no-id' },
      [k('broken')]: 'not-an-object',
    },
  })
  const list = await t.listLegacyTeams()
  // code-point order: '-' (0x2D) < ':' (0x3A) → 't-b' sorts before the escaped 't:a'
  assert.deepEqual(list.map((x) => x.id), ['t-b', 't:a'])
  assert.equal(list[1].name, 'A-no-id')
  assert.equal(list[0].workers[0].budget.tokens, 100)
  assert.equal(list[0].manager.model, 'm')
})

test('teams: getLegacyTeam reads by id (escaped key, then raw key fallback) and returns null when missing', async () => {
  const { core: t } = makeCore({
    teams: { [k('team:甲')]: { id: 'team:甲', name: '甲队' }, 'raw-id': { name: 'raw' } },
  })
  assert.deepEqual(await t.getLegacyTeam('team:甲'), { id: 'team:甲', name: '甲队' })
  assert.deepEqual(await t.getLegacyTeam('raw-id'), { id: 'raw-id', name: 'raw' })
  assert.equal(await t.getLegacyTeam('missing'), null)
})

test('teams: listLegacyMessages filters by team and sorts by seq', async () => {
  const { core: t } = makeCore({
    messages: {
      [`${k('team-1')}__000002`]: { teamId: 'team-1', seq: 2, role: 'worker', content: 'second', createdAt: 'c2' },
      [`${k('team-1')}__000001`]: { teamId: 'team-1', seq: 1, role: 'manager', content: 'first', createdAt: 'c1' },
      [`${k('team:2')}__000001`]: { seq: 1, role: 'manager', content: 'other team', createdAt: 'c3' },
    },
  })
  const msgs = await t.listLegacyMessages('team-1')
  assert.deepEqual(msgs.map((m) => [m.seq, m.role, m.content]), [[1, 'manager', 'first'], [2, 'worker', 'second']])
  const other = await t.listLegacyMessages('team:2')
  assert.deepEqual(other, [{ teamId: 'team:2', seq: 1, role: 'manager', content: 'other team', createdAt: 'c3' }])
  assert.deepEqual(await t.listLegacyMessages('nobody'), [])
})

test('teams: agentTeams CRUD round-trips, normalizes defaults and keeps createdAt on update', async () => {
  const { tables, core: t } = makeCore()
  const created = await t.putAgentTeam(sampleTeam)
  assert.equal(created.id, 'team-1')
  assert.equal(created.members[0].enabled, true)
  assert.equal(created.members[1].enabled, false)
  assert.equal(created.members[1].role, '')
  assert.deepEqual(created.members[0].skills, [])
  assert.equal(created.createdAt, '2027-01-01T00:00:00.000Z')
  assert.equal(created.updatedAt, '2027-01-01T00:00:00.000Z')
  assert.deepEqual(tables.agentTeams.map.get(k('team-1')), created)
  const updated = await t.putAgentTeam({ ...sampleTeam, name: '研究组 v2', members: [sampleTeam.members[0]] })
  assert.equal(updated.name, '研究组 v2')
  assert.equal(updated.createdAt, created.createdAt)
  assert.equal(updated.updatedAt, '2027-01-01T00:00:01.000Z')
  assert.equal(updated.members.length, 1)
  assert.deepEqual(await t.getAgentTeam('team-1'), updated)
  assert.deepEqual((await t.listAgentTeams()).map((x) => x.id), ['team-1'])
  assert.deepEqual(await t.deleteAgentTeam('team-1'), { deleted: true })
  assert.equal(await t.getAgentTeam('team-1'), null)
  assert.deepEqual(await t.deleteAgentTeam('team-1'), { deleted: false })
})

test('teams: normalizeAgentTeam fills defaults and drops unknown top-level fields (strict stored record)', () => {
  const team = normalizeAgentTeam({ id: 'solo', unknownField: true, members: [{ preset: 'chat' }] }, '2027-01-01T00:00:00.000Z')
  assert.equal(team.name, 'solo')
  assert.equal(team.rootPreset, DEFAULT_ROOT_PRESET)
  assert.equal(team.rootSessionId, null)
  assert.equal(team.description, '')
  assert.equal(team.launchTemplate, '')
  assert.deepEqual(team.budget, { maxTokens: null, maxTurns: null, maxCostUsd: null })
  assert.equal('unknownField' in team, false)
  assert.deepEqual(team.members[0], {
    id: 'member-1',
    name: 'member-1',
    preset: 'chat',
    role: '',
    prompt: '',
    enabled: true,
    budget: { maxTokens: null, maxTurns: null, maxCostUsd: null },
    skills: [],
    tools: [],
  })
  assert.ok(KNOWN_PRESETS.includes(team.rootPreset))
})

test('teams: validation rejects bad ids, presets, duplicate/oversized member lists and bad budgets', () => {
  const now = '2027-01-01T00:00:00.000Z'
  assert.throws(() => normalizeAgentTeam(null, now), (e) => e.code === 'teams/invalid-team')
  assert.throws(() => normalizeAgentTeam({}, now), (e) => e.code === 'teams/invalid-id')
  assert.throws(() => normalizeAgentTeam({ id: 'x', rootPreset: 'Bad Preset' }, now), (e) => e.code === 'teams/invalid-preset')
  assert.throws(() => normalizeAgentTeam({ id: 'x', members: [{ preset: 'UPPER' }] }, now), (e) => e.code === 'teams/invalid-preset')
  assert.throws(() => normalizeAgentTeam({ id: 'x', members: 'nope' }, now), (e) => e.code === 'teams/invalid-member')
  assert.throws(() => normalizeAgentTeam({ id: 'x', members: [{ id: 'a', preset: 'chat' }, { id: 'a', preset: 'chat' }] }, now), (e) => e.code === 'teams/invalid-member')
  assert.throws(() => normalizeAgentTeam({ id: 'x', members: Array.from({ length: 33 }, (_, i) => ({ id: `m${i}`, preset: 'chat' })) }, now), (e) => e.code === 'teams/invalid-member')
  assert.throws(() => normalizeBudget({ maxTokens: -1 }), (e) => e.code === 'teams/invalid-budget')
  assert.throws(() => normalizeBudget({ maxTokens: 1.5 }), (e) => e.code === 'teams/invalid-budget')
  assert.throws(() => normalizeBudget({ maxTurns: Number.POSITIVE_INFINITY }), (e) => e.code === 'teams/invalid-budget')
  assert.throws(() => normalizeBudget({ extra: 1 }), (e) => e.code === 'teams/invalid-budget')
  assert.throws(() => normalizeBudget('big'), (e) => e.code === 'teams/invalid-budget')
  assert.throws(() => normalizeMember({ preset: 'chat', tools: 'bash' }, 0), (e) => e.code === 'teams/invalid-field')
  assert.throws(() => normalizeAgentTeam({ id: 'x', launchTemplate: 'x'.repeat(8001) }, now), (e) => e.code === 'teams/invalid-field')
  assert.deepEqual(normalizeBudget({ maxTokens: 0, maxTurns: 0, maxCostUsd: 1.25 }), { maxTokens: 0, maxTurns: 0, maxCostUsd: 1.25 })
  assert.deepEqual(normalizeBudget(null), { maxTokens: null, maxTurns: null, maxCostUsd: null })
})

test('teams: memberPresetMap projects every member (including disabled ones) with its preset', () => {
  const team = normalizeAgentTeam(sampleTeam, '2027-01-01T00:00:00.000Z')
  assert.deepEqual(memberPresetMap(team), [
    { memberId: 'researcher', name: '研究员', preset: 'mychat-work', enabled: true },
    { memberId: 'writer', name: 'writer', preset: 'chat', enabled: false },
  ])
})

test('teams: effectiveBudget caps at min(team ceiling, sum of enabled member budgets) per dimension', () => {
  const team = normalizeAgentTeam(sampleTeam, '2027-01-01T00:00:00.000Z')
  const budget = effectiveBudget(team)
  assert.deepEqual(budget.team, { maxTokens: 60000, maxTurns: 12, maxCostUsd: null })
  assert.deepEqual(budget.members, { maxTokens: 50000, maxTurns: null, maxCostUsd: null }) // disabled writer excluded
  assert.deepEqual(budget.total, { maxTokens: 50000, maxTurns: 12, maxCostUsd: null })

  const unlimited = normalizeAgentTeam({ id: 'u', members: [] }, 'now')
  assert.deepEqual(effectiveBudget(unlimited).total, { maxTokens: null, maxTurns: null, maxCostUsd: null })

  const membersOnly = normalizeAgentTeam({ id: 'm', members: [{ id: 'a', preset: 'chat', budget: { maxCostUsd: 0.5 } }, { id: 'b', preset: 'chat', budget: { maxCostUsd: 0.25 } }] }, 'now')
  assert.deepEqual(effectiveBudget(membersOnly).total, { maxTokens: null, maxTurns: null, maxCostUsd: 0.75 })

  const ceilingOnly = normalizeAgentTeam({ id: 'c', budget: { maxTurns: 4 }, members: [] }, 'now')
  assert.deepEqual(effectiveBudget(ceilingOnly).total, { maxTokens: null, maxTurns: 4, maxCostUsd: null })
})

test('teams: findAgentTeamForSession prefers rootSessionId binding, then id equality', () => {
  const a = normalizeAgentTeam({ id: 'sess-1', members: [] }, 'now')
  const b = normalizeAgentTeam({ id: 'team-b', rootSessionId: 'sess-1', members: [] }, 'now')
  const c = normalizeAgentTeam({ id: 'team-c', members: [] }, 'now')
  assert.equal(findAgentTeamForSession([a, c], 'sess-1'), a)
  assert.equal(findAgentTeamForSession([a, b, c], 'sess-1'), b)
  assert.equal(findAgentTeamForSession([a, b, c], 'sess-x'), undefined)
  assert.equal(findAgentTeamForSession([], 'sess-1'), undefined)
})

test('teams: projectTaskboard shapes the DSH task board / subagent tree projection with config and budget', () => {
  const team = normalizeAgentTeam(sampleTeam, 'now')
  const view = projectTaskboard({
    sessionId: 'sess-root-1',
    config: team,
    enabled: true,
    available: true,
    tasks: [{ id: '1', status: 'pending' }, { id: '2', status: 'done' }],
    descendants: [{ kind: 'child', id: 'child-1', parentId: 'sess-root-1', depth: 1 }],
  })
  assert.equal(view.available, true)
  assert.equal(view.reason, null)
  assert.equal(view.enabled, true)
  assert.equal(view.teamId, 'team-1')
  assert.equal(view.taskCount, 2)
  assert.equal(view.tasks.length, 2)
  assert.equal(view.members.length, 1)
  assert.deepEqual(view.memberPresets, memberPresetMap(team))
  assert.equal(view.budget.total.maxTokens, 50000)
  assert.deepEqual(view.config, team)

  const offline = projectTaskboard({ sessionId: 'cold', available: false, reason: 'session-not-live', enabled: false })
  assert.equal(offline.available, false)
  assert.equal(offline.reason, 'session-not-live')
  assert.equal(offline.enabled, false)
  assert.equal(offline.teamId, null)
  assert.equal(offline.config, null)
  assert.equal(offline.budget, null)
  assert.deepEqual(offline.tasks, [])
  assert.deepEqual(offline.members, [])
  assert.deepEqual(offline.memberPresets, [])
})

test('teams: a corrupt stored agentTeams record is ignored by list/get and replaced cleanly on put', async () => {
  const { tables, core: t } = makeCore({ agentTeams: { [k('team-1')]: 'garbage', [k('ok')]: { id: 'ok', name: 'OK' } } })
  assert.deepEqual((await t.listAgentTeams()).map((x) => x.id), ['ok'])
  assert.equal(await t.getAgentTeam('team-1'), null)
  const replaced = await t.putAgentTeam({ id: 'team-1', name: 'fresh' })
  assert.equal(replaced.name, 'fresh')
  assert.equal(replaced.createdAt, replaced.updatedAt)
  assert.deepEqual(tables.agentTeams.map.get(k('team-1')), replaced)
})

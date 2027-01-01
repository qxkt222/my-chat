/**
 * W5-E kernel smoke (04-waves §4): the assembled kernel boots with the real `@mychat/kernel-{teams,games,prefs}`
 * Remote namespaces and the `@mychat/kernel-{rp,sim}` plugins mounted (no longer W3-A stubs).
 *
 * Pre-seeds a throw-away DSH_HOME data root with migrated snapshot files in kernel-migrate's exact on-disk
 * shapes (single-layout units, keys escaped with k()), then over HTTP `/api/<ns>/<method>`:
 *   1. teams/games/prefs ping as implemented namespaces;
 *   2. prefs: one-shot `importLegacy` from the migrated `mychat_prefs` snapshot (R17), later calls are no-ops,
 *      `patchShell` persists to `mychat_shell`, legacy compat layer reflects the new shell;
 *   3. games: migrated score/save/keybind/global records are readable, CRUD writes back, errors use codes;
 *   4. teams: migrated legacy teams/messages are read-only history; `agentTeams` CRUD coexists with them in
 *      the same file; `getTaskboard` projects the cold-session case without throwing; `listPresets` answers;
 *   5. the domain files on disk carry the new records while legacy tables remain intact; graceful shutdown.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { KernelHarness, isAssembled } from './lib/kernel.mjs'

const assembled = isAssembled()
const skip = assembled ? false : 'assembled kernel missing (run `node scripts/assemble-kernel.mjs`)'

/** Storage-domain key escaping (same as kernel-migrate util.k). */
function k(value) {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    const code = value.charCodeAt(i)
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-') out += ch
    else out += '_' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

const LEGACY_PREFS = {
  theme: 'dark',
  accentHue: '320',
  fontSize: 'large',
  locale: 'en',
  nav_panel: 'roleplay',
  sidebar_collapsed: '1',
  chat_convlist_collapsed: 'true',
  category_shell_v1: JSON.stringify({ top: ['chat', 'team'], overrides: { entertain: ['games'] } }),
  search_history_v1: '["旧搜索"]',
  tavern_auto_swipe: '1',
}
const USED_PREFIX = new Set(['category_shell_v1', 'theme', 'accentHue', 'fontSize', 'locale', 'nav_panel', 'sidebar_collapsed', 'chat_convlist_collapsed'])

class SeededHarness extends KernelHarness {
  async boot() {
    const dataDir = path.join(this.dshHome, 'data')
    mkdirSync(dataDir, { recursive: true })
    const prefs = {}
    for (const [key, value] of Object.entries(LEGACY_PREFS)) prefs[k(key)] = { key, value, used: USED_PREFIX.has(key) }
    writeFileSync(path.join(dataDir, 'mychat_prefs.json'), JSON.stringify({ unit: { name: 'mychat_prefs', version: 1 }, global: { schemaVersion: 1 }, tables: { prefs } }, null, 2) + '\n')
    writeFileSync(
      path.join(dataDir, 'mychat_games.json'),
      JSON.stringify(
        {
          unit: { name: 'mychat_games', version: 1 },
          global: { schemaVersion: 1, windowMode: 'standalone' },
          tables: {
            scores: { [k('snake')]: { best: 9, plays: 3, updatedAt: 5 }, [k('a:b')]: { best: 1, plays: 1, updatedAt: 1 } },
            saves: { [k('snake')]: { state: { len: 4 } } },
            keybinds: { [k('snake')]: { binds: { left: ['ArrowLeft'] } } },
          },
        },
        null,
        2
      ) + '\n'
    )
    writeFileSync(
      path.join(dataDir, 'mychat_teams.json'),
      JSON.stringify(
        {
          unit: { name: 'mychat_teams', version: 1 },
          global: null,
          tables: {
            teams: { [k('legacy-1')]: { id: 'legacy-1', name: '旧团队', manager: { model: 'm', system_prompt: 's', temperature: 0.7 }, workers: [{ id: 'w1', budget: { tokens: 100 } }], created_at: 'c', updated_at: 'u' } },
            messages: {
              [`${k('legacy-1')}__000001`]: { teamId: 'legacy-1', seq: 1, role: 'manager', content: '第一条', createdAt: 'c1' },
              [`${k('legacy-1')}__000002`]: { teamId: 'legacy-1', seq: 2, role: 'worker', content: '第二条', createdAt: 'c2' },
            },
          },
        },
        null,
        2
      ) + '\n'
    )
    return super.boot()
  }
}

describe('W5-E kernel: teams / games / prefs namespaces + rp/sim plugins mounted', { skip }, () => {
  let kernel
  before(async () => {
    // KernelHarness.start() constructs the base class, so instantiate the seeding subclass directly.
    kernel = new SeededHarness({ label: 'w5e' })
    await kernel.boot()
    await kernel.authenticate()
  })
  after(async () => {
    if (kernel !== undefined) {
      const outcome = await kernel.stop()
      assert.equal(outcome.graceful, true, 'sidecar exits gracefully on stdin close')
      kernel.cleanup()
    }
  })

  it('teams/games/prefs answer ping as implemented namespaces (no stub flag)', async () => {
    for (const ns of ['teams', 'games', 'prefs']) {
      const value = await kernel.rpcValue(ns, 'ping', {})
      assert.equal(value.pong, true, `${ns}/ping`)
      assert.equal(value.namespace, ns, `${ns}/ping namespace`)
      assert.equal(value.package, `@mychat/kernel-${ns}`, `${ns}/ping package`)
      assert.equal(value.stub, undefined, `${ns}/ping must not be the W3-A stub`)
    }
  })

  it('prefs: importLegacy folds the migrated mychat_prefs snapshot exactly once (R17)', async () => {
    const before = await kernel.rpcValue('prefs', 'getShell', {})
    assert.equal(before.importedFromPrefsAt, null)
    assert.equal(before.appearance.theme, 'system')
    assert.equal(before.appearance.accent, 'blue')

    const first = await kernel.rpcValue('prefs', 'importLegacy', {})
    assert.equal(first.imported, true)
    assert.equal(first.alreadyImported, false)
    assert.equal(typeof first.importedAt, 'string')
    assert.deepEqual([...first.keys].sort(), ['accentHue', 'category_shell_v1', 'chat_convlist_collapsed', 'fontSize', 'locale', 'nav_panel', 'sidebar_collapsed', 'theme'])
    const shell = first.shell
    assert.equal(shell.appearance.theme, 'dark')
    assert.equal(shell.appearance.accentHue, 320)
    assert.equal(shell.appearance.accent, 'purple')
    assert.equal(shell.appearance.fontSize, 'large')
    assert.equal(shell.appearance.locale, 'en')
    assert.equal(shell.layout.navPanel, 'roleplay')
    assert.equal(shell.layout.sidebarCollapsed, true)
    assert.equal(shell.layout.chatConvlistCollapsed, true)
    assert.deepEqual(shell.spaceLayout, { top: ['chat', 'team'], overrides: { entertain: ['games'] } })
    assert.equal(shell.importedFromPrefsAt, first.importedAt)
    assert.deepEqual(shell.importedFromPrefs, { source: 'mychat_prefs', at: first.importedAt, keys: first.keys })

    await kernel.rpcValue('prefs', 'patchShell', { patch: { appearance: { theme: 'light' }, pinned: ['chat', 'notes'], layout: { space: 'work' } } })
    const second = await kernel.rpcValue('prefs', 'importLegacy', {})
    assert.equal(second.imported, false)
    assert.equal(second.alreadyImported, true)
    assert.equal(second.importedAt, first.importedAt)
    const after = await kernel.rpcValue('prefs', 'getShell', {})
    assert.equal(after.appearance.theme, 'light', 'one-shot import never overwrites later shell edits')
    assert.deepEqual(after.pinned, ['chat', 'notes'])
    assert.equal(after.layout.space, 'work')
    assert.equal(after.layout.navPanel, 'roleplay')
  })

  it('prefs: legacy compat layer maps shell values to old localStorage strings and keeps the archive readable', async () => {
    const legacyShell = await kernel.rpcValue('prefs', 'getLegacyShell', {})
    assert.equal(legacyShell.theme, 'light')
    assert.equal(legacyShell.accentHue, '320')
    assert.equal(legacyShell.sidebar_collapsed, '1')
    assert.equal(legacyShell.chat_convlist_collapsed, '1')
    assert.equal(legacyShell.locale, 'en')
    assert.equal(legacyShell.nav_panel, 'roleplay')
    assert.equal(await kernel.rpcValue('prefs', 'getLegacyPref', { key: 'theme' }), 'light')
    assert.equal(await kernel.rpcValue('prefs', 'getLegacyPref', { key: 'search_history_v1' }), '["旧搜索"]')
    assert.equal(await kernel.rpcValue('prefs', 'getLegacyPref', { key: 'tavern_auto_swipe' }), '1')
    assert.equal(await kernel.rpcValue('prefs', 'getLegacyPref', { key: 'missing' }), null)
    const listed = await kernel.rpcValue('prefs', 'listLegacyPrefs', {})
    assert.equal(listed.length, Object.keys(LEGACY_PREFS).length)
    assert.equal(listed.find((r) => r.key === 'theme').used, true)
    assert.equal(listed.find((r) => r.key === 'tavern_auto_swipe').used, false)

    const bad = await kernel.rpc('prefs', 'patchShell', { patch: { nope: 1 } })
    assert.equal(bad.ok, false)
    assert.equal(bad.error.code, 'prefs/unknown-field')
  })

  it('games: migrated mychat_games records are readable and CRUD writes back', async () => {
    const score = await kernel.rpcValue('games', 'getScore', { gameId: 'snake' })
    assert.deepEqual(score, { gameId: 'snake', best: 9, plays: 3, updatedAt: 5 })
    assert.equal(await kernel.rpcValue('games', 'getWindowMode', {}), 'standalone')
    assert.deepEqual(await kernel.rpcValue('games', 'getGlobal', {}), { schemaVersion: 1, windowMode: 'standalone' })
    const scores = await kernel.rpcValue('games', 'listScores', {})
    assert.deepEqual(scores.map((s) => s.gameId), ['a:b', 'snake'])

    const recorded = await kernel.rpcValue('games', 'recordScore', { gameId: 'snake', score: 12 })
    assert.equal(recorded.record.best, 12)
    assert.equal(recorded.record.plays, 4)
    assert.equal(recorded.isNewBest, true)
    const lower = await kernel.rpcValue('games', 'recordScore', { gameId: 'snake', score: 3 })
    assert.equal(lower.record.best, 12)
    assert.equal(lower.record.plays, 5)
    assert.equal(lower.isNewBest, false)

    assert.deepEqual(await kernel.rpcValue('games', 'putSave', { gameId: 'tetris', state: { lines: 12, level: 2 } }), { gameId: 'tetris', state: { lines: 12, level: 2 } })
    assert.deepEqual(await kernel.rpcValue('games', 'getSave', { gameId: 'tetris' }), { gameId: 'tetris', state: { lines: 12, level: 2 } })
    assert.deepEqual(await kernel.rpcValue('games', 'getSave', { gameId: 'snake' }), { gameId: 'snake', state: { len: 4 } })
    assert.deepEqual(await kernel.rpcValue('games', 'putKeybinds', { gameId: 'tetris', binds: { rotate: ['ArrowUp'] } }), { gameId: 'tetris', binds: { rotate: ['ArrowUp'] } })
    assert.deepEqual((await kernel.rpcValue('games', 'getKeybinds', { gameId: 'snake' })).binds, { left: ['ArrowLeft'] })
    assert.equal((await kernel.rpcValue('games', 'listSaves', {})).length, 2)

    const maps = await kernel.rpcValue('games', 'getLegacyMaps', {})
    assert.equal(maps.games_scores_v1.snake.best, 12)
    assert.deepEqual(maps.games_saves_v1.snake, { len: 4 })
    assert.deepEqual(maps.games_keybinds_v1.snake, { left: ['ArrowLeft'] })

    const setMode = await kernel.rpcValue('games', 'setWindowMode', { windowMode: null })
    assert.deepEqual(setMode, { schemaVersion: 1, windowMode: null })
    assert.deepEqual(await kernel.rpcValue('games', 'deleteSave', { gameId: 'snake' }), { deleted: true })
    assert.equal(await kernel.rpcValue('games', 'getSave', { gameId: 'snake' }), null)

    const invalid = await kernel.rpc('games', 'getScore', { gameId: '' })
    assert.equal(invalid.ok, false)
    assert.equal(invalid.error.code, 'games/invalid-game-id')
  })

  it('teams: legacy history is read-only, agentTeams CRUD shares the domain file, taskboard projection is safe', async () => {
    const legacy = await kernel.rpcValue('teams', 'listLegacyTeams', {})
    assert.deepEqual(legacy.map((t) => t.id), ['legacy-1'])
    assert.equal(legacy[0].workers[0].budget.tokens, 100)
    assert.equal((await kernel.rpcValue('teams', 'getLegacyTeam', { teamId: 'legacy-1' })).name, '旧团队')
    assert.equal(await kernel.rpcValue('teams', 'getLegacyTeam', { teamId: 'nope' }), null)
    const messages = await kernel.rpcValue('teams', 'listLegacyMessages', { teamId: 'legacy-1' })
    assert.deepEqual(messages.map((m) => [m.seq, m.role, m.content]), [[1, 'manager', '第一条'], [2, 'worker', '第二条']])

    const team = {
      id: 'team-1',
      name: '研究组',
      rootSessionId: 'sess-root-1',
      rootPreset: 'mychat-work',
      members: [
        { id: 'researcher', name: '研究员', preset: 'mychat-work', budget: { maxTokens: 50000 } },
        { id: 'writer', preset: 'chat', enabled: false, budget: { maxTokens: 20000 } },
      ],
      budget: { maxTokens: 60000, maxTurns: 12 },
      launchTemplate: '先拆解任务。',
    }
    const created = await kernel.rpcValue('teams', 'putAgentTeam', { team })
    assert.equal(created.id, 'team-1')
    assert.equal(created.rootPreset, 'mychat-work')
    assert.equal(created.members.length, 2)
    assert.equal(created.members[0].enabled, true)
    assert.equal(typeof created.createdAt, 'string')
    assert.deepEqual(await kernel.rpcValue('teams', 'getAgentTeam', { teamId: 'team-1' }), created)
    assert.deepEqual((await kernel.rpcValue('teams', 'listAgentTeams', {})).map((t) => t.id), ['team-1'])

    const board = await kernel.rpcValue('teams', 'getTaskboard', { rootSessionId: 'sess-root-1' })
    assert.equal(board.available, false)
    assert.equal(board.reason, 'session-not-live')
    assert.equal(board.enabled, false)
    assert.equal(board.teamId, 'team-1')
    assert.equal(board.config.id, 'team-1')
    assert.equal(board.budget.total.maxTokens, 50000)
    assert.deepEqual(board.budget.team, { maxTokens: 60000, maxTurns: 12, maxCostUsd: null })
    assert.deepEqual(board.tasks, [])
    assert.deepEqual(board.members, [])
    assert.equal(board.taskCount, 0)
    assert.deepEqual(board.memberPresets.map((m) => m.preset), ['mychat-work', 'chat'])
    const cold = await kernel.rpcValue('teams', 'getTaskboard', { rootSessionId: 'unbound-session' })
    assert.equal(cold.available, false)
    assert.equal(cold.teamId, null)
    assert.equal(cold.budget, null)
    const invalidSession = await kernel.rpcValue('teams', 'getTaskboard', { rootSessionId: '' })
    assert.equal(invalidSession.available, false)
    assert.equal(invalidSession.reason, 'teams/invalid-session-id')

    const presets = await kernel.rpcValue('teams', 'listPresets', {})
    assert.equal(Array.isArray(presets), true)
    for (const id of ['mychat-work', 'mychat-tavern', 'mychat-sim', 'chat', 'mychat-code', 'mychat-companion', 'minimal']) {
      assert.ok(presets.some((p) => p.id === id), `agentPresets registry lists ${id}`)
    }

    const badTeam = await kernel.rpc('teams', 'putAgentTeam', { team: { id: 'bad', members: [{ preset: 'NOT A PRESET' }] } })
    assert.equal(badTeam.ok, false)
    assert.equal(badTeam.error.code, 'teams/invalid-preset')

    assert.deepEqual(await kernel.rpcValue('teams', 'deleteAgentTeam', { teamId: 'team-1' }), { deleted: true })
    assert.equal(await kernel.rpcValue('teams', 'getAgentTeam', { teamId: 'team-1' }), null)
  })

  it('domain files on disk carry the new records and keep migrated legacy tables intact', () => {
    const dataDir = kernel.homeFile('data')
    assert.equal(existsSync(path.join(dataDir, 'mychat_shell.json')), true)
    const shellDoc = JSON.parse(readFileSync(path.join(dataDir, 'mychat_shell.json'), 'utf8'))
    assert.equal(shellDoc.unit.name, 'mychat_shell')
    const shell = shellDoc.tables.shell.default
    assert.equal(shell.importedFromPrefsAt.length > 0, true)
    assert.equal(shell.appearance.theme, 'light')
    assert.deepEqual(shell.importedFromPrefs.keys.length, 8)

    const teamsDoc = JSON.parse(readFileSync(path.join(dataDir, 'mychat_teams.json'), 'utf8'))
    assert.equal(teamsDoc.unit.name, 'mychat_teams')
    assert.ok(teamsDoc.tables.agent_teams, 'agent_teams table written (DSH table names are lower_snake)')
    assert.deepEqual(Object.keys(teamsDoc.tables.agent_teams), [], 'deleted agent team removed')
    assert.ok(teamsDoc.tables.teams[k('legacy-1')], 'legacy teams table preserved')
    assert.equal(Object.keys(teamsDoc.tables.messages).length, 2, 'legacy messages preserved')

    const gamesDoc = JSON.parse(readFileSync(path.join(dataDir, 'mychat_games.json'), 'utf8'))
    assert.equal(gamesDoc.tables.scores[k('snake')].best, 12)
    assert.equal(gamesDoc.tables.scores[k('snake')].plays, 5)
    assert.equal(k('tetris') in gamesDoc.tables.saves, true)
    assert.deepEqual(gamesDoc.tables.saves[k('tetris')], { state: { lines: 12, level: 2 } })
    assert.equal(k('snake') in gamesDoc.tables.saves, false, 'deleted save removed')
    assert.equal(gamesDoc.global.windowMode, null)

    const prefsDoc = JSON.parse(readFileSync(path.join(dataDir, 'mychat_prefs.json'), 'utf8'))
    assert.equal(Object.keys(prefsDoc.tables.prefs).length, Object.keys(LEGACY_PREFS).length, 'migrated prefs snapshot untouched')
    assert.equal(existsSync(kernel.homeFile('.credentials.yaml')), false, 'no .credentials.yaml written under DSH_HOME')
  })
})

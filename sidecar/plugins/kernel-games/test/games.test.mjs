// @mychat/kernel-games — unit tests for the dependency-free core (lib/pure.js).
// The core runs against the same minimal KV-table interface the storage-domain exposes, so a plain
// in-memory map is the only fake needed.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const core = await import(pathToFileURL(path.join(here, '..', 'lib', 'pure.js')).href)
const { k, unk, computeScore, normalizeScoreRecord, normalizeBinds, normalizeSaveState, createGamesCore, gamesError } = core

const KEY_RE = /^[a-zA-Z0-9_-]+$/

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

function fakeGlobal(initial = { schemaVersion: 1, windowMode: null }) {
  return {
    value: initial,
    get() {
      return this.value
    },
    async set(next) {
      this.value = next
    },
  }
}

function makeCore({ scores = {}, saves = {}, keybinds = {}, global = { schemaVersion: 1, windowMode: null } } = {}) {
  const tables = {
    scores: fakeTable(scores),
    saves: fakeTable(saves),
    keybinds: fakeTable(keybinds),
    global: fakeGlobal(global),
  }
  return { tables, core: createGamesCore(tables) }
}

test('games: k() escaping is injective, matches the per-record key grammar and unk() inverts it', () => {
  const ids = ['snake', 'game-01', 'a:b/c', '中文游戏', 'with_underscore', 'emoji-🎮-id', '_0041']
  const seen = new Set()
  for (const id of ids) {
    const key = k(id)
    assert.match(key, KEY_RE, `key for ${id}`)
    assert.ok(!seen.has(key), `key collision for ${id}`)
    seen.add(key)
    assert.equal(unk(key), id, `roundtrip ${id}`)
  }
  assert.equal(k('a:b'), 'a_003Ab')
  assert.equal(k('x_y'), 'x_005Fy')
})

test('games: computeScore keeps best, increments plays, ignores non-finite scores and stamps updatedAt', () => {
  const first = computeScore(undefined, 42, 1000)
  assert.deepEqual(first.record, { best: 42, plays: 1, updatedAt: 1000 })
  assert.equal(first.isNewBest, true)
  const lower = computeScore(first.record, 10, 2000)
  assert.deepEqual(lower.record, { best: 42, plays: 2, updatedAt: 2000 })
  assert.equal(lower.isNewBest, false)
  const higher = computeScore(lower.record, 50, 3000)
  assert.equal(higher.record.best, 50)
  assert.equal(higher.isNewBest, true)
  const zero = computeScore(undefined, 0, 4000)
  assert.equal(zero.isNewBest, false)
  assert.equal(zero.record.best, 0)
  const nan = computeScore(first.record, Number.NaN, 5000)
  assert.equal(nan.record.best, 42)
  assert.equal(nan.record.plays, 2)
})

test('games: recordScore persists through the table and accumulates over calls', async () => {
  const { tables, core } = makeCore()
  const r1 = await core.recordScore('snake', 120, 111)
  assert.deepEqual(r1, { record: { best: 120, plays: 1, updatedAt: 111 }, isNewBest: true })
  const r2 = await core.recordScore('snake', 80, 222)
  assert.deepEqual(r2.record, { best: 120, plays: 2, updatedAt: 222 })
  assert.deepEqual(tables.scores.map.get(k('snake')), { best: 120, plays: 2, updatedAt: 222 })
  const got = await core.getScore('snake')
  assert.deepEqual(got, { gameId: 'snake', best: 120, plays: 2, updatedAt: 222 })
})

test('games: listScores decodes escaped game ids, sorts by id and drops junk records', async () => {
  const { core } = makeCore({
    scores: {
      [k('tetris')]: { best: 300, plays: 4, updatedAt: 10 },
      [k('a:b')]: { best: 5, plays: 1, updatedAt: 20 },
      [k('broken')]: { best: 'oops', plays: 1, updatedAt: 30 },
      [k('nullish')]: null,
    },
  })
  const list = await core.listScores()
  assert.deepEqual(list, [
    { gameId: 'a:b', best: 5, plays: 1, updatedAt: 20 },
    { gameId: 'tetris', best: 300, plays: 4, updatedAt: 10 },
  ])
})

test('games: getScore returns null for unknown ids and invalid arguments raise games/invalid-game-id', async () => {
  const { core } = makeCore()
  assert.equal(await core.getScore('nope'), null)
  for (const bad of ['', null, undefined, 42, 'x'.repeat(201)]) {
    await assert.rejects(() => core.getScore(bad), (error) => error.code === 'games/invalid-game-id')
  }
  await assert.rejects(() => core.recordScore('', 1), (error) => error.code === 'games/invalid-game-id')
  assert.equal(gamesError('games/x', 'm').code, 'games/x')
})

test('games: saves store arbitrary JSON per game, normalize undefined to null and delete cleanly', async () => {
  const { tables, core } = makeCore()
  assert.equal(await core.getSave('rpg'), null)
  const saved = await core.putSave('rpg', { level: 3, hp: 12, bag: ['potion'] })
  assert.deepEqual(saved, { gameId: 'rpg', state: { level: 3, hp: 12, bag: ['potion'] } })
  assert.deepEqual(await core.getSave('rpg'), saved)
  await core.putSave('rpg2', undefined)
  assert.deepEqual(tables.saves.map.get(k('rpg2')), { state: null })
  assert.deepEqual(await core.listSaves(), [
    { gameId: 'rpg', state: { level: 3, hp: 12, bag: ['potion'] } },
    { gameId: 'rpg2', state: null },
  ])
  assert.deepEqual(await core.deleteSave('rpg'), { deleted: true })
  assert.deepEqual(await core.deleteSave('rpg'), { deleted: false })
  assert.equal(await core.getSave('rpg'), null)
  assert.equal(normalizeSaveState(undefined), null)
})

test('games: keybinds validate the action → string[] shape and round-trip per game', async () => {
  const { core } = makeCore()
  assert.equal(await core.getKeybinds('snake'), null)
  const binds = { up: ['ArrowUp', 'w'], down: ['ArrowDown'] }
  assert.deepEqual(await core.putKeybinds('snake', binds), { gameId: 'snake', binds })
  assert.deepEqual(await core.getKeybinds('snake'), { gameId: 'snake', binds })
  assert.deepEqual(await core.listKeybinds(), [{ gameId: 'snake', binds }])
  await assert.rejects(() => core.putKeybinds('snake', { up: 'ArrowUp' }), (error) => error.code === 'games/invalid-keybinds')
  await assert.rejects(() => core.putKeybinds('snake', null), (error) => error.code === 'games/invalid-keybinds')
  assert.deepEqual(normalizeBinds({ a: ['x', 1, 'y'] }), { a: ['x', 'y'] })
  assert.deepEqual(await core.deleteKeybinds('snake'), { deleted: true })
  assert.deepEqual(await core.listKeybinds(), [])
})

test('games: removeGame clears score, save and keybinds together and reports what existed', async () => {
  const { core } = makeCore({
    scores: { [k('pong')]: { best: 7, plays: 2, updatedAt: 1 } },
    saves: { [k('pong')]: { state: { x: 1 } } },
    keybinds: { [k('pong')]: { binds: { hit: ['Space'] } } },
  })
  const removed = await core.removeGame('pong')
  assert.deepEqual(removed, { gameId: 'pong', removed: { score: true, save: true, keybinds: true } })
  assert.deepEqual(await core.listScores(), [])
  assert.deepEqual(await core.listSaves(), [])
  assert.deepEqual(await core.listKeybinds(), [])
  const again = await core.removeGame('pong')
  assert.deepEqual(again.removed, { score: false, save: false, keybinds: false })
})

test('games: global.windowMode has a null default, round-trips setWindowMode and rejects bad values', async () => {
  const { core } = makeCore()
  assert.deepEqual(await core.getGlobal(), { schemaVersion: 1, windowMode: null })
  assert.equal(await core.getWindowMode(), null)
  assert.deepEqual(await core.setWindowMode('standalone'), { schemaVersion: 1, windowMode: 'standalone' })
  assert.equal(await core.getWindowMode(), 'standalone')
  assert.deepEqual(await core.setWindowMode(null), { schemaVersion: 1, windowMode: null })
  await assert.rejects(() => core.setWindowMode('x'.repeat(65)), (error) => error.code === 'games/invalid-window-mode')
  await assert.rejects(() => core.setWindowMode(123), (error) => error.code === 'games/invalid-window-mode')
})

test('games: getLegacyMaps rebuilds the three v0.5 localStorage maps (migrated snapshot compatible)', async () => {
  const { core } = makeCore({
    scores: { [k('snake')]: { best: 9, plays: 3, updatedAt: 5 }, [k('bad')]: { best: 'x' } },
    saves: { [k('snake')]: { state: { len: 4 } }, [k('empty')]: { state: null } },
    keybinds: { [k('snake')]: { binds: { left: ['ArrowLeft'] } } },
  })
  const maps = await core.getLegacyMaps()
  assert.deepEqual(maps.games_scores_v1, { snake: { best: 9, plays: 3, updatedAt: 5 } })
  assert.deepEqual(maps.games_saves_v1, { empty: null, snake: { len: 4 } })
  assert.deepEqual(maps.games_keybinds_v1, { snake: { left: ['ArrowLeft'] } })
  assert.deepEqual(normalizeScoreRecord({ best: 1, plays: 2, updatedAt: 3, legacyExtra: true }), { best: 1, plays: 2, updatedAt: 3 })
})

test('games: corrupted stored keybinds/saves are skipped on read without throwing', async () => {
  const { core } = makeCore({
    saves: { [k('weird')]: 'not-an-object' },
    keybinds: { [k('weird')]: { binds: { a: 'not-array' } } },
  })
  assert.deepEqual(await core.listSaves(), [])
  assert.deepEqual(await core.listKeybinds(), [])
  assert.equal(await core.getKeybinds('weird'), null)
  assert.equal(await core.getSave('weird'), null)
})

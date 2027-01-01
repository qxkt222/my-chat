// @mychat/kernel-characters — unit + integration tests over the real cordis Context + dsh-storage-domain
// with card files in throw-away temp directories (MYCHAT_DATA_ROOT). Pure tests import lib/pure.js.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { dshModulesAvailable, waitForKernel, makeHarness, loadDsh, mountStorage } from './_harness.mjs'

const pure = await import(pathToFileURL(path.resolve(import.meta.dirname, '..', 'lib', 'pure.js')).href)
if (!dshModulesAvailable()) await waitForKernel(120_000)
const SKIP = dshModulesAvailable() ? false : 'assembled kernel missing (run `node scripts/assemble-kernel.mjs`)'
if (!SKIP) await waitForKernel(120_000)

/**
 * Boot a context with MYCHAT_DATA_ROOT pointed at a fresh temp "v6" root. Returns the service plus helpers.
 * Always restores MYCHAT_DATA_ROOT / DSH_HOME in close().
 */
async function boot(harness, { dataRoot, env = {} } = {}) {
  const dsh = await loadDsh(harness)
  const root = dataRoot ?? path.join(harness.dir, `v6-${Math.random().toString(36).slice(2, 8)}`)
  const dataDir = path.join(root, 'dsh-home', 'data')
  mkdirSync(dataDir, { recursive: true })
  const prev = { MYCHAT_DATA_ROOT: process.env.MYCHAT_DATA_ROOT, DSH_HOME: process.env.DSH_HOME }
  const setVar = (name, value) => {
    if (value === null || value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  setVar('MYCHAT_DATA_ROOT', 'MYCHAT_DATA_ROOT' in env ? env.MYCHAT_DATA_ROOT : root)
  setVar('DSH_HOME', 'DSH_HOME' in env ? env.DSH_HOME : null)
  const st = await mountStorage(dsh, dataDir)
  const mod = await harness.load('@mychat/kernel-characters/lib/index.js')
  await st.ctx.plugin(mod.default)
  return {
    dsh,
    svc: st.ctx.get('characters'),
    root,
    cardsDir: path.join(root, 'files', 'characters'),
    dataDir,
    mod,
    async close() {
      await st.close()
      for (const key of ['MYCHAT_DATA_ROOT', 'DSH_HOME']) {
        if (prev[key] === undefined) delete process.env[key]
        else process.env[key] = prev[key]
      }
    },
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure tests
// ─────────────────────────────────────────────────────────────────────────────

test('pure: character id grammar blocks path traversal; file names are `<id>.json`; k() escapes risky keys', () => {
  assert.equal(pure.isValidCharacterId('c1'), true)
  assert.equal(pure.isValidCharacterId('char_01-A'), true)
  for (const bad of ['', '../x', 'a/b', 'a\\b', 'a.b', 'a b', '..', null, undefined, 7, 'x'.repeat(129)]) {
    assert.equal(pure.isValidCharacterId(bad), false, `must reject ${JSON.stringify(bad)}`)
    assert.throws(() => pure.characterFileName(bad), TypeError)
  }
  assert.equal(pure.characterFileName('c1'), 'c1.json')
  assert.equal(pure.k('c1'), 'c1')
  assert.match(pure.k('a:b/c'), /^[A-Za-z0-9_-]+$/)
})

test('pure: normalizeCharacterCard requires/falls back id, defaults favorite, passes V1/V2/V3 fields through', () => {
  const input = { name: '阿狸', description: '狐狸', first_mes: '你好', character_book: { entries: [{ keys: ['x'], content: 'y' }] }, extensions: { emotions: { happy: { name: 'sd_happy' } } }, specVersion: '3', avatarPath: 'D:/x/avatars/c1.png' }
  const card = pure.normalizeCharacterCard({ ...input, id: 'c1' })
  assert.equal(card.id, 'c1')
  assert.equal(card.name, '阿狸')
  assert.equal(card.favorite, false)
  assert.deepEqual(card.character_book, input.character_book)
  assert.deepEqual(card.extensions, input.extensions)
  assert.equal(card.avatarPath, 'D:/x/avatars/c1.png')
  // fallback id (file stem) when the record has none
  assert.equal(pure.normalizeCharacterCard({ name: 'x' }, 'stem1').id, 'stem1')
  assert.equal(pure.normalizeCharacterCard({ id: 'c2', favorite: true }).favorite, true)
  assert.throws(() => pure.normalizeCharacterCard({ id: '../evil' }), TypeError)
  assert.throws(() => pure.normalizeCharacterCard({ name: 'no id' }), TypeError)
})

test('pure: index overlay and sorting — indexed order first, unindexed last, then name, then id', () => {
  const index = new Map([
    ['b', { id: 'b', order: 1, favorite: true }],
    ['a', { id: 'a', order: 0, favorite: false }],
  ])
  const cards = [
    { id: 'z', name: 'Zeta' },
    { id: 'b', name: 'Beta' },
    { id: 'a', name: 'Alpha' },
    { id: 'c', name: 'Charlie' },
    { id: 'c2', name: 'Charlie' },
  ]
  assert.deepEqual(pure.sortCharacters(cards, index).map(c => c.id), ['a', 'b', 'c', 'c2', 'z'])
  assert.deepEqual(pure.overlayIndex({ id: 'b', name: 'Beta' }, index.get('b')), { id: 'b', name: 'Beta', order: 1, favorite: true })
  assert.deepEqual(pure.overlayIndex({ id: 'z', name: 'Zeta', favorite: true }, undefined), { id: 'z', name: 'Zeta', order: null, favorite: true })
  assert.equal(pure.nextIndexOrder([]), 0)
  assert.equal(pure.nextIndexOrder([{ id: 'a', order: 0 }, { id: 'b', order: 4 }]), 5)
  assert.equal(pure.nextIndexOrder([{ id: 'a', order: 0 }, { id: 'b', order: 4 }], 'b'), 1)
  // mergeIndexEntry: new entry appends; existing order/favorite survive unless patched
  const fresh = pure.mergeIndexEntry(undefined, 'n1', {}, [{ id: 'a', order: 2 }], '2027-01-01T00:00:00.000Z')
  assert.deepEqual(fresh, { id: 'n1', order: 3, favorite: false, updatedAt: '2027-01-01T00:00:00.000Z' })
  const kept = pure.mergeIndexEntry({ id: 'a', order: 2, favorite: true }, 'a', {}, [], 'now')
  assert.deepEqual(kept, { id: 'a', order: 2, favorite: true, updatedAt: 'now' })
  const flipped = pure.mergeIndexEntry({ id: 'a', order: 2, favorite: true }, 'a', { favorite: false }, [], 'now')
  assert.equal(flipped.favorite, false)
  assert.equal(flipped.order, 2)
})

// ─────────────────────────────────────────────────────────────────────────────
// Integration tests
// ─────────────────────────────────────────────────────────────────────────────

test('characters integration: empty library — ping, list, scan, get, index on a missing directory', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-characters'])
  const env = await boot(harness)
  try {
    const { svc } = env
    assert.deepEqual(svc.ping(), { pong: true, namespace: 'characters', package: '@mychat/kernel-characters', stub: false })
    assert.deepEqual(await svc.list(), [])
    assert.deepEqual(await svc.scan(), { cards: [], invalid: [], files: [] })
    assert.equal(await svc.get('nope'), null)
    assert.deepEqual(await svc.getIndex(), [])
  } finally {
    await env.close()
    harness.cleanup()
  }
})

test('characters integration: save writes <id>.json (atomic), list/get/scan read cards and report corrupt files', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-characters'])
  const env = await boot(harness)
  try {
    const { svc, cardsDir } = env
    const saved = await svc.save({ id: 'c1', name: '阿狸', description: '狐狸', first_mes: '你好', tags: ['可爱'], favorite: false })
    assert.equal(saved.id, 'c1')
    assert.equal(saved.order, 0)
    assert.equal(saved.favorite, false)
    assert.equal(existsSync(path.join(cardsDir, 'c1.json')), true)
    const onDisk = JSON.parse(readFileSync(path.join(cardsDir, 'c1.json'), 'utf8'))
    assert.equal(onDisk.name, '阿狸')
    assert.deepEqual(onDisk.tags, ['可爱'])
    assert.deepEqual((await svc.get('c1')).description, '狐狸')

    // update in place keeps index order and existing favorite
    await svc.setFavorite('c1', true)
    const again = await svc.save({ id: 'c1', name: '阿狸 V2', description: '狐狸' })
    assert.equal(again.name, '阿狸 V2')
    assert.equal(again.favorite, true, 'favorite from the index survives a card save')
    assert.equal(again.order, 0)

    // a second save with a fresh id appends after the first
    await svc.save({ id: 'c2', name: 'Bella', description: 'b' })
    assert.deepEqual((await svc.list()).map(c => c.id), ['c1', 'c2'])

    // migrated-shaped file written by the host fs / migrate CLI (extra legacy fields) is discovered
    writeFileSync(path.join(cardsDir, 'legacy-1.json'), JSON.stringify({ id: 'legacy-1', name: 'Alpha', avatarPath: path.join(cardsDir, 'avatars', 'legacy-1.png'), legacyField: 42 }))
    // a corrupt file and a non-json file are tolerated
    writeFileSync(path.join(cardsDir, 'broken.json'), '{not json')
    mkdirSync(path.join(cardsDir, 'avatars'), { recursive: true })
    writeFileSync(path.join(cardsDir, 'avatars', 'c1.png'), Buffer.from([137, 80, 78, 71]))
    const scan = await svc.scan()
    assert.deepEqual(scan.cards.map(c => c.id), ['c1', 'c2', 'legacy-1'])
    assert.equal(scan.cards[2].legacyField, 42)
    assert.equal(scan.cards[2].avatarPath, path.join(cardsDir, 'avatars', 'legacy-1.png'))
    assert.equal(scan.cards[2].order, null)
    assert.equal(scan.cards[2].favorite, false)
    assert.equal(scan.invalid.length, 1)
    assert.equal(scan.invalid[0].file, 'broken.json')
    assert.match(scan.invalid[0].error, /JSON/)
    assert.deepEqual(scan.files.map(f => f.name), ['broken.json', 'c1.json', 'c2.json', 'legacy-1.json'])
    assert.ok(scan.files.every(f => typeof f.size === 'number' && f.size > 0 && typeof f.mtimeMs === 'number'))

    // get on a corrupt file / invalid id fails with characters codes
    await assert.rejects(svc.get('broken'), err => err.code === 'characters/invalid-argument')
    await assert.rejects(svc.get('../etc'), err => err.code === 'characters/invalid-argument')

    // save rejections
    await assert.rejects(svc.save({ name: 'no id' }), err => err.code === 'characters/invalid-argument')
    await assert.rejects(svc.save({ id: 'a/b', name: 'x' }), err => err.code === 'characters/invalid-argument')
    await assert.rejects(svc.save('nope'), err => err.code === 'characters/invalid-argument')
  } finally {
    await env.close()
    harness.cleanup()
  }
})

test('characters integration: mychat_characters index — favorite, reorder, and sorted listing', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-characters'])
  const env = await boot(harness)
  try {
    const { svc, dataDir } = env
    for (const id of ['a', 'b', 'c']) await svc.save({ id, name: id.toUpperCase() })
    assert.deepEqual((await svc.list()).map(c => c.id), ['a', 'b', 'c'])
    assert.deepEqual((await svc.getIndex()).map(e => [e.id, e.order, e.favorite]), [['a', 0, false], ['b', 1, false], ['c', 2, false]])

    // favorite
    const fav = await svc.setFavorite('b', true)
    assert.equal(fav.favorite, true)
    assert.equal(fav.order, 1)
    assert.equal((await svc.get('b')).favorite, true)
    await svc.setFavorite('b', false)
    assert.equal((await svc.get('b')).favorite, false)
    await assert.rejects(svc.setFavorite('ghost', true), err => err.code === 'characters/not-found')
    await assert.rejects(svc.setFavorite('../x', true), err => err.code === 'characters/invalid-argument')

    // reorder: listed ids get 0..n-1, unlisted entries continue afterwards
    const reordered = await svc.reorder(['c', 'a'])
    assert.deepEqual(reordered.map(e => [e.id, e.order]), [['c', 0], ['a', 1], ['b', 2]])
    assert.deepEqual((await svc.list()).map(c => c.id), ['c', 'a', 'b'])
    await assert.rejects(svc.reorder(['a', '']), err => err.code === 'characters/invalid-argument')
    await assert.rejects(svc.reorder('a'), err => err.code === 'characters/invalid-argument')

    // the index lives in the mychat_characters domain on disk
    const domainFile = path.join(dataDir, 'mychat_characters.json')
    assert.equal(existsSync(domainFile), true)
    const doc = JSON.parse(readFileSync(domainFile, 'utf8'))
    assert.deepEqual(doc.unit, { name: 'mychat_characters', version: 1 })
    assert.deepEqual(Object.keys(doc.tables.index).sort(), ['a', 'b', 'c'])
    assert.equal(doc.tables.index.c.order, 0)

    // a newly saved card is appended at the end of the index
    await svc.save({ id: 'd', name: 'D' })
    assert.deepEqual((await svc.list()).map(c => c.id), ['c', 'a', 'b', 'd'])
    assert.equal((await svc.getIndex()).find(e => e.id === 'd').order, 3)
  } finally {
    await env.close()
    harness.cleanup()
  }
})

test('characters integration: remove deletes the card file and index entry; index persists across restart', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-characters'])
  const first = await boot(harness)
  const root = first.root
  try {
    await first.svc.save({ id: 'c1', name: '一' })
    await first.svc.save({ id: 'c2', name: '二' })
    await first.svc.setFavorite('c2', true)
    await first.svc.reorder(['c2', 'c1'])
    assert.deepEqual(await first.svc.remove('c1'), { deleted: true })
    assert.equal(existsSync(path.join(first.cardsDir, 'c1.json')), false)
    assert.deepEqual(await first.svc.remove('c1'), { deleted: false })
    await assert.rejects(first.svc.remove('../x'), err => err.code === 'characters/invalid-argument')
    await first.close()
  } catch (error) {
    await first.close()
    harness.cleanup()
    throw error
  }
  const second = await boot(harness, { dataRoot: root })
  try {
    assert.deepEqual((await second.svc.list()).map(c => [c.id, c.favorite, c.order]), [['c2', true, 0]])
    assert.equal(await second.svc.get('c1'), null)
    assert.equal((await second.svc.scan()).files.length, 1)
  } finally {
    await second.close()
    harness.cleanup()
  }
})

test('characters integration: card directory derives from MYCHAT_DATA_ROOT, falls back to DSH_HOME/.., and fails loudly without either', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-characters'])
  // DSH_HOME fallback: <v6>/dsh-home → <v6>/files/characters
  const root = path.join(harness.dir, 'v6-fallback')
  const env = await boot(harness, { dataRoot: root, env: { MYCHAT_DATA_ROOT: null, DSH_HOME: path.join(root, 'dsh-home') } })
  try {
    assert.equal(env.mod.charactersDir(), path.join(root, 'files', 'characters'))
    await env.svc.save({ id: 'c1', name: 'fallback' })
    assert.equal(existsSync(path.join(root, 'files', 'characters', 'c1.json')), true)
    // neither variable → files-unavailable (no silent cwd-relative write)
    delete process.env.MYCHAT_DATA_ROOT
    delete process.env.DSH_HOME
    assert.throws(() => env.mod.charactersDir(), err => err.code === 'characters/files-unavailable')
    await assert.rejects(env.svc.list(), err => err.code === 'characters/files-unavailable')
  } finally {
    await env.close()
    harness.cleanup()
  }
  // primary: MYCHAT_DATA_ROOT wins over DSH_HOME
  const harness2 = makeHarness(['kernel-characters'])
  const root2 = path.join(harness2.dir, 'v6-primary')
  const env2 = await boot(harness2, { dataRoot: root2, env: { DSH_HOME: path.join(harness2.dir, 'elsewhere', 'dsh-home') } })
  try {
    assert.equal(env2.mod.charactersDir(), path.join(root2, 'files', 'characters'))
  } finally {
    await env2.close()
    harness2.cleanup()
  }
})

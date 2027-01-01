// @mychat/kernel-prefs — unit tests for the dependency-free core (lib/pure.js): new-shell prefs,
// one-shot legacy import from mychat_prefs (R17) and the legacy compat layer.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const core = await import(pathToFileURL(path.join(here, '..', 'lib', 'pure.js')).href)
const {
  accentFromHue,
  normalizeLocale,
  defaultShellPrefs,
  normalizeShellPrefs,
  applyShellPatch,
  foldLegacyPrefs,
  legacyCompatValue,
  createPrefsCore,
  k,
  SHELL_LEGACY_KEYS,
  SHELL_RECORD_KEY,
  MAX_PINNED,
  MAX_RECENT,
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

function legacyRecords(entries) {
  const map = {}
  for (const [key, value, used] of entries) map[k(key)] = { key, value: String(value), used: Boolean(used) }
  return map
}

function makeCore({ legacy = {}, now } = {}) {
  let tick = 0
  const clock = now ?? (() => `2027-01-01T00:00:0${Math.min(9, tick++)}.000Z`)
  const tables = {
    shell: fakeTable(),
    prefs: fakeTable(legacy),
    global: { get: () => ({ schemaVersion: 1 }), async set() {} },
  }
  return { tables, core: createPrefsCore(tables, clock) }
}

test('prefs: accentFromHue maps old hue ranges onto the five accent presets and normalizes locale', () => {
  assert.equal(accentFromHue(null), 'blue')
  assert.equal(accentFromHue(262), 'blue')
  assert.equal(accentFromHue(180), 'cyan')
  assert.equal(accentFromHue(320), 'purple')
  assert.equal(accentFromHue(355), 'orange')
  assert.equal(accentFromHue(10), 'orange')
  assert.equal(accentFromHue(120), 'green')
  assert.equal(accentFromHue(460), 'green') // 460 % 360 = 100 → [30,160) → green
  assert.equal(normalizeLocale('en-US'), 'en')
  assert.equal(normalizeLocale('EN'), 'en')
  assert.equal(normalizeLocale('zh-CN'), 'zh')
  assert.equal(normalizeLocale(null), 'zh')
})

test('prefs: getShell returns the full default record for an empty domain', async () => {
  const { core: p } = makeCore()
  const shell = await p.getShell()
  assert.deepEqual(shell, defaultShellPrefs())
  assert.deepEqual(shell.appearance, { theme: 'system', accent: 'blue', accentHue: null, fontSize: 'medium', locale: 'zh' })
  assert.deepEqual(shell.layout, { space: null, navPanel: null, sidebarCollapsed: false, chatConvlistCollapsed: false, inspectorOpen: false })
  assert.deepEqual(shell.pinned, [])
  assert.deepEqual(shell.recent, [])
  assert.deepEqual(shell.keymap, {})
  assert.equal(shell.importedFromPrefsAt, null)
})

test('prefs: patchShell merges appearance/layout/pinned/recent/keymap and stamps createdAt/updatedAt', async () => {
  const { tables, core: p } = makeCore({ now: () => '2027-01-01T10:00:00.000Z' })
  const next = await p.patchShell({
    appearance: { theme: 'dark', accent: 'purple', fontSize: 'large' },
    layout: { sidebarCollapsed: true, navPanel: 'chat' },
    pinned: ['chat', 'notes', 'chat'],
    recent: ['team'],
    keymap: { 'palette.open': 'Ctrl+Shift+P' },
    codePrefs: { lastWorkspace: 'C:/w' },
  })
  assert.equal(next.appearance.theme, 'dark')
  assert.equal(next.appearance.accent, 'purple')
  assert.equal(next.appearance.fontSize, 'large')
  assert.equal(next.appearance.locale, 'zh') // untouched
  assert.equal(next.layout.sidebarCollapsed, true)
  assert.equal(next.layout.navPanel, 'chat')
  assert.deepEqual(next.pinned, ['chat', 'notes']) // deduped, order kept
  assert.deepEqual(next.recent, ['team'])
  assert.deepEqual(next.keymap, { 'palette.open': 'Ctrl+Shift+P' })
  assert.deepEqual(next.codePrefs, { lastWorkspace: 'C:/w' })
  assert.equal(next.createdAt, '2027-01-01T10:00:00.000Z')
  assert.equal(next.updatedAt, '2027-01-01T10:00:00.000Z')
  assert.deepEqual(tables.shell.map.get(SHELL_RECORD_KEY), next)
  // second patch keeps createdAt and only changes what was sent
  const second = await p.patchShell({ layout: { inspectorOpen: true } })
  assert.equal(second.createdAt, next.createdAt)
  assert.equal(second.layout.sidebarCollapsed, true)
  assert.equal(second.layout.inspectorOpen, true)
})

test('prefs: patchShell rejects unknown fields and invalid values with stable codes', async () => {
  const { core: p } = makeCore()
  await assert.rejects(() => p.patchShell({ nope: 1 }), (e) => e.code === 'prefs/unknown-field')
  await assert.rejects(() => p.patchShell({ appearance: { theme: 'neon' } }), (e) => e.code === 'prefs/invalid-appearance')
  await assert.rejects(() => p.patchShell({ appearance: { accent: 'pink' } }), (e) => e.code === 'prefs/invalid-appearance')
  await assert.rejects(() => p.patchShell({ appearance: { fontSize: 'huge' } }), (e) => e.code === 'prefs/invalid-appearance')
  await assert.rejects(() => p.patchShell({ appearance: { locale: 'fr' } }), (e) => e.code === 'prefs/invalid-appearance')
  await assert.rejects(() => p.patchShell({ appearance: { glow: 1 } }), (e) => e.code === 'prefs/unknown-field')
  await assert.rejects(() => p.patchShell({ layout: { space: 'play' } }), (e) => e.code === 'prefs/invalid-layout')
  await assert.rejects(() => p.patchShell({ layout: { sidebarCollapsed: 'yes' } }), (e) => e.code === 'prefs/invalid-layout')
  await assert.rejects(() => p.patchShell({ pinned: Array.from({ length: MAX_PINNED + 1 }, (_, i) => `p${i}`) }), (e) => e.code === 'prefs/invalid-pinned')
  await assert.rejects(() => p.patchShell({ recent: Array.from({ length: MAX_RECENT + 1 }, (_, i) => `r${i}`) }), (e) => e.code === 'prefs/invalid-recent')
  await assert.rejects(() => p.patchShell({ keymap: { a: 1 } }), (e) => e.code === 'prefs/invalid-keymap')
  await assert.rejects(() => p.patchShell('not-an-object'), (e) => e.code === 'prefs/invalid-patch')
})

test('prefs: accentHue wraps into 0..360 and spaceLayout accepts null or an object', async () => {
  const { core: p } = makeCore()
  const a = await p.patchShell({ appearance: { accentHue: -30 } })
  assert.equal(a.appearance.accentHue, 330)
  const b = await p.patchShell({ spaceLayout: { top: ['work'], scopes: {} } })
  assert.deepEqual(b.spaceLayout, { top: ['work'], scopes: {} })
  const c = await p.patchShell({ spaceLayout: null })
  assert.equal(c.spaceLayout, null)
  await assert.rejects(() => p.patchShell({ spaceLayout: 'nope' }), (e) => e.code === 'prefs/invalid-space-layout')
})

test('prefs: importLegacy folds all eight shell keys from mychat_prefs and stamps once', async () => {
  const legacy = legacyRecords([
    ['category_shell_v1', JSON.stringify({ top: ['chat', 'team'], overrides: { entertain: ['games'] } }), true],
    ['theme', 'dark', true],
    ['accentHue', '320', true],
    ['fontSize', 'large', true],
    ['locale', 'en', true],
    ['nav_panel', 'roleplay', true],
    ['sidebar_collapsed', '1', true],
    ['chat_convlist_collapsed', 'true', true],
    ['search_history_v1', '["a"]', false],
    ['voice.modelTier', 'high', false],
  ])
  const { tables, core: p } = makeCore({ legacy, now: () => '2027-01-01T12:00:00.000Z' })
  const result = await p.importLegacy()
  assert.equal(result.imported, true)
  assert.equal(result.alreadyImported, false)
  assert.equal(result.importedAt, '2027-01-01T12:00:00.000Z')
  assert.deepEqual([...result.keys].sort(), [...SHELL_LEGACY_KEYS].sort())
  const shell = result.shell
  assert.deepEqual(shell.spaceLayout, { top: ['chat', 'team'], overrides: { entertain: ['games'] } })
  assert.equal(shell.appearance.theme, 'dark')
  assert.equal(shell.appearance.accentHue, 320)
  assert.equal(shell.appearance.accent, 'purple')
  assert.equal(shell.appearance.fontSize, 'large')
  assert.equal(shell.appearance.locale, 'en')
  assert.equal(shell.layout.navPanel, 'roleplay')
  assert.equal(shell.layout.sidebarCollapsed, true)
  assert.equal(shell.layout.chatConvlistCollapsed, true)
  assert.equal(shell.importedFromPrefsAt, '2027-01-01T12:00:00.000Z')
  assert.deepEqual(shell.importedFromPrefs, { source: 'mychat_prefs', at: '2027-01-01T12:00:00.000Z', keys: result.keys })
  assert.deepEqual(tables.shell.map.get(SHELL_RECORD_KEY), shell)
  // the legacy snapshot itself is untouched
  assert.equal(tables.prefs.map.size, 10)
})

test('prefs: importLegacy is one-shot — a second call never overwrites later shell edits', async () => {
  const legacy = legacyRecords([['theme', 'dark', true], ['locale', 'en', true]])
  const { core: p } = makeCore({ legacy })
  const first = await p.importLegacy()
  assert.equal(first.imported, true)
  await p.patchShell({ appearance: { theme: 'light' } })
  const second = await p.importLegacy()
  assert.equal(second.imported, false)
  assert.equal(second.alreadyImported, true)
  assert.equal(second.importedAt, first.importedAt)
  assert.deepEqual(second.keys, first.keys)
  assert.equal(second.shell.appearance.theme, 'light')
  assert.equal((await p.getShell()).appearance.theme, 'light')
})

test('prefs: concurrent importLegacy calls import exactly once', async () => {
  const legacy = legacyRecords([['theme', 'dark', true]])
  const { core: p } = makeCore({ legacy, now: () => '2027-01-01T00:00:00.000Z' })
  const results = await Promise.all([p.importLegacy(), p.importLegacy(), p.importLegacy()])
  assert.equal(results.filter((r) => r.imported === true).length, 1)
  assert.equal(results.filter((r) => r.alreadyImported === true).length, 2)
})

test('prefs: fresh install (no mychat_prefs rows) still stamps importedFromPrefsAt with no keys', async () => {
  const { core: p } = makeCore({ now: () => '2027-01-01T00:00:00.000Z' })
  const result = await p.importLegacy()
  assert.equal(result.imported, true)
  assert.deepEqual(result.keys, [])
  assert.equal(result.shell.importedFromPrefsAt, '2027-01-01T00:00:00.000Z')
  assert.deepEqual(result.shell, { ...defaultShellPrefs(), importedFromPrefsAt: '2027-01-01T00:00:00.000Z', importedFromPrefs: { source: 'mychat_prefs', at: '2027-01-01T00:00:00.000Z', keys: [] }, createdAt: '2027-01-01T00:00:00.000Z', updatedAt: '2027-01-01T00:00:00.000Z' })
})

test('prefs: corrupt legacy JSON and unknown enum values are tolerated without losing the key record', () => {
  const current = defaultShellPrefs()
  const { shell, keys } = foldLegacyPrefs(
    current,
    [
      { key: 'category_shell_v1', value: '{not json', used: true },
      { key: 'theme', value: 'solarized', used: true },
      { key: 'fontSize', value: 'gigantic', used: true },
      { key: 'sidebar_collapsed', value: '0', used: true },
    ],
    '2027-01-01T00:00:00.000Z'
  )
  assert.equal(shell.spaceLayout, null)
  assert.equal(shell.appearance.theme, 'system')
  assert.equal(shell.appearance.fontSize, 'medium')
  assert.equal(shell.layout.sidebarCollapsed, false)
  assert.deepEqual(keys.sort(), ['category_shell_v1', 'fontSize', 'sidebar_collapsed', 'theme'])
})

test('prefs: legacy compat layer exposes old localStorage-string values derived from mychat_shell', async () => {
  const legacy = legacyRecords([
    ['theme', 'dark', true],
    ['accentHue', '20', true],
    ['fontSize', 'small', true],
    ['locale', 'en', true],
    ['nav_panel', 'draw', true],
    ['sidebar_collapsed', '1', true],
    ['search_history_v1', '["q"]', false],
    ['work_sub_mode', 'plan', false],
  ])
  const { core: p } = makeCore({ legacy })
  // before import: falls through to the snapshot values
  assert.equal(await p.getLegacyPref('theme'), 'dark')
  assert.equal(await p.getLegacyPref('category_shell_v1'), null)
  assert.equal(await p.getLegacyPref('search_history_v1'), '["q"]')
  assert.equal(await p.getLegacyPref('work_sub_mode'), 'plan')
  assert.equal(await p.getLegacyPref('does_not_exist'), null)
  await p.importLegacy()
  const shellMap = await p.getLegacyShell()
  assert.deepEqual(Object.keys(shellMap).sort(), [...SHELL_LEGACY_KEYS].sort())
  assert.equal(shellMap.theme, 'dark')
  assert.equal(shellMap.accentHue, '20')
  assert.equal(shellMap.fontSize, 'small')
  assert.equal(shellMap.locale, 'en')
  assert.equal(shellMap.nav_panel, 'draw')
  assert.equal(shellMap.sidebar_collapsed, '1')
  assert.equal(shellMap.chat_convlist_collapsed, '0')
  assert.equal(shellMap.category_shell_v1, null)
  // shell edits are reflected immediately by the compat layer
  await p.patchShell({ appearance: { theme: 'light' }, layout: { sidebarCollapsed: false } })
  assert.equal(await p.getLegacyPref('theme'), 'light')
  assert.equal(await p.getLegacyPref('sidebar_collapsed'), '0')
  await assert.rejects(() => p.getLegacyPref(''), (e) => e.code === 'prefs/invalid-key')
})

test('prefs: listLegacyPrefs returns the migrated snapshot sorted with used flags intact', async () => {
  const legacy = legacyRecords([
    ['theme', 'dark', true],
    ['tavern_auto_swipe', '1', false],
    ['search_history_v1', '[]', false],
  ])
  const { core: p } = makeCore({ legacy })
  assert.deepEqual(await p.listLegacyPrefs(), [
    { key: 'search_history_v1', value: '[]', used: false },
    { key: 'tavern_auto_swipe', value: '1', used: false },
    { key: 'theme', value: 'dark', used: true },
  ])
})

test('prefs: normalizeShellPrefs coerces partial stored records and strips unknown persisted fields', () => {
  const shell = normalizeShellPrefs({ theme: 'dark', appearance: { theme: 'dark', accent: 'green', accentHue: 'x', fontSize: 'huge' }, pinned: ['a', 1, 'b'], extra: true })
  assert.equal(shell.appearance.theme, 'dark')
  assert.equal(shell.appearance.accent, 'green')
  assert.equal(shell.appearance.accentHue, null)
  assert.equal(shell.appearance.fontSize, 'medium')
  assert.deepEqual(shell.pinned, ['a', 'b'])
  assert.equal('extra' in shell, false)
  assert.equal(legacyCompatValue(shell, [], 'sidebar_collapsed'), '0')
})

// @mychat/kernel-presets unit tests: settings key/value rules (the four preset keys must stay
// JSON), secret/moved read-only guards on the shared mychat_settings domain, v6/files/presets/*.json
// file layer (traversal/JSON/size guards), token-usage aggregation helpers and the usage() RPC
// over fake session services.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(PKG, '..', '..', '..')
const KERNEL_NM = path.join(REPO, 'src-tauri', 'resources', 'kernel', 'app', 'node_modules')
const LIB = path.join(PKG, 'lib', 'index.js')
const CORDIS = path.join(KERNEL_NM, '@deepseek-ai', 'cordis', 'lib', 'index.js')
const skip = existsSync(LIB) && existsSync(CORDIS) ? false : 'plugin lib or assembled kernel missing (run sidecar/build.mjs + scripts/assemble-kernel.mjs)'

const imp = p => import(pathToFileURL(p).href)

let mod = null
let Context = null
let Storage = null
let storageJson = null
let storageDomain = null
if (!skip) {
  mod = await imp(LIB)
  Context = (await imp(CORDIS)).Context
  Storage = (await imp(path.join(KERNEL_NM, '@deepseek-ai', 'dsh-storage', 'lib', 'index.js'))).default
  storageJson = await imp(path.join(KERNEL_NM, '@deepseek-ai', 'dsh-storage-json', 'lib', 'index.js'))
  storageDomain = await imp(path.join(KERNEL_NM, '@deepseek-ai', 'dsh-storage-domain', 'lib', 'index.js'))
}

/**
 * Boot the plugin over a throw-away v6 root (MYCHAT_DATA_ROOT = <dir>/v6; DSH_HOME = <dir>/v6/dsh-home).
 * `beforeMount(ctx)` runs after the storage stack is up and before the plugin mounts (e.g. to hold
 * the shared settings domain or provide fake session services).
 */
async function boot({ seed, beforeMount, useEnv = true } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w5c-presets-'))
  const v6 = path.join(dir, 'v6')
  const dshHome = path.join(v6, 'dsh-home')
  mkdirSync(dshHome, { recursive: true })
  const previousData = process.env.MYCHAT_DATA_ROOT
  const previousHome = process.env.DSH_HOME
  if (useEnv) {
    process.env.MYCHAT_DATA_ROOT = v6
    process.env.DSH_HOME = dshHome
  } else {
    delete process.env.MYCHAT_DATA_ROOT
    delete process.env.DSH_HOME
  }
  if (typeof seed === 'function') seed({ dir, v6, dshHome })
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: path.join(dshHome, 'data') })
  await ctx.plugin(storageDomain, { backend: 'json' })
  const extra = typeof beforeMount === 'function' ? await beforeMount(ctx) : undefined
  await ctx.plugin(mod.default, {})
  const kernel = ctx.get('presets')
  return {
    dir,
    v6,
    dshHome,
    ctx,
    kernel,
    extra,
    filesDir: path.join(v6, 'files', 'presets'),
    async cleanup() {
      try {
        await ctx.fiber?.dispose?.()
      } catch {
        /* best effort */
      }
      if (previousData === undefined) delete process.env.MYCHAT_DATA_ROOT
      else process.env.MYCHAT_DATA_ROOT = previousData
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        /* best effort on Windows locks */
      }
    },
  }
}

test('settings key/value rules: the four preset keys must be JSON text, empty clears, keys validated', { skip }, () => {
  assert.deepEqual([...mod.PRESET_SETTING_KEYS], ['regex_rules', 'model_wrappers', 'presets', 'tavern_assistant'])
  assert.equal(mod.isPresetSettingKey('regex_rules'), true)
  assert.equal(mod.isPresetSettingKey('active_model'), false)
  // 02 C3 k() key escaping shared with kernel-migrate: settings table keys are escaped on disk.
  assert.equal(mod.escapeSettingKey('regex_rules'), 'regex_005Frules')
  assert.equal(mod.escapeSettingKey('model_wrappers'), 'model_005Fwrappers')
  assert.equal(mod.escapeSettingKey('active_model#chat'), 'active_005Fmodel_0023chat')
  assert.equal(mod.escapeSettingKey('tavern_assistant'), 'tavern_005Fassistant')
  assert.equal(mod.escapeSettingKey('hello-panel'), 'hello-panel')
  assert.equal(mod.unescapeSettingKey('active_005Fmodel_0023chat'), 'active_model#chat')
  for (const logical of ['regex_rules', 'active_model#chat', '中文 键%', 'x_0041', 'a_b']) assert.equal(mod.unescapeSettingKey(mod.escapeSettingKey(logical)), logical)
  assert.equal(mod.validateSettingKey('active_model#chat'), 'active_model#chat')
  assert.throws(() => mod.validateSettingKey(''), err => err.code === 'presets/invalid-key')
  assert.throws(() => mod.validateSettingKey(' padded'), err => err.code === 'presets/invalid-key')
  assert.throws(() => mod.validateSettingKey('x'.repeat(257)), err => err.code === 'presets/invalid-key')
  assert.throws(() => mod.validateSettingKey('bad\u0001key'), err => err.code === 'presets/invalid-key')
  // Preset keys: valid JSON array/object accepted; empty string allowed (clears); invalid JSON rejected.
  assert.equal(mod.validateSettingValue('regex_rules', '[{"id":"r1","pattern":"a","enabled":true}]'), '[{"id":"r1","pattern":"a","enabled":true}]')
  assert.equal(mod.validateSettingValue('presets', ''), '')
  assert.throws(() => mod.validateSettingValue('regex_rules', 'not json'), err => err.code === 'presets/invalid-json')
  assert.throws(() => mod.validateSettingValue('tavern_assistant', '{oops'), err => err.code === 'presets/invalid-json')
  assert.throws(() => mod.validateSettingValue('regex_rules', 42), err => err.code === 'presets/invalid-argument')
  // Non-preset keys are opaque plain text.
  assert.equal(mod.validateSettingValue('active_model', 'not json at all'), 'not json at all')
})

test('setting views: plain / secret / moved / missing never leak a secret value', { skip }, () => {
  assert.deepEqual(mod.viewOfSetting('k', { kind: 'plain', value: 'v' }), { key: 'k', kind: 'plain', value: 'v', present: true, locked: false, to: null })
  assert.deepEqual(mod.viewOfSetting('k', { kind: 'secret', ref: 'MYCHAT_SETTING_DEEPL_KEY', present: true, locked: true }), {
    key: 'k',
    kind: 'secret',
    value: null,
    present: true,
    locked: true,
    to: null,
  })
  assert.deepEqual(mod.viewOfSetting('personas', { kind: 'moved', to: 'mychat_tavern.personas' }), { key: 'personas', kind: 'moved', value: null, present: false, locked: false, to: 'mychat_tavern.personas' })
  assert.deepEqual(mod.viewOfSetting('none', undefined), { key: 'none', kind: 'missing', value: null, present: false, locked: false, to: null })
  assert.deepEqual(
    mod.sortSettingsEntries([{ key: 'b', kind: 'plain' }, { key: 'a', kind: 'plain' }, { key: 'a#chat', kind: 'plain' }]).map(e => e.key),
    ['a', 'a#chat', 'b'],
  )
})

test('preset file names and summaries: traversal and non-json names rejected; lenient summaries', { skip }, () => {
  assert.equal(mod.validatePresetFileName('p1.json'), 'p1.json')
  assert.equal(mod.validatePresetFileName('roster-index.json'), 'roster-index.json')
  for (const bad of ['../evil.json', 'a/b.json', 'a\\b.json', '..json', 'x.txt', '.hidden.json', '-lead.json', '', 42, 'p1.json.bak']) {
    assert.throws(() => mod.validatePresetFileName(bad), err => err.code === 'presets/invalid-file-name', `expected rejection for ${JSON.stringify(bad)}`)
  }
  assert.equal(mod.presetFileKind('roster-index.json'), 'roster-index')
  assert.equal(mod.presetFileKind('p1.json'), 'preset')
  assert.deepEqual(mod.summarizePresetJson({ id: 'p1', name: 'Main', description: 'd', enabled: true, group: 'g', order: 3, template: 'x' }), {
    id: 'p1',
    name: 'Main',
    description: 'd',
    enabled: true,
    group: 'g',
    order: 3,
  })
  // Lenient: legacy files without enabled/group/order and non-object JSON yield empty fields.
  assert.deepEqual(mod.summarizePresetJson({ id: 'p2', name: 'N' }), { id: 'p2', name: 'N', description: null, enabled: false, group: null, order: null })
  assert.deepEqual(mod.summarizePresetJson([1, 2]), { id: null, name: null, description: null, enabled: false, group: null, order: null })
  assert.equal(mod.summarizePresetJson({ order: Number.NaN }).order, null)
})

test('token usage helpers: totals normalised, summed, cache hit rate and pressure extracted', { skip }, () => {
  assert.deepEqual(mod.normalizeUsageTotals({ uncachedInputTokens: 100, outputTokens: 50, cacheReadTokens: 300, cacheWriteTokens: 0 }), {
    uncachedInputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 300,
    cacheWriteTokens: 0,
  })
  assert.deepEqual(mod.normalizeUsageTotals({ uncachedInputTokens: -5, outputTokens: Number.NaN, cacheReadTokens: '9', cacheWriteTokens: 1.9 }), {
    uncachedInputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 1,
  })
  assert.deepEqual(mod.normalizeUsageTotals(undefined), mod.zeroTotals())
  const totals = mod.zeroTotals()
  mod.addTotals(totals, { uncachedInputTokens: 100, outputTokens: 50, cacheReadTokens: 300, cacheWriteTokens: 0 })
  mod.addTotals(totals, { uncachedInputTokens: 0, outputTokens: 10, cacheReadTokens: 100, cacheWriteTokens: 100 })
  assert.equal(mod.totalTokensOf(totals), 660)
  // prompt side = 100 + 400 + 100 = 600; cacheRead 400 → 0.6667
  assert.equal(mod.cacheHitRate(totals), 0.6667)
  assert.equal(mod.cacheHitRate({ uncachedInputTokens: 0, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }), null)
  assert.deepEqual(mod.pressureOf({ pressureTokens: 1234.9, contextWindow: 131072, surfaceTokens: 9 }), { pressureTokens: 1234, contextWindow: 131072 })
  assert.deepEqual(mod.pressureOf(undefined), { pressureTokens: null, contextWindow: null })
})

test('shared mychat_settings domain: reads migrated plain/secret/moved records; writes plain preset keys', { skip }, async () => {
  const migrated = {
    unit: { name: 'mychat_settings', version: 1 },
    global: { schemaVersion: 1 },
    tables: {
      settings: {
        // Kernel-migrate stores every settings record under the k()-escaped key (02 C3):
        // regex_rules → regex_005Frules, active_model#chat → active_005Fmodel_0023chat, deepl_key → deepl_005Fkey.
        regex_005Frules: { kind: 'plain', value: '[{"id":"builtin-1","pattern":"x","enabled":true}]' },
        model_005Fwrappers: { kind: 'plain', value: '[]' },
        active_005Fmodel_0023chat: { kind: 'plain', value: 'mc-deepseek-abc123' },
        deepl_005Fkey: { kind: 'secret', ref: 'MYCHAT_SETTING_DEEPL_KEY', present: true },
        personas: { kind: 'moved', to: 'mychat_tavern.personas' },
      },
    },
  }
  const k = await boot({
    seed: ({ dshHome }) => {
      mkdirSync(path.join(dshHome, 'data'), { recursive: true })
      writeFileSync(path.join(dshHome, 'data', 'mychat_settings.json'), JSON.stringify(migrated, null, 2))
    },
  })
  try {
    assert.deepEqual(k.kernel.ping(), { pong: true, namespace: 'presets', package: '@mychat/kernel-presets', stub: false })
    // listSettings: keys + kinds, no values.
    const listed = await k.kernel.listSettings()
    assert.deepEqual(listed.settings.map(s => [s.key, s.kind]), [
      ['active_model#chat', 'plain'],
      ['deepl_key', 'secret'],
      ['model_wrappers', 'plain'],
      ['personas', 'moved'],
      ['regex_rules', 'plain'],
    ])
    assert.equal('value' in listed.settings[0], false)
    // Migrated values read back verbatim; missing key and secret/moved never return a value.
    const regex = await k.kernel.getSetting('regex_rules')
    assert.deepEqual(regex, { key: 'regex_rules', kind: 'plain', value: '[{"id":"builtin-1","pattern":"x","enabled":true}]', present: true, locked: false, to: null })
    assert.equal((await k.kernel.getSetting('tavern_assistant')).kind, 'missing')
    assert.deepEqual(await k.kernel.getSetting('deepl_key'), { key: 'deepl_key', kind: 'secret', value: null, present: true, locked: false, to: null })
    assert.deepEqual(await k.kernel.getSetting('personas'), { key: 'personas', kind: 'moved', value: null, present: false, locked: false, to: 'mychat_tavern.personas' })
    // Writing the four preset keys as plain JSON text round-trips; updatedAt-free record shape {kind:'plain', value}.
    const rules = JSON.stringify([{ id: 'custom-1', pattern: 'foo', replacement: 'bar', enabled: true }])
    const put = await k.kernel.putSetting('regex_rules', rules)
    assert.deepEqual(put, { key: 'regex_rules', kind: 'plain', value: rules, present: true, locked: false, to: null })
    assert.equal((await k.kernel.getSetting('regex_rules')).value, rules)
    await k.kernel.putSetting('tavern_assistant', '{"enabled":true,"instruction":"保持角色一致。"}')
    assert.equal((await k.kernel.getSetting('tavern_assistant')).value, '{"enabled":true,"instruction":"保持角色一致。"}')
    // Invalid JSON for a preset key and read-only guards for secret/moved keys.
    await assert.rejects(() => k.kernel.putSetting('regex_rules', '{bad'), err => err.code === 'presets/invalid-json')
    await assert.rejects(() => k.kernel.putSetting('deepl_key', 'plain-text'), err => err.code === 'presets/setting-readonly')
    await assert.rejects(() => k.kernel.putSetting('personas', '[]'), err => err.code === 'presets/setting-readonly')
    await assert.rejects(() => k.kernel.getSetting(''), err => err.code === 'presets/invalid-key')
    // Writes land under k()-escaped keys too (same shape kernel-migrate produced), and foreign records are untouched.
    const onDisk = JSON.parse(readFileSync(path.join(k.dshHome, 'data', 'mychat_settings.json'), 'utf8'))
    assert.equal(onDisk.tables.settings.regex_005Frules.value, rules)
    assert.equal(onDisk.tables.settings.tavern_005Fassistant.value, '{"enabled":true,"instruction":"保持角色一致。"}')
    assert.equal(onDisk.tables.settings['regex_rules'], undefined, 'never writes an unescaped duplicate key')
    assert.equal(onDisk.tables.settings.active_005Fmodel_0023chat.value, 'mc-deepseek-abc123')
    assert.deepEqual(onDisk.tables.settings.deepl_005Fkey, { kind: 'secret', ref: 'MYCHAT_SETTING_DEEPL_KEY', present: true })
    assert.deepEqual(onDisk.tables.settings.personas, { kind: 'moved', to: 'mychat_tavern.personas' })
    // listSettings decodes the escaped storage keys back to the logical setting names.
    assert.deepEqual((await k.kernel.listSettings()).settings.map(s => s.key).includes('regex_rules'), true)
  } finally {
    await k.cleanup()
  }
})

test('shared domain borrowing: preset ops work while another plugin holds mychat_settings open, and do not close it', { skip }, async () => {
  const k = await boot({
    beforeMount: async ctx => {
      // Simulate another kernel plugin holding the shared domain open for its whole lifetime.
      const domain = await ctx.storageDomain.open(mod.settingsDomainSpec)
      await domain.table('settings').put('search_005Fprovider', { kind: 'plain', value: 'duckduckgo' })
      return domain
    },
  })
  try {
    assert.equal(k.ctx.storageDomain.get('mychat_settings') === k.extra, true, 'holder still owns the open domain')
    const put = await k.kernel.putSetting('model_wrappers', '[{"id":"w1"}]')
    assert.equal(put.kind, 'plain')
    assert.equal((await k.kernel.getSetting('model_wrappers')).value, '[{"id":"w1"}]')
    // Reads the holder's record too, and the holder sees the write immediately.
    assert.equal((await k.kernel.getSetting('search_provider')).value, 'duckduckgo')
    assert.equal(k.extra.table('settings').get('model_005Fwrappers').value, '[{"id":"w1"}]')
    // The presets plugin borrowed the domain: it is still open after its operations.
    assert.equal(k.ctx.storageDomain.get('mychat_settings') === k.extra, true, 'borrowed domain must not be closed by presets')
    await k.extra.close()
    // Once the holder is gone, presets opens + closes per operation (nothing left open at rest).
    const after = await k.kernel.putSetting('model_wrappers', '[]')
    assert.equal(after.value, '[]')
    assert.equal(k.ctx.storageDomain.get('mychat_settings'), undefined, 'owned domain is closed after the operation')
  } finally {
    await k.cleanup()
  }
})

test('preset files: write/read/list/delete JSON files under v6/files/presets with validation', { skip }, async () => {
  const k = await boot()
  try {
    assert.equal((await k.kernel.listPresetFiles()).total, 0)
    const preset = JSON.stringify({ id: 'p1', name: '主预设', description: 'd', template: '{{char}}', is_preset: true, enabled: true, group: 'g', order: 1 })
    const written = await k.kernel.writePresetFile('p1.json', preset)
    assert.deepEqual(written, { name: 'p1.json', bytes: Buffer.byteLength(preset, 'utf8'), created: true })
    assert.equal(existsSync(path.join(k.filesDir, 'p1.json')), true)
    const roster = JSON.stringify({ groupOrder: ['g'], entryOrder: { g: ['p1'] }, updated_at: '2026-01-01T00:00:00.000Z' })
    await k.kernel.writePresetFile('roster-index.json', roster)
    // Stray non-json and dot files are ignored by the listing.
    writeFileSync(path.join(k.filesDir, 'notes.txt'), 'x')
    writeFileSync(path.join(k.filesDir, '.hidden.json'), '{}')
    const listed = await k.kernel.listPresetFiles()
    assert.deepEqual(listed.files.map(f => f.name), ['p1.json', 'roster-index.json'])
    assert.equal(listed.files[0].kind, 'preset')
    assert.equal(listed.files[0].summary.name, '主预设')
    assert.equal(listed.files[0].summary.enabled, true)
    assert.equal(listed.files[0].summary.group, 'g')
    assert.equal(listed.files[0].parseError, false)
    assert.equal(listed.files[1].kind, 'roster-index')
    assert.equal(listed.files[1].summary.id, null)
    const read = await k.kernel.readPresetFile('p1.json')
    assert.equal(read.content, preset)
    assert.equal(read.bytes, Buffer.byteLength(preset, 'utf8'))
    // Overwrite keeps created=false; delete removes.
    const overwritten = await k.kernel.writePresetFile('p1.json', JSON.stringify({ id: 'p1', name: '改', template: 't' }))
    assert.equal(overwritten.created, false)
    assert.equal((await k.kernel.readPresetFile('p1.json')).content.includes('改'), true)
    assert.deepEqual(await k.kernel.deletePresetFile('p1.json'), { name: 'p1.json', deleted: true })
    assert.deepEqual(await k.kernel.deletePresetFile('p1.json'), { name: 'p1.json', deleted: false })
    assert.equal(existsSync(path.join(k.filesDir, 'p1.json')), false)
    // Guards: traversal, invalid JSON, missing file, oversized content.
    await assert.rejects(() => k.kernel.readPresetFile('../mychat_skills.json'), err => err.code === 'presets/invalid-file-name')
    await assert.rejects(() => k.kernel.writePresetFile('sub/p2.json', '{}'), err => err.code === 'presets/invalid-file-name')
    await assert.rejects(() => k.kernel.writePresetFile('p2.txt', '{}'), err => err.code === 'presets/invalid-file-name')
    await assert.rejects(() => k.kernel.writePresetFile('p2.json', '{not json'), err => err.code === 'presets/invalid-json')
    await assert.rejects(() => k.kernel.readPresetFile('missing.json'), err => err.code === 'presets/file-not-found')
    await assert.rejects(() => k.kernel.writePresetFile('big.json', JSON.stringify({ x: 'a'.repeat(2 * 1024 * 1024) })), err => err.code === 'presets/file-too-large')
  } finally {
    await k.cleanup()
  }
})

test('usage(): aggregates tokenUsage/contextPressure projections of live sessions; tolerates missing services', { skip }, async () => {
  const liveA = { id: 'mc-work-a', header: { id: 'mc-work-a', agentPreset: 'mychat-work', createdAt: 1700000002000 } }
  const liveB = { id: 'mc-work-b', header: { id: 'mc-work-b', agentPreset: 'mychat-code', createdAt: 1700000003000 } }
  const liveEmpty = { id: 'mc-work-idle', header: { id: 'mc-work-idle', agentPreset: 'mychat-work', createdAt: 1700000004000 } }
  const values = new Map([
    [liveA, { tokenUsage: { uncachedInputTokens: 100, outputTokens: 50, cacheReadTokens: 300, cacheWriteTokens: 0 }, contextPressure: { pressureTokens: 400, contextWindow: 131072 } }],
    [liveB, { tokenUsage: { uncachedInputTokens: 200, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 100 }, contextPressure: { pressureTokens: 300 } }],
    [liveEmpty, { tokenUsage: { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, contextPressure: {} }],
  ])
  const sessions = new Map([
    [liveA.id, liveA],
    [liveB.id, liveB],
    [liveEmpty.id, liveEmpty],
  ])
  const k = await boot({
    beforeMount: async ctx => {
      ctx.provide('sessions', { list: () => [...sessions.values()], get: id => sessions.get(id) })
      ctx.provide('sessionProjections', { getProjections: session => ({ values: values.get(session) ?? {} }) })
    },
  })
  try {
    const usage = await k.kernel.usage()
    assert.equal(usage.sessions, 2, 'the empty session is skipped')
    assert.deepEqual(usage.totals, { uncachedInputTokens: 300, outputTokens: 70, cacheReadTokens: 300, cacheWriteTokens: 100, totalTokens: 770 })
    // prompt side = 300 + 300 + 100 = 700; cacheRead 300 → 0.4286
    assert.equal(usage.cacheHitRate, 0.4286)
    assert.equal(usage.sessionList.length, 2)
    assert.equal(usage.sessionList[0].sessionId, liveA.id, 'sorted by total tokens desc')
    assert.equal(usage.sessionList[0].totalTokens, 450)
    assert.equal(usage.sessionList[0].cacheHitRate, 0.75)
    assert.equal(usage.sessionList[0].pressureTokens, 400)
    assert.equal(usage.sessionList[0].contextWindow, 131072)
    assert.equal(usage.sessionList[0].agentPreset, 'mychat-work')
    assert.equal(usage.sessionList[1].agentPreset, 'mychat-code')
    assert.equal(usage.sessionList[1].cacheHitRate, 0)
    assert.equal(usage.sessionList[1].contextWindow, null)
    assert.ok(typeof usage.generatedAt === 'string' && !Number.isNaN(Date.parse(usage.generatedAt)))
  } finally {
    await k.cleanup()
  }
  // Persisted-only corpus via ctx.sessionQuery.listSessions + observeSession leases (disposed after reading).
  const disposed = []
  const k2 = await boot({
    beforeMount: async ctx => {
      ctx.provide('sessions', { list: () => [], get: () => undefined })
      ctx.provide('sessionQuery', {
        listSessions: async () => [
          { header: { id: 'mc-work-old', agentPreset: 'mychat-work', createdAt: 1700000000000 }, live: false, persisted: true },
          { header: { id: 'mc-work-live', agentPreset: 'mychat-work', createdAt: 1700000001000 }, live: true, persisted: true },
        ],
        observeSession: async sessionId => ({
          projections: sessionId === 'mc-work-old' ? { values: { tokenUsage: { uncachedInputTokens: 10, outputTokens: 5, cacheReadTokens: 90, cacheWriteTokens: 0 }, contextPressure: { contextWindow: 64000 } } } : { values: {} },
          [Symbol.dispose]() {
            disposed.push(sessionId)
          },
        }),
      })
      ctx.provide('sessionProjections', { getProjections: () => ({ values: {} }) })
    },
  })
  try {
    const usage = await k2.kernel.usage()
    assert.equal(usage.sessions, 1)
    assert.deepEqual(usage.totals, { uncachedInputTokens: 10, outputTokens: 5, cacheReadTokens: 90, cacheWriteTokens: 0, totalTokens: 105 })
    assert.equal(usage.sessionList[0].sessionId, 'mc-work-old')
    assert.equal(usage.sessionList[0].agentPreset, 'mychat-work')
    assert.equal(usage.sessionList[0].createdAt, 1700000000000)
    assert.equal(usage.sessionList[0].contextWindow, 64000)
    assert.equal(usage.sessionList[0].cacheHitRate, 0.9)
    assert.deepEqual(disposed, ['mc-work-old', 'mc-work-live'], 'every observation lease is released after reading')
  } finally {
    await k2.cleanup()
  }
  // No session services at all → zeros, never throws.
  const k3 = await boot()
  try {
    const usage = await k3.kernel.usage()
    assert.equal(usage.sessions, 0)
    assert.equal(usage.cacheHitRate, null)
    assert.deepEqual(usage.sessionList, [])
    assert.equal(usage.totals.totalTokens, 0)
  } finally {
    await k3.cleanup()
  }
})

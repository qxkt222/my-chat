// Domain specs + route drafts + store open/close tests for @mychat/kernel-migrate.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeHarness, importFile, dshModulesAvailable } from './_harness.mjs'

const skip = dshModulesAvailable() ? false : 'assembled kernel missing (run `node scripts/assemble-kernel.mjs`)'
const harness = skip ? null : makeHarness(['kernel-migrate'])
const U = harness ? (await importFile(harness.internal)) : null
test.after(() => harness?.cleanup())

test('the 16 frozen migration domains exist with the frozen names, layouts and tables', { skip }, () => {
  const expected = {
    mychat_meta: { layout: 'single', tables: [] },
    mychat_settings: { layout: 'single', tables: ['settings'] },
    mychat_models: { layout: 'single', tables: ['models', 'legacy_adapters', 'routes', 'defaults', 'auxiliary', 'runtime'] },
    mychat_chat: { layout: 'per-record', tables: ['conversations', 'projects', 'bookmarks', 'conv_kb', 'quick_replies', 'prompt_chains'] },
    mychat_knowledge: { layout: 'per-record', tables: ['bases', 'documents', 'chunks'] },
    mychat_memory: { layout: 'per-record', tables: ['memories'] },
    mychat_skills: { layout: 'single', tables: ['skills'] },
    mychat_mcp: { layout: 'single', tables: ['servers', 'policies', 'grants', 'audit', 'lite_tools'] },
    mychat_teams: { layout: 'single', tables: ['teams', 'messages'] },
    mychat_draw: { layout: 'single', tables: ['history'] },
    mychat_tavern: { layout: 'per-record', tables: ['conversations', 'lorebooks', 'personas'] },
    mychat_sim: { layout: 'per-record', tables: ['conversations'] },
    mychat_games: { layout: 'single', tables: ['scores', 'saves', 'keybinds'] },
    mychat_plugins: { layout: 'single', tables: ['plugins', 'legacy_v1', 'kv'] },
    mychat_prefs: { layout: 'single', tables: ['prefs'] },
    mychat_legacy: { layout: 'per-record', tables: ['records'] },
  }
  assert.equal(Object.keys(U.MIGRATION_DOMAINS).length, 16)
  for (const [name, exp] of Object.entries(expected)) {
    const spec = U.MIGRATION_DOMAINS[name]
    assert.ok(spec, name)
    assert.equal(spec.name, name)
    assert.equal(spec.version, 1)
    assert.equal(spec.layout ?? 'single', exp.layout, name)
    assert.deepEqual(Object.keys(spec.tables).sort(), exp.tables.slice().sort(), name)
    for (const t of Object.keys(spec.tables)) assert.match(t, /^[a-z][a-z0-9_]*$/)
  }
  assert.ok(U.MIGRATION_DOMAINS.mychat_meta.global, 'meta has a global')
  assert.equal(Object.keys(U.MIGRATION_DOMAINS.mychat_meta.tables).length, 0)
})

test('draftModelRoute: local → pi-ai-route, preset default → pi-ai-route, drift/unknown → needs-review, empty → legacy-only', { skip }, () => {
  assert.deepEqual(U.draftModelRoute('preset-ollama', 'http://127.0.0.1:11434/v1', 'qwen2.5'), {
    bridge: 'pi-ai-route',
    route: { api: 'openai-completions', baseURL: 'http://127.0.0.1:11434/v1', models: [{ id: 'qwen2.5' }] },
  })
  assert.deepEqual(U.draftModelRoute('preset-deepseek', 'https://api.deepseek.com/v1/', 'deepseek-chat'), {
    bridge: 'pi-ai-route',
    route: { api: 'openai-completions', baseURL: 'https://api.deepseek.com/v1', models: [{ id: 'deepseek-chat' }] },
  })
  assert.equal(U.draftModelRoute('preset-claude', 'https://api.anthropic.com', 'claude-3').route.api, 'anthropic-messages')
  assert.equal(U.draftModelRoute('preset-gemini', 'https://generativelanguage.googleapis.com', 'gemini-2.0-flash').route.api, 'google-generative-ai')
  // known preset but a custom endpoint → needs-review draft
  assert.equal(U.draftModelRoute('preset-openai', 'https://my-proxy.example.com/v1', 'gpt-4o').bridge, 'needs-review')
  // cohere compatibility is unverified → never auto-bridged
  assert.equal(U.draftModelRoute('preset-cohere', 'https://api.cohere.com', 'command').bridge, 'needs-review')
  // unknown provider over https → needs-review openai-completions draft
  assert.deepEqual(U.draftModelRoute('my-custom', 'https://x.example/v1', ''), {
    bridge: 'needs-review',
    route: { api: 'openai-completions', baseURL: 'https://x.example/v1', models: [{ id: 'legacy' }] },
  })
  assert.deepEqual(U.draftModelRoute('preset-openai', '', 'gpt-4o'), { bridge: 'legacy-only', route: null })
  assert.deepEqual(U.draftModelRoute('preset-openai', 'ftp://nope', 'gpt-4o'), { bridge: 'legacy-only', route: null })
})

test('normalizeServerName produces DSH-legal, unique server names', { skip }, () => {
  const taken = new Set()
  const a = U.normalizeServerName('my server!', '3f2a', taken)
  assert.equal(a, 'my-server')
  const b = U.normalizeServerName('my server!', '9z9z', taken)
  assert.notEqual(b, a)
  assert.match(b, /^[A-Za-z0-9_-]{1,32}$/)
  const c = U.normalizeServerName('中文名', 'id-1', taken)
  assert.match(c, /^mcp-[a-z0-9]{8}$/)
})

test('openMigrateStore mounts the 16 domains and persists per-record/single layouts under <data>', { skip }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'w4b-domains-'))
  try {
    const paths = U.resolvePaths({ oldRoot: root, newRoot: path.join(root, 'v6'), env: {} })
    const store = await U.openMigrateStore(paths)
    try {
      const chat = await store.openDomain('mychat_chat')
      await chat.table('conversations').put('mc-work-x', {
        id: 'mc-work-x', legacyId: 'x', kind: 'work', title: 't', workMode: 'work', modelName: '', characterId: '', personaId: '',
        summary: '', summaryMsgCount: 0, createdAt: '', updatedAt: '', pinned: false, archived: false, project: null, messageCount: 0,
        agentPreset: 'mychat-work', legacy: {},
      })
      await assert.rejects(() => chat.table('projects').put('bad key!', { name: 'x', order: 1 }), /path-safe/)
      await chat.global.set({ schemaVersion: 1, active: { work: null, chat: null }, pinnedOrder: [], archivedOrder: [], updatedAt: null })
      await store.closeDomain(chat)
      const legacy = await store.openDomain('mychat_legacy')
      await legacy.table('records').put('k1', { ns: 'ls', key: 'k1', encoding: 'utf8', value: 'v', sha256: 'x' })
      await store.closeDomain(legacy)
      const settings = await store.openDomain('mychat_settings')
      assert.deepEqual(settings.global.get(), { schemaVersion: 1 })
      await settings.table('settings').put('a', { kind: 'secret', ref: 'MYCHAT_SETTING_A', present: true, locked: true })
      // writes are not schema-checked; an invalid stored record is refused at the next open (read boundary)
      const sim = await store.openDomain('mychat_sim')
      await sim.table('conversations').put('broken', { nope: 1 })
      await store.closeDomain(sim)
      await store.closeDomain(settings)
    } finally {
      await store.close()
    }
    // reopen in a fresh store: records and globals persisted
    const store2 = await U.openMigrateStore(paths)
    try {
      const chat = await store2.openDomain('mychat_chat')
      assert.equal(chat.table('conversations').get('mc-work-x').legacyId, 'x')
      assert.deepEqual(chat.global.get().active, { work: null, chat: null })
      await store2.closeDomain(chat)
      await assert.rejects(() => store2.openDomain('mychat_sim'), /invalid-record|does not match/)
    } finally {
      await store2.close()
    }
  } finally {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort */
    }
  }
})

test('resolvePaths refuses ~/.dsh, a foreign DSH_HOME and identical roots', { skip }, () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'w4b-paths-'))
  try {
    const oldRoot = path.join(root, 'old')
    const newRoot = path.join(root, 'v6')
    assert.throws(() => U.resolvePaths({ oldRoot, newRoot: oldRoot, env: {} }), /differ/)
    assert.throws(() => U.resolvePaths({ oldRoot, newRoot, env: { DSH_HOME: path.join(root, 'elsewhere') } }), /DSH_HOME/)
    const paths = U.resolvePaths({ oldRoot, newRoot, env: {} })
    assert.equal(paths.dshHome, path.join(newRoot, 'dsh-home'))
    assert.equal(paths.dataRoot, path.join(newRoot, 'dsh-home', 'data'))
    assert.equal(paths.sessionsRoot, path.join(newRoot, 'dsh-home', 'sessions'))
    assert.equal(paths.migRoot, path.join(newRoot, 'migration'))
  } finally {
    rmSync(root, { recursive: true, force: true, retryDelay: 100 })
  }
})

test('LegacyArchive writes vendor-compatible per-record documents (interoperable with dsh-storage-domain)', { skip }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'w4b-archive-'))
  try {
    const paths = U.resolvePaths({ oldRoot: root, newRoot: path.join(root, 'v6'), env: {} })
    const archive = new U.LegacyArchive(paths.dataRoot)
    const rec = { ns: 'ls', key: 'theme', encoding: 'utf8', value: 'dark', sha256: U.sha256Hex('dark') }
    assert.equal(archive.writeIfChanged('k_005F1', rec), 'written')
    assert.equal(archive.writeIfChanged('k_005F1', rec), 'skipped')
    assert.deepEqual(archive.read('k_005F1'), rec)
    assert.equal(archive.read('missing'), undefined)
    const raw = JSON.parse((await import('node:fs')).readFileSync(archive.fileOf('k_005F1'), 'utf8'))
    assert.deepEqual(raw, { version: 1, record: rec })
    // the vendored domain opens the same directory and sees the record (same on-disk format)
    const store = await U.openMigrateStore(paths)
    try {
      const legacy = await store.openDomain('mychat_legacy')
      assert.deepEqual(legacy.table('records').get('k_005F1'), rec)
      await legacy.table('records').put('k_005F2', { ...rec, key: 'k2' })
      await store.closeDomain(legacy)
    } finally {
      await store.close()
    }
    assert.equal(archive.read('k_005F2').key, 'k2', 'LegacyArchive reads records written by the vendored domain')
    assert.equal(archive.writeIfChanged('k_005F2', { ...rec, key: 'k2' }), 'skipped')
  } finally {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort */
    }
  }
})

test('re-running convert never drops the kernel-providers tables (routes/defaults/auxiliary/runtime) in mychat_models', { skip }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'w4b-models-tables-'))
  try {
    const paths = U.resolvePaths({ oldRoot: root, newRoot: path.join(root, 'v6'), env: {} })
    const modelRecord = {
      id: 'mc-x-000001', legacyName: 'x', displayName: 'x', provider: 'openai', api_url: 'https://api.openai.com/v1', model: 'gpt-4o',
      bridge: 'pi-ai-route', route: null, credentialRef: 'MYCHAT_MODEL_X', credentialState: 'ok', params: null, paramMapping: {},
      legacyUnmappedParams: [], createdAt: null, updatedAt: null,
    }
    // 1) first open: migrate writes its two tables, then kernel-providers (W5-A) adds its four tables to the same domain
    const store1 = await U.openMigrateStore(paths)
    try {
      const models = await store1.openDomain('mychat_models')
      await models.table('models').put('mc-x-000001', modelRecord)
      await store1.closeDomain(models)
    } finally {
      await store1.close()
    }
    const store2 = await U.openMigrateStore(paths)
    try {
      const models = await store2.openDomain('mychat_models')
      await models.table('routes').put('openai', { routeId: 'openai', api: 'openai-responses', baseURL: 'https://api.openai.com/v1', models: [{ id: 'gpt-4o' }], credentialRef: 'MYCHAT_MODEL_OPENAI' })
      await models.table('routes').put('mc-x-000001', { routeId: 'mc-x-000001', api: 'openai-completions' })
      await models.table('defaults').put('default', { provider: 'openai', model: 'gpt-4o' })
      await models.table('auxiliary').put('session-title', { provider: 'openai', model: 'gpt-4o-mini' })
      await models.table('runtime').put('runtime', { llamaPort: 8143, pythonPath: 'C:/py' })
      await store2.closeDomain(models)
    } finally {
      await store2.close()
    }
    // 2) a forced convert re-run opens mychat_models and writes its legacy tables + global again
    const store3 = await U.openMigrateStore(paths)
    try {
      const models = await store3.openDomain('mychat_models')
      assert.deepEqual(Object.keys(models.table('routes').get('openai')).sort(), ['api', 'baseURL', 'credentialRef', 'models', 'routeId'])
      await models.table('models').put('mc-x-000001', { ...modelRecord, updatedAt: '2026-03-01T00:00:00.000Z' })
      await models.global.set({ schemaVersion: 1 })
      await store3.closeDomain(models)
    } finally {
      await store3.close()
    }
    // 3) the four runtime tables and their records survived the rewrite byte-for-byte
    const store4 = await U.openMigrateStore(paths)
    try {
      const models = await store4.openDomain('mychat_models')
      assert.deepEqual([...models.table('routes').keys()].sort(), ['mc-x-000001', 'openai'])
      assert.equal(models.table('routes').get('openai').api, 'openai-responses')
      assert.deepEqual(models.table('defaults').get('default'), { provider: 'openai', model: 'gpt-4o' })
      assert.deepEqual(models.table('auxiliary').get('session-title'), { provider: 'openai', model: 'gpt-4o-mini' })
      assert.deepEqual(models.table('runtime').get('runtime'), { llamaPort: 8143, pythonPath: 'C:/py' })
      assert.equal(models.table('models').get('mc-x-000001').updatedAt, '2026-03-01T00:00:00.000Z', 'legacy tables still writable')
      await store4.closeDomain(models)
    } finally {
      await store4.close()
    }
  } finally {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort */
    }
  }
})

test('mychat_plugins tolerates and preserves v3 runtime rows (source:"v3") alongside migrated v2 rows', { skip }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'w4b-plugins-v3-'))
  try {
    const paths = U.resolvePaths({ oldRoot: root, newRoot: path.join(root, 'v6'), env: {} })
    const v2 = { id: 'p1', source: 'user-v2', enabled: true, manifest: { id: 'p1', name: 'P1' }, entry: 'index.js', dir: 'plugins/p1', permissions: ['notify'], legacy: {} }
    const store1 = await U.openMigrateStore(paths)
    try {
      const plugins = await store1.openDomain('mychat_plugins')
      await plugins.table('plugins').put('p1', v2)
      await plugins.table('kv').put('p1__k', { pluginId: 'p1', key: 'k', ns: 'storage', value: 'v' })
      await store1.closeDomain(plugins)
    } finally {
      await store1.close()
    }
    // W6-C kernel-plugins installs v3 rows with their own shapes into the same table
    const file = path.join(paths.dataRoot, 'mychat_plugins.json')
    const doc = JSON.parse((await import('node:fs')).readFileSync(file, 'utf8'))
    const v3Full = { id: 'com.example.sandbox', source: 'v3', enabled: true, version: '1.2.3', manifest: { schemaVersion: 3, id: 'com.example.sandbox', ui: { entry: 'ui/index.html' }, host: { enabled: true } }, permissions: ['ui:notify', 'net:fetch:https://api.example.com'], installedAt: '2026-03-01T00:00:00.000Z', origin: 'market', sha256: 'a'.repeat(64) }
    const v3Bare = { id: 'bare-v3', source: 'v3' }
    const v3Weird = { id: 'weird-v3', source: 'v3', enabled: { state: 'on' }, permissions: { custom: true }, dir: 42 }
    doc.tables.plugins['com.example.sandbox'] = v3Full
    doc.tables.plugins['bare-v3'] = v3Bare
    doc.tables.plugins['weird-v3'] = v3Weird
    ;(await import('node:fs')).writeFileSync(file, JSON.stringify(doc, null, 2) + '\n')
    // a migrate re-run opens the domain (validation!) and rewrites another table/global
    const store2 = await U.openMigrateStore(paths)
    try {
      const plugins = await store2.openDomain('mychat_plugins')
      assert.deepEqual(plugins.table('plugins').get('com.example.sandbox'), v3Full)
      assert.deepEqual(plugins.table('plugins').get('weird-v3'), v3Weird)
      await plugins.table('kv').put('p1__k2', { pluginId: 'p1', key: 'k2', ns: 'settings', value: 'v2' })
      await plugins.global.set({ schemaVersion: 1 })
      await store2.closeDomain(plugins)
    } finally {
      await store2.close()
    }
    const after = JSON.parse((await import('node:fs')).readFileSync(file, 'utf8'))
    assert.deepEqual(after.tables.plugins['com.example.sandbox'], v3Full, 'v3 full row preserved verbatim')
    assert.deepEqual(after.tables.plugins['bare-v3'], v3Bare, 'minimal v3 row preserved')
    assert.deepEqual(after.tables.plugins['weird-v3'], v3Weird, 'v3 row with non-migrated field shapes preserved')
    assert.deepEqual(after.tables.plugins.p1, v2, 'migrated v2 row intact')
  } finally {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort */
    }
  }
})

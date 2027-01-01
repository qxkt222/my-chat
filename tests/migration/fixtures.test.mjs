/**
 * tests/migration/fixtures.test.mjs — L1: synthetic legacy fixtures self-check (no Rust / no migrate CLI).
 *
 * Proves that tests/fixtures/legacy-v050/{minimal,kitchen-sink} match the coverage list of
 * design/02-data-migration.md §11.2 and that the fixture-builder can materialize them into a
 * throw-away v0.5.0 root (disk + localStorage entries + resolved sled seed + genuine DPAPI blobs).
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  FIXTURE_NAMES,
  FIXTURES_ROOT,
  REPO_ROOT,
  collectDpapiLabels,
  dpapiProtectBatch,
  dpapiUnprotect,
  isDpapiAvailable,
  loadFixture,
  materializeLegacyRoot,
  resolvePlaceholders,
  sha256Hex,
  treeHash,
  writeLocalStorageFile,
  writeSledSourceDir,
} from '../fixtures/lib/fixture-builder.mjs'

const KNOWN_19_TREES = [
  'conversations',
  'messages',
  'models',
  'settings',
  'knowledge_bases',
  'knowledge_files',
  'knowledge_chunks',
  'memories',
  'skills',
  'mcp_servers',
  'mcp_permissions',
  'mcp_grants',
  'mcp_audit',
  'mcp_lite_tools',
  'teams',
  'team_messages',
  'draw_history',
  'plugins',
  'db_meta',
]

/** localStorage keys documented in design/02-data-migration.md §3.5 (minus the 3 derived-cache ones). */
const KNOWN_LS_KEYS = [
  'fav_convs',
  'arc_convs',
  'chat_projects',
  'conv_active_work',
  'conv_active_chat',
  'conv_kb:conv-alpha',
  'conv_kb:conv-gamma',
  'quick_replies',
  'prompt_chains',
  'theme',
  'accentHue',
  'fontSize',
  'locale',
  'nav_panel',
  'sidebar_collapsed',
  'chat_convlist_collapsed',
  'category_shell_v1',
  'voice.modelTier',
  'my-chat.backupDir',
  'search_history_v1',
  'bg_tasks',
  'work_sub_mode',
  'work_auto_summarize',
  'work_temp_mode',
  'tavern_auto_translate',
  'tavern_auto_summarize',
  'tavern_auto_swipe',
  'tavern_translate_target',
  'sim_auto_summarize',
  'kb_meta',
  'games_scores_v1',
  'games_saves_v1',
  'games_keybinds_v1',
  'sim_defaults',
  'app_plugins_enabled_v1',
  'app_plugin_storage_v1:hello-panel:token',
  'app_plugin_storage_v1:hello-panel:prefs',
  'app_plugin_storage_v1:disabled-tool:data',
  'plugin_setting:hello-panel:api_base',
  'plugin_enabled',
  'plugin_records_v1',
  'plugin_deleted_ids_v1',
  'plugin_http_grants_v1',
]

test('generator output matches the checked-in fixtures (--check)', () => {
  const r = spawnSync(process.execPath, [path.join(FIXTURES_ROOT, '..', 'authoring', 'gen-fixtures.mjs'), '--check'], { encoding: 'utf8', cwd: REPO_ROOT })
  assert.equal(r.status, 0, `gen-fixtures --check failed: ${r.stdout}\n${r.stderr}`)
  for (const name of FIXTURE_NAMES) {
    assert.ok(existsSync(path.join(FIXTURES_ROOT, name, 'fixture.json')), `${name}/fixture.json exists`)
    assert.ok(existsSync(path.join(FIXTURES_ROOT, name, 'localstorage.json')), `${name}/localstorage.json exists`)
  }
})

test('minimal fixture matches 02 §11.2: 1 conversation / 2 messages / 1 model (empty key) / empty kb / default settings', () => {
  const { fixture, localStorage } = loadFixture('minimal')
  const t = fixture.sled.trees
  assert.equal(Object.keys(t.conversations).length, 1)
  assert.equal(Object.keys(t.messages).length, 2)
  const models = Object.values(t.models).map(v => JSON.parse(v))
  assert.equal(models.length, 1)
  assert.equal(models[0].api_key_encrypted, '', 'minimal model has no key')
  assert.ok(!t.knowledge_bases || Object.keys(t.knowledge_bases).length === 0, 'minimal has no knowledge bases')
  assert.ok(t.settings['s:active_model'], 'minimal has default settings')
  assert.equal(fixture.appMode, 'normal')
  assert.equal(localStorage.theme, 'dark')
  // no secrets at all in the minimal fixture
  assert.deepEqual(collectDpapiLabels(loadFixture('minimal')), [])
  assert.equal(Object.values(t.models).some(v => v.includes('@@dpapi')), false)
})

test('kitchen-sink: all 19 sled trees have data, plus one unknown tree and one corrupt JSON record per JSON tree', () => {
  const loaded = loadFixture('kitchen-sink')
  const { fixture } = loaded
  const trees = fixture.sled.trees
  for (const name of KNOWN_19_TREES) {
    assert.ok(trees[name], `tree ${name} present`)
    assert.ok(Object.keys(trees[name]).length > 0, `tree ${name} has data`)
  }
  assert.deepEqual([...Object.keys(trees)].sort(), [...KNOWN_19_TREES, 'zzz_unknown'].sort(), 'exactly the 19 known trees + zzz_unknown')
  assert.equal(Object.keys(trees.zzz_unknown).length, 2)

  // 0/1/many coverage: at least one tree with a single record (db_meta) and several with many records
  assert.equal(Object.keys(trees.db_meta).length, 1)
  assert.equal(trees.db_meta['meta:version'], '3')
  assert.ok(Object.keys(trees.knowledge_chunks).length > 200)

  // corrupt JSON records are invalid on purpose and must be raw-archived (never parsed)
  const corrupt = fixture.expectations.corruptJsonRecords
  assert.ok(corrupt.length >= 10)
  for (const ref of corrupt) {
    const [tree, key] = [ref.slice(0, ref.indexOf('/')), ref.slice(ref.indexOf('/') + 1)]
    const value = trees[tree][key]
    assert.equal(typeof value, 'string', `${ref} exists`)
    assert.throws(() => JSON.parse(value), `${ref} is deliberately invalid JSON`)
  }
  // other JSON records in the same trees parse fine
  for (const key of ['m:conv-alpha:msg-a1', 'm:conv-beta:msg-b1', 'm:conv-gamma:msg-c1']) {
    assert.doesNotThrow(() => JSON.parse(trees.messages[key]), `${key} parses`)
  }
})

test('kitchen-sink: keys contain ":", "%" and Chinese; legacy MCP keys coexist with US-separated keys', () => {
  const { fixture } = loadFixture('kitchen-sink')
  const trees = fixture.sled.trees
  assert.ok('m:conv-alpha:消息-用户%3' in trees.messages, 'message key with Chinese + %')
  assert.ok('c:conv-空会话' in trees.conversations, 'conversation key with Chinese')
  assert.ok('dh:draw%3A3' in trees.draw_history, 'draw_history key uses %3A escape')
  assert.ok('pl:中文%25插件%3Aid' in trees.plugins, 'plugins key uses %25/%3A escapes')
  assert.ok('tm:team-中文%252:00000000000000000003' in trees.team_messages, 'team_messages key uses %25 escape + 20-digit seq')
  assert.ok('!seq' in trees.team_messages, 'team_messages counter key has no tm: prefix')
  assert.equal(trees.mcp_lite_tools['3f2a\u001fread_file'], '1')
  assert.equal(trees.mcp_lite_tools['3f2a\u001fwrite_file'], '0')
  // legacy colon-joined key AND new US-separated key both present in mcp_permissions / mcp_grants
  assert.ok('mp:mcp-中文-2:search' in trees.mcp_permissions, 'legacy colon permission key present')
  assert.ok('mp:3f2a\u001fread_file' in trees.mcp_permissions, 'US permission key present')
  assert.ok('mp:mcp-中文-2\u001fweb:fetch' in trees.mcp_permissions, 'tool containing ":" under US key')
  assert.ok('mg:3f2a\u001fwrite_file' in trees.mcp_grants)
  assert.ok('mg:mcp-中文-2:search' in trees.mcp_grants, 'legacy colon grant key present')
  assert.ok('ma:1767225600000:000001:read_file' in trees.mcp_audit)
  // search every tree for unicode keys to be sure escaping is exercised across trees
  const unicodeKeyTrees = new Set()
  for (const [tree, kv] of Object.entries(trees)) {
    for (const k of Object.keys(kv)) if (/[^\x00-\x7f]/.test(k)) unicodeKeyTrees.add(tree)
  }
  for (const t of ['conversations', 'messages', 'models', 'memories', 'skills', 'mcp_servers', 'mcp_permissions', 'mcp_lite_tools', 'teams', 'team_messages', 'plugins', 'zzz_unknown']) {
    assert.ok(unicodeKeyTrees.has(t), `tree ${t} has at least one non-ASCII key`)
  }
})

test('kitchen-sink: knowledge chunks cover >200 chunks, missing embedding, keyword 256-dim, openai 384-dim, orphan + legacy key layout', () => {
  const { fixture, diskDir } = loadFixture('kitchen-sink')
  const chunks = fixture.sled.trees.knowledge_chunks
  const parsed = []
  for (const [k, v] of Object.entries(chunks)) {
    try {
      parsed.push({ key: k, ...JSON.parse(v) })
    } catch {
      /* the one corrupt chunk */
    }
  }
  const big = parsed.filter(c => c.kb_id === 'kb-big')
  assert.ok(big.length > 200, `kb-big has >200 chunks (got ${big.length})`)
  const noEmbedding = big.filter(c => c.embedding === null)
  assert.ok(noEmbedding.length > 0, 'has old chunks without embedding')
  assert.ok(noEmbedding.every(c => !('embedding_provider' in c) || c.embedding_provider === undefined), 'old no-embedding chunks omit provider fields')
  const keyword = big.filter(c => c.embedding_provider === 'keyword')
  assert.ok(keyword.length >= 1)
  for (const c of keyword) {
    assert.equal(c.embedding_dim, 256)
    assert.equal(c.embedding.length, 256 * 4, 'keyword embedding is f32le bytes (256 floats = 1024 bytes)')
    assert.ok(c.embedding.every(b => Number.isInteger(b) && b >= 0 && b <= 255), 'serde Vec<u8> → JSON int array')
  }
  const openai = big.filter(c => c.embedding_provider === 'openai')
  assert.equal(openai.length, 1)
  assert.equal(openai[0].embedding_dim, 384)
  assert.equal(openai[0].embedding.length, 384 * 4, 'openai 384-dim embedding = 1536 bytes')
  // legacy chunks omit embedding_provider / embedding_dim entirely (serde skip_serializing_if none)
  assert.ok(noEmbedding.some(c => !('embedding_provider' in c) && !('embedding_dim' in c)))

  // orphan chunk + legacy two-generation key layout
  assert.ok(typeof chunks['kc:kb-both:ghost.md:0'] === 'string')
  const legacy = JSON.parse(chunks['kc:kb-both:legacy-gen.md:0'])
  assert.equal(legacy.file_id, 'gen-file-id-1', 'legacy chunk key carries filename, payload carries generated file_id')
  assert.ok('kf:kb-both:legacy-gen.md' in fixture.sled.trees.knowledge_files)

  // knowledge disk/sled double-source mismatch
  const diskGuide = readFileSync(path.join(diskDir, 'knowledge', 'kb-both', 'guide.md'), 'utf8')
  const sledGuide = JSON.parse(fixture.sled.trees.knowledge_files['kf:kb-both:guide.md'])
  assert.notEqual(diskGuide, sledGuide.content, 'kb-both/guide.md differs between disk and sled')
  assert.ok(existsSync(path.join(diskDir, 'knowledge', 'dir-only-kb', 'readme.txt')), 'dir-only KB exists on disk with no sled base')
  assert.ok(!(`kb:dir-only-kb` in fixture.sled.trees.knowledge_bases))
})

test('kitchen-sink: adapters carry plaintext keys (synthetic), DPAPI placeholders exist for every label, locked blobs are marked', () => {
  const loaded = loadFixture('kitchen-sink')
  const { fixture, diskDir } = loaded
  const secrets = fixture.secrets
  // every adapter key is plaintext (not ENC:), synthetic, and listed in the leak probes
  let plaintextAdapters = 0
  for (const f of ['adp-simple-1.json', 'adp-advanced-2.json', 'adp-中文%3.json']) {
    const a = JSON.parse(readFileSync(path.join(diskDir, 'adapters', f), 'utf8'))
    assert.ok(a.api_key_encrypted && !a.api_key_encrypted.startsWith('ENC:'), `${f} holds a plaintext key`)
    assert.ok(secrets.probes.includes(a.api_key_encrypted), `${f} key is registered as a leak probe`)
    plaintextAdapters++
  }
  assert.equal(plaintextAdapters, 3)
  assert.equal(JSON.parse(readFileSync(path.join(diskDir, 'adapters', 'adp-empty-key.json'), 'utf8')).api_key_encrypted, '')

  // placeholder labels resolve against secrets.dpapi
  const labels = collectDpapiLabels(loaded)
  assert.deepEqual(labels, ['mcp_apikey', 'mcp_loglevel', 'mcp_token', 'model_deepseek', 'model_openai', 'setting_connprofiles', 'setting_deepl', 'setting_draw', 'setting_searchengine', 'setting_tavily', 'setting_webdav'])
  for (const l of labels) assert.ok(secrets.dpapi[l], `secrets.dpapi.${l} defined`)

  // every synthetic plaintext (and the nested connection-profile api_key) is a leak probe
  for (const v of [...Object.values(secrets.dpapi), ...Object.values(secrets.plaintext)]) assert.ok(secrets.probes.includes(v), 'probe registered')
  assert.ok(secrets.probes.includes('SYNTH_DPAPI_CONNPROFILE_APIKEY_0f1e2d3c'))
  assert.equal(new Set(secrets.probes).size, secrets.probes.length, 'probes are distinct')

  // locked ciphertexts: 2 (one model, one setting)
  const allValues = Object.values(fixture.sled.trees.models).concat(Object.values(fixture.sled.trees.settings))
  const lockedRefs = allValues.flatMap(v => [...v.matchAll(/@@dpapi-locked:([A-Za-z0-9_]+)@@/g)].map(m => m[1]))
  assert.deepEqual(lockedRefs.sort(), ['model', 'setting'])
})

test('kitchen-sink: disk tree covers characters/lorebooks/presets/tavern/simulation/games/plugins/knowledge/reports/protection/plugin-mode + app_mode=plugin', () => {
  const { fixture, diskDir } = loadFixture('kitchen-sink')
  const has = rel => existsSync(path.join(diskDir, ...rel.split('/')))
  for (const rel of [
    'characters/char-card-1.json',
    'characters/char-card-2-legacy.json',
    'characters/avatars/char-card-1.png',
    'characters/avatars/persona-persona-1.png',
    'characters/avatars/emotions/char-card-1/happy.png',
    'lorebooks/lore-1.json',
    'lorebooks/lore-bad.json',
    'lorebook.json',
    'presets/preset-1.json',
    'presets/roster-index.json',
    'tavern/tav-1.json',
    'tavern/tav-2-simple.json',
    'simulation/sim-1.json',
    'adapters/adp-simple-1.json',
    'games/user-snake/manifest.json',
    'games/user-snake/game.js',
    'games/user-snake/assets/logo.png',
    'plugins/hello-panel/manifest.json',
    'plugins/hello-panel/index.js',
    'knowledge/kb-both/guide.md',
    'knowledge/dir-only-kb/readme.txt',
    'generated/draw-0001.png',
    'exports/char-card-1.png',
    'reports/plugin-load-error/1767225600000-err1.json',
    'reports/baseline/extra.json',
    'protection/protected.json',
    'protection/status.json',
    'plugin-mode/pending/change-1.json',
    'plugin-mode/changes/change-0.json',
    'plugin-mode/snapshots/snap-1/content',
    'updates/app-0.5.1-update.part',
    'components/llama/llama-server.stub',
  ]) {
    assert.ok(has(rel), `disk/${rel} exists`)
  }
  assert.equal(readFileSync(path.join(diskDir, 'app_mode.txt'), 'utf8').trim(), 'plugin', 'app_mode=plugin')

  // PNG avatars are real PNGs; the character-card avatar carries a `chara` tEXt chunk (must survive byte-copy)
  const png = readFileSync(path.join(diskDir, 'characters', 'avatars', 'char-card-1.png'))
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG signature')
  assert.ok(png.includes(Buffer.from('tEXtchara\0', 'latin1')), 'PNG has a chara tEXt chunk')
  assert.ok(png.includes(Buffer.from('tEXtchara\0', 'latin1')) && readFileSync(path.join(diskDir, 'characters', 'avatars', 'persona-persona-1.png')).subarray(0, 8).toString('hex') === '89504e470d0a1a0a')

  // tavern with variants / translation / group chat
  const tav1 = JSON.parse(readFileSync(path.join(diskDir, 'tavern', 'tav-1.json'), 'utf8'))
  const drift = tav1.messages.find(m => Array.isArray(m.variants) && m.variants[m.variantIndex] !== m.content)
  assert.ok(drift, 'a tavern message has contentDrift (variants[variantIndex] !== content)')
  assert.ok(tav1.messages.some(m => typeof m.translation === 'string' && m.translation.length > 0), 'tavern message has translation')
  assert.ok(Array.isArray(tav1.groupCharIds) && tav1.groupCharIds.length === 2, 'group chat tavern conversation')
  assert.ok(tav1.messages.some(m => m.role === 'system'), 'tavern conversation has a system message')
  assert.ok(tav1.messages.some(m => m.error && m.error_kind === 'timeout'), 'tavern conversation has an error message')
  assert.ok(existsSync(path.join(diskDir, 'tavern', '酒馆会话-三.json')), 'Chinese-named tavern file')

  // simulation full record
  const sim1 = JSON.parse(readFileSync(path.join(diskDir, 'simulation', 'sim-1.json'), 'utf8'))
  for (const k of ['type', 'stateMode', 'pacing', 'stateUpdate', 'autoRounds', 'setup', 'worldState', 'stateTable', 'timeLabel', 'timeline', 'model_name', 'samplerPresetId', 'summary', 'stateSyncCount', 'note', 'pinned', 'anchor', 'observerMode']) {
    assert.ok(k in sim1, `sim-1 has ${k}`)
  }

  // user game / user plugin manifests are schemaVersion 1 / 2
  assert.equal(JSON.parse(readFileSync(path.join(diskDir, 'games', 'user-snake', 'manifest.json'), 'utf8')).schemaVersion, 1)
  assert.equal(JSON.parse(readFileSync(path.join(diskDir, 'plugins', 'hello-panel', 'manifest.json'), 'utf8')).schemaVersion, 2)

  // bad JSON files are deliberately invalid
  assert.deepEqual(fixture.expectations.badJsonFiles.sort(), ['adapters/bad-adapter.json', 'lorebooks/lore-bad.json', 'plugins/broken-manifest/manifest.json', 'simulation/sim-bad.json', 'tavern/tav-bad.json'])
  for (const rel of fixture.expectations.badJsonFiles) {
    assert.throws(() => JSON.parse(readFileSync(path.join(diskDir, ...rel.split('/')), 'utf8')), `${rel} is invalid JSON`)
  }
})

test('kitchen-sink: localStorage dump has every known v0.5.0 key plus 3 unknown keys', () => {
  const { localStorage, fixture } = loadFixture('kitchen-sink')
  for (const k of KNOWN_LS_KEYS) assert.ok(k in localStorage, `localStorage has ${k}`)
  const unknown = fixture.expectations.localStorageUnknownKeys
  assert.equal(unknown.length, 3)
  for (const k of unknown) {
    assert.ok(k in localStorage, `unknown key ${k} present`)
    assert.ok(!KNOWN_LS_KEYS.includes(k), `${k} is not a known key`)
  }
  // all values are strings (raw stored text; not parsed by the dump)
  assert.ok(Object.values(localStorage).every(v => typeof v === 'string'))
  // a few parseable known values stay semantically valid
  assert.deepEqual(JSON.parse(localStorage.fav_convs), ['conv-alpha', 'conv-beta', 'conv-gamma'])
  assert.deepEqual(JSON.parse(localStorage.arc_convs), ['conv-beta', 'conv-空会话'], 'fav/arc overlap is legal in v0.5.0')
  assert.ok(JSON.parse(localStorage.chat_projects)['conv-alpha'] === '项目甲')
  assert.deepEqual(JSON.parse(localStorage['conv_kb:conv-alpha']), ['kb-both', 'kb-sled-only'])
  assert.equal(JSON.parse(localStorage.games_scores_v1).brokenScoreGame.best, 'not-a-number', 'corrupt game score entry kept in raw')
  assert.equal(localStorage['app_plugin_storage_v1:hello-panel:token'], 'hello-panel-saved-value-1')
  assert.equal(localStorage['plugin_setting:hello-panel:api_base'], 'https://plugin.example.invalid/api')
})

test('fixture-builder: materializes old root with resolved paths + genuine DPAPI blobs, writes sled seed + ls file', t => {
  if (!isDpapiAvailable()) {
    t.skip('DPAPI unavailable (not Windows / PowerShell ProtectedData missing)')
    return
  }
  const tmp = path.join(os.tmpdir(), `mychat-w4c-fixtures-${process.pid}-${Date.now()}`)
  const oldRoot = path.join(tmp, 'com.my-chat')
  try {
    // placeholder resolution unit checks
    const dpapi = dpapiProtectBatch({ a: 'SYNTH_PLAIN_A' })
    assert.ok(dpapi.a.startsWith('AQAAANCMnd8BFdERjHoAwE/Cl+s'), 'DPAPI blob header')
    assert.equal(dpapiUnprotect(dpapi.a), 'SYNTH_PLAIN_A', 'DPAPI round-trip')
    assert.equal(resolvePlaceholders('"@@OLDROOT@@\\\\x"', { oldRootAbs: 'C:\\a b\\com.my-chat', dpapi }), '"C:\\\\a b\\\\com.my-chat\\\\x"', 'OLDROOT resolved + JSON-escaped')
    const locked = resolvePlaceholders('ENC:@@dpapi-locked:model@@', { oldRootAbs: 'X', dpapi })
    const lockedBytes = Buffer.from(locked.slice(4), 'base64')
    assert.ok(!lockedBytes.subarray(0, 4).equals(Buffer.from('AQAA', 'ascii')), 'locked blob is not a DPAPI blob')
    assert.throws(() => dpapiUnprotect(locked.slice(4)), 'locked blob cannot be unprotected')

    // materialize kitchen-sink
    const t0 = Date.now()
    const m = materializeLegacyRoot('kitchen-sink', oldRoot)
    const ms = Date.now() - t0
    assert.ok(ms < 30_000, `materialization is fast enough (${ms} ms)`)
    assert.equal(m.diskFiles.length, 63, 'all synthetic disk files copied')
    assert.equal(Object.keys(m.sled).length, 20, '20 sled trees resolved (19 known + zzz_unknown)')
    assert.equal(m.localStorageEntries.length, Object.keys(loadFixture('kitchen-sink').localStorage).length)
    // empty pre-created dirs exist
    assert.ok(existsSync(path.join(oldRoot, 'conversations')) && existsSync(path.join(oldRoot, 'skills')))

    // placeholders fully resolved in sled values + disk JSON
    const model = JSON.parse(m.sled.models['m:DeepSeek 主力'])
    assert.ok(model.api_key_encrypted.startsWith('ENC:AQAAANCMnd8BFdERjHoAwE/Cl+s'), 'model key is ENC: + real DPAPI blob')
    assert.equal(dpapiUnprotect(model.api_key_encrypted.slice(4)), m.secrets.dpapi.model_deepseek, 'model key plaintext round-trips')
    const settingConn = m.sled.settings['s:connection_profiles']
    assert.equal(dpapiUnprotect(settingConn.slice(4)), m.secrets.dpapi.setting_connprofiles)
    const lockedModel = JSON.parse(m.sled.models['m:Locked Key Model'])
    assert.throws(() => dpapiUnprotect(lockedModel.api_key_encrypted.slice(4)), 'locked model ciphertext fails unprotect')
    const mcp = JSON.parse(m.sled.mcp_servers['ms:3f2a'])
    assert.ok(mcp.env.TOKEN.startsWith('enc:v1:AQAAANCMnd8BFdERjHoAwE/Cl+s'))
    assert.equal(dpapiUnprotect(mcp.env.TOKEN.slice('enc:v1:'.length)), m.secrets.dpapi.mcp_token)
    assert.equal(mcp.env.API_BASE, m.secrets.plaintext.mcp_env_apibase, 'legacy plaintext env value kept as-is in old root')
    assert.equal(mcp.env.EMPTY_VAR, '')
    // adapter plaintext key untouched in old root
    const adapter = JSON.parse(readFileSync(path.join(oldRoot, 'adapters', 'adp-simple-1.json'), 'utf8'))
    assert.equal(adapter.api_key_encrypted, m.secrets.plaintext.adapter_simple_1)

    // disk JSON with @@OLDROOT@@ stays valid JSON with an absolute old-root path
    const card = JSON.parse(readFileSync(path.join(oldRoot, 'characters', 'char-card-1.json'), 'utf8'))
    assert.ok(card.avatarPath.startsWith(oldRoot), `avatarPath rewritten to materialized old root: ${card.avatarPath}`)
    assert.ok(path.isAbsolute(card.avatarPath) && existsSync(card.avatarPath), 'avatarPath points at an existing PNG')
    const draw = JSON.parse(m.sled.draw_history['dh:draw-1'])
    assert.ok(draw.image_path.startsWith(oldRoot) && existsSync(draw.image_path), 'draw image_path points at generated/draw-0001.png')
    const personas = JSON.parse(m.sled.settings['s:personas'])
    assert.ok(personas[0].avatarPath.startsWith(oldRoot) && existsSync(personas[0].avatarPath))
    // PNG bytes copied untouched (tEXt survives)
    assert.ok(readFileSync(path.join(oldRoot, 'characters', 'avatars', 'char-card-1.png')).includes(Buffer.from('tEXtchara\0', 'latin1')))

    // sled seed source dir: one <tree>.jsonl per tree, {"key","value"} lines, sled byte order
    const sledSrc = path.join(tmp, 'sled-src')
    const files = writeSledSourceDir(m.sled, sledSrc)
    assert.equal(files.length, 20)
    const dbMeta = readFileSync(path.join(sledSrc, 'db_meta.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
    assert.deepEqual(dbMeta, [{ key: 'meta:version', value: '3' }])
    const ls = readFileSync(path.join(sledSrc, 'mcp_lite_tools.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
    assert.equal(ls.length, 3)
    assert.deepEqual(ls.map(l => l.key), ['3f2a\u001fread_file', '3f2a\u001fwrite_file', 'mcp-中文-2\u001fsearch'], 'keys sorted in UTF-8 byte order like sled')
    assert.ok(ls.every(l => typeof l.value === 'string'))
    const conv = readFileSync(path.join(sledSrc, 'conversations.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
    assert.equal(conv.length, 4)

    // localStorage entries file: [{key,value}] strings
    const lsFile = writeLocalStorageFile(m.localStorageEntries, path.join(tmp, 'ls.json'))
    const lsParsed = JSON.parse(readFileSync(lsFile, 'utf8'))
    assert.ok(Array.isArray(lsParsed) && lsParsed.every(e => typeof e.key === 'string' && typeof e.value === 'string'))
    assert.equal(lsParsed.length, m.localStorageEntries.length)

    // deterministic tree hash + safety: everything we wrote is inside tmp
    const h1 = treeHash(oldRoot)
    const h2 = treeHash(oldRoot)
    assert.equal(h1.hash, h2.hash)
    assert.equal(h1.files, 63)
    assert.ok(statSync(oldRoot).isDirectory())
    assert.ok(oldRoot.startsWith(os.tmpdir()))
  } finally {
    try {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* ignore */
    }
  }
})

test('fixtures never contain real-looking secret formats outside synthetic probes (defence in depth)', () => {
  // Secret-scan whitelists tests/**, but the synthetic values are deliberately unmistakable.
  const { fixture, localStorage } = loadFixture('kitchen-sink')
  const blob = JSON.stringify(fixture) + JSON.stringify(localStorage)
  assert.equal(/sk-[A-Za-z0-9_-]{6,}/.test(blob), false, 'no sk- style key literals')
  assert.equal(/mvp_[A-Za-z0-9_-]{4,}/.test(blob), false, 'no mvp_ literals')
  // every secret-ish literal is either a placeholder or a SYNTH_ synthetic probe
  const probeSet = new Set(fixture.secrets.probes)
  for (const p of probeSet) assert.ok(p.includes('SYNTH_'), `probe ${p} carries a SYNTH_ marker`)
  // sha256 helper sanity (used by treeHash)
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

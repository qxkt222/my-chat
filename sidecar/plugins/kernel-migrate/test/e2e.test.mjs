// End-to-end CLI tests on a synthetic old root + staging (never real user data):
// convert → report/domain/session artefacts → independent verify → idempotent re-run →
// fingerprint drift refusal → forced re-run. Covers bad JSON, unknown-role messages, moved
// settings, MCP grants/audit, locked secrets and unknown sled trees.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeHarness, runCli, dshModulesAvailable } from './_harness.mjs'

const skip = dshModulesAvailable() ? false : 'assembled kernel missing (run `node scripts/assemble-kernel.mjs`)'
const harness = skip ? null : makeHarness(['kernel-migrate'])
test.after(() => harness?.cleanup())

const sha = s => createHash('sha256').update(s).digest('hex')

/** DSH jsonl project directory name for a session cwd (dsh-session-persistence-jsonl `projectKey`). */
function projectKey(cwd) {
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}

function buildFixture(root) {
  const oldRoot = path.join(root, 'old')
  const v6 = path.join(root, 'v6')
  const w = (rel, content) => {
    const p = path.join(oldRoot, rel)
    mkdirSync(path.dirname(p), { recursive: true })
    writeFileSync(p, content)
  }
  const sledDir = path.join(v6, 'migration', 'staging', 'sled')
  mkdirSync(sledDir, { recursive: true })
  const sled = (tree, lines) =>
    writeFileSync(
      path.join(sledDir, `${tree}.jsonl`),
      lines.map(l => (typeof l === 'string' ? l : JSON.stringify({ tree, key: l.key, value: l.value, encoding: 'utf8', valueSha256: sha(l.value), redacted: !!l.redacted }))).join('\n') + '\n',
    )
  const conv = { id: 'conv-min-1', title: '最小会话', model_name: 'local-echo', system_prompt: '你是助手', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:01:00.000Z', character_id: '', persona_id: '', summary: '', summary_msg_count: 0, work_mode: 'work' }
  sled('conversations', [{ key: 'c:conv-min-1', value: JSON.stringify(conv) }, { key: 'c:broken', value: '{not json' }])
  const m1 = { id: 'm1', conv_id: 'conv-min-1', role: 'user', content: '你好', timestamp: '2026-01-01T00:00:00.000Z', token_count: 3, model: '', reasoning: '', seq: 1, error: '', error_kind: '', bookmarked: false }
  const m2 = { id: 'm2', conv_id: 'conv-min-1', role: 'assistant', content: '你好！', timestamp: '2026-01-01T00:00:01.000Z', token_count: 9, model: 'local-echo', reasoning: '', seq: 2, error: '', error_kind: '', bookmarked: true }
  const badRole = { id: 'm3', conv_id: 'conv-min-1', role: 'tool', content: '?', timestamp: '2026-01-01T00:00:02.000Z', token_count: 0, model: '', reasoning: '', seq: 3, error: '', error_kind: '', bookmarked: false }
  sled('messages', [{ key: 'm:conv-min-1:m1', value: JSON.stringify(m1) }, { key: 'm:conv-min-1:m2', value: JSON.stringify(m2) }, { key: 'm:conv-min-1:m3', value: JSON.stringify(badRole) }, { key: 'm:ghost:g1', value: JSON.stringify({ ...m1, id: 'g1', conv_id: 'ghost' }) }])
  sled('models', [{ key: 'm:local-echo', value: JSON.stringify({ name: 'local-echo', provider: 'preset-ollama', api_url: 'http://127.0.0.1:11434/v1', api_key_encrypted: '@@secret:MYCHAT_MODEL_MC_LOCAL-ECHO-000001', model: 'qwen2.5', params_json: '{"temperature":0.7,"top_p":0.9}' }), redacted: true }])
  sled('settings', [
    { key: 's:theme', value: 'dark' },
    { key: 's:deepl_key', value: '@@secret:MYCHAT_SETTING_DEEPL_KEY', redacted: true },
    { key: 's:personas', value: JSON.stringify([{ id: 'p1', name: '我', description: '用户角色', avatarPath: '', lorebookIds: [], created_at: '2026-01-01T00:00:00.000Z' }]) },
    { key: 's:active_persona_id', value: 'p1' },
    { key: 's:enabled_lorebooks', value: '["lb1"]' },
    { key: 's:games_window_mode', value: 'windowed' },
  ])
  sled('mcp_servers', [{ key: 'ms:3f2a', value: JSON.stringify({ id: '3f2a', name: 'my server', command: 'node', args: ['srv.js'], env: { TOKEN: '@@secret:MYCHAT_MCP_3F2A_TOKEN', EMPTY: '' }, enabled: true, created_at: '2026-01-01T00:00:00.000Z' }), redacted: true }])
  sled('mcp_permissions', [
    { key: 'mp:3f2a\u001fread', value: JSON.stringify({ server_id: '3f2a', tool: 'read', action: 'allow' }) },
    { key: 'mp:3f2a:write', value: JSON.stringify({ server_id: '3f2a', tool: 'write', action: 'ask' }) },
    { key: 'mp:x', value: JSON.stringify({ server_id: '3f2a', tool: 'bad', action: 'maybe' }) },
  ])
  sled('mcp_grants', [{ key: 'mg:3f2a\u001fread', value: JSON.stringify({ server_id: '3f2a', tool: 'read', expires_at: 1800000000 }) }])
  sled('mcp_audit', [{ key: 'ma:1700000000000_000001_read', value: JSON.stringify({ ts: 1700000000000, server_id: '3f2a', server_name: 'my server', tool: 'read', args_preview: '{}', ok: true }) }])
  sled('mcp_lite_tools', [{ key: '3f2a\u001fread', value: '1' }])
  sled('memories', [{ key: 'mem:mem1', value: JSON.stringify({ id: 'mem1', content: '用户喜欢喝茶', tags_json: '["偏好"]', enabled: true, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', embedding: [0, 0, 128, 63], weight: 1.5 }) }])
  sled('skills', [{ key: 'sk:sk1', value: JSON.stringify({ id: 'sk1', name: 'Translator Pro', description: '翻译', system_prompt: '你是翻译。', model: 'local-echo', temperature: 0.2, category: 'writing', tags_json: '["翻译"]', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', tools_json: '["srv/tool"]', memory_tags: '["偏好"]', lite_enabled: true }) }])
  sled('teams', [{ key: 'team:t1', value: JSON.stringify({ id: 't1', name: '团队', manager: { model: 'local-echo', system_prompt: 'm', temperature: null }, workers: [], created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' }) }])
  sled('team_messages', [{ key: 'tm:t1:00000000000000000001', value: JSON.stringify({ role: 'manager', content: '开始', created_at: '2026-01-01T00:00:00.000Z' }) }])
  sled('draw_history', [{ key: 'dh:d1', value: JSON.stringify({ id: 'd1', prompt: '一只猫', image_path: path.join(oldRoot, 'generated', 'cat.png'), created_at: '2026-01-01T00:00:00Z' }) }])
  sled('plugins', [{ key: 'pl:demo', value: JSON.stringify({ id: 'demo', schemaVersion: 1, name: 'Demo', enabled: true, commands: [] }) }])
  sled('knowledge_bases', [{ key: 'kb:kb1', value: JSON.stringify({ id: 'kb1', name: '知识库1', description: '说明', created_at: '2026-01-01T00:00:00.000Z' }) }])
  sled('knowledge_files', [{ key: 'kf:kb1:doc.md', value: JSON.stringify({ id: 'f1', kb_id: 'kb1', filename: 'doc.md', content: '# 标题\n旧内容' }) }])
  sled('knowledge_chunks', [{ key: 'kc:kb1:c1', value: JSON.stringify({ id: 'c1', kb_id: 'kb1', file_id: 'doc.md', chunk_index: 0, content: '# 标题', embedding: [0, 0, 128, 63, 0, 0, 0, 64], embedding_provider: 'keyword', embedding_dim: 2, metadata_json: '{"page":1}' }) }])
  sled('zzz_unknown', [{ key: 'u:cli', value: '{"hello":"unknown"}' }])
  w('characters/c1.json', JSON.stringify({ id: 'c1', name: '阿狸', avatarPath: path.join(oldRoot, 'characters', 'avatars', 'c1.png'), tags: [] }, null, 2))
  w('characters/avatars/c1.png', Buffer.from([137, 80, 78, 71, 1, 2, 3, 4]))
  w('knowledge/kb1/doc.md', '# 标题\n磁盘新内容')
  w('generated/cat.png', Buffer.from([137, 80, 78, 71, 9, 9]))
  w('tavern/tv1.json', JSON.stringify({ id: 'tv1', character_id: 'c1', character_name: '阿狸', title: '酒馆会', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:01:00.000Z', messages: [
    { id: 'tm1', role: 'user', content: '嗨', timestamp: '2026-01-01T00:00:00.000Z' },
    { id: 'tm2', role: 'assistant', content: '版本B', timestamp: '2026-01-01T00:00:01.000Z', model: '阿狸', variants: ['版本A', '版本B'], variantIndex: 1, translation: 'Version B' },
  ] }))
  w('simulation/sm1.json', JSON.stringify({ id: 'sm1', title: '推演', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:01.000Z', type: 'story', stateMode: 'text', pacing: 'turn', stateUpdate: 'every', autoRounds: 2, setup: '世界', worldState: '平静', stateTable: {}, timeLabel: '第1天', timeline: [], messages: [
    { id: 's1', role: 'user', content: '开始', timestamp: '2026-01-01T00:00:00.000Z' },
    { id: 's2', role: 'assistant', content: '世界开始运转。', timestamp: '2026-01-01T00:00:01.000Z', model: 'local-echo' },
  ] }))
  w('lorebooks/lb1.json', JSON.stringify({ name: '世界书1', entries: [{ keys: ['龙'], content: '龙很危险' }] }))
  w('lorebook.json', JSON.stringify({ name: '全局书', entries: [] }))
  w('plugins/p1/manifest.json', JSON.stringify({ schemaVersion: 2, id: 'p1', name: '插件1', version: '1.0.0', entry: 'index.js', permissions: ['notify'] }))
  w('plugins/p1/index.js', 'export const x = 1\n')
  w('reports/perf/r1.json', JSON.stringify({ kind: 'perf', ms: 12 }))
  w('app_mode.txt', 'plugin\n')
  w('exports/e1.json', JSON.stringify({ e: 1 }))
  const files = []
  const walk = (dir, rel = '') => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) walk(p, r)
      else files.push({ path: r, size: statSync(p).size, sha256: sha(readFileSync(p)), copiedTo: null })
    }
  }
  walk(oldRoot)
  const staging = path.join(v6, 'migration', 'staging')
  writeFileSync(path.join(staging, 'files-manifest.json'), JSON.stringify({ v: 1, entries: files }))
  mkdirSync(path.join(staging, 'adapters'), { recursive: true })
  writeFileSync(path.join(staging, 'adapters', 'preset-x.json'), JSON.stringify({ id: 'preset-x', name: 'X 适配器', mode: 'simple', api_url: 'https://api.example.com/v1', api_key_encrypted: '@@secret:MYCHAT_TPL_PRESET-X', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' }))
  writeFileSync(path.join(staging, 'secrets-index.json'), JSON.stringify({ v: 1, secretPrefix: '@@secret:', entries: [
    { ref: 'MYCHAT_MODEL_MC_LOCAL-ECHO-000001', k: 'model-key', src: 'models:m:local-echo', status: 'ok' },
    { ref: 'MYCHAT_SETTING_DEEPL_KEY', k: 'setting', src: 'settings:s:deepl_key', status: 'ok' },
    { ref: 'MYCHAT_MCP_3F2A_TOKEN', k: 'mcp-env', src: 'mcp_servers:ms:3f2a#env.TOKEN', status: 'ok' },
    { ref: 'MYCHAT_TPL_PRESET-X', k: 'template-key', src: 'adapters:preset-x.json', status: 'locked' },
  ], counts: { ok: 3, locked: 1 } }))
  const ls = (entries) => writeFileSync(path.join(staging, 'localstorage.json'), JSON.stringify({ v: 1, entries }, null, 1))
  ls([
    { key: 'theme', value: 'dark' }, { key: 'locale', value: 'zh-CN' }, { key: 'fav_convs', value: '["conv-min-1"]' }, { key: 'arc_convs', value: '[]' },
    { key: 'chat_projects', value: '{"conv-min-1":"项目甲","conv-ghost":"孤儿项目"}' }, { key: 'conv_active_work', value: 'conv-min-1' }, { key: 'conv_kb:conv-min-1', value: '["kb1"]' },
    { key: 'quick_replies', value: '[{"id":"qr1","name":"掷骰","template":"[roll D100]"}]' }, { key: 'prompt_chains', value: '[{"id":"pc1","name":"链","description":"","steps":["a","b"]}]' },
    { key: 'kb_meta', value: '{"kb1":{"source_type":"local","verified":true}}' },
    { key: 'games_scores_v1', value: '{"g1":{"best":10,"plays":2,"updatedAt":1700000000000}}' }, { key: 'games_saves_v1', value: '{"g1":{"level":3}}' }, { key: 'games_keybinds_v1', value: '{"g1":{"jump":["Space"]}}' },
    { key: 'sim_defaults', value: '{"type":"story"}' }, { key: 'app_plugins_enabled_v1', value: '{"p1":true}' },
    { key: 'app_plugin_storage_v1:p1:count', value: '5' }, { key: 'plugin_setting:p1:mode', value: 'fast' },
    { key: 'plugin_enabled', value: '["builtin-translator","demo"]' }, { key: 'plugin_records_v1', value: '[]' }, { key: 'fetched_models_cache', value: '{}' }, { key: 'mystery_key', value: 'x' },
  ])
  writeFileSync(path.join(v6, 'migration', 'state.json'), JSON.stringify({ v: 1, runId: 'run-test-1', phase: 'dumped', inputFingerprint: 'rust-fp-1' }))
  return { oldRoot, v6, staging, ls }
}

function entityMap(report) {
  return Object.fromEntries(report.entities.map(e => [e.entity, e]))
}

test('convert → report, domains, sessions, files; then independent verify; then idempotent re-run', { skip, timeout: 180_000 }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'w4b-e2e-'))
  try {
    const fx = buildFixture(root)
    const env = { MYCHAT_RUN_ID: 'run-test-1' }
    const r1 = runCli(harness, ['--phase', 'convert', '--old-root', fx.oldRoot, '--new-root', fx.v6], { env })
    assert.equal(r1.status, 0, r1.stderr + r1.stdout)
    assert.equal(r1.result?.ok, true)
    assert.equal(r1.result?.phase, 'convert')
    assert.equal(r1.result?.status, 'complete')
    for (const line of r1.lines) {
      const obj = JSON.parse(line)
      assert.ok(obj.type === 'progress' || obj.type === 'result', obj.type)
    }
    const reportPath = path.join(fx.v6, 'migration', 'report.json')
    assert.equal(r1.result.reportPath, reportPath)
    const report = JSON.parse(readFileSync(reportPath, 'utf8'))
    assert.equal(report.v, 1)
    assert.equal(report.status, 'complete')
    assert.equal(report.runId, 'run-test-1')
    assert.deepEqual(report.failures, [])
    assert.equal(report.secrets.plaintextLeaks, 0)
    assert.equal(report.secrets.entries, 3)
    assert.deepEqual(report.secrets.locked, [{ ref: 'MYCHAT_TPL_PRESET-X', src: 'adapters:preset-x.json' }])
    // the CLI report carries no partial `checks`; the Rust verify merge owns report.checks.{d1..d6}
    assert.equal(report.checks, undefined)
    assert.equal(report.source.appMode, 'plugin')
    assert.equal(report.source.sledSchema, null)
    assert.equal(report.derived.galleryAssets, 1)
    for (const e of report.entities) {
      assert.equal(e.srcCount, e.dstCount + e.rawArchived + e.dropped + (e.failed ?? 0), `${e.entity} coverage`)
      assert.equal(e.roundtripFail, 0, `${e.entity} roundtripFail`)
    }
    const ents = entityMap(report)
    assert.equal(ents.conversations.srcCount, 2)
    assert.equal(ents.conversations.rawArchived, 1)
    assert.equal(ents.messages.rawArchived, 2) // unknown role + orphan conversation
    assert.equal(ents.mcp_permissions.rawArchived, 1)
    assert.equal(ents.adapters.rawArchived, 0)

    // domain records
    const dataDir = path.join(fx.v6, 'dsh-home', 'data')
    // mychat_chat is per-record: <data>/mychat_chat/<table>/<k(key)>.json with {version, record}
    const chatConvFile = path.join(dataDir, 'mychat_chat', 'conversations', 'mc-work-conv-min-1.json')
    const chat = { tables: { conversations: { 'mc-work-conv-min-1': JSON.parse(readFileSync(chatConvFile, 'utf8')).record }, bookmarks: { m2: JSON.parse(readFileSync(path.join(dataDir, 'mychat_chat', 'bookmarks', 'm2.json'), 'utf8')).record } } }
    const convRec = chat.tables.conversations['mc-work-conv-min-1']
    assert.equal(convRec.id, 'mc-work-conv-min-1')
    assert.equal(convRec.legacyId, 'conv-min-1')
    assert.equal(convRec.title, '最小会话')
    assert.equal(convRec.messageCount, 2)
    assert.equal(convRec.agentPreset, 'mychat-work')
    assert.equal(convRec.pinned, true)
    assert.equal(convRec.project, '项目甲')
    assert.ok(chat.tables.bookmarks['m2'].bookmarked === true)
    const models = JSON.parse(readFileSync(path.join(dataDir, 'mychat_models.json'), 'utf8'))
    const modelRec = Object.values(models.tables.models)[0]
    assert.equal(modelRec.credentialRef, 'MYCHAT_MODEL_MC_LOCAL-ECHO-000001')
    assert.equal(modelRec.credentialState, 'ok')
    assert.equal(modelRec.bridge, 'pi-ai-route')
    assert.ok(!JSON.stringify(modelRec).includes('@@secret:'), 'model record must not carry a raw marker')
    const adapters = Object.values(models.tables.legacy_adapters)
    assert.equal(adapters[0].credentialRef, 'MYCHAT_TPL_PRESET-X')
    assert.equal(adapters[0].needsReview, true)
    const settings = JSON.parse(readFileSync(path.join(dataDir, 'mychat_settings.json'), 'utf8'))
    assert.deepEqual(settings.tables.settings['deepl_005Fkey'], { kind: 'secret', ref: 'MYCHAT_SETTING_DEEPL_KEY', present: true })
    assert.equal(settings.tables.settings['personas'].kind, 'moved')
    assert.equal(settings.tables.settings['games_005Fwindow_005Fmode'].kind, 'moved')
    const content = JSON.stringify([chat, models, settings])
    assert.ok(!content.includes('"ENC:'), 'no old ciphertext in domains')
    const legacy = readFileSync(path.join(dataDir, 'mychat_legacy', 'records', readdirSync(path.join(dataDir, 'mychat_legacy', 'records')).find(n => n.includes('zzz_005Funknown')) || 'none'), 'utf8')
    const legacyRec = JSON.parse(legacy).record
    assert.equal(legacyRec.ns, 'sled')
    assert.ok(legacyRec.key.includes('zzz_unknown/u:cli'))

    // sessions: zstd v4 logs exist for the three families, grouped under the standard workspace cwd
    // (dsh-session-persistence-jsonl projectKey(<v6>/workspace)); no _no-cwd group is produced.
    const sessionsDir = path.join(fx.v6, 'dsh-home', 'sessions', projectKey(path.join(fx.v6, 'workspace')))
    assert.equal(existsSync(path.join(fx.v6, 'dsh-home', 'sessions', '_no-cwd')), false, 'no sessions/_no-cwd for migrated sessions')
    for (const id of ['mc-work-conv-min-1', 'mc-tavern-tv1', 'mc-sim-sm1']) {
      assert.ok(existsSync(path.join(sessionsDir, id, 'session.v4.jsonl.zstd')), id)
    }
    // character avatarPath projected under v6/files
    const card = JSON.parse(readFileSync(path.join(fx.v6, 'files', 'characters', 'c1.json'), 'utf8'))
    assert.ok(card.avatarPath.startsWith(path.join(fx.v6, 'files', 'characters', 'avatars')))
    assert.ok(existsSync(card.avatarPath))
    // no credentials-ish file anywhere under v6
    const walk = (dir, rel = '') => readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(dir, e.name), `${rel}${e.name}/`) : [`${rel}${e.name}`]))
    assert.deepEqual(walk(fx.v6).filter(p => /credentials/i.test(p)), [])
    // ledger files exist and never carry markers/ciphertext
    for (const name of ['domains', 'sessions', 'files']) {
      const text = readFileSync(path.join(fx.v6, 'migration', 'ledger', `${name}.jsonl`), 'utf8')
      assert.ok(!/ENC:|enc:v1:|@@secret:/.test(text), `${name} ledger leak-free`)
    }

    // ── independent verify: ok, and report.json bytes unchanged ─────────────
    const reportBefore = readFileSync(reportPath)
    const v = runCli(harness, ['--phase', 'verify', '--old-root', fx.oldRoot, '--new-root', fx.v6], { env })
    assert.equal(v.status, 0, v.stderr + v.stdout)
    assert.equal(v.result?.phase, 'verify')
    assert.equal(v.result?.ok, true)
    assert.equal(v.result?.status, 'ok')
    assert.ok(readFileSync(reportPath).equals(reportBefore), 'verify must not modify report.json')
    const verifyDoc = JSON.parse(readFileSync(path.join(fx.v6, 'migration', 'verify-node.json'), 'utf8'))
    assert.equal(verifyDoc.v, 1)
    assert.equal(verifyDoc.status, 'ok')
    assert.deepEqual(verifyDoc.failures, [])
    assert.equal(verifyDoc.checks.d2.ok, true)
    assert.ok(verifyDoc.checks.d2.checked > 0)
    assert.equal(verifyDoc.checks.d4.ok, true)
    assert.equal(verifyDoc.derived.galleryAssets, 1)
    for (const e of verifyDoc.entities) {
      assert.equal(e.srcCount, e.dstCount + e.rawArchived + e.dropped, `${e.entity} verify coverage`)
    }

    // ── idempotent re-run: nothing written, every entity skipped == srcCount ─
    const r2 = runCli(harness, ['--phase', 'convert', '--old-root', fx.oldRoot, '--new-root', fx.v6], { env })
    assert.equal(r2.status, 0, r2.stderr)
    const report2 = JSON.parse(readFileSync(reportPath, 'utf8'))
    assert.equal(report2.status, 'complete')
    assert.deepEqual(report2.failures, [])
    for (const e of report2.entities) assert.equal(e.skipped, e.srcCount, `${e.entity} skipped`)
    const v2 = runCli(harness, ['--phase', 'verify', '--old-root', fx.oldRoot, '--new-root', fx.v6], { env })
    assert.equal(v2.status, 0, v2.stderr)

    // ── fingerprint drift: refuse without --force, prior report intact; --force proceeds ─
    const lsFile = path.join(fx.staging, 'localstorage.json')
    const entries = JSON.parse(readFileSync(lsFile, 'utf8')).entries.map(e => (e.key === 'theme' ? { ...e, value: 'light' } : e))
    entries.push({ key: 'late_key', value: 'late' })
    writeFileSync(lsFile, JSON.stringify({ v: 1, entries }))
    const reportBeforeDrift = readFileSync(reportPath)
    const r3 = runCli(harness, ['--phase', 'convert', '--old-root', fx.oldRoot, '--new-root', fx.v6], { env })
    assert.notEqual(r3.status, 0)
    assert.equal(r3.result?.ok, false)
    assert.match(JSON.stringify(r3.result?.error ?? {}), /fingerprint/i)
    assert.ok(readFileSync(reportPath).equals(reportBeforeDrift), 'refused run must not overwrite report.json')
    const r4 = runCli(harness, ['--phase', 'convert', '--old-root', fx.oldRoot, '--new-root', fx.v6, '--force'], { env })
    assert.equal(r4.status, 0, r4.stderr)
    assert.equal(r4.result?.status, 'complete')
    const prefs = JSON.parse(readFileSync(path.join(dataDir, 'mychat_prefs.json'), 'utf8'))
    assert.equal(prefs.tables.prefs.theme.value, 'light')
    const legacyDir = path.join(dataDir, 'mychat_legacy', 'records')
    const lateKeyRaw = readdirSync(legacyDir).some(name => JSON.parse(readFileSync(path.join(legacyDir, name), 'utf8')).record?.key === 'late_key')
    assert.ok(lateKeyRaw, 'late localStorage key must be raw-archived')
    const v3 = runCli(harness, ['--phase', 'verify', '--old-root', fx.oldRoot, '--new-root', fx.v6], { env })
    assert.equal(v3.status, 0, v3.stderr)
  } finally {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort on Windows locks */
    }
  }
})

test('argument and input guards: DSH_HOME outside <v6>/dsh-home and missing staging fail without writing', { skip }, () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'w4b-guards-'))
  try {
    const fx = buildFixture(root)
    const foreign = path.join(root, 'foreign-dsh')
    const r1 = runCli(harness, ['--phase', 'convert', '--old-root', fx.oldRoot, '--new-root', fx.v6], { env: { DSH_HOME: foreign } })
    assert.notEqual(r1.status, 0)
    assert.match(JSON.stringify(r1.result?.error ?? {}), /DSH_HOME/)
    assert.ok(!existsSync(foreign), 'foreign DSH_HOME must not be created')
    assert.ok(!existsSync(path.join(fx.v6, 'dsh-home')), 'no v6 data on refused DSH_HOME')

    const emptyV6 = path.join(root, 'empty-v6')
    const r2 = runCli(harness, ['--phase', 'convert', '--old-root', fx.oldRoot, '--new-root', emptyV6])
    assert.notEqual(r2.status, 0)
    assert.match(JSON.stringify(r2.result?.error ?? {}), /staging/i)
    assert.ok(!existsSync(path.join(emptyV6, 'dsh-home', 'data')), 'no domains without staging')

    const r3 = runCli(harness, ['--phase', 'bogus', '--old-root', fx.oldRoot, '--new-root', fx.v6])
    assert.notEqual(r3.status, 0)
    assert.equal(r3.result?.error?.code, 'args')
  } finally {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort */
    }
  }
})

test('forced re-run keeps the kernel-providers tables (routes/defaults/auxiliary/runtime) already stored in mychat_models', { skip, timeout: 120_000 }, () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'w4b-e2e-models-'))
  try {
    const fx = buildFixture(root)
    const env = { MYCHAT_RUN_ID: 'run-test-1' }
    const r1 = runCli(harness, ['--phase', 'convert', '--old-root', fx.oldRoot, '--new-root', fx.v6], { env })
    assert.equal(r1.status, 0, r1.stderr)
    // W5-A kernel-providers writes its four tables into the same mychat_models domain
    const modelsFile = path.join(fx.v6, 'dsh-home', 'data', 'mychat_models.json')
    const doc = JSON.parse(readFileSync(modelsFile, 'utf8'))
    doc.tables.routes = { openai: { routeId: 'openai', api: 'openai-responses', baseURL: 'https://api.openai.com/v1', models: [{ id: 'gpt-4o' }], credentialRef: 'MYCHAT_MODEL_OPENAI' } }
    doc.tables.defaults = { default: { provider: 'openai', model: 'gpt-4o' } }
    doc.tables.auxiliary = { 'session-title': { provider: 'openai', model: 'gpt-4o-mini' } }
    doc.tables.runtime = { runtime: { llamaPort: 8143 } }
    writeFileSync(modelsFile, JSON.stringify(doc, null, 2) + '\n')
    // change the migrated staging so a forced re-run actually rewrites the models table
    const modelsTree = path.join(fx.staging, 'sled', 'models.jsonl')
    const lines = readFileSync(modelsTree, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    const rec = JSON.parse(lines[0].value)
    rec.params_json = '{"temperature":0.2}'
    lines[0].value = JSON.stringify(rec)
    writeFileSync(modelsTree, lines.map(l => JSON.stringify(l)).join('\n') + '\n')
    const r2 = runCli(harness, ['--phase', 'convert', '--old-root', fx.oldRoot, '--new-root', fx.v6, '--force'], { env })
    assert.equal(r2.status, 0, r2.stderr + r2.stdout)
    assert.equal(r2.result?.status, 'complete')
    const after = JSON.parse(readFileSync(modelsFile, 'utf8'))
    const migrated = Object.values(after.tables.models)[0]
    assert.equal(migrated.params.temperature, 0.2, 'the re-run did rewrite the migrated models table')
    assert.deepEqual(after.tables.routes.openai, doc.tables.routes.openai, 'routes preserved verbatim')
    assert.deepEqual(after.tables.defaults.default, doc.tables.defaults.default, 'defaults preserved')
    assert.deepEqual(after.tables.auxiliary['session-title'], doc.tables.auxiliary['session-title'], 'auxiliary preserved')
    assert.deepEqual(after.tables.runtime.runtime, doc.tables.runtime.runtime, 'runtime preserved')
    const v = runCli(harness, ['--phase', 'verify', '--old-root', fx.oldRoot, '--new-root', fx.v6], { env })
    assert.equal(v.status, 0, v.stderr + v.stdout)
  } finally {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort */
    }
  }
})

test('verify and idempotent convert pass with v3 plugin rows present in mychat_plugins (records preserved)', { skip, timeout: 120_000 }, () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'w4b-e2e-plugins-v3-'))
  try {
    const fx = buildFixture(root)
    const env = { MYCHAT_RUN_ID: 'run-test-1' }
    const r1 = runCli(harness, ['--phase', 'convert', '--old-root', fx.oldRoot, '--new-root', fx.v6], { env })
    assert.equal(r1.status, 0, r1.stderr)
    const pluginsFile = path.join(fx.v6, 'dsh-home', 'data', 'mychat_plugins.json')
    const doc = JSON.parse(readFileSync(pluginsFile, 'utf8'))
    const v3Row = { id: 'com.example.sandbox', source: 'v3', enabled: true, manifest: { schemaVersion: 3, id: 'com.example.sandbox' }, entry: 'ui/index.html', dir: 'plugins/com.example.sandbox', permissions: ['ui:notify'], legacy: {}, installedAt: '2026-03-01T00:00:00.000Z' }
    doc.tables.plugins['com.example.sandbox'] = v3Row
    writeFileSync(pluginsFile, JSON.stringify(doc, null, 2) + '\n')
    // verify must accept the mixed table
    const v = runCli(harness, ['--phase', 'verify', '--old-root', fx.oldRoot, '--new-root', fx.v6], { env })
    assert.equal(v.status, 0, v.stderr + v.stdout)
    assert.equal(v.result?.status, 'ok', JSON.stringify(v.result))
    const verifyDoc = JSON.parse(readFileSync(path.join(fx.v6, 'migration', 'verify-node.json'), 'utf8'))
    assert.deepEqual(verifyDoc.failures, [])
    // an idempotent convert re-run keeps the v3 row verbatim
    const r2 = runCli(harness, ['--phase', 'convert', '--old-root', fx.oldRoot, '--new-root', fx.v6], { env })
    assert.equal(r2.status, 0, r2.stderr + r2.stdout)
    assert.equal(r2.result?.status, 'complete')
    const after = JSON.parse(readFileSync(pluginsFile, 'utf8'))
    assert.deepEqual(after.tables.plugins['com.example.sandbox'], v3Row, 'v3 plugin row preserved by re-run')
    assert.ok(after.tables.plugins.p1, 'migrated v2 row still present')
  } finally {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort */
    }
  }
})

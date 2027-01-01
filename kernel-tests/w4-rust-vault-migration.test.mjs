#!/usr/bin/env node
/**
 * kernel-tests/w4-rust-vault-migration.test.mjs — W4-A Rust 侧黑盒测试（DPAPI vault / sled 脱敏 dump /
 * 文件清单+拷贝 / adapters 明文入 vault / localStorage 登记 / 回滚 / 旧根只读）。
 *
 * 驱动方式：直接执行 Rust lib 测试二进制里的 `w4_harness_entry`（cfg(test) 的非 GUI 入口，
 * src-tauri/src/legacy_migration/harness.rs），通过环境变量注入临时旧根/新根；不启动 GUI、
 * 不触碰真机 %APPDATA%\com.my-chat 与 ~/.dsh（全部用 os.tmpdir() 合成数据）。
 * 不需要 W4-B 的 kernel-migrate CLI（只跑 Rust 侧的 preflight/dump/collect/register_ls/vault/rollback）。
 *
 * 约定见上：环境变量含代理时一律剔除；测试二进制缺失或落后于 src-tauri/src/*.rs 时先
 * `cargo test --lib --no-run` 增量构建。
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC_DIR = path.join(ROOT, 'src-tauri', 'src')
const DEPS_DIR = path.join(ROOT, 'src-tauri', 'target', 'debug', 'deps')
const EXE_NAMES = process.platform === 'win32' ? ['cargo.exe', 'cargo'] : ['cargo']

function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra }
  for (const key of [
    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'grpc_proxy',
    'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL',
  ]) delete env[key]
  return env
}

function newestMtime(dir, filter) {
  let newest = 0
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (!filter || filter(e.name)) newest = Math.max(newest, statSync(p).mtimeMs)
    }
  }
  walk(dir)
  return newest
}

function findCargo() {
  const home = os.homedir()
  const candidates = [process.env.CARGO, path.join(home, '.cargo', 'bin', 'cargo.exe'), path.join(home, '.cargo', 'bin', 'cargo')]
    .filter(Boolean)
  for (const c of candidates) if (existsSync(c)) return c
  return EXE_NAMES[0]
}

function findTestBinary() {
  if (!existsSync(DEPS_DIR)) return null
  const exes = readdirSync(DEPS_DIR)
    .filter((n) => /^my_chat_lib-[0-9a-f]+\.exe$/.test(n) || /^my_chat_lib-[0-9a-f]+$/.test(n))
    .map((n) => path.join(DEPS_DIR, n))
  if (exes.length === 0) return null
  exes.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  return exes[0]
}

let cachedExe = null
function rustTestBinary() {
  if (cachedExe) return cachedExe
  const newestSrc = Math.max(newestMtime(SRC_DIR, (n) => n.endsWith('.rs')), statSync(path.join(ROOT, 'src-tauri', 'Cargo.toml')).mtimeMs)
  let exe = findTestBinary()
  if (!exe || statSync(exe).mtimeMs < newestSrc) {
    const r = spawnSync(findCargo(), ['test', '--lib', '--no-run', '--manifest-path', path.join(ROOT, 'src-tauri', 'Cargo.toml')], {
      cwd: ROOT, env: cleanEnv(), encoding: 'utf8', timeout: 600_000,
    })
    if (r.status !== 0) {
      throw new Error(`cargo test --lib --no-run failed (exit ${r.status}):\n${(r.stderr || r.stdout || '').slice(-2000)}`)
    }
    exe = findTestBinary()
  }
  if (!exe) throw new Error('my_chat_lib test binary not found under src-tauri/target/debug/deps')
  cachedExe = exe
  return exe
}

function runHarness(extraEnv) {
  const exe = rustTestBinary()
  const r = spawnSync(exe, ['w4_harness_entry', '--nocapture', '--test-threads=1'], {
    cwd: ROOT, env: cleanEnv(extraEnv), encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024,
  })
  if (r.error) throw r.error
  // libtest 会把测试名与输出拼在同一行（`test legacy_migration::harness::w4_harness_entry ... MYCHAT_HARNESS_RESULT {…}`），
  // 所以在整段 stdout 里找标记，取到该行行尾。
  const marker = 'MYCHAT_HARNESS_RESULT '
  const stdout = r.stdout || ''
  const at = stdout.indexOf(marker)
  if (at < 0) {
    throw new Error(`no MYCHAT_HARNESS_RESULT marker (exit ${r.status})\nstdout:\n${stdout.slice(-1500)}\nstderr:\n${(r.stderr || '').slice(-1500)}`)
  }
  const rest = stdout.slice(at + marker.length)
  const line = rest.split(/\r?\n/, 1)[0]
  return JSON.parse(line)
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex')

function walkFiles(dir, base = dir, out = []) {
  if (!existsSync(dir)) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkFiles(p, base, out)
    else if (e.isFile()) out.push(path.relative(base, p).split(path.sep).join('/'))
  }
  return out.sort()
}

/** 旧根全部普通文件（排除新根 v6 / v6.rolledback-*）：相对路径 → sha256。 */
function hashOldRoot(oldRoot) {
  const out = {}
  for (const rel of walkFiles(oldRoot)) {
    const top = rel.split('/')[0]
    if (top === 'v6' || top.startsWith('v6.')) continue
    out[rel] = sha256(readFileSync(path.join(oldRoot, rel)))
  }
  return out
}

function makeFixture(plain) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'my-chat-w4-rust-'))
  const oldRoot = path.join(base, 'com.my-chat')
  const v6 = path.join(oldRoot, 'v6')
  mkdirSync(oldRoot, { recursive: true })

  // DPAPI 密文现造（harness dpapi_protect）
  const ctOf = (s) => {
    const r = runHarness({ MYCHAT_W4_HARNESS: 'dpapi_protect', MYCHAT_HARNESS_PLAIN_B64: Buffer.from(s, 'utf8').toString('base64'), MYCHAT_OLD_ROOT: oldRoot })
    assert.equal(r.ok, true, JSON.stringify(r))
    return r.result.ct
  }
  const modelCt = ctOf(plain.model)
  const settingCt = ctOf(plain.setting)
  const mcpCt = ctOf(plain.mcp)

  // ── sled 种子（raw 旧键/值 JSON 文本）──
  const sledDir = path.join(base, 'sled-seed')
  mkdirSync(sledDir, { recursive: true })
  const seed = {
    models: [
      { key: 'm:DeepSeek', value: JSON.stringify({ name: 'DeepSeek', provider: 'deepseek', api_url: 'https://api.deepseek.com', api_key_encrypted: `ENC:${modelCt}`, model: 'deepseek-chat', params_json: '{"temperature":0.7}' }) },
      { key: 'm:Local', value: JSON.stringify({ name: 'Local', provider: 'llama', api_url: 'http://127.0.0.1:8080', api_key_encrypted: '', model: 'qwen', params_json: '{}' }) },
    ],
    settings: [
      { key: 's:search_tavily_key', value: `ENC:${settingCt}` },
      { key: 's:theme', value: 'dark' },
      { key: 's:webdav_password', value: plain.webdav },
      { key: 's:deepl_key', value: 'ENC:@@@not-valid-base64@@@' },
      { key: 's:active_model', value: 'DeepSeek' },
    ],
    mcp_servers: [
      { key: 'ms:3f2a', value: JSON.stringify({ id: '3f2a', name: 'my mcp', command: 'npx', args: ['-y', 'srv'], env: { TOKEN: `enc:v1:${mcpCt}`, EMPTY: '' }, enabled: true, created_at: '2026-01-01T00:00:00Z' }) },
    ],
    conversations: [
      { key: 'c:c1', value: JSON.stringify({ id: 'c1', title: '会话一', model_name: 'DeepSeek', system_prompt: 'sys', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', work_mode: 'work' }) },
    ],
    messages: [
      { key: 'm:c1:m1', value: JSON.stringify({ id: 'm1', conv_id: 'c1', role: 'user', content: '你好', timestamp: '2026-01-01T00:00:01Z', token_count: 2, seq: 0 }) },
      { key: 'm:c1:m2', value: JSON.stringify({ id: 'm2', conv_id: 'c1', role: 'assistant', content: '你好！', timestamp: '2026-01-01T00:00:02Z', token_count: 3, seq: 1 }) },
    ],
    db_meta: [{ key: 'meta:version', value: '3' }],
    zzz_unknown: [{ key: 'u:1', value: '{"note":"unknown tree stays raw"}' }],
  }
  const rawValues = {}
  for (const [tree, rows] of Object.entries(seed)) {
    writeFileSync(path.join(sledDir, `${tree}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
    for (const r of rows) rawValues[`${tree}/${r.key}`] = r.value
  }

  // ── 文件实体 ──
  const put = (rel, content) => {
    const p = path.join(oldRoot, ...rel.split('/'))
    mkdirSync(path.dirname(p), { recursive: true })
    writeFileSync(p, content)
  }
  const card = JSON.stringify({ id: 'c1', name: 'Card', avatarPath: 'C:\\old\\characters\\avatars\\c1.png' })
  const avatar = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
  put('characters/c1.json', card)
  put('characters/avatars/c1.png', avatar)
  put('presets/p1.json', '{"id":"p1","name":"Preset"}')
  put('knowledge/kb1/doc.txt', '知识原文')
  put('tavern/t1.json', '{"id":"t1","messages":[]}')
  put('lorebooks/lb1.json', '{"id":"lb1"}')
  put('lorebook.json', '{"entries":[]}')
  put('reports/baseline/1.json', '{"ok":true}')
  put('protection/status.json', '{"ok":true}')
  put('plugin-mode/pending/p.json', '{}')
  put('app_mode.txt', 'normal')
  put('startup.marker', '1')
  put('adapters/my-adapter.1.json', JSON.stringify({ id: 'my-adapter.1', name: 'My Adapter', mode: 'simple', api_url: 'https://api.example.invalid/v1', api_key_encrypted: plain.adapter }))
  put('updates/setup.exe', 'old-update-binary')
  put('components/llama/llama-server.exe', 'MZ-binary')
  put('schema_version.txt', '3')
  put('chat_errors.log', 'log line')

  const lsFile = path.join(base, 'ls.json')
  writeFileSync(lsFile, JSON.stringify([
    { key: 'theme', value: 'dark' },
    { key: 'fav_convs', value: '["c1"]' },
    { key: 'games_scores_v1', value: '{"snake":{"best":5}}' },
  ]))
  return { base, oldRoot, v6, sledDir, lsFile }
}

test('W4 rust vault + migration: frozen contract is present in source', () => {
  const hostRpc = readFileSync(path.join(SRC_DIR, 'host_rpc.rs'), 'utf8')
  for (const m of ['vault.resolve', 'vault.describe', 'vault.set', 'vault.unset', 'vault.list', 'vault.record.get', 'vault.record.list', 'vault.record.put', 'vault.record.delete']) {
    assert.ok(hostRpc.includes(`"${m}"`), `host_rpc.rs missing vault method ${m}`)
  }
  for (const fn of ['components.status', 'components.install', 'components.start', 'components.stop', 'voice.transcribe', 'tts.speak', 'notify', 'llama.status', 'sd.status']) {
    assert.ok(hostRpc.includes(`"${fn}"`), `host_rpc.rs missing host.call whitelist fn ${fn}`)
  }
  const secrets = readFileSync(path.join(SRC_DIR, 'secrets.rs'), 'utf8')
  for (const cmd of ['pub fn secrets_set', 'pub fn secrets_unset', 'pub fn secrets_list_ids', 'pub fn secrets_describe']) {
    assert.ok(secrets.includes(cmd), `secrets.rs missing ${cmd}`)
  }
  assert.ok(!/pub fn vault_resolve/.test(secrets), 'vault.resolve must not be a Tauri command')
  const lib = readFileSync(path.join(SRC_DIR, 'lib.rs'), 'utf8')
  for (const cmd of ['secrets_set', 'secrets_unset', 'secrets_list_ids', 'secrets_describe', 'v6_preflight', 'v6_dump_sled', 'v6_collect_files', 'v6_register_ls', 'v6_run', 'v6_verify', 'v6_rollback']) {
    assert.ok(lib.includes(cmd), `lib.rs generate_handler missing ${cmd}`)
  }
  const migrate = readFileSync(path.join(SRC_DIR, 'commands', 'migrate.rs'), 'utf8')
  for (const name of ['v6_preflight', 'v6_dump_sled', 'v6_collect_files', 'v6_register_ls', 'v6_run', 'v6_verify', 'v6_rollback']) {
    assert.ok(migrate.includes(`pub async fn ${name}`), `commands/migrate.rs missing ${name}`)
  }
  const mod = readFileSync(path.join(SRC_DIR, 'legacy_migration', 'mod.rs'), 'utf8')
  assert.ok(mod.includes('"migration://progress"') && mod.includes('"migration://done"'), 'event names frozen')
  assert.ok(!/\.credentials\.yaml/.test(secrets.replace(/\/\/[^\n]*/g, '')), 'secrets.rs must not reference .credentials.yaml in code')
})

test('W4 rust vault + migration: synthetic old root → preflight/dump/collect/register_ls/vault/rollback', () => {
  const plain = {
    model: 'sk-w4-model-secret-111111',
    setting: 'tavily-secret-222222',
    mcp: 'mcp-token-secret-333333',
    webdav: 'legacy-webdav-password-444444',
    adapter: 'adapter-plain-key-555555',
  }
  const fx = makeFixture(plain)
  try {
    // ── 缺旧根 → preflight ok:false，不创建任何目录 ──
    const missing = path.join(fx.base, 'no-such-old-root')
    const preMissing = runHarness({ MYCHAT_W4_HARNESS: 'preflight', MYCHAT_OLD_ROOT: missing })
    assert.equal(preMissing.ok, false)
    assert.equal(preMissing.result.ok, false)
    assert.equal(existsSync(missing), false, 'preflight must not create the old root / v6')

    // ── 空间不足注入 → rust_stage 在 preflight 停住，不创建 v6 数据 ──
    const tiny = runHarness({ MYCHAT_W4_HARNESS: 'rust_stage', MYCHAT_OLD_ROOT: fx.oldRoot, MYCHAT_NEW_ROOT: fx.v6, MYCHAT_HARNESS_FREE_BYTES: '1024' })
    assert.equal(tiny.ok, false, JSON.stringify(tiny).slice(0, 500))
    assert.equal(tiny.result.steps.preflight.spaceOk, false)
    assert.equal(existsSync(fx.v6), false, 'failed preflight must not create v6')

    // ── seed_sled ──
    const seeded = runHarness({ MYCHAT_W4_HARNESS: 'seed_sled', MYCHAT_OLD_ROOT: fx.oldRoot, MYCHAT_HARNESS_SLED_SRC: fx.sledDir })
    assert.equal(seeded.ok, true, JSON.stringify(seeded))
    assert.equal(seeded.result.trees.models, 2)
    assert.equal(seeded.result.trees.messages, 2)
    assert.equal(seeded.result.total, 13)

    const before = hashOldRoot(fx.oldRoot)

    // ── Rust 侧四步（preflight → dump_sled → collect_files → register_ls）──
    const stage = runHarness({
      MYCHAT_W4_HARNESS: 'rust_stage', MYCHAT_OLD_ROOT: fx.oldRoot, MYCHAT_NEW_ROOT: fx.v6, MYCHAT_HARNESS_LS_FILE: fx.lsFile,
    })
    assert.equal(stage.ok, true, JSON.stringify(stage).slice(0, 2000))
    assert.equal(stage.result.phase, 'collected')
    assert.match(stage.result.fingerprint, /^[0-9a-f]{64}$/)
    const { preflight, dump_sled: dump, collect_files: manifest, register_ls: ls } = stage.result.steps
    assert.equal(preflight.ok, true)
    assert.equal(preflight.sled.trees.zzz_unknown, 1)
    assert.deepEqual(preflight.sled.unknownTrees, ['zzz_unknown'])
    assert.equal(preflight.schemaVersion, 3)
    assert.equal(preflight.appMode, 'normal')
    assert.equal(preflight.files.counts.characters.files, 2)
    assert.equal(preflight.dropped.updates.files, 1)
    assert.equal(dump.counts.models, 2)
    assert.equal(dump.redacted.models, 1)
    assert.equal(dump.redacted.settings, 3)
    assert.equal(dump.redacted.mcp_servers, 1)
    assert.equal(ls.count, 3)

    const mig = path.join(fx.v6, 'migration')
    const staging = path.join(mig, 'staging')

    // ── staging/sled 行形态 + 脱敏 ──
    const readTree = (tree) => readFileSync(path.join(staging, 'sled', `${tree}.jsonl`), 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l))
    const models = readTree('models')
    const ds = models.find((l) => l.key === 'm:DeepSeek')
    assert.equal(ds.tree, 'models')
    assert.equal(ds.encoding, 'utf8')
    assert.equal(ds.redacted, true)
    assert.equal(ds.valueSha256, sha256(rawValuesOf(fx, 'models', 'm:DeepSeek')), 'valueSha256 = sha256 of ORIGINAL value')
    const dsVal = JSON.parse(ds.value)
    assert.match(dsVal.api_key_encrypted, /^@@secret:MYCHAT_MODEL_MC_DEEPSEEK_[0-9A-F]{6}$/)
    const local = models.find((l) => l.key === 'm:Local')
    assert.equal(local.redacted, false)
    assert.equal(local.value, rawValuesOf(fx, 'models', 'm:Local'), 'non-secret record must stay byte-identical')
    const settings = readTree('settings')
    const sByKey = (k) => settings.find((l) => l.key === k)
    assert.equal(sByKey('s:search_tavily_key').value, '@@secret:MYCHAT_SETTING_SEARCH_TAVILY_KEY')
    assert.equal(sByKey('s:webdav_password').value, '@@secret:MYCHAT_SETTING_WEBDAV_PASSWORD')
    assert.equal(sByKey('s:deepl_key').value, '@@secret:MYCHAT_SETTING_DEEPL_KEY')
    assert.equal(sByKey('s:theme').value, 'dark')
    assert.equal(sByKey('s:theme').redacted, false)
    const mcp = readTree('mcp_servers')[0]
    const mcpVal = JSON.parse(mcp.value)
    assert.equal(mcpVal.env.TOKEN, '@@secret:MYCHAT_MCP_3F2A_TOKEN')
    assert.equal(mcpVal.env.EMPTY, '')
    const unknown = readTree('zzz_unknown')[0]
    assert.equal(unknown.redacted, false)
    assert.equal(unknown.value, rawValuesOf(fx, 'zzz_unknown', 'u:1'))

    // ── 泄漏扫描：staging 全目录不得含明文 / ENC: / enc:v1: ──
    const stagingFiles = walkFiles(staging)
    assert.ok(stagingFiles.some((f) => f.startsWith('sled/')) && stagingFiles.includes('files-manifest.json') && stagingFiles.includes('localstorage.json') && stagingFiles.includes('secrets-index.json'))
    const needles = [...Object.values(plain), 'ENC:', 'enc:v1:']
    for (const rel of stagingFiles) {
      const buf = readFileSync(path.join(staging, ...rel.split('/')))
      for (const needle of needles) {
        assert.equal(buf.includes(Buffer.from(needle, 'utf8')), false, `staging/${rel} leaks ${needle.startsWith('sk-') || needle.includes('secret') || needle.includes('password') || needle.includes('plain-key') ? '<plaintext>' : needle}`)
      }
    }

    // ── secrets-index ──
    const sidx = JSON.parse(readFileSync(path.join(staging, 'secrets-index.json'), 'utf8'))
    assert.equal(sidx.secretPrefix, '@@secret:')
    assert.equal(sidx.counts.ok, 5) // model + tavily + webdav + mcp + adapter
    assert.equal(sidx.counts.locked, 1) // deepl_key（坏 base64）
    const lockedEntry = sidx.entries.find((e) => e.status === 'locked')
    assert.deepEqual({ ref: lockedEntry.ref, src: lockedEntry.src }, { ref: 'MYCHAT_SETTING_DEEPL_KEY', src: 'settings:s:deepl_key' })
    assert.ok(sidx.entries.some((e) => e.ref === 'MYCHAT_TPL_MY_ADAPTER_1' && e.k === 'template-key' && e.status === 'ok'))

    // ── vault（只列名，不含值）──
    const vl = runHarness({ MYCHAT_W4_HARNESS: 'vault_list', MYCHAT_OLD_ROOT: fx.oldRoot, MYCHAT_NEW_ROOT: fx.v6 })
    assert.equal(vl.ok, true)
    assert.equal(vl.result.hasVaultFile, true)
    const refs = vl.result.entries.map((e) => e.ref)
    for (const expect of [dsVal.api_key_encrypted.slice('@@secret:'.length), 'MYCHAT_SETTING_SEARCH_TAVILY_KEY', 'MYCHAT_SETTING_WEBDAV_PASSWORD', 'MYCHAT_MCP_3F2A_TOKEN', 'MYCHAT_TPL_MY_ADAPTER_1']) {
      assert.ok(refs.includes(expect), `vault missing ${expect}: ${refs.join(',')}`)
    }
    assert.ok(!refs.includes('MYCHAT_SETTING_DEEPL_KEY'), 'locked entry must not be stored in vault')
    assert.equal(refs.length, 5)
    const vaultRaw = readFileSync(path.join(fx.v6, 'secrets', 'vault.json'))
    for (const v of Object.values(plain)) assert.equal(vaultRaw.includes(Buffer.from(v, 'utf8')), false, 'vault.json must not contain plaintext')

    // ── 文件库拷贝 + 清单 ──
    const entries = manifest.entries
    const byPath = (p) => entries.find((e) => e.path === p)
    for (const rel of ['characters/c1.json', 'characters/avatars/c1.png', 'presets/p1.json']) {
      assert.equal(byPath(rel).copiedTo, `files/${rel}`)
      const src = readFileSync(path.join(fx.oldRoot, ...rel.split('/')))
      const dst = readFileSync(path.join(fx.v6, 'files', ...rel.split('/')))
      assert.equal(sha256(dst), sha256(src), `copy mismatch ${rel}`)
      assert.equal(byPath(rel).sha256, sha256(src))
    }
    assert.equal(byPath('knowledge/kb1/doc.txt').copiedTo, undefined)
    assert.equal(byPath('adapters/my-adapter.1.json').redactedCopy, 'staging/adapters/my-adapter.1.json')
    assert.equal(byPath('app_mode.txt').entity, 'app_mode')
    assert.ok(!entries.some((e) => e.path.startsWith('components/') || e.path.startsWith('updates/') || e.path === 'schema_version.txt'))
    assert.ok(!existsSync(path.join(fx.v6, 'files', 'updates')))
    const redactedAdapter = JSON.parse(readFileSync(path.join(staging, 'adapters', 'my-adapter.1.json'), 'utf8'))
    assert.equal(redactedAdapter.api_key_encrypted, '@@secret:MYCHAT_TPL_MY_ADAPTER_1')
    assert.equal(manifest.dropped.find((d) => d.entity === 'updates').count, 1)

    // ── localstorage.json ──
    const lsDoc = JSON.parse(readFileSync(path.join(staging, 'localstorage.json'), 'utf8'))
    assert.equal(lsDoc.count, 3)
    assert.deepEqual(lsDoc.entries.map((e) => e.key), ['fav_convs', 'games_scores_v1', 'theme'])

    // ── state.json ──
    const state = JSON.parse(readFileSync(path.join(mig, 'state.json'), 'utf8'))
    assert.equal(state.v, 1)
    assert.equal(state.phase, 'collected')
    assert.match(state.runId, /^[0-9a-f-]{36}$/)
    assert.match(state.inputFingerprint, /^[0-9a-f]{64}$/)

    // ── 旧根只读：dump/collect/register_ls/preflight 前后旧根文件逐字节一致（含 sled_db）──
    assert.deepEqual(hashOldRoot(fx.oldRoot), before, 'old root must stay byte-identical')

    // ── rollback（未完成状态）：v6 → v6.rolledback-<ts>，旧根仍不变 ──
    const rb = runHarness({ MYCHAT_W4_HARNESS: 'rollback', MYCHAT_OLD_ROOT: fx.oldRoot, MYCHAT_NEW_ROOT: fx.v6 })
    assert.equal(rb.ok, true, JSON.stringify(rb))
    assert.equal(rb.result.phase, 'rolled_back')
    assert.ok(path.basename(rb.result.rolledBackTo).startsWith('v6.rolledback-'))
    assert.equal(existsSync(fx.v6), false)
    const renamedState = JSON.parse(readFileSync(path.join(rb.result.rolledBackTo, 'migration', 'state.json'), 'utf8'))
    assert.equal(renamedState.phase, 'rolled_back')
    assert.deepEqual(hashOldRoot(fx.oldRoot), before, 'old root must stay byte-identical after rollback')
  } finally {
    rmSync(fx.base, { recursive: true, force: true })
  }
})

/** 重新读原始值（fixture 里 raw 值没有单独暴露，这里由 seed 规则重建）。 */
function rawValuesOf(fx, tree, key) {
  const line = readFileSync(path.join(fx.sledDir, `${tree}.jsonl`), 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l)).find((r) => r.key === key)
  return line.value
}

/**
 * W4-B assembled-kernel black-box test for `@mychat/kernel-migrate` (00-FREEZE C6): runs the
 * shipped CLI (`<kernel>/app/node_modules/@mychat/kernel-migrate/lib/cli.js`) with the bundled
 * Node 24 over a synthetic old root + staging in a temp directory (never real user data), then
 * runs the independent verify phase and an idempotent re-run.
 */
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isAssembled, KERNEL_NODE, KERNEL_DIR } from './lib/kernel.mjs'
import { decodeZstdLines } from '../tests/migration/lib/zstd.mjs'

const assembled = isAssembled()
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
const kernelDir = process.env.MYCHAT_KERNEL_DIR ?? KERNEL_DIR
const cli = path.join(kernelDir, 'app', 'node_modules', '@mychat', 'kernel-migrate', 'lib', 'cli.js')
let workRoot = null

after(() => {
  if (workRoot !== null) {
    try {
      rmSync(workRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort on Windows locks */
    }
  }
})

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
    writeFileSync(path.join(sledDir, `${tree}.jsonl`), lines.map(l => JSON.stringify({ tree, key: l.key, value: l.value, encoding: 'utf8', valueSha256: sha(l.value), redacted: !!l.redacted })).join('\n') + '\n')
  const conv = { id: 'conv-min-1', title: '最小会话', model_name: 'local-echo', system_prompt: '你是助手', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:01:00.000Z', character_id: '', persona_id: '', summary: '', summary_msg_count: 0, work_mode: 'work' }
  sled('conversations', [{ key: 'c:conv-min-1', value: JSON.stringify(conv) }])
  const m1 = { id: 'm1', conv_id: 'conv-min-1', role: 'user', content: '你好', timestamp: '2026-01-01T00:00:00.000Z', token_count: 3, model: '', reasoning: '', seq: 1, error: '', error_kind: '', bookmarked: false }
  const m2 = { id: 'm2', conv_id: 'conv-min-1', role: 'assistant', content: '你好！', timestamp: '2026-01-01T00:00:01.000Z', token_count: 9, model: 'local-echo', reasoning: '', seq: 2, error: '', error_kind: '', bookmarked: false }
  sled('messages', [{ key: 'm:conv-min-1:m1', value: JSON.stringify(m1) }, { key: 'm:conv-min-1:m2', value: JSON.stringify(m2) }])
  sled('models', [{ key: 'm:local-echo', value: JSON.stringify({ name: 'local-echo', provider: 'preset-ollama', api_url: 'http://127.0.0.1:11434/v1', api_key_encrypted: '@@secret:MYCHAT_MODEL_MC_LOCAL-ECHO-000001', model: 'qwen2.5', params_json: '{}' }), redacted: true }])
  sled('settings', [{ key: 's:theme', value: 'dark' }])
  sled('zzz_unknown', [{ key: 'u:cli', value: '{"hello":"unknown"}' }])
  w('characters/c1.json', JSON.stringify({ id: 'c1', name: '阿狸', avatarPath: path.join(oldRoot, 'characters', 'avatars', 'c1.png') }, null, 2))
  w('characters/avatars/c1.png', Buffer.from([137, 80, 78, 71, 1, 2, 3, 4]))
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
  writeFileSync(path.join(staging, 'secrets-index.json'), JSON.stringify({ v: 1, entries: [{ ref: 'MYCHAT_MODEL_MC_LOCAL-ECHO-000001', k: 'model-key', src: 'models:m:local-echo', status: 'ok' }], counts: { ok: 1, locked: 0 } }))
  writeFileSync(path.join(staging, 'localstorage.json'), JSON.stringify({ v: 1, entries: [{ key: 'theme', value: 'dark' }, { key: 'fav_convs', value: '["conv-min-1"]' }] }))
  writeFileSync(path.join(v6, 'migration', 'state.json'), JSON.stringify({ v: 1, runId: 'run-kernel-w4', phase: 'dumped', inputFingerprint: 'rust-fp' }))
  return { oldRoot, v6 }
}

function runCli(args, env = {}) {
  const res = spawnSync(KERNEL_NODE, [cli, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 120_000, windowsHide: true })
  const lines = (res.stdout ?? '').split(/\r?\n/).filter(l => l.trim() !== '')
  let result = null
  const parsed = []
  for (const line of lines) {
    const obj = JSON.parse(line)
    parsed.push(obj)
    if (obj.type === 'result') result = obj
  }
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '', parsed, result }
}

function walkNames(dir, rel = '') {
  if (!existsSync(dir)) return []
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const childRel = rel ? `${rel}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...walkNames(path.join(dir, entry.name), childRel))
    else out.push(childRel)
  }
  return out
}

describe('W4-B kernel-migrate CLI on the assembled kernel', { skip: assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)' }, () => {
  it('converts a synthetic old root into domains + v4 session logs, verify passes, re-run is idempotent', () => {
    assert.ok(existsSync(cli), `assembled CLI missing: ${cli} (run \`node scripts/assemble-kernel.mjs\`)`)
    workRoot = mkdtempSync(path.join(os.tmpdir(), 'mychat-w4-kernel-migrate-'))
    const fx = buildFixture(workRoot)
    const env = { MYCHAT_RUN_ID: 'run-kernel-w4' }
    const r1 = runCli(['--phase', 'convert', '--old-root', fx.oldRoot, '--new-root', fx.v6], env)
    assert.equal(r1.status, 0, `convert failed:\nstdout tail: ${r1.stdout.slice(-800)}\nstderr tail: ${r1.stderr.slice(-1200)}`)
    assert.equal(r1.result?.ok, true)
    assert.equal(r1.result?.status, 'complete')
    assert.equal(r1.parsed.at(-1)?.type, 'result')
    for (const line of r1.parsed) assert.ok(['progress', 'result'].includes(line.type))
    const reportPath = path.join(fx.v6, 'migration', 'report.json')
    assert.equal(r1.result.reportPath, reportPath)
    const report = JSON.parse(readFileSync(reportPath, 'utf8'))
    assert.equal(report.v, 1)
    assert.equal(report.status, 'complete')
    assert.equal(report.runId, 'run-kernel-w4')
    assert.deepEqual(report.failures, [])
    assert.equal(report.secrets.plaintextLeaks, 0)
    assert.equal(report.secrets.entries, 1)
    assert.equal(report.checks, undefined, 'CLI report carries no partial checks (Rust merge owns report.checks)')
    for (const e of report.entities) assert.equal(e.srcCount, e.dstCount + e.rawArchived + e.dropped + (e.failed ?? 0), `${e.entity} coverage`)

    // domain records on disk
    const dataDir = path.join(fx.v6, 'dsh-home', 'data')
    const convRec = JSON.parse(readFileSync(path.join(dataDir, 'mychat_chat', 'conversations', 'mc-work-conv-min-1.json'), 'utf8')).record
    assert.equal(convRec.legacyId, 'conv-min-1')
    assert.equal(convRec.title, '最小会话')
    assert.equal(convRec.messageCount, 2)
    assert.equal(convRec.agentPreset, 'mychat-work')
    const modelRec = Object.values(JSON.parse(readFileSync(path.join(dataDir, 'mychat_models.json'), 'utf8')).tables.models)[0]
    assert.equal(modelRec.credentialRef, 'MYCHAT_MODEL_MC_LOCAL-ECHO-000001')
    assert.equal(modelRec.credentialState, 'ok')
    assert.ok(!JSON.stringify(modelRec).includes('@@secret:'))
    // unknown sled tree is raw-archived
    const legacyDir = path.join(dataDir, 'mychat_legacy', 'records')
    const rawRecords = readdirSync(legacyDir).map(name => JSON.parse(readFileSync(path.join(legacyDir, name), 'utf8')).record)
    const unknown = rawRecords.find(r => r.ns === 'sled' && r.key.includes('zzz_unknown/u:cli'))
    assert.ok(unknown, 'unknown sled tree record must be raw-archived')
    // v4 zstd session log materialised under the standard workspace cwd (header.cwd = <v6>/workspace)
    const workspaceCwd = path.join(fx.v6, 'workspace')
    const projectDir = projectKey(workspaceCwd)
    const sessionsRoot = path.join(fx.v6, 'dsh-home', 'sessions')
    const sessionFile = path.join(sessionsRoot, projectDir, 'mc-work-conv-min-1', 'session.v4.jsonl.zstd')
    assert.ok(existsSync(sessionFile), `session.v4.jsonl.zstd must exist at sessions/${projectDir}/mc-work-conv-min-1/`)
    assert.equal(existsSync(path.join(sessionsRoot, '_no-cwd')), false, 'migrated sessions must not land in _no-cwd')
    const [sessionHeader] = decodeZstdLines(readFileSync(sessionFile)).map(l => JSON.parse(l))
    assert.equal(sessionHeader.type, 'session')
    assert.equal(sessionHeader.id, 'mc-work-conv-min-1')
    assert.equal(sessionHeader.cwd, workspaceCwd, 'header.cwd === <v6>/workspace')
    // no credentials-ish file anywhere under v6
    assert.deepEqual(walkNames(fx.v6).filter(name => /credentials/i.test(name)), [])

    // verify phase: independent path, report.json bytes untouched
    const reportBefore = readFileSync(reportPath)
    const v = runCli(['--phase', 'verify', '--old-root', fx.oldRoot, '--new-root', fx.v6], env)
    assert.equal(v.status, 0, `verify failed: ${v.stdout.slice(-800)}\n${v.stderr.slice(-800)}`)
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
    assert.equal(verifyDoc.checks.d4.sessions, 1)

    // idempotent second run: complete, nothing written (every entity skipped == srcCount)
    const r2 = runCli(['--phase', 'convert', '--old-root', fx.oldRoot, '--new-root', fx.v6], env)
    assert.equal(r2.status, 0, r2.stderr.slice(-800))
    const report2 = JSON.parse(readFileSync(reportPath, 'utf8'))
    assert.equal(report2.status, 'complete')
    for (const e of report2.entities) assert.equal(e.skipped, e.srcCount, `${e.entity} skipped on re-run`)
  })
})

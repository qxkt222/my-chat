/**
 * tests/migration/migration-cli-contract.test.mjs — kernel-migrate CLI contract, standalone
 *
 * Drives `<kernel>/app/node_modules/@mychat/kernel-migrate/lib/cli.js` with the bundled node.exe on a
 * HAND-SYNTHESIZED staging tree (no Rust harness needed) to pin the CLI surface frozen in C6 / W4-B:
 *   --phase convert|verify --old-root <old> --new-root <v6> [--force]
 *   stdout = NDJSON progress + one final {"type":"result",…}; exit 0 iff ok
 *   DSH_HOME must be <v6>/dsh-home (anything else refused); missing staging → failed; fingerprint drift
 *   without --force → refused; --force overrides; --phase verify is independent and leaves report.json alone.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import { assertReportComplete, assertVerifyNode } from './lib/checks.mjs'
import { listPerRecordKeys, readGlobal, readRecord, readSingle, readTable, singleDomainPath } from './lib/domains.mjs'
import { cleanupWorkspace, locateMigrateCli, readJsonIfExists, runMigrateCli, walkFiles } from './lib/harness.mjs'
import { projectKey } from './lib/session-path.mjs'
import { buildSyntheticCliWorkspace } from './lib/synth-staging.mjs'
import { decodeZstdLines } from './lib/zstd.mjs'
import { mkdtempSync } from 'node:fs'

const _dirs = []
function tmp() {
  const d = mkdtempSync(path.join(os.tmpdir(), 'mychat-w4c-cli-'))
  _dirs.push(d)
  return d
}
after(() => {
  for (const d of _dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* ignore */
    }
  }
})

function cliSkip() {
  const cli = locateMigrateCli()
  if (!cli.available) return `依赖未就绪 (kernel-migrate CLI): ${cli.reason}`
  return ''
}

function assertNdjsonProtocol(lines, stdout, phase) {
  for (const raw of stdout.split(/\r?\n/)) {
    const t = raw.trim()
    if (t === '') continue
    let obj
    assert.doesNotThrow(() => {
      obj = JSON.parse(t)
    }, `stdout line must be NDJSON (got: ${t.slice(0, 120)})`)
    assert.ok(['progress', 'result'].includes(obj.type), `stdout NDJSON type ∈ {progress,result} (got ${obj.type})`)
  }
  const result = [...lines].reverse().find(l => l.type === 'result')
  assert.ok(result, 'a final {"type":"result"} line was printed')
  assert.equal(lines[lines.length - 1].type, 'result', 'result line is the last stdout line')
  assert.equal(result.phase, phase)
  for (const p of lines.filter(l => l.type === 'progress')) {
    assert.equal(p.phase, phase)
    if (p.entity !== undefined) assert.equal(typeof p.entity, 'string')
    if (p.done !== undefined) assert.equal(typeof p.done, 'number')
    if (p.total !== undefined) assert.equal(typeof p.total, 'number')
  }
  return result
}

describe('kernel-migrate CLI contract (synthetic staging)', () => {
  it('convert: exit 0, NDJSON progress + result line, report complete, domains/session/secret-ref written', t => {
    const skip = cliSkip()
    if (skip) return t.skip(skip)
    const dir = tmp()
    const ws = buildSyntheticCliWorkspace(dir)
    const r = runMigrateCli({ phase: 'convert', oldRoot: ws.oldRoot, newRoot: ws.newRoot, extraEnv: { MYCHAT_RUN_ID: ws.runId } })
    t.diagnostic(`convert exit=${r.exitCode} lines=${r.lines.length} duration=${r.durationMs}ms stderrTail=${String(r.stderr).slice(-300)}`)
    assert.equal(r.exitCode, 0, `convert exit 0 (stderr: ${String(r.stderr).slice(-800)})`)
    const result = assertNdjsonProtocol(r.lines, r.stdout, 'convert')
    assert.equal(result.ok, true)
    assert.ok(['complete', 'partial'].includes(result.status), 'convert result status complete|partial')
    assert.equal(result.status, 'complete', `synthetic fixture converts without per-item failures (summary=${JSON.stringify(result.summary)})`)
    assert.ok(result.reportPath && existsSync(result.reportPath), 'result.reportPath exists')

    const report = readJsonIfExists(path.join(ws.newRoot, 'migration', 'report.json'))
    assert.ok(report, 'report.json written')
    assertReportComplete(report)
    assert.equal(report.runId, ws.runId, 'MYCHAT_RUN_ID honored')
    assert.equal(report.secrets.entries, 1, 'one ok secret entry')
    assert.equal(report.secrets.plaintextLeaks, 0)
    assert.ok(report.entities.length >= 5, 'report entities list every source family')
    // report never repeats message content
    const reportText = readFileSync(path.join(ws.newRoot, 'migration', 'report.json'), 'utf8')
    assert.ok(!reportText.includes('你好'), 'report carries no message content')

    // domains written through the vendored storage-json layout
    assert.equal(existsSync(singleDomainPath(ws.newRoot, 'mychat_chat')), false, 'mychat_chat is per-record (no mychat_chat.json)')
    const conv = readRecord(ws.newRoot, 'mychat_chat', 'conversations', 'mc-work-conv-min-1')
    assert.ok(conv, 'per-record conversation k(mc-work-conv-min-1)')
    assert.ok(readGlobal(ws.newRoot, 'mychat_chat'), 'mychat_chat/global.json exists')
    assert.equal(conv.legacyId, 'conv-min-1')
    assert.equal(conv.title, '最小会话')
    assert.equal(conv.messageCount, 2)
    assert.equal(conv.agentPreset, 'mychat-work')
    const models = readSingle(ws.newRoot, 'mychat_models')
    const model = Object.values(models.tables.models ?? {}).find(m => m.legacyName === ws.modelName)
    assert.ok(model, 'model record')
    assert.equal(model.credentialRef, ws.secretRef, 'redacted @@secret:REF marker became credentialRef')
    assert.equal(model.credentialState, 'ok', 'secret-index status ok → credentialState ok')
    assert.ok(!JSON.stringify(model).includes('@@secret:'), 'model record never stores the raw marker with a value')
    // session log written via vendored dsh-session-persistence-jsonl (zstd, v4), grouped under the
    // standard workspace cwd: sessions/<projectKey(<v6>/workspace)>/<encodedId>/session.v4.jsonl.zstd
    const workspaceCwd = path.join(ws.newRoot, 'workspace')
    const projectDir = projectKey(workspaceCwd)
    const sessions = walkFiles(path.join(ws.newRoot, 'dsh-home', 'sessions'))
    const log = sessions.find(f => f.startsWith(`${projectDir}/`) && f.includes('mc-work-conv-min-1') && f.endsWith('.jsonl.zstd'))
    assert.ok(log, `session log for mc-work-conv-min-1 written under sessions/${projectDir} (got ${sessions.join(', ')})`)
    const buf = readFileSync(path.join(ws.newRoot, 'dsh-home', 'sessions', ...log.split('/')))
    assert.ok(buf.length > 4 && buf[0] === 0x28 && buf[1] === 0xb5, 'zstd frame magic')
    const [sessionHeader] = decodeZstdLines(buf).map(l => JSON.parse(l))
    assert.equal(sessionHeader.type, 'session', 'first row is the session header')
    assert.equal(sessionHeader.id, 'mc-work-conv-min-1')
    assert.equal(sessionHeader.cwd, workspaceCwd, 'header.cwd === <v6>/workspace')
    // raw archive of the unknown tree record
    const legacyRecs = walkFiles(path.join(ws.newRoot, 'dsh-home', 'data', 'mychat_legacy', 'records')).map(f => JSON.parse(readFileSync(path.join(ws.newRoot, 'dsh-home', 'data', 'mychat_legacy', 'records', ...f.split('/')), 'utf8')).record)
    assert.ok(legacyRecs.some(rec => rec.ns === 'sled' && String(rec.key).includes('zzz_unknown') && String(rec.key).includes('u:cli')), 'unknown tree record raw-archived')
    // no .credentials.yaml and no plaintext-looking secret file
    assert.deepEqual(walkFiles(ws.newRoot).filter(f => /credentials/i.test(f)), [], 'no .credentials* files written')

    // ── --phase verify (independent) ───────────────────────────────────────
    const reportBytesBefore = readFileSync(path.join(ws.newRoot, 'migration', 'report.json'))
    const v = runMigrateCli({ phase: 'verify', oldRoot: ws.oldRoot, newRoot: ws.newRoot, extraEnv: { MYCHAT_RUN_ID: ws.runId } })
    t.diagnostic(`verify exit=${v.exitCode} lines=${v.lines.length} duration=${v.durationMs}ms`)
    assert.equal(v.exitCode, 0, `verify exit 0 (stderr: ${String(v.stderr).slice(-800)})`)
    const vres = assertNdjsonProtocol(v.lines, v.stdout, 'verify')
    assert.equal(vres.ok, true)
    assert.equal(vres.status, 'ok')
    assert.ok(vres.verifyPath && existsSync(vres.verifyPath), 'result.verifyPath exists')
    const verifyNode = readJsonIfExists(path.join(ws.newRoot, 'migration', 'verify-node.json'))
    assertVerifyNode(verifyNode)
    assert.ok(Array.isArray(verifyNode.entities) && verifyNode.entities.length >= 5, 'verify-node lists entities')
    assert.ok(readFileSync(path.join(ws.newRoot, 'migration', 'report.json')).equals(reportBytesBefore), 'verify does not modify report.json (independent path)')
  })

  it('refuses a foreign DSH_HOME and writes nothing outside <v6>', t => {
    const skip = cliSkip()
    if (skip) return t.skip(skip)
    const dir = tmp()
    const ws = buildSyntheticCliWorkspace(dir)
    const foreign = path.join(dir, 'elsewhere-dsh-home')
    const r = runMigrateCli({ phase: 'convert', oldRoot: ws.oldRoot, newRoot: ws.newRoot, extraEnv: { DSH_HOME: foreign, MYCHAT_RUN_ID: ws.runId } })
    assert.notEqual(r.exitCode, 0, 'convert with DSH_HOME outside <v6>/dsh-home must fail')
    assert.match(`${r.stdout}\n${r.stderr}${JSON.stringify(r.result ?? {})}`, /DSH_HOME|dsh-home/i, 'error explains the DSH_HOME refusal')
    assert.equal(existsSync(foreign), false, 'nothing written to the foreign DSH_HOME')
    assert.equal(existsSync(path.join(ws.newRoot, 'dsh-home', 'data')), false, 'no data written under v6 either')
  })

  it('refuses when staging is missing (fatal input error, exit 1, no partial domains)', t => {
    const skip = cliSkip()
    if (skip) return t.skip(skip)
    const dir = tmp()
    const oldRoot = path.join(dir, 'com.my-chat')
    const newRoot = path.join(oldRoot, 'v6')
    const r = runMigrateCli({ phase: 'convert', oldRoot, newRoot })
    assert.notEqual(r.exitCode, 0, 'missing staging → non-zero exit')
    assert.match(`${r.stdout}\n${r.stderr}${JSON.stringify(r.result ?? {})}`, /staging/i, 'error mentions missing staging')
    assert.equal(existsSync(path.join(newRoot, 'dsh-home', 'data')), false, 'no domain data created')
    const report = readJsonIfExists(path.join(newRoot, 'migration', 'report.json'))
    if (report) assert.notEqual(report.status, 'complete', 'report (if any) is not complete')
  })

  it('fingerprint drift: convert without --force refuses; --force re-runs to complete; verify stays ok', t => {
    const skip = cliSkip()
    if (skip) return t.skip(skip)
    const dir = tmp()
    const ws = buildSyntheticCliWorkspace(dir)
    const first = runMigrateCli({ phase: 'convert', oldRoot: ws.oldRoot, newRoot: ws.newRoot, extraEnv: { MYCHAT_RUN_ID: ws.runId } })
    assert.equal(first.exitCode, 0, `first convert ok (stderr: ${String(first.stderr).slice(-600)})`)
    assertReportComplete(readJsonIfExists(path.join(ws.newRoot, 'migration', 'report.json')))

    // change one staging input WITHOUT updating state.inputFingerprint → drift
    const lsPath = path.join(ws.stagingDir, 'localstorage.json')
    const ls = JSON.parse(readFileSync(lsPath, 'utf8'))
    ls.entries.push({ key: 'late_added_key', value: 'late-value' })
    ls.count = ls.entries.length
    writeFileSync(lsPath, JSON.stringify(ls, null, 2) + '\n', 'utf8')

    const refused = runMigrateCli({ phase: 'convert', oldRoot: ws.oldRoot, newRoot: ws.newRoot, extraEnv: { MYCHAT_RUN_ID: ws.runId } })
    assert.notEqual(refused.exitCode, 0, 'drift without --force → non-zero exit')
    assert.match(`${refused.stdout}\n${refused.stderr}${JSON.stringify(refused.result ?? {})}`, /fingerprint/i, 'refusal mentions fingerprint')
    const repAfterRefusal = readJsonIfExists(path.join(ws.newRoot, 'migration', 'report.json'))
    assert.equal(repAfterRefusal.status, 'complete', 'refused run leaves prior report intact')

    // --force overrides the fingerprint drift directly (same staging, state.inputFingerprint NOT refreshed)
    const forced = runMigrateCli({ phase: 'convert', oldRoot: ws.oldRoot, newRoot: ws.newRoot, force: true, extraEnv: { MYCHAT_RUN_ID: ws.runId } })
    assert.equal(forced.exitCode, 0, `forced convert exit 0 (stderr: ${String(forced.stderr).slice(-800)})`)
    const fres = assertNdjsonProtocol(forced.lines, forced.stdout, 'convert')
    assert.equal(fres.ok, true)
    const report = readJsonIfExists(path.join(ws.newRoot, 'migration', 'report.json'))
    assertReportComplete(report)
    // the late-added localStorage key is raw-archived, never dropped
    const legacyRecs = walkFiles(path.join(ws.newRoot, 'dsh-home', 'data', 'mychat_legacy', 'records')).map(f => JSON.parse(readFileSync(path.join(ws.newRoot, 'dsh-home', 'data', 'mychat_legacy', 'records', ...f.split('/')), 'utf8')).record)
    assert.ok(legacyRecs.some(rec => rec.ns === 'ls' && rec.key === 'late_added_key' && rec.value === 'late-value'), 'late-added localStorage key raw-archived')
    const v = runMigrateCli({ phase: 'verify', oldRoot: ws.oldRoot, newRoot: ws.newRoot, extraEnv: { MYCHAT_RUN_ID: ws.runId } })
    assert.equal(v.exitCode, 0, `verify after forced convert exit 0 (stderr: ${String(v.stderr).slice(-600)})`)
    assert.equal(v.result?.status, 'ok')
  })

  it('second convert over a complete migration without drift is a clean no-op / all-skipped and never duplicates records', t => {
    const skip = cliSkip()
    if (skip) return t.skip(skip)
    const dir = tmp()
    const ws = buildSyntheticCliWorkspace(dir)
    const first = runMigrateCli({ phase: 'convert', oldRoot: ws.oldRoot, newRoot: ws.newRoot, extraEnv: { MYCHAT_RUN_ID: ws.runId } })
    assert.equal(first.exitCode, 0, `first convert ok (stderr: ${String(first.stderr).slice(-600)})`)
    const chatBefore = listPerRecordKeys(ws.newRoot, 'mychat_chat', 'conversations')
    const legacyBefore = walkFiles(path.join(ws.newRoot, 'dsh-home', 'data', 'mychat_legacy', 'records')).length
    const sessionsBefore = walkFiles(path.join(ws.newRoot, 'dsh-home', 'sessions')).length
    const second = runMigrateCli({ phase: 'convert', oldRoot: ws.oldRoot, newRoot: ws.newRoot, extraEnv: { MYCHAT_RUN_ID: ws.runId } })
    assert.equal(second.exitCode, 0, `second convert is clean (exit ${second.exitCode}; stderr: ${String(second.stderr).slice(-600)})`)
    const report = readJsonIfExists(path.join(ws.newRoot, 'migration', 'report.json'))
    assert.equal(report.status, 'complete')
    const rows = report.entities ?? []
    const allSkipped = rows.length > 0 && rows.every(e => (e.skipped ?? 0) === (e.srcCount ?? 0))
    t.diagnostic(`second convert: allSkipped=${allSkipped} rows=${JSON.stringify(rows.map(e => [e.entity, e.srcCount, e.dstCount, e.skipped]))}`)
    assert.ok(allSkipped, `second convert over a complete migration must report every entity skipped (skipped === srcCount): ${JSON.stringify(rows.map(e => [e.entity, e.srcCount, e.skipped]))}`)
    assert.deepEqual(listPerRecordKeys(ws.newRoot, 'mychat_chat', 'conversations'), chatBefore, 'no duplicate conversations')
    assert.equal(walkFiles(path.join(ws.newRoot, 'dsh-home', 'data', 'mychat_legacy', 'records')).length, legacyBefore, 'no duplicate raw records')
    assert.equal(walkFiles(path.join(ws.newRoot, 'dsh-home', 'sessions')).length, sessionsBefore, 'no duplicate session logs')
  })
})

// readRecord kept for future record-level assertions in this file
void readRecord

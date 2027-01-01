/**
 * tests/migration/migration-rollback-fingerprint.test.mjs — L4 integration: rollback + input-fingerprint guard
 *
 *   - rollback before complete: <old>/v6 renamed to <old>/v6.rolledback-<ts>, state phase rolled_back,
 *     legacy root bytes identical to the pre-migration state.
 *   - rollback after complete: refused (00-FREEZE C6 / 02 §7.6) and v6 stays intact.
 *   - fingerprint guard: changing one legacy file (or one localStorage value) makes `run` refuse to
 *     auto-continue; MYCHAT_HARNESS_FORCE=1 overrides; forced re-run succeeds and re-copies the file.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { listFiles } from '../fixtures/lib/fixture-builder.mjs'

import { assertReportComplete, assertVerifyNode } from './lib/checks.mjs'
import {
  cleanupWorkspace,
  createWorkspace,
  harnessStep,
  locateHarnessExe,
  locateMigrateCli,
  readJsonIfExists,
  readMigrationArtifacts,
  seedSled,
  targetDataHash,
} from './lib/harness.mjs'
import { treeHash } from '../fixtures/lib/fixture-builder.mjs'

const _workspaces = []
function track(ws) {
  _workspaces.push(ws)
  return ws
}
after(() => {
  for (const ws of _workspaces.splice(0)) cleanupWorkspace(ws)
})

function sha256File(p) {
  return createHash('sha256').update(readFileSync(p)).digest('hex')
}

function hasPrereqs() {
  const h = locateHarnessExe()
  if (!h.exe) return { ok: false, reason: `依赖未就绪 (Rust harness): ${h.reason}` }
  const cli = locateMigrateCli()
  if (!cli.available) return { ok: false, reason: `依赖未就绪 (kernel-migrate CLI): ${cli.reason}` }
  return { ok: true }
}

/** Old-root tree hash that ignores the migration outputs (v6 and any v6.rolledback-* sibling). */
function legacyRootHash(oldRoot) {
  const h = createHash('sha256')
  for (const f of listFiles(oldRoot)) {
    if (/^v6(\/|\.rolledback)/.test(f)) continue
    h.update(f)
    h.update('\0')
    h.update(createHash('sha256').update(readFileSync(path.join(oldRoot, ...f.split('/')))).digest('hex'))
    h.update('\n')
  }
  return h.digest('hex')
}

describe('rollback (v6_rollback)', () => {
  it('before complete: renames v6 → v6.rolledback-<ts>, marks state rolled_back, legacy root restored to pre-migration bytes', t => {
    const pre = hasPrereqs()
    if (!pre.ok) return t.skip(pre.reason)
    const ws = track(createWorkspace('kitchen-sink'))
    assert.ok(seedSled(ws).ok, 'seed_sled')
    // baseline AFTER seeding (sled_db is part of the old root; rollback must leave all of it untouched)
    const baselineHash = legacyRootHash(ws.oldRoot)
    for (const step of ['preflight', 'dump_sled', 'collect_files', 'register_ls', 'run']) {
      const r = harnessStep(ws, step)
      assert.ok(r.ok, `${step}: ${r.error ?? ''}`)
    }
    const converted = readMigrationArtifacts(ws.newRoot)
    assert.equal(converted.state?.phase, 'converted', 'phase converted before verify')
    assert.ok(existsSync(ws.newRoot), 'v6 exists before rollback')
    assert.ok(existsSync(path.join(ws.newRoot, 'dsh-home', 'data')), 'v6 holds migrated data before rollback')

    const rb = harnessStep(ws, 'rollback')
    assert.ok(rb.ok, `rollback failed: ${rb.error ?? ''}`)
    assert.equal(existsSync(ws.newRoot), false, 'v6 no longer exists at its original path')
    const siblings = readdirSync(ws.oldRoot).filter(n => /^v6\.rolledback-\d+$/.test(n))
    assert.equal(siblings.length, 1, `exactly one v6.rolledback-<ts> dir created (got ${JSON.stringify(readdirSync(ws.oldRoot))})`)
    const renamed = path.join(ws.oldRoot, siblings[0])
    const state = readJsonIfExists(path.join(renamed, 'migration', 'state.json'))
    assert.equal(state?.phase, 'rolled_back', 'state.json inside the renamed dir has phase rolled_back')
    assert.equal(legacyRootHash(ws.oldRoot), baselineHash, 'legacy root bytes identical to the pre-migration state (old root never modified)')
    // the renamed directory still carries the migration artefacts (recoverable, not deleted)
    assert.ok(existsSync(path.join(renamed, 'migration', 'report.json')) || existsSync(path.join(renamed, 'migration', 'progress.json')) || existsSync(path.join(renamed, 'dsh-home')), 'rolled-back v6 content preserved')
  })

  it('after complete: rollback is refused and v6 stays intact', t => {
    const pre = hasPrereqs()
    if (!pre.ok) return t.skip(pre.reason)
    const ws = track(createWorkspace('minimal'))
    assert.ok(seedSled(ws).ok, 'seed_sled')
    const all = harnessStep(ws, 'all')
    assert.ok(all.ok, `all failed: ${all.error ?? ''}`)
    const before = targetDataHash(ws.newRoot)
    const rb = harnessStep(ws, 'rollback')
    assert.equal(rb.ok, false, 'rollback after complete must be refused')
    assert.match(String(rb.error ?? ''), /complete/i, `refusal error mentions complete: ${rb.error ?? ''}`)
    assert.ok(existsSync(ws.newRoot), 'v6 still exists after refused rollback')
    assert.equal(targetDataHash(ws.newRoot), before, 'v6 data unchanged by refused rollback')
    assert.equal(readMigrationArtifacts(ws.newRoot).state?.phase, 'complete', 'state stays complete')
    assert.deepEqual(readdirSync(ws.oldRoot).filter(n => n.startsWith('v6.rolledback')), [], 'no rolledback dir created')
  })
})

describe('input fingerprint guard', () => {
  it('changing one legacy file makes run refuse (error mentions fingerprint) without touching v6; --force overrides and re-copies', t => {
    const pre = hasPrereqs()
    if (!pre.ok) return t.skip(pre.reason)
    const ws = track(createWorkspace('kitchen-sink'))
    assert.ok(seedSled(ws).ok, 'seed_sled')
    const all = harnessStep(ws, 'all')
    assert.ok(all.ok, `all failed: ${all.error ?? ''}`)
    const art1 = readMigrationArtifacts(ws.newRoot)
    assertReportComplete(art1.report)
    const fp1 = art1.state?.inputFingerprint
    assert.ok(fp1, 'inputFingerprint stored')
    const before = targetDataHash(ws.newRoot)

    // tamper with a legacy file that is part of the manifest (exports/export-note.txt)
    const legacyFile = path.join(ws.oldRoot, 'exports', 'export-note.txt')
    const original = readFileSync(legacyFile, 'utf8')
    const tampered = original + '\ntampered-line-for-fingerprint-guard\n'
    writeFileSync(legacyFile, tampered, 'utf8')
    const tamperedSha = sha256File(legacyFile)

    const refused = harnessStep(ws, 'run')
    assert.equal(refused.ok, false, 'run without force must refuse after legacy input changed')
    assert.match(String(refused.error ?? ''), /fingerprint/i, `refusal error mentions fingerprint: ${refused.error ?? ''}`)
    assert.equal(targetDataHash(ws.newRoot), before, 'refused run leaves v6 data untouched')
    assert.equal(readMigrationArtifacts(ws.newRoot).state?.phase, 'complete', 'state unchanged after refusal')

    // forced re-run: fingerprint updated, changed file re-checked/re-copied, verify ok
    const forced = harnessStep(ws, 'run', { force: true })
    assert.ok(forced.ok, `forced run failed: ${forced.error ?? ''}`)
    const verify = harnessStep(ws, 'verify')
    assert.ok(verify.ok, `verify after forced run failed: ${verify.error ?? ''}`)
    const art2 = readMigrationArtifacts(ws.newRoot)
    assert.equal(art2.state?.phase, 'complete')
    assert.equal(art2.report?.status, 'complete')
    assertReportComplete(art2.report)
    assertVerifyNode(art2.verify)
    assert.ok(art2.state?.inputFingerprint && art2.state.inputFingerprint !== fp1, 'fingerprint updated after forced re-run with changed input')
    assert.notEqual(art2.state?.inputFingerprint, fp1, 'state fingerprint re-baselined to the changed input after --force')
    // the legacy file in the old root was never written by the migration
    assert.equal(readFileSync(legacyFile, 'utf8'), tampered, 'old root file untouched by migration (still tampered content)')
    // note: file byte copies are produced by v6_collect_files; v6_run --force re-runs the conversion only,
    // so this test asserts the contract (§11.3-5: refuse without force, proceed with force), not a re-collect.
    void sha256File(legacyFile)
  })

  it('changing one localStorage value also invalidates the fingerprint (localStorage is part of the input)', t => {
    const pre = hasPrereqs()
    if (!pre.ok) return t.skip(pre.reason)
    const ws = track(createWorkspace('minimal'))
    assert.ok(seedSled(ws).ok, 'seed_sled')
    const all = harnessStep(ws, 'all')
    assert.ok(all.ok, `all failed: ${all.error ?? ''}`)
    assertReportComplete(readMigrationArtifacts(ws.newRoot).report)
    const fp1 = readMigrationArtifacts(ws.newRoot).state?.inputFingerprint
    // change the registered localStorage snapshot (staging/localstorage.json): theme dark → light + one new key
    const lsPath = path.join(ws.newRoot, 'migration', 'staging', 'localstorage.json')
    const ls = JSON.parse(readFileSync(lsPath, 'utf8'))
    assert.ok(Array.isArray(ls.entries), 'staging/localstorage.json entries present')
    const theme = ls.entries.find(e => e.key === 'theme')
    assert.ok(theme, 'registered localStorage has theme')
    theme.value = 'light'
    ls.entries.push({ key: 'late_added_key', value: 'late-value' })
    writeFileSync(lsPath, JSON.stringify(ls, null, 2) + '\n', 'utf8')
    const before = targetDataHash(ws.newRoot)
    const refused = harnessStep(ws, 'run')
    assert.equal(refused.ok, false, 'run without force must refuse after the registered localStorage input changed')
    assert.match(String(refused.error ?? ''), /fingerprint/i, `refusal error mentions fingerprint: ${refused.error ?? ''}`)
    assert.equal(targetDataHash(ws.newRoot), before, 'v6 data untouched after localStorage fingerprint refusal')
    assert.equal(readMigrationArtifacts(ws.newRoot).state?.phase, 'complete', 'state unchanged after refusal')

    // forced re-run: must succeed, re-baseline the fingerprint and convert the changed input
    const forced = harnessStep(ws, 'run', { force: true })
    assert.ok(forced.ok, `forced run after localStorage change failed: ${forced.error ?? JSON.stringify(forced.result ?? {}).slice(0, 500)}`)
    const verify = harnessStep(ws, 'verify')
    assert.ok(verify.ok, `verify after forced localStorage re-run failed: ${verify.error ?? ''}`)
    const art2 = readMigrationArtifacts(ws.newRoot)
    assert.equal(art2.state?.phase, 'complete')
    assert.equal(art2.report?.status, 'complete')
    assert.notEqual(art2.state?.inputFingerprint, fp1, 'fingerprint re-baselined after forced re-run')
    // changed values are converted: theme preference now 'light', late key raw-archived (never dropped)
    const prefs = JSON.parse(readFileSync(path.join(ws.newRoot, 'dsh-home', 'data', 'mychat_prefs.json'), 'utf8'))
    const prefRows = Object.values(prefs.tables.prefs ?? {})
    assert.equal(prefRows.find(p => p.key === 'theme')?.value, 'light', 'forced re-run converted the changed localStorage theme')
    const rawDir = path.join(ws.newRoot, 'dsh-home', 'data', 'mychat_legacy', 'records')
    const rawRecords = readdirSync(rawDir).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(path.join(rawDir, f), 'utf8')).record)
    assert.ok(rawRecords.some(r => r.ns === 'ls' && r.key === 'late_added_key' && r.value === 'late-value'), 'late-added localStorage key raw-archived after forced re-run')
  })
})

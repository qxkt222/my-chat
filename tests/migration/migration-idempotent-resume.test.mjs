/**
 * tests/migration/migration-idempotent-resume.test.mjs — L4 integration: idempotency + crash resume
 *
 *   1. Second run over an already-complete migration: all records skipped, target data byte-identical,
 *      no duplicate sessions/records, vault untouched.
 *   2. Interrupted convert (kernel-migrate killed mid-flight) followed by `run` + `verify`:
 *      end state equals an uninterrupted control run (sessions, domains, files, attachments).
 *
 * design/02-data-migration.md §7.3 (逐条幂等/断点), §11.3-2/3.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { decodeZstdFrames } from './lib/zstd.mjs'

import { assertReportComplete, assertVerifyNode, coverageSummary, roundtripTotals } from './lib/checks.mjs'
import { listPerRecordKeys } from './lib/domains.mjs'
import {
  cleanupWorkspace,
  createWorkspace,
  harnessStep,
  locateHarnessExe,
  locateMigrateCli,
  readJsonIfExists,
  readMigrationArtifacts,
  runMigrateCliAndKillOnProgress,
  scanForNeedles,
  seedSled,
  walkFiles,
} from './lib/harness.mjs'
import { readFileSync as rf, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'

const _workspaces = []
function track(ws) {
  _workspaces.push(ws)
  return ws
}
after(() => {
  for (const ws of _workspaces.splice(0)) cleanupWorkspace(ws)
})

/**
 * Snapshot of everything the migration is expected to be stable across re-runs:
 *   - dsh-home/data/mychat_* except mychat_meta.json (carries completedAt/runId bookkeeping)
 *   - dsh-home/sessions: raw bytes + decompressed text per log
 *   - dsh-home/attachments, files/**, secrets/vault.json
 * Returns {map: {rel → sha256}, sessions: {rel → text}}.
 */
function stableSnapshot(newRoot) {
  const map = {}
  for (const rel of walkFiles(path.join(newRoot, 'dsh-home', 'data'))) {
    if (rel === 'mychat_meta.json') continue
    if (!rel.startsWith('mychat_')) continue
    map[`data/${rel}`] = sha256(readFileSync(path.join(newRoot, 'dsh-home', 'data', ...rel.split('/'))))
  }
  const sessions = {}
  for (const rel of walkFiles(path.join(newRoot, 'dsh-home', 'sessions'))) {
    const buf = readFileSync(path.join(newRoot, 'dsh-home', 'sessions', ...rel.split('/')))
    map[`sessions/${rel}`] = sha256(buf)
    sessions[rel] = decodeZstdFrames(buf)
  }
  for (const scope of ['dsh-home/attachments', 'files']) {
    for (const rel of walkFiles(path.join(newRoot, ...scope.split('/')))) {
      map[`${scope}/${rel}`] = sha256(readFileSync(path.join(newRoot, ...scope.split('/'), ...rel.split('/'))))
    }
  }
  const vaultPath = path.join(newRoot, 'secrets', 'vault.json')
  if (existsSync(vaultPath)) map['secrets/vault.json'] = sha256(readFileSync(vaultPath))
  return { map, sessions }
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function diffMaps(a, b, { ignore = [] } = {}) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  const diffs = []
  for (const k of [...keys].sort()) {
    if (ignore.some(re => re.test(k))) continue
    if (a[k] !== b[k]) diffs.push({ key: k, a: a[k] ?? null, b: b[k] ?? null })
  }
  return diffs
}

function totalRecords(newRoot) {
  const dataDir = path.join(newRoot, 'dsh-home', 'data')
  let records = 0
  const domains = readdirSync(dataDir).sort()
  for (const d of domains) {
    const abs = path.join(dataDir, d)
    if (!existsSync(abs)) continue
    if (d.endsWith('.json')) {
      const doc = JSON.parse(readFileSync(abs, 'utf8'))
      for (const table of Object.values(doc.tables ?? {})) records += Object.keys(table).length
    } else if (!d.startsWith('mychat_legacy') && !d.includes('projcache')) {
      // per-record domain directories: count <table>/<key>.json files
      for (const sub of readdirSync(abs)) {
        const subAbs = path.join(abs, sub)
        if (sub === 'global.json') continue
        try {
          records += readdirSync(subAbs).filter(f => f.endsWith('.json')).length
        } catch {
          /* not a dir */
        }
      }
    }
  }
  return records
}

function sessionFiles(newRoot) {
  return walkFiles(path.join(newRoot, 'dsh-home', 'sessions')).filter(f => f.endsWith('.zstd'))
}

function hasPrereqs() {
  const h = locateHarnessExe()
  if (!h.exe) return { ok: false, reason: `依赖未就绪 (Rust harness): ${h.reason}` }
  const cli = locateMigrateCli()
  if (!cli.available) return { ok: false, reason: `依赖未就绪 (kernel-migrate CLI): ${cli.reason}` }
  return { ok: true }
}

describe('kitchen-sink migration idempotency', () => {
  let ws
  let skipReason = ''
  const s = {}

  it('first full run completes; second `all` skips everything and leaves target data byte-identical', async t => {
    const pre = hasPrereqs()
    if (!pre.ok) return t.skip(pre.reason)
    ws = track(createWorkspace('kitchen-sink'))
    const seed = seedSled(ws)
    assert.ok(seed.ok, `seed_sled: ${seed.error}`)

    const run1 = harnessStep(ws, 'all')
    assert.ok(run1.ok, `first all failed: ${run1.error ?? ''}`)
    const art1 = readMigrationArtifacts(ws.newRoot)
    assertReportComplete(art1.report)
    const snap1 = stableSnapshot(ws.newRoot)
    const counts1 = totalRecords(ws.newRoot)
    const sessions1 = sessionFiles(ws.newRoot).length
    assert.equal(sessions1, 9, '9 session logs after first run')
    const t0 = Date.now()
    const run2 = harnessStep(ws, 'run')
    const run2Ms = Date.now() - t0
    const run3 = harnessStep(ws, 'verify')
    console.log(`[perf] idempotent re-run: run=${run2Ms}ms verify=${Date.now() - t0 - run2Ms}ms (recorded only)`)
    t.diagnostic(`idempotent re-run run=${run2Ms}ms`)
    assert.ok(run3.ok, `verify after re-run failed: ${run3.error ?? ''}`)

    const art2 = readMigrationArtifacts(ws.newRoot)
    assert.equal(art2.state?.phase, 'complete')
    assert.equal(art2.report?.status, 'complete')
    assertReportComplete(art2.report)
    assertVerifyNode(art2.verify)

    // "all skipped": either the report records skipped == srcCount for every entity, or (short-circuit)
    // the harness explicitly reports an already-complete run without touching data. Both must hold the
    // observable invariant: no duplicates and byte-identical target data.
    const rows = coverageSummary(art2.report).rows
    const rowsAllSkipped = rows.length > 0 && rows.every(r => r.skipped === r.srcCount)
    const skippedTotal = rows.reduce((a, r) => a + r.skipped, 0)
    const srcTotal = rows.reduce((a, r) => a + r.srcCount, 0)
    // W4-A `v6_run` on an already-complete migration short-circuits with {status:'complete', alreadyComplete:true,
    // skipped:true, skippedTotal === srcTotal, entities[*].skipped === srcCount} without rewriting report.json.
    const rr = run2.result ?? {}
    t.diagnostic(`re-run result: ${JSON.stringify({ status: rr.status, alreadyComplete: rr.alreadyComplete, skipped: rr.skipped, skippedTotal: rr.skippedTotal, srcTotal: rr.srcTotal })}`)
    assert.ok(run2.ok, `second run must succeed: ${run2.error ?? ''}`)
    if (rr.alreadyComplete === true && rr.skipped === true) {
      assert.equal(rr.skippedTotal, rr.srcTotal, 'already-complete short-circuit: skippedTotal === srcTotal (all skipped)')
      if (Array.isArray(rr.entities)) assert.ok(rr.entities.every(e => e.skipped === e.srcCount), 'short-circuit entities all skipped === srcCount')
      assert.ok(rr.srcTotal > 0, 'short-circuit reports a positive src total')
    } else {
      assert.ok(rowsAllSkipped, `idempotency: second run must report all records skipped via report (skipped=${skippedTotal}/${srcTotal}); result=${JSON.stringify(rr).slice(0, 400)}`)
    }
    assert.equal(roundtripTotals(art2.report).fail, 0)

    const snap2 = stableSnapshot(ws.newRoot)
    const diffs = diffMaps(snap1.map, snap2.map, {
      // mychat_meta is excluded from the snapshot; mychat_legacy is excluded from re-run comparison because
      // raw archive timestamps are bookkeeping — every projection record must still be identical.
      ignore: [/^data\/mychat_legacy\//],
    })
    assert.deepEqual(diffs, [], `idempotency: target data must be byte-identical after re-run: ${JSON.stringify(diffs.slice(0, 10))}`)
    // raw archive must not grow either
    const legacy1 = readdirSync(path.join(ws.newRoot, 'dsh-home', 'data', 'mychat_legacy', 'records')).length
    assert.ok(legacy1 > 0, 'mychat_legacy.records populated')
    const diffsLegacy = diffMaps(snap1.map, snap2.map, { ignore: [/^data\/(?!mychat_legacy\/)|^sessions\/|^files\/|^dsh-home\/attachments\/|^secrets\//] })
    assert.deepEqual(diffsLegacy, [], 'idempotency: raw archive records unchanged (no duplicate raw rows)')
    assert.equal(totalRecords(ws.newRoot), counts1, 'idempotency: total record count unchanged (no duplicates)')
    assert.equal(sessionFiles(ws.newRoot).length, 9, 'idempotency: still exactly 9 session logs')
    assert.deepEqual(snap2.sessions, snap1.sessions, 'idempotency: session log contents unchanged')
  })
})

describe('kitchen-sink crash resume (interrupted convert)', () => {
  it('interrupted kernel-migrate convert + resumed run/verify equals the uninterrupted control run', async t => {
    const pre = hasPrereqs()
    if (!pre.ok) return t.skip(pre.reason)
    // Control and interrupted runs MUST share the same legacy-root path: old records embed absolute
    // old-root paths (avatarPath/image_path), which are part of raw archives and derived files.
    const control = track(createWorkspace('kitchen-sink', 'mychat-w4c-resume-'))
    const sharedTmp = control.tmp
    assert.ok(seedSled(control).ok, 'seed control')

    // control: straight `all`
    const ctrl = harnessStep(control, 'all')
    assert.ok(ctrl.ok, `control all failed: ${ctrl.error ?? ''}`)
    const ctrlArt = readMigrationArtifacts(control.newRoot)
    assertReportComplete(ctrlArt.report)
    const ctrlSnap = stableSnapshot(control.newRoot)
    const ctrlRecords = totalRecords(control.newRoot)
    const pick = rep => coverageSummary(rep).rows.map(r => `${r.entity}:${r.srcCount}:${r.dstCount}:${r.rawArchived}:${r.dropped}`).sort()
    const ctrlPick = pick(ctrlArt.report)
    // free the path, then build the interrupted workspace at the SAME tmp path
    cleanupWorkspace(control)
    const crashed = track(createWorkspace('kitchen-sink', 'mychat-w4c-resume-', { tmpDir: sharedTmp }))
    assert.ok(seedSled(crashed).ok, 'seed crashed')
    assert.equal(crashed.oldRoot, control.oldRoot, 'control and interrupted run share the same legacy-root path')

    // crashed: drive the phases manually, then kill the convert CLI mid-flight
    for (const step of ['preflight', 'dump_sled', 'collect_files', 'register_ls']) {
      const r = harnessStep(crashed, step)
      assert.ok(r.ok, `crashed step ${step} failed: ${r.error ?? ''}`)
    }
    const before = readMigrationArtifacts(crashed.newRoot)
    assert.equal(before.state?.phase, 'collected', 'state phase === collected before convert')

    const firstProgressPredicate = obj => obj && obj.type === 'progress'
    const killRes = await runMigrateCliAndKillOnProgress({
      oldRoot: crashed.oldRoot,
      newRoot: crashed.newRoot,
      shouldKill: firstProgressPredicate,
      // backstop: even if progress lines are throttled away, kill 450 ms into the convert
      killAfterMs: 450,
      timeoutMs: 60_000,
    })
    if (killRes.unavailable) return t.skip(`kernel-migrate CLI unavailable: ${killRes.error}`)
    t.diagnostic(`interrupted CLI: killed=${killRes.killed} after ${killRes.killedAfter} lines, exit=${killRes.exitCode}, signal=${killRes.signal}`)
    const mid = readMigrationArtifacts(crashed.newRoot)
    if (!killRes.killed) {
      // convert finished before the interruption landed → still assert resume yields the same end state
      t.diagnostic('convert finished before interruption landed; testing resume over a completed convert')
    } else {
      assert.notEqual(mid.state?.phase, 'complete', 'interrupted run is not complete')
    }

    const run = harnessStep(crashed, 'run')
    assert.ok(run.ok, `resumed run failed after interruption: ${run.error ?? ''}\n${String(run.stdout ?? '').slice(-1500)}`)
    const verify = harnessStep(crashed, 'verify')
    assert.ok(verify.ok, `verify after resume failed: ${verify.error ?? ''}`)
    const resArt = readMigrationArtifacts(crashed.newRoot)
    assert.equal(resArt.state?.phase, 'complete', 'resumed migration reaches complete')
    assert.equal(resArt.report?.status, 'complete', 'resumed report.status === complete')
    assertReportComplete(resArt.report)
    assertVerifyNode(resArt.verify)
    assert.deepEqual(resArt.report.failures ?? [], [], 'no failures after resume')

    const resSnap = stableSnapshot(crashed.newRoot)
    // domains/sessions/files/attachments must be identical to the uninterrupted control.
    // vault.json is excluded: DPAPI re-protect randomises ciphertext, and the resume target is data equality.
    const diffs = diffMaps(ctrlSnap.map, resSnap.map, { ignore: [/^secrets\/vault\.json$/] })
    assert.deepEqual(diffs, [], `resume: end state must equal the uninterrupted run: ${JSON.stringify(diffs.slice(0, 12))}`)
    assert.deepEqual(resSnap.sessions, ctrlSnap.sessions, 'resume: session logs identical to control')
    assert.equal(sessionFiles(crashed.newRoot).length, 9, 'resume: exactly 9 session logs (no duplicates, none lost)')
    assert.equal(totalRecords(crashed.newRoot), ctrlRecords, 'resume: same total record count as control')
    // resumed run's report entities agree with control on every src/dst count
    assert.deepEqual(pick(resArt.report), ctrlPick, 'resume: report entity counts equal control')
    // leak scan after resume
    const hits = scanForNeedles(crashed.newRoot, crashed.materialized.secrets.probes)
    assert.deepEqual(hits, [], 'resume: no secret plaintext leak')
  })
})

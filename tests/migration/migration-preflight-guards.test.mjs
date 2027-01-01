/**
 * tests/migration/migration-preflight-guards.test.mjs — L4 integration: preflight guards
 *
 * design/02-data-migration.md §7.3 (phase 0 preflight), §7.5 (input-invariant failures fail the whole
 * run without writing new data), §11.3-6 (旧根缺失 / 空间不足 → preflight failed 且不创建 v6 数据文件).
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import { cleanupWorkspace, createWorkspace, harnessStep, locateHarnessExe, locateMigrateCli, readMigrationArtifacts, runHarnessCommand, seedSled, walkFiles } from './lib/harness.mjs'

const _workspaces = []
function track(ws) {
  _workspaces.push(ws)
  return ws
}
after(() => {
  for (const ws of _workspaces.splice(0)) cleanupWorkspace(ws)
})

/** v6 contents allowed after a failed preflight: the migration bookkeeping dir only (state.json). */
function assertNoV6Data(newRoot, label) {
  const files = walkFiles(newRoot)
  const offenders = files.filter(f => f !== 'migration/state.json' && !f.startsWith('migration/state.json'))
  assert.deepEqual(offenders, [], `${label}: preflight failure must not create v6 data files (found ${JSON.stringify(offenders.slice(0, 10))})`)
  for (const dir of ['dsh-home/data', 'dsh-home/sessions', 'files', 'secrets']) {
    assert.equal(existsSync(path.join(newRoot, ...dir.split('/'))), false, `${label}: ${dir} not created on preflight failure`)
  }
}

describe('preflight guards', () => {
  it('missing legacy root: preflight ok=false with old-root-missing warning; `all` fails and creates no v6 data', t => {
    const h = locateHarnessExe()
    if (!h.exe) return t.skip(`依赖未就绪 (Rust harness): ${h.reason}`)
    const ws = track(createWorkspace('minimal'))
    rmSync(ws.oldRoot, { recursive: true, force: true })
    assert.equal(existsSync(ws.oldRoot), false)
    const pre = runHarnessCommand('preflight', { oldRoot: ws.oldRoot, newRoot: ws.newRoot })
    assert.equal(pre.ok, false, 'preflight ok=false when old root missing')
    assert.equal(pre.result?.oldRootExists, false)
    assert.equal(pre.result?.ok, false)
    assert.ok((pre.result?.warnings ?? []).some(w => w.code === 'old-root-missing'), `old-root-missing warning: ${JSON.stringify(pre.result?.warnings)}`)
    assert.equal(existsSync(ws.newRoot), false, 'preflight itself writes nothing (v6 not created)')
    assert.equal(pre.result?.v6?.exists, false)

    const all = harnessStep(ws, 'all', { withLs: false })
    assert.equal(all.ok, false, 'all fails when old root missing')
    assert.ok((all.result?.steps?.preflight?.ok ?? null) === false, 'steps.preflight.ok === false')
    assertNoV6Data(ws.newRoot, 'missing old root')
    const art = readMigrationArtifacts(ws.newRoot)
    assert.notEqual(art.state?.phase, 'complete')
    assert.equal(art.report, null, 'no report.json produced')
  })

  it('legacy root without sled_db: preflight ok=false (sled-missing) and creates no v6 data', t => {
    const h = locateHarnessExe()
    if (!h.exe) return t.skip(`依赖未就绪 (Rust harness): ${h.reason}`)
    const ws = track(createWorkspace('minimal')) // materialized, NOT seeded → no sled_db
    assert.equal(existsSync(path.join(ws.oldRoot, 'sled_db')), false)
    const pre = runHarnessCommand('preflight', { oldRoot: ws.oldRoot, newRoot: ws.newRoot })
    assert.equal(pre.ok, false, 'preflight ok=false without sled_db')
    assert.equal(pre.result?.oldRootExists, true)
    assert.equal(pre.result?.sled?.exists, false)
    assert.ok((pre.result?.warnings ?? []).some(w => w.code === 'sled-missing'), `sled-missing warning: ${JSON.stringify(pre.result?.warnings)}`)
    const all = harnessStep(ws, 'all')
    assert.equal(all.ok, false)
    assertNoV6Data(ws.newRoot, 'sled missing')
  })

  it('insufficient disk space (harness hook MYCHAT_HARNESS_FREE_BYTES): preflight ok=false + spaceOk=false + space-insufficient warning; `all` creates no v6 data', t => {
    const h = locateHarnessExe()
    if (!h.exe) return t.skip(`依赖未就绪 (Rust harness): ${h.reason}`)
    const cli = locateMigrateCli()
    if (!cli.available) return t.skip(`依赖未就绪 (kernel-migrate CLI): ${cli.reason}`)
    const ws = track(createWorkspace('minimal'))
    assert.ok(seedSled(ws).ok, 'seed_sled')

    // probe: the cfg(test) harness hook must drive freeBytes
    const tight = runHarnessCommand('preflight', { oldRoot: ws.oldRoot, newRoot: ws.newRoot, extraEnv: { MYCHAT_HARNESS_FREE_BYTES: '1' } })
    assert.equal(tight.result?.freeBytes, 1, `MYCHAT_HARNESS_FREE_BYTES hook respected (freeBytes=${tight.result?.freeBytes})`)
    assert.equal(tight.ok, false, 'preflight ok=false when free space is insufficient')
    assert.equal(tight.result?.spaceOk, false)
    assert.equal(tight.result?.ok, false)
    assert.ok(tight.result?.requiredBytes > 0, 'requiredBytes computed')
    assert.ok(tight.result?.requiredBytes >= 32 * 1024 * 1024, `requiredBytes includes the 32 MiB margin (${tight.result?.requiredBytes})`)
    assert.ok((tight.result?.warnings ?? []).some(w => w.code === 'space-insufficient'), `space-insufficient warning: ${JSON.stringify(tight.result?.warnings?.map(w => w.code))}`)
    assert.equal(existsSync(ws.newRoot), false, 'preflight is read-only: no v6 created')
    // the preflight result does not leak file contents (only counts/paths)
    assert.ok(!JSON.stringify(tight.result).includes('最小会话'), 'preflight output carries no user content')

    const allTight = harnessStep(ws, 'all', { extraEnv: { MYCHAT_HARNESS_FREE_BYTES: '1' } })
    assert.equal(allTight.ok, false, 'all fails when space is insufficient')
    assertNoV6Data(ws.newRoot, 'insufficient space')
    assert.equal(readMigrationArtifacts(ws.newRoot).report, null, 'no report.json after failed preflight')

    // control: with ample free space the very same fixture migrates to complete (the hook is the only difference)
    const allOk = harnessStep(ws, 'all', { extraEnv: { MYCHAT_HARNESS_FREE_BYTES: String(1e15) } })
    assert.ok(allOk.ok, `all succeeds with ample free space: ${allOk.error ?? ''}`)
    const art = readMigrationArtifacts(ws.newRoot)
    assert.equal(art.state?.phase, 'complete')
    assert.equal(art.report?.status, 'complete')
    // preflight now reports the completed v6 state
    const preAfter = runHarnessCommand('preflight', { oldRoot: ws.oldRoot, newRoot: ws.newRoot })
    assert.equal(preAfter.result?.v6?.exists, true)
    assert.equal(preAfter.result?.v6?.phase, 'complete')
    assert.equal(preAfter.result?.v6?.runId, art.state?.runId)
  })

  it('run before any preflight/dump step is refused (phase precondition) and writes no data', t => {
    const h = locateHarnessExe()
    if (!h.exe) return t.skip(`依赖未就绪 (Rust harness): ${h.reason}`)
    const cli = locateMigrateCli()
    if (!cli.available) return t.skip(`依赖未就绪 (kernel-migrate CLI): ${cli.reason}`)
    const ws = track(createWorkspace('minimal'))
    assert.ok(seedSled(ws).ok)
    const run = runHarnessCommand('run', { oldRoot: ws.oldRoot, newRoot: ws.newRoot })
    assert.equal(run.ok, false, 'run without state.json refused')
    assert.match(String(run.error ?? ''), /state|preflight|前置|尚未开始/i, `error explains the missing precondition: ${run.error ?? ''}`)
    assertNoV6Data(ws.newRoot, 'run without preflight')
    // verify before convert is also refused
    const pre = runHarnessCommand('preflight', { oldRoot: ws.oldRoot, newRoot: ws.newRoot })
    assert.ok(pre.ok, 'preflight ok')
    const verify = runHarnessCommand('verify', { oldRoot: ws.oldRoot, newRoot: ws.newRoot })
    assert.equal(verify.ok, false, 'verify before convert refused')
  })
})

// keep an otherwise-unused import meaningful for readers of the report shape
void readFileSync

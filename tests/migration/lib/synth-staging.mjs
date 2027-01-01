/**
 * tests/migration/lib/synth-staging.mjs — synthesize the `staging/` inputs of the kernel-migrate CLI
 * without running the Rust dump (lets the CLI contract be tested on its own).
 *
 * Layout per W4-B's staging reader (sidecar/plugins/kernel-migrate/src/staging.ts):
 *   staging/sled/<tree>.jsonl   {"tree","key","value","encoding","valueSha256","redacted"}
 *   staging/secrets-index.json  {"v":1,"secretPrefix":"@@secret:","entries":[{ref,k,src,status}],"counts":{ok,locked}}
 *   staging/files-manifest.json {"v":1,"generatedAt","entries":[],"counts":{},"dropped":[],"warnings":[]}
 *   staging/localstorage.json   {"v":1,"entries":[{key,value}],"count"}
 *   state.json                  {v:1, runId, phase:"collected", …, inputFingerprint}
 *
 * The fingerprint matches the staging fingerprint the CLI computes itself (sha256 over the sorted
 * list of `<stagingRelPath>:<fileSha256>` lines, 00-FREEZE C6 / staging.ts loadStaging).
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { loadFixture } from '../../fixtures/lib/fixture-builder.mjs'

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex')
}

/** Same algorithm as kernel-migrate loadStaging(): sorted "<rel>:<sha256(file bytes)>" lines → sha256. */
export function stagingFingerprint(stagingDir) {
  const parts = []
  const sledDir = path.join(stagingDir, 'sled')
  for (const f of readdirSync(sledDir).filter(n => n.endsWith('.jsonl')).sort()) {
    parts.push(`sled/${f}:${sha256Hex(readFileSync(path.join(sledDir, f)))}`)
  }
  for (const f of ['secrets-index.json', 'files-manifest.json', 'localstorage.json', 'inventory.json']) {
    const p = path.join(stagingDir, f)
    if (existsSync(p) && statSync(p).isFile()) parts.push(`${f}:${sha256Hex(readFileSync(p))}`)
  }
  const adaptersDir = path.join(stagingDir, 'adapters')
  if (existsSync(adaptersDir) && statSync(adaptersDir).isDirectory()) {
    for (const f of readdirSync(adaptersDir).filter(n => n.endsWith('.json')).sort()) {
      const p = path.join(adaptersDir, f)
      if (statSync(p).isFile()) parts.push(`adapters/${f}:${sha256Hex(readFileSync(p))}`)
    }
  }
  parts.sort()
  return sha256Hex(parts.join('\n'))
}

/**
 * Build a self-contained synthetic migration workspace from the `minimal` fixture:
 *   <tmp>/com.my-chat            old root (empty: the minimal fixture's only on-disk files are
 *                                app_mode.txt/schema_version.txt, which the manifest need not list)
 *   <tmp>/com.my-chat/v6         v6 root with staging/ + state.json ready for `--phase convert`
 * One model key is injected as a redacted secret marker to exercise the @@secret:REF path:
 *   models m:Local Echo  →  api_key_encrypted: "@@secret:MYCHAT_MODEL_…"  (secrets-index status ok)
 */
export function buildSyntheticCliWorkspace(tmpDir, { runId = 'w4c-synthetic-run-0001' } = {}) {
  const oldRoot = path.join(tmpDir, 'com.my-chat')
  const newRoot = path.join(oldRoot, 'v6')
  const migrationDir = path.join(newRoot, 'migration')
  const stagingDir = path.join(migrationDir, 'staging')
  mkdirSync(path.join(stagingDir, 'sled'), { recursive: true })
  mkdirSync(oldRoot, { recursive: true })

  const loaded = loadFixture('minimal')
  const trees = {}
  for (const [tree, kv] of Object.entries(loaded.fixture.sled.trees)) {
    trees[tree] = { ...kv }
  }

  // inject one redacted secret into the model record (synthetic REF only — never a plaintext)
  const modelName = 'Local Echo'
  const model = JSON.parse(trees.models[`m:${modelName}`])
  const secretRef = 'MYCHAT_MODEL_MC_LOCAL-ECHO-000001'
  model.api_key_encrypted = `@@secret:${secretRef}`
  trees.models[`m:${modelName}`] = JSON.stringify(model)
  // add one sled record to an unknown tree (raw archive path exercised in CLI-only mode too)
  trees.zzz_unknown = { 'u:cli': JSON.stringify({ note: 'cli-only unknown tree' }) }

  const secretEntries = [
    { ref: secretRef, k: 'model-key', src: `models:m:${modelName}`, status: 'ok' },
  ]

  const writeSled = () => {
    // clean then rewrite tree files in deterministic (byte) key order
    for (const f of readdirSync(path.join(stagingDir, 'sled'))) {
      if (f.endsWith('.jsonl')) writeFileSync(path.join(stagingDir, 'sled', f), '', 'utf8')
    }
    for (const [tree, kv] of Object.entries(trees)) {
      const lines = Object.keys(kv)
        .sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')))
        .map(k => {
          const value = String(kv[k])
          const redacted = value.includes('@@secret:')
          return JSON.stringify({ tree, key: k, value, encoding: 'utf8', valueSha256: sha256Hex(value), redacted })
        })
      writeFileSync(path.join(stagingDir, 'sled', `${tree}.jsonl`), lines.join('\n') + '\n', 'utf8')
    }
  }
  writeSled()

  writeFileSync(
    path.join(stagingDir, 'secrets-index.json'),
    JSON.stringify({ v: 1, secretPrefix: '@@secret:', entries: secretEntries, counts: { ok: 1, locked: 0 } }, null, 2) + '\n',
    'utf8',
  )
  writeFileSync(
    path.join(stagingDir, 'files-manifest.json'),
    JSON.stringify({ v: 1, generatedAt: '2026-03-01T00:00:00.000Z', entries: [], counts: {}, dropped: [], warnings: [] }, null, 2) + '\n',
    'utf8',
  )
  const lsEntries = Object.entries(loaded.localStorage).map(([key, value]) => ({ key, value: String(value) }))
  writeFileSync(
    path.join(stagingDir, 'localstorage.json'),
    JSON.stringify({ v: 1, capturedAt: '2026-03-01T00:00:00.000Z', entries: lsEntries, count: lsEntries.length }, null, 2) + '\n',
    'utf8',
  )
  const now = '2026-03-01T00:00:00.000Z'
  const state = {
    v: 1,
    runId,
    phase: 'collected',
    startedAt: now,
    updatedAt: now,
    inputFingerprint: stagingFingerprint(stagingDir),
    cursor: {},
  }
  writeFileSync(path.join(migrationDir, 'state.json'), JSON.stringify(state, null, 2) + '\n', 'utf8')

  return { oldRoot, newRoot, migrationDir, stagingDir, runId, secretRef, modelName, trees, secretEntries }
}

/** Recompute + persist the state inputFingerprint after a synthetic staging edit (drift helper). */
export function refreshStateFingerprint(ws) {
  const statePath = path.join(ws.migrationDir, 'state.json')
  const state = JSON.parse(readFileSync(statePath, 'utf8'))
  state.inputFingerprint = stagingFingerprint(ws.stagingDir)
  writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n', 'utf8')
  return state.inputFingerprint
}

export { existsSync }

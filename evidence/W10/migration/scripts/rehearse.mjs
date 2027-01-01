/**
 * W10-C migration-rehearsal driver — kitchen-sink synthetic legacy root, full SOP (design/02 §11.4 1–6).
 *
 * Only writes: os.tmpdir() throw-away dirs + evidence/W10/migration/{logs,reports}. Never touches the real
 * %APPDATA%\com.my-chat or ~/.dsh. Product code is NOT modified and no git write is performed.
 *
 * Entry points used (real product entries, offline):
 *   - Rust host commands v6_preflight/v6_dump_sled/v6_collect_files/v6_register_ls/v6_run/v6_verify/v6_rollback
 *     via the built `w4_harness_entry` lib-test binary (same bridge tests/migration/** uses; avoids `cargo --no-run`
 *     so a parallel release build cannot hold the cargo lock).
 *   - kernel-migrate CLI is invoked by the Rust pipeline itself; a stable private copy of node.exe + the
 *     assembled @mychat/kernel-migrate package is pinned via MYCHAT_KERNEL_DIR (insulates from a parallel
 *     `assemble-kernel.mjs` run by W10-A).
 *
 * Flow:
 *   WS-A (complete):  preflight → dump_sled → collect_files → register_ls → run → verify(complete)
 *                     → sampling D1–D6 → idempotent re-run (alreadyComplete) + verify → rollback refusal (expected)
 *   WS-B (rollback):  preflight → dump_sled → collect_files → register_ls → run(converted)
 *                     → rollback → marker + old-root bytes unchanged → re-migrate → verify(complete) → D1–D6
 *                     → idempotent re-run → compare counts with WS-A (no duplicates)
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const EVID = path.resolve(__dirname, '..')
const REPO = path.resolve(EVID, '..', '..', '..')
const LOG_DIR = path.join(EVID, 'logs')
const REP_DIR = path.join(EVID, 'reports')
mkdirSync(LOG_DIR, { recursive: true })
mkdirSync(REP_DIR, { recursive: true })

const imp = rel => import(pathToFileURL(path.join(REPO, rel)).href)
const harness = await imp('tests/migration/lib/harness.mjs')
const builder = await imp('tests/fixtures/lib/fixture-builder.mjs')
const checks = await imp('tests/migration/lib/checks.mjs')
const domains = await imp('tests/migration/lib/domains.mjs')
const zstd = await imp('tests/migration/lib/zstd.mjs')
const sessionPath = await imp('tests/migration/lib/session-path.mjs')

const { cleanEnv, walkFiles, scanForNeedles, scanForbiddenSecretForms, readJsonIfExists, targetDataHash } = harness
const { listFiles, treeHash, sha256Hex } = builder

const HARNESS_TEST = 'w4_harness_entry'
const MARKER = 'MYCHAT_HARNESS_RESULT '
const startedAt = new Date().toISOString()
const logLines = []
const log = (...a) => {
  const line = `[${new Date().toISOString()}] ${a.join(' ')}`
  logLines.push(line)
  console.log(line)
}

// ── locate the already-built harness exe (no cargo invocation) ───────────────
function findHarnessExe() {
  const deps = path.join(REPO, 'src-tauri', 'target', 'debug', 'deps')
  const cands = readdirSync(deps)
    .filter(f => /^my_chat_lib-[0-9a-f]+\.exe$/.test(f))
    .map(f => path.join(deps, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  for (const exe of cands) {
    const r = spawnSync(exe, ['--list'], { encoding: 'utf8', env: cleanEnv(), timeout: 60000 })
    if (String(r.stdout ?? '').includes(`${HARNESS_TEST}: test`)) return exe
  }
  throw new Error('no built my_chat_lib harness exe with w4_harness_entry found in ' + deps)
}

// ── pin node.exe + kernel-migrate package into a private stable dir ──────────
function pinKernel(stageDir) {
  // W10-A runs `assemble-kernel.mjs` in parallel and replaces src-tauri/resources/kernel/ wholesale, so the
  // assembled @mychat/kernel-migrate package can be transiently missing. Pin a private copy:
  //   - node.exe from resources/kernel/node (retry until a stable full copy lands)
  //   - kernel-migrate CLI from the W4-B source build sidecar/plugins/kernel-migrate (byte-identical to the
  //     assembled copy when present; same fallback Rust `MigrateCli::production` uses).
  const srcKernel = path.join(REPO, 'src-tauri', 'resources', 'kernel')
  const assembledPkg = path.join(srcKernel, 'app', 'node_modules', '@mychat', 'kernel-migrate')
  const sidecarPkg = path.join(REPO, 'sidecar', 'plugins', 'kernel-migrate')
  const pkgSource = sidecarPkg // source build; byte-compared with the assembled copy below
  const nodeExe = path.join(srcKernel, 'node', 'node.exe')
  const dst = path.join(stageDir, 'kernel-pinned')
  const dstApp = path.join(dst, 'app')
  const dstPkg = path.join(dstApp, 'node_modules', '@mychat', 'kernel-migrate')
  mkdirSync(path.join(dst, 'node'), { recursive: true })
  // cli.js is a bundle but imports @deepseek-ai/* + @mychat/* from the assembled app/node_modules tree,
  // so the whole kernel `app` tree (~125 MB) is pinned with robocopy (robust for many small files).
  let copied = false
  for (let i = 0; i < 5 && !copied; i++) {
    const rb = spawnSync('robocopy.exe', [path.join(srcKernel, 'app'), dstApp, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:2', '/W:1'], { encoding: 'utf8', timeout: 300000 })
    const ok = rb.status !== null && rb.status < 8 && existsSync(path.join(dstPkg, 'lib', 'cli.js')) && existsSync(path.join(dstApp, 'node_modules', '@deepseek-ai'))
    if (ok) copied = true
    else spawnSync('cmd.exe', ['/c', 'ping', '-n', '3', '127.0.0.1'], { timeout: 10000 })
  }
  if (!copied) throw new Error('could not pin a complete stable copy of the assembled kernel app tree from ' + path.join(srcKernel, 'app'))
  let nodeCopied = false
  for (let i = 0; i < 20 && !nodeCopied; i++) {
    try {
      const srcSize = statSync(nodeExe).size
      copyFileSync(nodeExe, path.join(dst, "node", "node.exe"))
      if (statSync(path.join(dst, 'node', 'node.exe')).size === srcSize && srcSize > 80 * 1024 * 1024) nodeCopied = true
    } catch {
      /* transient during parallel re-assemble; retry */
    }
    if (!nodeCopied) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
  }
  if (!nodeCopied) throw new Error('could not pin a stable node.exe copy from ' + nodeExe)
  const assembledCli = path.join(assembledPkg, 'lib', 'cli.js')
  const sidecarCli = path.join(pkgSource, 'lib', 'cli.js')
  return {
    dir: dst,
    nodeSource: nodeExe,
    cliSource: path.relative(REPO, assembledPkg),
    nodeSha256: sha256Hex(readFileSync(path.join(dst, 'node', 'node.exe'))),
    cliSha256: sha256Hex(readFileSync(path.join(dstPkg, 'lib', 'cli.js'))),
    cliMtime: statSync(path.join(dstPkg, 'lib', 'cli.js')).mtime.toISOString(),
    sidecarCliSha256: existsSync(sidecarCli) ? sha256Hex(readFileSync(sidecarCli)) : null,
    kernelAppFiles: walkFiles(dstApp).length,
    kernelAppDirsTop: readdirSync(path.join(dstApp, 'node_modules', '@mychat')).length,
  }
}

// ── harness invocation ───────────────────────────────────────────────────────
let EXE = ''
let KERNEL_DIR = ''
function hrun(ws, command, { force = false, withLs = false, extraEnv = {} } = {}) {
  const env = cleanEnv({
    MYCHAT_W4_HARNESS: command,
    MYCHAT_OLD_ROOT: ws.oldRoot,
    MYCHAT_NEW_ROOT: ws.newRoot,
    MYCHAT_KERNEL_DIR: KERNEL_DIR,
    DSH_TELEMETRY_DISABLED: '1',
    NODE_ENV: 'production',
    ...(force ? { MYCHAT_HARNESS_FORCE: '1' } : {}),
    ...(withLs ? { MYCHAT_HARNESS_LS_FILE: ws.lsFile } : {}),
    ...extraEnv,
  })
  const t0 = Date.now()
  const r = spawnSync(EXE, [HARNESS_TEST, '--nocapture', '--test-threads=1'], { encoding: 'utf8', env, timeout: 15 * 60 * 1000, maxBuffer: 64 * 1024 * 1024, cwd: REPO })
  const ms = Date.now() - t0
  const stdout = String(r.stdout ?? '')
  const stderr = String(r.stderr ?? '')
  const at = stdout.indexOf(MARKER)
  let parsed = null
  if (at >= 0) {
    const nl = stdout.indexOf('\n', at)
    const line = stdout.slice(at, nl === -1 ? undefined : nl).replace(/\r$/, '')
    try {
      parsed = JSON.parse(line.slice(MARKER.length))
    } catch {
      parsed = null
    }
  }
  return { ok: parsed?.ok === true, command, result: parsed?.result, error: parsed?.error ?? (parsed ? undefined : `no result line (exit ${r.status}): ${(stderr || stdout).slice(-800)}`), ms, exitCode: r.status, stdout, stderr }
}

// ── digests ──────────────────────────────────────────────────────────────────
const skipV6 = rel => {
  const top = rel.split('/')[0]
  return top === 'v6' || top.startsWith('v6.rolledback-')
}
function rootDigest(root, { excludeV6 = true } = {}) {
  const files = listFiles(root).filter(f => !excludeV6 || !skipV6(f))
  const h = createHash('sha256')
  let bytes = 0
  for (const f of files) {
    const buf = readFileSync(path.join(root, ...f.split('/')))
    bytes += buf.length
    h.update(f)
    h.update('\0')
    h.update(sha256Hex(buf))
    h.update('\n')
  }
  return { sha256: h.digest('hex'), files: files.length, bytes }
}
function readState(ws) {
  return readJsonIfExists(path.join(ws.newRoot, 'migration', 'state.json'))
}
function phaseOf(ws) {
  return readState(ws)?.phase ?? null
}
function copyTo(src, dst) {
  if (existsSync(src)) copyFileSync(src, dst)
}
const sha256File = p => sha256Hex(readFileSync(p))

// ── workspace helpers ────────────────────────────────────────────────────────
function makeWs(prefix) {
  const ws = harness.createWorkspace('kitchen-sink', prefix)
  const seed = hrun(ws, 'seed_sled', { extraEnv: { MYCHAT_HARNESS_SLED_SRC: ws.sledSrcDir } })
  if (!seed.ok) throw new Error(`seed_sled failed: ${seed.error}\n${seed.stderr.slice(-800)}`)
  ws.probes = ws.materialized.secrets?.probes ?? []
  ws.h0 = rootDigest(ws.oldRoot)
  return ws
}

// ── D1–D6 extraction ─────────────────────────────────────────────────────────
function dTable(report) {
  const c = report?.checks ?? {}
  return {
    d1: c.d1 ?? null,
    d2: c.d2 ?? null,
    d3: c.d3 ?? null,
    d4: c.d4 ?? null,
    d5: c.d5 ?? null,
    d6: c.d6 ?? null,
  }
}

// ── sampling / spot checks on a completed v6 ─────────────────────────────────
function spotCheck(ws, reportIn, verifyNode) {
  const report = reportIn ?? {}
  const v6 = ws.newRoot
  const out = {}
  // D1 independent recompute
  const rows = (report.entities ?? []).map(e => ({
    entity: e.entity,
    src: e.srcCount ?? 0,
    dst: e.dstCount ?? 0,
    raw: e.rawArchived ?? 0,
    dropped: e.dropped ?? 0,
    unaccounted: (e.srcCount ?? 0) - ((e.dstCount ?? 0) + (e.rawArchived ?? 0) + (e.dropped ?? 0)),
  }))
  out.d1 = {
    rows: rows.length,
    src: rows.reduce((a, r) => a + r.src, 0),
    dst: rows.reduce((a, r) => a + r.dst, 0),
    raw: rows.reduce((a, r) => a + r.raw, 0),
    dropped: rows.reduce((a, r) => a + r.dropped, 0),
    unaccounted: rows.reduce((a, r) => a + r.unaccounted, 0),
    nonzeroUnaccounted: rows.filter(r => r.unaccounted !== 0).map(r => ({ entity: r.entity, unaccounted: r.unaccounted })),
    overAccounted: rows.filter(r => r.dst + r.raw + r.dropped > r.src).map(r => r.entity),
    entities: rows,
  }
  // D2 independent totals from entities
  const rt = (report.entities ?? []).filter(e => e.roundtripOk !== undefined || e.roundtripFail !== undefined)
  out.d2 = {
    check: report.checks?.d2 ?? null,
    roundtripOk: rt.reduce((a, e) => a + (e.roundtripOk ?? 0), 0),
    roundtripFail: rt.reduce((a, e) => a + (e.roundtripFail ?? 0), 0),
    entitiesWithRoundtrip: rt.length,
    badEntities: rt.filter(e => (e.roundtripFail ?? 0) > 0 || (e.failures ?? []).length > 0).map(e => e.entity),
  }
  // D3 files
  out.d3 = { check: report.checks?.d3 ?? null, files: report.files ?? null }
  // D4 independent: decode a sample of session logs with the lib's own multi-frame zstd reader
  const sessRoot = path.join(v6, 'dsh-home', 'sessions')
  const logs = walkFiles(sessRoot).filter(f => f.endsWith('.jsonl.zstd') || f.endsWith('.zstd') || f.endsWith('.jsonl'))
  const sampleLogs = []
  for (const rel of logs) {
    const buf = readFileSync(path.join(sessRoot, ...rel.split('/')))
    let lines = []
    try {
      lines = rel.endsWith('.zstd') ? zstd.decodeZstdLines(buf) : buf.toString('utf8').split('\n').filter(Boolean).map(l => l.replace(/\r$/, ''))
    } catch (e) {
      sampleLogs.push({ rel, error: String(e.message) })
      continue
    }
    const objs = lines.map(l => {
      try {
        return JSON.parse(l)
      } catch {
        return null
      }
    })
    const events = objs.filter(o => o && typeof o === 'object')
    const header = events[0] ?? {}
    const evTypes = events.slice(1).map(e => e.type)
    const hdr = header.data && header.data.header ? header.data.header : header
    sampleLogs.push({
      rel,
      framesOk: true,
      recordCount: events.length,
      headerVersion: hdr.version ?? header.version ?? null,
      sessionId: hdr.id ?? header.id ?? null,
      agentPreset: hdr.agentPreset ?? header.agentPreset ?? null,
      cwdMatchesWorkspace: (hdr.cwd ?? header.cwd) === path.join(v6, 'workspace'),
      evCount: evTypes.length,
      turnStarts: evTypes.filter(t => t === 'turn/start').length,
      userMsgs: evTypes.filter(t => t === 'user/message').length,
      assistantMsgs: evTypes.filter(t => t === 'assistant/message').length,
      metaEvents: evTypes.filter(t => t === 'mychat/message-meta').length,
      invalidEnvelope: events.slice(1).filter(e => typeof e.type !== 'string' || typeof e.seq !== 'number' || typeof e.time !== 'number').length,
    })
  }
  out.d4 = {
    check: report.checks?.d4 ?? null,
    sessionsFiles: logs.length,
    expectedDir: `sessions/${sessionPath.projectKey(path.join(v6, 'workspace'))}/…`,
    underNoCwd: logs.filter(l => l.startsWith('_no-cwd')).length,
    sampleLogs,
  }
  // D5 secrets: vault counts (no values), locked, leak scans
  const vaultPath = path.join(v6, 'secrets', 'vault.json')
  const vault = readJsonIfExists(vaultPath)
  const vaultEntries = vault?.entries ?? {}
  const byKind = {}
  for (const v of Object.values(vaultEntries)) byKind[v.k] = (byKind[v.k] ?? 0) + 1
  const secIdx = readJsonIfExists(path.join(v6, 'migration', 'staging', 'secrets-index.json'))
  const idxEntries = secIdx?.entries ?? []
  const lockedRefs = idxEntries.filter(e => e.status === 'locked').map(e => e.ref)
  const okRefs = idxEntries.filter(e => e.status === 'ok').map(e => e.ref)
  const vaultRefs = Object.keys(vaultEntries)
  const probeHits = scanForNeedles(v6, ws.probes)
  const stagingHits = scanForbiddenSecretForms(path.join(v6, 'migration', 'staging'))
  const ledgerHits = scanForbiddenSecretForms(path.join(v6, 'migration', 'ledger'))
  const reportHits = scanForbiddenSecretForms(path.join(v6, 'migration'))
  const dshFiles = walkFiles(path.join(v6, 'dsh-home'))
  const credFiles = dshFiles.filter(f => /credentials/i.test(f))
  const oldCipherHits = []
  for (const rel of walkFiles(path.join(v6, 'dsh-home', 'data'))) {
    const t = readFileSync(path.join(v6, 'dsh-home', 'data', ...rel.split('/')), 'utf8')
    if (/ENC:|enc:v1:/.test(t)) oldCipherHits.push(rel)
  }
  out.d5 = {
    check: report.checks?.d5 ?? null,
    reportSecrets: report.secrets ? { entries: report.secrets.entries, locked: report.secrets.locked, plaintextLeaks: report.secrets.plaintextLeaks } : null,
    vault: { exists: existsSync(vaultPath), v: vault?.v, scope: vault?.scope, entries: vaultRefs.length, byKind, records: Object.keys(vault?.records ?? {}).length },
    secretsIndex: { entries: idxEntries.length, ok: okRefs.length, locked: lockedRefs },
    lockedNotInVault: lockedRefs.every(r => !vaultRefs.includes(r)),
    okAllInVault: okRefs.every(r => vaultRefs.includes(r)),
    refRegexOk: vaultRefs.every(r => /^MYCHAT_(MODEL|TPL|SETTING|MCP)_[A-Z0-9_]+$/.test(r)),
    probesScanned: ws.probes.length,
    probeHitsInV6: probeHits.length,
    probeHitSample: probeHits.slice(0, 5),
    stagingForbiddenHits: stagingHits.length,
    ledgerForbiddenHits: ledgerHits.length,
    migrationDirForbiddenHits: reportHits.length,
    credentialsYamlFilesUnderDshHome: credFiles,
    oldCipherPrefixInDomains: oldCipherHits,
    vaultHasPlaintext: [vaultPath].some(p => existsSync(p) && ws.probes.some(pr => readFileSync(p, 'utf8').includes(pr))),
  }
  // D6 + domain sample
  const convKeys = domains.listPerRecordKeys(v6, 'mychat_chat', 'conversations')
  const chunkKeys = domains.listPerRecordKeys(v6, 'mychat_knowledge', 'chunks')
  const kbKeys = domains.listPerRecordKeys(v6, 'mychat_knowledge', 'bases')
  const docKeys = domains.listPerRecordKeys(v6, 'mychat_knowledge', 'documents')
  const legacyKeys = domains.listPerRecordKeys(v6, 'mychat_legacy', 'records')
  const memoryKeys = domains.listPerRecordKeys(v6, 'mychat_memory', 'memories')
  const tavernKeys = domains.listPerRecordKeys(v6, 'mychat_tavern', 'conversations')
  const simKeys = domains.listPerRecordKeys(v6, 'mychat_sim', 'conversations')
  const chatGlobal = domains.readGlobal(v6, 'mychat_chat')
  const settings = domains.readSingle(v6, 'mychat_settings')
  const models = domains.readSingle(v6, 'mychat_models')
  const attachFiles = walkFiles(path.join(v6, 'dsh-home', 'attachments'))
  const filesFiles = walkFiles(path.join(v6, 'files'))
  const meta = domains.readSingle(v6, 'mychat_meta')
  // sample a few chat conversations: record title + message meta presence
  const convSample = convKeys.slice(0, 4).map(k => {
    const rec = domains.readEscapedRecord(v6, 'mychat_chat', 'conversations', k)
    return { key: k, hasRecord: !!rec, titleChars: typeof rec?.title === 'string' ? rec.title.length : null, fields: rec && typeof rec === 'object' ? Object.keys(rec).length : 0 }
  })
  // sample knowledge chunk: verify embedding shape (dim) without dumping bodies
  const chunkSample = chunkKeys.slice(0, 2).map(k => {
    const rec = domains.readEscapedRecord(v6, 'mychat_knowledge', 'chunks', k)
    const emb = rec?.embedding
    return { key: k.slice(0, 40), hasRecord: !!rec, embEncoding: emb?.encoding ?? null, embDim: emb?.dim ?? null }
  })
  out.d6 = {
    check: report.checks?.d6 ?? null,
    verifyNodeChecks: verifyNode?.checks ?? null,
    domains: {
      mychat_chat_conversations: convKeys.length,
      mychat_chat_global: chatGlobal ? Object.keys(chatGlobal).length : null,
      mychat_knowledge_bases: kbKeys.length,
      mychat_knowledge_documents: docKeys.length,
      mychat_knowledge_chunks: chunkKeys.length,
      mychat_memory_memories: memoryKeys.length,
      mychat_tavern_conversations: tavernKeys.length,
      mychat_sim_conversations: simKeys.length,
      mychat_legacy_records: legacyKeys.length,
      mychat_settings_single: !!settings,
      mychat_settings_tables: settings ? Object.keys(settings.tables ?? {}) : [],
      mychat_models_single: !!models,
      mychat_models_tables: models ? Object.keys(models.tables ?? {}) : [],
      mychat_meta_present: !!meta,
    },
    attachments: { files: attachFiles.length, sample: attachFiles.slice(0, 5) },
    filesRoot: { files: filesFiles.length, sample: filesFiles.slice(0, 8) },
    convSample,
    chunkSample,
  }
  return out
}

function entityCounts(report) {
  const m = {}
  for (const e of report.entities ?? []) {
    m[e.entity] = { srcCount: e.srcCount ?? 0, dstCount: e.dstCount ?? 0, rawArchived: e.rawArchived ?? 0, dropped: e.dropped ?? 0 }
  }
  return m
}
function diffEntityCounts(a, b) {
  const diffs = []
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const k of keys) {
    const x = a[k] ?? null
    const y = b[k] ?? null
    if (JSON.stringify(x) !== JSON.stringify(y)) diffs.push({ entity: k, a: x, b: y })
  }
  return diffs
}

// ═════════════════════════════════════════════════════════════════════════════
const summary = { tool: 'W10-C migration-rehearsal', startedAt, host: { platform: process.platform, node: process.version, cpus: os.cpus().length, totalMemMB: Math.round(os.totalmem() / 1048576), freeMemMBAtStart: Math.round(os.freemem() / 1048576) } }
const stageDir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w10c-stage-'))
let wsA = null
let wsB = null
try {
  EXE = findHarnessExe()
  const kp = pinKernel(stageDir)
  KERNEL_DIR = kp.dir
  summary.harness = { exe: EXE, exeMtime: statSync(EXE).mtime.toISOString(), exeSha256: sha256File(EXE) }
  summary.kernelPinned = kp
  log(`harness exe: ${EXE}`)
  log(`kernel pinned: cli sha256=${kp.cliSha256} mtime=${kp.cliMtime} node sha256=${kp.nodeSha256}`)

  // ───────────────────────────── WS-A ──────────────────────────────────────
  log('=== WS-A: complete migration → sampling → idempotent re-run → rollback refusal ===')
  wsA = makeWs('mychat-w10c-A-')
  summary.wsA = { tmp: wsA.tmp, oldRoot: wsA.oldRoot, newRoot: wsA.newRoot, fixture: 'kitchen-sink', seed: { ok: true }, probes: wsA.probes.length }
  const A = (summary.A = { steps: [], phases: [], digests: [] })
  const recDigest = (label, ws, note = '') => {
    const d = rootDigest(ws.oldRoot)
    const ok = d.sha256 === ws.h0.sha256 && d.bytes === ws.h0.bytes && d.files === ws.h0.files
    A.digests.push({ label, note, oldRoot: d, equalsBaseline: ok })
    return ok
  }
  A.baseline = wsA.h0
  recDigest('baseline (after seed_sled)', wsA)

  // 1. preflight (read-only)
  let r = hrun(wsA, 'preflight')
  A.steps.push({ step: 'v6_preflight (harness: preflight)', ok: r.ok, ms: r.ms, error: r.error })
  A.preflight = r.result
  const v6ExistsAfterPreflight = existsSync(wsA.newRoot)
  recDigest('after preflight', wsA, 'read-only')
  A.preflightReadOnly = { v6Created: v6ExistsAfterPreflight, oldRootUnchanged: recDigest('recheck', wsA) }
  summary.reportsDir = REP_DIR
  writeFileSync(path.join(REP_DIR, 'A-preflight-inventory.json'), JSON.stringify(r.result ?? { error: r.error }, null, 2))
  log(`A preflight ok=${r.ok} ms=${r.ms} v6Created=${v6ExistsAfterPreflight}`)

  // 2. dump_sled → collect_files → register_ls → run → verify
  for (const [cmd, withLs, label] of [
    ['dump_sled', false, 'v6_dump_sled'],
    ['collect_files', false, 'v6_collect_files'],
    ['register_ls', true, 'v6_register_ls'],
  ]) {
    r = hrun(wsA, cmd, { withLs })
    const ph = phaseOf(wsA)
    A.steps.push({ step: `${label} (harness: ${cmd})`, ok: r.ok, ms: r.ms, error: r.error, phaseAfter: ph, resultSummary: r.result && { keys: Object.keys(r.result), count: r.result.count, path: r.result.path, total: r.result.total, ok: r.result.ok } })
    A.phases.push({ after: label, phase: ph })
    recDigest(`after ${label}`, wsA)
    writeFileSync(path.join(REP_DIR, `A-${cmd}.json`), JSON.stringify(r.result ?? { error: r.error }, null, 2))
    log(`A ${label} ok=${r.ok} ms=${r.ms} phase=${ph}`)
  }
  r = hrun(wsA, 'run')
  A.steps.push({ step: 'v6_run (harness: run)', ok: r.ok, ms: r.ms, error: r.error, phaseAfter: phaseOf(wsA), resultSummary: r.result && { status: r.result.status, phase: r.result.phase, runId: r.result.runId, alreadyComplete: r.result.alreadyComplete, skippedTotal: r.result.skippedTotal, srcTotal: r.result.srcTotal } })
  A.run1 = r.result ? { status: r.result.status, phase: r.result.phase, runId: r.result.runId, keys: Object.keys(r.result) } : null
  A.phases.push({ after: 'v6_run', phase: phaseOf(wsA) })
  recDigest('after v6_run', wsA)
  writeFileSync(path.join(LOG_DIR, 'A-run.stdout.log'), r.stdout + '\n--- stderr ---\n' + r.stderr)
  log(`A v6_run ok=${r.ok} ms=${r.ms} phase=${phaseOf(wsA)} status=${r.result?.status}`)

  r = hrun(wsA, 'verify')
  A.steps.push({ step: 'v6_verify (harness: verify)', ok: r.ok, ms: r.ms, error: r.error, phaseAfter: phaseOf(wsA) })
  A.phases.push({ after: 'v6_verify', phase: phaseOf(wsA) })
  recDigest('after v6_verify', wsA)
  writeFileSync(path.join(LOG_DIR, 'A-verify.stdout.log'), r.stdout + '\n--- stderr ---\n' + r.stderr)
  const artA = harness.readMigrationArtifacts(wsA.newRoot)
  A.state = artA.state
  A.reportStatus = artA.report?.status
  A.verifyNode = { status: artA.verify?.status, checks: artA.verify?.checks }
  copyTo(path.join(wsA.newRoot, 'migration', 'report.json'), path.join(REP_DIR, 'A-report.json'))
  copyTo(path.join(wsA.newRoot, 'migration', 'verify-node.json'), path.join(REP_DIR, 'A-verify-node.json'))
  copyTo(path.join(wsA.newRoot, 'migration', 'state.json'), path.join(REP_DIR, 'A-state.json'))
  copyTo(path.join(wsA.newRoot, 'migration', 'progress.json'), path.join(REP_DIR, 'A-progress.json'))
  copyTo(path.join(wsA.newRoot, 'migration', 'staging', 'inventory.json'), path.join(REP_DIR, 'A-staging-inventory.json'))
  copyTo(path.join(wsA.newRoot, 'migration', 'staging', 'secrets-index.json'), path.join(REP_DIR, 'A-secrets-index.json'))
  copyTo(path.join(wsA.newRoot, 'migration', 'staging', 'files-manifest.json'), path.join(REP_DIR, 'A-files-manifest.json'))
  // freeze a compact ledger summary (line counts only; no bodies)
  const ledgerDir = path.join(wsA.newRoot, 'migration', 'ledger')
  A.ledgerLines = Object.fromEntries(walkFiles(ledgerDir).map(f => [f, readFileSync(path.join(ledgerDir, ...f.split('/')), 'utf8').split('\n').filter(Boolean).length]))
  A.targetHashAfterVerify = targetDataHash(wsA.newRoot)
  log(`A v6_verify ok=${r.ok} ms=${r.ms} phase=${phaseOf(wsA)} report.status=${artA.report?.status}`)

  // 3. sampling
  A.dChecks = dTable(artA.report)
  A.spot = spotCheck(wsA, artA.report, artA.verify)
  // try the official assertion helpers too (they throw on failure)
  try {
    const res = checks.assertReportComplete(artA.report)
    A.assertReportComplete = { pass: true, summary: res?.summary?.totals ?? null }
  } catch (e) {
    A.assertReportComplete = { pass: false, error: String(e.message) }
  }
  try {
    checks.assertVerifyNode(artA.verify)
    A.assertVerifyNode = { pass: true }
  } catch (e) {
    A.assertVerifyNode = { pass: false, error: String(e.message) }
  }
  writeFileSync(path.join(REP_DIR, 'A-spotcheck.json'), JSON.stringify(A.spot, null, 2))
  log(`A D1-D6: ${JSON.stringify({ d1: A.dChecks.d1?.ok, d2: A.dChecks.d2?.ok, d3: A.dChecks.d3?.ok, d4: A.dChecks.d4?.ok, d5: A.dChecks.d5?.ok, d6: A.dChecks.d6?.ok })}`)
  log(`A spot D1 totals: ${JSON.stringify({ rows: A.spot.d1.rows, src: A.spot.d1.src, dst: A.spot.d1.dst, raw: A.spot.d1.raw, dropped: A.spot.d1.dropped, unaccounted: A.spot.d1.unaccounted })}`)
  log(`A spot D5: vault=${A.spot.d5.vault.entries} byKind=${JSON.stringify(A.spot.d5.vault.byKind)} locked=${A.spot.d5.secretsIndex.locked.length} probeHits=${A.spot.d5.probeHitsInV6} forbidden(staging/ledger/mig)=${A.spot.d5.stagingForbiddenHits}/${A.spot.d5.ledgerForbiddenHits}/${A.spot.d5.migrationDirForbiddenHits}`)

  // 4a. rollback at complete → must be refused (contract §7.3)
  r = hrun(wsA, 'rollback')
  A.rollbackAtComplete = { ok: r.ok, error: r.error, ms: r.ms, refused: r.ok === false && /complete/i.test(String(r.error ?? '')), v6StillExists: existsSync(wsA.newRoot), targetHashUnchanged: targetDataHash(wsA.newRoot) === A.targetHashAfterVerify, oldRootUnchanged: recDigest('after rollback refusal (WS-A)', wsA) }
  log(`A rollback@complete ok=${r.ok} refused=${A.rollbackAtComplete.refused} err=${String(r.error ?? '').slice(0, 80)}`)

  // 4b. idempotent re-run on already complete v6
  r = hrun(wsA, 'run')
  A.rerun = { ok: r.ok, ms: r.ms, error: r.error, result: r.result ? { status: r.result.status, alreadyComplete: r.result.alreadyComplete, skipped: r.result.skipped, skippedTotal: r.result.skippedTotal, srcTotal: r.result.srcTotal, phase: r.result.phase, runId: r.result.runId } : null, targetHashUnchanged: targetDataHash(wsA.newRoot) === A.targetHashAfterVerify, oldRootUnchanged: recDigest('after idempotent re-run (WS-A)', wsA) }
  log(`A rerun(run) ok=${r.ok} alreadyComplete=${A.rerun.result?.alreadyComplete} skipped=${A.rerun.result?.skipped} skippedTotal=${A.rerun.result?.skippedTotal}/${A.rerun.result?.srcTotal} hashUnchanged=${A.rerun.targetHashUnchanged}`)
  r = hrun(wsA, 'verify')
  const artA2 = harness.readMigrationArtifacts(wsA.newRoot)
  A.reverify = { ok: r.ok, ms: r.ms, error: r.error, reportStatus: artA2.report?.status, checks: dTable(artA2.report), targetHashUnchanged: targetDataHash(wsA.newRoot) === A.targetHashAfterVerify, oldRootUnchanged: recDigest('after idempotent re-verify (WS-A)', wsA) }
  writeFileSync(path.join(REP_DIR, 'A-report-after-rerun.json'), JSON.stringify(artA2.report, null, 2))
  log(`A reverify ok=${r.ok} status=${artA2.report?.status} hashUnchanged=${A.reverify.targetHashUnchanged}`)

  // ───────────────────────────── WS-B ──────────────────────────────────────
  log('=== WS-B: migrate unconverted → rollback → verify marker/old-root bytes → re-migrate → D1–D6 → idempotent re-run ===')
  wsB = makeWs('mychat-w10c-B-')
  const B = (summary.B = { tmp: wsB.tmp, oldRoot: wsB.oldRoot, newRoot: wsB.newRoot, fixture: 'kitchen-sink', seed: { ok: true }, probes: wsB.probes.length, steps: [], phases: [], digests: [] })
  B.baseline = wsB.h0
  const recDigestB = (label, note = '') => {
    const d = rootDigest(wsB.oldRoot)
    const ok = d.sha256 === wsB.h0.sha256 && d.bytes === wsB.h0.bytes && d.files === wsB.h0.files
    B.digests.push({ label, note, oldRoot: d, equalsBaseline: ok })
    return ok
  }
  recDigestB('baseline (after seed_sled)')

  for (const [cmd, withLs, label] of [
    ['preflight', false, 'v6_preflight'],
    ['dump_sled', false, 'v6_dump_sled'],
    ['collect_files', false, 'v6_collect_files'],
    ['register_ls', true, 'v6_register_ls'],
    ['run', false, 'v6_run'],
  ]) {
    r = hrun(wsB, cmd, { withLs })
    const ph = phaseOf(wsB)
    if (cmd === 'preflight') B.preflight = { ok: r.ok, ms: r.ms, inventory: { ok: r.result?.ok, sled: r.result?.sled, files: r.result?.files?.counts, freeBytes: r.result?.freeBytes, requiredBytes: r.result?.requiredBytes, spaceOk: r.result?.spaceOk, v6: r.result?.v6, warnings: r.result?.warnings } }
    else B.steps.push({ step: `${label} (harness: ${cmd})`, ok: r.ok, ms: r.ms, error: r.error, phaseAfter: ph })
    B.phases.push({ after: label, phase: ph })
    recDigestB(`after ${label}`)
    log(`B ${label} ok=${r.ok} ms=${r.ms} phase=${ph}`)
  }
  // pre-rollback: record what exists inside v6
  const preRbState = readState(wsB)
  B.beforeRollback = { phase: preRbState?.phase, runId: preRbState?.runId, v6Exists: existsSync(wsB.newRoot), targetHash: targetDataHash(wsB.newRoot) }

  r = hrun(wsB, 'rollback')
  const rb = r.result
  const rbDir = rb?.rolledBackTo ?? null
  const rbState = rbDir ? readJsonIfExists(path.join(rbDir, 'migration', 'state.json')) : null
  const oldTopAfterRb = readdirSync(wsB.oldRoot).filter(n => n.startsWith('v6')).sort()
  B.rollback = {
    ok: r.ok,
    ms: r.ms,
    error: r.error,
    result: rb,
    v6ExistsAfter: existsSync(wsB.newRoot),
    rolledBackToExists: rbDir ? existsSync(rbDir) : false,
    rolledBackDirName: rbDir ? path.basename(rbDir) : null,
    rolledBackNamePatternOk: rbDir ? /^v6\.rolledback-\d+(-\d+)?$/.test(path.basename(rbDir)) : false,
    rolledBackInsideOldRoot: rbDir ? path.dirname(rbDir) === wsB.oldRoot : false,
    statePhaseInRenamedDir: rbState?.phase ?? null,
    v6Marker: oldTopAfterRb,
    oldRootUnchanged: recDigestB('after rollback', 'excluding v6.rolledback-*'),
  }
  B.rollback.oldRootRawHashIncludingRolledBack = treeHash(wsB.oldRoot).hash
  writeFileSync(path.join(REP_DIR, 'B-rollback.json'), JSON.stringify(B.rollback, null, 2))
  log(`B rollback ok=${r.ok} rolledBackTo=${rbDir ? path.basename(rbDir) : null} v6Gone=${!B.rollback.v6ExistsAfter} statePhase=${B.rollback.statePhaseInRenamedDir} oldRootUnchanged=${B.rollback.oldRootUnchanged}`)

  // re-migrate after rollback
  B.remigrate = { steps: [], phases: [] }
  for (const [cmd, withLs, label] of [
    ['preflight', false, 'v6_preflight'],
    ['dump_sled', false, 'v6_dump_sled'],
    ['collect_files', false, 'v6_collect_files'],
    ['register_ls', true, 'v6_register_ls'],
    ['run', false, 'v6_run'],
    ['verify', false, 'v6_verify'],
  ]) {
    r = hrun(wsB, cmd, { withLs })
    if (cmd === 'preflight') B.remigrate.preflight = { ok: r.ok, ms: r.ms, inventory: { ok: r.result?.ok, sled: r.result?.sled, files: r.result?.files?.counts, v6: r.result?.v6, warnings: r.result?.warnings } }
    else B.remigrate.steps.push({ step: `${label} (harness: ${cmd})`, ok: r.ok, ms: r.ms, error: r.error, phaseAfter: phaseOf(wsB), resultSummary: cmd === 'verify' ? undefined : (r.result && { status: r.result.status, alreadyComplete: r.result.alreadyComplete, total: r.result.total }) })
    B.remigrate.phases.push({ after: label, phase: phaseOf(wsB) })
    recDigestB(`re-migrate: after ${label}`)
    if (cmd === 'verify') writeFileSync(path.join(LOG_DIR, 'B-verify.stdout.log'), r.stdout + '\n--- stderr ---\n' + r.stderr)
    log(`B re-migrate ${label} ok=${r.ok} ms=${r.ms} phase=${phaseOf(wsB)}`)
  }
  const artB = harness.readMigrationArtifacts(wsB.newRoot)
  B.remigrate.state = artB.state
  B.remigrate.reportStatus = artB.report?.status
  copyTo(path.join(wsB.newRoot, 'migration', 'report.json'), path.join(REP_DIR, 'B-report.json'))
  copyTo(path.join(wsB.newRoot, 'migration', 'verify-node.json'), path.join(REP_DIR, 'B-verify-node.json'))
  copyTo(path.join(wsB.newRoot, 'migration', 'state.json'), path.join(REP_DIR, 'B-state.json'))
  B.remigrate.dChecks = dTable(artB.report)
  B.remigrate.spot = spotCheck(wsB, artB.report, artB.verify)
  B.remigrate.targetHash = targetDataHash(wsB.newRoot)
  // idempotency vs WS-A (same fixture; different tmp path only)
  const ca = entityCounts(artA.report)
  const cb = entityCounts(artB.report)
  B.remigrate.compareWithA = {
    entityCountDiffs: diffEntityCounts(ca, cb),
    sessionsA: A.spot.d4.sessionsFiles,
    sessionsB: B.remigrate.spot.d4.sessionsFiles,
    domainCountsA: A.spot.d6.domains,
    domainCountsB: B.remigrate.spot.d6.domains,
    domainsEqual: JSON.stringify(A.spot.d6.domains) === JSON.stringify(B.remigrate.spot.d6.domains),
    attachmentsA: A.spot.d6.attachments.files,
    attachmentsB: B.remigrate.spot.d6.attachments.files,
    vaultByKindA: A.spot.d5.vault.byKind,
    vaultByKindB: B.remigrate.spot.d5.vault.byKind,
  }
  // idempotent re-run on B
  r = hrun(wsB, 'run')
  B.remigrate.rerun = { ok: r.ok, ms: r.ms, error: r.error, result: r.result ? { status: r.result.status, alreadyComplete: r.result.alreadyComplete, skipped: r.result.skipped, skippedTotal: r.result.skippedTotal, srcTotal: r.result.srcTotal, phase: r.result.phase } : null, targetHashUnchanged: targetDataHash(wsB.newRoot) === B.remigrate.targetHash, oldRootUnchanged: recDigestB('B after idempotent re-run') }
  r = hrun(wsB, 'verify')
  const artB2 = harness.readMigrationArtifacts(wsB.newRoot)
  B.remigrate.reverify = { ok: r.ok, ms: r.ms, error: r.error, reportStatus: artB2.report?.status, checks: dTable(artB2.report), targetHashUnchanged: targetDataHash(wsB.newRoot) === B.remigrate.targetHash, oldRootUnchanged: recDigestB('B after idempotent re-verify') }
  log(`B re-migrate verify ok=${r.ok} status=${artB.report?.status} d=${JSON.stringify({ d1: B.remigrate.dChecks.d1?.ok, d2: B.remigrate.dChecks.d2?.ok, d3: B.remigrate.dChecks.d3?.ok, d4: B.remigrate.dChecks.d4?.ok, d5: B.remigrate.dChecks.d5?.ok, d6: B.remigrate.dChecks.d6?.ok })}`)
  log(`B vs A counts: diffs=${JSON.stringify(B.remigrate.compareWithA.entityCountDiffs)} sessions ${B.remigrate.compareWithA.sessionsA}/${B.remigrate.compareWithA.sessionsB} domainsEqual=${B.remigrate.compareWithA.domainsEqual}`)

  // verdict
  const allD = r => ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'].every(k => r?.[k]?.ok === true)
  summary.verdict = {
    wsA_complete: A.reportStatus === 'complete' && A.state?.phase === 'complete',
    wsA_D1_D6_all_ok: allD(A.dChecks),
    wsA_oldRootUnchangedAllSteps: A.digests.every(d => d.equalsBaseline),
    wsA_spot_clean: A.spot.d1.unaccounted === 0 && A.spot.d2.roundtripFail === 0 && A.spot.d3.check?.mismatches === 0 && A.spot.d5.probeHitsInV6 === 0 && A.spot.d5.stagingForbiddenHits === 0 && A.spot.d5.oldCipherPrefixInDomains.length === 0 && A.spot.d5.credentialsYamlFilesUnderDshHome.length === 0,
    wsA_rollbackRefusedAtComplete: A.rollbackAtComplete.refused === true && A.rollbackAtComplete.v6StillExists && A.rollbackAtComplete.targetHashUnchanged,
    wsA_idempotentRerun: A.rerun.ok && A.rerun.result?.alreadyComplete === true && A.rerun.targetHashUnchanged && A.reverify.ok && A.reverify.targetHashUnchanged && A.reverify.reportStatus === 'complete',
    wsB_rollback: B.rollback.ok && B.rollback.v6ExistsAfter === false && B.rollback.rolledBackToExists && B.rollback.rolledBackNamePatternOk && B.rollback.statePhaseInRenamedDir === 'rolled_back' && B.rollback.oldRootUnchanged,
    wsB_remigrate_complete: B.remigrate.reportStatus === 'complete' && B.remigrate.state?.phase === 'complete',
    wsB_remigrate_D1_D6_all_ok: allD(B.remigrate.dChecks),
    wsB_noDuplicatesVsA: B.remigrate.compareWithA.entityCountDiffs.length === 0 && B.remigrate.compareWithA.sessionsA === B.remigrate.compareWithA.sessionsB && B.remigrate.compareWithA.domainsEqual && B.remigrate.compareWithA.attachmentsA === B.remigrate.compareWithA.attachmentsB && JSON.stringify(B.remigrate.compareWithA.vaultByKindA) === JSON.stringify(B.remigrate.compareWithA.vaultByKindB),
    wsB_oldRootUnchangedAllSteps: B.digests.every(d => d.equalsBaseline),
    wsB_idempotentRerun: B.remigrate.rerun.ok && B.remigrate.rerun.result?.alreadyComplete === true && B.remigrate.rerun.targetHashUnchanged && B.remigrate.reverify.ok && B.remigrate.reverify.targetHashUnchanged && B.remigrate.reverify.reportStatus === 'complete',
  }
  summary.verdictAllPass = Object.values(summary.verdict).every(Boolean)
  log(`VERDICT: ${JSON.stringify(summary.verdict)} → allPass=${summary.verdictAllPass}`)
} catch (e) {
  summary.fatal = { message: String(e?.message ?? e), stack: String(e?.stack ?? '') }
  log(`FATAL: ${summary.fatal.message}`)
} finally {
  summary.finishedAt = new Date().toISOString()
  summary.logLines = logLines.length
  writeFileSync(path.join(EVID, 'logs', 'rehearse.log'), logLines.join('\n') + '\n')
  writeFileSync(path.join(REP_DIR, 'rehearsal-summary.json'), JSON.stringify(summary, null, 2))
  try {
    if (wsA) harness.cleanupWorkspace(wsA)
    if (wsB) harness.cleanupWorkspace(wsB)
    rmSync(stageDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    /* ignore cleanup errors */
  }
  console.log(`summary → ${path.join(REP_DIR, 'rehearsal-summary.json')}`)
  if (summary.fatal) process.exitCode = 1
}

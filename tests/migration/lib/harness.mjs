/**
 * tests/migration/lib/harness.mjs — drivers for the W4 migration entry points under test.
 *
 * Two black-box surfaces (frozen design/00-FREEZE.md C6 + W4-A/W4-B interface notes):
 *   1. Rust non-GUI harness: a `#[test]` named `w4_harness_entry` inside the lib test binary,
 *      driven by env vars and printing exactly one `MYCHAT_HARNESS_RESULT {json}` line.
 *        MYCHAT_W4_HARNESS = preflight|dump_sled|collect_files|register_ls|run|verify|rollback|all|seed_sled
 *        MYCHAT_OLD_ROOT / MYCHAT_NEW_ROOT / MYCHAT_HARNESS_FORCE / MYCHAT_HARNESS_LS_FILE / MYCHAT_HARNESS_SLED_SRC
 *   2. Node migrate CLI: <kernel>/app/node_modules/@mychat/kernel-migrate/lib/cli.js
 *        --phase convert|verify --old-root <old> --new-root <v6> [--force]
 *      run by the bundled <kernel>/node/node.exe (24.22.3).
 *
 * Nothing here touches %APPDATA% or ~/.dsh: every path is a throw-away os.tmpdir() directory.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { materializeLegacyRoot, treeHash, writeLocalStorageFile, writeSledSourceDir } from '../../fixtures/lib/fixture-builder.mjs'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
export const SRC_TAURI = path.join(REPO_ROOT, 'src-tauri')
export const DEFAULT_KERNEL_DIR = path.join(SRC_TAURI, 'resources', 'kernel')
export const HARNESS_TEST_NAME = 'w4_harness_entry'
export const RESULT_MARKER = 'MYCHAT_HARNESS_RESULT '

/** Proxy env vars are stripped for every child (BRIEF: unset HTTP(S)_PROXY… before cargo/node). */
const PROXY_VARS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'grpc_proxy']

export function cleanEnv(extra = {}) {
  const env = { ...process.env }
  for (const k of PROXY_VARS) delete env[k]
  return { ...env, ...extra }
}

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex')
}

export function readJson(p) {
  return JSON.parse(readFileSync(p, 'utf8'))
}

export function readJsonIfExists(p) {
  try {
    return JSON.parse(readFileSync(p, 'utf8'))
  } catch {
    return null
  }
}

// ── Rust harness binary discovery ────────────────────────────────────────────

let harnessExeCache // undefined = not resolved yet; null = unavailable
let harnessUnavailableReason = ''

/**
 * Build (if needed) and locate the `cargo test --lib` executable, then check whether it
 * contains the `w4_harness_entry` test. Returns {exe} or {exe:null, reason}.
 */
export function locateHarnessExe({ timeoutMs = 15 * 60 * 1000 } = {}) {
  if (harnessExeCache !== undefined) {
    return harnessExeCache ? { exe: harnessExeCache, reason: '' } : { exe: null, reason: harnessUnavailableReason }
  }
  const cargo = process.platform === 'win32' ? 'cargo.exe' : 'cargo'
  const args = ['test', '--manifest-path', path.join(SRC_TAURI, 'Cargo.toml'), '--lib', '--no-run', '--message-format=json']
  const r = spawnSync(cargo, args, { encoding: 'utf8', env: cleanEnv(), timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, cwd: REPO_ROOT })
  if (r.error || r.status !== 0) {
    harnessExeCache = null
    harnessUnavailableReason = `cargo test --lib --no-run failed (status ${r.status}): ${String((r.stderr ?? r.error ?? '').slice(-800))}`
    return { exe: null, reason: harnessUnavailableReason }
  }
  let exe = null
  for (const line of String(r.stdout ?? '').split(/\r?\n/)) {
    if (!line.startsWith('{')) continue
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      continue
    }
    if (msg.reason === 'compiler-artifact' && msg.executable && msg.target && (msg.target.kind ?? []).some(k => k === 'lib' || k === 'rlib') && msg.profile?.test) {
      exe = msg.executable
    }
  }
  if (!exe || !existsSync(exe)) {
    harnessExeCache = null
    harnessUnavailableReason = 'cargo reported no lib test executable'
    return { exe: null, reason: harnessUnavailableReason }
  }
  const list = spawnSync(exe, ['--list'], { encoding: 'utf8', env: cleanEnv(), timeout: 60 * 1000 })
  const listed = String(list.stdout ?? '')
  if (!listed.includes(`${HARNESS_TEST_NAME}: test`)) {
    harnessExeCache = null
    harnessUnavailableReason = `Rust harness test "${HARNESS_TEST_NAME}" not found in ${path.relative(REPO_ROOT, exe)} (W4-A code not landed/compiled?)`
    return { exe: null, reason: harnessUnavailableReason }
  }
  harnessExeCache = exe
  return { exe, reason: '' }
}

/**
 * Run one Rust harness command. Returns {ok, command, result, error, stdout, stderr, durationMs, exitCode}.
 * Judge by the `MYCHAT_HARNESS_RESULT` marker (test runner exit codes are about the #[test], not the command).
 */
export function runHarnessCommand(command, { oldRoot, newRoot, force = false, lsFile, sledSrcDir, extraEnv = {}, timeoutMs = 10 * 60 * 1000 } = {}) {
  const { exe, reason } = locateHarnessExe()
  if (!exe) return { ok: false, unavailable: true, command, error: reason, stdout: '', stderr: '', durationMs: 0 }
  const env = cleanEnv({
    MYCHAT_W4_HARNESS: command,
    ...(oldRoot ? { MYCHAT_OLD_ROOT: oldRoot } : {}),
    ...(newRoot ? { MYCHAT_NEW_ROOT: newRoot } : {}),
    ...(force ? { MYCHAT_HARNESS_FORCE: '1' } : {}),
    ...(lsFile ? { MYCHAT_HARNESS_LS_FILE: lsFile } : {}),
    ...(sledSrcDir ? { MYCHAT_HARNESS_SLED_SRC: sledSrcDir } : {}),
    ...extraEnv,
  })
  const t0 = Date.now()
  const r = spawnSync(exe, [HARNESS_TEST_NAME, '--nocapture', '--test-threads=1'], { encoding: 'utf8', env, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, cwd: REPO_ROOT })
  const durationMs = Date.now() - t0
  const stdout = String(r.stdout ?? '')
  const stderr = String(r.stderr ?? '')
  // libtest prints "test legacy_migration::harness::w4_harness_entry ... " without a newline before our println,
  // so the marker can sit mid-line: take everything after the marker up to the end of that line.
  const markerAt = stdout.indexOf(RESULT_MARKER)
  const line = markerAt >= 0 ? stdout.slice(markerAt, stdout.indexOf('\n', markerAt) === -1 ? undefined : stdout.indexOf('\n', markerAt)) : null
  if (!line) {
    return {
      ok: false,
      command,
      error: `no ${RESULT_MARKER.trim()} line on stdout (exit ${r.status}${r.error ? `, ${r.error.message}` : ''}): ${(stderr || stdout).slice(-1200)}`,
      stdout,
      stderr,
      durationMs,
      exitCode: r.status,
    }
  }
  let parsed
  try {
    parsed = JSON.parse(line.slice(RESULT_MARKER.length))
  } catch (e) {
    return { ok: false, command, error: `unparseable harness result: ${e.message}`, stdout, stderr, durationMs, exitCode: r.status }
  }
  return {
    ok: parsed.ok === true,
    command,
    result: parsed.result,
    error: parsed.error,
    parsed,
    stdout,
    stderr,
    durationMs,
    exitCode: r.status,
  }
}

// ── migrate CLI discovery ────────────────────────────────────────────────────

/** Locate the assembled kernel's migrate CLI + bundled node.exe. */
export function locateMigrateCli(kernelDir = process.env.MYCHAT_KERNEL_DIR || DEFAULT_KERNEL_DIR) {
  const nodeExe = path.join(kernelDir, 'node', process.platform === 'win32' ? 'node.exe' : 'node')
  const cli = path.join(kernelDir, 'app', 'node_modules', '@mychat', 'kernel-migrate', 'lib', 'cli.js')
  const missing = []
  if (!existsSync(nodeExe)) missing.push(path.relative(REPO_ROOT, nodeExe))
  if (!existsSync(cli)) missing.push(path.relative(REPO_ROOT, cli))
  if (missing.length > 0) {
    return { available: false, reason: `assembled kernel migrate CLI missing: ${missing.join(', ')} (run \`node sidecar/build.mjs kernel-migrate\` then \`node scripts/assemble-kernel.mjs\`)` }
  }
  return { available: true, nodeExe, cli, kernelDir, reason: '' }
}

/** Env the CLI expects when invoked directly (W4-B contract §1). */
function cliEnv(oldRoot, newRoot, extra = {}) {
  return cleanEnv({
    DSH_HOME: path.join(newRoot, 'dsh-home'),
    MYCHAT_DATA_ROOT: newRoot,
    MYCHAT_MIGRATION_DIR: path.join(newRoot, 'migration'),
    NODE_ENV: 'production',
    DSH_TELEMETRY_DISABLED: '1',
    ...extra,
  })
}

function parseNdjson(stdout) {
  const lines = []
  for (const raw of String(stdout).split(/\r?\n/)) {
    const t = raw.trim()
    if (!t.startsWith('{')) continue
    try {
      lines.push(JSON.parse(t))
    } catch {
      // non-JSON stdout is just log noise
    }
  }
  return lines
}

/** Run the migrate CLI to completion. Returns {ok, exitCode, result, lines, stdout, stderr, durationMs}. */
export function runMigrateCli({ phase, oldRoot, newRoot, force = false, extraArgs = [], extraEnv = {}, timeoutMs = 10 * 60 * 1000, kernelDir } = {}) {
  const cli = locateMigrateCli(kernelDir)
  if (!cli.available) return { ok: false, unavailable: true, error: cli.reason, lines: [], stdout: '', stderr: '', exitCode: null }
  const args = [cli.cli, '--phase', phase, '--old-root', oldRoot, '--new-root', newRoot, ...(force ? ['--force'] : []), ...extraArgs]
  const t0 = Date.now()
  // cwd = <new-root> per W4-B contract, but it may not exist yet (missing-staging / missing-old-root cases)
  const cwd = existsSync(newRoot) ? newRoot : REPO_ROOT
  const r = spawnSync(cli.nodeExe, args, { encoding: 'utf8', env: cliEnv(oldRoot, newRoot, extraEnv), timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, cwd, input: '' })
  const durationMs = Date.now() - t0
  const stdout = String(r.stdout ?? '')
  const stderr = String(r.stderr ?? '')
  const lines = parseNdjson(stdout)
  const result = [...lines].reverse().find(l => l.type === 'result') ?? null
  return {
    ok: r.status === 0 && result?.ok !== false,
    exitCode: r.status,
    result,
    lines,
    stdout,
    stderr,
    durationMs,
    error: r.error ? r.error.message : undefined,
  }
}

/**
 * Spawn `--phase convert` and kill it (SIGKILL/TerminateProcess) as soon as `shouldKill(line, state)`
 * returns true for a stdout NDJSON line (used for the interruption / resume-resilience test).
 * Resolves {killed, killedAfter, lines, exitCode, signal}.
 */
export function runMigrateCliAndKillOnProgress({ oldRoot, newRoot, shouldKill, killDelayMs = 0, killAfterMs = 0, timeoutMs = 5 * 60 * 1000, kernelDir } = {}) {
  const cli = locateMigrateCli(kernelDir)
  if (!cli.available) return Promise.resolve({ unavailable: true, error: cli.reason, lines: [], killed: false })
  return new Promise(resolve => {
    const child = spawn(cli.nodeExe, [cli.cli, '--phase', 'convert', '--old-root', oldRoot, '--new-root', newRoot], {
      env: cliEnv(oldRoot, newRoot),
      cwd: newRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const lines = []
    let buf = ''
    let killed = false
    let killedAfter = -1
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      try {
        child.kill('SIGKILL')
      } catch {
        /* ignore */
      }
    }, timeoutMs)
    // optional wall-clock interruption: kill mid-convert even if no progress line was emitted yet
    let killTimer = null
    if (killAfterMs > 0) {
      killTimer = setTimeout(() => {
        if (!settled && !killed) {
          killed = true
          killedAfter = lines.length
          try {
            child.kill('SIGKILL')
          } catch {
            /* ignore */
          }
        }
      }, killAfterMs)
    }
    const finish = (exitCode, signal) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      resolve({ unavailable: false, killed, killedAfter, lines, exitCode, signal, stderr })
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      buf += chunk
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        const raw = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (!raw.startsWith('{')) continue
        let obj
        try {
          obj = JSON.parse(raw)
        } catch {
          continue
        }
        lines.push(obj)
        if (!killed && shouldKill(obj, lines)) {
          killed = true
          killedAfter = lines.length
          if (killDelayMs > 0) setTimeout(() => child.kill('SIGKILL'), killDelayMs)
          else child.kill('SIGKILL')
        }
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', c => {
      stderr += c
      if (stderr.length > 100_000) stderr = stderr.slice(-50_000)
    })
    child.on('error', err => {
      stderr += String(err?.message ?? err)
      finish(null, null)
    })
    child.on('exit', (code, signal) => finish(code, signal))
    child.stdin.end()
  })
}

// ── workspace helpers ────────────────────────────────────────────────────────

const tempDirs = []

/** Create a throw-away workspace: <tmp>/com.my-chat (old root) + <tmp>/com.my-chat/v6 (new root). */
export function createWorkspace(fixtureName, prefix = 'mychat-w4c-', { tmpDir } = {}) {
  // tmpDir lets a test re-create a workspace at the SAME path (e.g. control vs interrupted run with identical
  // legacy absolute paths embedded in old records such as avatarPath / image_path)
  let tmp
  if (tmpDir) {
    if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    mkdirSync(tmpDir, { recursive: true })
    tmp = tmpDir
  } else {
    tmp = mkdtempSync(path.join(os.tmpdir(), prefix))
  }
  tempDirs.push(tmp)
  const oldRoot = path.join(tmp, 'com.my-chat')
  const newRoot = path.join(oldRoot, 'v6')
  const materialized = materializeLegacyRoot(fixtureName, oldRoot)
  const sledSrcDir = path.join(tmp, 'sled-src')
  writeSledSourceDir(materialized.sled, sledSrcDir)
  const lsFile = writeLocalStorageFile(materialized.localStorageEntries, path.join(tmp, 'localstorage.entries.json'))
  return { tmp, oldRoot, newRoot, materialized, sledSrcDir, lsFile, fixtureName }
}

/** Seed <oldRoot>/sled_db from the fixture (Rust harness `seed_sled`). */
export function seedSled(ws) {
  return runHarnessCommand('seed_sled', { oldRoot: ws.oldRoot, newRoot: ws.newRoot, sledSrcDir: ws.sledSrcDir })
}

/** Materialize + seed + run one harness command (with the localStorage file passed). */
export function harnessStep(ws, command, { force = false, withLs = true, extraEnv = {} } = {}) {
  return runHarnessCommand(command, {
    oldRoot: ws.oldRoot,
    newRoot: ws.newRoot,
    force,
    lsFile: withLs ? ws.lsFile : undefined,
    extraEnv,
  })
}

/** Clean up a workspace (call in after() hooks). */
export function cleanupWorkspace(ws) {
  if (!ws?.tmp) return
  try {
    rmSync(ws.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    /* temp dirs under os.tmpdir() — ignore locks */
  }
}

export function cleanupAllWorkspaces() {
  for (const ws of tempDirs.splice(0)) cleanupWorkspace({ tmp: ws })
}

/** Hash of the old root (v6 excluded — v6 lives inside it per C1). */
export function oldRootHash(ws) {
  return treeHash(ws.oldRoot, { exclude: ['v6'] }).hash
}

/** Hash of all migrated target data (domains + sessions + files + vault), excluding logs/migration bookkeeping. */
export function targetDataHash(newRoot) {
  const h = createHash('sha256')
  const include = [
    'dsh-home/data',
    'dsh-home/sessions',
    'dsh-home/attachments',
    'files',
    'secrets/vault.json',
  ]
  for (const rel of include) {
    const abs = path.join(newRoot, ...rel.split('/'))
    if (!existsSync(abs)) continue
    if (statSync(abs).isFile()) {
      h.update(rel)
      h.update('\0')
      h.update(sha256Hex(readFileSync(abs)))
      h.update('\n')
    } else {
      const t = treeHash(abs)
      h.update(`${rel}:${t.hash}:${t.files}\n`)
    }
  }
  return h.digest('hex')
}

/** Read <v6>/migration/{state.json,report.json,verify-node.json,progress.json} if present. */
export function readMigrationArtifacts(newRoot) {
  const mig = path.join(newRoot, 'migration')
  return {
    migDir: mig,
    state: readJsonIfExists(path.join(mig, 'state.json')),
    report: readJsonIfExists(path.join(mig, 'report.json')),
    verify: readJsonIfExists(path.join(mig, 'verify-node.json')),
    progress: readJsonIfExists(path.join(mig, 'progress.json')),
    inventory: readJsonIfExists(path.join(mig, 'staging', 'inventory.json')),
    secretsIndex: readJsonIfExists(path.join(mig, 'staging', 'secrets-index.json')),
    filesManifest: readJsonIfExists(path.join(mig, 'staging', 'files-manifest.json')),
  }
}

// ── output scanners ──────────────────────────────────────────────────────────

/** Walk every file under `dir` (utf8 text or binary; bytes are searched) → [{rel, size}]. */
export function walkFiles(dir) {
  if (!existsSync(dir)) return []
  const out = []
  const walk = rel => {
    for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) walk(r)
      else if (e.isFile()) out.push(r)
    }
  }
  walk('')
  return out.sort()
}

/**
 * Scan all files under `dir` for any of `needles` (plain substrings, searched over raw bytes
 * as utf8). Returns [{rel, needle}] hits. Empty array = no leak.
 */
export function scanForNeedles(dir, needles) {
  const hits = []
  for (const rel of walkFiles(dir)) {
    const buf = readFileSync(path.join(dir, ...rel.split('/')))
    for (const n of needles) {
      if (n && buf.includes(Buffer.from(n, 'utf8'))) hits.push({ rel, needle: n })
    }
  }
  return hits
}

/**
 * Secrets staging/report/ledger/progress/logs scanner: any old ciphertext prefix or obvious
 * key-looking plaintext marker that must never be written to v6 (D5).
 *   - `ENC:` / `enc:v1:` ciphertext prefixes (they belong to the old root only)
 *   - raw secret markers other than the `@@secret:<REF>` placeholder
 * `@@secret:<REF>` is the ONLY permitted form.
 */
export function scanForbiddenSecretForms(dir) {
  const rules = [
    { id: 'dpapi-enc-prefix', re: /(?<![A-Za-z0-9_])ENC:[A-Za-z0-9+/=]{8,}/g },
    { id: 'mcp-enc-v1-prefix', re: /(?<![A-Za-z0-9_])enc:v1:[A-Za-z0-9+/=]{8,}/g },
    // a `@@secret:` must be followed by a well-formed REF (the reference name itself is the placeholder; no trailing @@).
    // `secrets-index.json` declares "secretPrefix":"@@secret:" (followed by a quote) — not a marker.
    { id: 'raw-secret-marker', re: /@@secret:(?!MYCHAT_(?:MODEL|TPL|SETTING|MCP)_[A-Z0-9_]+(?![A-Za-z0-9_]))[^\s"]/g },
  ]
  const hits = []
  for (const rel of walkFiles(dir)) {
    const text = readFileSync(path.join(dir, ...rel.split('/'))).toString('utf8')
    for (const rule of rules) {
      for (const m of text.matchAll(rule.re)) hits.push({ rel, rule: rule.id, preview: m[0].slice(0, 12) + '…' })
    }
  }
  return hits
}

/** Collect the `@@secret:<REF>` refs used in a text blob. */
export function extractSecretRefs(text) {
  return [...text.matchAll(/@@secret:([A-Z0-9_]+)/g)].map(m => m[1])
}

/** Recursive JSON value walk helper. */
export function* walkJson(node, pathArr = []) {
  yield [pathArr, node]
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) yield* walkJson(node[i], [...pathArr, i])
  } else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) yield* walkJson(v, [...pathArr, k])
  }
}

export { statSync, writeFileSync }

/**
 * tests/fixtures/lib/fixture-builder.mjs — materialize the synthetic v0.5.0 fixtures
 * (tests/fixtures/legacy-v050/{minimal,kitchen-sink}) into a throw-away legacy root.
 *
 * Pure Node (no repo imports). Only ever writes inside the caller-provided temp directory.
 *
 * What it does
 *   materializeLegacyRoot(name, oldRootAbs):
 *     1. copies <fixture>/disk/** into <oldRoot>/ (text files get placeholders resolved,
 *        binaries are copied byte-for-byte);
 *     2. creates the v0.5.0 pre-created empty dirs (emptyDirs);
 *     3. returns the resolved sled tree map (raw old key → raw old value text), with
 *        @@dpapi:<label>@@ / @@dpapi-locked:<label>@@ / @@OLDROOT@@ resolved.
 *   writeSledSourceDir(resolvedSled, dir):   <dir>/<tree>.jsonl  {"key","value"} lines
 *        → MYCHAT_HARNESS_SLED_SRC for W4-A's harness `seed_sled`
 *   writeLocalStorageFile(entries, file):    [{key,value}] JSON → MYCHAT_HARNESS_LS_FILE
 *
 * DPAPI blobs are created at test time (DPAPI is bound to the current Windows user, so static
 * ciphertext cannot be checked in): PowerShell `ProtectedData.Protect(bytes, $null, CurrentUser)`
 * calls the same CryptProtectData(…, CRYPTPROTECT_UI_FORBIDDEN, no entropy) the Rust code uses.
 * All plaintexts are synthetic (see fixture.json → secrets) and are never real credentials.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const FIXTURES_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'legacy-v050')
export const REPO_ROOT = path.resolve(FIXTURES_ROOT, '..', '..', '..')
export const FIXTURE_NAMES = ['minimal', 'kitchen-sink']

const TEXT_EXT = new Set(['.json', '.md', '.txt', '.js', '.mjs', '.log', '.marker', '.part', '.stub', '.content', '.game', '.plugin'])
const BINARY_EXT = new Set(['.png'])

const DPAPI_BLOB_PREFIX = 'AQAAANCMnd8BFdERjHoAwE/Cl+s'
const PLACEHOLDER_RE = /@@(dpapi-locked:([A-Za-z0-9_]+)|dpapi:([A-Za-z0-9_]+)|OLDROOT)@@/g

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex')
}

/** Load fixture.json + localstorage.json (unresolved — placeholders still in place). */
export function loadFixture(name) {
  if (!FIXTURE_NAMES.includes(name)) throw new Error(`unknown fixture: ${name}`)
  const dir = path.join(FIXTURES_ROOT, name)
  const fixture = JSON.parse(readFileSync(path.join(dir, 'fixture.json'), 'utf8'))
  const localStorage = JSON.parse(readFileSync(path.join(dir, fixture.localStorageFile ?? 'localstorage.json'), 'utf8'))
  return { name, dir, diskDir: path.join(dir, fixture.diskDir ?? 'disk'), fixture, localStorage }
}

export function isDpapiAvailable() {
  if (process.platform !== 'win32') return false
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8' })
  return r.status === 0 && /^\d+/.test((r.stdout ?? '').trim())
}

const dpapiCache = new Map()

/**
 * Encrypt a batch of synthetic plaintexts with Windows DPAPI (CurrentUser, no entropy).
 * @param {Record<string,string>} plaintextByLabel
 * @returns {Record<string,string>} label → base64 DPAPI blob
 */
export function dpapiProtectBatch(plaintextByLabel) {
  const missing = Object.keys(plaintextByLabel).filter(k => !dpapiCache.has(k))
  if (missing.length > 0) {
    if (!isDpapiAvailable()) throw new Error('DPAPI unavailable: Windows PowerShell with System.Security.ProtectedData is required')
    const input = Object.fromEntries(missing.map(k => [k, Buffer.from(plaintextByLabel[k], 'utf8').toString('base64')]))
    const ps = [
      'Add-Type -AssemblyName System.Security;',
      '$raw = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:MC_DPAPI_INPUT));',
      '$in = $raw | ConvertFrom-Json;',
      '$out = [ordered]@{};',
      'foreach ($p in $in.PSObject.Properties) {',
      '  $plain = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$p.Value));',
      '  $bytes = [Text.Encoding]::UTF8.GetBytes($plain);',
      '  $blob = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
      '  $out[$p.Name] = [Convert]::ToBase64String($blob);',
      '}',
      '$out | ConvertTo-Json -Compress',
    ].join('\n')
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      env: { ...process.env, MC_DPAPI_INPUT: Buffer.from(JSON.stringify(input), 'utf8').toString('base64') },
      maxBuffer: 8 * 1024 * 1024,
    })
    if (r.status !== 0) throw new Error(`DPAPI protect failed (exit ${r.status}): ${(r.stderr ?? '').slice(0, 500)}`)
    let parsed
    try {
      parsed = JSON.parse((r.stdout ?? '').trim())
    } catch (e) {
      throw new Error(`DPAPI protect returned non-JSON output: ${(r.stdout ?? '').slice(0, 200)}`)
    }
    for (const k of missing) {
      const blob = parsed[k]
      if (typeof blob !== 'string' || !blob.startsWith(DPAPI_BLOB_PREFIX)) throw new Error(`DPAPI protect: unexpected blob for ${k}`)
      dpapiCache.set(k, blob)
    }
  }
  return Object.fromEntries(Object.keys(plaintextByLabel).map(k => [k, dpapiCache.get(k)]))
}

/** Deterministic bytes that are NOT a valid DPAPI blob → CryptUnprotectData must fail (locked path). */
export function lockedBlob(label) {
  return Buffer.from(`NOT-A-DPAPI-BLOB::${label}::` + 'x'.repeat(48), 'utf8').toString('base64')
}

/**
 * Decrypt a base64 DPAPI blob produced by dpapiProtectBatch (same user). Test-only round-trip
 * proof that the fixture ciphertexts are genuine DPAPI blobs. Throws when the blob is invalid.
 */
export function dpapiUnprotect(blobB64) {
  const ps = [
    'Add-Type -AssemblyName System.Security;',
    '$blob = [Convert]::FromBase64String($env:MC_DPAPI_BLOB);',
    '$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($blob, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
    '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([Text.Encoding]::UTF8.GetString($plain)))',
  ].join('\n')
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
    env: { ...process.env, MC_DPAPI_BLOB: blobB64 },
    timeout: 30000,
  })
  if (r.status !== 0) throw new Error(`DPAPI unprotect failed (exit ${r.status}): ${(r.stderr ?? '').slice(0, 300)}`)
  return Buffer.from((r.stdout ?? '').trim(), 'base64').toString('utf8')
}

/** Resolve @@…@@ placeholders in a string. `dpapi` = label → base64 blob. */
export function resolvePlaceholders(text, { oldRootAbs, dpapi }) {
  // Every @@OLDROOT@@ use is inside a JSON string literal (avatarPath / image_path), so the
  // Windows path must be JSON-escaped (single backslashes doubled) to keep the JSON valid.
  const oldRootWin = oldRootAbs.replace(/\\/g, '\\\\')
  return text.replace(PLACEHOLDER_RE, (_m, whole, lockedLabel, dpapiLabel) => {
    if (whole === 'OLDROOT') return oldRootWin
    if (lockedLabel !== undefined) return lockedBlob(lockedLabel)
    if (dpapiLabel !== undefined) {
      if (!dpapi || !(dpapiLabel in dpapi)) throw new Error(`no DPAPI plaintext registered for label "${dpapiLabel}"`)
      return dpapi[dpapiLabel]
    }
    throw new Error(`unresolved placeholder ${_m}`)
  })
}

/** Collect every @@dpapi:<label>@@ label referenced by a fixture (sled values + text disk files). */
export function collectDpapiLabels(loaded) {
  const labels = new Set()
  const scan = s => {
    for (const m of s.matchAll(PLACEHOLDER_RE)) {
      if (m[3]) labels.add(m[3])
    }
  }
  for (const tree of Object.values(loaded.fixture.sled.trees)) {
    for (const v of Object.values(tree)) scan(String(v))
  }
  const walk = rel => {
    for (const e of readdirSync(path.join(loaded.diskDir, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name)
      if (e.isDirectory()) walk(r)
      else if (isTextFile(r)) scan(readFileSync(path.join(loaded.diskDir, r), 'utf8'))
    }
  }
  walk('')
  return [...labels].sort()
}

function isTextFile(rel) {
  const ext = path.extname(rel).toLowerCase()
  if (BINARY_EXT.has(ext)) return false
  if (TEXT_EXT.has(ext)) return true
  return false
}

/**
 * Materialize a fixture into `oldRootAbs` (the caller passes `<tmp>/roaming/com.my-chat`).
 * @returns {{name, oldRoot, fixture, expectations, secrets, sled: Record<string, Record<string,string>>,
 *            localStorageEntries: {key:string,value:string}[], diskFiles: string[]}}
 */
export function materializeLegacyRoot(name, oldRootAbs, { resolveSecrets = true } = {}) {
  const loaded = loadFixture(name)
  const { fixture } = loaded
  if (existsSync(oldRootAbs)) rmSync(oldRootAbs, { recursive: true, force: true })
  mkdirSync(oldRootAbs, { recursive: true })

  let dpapi = null
  if (resolveSecrets) {
    const labels = collectDpapiLabels(loaded)
    const plain = {}
    for (const l of labels) {
      if (!(l in fixture.secrets.dpapi)) throw new Error(`fixture ${name}: missing secrets.dpapi["${l}"]`)
      plain[l] = fixture.secrets.dpapi[l]
    }
    dpapi = dpapiProtectBatch(plain)
  }
  const resolve = s => (resolveSecrets ? resolvePlaceholders(s, { oldRootAbs, dpapi }) : s)

  // 1. disk files
  const diskFiles = []
  const walk = rel => {
    for (const e of readdirSync(path.join(loaded.diskDir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? path.join(rel, e.name) : e.name
      const src = path.join(loaded.diskDir, r)
      const dst = path.join(oldRootAbs, r)
      if (e.isDirectory()) {
        mkdirSync(dst, { recursive: true })
        walk(r)
      } else {
        mkdirSync(path.dirname(dst), { recursive: true })
        if (isTextFile(r)) {
          const text = readFileSync(src, 'utf8')
          writeFileSync(dst, resolve(text), 'utf8')
        } else {
          cpSync(src, dst)
        }
        diskFiles.push(r.split(path.sep).join('/'))
      }
    }
  }
  walk('')
  diskFiles.sort()

  // 2. v0.5.0 pre-created empty dirs (conversations/, skills/, …)
  for (const d of fixture.emptyDirs ?? []) mkdirSync(path.join(oldRootAbs, ...d.split('/')), { recursive: true })

  // 3. resolved sled values (raw old text)
  const sled = {}
  for (const [tree, kv] of Object.entries(fixture.sled.trees)) {
    sled[tree] = {}
    for (const [k, v] of Object.entries(kv)) sled[tree][k] = resolve(String(v))
  }

  // 4. localStorage entries as [{key,value}]
  const localStorageEntries = Object.entries(loaded.localStorage).map(([key, value]) => ({ key, value: String(value) }))

  return {
    name,
    oldRoot: oldRootAbs,
    fixture,
    expectations: fixture.expectations,
    secrets: fixture.secrets,
    sled,
    localStorageEntries,
    diskFiles,
  }
}

/** Byte-order compare for sled key ordering (sled iterates keys in byte order). */
function compareSledKey(a, b) {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
}

/**
 * Write `<dir>/<tree>.jsonl` (`{"key","value"}` per line, sled key byte order)
 * for W4-A's harness `seed_sled` (MYCHAT_HARNESS_SLED_SRC).
 */
export function writeSledSourceDir(resolvedSled, dir) {
  mkdirSync(dir, { recursive: true })
  const files = []
  for (const [tree, kv] of Object.entries(resolvedSled)) {
    const lines = Object.keys(kv)
      .sort(compareSledKey)
      .map(k => JSON.stringify({ key: k, value: kv[k] }))
    const file = path.join(dir, `${tree}.jsonl`)
    writeFileSync(file, lines.join('\n') + (lines.length > 0 ? '\n' : ''), 'utf8')
    files.push(file)
  }
  return files
}

/** Write a `[{key,value}]` JSON file for MYCHAT_HARNESS_LS_FILE. */
export function writeLocalStorageFile(entries, file) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(entries, null, 2) + '\n', 'utf8')
  return file
}

/** List files (POSIX relative paths, sorted) under `dir`. Missing dir → []. */
export function listFiles(dir) {
  if (!existsSync(dir)) return []
  const out = []
  const walk = rel => {
    for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) walk(r)
      else if (e.isFile()) out.push(r)
    }
  }
  walk('')
  return out.sort()
}

/**
 * Deterministic directory fingerprint: sha256 over sorted "<rel>\0<fileSha256>\n" lines.
 * Used to assert "old root unchanged" and "target unchanged on re-run".
 */
export function treeHash(dir, { exclude = [] } = {}) {
  const skip = exclude.map(e => (e.endsWith('/') ? e : `${e}/`))
  const files = listFiles(dir).filter(f => !skip.some(s => f === s.slice(0, -1) || f.startsWith(s)))
  const h = createHash('sha256')
  for (const f of files) {
    h.update(f)
    h.update('\0')
    h.update(sha256Hex(readFileSync(path.join(dir, ...f.split('/')))))
    h.update('\n')
  }
  return { hash: h.digest('hex'), files: files.length }
}

/** Find a file's size (helper for tests). */
export function fileSize(p) {
  return statSync(p).size
}

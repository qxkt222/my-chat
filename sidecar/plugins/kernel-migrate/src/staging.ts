/**
 * Staging reader — the ONLY way the CLI learns about old data that carried secrets. Rust writes it
 * under `<v6>/migration/staging/` (sled/, secrets-index.json, files-manifest.json, adapters/,
 * localstorage.json, inventory.json); node sees only refs and ok/locked status, never plaintext.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { FatalMigrationError } from './paths'
import type { MigratePaths } from './paths'
import { isPlainObject, sha256Hex, toPosix } from './util'

export interface SledLine {
  tree: string
  key: string
  /** UTF-8 value text (raw sled value, redacted by Rust); for base64 lines the decoded bytes are in `bytes`. */
  value: string
  encoding: 'utf8' | 'base64'
  bytes?: Buffer
  valueSha256?: string
  redacted: boolean
  /** Dump arrival order inside its tree (tie-break for equal sort keys). */
  index: number
}

export interface SecretEntry {
  ref: string
  k?: string
  src?: string
  status: 'ok' | 'locked'
}

export interface ManifestEntry {
  path: string
  entity?: string
  size?: number
  sha256?: string
  copiedTo?: string | null
}

export interface Manifest {
  v?: number
  generatedAt?: string
  entries: ManifestEntry[]
  counts?: Record<string, any>
  dropped?: any[]
  warnings?: any[]
}

export interface AdapterStaging {
  file: string
  relPath: string
  raw: string
  parsed: any | null
  sha256: string
}

export interface StagingWarning {
  code: string
  detail: string
}

export interface Staging {
  trees: Map<string, SledLine[]>
  treeOrder: string[]
  secrets: Map<string, SecretEntry>
  secretEntries: SecretEntry[]
  secretCounts: { ok: number; locked: number }
  manifest: Manifest
  lsEntries: Array<{ key: string; value: string }>
  lsMap: Map<string, string>
  adapters: AdapterStaging[]
  inventory: any | null
  state: any | null
  warnings: StagingWarning[]
  fingerprint: string
  files: string[]
}

export function isKnownSledTree(tree: string): boolean {
  return KNOWN_TREES.has(tree)
}

/** The 19 known old sled trees (W1-C §2.2). */
export const KNOWN_TREES: ReadonlySet<string> = new Set([
  'conversations',
  'messages',
  'models',
  'settings',
  'knowledge_bases',
  'knowledge_files',
  'knowledge_chunks',
  'memories',
  'skills',
  'mcp_servers',
  'mcp_permissions',
  'mcp_grants',
  'mcp_audit',
  'mcp_lite_tools',
  'teams',
  'team_messages',
  'draw_history',
  'plugins',
  'db_meta',
])

function readJsonTolerant(file: string, warnings: StagingWarning[], fallback: any): any {
  if (!existsSync(file)) return fallback
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    warnings.push({ code: 'staging-invalid-json', detail: path.basename(file) })
    return fallback
  }
}

function readFileBytes(file: string): Buffer {
  return readFileSync(file)
}

export function loadStaging(paths: MigratePaths): Staging {
  const warnings: StagingWarning[] = []
  const sledDir = path.join(paths.stagingDir, 'sled')
  if (!existsSync(sledDir) || !statSync(sledDir).isDirectory()) {
    throw new FatalMigrationError('staging-missing', `staging directory not found: ${sledDir} (run the dump phase first)`)
  }
  const fingerprintParts: string[] = []
  const provenanceFiles: string[] = []

  // ── sled dump ────────────────────────────────────────────────────────────
  const trees = new Map<string, SledLine[]>()
  const treeOrder: string[] = []
  const sledFiles = readdirSync(sledDir)
    .filter(name => name.endsWith('.jsonl'))
    .sort()
  if (sledFiles.length === 0) {
    throw new FatalMigrationError('staging-empty', `no sled dump files under ${sledDir}`)
  }
  for (const file of sledFiles) {
    const abs = path.join(sledDir, file)
    const bytes = readFileBytes(abs)
    fingerprintParts.push(`sled/${file}:${sha256Hex(bytes)}`)
    provenanceFiles.push(`sled/${file}`)
    const text = bytes.toString('utf8')
    const stem = file.slice(0, -'.jsonl'.length)
    let lineNo = 0
    for (const rawLine of text.split(/\r?\n/)) {
      lineNo += 1
      if (rawLine.trim() === '') continue
      let item: any
      try {
        item = JSON.parse(rawLine)
      } catch {
        warnings.push({ code: 'staging-invalid-line', detail: `sled/${file}:${lineNo}` })
        continue
      }
      if (!isPlainObject(item) || typeof item.key !== 'string') {
        warnings.push({ code: 'staging-invalid-line', detail: `sled/${file}:${lineNo}` })
        continue
      }
      const tree = typeof item.tree === 'string' && item.tree !== '' ? item.tree : stem
      const encoding: 'utf8' | 'base64' = item.encoding === 'base64' ? 'base64' : 'utf8'
      let value = typeof item.value === 'string' ? item.value : ''
      let buf: Buffer | undefined
      if (encoding === 'base64') {
        try {
          buf = Buffer.from(value, 'base64')
        } catch {
          buf = Buffer.alloc(0)
        }
        value = buf.toString('utf8')
      }
      const line: SledLine = {
        tree,
        key: item.key,
        value,
        encoding,
        bytes: buf,
        valueSha256: typeof item.valueSha256 === 'string' ? item.valueSha256 : undefined,
        redacted: item.redacted === true,
        index: 0,
      }
      let list = trees.get(tree)
      if (list === undefined) {
        list = []
        trees.set(tree, list)
        treeOrder.push(tree)
      }
      line.index = list.length
      list.push(line)
    }
  }

  // ── secrets index ────────────────────────────────────────────────────────
  const secretsFile = path.join(paths.stagingDir, 'secrets-index.json')
  const secretsRaw = readJsonTolerant(secretsFile, warnings, { entries: [] })
  if (existsSync(secretsFile)) {
    fingerprintParts.push(`secrets-index.json:${sha256Hex(readFileBytes(secretsFile))}`)
    provenanceFiles.push('secrets-index.json')
  }
  const secrets = new Map<string, SecretEntry>()
  const secretEntries: SecretEntry[] = []
  for (const item of Array.isArray(secretsRaw?.entries) ? secretsRaw.entries : []) {
    if (!isPlainObject(item) || typeof item.ref !== 'string' || item.ref === '') continue
    const entry: SecretEntry = {
      ref: item.ref,
      k: typeof item.k === 'string' ? item.k : undefined,
      src: typeof item.src === 'string' ? item.src : undefined,
      status: item.status === 'locked' ? 'locked' : 'ok',
    }
    secrets.set(entry.ref, entry)
    secretEntries.push(entry)
  }
  const secretCounts = {
    ok: secretEntries.filter(e => e.status === 'ok').length,
    locked: secretEntries.filter(e => e.status === 'locked').length,
  }

  // ── files manifest ───────────────────────────────────────────────────────
  const manifestFile = path.join(paths.stagingDir, 'files-manifest.json')
  const manifestRaw = readJsonTolerant(manifestFile, warnings, { entries: [] })
  if (existsSync(manifestFile)) {
    fingerprintParts.push(`files-manifest.json:${sha256Hex(readFileBytes(manifestFile))}`)
    provenanceFiles.push('files-manifest.json')
  }
  const manifest: Manifest = {
    v: manifestRaw?.v,
    generatedAt: manifestRaw?.generatedAt,
    entries: (Array.isArray(manifestRaw?.entries) ? manifestRaw.entries : [])
      .filter((e: any) => isPlainObject(e) && typeof e.path === 'string')
      .map((e: any) => ({
        path: toPosix(e.path),
        entity: typeof e.entity === 'string' ? e.entity : undefined,
        size: typeof e.size === 'number' ? e.size : undefined,
        sha256: typeof e.sha256 === 'string' ? e.sha256 : undefined,
        copiedTo: typeof e.copiedTo === 'string' ? toPosix(e.copiedTo) : null,
      })),
    counts: isPlainObject(manifestRaw?.counts) ? manifestRaw.counts : undefined,
    dropped: Array.isArray(manifestRaw?.dropped) ? manifestRaw.dropped : undefined,
    warnings: Array.isArray(manifestRaw?.warnings) ? manifestRaw.warnings : undefined,
  }

  // ── localStorage dump ────────────────────────────────────────────────────
  const lsFile = path.join(paths.stagingDir, 'localstorage.json')
  const lsRaw = readJsonTolerant(lsFile, warnings, { entries: [] })
  if (existsSync(lsFile)) {
    fingerprintParts.push(`localstorage.json:${sha256Hex(readFileBytes(lsFile))}`)
    provenanceFiles.push('localstorage.json')
  }
  const lsEntries: Array<{ key: string; value: string }> = []
  const lsMap = new Map<string, string>()
  const rawLsEntries: any[] = Array.isArray(lsRaw?.entries)
    ? lsRaw.entries
    : isPlainObject(lsRaw?.entries)
      ? Object.entries(lsRaw.entries).map(([key, value]) => ({ key, value }))
      : []
  for (const item of rawLsEntries) {
    if (!isPlainObject(item) || typeof item.key !== 'string') continue
    const value = typeof item.value === 'string' ? item.value : String(item.value ?? '')
    lsEntries.push({ key: item.key, value })
    lsMap.set(item.key, value)
  }

  // ── sanitized adapters ───────────────────────────────────────────────────
  const adaptersDir = path.join(paths.stagingDir, 'adapters')
  const adapters: AdapterStaging[] = []
  if (existsSync(adaptersDir) && statSync(adaptersDir).isDirectory()) {
    for (const file of readdirSync(adaptersDir).filter(n => n.endsWith('.json')).sort()) {
      const abs = path.join(adaptersDir, file)
      if (!statSync(abs).isFile()) continue
      const bytes = readFileBytes(abs)
      fingerprintParts.push(`adapters/${file}:${sha256Hex(bytes)}`)
      provenanceFiles.push(`adapters/${file}`)
      const raw = bytes.toString('utf8')
      let parsed: any | null = null
      try {
        parsed = JSON.parse(raw)
      } catch {
        warnings.push({ code: 'staging-invalid-json', detail: `adapters/${file}` })
      }
      adapters.push({ file, relPath: `adapters/${file}`, raw, parsed, sha256: sha256Hex(bytes) })
    }
  }

  const inventoryFile = path.join(paths.stagingDir, 'inventory.json')
  const inventory = readJsonTolerant(inventoryFile, warnings, null)
  if (existsSync(inventoryFile)) fingerprintParts.push(`inventory.json:${sha256Hex(readFileBytes(inventoryFile))}`)
  const state = readJsonTolerant(paths.stateFile, [], null)

  fingerprintParts.sort()
  const fingerprint = sha256Hex(fingerprintParts.join('\n'))

  return {
    trees,
    treeOrder,
    secrets,
    secretEntries,
    secretCounts,
    manifest,
    lsEntries,
    lsMap,
    adapters,
    inventory,
    state,
    warnings,
    fingerprint,
    files: provenanceFiles,
  }
}

/**
 * @mychat/kernel-plugins — dependency-free core (00-FREEZE FC-04, FR-PLUG-1/2/3, §5.1 #14/#31/#32, §5.2 #7).
 *
 * Everything in this module is pure (no fs, no DSH, no zod, no yaml): semver + range matching, the
 * `mychat plugin v3` manifest validator (03 §5.2 / FC-04), Host-half bundle validation helpers, a
 * small zero-dependency ZIP reader (central directory; store + deflate; no ZIP64 / encryption /
 * symlinks), archive layout limits (zip ≤20MB, extracted ≤50MB, ≤2000 files, ui ≤2MB, assets ≤5MB),
 * path-safety predicates, `k()` storage-key escaping and the record builders for the audit ring and
 * the v3 KV store. The file-system side lives in ./service.ts; ./index.ts only opens domains and
 * exposes the Remote surface.
 */
import { createHash } from 'node:crypto'
import { inflateRawSync } from 'node:zlib'

export const PACKAGE = '@mychat/kernel-plugins'
export const APP_VERSION = '0.6.0'

/** FC-04 limits. */
export const MAX_ZIP_BYTES = 20 * 1024 * 1024
export const MAX_EXTRACTED_BYTES = 50 * 1024 * 1024
export const MAX_FILES = 2000
export const MAX_UI_BYTES = 2 * 1024 * 1024
export const MAX_ASSETS_BYTES = 5 * 1024 * 1024
export const MAX_ICON_DATA_URL_BYTES = 16 * 1024
export const MAX_ZIP_ENTRIES_SCANNED = MAX_FILES + 512
/** v3 KV quota per plugin (03 §5.7 T4 / R16). */
export const KV_QUOTA_BYTES = 1024 * 1024
/** Audit ring cap (00-FREEZE §5.1 #32). */
export const AUDIT_RING_LIMIT = 5000

/** 03 §5.2: `^[a-z][a-z0-9-]{1,47}(\.[a-z0-9-]{1,24})*$`; additionally ≤64 chars so the id is a valid `plugins-overlay/<id>.yml` fragment id (kernel-overlay accepts 1..64). */
export const PLUGIN_ID_RE = /^[a-z][a-z0-9-]{1,47}(\.[a-z0-9-]{1,24})*$/
export const MAX_PLUGIN_ID_LENGTH = 64
export const SEMVER_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/
export const PANEL_ID_RE = /^[a-z][a-z0-9-]{1,47}$/
export const HOST_ROW_ID_RE = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/

/** Frozen builtin panel ids (FC-01) — a plugin id / contributed panel id may never shadow them. */
export const BUILTIN_PANEL_IDS = [
  'dashboard', 'chat', 'team', 'translate', 'draw', 'knowledge', 'skills', 'memory', 'mcp', 'plugins', 'presets', 'models', 'settings',
  'roleplay', 'simulate', 'search', 'games', 'characters', 'lorebook', 'notes', 'todo', 'code', 'rss', 'music', 'video', 'gallery', 'companion',
] as const

/** Frozen my-chat Remote namespaces (FREEZE §5.2) — `kernel:<ns>` capability tokens may only name these. */
export const MYCHAT_NAMESPACES = [
  'chat', 'presets', 'skillStore', 'teams', 'games', 'prefs', 'plugins', 'market', 'mcpPolicy', 'characters', 'providers', 'knowledge', 'memory',
  'workflows', 'scripts', 'media', 'runtimes', 'translate', 'searchWeb', 'extTokens', 'diagnostics', 'notes', 'todo', 'rss', 'music', 'video', 'gallery', 'companion',
] as const

/** Reserved top-level row ids of the kernel bundle that a host plugin may never (re)declare. */
export const RESERVED_HOST_ROW_IDS = new Set([
  'mychat-host', 'llm', 'session', 'typert', 'typert-loader', 'typert-gateway', 'remote-access', 'storage-json', 'credentials', 'webserver', 'connection',
  'agent-default-model', 'auxiliary-model', 'llm-pi-ai', 'mcp-manager', 'kernel-overlay', 'kernel-plugins', 'kernel-market', 'kernel-mcp', 'agent-preset-registry',
])
/** Any row id starting with one of these prefixes belongs to the kernel bundle. */
export const RESERVED_HOST_ROW_PREFIXES = ['kernel-', 'mychat-', 'auxiliary-model-', 'llm-', 'tool-', 'agent-', 'session-', 'storage-'] as const

export const UI_PERMISSION_EXACT = new Set([
  'ui:notify', 'ui:navigate', 'ui:palette', 'ui:command', 'ui:inspector', 'ui:statusbar',
  'storage:kv', 'settings:kv', 'host:dialog', 'host:window', 'host:clipboard', 'host:opener', 'host:notify',
])
export const HOST_PERMISSION_EXACT = new Set([
  'tools:register', 'storage:domain', 'llm:provider', 'web:provider', 'schedule', 'fs:workspace', 'fs:appdata', 'process:spawn', 'credentials:use-ref', 'remote:expose',
])
export const SCRIPT_HOOKS = ['chat.beforeSend', 'chat.afterResponse', 'command', 'event', 'workflow.step'] as const
export const AUDIT_ACTIONS = ['install', 'enable', 'disable', 'uninstall', 'update', 'permission-deny', 'net-fetch'] as const

/**
 * Archive top level (03 §5.2 layout; FC-04): `plugin.json`, `ui/`, `host/`, `assets/`, optional
 * `scripts/` (embedded scripts, §6.4) and the license/readme files.
 */
export const ALLOWED_TOP_LEVEL = new Set(['plugin.json', 'ui', 'host', 'assets', 'scripts', 'LICENSE', 'LICENSE.md', 'LICENSE.txt', 'README.md', 'README', 'README.txt', 'CHANGELOG.md'])

const ORIGIN_RE = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i
const DOMAIN_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i

export interface PluginError extends Error {
  code: string
  details?: Record<string, unknown>
  isPluginError: true
}

export function pluginError(code: string, message: string, details?: Record<string, unknown>): PluginError {
  const error = new Error(message) as PluginError
  error.name = 'PluginError'
  error.code = code
  error.isPluginError = true
  if (details !== undefined) error.details = details
  return error
}

export function isPluginError(error: unknown): error is PluginError {
  return typeof error === 'object' && error !== null && (error as PluginError).isPluginError === true
}

export function isPlainObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Storage-domain key escaping (02 §4): `[A-Za-z0-9-]` verbatim, else `_<4 hex>` (same as kernel-migrate / kernel-prefs). */
export function k(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    const code = value.charCodeAt(i)
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-') {
      out += ch
    } else {
      out += '_' + code.toString(16).toUpperCase().padStart(4, '0')
    }
  }
  return out
}

export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

// ─────────────────────────────────────────────────────────────────────────────
// SemVer + engine ranges
// ─────────────────────────────────────────────────────────────────────────────

export interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

export function parseSemver(input: unknown): ParsedSemver | null {
  if (typeof input !== 'string') return null
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(input.trim())
  if (m === null) return null
  const pre = m[4] === undefined ? [] : m[4].split('.')
  if (pre.some(part => part === '')) return null
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), prerelease: pre }
}

export function isValidSemver(input: unknown): input is string {
  return typeof input === 'string' && parseSemver(input) !== null
}

function compareParsed(a: ParsedSemver, b: ParsedSemver): number {
  for (const field of ['major', 'minor', 'patch'] as const) {
    if (a[field] !== b[field]) return a[field] < b[field] ? -1 : 1
  }
  const ap = a.prerelease
  const bp = b.prerelease
  if (ap.length === 0 && bp.length === 0) return 0
  if (ap.length === 0) return 1
  if (bp.length === 0) return -1
  const n = Math.min(ap.length, bp.length)
  for (let i = 0; i < n; i += 1) {
    const x = ap[i]!
    const y = bp[i]!
    if (x === y) continue
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) return Number(x) < Number(y) ? -1 : 1
    if (xn !== yn) return xn ? -1 : 1
    return x < y ? -1 : 1
  }
  if (ap.length === bp.length) return 0
  return ap.length < bp.length ? -1 : 1
}

/** SemVer precedence: -1 / 0 / 1. Unparsable inputs sort before parsable ones. */
export function compareVersions(a: unknown, b: unknown): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (pa === null && pb === null) return 0
  if (pa === null) return -1
  if (pb === null) return 1
  return compareParsed(pa, pb)
}

export function isValidRange(range: unknown): range is string {
  if (typeof range !== 'string' || range.trim() === '') return false
  const groups = range.split('||')
  if (groups.length === 0) return false
  return groups.every(group => {
    const tokens = group.trim().split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return false
    return tokens.every(tok => tok === '*' || tok === 'x' || tok === 'X' || /^(>=|<=|>|<|=|\^|~)?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(tok))
  })
}

function matchesComparator(v: ParsedSemver, tok: string): boolean {
  if (tok === '*' || tok === 'x' || tok === 'X') return true
  const m = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(tok)
  if (m === null) return false
  const op = m[1] ?? '='
  const target = parseSemver(m[2])
  if (target === null) return false
  const c = compareParsed(v, target)
  switch (op) {
    case '>=':
      return c >= 0
    case '<=':
      return c <= 0
    case '>':
      return c > 0
    case '<':
      return c < 0
    case '=':
      return c === 0
    case '^': {
      if (c < 0) return false
      let upper: ParsedSemver
      if (target.major > 0) upper = { major: target.major + 1, minor: 0, patch: 0, prerelease: [] }
      else if (target.minor > 0) upper = { major: 0, minor: target.minor + 1, patch: 0, prerelease: [] }
      else upper = { major: 0, minor: 0, patch: target.patch + 1, prerelease: [] }
      return compareParsed(v, upper) < 0
    }
    case '~': {
      if (c < 0) return false
      const upper: ParsedSemver = { major: target.major, minor: target.minor + 1, patch: 0, prerelease: [] }
      return compareParsed(v, upper) < 0
    }
    default:
      return false
  }
}

/** True when `version` satisfies the npm-style `range` (comparators, `^`, `~`, `||`, `*`). */
export function satisfiesRange(version: unknown, range: unknown): boolean {
  const v = parseSemver(version)
  if (v === null || typeof range !== 'string') return false
  return range.split('||').some(group => {
    const tokens = group.trim().split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return false
    return tokens.every(tok => matchesComparator(v, tok))
  })
}

/** FC-04: `engines.mychat` must be a valid range satisfied by the running app version (0.6.0). */
export function checkEngines(engines: unknown, appVersion: string = APP_VERSION): { ok: true } | { ok: false; code: string; message: string } {
  if (!isPlainObject(engines)) return { ok: false, code: 'plugins/invalid-manifest', message: 'engines 必填且必须是对象' }
  const range = engines.mychat
  if (typeof range !== 'string' || range.trim() === '') return { ok: false, code: 'plugins/invalid-manifest', message: 'engines.mychat 必填（例：">=0.6.0 <0.7.0"）' }
  if (!isValidRange(range)) return { ok: false, code: 'plugins/invalid-manifest', message: `engines.mychat 不是合法的版本区间：${JSON.stringify(range)}` }
  if (!satisfiesRange(appVersion, range)) return { ok: false, code: 'plugins/engine-unsatisfied', message: `插件要求 my-chat ${range}，当前应用版本 ${appVersion}，不满足` }
  if (engines.dsh !== undefined && (typeof engines.dsh !== 'string' || engines.dsh.length === 0 || engines.dsh.length > 64)) {
    return { ok: false, code: 'plugins/invalid-manifest', message: 'engines.dsh 必须是非空字符串（≤64 字符）' }
  }
  return { ok: true }
}

// ─────────────────────────────────────────────────────────────────────────────
// Permissions
// ─────────────────────────────────────────────────────────────────────────────

function isHttpsOrigin(value: string): boolean {
  if (!ORIGIN_RE.test(value)) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.origin === value.replace(/\/$/, '') && url.username === '' && url.password === ''
  } catch {
    return false
  }
}

/** UI-half capability token check (FC-03; v3 `host:*` limited to the safe subset). */
export function isValidUiPermission(token: unknown): token is string {
  if (typeof token !== 'string' || token.length === 0 || token.length > 200) return false
  if (UI_PERMISSION_EXACT.has(token)) return true
  if (token.startsWith('net:fetch:')) return isHttpsOrigin(token.slice('net:fetch:'.length))
  if (token.startsWith('kernel:')) {
    const rest = token.slice('kernel:'.length)
    const ns = rest.endsWith('.read') ? rest.slice(0, -'.read'.length) : rest
    return (MYCHAT_NAMESPACES as readonly string[]).includes(ns)
  }
  return false
}

/** Host-half capability token check (03 §5.2 `host.permissions` vocabulary). */
export function isValidHostPermission(token: unknown): token is string {
  if (typeof token !== 'string' || token.length === 0 || token.length > 400) return false
  if (HOST_PERMISSION_EXACT.has(token)) return true
  if (token.startsWith('net:outbound:')) {
    const rest = token.slice('net:outbound:'.length)
    if (rest === '') return false
    const domains = rest.split(',')
    return domains.length <= 16 && domains.every(d => d.length <= 253 && DOMAIN_RE.test(d))
  }
  return false
}

// ─────────────────────────────────────────────────────────────────────────────
// Path safety
// ─────────────────────────────────────────────────────────────────────────────

/** True when `p` is a safe forward-slash relative path (no drive, no leading slash, no `.`/`..`, no NUL/backslash). */
export function isSafeRelativePath(p: unknown): p is string {
  if (typeof p !== 'string' || p.length === 0 || p.length > 240) return false
  if (p.startsWith('/') || p.endsWith('/')) return false
  if (/^[A-Za-z]:/.test(p) || p.includes('\\') || /[\u0000-\u001f\u007f]/.test(p)) return false
  const parts = p.split('/')
  return parts.every(part => part !== '' && part !== '.' && part !== '..' && part.length <= 120)
}

/** Archive entry name check (before prefix stripping): may end with `/` (directory), otherwise a safe relative path. */
export function isSafeArchiveName(name: unknown): name is string {
  if (typeof name !== 'string' || name.length === 0 || name.length > 400) return false
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.includes('\\') || /[\u0000-\u001f\u007f]/.test(name)) return false
  const trimmed = name.endsWith('/') ? name.slice(0, -1) : name
  if (trimmed === '') return false
  const parts = trimmed.split('/')
  return parts.every(part => part !== '' && part !== '.' && part !== '..' && part.length <= 120)
}

// ─────────────────────────────────────────────────────────────────────────────
// ZIP reader (store + deflate; no ZIP64, no encryption, no symlinks, no duplicates)
// ─────────────────────────────────────────────────────────────────────────────

const CRC32_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let j = 0; j < 8; j += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

export function crc32(data: Uint8Array): number {
  let crc = -1
  for (let i = 0; i < data.length; i += 1) crc = CRC32_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8)
  return (crc ^ -1) >>> 0
}

export interface RawZipEntry {
  name: string
  method: number
  flags: number
  crc32: number
  compressedSize: number
  uncompressedSize: number
  dataOffset: number
  isDirectory: boolean
  isSymlink: boolean
}

const EOCD_SIG = 0x06054b50
const CENTRAL_SIG = 0x02014b50
const LOCAL_SIG = 0x04034b50

export function findEocd(buf: Uint8Array): number {
  const view = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength)
  const min = Math.max(0, view.length - 22 - 0xffff)
  for (let i = view.length - 22; i >= min; i -= 1) {
    if (view.readUInt32LE(i) === EOCD_SIG) {
      const commentLen = view.readUInt16LE(i + 20)
      if (i + 22 + commentLen === view.length) return i
    }
  }
  return -1
}

/** Parse the ZIP central directory into raw entries; rejects encrypted/ZIP64/symlink/unsafe-name archives. */
export function readZipDirectory(input: Uint8Array): RawZipEntry[] {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  if (buf.length < 22) throw pluginError('plugins/invalid-zip', 'ZIP 数据过短，不是合法的归档文件')
  if (buf.length > MAX_ZIP_BYTES) throw pluginError('plugins/zip-too-large', `ZIP 超过 ${MAX_ZIP_BYTES} 字节上限（实际 ${buf.length}）`)
  const eocd = findEocd(buf)
  if (eocd < 0) throw pluginError('plugins/invalid-zip', '未找到 ZIP 中央目录结束记录（EOCD）')
  const diskNo = buf.readUInt16LE(eocd + 4)
  const cdDisk = buf.readUInt16LE(eocd + 6)
  const entriesDisk = buf.readUInt16LE(eocd + 8)
  const totalEntries = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (diskNo !== 0 || cdDisk !== 0 || entriesDisk !== totalEntries) throw pluginError('plugins/invalid-zip', '不支持分卷 ZIP 归档')
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw pluginError('plugins/zip-unsupported', '不支持 ZIP64 归档')
  if (cdOffset + cdSize > eocd + 1) throw pluginError('plugins/invalid-zip', 'ZIP 中央目录越界')
  if (totalEntries > MAX_ZIP_ENTRIES_SCANNED) throw pluginError('plugins/too-many-files', `ZIP 条目数 ${totalEntries} 超过上限（文件 ≤${MAX_FILES}）`)
  const entries: RawZipEntry[] = []
  const seen = new Set<string>()
  const seenLower = new Set<string>()
  let fileCount = 0
  let totalUncompressed = 0
  let p = cdOffset
  for (let i = 0; i < totalEntries; i += 1) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== CENTRAL_SIG) throw pluginError('plugins/invalid-zip', `ZIP 中央目录第 ${i + 1} 项损坏`)
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const crc = buf.readUInt32LE(p + 16)
    const compressedSize = buf.readUInt32LE(p + 20)
    const uncompressedSize = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const externalAttr = buf.readUInt32LE(p + 38)
    const localOffset = buf.readUInt32LE(p + 42)
    if (p + 46 + nameLen + extraLen + commentLen > eocd + 1) throw pluginError('plugins/invalid-zip', `ZIP 中央目录第 ${i + 1} 项越界`)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    p += 46 + nameLen + extraLen + commentLen
    if ((flags & 0x1) !== 0) throw pluginError('plugins/invalid-zip', `不支持加密 ZIP 条目：${name}`)
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) throw pluginError('plugins/zip-unsupported', '不支持 ZIP64 归档')
    if (!isSafeArchiveName(name)) throw pluginError('plugins/unsafe-path', `ZIP 条目路径不安全：${JSON.stringify(name)}`)
    const unixMode = (externalAttr >>> 16) & 0xf000
    const isSymlink = unixMode === 0xa000
    const isDirectory = name.endsWith('/')
    if (isSymlink) throw pluginError('plugins/unsafe-path', `ZIP 不允许符号链接条目：${name}`)
    if (!isDirectory) {
      if (method !== 0 && method !== 8) throw pluginError('plugins/zip-unsupported', `ZIP 条目 ${name} 使用了不支持的压缩方法 ${method}（仅支持 store/deflate）`)
      if (seen.has(name) || seenLower.has(name.toLowerCase())) throw pluginError('plugins/invalid-zip', `ZIP 含重复条目：${name}`)
      seen.add(name)
      seenLower.add(name.toLowerCase())
      fileCount += 1
      if (fileCount > MAX_FILES) throw pluginError('plugins/too-many-files', `ZIP 文件数超过上限 ${MAX_FILES}`)
      totalUncompressed += uncompressedSize
      if (totalUncompressed > MAX_EXTRACTED_BYTES) throw pluginError('plugins/extracted-too-large', `ZIP 解压后体积超过上限 ${MAX_EXTRACTED_BYTES} 字节`)
      if (method === 8 && uncompressedSize === 0 && compressedSize > 0) throw pluginError('plugins/zip-corrupt', `ZIP 条目 ${name} 的声明大小非法`)
    }
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOCAL_SIG) throw pluginError('plugins/invalid-zip', `ZIP 条目 ${name} 的本地文件头损坏`)
    const lfhNameLen = buf.readUInt16LE(localOffset + 26)
    const lfhExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataOffset = localOffset + 30 + lfhNameLen + lfhExtraLen
    if (dataOffset + compressedSize > buf.length) throw pluginError('plugins/invalid-zip', `ZIP 条目 ${name} 的数据越界`)
    entries.push({ name, method, flags, crc32: crc, compressedSize, uncompressedSize, dataOffset, isDirectory, isSymlink })
  }
  return entries
}

/** Extract one file entry, verifying declared size + CRC-32. */
export function readZipFile(buf: Buffer, entry: RawZipEntry): Buffer {
  if (entry.isDirectory) return Buffer.alloc(0)
  const raw = buf.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize)
  let data: Buffer
  if (entry.method === 0) {
    if (entry.compressedSize !== entry.uncompressedSize) throw pluginError('plugins/zip-corrupt', `ZIP 条目 ${entry.name} 的存储长度不一致`)
    data = Buffer.from(raw)
  } else {
    try {
      data = inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.uncompressedSize) })
    } catch {
      throw pluginError('plugins/zip-corrupt', `ZIP 条目 ${entry.name} 解压失败`)
    }
  }
  if (data.length !== entry.uncompressedSize) throw pluginError('plugins/zip-corrupt', `ZIP 条目 ${entry.name} 解压后大小与声明不符`)
  if (crc32(data) !== entry.crc32) throw pluginError('plugins/zip-corrupt', `ZIP 条目 ${entry.name} CRC-32 校验失败`)
  return data
}

export interface ExtractedArchive {
  /** Relative path (after stripping the single optional top-level folder) → bytes. */
  files: Map<string, Buffer>
  totalBytes: number
  fileCount: number
  /** '' or `<folder>/` that was stripped from every entry. */
  prefix: string
}

/**
 * Extract a v3 plugin archive into an in-memory file map (nothing is written to disk here).
 * Layout: `plugin.json` at the archive root, or inside exactly one top-level folder (stripped).
 * Only the frozen top-level names are allowed (`plugin.json`, `ui/`, `host/`, `assets/`, `scripts/`,
 * LICENSE*, README*, CHANGELOG.md); `ui/` ≤2MB, `assets/` ≤5MB.
 */
export function extractPluginArchive(input: Uint8Array): ExtractedArchive {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  const directory = readZipDirectory(buf)
  const fileEntries = directory.filter(entry => !entry.isDirectory)
  let prefix = ''
  if (!fileEntries.some(entry => entry.name === 'plugin.json')) {
    const candidates = new Set<string>()
    for (const entry of fileEntries) {
      if (entry.name.endsWith('/plugin.json')) {
        const folder = entry.name.slice(0, -'/plugin.json'.length)
        if (!folder.includes('/')) candidates.add(folder)
      }
    }
    if (candidates.size !== 1) throw pluginError('plugins/invalid-layout', 'ZIP 根目录缺少 plugin.json（或顶层目录不唯一）')
    prefix = `${[...candidates][0]}/`
  }
  const files = new Map<string, Buffer>()
  let totalBytes = 0
  let uiBytes = 0
  let assetsBytes = 0
  for (const entry of fileEntries) {
    if (prefix !== '' && !entry.name.startsWith(prefix)) {
      // Files outside the plugin folder (e.g. `__MACOSX/…`) are ignored only when they are not
      // top-level plugin content; reject anything else to keep the layout deterministic.
      if (entry.name.startsWith('__MACOSX/') || entry.name.endsWith('.DS_Store')) continue
      throw pluginError('plugins/invalid-layout', `ZIP 条目 ${entry.name} 不在插件目录 ${prefix} 下`)
    }
    const rel = prefix === '' ? entry.name : entry.name.slice(prefix.length)
    if (rel === '' || rel.endsWith('/')) continue
    if (!isSafeRelativePath(rel)) throw pluginError('plugins/unsafe-path', `ZIP 条目路径不安全：${entry.name}`)
    const top = rel.split('/')[0]!
    if (!ALLOWED_TOP_LEVEL.has(top)) throw pluginError('plugins/invalid-layout', `ZIP 含不允许的顶层条目：${top}（仅允许 plugin.json / ui / host / assets / scripts / LICENSE / README）`)
    const data = readZipFile(buf, entry)
    totalBytes += data.length
    if (totalBytes > MAX_EXTRACTED_BYTES) throw pluginError('plugins/extracted-too-large', `ZIP 解压后体积超过上限 ${MAX_EXTRACTED_BYTES} 字节`)
    if (top === 'ui') {
      uiBytes += data.length
      if (uiBytes > MAX_UI_BYTES) throw pluginError('plugins/extracted-too-large', `ui/ 体积超过上限 ${MAX_UI_BYTES} 字节`)
    } else if (top === 'assets') {
      assetsBytes += data.length
      if (assetsBytes > MAX_ASSETS_BYTES) throw pluginError('plugins/extracted-too-large', `assets/ 体积超过上限 ${MAX_ASSETS_BYTES} 字节`)
    }
    files.set(rel, data)
  }
  if (!files.has('plugin.json')) throw pluginError('plugins/invalid-layout', 'ZIP 根目录缺少 plugin.json')
  return { files, totalBytes, fileCount: files.size, prefix }
}

// ─────────────────────────────────────────────────────────────────────────────
// plugin.json (v3) validation
// ─────────────────────────────────────────────────────────────────────────────

export interface ValidatedManifest {
  schemaVersion: 3
  id: string
  name: string
  version: string
  description?: string
  author?: string
  homepage?: string
  license?: string
  icon?: string
  engines: { mychat: string; dsh?: string }
  permissions: string[]
  ui?: {
    entry: string
    contributes: {
      panels: Array<Record<string, any>>
      settingsPages: Array<{ id: string; label: string; searchItems?: unknown }>
      commands: Array<{ id: string; title: string; keywords?: string[] }>
      palette: boolean
    }
  }
  host?: { bundle: 'host'; permissions: string[] }
  scripts?: Array<{ id: string; hooks: string[]; permissions: string[]; entry: string }>
  market?: Record<string, any>
}

function badManifest(message: string, code = 'plugins/invalid-manifest'): never {
  throw pluginError(code, `plugin.json 校验失败：${message}`)
}

function optionalString(manifest: Record<string, any>, field: string, max: number): string | undefined {
  const value = manifest[field]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') badManifest(`${field} 必须是字符串`)
  const trimmed = value.trim()
  if (trimmed.length > max) badManifest(`${field} 超过 ${max} 字符上限`)
  return trimmed
}

function validatePermissions(raw: unknown, where: string, check: (token: unknown) => boolean, vocabulary: string): string[] {
  if (!Array.isArray(raw)) badManifest(`${where} 必须是字符串数组`)
  if (raw.length > 64) badManifest(`${where} 最多 64 项`)
  const out: string[] = []
  const seen = new Set<string>()
  for (const token of raw) {
    if (typeof token !== 'string' || !check(token)) {
      throw pluginError('plugins/invalid-permission', `plugin.json 校验失败：${where} 含未知/非法能力令牌 ${JSON.stringify(token)}（词表见 ${vocabulary}）`)
    }
    if (seen.has(token)) continue
    seen.add(token)
    out.push(token)
  }
  return out
}

function validateIcon(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') badManifest('icon 必须是 data URL 或 lucide 图标名')
  if (raw.startsWith('data:image/svg+xml') || raw.startsWith('data:image/png')) {
    if (Buffer.byteLength(raw, 'utf8') > MAX_ICON_DATA_URL_BYTES) badManifest(`icon data URL 超过 ${MAX_ICON_DATA_URL_BYTES} 字节上限`)
    return raw
  }
  if (/^[a-z0-9][a-z0-9-]{0,47}$/.test(raw)) return raw
  badManifest('icon 必须是 data:image/svg+xml / data:image/png（≤16KB）或 lucide 图标名')
}

function validateEnginesField(raw: unknown): { mychat: string; dsh?: string } {
  if (!isPlainObject(raw)) badManifest('engines 必填且必须是对象')
  const range = raw.mychat
  if (typeof range !== 'string' || !isValidRange(range)) badManifest('engines.mychat 必填且必须是合法版本区间')
  if (raw.dsh !== undefined && (typeof raw.dsh !== 'string' || raw.dsh.length === 0 || raw.dsh.length > 64)) badManifest('engines.dsh 必须是非空字符串（≤64 字符）')
  return raw.dsh === undefined ? { mychat: range } : { mychat: range, dsh: raw.dsh }
}

function validateUi(raw: unknown, files: Map<string, Buffer>): ValidatedManifest['ui'] {
  if (raw === undefined || raw === null) return undefined
  if (!isPlainObject(raw)) badManifest('ui 必须是对象')
  const entry = raw.entry
  if (typeof entry !== 'string' || !isSafeRelativePath(entry)) badManifest('ui.entry 必须是插件目录内的相对路径')
  if (!entry.startsWith('ui/')) badManifest('ui.entry 必须位于 ui/ 目录下（例：ui/index.js）')
  if (!/\.(m?js)$/.test(entry)) badManifest('ui.entry 必须是 .js / .mjs（ESM）')
  if (!files.has(entry)) badManifest(`ui.entry 指向的文件不存在：${entry}`)
  const contributesRaw = raw.contributes === undefined || raw.contributes === null ? {} : raw.contributes
  if (!isPlainObject(contributesRaw)) badManifest('ui.contributes 必须是对象')
  for (const key of Object.keys(contributesRaw)) {
    if (!['panels', 'settingsPages', 'commands', 'palette'].includes(key)) badManifest(`ui.contributes 含未知字段 ${key}`)
  }
  const panels: Array<Record<string, any>> = []
  if (contributesRaw.panels !== undefined) {
    if (!Array.isArray(contributesRaw.panels)) badManifest('ui.contributes.panels 必须是数组')
    if (contributesRaw.panels.length > 32) badManifest('ui.contributes.panels 最多 32 项')
    const seen = new Set<string>()
    for (const item of contributesRaw.panels) {
      if (!isPlainObject(item)) badManifest('ui.contributes.panels[] 必须是对象')
      if (item.id !== undefined) {
        if (typeof item.id !== 'string' || !PANEL_ID_RE.test(item.id)) badManifest(`ui.contributes.panels[].id 非法：${JSON.stringify(item.id)}`)
        if ((BUILTIN_PANEL_IDS as readonly string[]).includes(item.id)) throw pluginError('plugins/reserved-id', `面板 id "${item.id}" 与内置面板冲突`)
        if (seen.has(item.id)) badManifest(`ui.contributes.panels 含重复 id ${item.id}`)
        seen.add(item.id)
      }
      panels.push(JSON.parse(JSON.stringify(item)))
    }
  }
  const settingsPages: Array<{ id: string; label: string; searchItems?: unknown }> = []
  if (contributesRaw.settingsPages !== undefined) {
    if (!Array.isArray(contributesRaw.settingsPages)) badManifest('ui.contributes.settingsPages 必须是数组')
    if (contributesRaw.settingsPages.length > 16) badManifest('ui.contributes.settingsPages 最多 16 项')
    for (const page of contributesRaw.settingsPages) {
      if (!isPlainObject(page) || typeof page.id !== 'string' || !/^[a-z0-9][a-z0-9-_.]{0,63}$/.test(page.id)) badManifest('ui.contributes.settingsPages[].id 非法')
      if (typeof page.label !== 'string' || page.label.trim() === '' || page.label.length > 80) badManifest('ui.contributes.settingsPages[].label 必填（≤80 字符）')
      settingsPages.push({ id: page.id, label: page.label, ...(page.searchItems === undefined ? {} : { searchItems: JSON.parse(JSON.stringify(page.searchItems)) }) })
    }
  }
  const commands: Array<{ id: string; title: string; keywords?: string[] }> = []
  if (contributesRaw.commands !== undefined) {
    if (!Array.isArray(contributesRaw.commands)) badManifest('ui.contributes.commands 必须是数组')
    if (contributesRaw.commands.length > 64) badManifest('ui.contributes.commands 最多 64 项')
    for (const cmd of contributesRaw.commands) {
      if (!isPlainObject(cmd) || typeof cmd.id !== 'string' || !/^[a-z0-9][a-z0-9-_.]{0,63}$/.test(cmd.id)) badManifest('ui.contributes.commands[].id 非法')
      if (typeof cmd.title !== 'string' || cmd.title.trim() === '' || cmd.title.length > 100) badManifest('ui.contributes.commands[].title 必填（≤100 字符）')
      const keywords = Array.isArray(cmd.keywords) ? cmd.keywords.filter((w: unknown): w is string => typeof w === 'string' && w.length <= 40).slice(0, 12) : undefined
      commands.push({ id: cmd.id, title: cmd.title, ...(keywords === undefined ? {} : { keywords }) })
    }
  }
  const palette = contributesRaw.palette === undefined ? false : contributesRaw.palette
  if (typeof palette !== 'boolean') badManifest('ui.contributes.palette 必须是布尔值')
  return { entry, contributes: { panels, settingsPages, commands, palette } }
}

function validateHostField(raw: unknown): ValidatedManifest['host'] {
  if (raw === undefined || raw === null) return undefined
  if (!isPlainObject(raw)) badManifest('host 必须是对象')
  if (raw.bundle !== 'host') badManifest('host.bundle 必须是 "host"（Host 半目录固定为 host/）')
  const permissions = validatePermissions(raw.permissions, 'host.permissions', isValidHostPermission, 'docs/plugin-v3-contract.md §3.3')
  return { bundle: 'host', permissions }
}

function validateScriptsField(raw: unknown): ValidatedManifest['scripts'] {
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) badManifest('scripts 必须是数组')
  if (raw.length > 32) badManifest('scripts 最多 32 项')
  const out: Array<{ id: string; hooks: string[]; permissions: string[]; entry: string }> = []
  for (const item of raw) {
    if (!isPlainObject(item)) badManifest('scripts[] 必须是对象')
    if (typeof item.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(item.id)) badManifest('scripts[].id 非法')
    if (!Array.isArray(item.hooks) || item.hooks.length === 0) badManifest('scripts[].hooks 必须是非空数组')
    for (const hook of item.hooks) {
      if (typeof hook !== 'string' || !(SCRIPT_HOOKS as readonly string[]).includes(hook)) badManifest(`scripts[].hooks 含未知钩子 ${JSON.stringify(hook)}`)
    }
    if (typeof item.entry !== 'string' || !isSafeRelativePath(item.entry)) badManifest('scripts[].entry 必须是相对路径')
    const permissions = item.permissions === undefined ? [] : item.permissions
    if (!Array.isArray(permissions) || permissions.some(p => typeof p !== 'string' || p.length === 0 || p.length > 80)) badManifest('scripts[].permissions 必须是字符串数组')
    out.push({ id: item.id, hooks: [...item.hooks], permissions: [...permissions], entry: item.entry })
  }
  return out
}

/**
 * Validate a parsed `plugin.json` against FC-04 / 03 §5.2. `files` is the archive's relative-path
 * set (used to check that `ui.entry` exists). Engines satisfaction is checked separately by
 * `checkEngines` so callers can distinguish "malformed" from "engine-unsatisfied".
 */
export function validatePluginManifest(raw: unknown, files: Map<string, Buffer> | Set<string>): ValidatedManifest {
  if (!isPlainObject(raw)) badManifest('顶层必须是 JSON 对象')
  if (raw.schemaVersion !== 3) badManifest(`schemaVersion 必须为 3（收到 ${JSON.stringify(raw.schemaVersion)}）`)
  const id = raw.id
  if (typeof id !== 'string' || !PLUGIN_ID_RE.test(id)) badManifest(`id 必须匹配 ^[a-z][a-z0-9-]{1,47}(\\.[a-z0-9-]{1,24})*$（收到 ${JSON.stringify(id)}）`)
  if (id.length > MAX_PLUGIN_ID_LENGTH) badManifest(`id 超过 ${MAX_PLUGIN_ID_LENGTH} 字符（plugins-overlay 片段文件名上限）`)
  if ((BUILTIN_PANEL_IDS as readonly string[]).includes(id) || (MYCHAT_NAMESPACES as readonly string[]).includes(id)) {
    throw pluginError('plugins/reserved-id', `插件 id "${id}" 与内置面板 id / 保留命名空间冲突`)
  }
  if (typeof raw.name !== 'string' || raw.name.trim() === '') badManifest('name 必填')
  if (raw.name.trim().length > 80) badManifest('name 超过 80 字符')
  if (typeof raw.version !== 'string' || !SEMVER_RE.test(raw.version)) badManifest(`version 必须是 SemVer（收到 ${JSON.stringify(raw.version)}）`)
  const engines = validateEnginesField(raw.engines)
  if (!Array.isArray(raw.permissions)) badManifest('permissions 必填且必须是数组（可为空数组）')
  const permissions = validatePermissions(raw.permissions, 'permissions', isValidUiPermission, 'docs/plugin-v3-contract.md §3.2')
  const hasFile = (rel: string) => (files instanceof Map ? files.has(rel) : files.has(rel))
  const ui = validateUi(raw.ui, files as Map<string, Buffer>)
  if (ui !== undefined && !hasFile(ui.entry)) badManifest(`ui.entry 指向的文件不存在：${ui.entry}`)
  const host = validateHostField(raw.host)
  if (host !== undefined) {
    if (!files.has('host/package.json')) badManifest('声明了 host 半但归档缺少 host/package.json')
  }
  const manifest: ValidatedManifest = {
    schemaVersion: 3,
    id,
    name: raw.name.trim(),
    version: raw.version,
    engines,
    permissions,
  }
  const description = optionalString(raw, 'description', 500)
  if (description !== undefined && description !== '') manifest.description = description
  const author = optionalString(raw, 'author', 100)
  if (author !== undefined && author !== '') manifest.author = author
  const homepage = optionalString(raw, 'homepage', 300)
  if (homepage !== undefined && homepage !== '') {
    if (!/^https:\/\/\S+$/i.test(homepage)) badManifest('homepage 必须是 https URL')
    manifest.homepage = homepage
  }
  const license = optionalString(raw, 'license', 64)
  if (license !== undefined && license !== '') manifest.license = license
  const icon = validateIcon(raw.icon)
  if (icon !== undefined) manifest.icon = icon
  if (ui !== undefined) manifest.ui = ui
  if (host !== undefined) manifest.host = host
  const scripts = validateScriptsField(raw.scripts)
  if (scripts !== undefined) manifest.scripts = scripts
  if (raw.market !== undefined && raw.market !== null) {
    if (!isPlainObject(raw.market)) badManifest('market 必须是对象')
    manifest.market = JSON.parse(JSON.stringify(raw.market))
  }
  return manifest
}

/** Human-readable risk tiers (03 §5.7): low / medium / high — consumed by the install confirmation UI. */
export interface PermissionRisk {
  tier: 'low' | 'medium' | 'high'
  token: string
}
export function classifyPermissionRisk(token: string): 'low' | 'medium' | 'high' {
  if (token === 'ui:notify' || token === 'ui:navigate' || token === 'ui:palette' || token === 'ui:command' || token === 'storage:kv' || token === 'settings:kv' || token === 'ui:inspector' || token === 'ui:statusbar') return 'low'
  return 'medium'
}
export function describePermissionRisks(manifest: Pick<ValidatedManifest, 'permissions' | 'host'>): PermissionRisk[] {
  const out: PermissionRisk[] = manifest.permissions.map(token => ({ tier: classifyPermissionRisk(token), token }))
  if (manifest.host !== undefined) {
    out.push({ tier: 'high', token: 'host.bundle' })
    for (const token of manifest.host.permissions) out.push({ tier: 'high', token: `host:${token}` })
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────────
// Host-half bundle validation (pure part; YAML parsing happens in service.ts)
// ─────────────────────────────────────────────────────────────────────────────

export interface HostPackageJson {
  name: string
  version: string
  /** Archive-relative patch file path (`host/<patch>`). */
  patchPath: string
  /** Archive-relative ESM entry module (`host/<entryRel>`) that the overlay insert row `name` must point at. */
  entryRel: string
}

/** Pick the module entry from package.json `exports['.']` / `exports` / `main` (Node entry resolution, simplified). */
function hostEntryCandidate(raw: Record<string, any>): unknown {
  const pick = (value: unknown): unknown => {
    if (typeof value === 'string') return value
    if (isPlainObject(value)) return value.import ?? value.default ?? value.node ?? undefined
    return undefined
  }
  const exportsField = raw.exports
  if (typeof exportsField === 'string') return exportsField
  if (isPlainObject(exportsField)) {
    if (Object.prototype.hasOwnProperty.call(exportsField, '.')) return pick(exportsField['.'])
    const keys = Object.keys(exportsField)
    const looksLikeConditions = keys.length > 0 && keys.every(key => ['import', 'require', 'default', 'node', 'types', 'browser'].includes(key))
    if (looksLikeConditions) return pick(exportsField)
  }
  if (raw.main !== undefined) return raw.main
  return undefined
}

/**
 * Resolve `dsh.bundle.patch` (relative to `host/`) and the entry module (`main`/`exports`, default
 * `index.js`) + validate host/package.json. DSH imports an inserted row's `name` as an ES module
 * file URL, so the overlay fragment targets the entry FILE (e.g. `<host>/lib/index.js`), never the
 * bare directory (verified against the assembled kernel: a directory name fails with
 * ERR_UNSUPPORTED_DIR_IMPORT).
 */
export function validateHostPackageJson(raw: unknown): HostPackageJson {
  const bad = (message: string): never => {
    throw pluginError('plugins/invalid-host-bundle', `Host 半校验失败：${message}`)
  }
  if (!isPlainObject(raw)) bad('host/package.json 必须是 JSON 对象')
  if (typeof raw.name !== 'string' || raw.name.trim() === '' || raw.name.length > 100) bad('host/package.json 缺少合法 name')
  if (typeof raw.version !== 'string' || !SEMVER_RE.test(raw.version)) bad('host/package.json 的 version 必须是 SemVer')
  if (!isPlainObject(raw.dsh)) bad('host/package.json 必须声明 dsh.bundle.patch（DSH cordis bundle 规则）')
  if (raw.dsh.manifestVersion !== undefined && raw.dsh.manifestVersion !== 1) bad('host/package.json 的 dsh.manifestVersion 仅支持 1')
  if (!isPlainObject(raw.dsh.bundle)) bad('host/package.json 必须声明 dsh.bundle.patch')
  const patch = raw.dsh.bundle.patch
  if (typeof patch !== 'string' || patch.trim() === '') bad('host/package.json 的 dsh.bundle.patch 必须是非空相对路径')
  const normalized = patch.replace(/^\.\//, '')
  if (!isSafeRelativePath(normalized)) bad(`dsh.bundle.patch 路径不安全：${JSON.stringify(patch)}`)
  const candidateRaw = hostEntryCandidate(raw)
  let entryRel = 'index.js'
  if (candidateRaw !== undefined) {
    if (typeof candidateRaw !== 'string' || candidateRaw.trim() === '') bad('host/package.json 的 main/exports 入口必须是非空相对路径')
    const normalizedEntry = candidateRaw.trim().replace(/^\.\//, '')
    if (!isSafeRelativePath(normalizedEntry)) bad(`host/package.json 入口路径不安全：${JSON.stringify(candidateRaw)}`)
    if (/\.(c|m)?ts$/.test(normalizedEntry)) bad('host/package.json 入口必须是 JS 模块（.js/.mjs/.cjs），不支持 TypeScript 源码')
    entryRel = normalizedEntry
  }
  return { name: raw.name.trim(), version: raw.version, patchPath: `host/${normalized}`, entryRel }
}

/** Reserved row-id check for host patch rows. */
export function isReservedHostRowId(id: string): boolean {
  if (RESERVED_HOST_ROW_IDS.has(id)) return true
  return RESERVED_HOST_ROW_PREFIXES.some(prefix => id.startsWith(prefix))
}

export interface HostRow {
  id: string
  config?: unknown
  disabled?: unknown
  inject?: unknown
}

/** Validate parsed YAML rows of `host/<patch>` (list of rows, or `{insert:[rows]}` wrappers). */
export function validateHostRows(parsed: unknown): HostRow[] {
  const bad = (message: string): never => {
    throw pluginError('plugins/invalid-host-bundle', `Host 半 cordis.patch.yml 校验失败：${message}`)
  }
  if (parsed === null || parsed === undefined) bad('补丁文件为空（至少需要一行）')
  const rows: HostRow[] = []
  const seen = new Set<string>()
  const flatten = (items: unknown): void => {
    if (!Array.isArray(items)) bad('补丁顶层必须是行列表')
    for (const item of items as unknown[]) {
      if (!isPlainObject(item)) bad('补丁行必须是映射')
      const keys = Object.keys(item)
      if (keys.length === 1 && keys[0] === 'insert') {
        flatten(item.insert)
        continue
      }
      const disallowed = keys.filter(key => !['id', 'name', 'config', 'disabled', 'inject'].includes(key))
      if (disallowed.length > 0) bad(`补丁行含非 insert 字段：${disallowed.join(', ')}`)
      const id = typeof item.id === 'string' ? item.id.trim() : ''
      if (id === '' || !HOST_ROW_ID_RE.test(id)) bad(`补丁行 id 非法：${JSON.stringify(item.id)}`)
      if (isReservedHostRowId(id)) bad(`补丁行 id "${id}" 与内核保留行 id 冲突`)
      if (seen.has(id)) bad(`补丁行 id 重复：${id}`)
      seen.add(id)
      const row: HostRow = { id }
      if (item.config !== undefined) row.config = item.config
      if (item.disabled !== undefined) row.disabled = item.disabled
      if (item.inject !== undefined) row.inject = item.inject
      rows.push(row)
      if (rows.length > 32) bad('补丁最多 32 行')
    }
  }
  flatten(parsed)
  if (rows.length === 0) bad('补丁至少需要一行')
  return rows
}

// ─────────────────────────────────────────────────────────────────────────────
// Records: audit ring + v3 KV
// ─────────────────────────────────────────────────────────────────────────────

export interface AuditInput {
  pluginId: string
  action: string
  detail?: unknown
  actor?: 'user' | 'system'
  id?: string
  ts?: string
}

export interface AuditRecord {
  id: string
  ts: string
  pluginId: string
  action: string
  detail: unknown
  actor: 'user' | 'system'
}

let auditSeq = 0
export function nextAuditId(nowMs: number = Date.now()): string {
  auditSeq = (auditSeq + 1) % 0xffffff
  const stamp = String(nowMs).padStart(14, '0')
  const seq = auditSeq.toString(16).padStart(6, '0')
  const rand = Math.floor(Math.random() * 0xffff).toString(16).padStart(4, '0')
  return `pa-${stamp}-${seq}${rand}`
}

export function buildAuditRecord(input: AuditInput, now: () => Date = () => new Date()): AuditRecord {
  if (!isPlainObject(input)) throw pluginError('plugins/invalid-argument', '审计记录必须是对象')
  if (typeof input.pluginId !== 'string' || input.pluginId.length === 0 || input.pluginId.length > 120) throw pluginError('plugins/invalid-argument', 'pluginId 必须是非空字符串（≤120 字符）')
  if (typeof input.action !== 'string' || !(AUDIT_ACTIONS as readonly string[]).includes(input.action)) {
    throw pluginError('plugins/invalid-argument', `action 必须是 ${AUDIT_ACTIONS.join(' | ')} 之一`)
  }
  const actor = input.actor === 'system' ? 'system' : 'user'
  const date = now()
  const ts = typeof input.ts === 'string' && input.ts !== '' ? input.ts : date.toISOString()
  const id = typeof input.id === 'string' && input.id !== '' ? input.id : nextAuditId(date.getTime())
  let detail: unknown = input.detail === undefined ? {} : input.detail
  if (typeof detail !== 'string' && !isPlainObject(detail) && !Array.isArray(detail)) detail = String(detail)
  // Passthrough: extra caller fields (e.g. kernel-scripts' `scriptId`) survive the round-trip.
  const extra: Record<string, unknown> = { ...(input as unknown as Record<string, unknown>) }
  for (const known of ['id', 'ts', 'pluginId', 'action', 'detail', 'actor']) delete extra[known]
  return { ...extra, id, ts, pluginId: input.pluginId, action: input.action, detail, actor }
}

/** Keys (oldest first) that must be trimmed so the audit table holds at most `limit` records. */
export function auditKeysToTrim(records: Iterable<{ key: string; value: any }>, limit: number = AUDIT_RING_LIMIT): string[] {
  const all: Array<{ key: string; ts: string; id: string }> = []
  for (const { key, value } of records) {
    const ts = isPlainObject(value) && typeof value.ts === 'string' ? value.ts : ''
    const id = isPlainObject(value) && typeof value.id === 'string' ? value.id : key
    all.push({ key, ts, id })
  }
  if (all.length <= limit) return []
  all.sort((a, b) => (a.ts === b.ts ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.ts < b.ts ? -1 : 1))
  return all.slice(0, all.length - limit).map(item => item.key)
}

export interface KvRecord {
  pluginId: string
  entries: Record<string, string>
  updatedAt: string
}

export const KV_KEY_MAX = 128
export const KV_VALUE_MAX = 64 * 1024

/** Byte size of a KV record as it counts against the 1MB quota (UTF-8 length of the JSON entries object). */
export function kvQuotaBytes(entries: Record<string, string>): number {
  return Buffer.byteLength(JSON.stringify(entries), 'utf8')
}

export function validateKvKey(key: unknown): string {
  if (typeof key !== 'string' || key.length === 0 || key.length > KV_KEY_MAX || /[\u0000-\u001f\u007f]/.test(key)) {
    throw pluginError('plugins/invalid-argument', `KV key 必须是 1..${KV_KEY_MAX} 字符且不含控制字符`)
  }
  return key
}

export function normalizeKvRecord(raw: unknown, pluginId: string): KvRecord {
  if (isPlainObject(raw)) {
    const entries: Record<string, string> = {}
    if (isPlainObject(raw.entries)) {
      for (const [key, value] of Object.entries(raw.entries)) if (typeof value === 'string') entries[key] = value
    }
    return { pluginId, entries, updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '' }
  }
  return { pluginId, entries: {}, updatedAt: '' }
}

export function applyKvQuota(entries: Record<string, string>, key: string, value: string): { entries: Record<string, string>; bytes: number } {
  validateKvKey(key)
  if (typeof value !== 'string') throw pluginError('plugins/invalid-argument', 'KV value 必须是字符串')
  if (Buffer.byteLength(value, 'utf8') > KV_VALUE_MAX) throw pluginError('plugins/storage-quota-exceeded', `单个 KV 值超过 ${KV_VALUE_MAX} 字节上限`)
  const next = { ...entries, [key]: value }
  const bytes = kvQuotaBytes(next)
  if (bytes > KV_QUOTA_BYTES) {
    throw pluginError('plugins/storage-quota-exceeded', `插件 KV 超出配额：${bytes} > ${KV_QUOTA_BYTES} 字节（每插件 ≤1MB）`, { bytes, quota: KV_QUOTA_BYTES })
  }
  return { entries: next, bytes }
}

// ─────────────────────────────────────────────────────────────────────────────
// Registry record helpers
// ─────────────────────────────────────────────────────────────────────────────

export function isV3Record(record: unknown): boolean {
  return isPlainObject(record) && record.source === 'v3'
}

export function normalizeRegistryRecord(raw: unknown): Record<string, any> | null {
  if (!isPlainObject(raw) || typeof raw.id !== 'string') return null
  if (raw.source === 'v3') return { ...raw, format: 'v3' }
  return { ...raw, format: 'v2' }
}

/**
 * Parse the `plugin_state.json` snapshot (R4: `<v6>/files/plugins/plugin_state.json`, owned by the
 * plugin manager): `{version:1, plugins:{<id>:{enabled, hostEnabled, version, updatedAt}}}`.
 */
export interface PluginStateFile {
  version: 1
  plugins: Record<string, { enabled: boolean; hostEnabled: boolean; version: string; updatedAt: string }>
}
export function buildPluginStateFile(records: Iterable<Record<string, any>>): PluginStateFile {
  const plugins: PluginStateFile['plugins'] = {}
  for (const record of records) {
    if (!isV3Record(record)) continue
    plugins[record.id] = {
      enabled: record.enabled !== false,
      hostEnabled: record.host?.enabled === true,
      version: String(record.version ?? ''),
      updatedAt: String(record.updatedAt ?? ''),
    }
  }
  return { version: 1, plugins }
}

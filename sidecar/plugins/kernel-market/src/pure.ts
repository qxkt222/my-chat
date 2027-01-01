/**
 * @mychat/kernel-market — dependency-free core (00-FREEZE FC-06, FR-PLUG-3, §5.1 #29, §5.2 #8; owner W6-C).
 *
 * `mychat-market-index@1` validation/normalisation (03 §6.1), source URL policy (https only —
 * loopback http allowed for local stubs), version selection (SemVer + engines), installed-record
 * helpers and `k()` key escaping. No fs / network / DSH imports; ./service.ts does the I/O.
 */

export const PACKAGE = '@mychat/kernel-market'
export const APP_VERSION = '0.6.0'
export const INDEX_FORMAT = 1
export const INDEX_MAX_BYTES = 16 * 1024 * 1024
export const INDEX_TIMEOUT_MS = 10_000
export const ZIP_MAX_BYTES = 20 * 1024 * 1024
export const ZIP_TIMEOUT_MS = 60_000
export const MAX_REDIRECTS = 3
export const MAX_INDEX_PLUGINS = 5000

export const PLUGIN_ID_RE = /^[a-z][a-z0-9-]{1,47}(\.[a-z0-9-]{1,24})*$/
export const SEMVER_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/
export const SHA256_RE = /^[0-9a-f]{64}$/

export interface MarketError extends Error {
  code: string
  details?: Record<string, unknown>
  isMarketError: true
}

export function marketError(code: string, message: string, details?: Record<string, unknown>): MarketError {
  const error = new Error(message) as MarketError
  error.name = 'MarketError'
  error.code = code
  error.isMarketError = true
  if (details !== undefined) error.details = details
  return error
}

export function isPlainObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Storage-domain key escaping (02 §4): `[A-Za-z0-9-]` verbatim, else `_<4 hex>`. */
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

// ─────────────────────────────────────────────────────────────────────────────
// SemVer (same rules as kernel-plugins; kept local so the two packages stay independent)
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

export function satisfiesRange(version: unknown, range: unknown): boolean {
  const v = parseSemver(version)
  if (v === null || typeof range !== 'string') return false
  return range.split('||').some(group => {
    const tokens = group.trim().split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return false
    return tokens.every(tok => matchesComparator(v, tok))
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// URL policy
// ─────────────────────────────────────────────────────────────────────────────

export function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.toLowerCase()
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]'
}

/** True when `value` is an acceptable fetchable URL: https anywhere, plain http only on loopback (local stubs). */
export function isAllowedFetchUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2000) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.username !== '' || url.password !== '') return false
  if (url.protocol === 'https:') return true
  if (url.protocol === 'http:') return isLoopbackHostname(url.hostname)
  return false
}

/** Validate a market source URL (`url` kind) before storing it. */
export function validateSourceUrl(value: unknown): { ok: true; url: string } | { ok: false; code: string; message: string } {
  if (typeof value !== 'string' || value.trim() === '') return { ok: false, code: 'market/invalid-source', message: '索引 URL 不能为空' }
  const url = value.trim()
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { ok: false, code: 'market/invalid-source', message: `索引 URL 非法：${url}` }
  }
  if (parsed.username !== '' || parsed.password !== '') return { ok: false, code: 'market/insecure-url', message: '索引 URL 不得内嵌凭据' }
  if (parsed.protocol === 'https:') return { ok: true, url }
  if (parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname)) return { ok: true, url }
  return { ok: false, code: 'market/insecure-url', message: `索引源必须使用 https（仅本机回环 127.0.0.1 / localhost 允许 http）：${url}` }
}

export function isSafeRelativePath(p: unknown): p is string {
  if (typeof p !== 'string' || p.length === 0 || p.length > 240) return false
  if (p.startsWith('/') || p.endsWith('/')) return false
  if (/^[A-Za-z]:/.test(p) || p.includes('\\') || /[\u0000-\u001f\u007f]/.test(p)) return false
  const parts = p.split('/')
  return parts.every(part => part !== '' && part !== '.' && part !== '..' && part.length <= 120)
}

// ─────────────────────────────────────────────────────────────────────────────
// Index (mychat-market-index@1) normalisation
// ─────────────────────────────────────────────────────────────────────────────

export interface NormalizedSource {
  /** `url` (index fetched over https / loopback http) or `local` (index read from a local JSON file). */
  kind: 'url' | 'local'
  type: 'url' | 'local' | 'npm' | 'git' | 'other'
  /** Present for `type:'url'` (absolute https or loopback http URL). */
  url?: string
  /** Present for `type:'local'` (relative to the index file directory). */
  path?: string
  sha256: string | null
  sizeBytes: number | null
  /** null when installable; otherwise the reason the version cannot be installed in 0.6.0. */
  unsupportedReason: string | null
}

export interface NormalizedVersion {
  version: string
  channel: string
  publishedAt: number | null
  minAppVersion: string | null
  engines: { mychat?: string; dsh?: string }
  source: NormalizedSource
  permissions: string[]
  host: boolean
  /** True when the version's engines.minAppVersion / engines.mychat accept the running app version. */
  engineCompatible: boolean
}

export interface NormalizedPlugin {
  id: string
  name: string
  description: string
  icon: string | null
  author: string | null
  homepage: string | null
  repository: string | null
  category: string | null
  tags: string[]
  badges: string[]
  detail: string | null
  versions: NormalizedVersion[]
}

export interface NormalizedIndex {
  format: 1
  title: string
  description: string
  updatedAt: string | null
  metadata: { categories: string[]; labels: string[] } | null
  plugins: NormalizedPlugin[]
}

function limitedString(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > max) return null
  return trimmed
}

function httpUrlString(value: unknown, max = 1000): string | null {
  const text = limitedString(value, max)
  if (text === null) return null
  if (!/^https?:\/\//i.test(text)) return null
  try {
    const url = new URL(text)
    return url.protocol === 'https:' || url.protocol === 'http:' ? text : null
  } catch {
    return null
  }
}

function iconString(value: unknown): string | null {
  const text = limitedString(value, 64 * 1024)
  if (text === null) return null
  if (/^data:image\/(svg\+xml|png)/.test(text)) return text
  return httpUrlString(text, 1000)
}

function stringList(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed === '' || trimmed.length > maxLen) continue
    if (out.includes(trimmed)) continue
    out.push(trimmed)
    if (out.length >= maxItems) break
  }
  return out
}

/** Engine compatibility of one version against the running app version (engines.mychat + minAppVersion). */
export function versionEngineCompatible(version: Pick<NormalizedVersion, 'engines' | 'minAppVersion'>, appVersion: string = APP_VERSION): boolean {
  if (version.minAppVersion !== null && compareVersions(appVersion, version.minAppVersion) < 0) return false
  if (version.engines.mychat !== undefined && !satisfiesRange(appVersion, version.engines.mychat)) return false
  return true
}

function normalizeVersion(raw: unknown, sourceKind: 'url' | 'local', warnings: string[], pluginId: string): NormalizedVersion | null {
  if (!isPlainObject(raw)) {
    warnings.push(`${pluginId}: 版本条目不是对象，已忽略`)
    return null
  }
  const version = typeof raw.version === 'string' ? raw.version.trim() : ''
  if (!SEMVER_RE.test(version)) {
    warnings.push(`${pluginId}: 版本号非法 ${JSON.stringify(raw.version)}，已忽略`)
    return null
  }
  const enginesRaw = isPlainObject(raw.engines) ? raw.engines : {}
  const engines: { mychat?: string; dsh?: string } = {}
  if (typeof enginesRaw.dsh === 'string' && enginesRaw.dsh.length > 0 && enginesRaw.dsh.length <= 64) engines.dsh = enginesRaw.dsh
  if (enginesRaw.mychat !== undefined) {
    if (isValidRange(enginesRaw.mychat)) engines.mychat = enginesRaw.mychat
    else warnings.push(`${pluginId}@${version}: engines.mychat 非法，已忽略该字段`)
  }
  let minAppVersion: string | null = null
  if (raw.minAppVersion !== undefined && raw.minAppVersion !== null) {
    if (isValidSemver(raw.minAppVersion)) minAppVersion = raw.minAppVersion
    else warnings.push(`${pluginId}@${version}: minAppVersion 非法，已忽略`)
  }
  const sourceRaw = isPlainObject(raw.source) ? raw.source : {}
  const typeRaw = typeof sourceRaw.type === 'string' ? sourceRaw.type : 'other'
  let source: NormalizedSource
  if (typeRaw === 'url') {
    const url = typeof sourceRaw.url === 'string' ? sourceRaw.url : ''
    const sha = typeof sourceRaw.sha256 === 'string' ? sourceRaw.sha256.trim().toLowerCase() : ''
    const sha256 = SHA256_RE.test(sha) ? sha : null
    let sizeBytes: number | null = null
    if (sourceRaw.sizeBytes !== undefined && sourceRaw.sizeBytes !== null) {
      if (typeof sourceRaw.sizeBytes === 'number' && Number.isSafeInteger(sourceRaw.sizeBytes) && sourceRaw.sizeBytes > 0 && sourceRaw.sizeBytes <= ZIP_MAX_BYTES) sizeBytes = sourceRaw.sizeBytes
      else warnings.push(`${pluginId}@${version}: sizeBytes 非法或超过 20MB 上限，已忽略`)
    }
    let unsupportedReason: string | null = null
    if (!isAllowedFetchUrl(url)) unsupportedReason = 'insecure-url'
    else if (sha256 === null) unsupportedReason = 'sha256-missing'
    source = { kind: 'url', type: 'url', url, sha256, sizeBytes, unsupportedReason }
  } else if (typeRaw === 'local') {
    const pathValue = typeof sourceRaw.path === 'string' ? sourceRaw.path : ''
    const localSha = typeof sourceRaw.sha256 === 'string' ? sourceRaw.sha256.trim().toLowerCase() : ''
    let unsupportedReason: string | null = null
    if (!isSafeRelativePath(pathValue)) unsupportedReason = 'unsafe-path'
    else if (sourceKind === 'url') unsupportedReason = 'local-relative-to-url-source'
    source = { kind: 'local', type: 'local', path: pathValue, sha256: SHA256_RE.test(localSha) ? localSha : null, sizeBytes: null, unsupportedReason }
  } else {
    const type = typeRaw === 'npm' || typeRaw === 'git' ? (typeRaw as 'npm' | 'git') : 'other'
    // P1 sources (npm/git/…): listed but never installable in 0.6.0 (FC-06).
    source = { kind: 'url', type, sha256: null, sizeBytes: null, unsupportedReason: 'source-unsupported' }
  }
  const normalized: NormalizedVersion = {
    version,
    channel: limitedString(raw.channel, 32) ?? 'stable',
    publishedAt: typeof raw.publishedAt === 'number' && Number.isFinite(raw.publishedAt) ? raw.publishedAt : null,
    minAppVersion,
    engines,
    source,
    permissions: stringList(raw.permissions, 64, 200),
    host: raw.host === true || (isPlainObject(raw.host) && Object.keys(raw.host).length > 0),
    engineCompatible: false,
  }
  normalized.engineCompatible = versionEngineCompatible(normalized, APP_VERSION)
  if (normalized.source.type === 'local' && source.sizeBytes === null && typeof sourceRaw.sizeBytes === 'number' && Number.isSafeInteger(sourceRaw.sizeBytes) && sourceRaw.sizeBytes > 0 && sourceRaw.sizeBytes <= ZIP_MAX_BYTES) {
    normalized.source.sizeBytes = sourceRaw.sizeBytes
  }
  return normalized
}

/** Validate + normalise an untrusted index document. Structural errors throw `market/invalid-index`; bad entries are skipped with warnings. */
export function validateIndex(raw: unknown): { index: NormalizedIndex; warnings: string[] } {
  const bad = (message: string): never => {
    throw marketError('market/invalid-index', `市场索引校验失败：${message}`)
  }
  if (!isPlainObject(raw)) bad('顶层必须是 JSON 对象')
  if (raw.format !== INDEX_FORMAT) bad(`format 必须为 1（mychat-market-index@1），收到 ${JSON.stringify(raw.format)}`)
  if (!Array.isArray(raw.plugins)) bad('plugins 必须是数组')
  if (raw.plugins.length > MAX_INDEX_PLUGINS) bad(`plugins 超过 ${MAX_INDEX_PLUGINS} 条上限`)
  const warnings: string[] = []
  const seen = new Set<string>()
  const plugins: NormalizedPlugin[] = []
  raw.plugins.forEach((entry: unknown, index: number) => {
    if (!isPlainObject(entry)) {
      warnings.push(`plugins[${index}] 不是对象，已忽略`)
      return
    }
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (!PLUGIN_ID_RE.test(id) || id.length > 64) {
      warnings.push(`plugins[${index}] id 非法 ${JSON.stringify(entry.id)}，已忽略`)
      return
    }
    if (seen.has(id)) {
      warnings.push(`插件 ${id} 重复出现，保留首次出现的条目`)
      return
    }
    const name = limitedString(entry.name, 120) ?? id
    if (!Array.isArray(entry.versions)) {
      warnings.push(`插件 ${id}: versions 必须是数组，已忽略`)
      return
    }
    const versions: NormalizedVersion[] = []
    for (const versionRaw of entry.versions) {
      const normalized = normalizeVersion(versionRaw, 'url', warnings, id) // sourceKind patched per source below
      if (normalized !== null) versions.push(normalized)
    }
    if (versions.length === 0) {
      warnings.push(`插件 ${id}: 没有可用版本，已忽略`)
      return
    }
    // deterministic order: newest first
    versions.sort((a, b) => compareVersions(b.version, a.version))
    seen.add(id)
    plugins.push({
      id,
      name,
      description: limitedString(entry.description, 500) ?? '',
      icon: iconString(entry.icon),
      author: limitedString(entry.author, 100),
      homepage: httpUrlString(entry.homepage, 500),
      repository: httpUrlString(entry.repository, 500),
      category: limitedString(entry.category, 60),
      tags: stringList(entry.tags, 16, 40),
      badges: stringList(entry.badges, 8, 32),
      detail: httpUrlString(entry.detail, 500),
      versions,
    })
  })
  const metadataRaw = isPlainObject(raw.metadata) ? raw.metadata : null
  const metadata = metadataRaw === null ? null : { categories: stringList(metadataRaw.categories, 64, 40), labels: stringList(metadataRaw.labels, 64, 40) }
  const updatedAt = typeof raw.updatedAt === 'string' && !Number.isNaN(Date.parse(raw.updatedAt)) ? raw.updatedAt : null
  return {
    index: {
      format: 1,
      title: limitedString(raw.title, 120) ?? 'My Chat Plugin Index',
      description: limitedString(raw.description, 500) ?? '',
      updatedAt,
      metadata,
      plugins,
    },
    warnings,
  }
}

/**
 * Re-evaluate `local` sources against the source kind (a `local` version path is only meaningful when
 * the index itself is a local file) and recompute engine compatibility for the given app version.
 */
export function applySourceKind(index: NormalizedIndex, sourceKind: 'url' | 'local', appVersion: string = APP_VERSION): NormalizedIndex {
  const plugins = index.plugins.map(plugin => ({
    ...plugin,
    versions: plugin.versions.map(version => {
      let source = version.source
      if (source.type === 'local') {
        const unsupportedReason = source.unsupportedReason === 'unsafe-path' ? 'unsafe-path' : sourceKind === 'url' ? 'local-relative-to-url-source' : null
        source = { ...source, kind: 'local', unsupportedReason }
      }
      const next: NormalizedVersion = { ...version, source, engineCompatible: versionEngineCompatible(version, appVersion) }
      return next
    }),
  }))
  return { ...index, plugins }
}

/** Highest version of `plugin` whose engine constraints accept `appVersion` (optionally ignoring installability). */
export function pickLatestVersion(plugin: NormalizedPlugin, appVersion: string = APP_VERSION): NormalizedVersion | null {
  const compatible = plugin.versions.filter(version => versionEngineCompatible(version, appVersion))
  if (compatible.length === 0) return null
  return compatible.slice().sort((a, b) => compareVersions(b.version, a.version))[0] ?? null
}

/** Highest installable compatible version (engine ok + supported source + sha256 present). */
export function pickLatestInstallable(plugin: NormalizedPlugin, appVersion: string = APP_VERSION): NormalizedVersion | null {
  const compatible = plugin.versions.filter(version => versionEngineCompatible(version, appVersion) && version.source.unsupportedReason === null)
  if (compatible.length === 0) return null
  return compatible.slice().sort((a, b) => compareVersions(b.version, a.version))[0] ?? null
}

export function findVersion(plugin: NormalizedPlugin, version: string): NormalizedVersion | null {
  return plugin.versions.find(item => item.version === version) ?? null
}

/** True when `id` is a syntactically valid market source id. */
export function isValidSourceId(id: unknown): id is string {
  return typeof id === 'string' && /^src-[0-9a-f]{8}$/.test(id)
}

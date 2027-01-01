/**
 * @mychat/kernel-diagnostics — pure core (00-FREEZE §5.1 #1 + §5.2 #21; owner W6-B).
 *
 * Report / log-tail / kernel-status / panel-error services behind the `diagnostics` Remote namespace.
 * Only `node:*` imports: `lib/core.js` is unit-tested directly and `src/index.ts` wires the DSH storage
 * domain `mychat_meta` (global diagnostics slot, `.passthrough()` so migrated metadata is preserved).
 *
 * Paths (02 C1): `REPORTS = <MYCHAT_DATA_ROOT>/reports` (else `<dirname(DSH_HOME)>/reports`), `LOGS = …/logs`.
 * Security: file names are validated against a strict whitelist (no separators, no `..`, no control chars);
 * reads are bounded (≤ 2 MB reports, ≤ 1 MB log tails); only self-created `diag-*` reports are deletable;
 * nothing here logs or returns credentials.
 */
import { randomBytes } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const PACKAGE = '@mychat/kernel-diagnostics'
export const VERSION = '0.6.0'
export const NAMESPACE = 'diagnostics'

export const MAX_REPORT_BYTES = 2 * 1024 * 1024
export const MAX_LOG_TAIL_BYTES = 1024 * 1024
export const MAX_TAIL_LINES = 2000
export const DEFAULT_TAIL_LINES = 200
export const MAX_PANEL_ERRORS = 100
export const MAX_ERROR_MESSAGE = 2000
export const MAX_ERROR_STACK = 8000
export const MAX_ERROR_CONTEXT_BYTES = 2048
export const MAX_TITLE_LENGTH = 200
export const MAX_SAVE_BODY_BYTES = 1024 * 1024

export class DiagnosticsError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'DiagnosticsError'
    this.code = code
  }
}

function fail(code: string, message: string): never {
  throw new DiagnosticsError(code, message)
}

// ── paths ────────────────────────────────────────────────────────────────────────────────────────

export interface DiagnosticsPaths {
  dataRoot: string
  reportsDir: string
  logsDir: string
  available: boolean
}

export function resolveDiagnosticsPaths(env: Record<string, string | undefined> = process.env): DiagnosticsPaths {
  const explicit = typeof env.MYCHAT_DATA_ROOT === 'string' ? env.MYCHAT_DATA_ROOT.trim() : ''
  const home = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  const root = explicit.length > 0 ? explicit : home.length > 0 ? path.dirname(home) : ''
  if (root.length === 0) return { dataRoot: '', reportsDir: '', logsDir: '', available: false }
  return { dataRoot: root, reportsDir: path.join(root, 'reports'), logsDir: path.join(root, 'logs'), available: true }
}

// ── name / input validation ──────────────────────────────────────────────────────────────────────

const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const REPORT_EXTENSIONS = ['.json', '.md', '.txt', '.log', '.ndjson']
const DIAG_REPORT_NAME = /^diag-[A-Za-z0-9._-]+\.(json|md)$/
const LOG_EXTENSIONS = ['.log', '.txt']
const PANEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

export function isSafeFileName(name: unknown): name is string {
  return typeof name === 'string' && SAFE_FILE_NAME.test(name) && !name.includes('..')
}

export function reportKind(name: string): 'diagnostics' | 'migration' | 'crash' | 'other' {
  if (name.startsWith('diag-')) return 'diagnostics'
  if (/migrat|report\.json|state\.json|verif|outcome/i.test(name)) return 'migration'
  if (/crash|panic|fatal|error/i.test(name)) return 'crash'
  return 'other'
}

export function isDiagnosticsReportName(name: unknown): name is string {
  return typeof name === 'string' && DIAG_REPORT_NAME.test(name) && !name.includes('..')
}

export function isLogFileName(name: unknown): name is string {
  if (!isSafeFileName(name)) return false
  const lower = name.toLowerCase()
  return LOG_EXTENSIONS.some(ext => lower.endsWith(ext))
}

function isReportFileName(name: unknown): name is string {
  if (!isSafeFileName(name)) return false
  const lower = name.toLowerCase()
  return REPORT_EXTENSIONS.some(ext => lower.endsWith(ext))
}

function randomHex(bytes: number): string {
  return randomBytes(bytes).toString('hex')
}

function stamp(nowMs: number): string {
  return new Date(nowMs).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
}

function writeAtomic(file: string, data: string): void {
  const tmp = `${file}.${process.pid}.${randomHex(4)}.tmp`
  writeFileSync(tmp, data, 'utf8')
  try {
    renameSync(tmp, file)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {
      /* ignore */
    }
    throw error
  }
}

/** Read at most `maxBytes` from the end of a file (reports/log tails). */
function readBounded(file: string, size: number, maxBytes: number): { text: string; truncated: boolean } {
  if (size <= maxBytes) return { text: requireRead(file, 0, size), truncated: false }
  const start = size - maxBytes
  return { text: requireRead(file, start, maxBytes), truncated: true }
}

function requireRead(file: string, position: number, length: number): string {
  const fd = openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(length)
    let offset = 0
    while (offset < length) {
      const read = readSync(fd, buffer, offset, length - offset, position + offset)
      if (read <= 0) break
      offset += read
    }
    return buffer.subarray(0, offset).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

// ── meta global adapter (mychat_meta.global; migrated fields preserved via passthrough) ──────────

export interface MetaGlobalAdapter {
  get(): Record<string, unknown>
  set(value: Record<string, unknown>): Promise<void>
}

export interface PanelErrorRecord {
  id: string
  receivedAt: string
  panelId: string
  message: string
  stack?: string
  context?: unknown
  source: string
  appVersion?: string
}

export interface DiagnosticsOptions {
  paths: DiagnosticsPaths
  meta: MetaGlobalAdapter
  now?: () => number
  env?: Record<string, string | undefined>
  version?: string
  dshVersion?: string
  startedAt?: number
  pid?: number
  probeServices?: () => Record<string, boolean>
}

// ── validation helpers ───────────────────────────────────────────────────────────────────────────

function requireObject(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('diagnostics/invalid-argument', `${field} must be an object`)
  return value as Record<string, unknown>
}

function requireText(value: unknown, field: string, max: number, allowControl = false): string {
  if (typeof value !== 'string') fail('diagnostics/invalid-argument', `${field} must be a string`)
  if (value.length === 0) fail('diagnostics/invalid-argument', `${field} must not be empty`)
  if (value.length > max) fail('diagnostics/invalid-argument', `${field} must be at most ${max} characters`)
  if (!allowControl && CONTROL_CHARS.test(value)) fail('diagnostics/invalid-argument', `${field} must not contain control characters`)
  return value
}

function jsonSize(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value === undefined ? null : value), 'utf8')
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

function jsonSafe(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value === undefined ? null : value))
  } catch {
    return null
  }
}

// ── the diagnostics service ──────────────────────────────────────────────────────────────────────

export interface DiagnosticsCore {
  kernelStatus(): Record<string, unknown>
  listReports(): { dir: string | null; reports: Array<{ name: string; kind: string; bytes: number; mtimeMs: number }>; total: number }
  getReport(name: unknown): { name: string; kind: string; bytes: number; mtimeMs: number; format: string; content?: unknown; text?: string; truncated: boolean }
  saveReport(request: unknown): { name: string; kind: string; format: string; bytes: number; createdAt: string }
  deleteReport(name: unknown): { name: string; deleted: boolean }
  listLogFiles(): { dir: string | null; files: Array<{ name: string; bytes: number; mtimeMs: number }>; total: number }
  tailLogs(request: unknown): { dir: string | null; name: string | null; bytes: number; lines: string[]; truncated: boolean; totalFiles: number }
  reportPanelError(request: unknown): Promise<{ id: string; receivedAt: string; total: number }>
  listPanelErrors(request: unknown): { errors: PanelErrorRecord[]; total: number; stored: number }
  clearPanelErrors(request: unknown): Promise<{ cleared: number; remaining: number }>
}

export function createDiagnosticsCore(options: DiagnosticsOptions): DiagnosticsCore {
  const paths = options.paths
  const meta = options.meta
  const now = options.now ?? (() => Date.now())
  const env = options.env ?? process.env
  const version = options.version ?? VERSION
  const dshVersion = options.dshVersion ?? 'unknown'
  const startedAt = options.startedAt ?? now()
  const pid = options.pid ?? process.pid
  let metaChain: Promise<unknown> = Promise.resolve()

  const requireDir = (kind: 'reports' | 'logs'): string => {
    if (!paths.available) fail('diagnostics/paths-unavailable', 'neither MYCHAT_DATA_ROOT nor DSH_HOME is set; the v6 data root is unknown')
    const dir = kind === 'reports' ? paths.reportsDir : paths.logsDir
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    return dir
  }

  const readPanelErrors = (): PanelErrorRecord[] => {
    const global = meta.get()
    const diagnostics = global !== null && typeof global === 'object' ? (global as Record<string, unknown>).diagnostics : undefined
    if (diagnostics === null || typeof diagnostics !== 'object' || Array.isArray(diagnostics)) return []
    const list = (diagnostics as Record<string, unknown>).panelErrors
    if (!Array.isArray(list)) return []
    return list.filter(entry => entry !== null && typeof entry === 'object' && typeof (entry as any).id === 'string' && typeof (entry as any).panelId === 'string') as PanelErrorRecord[]
  }

  /** Serialized read-modify-write of the diagnostics slot; every other global field is preserved verbatim. */
  const writePanelErrors = (next: PanelErrorRecord[]): Promise<void> => {
    const job = metaChain.then(async () => {
      const global = { ...meta.get() }
      const existing = global.diagnostics !== null && typeof global.diagnostics === 'object' && !Array.isArray(global.diagnostics) ? { ...(global.diagnostics as Record<string, unknown>) } : {}
      global.diagnostics = { ...existing, schemaVersion: 1, panelErrors: next, updatedAt: new Date(now()).toISOString() }
      await meta.set(global)
    })
    metaChain = job.catch(() => {})
    return job
  }

  const listLogFilesImpl = (): { dir: string; files: Array<{ name: string; bytes: number; mtimeMs: number }>; total: number } => {
    const dir = requireDir('logs')
    const files: Array<{ name: string; bytes: number; mtimeMs: number }> = []
    for (const name of readdirSync(dir)) {
      if (!isLogFileName(name)) continue
      try {
        const st = statSync(path.join(dir, name))
        if (!st.isFile()) continue
        files.push({ name, bytes: st.size, mtimeMs: st.mtimeMs })
      } catch {
        /* skip */
      }
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    return { dir, files, total: files.length }
  }

  return {
    kernelStatus() {
      const memory = process.memoryUsage()
      let reportCount = 0
      let logFileCount = 0
      try {
        if (paths.available && existsSync(paths.reportsDir)) reportCount = readdirSync(paths.reportsDir).filter(isReportFileName).length
      } catch {
        reportCount = 0
      }
      try {
        if (paths.available && existsSync(paths.logsDir)) logFileCount = readdirSync(paths.logsDir).filter(isLogFileName).length
      } catch {
        logFileCount = 0
      }
      let services: Record<string, boolean> = {}
      try {
        services = options.probeServices === undefined ? {} : options.probeServices()
      } catch {
        services = {}
      }
      return {
        status: 'ok',
        package: PACKAGE,
        version,
        dshVersion,
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        pid,
        startedAt: new Date(startedAt).toISOString(),
        uptimeMs: Math.max(0, now() - startedAt),
        generation: typeof env.MYCHAT_GENERATION === 'string' && env.MYCHAT_GENERATION.length > 0 ? env.MYCHAT_GENERATION : null,
        memory: { rss: memory.rss, heapUsed: memory.heapUsed, heapTotal: memory.heapTotal, external: memory.external },
        storage: {
          dataRootAvailable: paths.available,
          reportsDir: paths.available ? 'ready' : 'unavailable',
          logsDir: paths.available ? 'ready' : 'unavailable',
          reportCount,
          logFileCount,
        },
        panelErrorCount: readPanelErrors().length,
        services,
      }
    },

    listReports() {
      const dir = requireDir('reports')
      const reports: Array<{ name: string; kind: string; bytes: number; mtimeMs: number }> = []
      for (const name of readdirSync(dir)) {
        if (!isReportFileName(name)) continue
        try {
          const st = statSync(path.join(dir, name))
          if (!st.isFile()) continue
          reports.push({ name, kind: reportKind(name), bytes: st.size, mtimeMs: st.mtimeMs })
        } catch {
          /* racing deletion: skip */
        }
      }
      reports.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      return { dir, reports, total: reports.length }
    },

    getReport(name) {
      const dir = requireDir('reports')
      if (!isReportFileName(name)) fail('diagnostics/invalid-argument', `invalid report name ${JSON.stringify(name)}`)
      const file = path.join(dir, name)
      let st: ReturnType<typeof statSync>
      try {
        st = statSync(file)
      } catch {
        fail('diagnostics/report-not-found', `report ${JSON.stringify(name)} does not exist`)
      }
      if (!st.isFile()) fail('diagnostics/report-not-found', `report ${JSON.stringify(name)} is not a regular file`)
      const { text, truncated } = readBounded(file, st.size, MAX_REPORT_BYTES)
      const lower = name.toLowerCase()
      if (lower.endsWith('.json')) {
        if (!truncated) {
          try {
            return { name, kind: reportKind(name), bytes: st.size, mtimeMs: st.mtimeMs, format: 'json', content: JSON.parse(text), truncated: false }
          } catch {
            return { name, kind: reportKind(name), bytes: st.size, mtimeMs: st.mtimeMs, format: 'text', text, truncated: false }
          }
        }
        return { name, kind: reportKind(name), bytes: st.size, mtimeMs: st.mtimeMs, format: 'text', text, truncated: true }
      }
      return { name, kind: reportKind(name), bytes: st.size, mtimeMs: st.mtimeMs, format: 'text', text, truncated }
    },

    saveReport(request) {
      const dir = requireDir('reports')
      const input = requireObject(request, 'request')
      const title = input.title === undefined || input.title === null ? 'Diagnostics report' : requireText(input.title, 'title', MAX_TITLE_LENGTH)
      const kind = input.kind === undefined || input.kind === null ? 'diagnostics' : requireText(input.kind, 'kind', 40)
      if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(kind)) fail('diagnostics/invalid-argument', 'kind must match ^[a-z0-9][a-z0-9._-]{0,39}$')
      const format = input.format === undefined || input.format === null ? 'json' : input.format
      if (format !== 'json' && format !== 'markdown') fail('diagnostics/invalid-argument', 'format must be "json" or "markdown"')
      const body = input.body === undefined ? {} : input.body
      if (jsonSize(body) > MAX_SAVE_BODY_BYTES) fail('diagnostics/too-large', `report body must be at most ${MAX_SAVE_BODY_BYTES} bytes of JSON`)
      const nowMs = now()
      const createdAt = new Date(nowMs).toISOString()
      const name = `diag-${stamp(nowMs)}-${randomHex(3)}.${format === 'json' ? 'json' : 'md'}`
      const file = path.join(dir, name)
      let text: string
      if (format === 'json') {
        const safeBody = jsonSafe(body)
        text = JSON.stringify({ schemaVersion: 1, kind, title, createdAt, app: { version, dshVersion, node: process.version, platform: process.platform, arch: process.arch }, body: safeBody }, null, 2) + '\n'
      } else {
        const bodyText = typeof body === 'string' ? body : JSON.stringify(jsonSafe(body), null, 2)
        if (Buffer.byteLength(bodyText, 'utf8') > MAX_SAVE_BODY_BYTES) fail('diagnostics/too-large', `report body must be at most ${MAX_SAVE_BODY_BYTES} bytes`)
        text = `---\ntitle: ${JSON.stringify(title)}\nkind: ${kind}\ncreatedAt: ${createdAt}\napp: my-chat ${version} (DSH ${dshVersion})\n---\n\n${bodyText}\n`
      }
      writeAtomic(file, text)
      const bytes = Buffer.byteLength(text, 'utf8')
      return { name, kind, format, bytes, createdAt }
    },

    deleteReport(name) {
      const dir = requireDir('reports')
      if (!isReportFileName(name)) fail('diagnostics/invalid-argument', `invalid report name ${JSON.stringify(name)}`)
      if (!isDiagnosticsReportName(name)) fail('diagnostics/report-not-deletable', `only diagnostics reports (diag-*) can be deleted; ${JSON.stringify(name)} is kept as a record`)
      const file = path.join(dir, name)
      if (!existsSync(file)) fail('diagnostics/report-not-found', `report ${JSON.stringify(name)} does not exist`)
      unlinkSync(file)
      return { name, deleted: true }
    },

    listLogFiles() {
      return listLogFilesImpl()
    },

    tailLogs(request) {
      const dir = requireDir('logs')
      const input = request === undefined || request === null ? {} : requireObject(request, 'request')
      let lines = DEFAULT_TAIL_LINES
      if (input.lines !== undefined && input.lines !== null) {
        const n = input.lines
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_TAIL_LINES) fail('diagnostics/invalid-argument', `lines must be an integer between 1 and ${MAX_TAIL_LINES}`)
        lines = n
      }
      const files = listLogFilesImpl().files
      let name: string | null
      if (input.name === undefined || input.name === null || input.name === '') {
        name = files.length > 0 ? files[0].name : null
      } else {
        if (!isLogFileName(input.name)) fail('diagnostics/invalid-argument', `invalid log file name ${JSON.stringify(input.name)}`)
        name = input.name
      }
      if (name === null) return { dir, name: null, bytes: 0, lines: [], truncated: false, totalFiles: files.length }
      const file = path.join(dir, name)
      let st: ReturnType<typeof statSync>
      try {
        st = statSync(file)
      } catch {
        fail('diagnostics/log-not-found', `log file ${JSON.stringify(name)} does not exist`)
      }
      if (!st.isFile()) fail('diagnostics/log-not-found', `log file ${JSON.stringify(name)} is not a regular file`)
      const { text, truncated: bytesTruncated } = readBounded(file, st.size, MAX_LOG_TAIL_BYTES)
      const all = text.split(/\r?\n/)
      if (all.length > 0 && all[all.length - 1] === '') all.pop()
      const tail = all.slice(-lines)
      return { dir, name, bytes: st.size, lines: tail, truncated: bytesTruncated || all.length > lines, totalFiles: files.length }
    },

    async reportPanelError(request) {
      const input = requireObject(request, 'request')
      const panelId = requireText(input.panelId, 'panelId', 64)
      if (!PANEL_ID_PATTERN.test(panelId)) fail('diagnostics/invalid-argument', 'panelId must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')
      const message = requireText(input.message, 'message', MAX_ERROR_MESSAGE, true)
      if (message.trim().length === 0) fail('diagnostics/invalid-argument', 'message must not be blank')
      const record: PanelErrorRecord = {
        id: 'pe_' + randomHex(8),
        receivedAt: new Date(now()).toISOString(),
        panelId,
        message,
        source: input.source === undefined || input.source === null ? 'manual' : requireText(input.source, 'source', 40),
      }
      if (input.stack !== undefined && input.stack !== null) record.stack = requireText(input.stack, 'stack', MAX_ERROR_STACK, true)
      if (input.appVersion !== undefined && input.appVersion !== null) record.appVersion = requireText(input.appVersion, 'appVersion', 40)
      if (input.context !== undefined && input.context !== null) {
        if (jsonSize(input.context) > MAX_ERROR_CONTEXT_BYTES) fail('diagnostics/invalid-argument', `context must be at most ${MAX_ERROR_CONTEXT_BYTES} bytes of JSON`)
        record.context = jsonSafe(input.context)
      }
      const current = readPanelErrors()
      const next = [...current, record]
      while (next.length > MAX_PANEL_ERRORS) next.shift()
      await writePanelErrors(next)
      return { id: record.id, receivedAt: record.receivedAt, total: next.length }
    },

    listPanelErrors(request) {
      const input = request === undefined || request === null ? {} : requireObject(request, 'request')
      let limit = 50
      if (input.limit !== undefined && input.limit !== null) {
        const n = input.limit
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 200) fail('diagnostics/invalid-argument', 'limit must be an integer between 1 and 200')
        limit = n
      }
      let panelId: string | null = null
      if (input.panelId !== undefined && input.panelId !== null) {
        panelId = requireText(input.panelId, 'panelId', 64)
        if (!PANEL_ID_PATTERN.test(panelId)) fail('diagnostics/invalid-argument', 'panelId must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')
      }
      let sinceMs: number | null = null
      if (input.since !== undefined && input.since !== null) {
        const t = typeof input.since === 'number' ? input.since : Date.parse(String(input.since))
        if (!Number.isFinite(t)) fail('diagnostics/invalid-argument', 'since must be an ISO timestamp or epoch milliseconds')
        sinceMs = t
      }
      const stored = readPanelErrors()
      let filtered = stored
      if (panelId !== null) filtered = filtered.filter(entry => entry.panelId === panelId)
      if (sinceMs !== null) filtered = filtered.filter(entry => Date.parse(entry.receivedAt) >= (sinceMs as number))
      const newestFirst = [...filtered].reverse()
      return { errors: jsonSafe(newestFirst.slice(0, limit)) as PanelErrorRecord[], total: filtered.length, stored: stored.length }
    },

    async clearPanelErrors(request) {
      const input = request === undefined || request === null ? {} : requireObject(request, 'request')
      const current = readPanelErrors()
      let next: PanelErrorRecord[]
      if (input.panelId !== undefined && input.panelId !== null) {
        const panelId = requireText(input.panelId, 'panelId', 64)
        if (!PANEL_ID_PATTERN.test(panelId)) fail('diagnostics/invalid-argument', 'panelId must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')
        next = current.filter(entry => entry.panelId !== panelId)
      } else {
        next = []
      }
      const cleared = current.length - next.length
      if (cleared > 0 || current.length > 0) await writePanelErrors(next)
      return { cleared, remaining: next.length }
    },
  }
}

/** `mychat_meta` global diagnostics slot helpers (shared with tests). */
export function panelErrorsFromGlobal(global: Record<string, unknown>): PanelErrorRecord[] {
  const diagnostics = global !== null && typeof global === 'object' ? global.diagnostics : undefined
  if (diagnostics === null || typeof diagnostics !== 'object' || Array.isArray(diagnostics)) return []
  const list = (diagnostics as Record<string, unknown>).panelErrors
  return Array.isArray(list) ? (list as PanelErrorRecord[]) : []
}

/**
 * @mychat/kernel-diagnostics — `diagnostics` Remote namespace (00-FREEZE §5.1 #1, §5.2 #21; owner W6-B).
 *
 * Resources: `mychat_meta` (global `diagnostics` slot → panel-error ring buffer, `.passthrough()` so the
 * migration metadata fields written by kernel-migrate are preserved) + `<MYCHAT_DATA_ROOT>/reports`
 * (`v6\reports`: migration reports read-only + self-written `diag-*` diagnostics reports) +
 * `<MYCHAT_DATA_ROOT>/logs` (`v6\logs`: file list + bounded tail) + live kernel status.
 *
 * All rules live in ./core.ts (pure, node:* only). This file opens the domain and exposes the Remote surface.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineDomain } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { markRemoteMethods } from './remote-marker'
import { NAMESPACE, PACKAGE, VERSION, createDiagnosticsCore, resolveDiagnosticsPaths } from './core'
import type { DiagnosticsCore, MetaGlobalAdapter } from './core'

export * from './core'

// ── storage domain `mychat_meta` (00-FREEZE §5.1 #1; single, global only; mirrors kernel-migrate's spec) ──

export const metaDiagnosticsSpec = defineDomain({
  name: 'mychat_meta',
  version: 1,
  tables: {},
  global: {
    schema: z
      .object({
        schemaVersion: z.literal(1),
        createdAt: z.string(),
        source: z
          .object({
            app: z.string(),
            version: z.string(),
            sledSchema: z.number().nullable(),
            appMode: z.string().nullable(),
          })
          .passthrough(),
        migrationRunId: z.string(),
        completedAt: z.string().optional(),
        counts: z.record(z.string(), z.object({ src: z.number(), dst: z.number() }).passthrough()),
        retiredModules: z.array(z.string()),
      })
      .passthrough(),
    initial: {
      schemaVersion: 1 as const,
      createdAt: '1970-01-01T00:00:00.000Z',
      source: { app: 'my-chat', version: '0.5.0', sledSchema: null, appMode: null },
      migrationRunId: '',
      counts: {},
      retiredModules: [],
    },
  },
})

/** Services probed for `kernelStatus().services` (presence only; never called). */
const PROBED_SERVICES = [
  'sessionController',
  'chat',
  'llm',
  'storageDomain',
  'agentDefaultModel',
  'extTokens',
  'extApi',
  'workflows',
  'scripts',
  'notes',
  'todo',
  'rss',
  'music',
  'video',
  'gallery',
  'companion',
  'plugins',
  'market',
  'providers',
  'knowledge',
  'memory',
  'teams',
  'games',
  'prefs',
  'characters',
  'mcpPolicy',
  'translate',
  'searchWeb',
  'media',
  'runtimes',
  'skillStore',
  'presets',
  'diagnostics',
] as const

function readDshVersion(): string {
  const candidates: string[] = []
  try {
    const require = createRequire(import.meta.url)
    candidates.push(require.resolve('@deepseek-ai/dsh/package.json'))
  } catch {
    /* fall through to the launcher-derived path */
  }
  // The kernel launcher runs <app>/node_modules/@deepseek-ai/dsh/lib/bin.js; derive package.json from it.
  try {
    const entry = typeof process.argv[1] === 'string' ? process.argv[1] : ''
    if (entry.length > 0) candidates.push(path.resolve(path.dirname(entry), '..', 'package.json'))
  } catch {
    /* ignore */
  }
  for (const manifestPath of candidates) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { name?: unknown; version?: unknown }
      if (manifest.name === '@deepseek-ai/dsh' && typeof manifest.version === 'string') return manifest.version
    } catch {
      /* try the next candidate */
    }
  }
  return 'unknown'
}

export class DiagnosticsKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']

  private core: DiagnosticsCore | null = null
  private initFailure: string | null = null

  constructor(ctx: Context) {
    super(ctx, NAMESPACE)
  }

  async [Service.init]() {
    const ctx = this.ctx as any
    try {
      const domain = await ctx.storageDomain.open(metaDiagnosticsSpec)
      ctx.effect(() => async () => {
        try {
          await domain.close()
        } catch {
          /* ignore */
        }
      }, 'kernel-diagnostics.domainClose')
      const meta: MetaGlobalAdapter = {
        get: () => {
          const value = domain.global.get()
          return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
        },
        set: async (value: Record<string, unknown>) => {
          await domain.global.set(value)
        },
      }
      this.core = createDiagnosticsCore({
        paths: resolveDiagnosticsPaths(process.env),
        meta,
        now: () => Date.now(),
        env: process.env,
        version: VERSION,
        dshVersion: readDshVersion(),
        startedAt: Date.now(),
        pid: process.pid,
        probeServices: () => {
          const services: Record<string, boolean> = {}
          for (const name of PROBED_SERVICES) {
            let present = false
            try {
              present = typeof ctx.get === 'function' && ctx.get(name) !== undefined
            } catch {
              present = false
            }
            services[name] = present
          }
          return services
        },
      })
    } catch (error) {
      this.initFailure = String((error as Error)?.message ?? error)
      process.stderr.write(`mychat-diagnostics: initialization failed: ${this.initFailure}\n`)
    }
  }

  private mapError(error: any): RemoteError {
    if (error && error.isDSHRemoteError === true) return error
    const code = typeof error?.code === 'string' && error.code.startsWith('diagnostics/') ? error.code : 'diagnostics/internal'
    return new RemoteError(code, String(error?.message ?? error), {})
  }

  private asRemote<T>(fn: () => T | Promise<T>): Promise<T> {
    if (this.core === null) {
      return Promise.reject(new RemoteError('diagnostics/not-initialized', this.initFailure === null ? 'diagnostics service is not initialized yet' : `diagnostics failed to initialize: ${this.initFailure}`, {}))
    }
    try {
      return Promise.resolve(fn()).catch((error: any) => {
        throw this.mapError(error)
      })
    } catch (error) {
      return Promise.reject(this.mapError(error))
    }
  }

  /** Liveness probe (W3 S1 contract): `{pong, namespace, package, stub:false, implemented:true}`. */
  ping() {
    return { pong: true, namespace: NAMESPACE, package: PACKAGE, stub: false, implemented: true }
  }

  /** Stream probe (mux endpoint `diagnostics/pingStream`, W3 contract): yields `count` items, clamped to 0..16 (default 3). */
  async *pingStream(count: number) {
    const total = Number.isFinite(count) ? Math.max(0, Math.min(16, Math.trunc(count))) : 3
    for (let seq = 0; seq < total; seq += 1) {
      await Promise.resolve()
      yield { seq, namespace: NAMESPACE, package: PACKAGE, stub: false, implemented: true }
    }
  }

  /** Kernel status: version/node/platform/memory/uptime/storage counts/panel-error count/service presence map. */
  kernelStatus() {
    return this.asRemote(() => (this.core as DiagnosticsCore).kernelStatus())
  }

  /** List files under `v6\reports` (migration reports + diagnostics reports): `{dir, reports:[{name,kind,bytes,mtimeMs}], total}`. */
  listReports() {
    return this.asRemote(() => (this.core as DiagnosticsCore).listReports())
  }

  /** Read one report by whitelisted file name (`getReport(name)`); JSON reports return `content` (parsed) or `text`. */
  getReport(name: string) {
    return this.asRemote(() => (this.core as DiagnosticsCore).getReport(name))
  }

  /** Write a diagnostics report: `saveReport(request={title?, kind?, format?:'json'|'markdown', body})` → `{name, kind, format, bytes, createdAt}`. */
  saveReport(request: Record<string, unknown>) {
    return this.asRemote(() => (this.core as DiagnosticsCore).saveReport(request))
  }

  /** Delete a diagnostics report (`diag-*` only; migration reports are read-only records). */
  deleteReport(name: string) {
    return this.asRemote(() => (this.core as DiagnosticsCore).deleteReport(name))
  }

  /** List log files under `v6\logs` (`*.log`, `*.txt`): `{dir, files:[{name,bytes,mtimeMs}], total}`. */
  listLogFiles() {
    return this.asRemote(() => (this.core as DiagnosticsCore).listLogFiles())
  }

  /** Tail a log file: `tailLogs(request={name?, lines?})` → `{dir, name, bytes, lines[], truncated, totalFiles}`. */
  tailLogs(request: Record<string, unknown>) {
    return this.asRemote(() => (this.core as DiagnosticsCore).tailLogs(request))
  }

  /** Panel error reporting: `reportPanelError(request={panelId, message, stack?, context?, source?, appVersion?})` → `{id, receivedAt, total}`. */
  reportPanelError(request: Record<string, unknown>) {
    return this.asRemote(() => (this.core as DiagnosticsCore).reportPanelError(request))
  }

  /** List panel errors newest-first: `listPanelErrors(request={limit?, panelId?, since?})` → `{errors[], total, stored}`. */
  listPanelErrors(request: Record<string, unknown>) {
    return this.asRemote(() => (this.core as DiagnosticsCore).listPanelErrors(request))
  }

  /** Clear panel errors (all, or one panel): `clearPanelErrors(request={panelId?})` → `{cleared, remaining}`. */
  clearPanelErrors(request: Record<string, unknown>) {
    return this.asRemote(() => (this.core as DiagnosticsCore).clearPanelErrors(request))
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'pingStream', invocation: { kind: 'direct' }, mode: 'stream' },
      { method: 'kernelStatus', invocation: { kind: 'direct' } },
      { method: 'listReports', invocation: { kind: 'direct' } },
      { method: 'getReport', invocation: { kind: 'direct' } },
      { method: 'saveReport', invocation: { kind: 'direct' } },
      { method: 'deleteReport', invocation: { kind: 'direct' } },
      { method: 'listLogFiles', invocation: { kind: 'direct' } },
      { method: 'tailLogs', invocation: { kind: 'direct' } },
      { method: 'reportPanelError', invocation: { kind: 'direct' } },
      { method: 'listPanelErrors', invocation: { kind: 'direct' } },
      { method: 'clearPanelErrors', invocation: { kind: 'direct' } },
    ])
  }
}

export default DiagnosticsKernel

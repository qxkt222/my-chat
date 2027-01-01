/**
 * Migrate runtime: entity stats, ledger (JSONL under <v6>/migration/ledger), throttled progress (progress.json + NDJSON) and report builder. Never writes secret values or message bodies.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { writeFileAtomic } from './atomic'
import { keyHash, nowIso } from './util'

export interface EntityStat {
  entity: string
  source: string
  srcCount: number
  dstCount: number
  rawArchived: number
  dropped: number
  skipped: number
  roundtripOk: number
  roundtripFail: number
  failures: Array<{ key: string; code: string }>
  /** Number of source items that failed (may exceed failures.length when capped). */
  failedItems: number
}

export class ReportBuilder {
  readonly entities = new Map<string, EntityStat>()
  readonly failures: Array<{ entity: string; key: string; code: string; message: string }> = []
  readonly warnings: Array<{ code: string; detail: string }> = []
  readonly dropped: Array<{ entity: string; reason: string; count: number }> = []
  readonly derived = { galleryAssets: 0 }
  private readonly warningKeys = new Set<string>()

  stat(entity: string, source = ''): EntityStat {
    let stat = this.entities.get(entity)
    if (stat === undefined) {
      stat = {
        entity,
        source: source !== '' ? source : entity,
        srcCount: 0,
        dstCount: 0,
        rawArchived: 0,
        dropped: 0,
        skipped: 0,
        roundtripOk: 0,
        roundtripFail: 0,
        failures: [],
        failedItems: 0,
      }
      this.entities.set(entity, stat)
    } else if (source !== '' && (stat.source === stat.entity || stat.source === '')) {
      stat.source = source
    }
    return stat
  }

  fail(entity: string, key: string, code: string, message: string, count = 1): void {
    const stat = this.stat(entity)
    const shortKey = String(key).slice(0, 160)
    stat.failedItems += Math.max(1, count)
    if (stat.failures.length < 500) stat.failures.push({ key: shortKey, code })
    if (this.failures.length < 2000) this.failures.push({ entity, key: shortKey, code, message: String(message).slice(0, 200) })
  }

  warn(code: string, detail: string): void {
    const key = `${code}\u0000${detail}`
    if (this.warningKeys.has(key)) return
    this.warningKeys.add(key)
    if (this.warnings.length < 5000) this.warnings.push({ code, detail: String(detail).slice(0, 1000) })
  }

  drop(entity: string, reason: string, count: number): void {
    this.dropped.push({ entity, reason, count })
  }

  entityList(): EntityStat[] {
    return [...this.entities.values()]
  }

  /** D1 residual: source items not accounted as dst / raw-archived / dropped / failed. */
  unaccounted(): number {
    let total = 0
    for (const stat of this.entities.values()) {
      const accounted = stat.dstCount + stat.rawArchived + stat.dropped + stat.failedItems
      if (stat.srcCount > accounted) total += stat.srcCount - accounted
    }
    return total
  }

  buildReport(meta: {
    runId: string
    startedAt: string
    finishedAt: string
    status: 'complete' | 'partial' | 'failed'
    fingerprint: string
    rustFingerprint?: string | null
    checks?: Record<string, unknown>
    source: { appVersion: string; sledSchema: number | null; appMode: string | null }
    error?: { code: string; message: string }
    secrets: { entries: number; locked: Array<{ ref: string; src: string }>; plaintextLeaks: number }
  }): Record<string, unknown> {
    const report: Record<string, any> = {
      v: 1,
      runId: meta.runId,
      startedAt: meta.startedAt,
      finishedAt: meta.finishedAt,
      status: meta.status,
      fingerprint: meta.fingerprint,
      rustFingerprint: meta.rustFingerprint ?? null,
      ...(meta.checks !== undefined ? { checks: meta.checks } : {}),
      source: meta.source,
      entities: this.entityList().map(stat => ({
        entity: stat.entity,
        source: stat.source,
        srcCount: stat.srcCount,
        dstCount: stat.dstCount,
        rawArchived: stat.rawArchived,
        dropped: stat.dropped,
        skipped: stat.skipped,
        roundtripOk: stat.roundtripOk,
        roundtripFail: stat.roundtripFail,
        failed: stat.failedItems,
        failures: stat.failures,
      })),
      secrets: meta.secrets,
      dropped: this.dropped,
      warnings: this.warnings,
      failures: this.failures,
      unaccounted: this.unaccounted(),
      derived: { ...this.derived },
    }
    if (meta.error !== undefined) report.error = meta.error
    return report
  }
}

export function writeJsonAtomic(file: string, value: unknown): void {
  // Shared atomic publish (sibling tmp + rename) with stale-tmp sweeping; see ./atomic.
  writeFileAtomic(file, JSON.stringify(value, null, 2) + '\n')
}

export class Ledger {
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true })
  }

  append(name: string, line: Record<string, unknown>): void {
    appendFileSync(path.join(this.dir, `${name}.jsonl`), JSON.stringify(line) + '\n', 'utf8')
  }
}

export interface ProgressState {
  phase: 'convert' | 'verify'
  entity: string
  done: number
  total: number
  updatedAt: string
  currentKeyHash?: string
}

export class Progress {
  private lastWrite = 0
  private lastEmitted = ''
  private readonly started = Date.now()

  constructor(
    private readonly file: string,
    private readonly phase: 'convert' | 'verify',
  ) {
    mkdirSync(path.dirname(file), { recursive: true })
  }

  /** Record progress for one entity; throttled to ~7 Hz (and always on entity boundaries). */
  tick(entity: string, done: number, total: number, key?: string, force = false): void {
    const now = Date.now()
    const boundary = done === 0 || done >= total
    if (!force && !boundary && now - this.lastWrite < 140) return
    this.lastWrite = now
    const state: ProgressState = { phase: this.phase, entity, done, total, updatedAt: nowIso() }
    if (key !== undefined) state.currentKeyHash = keyHash(key)
    try {
      writeJsonAtomic(this.file, state)
    } catch {
      /* progress is best-effort */
    }
    const line = JSON.stringify({ type: 'progress', phase: this.phase, entity, done, total })
    if (line !== this.lastEmitted) {
      this.lastEmitted = line
      try {
        process.stdout.write(line + '\n')
      } catch {
        /* stdout closed */
      }
    }
  }

  get elapsedMs(): number {
    return Date.now() - this.started
  }
}

/** Emit the final NDJSON result line on stdout. */
export function emitResult(payload: Record<string, unknown>): void {
  try {
    process.stdout.write(JSON.stringify({ type: 'result', ...payload }) + '\n')
  } catch {
    /* stdout closed */
  }
}

/** Stderr log line (human diagnostics; never secrets). */
export function logLine(message: string): void {
  try {
    process.stderr.write(`[kernel-migrate] ${message}\n`)
  } catch {
    /* stderr closed */
  }
}

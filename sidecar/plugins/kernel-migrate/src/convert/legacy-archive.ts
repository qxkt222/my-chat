/**
 * Raw archive (`mychat_legacy.records`) reader/writer: vendored dsh-storage-json per-record format
 * `<dataRoot>/mychat_legacy/records/<k(key)>.json` = {"version":1,"record":{ns,key,encoding,value,sha256}}\n, published atomically via hidden `.<uuid>.tmp` → rename. Direct one-key I/O avoids the vendor
 * loader's unbounded Promise.all (EMFILE past ~8k files); the running kernel never opens mychat_legacy.
 */
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs'
import path from 'node:path'
import { isDomainRecordTmpName, sweepStaleTmpInDir } from '../atomic'
import { canonicalJson, recordKey } from '../util'

export interface RawArchiveRecord {
  ns: string
  key: string
  encoding: 'utf8' | 'json' | 'base64'
  value: string
  sha256: string
}

export class LegacyArchive {
  readonly dir: string
  /** Stale hidden `.<uuid>.tmp` siblings left by a hard-killed run are swept once before the first write. */
  private swept = false

  constructor(dataRoot: string) {
    this.dir = path.join(dataRoot, 'mychat_legacy', 'records')
  }

  fileOf(key: string): string {
    return path.join(this.dir, `${key}.json`)
  }

  /** Remove hidden `.<uuid>.tmp` leftovers of an interrupted publish (this dir is tool-owned). */
  sweepStaleTmp(): string[] {
    return sweepStaleTmpInDir(this.dir, isDomainRecordTmpName, false)
  }

  private ensureSwept(): void {
    if (this.swept) return
    this.swept = true
    this.sweepStaleTmp()
  }

  /** Read one record; undefined when absent, foreign, or unreadable (same contract as the vendor reader). */
  read(key: string): RawArchiveRecord | undefined {
    try {
      const text = readFileSync(this.fileOf(key), 'utf8')
      const doc = JSON.parse(text) as { version?: unknown; record?: unknown }
      if (typeof doc !== 'object' || doc === null || doc.version !== 1) return undefined
      return doc.record as RawArchiveRecord
    } catch {
      return undefined
    }
  }

  /** Atomically publish one record (vendor-compatible serialization + tmp/rename). */
  write(key: string, record: RawArchiveRecord): void {
    mkdirSync(this.dir, { recursive: true })
    this.ensureSwept()
    const target = this.fileOf(key)
    const tmp = path.join(this.dir, `.${randomUUID()}.tmp`)
    const data = Buffer.from(JSON.stringify({ version: 1, record }) + '\n', 'utf8')
    let fd: number | undefined
    try {
      fd = openSync(tmp, 'wx', 0o600)
      writeSync(fd, data)
      // No per-record fsync here: the raw archive is a pure projection of the immutable staging dump,
      // so after a crash an un-flushed record is simply missing and the resumed run rewrites it
      // (LegacyArchive.writeIfChanged). close() flushes to the OS and rename() publishes atomically.
      closeSync(fd)
      fd = undefined
      renameSync(tmp, target)
    } catch (error) {
      if (fd !== undefined) {
        try {
          closeSync(fd)
        } catch {
          /* ignore */
        }
      }
      try {
        rmSync(tmp, { force: true })
      } catch {
        /* ignore */
      }
      throw error
    }
  }

  /** Write only when the stored record differs; returns 'written' | 'skipped'. */
  writeIfChanged(key: string, record: RawArchiveRecord): 'written' | 'skipped' {
    this.ensureSwept()
    const existing = this.read(key)
    if (existing !== undefined && canonicalJson(existing) === canonicalJson(record)) return 'skipped'
    this.write(key, record)
    return 'written'
  }

  sha256(data: string | Uint8Array): string {
    return createHash('sha256').update(data).digest('hex')
  }
}

export { recordKey }

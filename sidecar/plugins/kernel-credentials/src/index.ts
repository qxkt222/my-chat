/**
 * @mychat/kernel-credentials — the kernel's `ctx.credentials` provider (00-FREEZE R5/R22/R27, §4 FR-CRED-3).
 *
 * Replaces `@deepseek-ai/dsh-credentials-local` (never mounted; no `.credentials.yaml` is written).
 * Storage lives in the Rust-owned DPAPI vault (`v6\secrets\vault.json`) and is reached exclusively
 * over the stdio NDJSON host pipe (`mychatHost.request('vault.*', …)`, see ./vault-client.ts):
 *
 *   resolve(ref)  → vault.resolve  {ref} → {value}        (per call, NEVER cached; value → {value, source:'vault'})
 *   describe(ref) → vault.describe {ref} → {configured, masked?}   (never a value)
 *   set/unset     → vault.set / vault.unset (+ `credentials/reference-updated` after commit)
 *   records API   → vault.record.get|list|put|delete (record = JSON string, DPAPI-encrypted whole by Rust)
 *                   readRecord / describeRecord / listRecords / modifyRecord / deleteRecord
 *                   (+ `credentials/record-updated` after commit)
 *
 * No peer (kernel smoke without a Rust supervisor, or Rust answering `vault/unavailable`):
 * the client marks the peer absent after one bounded first contact, the records half falls back to
 * a per-process in-memory map (DSH boot stores its browser-session signing record through
 * `modifyRecord`, regenerated per start — harmless), and references read as unconfigured.
 *
 * Secret values only ever exist in memory here: nothing is logged, written to a file, emitted in an
 * error message or echoed back from `describe`.
 */
import { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { VaultClient, VaultUnavailableError, errorCode, probeTimeoutMs } from './vault-client'
import type { HostPipeLike } from './vault-client'

const REF_PATTERN = /^MYCHAT_(MODEL|TPL|SETTING|MCP)_[A-Z0-9_]+$/

function isVaultRef(value: string): boolean {
  return REF_PATTERN.test(value) && value.length <= 64
}

/** Parse a stored record JSON string; throws a value-free error when corrupt. */
function parseStoredRecord(key: string, raw: string): any {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`kernel-credentials: stored record for "${key}" is not valid JSON`)
  }
  assertRecordShape(key, parsed)
  return parsed
}

/** Validate a record before it is persisted (mirrors the seam's ApiKeyRecord | GrantRecord union). */
function assertRecordShape(key: string, record: unknown): void {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    throw new TypeError(`kernel-credentials: record "${key}" must be an object`)
  }
  const kind = (record as { kind?: unknown }).kind
  if (kind === 'grant') return
  if (kind !== 'api-key') throw new TypeError(`kernel-credentials: record "${key}" has unsupported kind`)
  const apiKey = record as { key?: unknown; env?: unknown }
  if (apiKey.key !== undefined && (typeof apiKey.key !== 'string' || apiKey.key.length === 0)) {
    throw new TypeError(`kernel-credentials: record "${key}" api-key key must be a non-empty string`)
  }
  if (apiKey.env !== undefined) {
    if (apiKey.env === null || typeof apiKey.env !== 'object' || Array.isArray(apiKey.env)) {
      throw new TypeError(`kernel-credentials: record "${key}" api-key env must be an object`)
    }
    for (const [name, value] of Object.entries(apiKey.env as Record<string, unknown>)) {
      if (typeof value !== 'string') throw new TypeError(`kernel-credentials: record "${key}" env ${name} must be a string`)
    }
  }
}

/** Per-process in-memory records used only while no vault peer is reachable. */
class MemoryRecords {
  private readonly records = new Map<string, any>()

  read(key: string): any {
    const record = this.records.get(key)
    return record === undefined ? undefined : JSON.parse(JSON.stringify(record))
  }

  put(key: string, record: any): void {
    this.records.set(key, JSON.parse(JSON.stringify(record)))
  }

  delete(key: string): boolean {
    return this.records.delete(key)
  }

  list(): Array<{ key: string; kind: any }> {
    return [...this.records.entries()].map(([key, record]) => ({ key, kind: record.kind }))
  }
}

export class KernelCredentials extends CredentialProvider {
  // Wait until @mychat/dsh-host has provided the process-wide host pipe before mounting, so no
  // boot-time record operation can fall back to memory while the pipe is merely not ready yet.
  static inject: string[] = ['mychatHost']
  private readonly vault: VaultClient
  private readonly memory = new MemoryRecords()
  private readonly locks = new Map<string, Promise<unknown>>()

  constructor(ctx: any) {
    super(ctx)
    this.vault = new VaultClient(() => {
      try {
        return (ctx.get ? ctx.get('mychatHost') : undefined) as HostPipeLike | undefined
      } catch {
        return undefined
      }
    }, probeTimeoutMs())
    // When the Rust supervisor closes stdin the pipe is gone for good; stop sending to it.
    const pipe = this.getPipe()
    if (pipe !== undefined && typeof (pipe as any).onClose === 'function') {
      ;(pipe as any).onClose(() => this.vault.markAbsent())
    }
  }

  private getPipe(): HostPipeLike | undefined {
    try {
      return (this as any).ctx?.get?.('mychatHost') as HostPipeLike | undefined
    } catch {
      return undefined
    }
  }

  private notifyRef(ref: any): void {
    ;(this as any).notifyUpdated?.(ref)
  }

  private notifyRec(key: any): void {
    ;(this as any).notifyRecordUpdated?.(key)
  }

  // ── references ────────────────────────────────────────────────────────────

  async resolve(ref: any): Promise<{ value: string; source: string } | undefined> {
    const name = String(ref)
    try {
      const result = await this.vault.call('vault.resolve', { ref: name })
      const value = result?.value
      // Empty values are absent everywhere (CredentialProvider contract).
      if (typeof value !== 'string' || value.length === 0) return undefined
      return { value, source: 'vault' }
    } catch (error) {
      if (error instanceof VaultUnavailableError) return undefined
      const code = errorCode(error)
      // Malformed/foreign ref (outside the vault's MYCHAT_* grammar) is simply not configured here.
      if (code === 'vault/invalid-ref' || code === 'rpc/arguments-invalid') return undefined
      throw error
    }
  }

  async describe(ref: any): Promise<{ configured: boolean; source?: string; writable: boolean; masked?: string }> {
    const name = String(ref)
    try {
      const result = await this.vault.call('vault.describe', { ref: name })
      const configured = result?.configured === true
      const info: { configured: boolean; source?: string; writable: boolean; masked?: string } = {
        configured,
        writable: true,
      }
      if (configured) info.source = 'vault'
      if (typeof result?.masked === 'string' && result.masked.length > 0) info.masked = result.masked
      return info
    } catch (error) {
      if (error instanceof VaultUnavailableError) return { configured: false, writable: false }
      const code = errorCode(error)
      if (code === 'vault/invalid-ref') return { configured: false, writable: false }
      throw error
    }
  }

  async set(ref: any, value: string): Promise<void> {
    const name = String(ref)
    if (typeof value !== 'string' || value.length === 0) {
      throw new TypeError('kernel-credentials: set() requires a non-empty string value (use unset to remove)')
    }
    try {
      await this.vault.call('vault.set', { ref: name, value })
    } catch (error) {
      if (error instanceof VaultUnavailableError) {
        throw new Error('kernel-credentials: credential vault is unavailable; cannot store a credential')
      }
      throw error
    }
    this.notifyRef(ref)
  }

  async unset(ref: any): Promise<void> {
    const name = String(ref)
    try {
      await this.vault.call('vault.unset', { ref: name })
    } catch (error) {
      // Nothing durable can exist without a peer: unset stays a no-op.
      if (error instanceof VaultUnavailableError) return
      if (errorCode(error) === 'vault/invalid-ref') return
      throw error
    }
    this.notifyRef(ref)
  }

  // ── records (CredentialKey space) ─────────────────────────────────────────

  async readRecord(key: any): Promise<any> {
    const id = String(key)
    try {
      const result = await this.vault.call('vault.record.get', { key: id })
      const raw = result?.value
      if (raw === null || raw === undefined) return undefined
      if (typeof raw !== 'string') throw new Error(`kernel-credentials: vault returned a non-string record for "${id}"`)
      return parseStoredRecord(id, raw)
    } catch (error) {
      if (error instanceof VaultUnavailableError) return this.memory.read(id)
      throw error
    }
  }

  async describeRecord(key: any): Promise<{ configured: boolean; kind?: string; writable: boolean }> {
    const record = await this.readRecord(key)
    if (record === undefined) return { configured: false, writable: true }
    return { configured: true, kind: record.kind, writable: true }
  }

  async listRecords(): Promise<Array<{ key: any; kind: any }>> {
    try {
      const result = await this.vault.call('vault.record.list', {})
      const items: any[] = Array.isArray(result) ? result : []
      const out: Array<{ key: any; kind: any }> = []
      for (const item of items) {
        const key = typeof item === 'string' ? item : item?.key
        if (typeof key !== 'string' || key.length === 0) continue
        let kind = typeof item === 'object' && item !== null ? item.kind ?? item.k : undefined
        if (kind === undefined) {
          // The frozen wire shape is [{key}]; the record discriminant is read per entry.
          const record = await this.readRecord(key)
          kind = record?.kind
        }
        out.push({ key, kind })
      }
      return out
    } catch (error) {
      if (error instanceof VaultUnavailableError) return this.memory.list()
      throw error
    }
  }

  async modifyRecord(key: any, mutate: (current: any) => Promise<any>): Promise<any> {
    const id = String(key)
    const previous = this.locks.get(id) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(async () => {
      const current = await this.readRecord(id)
      const next = await mutate(current)
      if (next === undefined) return current
      assertRecordShape(id, next)
      let serialized: string
      try {
        serialized = JSON.stringify(next)
      } catch {
        throw new TypeError(`kernel-credentials: record "${id}" is not JSON-serializable`)
      }
      if (typeof serialized !== 'string') throw new TypeError(`kernel-credentials: record "${id}" is not JSON-serializable`)
      try {
        await this.vault.call('vault.record.put', { key: id, value: serialized })
      } catch (error) {
        if (!(error instanceof VaultUnavailableError)) throw error
        // Peer vanished mid-operation: keep the record in memory so the caller's boot logic holds.
        this.memory.put(id, next)
        this.notifyRec(key)
        return next
      }
      this.notifyRec(key)
      return next
    })
    const tail = run.catch(() => undefined)
    this.locks.set(id, tail)
    try {
      return await run
    } finally {
      if (this.locks.get(id) === tail) this.locks.delete(id)
    }
  }

  async deleteRecord(key: any): Promise<void> {
    const id = String(key)
    const previous = this.locks.get(id) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(async () => {
      const current = await this.readRecord(id)
      if (current === undefined) return
      try {
        await this.vault.call('vault.record.delete', { key: id })
      } catch (error) {
        if (!(error instanceof VaultUnavailableError)) throw error
        this.memory.delete(id)
        this.notifyRec(key)
        return
      }
      this.notifyRec(key)
    })
    const tail = run.catch(() => undefined)
    this.locks.set(id, tail)
    try {
      await run
    } finally {
      if (this.locks.get(id) === tail) this.locks.delete(id)
    }
  }
}

export default KernelCredentials

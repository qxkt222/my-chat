/**
 * Vault pipe client for `@mychat/kernel-credentials` (00-FREEZE §3.2 / R27 / FR-CRED-3).
 *
 * The sidecar reaches the Rust DPAPI vault only through the process-wide NDJSON host pipe owned by
 * `@mychat/dsh-host` (`ctx.get('mychatHost')`): the same stdin reader and stdout writer that carry
 * `mychat-ready` / `mychat-req` / `mychat-res` / `mychat-event`. Every `vault.*` request is a
 * `mychat-req` line on stdout; the answer is the matching `mychat-res` line on stdin.
 *
 * No caching: every call goes to the pipe and the value is never stored here.
 *
 * Peer presence: the pipe is shared with a Rust peer that may not exist (kernel smoke tests spawn
 * the sidecar with no Rust supervisor; `cargo test --ignored real_kernel_smoke` answers
 * `vault/unavailable` because its gateway is not initialised). The FIRST call therefore uses a
 * short bounded timeout; a timeout, `vault/unavailable` or `host/closed` marks the peer ABSENT for
 * the rest of the process, after which calls fail fast locally (no 30 s hangs during DSH boot).
 * Once the peer answered anything, it is OK and later transport errors propagate unchanged.
 */

/** Minimal surface of `mychatHost` (`@mychat/dsh-host` pipe.ts) used here. */
export interface HostPipeLike {
  readonly closed: boolean
  request(method: string, params?: unknown, options?: { timeoutMs?: number }): Promise<any>
}

export type VaultPeerState = 'unknown' | 'ok' | 'absent'

/** Thrown when no vault peer is reachable (`code` mirrors the Rust side's own error code). */
export class VaultUnavailableError extends Error {
  readonly code = 'vault/unavailable'
  constructor(message: string) {
    super(message)
    this.name = 'VaultUnavailableError'
  }
}

/** A structured error answered by the Rust peer (or the pipe) — never carries a secret value. */
export class VaultRpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'VaultRpcError'
  }
}

/** Error `code` accessor safe for unknown thrown values. */
export function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return typeof code === 'string' ? code : undefined
}

export const DEFAULT_PROBE_TIMEOUT_MS = 600

/** Resolve the first-contact probe timeout (env override for tests / slow machines). */
export function probeTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.MYCHAT_CREDENTIALS_PROBE_TIMEOUT_MS
  if (raw === undefined || raw.trim() === '') return DEFAULT_PROBE_TIMEOUT_MS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_PROBE_TIMEOUT_MS
  return Math.floor(parsed)
}

export class VaultClient {
  private state: VaultPeerState = 'unknown'

  constructor(
    private readonly getPipe: () => HostPipeLike | undefined,
    private readonly firstContactTimeoutMs: number = DEFAULT_PROBE_TIMEOUT_MS,
  ) {}

  /** Current peer state (diagnostics / tests). */
  get peerState(): VaultPeerState {
    return this.state
  }

  /** Mark the peer absent (pipe closed); exposed for the plugin's close listener. */
  markAbsent(): void {
    this.state = 'absent'
  }

  /**
   * Send one `vault.*` request over the host pipe.
   * @param method - frozen sidecar→Rust method name (`vault.resolve`, `vault.record.put`, …).
   * @param params - method parameters (never logged).
   * @returns the Rust `result` payload.
   * @throws VaultUnavailableError when no peer is reachable; VaultRpcError for a peer-answered error.
   */
  async call(method: string, params: Record<string, unknown> = {}): Promise<any> {
    if (this.state === 'absent') throw new VaultUnavailableError(`credential vault peer is absent (${method})`)
    const pipe = this.getPipe()
    if (pipe === undefined) {
      // The host plugin may not have provided `mychatHost` yet (plugin start order): transient, retry later.
      throw new VaultUnavailableError(`host pipe unavailable (${method})`)
    }
    if (pipe.closed) {
      this.state = 'absent'
      throw new VaultUnavailableError(`host pipe closed (${method})`)
    }
    const firstContact = this.state === 'unknown'
    try {
      const result = await pipe.request(method, params, firstContact ? { timeoutMs: this.firstContactTimeoutMs } : {})
      this.state = 'ok'
      return result
    } catch (error) {
      const code = errorCode(error)
      if (code === 'vault/unavailable' || code === 'host/closed') {
        this.state = 'absent'
        throw new VaultUnavailableError(`credential vault peer is absent (${method}: ${code ?? 'unavailable'})`)
      }
      if (code === 'host/timeout' && this.state !== 'ok') {
        // First contact went unanswered inside the bounded probe window: treat as no peer.
        this.state = 'absent'
        throw new VaultUnavailableError(`credential vault peer did not answer ${method} within probe timeout`)
      }
      // Any structured error is the peer answering: it exists.
      this.state = 'ok'
      if (code !== undefined) throw new VaultRpcError(code, String((error as Error)?.message ?? 'vault error'))
      throw error
    }
  }
}

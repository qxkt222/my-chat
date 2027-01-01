/**
 * NDJSON host pipe between the my-chat Rust supervisor and the Node sidecar (00-FREEZE §3.2, R27).
 *
 * Transport: Rust → sidecar on `stdin`, sidecar → Rust on `stdout`, UTF-8 NDJSON lines with a fixed
 * line-prefix. `stderr` stays the log channel.
 *
 *   mychat-ready {…}                                   sidecar → Rust, once (F3, printed by ./index.ts)
 *   mychat-req {"id":"<n>","method":"<m>","params":{…}} sidecar → Rust: a request expecting `mychat-res`
 *   mychat-res {"id":"<n>","ok":true,"result":…}        Rust → sidecar: answer to a sidecar request
 *   mychat-res {"id":"<n>","ok":false,"error":{"code","message"}}
 *   mychat-req {"id":"<n>","method":"<m>","params":{…}} Rust → sidecar: a request expecting `mychat-res`
 *   mychat-event {"name":"<event>","payload":{…}}       sidecar → Rust: one-way notification
 *
 * The pipe is process-global: exactly one reader on `stdin`, one serialized writer on `stdout`.
 * Other kernel plugins (e.g. `@mychat/kernel-credentials`) reach it through the `mychatHost`
 * service: `ctx.get('mychatHost').request('vault.resolve', { ref })`.
 *
 * Shutdown convention: when `stdin` ends (the parent closed the pipe, or a test closed it to ask the
 * sidecar to stop) the pipe rejects pending requests, marks itself closed and emits `SIGTERM` on
 * `process` so the DSH launcher runs its graceful shutdown (exit 0). `stdin` must therefore be a pipe
 * kept open for the sidecar's lifetime (Rust does this; kernel-tests do this).
 */

export type HostRequestHandler = (params: any) => unknown | Promise<unknown>

export interface HostRequestOptions {
  /** Milliseconds to wait for the matching `mychat-res` (default 30000). */
  timeoutMs?: number
}

export interface HostPipe {
  /** True after stdin ended or the pipe was disposed. */
  readonly closed: boolean
  /** Send a request to the Rust supervisor and resolve with its `result`. */
  request(method: string, params?: unknown, options?: HostRequestOptions): Promise<any>
  /** Send a one-way `mychat-event` notification to the Rust supervisor. */
  notify(name: string, payload?: unknown): void
  /** Register a handler for Rust → sidecar requests; returns a disposer. */
  handle(method: string, handler: HostRequestHandler): () => void
  /** Observe pipe closure (stdin ended); returns a disposer. */
  onClose(listener: (reason: string) => void): () => void
}

export const PREFIX_READY = 'mychat-ready '
export const PREFIX_REQ = 'mychat-req '
export const PREFIX_RES = 'mychat-res '
export const PREFIX_EVENT = 'mychat-event '

export function hostError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  return error
}

/** Write one protocol line to stdout. Never logs the payload. */
export function writeProtocolLine(prefix: string, payload: unknown): void {
  try {
    process.stdout.write(prefix + JSON.stringify(payload) + '\n')
  } catch (error) {
    // EPIPE after the parent went away: nothing useful can be written anymore.
    process.stderr.write(`mychat-host: stdout write failed (${(error as NodeJS.ErrnoException)?.code ?? 'unknown'})\n`)
  }
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

class HostPipeImpl implements HostPipe {
  private readonly pending = new Map<string, PendingRequest>()
  private readonly handlers = new Map<string, HostRequestHandler>()
  private readonly closeListeners = new Set<(reason: string) => void>()
  private seq = 0
  private isClosed = false
  private buffered = ''
  private started = false

  get closed(): boolean {
    return this.isClosed
  }

  /** Begin reading stdin (idempotent). */
  start(): void {
    if (this.started) return
    this.started = true
    const stdin = process.stdin
    stdin.setEncoding?.('utf8')
    stdin.on('data', (chunk: string | Buffer) => this.onData(typeof chunk === 'string' ? chunk : chunk.toString('utf8')))
    stdin.on('end', () => this.onClosed('stdin-end'))
    stdin.on('close', () => this.onClosed('stdin-close'))
    stdin.on('error', (error: Error) => {
      process.stderr.write(`mychat-host: stdin error: ${error.message}\n`)
      this.onClosed('stdin-error')
    })
    stdin.resume?.()
  }

  request(method: string, params: unknown = {}, options: HostRequestOptions = {}): Promise<any> {
    if (this.isClosed) return Promise.reject(hostError('host/closed', `host pipe is closed; cannot send ${method}`))
    const id = String(++this.seq)
    const timeoutMs = options.timeoutMs ?? 30_000
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(hostError('host/timeout', `host request ${method} timed out after ${timeoutMs} ms`))
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      writeProtocolLine(PREFIX_REQ, { id, method, params: params ?? {} })
    })
  }

  notify(name: string, payload: unknown = {}): void {
    if (this.isClosed) return
    writeProtocolLine(PREFIX_EVENT, { name, payload: payload ?? {} })
  }

  handle(method: string, handler: HostRequestHandler): () => void {
    if (this.handlers.has(method)) throw new Error(`mychat-host: a handler for ${method} is already registered`)
    this.handlers.set(method, handler)
    return () => {
      if (this.handlers.get(method) === handler) this.handlers.delete(method)
    }
  }

  onClose(listener: (reason: string) => void): () => void {
    if (this.isClosed) {
      listener('already-closed')
      return () => {}
    }
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  private onData(chunk: string): void {
    this.buffered += chunk
    let newline = this.buffered.indexOf('\n')
    while (newline >= 0) {
      const line = this.buffered.slice(0, newline).replace(/\r$/, '')
      this.buffered = this.buffered.slice(newline + 1)
      if (line.trim().length > 0) this.onLine(line)
      newline = this.buffered.indexOf('\n')
    }
  }

  private onLine(line: string): void {
    if (line.startsWith(PREFIX_RES)) {
      this.onResponse(line.slice(PREFIX_RES.length))
      return
    }
    if (line.startsWith(PREFIX_REQ)) {
      this.onRequest(line.slice(PREFIX_REQ.length))
      return
    }
    // Unknown host → sidecar line: ignored on purpose (the launcher/DSH may write anything).
    process.stderr.write(`mychat-host: ignoring ${line.length}-byte stdin line without a known prefix\n`)
  }

  private onResponse(json: string): void {
    let message: any
    try {
      message = JSON.parse(json)
    } catch {
      process.stderr.write('mychat-host: ignoring malformed mychat-res line\n')
      return
    }
    const id = message?.id === undefined ? undefined : String(message.id)
    const pending = id === undefined ? undefined : this.pending.get(id)
    if (pending === undefined) return
    this.pending.delete(id as string)
    if (message.ok === true) pending.resolve(message.result)
    else {
      const error = hostError(String(message?.error?.code ?? 'host/error'), String(message?.error?.message ?? 'host request failed'))
      pending.reject(error)
    }
  }

  private onRequest(json: string): void {
    let message: any
    try {
      message = JSON.parse(json)
    } catch {
      process.stderr.write('mychat-host: ignoring malformed mychat-req line\n')
      return
    }
    const id = message?.id === undefined ? undefined : String(message.id)
    const method = typeof message?.method === 'string' ? message.method : ''
    const handler = this.handlers.get(method)
    if (handler === undefined) {
      this.respond(id, false, hostError('host/forbidden', `method ${JSON.stringify(method)} is not allowed over the host pipe`))
      return
    }
    void Promise.resolve()
      .then(() => handler(message?.params ?? {}))
      .then(
        (result) => this.respond(id, true, result === undefined ? null : result),
        (error: unknown) => {
          const wrapped = error as any
          this.respond(id, false, hostError(String(wrapped?.code ?? 'host/internal'), String(wrapped?.message ?? error)))
        },
      )
  }

  private respond(id: string | undefined, ok: boolean, value: unknown): void {
    if (id === undefined) return
    if (ok) writeProtocolLine(PREFIX_RES, { id, ok: true, result: value })
    else {
      const error = value as { code?: string; message?: string }
      writeProtocolLine(PREFIX_RES, { id, ok: false, error: { code: error?.code ?? 'host/internal', message: error?.message ?? 'error' } })
    }
  }

  private onClosed(reason: string): void {
    if (this.isClosed) return
    this.isClosed = true
    for (const [, pending] of this.pending) pending.reject(hostError('host/closed', `host pipe closed (${reason})`))
    this.pending.clear()
    for (const listener of [...this.closeListeners]) {
      try {
        listener(reason)
      } catch (error) {
        process.stderr.write(`mychat-host: close listener failed: ${(error as Error)?.message ?? String(error)}\n`)
      }
    }
    this.closeListeners.clear()
    // Ask the DSH launcher for a graceful shutdown (SIGTERM → exit 0). Emitting the event invokes the
    // launcher's process.on('SIGTERM') handler; it is a no-op when no handler is installed.
    try {
      process.emit('SIGTERM' as any)
    } catch {
      /* no launcher handler */
    }
  }
}

let singleton: HostPipeImpl | undefined

/** Return the process-wide host pipe (created on first use, reading stdin from then on). */
export function createHostPipe(): HostPipe {
  if (singleton === undefined) {
    singleton = new HostPipeImpl()
    singleton.start()
  }
  return singleton
}

/** Test/diagnostic helper: forget the singleton (does not close stdin). */
export function resetHostPipeForTest(): void {
  singleton = undefined
}

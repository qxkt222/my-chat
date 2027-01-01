/**
 * @mychat/kernel-scripts — restricted worker_threads host (00-FREEZE FR-SCRIPT-1; 03 §6.4).
 *
 * Every invocation creates a fresh `node:worker_threads` Worker (`eval: true`, old-gen heap capped
 * at 64 MB) whose body runs the user script inside a `node:vm` context with a frozen whitelist:
 * `console` (→ ctx.log), `setTimeout/clearTimeout` (clamped to 10 s), `URL`, `URLSearchParams`,
 * `TextEncoder`, `TextDecoder`, `structuredClone`, `crypto.subtle` (WebCrypto), `fetch` (→
 * ctx.http.fetch bridge, permission-checked on the main thread), `atob`, `btoa`, `performance.now`
 * and `ctx`. There is NO `require`, `import`, `process`, `Buffer`, `fs` or `child_process` in the
 * vm context; `codeGeneration: { strings: false }` disables eval/new Function and dynamic `import()`
 * has no loader callback, so both throw. Async ctx calls are bridged over postMessage; the main
 * thread enforces permissions (and writes the `permission-deny` audit), storage quotas, HTTP rules.
 *
 * The main thread owns the wall-clock timeout (default 2 s, ≤ 10 s) and cancellation: on timeout
 * `worker.terminate()` kills a spinning script without touching the kernel event loop.
 */
import { Worker } from 'node:worker_threads'

export interface SandboxJob {
  scriptId: string
  hook: string
  source: string
  input: unknown
  vars?: Record<string, unknown>
  args?: string
  session?: { id?: string; title?: string } | null
  timeoutMs: number
  memoryMb?: number
}

export interface SandboxLog {
  level: string
  message: string
  ts: string
}

export interface SandboxResult {
  ok: boolean
  value?: unknown
  missingHook?: boolean
  error?: { message: string; code: string }
  logs: SandboxLog[]
  durationMs: number
  timedOut: boolean
  cancelled: boolean
}

export interface SandboxOptions {
  onRpc: (method: string, args: unknown[]) => Promise<unknown>
  signal?: AbortSignal
  nowIso?: () => string
}

const CANCEL_GRACE_MS = 300

/**
 * Worker body (CommonJS eval). Kept as a string so the worker needs no separate build entry.
 * Avoid template literals / backticks inside this source.
 */
export const WORKER_SOURCE = String.raw`'use strict'
const { parentPort } = require('node:worker_threads')
const vm = require('node:vm')
const { webcrypto } = require('node:crypto')
var seq = 0
var pending = new Map()
var aborted = false
var abortListeners = new Set()
function post(msg) {
  try { parentPort.postMessage(msg) } catch (e) { /* terminated */ }
}
function rpc(method, args) {
  return new Promise(function (resolve, reject) {
    seq += 1
    var id = seq
    pending.set(id, { resolve: resolve, reject: reject })
    post({ t: 'rpc', id: id, method: method, args: args })
  })
}
parentPort.on('message', function (msg) {
  if (!msg || typeof msg !== 'object') return
  if (msg.t === 'rpc-res') {
    var p = pending.get(msg.id)
    if (!p) return
    pending.delete(msg.id)
    if (msg.ok) { p.resolve(msg.value); return }
    var err = new Error((msg.error && msg.error.message) || 'rpc failed')
    err.code = (msg.error && msg.error.code) || 'scripts/rpc-failed'
    p.reject(err)
    return
  }
  if (msg.t === 'abort') {
    if (aborted) return
    aborted = true
    abortListeners.forEach(function (fn) { try { fn() } catch (e) { /* ignore */ } })
    return
  }
  if (msg.t === 'run') { runJob(msg).catch(function () { /* already reported */ }) }
})
function logArg(v) {
  if (typeof v === 'string') return v
  if (v === undefined) return 'undefined'
  if (v === null) return 'null'
  if (typeof v === 'function') return '[Function]'
  if (typeof v === 'symbol' || typeof v === 'bigint') return String(v)
  try { var j = JSON.stringify(v); return typeof j === 'string' ? j : String(v) } catch (e) { return String(v) }
}
function toPlain(value) {
  if (value === undefined) return null
  try { var j = JSON.stringify(value); return typeof j === 'string' ? JSON.parse(j) : null } catch (e) { return String(value) }
}
function transform(source) {
  var code = String(source).replace(/\r\n/g, '\n')
  code = code.replace(/\bexport\s+default\b/, 'globalThis.__mychat_default__ =')
  code = code.replace(/^(\s*)export\s+(?=(async\s+function|function|const|let|var|class)\b)/gm, '$1')
  return code
}
async function runJob(job) {
  var timers = new Set()
  function pushLog(level, args) { post({ t: 'log', level: level, args: Array.prototype.slice.call(args || []).map(logArg) }) }
  function ctlSetTimeout(fn, ms) {
    if (typeof fn !== 'function') throw new TypeError('setTimeout callback must be a function')
    var extra = Array.prototype.slice.call(arguments, 2)
    var delay = Math.min(Math.max(Number(ms) || 0, 0), 10000)
    var t = setTimeout(function () { timers.delete(t); try { fn.apply(undefined, extra) } catch (e) { pushLog('error', ['setTimeout callback threw: ' + (e && e.message)]) } }, delay)
    timers.add(t)
    return t
  }
  function ctlClearTimeout(t) { if (timers.has(t)) { timers.delete(t); clearTimeout(t) } }
  var signal = {
    get aborted() { return aborted },
    addEventListener: function (ev, fn) { if (ev === 'abort' && typeof fn === 'function') abortListeners.add(fn) },
    removeEventListener: function (ev, fn) { abortListeners.delete(fn) },
  }
  var consoleObj = Object.freeze({
    log: function () { pushLog('info', arguments) },
    info: function () { pushLog('info', arguments) },
    debug: function () { pushLog('debug', arguments) },
    warn: function () { pushLog('warn', arguments) },
    error: function () { pushLog('error', arguments) },
  })
  var ctx = {
    hook: job.hook,
    input: job.input === undefined ? null : job.input,
    vars: job.vars || {},
    args: typeof job.args === 'string' ? job.args : '',
    session: job.session || null,
    signal: signal,
    log: function () { pushLog('info', arguments) },
    llm: {
      complete: function (options) { return rpc('llm.complete', [options]) },
      stream: async function* (options) {
        var res = await rpc('llm.complete', [options])
        yield { text: res && typeof res.text === 'string' ? res.text : '', done: false }
        yield { text: '', done: true }
      },
    },
    notes: {
      get: function (id) { return rpc('notes.get', [id]) },
      create: function (input) { return rpc('notes.create', [input]) },
      append: function (target, text, options) { return rpc('notes.append', [target, text, options || {}]) },
    },
    todo: {
      add: function (input) { return rpc('todo.add', [input]) },
    },
    storage: {
      get: function (key) { return rpc('storage.get', [key]) },
      set: function (key, value) { return rpc('storage.set', [key, value]) },
      delete: function (key) { return rpc('storage.delete', [key]) },
      list: function () { return rpc('storage.list', []) },
    },
    http: {
      fetch: function (url, options) { return rpc('http.fetch', [url, options || {}]) },
    },
    ui: {
      notify: function (message) { return rpc('ui.notify', [message]) },
      setInput: function (text) { return rpc('ui.setInput', [text]) },
      navigate: function (panelId, params) { return rpc('ui.navigate', [panelId, params || {}]) },
    },
  }
  Object.freeze(ctx.llm); Object.freeze(ctx.notes); Object.freeze(ctx.todo); Object.freeze(ctx.storage); Object.freeze(ctx.http); Object.freeze(ctx.ui)
  Object.freeze(ctx)
  try {
    var sandbox = {
      console: consoleObj,
      setTimeout: ctlSetTimeout,
      clearTimeout: ctlClearTimeout,
      URL: URL,
      URLSearchParams: URLSearchParams,
      TextEncoder: TextEncoder,
      TextDecoder: TextDecoder,
      structuredClone: globalThis.structuredClone,
      crypto: webcrypto,
      fetch: function (url, options) { return ctx.http.fetch(url, options || {}) },
      atob: atob,
      btoa: btoa,
      performance: Object.freeze({ now: function () { return Date.now() } }),
      ctx: ctx,
    }
    var context = vm.createContext(sandbox, { name: 'mychat-script-' + job.scriptId, codeGeneration: { strings: false, wasm: false } })
    var wrapped = "(async () => {\n'use strict';\n" + transform(job.source) + "\nreturn globalThis.__mychat_default__;\n})()"
    var script = new vm.Script(wrapped, { filename: 'mychat-script-' + job.scriptId + '.js' })
    var hooks = await script.runInContext(context, { timeout: job.timeoutMs })
    if (hooks === null || typeof hooks !== 'object') throw new Error('script default export must be an object hook table')
    var fn = hooks[job.hook]
    if (typeof fn !== 'function') { post({ t: 'result', ok: true, missing: true, value: null }); return }
    var value = await fn.call(hooks, ctx, ctx.input)
    post({ t: 'result', ok: true, value: toPlain(value) })
  } catch (error) {
    var message = error && error.message !== undefined ? String(error.message) : String(error)
    var code = error && typeof error.code === 'string' ? error.code : 'scripts/runtime-error'
    if (error && error.name === 'TimeoutError') code = 'scripts/timeout'
    post({ t: 'result', ok: false, error: { message: message, code: code } })
  } finally {
    timers.forEach(function (t) { clearTimeout(t) })
    timers.clear()
  }
}
`

/** Run one hook invocation inside a fresh restricted Worker. Never throws. */
export function runInSandbox(job: SandboxJob, options: SandboxOptions): Promise<SandboxResult> {
  const started = Date.now()
  const nowIso = options.nowIso ?? (() => new Date().toISOString())
  const logs: SandboxLog[] = []
  return new Promise<SandboxResult>((resolve) => {
    let finished = false
    let timedOut = false
    let cancelled = false
    let graceTimer: NodeJS.Timeout | undefined
    let worker: Worker
    const finish = (result: Omit<SandboxResult, 'logs' | 'durationMs' | 'timedOut' | 'cancelled'>) => {
      if (finished) return
      finished = true
      clearTimeout(timeoutTimer)
      if (graceTimer !== undefined) clearTimeout(graceTimer)
      try {
        options.signal?.removeEventListener('abort', onAbort)
      } catch {
        /* ignore */
      }
      const final: SandboxResult = { ...result, logs, durationMs: Date.now() - started, timedOut, cancelled }
      try {
        void worker?.terminate()?.catch?.(() => undefined)
      } catch {
        /* already gone */
      }
      resolve(final)
    }
    const timeoutMs = Math.max(1, Math.trunc(job.timeoutMs))
    const timeoutTimer = setTimeout(() => {
      timedOut = true
      finish({ ok: false, error: { code: 'scripts/timeout', message: `script exceeded the ${timeoutMs} ms timeout and was terminated` } })
    }, timeoutMs)
    const onAbort = () => {
      if (finished) return
      cancelled = true
      try {
        worker?.postMessage({ t: 'abort' })
      } catch {
        /* channel closed */
      }
      graceTimer = setTimeout(() => {
        finish({ ok: false, error: { code: 'scripts/cancelled', message: 'script run was cancelled' } })
      }, CANCEL_GRACE_MS)
      graceTimer.unref?.()
    }
    try {
      worker = new Worker(WORKER_SOURCE, {
        eval: true,
        workerData: { scriptId: job.scriptId },
        resourceLimits: {
          maxOldGenerationSizeMb: Math.max(16, Math.trunc(job.memoryMb ?? 64)),
          maxYoungGenerationSizeMb: 16,
        },
      })
    } catch (error) {
      finish({ ok: false, error: { code: 'scripts/worker-failed', message: error instanceof Error ? error.message : String(error) } })
      return
    }
    worker.on('message', (msg: any) => {
      if (!msg || typeof msg !== 'object' || finished) return
      if (msg.t === 'log') {
        if (logs.length < 500) {
          const text = Array.isArray(msg.args) ? msg.args.map((a: unknown) => String(a)).join(' ') : ''
          logs.push({ level: typeof msg.level === 'string' ? msg.level : 'info', message: text.length > 4000 ? text.slice(0, 4000) : text, ts: nowIso() })
        }
        return
      }
      if (msg.t === 'rpc') {
        const id = msg.id
        const method = typeof msg.method === 'string' ? msg.method : ''
        const args = Array.isArray(msg.args) ? msg.args : []
        Promise.resolve()
          .then(() => options.onRpc(method, args))
          .then(
            value => {
              try {
                worker.postMessage({ t: 'rpc-res', id, ok: true, value: value === undefined ? null : value })
              } catch {
                /* worker gone */
              }
            },
            error => {
              const code = typeof (error as any)?.code === 'string' ? (error as any).code : 'scripts/rpc-failed'
              const message = error instanceof Error ? error.message : String(error)
              try {
                worker.postMessage({ t: 'rpc-res', id, ok: false, error: { code, message } })
              } catch {
                /* worker gone */
              }
            },
          )
        return
      }
      if (msg.t === 'result') {
        if (msg.ok === true) finish({ ok: true, value: msg.value === undefined ? null : msg.value, ...(msg.missing === true ? { missingHook: true } : {}) })
        else finish({ ok: false, error: { code: typeof msg.error?.code === 'string' ? msg.error.code : 'scripts/runtime-error', message: typeof msg.error?.message === 'string' ? msg.error.message : 'script failed' } })
      }
    })
    worker.on('error', (error: any) => {
      const raw = String(error?.code ?? '')
      const code = raw === 'ERR_WORKER_OUT_OF_MEMORY' ? 'scripts/memory-limit' : 'scripts/worker-error'
      const message = raw === 'ERR_WORKER_OUT_OF_MEMORY' ? `script exceeded the ${job.memoryMb ?? 64} MB memory limit and was terminated` : error instanceof Error ? error.message : String(error)
      finish({ ok: false, error: { code, message } })
    })
    worker.on('exit', (code: number) => {
      if (finished) return
      finish({ ok: false, error: { code: 'scripts/worker-exit', message: `script worker exited (code ${code}) without a result` } })
    })
    worker.on('messageerror', () => {
      finish({ ok: false, error: { code: 'scripts/worker-error', message: 'script worker message could not be deserialised' } })
    })
    try {
      worker.postMessage({
        t: 'run',
        scriptId: job.scriptId,
        hook: job.hook,
        source: job.source,
        input: job.input === undefined ? null : job.input,
        vars: job.vars ?? {},
        args: job.args ?? '',
        session: job.session ?? null,
        timeoutMs,
      })
    } catch (error) {
      finish({ ok: false, error: { code: 'scripts/worker-failed', message: error instanceof Error ? error.message : String(error) } })
      return
    }
    if (options.signal) {
      if (options.signal.aborted) onAbort()
      else options.signal.addEventListener('abort', onAbort, { once: true })
    }
  })
}

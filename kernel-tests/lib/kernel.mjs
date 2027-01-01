/**
 * Test harness for the assembled my-chat kernel sidecar (kernel-tests/**).
 *
 * Spawns exactly what the Rust supervisor spawns (00-FREEZE F1/F2):
 *   <resources>/kernel/node/node.exe <resources>/kernel/app/node_modules/@deepseek-ai/dsh/lib/bin.js --profile mychat
 * with a throw-away DSH_HOME under os.tmpdir() (never ~/.dsh, never %APPDATA%\com.my-chat), stdin as an
 * open pipe (host RPC, FREEZE §3.2), stdout read line by line, stderr collected as logs.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { wsConnect } from './ws.mjs'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const KERNEL_DIR = path.join(REPO_ROOT, 'src-tauri', 'resources', 'kernel')
export const KERNEL_NODE = path.join(KERNEL_DIR, 'node', 'node.exe')
export const KERNEL_BIN = path.join(KERNEL_DIR, 'app', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
export const EXPECTED_KERNEL_VERSION = '0.4.0-rc.2'
export const READY_TIMEOUT_MS = 30_000

/** True when `scripts/assemble-kernel.mjs` has produced a runnable kernel tree. */
export function isAssembled() {
  return existsSync(KERNEL_NODE) && existsSync(KERNEL_BIN)
}

/** Environment for kernel child processes: F2 mandatory vars, proxies and injected secrets removed. */
export function kernelEnv({ dshHome, dataRoot, generation = '1', extra = {} }) {
  const env = { ...process.env }
  for (const key of [
    'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL', 'DSH_TELEMETRY_OTLP_URL',
    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'grpc_proxy',
  ]) delete env[key]
  Object.assign(env, {
    DSH_HOME: dshHome,
    DSH_AGENTS_HOME: path.join(dshHome, 'agents'),
    DSH_TELEMETRY_DISABLED: '1',
    NODE_ENV: 'production',
    NO_PROXY: '127.0.0.1,localhost,::1',
    no_proxy: '127.0.0.1,localhost,::1',
    MYCHAT_GENERATION: String(generation),
    MYCHAT_DATA_ROOT: dataRoot,
    MYCHAT_LLAMA_PORT: '8143',
    ...extra,
  })
  return env
}

/** Write the Rust-bootstrapped profile files (F4) into <dshHome>/profiles/mychat/. */
export function writeProfile(dshHome) {
  const dir = path.join(dshHome, 'profiles', 'mychat')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'dsh-profile-mychat',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ['@mychat/dsh-kernel-bundle'] } },
  }, null, 2) + '\n')
  writeFileSync(path.join(dir, 'cordis.patch.yml'), '[]\n')
  writeFileSync(path.join(dir, 'cordis.yml'), '[]\n')
  return dir
}

function httpRequest({ host = '127.0.0.1', port, method = 'GET', path: urlPath = '/', headers = {}, body, timeoutMs = 10_000 }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8')
    const req = http.request({
      host, port, method, path: urlPath, headers: { Connection: 'close', ...headers, ...(payload ? { 'Content-Length': payload.length } : {}) }, agent: false,
    }, (res) => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`http ${method} ${urlPath} timeout after ${timeoutMs} ms`)))
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

export class KernelHarness {
  /**
   * @param {{label?: string, generation?: string, readyTimeoutMs?: number, extraEnv?: Record<string,string>}} options
   */
  static async start(options = {}) {
    const harness = new KernelHarness(options)
    await harness.boot()
    return harness
  }

  constructor({ label = 'w3', generation = '1', readyTimeoutMs = READY_TIMEOUT_MS, extraEnv = {} } = {}) {
    this.label = label
    this.generation = String(generation)
    this.readyTimeoutMs = readyTimeoutMs
    this.extraEnv = extraEnv
    this.tempRoot = mkdtempSync(path.join(os.tmpdir(), `mychat-kernel-test-${label}-`))
    this.dshHome = path.join(this.tempRoot, 'dsh-home')
    this.workspace = path.join(this.tempRoot, 'workspace')
    mkdirSync(this.dshHome, { recursive: true })
    mkdirSync(this.workspace, { recursive: true })
    this.stdoutLines = []
    this.stderrChunks = []
    this.ready = undefined
    this.readyAt = undefined
    this.child = undefined
    this.exit = undefined
    this.stopped = false
    this.cookie = undefined
    this.cookieName = undefined
    this.token = undefined
    this.origin = undefined
  }

  get stderr() {
    return this.stderrChunks.join('')
  }

  async boot() {
    writeProfile(this.dshHome)
    const started = Date.now()
    this.startedAt = started
    this.child = spawn(KERNEL_NODE, [KERNEL_BIN, '--profile', 'mychat'], {
      cwd: this.workspace,
      env: kernelEnv({ dshHome: this.dshHome, dataRoot: this.tempRoot, generation: this.generation, extra: this.extraEnv }),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.child.stdin.on('error', () => {})
    this.stdoutLines = []
    this.pipeResponses = new Map()
    this.pipeWaiters = []
    const readyPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`kernel did not print mychat-ready within ${this.readyTimeoutMs} ms\nstderr tail:\n${this.stderr.slice(-2000)}`)), this.readyTimeoutMs)
      const preReadyExit = (code, signal) => {
        clearTimeout(timer)
        reject(new Error(`kernel exited before ready (code ${code}, signal ${signal})\nstderr tail:\n${this.stderr.slice(-2000)}`))
      }
      this.child.once('error', (error) => { clearTimeout(timer); reject(error) })
      this.child.once('exit', preReadyExit)
      this._resolveReady = (payload) => { clearTimeout(timer); this.child.off('exit', preReadyExit); resolve(payload) }
    })
    // exit listener for the post-ready lifetime (stop() awaits this)
    this.exit = new Promise((resolve) => { this.child.on('exit', (code, signal) => resolve({ code, signal })) })
    let stdoutBuffer = ''
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk
      let newline = stdoutBuffer.indexOf('\n')
      while (newline >= 0) {
        const line = stdoutBuffer.slice(0, newline).replace(/\r$/, '')
        stdoutBuffer = stdoutBuffer.slice(newline + 1)
        this.onStdoutLine(line)
        newline = stdoutBuffer.indexOf('\n')
      }
    })
    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', (chunk) => this.stderrChunks.push(chunk))
    const payload = await readyPromise
    this.ready = payload
    this.readyAt = Date.now() - started
    const url = new URL(payload.origin)
    this.origin = payload.origin
    this.port = Number(url.port)
    this.token = payload.token
    return payload
  }

  onStdoutLine(line) {
    this.stdoutLines.push(line)
    if (line.startsWith('mychat-ready ')) {
      try {
        const payload = JSON.parse(line.slice('mychat-ready '.length))
        if (this._resolveReady) this._resolveReady(payload)
      } catch (error) {
        this._resolveReady = undefined
        throw new Error(`malformed mychat-ready line: ${error.message}`)
      }
      return
    }
    if (line.startsWith('mychat-res ')) {
      let message
      try {
        message = JSON.parse(line.slice('mychat-res '.length))
      } catch {
        return
      }
      this.pipeResponses.set(String(message.id), message)
      for (const waiter of [...this.pipeWaiters]) {
        if (waiter.id === String(message.id)) {
          this.pipeWaiters.splice(this.pipeWaiters.indexOf(waiter), 1)
          waiter.resolve(message)
        }
      }
    }
  }

  get hostHeader() {
    return `127.0.0.1:${this.port}`
  }

  /** GET /?token=<launch token> with Host = upstream authority → 303 + dsh-auth cookie (F9). */
  async authenticate() {
    const res = await httpRequest({ port: this.port, method: 'GET', path: `/?token=${encodeURIComponent(this.token)}`, headers: { Host: this.hostHeader } })
    const setCookie = (res.headers['set-cookie'] ?? [])[0] ?? ''
    if (!setCookie) throw new Error(`token exchange returned no Set-Cookie (HTTP ${res.status})`)
    this.cookieName = setCookie.split('=')[0]
    this.cookie = setCookie.split(';')[0]
    return { status: res.status, location: res.headers.location, setCookie, cookieName: this.cookieName, cookie: this.cookie }
  }

  /** Raw POST /api/<ns>/<method> with the given headers (cookie by default). Returns { status, headers, body, message }. */
  async rpcRaw(ns, method, args, { headers = {}, cookie = this.cookie, origin, method: httpMethod = 'POST', bodyOverride } = {}) {
    const body = bodyOverride ?? JSON.stringify({
      type: 'client-request',
      rpcId: `kt-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 10)}`,
      method: `${ns}/${method}`,
      payload: { args: args ?? {} },
    })
    const finalHeaders = { Host: this.hostHeader, 'Content-Type': 'application/json', ...headers }
    if (cookie !== undefined && cookie !== null) finalHeaders.Cookie = cookie
    if (origin !== undefined) finalHeaders.Origin = origin
    const res = await httpRequest({ port: this.port, method: httpMethod, path: `/api/${ns}/${method}`, headers: finalHeaders, body })
    let message
    try {
      message = JSON.parse(res.body)
    } catch {
      message = undefined
    }
    return { ...res, message }
  }

  /** RPC and return the server-response `result` ({ok:true,value}|{ok:false,error}); throws on non-200 or bad envelope. */
  async rpc(ns, method, args, options = {}) {
    const res = await this.rpcRaw(ns, method, args, options)
    if (res.status !== 200) throw new Error(`RPC ${ns}/${method}: HTTP ${res.status} ${res.body.slice(0, 300)}`)
    if (res.message === undefined || res.message.type !== 'server-response') throw new Error(`RPC ${ns}/${method}: unexpected body ${res.body.slice(0, 300)}`)
    return res.message.result
  }

  /** RPC expecting success; returns the value. */
  async rpcValue(ns, method, args, options = {}) {
    const result = await this.rpc(ns, method, args, options)
    if (result?.ok !== true) throw new Error(`RPC ${ns}/${method} failed: ${JSON.stringify(result?.error ?? result).slice(0, 400)}`)
    return result.value
  }

  /** Open the DSH API gateway WebSocket mux directly (Host + Cookie headers, no Origin). */
  ws({ headers = {}, path: wsPath = '/api/remote.mux' } = {}) {
    return wsConnect({ host: '127.0.0.1', port: this.port, path: wsPath, headers: { Host: this.hostHeader, Cookie: this.cookie, ...headers } })
  }

  /** Send a Rust → sidecar `mychat-req` over stdin and wait for the matching `mychat-res` (S4). */
  pipeRequest(method, params = {}, timeoutMs = 5000) {
    this._pipeSeq = (this._pipeSeq ?? 0) + 1
    const id = String(this._pipeSeq)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`pipe request ${method} timed out after ${timeoutMs} ms`)), timeoutMs)
      const waiter = { id, resolve: (message) => { clearTimeout(timer); resolve(message) } }
      const existing = this.pipeResponses.get(id)
      if (existing !== undefined) { clearTimeout(timer); resolve(existing); return }
      this.pipeWaiters.push(waiter)
      this.child.stdin.write(`mychat-req ${JSON.stringify({ id, method, params })}\n`)
    })
  }

  /** Check whether a PID is still present in the OS process table. */
  static pidAlive(pid) {
    if (process.platform === 'win32') {
      const out = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV'], { encoding: 'utf8', windowsHide: true })
      return out.stdout.split(/\r?\n/).some(line => line.trim().startsWith('"'))
    }
    try { process.kill(pid, 0); return true } catch { return false }
  }

  /** Ask the sidecar to stop gracefully (close stdin), wait, then force-kill if needed. Returns { code, signal, graceful }. */
  async stop({ timeoutMs = 8000 } = {}) {
    if (this.stopped) return this.stopResult
    this.stopped = true
    this.stopResult = { code: this.child.exitCode, signal: this.child.signalCode, graceful: false }
    if (this.child.exitCode !== null || this.child.signalCode !== null) return this.stopResult
    try { this.child.stdin.end() } catch { /* ignore */ }
    const outcome = await Promise.race([
      this.exit.then(result => ({ ...result, timedOut: false })),
      new Promise(resolve => setTimeout(() => resolve({ timedOut: true }), timeoutMs)),
    ])
    if (outcome.timedOut) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(this.child.pid), '/T', '/F'], { windowsHide: true })
      else this.child.kill('SIGKILL')
      const result = await Promise.race([this.exit, new Promise(resolve => setTimeout(() => resolve({ code: null, signal: null }), 5000))])
      this.stopResult = { ...result, graceful: false }
    } else {
      this.stopResult = { code: outcome.code, signal: outcome.signal, graceful: true }
    }
    return this.stopResult
  }

  /** Remove the throw-away DSH_HOME / workspace. */
  cleanup() {
    try { rmSync(this.tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* best effort on Windows locks */ }
  }

  /** Read a file under the throw-away DSH_HOME (e.g. to assert nothing unexpected was written). */
  homeFile(...segments) {
    return path.join(this.dshHome, ...segments)
  }
}

/** Run `node.exe bin.js --version` from the assembled tree (smoke ①). */
export function kernelVersion() {
  const env = kernelEnv({ dshHome: os.tmpdir(), dataRoot: os.tmpdir() })
  const result = spawnSync(KERNEL_NODE, [KERNEL_BIN, '--version'], { encoding: 'utf8', env, windowsHide: true, timeout: 30_000 })
  return { status: result.status, stdout: (result.stdout ?? '').trim(), stderr: (result.stderr ?? '').trim() }
}

/** netstat -ano rows: [{ proto, local, foreign, state, pid }] (TCP only). */
export function netstatTcp() {
  const out = spawnSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8', windowsHide: true })
  if (out.status !== 0) throw new Error(`netstat failed: ${out.stderr}`)
  const rows = []
  for (const line of out.stdout.split(/\r?\n/)) {
    const m = line.trim().match(/^TCP\s+(\S+)\s+(\S+)\s+(\S+)\s+(\d+)$/i)
    if (m) rows.push({ local: m[1], foreign: m[2], state: m[3].toUpperCase(), pid: Number(m[4]) })
  }
  return rows
}

/** True when host:port is loopback. */
export function isLoopbackAddress(addr) {
  return /^127\.\d+\.\d+\.\d+:\d+$/.test(addr) || /^\[::1\]:\d+$/.test(addr)
}

export function readJsonFile(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/**
 * W4-B kernel spike S3/S4 (00-FREEZE §13): the real assembled kernel boots with
 * `@mychat/kernel-credentials` mounted as `ctx.credentials` (no dsh-credentials-local) and
 * serves credential operations over the stdio NDJSON host pipe (`vault.*`).
 *
 * A test-side "Rust peer" answers `mychat-req` lines on the kernel's stdout on stdin, exactly like
 * the Rust supervisor's host_rpc pump:
 *   1. DSH boot (host-authentication-token) stores its signing record through the pipe BEFORE the
 *      ready line → S3: the provider is wired to the pipe during boot.
 *   2. After ready, the kernel's own `credentials` Remote namespace (dsh-api-settings-controller)
 *      describes/sets/unsets a vault reference → each call travels over the pipe as
 *      vault.describe / vault.set / vault.unset → the fake vault answers → HTTP result returns.
 *   3. S4: `kernel.ping` over the same pipe still answers while vault traffic flows; values never
 *      appear in stdout/stderr; no `.credentials.yaml` exists under DSH_HOME; close stdin → exit 0.
 */
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { KernelHarness, isAssembled, KERNEL_NODE, KERNEL_BIN, EXPECTED_KERNEL_VERSION } from './lib/kernel.mjs'

const assembled = isAssembled()
const CANARY_RESOLVE = 'canary-resolve-secret-9f8e7d6c'
const CANARY_SET = 'sk-canary-set-value-0123456789'

class PeerHarness extends KernelHarness {
  constructor(options = {}) {
    super(options)
    this.vaultCalls = []
    this.vaultStore = new Map()
    this.recordPuts = []
    this.peerErrors = []
  }

  respond(id, ok, result, error) {
    const line = ok ? `mychat-res ${JSON.stringify({ id, ok: true, result })}\n` : `mychat-res ${JSON.stringify({ id, ok: false, error })}\n`
    try {
      this.child.stdin.write(line)
    } catch {
      /* stdin closed */
    }
  }

  handleVault(method, params) {
    switch (method) {
      case 'vault.resolve':
        return { value: CANARY_RESOLVE }
      case 'vault.describe':
        return { configured: true, masked: '••••1234' }
      case 'vault.set':
        return {}
      case 'vault.unset':
        return {}
      case 'vault.list':
        return [...this.vaultStore.keys()].map(ref => ({ ref, k: 'model-key' }))
      case 'vault.record.get':
        return { value: this.vaultStore.has(params.key) ? this.vaultStore.get(params.key) : null }
      case 'vault.record.list':
        return [...this.vaultStore.keys()].map(key => ({ key }))
      case 'vault.record.put':
        this.recordPuts.push({ key: params.key, value: params.value })
        this.vaultStore.set(params.key, params.value)
        return {}
      case 'vault.record.delete':
        this.vaultStore.delete(params.key)
        return {}
      default: {
        const e = new Error(`unexpected method ${method}`)
        e.code = 'rpc/method-not-found'
        throw e
      }
    }
  }

  onStdoutLine(line) {
    if (line.startsWith('mychat-req ')) {
      let msg
      try {
        msg = JSON.parse(line.slice('mychat-req '.length))
      } catch {
        return
      }
      this.vaultCalls.push(msg)
      try {
        const result = this.handleVault(msg.method, msg.params ?? {})
        this.respond(msg.id, true, result)
      } catch (error) {
        this.peerErrors.push(String(error?.message ?? error))
        this.respond(msg.id, false, null, { code: error?.code ?? 'peer/error', message: String(error?.message ?? error) })
      }
      return
    }
    super.onStdoutLine(line)
  }
}

function walkNames(dir, rel = '') {
  if (!existsSync(dir)) return []
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const childRel = rel ? `${rel}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...walkNames(path.join(dir, entry.name), childRel))
    else out.push(childRel)
  }
  return out
}

describe('W4-B kernel credentials pipe (S3/S4)', { skip: assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)' }, () => {
  let kernel = null

  after(async () => {
    if (kernel !== null) {
      await kernel.stop().catch(() => {})
      kernel.cleanup()
    }
  })

  it('kernel boots with the vault provider over the pipe; credentials.* RPCs round-trip through vault.*; ping works; nothing leaks', async () => {
    kernel = new PeerHarness({ label: 'w4-cred', readyTimeoutMs: 30_000 })
    const ready = await kernel.boot()
    assert.equal(ready.protocol, 1)
    assert.equal(ready.kernel, EXPECTED_KERNEL_VERSION)
    assert.equal(ready.profile, 'mychat')
    assert.equal(path.resolve(ready.home).toLowerCase(), path.resolve(kernel.dshHome).toLowerCase())

    // ── S3: boot traffic went over the pipe BEFORE ready ────────────────────
    const bootCalls = kernel.vaultCalls.filter(c => c.method.startsWith('vault.record.'))
    assert.ok(bootCalls.length > 0, 'DSH boot must reach the vault records API through the pipe before ready')
    assert.ok(bootCalls.some(c => c.method === 'vault.record.put' || c.method === 'vault.record.get'), 'boot performed record get/put over the pipe')
    assert.deepEqual(kernel.peerErrors, [])
    // the stored signing record is JSON with a known discriminant; its secret never reaches logs
    const secretsInValues = value => {
      const found = []
      const visit = v => {
        if (typeof v === 'string') {
          if (v.length >= 12) found.push(v)
        } else if (Array.isArray(v)) v.forEach(visit)
        else if (v !== null && typeof v === 'object') Object.values(v).forEach(visit)
      }
      visit(value)
      return found
    }
    for (const put of kernel.recordPuts) {
      const parsed = JSON.parse(put.value)
      assert.equal(typeof parsed, 'object')
      assert.ok(['api-key', 'grant'].includes(parsed.kind), `record kind ${parsed.kind}`)
      for (const secret of secretsInValues(parsed)) {
        assert.ok(!kernel.stderr.includes(secret), 'stored record secret must not appear on stderr')
        assert.ok(!kernel.stdoutLines.join('\n').includes(secret), 'stored record secret must not appear on stdout')
      }
    }

    // ── authenticated HTTP RPC through the kernel's credentials namespace ──
    await kernel.authenticate()

    const describe = await kernel.rpc('credentials', 'describe', { refs: ['MYCHAT_MODEL_OPENAI'] })
    assert.equal(describe.ok, true, JSON.stringify(describe))
    const described = describe.value.MYCHAT_MODEL_OPENAI
    assert.equal(described.configured, true)
    assert.equal(described.masked, '••••1234')
    assert.ok(!JSON.stringify(described).includes(CANARY_RESOLVE), 'describe must never carry a value')
    const describeCall = kernel.vaultCalls.find(c => c.method === 'vault.describe')
    assert.ok(describeCall, 'credentials/describe reached the provider → vault.describe over the pipe')
    assert.deepEqual(describeCall.params, { ref: 'MYCHAT_MODEL_OPENAI' })

    const setRes = await kernel.rpc('credentials', 'set', { ref: 'MYCHAT_MODEL_OPENAI', value: CANARY_SET })
    assert.equal(setRes.ok, true, JSON.stringify(setRes))
    const setCall = kernel.vaultCalls.find(c => c.method === 'vault.set')
    assert.ok(setCall, 'credentials/set reached the provider → vault.set over the pipe')
    assert.deepEqual(setCall.params, { ref: 'MYCHAT_MODEL_OPENAI', value: CANARY_SET })

    const unsetRes = await kernel.rpc('credentials', 'unset', { ref: 'MYCHAT_MODEL_OPENAI' })
    assert.equal(unsetRes.ok, true, JSON.stringify(unsetRes))
    assert.ok(kernel.vaultCalls.some(c => c.method === 'vault.unset' && c.params.ref === 'MYCHAT_MODEL_OPENAI'))

    // ── S4: the shared pipe still answers Rust→sidecar requests ────────────
    const pong = await kernel.pipeRequest('kernel.ping', {})
    assert.equal(pong.ok, true)
    assert.equal(pong.result.pong, true)
    assert.equal(pong.result.pid, ready.pid)

    // ── no plaintext credentials file, no value in any output ──────────────
    const homeFiles = walkNames(kernel.dshHome)
    assert.deepEqual(homeFiles.filter(name => /credentials/i.test(name)), [], 'no .credentials.yaml may be written under DSH_HOME')
    const allStdout = kernel.stdoutLines.join('\n')
    assert.ok(!allStdout.includes(CANARY_RESOLVE) && !allStdout.includes(CANARY_SET), 'secret values never on stdout')
    assert.ok(!kernel.stderr.includes(CANARY_RESOLVE) && !kernel.stderr.includes(CANARY_SET), 'secret values never on stderr')
    assert.deepEqual(kernel.peerErrors, [])

    // ── graceful shutdown ─────────────────────────────────────────────────
    const stop = await kernel.stop()
    assert.equal(stop.graceful, true)
    assert.equal(stop.code, 0)
  })
})

void KERNEL_NODE
void KERNEL_BIN

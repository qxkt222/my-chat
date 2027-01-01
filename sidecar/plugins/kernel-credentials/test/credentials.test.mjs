// @mychat/kernel-credentials: CredentialProvider over the stdio host pipe (vault.* methods) with
// the bounded no-peer fallback. Unit-level: a fake `mychatHost` pipe stands in for Rust.
import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
const KERNEL_APP_NM = path.join(REPO_ROOT, 'src-tauri', 'resources', 'kernel', 'app', 'node_modules')
const available = existsSync(path.join(KERNEL_APP_NM, '@deepseek-ai', 'cordis')) && existsSync(path.join(KERNEL_APP_NM, '@deepseek-ai', 'dsh-credentials'))
const skip = available ? false : 'assembled kernel missing (run `node scripts/assemble-kernel.mjs`)'

let harness = null
let Context = null
let KernelCredentials = null
if (!skip) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w4b-creds-'))
  const nm = path.join(dir, 'node_modules')
  mkdirSync(path.join(nm, '@mychat', 'kernel-credentials', 'lib'), { recursive: true })
  symlinkSync(path.join(KERNEL_APP_NM, '@deepseek-ai'), path.join(nm, '@deepseek-ai'), 'junction')
  const pkgSrc = path.join(REPO_ROOT, 'sidecar', 'plugins', 'kernel-credentials')
  copyFileSync(path.join(pkgSrc, 'package.json'), path.join(nm, '@mychat', 'kernel-credentials', 'package.json'))
  for (const f of readdirSync(path.join(pkgSrc, 'lib'))) copyFileSync(path.join(pkgSrc, 'lib', f), path.join(nm, '@mychat', 'kernel-credentials', 'lib', f))
  harness = {
    dir,
    cleanup() {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        /* best effort */
      }
    },
  }
  const imp = f => import(pathToFileURL(f).href)
  Context = (await imp(path.join(nm, '@deepseek-ai', 'cordis', 'lib', 'index.js'))).Context
  KernelCredentials = (await imp(path.join(nm, '@mychat', 'kernel-credentials', 'lib', 'index.js'))).default
}
test.after(() => harness?.cleanup())

/** Fake host pipe: records every vault.* call; handler returns a value or throws an error with `.code`. */
function fakePipe(handler) {
  const calls = []
  const closeListeners = []
  return {
    closed: false,
    calls,
    async request(method, params, options) {
      calls.push({ method, params, options })
      return handler(method, params, options, calls.length)
    },
    onClose(fn) {
      closeListeners.push(fn)
      return () => {}
    },
    _close() {
      this.closed = true
      for (const fn of closeListeners) fn('stdin-end')
    },
  }
}

function err(code, message = code) {
  const e = new Error(message)
  e.code = code
  return e
}

async function makeProvider(pipe, env = {}) {
  const prev = process.env.MYCHAT_CREDENTIALS_PROBE_TIMEOUT_MS
  if (env.probeMs !== undefined) process.env.MYCHAT_CREDENTIALS_PROBE_TIMEOUT_MS = String(env.probeMs)
  try {
    const ctx = new Context()
    // the provider injects mychatHost; a null pipe simulates the service being provided without a usable pipe
    ctx.provide('mychatHost', pipe ?? undefined)
    const events = { ref: [], rec: [] }
    ctx.on('credentials/reference-updated', ref => events.ref.push(String(ref)))
    ctx.on('credentials/record-updated', key => events.rec.push(String(key)))
    await ctx.plugin(KernelCredentials)
    const creds = ctx.get('credentials')
    assert.ok(creds, 'credentials service must be provided')
    return { ctx, creds, events }
  } finally {
    if (env.probeMs !== undefined) {
      if (prev === undefined) delete process.env.MYCHAT_CREDENTIALS_PROBE_TIMEOUT_MS
      else process.env.MYCHAT_CREDENTIALS_PROBE_TIMEOUT_MS = prev
    }
  }
}

test('resolve(): per-call over vault.resolve, never cached, empty/null → undefined, invalid ref → undefined', { skip }, async () => {
  let current = 'secret-one'
  const pipe = fakePipe(method => {
    assert.equal(method, 'vault.resolve')
    return { value: current }
  })
  const { creds } = await makeProvider(pipe)
  assert.deepEqual(await creds.resolve('MYCHAT_MODEL_OPENAI'), { value: 'secret-one', source: 'vault' })
  assert.deepEqual(pipe.calls[0].params, { ref: 'MYCHAT_MODEL_OPENAI' })
  current = 'secret-two'
  assert.deepEqual(await creds.resolve('MYCHAT_MODEL_OPENAI'), { value: 'secret-two', source: 'vault' })
  assert.equal(pipe.calls.length, 2, 'resolve must hit the vault on every call (no cache)')
  current = null
  assert.equal(await creds.resolve('MYCHAT_MODEL_OPENAI'), undefined)
  current = ''
  assert.equal(await creds.resolve('MYCHAT_MODEL_OPENAI'), undefined)
  const pipe2 = fakePipe(() => {
    throw err('vault/invalid-ref')
  })
  const p2 = await makeProvider(pipe2, { probeMs: 500 })
  assert.equal(await p2.creds.resolve('SOME_FOREIGN_REF'), undefined)
})

test('describe(): masked view only, never a value; unconfigured and invalid refs report writable false', { skip }, async () => {
  const pipe = fakePipe(method => {
    if (method === 'vault.describe') return { configured: true, masked: '••••1234' }
    throw new Error('unexpected ' + method)
  })
  const { creds } = await makeProvider(pipe)
  const info = await creds.describe('MYCHAT_MODEL_OPENAI')
  assert.deepEqual(info, { configured: true, source: 'vault', writable: true, masked: '••••1234' })
  assert.equal(pipe.calls[0].method, 'vault.describe')
  assert.deepEqual(pipe.calls[0].params, { ref: 'MYCHAT_MODEL_OPENAI' })
  const unconfigured = await makeProvider(fakePipe(() => ({ configured: false })))
  assert.deepEqual(await unconfigured.creds.describe('MYCHAT_MODEL_OPENAI'), { configured: false, writable: true })
  const invalid = await makeProvider(fakePipe(() => {
    throw err('vault/invalid-ref')
  }))
  assert.deepEqual(await invalid.creds.describe('not a ref'), { configured: false, writable: false })
})

test('set()/unset(): pipe calls, non-empty validation, reference-updated notifications', { skip }, async () => {
  const pipe = fakePipe(method => {
    if (method === 'vault.set' || method === 'vault.unset') return {}
    throw new Error('unexpected ' + method)
  })
  const { creds, events } = await makeProvider(pipe)
  await assert.rejects(() => creds.set('MYCHAT_MODEL_OPENAI', ''), /non-empty/)
  assert.equal(pipe.calls.length, 0)
  await creds.set('MYCHAT_MODEL_OPENAI', 'sk-unit-value')
  assert.equal(pipe.calls[0].method, 'vault.set')
  assert.deepEqual(pipe.calls[0].params, { ref: 'MYCHAT_MODEL_OPENAI', value: 'sk-unit-value' })
  assert.ok(pipe.calls[0].options.timeoutMs > 0 && pipe.calls[0].options.timeoutMs < 30_000, 'first contact uses the bounded probe timeout')
  assert.deepEqual(events.ref, ['MYCHAT_MODEL_OPENAI'])
  await creds.unset('MYCHAT_MODEL_OPENAI')
  assert.equal(pipe.calls[1].method, 'vault.unset')
  assert.deepEqual(pipe.calls[1].params, { ref: 'MYCHAT_MODEL_OPENAI' })
  assert.deepEqual(pipe.calls[1].options, {}, 'after the peer answered, requests use the pipe default timeout')
  assert.notEqual(pipe.calls[0].options.timeoutMs, undefined)
  assert.deepEqual(events.ref, ['MYCHAT_MODEL_OPENAI', 'MYCHAT_MODEL_OPENAI'])
  // a structured refusal from Rust propagates without exposing the value
  const refusing = await makeProvider(fakePipe(() => {
    throw err('vault/io', 'disk full')
  }))
  await assert.rejects(() => refusing.creds.set('MYCHAT_MODEL_OPENAI', 'top-secret-value'), e => e.code === 'vault/io' && !String(e.message).includes('top-secret-value'))
})

test('records: modifyRecord/readRecord/listRecords/deleteRecord round-trip JSON through vault.record.*', { skip }, async () => {
  const store = new Map()
  const pipe = fakePipe((method, params) => {
    switch (method) {
      case 'vault.record.get':
        return { value: store.has(params.key) ? store.get(params.key) : null }
      case 'vault.record.put':
        store.set(params.key, params.value)
        return {}
      case 'vault.record.delete':
        store.delete(params.key)
        return {}
      case 'vault.record.list':
        return [...store.keys()].map(key => ({ key }))
      default:
        throw new Error('unexpected ' + method)
    }
  })
  const { creds, events } = await makeProvider(pipe)
  assert.equal(await creds.readRecord('client-connection/browser-session'), undefined)
  const rec = { kind: 'api-key', key: 'signing-secret' }
  const written = await creds.modifyRecord('client-connection/browser-session', async current => {
    assert.equal(current, undefined)
    return rec
  })
  assert.deepEqual(written, rec)
  assert.equal(typeof store.get('client-connection/browser-session'), 'string')
  assert.deepEqual(JSON.parse(store.get('client-connection/browser-session')), rec)
  assert.deepEqual(await creds.readRecord('client-connection/browser-session'), rec)
  assert.deepEqual(await creds.describeRecord('client-connection/browser-session'), { configured: true, kind: 'api-key', writable: true })
  assert.deepEqual(await creds.listRecords(), [{ key: 'client-connection/browser-session', kind: 'api-key' }])
  // mutate returning undefined leaves the record untouched (no put)
  const putsBefore = pipe.calls.filter(c => c.method === 'vault.record.put').length
  const unchanged = await creds.modifyRecord('client-connection/browser-session', async () => undefined)
  assert.deepEqual(unchanged, rec)
  assert.equal(pipe.calls.filter(c => c.method === 'vault.record.put').length, putsBefore)
  assert.equal(events.rec.length, 1)
  await creds.deleteRecord('client-connection/browser-session')
  assert.equal(await creds.readRecord('client-connection/browser-session'), undefined)
  assert.equal(events.rec.length, 2)
  // deleting an absent record is a no-op
  await creds.deleteRecord('client-connection/browser-session')
  assert.equal(events.rec.length, 2)
  // invalid records are refused before any write
  await assert.rejects(() => creds.modifyRecord('client-connection/browser-session', async () => ({ kind: 'bogus' })), /unsupported kind/)
  await assert.rejects(() => creds.modifyRecord('client-connection/browser-session', async () => ({ kind: 'api-key', key: '' })), /non-empty/)
  assert.equal(store.has('client-connection/browser-session'), false)
})

test('modifyRecord serialises concurrent mutations per key (read-modify-write under one lock)', { skip }, async () => {
  const store = new Map()
  const pipe = fakePipe(async (method, params) => {
    if (method === 'vault.record.get') return { value: store.has(params.key) ? store.get(params.key) : null }
    if (method === 'vault.record.put') {
      await new Promise(r => setTimeout(r, 5))
      store.set(params.key, params.value)
      return {}
    }
    throw new Error('unexpected ' + method)
  })
  const { creds } = await makeProvider(pipe)
  const bump = () => creds.modifyRecord('host-authentication-token/device', async current => ({ kind: 'grant', payload: ((current?.payload ?? 0) + 1) }))
  const [a, b, c] = await Promise.all([bump(), bump(), bump()])
  assert.deepEqual([a.payload, b.payload, c.payload], [1, 2, 3])
  assert.equal(JSON.parse(store.get('host-authentication-token/device')).payload, 3)
})

test('no peer: first timeout marks the vault absent; records fall back to memory, refs read as unconfigured', { skip }, async () => {
  const pipe = fakePipe(() => {
    throw err('host/timeout', 'timed out')
  })
  const { creds } = await makeProvider(pipe)
  const rec = await creds.modifyRecord('client-connection/browser-session', async () => ({ kind: 'api-key', key: 'k' }))
  assert.deepEqual(rec, { kind: 'api-key', key: 'k' })
  assert.equal(pipe.calls.length, 1, 'after the first timeout the peer stays absent (no further pipe traffic)')
  assert.equal(pipe.calls[0].options.timeoutMs > 0 && pipe.calls[0].options.timeoutMs < 30_000, true, 'first contact uses the bounded probe timeout')
  assert.deepEqual(await creds.readRecord('client-connection/browser-session'), { kind: 'api-key', key: 'k' })
  assert.deepEqual(await creds.listRecords(), [{ key: 'client-connection/browser-session', kind: 'api-key' }])
  assert.equal(await creds.resolve('MYCHAT_MODEL_OPENAI'), undefined)
  assert.deepEqual(await creds.describe('MYCHAT_MODEL_OPENAI'), { configured: false, writable: false })
  await assert.rejects(() => creds.set('MYCHAT_MODEL_OPENAI', 'v'), /unavailable/)
  await creds.unset('MYCHAT_MODEL_OPENAI')
  assert.equal(pipe.calls.length, 1)
})

test('vault/unavailable (gateway not initialised) and a missing host pipe both fall back to memory', { skip }, async () => {
  const unavailable = fakePipe(() => {
    throw err('vault/unavailable', 'gateway not ready')
  })
  const a = await makeProvider(unavailable)
  assert.deepEqual(await a.creds.readRecord('k'), undefined)
  await a.creds.modifyRecord('k', async () => ({ kind: 'grant', payload: { x: 1 } }))
  assert.deepEqual(await a.creds.readRecord('k'), { kind: 'grant', payload: { x: 1 } })
  assert.equal(unavailable.calls.length, 1)

  const none = await makeProvider(null)
  assert.equal(await none.creds.resolve('MYCHAT_MODEL_OPENAI'), undefined)
  await none.creds.modifyRecord('k', async () => ({ kind: 'grant', payload: true }))
  assert.deepEqual(await none.creds.readRecord('k'), { kind: 'grant', payload: true })
  assert.deepEqual(await none.creds.describeRecord('k'), { configured: true, kind: 'grant', writable: true })
  await none.creds.deleteRecord('k')
  assert.equal(await none.creds.readRecord('k'), undefined)
})

test('closing the pipe marks the vault absent even after it was reachable', { skip }, async () => {
  const store = new Map()
  const pipe = fakePipe((method, params) => {
    if (method === 'vault.record.get') return { value: store.has(params.key) ? store.get(params.key) : null }
    if (method === 'vault.record.put') return store.set(params.key, params.value) && {}
    throw new Error('unexpected ' + method)
  })
  const { creds } = await makeProvider(pipe)
  await creds.modifyRecord('a', async () => ({ kind: 'grant', payload: 1 }))
  pipe._close()
  assert.equal(await creds.resolve('MYCHAT_MODEL_OPENAI'), undefined)
  const calls = pipe.calls.length
  await creds.modifyRecord('b', async () => ({ kind: 'grant', payload: 2 }))
  assert.equal(pipe.calls.length, calls, 'closed pipe is never called again')
  assert.deepEqual(await creds.readRecord('b'), { kind: 'grant', payload: 2 })
})

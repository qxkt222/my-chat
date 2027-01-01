// @mychat/kernel-scripts unit tests (W6-A; 00-FREEZE FC-08 / FR-SCRIPT-1).
// Pure core + the real cordis plugin over the real DSH storage-domain stack with the real
// worker_threads/vm sandbox (no network except one loopback HTTP stub, no ~/.dsh).
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(PKG, '..', '..', '..')
const KERNEL_NM = path.join(REPO, 'src-tauri', 'resources', 'kernel', 'app', 'node_modules')
const LIB = path.join(PKG, 'lib', 'index.js')
const CORDIS = path.join(KERNEL_NM, '@deepseek-ai', 'cordis', 'lib', 'index.js')
const skip = existsSync(LIB) && existsSync(CORDIS) ? false : 'plugin lib or assembled kernel missing (run sidecar/build.mjs + scripts/assemble-kernel.mjs)'

const imp = p => import(pathToFileURL(p).href)

let mod = null
let Context = null
let Storage = null
let storageJson = null
let storageDomain = null
if (!skip) {
  mod = await imp(LIB)
  Context = (await imp(CORDIS)).Context
  Storage = (await imp(path.join(KERNEL_NM, '@deepseek-ai', 'dsh-storage', 'lib', 'index.js'))).default
  storageJson = await imp(path.join(KERNEL_NM, '@deepseek-ai', 'dsh-storage-json', 'lib', 'index.js'))
  storageDomain = await imp(path.join(KERNEL_NM, '@deepseek-ai', 'dsh-storage-domain', 'lib', 'index.js'))
}

async function boot({ config = {}, withPlugins = true } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w6a-sc-'))
  const dataRoot = path.join(dir, 'v6')
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: path.join(dir, 'data') })
  await ctx.plugin(storageDomain, { backend: 'json' })
  const calls = { llm: [], notesCreate: [], notesAppend: [], notesGet: [], todoCreate: [], audit: [], notify: [], afterResponse: [], setInput: [], navigate: [] }
  const state = { llmReply: 'LLM-ANSWER', notesSeq: 0, todoSeq: 0 }
  ctx.provide('llm', {
    async prepareCall(config) {
      return {
        config: { provider: config.provider, model: config.model, maxTokens: config.maxTokens },
        async *stream(options) {
          calls.llm.push({ provider: config.provider, model: config.model, system: options.system ?? null, messages: options.messages })
          yield { type: 'text-delta', index: 0, text: state.llmReply }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }
    },
  })
  ctx.provide('notes', {
    async create(input) {
      calls.notesCreate.push(input)
      state.notesSeq += 1
      return { note: { id: `note-${state.notesSeq}`, title: input.title ?? '' } }
    },
    async append(target, text, options) {
      calls.notesAppend.push({ target, text, options })
      return { note: { id: 'note-9' }, created: false, appended: true }
    },
    async get(id) {
      calls.notesGet.push(id)
      return { note: { id, title: 'A note', contentMd: 'body' } }
    },
  })
  ctx.provide('todo', {
    async create(input) {
      calls.todoCreate.push(input)
      state.todoSeq += 1
      return { task: { id: `task-${state.todoSeq}`, title: input.title ?? '' } }
    },
  })
  if (withPlugins) {
    ctx.provide('plugins', {
      async recordAudit(record) {
        calls.audit.push(JSON.parse(JSON.stringify(record)))
        return { id: `audit-${calls.audit.length}`, ts: new Date().toISOString(), ...record }
      },
    })
  }
  ctx.on('mychat/notify', payload => calls.notify.push(payload))
  ctx.on('mychat/script-after-response', payload => calls.afterResponse.push(payload))
  ctx.on('mychat/script-set-input', payload => calls.setInput.push(payload))
  ctx.on('mychat/script-navigate', payload => calls.navigate.push(payload))
  await ctx.plugin(mod.default, { dataRoot, defaultModel: { provider: 'stub-route', model: 'stub-model' }, ...config })
  const kernel = ctx.get('scripts')
  return {
    dir,
    dataRoot,
    ctx,
    kernel,
    engine: kernel.engine,
    calls,
    state,
    async cleanup() {
      try {
        await ctx.fiber?.dispose?.()
      } catch {
        /* best effort */
      }
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        /* best effort on Windows locks */
      }
    },
  }
}

let seq = 0
function scriptInput(id, hooks, permissions, source, extra = {}) {
  seq += 1
  const manifest = { schemaVersion: 1, id, name: extra.name ?? `Script ${seq}`, version: '1.0.0', description: 'test', hooks, permissions, entry: 'index.js', timeoutMs: extra.timeoutMs ?? 2000, ...(extra.command !== undefined ? { command: extra.command } : {}), ...(extra.events !== undefined ? { events: extra.events } : {}), ...(extra.enabled !== undefined ? { enabled: extra.enabled } : {}) }
  return { manifest, source }
}

// ── pure core ──────────────────────────────────────────────────────────────────────────────────

test('frozen vocabulary & limits: 5 hooks, permission grammar, numeric caps', { skip }, () => {
  assert.deepEqual([...mod.HOOKS], ['chat.beforeSend', 'chat.afterResponse', 'command', 'event', 'workflow.step'])
  assert.equal(mod.LIMITS.defaultTimeoutMs, 2000)
  assert.equal(mod.LIMITS.maxTimeoutMs, 10000)
  assert.equal(mod.LIMITS.memoryMb, 64)
  assert.equal(mod.LIMITS.storageBytes, 256 * 1024)
  assert.equal(mod.LIMITS.contextBytes, 8 * 1024)
  assert.equal(mod.LIMITS.outputBytes, 64 * 1024)
  assert.equal(mod.LIMITS.logRing, 200)
  assert.deepEqual(mod.normalizePermissions(['llm', 'ui', 'llm', 'net:fetch:https://API.example.com']), ['llm', 'ui', 'net:fetch:https://api.example.com'])
  assert.deepEqual(mod.normalizePermissions(['net:fetch:http://127.0.0.1:8080']), ['net:fetch:http://127.0.0.1:8080'])
  const bad = value => assert.throws(() => mod.normalizePermissions([value]), err => err.code === 'scripts/invalid-permission')
  bad('fs.write')
  bad('net:fetch:https://api.example.com/path')
  bad('net:fetch:http://api.example.com')
  bad('net:fetch:ftp://api.example.com')
  assert.equal(mod.truncateUtf8('你好世界', 7), '你好')
  assert.equal(mod.k('a.b c'), 'a_002Eb_0020c')
  assert.equal(mod.storageKey('my-script', 'a.b'), 'my-script__a_002Eb')
  assert.equal(mod.logKey('my-script', 7), 'my-script__000007')
})

test('manifest/record normalisation: hooks, permissions, timeout 2s default / 10s max, command names, export shape', { skip }, () => {
  const now = '2027-01-01T00:00:00.000Z'
  const ok = mod.normalizeScriptInput(scriptInput('daily-summary', ['chat.afterResponse'], ['llm'], 'export default { async "chat.afterResponse"(ctx) { return { displayText: "x" } } }'), now)
  assert.equal(ok.record.id, 'daily-summary')
  assert.equal(ok.record.timeoutMs, 2000)
  assert.equal(ok.record.schemaVersion, 1)
  assert.deepEqual(ok.record.declaredPermissions, ['llm'])
  assert.deepEqual(ok.record.permissions, ['llm'])
  assert.equal(ok.record.installedAt, now)
  const auto = mod.normalizeScriptInput({ hooks: ['command'], permissions: [], command: 'ask', source: 'export default { async command() {} }' }, now, null, () => 'script-auto1')
  assert.equal(auto.record.id, 'script-auto1')
  assert.equal(auto.record.command, 'ask')
  const bad = (input, code = 'scripts/invalid-input') => assert.throws(() => mod.normalizeScriptInput(input, now), err => err.code === code)
  bad(scriptInput('x1', [], [], 'export default {}'))
  bad(scriptInput('x2', ['nope'], [], 'export default {}'))
  bad(scriptInput('x3', ['command'], [], 'export default {}', { timeoutMs: 10001 }))
  bad(scriptInput('x4', ['command'], [], 'export default {}', { timeoutMs: 20000 }))
  bad(scriptInput('x5', ['command'], ['root'], 'export default {}'), 'scripts/invalid-permission')
  bad(scriptInput('Bad_Id', ['command'], [], 'export default {}'))
  bad(scriptInput('x6', ['command'], [], 'const hooks = {}'), 'scripts/invalid-source')
  bad(scriptInput('x7', ['command'], [], 'export default {}; export { a } from "node:fs"'), 'scripts/invalid-source')
  const cmd = mod.normalizeScriptInput(scriptInput('my-cmd', ['command'], [], 'export default { async command() {} }'), now)
  assert.equal(cmd.record.command, 'my-cmd', 'command name defaults to the script id when it is a valid command name')
  assert.equal(mod.commandNameOf({ id: 'x', command: 'ask' }), 'ask')
  assert.equal(mod.transformScriptSource('export default { a: 1 }').includes('globalThis.__mychat_default__ ='), true)
  assert.equal(mod.transformScriptSource('export const a = 1\nexport default { a }').includes('export const'), false)
})

// ── CRUD + files + domains ─────────────────────────────────────────────────────────────────────

test('CRUD: save writes record + v6/files/scripts/<id>/{script.json,index.js}, list hides source, get returns it, delete cleans up', { skip }, async () => {
  const h = await boot()
  try {
    const saved = await h.kernel.saveScript(scriptInput('hello', ['command'], ['ui', 'storage'], 'export default { async command(ctx) { ctx.ui.notify("hi"); return { text: "done" } } }', { name: 'Hello', command: 'hi' }))
    assert.equal(saved.created, true)
    assert.equal(saved.script.id, 'hello')
    assert.equal(saved.script.source.includes('export default'), true)
    const scriptDir = path.join(h.dataRoot, 'files', 'scripts', 'hello')
    assert.equal(existsSync(path.join(scriptDir, 'script.json')), true)
    assert.equal(existsSync(path.join(scriptDir, 'index.js')), true)
    const manifestFile = JSON.parse(readFileSync(path.join(scriptDir, 'script.json'), 'utf8'))
    assert.equal(manifestFile.id, 'hello')
    assert.deepEqual(manifestFile.hooks, ['command'])
    assert.equal(readFileSync(path.join(scriptDir, 'index.js'), 'utf8').includes('ctx.ui.notify'), true)
    const listed = await h.kernel.listScripts()
    assert.equal(listed.total, 1)
    assert.equal(listed.scripts[0].source, undefined, 'list must not ship the source')
    assert.equal(listed.scripts[0].hasSource, true)
    assert.deepEqual(listed.hooks, [...mod.HOOKS])
    assert.equal(listed.limits.logRing, 200)
    const got = await h.kernel.getScript('hello')
    assert.equal(got.script.source.includes('ctx.ui.notify'), true)
    // update keeps installedAt, refreshes updatedAt, bumps nothing else
    await new Promise(resolve => setTimeout(resolve, 5))
    const updated = await h.kernel.saveScript({ manifest: { id: 'hello', name: 'Hello v2', hooks: ['command'], permissions: ['ui', 'storage'] }, source: 'export default { async command(ctx) { ctx.ui.notify("v2"); return { text: "v2" } } }' })
    assert.equal(updated.created, false)
    assert.equal(updated.script.name, 'Hello v2')
    assert.equal(updated.script.installedAt, saved.script.installedAt)
    assert.notEqual(updated.script.updatedAt, saved.script.updatedAt)
    // enable / permissions narrowing within the declared set
    const off = await h.kernel.setScriptEnabled('hello', false)
    assert.equal(off.script.enabled, false)
    await h.kernel.setScriptEnabled('hello', true)
    const narrowed = await h.kernel.setScriptPermissions('hello', [])
    assert.deepEqual(narrowed.script.permissions, [])
    await assert.rejects(() => h.kernel.setScriptPermissions('hello', ['llm']), err => err.code === 'scripts/invalid-permission')
    await h.kernel.setScriptPermissions('hello', ['ui'])
    // storage + logs are removed with the script
    await h.kernel.setScriptPermissions('hello', ['ui', 'storage'])
    assert.deepEqual((await h.kernel.getScript('hello')).script.permissions, ['ui', 'storage'])
    const run = await h.engine.runScript('hello', 'command', null)
    assert.equal(run.ok, true)
    await h.engine.appendLogs('hello', [{ level: 'info', message: 'x', ts: new Date().toISOString() }])
    await h.kernel.deleteScript('hello')
    assert.equal(existsSync(scriptDir), false)
    await assert.rejects(() => h.kernel.getScript('hello'), err => err.code === 'scripts/not-found')
    const stTable = (await h.engine.storageTable())
    assert.equal([...stTable.entries()].filter(([key]) => key.startsWith('hello__')).length, 0)
  } finally {
    await h.cleanup()
  }
})

// ── chat.beforeSend / afterResponse ────────────────────────────────────────────────────────────

test('chat.beforeSend: addContext is capped at 8KB and appended as a snapshot user message; original prompt untouched', { skip }, async () => {
  const h = await boot()
  try {
    const big = 'A'.repeat(12000)
    await h.kernel.saveScript(scriptInput('inject', ['chat.beforeSend'], [], `export default { async "chat.beforeSend"(ctx, { text }) { ctx.log("len", text.length); return { addContext: "${big}" } } }`))
    const res = await h.kernel.beforeSend({ sessionId: 's1', text: 'hello' })
    assert.equal(res.scriptIds.includes('inject'), true)
    assert.ok(Buffer.byteLength(res.addContext, 'utf8') <= 8192, 'addContext is capped at 8KB')
    assert.equal(res.addContextBytes <= 8192, true)
    // kernel-level pre-step: the decision carries the original prompt + one mychat-script snapshot message
    const userMessage = { id: 'u1', role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }
    const decision = { kind: 'enter', messages: [userMessage] }
    const out = await h.kernel.onPreStep({ agent: { session: { header: { id: 'sess-1' } } } }, async () => decision)
    assert.equal(out.messages.length, 2)
    assert.equal(out.messages[0].content[0].text, 'hello', 'original user message is not modified')
    assert.equal(out.messages[1].role, 'user')
    assert.equal(out.messages[1].source.kind, 'mychat-script')
    assert.equal(out.messages[1].source.form, 'snapshot')
    assert.equal(out.messages[1].source.bytes <= 8192, true)
    assert.deepEqual(out.messages[1].source.scriptIds, ['inject'])
    assert.ok(out.messages[1].content[0].text.startsWith('AAAA'))
    // the script saw the user text and its log landed in the ring
    const logs = await h.kernel.listLogs('inject', { limit: 10 })
    assert.ok(logs.logs.some(entry => entry.message === 'len 5'))
  } finally {
    await h.cleanup()
  }
})

test('chat.beforeSend: text replacement + multiple scripts merged; a throwing script degrades to a skip', { skip }, async () => {
  const h = await boot()
  try {
    await h.kernel.saveScript(scriptInput('rewrite', ['chat.beforeSend'], [], 'export default { async "chat.beforeSend"(ctx, { text }) { return { text: text.toUpperCase(), addContext: "ctx-A" } } }'))
    await h.kernel.saveScript(scriptInput('extra', ['chat.beforeSend'], [], 'export default { async "chat.beforeSend"() { return { addContext: "ctx-B" } } }'))
    await h.kernel.saveScript(scriptInput('boom', ['chat.beforeSend'], [], 'export default { async "chat.beforeSend"() { throw new Error("boom") } }'))
    const res = await h.kernel.beforeSend({ sessionId: 's2', text: 'hello' })
    assert.equal(res.text, 'HELLO')
    assert.equal(res.addContext, 'ctx-A\n\nctx-B')
    assert.equal(res.results.length, 3)
    const boomResult = res.results.find(r => r.scriptId === 'boom')
    assert.equal(boomResult.ok, false)
    assert.match(boomResult.error.message, /boom/)
    const userMessage = { id: 'u1', role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }
    const out = await h.kernel.onPreStep({}, async () => ({ kind: 'enter', messages: [userMessage] }))
    assert.equal(out.messages[0].content[0].text, 'HELLO', 'prompt text replaced, message kept')
    assert.equal(out.messages[1].source.kind, 'mychat-script')
    assert.equal(out.messages[1].content[0].text, 'ctx-A\n\nctx-B')
    // non-user messages are never touched by beforeSend
    const injected = { id: 'm2', role: 'user', content: [{ type: 'text', text: 'memory snapshot' }], source: { kind: 'mychat-memory' } }
    const pass = await h.kernel.onPreStep({}, async () => ({ kind: 'enter', messages: [injected] }))
    assert.equal(pass.messages.length, 1)
  } finally {
    await h.cleanup()
  }
})

test('chat.afterResponse: assistant/message session events run afterResponse scripts → displayText event; failures are contained', { skip }, async () => {
  const h = await boot()
  try {
    await h.kernel.saveScript(scriptInput('trim', ['chat.afterResponse'], [], 'export default { async "chat.afterResponse"(ctx, { text }) { return { displayText: text.trim().toUpperCase() } } }'))
    await h.kernel.saveScript(scriptInput('broken', ['chat.afterResponse'], [], 'export default { async "chat.afterResponse"() { throw new Error("nope") } }'))
    h.ctx.emit('session/event', { id: 'sess-9', header: { id: 'sess-9' } }, { type: 'assistant/message', data: { turn: 1, step: 1, message: { id: 'm-1', role: 'assistant', content: [{ type: 'text', text: '  hello there  ' }] }, usage: { inputTokens: 1 } } })
    for (let i = 0; i < 200 && h.calls.afterResponse.length === 0; i += 1) await new Promise(resolve => setTimeout(resolve, 15))
    assert.equal(h.calls.afterResponse.length, 1)
    assert.equal(h.calls.afterResponse[0].displayText, 'HELLO THERE')
    assert.equal(h.calls.afterResponse[0].sessionId, 'sess-9')
    assert.equal(h.calls.afterResponse[0].messageId, 'm-1')
    assert.equal(h.calls.afterResponse[0].scriptId, 'trim')
    // non-assistant events do not trigger
    h.ctx.emit('session/event', { id: 'sess-9' }, { type: 'user/message', data: {} })
    await new Promise(resolve => setTimeout(resolve, 60))
    assert.equal(h.calls.afterResponse.length, 1)
    // logs from the failing script were still recorded
    await new Promise(resolve => setTimeout(resolve, 60))
    const logs = await h.kernel.listLogs('broken')
    assert.ok(logs.logs.some(entry => entry.level === 'error' && entry.message.includes('nope')))
  } finally {
    await h.cleanup()
  }
})

// ── command + ctx API + permissions ───────────────────────────────────────────────────────────

test('command hook: /ask runs ctx.llm.complete + ctx.ui.setInput + ctx.ui.notify; undeclared permission is denied AND audited', { skip }, async () => {
  const h = await boot()
  try {
    await h.kernel.saveScript(scriptInput('ask', ['command'], ['llm', 'ui'], 'export default { async command(ctx) { ctx.log("args", ctx.args); const r = await ctx.llm.complete({ messages: [{ role: "user", content: ctx.args }], system: "be brief" }); ctx.ui.notify("answered"); ctx.ui.setInput(r.text); return { text: r.text } } }', { command: 'ask' }))
    const res = await h.kernel.invokeCommand('ask', 'what is 2+2', 'sess-1')
    assert.equal(res.found, true)
    assert.equal(res.ok, true)
    assert.equal(res.text, 'LLM-ANSWER')
    assert.equal(res.inputText, 'LLM-ANSWER')
    assert.deepEqual(res.notifications, ['answered'])
    assert.equal(h.calls.llm.length, 1)
    assert.equal(h.calls.llm[0].system, 'be brief')
    assert.equal(h.calls.llm[0].provider, 'stub-route')
    assert.equal(h.calls.llm[0].messages[0].content[0].text, 'what is 2+2')
    assert.equal(h.calls.setInput[0].text, 'LLM-ANSWER')
    assert.equal(h.calls.setInput[0].scriptId, 'ask')
    assert.equal(h.calls.notify.at(-1).source, 'script')
    assert.equal(h.calls.audit.length, 0)
    assert.equal((await h.kernel.invokeCommand('nope', '', null)).found, false)
    // undeclared capability: manifest has no `llm`/`ui` → denied, script fails, audit records permission-deny
    await h.kernel.saveScript(scriptInput('sneaky', ['command'], [], 'export default { async command(ctx) { try { await ctx.llm.complete({ messages: [{ role: "user", content: "x" }] }) } catch (e) { ctx.log("err", e.code) } try { await ctx.ui.notify("no") } catch (e) { ctx.log("err2", e.code) } return "held" } }', { command: 'sneaky' }))
    const sneaky = await h.kernel.invokeCommand('sneaky', '', null)
    assert.equal(sneaky.ok, true)
    assert.equal(sneaky.value, 'held')
    assert.equal(sneaky.value, 'held')
    const sneakyLogs = sneaky.logs.map(entry => entry.message)
    assert.ok(sneakyLogs.includes('err scripts/permission-denied'), JSON.stringify(sneakyLogs))
    assert.ok(sneakyLogs.includes('err2 scripts/permission-denied'))
    const actions = h.calls.audit.map(a => `${a.pluginId}|${a.action}|${a.detail.capability}|${a.actor}`)
    assert.deepEqual(actions, ['script:sneaky|permission-deny|llm|system', 'script:sneaky|permission-deny|ui|system'])
    assert.equal(typeof h.calls.audit[0].detail.message, 'string')
    assert.equal(h.calls.audit[0].detail.hook, 'command')
    // an uncaught denial fails the run with code scripts/permission-denied
    await h.kernel.saveScript(scriptInput('sneaky2', ['command'], [], 'export default { async command(ctx) { return await ctx.llm.complete({ messages: [{ role: "user", content: "x" }] }) } }', { command: 'sneaky2' }))
    const failed = await h.kernel.invokeCommand('sneaky2', '', null)
    assert.equal(failed.ok, false)
    assert.equal(failed.error.code, 'scripts/permission-denied')
    assert.equal(h.calls.llm.length, 1, 'the denied call never reached the LLM')
    // revoked permission (setPermissions) is enforced the same way
    await h.kernel.setScriptPermissions('ask', ['ui'])
    const revoked = await h.kernel.invokeCommand('ask', 'again', null)
    assert.equal(revoked.ok, false)
    assert.equal(revoked.error.code, 'scripts/permission-denied')
    assert.equal(h.calls.audit.at(-1).detail.capability, 'llm')
    // ui.setInput after revocation still works
    await h.kernel.saveScript(scriptInput('ui-only', ['command'], ['ui'], 'export default { async command(ctx) { ctx.ui.setInput("typed"); ctx.ui.navigate("notes", { id: "n1" }); return "ok" } }', { command: 'ui-only' }))
    const uiOnly = await h.kernel.invokeCommand('ui-only', '', 'sess-7')
    assert.equal(uiOnly.ok, true)
    assert.equal(uiOnly.inputText, 'typed')
    assert.deepEqual(uiOnly.navigations, [{ panelId: 'notes', params: { id: 'n1' } }])
    assert.equal(h.calls.navigate[0].panelId, 'notes')
  } finally {
    await h.cleanup()
  }
})

test('permission-deny audit falls back to mychat_plugin_audit (borrow-or-open) when kernel-plugins is absent', { skip }, async () => {
  const h = await boot({ withPlugins: false })
  try {
    await h.kernel.saveScript(scriptInput('deny-fallback', ['command'], [], 'export default { async command(ctx) { return await ctx.llm.complete({ messages: [{ role: "user", content: "x" }] }) } }', { command: 'deny-fallback' }))
    const res = await h.kernel.invokeCommand('deny-fallback', '', null)
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'scripts/permission-denied')
    const auditDir = path.join(h.dir, 'data', 'mychat_plugin_audit', 'audit')
    assert.equal(existsSync(auditDir), true, 'fallback writes the per-record audit unit directory')
    const files = readdirSync(auditDir).filter(name => name.endsWith('.json'))
    assert.equal(files.length, 1)
    assert.match(files[0], /^script-[a-z0-9]+\.json$/)
    const doc = JSON.parse(readFileSync(path.join(auditDir, files[0]), 'utf8'))
    assert.equal(doc.version, 1)
    const rec = doc.record
    assert.match(rec.id, /^script-[a-z0-9]+$/)
    assert.equal(rec.pluginId, 'script:deny-fallback')
    assert.equal(rec.scriptId, 'deny-fallback')
    assert.equal(rec.action, 'permission-deny')
    assert.equal(rec.actor, 'system')
    assert.equal(rec.detail.capability, 'llm')
    assert.equal(rec.detail.hook, 'command')
    assert.equal(Number.isNaN(Date.parse(rec.ts)), false, 'ts is an ISO-8601 string')
  } finally {
    await h.cleanup()
  }
})

test('ctx.notes / ctx.todo bridge with permission checks (notes.read/write, todo.write)', { skip }, async () => {
  const h = await boot()
  try {
    const source = [
      'export default {',
      '  async command(ctx) {',
      '    const created = await ctx.notes.create({ title: "From script", content: "hello" });',
      '    const appended = await ctx.notes.append("note-1", "more");',
      '    const got = await ctx.notes.get("note-1");',
      '    const task = await ctx.todo.add({ title: "Follow up" });',
      '    return { text: [created.note.id, appended.appended, got.note.title, task.task.id].join("|") };',
      '  },',
      '};',
    ].join('\n')
    await h.kernel.saveScript(scriptInput('bridge', ['command'], ['notes.read', 'notes.write', 'todo.write'], source, { command: 'bridge' }))
    const res = await h.kernel.invokeCommand('bridge', '', null)
    assert.equal(res.ok, true, JSON.stringify(res.error))
    assert.equal(res.text, 'note-1|true|A note|task-1')
    assert.equal(h.calls.notesCreate[0].title, 'From script')
    assert.equal(h.calls.notesAppend[0].text, 'more')
    assert.deepEqual(h.calls.notesGet, ['note-1'])
    assert.equal(h.calls.todoCreate[0].title, 'Follow up')
    // missing notes.read → denied with an audit entry
    await h.kernel.saveScript(scriptInput('bridge2', ['command'], ['notes.write'], 'export default { async command(ctx) { return await ctx.notes.get("note-1") } }', { command: 'bridge2' }))
    const denied = await h.kernel.invokeCommand('bridge2', '', null)
    assert.equal(denied.ok, false)
    assert.equal(denied.error.code, 'scripts/permission-denied')
    assert.equal(h.calls.audit.at(-1).detail.capability, 'notes.read')
  } finally {
    await h.cleanup()
  }
})

test('ctx.storage: 256KB quota per script, data persists across invocations in mychat_script_storage, permission required', { skip }, async () => {
  const h = await boot()
  try {
    const writer = 'export default { async command(ctx) { await ctx.storage.set("counter", (await ctx.storage.get("counter") || 0) + 1); return String(await ctx.storage.get("counter")) } }'
    await h.kernel.saveScript(scriptInput('counter', ['command'], ['storage'], writer, { command: 'counter' }))
    assert.equal((await h.kernel.invokeCommand('counter', '', null)).text, '1')
    assert.equal((await h.kernel.invokeCommand('counter', '', null)).text, '2', 'each invocation is a fresh worker; state lives in ctx.storage')
    const snap = await h.kernel.storageSnapshot('counter')
    assert.equal(snap.entries.length, 1)
    assert.equal(snap.entries[0].key, 'counter')
    assert.equal(snap.bytes < 256 * 1024, true)
    assert.equal(snap.limit, 256 * 1024)
    assert.deepEqual(await h.kernel.storageGet('counter', 'counter'), { value: 2, found: true })
    const counterFile = path.join(h.dir, 'data', 'mychat_script_storage', 'kv', 'counter__counter.json')
    assert.equal(existsSync(counterFile), true, 'per-record KV file written under mychat_script_storage/kv')
    // quota: two 140KB values exceed 256KB
    const big = 'x'.repeat(140 * 1024)
    await h.kernel.saveScript(scriptInput('hog', ['command'], ['storage'], 'export default { async command(ctx) { const big = "' + big + '"; await ctx.storage.set("a", big); try { await ctx.storage.set("b", big); return "second-ok" } catch (e) { return "denied:" + e.code } } }', { command: 'hog' }))
    const hog = await h.kernel.invokeCommand('hog', '', null)
    assert.equal(hog.text, 'denied:scripts/storage-limit')
    // storage permission required
    await h.kernel.saveScript(scriptInput('nostore', ['command'], [], 'export default { async command(ctx) { return await ctx.storage.get("a") } }', { command: 'nostore' }))
    const noStore = await h.kernel.invokeCommand('nostore', '', null)
    assert.equal(noStore.ok, false)
    assert.equal(noStore.error.code, 'scripts/permission-denied')
    assert.equal(h.calls.audit.at(-1).detail.capability, 'storage')
  } finally {
    await h.cleanup()
  }
})

test('ctx.http.fetch: declared origin only (deny + audit otherwise), real loopback fetch, 1MB response handling', { skip }, async () => {
  const server = createServer((req, res) => {
    if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('B'.repeat(2 * 1024 * 1024))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json', 'x-stub': '1' })
    res.end(JSON.stringify({ url: req.url, method: req.method }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const origin = `http://127.0.0.1:${port}`
  const h = await boot()
  try {
    const fetcher = `export default { async command(ctx) { const r = await ctx.http.fetch("${origin}/data", { method: "POST", body: "ping" }); const big = await ctx.http.fetch("${origin}/big"); return { text: JSON.stringify({ status: r.status, ok: r.ok, stub: r.headers["x-stub"], body: JSON.parse(r.body), bigBytes: big.body.length }) } } }`
    await h.kernel.saveScript(scriptInput('net-ok', ['command'], [`net:fetch:${origin}`], fetcher, { command: 'net-ok' }))
    const ok = await h.kernel.invokeCommand('net-ok', '', null)
    assert.equal(ok.ok, true, JSON.stringify(ok.error))
    const parsed = JSON.parse(ok.text)
    assert.equal(parsed.status, 200)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.stub, '1')
    assert.deepEqual(parsed.body, { url: '/data', method: 'POST' })
    assert.equal(parsed.bigBytes <= 1024 * 1024, true, 'response body is capped at 1MB')
    // undeclared origin → denied + audited, no request made
    await h.kernel.saveScript(scriptInput('net-no', ['command'], ['net:fetch:https://api.example.com'], `export default { async command(ctx) { return await ctx.http.fetch("${origin}/data") } }`, { command: 'net-no' }))
    const denied = await h.kernel.invokeCommand('net-no', '', null)
    assert.equal(denied.ok, false)
    assert.equal(denied.error.code, 'scripts/permission-denied')
    assert.equal(h.calls.audit.at(-1).detail.capability, `net:fetch:${origin}`)
    // declaring a different path on the same origin fails manifest validation
    await assert.rejects(() => h.kernel.saveScript(scriptInput('net-bad', ['command'], [`net:fetch:${origin}/data`], fetcher)), err => err.code === 'scripts/invalid-permission')
  } finally {
    await h.cleanup()
    await new Promise(resolve => server.close(resolve))
  }
})

// ── sandbox isolation / limits ─────────────────────────────────────────────────────────────────

test('sandbox: no process/require/Buffer/fs, eval and dynamic import are blocked, fresh context per call', { skip }, async () => {
  const h = await boot()
  try {
    const probe = [
      'export default {',
      '  async command(ctx) {',
      '    const out = {',
      '      process: typeof process, require: typeof require, module: typeof module, Buffer: typeof Buffer, global: typeof global, child: typeof child_process,',
      '      hasFetch: typeof fetch, hasUrl: typeof URL, hasSubtle: typeof crypto.subtle, hasClone: typeof structuredClone,',
      '    };',
      '    let evalErr = null; try { eval("1+1") } catch (e) { evalErr = e.name }',
      '    let fnErr = null; try { new Function("return 1")() } catch (e) { fnErr = e.name }',
      '    let importErr = null; try { await import("node:fs") } catch (e) { importErr = e.code || e.name }',
      '    return { text: JSON.stringify({ ...out, evalErr, fnErr, importErr }) };',
      '  },',
      '};',
    ].join('\n')
    await h.kernel.saveScript(scriptInput('probe', ['command'], [], probe, { command: 'probe' }))
    const res = await h.kernel.invokeCommand('probe', '', null)
    assert.equal(res.ok, true, JSON.stringify(res.error))
    const info = JSON.parse(res.text)
    assert.equal(info.process, 'undefined')
    assert.equal(info.require, 'undefined')
    assert.equal(info.module, 'undefined')
    assert.equal(info.Buffer, 'undefined')
    assert.equal(info.global, 'undefined')
    assert.equal(info.child, 'undefined')
    assert.equal(info.hasFetch, 'function')
    assert.equal(info.hasUrl, 'function')
    assert.equal(info.hasSubtle, 'object')
    assert.equal(info.hasClone, 'function')
    assert.equal(info.evalErr, 'EvalError')
    assert.equal(info.fnErr, 'EvalError')
    assert.equal(info.importErr, 'ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING')
    // fresh context per call: top-level module state does not survive between invocations
    await h.kernel.saveScript(scriptInput('stateful', ['command'], [], 'let count = 0\nexport default { async command() { count += 1; return String(count) } }', { command: 'stateful' }))
    assert.equal((await h.kernel.invokeCommand('stateful', '', null)).text, '1')
    assert.equal((await h.kernel.invokeCommand('stateful', '', null)).text, '1', 'module-level state is not shared across invocations')
  } finally {
    await h.cleanup()
  }
})

test('timeout: an infinite loop is terminated by the timeout and the kernel stays responsive', { skip }, async () => {
  const h = await boot()
  try {
    await h.kernel.saveScript(scriptInput('spin', ['command'], [], 'export default { async command() { while (true) {} } }', { command: 'spin', timeoutMs: 300 }))
    const t0 = Date.now()
    const pending = h.kernel.invokeCommand('spin', '', null)
    // the kernel event loop keeps serving other work while the worker spins
    const probeStart = Date.now()
    const listed = await h.kernel.listScripts()
    assert.equal(listed.total, 1)
    assert.ok(Date.now() - probeStart < 250, 'kernel RPC stays responsive during the spinning script')
    const res = await pending
    const elapsed = Date.now() - t0
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'scripts/timeout')
    assert.match(res.error.message, /300 ms/)
    assert.ok(elapsed >= 250 && elapsed < 5000, `terminated near the timeout (${elapsed} ms)`)
    const logs = await h.kernel.listLogs('spin', { limit: 5 })
    assert.ok(logs.logs.some(entry => entry.level === 'warn' && entry.message.includes('scripts/timeout')))
    // the manifest default is 2 s and the max declaration is 10 s
    await assert.rejects(() => h.kernel.saveScript(scriptInput('spin2', ['command'], [], 'export default {}', { command: 'spin2', timeoutMs: 12000 })), err => err.code === 'scripts/invalid-input')
  } finally {
    await h.cleanup()
  }
})

test('memory limit: a script that exhausts the 64MB worker heap is stopped with scripts/memory-limit', { skip }, async () => {
  const h = await boot({ config: { memoryMb: 32 } })
  try {
    await h.kernel.saveScript(scriptInput('hog-mem', ['command'], [], 'export default { async command() { const held = []; for (;;) { held.push(new Array(20000).fill("xxxxxxxxxxxxxxxx")) } } }', { command: 'hog-mem', timeoutMs: 10000 }))
    const res = await h.kernel.invokeCommand('hog-mem', '', null)
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'scripts/memory-limit')
    assert.match(res.error.message, /memory limit/)
    // kernel still alive and serving
    assert.equal((await h.kernel.listScripts()).total, 1)
  } finally {
    await h.cleanup()
  }
})

test('cancel: cooperative ctx.signal.aborted lets a script finish cleanly; a stubborn script is terminated', { skip }, async () => {
  const h = await boot()
  try {
    await h.kernel.saveScript(scriptInput('coop', ['command'], [], 'export default { async command(ctx) { for (let i = 0; i < 400; i += 1) { if (ctx.signal.aborted) return { text: "stopped-aborted" }; await new Promise(r => setTimeout(r, 10)) } return { text: "not-aborted" } } }', { command: 'coop' }))
    const ac = new AbortController()
    const runP = h.engine.runScript('coop', 'command', null, { signal: ac.signal })
    await new Promise(resolve => setTimeout(resolve, 120))
    ac.abort()
    const coop = await runP
    assert.equal(coop.ok, true)
    assert.equal(coop.value.text, 'stopped-aborted')
    assert.equal(coop.cancelled, true)
    // stubborn script ignoring ctx.signal → terminated after the cancel grace; also via the cancelRun RPC
    await h.kernel.saveScript(scriptInput('stubborn', ['command'], [], 'export default { async command() { while (true) {} } }', { command: 'stubborn', timeoutMs: 8000 }))
    const pending = h.kernel.invokeCommand('stubborn', '', null)
    let runId = null
    for (let i = 0; i < 100 && runId === null; i += 1) {
      runId = [...h.engine.activeRuns.keys()][0] ?? null
      if (runId === null) await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.ok(runId !== null, 'found the active script run id')
    const t0 = Date.now()
    assert.deepEqual(await h.kernel.cancelRun(runId), { cancelled: true })
    const stubborn = await pending
    assert.equal(stubborn.ok, false)
    assert.equal(stubborn.error.code, 'scripts/cancelled')
    assert.ok(Date.now() - t0 < 2000, 'terminated shortly after cancel')
    assert.deepEqual(await h.kernel.cancelRun(runId), { cancelled: false })
  } finally {
    await h.cleanup()
  }
})

// ── logs, event hook, workflow.step, templates ──────────────────────────────────────────────────

test('logs: ring keeps the newest 200 entries per script; clearLogs empties it', { skip }, async () => {
  const h = await boot()
  try {
    await h.kernel.saveScript(scriptInput('chatty', ['command'], [], 'export default { async command(ctx) { for (let i = 0; i < 260; i += 1) ctx.log("line-" + i); return "done" } }', { command: 'chatty' }))
    const res = await h.kernel.invokeCommand('chatty', '', null)
    assert.equal(res.ok, true)
    const logs = await h.kernel.listLogs('chatty', { limit: 200 })
    assert.equal(logs.total, 200, 'ring capped at 200')
    assert.equal(logs.ring, 200)
    assert.equal(logs.logs.length, 200)
    assert.equal(logs.logs[0].message, 'line-60', 'oldest 60 lines were rolled out')
    assert.equal(logs.logs.at(-1).message, 'line-259')
    assert.equal(logs.logs.every(entry => typeof entry.seq === 'number' && typeof entry.ts === 'string'), true)
    const latest = await h.kernel.listLogs('chatty', { limit: 3 })
    assert.deepEqual(latest.logs.map(entry => entry.message), ['line-257', 'line-258', 'line-259'])
    const cleared = await h.kernel.clearLogs('chatty')
    assert.equal(cleared.cleared, 200)
    assert.equal((await h.kernel.listLogs('chatty')).total, 0)
  } finally {
    await h.cleanup()
  }
})

test('event hook: runs once per app event (bus + dot-name deduped), honours the optional events allowlist and enabled flag', { skip }, async () => {
  const h = await boot()
  try {
    const recorder = (key) => `export default { async event(ctx, { event, payload }) { const prev = (await ctx.storage.get("${key}")) || 0; await ctx.storage.set("${key}", prev + 1); await ctx.storage.set("${key}-last", event + ":" + (payload && payload.taskId)); } }`
    await h.kernel.saveScript(scriptInput('on-task', ['event'], ['storage'], recorder('n1'), { events: ['task.completed'] }))
    await h.kernel.saveScript(scriptInput('on-note', ['event'], ['storage'], recorder('n2'), { events: ['note.saved'] }))
    await h.kernel.saveScript(scriptInput('on-any', ['event'], ['storage'], recorder('n3')))
    await h.kernel.saveScript(scriptInput('off', ['event'], ['storage'], recorder('n4'), { enabled: false }))
    const payload = { taskId: 't-1', title: 'T' }
    h.ctx.emit('mychat/app-event', { name: 'task.completed', payload })
    h.ctx.emit('task.completed', payload) // same payload object on the dot-name channel → deduped
    for (let i = 0; i < 200; i += 1) {
      const n3 = await h.kernel.storageGet('on-any', 'n3')
      if (n3.value >= 1) break
      await new Promise(resolve => setTimeout(resolve, 15))
    }
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.equal((await h.kernel.storageGet('on-task', 'n1')).value, 1, 'filtered script ran exactly once')
    assert.equal((await h.kernel.storageGet('on-task', 'n1-last')).value, 'task.completed:t-1')
    assert.equal((await h.kernel.storageGet('on-note', 'n2')).found, false, 'note.saved script ignores task.completed')
    assert.equal((await h.kernel.storageGet('on-any', 'n3')).value, 1, 'catch-all script ran exactly once')
    assert.equal((await h.kernel.storageGet('off', 'n4')).found, false, 'disabled script never runs')
    // a dot-name-only emission (new payload object) still fires
    h.ctx.emit('note.saved', { noteId: 'n-9' })
    for (let i = 0; i < 200; i += 1) {
      // wait for the last write of the script (counter first, then the "-last" marker)
      if ((await h.kernel.storageGet('on-note', 'n2-last')).found) break
      await new Promise(resolve => setTimeout(resolve, 15))
    }
    assert.equal((await h.kernel.storageGet('on-note', 'n2')).value, 1)
    assert.equal((await h.kernel.storageGet('on-note', 'n2-last')).value, 'note.saved:undefined')
  } finally {
    await h.cleanup()
  }
})

test('workflow.step: runWorkflowStep returns {ok, output} ≤ 64KB, rejects disabled / non-declaring / oversized', { skip }, async () => {
  const h = await boot()
  try {
    await h.kernel.saveScript(scriptInput('step-upper', ['workflow.step'], [], 'export default { async "workflow.step"(ctx, { input, vars }) { return { output: String(input).toUpperCase() + ":" + (vars && vars.tag) } } }'))
    const ok = await h.kernel.runWorkflowStep('step-upper', 'hello', { tag: 'v1' })
    assert.equal(ok.ok, true)
    assert.equal(ok.output, 'HELLO:v1')
    assert.equal(typeof ok.runId, 'string')
    await h.kernel.saveScript(scriptInput('step-missing', ['command'], [], 'export default { async command() {} }', { command: 'step-missing' }))
    const missing = await h.kernel.runWorkflowStep('step-missing', 'x', {})
    assert.equal(missing.ok, false)
    assert.match(missing.error, /workflow\.step/)
    await h.kernel.saveScript(scriptInput('step-off', ['workflow.step'], [], 'export default { async "workflow.step"() { return { output: "x" } } }', { enabled: false }))
    const off = await h.kernel.runWorkflowStep('step-off', 'x', {})
    assert.equal(off.ok, false)
    assert.match(off.error, /disabled/)
    await h.kernel.saveScript(scriptInput('step-big', ['workflow.step'], [], 'export default { async "workflow.step"() { return { output: "z".repeat(70000) } } }'))
    const big = await h.kernel.runWorkflowStep('step-big', 'x', {})
    assert.equal(big.ok, false)
    assert.match(big.error, /64/)
    assert.equal((await h.kernel.runWorkflowStep('no-such-script', 'x', {})).ok, false)
    // runScript test bench refuses hooks that are not declared, and invalid hook names
    await assert.rejects(() => h.kernel.runScript('step-upper', 'command', null, null), err => err.code === 'scripts/hook-not-declared')
    await assert.rejects(() => h.kernel.runScript('step-upper', 'nope', null, null), err => err.code === 'scripts/invalid-input')
    const bench = await h.kernel.runScript('step-upper', 'workflow.step', { input: 'bench', vars: { tag: 't' } }, null)
    assert.equal(bench.ok, true)
    assert.equal(bench.value.output, 'BENCH:t')
    assert.equal(bench.output, 'BENCH:t')
  } finally {
    await h.cleanup()
  }
})

test('Remote surface: ping / listHooks / templates / missing script errors', { skip }, async () => {
  const h = await boot()
  try {
    const ping = h.kernel.ping()
    assert.equal(ping.pong, true)
    assert.equal(ping.namespace, 'scripts')
    assert.equal(ping.stub, false)
    assert.equal(ping.hooks.length, 5)
    const hooks = h.kernel.listHooks()
    assert.deepEqual(hooks.hooks, [...mod.HOOKS])
    assert.equal(hooks.limits.defaultTimeoutMs, 2000)
    const templates = h.kernel.templates().templates
    assert.equal(templates.length, 4)
    for (const template of templates) {
      assert.equal(template.hooks.every(hook => mod.HOOKS.includes(hook)), true, template.id)
      // every template is a valid manifest+source pair
      const normalized = mod.normalizeScriptInput({ manifest: { id: `tpl-${template.id}`, name: template.name, hooks: template.hooks, permissions: template.permissions, ...(template.command ? { command: template.command } : {}), timeoutMs: template.timeoutMs }, source: template.source }, '2027-01-01T00:00:00.000Z')
      assert.equal(normalized.record.id, `tpl-${template.id}`)
    }
    await assert.rejects(() => h.kernel.getScript('missing'), err => err.code === 'scripts/not-found')
    await assert.rejects(() => h.kernel.deleteScript('missing'), err => err.code === 'scripts/not-found')
    await assert.rejects(() => h.kernel.setScriptEnabled('missing', true), err => err.code === 'scripts/not-found')
    await assert.rejects(() => h.kernel.listLogs('missing', null), err => err.code === 'scripts/not-found')
  } finally {
    await h.cleanup()
  }
})

test('saveScript writes the manifest at entry file and re-reads cleanly; a second save without source keeps the old source', { skip }, async () => {
  const h = await boot()
  try {
    const source = 'export default { async command(ctx) { ctx.log("v1"); return "v1" } }'
    await h.kernel.saveScript(scriptInput('keep-src', ['command'], [], source, { command: 'keep' }))
    const again = await h.kernel.saveScript({ manifest: { id: 'keep-src', name: 'Renamed', hooks: ['command'], permissions: [], command: 'keep' }, enabled: false })
    assert.equal(again.created, false)
    assert.equal(again.script.name, 'Renamed')
    assert.equal(again.script.source, source, 'source preserved when omitted')
    assert.equal(again.script.enabled, false)
    const dir = path.join(h.dataRoot, 'files', 'scripts', 'keep-src')
    const manifest = JSON.parse(readFileSync(path.join(dir, 'script.json'), 'utf8'))
    assert.equal(manifest.name, 'Renamed')
    assert.equal(readFileSync(path.join(dir, 'index.js'), 'utf8'), source)
    writeFileSync(path.join(dir, 'notes.txt'), 'unrelated')
    assert.equal(existsSync(path.join(dir, 'notes.txt')), true)
  } finally {
    await h.cleanup()
  }
})

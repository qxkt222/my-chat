/**
 * W3-A kernel smoke (00-FREEZE §10.2 kernel-smoke ①②③④⑥ + W3 bundle assertions):
 *   ① `node.exe bin.js --version` == 0.4.0-rc.2
 *   ② assembled tree starts and prints the F3 `mychat-ready` line within 30 s (S2)
 *   ③ token → cookie (303 + dsh-auth-*; F9) → POST /api/permissionPresets/catalog ok (F7)
 *   ④ WS /api/remote.mux → `$events` ready frame; mux stream endpoint diagnostics/pingStream; invalid frame → close 1008 (F8, S1)
 *   ⑥ graceful stop (stdin end) exits 0 with no residual process
 *   + bundle assertions: 7 agent presets (R6), session/create with mychat-work, 28 my-chat namespaces routed (S1),
 *     host pipe kernel.ping (S4), no `.credentials.yaml` written under DSH_HOME.
 * ⑤ (loopback-only idle network) lives in w3-network.test.mjs so it can observe a quiet kernel.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import os from 'node:os'
import { after, before, describe, test } from 'node:test'
import {
  EXPECTED_KERNEL_VERSION, KernelHarness, isAssembled, kernelVersion, readJsonFile,
} from './lib/kernel.mjs'
import { waitForClose } from './lib/ws.mjs'

/** FREEZE §5.2: the 28 my-chat Remote namespaces provided by the @mychat/kernel-* stubs. */
export const MYCHAT_NAMESPACES = [
  'chat', 'presets', 'skillStore', 'teams', 'games', 'prefs', 'plugins', 'market', 'mcpPolicy', 'characters', 'providers',
  'knowledge', 'memory', 'workflows', 'scripts', 'media', 'runtimes', 'translate', 'searchWeb', 'extTokens', 'diagnostics',
  'notes', 'todo', 'rss', 'music', 'video', 'gallery', 'companion',
]

/** R6: the 7 frozen presets with their order and default. */
export const EXPECTED_PRESETS = [
  { id: 'mychat-work', order: 1, isDefault: true },
  { id: 'chat', order: 2, isDefault: false },
  { id: 'mychat-code', order: 3, isDefault: false },
  { id: 'mychat-tavern', order: 4, isDefault: false },
  { id: 'mychat-sim', order: 5, isDefault: false },
  { id: 'mychat-companion', order: 6, isDefault: false },
  { id: 'minimal', order: 9, isDefault: false },
]

const assembled = isAssembled()

describe('W3 kernel smoke (assembled kernel)', { skip: assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)' }, () => {
  test('① --version prints 0.4.0-rc.2', () => {
    const result = kernelVersion()
    assert.equal(result.status, 0, `bin.js --version exited ${result.status}: ${result.stderr}`)
    assert.equal(result.stdout, EXPECTED_KERNEL_VERSION)
  })

  describe('running kernel', () => {
    /** @type {KernelHarness} */
    let kernel

    before(async () => {
      kernel = await KernelHarness.start({ label: 'smoke' })
    })

    after(async () => {
      if (kernel !== undefined) {
        await kernel.stop().catch(() => {})
        kernel.cleanup()
      }
    })

    test('② mychat-ready line (F3) within 30 s from the assembled tree', () => {
      const ready = kernel.ready
      assert.ok(ready, 'no ready payload')
      assert.equal(ready.protocol, 1)
      assert.match(ready.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
      assert.equal(ready.origin, `http://127.0.0.1:${kernel.port}`)
      assert.match(ready.token, /^[A-Za-z0-9_-]{43}$/, 'token must be 43 base64url characters')
      assert.equal(ready.pid, kernel.child.pid)
      assert.equal(ready.kernel, EXPECTED_KERNEL_VERSION)
      assert.equal(ready.profile, 'mychat')
      assert.equal(ready.home, kernel.dshHome)
      assert.equal(ready.generation, '1')
      assert.ok(kernel.readyAt < 30_000, `ready took ${kernel.readyAt} ms`)
      // the ready line is printed by @mychat/dsh-host, never by the removed DSH web-app
      assert.ok(!kernel.stdoutLines.some(line => line.startsWith('dsh web:')), 'unexpected dsh web-app output on stdout')
      // token must never be echoed to stderr logs
      assert.ok(!kernel.stderr.includes(ready.token), 'launch token leaked to stderr')
    })

    test('③ token → browser cookie (F9) then catalog RPC ok (F7)', async () => {
      const auth = await kernel.authenticate()
      assert.equal(auth.status, 303)
      assert.match(auth.cookieName, /^dsh-auth-[A-Za-z0-9_-]{43}$/)
      assert.match(auth.setCookie, /HttpOnly/i)
      assert.match(auth.setCookie, /SameSite=Strict/i)
      assert.match(auth.setCookie, /Max-Age=2592000/i)
      assert.match(auth.setCookie, /Path=\//i)
      const catalog = await kernel.rpcValue('permissionPresets', 'catalog', {})
      assert.ok(Array.isArray(catalog.options), 'catalog.options missing')
      const values = catalog.options.map(option => option.value)
      assert.deepEqual(values, ['read-only', 'workspace-write', 'danger-full-access'])
      // wrong token → 401; no cookie → 401
      const badToken = await kernel.rpcRaw('permissionPresets', 'catalog', {}, { cookie: null })
      assert.equal(badToken.status, 401)
      const forged = await kernel.rpcRaw('permissionPresets', 'catalog', {}, { cookie: 'dsh-auth-forged=v1.forged' })
      assert.equal(forged.status, 401)
      // foreign Origin is fenced by DSH (403); this is why Rust proxies with Origin stripped (F10)
      const foreign = await kernel.rpcRaw('permissionPresets', 'catalog', {}, { origin: 'http://tauri.localhost' })
      assert.equal(foreign.status, 403)
    })

    test('④ WS mux: $events ready frame, stream endpoint, invalid message closes 1008 (F8, S1)', async () => {
      const ws = await kernel.ws()
      try {
        ws.sendJson({ type: 'open', streamId: 'events-1', endpoint: '$events', payload: { args: {} } })
        const ready = await ws.waitFor(m => m.type === 'item' && m.streamId === 'events-1', 5000, '$events ready')
        assert.equal(ready.value.type, 'ready')
        assert.equal(typeof ready.value.clientId, 'string')
        assert.ok(ready.value.clientId.length > 0)
        // DSH's api-remotes reports os.homedir() in the `$events` ready frame (not DSH_HOME); the sidecar itself only writes under DSH_HOME.
        assert.equal(ready.value.host?.home, os.homedir())
        // stream Remote (SRC mode, @Remote({mode:'stream'})) on the same mux connection
        ws.sendJson({ type: 'open', streamId: 'stream-1', endpoint: 'diagnostics/pingStream', payload: { args: { count: 3 } } })
        const items = []
        let end
        for (;;) {
          const frame = await ws.next(5000)
          if (frame.type === 'item' && frame.streamId === 'stream-1') items.push(frame.value)
          else if (frame.type === 'end' && frame.streamId === 'stream-1') { end = frame; break }
          else if (frame.type === 'error' && frame.streamId === 'stream-1') assert.fail(`stream error: ${JSON.stringify(frame.error)}`)
        }
        assert.equal(items.length, 3)
        assert.deepEqual(items.map(item => item.seq), [0, 1, 2])
        assert.ok(items.every(item => item.namespace === 'diagnostics' && item.package === '@mychat/kernel-diagnostics'))
      } finally {
        ws.close()
      }
      // a non-JSON text frame is a protocol violation: server must close with 1008
      const bad = await kernel.ws()
      const closed = waitForClose(bad, 5000)
      bad.sendFrame(0x1, Buffer.from('this is not json', 'utf8'))
      const closeInfo = await closed
      assert.equal(closeInfo.code, 1008, `expected close 1008, got ${JSON.stringify(closeInfo)}`)
    })

    test('bundle: agent presets are exactly the 7 frozen presets (R6)', async () => {
      const value = await kernel.rpcValue('agentPresets', 'list', {})
      const presets = value.presets ?? value
      const projection = presets.map(preset => ({ id: preset.id, order: preset.order, isDefault: preset.isDefault === true }))
      assert.deepEqual(projection, EXPECTED_PRESETS)
      // none of the presets may be broken/invalid (e.g. missing plugin package)
      for (const preset of presets) {
        const text = JSON.stringify(preset)
        assert.ok(!/broken|invalid|unavailable/i.test(text), `preset ${preset.id} reports a problem: ${text.slice(0, 300)}`)
      }
    })

    test('bundle: preset contents — mychat-work/mychat-code carry the team tool, narrative presets carry no file/command tools', async () => {
      const work = await kernel.rpcValue('agentPresets', 'read', { agentPreset: 'mychat-work' })
      assert.match(String(work.content), /通用助手/, 'mychat-work persona prefix missing (FREEZE §6.1)')
      assert.match(String(work.content), /team_task|tool-agent-team|agent team/i, 'mychat-work must mount tool-agent-team (R12)')
      const code = await kernel.rpcValue('agentPresets', 'read', { agentPreset: 'mychat-code' })
      assert.match(String(code.content), /编码代理/, 'mychat-code persona prefix missing')
      assert.match(String(code.content), /team_task|tool-agent-team|agent team/i, 'mychat-code must mount tool-agent-team (R12)')
      const tavern = await kernel.rpcValue('agentPresets', 'read', { agentPreset: 'mychat-tavern' })
      assert.match(String(tavern.content), /角色扮演引擎/, 'mychat-tavern persona prefix missing')
      assert.ok(!/tool-fs|tool-agent-team|team_task/i.test(String(tavern.content)), 'mychat-tavern must not mount file/team tools')
      for (const [id, prefix] of [['mychat-sim', /推演引擎/], ['mychat-companion', /AI 伙伴/]]) {
        const preset = await kernel.rpcValue('agentPresets', 'read', { agentPreset: id })
        assert.match(String(preset.content), prefix, `${id} persona prefix missing`)
        assert.ok(!/tool-fs|tool-agent-team|team_task/i.test(String(preset.content)), `${id} must not mount file/team tools`)
      }
    })

    test('bundle: session/create with agentPreset mychat-work succeeds; schedule/list routes', async () => {
      const created = await kernel.rpcValue('session', 'create', { request: { cwd: kernel.workspace, agentPreset: 'mychat-work' } })
      assert.match(created.sessionId, /^session-[0-9a-f-]{36}$/)
      assert.equal(created.agentPreset, 'mychat-work')
      const list = await kernel.rpcValue('session', 'list', { _request: {} })
      assert.ok(Array.isArray(list.items))
      assert.ok(list.items.some(item => (item.sessionId ?? item.id) === created.sessionId), 'created session missing from session/list')
      const renamed = await kernel.rpcValue('session', 'rename', { request: { sessionId: created.sessionId, title: 'w3-smoke' } })
      assert.equal(renamed.title, 'w3-smoke')
      const schedules = await kernel.rpcValue('schedule', 'list', { request: {} })
      assert.ok(Array.isArray(schedules.items))
    })

    test('S1: all 28 my-chat namespaces route POST /api/<ns>/ping (SRC-mode Typert Remotes)', async () => {
      const results = []
      for (const ns of MYCHAT_NAMESPACES) {
        const value = await kernel.rpcValue(ns, 'ping', {})
        results.push(value)
        assert.equal(typeof value, 'object', `${ns}/ping must return an object`)
        assert.ok(value !== null, `${ns}/ping must return an object`)
        assert.equal(value.pong, true, `${ns}/ping`)
        assert.equal(value.namespace, ns, `${ns}/ping namespace`)
        // W3 stubs returned stub:true; W5 real implementations return stub:false or omit the field.
        if (value.stub !== undefined) assert.equal(typeof value.stub, 'boolean', `${ns}/ping stub flag must be boolean`)
      }
      assert.equal(results.length, 28)
    })

    test('pipeline: mychat-ready and mychat-host row are mounted; host pipe answers kernel.ping (S4)', async () => {
      const response = await kernel.pipeRequest('kernel.ping', {})
      assert.equal(response.ok, true)
      assert.equal(response.result.pong, true)
      assert.equal(response.result.pid, kernel.child.pid)
      const unknown = await kernel.pipeRequest('vault.resolve', { ref: 'MYCHAT_TEST' })
      assert.equal(unknown.ok, false)
      assert.equal(unknown.error.code, 'host/forbidden')
    })

    test('credentials: @mychat/kernel-credentials replaces dsh-credentials-local; no .credentials.yaml under DSH_HOME', async () => {
      const info = await kernel.rpcValue('agentPresets', 'list', {})
      assert.ok(info.presets.length === 7)
      // DSH's dsh-credentials-local used to create $DSH_HOME/.credentials.yaml on first boot; the my-chat
      // provider is pipe-backed and must not write any credential file. Checked again after stop below.
      assert.equal(existsSync(kernel.homeFile('.credentials.yaml')), false, '.credentials.yaml must not exist in DSH_HOME')
      // storage-json root is $DSH_HOME/data (R23), not the legacy "storages"
      assert.equal(existsSync(kernel.homeFile('storages')), false, 'legacy storages/ dir must not be created')
    })

    test('⑥ graceful stop via stdin end exits 0 and leaves no process behind', async () => {
      const pid = kernel.child.pid
      const result = await kernel.stop()
      assert.equal(result.graceful, true, `kernel did not exit gracefully after stdin end: ${JSON.stringify(result)}`)
      assert.equal(result.code, 0, `exit code ${result.code} (stderr tail: ${kernel.stderr.slice(-500)})`)
      const alive = KernelHarness.pidAlive(pid)
      assert.equal(alive, false, `kernel pid ${pid} is still present after stop`)
      assert.equal(existsSync(kernel.homeFile('.credentials.yaml')), false, '.credentials.yaml was written during shutdown')
      kernel.cleanup()
    })
  })
})

// The assembled-kernel marker (app/package.json) documents what was assembled; keep it in sync with the vendor manifest.
describe('assembled kernel marker', { skip: assembled ? false : 'kernel not assembled' }, () => {
  test('app/package.json marker agrees with sidecar/vendor-manifest.json and bundle', () => {
    const marker = readJsonFile(new URL('../src-tauri/resources/kernel/app/package.json', import.meta.url))
    const manifest = readJsonFile(new URL('../sidecar/vendor-manifest.json', import.meta.url))
    assert.equal(marker.mychat.kernelRuntimeVersion, EXPECTED_KERNEL_VERSION)
    assert.equal(marker.mychat.nodeVersion, '24.22.3')
    assert.equal(marker.mychat.bundleSha256, manifest.bundleSha256)
    assert.equal(marker.mychat.dshBuildCommit, manifest.dshBuildCommit)
    assert.ok(marker.mychat.plugins.includes('@mychat/dsh-host'))
    assert.ok(marker.mychat.plugins.includes('@mychat/dsh-kernel-bundle'))
    assert.equal(marker.mychat.plugins.length, 35, 'expected 35 @mychat sidecar/plugins packages (2 base + 33 kernel-*)')
    assert.ok(marker.mychat.vendorPackages >= 330)
  })
})

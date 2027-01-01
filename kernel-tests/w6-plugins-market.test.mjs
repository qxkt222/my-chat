/**
 * W6-C plugins-market (00-FREEZE FC-04 / FC-06 / FR-PLUG-1/2/3 / §5.1 #14/#29/#31/#32 / §5.2 #7/#8):
 * `@mychat/kernel-plugins` (ns `plugins`) + `@mychat/kernel-market` (ns `market`) against the real
 * assembled kernel, with a synthetic `mychat plugin v3` ZIP (UI half + KV-only Host half):
 *
 *   A. inspect → install (sha256 / engines / confirmHost) → v6\files\plugins\<id>\ + staging cleaned
 *      → `mychat_plugins.plugins` / `mychat_plugin_audit.audit` rows on disk → Host half writes
 *      `$DSH_HOME/plugins-overlay/<id>.yml` + `kernel.configChanged{reason:'plugins'}` → the real
 *      W5-A overlay CLI compiles `$DSH_HOME/cordis.patch.yml` containing the insert row.
 *   B. v3 KV (`mychat_plugin_storage`, 1MB quota), enable/disable, Host-half toggle, update (backup in
 *      `.trash`, fragment rewritten), audit trail, error codes, `recordAudit` is not a Remote method.
 *   C. market: loopback http index stub → addSource/fetchIndex/browse/checkUpdates/install/update/
 *      uninstall; sha256-mismatch & host-confirmation rejections; `mychat_market` domain on disk.
 *   D. restart on the same DSH_HOME: registry + market sources + KV persist; a missing Host overlay
 *      fragment is repaired at boot; the overlay still compiles.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { deflateRawSync } from 'node:zlib'
import { after, before, describe, test } from 'node:test'
import { KERNEL_DIR, KERNEL_NODE, KernelHarness, isAssembled, kernelEnv } from './lib/kernel.mjs'

const assembled = isAssembled()
const OVERLAY_CLI = path.join(KERNEL_DIR, 'app', 'node_modules', '@mychat', 'kernel-overlay', 'lib', 'cli.js')
const YAML_MODULE = pathToFileURL(path.join(KERNEL_DIR, 'app', 'node_modules', 'yaml', 'dist', 'index.js')).href

const fwd = value => value.replace(/\\/g, '/').replace(/\/+$/, '')
const sha256 = buf => createHash('sha256').update(buf).digest('hex')

/** 02 §4 key escaping (mirror of kernel-plugins pure.k). */
function k(value) {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    const code = value.charCodeAt(i)
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-') out += ch
    else out += '_' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

// ── synthetic ZIP writer (store + deflate; same layout the real builder produces) ─────────────────

const CRC_TABLE = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let j = 0; j < 8; j += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  return t
})()
function crc32(buf) {
  let crc = -1
  for (let i = 0; i < buf.length; i += 1) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ -1) >>> 0
}
function buildZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8')
    const payload = entry.deflate ? deflateRawSync(data) : data
    const method = entry.deflate ? 8 : 0
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    locals.push(local, nameBuf, payload)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(0x031e, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(payload.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(0o100644 << 16 >>> 0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)
    offset += local.length + nameBuf.length + payload.length
  }
  const centralBuf = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBuf, eocd])
}

/** Synthetic v3 plugin: UI half + Host half (cordis bundle whose single row only declares a KV/storage domain). */
function makeV3Plugin({ id, version = '1.2.0', host = true, hostRowId = 'acme-kv', hostConfig = { store: 'ext_acme_kv' }, hostPermissions = ['storage:domain'], uiPermissions = ['ui:notify', 'storage:kv', 'kernel:notes.read'], deflate = true, name = 'Acme 工具集' } = {}) {
  const manifest = {
    schemaVersion: 3,
    id,
    name,
    version,
    description: 'Synthetic v3 plugin (kernel-tests/w6-plugins-market)',
    author: 'Example',
    homepage: 'https://example.invalid/acme',
    license: 'MIT',
    engines: { mychat: '>=0.6.0 <0.7.0', dsh: '0.4.0-rc.2' },
    permissions: uiPermissions,
    ui: { entry: 'ui/index.js', contributes: { panels: [{ id: `${id.split('.').pop()}-main`, title: 'Acme Main' }], commands: [{ id: 'acme-run', title: 'Run Acme' }], palette: true } },
    ...(host ? { host: { bundle: 'host', permissions: hostPermissions } } : {}),
  }
  const files = new Map()
  files.set('plugin.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'))
  files.set('LICENSE', Buffer.from('MIT\n', 'utf8'))
  files.set('README.md', Buffer.from(`# ${name}\n`, 'utf8'))
  files.set('assets/notes.txt', Buffer.from('asset\n', 'utf8'))
  files.set('ui/index.js', Buffer.from(`export default { id: ${JSON.stringify(id)}, panels: {} }\n`, 'utf8'))
  if (host) {
    files.set('host/package.json', Buffer.from(JSON.stringify({ name: `mychat-plugin-${id.split('.').pop()}-host`, version, license: 'MIT', main: 'lib/index.js', engines: { node: '>=24', dsh: '0.4.0-rc.2' }, dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' } } }, null, 2), 'utf8'))
    files.set('host/cordis.patch.yml', Buffer.from(`- id: ${hostRowId}\n  name: mychat-plugin-${id.split('.').pop()}-host\n  config:\n${Object.entries(hostConfig).map(([key, value]) => `    ${key}: ${JSON.stringify(value)}`).join('\n')}\n`, 'utf8'))
    // A real cordis plugin: when DSH mounts it from the compiled overlay it drops LOADED.txt next to lib/.
    const hostLib = [
      "import { writeFileSync } from 'node:fs'",
      "import { fileURLToPath } from 'node:url'",
      "import path from 'node:path'",
      `export const name = ${JSON.stringify(hostRowId)}`,
      'export const inject = []',
      'export function apply() {',
      "  try { writeFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'LOADED.txt'), 'loaded:' + name + '\\n') } catch { /* ignore */ }",
      '}',
      'export default { name, inject, apply }',
      '',
    ].join('\n')
    files.set('host/lib/index.js', Buffer.from(hostLib, 'utf8'))
  }
  const zip = buildZip([...files.entries()].map(([rel, data]) => ({ name: rel, data, deflate })))
  return { manifest, files, zip, sha256: sha256(zip) }
}

function readUnit(dshHome, name) {
  return JSON.parse(readFileSync(path.join(dshHome, 'data', `${name}.json`), 'utf8'))
}
function readPerRecord(dshHome, domain, table, key) {
  return JSON.parse(readFileSync(path.join(dshHome, 'data', domain, table, `${key}.json`), 'utf8'))
}
function runOverlayCli(home, dataRoot) {
  const res = spawnSync(KERNEL_NODE, [OVERLAY_CLI, '--home', home, '--data-root', dataRoot], {
    encoding: 'utf8', cwd: dataRoot, timeout: 30_000, windowsHide: true,
    env: kernelEnv({ dshHome: home, dataRoot }),
  })
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
}
function eventsOf(kernel) {
  return kernel.stdoutLines.filter(line => line.startsWith('mychat-event ')).map(line => {
    try {
      return JSON.parse(line.slice('mychat-event '.length))
    } catch {
      return null
    }
  }).filter(Boolean)
}
async function waitForEvent(kernel, name, predicate = () => true, timeoutMs = 5000) {
  const started = Date.now()
  for (;;) {
    const hit = eventsOf(kernel).find(event => event?.name === name && predicate(event?.payload))
    if (hit !== undefined) return hit
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for mychat-event ${name}; saw ${JSON.stringify(eventsOf(kernel))}`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}
async function rpcError(kernel, ns, method, args) {
  const result = await kernel.rpc(ns, method, args)
  assert.equal(result?.ok, false, `${ns}/${method} should fail, got ${JSON.stringify(result).slice(0, 300)}`)
  return result.error
}

describe('W6-C plugins + market (real assembled kernel)', { skip: assembled ? false : 'assembled kernel missing (run `node scripts/assemble-kernel.mjs`)' }, () => {
  let kernel = null

  before(async () => {
    kernel = await KernelHarness.start({ label: 'w6c' })
    await kernel.authenticate()
  })

  after(async () => {
    if (kernel !== null) {
      await kernel.stop().catch(() => {})
      kernel.cleanup()
      kernel = null
    }
  })

  test('A+B: plugins — inspect/install v3 zip (UI + KV Host half) → domains/audit/overlay → overlay CLI compiles → KV/limits/toggles/update/audit', async () => {
    const ID = 'com.example.acme'
    const plugin = makeV3Plugin({ id: ID, version: '1.2.0', hostRowId: 'acme-kv', hostConfig: { store: 'ext_acme_kv' } })
    const dataRoot = kernel.tempRoot
    const dshHome = kernel.dshHome

    // ping surfaces (stub false)
    const pingPlugins = await kernel.rpcValue('plugins', 'ping', {})
    assert.deepEqual([pingPlugins.pong, pingPlugins.namespace, pingPlugins.stub], [true, 'plugins', false])
    const pingMarket = await kernel.rpcValue('market', 'ping', {})
    assert.deepEqual([pingMarket.pong, pingMarket.namespace, pingMarket.stub], [true, 'market', false])

    // inspect: nothing written
    const inspected = await kernel.rpcValue('plugins', 'inspectZip', { input: { zipBase64: plugin.zip.toString('base64') } })
    assert.equal(inspected.id, ID)
    assert.equal(inspected.version, '1.2.0')
    assert.equal(inspected.sha256, plugin.sha256)
    assert.equal(inspected.engineSatisfied, true)
    assert.equal(inspected.host.present, true)
    assert.deepEqual(inspected.host.permissions, ['storage:domain'])
    assert.deepEqual(inspected.host.rows, ['acme-kv'])
    assert.ok(inspected.risks.some(r => r.tier === 'high' && r.token === 'host.bundle'))
    assert.equal(existsSync(path.join(dataRoot, 'files', 'plugins', ID)), false)

    // sha256 mismatch and missing host confirmation are rejected before any write
    assert.equal((await rpcError(kernel, 'plugins', 'installFromZip', { input: { zipBase64: plugin.zip.toString('base64'), expectedSha256: '0'.repeat(64), confirmHost: true } })).code, 'plugins/sha256-mismatch')
    assert.equal((await rpcError(kernel, 'plugins', 'installFromZip', { input: { zipBase64: plugin.zip.toString('base64') } })).code, 'plugins/host-confirmation-required')
    assert.equal(existsSync(path.join(dataRoot, 'files', 'plugins', ID)), false)
    assert.equal(existsSync(path.join(dshHome, 'plugins-overlay', `${ID}.yml`)), false)

    // install with sha256 pin + host confirmation
    const installed = await kernel.rpcValue('plugins', 'installFromZip', { input: { zipBase64: plugin.zip.toString('base64'), expectedSha256: plugin.sha256, confirmHost: true, origin: { type: 'local', ref: 'acme-1.2.0.mychat3.zip' } } })
    assert.equal(installed.id, ID)
    assert.equal(installed.version, '1.2.0')
    assert.equal(installed.sha256, plugin.sha256)
    assert.equal(installed.format, 'v3')
    assert.deepEqual(installed.permissions, ['ui:notify', 'storage:kv', 'kernel:notes.read'])
    assert.equal(installed.host.present, true)
    assert.equal(installed.host.enabled, true)
    assert.deepEqual(installed.host.rows, ['acme-kv'])
    assert.equal(installed.host.entry, 'host/lib/index.js')
    assert.equal(installed.restartRequired, true)

    // → kernel.configChanged {reason:'plugins'} on stdout (mychat-event line)
    const ev = await waitForEvent(kernel, 'kernel.configChanged', payload => payload?.reason === 'plugins')
    assert.deepEqual(ev.payload, { reason: 'plugins' })

    // files under v6\files\plugins\<id>\ ; staging cleaned
    const dir = path.join(dataRoot, 'files', 'plugins', ID)
    assert.equal(existsSync(path.join(dir, 'plugin.json')), true)
    assert.ok(readFileSync(path.join(dir, 'plugin.json'), 'utf8').includes('"schemaVersion": 3'))
    assert.equal(existsSync(path.join(dir, 'ui', 'index.js')), true)
    assert.equal(existsSync(path.join(dir, 'host', 'cordis.patch.yml')), true)
    assert.equal(existsSync(path.join(dataRoot, 'files', 'plugins', '.staging', ID)), false)

    // domain `mychat_plugins` (single) record
    const pluginsDoc = readUnit(dshHome, 'mychat_plugins')
    assert.deepEqual(pluginsDoc.unit, { name: 'mychat_plugins', version: 1 })
    assert.deepEqual(pluginsDoc.global, { schemaVersion: 1 })
    const registry = pluginsDoc.tables.plugins[k(ID)]
    assert.equal(registry.source, 'v3')
    assert.equal(registry.version, '1.2.0')
    assert.equal(registry.sha256, plugin.sha256)
    assert.equal(registry.host.enabled, true)
    assert.equal(registry.dir, `plugins/${ID}`)

    // audit ring (per-record `mychat_plugin_audit.audit`)
    const audit0 = await kernel.rpcValue('plugins', 'listAudit', { options: { pluginId: ID, limit: 10 } })
    assert.equal(audit0.length, 1)
    assert.equal(audit0[0].action, 'install')
    assert.equal(audit0[0].pluginId, ID)
    assert.equal(audit0[0].actor, 'user')
    assert.equal(audit0[0].detail.version, '1.2.0')
    assert.equal(audit0[0].detail.sha256, plugin.sha256)
    assert.equal(audit0[0].detail.host, true)
    assert.match(audit0[0].id, /^pa-\d{14}-[0-9a-f]{10}$/)
    const auditFile = readPerRecord(dshHome, 'mychat_plugin_audit', 'audit', k(audit0[0].id))
    assert.equal(auditFile.version, 1)
    assert.equal(auditFile.record.action, 'install')
    assert.equal(auditFile.record.pluginId, ID)

    // plugin_state.json snapshot (R4)
    const stateFile = JSON.parse(readFileSync(path.join(dataRoot, 'files', 'plugins', 'plugin_state.json'), 'utf8'))
    assert.deepEqual(stateFile, { version: 1, plugins: { [ID]: { enabled: true, hostEnabled: true, version: '1.2.0', updatedAt: registry.updatedAt } } })

    // Host half → $DSH_HOME/plugins-overlay/<id>.yml
    const fragmentPath = path.join(dshHome, 'plugins-overlay', `${ID}.yml`)
    assert.equal(existsSync(fragmentPath), true)
    const hostEntryFwd = `${fwd(dataRoot)}/files/plugins/${ID}/host/lib/index.js`
    const fragmentText = readFileSync(fragmentPath, 'utf8')
    assert.ok(fragmentText.includes(`name: ${hostEntryFwd}`), fragmentText)

    // real W5-A overlay CLI compiles the home overlay containing the insert row
    const compiled = runOverlayCli(dshHome, dataRoot)
    assert.equal(compiled.status, 0, compiled.stderr)
    const overlayPath = path.join(dshHome, 'cordis.patch.yml')
    const overlayText = readFileSync(overlayPath, 'utf8')
    assert.ok(overlayText.startsWith('# GENERATED by @mychat/kernel-overlay — do not edit\n'))
    const yaml = await import(YAML_MODULE)
    const rows = yaml.parse(overlayText)
    const insertItems = rows.filter(row => Array.isArray(row.insert))
    assert.equal(insertItems.length, 1)
    assert.deepEqual(insertItems[0].insert, [{ id: 'acme-kv', name: hostEntryFwd, config: { store: 'ext_acme_kv' } }])
    // baseline rows are still there (llm-pi-ai / mcp-manager)
    assert.ok(rows.some(row => row.id === 'llm-pi-ai'))
    assert.ok(rows.some(row => row.id === 'mcp-manager'))

    // v3 KV (mychat_plugin_storage, per-record) + 1MB quota
    const kvTop = await kernel.rpcValue('plugins', 'kvList', { id: ID })
    assert.deepEqual(kvTop.keys, [])
    const kvSet = await kernel.rpcValue('plugins', 'kvSet', { id: ID, key: 'greeting', value: 'hello' })
    assert.equal(kvSet.bytes, Buffer.byteLength('{"greeting":"hello"}', 'utf8'))
    assert.equal(kvSet.quota, 1024 * 1024)
    assert.equal(await kernel.rpcValue('plugins', 'kvGet', { id: ID, key: 'greeting' }), 'hello')
    assert.equal(await kernel.rpcValue('plugins', 'kvGet', { id: ID, key: 'missing' }), null)
    const kvFile = readPerRecord(dshHome, 'mychat_plugin_storage', 'kv', k(ID))
    assert.equal(kvFile.record.pluginId, ID)
    assert.deepEqual(kvFile.record.entries, { greeting: 'hello' })
    assert.equal((await rpcError(kernel, 'plugins', 'kvSet', { id: ID, key: 'big', value: 'x'.repeat(65 * 1024) })).code, 'plugins/storage-quota-exceeded')
    assert.equal(await kernel.rpcValue('plugins', 'kvGet', { id: ID, key: 'greeting' }), 'hello', 'quota rejection leaves existing KV intact')
    const kvDel = await kernel.rpcValue('plugins', 'kvDelete', { id: ID, key: 'greeting' })
    assert.equal(kvDel.deleted, true)
    await kernel.rpcValue('plugins', 'kvSet', { id: ID, key: 'keep', value: 'v' })
    const kvCleared = await kernel.rpcValue('plugins', 'kvClear', { id: ID })
    assert.equal(kvCleared.cleared, true)
    await kernel.rpcValue('plugins', 'kvSet', { id: ID, key: 'persist', value: 'v' })

    // UI enable/disable + Host-half toggle (fragment removed/restored, events emitted)
    const eventsBefore = eventsOf(kernel).filter(e => e.name === 'kernel.configChanged' && e.payload?.reason === 'plugins').length
    assert.equal((await kernel.rpcValue('plugins', 'setEnabled', { id: ID, enabled: false })).enabled, false)
    assert.equal((await kernel.rpcValue('plugins', 'setEnabled', { id: ID, enabled: true })).enabled, true)
    const off = await kernel.rpcValue('plugins', 'setHostEnabled', { id: ID, enabled: false })
    assert.equal(off.host.enabled, false)
    assert.equal(off.restartRequired, true)
    assert.equal(existsSync(fragmentPath), false)
    const on = await kernel.rpcValue('plugins', 'setHostEnabled', { id: ID, enabled: true })
    assert.equal(on.host.enabled, true)
    assert.equal(existsSync(fragmentPath), true)
    const eventsAfter = eventsOf(kernel).filter(e => e.name === 'kernel.configChanged' && e.payload?.reason === 'plugins').length
    assert.equal(eventsAfter, eventsBefore + 2)

    // update to 1.3.0: backup in .trash, directory replaced, fragment rewritten, overlay recompiles
    const v2 = makeV3Plugin({ id: ID, version: '1.3.0', hostRowId: 'acme-kv', hostConfig: { store: 'ext_acme_kv', apiBase: 'https://v2.acme.example' } })
    assert.equal((await rpcError(kernel, 'plugins', 'updateFromZip', { input: { zipBase64: plugin.zip.toString('base64'), confirmHost: true } })).code, 'plugins/not-an-update')
    const updated = await kernel.rpcValue('plugins', 'updateFromZip', { input: { zipBase64: v2.zip.toString('base64'), expectedSha256: v2.sha256, confirmHost: true } })
    assert.equal(updated.version, '1.3.0')
    assert.equal(updated.previousVersion, '1.2.0')
    assert.equal(updated.sha256, v2.sha256)
    assert.equal(updated.restartRequired, true)
    assert.ok(readFileSync(path.join(dir, 'plugin.json'), 'utf8').includes('"version": "1.3.0"'))
    const trashEntries = readdirSync(path.join(dataRoot, 'files', 'plugins', '.trash'))
    assert.ok(trashEntries.some(name => name.startsWith(`${ID}-1.2.0-`)), JSON.stringify(trashEntries))
    const fragmentV2 = readFileSync(fragmentPath, 'utf8')
    assert.ok(fragmentV2.includes('https://v2.acme.example'))
    const compiled2 = runOverlayCli(dshHome, dataRoot)
    assert.equal(compiled2.status, 0, compiled2.stderr)
    const rows2 = yaml.parse(readFileSync(overlayPath, 'utf8'))
    assert.deepEqual(rows2.find(row => Array.isArray(row.insert)).insert, [{ id: 'acme-kv', name: hostEntryFwd, config: { store: 'ext_acme_kv', apiBase: 'https://v2.acme.example' } }])
    assert.equal(readUnit(dshHome, 'mychat_plugins').tables.plugins[k(ID)].version, '1.3.0')

    // audit trail (newest first): update, host enable/disable, UI enable/disable, install
    const audit = await kernel.rpcValue('plugins', 'listAudit', { options: { pluginId: ID, limit: 20 } })
    assert.deepEqual(audit.map(r => r.action), ['update', 'enable', 'disable', 'enable', 'disable', 'install'])
    assert.deepEqual([audit[0].detail.from, audit[0].detail.to], ['1.2.0', '1.3.0'])
    assert.deepEqual([audit[1].detail.half, audit[2].detail.half], ['host', 'host'])
    assert.deepEqual([audit[3].detail.half, audit[4].detail.half], ['ui', 'ui'])

    // recordAudit is an in-process helper only — never routable over RPC (the gateway has no route)
    const notRemote = await kernel.rpcRaw('plugins', 'recordAudit', { input: { pluginId: 'com.example.rpc-probe', action: 'install' } })
    assert.notEqual(notRemote.status, 200)
    assert.equal(notRemote.message?.result?.ok === true, false)
    const probe = await kernel.rpcValue('plugins', 'listAudit', { options: { pluginId: 'com.example.rpc-probe' } })
    assert.deepEqual(probe, [])

    // listInstalled / getPlugin
    const listed = await kernel.rpcValue('plugins', 'listInstalled', {})
    assert.deepEqual(listed.map(r => [r.id, r.format, r.version]), [[ID, 'v3', '1.3.0']])
    assert.equal((await kernel.rpcValue('plugins', 'getPlugin', { id: ID })).version, '1.3.0')
    assert.equal(await kernel.rpcValue('plugins', 'getPlugin', { id: 'com.example.none' }), null)

    // no .credentials.yaml was created under the temp DSH_HOME
    assert.equal(existsSync(path.join(dshHome, '.credentials.yaml')), false)
  })

  test('C: market — loopback http index stub → addSource/fetchIndex/browse → install/update/uninstall through the real plugins service', async () => {
    const state = { indexMode: 'v1' }
    const pkgA = makeV3Plugin({ id: 'com.example.marketpkg', version: '1.0.0', host: false })
    const pkgB = makeV3Plugin({ id: 'com.example.marketpkg', version: '1.1.0', host: false })
    const hostPkg = makeV3Plugin({ id: 'com.example.hostpkg', version: '1.0.0', host: true, hostRowId: 'hostpkg-store', hostConfig: { store: 'ext_hostpkg_kv' } })
    let base = ''
    const server = http.createServer((req, res) => {
      const urlPath = (req.url ?? '/').split('?')[0]
      const send = (status, type, body) => {
        res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(body) })
        res.end(body)
      }
      if (urlPath === '/index.json') {
        const versions = [
          { version: '1.0.0', channel: 'stable', engines: { dsh: '0.4.0-rc.2' }, source: { type: 'url', url: `${base}/pkg/mp-1.0.0.zip`, sha256: pkgA.sha256, sizeBytes: pkgA.zip.length }, permissions: ['ui:notify'], host: false },
        ]
        if (state.indexMode === 'v2') {
          versions.push({ version: '1.1.0', channel: 'stable', engines: { dsh: '0.4.0-rc.2' }, source: { type: 'url', url: `${base}/pkg/mp-1.1.0.zip`, sha256: pkgB.sha256, sizeBytes: pkgB.zip.length }, permissions: ['ui:notify', 'storage:kv'], host: false })
        }
        const doc = {
          format: 1,
          title: 'Stub Market Index',
          updatedAt: '2027-01-01T00:00:00Z',
          metadata: { categories: ['工具'], labels: ['社区'] },
          plugins: [
            { id: 'com.example.marketpkg', name: 'Market Pkg', description: 'synthetic market plugin', author: 'Example', category: '工具', tags: ['demo'], badges: ['community'], versions },
            { id: 'com.example.tampered', name: 'Tampered', category: '工具', versions: [{ version: '1.0.0', source: { type: 'url', url: `${base}/pkg/mp-1.0.0.zip`, sha256: 'f'.repeat(64) }, permissions: [], host: false }] },
            { id: 'com.example.hostpkg', name: 'Host Pkg', category: '工具', versions: [{ version: '1.0.0', source: { type: 'url', url: `${base}/pkg/host-1.0.0.zip`, sha256: hostPkg.sha256 }, permissions: ['storage:domain'], host: true }] },
          ],
        }
        send(200, 'application/json', JSON.stringify(doc))
        return
      }
      if (urlPath === '/pkg/mp-1.0.0.zip') return send(200, 'application/zip', pkgA.zip)
      if (urlPath === '/pkg/mp-1.1.0.zip') return send(200, 'application/zip', pkgB.zip)
      if (urlPath === '/pkg/host-1.0.0.zip') return send(200, 'application/zip', hostPkg.zip)
      send(404, 'text/plain', 'not found')
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${server.address().port}`
    const dataRoot = kernel.tempRoot
    const dshHome = kernel.dshHome
    try {
      const bad = await rpcError(kernel, 'market', 'addSource', { input: { url: 'http://example.invalid/index.json' } })
      assert.equal(bad.code, 'market/insecure-url')
      const src = await kernel.rpcValue('market', 'addSource', { input: { url: `${base}/index.json`, title: 'Stub' } })
      assert.match(src.id, /^src-[0-9a-f]{8}$/)
      assert.equal(src.kind, 'url')
      assert.equal(src.enabled, true)
      const gone = await kernel.rpcValue('market', 'addSource', { input: { url: `${base}/gone.json`, title: 'Gone' } })
      assert.equal((await kernel.rpcValue('market', 'listSources', {})).length, 2)

      // fetchIndex normalises the index
      const fetched = await kernel.rpcValue('market', 'fetchIndex', { input: { sourceId: src.id } })
      assert.equal(fetched.title, 'Stub Market Index')
      assert.deepEqual(fetched.plugins.map(p => p.id), ['com.example.marketpkg', 'com.example.tampered', 'com.example.hostpkg'])
      assert.deepEqual(fetched.plugins[0].versions.map(v => v.version), ['1.0.0'])
      assert.equal(fetched.plugins[0].versions[0].source.unsupportedReason, null)

      // browse merges; missing source is reported, not fatal
      const browse = await kernel.rpcValue('market', 'browse', { input: {} })
      assert.deepEqual(browse.items.map(i => i.id), ['com.example.hostpkg', 'com.example.marketpkg', 'com.example.tampered'])
      assert.equal(browse.items.find(i => i.id === 'com.example.marketpkg').installed, null)
      assert.equal(browse.items.find(i => i.id === 'com.example.hostpkg').host, true)
      assert.deepEqual(browse.errors.map(e => e.sourceId), [gone.id])
      assert.deepEqual((await kernel.rpcValue('market', 'browse', { input: { q: 'hotpkg' } })).items.map(i => i.id), [])
      assert.deepEqual((await kernel.rpcValue('market', 'browse', { input: { q: 'hostpkg' } })).items.map(i => i.id), ['com.example.hostpkg'])

      // rejections before any download/install
      assert.equal((await rpcError(kernel, 'market', 'install', { input: { id: 'com.example.hostpkg', sourceId: src.id } })).code, 'market/host-confirmation-required')
      assert.equal((await rpcError(kernel, 'market', 'install', { input: { id: 'com.example.tampered', sourceId: src.id } })).code, 'market/sha256-mismatch')
      assert.equal((await rpcError(kernel, 'market', 'install', { input: { id: 'com.example.unknown', sourceId: src.id } })).code, 'market/plugin-not-found')
      assert.equal(existsSync(path.join(dataRoot, 'files', 'plugins', 'com.example.hostpkg')), false)
      assert.equal(existsSync(path.join(dataRoot, 'files', 'plugins', 'com.example.tampered')), false)

      // install 1.0.0 through kernel-plugins
      const installed = await kernel.rpcValue('market', 'install', { input: { id: 'com.example.marketpkg', sourceId: src.id } })
      assert.equal(installed.installed.id, 'com.example.marketpkg')
      assert.equal(installed.installed.version, '1.0.0')
      assert.equal(installed.installed.sha256, pkgA.sha256)
      assert.equal(installed.installed.sourceId, src.id)
      assert.equal(installed.host, false)
      assert.equal(installed.restartRequired, false)
      assert.equal(existsSync(path.join(dataRoot, 'files', 'plugins', 'com.example.marketpkg', 'plugin.json')), true)
      const reg1 = readUnit(dshHome, 'mychat_plugins').tables.plugins[k('com.example.marketpkg')]
      assert.equal(reg1.source, 'v3')
      assert.equal(reg1.version, '1.0.0')
      assert.equal(reg1.origin.type, 'market')
      assert.equal(reg1.origin.ref, src.id)
      // mychat_market domain persisted (sources + installed)
      const marketDoc = readUnit(dshHome, 'mychat_market')
      assert.deepEqual(marketDoc.unit, { name: 'mychat_market', version: 1 })
      assert.equal(marketDoc.tables.sources[k(src.id)].kind, 'url')
      assert.equal(marketDoc.tables.sources[k(src.id)].url, `${base}/index.json`)
      assert.equal(typeof marketDoc.tables.sources[k(src.id)].lastFetchedAt, 'string')
      assert.equal(marketDoc.tables.installed[k('com.example.marketpkg')].version, '1.0.0')
      assert.equal(marketDoc.tables.installed[k('com.example.marketpkg')].sha256, pkgA.sha256)

      // duplicate install surfaces both layers' errors
      assert.equal((await rpcError(kernel, 'market', 'install', { input: { id: 'com.example.marketpkg', sourceId: src.id } })).code, 'market/already-installed')
      assert.equal((await rpcError(kernel, 'plugins', 'installFromZip', { input: { zipBase64: pkgA.zip.toString('base64') } })).code, 'plugins/already-installed')

      // index bumps to 1.1.0 → checkUpdates → update through the real updateFromZip
      state.indexMode = 'v2'
      await kernel.rpcValue('market', 'fetchIndex', { input: { sourceId: src.id } })
      const updates = await kernel.rpcValue('market', 'checkUpdates', {})
      assert.deepEqual(updates.errors.map(e => e.sourceId), [gone.id])
      assert.deepEqual(updates.updates.map(u => [u.id, u.installedVersion, u.latestVersion, u.sourceId]), [['com.example.marketpkg', '1.0.0', '1.1.0', src.id]])
      const browse2 = await kernel.rpcValue('market', 'browse', { input: {} })
      assert.equal(browse2.items.find(i => i.id === 'com.example.marketpkg').updateAvailable, true)
      assert.deepEqual(browse2.items.find(i => i.id === 'com.example.marketpkg').installed, { version: '1.0.0', enabled: true })
      const updated = await kernel.rpcValue('market', 'update', { input: { id: 'com.example.marketpkg', sourceId: src.id } })
      assert.equal(updated.installed.version, '1.1.0')
      assert.equal(updated.previousVersion, '1.0.0')
      assert.equal(updated.installed.sha256, pkgB.sha256)
      assert.equal(readUnit(dshHome, 'mychat_plugins').tables.plugins[k('com.example.marketpkg')].version, '1.1.0')
      assert.ok(readFileSync(path.join(dataRoot, 'files', 'plugins', 'com.example.marketpkg', 'plugin.json'), 'utf8').includes('"version": "1.1.0"'))
      assert.ok(readdirSync(path.join(dataRoot, 'files', 'plugins', '.trash')).some(n => n.startsWith('com.example.marketpkg-1.0.0-')))
      assert.deepEqual((await kernel.rpcValue('market', 'checkUpdates', {})).updates, [])
      assert.equal((await rpcError(kernel, 'market', 'update', { input: { id: 'com.example.marketpkg', sourceId: src.id } })).code, 'market/not-an-update')

      // listInstalled (market) reconciled against the plugins registry
      const marketInstalled = await kernel.rpcValue('market', 'listInstalled', {})
      assert.deepEqual(marketInstalled.map(r => [r.id, r.version, r.enabled]), [['com.example.marketpkg', '1.1.0', true]])
      // market setEnabled delegates to plugins
      assert.equal((await kernel.rpcValue('market', 'setEnabled', { id: 'com.example.marketpkg', enabled: false })).enabled, false)
      assert.equal(readUnit(dshHome, 'mychat_plugins').tables.plugins[k('com.example.marketpkg')].enabled, false)

      // uninstall through market removes registry + installed record + directory
      const removed = await kernel.rpcValue('market', 'uninstall', { input: { id: 'com.example.marketpkg', purgeData: true } })
      assert.equal(removed.uninstalled, true)
      assert.equal(removed.removedRecord, true)
      assert.equal(readUnit(dshHome, 'mychat_plugins').tables.plugins[k('com.example.marketpkg')], undefined)
      assert.equal(readUnit(dshHome, 'mychat_market').tables.installed[k('com.example.marketpkg')], undefined)
      assert.equal(existsSync(path.join(dataRoot, 'files', 'plugins', 'com.example.marketpkg')), false)
      assert.deepEqual(await kernel.rpcValue('market', 'listInstalled', {}), [])

      // removeSource drops the record
      const rm = await kernel.rpcValue('market', 'removeSource', { id: gone.id })
      assert.equal(rm.removed, true)
      assert.equal((await kernel.rpcValue('market', 'listSources', {})).length, 1)
    } finally {
      server.closeAllConnections?.()
      await new Promise(resolve => server.close(() => resolve()))
    }
  })

  test('D: restart on the same DSH_HOME — registry/market/KV persist; a missing host fragment is repaired at boot and the overlay compiles', async () => {
    const ID = 'com.example.persist'
    const sourcesBefore = (await kernel.rpcValue('market', 'listSources', {})).length
    const plugin = makeV3Plugin({ id: ID, version: '1.0.0', hostRowId: 'persist-kv', hostConfig: { store: 'ext_persist_kv' } })
    await kernel.rpcValue('plugins', 'installFromZip', { input: { zipBase64: plugin.zip.toString('base64'), expectedSha256: plugin.sha256, confirmHost: true } })
    await kernel.rpcValue('plugins', 'kvSet', { id: ID, key: 'persisted', value: 'yes' })
    await kernel.rpcValue('market', 'addSource', { input: { path: path.join(kernel.tempRoot, 'index.json') } })
    // real Rust reaction to configChanged: recompile the home overlay, then restart on the same DSH_HOME
    const compiledBeforeRestart = runOverlayCli(kernel.dshHome, kernel.tempRoot)
    assert.equal(compiledBeforeRestart.status, 0, compiledBeforeRestart.stderr)
    const previous = kernel
    await previous.stop()
    // simulated drift: the host overlay fragment disappears while the plugin stays enabled
    const fragmentPath = path.join(previous.dshHome, 'plugins-overlay', `${ID}.yml`)
    assert.equal(existsSync(fragmentPath), true)
    rmSync(fragmentPath)

    const next = new KernelHarness({ label: 'w6cr', generation: '2', readyTimeoutMs: 30_000 })
    try {
      rmSync(next.tempRoot, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    next.tempRoot = previous.tempRoot
    next.dshHome = previous.dshHome
    next.workspace = previous.workspace
    kernel = next
    await next.boot()
    await next.authenticate()
    assert.equal(String(next.ready.generation), '2')

    const listed = await next.rpcValue('plugins', 'listInstalled', {})
    assert.ok(listed.some(r => r.id === ID && r.version === '1.0.0' && r.host?.enabled === true), JSON.stringify(listed.map(r => [r.id, r.version])))
    assert.equal(await next.rpcValue('plugins', 'kvGet', { id: ID, key: 'persisted' }), 'yes')
    const sources = await next.rpcValue('market', 'listSources', {})
    assert.equal(sources.length, sourcesBefore + 1)
    assert.equal(sources.filter(source => source.kind === 'local').length, 1)
    // DSH actually mounted BOTH Host-half plugins from the compiled overlay (their apply() ran)
    const acmeLoaded = path.join(next.tempRoot, 'files', 'plugins', 'com.example.acme', 'host', 'LOADED.txt')
    const persistLoaded = path.join(next.tempRoot, 'files', 'plugins', ID, 'host', 'LOADED.txt')
    const waitLoaded = async file => {
      const started = Date.now()
      while (!existsSync(file)) {
        if (Date.now() - started > 6000) return false
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      return true
    }
    assert.equal(await waitLoaded(acmeLoaded), true, 'acme Host half was not loaded by DSH')
    assert.equal(await waitLoaded(persistLoaded), true, 'persist Host half was not loaded by DSH')
    assert.equal(readFileSync(acmeLoaded, 'utf8').trim(), 'loaded:acme-kv')
    assert.equal(readFileSync(persistLoaded, 'utf8').trim(), 'loaded:persist-kv')

    // boot reconcile rewrote the fragment with the same content the compiler accepts
    assert.equal(existsSync(fragmentPath), true)
    const hostEntryFwd = `${fwd(next.tempRoot)}/files/plugins/${ID}/host/lib/index.js`
    assert.ok(readFileSync(fragmentPath, 'utf8').includes(`name: ${hostEntryFwd}`))
    const compiled = runOverlayCli(next.dshHome, next.tempRoot)
    assert.equal(compiled.status, 0, compiled.stderr)
    const yaml = await import(YAML_MODULE)
    const rows = yaml.parse(readFileSync(path.join(next.dshHome, 'cordis.patch.yml'), 'utf8'))
    const inserts = rows.filter(row => Array.isArray(row.insert)).flatMap(row => row.insert)
    // every enabled Host-half plugin in the registry is present: acme (installed in A+B) + persist
    assert.deepEqual(inserts.find(row => row.id === 'persist-kv'), { id: 'persist-kv', name: hostEntryFwd, config: { store: 'ext_persist_kv' } })
    const acmeRow = inserts.find(row => row.id === 'acme-kv')
    assert.deepEqual(acmeRow, { id: 'acme-kv', name: `${fwd(next.tempRoot)}/files/plugins/com.example.acme/host/lib/index.js`, config: { store: 'ext_acme_kv', apiBase: 'https://v2.acme.example' } })
    // graceful stop of the second generation
    const stop = await next.stop()
    assert.equal(stop.graceful, true)
    assert.equal(stop.code, 0)
    kernel = null
    next.cleanup()
  })
})

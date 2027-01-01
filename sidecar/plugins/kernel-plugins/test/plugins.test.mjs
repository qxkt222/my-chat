// @mychat/kernel-plugins — unit + service tests (00-FREEZE FC-04, FR-PLUG-1/2/3, §5.1 #14/#31/#32, §5.2 #7).
// Pure tests import lib/pure.js directly (zero external deps). Service tests drive lib/service.js
// (yaml external → assembled kernel node_modules via ./_harness.mjs) over throw-away temp v6 roots,
// and compile the emitted plugins-overlay fragment with the real @mychat/kernel-overlay compiler.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildZip, crc32, dshModulesAvailable, filesToZipEntries, makeHarness, makeTables, v3PluginFiles, waitForKernel } from './_harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const pure = await import(pathToFileURL(path.join(here, '..', 'lib', 'pure.js')).href)

if (!dshModulesAvailable()) await waitForKernel(120_000)
const SKIP = dshModulesAvailable() ? false : 'assembled kernel missing (run `node scripts/assemble-kernel.mjs`)'
const harness = SKIP ? null : await makeHarness(['kernel-plugins', 'kernel-overlay'])
const serviceMod = harness ? await harness.load('@mychat/kernel-plugins/lib/service.js') : null
const overlayMod = harness ? await harness.load('@mychat/kernel-overlay/lib/internal.js') : null
test.after(() => harness?.cleanup())

const ID = 'com.example.acme'
const fwd = value => value.replace(/\\/g, '/').replace(/\/+$/g, '')

function zipOf(opts = {}, zipOpts = {}) {
  const { manifest, files } = v3PluginFiles(opts)
  return { manifest, files, zip: buildZip(filesToZipEntries(files, zipOpts)) }
}

function makeEnv(over = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mychat-w6c-plug-'))
  const dataRoot = path.join(root, 'v6')
  const dshHome = path.join(dataRoot, 'dsh-home')
  mkdirSync(dshHome, { recursive: true })
  const paths = serviceMod.resolvePluginPaths({ MYCHAT_DATA_ROOT: dataRoot, DSH_HOME: dshHome })
  const { tables } = makeTables(over)
  const events = []
  const base = new Date('2027-01-01T00:00:00.000Z').getTime()
  let tick = 0
  const clock = () => new Date(base + tick++ * 1000)
  const manager = serviceMod.createPluginManager({ paths, tables, clock, notify: (name, payload) => events.push({ name, payload }) })
  return {
    root,
    dataRoot,
    dshHome,
    paths,
    tables,
    events,
    manager,
    configEvents: () => events.filter(e => e.name === 'kernel.configChanged'),
    cleanup: () => {
      try {
        rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        /* best effort */
      }
    },
  }
}

async function expectCode(fn, code) {
  await assert.rejects(fn, (error) => {
    assert.equal(error?.code, code, `expected code ${code}, got ${error?.code}: ${error?.message}`)
    return true
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure tests
// ─────────────────────────────────────────────────────────────────────────────

test('pure: semver compare + satisfiesRange (comparators, ^, ~, ||, wildcard, prerelease)', () => {
  assert.equal(pure.compareVersions('1.2.0', '1.10.0'), -1)
  assert.equal(pure.compareVersions('1.2.0', '1.2.0'), 0)
  assert.equal(pure.compareVersions('2.0.0', '1.9.9'), 1)
  assert.equal(pure.compareVersions('1.0.0-alpha', '1.0.0'), -1)
  assert.equal(pure.compareVersions('1.0.0-alpha.1', '1.0.0-alpha.2'), -1)
  assert.equal(pure.compareVersions('1.0.0-alpha.10', '1.0.0-alpha.2'), 1)
  assert.equal(pure.compareVersions('1.0.0-beta', '1.0.0-alpha'), 1)
  assert.equal(pure.satisfiesRange('0.6.0', '>=0.6.0 <0.7.0'), true)
  assert.equal(pure.satisfiesRange('0.6.5', '>=0.6.0 <0.7.0'), true)
  assert.equal(pure.satisfiesRange('0.7.0', '>=0.6.0 <0.7.0'), false)
  assert.equal(pure.satisfiesRange('0.5.9', '>=0.6.0 <0.7.0'), false)
  assert.equal(pure.satisfiesRange('0.6.0', '^0.6.0'), true)
  assert.equal(pure.satisfiesRange('0.7.0', '^0.6.0'), false)
  assert.equal(pure.satisfiesRange('1.9.0', '^1.2.3'), true)
  assert.equal(pure.satisfiesRange('2.0.0', '^1.2.3'), false)
  assert.equal(pure.satisfiesRange('0.0.3', '^0.0.3'), true)
  assert.equal(pure.satisfiesRange('0.0.4', '^0.0.3'), false)
  assert.equal(pure.satisfiesRange('1.2.9', '~1.2.3'), true)
  assert.equal(pure.satisfiesRange('1.3.0', '~1.2.3'), false)
  assert.equal(pure.satisfiesRange('0.5.0', '>=0.6.0 <0.7.0 || >=0.5.0 <0.5.1'), true)
  assert.equal(pure.satisfiesRange('3.0.0', '*'), true)
  assert.equal(pure.satisfiesRange('0.6.0', 'not-a-range'), false)
  assert.equal(pure.isValidRange('>=0.6.0 <0.7.0'), true)
  assert.equal(pure.isValidRange('banana'), false)
})

test('pure: checkEngines enforces engines.mychat against the app version (0.6.0)', () => {
  assert.deepEqual(pure.checkEngines({ mychat: '>=0.6.0 <0.7.0', dsh: '0.4.0-rc.2' }), { ok: true })
  const unsatisfied = pure.checkEngines({ mychat: '>=0.7.0' })
  assert.equal(unsatisfied.ok, false)
  assert.equal(unsatisfied.code, 'plugins/engine-unsatisfied')
  assert.match(unsatisfied.message, /0\.7\.0/)
  assert.equal(pure.checkEngines({ mychat: '>=0.6.0', dsh: '' }).code, 'plugins/invalid-manifest')
  assert.equal(pure.checkEngines({}).code, 'plugins/invalid-manifest')
  assert.equal(pure.checkEngines(null).code, 'plugins/invalid-manifest')
  assert.equal(pure.checkEngines({ mychat: 1 }).code, 'plugins/invalid-manifest')
})

test('pure: capability tokens — v3 UI safe subset and Host vocabulary', () => {
  for (const token of ['ui:notify', 'ui:navigate', 'ui:palette', 'ui:command', 'ui:inspector', 'ui:statusbar', 'storage:kv', 'settings:kv', 'host:dialog', 'host:window', 'host:clipboard', 'host:opener', 'host:notify', 'net:fetch:https://api.example.com', 'net:fetch:https://api.example.com:8443', 'kernel:notes', 'kernel:notes.read', 'kernel:companion.read', 'kernel:skillStore']) {
    assert.equal(pure.isValidUiPermission(token), true, token)
  }
  for (const token of ['host:fs:appdata/notes', 'host:components', 'host:app', 'host:voice', 'host:backup', 'net:fetch:http://api.example.com', 'net:fetch:https://api.example.com/path', 'net:fetch:https://user:pw@api.example.com', 'kernel:nope', 'kernel:', 'storage:other', '', 42]) {
    assert.equal(pure.isValidUiPermission(token), false, String(token))
  }
  for (const token of ['tools:register', 'storage:domain', 'llm:provider', 'web:provider', 'schedule', 'fs:workspace', 'fs:appdata', 'process:spawn', 'credentials:use-ref', 'remote:expose', 'net:outbound:api.example.com', 'net:outbound:*.example.com,cdn.example.org']) {
    assert.equal(pure.isValidHostPermission(token), true, token)
  }
  for (const token of ['net:outbound:', 'net:outbound:bad domain', 'net:outbound:a..b', 'fs:both', 'tools:all', 'ui:notify', '']) {
    assert.equal(pure.isValidHostPermission(token), false, String(token))
  }
  const risks = pure.describePermissionRisks({ permissions: ['ui:notify', 'storage:kv', 'net:fetch:https://api.example.com'], host: { bundle: 'host', permissions: ['tools:register'] } })
  assert.deepEqual(risks.filter(r => r.tier === 'high').map(r => r.token), ['host.bundle', 'host:tools:register'])
  assert.equal(risks.find(r => r.token === 'ui:notify').tier, 'low')
  assert.equal(risks.find(r => r.token === 'net:fetch:https://api.example.com').tier, 'medium')
})

test('pure: path safety predicates reject traversal, absolute paths, drives, backslashes and control chars', () => {
  assert.equal(pure.isSafeRelativePath('ui/index.js'), true)
  assert.equal(pure.isSafeRelativePath('a/b/c.txt'), true)
  for (const bad of ['', '/abs', 'C:/win', '../up', 'a/../b', 'a//b', 'a\\b', 'a/\u0000b', 'a/', './a', 'x'.repeat(241)]) {
    assert.equal(pure.isSafeRelativePath(bad), false, JSON.stringify(bad))
  }
  assert.equal(pure.isSafeArchiveName('plugin.json'), true)
  assert.equal(pure.isSafeArchiveName('dir/'), true)
  assert.equal(pure.isSafeArchiveName('../evil'), false)
  assert.equal(pure.isSafeArchiveName('/etc/passwd'), false)
  assert.equal(pure.isSafeArchiveName('a/./b'), false)
  assert.equal(pure.isSafeArchiveName('a\\\\b'), false)
  assert.equal(pure.k('com.example.acme'), 'com_002Eexample_002Eacme')
  assert.equal(pure.k('a-b0'), 'a-b0')
  assert.equal(pure.k('a_b'), 'a_005Fb')
})

test('pure: validatePluginManifest accepts a full v3 manifest with UI + Host half', () => {
  const { files } = v3PluginFiles()
  const raw = JSON.parse(files.get('plugin.json').toString('utf8'))
  const manifest = pure.validatePluginManifest(raw, files)
  assert.equal(manifest.schemaVersion, 3)
  assert.equal(manifest.id, ID)
  assert.equal(manifest.version, '1.2.0')
  assert.equal(manifest.ui.entry, 'ui/index.js')
  assert.equal(manifest.ui.contributes.panels.length, 1)
  assert.equal(manifest.ui.contributes.panels[0].id, 'acme-main')
  assert.deepEqual(manifest.host, { bundle: 'host', permissions: ['tools:register', 'storage:domain'] })
  assert.deepEqual(manifest.permissions, ['ui:notify', 'storage:kv', 'kernel:notes.read'])
})

test('pure: validatePluginManifest rejects malformed / reserved / over-limit manifests with stable codes', () => {
  const base = () => {
    const { files } = v3PluginFiles()
    return { files, raw: JSON.parse(files.get('plugin.json').toString('utf8')) }
  }
  const cases = [
    ['schemaVersion 2', raw => { raw.schemaVersion = 2 }, 'plugins/invalid-manifest'],
    ['uppercase id', raw => { raw.id = 'Com.Example.Acme' }, 'plugins/invalid-manifest'],
    ['id too long', raw => { raw.id = 'a' + 'b'.repeat(47) + '.' + 'c'.repeat(24) }, 'plugins/invalid-manifest'],
    ['builtin panel id', raw => { raw.id = 'notes' }, 'plugins/reserved-id'],
    ['reserved namespace', raw => { raw.id = 'market' }, 'plugins/reserved-id'],
    ['bad semver', raw => { raw.version = '1.2' }, 'plugins/invalid-manifest'],
    ['missing name', raw => { delete raw.name }, 'plugins/invalid-manifest'],
    ['name too long', raw => { raw.name = 'x'.repeat(81) }, 'plugins/invalid-manifest'],
    ['description too long', raw => { raw.description = 'x'.repeat(501) }, 'plugins/invalid-manifest'],
    ['http homepage', raw => { raw.homepage = 'http://example.com' }, 'plugins/invalid-manifest'],
    ['icon too large', raw => { raw.icon = 'data:image/svg+xml;base64,' + 'A'.repeat(17000) }, 'plugins/invalid-manifest'],
    ['bad icon', raw => { raw.icon = 'https://example.com/icon.png' }, 'plugins/invalid-manifest'],
    ['engines missing', raw => { delete raw.engines }, 'plugins/invalid-manifest'],
    ['unknown ui permission', raw => { raw.permissions = ['ui:notify', 'host:voice'] }, 'plugins/invalid-permission'],
    ['bad kernel ns', raw => { raw.permissions = ['kernel:nonexistent'] }, 'plugins/invalid-permission'],
    ['permissions missing', raw => { delete raw.permissions }, 'plugins/invalid-manifest'],
    ['ui entry outside ui/', raw => { raw.ui.entry = 'index.js' }, 'plugins/invalid-manifest'],
    ['ui entry missing file', raw => { raw.ui.entry = 'ui/missing.js' }, 'plugins/invalid-manifest'],
    ['ui entry not esm', raw => { raw.ui.entry = 'ui/index.ts' }, 'plugins/invalid-manifest'],
    ['unknown contributes key', raw => { raw.ui.contributes.extra = 1 }, 'plugins/invalid-manifest'],
    ['panel shadows builtin', raw => { raw.ui.contributes.panels = [{ id: 'chat', title: 'x' }] }, 'plugins/reserved-id'],
    ['host bundle not host/', raw => { raw.host.bundle = 'other' }, 'plugins/invalid-manifest'],
    ['host permission unknown', raw => { raw.host.permissions = ['fs:everything'] }, 'plugins/invalid-permission'],
    ['host package missing', raw => { raw.host = { bundle: 'host', permissions: [] } }, 'plugins/invalid-manifest'],
  ]
  for (const [label, mutate, code] of cases) {
    const { files, raw } = base()
    mutate(raw)
    if (label === 'host package missing') files.delete('host/package.json')
    assert.throws(() => pure.validatePluginManifest(raw, files), error => {
      assert.equal(error.code, code, `${label}: expected ${code}, got ${error.code} (${error.message})`)
      return true
    }, label)
  }
})

test('pure: validateHostPackageJson resolves the entry module (exports / main / default index.js) and rejects traversal', () => {
  const base = { name: 'mychat-plugin-acme-host', version: '1.2.0', dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' } } }
  assert.deepEqual(pure.validateHostPackageJson({ ...base, main: 'lib/index.js' }), { name: 'mychat-plugin-acme-host', version: '1.2.0', patchPath: 'host/cordis.patch.yml', entryRel: 'lib/index.js' })
  assert.equal(pure.validateHostPackageJson({ ...base, main: './dist/main.mjs' }).entryRel, 'dist/main.mjs')
  assert.equal(pure.validateHostPackageJson({ ...base, exports: './esm/index.js', main: 'ignored.js' }).entryRel, 'esm/index.js')
  assert.equal(pure.validateHostPackageJson({ ...base, exports: { '.': { import: './esm/index.js', default: './cjs/index.js' } } }).entryRel, 'esm/index.js')
  assert.equal(pure.validateHostPackageJson({ ...base, exports: { import: './esm/index.js' } }).entryRel, 'esm/index.js')
  assert.equal(pure.validateHostPackageJson({ ...base, exports: { './package.json': './package.json', '.': { default: './lib/index.js' } } }).entryRel, 'lib/index.js')
  assert.equal(pure.validateHostPackageJson({ ...base }).entryRel, 'index.js')
  for (const bad of ['../escape.js', '/abs.js', 'lib/index.ts', 'C:/x.js', '']) {
    assert.throws(() => pure.validateHostPackageJson({ ...base, main: bad }), e => e.code === 'plugins/invalid-host-bundle', bad)
  }
  assert.throws(() => pure.validateHostPackageJson({ ...base, dsh: { bundle: { patch: '../x.yml' } } }), e => e.code === 'plugins/invalid-host-bundle')
})

test('pure: ZIP reader/extractor round-trips store + deflate entries and strips a single top folder', () => {
  const { files } = v3PluginFiles()
  for (const deflate of [false, true]) {
    const zip = buildZip(filesToZipEntries(files, { deflate }))
    const archive = pure.extractPluginArchive(zip)
    assert.equal(archive.files.size, files.size)
    for (const [name, data] of files) assert.deepEqual(archive.files.get(name), data, `${name} (deflate=${deflate})`)
    assert.equal(archive.prefix, '')
  }
  const prefixed = buildZip(filesToZipEntries(files, { prefix: 'com.example.acme/', deflate: true }))
  const archive = pure.extractPluginArchive(prefixed)
  assert.equal(archive.prefix, 'com.example.acme/')
  assert.deepEqual([...archive.files.keys()].sort(), [...files.keys()].sort())
})

test('pure: ZIP reader rejects traversal, symlink, encrypted, duplicate, oversized and unknown-layout archives', () => {
  const base = [{ name: 'plugin.json', data: '{}' }]
  assert.throws(() => pure.extractPluginArchive(buildZip([...base, { name: '../evil.txt', data: 'x' }])), e => e.code === 'plugins/unsafe-path')
  assert.throws(() => pure.extractPluginArchive(buildZip([...base, { name: '/abs.txt', data: 'x' }])), e => e.code === 'plugins/unsafe-path')
  assert.throws(() => pure.extractPluginArchive(buildZip([...base, { name: 'ui/link', data: 'target', unixMode: 0o120777 }])), e => e.code === 'plugins/unsafe-path')
  assert.throws(() => pure.extractPluginArchive(buildZip([...base, { name: 'ui/a.js', data: 'x', flags: 0x0801 }])), e => e.code === 'plugins/invalid-zip')
  assert.throws(() => pure.extractPluginArchive(buildZip([...base, { name: 'ui/a.js', data: 'x' }, { name: 'ui/a.js', data: 'y' }])), e => e.code === 'plugins/invalid-zip')
  assert.throws(() => pure.extractPluginArchive(buildZip([...base, { name: 'bin/a.exe', data: 'MZ' }])), e => e.code === 'plugins/invalid-layout')
  assert.throws(() => pure.extractPluginArchive(buildZip([{ name: 'readme.txt', data: 'no manifest' }])), e => e.code === 'plugins/invalid-layout')
  assert.throws(() => pure.extractPluginArchive(buildZip([{ name: 'a/plugin.json', data: '{}' }, { name: 'b/plugin.json', data: '{}' }])), e => e.code === 'plugins/invalid-layout')
  assert.throws(() => pure.extractPluginArchive(buildZip([...base, { name: 'ui/x.js', data: 'x', method: 12 }])), e => e.code === 'plugins/zip-unsupported')
  assert.throws(() => pure.extractPluginArchive(buildZip([...base, { name: 'ui/x.js', data: 'x', raw: { uncompressedSize: 0xffffffff } }])), e => e.code === 'plugins/zip-unsupported')
  assert.throws(() => pure.readZipDirectory(Buffer.alloc(pure.MAX_ZIP_BYTES + 1)), e => e.code === 'plugins/zip-too-large')
  const many = [{ name: 'plugin.json', data: '{}' }]
  for (let i = 0; i < pure.MAX_FILES; i += 1) many.push({ name: `assets/f${i}.txt`, data: '' })
  assert.throws(() => pure.extractPluginArchive(buildZip(many)), e => e.code === 'plugins/too-many-files')
  const huge = buildZip([{ name: 'plugin.json', data: '{}' }, { name: 'assets/zeros.bin', data: Buffer.alloc(51 * 1024 * 1024), deflate: true }])
  assert.ok(huge.length < 1024 * 1024, 'deflate bomb is small on disk')
  assert.throws(() => pure.extractPluginArchive(huge), e => e.code === 'plugins/extracted-too-large')
})

test('pure: ZIP extraction verifies CRC-32 and declared size', () => {
  const zip = buildZip([{ name: 'plugin.json', data: '{"a":1}' }])
  const entry = pure.readZipDirectory(zip)[0]
  assert.equal(pure.readZipFile(zip, entry).toString('utf8'), '{"a":1}')
  const badCrc = buildZip([{ name: 'plugin.json', data: '{"a":1}', raw: { crc: 0xdeadbeef } }])
  assert.throws(() => pure.readZipFile(badCrc, pure.readZipDirectory(badCrc)[0]), e => e.code === 'plugins/zip-corrupt')
  const badSize = buildZip([{ name: 'plugin.json', data: '{"a":1}', raw: { uncompressedSize: 99 } }])
  assert.throws(() => pure.readZipFile(badSize, pure.readZipDirectory(badSize)[0]), e => e.code === 'plugins/zip-corrupt')
  assert.throws(() => pure.readZipDirectory(Buffer.from('not a zip at all, definitely not')), e => e.code === 'plugins/invalid-zip')
  assert.equal(crc32(Buffer.from('hello')), deflateCrc32(Buffer.from('hello')))
})
function deflateCrc32(buf) {
  // reference CRC-32 (zlib) via the deflate round-trip module to cross-check the table implementation
  let crc = -1
  for (const byte of buf) {
    crc ^= byte
    for (let i = 0; i < 8; i += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
  }
  return (crc ^ -1) >>> 0
}

test('pure: KV quota (1MB per plugin, 64KB per value), key validation and quota math', () => {
  const small = pure.applyKvQuota({}, 'greeting', 'hello')
  assert.deepEqual(small.entries, { greeting: 'hello' })
  assert.equal(small.bytes, Buffer.byteLength('{"greeting":"hello"}', 'utf8'))
  const big = 'x'.repeat(64 * 1024 + 1)
  assert.throws(() => pure.applyKvQuota({}, 'big', big), e => e.code === 'plugins/storage-quota-exceeded')
  assert.equal(pure.applyKvQuota({}, 'edge', 'x'.repeat(64 * 1024)).bytes, Buffer.byteLength('{"edge":"'.concat('x'.repeat(64 * 1024), '"}'), 'utf8'))
  // 1MB quota: 16 values of 64KB overflow the JSON envelope (16 × 65536 > 1,048,576)
  let entries = {}
  let threw = false
  for (let i = 0; i < 20; i += 1) {
    try {
      entries = pure.applyKvQuota(entries, `k${i}`, 'y'.repeat(64 * 1000)).entries
    } catch (error) {
      assert.equal(error.code, 'plugins/storage-quota-exceeded')
      threw = true
      break
    }
  }
  assert.equal(threw, true, 'quota exceeded before 20 × 64KB')
  assert.ok(pure.kvQuotaBytes(entries) <= pure.KV_QUOTA_BYTES)
  assert.throws(() => pure.applyKvQuota({}, '', 'v'), e => e.code === 'plugins/invalid-argument')
  assert.throws(() => pure.applyKvQuota({}, 'k', 42), e => e.code === 'plugins/invalid-argument')
  assert.equal(pure.KV_QUOTA_BYTES, 1024 * 1024)
})

test('pure: audit records validate actions and trim oldest beyond the ring limit', () => {
  const now = () => new Date('2027-01-01T00:00:00.000Z')
  const record = pure.buildAuditRecord({ pluginId: 'script:s1', action: 'permission-deny', detail: { capability: 'http' }, actor: 'system' }, now)
  assert.match(record.id, /^pa-\d{14}-[0-9a-f]{10}$/)
  assert.equal(record.ts, '2027-01-01T00:00:00.000Z')
  assert.equal(record.actor, 'system')
  assert.deepEqual(record.detail, { capability: 'http' })
  assert.throws(() => pure.buildAuditRecord({ pluginId: 'x', action: 'explode' }, now), e => e.code === 'plugins/invalid-argument')
  assert.throws(() => pure.buildAuditRecord({ pluginId: '', action: 'install' }, now), e => e.code === 'plugins/invalid-argument')
  const rows = []
  for (let i = 0; i < 12; i += 1) {
    const rec = { id: `r${String(i).padStart(2, '0')}`, ts: `2027-01-01T00:00:${String(i).padStart(2, '0')}.000Z`, pluginId: 'p', action: 'install', detail: {}, actor: 'user' }
    rows.push({ key: pure.k(rec.id), value: rec })
  }
  rows.push({ key: pure.k('script-1'), value: { id: 'script-1', ts: '2026-12-31T23:59:59.000Z', pluginId: 'script:x', action: 'permission-deny' } })
  const trim = pure.auditKeysToTrim(rows, 10)
  assert.equal(trim.length, 3)
  assert.deepEqual(trim, [pure.k('script-1'), pure.k('r00'), pure.k('r01')])
  assert.deepEqual(pure.auditKeysToTrim(rows.slice(0, 5), 10), [])
  const state = pure.buildPluginStateFile([
    { id: 'a', source: 'v3', version: '1.0.0', enabled: true, host: { present: true, enabled: true }, updatedAt: 't1' },
    { id: 'b', source: 'v3', version: '2.0.0', enabled: false, host: null, updatedAt: 't2' },
    { id: 'legacy', source: 'user-v2', enabled: true, manifest: {}, entry: 'index.js', dir: 'plugins/legacy', permissions: [], legacy: {} },
  ])
  assert.deepEqual(state, { version: 1, plugins: { a: { enabled: true, hostEnabled: true, version: '1.0.0', updatedAt: 't1' }, b: { enabled: false, hostEnabled: false, version: '2.0.0', updatedAt: 't2' } } })
})

// ─────────────────────────────────────────────────────────────────────────────
// Service tests (temp v6 roots, fake tables, real kernel-overlay compiler)
// ─────────────────────────────────────────────────────────────────────────────

test('service: install a synthetic v3 zip (UI half + KV/storage Host half) end-to-end', { skip: SKIP }, async () => {
  const env = makeEnv()
  try {
    const { zip } = zipOf()
    const result = await env.manager.installFromZip({ zipBase64: zip.toString('base64'), confirmHost: true, origin: { type: 'local', ref: 'acme-1.2.0.zip' } })
    assert.equal(result.id, ID)
    assert.equal(result.version, '1.2.0')
    assert.equal(result.source, 'v3')
    assert.equal(result.format, 'v3')
    assert.equal(result.enabled, true)
    assert.equal(result.sha256, pure.sha256Hex(zip))
    assert.equal(result.sizeBytes, zip.length)
    assert.equal(result.entry, 'ui/index.js')
    assert.equal(result.dir, `plugins/${ID}`)
    assert.deepEqual(result.permissions, ['ui:notify', 'storage:kv', 'kernel:notes.read'])
    assert.equal(result.host.present, true)
    assert.equal(result.host.enabled, true)
    assert.deepEqual(result.host.permissions, ['tools:register', 'storage:domain'])
    assert.deepEqual(result.host.rows, ['acme-tools'])
    assert.equal(result.host.entry, 'host/lib/index.js')
    assert.equal(result.restartRequired, true)
    assert.deepEqual(env.events.filter(e => e.name === 'kernel.configChanged'), [{ name: 'kernel.configChanged', payload: { reason: 'plugins' } }])

    // files land in <v6>/files/plugins/<id>/ and staging is cleaned up
    const dir = path.join(env.paths.pluginsRoot, ID)
    assert.equal(readFileSync(path.join(dir, 'plugin.json'), 'utf8').includes('"schemaVersion": 3'), true)
    assert.equal(readFileSync(path.join(dir, 'ui', 'index.js'), 'utf8').includes('com.example.acme'), true)
    assert.equal(existsSync(path.join(dir, 'host', 'cordis.patch.yml')), true)
    assert.equal(existsSync(path.join(env.paths.stagingDir, ID)), false)

    // registry row stored under k(id) with the raw (non-normalized) source marker
    const stored = env.tables.plugins.get(pure.k(ID))
    assert.equal(stored.source, 'v3')
    assert.equal(stored.version, '1.2.0')
    // plugin_state.json snapshot
    const state = JSON.parse(readFileSync(env.paths.stateFile, 'utf8'))
    assert.deepEqual(state, { version: 1, plugins: { [ID]: { enabled: true, hostEnabled: true, version: '1.2.0', updatedAt: stored.updatedAt } } })

    // audit row appended (install)
    const auditEntries = [...env.tables.audit.entries()]
    assert.equal(auditEntries.length, 1)
    const auditRecord = auditEntries[0][1]
    assert.equal(auditRecord.pluginId, ID)
    assert.equal(auditRecord.action, 'install')
    assert.equal(auditRecord.actor, 'user')
    assert.equal(auditRecord.detail.version, '1.2.0')
    assert.equal(auditRecord.detail.host, true)
    assert.equal(auditRecord.detail.sha256, result.sha256)

    // Host half → $DSH_HOME/plugins-overlay/<id>.yml
    const fragmentPath = path.join(env.dshHome, 'plugins-overlay', `${ID}.yml`)
    assert.equal(existsSync(fragmentPath), true)
    const fragmentText = readFileSync(fragmentPath, 'utf8')
    assert.match(fragmentText, /^# my-chat plugins-overlay fragment \(com\.example\.acme\)/)
    const hostEntry = `${fwd(env.dataRoot)}/files/plugins/${ID}/host/lib/index.js`
    assert.ok(fragmentText.includes(`name: ${hostEntry}`), fragmentText)

    // …and the real W5-A overlay compiler turns it into an insert row (FR-PLUG-2 alignment)
    const compiled = overlayMod.compileOverlay({ models: null, mcp: null, pluginFragments: [{ id: ID, text: fragmentText }], dataRoot: env.dataRoot, env: {} })
    assert.deepEqual(compiled.warnings, [])
    assert.equal(compiled.summary.pluginInserts, 1)
    const insert = compiled.rows.find(row => Array.isArray(row.insert))
    assert.deepEqual(insert.insert, [{ id: 'acme-tools', name: hostEntry, config: { apiBase: 'https://api.acme.example', store: 'ext_acme_kv' } }])
    assert.ok(compiled.yaml.includes('acme-tools'))
    assert.ok(compiled.yaml.includes(hostEntry))
  } finally {
    env.cleanup()
  }
})

test('service: inspectZip reports manifest/sha256/risks without writing anything; confirmHost is mandatory for Host half', { skip: SKIP }, async () => {
  const env = makeEnv()
  try {
    const { zip } = zipOf({ hostPermissions: ['storage:domain'] })
    const inspected = await env.manager.inspectZip({ zipBase64: zip.toString('base64') })
    assert.equal(inspected.id, ID)
    assert.equal(inspected.sha256, pure.sha256Hex(zip))
    assert.equal(inspected.engineSatisfied, true)
    assert.equal(inspected.host.present, true)
    assert.deepEqual(inspected.host.permissions, ['storage:domain'])
    assert.deepEqual(inspected.host.rows, ['acme-tools'])
    assert.ok(inspected.risks.some(r => r.tier === 'high' && r.token === 'host.bundle'))
    assert.equal(existsSync(env.paths.pluginsRoot), false, 'inspect must not create plugin directories')
    assert.equal(env.tables.plugins.map.size, 0)
    assert.equal(env.events.length, 0)

    await expectCode(() => env.manager.installFromZip({ zipBase64: zip.toString('base64') }), 'plugins/host-confirmation-required')
    assert.equal(existsSync(path.join(env.paths.pluginsRoot, ID)), false)
    assert.equal(env.tables.plugins.map.size, 0)
    assert.equal(existsSync(path.join(env.dshHome, 'plugins-overlay')), false)
    assert.equal(env.events.length, 0)
    assert.equal(env.tables.audit.map.size, 0)
  } finally {
    env.cleanup()
  }
})

test('service: sha256, engines, zip validity and duplicate install rejections happen before any write', { skip: SKIP }, async () => {
  const env = makeEnv()
  try {
    const { zip } = zipOf()
    await expectCode(() => env.manager.installFromZip({ zipBase64: zip.toString('base64'), expectedSha256: '0'.repeat(64) }), 'plugins/sha256-mismatch')
    const ok = await env.manager.installFromZip({ zipBase64: zip.toString('base64'), expectedSha256: pure.sha256Hex(zip), confirmHost: true, origin: { type: 'market', ref: 'src-1' } })
    assert.equal(ok.version, '1.2.0')
    await expectCode(() => env.manager.installFromZip({ zipBase64: zip.toString('base64'), confirmHost: true }), 'plugins/already-installed')
    await expectCode(() => env.manager.installFromZip({ zipBase64: Buffer.from('garbage').toString('base64') }), 'plugins/invalid-zip')
    await expectCode(() => env.manager.installFromZip({}), 'plugins/invalid-argument')
    await expectCode(() => env.manager.installFromZip({ zipBase64: zip.toString('base64'), zipPath: 'x.zip' }), 'plugins/invalid-argument')
    await expectCode(() => env.manager.installFromZip({ zipPath: path.join(env.root, 'missing.zip') }), 'plugins/zip-not-found')
    const oldZip = zipOf({ id: 'com.example.old', engines: { mychat: '>=0.5.0 <0.6.0' } }).zip
    await expectCode(() => env.manager.installFromZip({ zipBase64: oldZip.toString('base64'), confirmHost: true }), 'plugins/engine-unsatisfied')
    // zipPath variant installs too
    const zipFile = path.join(env.root, 'kvonly.zip')
    const kvOnly = zipOf({ id: 'com.example.kvonly', version: '0.3.0', hostPermissions: ['storage:domain'], ui: false })
    const kvZip = buildZip(filesToZipEntries(kvOnly.files))
    writeFileSync(zipFile, kvZip)
    const installed = await env.manager.installFromZip({ zipPath: zipFile, confirmHost: true })
    assert.equal(installed.id, 'com.example.kvonly')
    assert.equal(installed.host.permissions[0], 'storage:domain')
    assert.equal(env.configEvents().length, 2)
    // no staging / failed-install residue
    const stagingLeft = existsSync(env.paths.stagingDir) ? readdirSync(env.paths.stagingDir) : []
    assert.deepEqual(stagingLeft, [])
  } finally {
    env.cleanup()
  }
})

test('service: UI-only plugin installs without overlay fragment or configChanged; enable/disable toggle records audit', { skip: SKIP }, async () => {
  const env = makeEnv()
  try {
    const zip = zipOf({ id: 'com.example.uionly', host: false, permissions: ['ui:navigate'] }).zip
    const record = await env.manager.installFromZip({ zipBase64: zip.toString('base64') })
    assert.equal(record.host, null)
    assert.equal(record.entry, 'ui/index.js')
    assert.equal(record.restartRequired, false)
    assert.equal(env.configEvents().length, 0)
    assert.equal(existsSync(path.join(env.dshHome, 'plugins-overlay', 'com.example.uionly.yml')), false)
    await expectCode(() => env.manager.setHostEnabled('com.example.uionly', true), 'plugins/no-host-half')
    const disabled = await env.manager.setEnabled('com.example.uionly', false)
    assert.equal(disabled.enabled, false)
    const enabled = await env.manager.setEnabled('com.example.uionly', true)
    assert.equal(enabled.enabled, true)
    const audit = await env.manager.listAudit({ pluginId: 'com.example.uionly' })
    assert.deepEqual(audit.map(r => r.action), ['enable', 'disable', 'install'])
    const state = JSON.parse(readFileSync(env.paths.stateFile, 'utf8'))
    assert.equal(state.plugins['com.example.uionly'].enabled, true)
  } finally {
    env.cleanup()
  }
})

test('service: setHostEnabled writes/removes the fragment and repairOverlay reconciles drift', { skip: SKIP }, async () => {
  const env = makeEnv()
  try {
    const { zip } = zipOf()
    await env.manager.installFromZip({ zipBase64: zip.toString('base64'), confirmHost: true })
    const fragmentPath = path.join(env.dshHome, 'plugins-overlay', `${ID}.yml`)
    const before = env.configEvents().length
    const off = await env.manager.setHostEnabled(ID, false)
    assert.equal(off.host.enabled, false)
    assert.equal(off.restartRequired, true)
    assert.equal(existsSync(fragmentPath), false)
    assert.equal(env.configEvents().length, before + 1)
    const on = await env.manager.setHostEnabled(ID, true)
    assert.equal(on.host.enabled, true)
    assert.equal(existsSync(fragmentPath), true)
    assert.equal(env.configEvents().length, before + 2)

    // drift: fragment deleted while enabled → repair restores it (no configChanged at repair)
    rmSync(fragmentPath)
    const repaired = await env.manager.repairOverlay()
    assert.deepEqual(repaired.written, [ID])
    assert.deepEqual(repaired.removed, [])
    assert.deepEqual(repaired.warnings, [])
    assert.equal(existsSync(fragmentPath), true)
    const eventsAfterRepair = env.configEvents().length
    const again = await env.manager.repairOverlay()
    assert.deepEqual(again.written, [])
    assert.deepEqual(again.unchanged, [ID])
    assert.equal(env.configEvents().length, eventsAfterRepair)

    // stray fragments (unknown id / disabled host) are removed
    writeFileSync(path.join(env.dshHome, 'plugins-overlay', 'com.example.ghost.yml'), '- id: ghost\n  name: x\n')
    await env.manager.setHostEnabled(ID, false)
    writeFileSync(path.join(env.dshHome, 'plugins-overlay', 'stale.yml'), '- id: stale\n  name: x\n')
    const cleaned = await env.manager.repairOverlay()
    assert.deepEqual(cleaned.removed.sort(), ['com.example.ghost', 'stale'])
    assert.deepEqual(readdirSync(path.join(env.dshHome, 'plugins-overlay')), [])
  } finally {
    env.cleanup()
  }
})

test('service: invalid Host bundles are rejected at install time (bad rows, reserved id, missing patch)', { skip: SKIP }, async () => {
  const env = makeEnv()
  try {
    const cases = [
      ['reserved row id', { hostRowId: 'kernel-chat' }, 'plugins/invalid-host-bundle'],
      ['reserved prefix', { hostRowId: 'tool-evil' }, 'plugins/invalid-host-bundle'],
      ['bad row id', { hostRowId: '1bad' }, 'plugins/invalid-host-bundle'],
    ]
    for (const [label, opts, code] of cases) {
      const { files } = v3PluginFiles(opts)
      const zip = buildZip(filesToZipEntries(files))
      await expectCode(() => env.manager.installFromZip({ zipBase64: zip.toString('base64'), confirmHost: true }), code)
      void label
    }
    const { files } = v3PluginFiles({ id: 'com.example.nopatch' })
    files.delete('host/cordis.patch.yml')
    await expectCode(() => env.manager.installFromZip({ zipBase64: buildZip(filesToZipEntries(files)).toString('base64'), confirmHost: true }), 'plugins/invalid-host-bundle')
    const { files: files2 } = v3PluginFiles({ id: 'com.example.badpkg' })
    files2.set('host/package.json', Buffer.from(JSON.stringify({ name: 'x', version: '1.0.0' }), 'utf8'))
    await expectCode(() => env.manager.installFromZip({ zipBase64: buildZip(filesToZipEntries(files2)).toString('base64'), confirmHost: true }), 'plugins/invalid-host-bundle')
    const { files: files3 } = v3PluginFiles({ id: 'com.example.badrow' })
    files3.set('host/cordis.patch.yml', Buffer.from('- id: ok-row\n  name: x\n  group: true\n', 'utf8'))
    await expectCode(() => env.manager.installFromZip({ zipBase64: buildZip(filesToZipEntries(files3)).toString('base64'), confirmHost: true }), 'plugins/invalid-host-bundle')
    assert.equal(env.tables.plugins.map.size, 0)
    assert.equal(env.tables.audit.map.size, 0)
    assert.equal(env.events.length, 0)
  } finally {
    env.cleanup()
  }
})

test('service: updateFromZip swaps versions, backs up the old dir to .trash, rewrites fragment and audits update', { skip: SKIP }, async () => {
  const env = makeEnv()
  try {
    const v1 = zipOf({ version: '1.2.0' }).zip
    const installed = await env.manager.installFromZip({ zipBase64: v1.toString('base64'), confirmHost: true })
    const v2opts = { version: '1.3.0', hostConfig: { apiBase: 'https://v2.acme.example', store: 'ext_acme_kv' } }
    const v2 = zipOf(v2opts).zip
    await expectCode(() => env.manager.updateFromZip({ zipBase64: v1.toString('base64'), confirmHost: true }), 'plugins/not-an-update')
    const updated = await env.manager.updateFromZip({ zipBase64: v2.toString('base64'), confirmHost: true, actor: 'user' })
    assert.equal(updated.version, '1.3.0')
    assert.equal(updated.previousVersion, '1.2.0')
    assert.equal(updated.previousSha256, installed.sha256)
    assert.equal(updated.sha256, pure.sha256Hex(v2))
    assert.equal(updated.installedAt, installed.installedAt)
    assert.equal(updated.restartRequired, true)
    assert.equal(updated.hostChanged, false)
    const dir = path.join(env.paths.pluginsRoot, ID)
    assert.ok(readFileSync(path.join(dir, 'plugin.json'), 'utf8').includes('"version": "1.3.0"'))
    assert.ok(readFileSync(path.join(dir, 'host', 'cordis.patch.yml'), 'utf8').includes('https://v2.acme.example'))
    const trashed = readdirSync(env.paths.trashDir).filter(n => n.startsWith(`${ID}-1.2.0-`))
    assert.equal(trashed.length, 1)
    assert.ok(readFileSync(path.join(env.paths.trashDir, trashed[0], 'host', 'cordis.patch.yml'), 'utf8').includes('https://api.acme.example'))
    const fragmentText = readFileSync(path.join(env.dshHome, 'plugins-overlay', `${ID}.yml`), 'utf8')
    assert.ok(fragmentText.includes('https://v2.acme.example'))
    assert.equal(fragmentText.includes('https://api.acme.example'), false)
    const compiled = overlayMod.compileOverlay({ models: null, mcp: null, pluginFragments: [{ id: ID, text: fragmentText }], dataRoot: env.dataRoot, env: {} })
    assert.equal(compiled.summary.pluginInserts, 1)
    assert.deepEqual(compiled.warnings, [])
    const audit = await env.manager.listAudit({ pluginId: ID })
    assert.deepEqual(audit.map(r => r.action), ['update', 'install'])
    assert.deepEqual(audit[0].detail.from, '1.2.0')
    assert.deepEqual(audit[0].detail.to, '1.3.0')
    // update of a plugin that is not installed
    const other = zipOf({ id: 'com.example.other', version: '1.0.0' }).zip
    await expectCode(() => env.manager.updateFromZip({ zipBase64: other.toString('base64'), confirmHost: true }), 'plugins/not-found')
  } finally {
    env.cleanup()
  }
})

test('service: failed update rolls back the directory, fragment and registry record', { skip: SKIP }, async () => {
  let failPut = false
  const env = makeEnv({ hooks: { plugins: { beforePut: () => { if (failPut) throw new Error('simulated disk full') } } } })
  try {
    const v1 = zipOf({ version: '1.2.0' }).zip
    await env.manager.installFromZip({ zipBase64: v1.toString('base64'), confirmHost: true })
    const fragmentPath = path.join(env.dshHome, 'plugins-overlay', `${ID}.yml`)
    const oldFragment = readFileSync(fragmentPath, 'utf8')
    const oldRecord = env.tables.plugins.get(pure.k(ID))
    const v2 = zipOf({ version: '1.3.0', hostConfig: { apiBase: 'https://v2.acme.example', store: 'ext_acme_kv' } }).zip
    failPut = true
    await assert.rejects(() => env.manager.updateFromZip({ zipBase64: v2.toString('base64'), confirmHost: true }), /simulated disk full/)
    assert.deepEqual(env.tables.plugins.get(pure.k(ID)), oldRecord)
    const dir = path.join(env.paths.pluginsRoot, ID)
    assert.ok(readFileSync(path.join(dir, 'plugin.json'), 'utf8').includes('"version": "1.2.0"'), 'old directory restored')
    assert.ok(readFileSync(path.join(dir, 'host', 'cordis.patch.yml'), 'utf8').includes('https://api.acme.example'))
    assert.equal(readFileSync(fragmentPath, 'utf8'), oldFragment, 'old fragment restored')
    assert.deepEqual(existsSync(env.paths.stagingDir) ? readdirSync(env.paths.stagingDir) : [], [])
    const audits = [...env.tables.audit.entries()].map(([, v]) => v.action)
    assert.deepEqual(audits, ['install'])
  } finally {
    env.cleanup()
  }
})

test('service: update that drops the Host half removes the fragment and requests a restart; adding one requires confirmHost', { skip: SKIP }, async () => {
  const env = makeEnv()
  try {
    const v1 = zipOf({ id: 'com.example.nohost', version: '1.0.0', host: true }).zip
    await env.manager.installFromZip({ zipBase64: v1.toString('base64'), confirmHost: true })
    const fragmentPath = path.join(env.dshHome, 'plugins-overlay', 'com.example.nohost.yml')
    assert.equal(existsSync(fragmentPath), true)
    const eventsBefore = env.configEvents().length
    const v2 = zipOf({ id: 'com.example.nohost', version: '2.0.0', host: false }).zip
    const updated = await env.manager.updateFromZip({ zipBase64: v2.toString('base64') })
    assert.equal(updated.host, null)
    assert.equal(updated.restartRequired, true)
    assert.equal(updated.hostChanged, true)
    assert.equal(existsSync(fragmentPath), false)
    assert.equal(env.configEvents().length, eventsBefore + 1)
    // a later version that adds a Host half back requires an explicit host confirmation
    const v3 = zipOf({ id: 'com.example.nohost', version: '3.0.0', host: true }).zip
    await expectCode(() => env.manager.updateFromZip({ zipBase64: v3.toString('base64') }), 'plugins/host-confirmation-required')
    assert.equal(JSON.parse(readFileSync(path.join(env.paths.pluginsRoot, 'com.example.nohost', 'plugin.json'), 'utf8')).version, '2.0.0')
    const confirmed = await env.manager.updateFromZip({ zipBase64: v3.toString('base64'), confirmHost: true })
    assert.equal(confirmed.host.enabled, true)
    assert.equal(existsSync(fragmentPath), true)
    assert.equal(confirmed.hostChanged, true)
  } finally {
    env.cleanup()
  }
})

test('service: uninstall trashes the directory, removes fragment/registry, optionally purges KV, refuses v2 rows', { skip: SKIP }, async () => {
  const env = makeEnv({ plugins: { [pure.k('legacy.v2')]: { id: 'legacy.v2', source: 'user-v2', enabled: true, manifest: { id: 'legacy.v2' }, entry: 'index.js', dir: 'plugins/legacy', permissions: [], legacy: {} } } })
  try {
    const { zip } = zipOf()
    await env.manager.installFromZip({ zipBase64: zip.toString('base64'), confirmHost: true })
    await env.manager.kvSet(ID, 'theme', 'dark')
    const eventsBefore = env.configEvents().length
    const out = await env.manager.uninstall(ID, { purgeData: true })
    assert.equal(out.uninstalled, true)
    assert.equal(out.restartRequired, true)
    assert.equal(out.purgedData, true)
    assert.equal(env.tables.plugins.get(pure.k(ID)), undefined)
    assert.equal(existsSync(path.join(env.paths.pluginsRoot, ID)), false)
    assert.equal(existsSync(path.join(env.dshHome, 'plugins-overlay', `${ID}.yml`)), false)
    assert.equal(readdirSync(env.paths.trashDir).some(n => n.startsWith(`${ID}-1.2.0-`)), true)
    assert.equal(env.tables.storage.get(pure.k(ID)), undefined)
    assert.equal(env.configEvents().length, eventsBefore + 1)
    const audit = await env.manager.listAudit({ pluginId: ID })
    assert.equal(audit[0].action, 'uninstall')
    assert.equal(audit[0].detail.purgeData, true)
    await expectCode(() => env.manager.uninstall(ID), 'plugins/not-found')
    await expectCode(() => env.manager.uninstall('legacy.v2'), 'plugins/not-managed')

    // registry coexistence: migrated v2 row is listed with format v2 and blocks a same-id v3 install
    const listed = await env.manager.listInstalled()
    assert.deepEqual(listed.map(r => [r.id, r.format]), [['legacy.v2', 'v2']])
    const conflict = zipOf({ id: 'legacy.v2' }).zip
    await expectCode(() => env.manager.installFromZip({ zipBase64: conflict.toString('base64'), confirmHost: true }), 'plugins/id-conflict')
    // no purgeData keeps the KV record
    const keep = zipOf({ id: 'com.example.keepdata', version: '1.0.0', host: false }).zip
    await env.manager.installFromZip({ zipBase64: keep.toString('base64') })
    await env.manager.kvSet('com.example.keepdata', 'k', 'v')
    const out2 = await env.manager.uninstall('com.example.keepdata')
    assert.equal(out2.purgedData, false)
    assert.equal(await env.manager.kvGet('com.example.keepdata', 'k'), 'v')
  } finally {
    env.cleanup()
  }
})

test('service: v3 KV get/set/list/delete/clear + quota rejection keeps prior entries intact', { skip: SKIP }, async () => {
  const env = makeEnv()
  try {
    assert.equal(await env.manager.kvGet(ID, 'missing'), null)
    const set = await env.manager.kvSet(ID, 'greeting', 'hello')
    assert.equal(set.bytes, Buffer.byteLength('{"greeting":"hello"}', 'utf8'))
    assert.equal(set.quota, pure.KV_QUOTA_BYTES)
    await env.manager.kvSet(ID, 'theme', 'dark')
    assert.equal(await env.manager.kvGet(ID, 'greeting'), 'hello')
    const listed = await env.manager.kvList(ID)
    assert.deepEqual(listed.keys, ['greeting', 'theme'])
    assert.deepEqual(listed.entries, { greeting: 'hello', theme: 'dark' })
    // quota: 17 × 64KB values overflow 1MB; the failing write leaves the existing record untouched
    for (let i = 0; i < 16; i += 1) await env.manager.kvSet(ID, `chunk${i}`, 'z'.repeat(64000))
    const snapshot = JSON.stringify(await env.manager.kvList(ID))
    await expectCode(() => env.manager.kvSet(ID, 'overflow', 'z'.repeat(64000)), 'plugins/storage-quota-exceeded')
    assert.equal(JSON.stringify(await env.manager.kvList(ID)), snapshot)
    const del = await env.manager.kvDelete(ID, 'overflow')
    assert.equal(del.deleted, false)
    const del2 = await env.manager.kvDelete(ID, 'theme')
    assert.equal(del2.deleted, true)
    assert.equal(await env.manager.kvGet(ID, 'theme'), null)
    const cleared = await env.manager.kvClear(ID)
    assert.equal(cleared.cleared, true)
    assert.deepEqual((await env.manager.kvList(ID)).keys, [])
    assert.equal(env.tables.storage.get(pure.k(ID)), undefined)
    // plugin ids with dots map to escaped record keys
    await env.manager.kvSet(ID, 'a', 'b')
    assert.equal(env.tables.storage.get('com_002Eexample_002Eacme').pluginId, ID)
  } finally {
    env.cleanup()
  }
})

test('service: audit surface accepts kernel-scripts records, filters, limits and newest-first order', { skip: SKIP }, async () => {
  const env = makeEnv()
  try {
    const script = await env.manager.recordAudit({ id: 'script-abc123', ts: '2027-01-01T00:00:05.000Z', pluginId: 'script:s1', scriptId: 's1', action: 'permission-deny', detail: { capability: 'http', hook: 'chat.beforeSend', message: 'denied' }, actor: 'system' })
    assert.equal(script.id, 'script-abc123')
    await env.manager.recordAudit({ pluginId: 'com.example.a', action: 'install', detail: { version: '1.0.0' }, actor: 'user', ts: '2027-01-01T00:00:01.000Z' })
    await env.manager.recordAudit({ pluginId: 'com.example.a', action: 'enable', detail: { half: 'ui' }, ts: '2027-01-01T00:00:09.000Z' })
    const all = await env.manager.listAudit({ limit: 10 })
    assert.deepEqual(all.map(r => [r.pluginId, r.action]), [['com.example.a', 'enable'], ['script:s1', 'permission-deny'], ['com.example.a', 'install']])
    const onlyA = await env.manager.listAudit({ pluginId: 'com.example.a' })
    assert.deepEqual(onlyA.map(r => r.action), ['enable', 'install'])
    const limited = await env.manager.listAudit({ limit: 1 })
    assert.equal(limited.length, 1)
    assert.equal(limited[0].action, 'enable')
    const stored = env.tables.audit.get(pure.k('script-abc123'))
    assert.equal(stored.scriptId, 's1')
    assert.deepEqual(stored.detail, { capability: 'http', hook: 'chat.beforeSend', message: 'denied' })
    await expectCode(() => env.manager.recordAudit({ pluginId: 'x', action: 'not-an-action' }), 'plugins/invalid-argument')
    // ring trim: pre-fill beyond the cap and confirm the oldest rows are dropped
    for (let i = 0; i < pure.AUDIT_RING_LIMIT + 5; i += 1) env.tables.audit.map.set(pure.k(`old-${String(i).padStart(6, '0')}`), { id: `old-${String(i).padStart(6, '0')}`, ts: '2020-01-01T00:00:00.000Z', pluginId: 'p', action: 'install', detail: {}, actor: 'user' })
    await env.manager.recordAudit({ pluginId: 'com.example.a', action: 'disable', detail: {}, ts: '2027-06-01T00:00:00.000Z' })
    assert.equal(env.tables.audit.map.size, pure.AUDIT_RING_LIMIT)
    assert.equal(env.tables.audit.get(pure.k('old-000000')), undefined)
    assert.notEqual(env.tables.audit.get(pure.k('script-abc123')), undefined)
  } finally {
    env.cleanup()
  }
})

test('service: resolvePluginPaths requires MYCHAT_DATA_ROOT or DSH_HOME and never targets ~/.dsh', () => {
  assert.throws(() => serviceMod.resolvePluginPaths({}), e => e.code === 'plugins/paths-unavailable')
  const fromData = serviceMod.resolvePluginPaths({ MYCHAT_DATA_ROOT: path.join(os.tmpdir(), 'v6x') })
  assert.equal(path.basename(fromData.dshHome), 'dsh-home')
  assert.equal(path.basename(fromData.overlayDir), 'plugins-overlay')
  const fromHome = serviceMod.resolvePluginPaths({ DSH_HOME: path.join(os.tmpdir(), 'v6y', 'dsh-home') })
  assert.equal(fromHome.dataRoot, path.join(os.tmpdir(), 'v6y'))
  assert.equal(path.basename(fromHome.pluginsRoot), 'plugins')
})

test('service: failed registry write on install rolls back directory, overlay fragment and audit', { skip: SKIP }, async () => {
  let failPut = true
  const env = makeEnv({ hooks: { plugins: { beforePut: () => { if (failPut) throw new Error('simulated registry failure') } } } })
  try {
    const { zip } = zipOf()
    await assert.rejects(() => env.manager.installFromZip({ zipBase64: zip.toString('base64'), confirmHost: true }), /simulated registry failure/)
    assert.equal(env.tables.plugins.map.size, 0)
    assert.equal(env.tables.audit.map.size, 0)
    assert.equal(env.events.length, 0)
    assert.equal(existsSync(path.join(env.paths.pluginsRoot, ID)), false)
    assert.equal(existsSync(path.join(env.dshHome, 'plugins-overlay', `${ID}.yml`)), false)
    assert.deepEqual(existsSync(env.paths.stagingDir) ? readdirSync(env.paths.stagingDir) : [], [])
    assert.equal(readdirSync(env.paths.trashDir).some(n => n.startsWith(`${ID}-failed-install-`)), true)
    // once the fault clears the same zip installs cleanly
    failPut = false
    const ok = await env.manager.installFromZip({ zipBase64: zip.toString('base64'), confirmHost: true })
    assert.equal(ok.version, '1.2.0')
    assert.equal(env.events.length, 1)
    // an orphan directory (no registry row) is moved to .trash before the new copy is installed
    await env.manager.uninstall(ID)
    mkdirSync(path.join(env.paths.pluginsRoot, ID), { recursive: true })
    writeFileSync(path.join(env.paths.pluginsRoot, ID, 'plugin.json'), '{"old":true}')
    const again = await env.manager.installFromZip({ zipBase64: zip.toString('base64'), confirmHost: true })
    assert.equal(again.id, ID)
    assert.equal(readdirSync(env.paths.trashDir).some(n => n.startsWith(`${ID}-orphan-`)), true)
  } finally {
    env.cleanup()
  }
})

// @mychat/kernel-market — unit + service tests (00-FREEZE FC-06, FR-PLUG-3, §5.1 #29, §5.2 #8; W6-C).
// Pure tests import lib/pure.js directly. Service tests drive lib/service.js against a local loopback
// http stub (127.0.0.1 — no real network) and a fake `plugins` service standing in for kernel-plugins.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dshModulesAvailable, fakePlugins, fakeTable, makeHarness, startStub } from './_harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const pure = await import(pathToFileURL(path.join(here, '..', 'lib', 'pure.js')).href)

const SKIP = dshModulesAvailable() ? false : 'assembled kernel missing (run `node scripts/assemble-kernel.mjs`)'
const harness = SKIP ? null : makeHarness(['kernel-market'])
const serviceMod = harness ? await harness.load('@mychat/kernel-market/lib/service.js') : null
test.after(() => harness?.cleanup())

const sha256 = buf => createHash('sha256').update(buf).digest('hex')
const FIXED_ISO = '2027-01-01T00:00:00.000Z'

function makeEnv({ registry = [], onInstall, onUpdate, pluginsAvailable = true, timeouts } = {}) {
  const tables = { sources: fakeTable(), installed: fakeTable() }
  const svc = fakePlugins({ registry, onInstall, onUpdate })
  let tick = 0
  const manager = serviceMod.createMarketManager({
    tables,
    plugins: () => (pluginsAvailable ? svc : undefined),
    clock: () => new Date(Date.parse(FIXED_ISO) + tick++ * 1000),
    timeouts,
  })
  return { tables, svc, manager }
}

async function expectCode(fn, code) {
  await assert.rejects(fn, error => {
    assert.equal(error?.code, code, `expected code ${code}, got ${error?.code}: ${error?.message}`)
    return true
  })
}

function versionEntry(version, over = {}) {
  return {
    version,
    channel: 'stable',
    publishedAt: 1798761600,
    engines: { dsh: '0.4.0-rc.2' },
    permissions: ['ui:notify', 'storage:kv'],
    host: false,
    ...over,
  }
}

function indexDoc(plugins, over = {}) {
  return { format: 1, title: 'Stub Index', description: 'test index', updatedAt: '2027-01-01T00:00:00Z', metadata: { categories: ['工具', '娱乐'], labels: ['社区'] }, plugins, ...over }
}

function fooPlugin(base, { versions } = {}) {
  return {
    id: 'com.example.foo',
    name: 'Foo 工具集',
    description: 'A foo plugin',
    icon: `${base}/icon.png`,
    author: 'Example',
    homepage: 'https://example.invalid/foo',
    repository: 'https://example.invalid/foo.git',
    category: '工具',
    tags: ['notes', 'productivity'],
    badges: ['community'],
    detail: 'https://example.invalid/foo/README.md',
    versions: versions ?? [
      versionEntry('1.0.0', { source: { type: 'url', url: `${base}/pkg/foo-1.0.0.zip`, sha256: sha256(Buffer.from('zip-1.0.0')), sizeBytes: Buffer.byteLength('zip-1.0.0') } }),
      versionEntry('1.2.0', { source: { type: 'url', url: `${base}/pkg/foo-1.2.0.zip`, sha256: sha256(Buffer.from('zip-1.2.0')) } }),
      versionEntry('2.0.0', { engines: { dsh: '0.4.0-rc.2', mychat: '>=0.7.0' }, source: { type: 'url', url: `${base}/pkg/foo-2.0.0.zip`, sha256: sha256(Buffer.from('zip-2.0.0')) } }),
    ],
  }
}

function installResult(id, version, sha, over = {}) {
  return {
    id,
    version,
    sha256: sha,
    installedAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
    permissions: ['ui:notify', 'storage:kv'],
    host: { present: false, enabled: false },
    enabled: true,
    restartRequired: false,
    ...over,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure tests
// ─────────────────────────────────────────────────────────────────────────────

test('pure: SemVer compare + range matching', () => {
  assert.equal(pure.compareVersions('1.2.0', '1.10.0'), -1)
  assert.equal(pure.compareVersions('1.2.0', '1.2.0'), 0)
  assert.equal(pure.compareVersions('2.0.0', '1.9.9'), 1)
  assert.equal(pure.compareVersions('1.0.0-rc.1', '1.0.0'), -1)
  assert.equal(pure.compareVersions('1.0.0-rc.2', '1.0.0-rc.10'), -1)
  assert.equal(pure.satisfiesRange('0.6.0', '>=0.6.0 <0.7.0'), true)
  assert.equal(pure.satisfiesRange('0.7.0', '>=0.6.0 <0.7.0'), false)
  assert.equal(pure.satisfiesRange('0.6.0', '^0.6.0'), true)
  assert.equal(pure.satisfiesRange('0.5.0', '>=0.6.0 || <0.5.1'), true)
  assert.equal(pure.isValidSemver('1.2.3'), true)
  assert.equal(pure.isValidSemver('1.2'), false)
  assert.equal(pure.isValidRange('>=0.6.0 <0.7.0'), true)
  assert.equal(pure.isValidRange('whatever'), false)
})

test('pure: URL policy — https anywhere, loopback http for stubs, never credentials or other schemes', () => {
  assert.equal(pure.isAllowedFetchUrl('https://example.com/index.json'), true)
  assert.equal(pure.isAllowedFetchUrl('http://127.0.0.1:8123/index.json'), true)
  assert.equal(pure.isAllowedFetchUrl('http://localhost:9000/index.json'), true)
  assert.equal(pure.isAllowedFetchUrl('http://[::1]:9000/index.json'), true)
  assert.equal(pure.isAllowedFetchUrl('http://example.com/index.json'), false)
  assert.equal(pure.isAllowedFetchUrl('https://user:pw@example.com/index.json'), false)
  assert.equal(pure.isAllowedFetchUrl('file:///C:/index.json'), false)
  assert.equal(pure.isAllowedFetchUrl('ftp://example.com/x'), false)
  assert.equal(pure.isAllowedFetchUrl('not a url'), false)
  assert.deepEqual(pure.validateSourceUrl('https://example.com/index.json'), { ok: true, url: 'https://example.com/index.json' })
  assert.equal(pure.validateSourceUrl('http://example.com/index.json').code, 'market/insecure-url')
  assert.equal(pure.validateSourceUrl('https://u:p@example.com/index.json').code, 'market/insecure-url')
  assert.equal(pure.validateSourceUrl('').code, 'market/invalid-source')
  assert.equal(pure.validateSourceUrl('::bad::').code, 'market/invalid-source')
  assert.equal(pure.isSafeRelativePath('pkg/foo.zip'), true)
  assert.equal(pure.isSafeRelativePath('../foo.zip'), false)
  assert.equal(pure.isSafeRelativePath('C:/foo.zip'), false)
})

test('pure: validateIndex normalises mychat-market-index@1 and marks P1/unsafe versions non-installable', () => {
  const base = 'https://market.example.invalid'
  const doc = indexDoc([
    {
      id: 'com.example.foo',
      name: 'Foo',
      description: 'd',
      icon: `${base}/i.png`,
      author: 'A',
      homepage: `${base}/h`,
      category: '工具',
      tags: ['a', 'a', 'b'],
      badges: ['community'],
      versions: [
        versionEntry('1.0.0', { source: { type: 'url', url: `${base}/foo-1.0.0.zip`, sha256: 'A'.repeat(64) } }),
        versionEntry('1.1.0', { source: { type: 'url', url: `${base}/foo-1.1.0.zip` } }),
        versionEntry('1.2.0', { source: { type: 'url', url: 'http://remote.example.invalid/foo.zip', sha256: 'b'.repeat(64) } }),
        versionEntry('1.3.0', { source: { type: 'npm', name: 'foo' } }),
        versionEntry('1.4.0', { source: { type: 'local', path: 'pkg/foo.zip' } }),
        versionEntry('1.5.0', { source: { type: 'local', path: '../escape.zip' } }),
        versionEntry('1.6.0', { source: { type: 'git', url: 'https://example.invalid/x.git' } }),
        versionEntry('not-semver', { source: { type: 'url', url: `${base}/x.zip`, sha256: 'c'.repeat(64) } }),
      ],
    },
    { id: 'Bad_ID', name: 'x', versions: [] },
    { id: 'com.example.foo', name: 'dup', versions: [versionEntry('1.0.0', { source: { type: 'url', url: `${base}/d.zip`, sha256: 'd'.repeat(64) } })] },
    { id: 'com.example.empty', name: 'Empty', versions: [] },
    { id: 'com.example.badver', name: 'Bad', versions: [{ version: '1', source: { type: 'url' } }] },
    'not an object',
  ])
  const { index, warnings } = pure.validateIndex(doc)
  assert.equal(index.format, 1)
  assert.equal(index.title, 'Stub Index')
  assert.deepEqual(index.metadata, { categories: ['工具', '娱乐'], labels: ['社区'] })
  assert.deepEqual(index.plugins.map(p => p.id), ['com.example.foo'])
  assert.ok(warnings.some(w => w.includes('Bad_ID')))
  assert.ok(warnings.some(w => w.includes('重复')))
  assert.ok(warnings.some(w => w.includes('com.example.empty')))
  assert.ok(warnings.some(w => w.includes('not-semver')))
  assert.ok(warnings.some(w => w.includes('plugins[5]')))
  const foo = index.plugins[0]
  assert.deepEqual(foo.tags, ['a', 'b'])
  assert.equal(foo.versions[0].version, '1.6.0', 'versions sorted newest first')
  const byVer = Object.fromEntries(foo.versions.map(v => [v.version, v]))
  assert.equal(byVer['1.0.0'].source.sha256, 'a'.repeat(64))
  assert.equal(byVer['1.0.0'].source.unsupportedReason, null)
  assert.equal(byVer['1.1.0'].source.unsupportedReason, 'sha256-missing')
  assert.equal(byVer['1.2.0'].source.unsupportedReason, 'insecure-url')
  assert.equal(byVer['1.3.0'].source.unsupportedReason, 'source-unsupported')
  assert.equal(byVer['1.3.0'].source.type, 'npm')
  assert.equal(byVer['1.4.0'].source.unsupportedReason, 'local-relative-to-url-source')
  assert.equal(byVer['1.5.0'].source.unsupportedReason, 'unsafe-path')
  assert.equal(byVer['1.6.0'].source.unsupportedReason, 'source-unsupported')
  assert.equal(byVer['1.0.0'].engineCompatible, true)
  // structural failures
  assert.throws(() => pure.validateIndex({ ...doc, format: 2 }), e => e.code === 'market/invalid-index')
  assert.throws(() => pure.validateIndex({ ...doc, plugins: {} }), e => e.code === 'market/invalid-index')
  assert.throws(() => pure.validateIndex('nope'), e => e.code === 'market/invalid-index')
})

test('pure: applySourceKind re-enables local sources for local indexes; selection helpers pick compatible/installable versions', () => {
  const localDoc = indexDoc([
    {
      id: 'com.example.local',
      name: 'Local',
      versions: [
        versionEntry('1.0.0', { source: { type: 'local', path: 'pkg/local-1.0.0.zip' } }),
        versionEntry('1.1.0', { source: { type: 'url', url: 'https://example.invalid/u.zip', sha256: 'e'.repeat(64) } }),
        versionEntry('2.0.0', { engines: { mychat: '>=0.7.0' }, source: { type: 'local', path: 'pkg/local-2.0.0.zip' } }),
      ],
    },
  ])
  const { index } = pure.validateIndex(localDoc)
  const asUrl = pure.applySourceKind(index, 'url')
  assert.equal(asUrl.plugins[0].versions.find(v => v.version === '1.0.0').source.unsupportedReason, 'local-relative-to-url-source')
  const asLocal = pure.applySourceKind(index, 'local')
  const plugin = asLocal.plugins[0]
  assert.equal(plugin.versions.find(v => v.version === '1.0.0').source.unsupportedReason, null)
  assert.equal(plugin.versions.find(v => v.version === '1.1.0').engineCompatible, true)
  assert.equal(plugin.versions.find(v => v.version === '2.0.0').engineCompatible, false)
  assert.equal(pure.pickLatestVersion(plugin, '0.6.0').version, '1.1.0')
  assert.equal(pure.pickLatestInstallable(plugin, '0.6.0').version, '1.1.0')
  assert.equal(pure.findVersion(plugin, '1.0.0').version, '1.0.0')
  assert.equal(pure.findVersion(plugin, '9.9.9'), null)
  const urlOnly = pure.applySourceKind(pure.validateIndex(indexDoc([{ id: 'com.example.u', name: 'U', versions: [versionEntry('1.0.0', { source: { type: 'local', path: 'pkg/u.zip' } })] }])).index, 'url')
  assert.equal(pure.pickLatestVersion(urlOnly.plugins[0], '0.6.0').version, '1.0.0')
  assert.equal(pure.pickLatestInstallable(urlOnly.plugins[0], '0.6.0'), null)
  assert.equal(pure.k('com.example.foo'), 'com_002Eexample_002Efoo')
  assert.equal(pure.isValidSourceId('src-1a2b3c4d'), true)
  assert.equal(pure.isValidSourceId('src-XYZ'), false)
})

// ─────────────────────────────────────────────────────────────────────────────
// Service tests (loopback stub + fake plugins service)
// ─────────────────────────────────────────────────────────────────────────────

test('service: source management — add url/local, duplicate + invalid rejections, toggle, remove', { skip: SKIP }, async () => {
  const env = makeEnv()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w6c-src-'))
  try {
    assert.deepEqual(await env.manager.listSources(), [])
    const urlSource = await env.manager.addSource({ url: 'https://example.invalid/index.json', title: 'Example' })
    assert.match(urlSource.id, /^src-[0-9a-f]{8}$/)
    assert.equal(urlSource.kind, 'url')
    assert.equal(urlSource.title, 'Example')
    assert.equal(urlSource.enabled, true)
    assert.equal(urlSource.lastFetchedAt, null)
    assert.equal(urlSource.lastError, null)
    const indexPath = path.join(dir, 'index.json')
    const localSource = await env.manager.addSource({ path: indexPath })
    assert.equal(localSource.kind, 'local')
    assert.equal(localSource.path, indexPath)
    assert.equal(localSource.title, 'index.json')
    const listed = await env.manager.listSources()
    assert.deepEqual(listed.map(s => s.id), [urlSource.id, localSource.id])
    // stored under k(id)
    assert.equal(env.tables.sources.map.size, 2)
    await expectCode(() => env.manager.addSource({ url: 'https://example.invalid/index.json' }), 'market/source-exists')
    await expectCode(() => env.manager.addSource({ path: indexPath }), 'market/source-exists')
    await expectCode(() => env.manager.addSource({ url: 'http://example.invalid/index.json' }), 'market/insecure-url')
    await expectCode(() => env.manager.addSource({ path: 'relative/index.json' }), 'market/invalid-source')
    await expectCode(() => env.manager.addSource({ url: 'https://a.example/i.json', path: indexPath }), 'market/invalid-argument')
    await expectCode(() => env.manager.addSource({}), 'market/invalid-argument')
    const disabled = await env.manager.setSourceEnabled(urlSource.id, false)
    assert.equal(disabled.enabled, false)
    await expectCode(() => env.manager.setSourceEnabled('src-00000000', true), 'market/source-not-found')
    await expectCode(() => env.manager.setSourceEnabled('bad-id', true), 'market/invalid-argument')
    const removed = await env.manager.removeSource(localSource.id)
    assert.deepEqual(removed, { removed: true, id: localSource.id })
    assert.equal((await env.manager.listSources()).length, 1)
    await expectCode(() => env.manager.removeSource(localSource.id), 'market/source-not-found')
  } finally {
    env.cleanup?.()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('service: fetchIndex over loopback http stub — normalise, cache, refresh, error recording (bad JSON/HTTP 500/too large/redirects/timeout)', { skip: SKIP }, async () => {
  const indexBody = JSON.stringify(indexDoc([fooPlugin('http://127.0.0.1:1')]))
  const stub = await startStub({
    '/index.json': { body: indexBody },
    '/bad-json': { body: '{not json' },
    '/boom': { status: 500, body: 'err' },
    '/huge': { headers: { 'content-type': 'application/json', 'content-length': String(16 * 1024 * 1024 + 1) }, body: '' },
    '/r1': (req, res) => {
      res.writeHead(302, { location: '/index.json' })
      res.end()
    },
    '/loop': (req, res) => {
      res.writeHead(302, { location: '/loop' })
      res.end()
    },
    '/slow': () => {
      /* never answers */
    },
  })
  const env = makeEnv({ timeouts: { indexTimeoutMs: 250 } })
  try {
    const good = await env.manager.addSource({ url: `${stub.base}/index.json` })
    const fetched = await env.manager.fetchIndex({ sourceId: good.id })
    assert.equal(fetched.sourceId, good.id)
    assert.equal(fetched.title, 'Stub Index')
    assert.equal(fetched.plugins.length, 1)
    assert.equal(fetched.plugins[0].id, 'com.example.foo')
    assert.deepEqual(fetched.warnings, [])
    const stored = env.tables.sources.get(pure.k(good.id))
    assert.match(stored.lastFetchedAt, /^2027-01-01T00:00:0\d\.000Z$/)
    assert.equal(stored.lastError, null)
    assert.equal(stub.requests.filter(r => r.path === '/index.json').length, 1)

    // redirect target is followed
    const redirected = await env.manager.addSource({ url: `${stub.base}/r1` })
    const viaRedirect = await env.manager.fetchIndex({ sourceId: redirected.id })
    assert.equal(viaRedirect.plugins[0].id, 'com.example.foo')
    assert.equal(stub.requests.some(r => r.path === '/r1'), true)

    for (const [pathName, code, pattern] of [
      ['/bad-json', 'market/invalid-index', /JSON/],
      ['/boom', 'market/fetch-failed', /HTTP 500/],
      ['/huge', 'market/index-too-large', /上限/],
      ['/loop', 'market/fetch-failed', /重定向/],
      ['/slow', 'market/timeout', /超时/],
    ]) {
      const source = await env.manager.addSource({ url: `${stub.base}${pathName}` })
      await assert.rejects(() => env.manager.fetchIndex({ sourceId: source.id }), error => {
        assert.equal(error.code, code, `${pathName}: ${error.code} ${error.message}`)
        assert.match(error.message, pattern)
        return true
      })
      const row = env.tables.sources.get(pure.k(source.id))
      assert.equal(typeof row.lastError, 'string')
      assert.ok(row.lastError.length > 0, `${pathName}: lastError recorded`)
      assert.equal(row.lastFetchedAt, null)
    }
    await expectCode(() => env.manager.fetchIndex({ sourceId: 'src-00000000' }), 'market/source-not-found')
  } finally {
    await stub.close()
    env.cleanup?.()
  }
})

test('service: fetchIndex from a local index file (and local/url source-kind semantics)', { skip: SKIP }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w6c-local-'))
  const env = makeEnv()
  try {
    const indexPath = path.join(dir, 'my-index.json')
    writeFileSync(indexPath, JSON.stringify(indexDoc([{ id: 'com.example.local', name: 'Local', versions: [versionEntry('1.0.0', { source: { type: 'local', path: 'pkg/local-1.0.0.zip' } })] }])))
    const source = await env.manager.addSource({ path: indexPath })
    const fetched = await env.manager.fetchIndex({ sourceId: source.id })
    assert.equal(fetched.plugins[0].versions[0].source.unsupportedReason, null)
    assert.equal(fetched.plugins[0].versions[0].source.installable, undefined)
    // missing file
    const missing = await env.manager.addSource({ path: path.join(dir, 'gone.json') })
    await expectCode(() => env.manager.fetchIndex({ sourceId: missing.id }), 'market/local-index-not-found')
    // file:// URL is accepted as a local path (and normalises to the same absolute path)
    const indexPath2 = path.join(dir, 'my-index-2.json')
    writeFileSync(indexPath2, JSON.stringify(indexDoc([])))
    const viaFileUrl = await env.manager.addSource({ path: pathToFileURL(indexPath2).href })
    assert.equal(viaFileUrl.path, indexPath2)
    await expectCode(() => env.manager.addSource({ path: indexPath2 }), 'market/source-exists')
  } finally {
    env.cleanup?.()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('service: browse merges sources (first wins), flags installed/update, filters; source errors collected', { skip: SKIP }, async () => {
  const stub = await startStub({
    '/a.json': {
      body: JSON.stringify(
        indexDoc([
          fooPlugin('https://cdn.example.invalid'),
          { id: 'com.example.bar', name: 'Bar 娱乐', description: 'bar', category: '娱乐', tags: ['game'], versions: [versionEntry('0.9.0', { source: { type: 'url', url: 'https://cdn.example.invalid/bar.zip', sha256: 'f'.repeat(64) } })] },
        ], { title: 'Source A' }),
      ),
    },
    '/b.json': {
      body: JSON.stringify(
        indexDoc([
          { id: 'com.example.foo', name: 'Foo from B', versions: [versionEntry('9.9.9', { source: { type: 'url', url: 'https://b.example.invalid/foo.zip', sha256: '9'.repeat(64) } })] },
          { id: 'com.example.baz', name: 'Baz', description: 'baz tool', category: '工具', tags: ['notes'], versions: [versionEntry('1.0.0', { source: { type: 'url', url: 'https://b.example.invalid/baz.zip', sha256: '8'.repeat(64) } })] },
        ], { title: 'Source B' }),
      ),
    },
  })
  const registry = [
    { id: 'com.example.foo', source: 'v3', version: '1.0.0', enabled: true, host: null },
    { id: 'com.example.bar', source: 'v3', version: '0.9.0', enabled: false, host: null },
  ]
  const env = makeEnv({
    registry,
    onInstall: input => {
      const bytes = Buffer.from(input.zipBase64, 'base64')
      return installResult('com.example.baz', '1.0.0', sha256(bytes))
    },
  })
  try {
    // no sources → empty result, zero network
    const empty = await env.manager.browse({})
    assert.deepEqual(empty.items, [])
    assert.equal(stub.requests.length, 0)

    const a = await env.manager.addSource({ url: `${stub.base}/a.json`, title: 'Source A' })
    const b = await env.manager.addSource({ url: `${stub.base}/b.json`, title: 'Source B' })
    const broken = await env.manager.addSource({ url: `${stub.base}/missing.json` })
    const res = await env.manager.browse({})
    assert.deepEqual(res.items.map(i => i.id), ['com.example.bar', 'com.example.baz', 'com.example.foo'])
    const foo = res.items.find(i => i.id === 'com.example.foo')
    assert.equal(foo.sourceId, a.id, 'first source wins on duplicate plugin id')
    assert.equal(foo.latestVersion, '1.2.0')
    assert.equal(foo.latestInstallableVersion, '1.2.0')
    assert.equal(foo.updateAvailable, true)
    assert.deepEqual(foo.installed, { version: '1.0.0', enabled: true })
    assert.deepEqual(foo.versions.map(v => v.version), ['2.0.0', '1.2.0', '1.0.0'])
    assert.deepEqual(foo.versions.map(v => v.installable), [false, true, true])
    const bar = res.items.find(i => i.id === 'com.example.bar')
    assert.equal(bar.updateAvailable, false)
    assert.deepEqual(bar.installed, { version: '0.9.0', enabled: false })
    const baz = res.items.find(i => i.id === 'com.example.baz')
    assert.equal(baz.installed, null)
    assert.equal(baz.updateAvailable, false)
    assert.deepEqual(res.errors.map(e => e.sourceId), [broken.id])
    assert.ok(res.sources.find(s => s.id === broken.id).error !== null)

    // filters
    assert.deepEqual((await env.manager.browse({ q: 'notes' })).items.map(i => i.id), ['com.example.baz', 'com.example.foo'])
    assert.deepEqual((await env.manager.browse({ category: '娱乐' })).items.map(i => i.id), ['com.example.bar'])
    assert.deepEqual((await env.manager.browse({ tag: 'game' })).items.map(i => i.id), ['com.example.bar'])
    assert.deepEqual((await env.manager.browse({ sourceId: b.id })).items.map(i => i.id), ['com.example.baz', 'com.example.foo'])
    assert.equal((await env.manager.browse({ sourceId: b.id })).items.find(i => i.id === 'com.example.foo').sourceTitle, 'Source B')
    // strict sourceId → fetch error surfaces
    await expectCode(() => env.manager.browse({ sourceId: broken.id }), 'market/fetch-failed')
    // disabled sources are skipped unless named explicitly
    await env.manager.setSourceEnabled(a.id, false)
    assert.deepEqual((await env.manager.browse({})).items.map(i => i.id), ['com.example.baz', 'com.example.foo'])
    assert.equal((await env.manager.browse({})).items.find(i => i.id === 'com.example.foo').sourceTitle, 'Source B')
    // getPlugin
    const detail = await env.manager.getPlugin({ id: 'com.example.baz' })
    assert.equal(detail.name, 'Baz')
    assert.equal(await env.manager.getPlugin({ id: 'com.example.none' }), null)
    await expectCode(() => env.manager.getPlugin({ id: 'Bad' }), 'market/invalid-argument')
  } finally {
    await stub.close()
    env.cleanup?.()
  }
})

test('service: install via url source downloads the zip, verifies sha256/size and delegates to plugins.installFromZip', { skip: SKIP }, async () => {
  const zipBytes = Buffer.from('PK\u0003\u0004 synthetic foo 1.2.0 zip payload')
  const zipSha = sha256(zipBytes)
  const stub = await startStub({
    '/pkg/foo-1.2.0.zip': { headers: { 'content-type': 'application/zip' }, body: zipBytes },
    '/index.json': (req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify(
          indexDoc([
            { id: 'com.example.foo', name: 'Foo', versions: [versionEntry('1.2.0', { source: { type: 'url', url: `${stub.base}/pkg/foo-1.2.0.zip`, sha256: zipSha, sizeBytes: zipBytes.length } })] },
            { id: 'com.example.tampered', name: 'Tampered', versions: [versionEntry('1.0.0', { source: { type: 'url', url: `${stub.base}/pkg/foo-1.2.0.zip`, sha256: 'a'.repeat(64) } })] },
            { id: 'com.example.wrongsize', name: 'WrongSize', versions: [versionEntry('1.0.0', { source: { type: 'url', url: `${stub.base}/pkg/foo-1.2.0.zip`, sha256: zipSha, sizeBytes: 3 } })] },
          ]),
        ),
      )
    },
  })
  const env = makeEnv({
    onInstall: input => {
      const bytes = Buffer.from(input.zipBase64, 'base64')
      assert.deepEqual(bytes, zipBytes)
      return installResult('com.example.foo', '1.2.0', sha256(bytes), { host: { present: true, enabled: false }, restartRequired: false })
    },
  })
  try {
    const source = await env.manager.addSource({ url: `${stub.base}/index.json` })
    const out = await env.manager.install({ id: 'com.example.foo', sourceId: source.id })
    assert.equal(out.installed.id, 'com.example.foo')
    assert.equal(out.installed.version, '1.2.0')
    assert.equal(out.installed.sha256, zipSha)
    assert.equal(out.installed.sourceId, source.id)
    assert.equal(out.installed.source.type, 'url')
    assert.equal(out.installed.source.url, `${stub.base}/pkg/foo-1.2.0.zip`)
    assert.equal(out.installed.host, true)
    assert.equal(out.host, true)
    assert.equal(env.svc.calls.length, 1)
    const call = env.svc.calls[0]
    assert.equal(call.method, 'installFromZip')
    assert.equal(call.input.expectedSha256, zipSha)
    assert.equal(call.input.confirmHost, false)
    assert.deepEqual(call.input.origin, { type: 'market', ref: source.id, url: `${stub.base}/pkg/foo-1.2.0.zip` })
    // installed record persisted under k(id)
    const stored = env.tables.installed.get(pure.k('com.example.foo'))
    assert.equal(stored.version, '1.2.0')
    assert.deepEqual(stored.permissions, ['ui:notify', 'storage:kv'])
    assert.equal(stored.enabled, true)
    // already installed
    await expectCode(() => env.manager.install({ id: 'com.example.foo', sourceId: source.id }), 'market/already-installed')
    // sha256 / size mismatches → no delegation
    const callsBefore = env.svc.calls.length
    await expectCode(() => env.manager.install({ id: 'com.example.tampered', sourceId: source.id }), 'market/sha256-mismatch')
    await expectCode(() => env.manager.install({ id: 'com.example.wrongsize', sourceId: source.id }), 'market/size-mismatch')
    assert.equal(env.svc.calls.length, callsBefore)
    assert.equal(env.tables.installed.map.size, 1)
    await expectCode(() => env.manager.install({ id: 'com.example.unknown', sourceId: source.id }), 'market/plugin-not-found')
    await expectCode(() => env.manager.install({ id: 'com.example.foo' }), 'market/already-installed')
    // explicit version pin for a not-yet-installed plugin with a bad id shape
    await expectCode(() => env.manager.install({ id: 'Bad_ID' }), 'market/invalid-argument')
  } finally {
    await stub.close()
  }
})

test('service: install of a host-flagged version requires confirmHost before any download; npm/missing-sha versions are not installable', { skip: SKIP }, async () => {
  const zipBytes = Buffer.from('host plugin zip')
  const stub = await startStub({
    '/index.json': {
      body: JSON.stringify(
        indexDoc([
          { id: 'com.example.host', name: 'Host', versions: [versionEntry('1.0.0', { host: true, permissions: ['storage:domain'], source: { type: 'url', url: 'http://127.0.0.1:1/never.zip', sha256: 'b'.repeat(64) } })] },
          { id: 'com.example.npm', name: 'Npm', versions: [versionEntry('1.0.0', { source: { type: 'npm', name: 'x' } })] },
          { id: 'com.example.nosha', name: 'NoSha', versions: [versionEntry('1.0.0', { source: { type: 'url', url: 'http://127.0.0.1:1/x.zip' } })] },
          { id: 'com.example.future', name: 'Future', versions: [versionEntry('1.0.0', { engines: { mychat: '>=0.7.0' }, source: { type: 'url', url: 'http://127.0.0.1:1/x.zip', sha256: 'c'.repeat(64) } })] },
        ]),
      ),
    },
    '/pkg/host.zip': { headers: { 'content-type': 'application/zip' }, body: zipBytes },
  })
  const env = makeEnv({ onInstall: input => installResult('com.example.host', '1.0.0', sha256(Buffer.from(input.zipBase64, 'base64')), { host: { present: true, enabled: true }, restartRequired: true }) })
  try {
    const source = await env.manager.addSource({ url: `${stub.base}/index.json` })
    const detail = await env.manager.getPlugin({ id: 'com.example.host' })
    assert.equal(detail.host, true)
    await assert.rejects(() => env.manager.install({ id: 'com.example.host', sourceId: source.id }), error => {
      assert.equal(error.code, 'market/host-confirmation-required')
      assert.deepEqual(error.details.hostPermissions, ['storage:domain'])
      return true
    })
    assert.equal(env.svc.calls.length, 0, 'no zip download / delegation without confirmation')
    await expectCode(() => env.manager.install({ id: 'com.example.npm', sourceId: source.id }), 'market/version-not-installable')
    await expectCode(() => env.manager.install({ id: 'com.example.nosha', sourceId: source.id }), 'market/version-not-installable')
    await expectCode(() => env.manager.install({ id: 'com.example.future', sourceId: source.id }), 'market/no-compatible-version')
    await expectCode(() => env.manager.install({ id: 'com.example.host', version: '9.9.9', sourceId: source.id }), 'market/version-not-found')
  } finally {
    await stub.close()
    env.cleanup?.()
  }
})

test('service: install/update from a local index reads the zip relative to the index file and verifies sha256', { skip: SKIP }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w6c-localzip-'))
  const env = makeEnv({ onInstall: input => installResult('com.example.local', '1.0.0', sha256(Buffer.from(input.zipBase64, 'base64'))), onUpdate: input => ({ ...installResult('com.example.local', '1.1.0', sha256(Buffer.from(input.zipBase64, 'base64'))), restartRequired: false }) })
  try {
    mkdirSync(path.join(dir, 'pkg'), { recursive: true })
    const zip = Buffer.from('local plugin zip v1')
    writeFileSync(path.join(dir, 'pkg', 'local-1.0.0.zip'), zip)
    const zip2 = Buffer.from('local plugin zip v1.1')
    writeFileSync(path.join(dir, 'pkg', 'local-1.1.0.zip'), zip2)
    const indexPath = path.join(dir, 'index.json')
    writeFileSync(
      indexPath,
      JSON.stringify(
        indexDoc([
          {
            id: 'com.example.local',
            name: 'Local',
            versions: [
              versionEntry('1.0.0', { source: { type: 'local', path: 'pkg/local-1.0.0.zip', sha256: sha256(zip) } }),
              versionEntry('1.1.0', { source: { type: 'local', path: 'pkg/local-1.1.0.zip', sha256: sha256(zip2) } }),
              versionEntry('1.2.0', { source: { type: 'local', path: '../escape.zip' } }),
            ],
          },
        ]),
      ),
    )
    const source = await env.manager.addSource({ path: indexPath })
    const installed = await env.manager.install({ id: 'com.example.local', sourceId: source.id, version: '1.0.0' })
    assert.equal(installed.installed.version, '1.0.0')
    assert.equal(env.svc.calls[0].input.expectedSha256, sha256(zip))
    assert.deepEqual(Buffer.from(env.svc.calls[0].input.zipBase64, 'base64'), zip)
    // update to 1.1.0
    const updated = await env.manager.update({ id: 'com.example.local', sourceId: source.id })
    assert.equal(updated.installed.version, '1.1.0')
    assert.equal(updated.previousVersion, '1.0.0')
    assert.equal(env.svc.calls[1].method, 'updateFromZip')
    assert.deepEqual(Buffer.from(env.svc.calls[1].input.zipBase64, 'base64'), zip2)
    // traversal version is not installable
    await expectCode(() => env.manager.install({ id: 'com.example.local', version: '1.2.0', sourceId: source.id }), 'market/already-installed')
    await expectCode(() => env.manager.update({ id: 'com.example.local', version: '1.2.0', sourceId: source.id }), 'market/version-not-installable')
    // missing local zip: index advertises 1.2.0 but the file does not exist → market/zip-not-found
    writeFileSync(
      indexPath,
      JSON.stringify(
        indexDoc([
          {
            id: 'com.example.local',
            name: 'Local',
            versions: [
              versionEntry('1.0.0', { source: { type: 'local', path: 'pkg/local-1.0.0.zip', sha256: sha256(zip) } }),
              versionEntry('1.1.0', { source: { type: 'local', path: 'pkg/local-1.1.0.zip', sha256: sha256(zip2) } }),
              versionEntry('1.2.0', { source: { type: 'local', path: 'pkg/local-1.2.0.zip', sha256: 'd'.repeat(64) } }),
            ],
          },
        ]),
      ),
    )
    await env.manager.fetchIndex({ sourceId: source.id })
    await expectCode(() => env.manager.update({ id: 'com.example.local', sourceId: source.id, refresh: true }), 'market/zip-not-found')
  } finally {
    env.cleanup?.()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('service: update flow — newer version delegated, not-an-update for equal/lower, not-installed, host confirmation', { skip: SKIP }, async () => {
  const stub = await startStub({
    '/index.json': {
      body: JSON.stringify(
        indexDoc([
          {
            id: 'com.example.foo',
            name: 'Foo',
            versions: [
              versionEntry('1.0.0', { source: { type: 'url', url: 'https://cdn.example.invalid/foo-1.0.0.zip', sha256: '1'.repeat(64) } }),
              versionEntry('1.2.0', { source: { type: 'url', url: 'https://cdn.example.invalid/foo-1.2.0.zip', sha256: '2'.repeat(64) } }),
              versionEntry('1.3.0', { host: true, permissions: ['tools:register'], source: { type: 'url', url: 'https://cdn.example.invalid/foo-1.3.0.zip', sha256: '3'.repeat(64) } }),
            ],
          },
        ]),
      ),
    },
  })
  const registry = [{ id: 'com.example.foo', source: 'v3', version: '1.2.0', enabled: true, host: null }]
  const env = makeEnv({
    registry,
    onUpdate: input => {
      const bytes = Buffer.from(input.zipBase64, 'base64')
      return installResult('com.example.foo', '1.2.0', sha256(bytes), { restartRequired: false })
    },
  })
  try {
    const source = await env.manager.addSource({ url: `${stub.base}/index.json` })
    await env.manager.fetchIndex({ sourceId: source.id })
    // latest compatible installable is 1.3.0 (host) → confirmation required before download
    await expectCode(() => env.manager.update({ id: 'com.example.foo', sourceId: source.id }), 'market/host-confirmation-required')
    // pinned version equal to installed → not-an-update
    await expectCode(() => env.manager.update({ id: 'com.example.foo', version: '1.2.0', sourceId: source.id }), 'market/not-an-update')
    await expectCode(() => env.manager.update({ id: 'com.example.foo', version: '1.0.0', sourceId: source.id }), 'market/not-an-update')
    // not installed
    await expectCode(() => env.manager.update({ id: 'com.example.none', sourceId: source.id }), 'market/not-installed')
    // confirmHost passes through (fake update succeeds; download would fail against the unreachable cdn, so
    // keep host row out of the reachable path by checking the error is the download failure, not confirmation)
    await assert.rejects(() => env.manager.update({ id: 'com.example.foo', sourceId: source.id, confirmHost: true }), error => {
      assert.equal(error.code, 'market/fetch-failed', `unexpected: ${error.code} ${error.message}`)
      return true
    })
    // registry entry of a v2 plugin is not market-managed
    const env2 = makeEnv({ registry: [{ id: 'com.example.foo', source: 'user-v2', version: '1.0.0' }] })
    await expectCode(() => env2.manager.update({ id: 'com.example.foo', sourceId: source.id }), 'market/not-managed')
  } finally {
    await stub.close()
    env.cleanup?.()
  }
})

test('service: update happy path via loopback-hosted zip rewrites the installed record', { skip: SKIP }, async () => {
  const zip2 = Buffer.from('foo zip 1.2.0')
  const zipIdx = 'http://127.0.0.1:PLACEHOLDER'
  const env = makeEnv({
    registry: [{ id: 'com.example.foo', source: 'v3', version: '1.0.0', enabled: true, host: null }],
    onUpdate: input => installResult('com.example.foo', '1.2.0', sha256(Buffer.from(input.zipBase64, 'base64')), { restartRequired: false }),
  })
  const stub = await startStub({
    '/pkg/foo-1.2.0.zip': { headers: { 'content-type': 'application/zip' }, body: zip2 },
    '/index.json': (req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify(
          indexDoc([
            {
              id: 'com.example.foo',
              name: 'Foo',
              versions: [
                versionEntry('1.0.0', { source: { type: 'url', url: `${stub.base}/pkg/foo-1.0.0.zip`, sha256: '1'.repeat(64) } }),
                versionEntry('1.2.0', { source: { type: 'url', url: `${stub.base}/pkg/foo-1.2.0.zip`, sha256: sha256(zip2) } }),
              ],
            },
          ]),
        ),
      )
    },
  })
  try {
    void zipIdx
    const source = await env.manager.addSource({ url: `${stub.base}/index.json` })
    const out = await env.manager.update({ id: 'com.example.foo', sourceId: source.id })
    assert.equal(out.previousVersion, '1.0.0')
    assert.equal(out.installed.version, '1.2.0')
    assert.equal(out.installed.sha256, sha256(zip2))
    const stored = env.tables.installed.get(pure.k('com.example.foo'))
    assert.equal(stored.version, '1.2.0')
    assert.equal(env.svc.calls.length, 1)
    assert.equal(env.svc.calls[0].method, 'updateFromZip')
  } finally {
    await stub.close()
    env.cleanup?.()
  }
})

test('service: checkUpdates lists only newer installable compatible versions and collects source errors', { skip: SKIP }, async () => {
  const stub = await startStub({
    '/index.json': {
      body: JSON.stringify(
        indexDoc([
          { id: 'com.example.up', name: 'Up', versions: [versionEntry('1.0.0', { source: { type: 'url', url: 'https://x.invalid/1.zip', sha256: '1'.repeat(64) } }), versionEntry('1.1.0', { source: { type: 'url', url: 'https://x.invalid/2.zip', sha256: '2'.repeat(64) } }), versionEntry('2.0.0', { engines: { mychat: '>=0.7.0' }, source: { type: 'url', url: 'https://x.invalid/3.zip', sha256: '3'.repeat(64) } })] },
          { id: 'com.example.same', name: 'Same', versions: [versionEntry('1.0.0', { source: { type: 'url', url: 'https://x.invalid/s.zip', sha256: '4'.repeat(64) } })] },
          { id: 'com.example.npm', name: 'NpmOnly', versions: [versionEntry('9.0.0', { source: { type: 'npm', name: 'n' } })] },
          { id: 'com.example.notinstalled', name: 'NotInstalled', versions: [versionEntry('5.0.0', { source: { type: 'url', url: 'https://x.invalid/n.zip', sha256: '5'.repeat(64) } })] },
        ]),
      ),
    },
  })
  const registry = [
    { id: 'com.example.up', source: 'v3', version: '1.0.0', enabled: true },
    { id: 'com.example.same', source: 'v3', version: '1.0.0', enabled: true },
    { id: 'com.example.npm', source: 'v3', version: '1.0.0', enabled: true },
  ]
  const env = makeEnv({ registry })
  try {
    const ok = await env.manager.addSource({ url: `${stub.base}/index.json` })
    const bad = await env.manager.addSource({ url: `${stub.base}/gone.json` })
    const res = await env.manager.checkUpdates()
    assert.deepEqual(res.updates.map(u => [u.id, u.installedVersion, u.latestVersion, u.sourceId]), [['com.example.up', '1.0.0', '1.1.0', ok.id]])
    assert.deepEqual(res.errors.map(e => e.sourceId), [bad.id])
    assert.equal(res.checkedSources, 2)
  } finally {
    await stub.close()
    env.cleanup?.()
  }
})

test('service: uninstall / listInstalled reconciliation / setEnabled delegate to plugins and sync mychat_market.installed', { skip: SKIP }, async () => {
  const registry = [
    { id: 'com.example.a', source: 'v3', version: '1.2.0', enabled: true, host: null },
    { id: 'com.example.b', source: 'v3', version: '2.0.0', enabled: false, host: null },
  ]
  const env = makeEnv({ registry })
  try {
    env.tables.installed.map.set(pure.k('com.example.a'), { id: 'com.example.a', version: '1.0.0', sourceId: 'src-11111111', sourceTitle: 'S', source: { type: 'url', url: 'https://x.invalid/a.zip' }, sha256: 'a'.repeat(64), installedAt: FIXED_ISO, permissions: ['ui:notify'], host: false, enabled: true, updatedAt: FIXED_ISO })
    env.tables.installed.map.set(pure.k('com.example.b'), { id: 'com.example.b', version: '2.0.0', sourceId: 'src-11111111', sourceTitle: 'S', source: { type: 'url', url: 'https://x.invalid/b.zip' }, sha256: 'b'.repeat(64), installedAt: FIXED_ISO, permissions: [], host: false, enabled: true, updatedAt: FIXED_ISO })
    env.tables.installed.map.set(pure.k('com.example.stale'), { id: 'com.example.stale', version: '1.0.0', sourceId: 'src-11111111', source: { type: 'url', url: 'https://x.invalid/s.zip' }, sha256: 'c'.repeat(64), installedAt: FIXED_ISO, permissions: [], host: false, enabled: true, updatedAt: FIXED_ISO })
    const listed = await env.manager.listInstalled()
    assert.deepEqual(listed.map(r => r.id), ['com.example.a', 'com.example.b'])
    assert.equal(listed[0].version, '1.2.0', 'version synced from plugins registry')
    assert.equal(listed[1].enabled, false)
    assert.equal(env.tables.installed.get(pure.k('com.example.stale')), undefined, 'stale record reconciled away')
    // setEnabled delegates + mirrors
    const toggled = await env.manager.setEnabled('com.example.b', true)
    assert.equal(toggled.enabled, true)
    assert.equal(env.svc.calls.at(-1).method, 'setEnabled')
    assert.equal(env.tables.installed.get(pure.k('com.example.b')).enabled, true)
    // uninstall delegates + removes record
    const removed = await env.manager.uninstall({ id: 'com.example.a', purgeData: true })
    assert.equal(removed.uninstalled, true)
    assert.equal(removed.removedRecord, true)
    assert.deepEqual(env.svc.calls.at(-1), { method: 'uninstall', id: 'com.example.a', options: { purgeData: true } })
    assert.equal(env.tables.installed.get(pure.k('com.example.a')), undefined)
    const removed2 = await env.manager.uninstall({ id: 'com.example.b' })
    assert.equal(removed2.removedRecord, true)
    await expectCode(() => env.manager.uninstall({}), 'market/invalid-argument')
  } finally {
    env.cleanup?.()
  }
})

test('service: plugins service unavailable — browse degrades with a warning, install reports market/plugins-unavailable', { skip: SKIP }, async () => {
  const stub = await startStub({
    '/index.json': {
      body: JSON.stringify(indexDoc([{ id: 'com.example.foo', name: 'Foo', versions: [versionEntry('1.0.0', { source: { type: 'url', url: 'http://127.0.0.1:1/x.zip', sha256: 'a'.repeat(64) } })] }])),
    },
  })
  const env = makeEnv({ pluginsAvailable: false })
  try {
    const source = await env.manager.addSource({ url: `${stub.base}/index.json` })
    const res = await env.manager.browse({})
    assert.equal(res.items.length, 1)
    assert.equal(res.items[0].installed, null)
    assert.ok(res.warnings.some(w => w.includes('plugins')))
    await expectCode(() => env.manager.install({ id: 'com.example.foo', sourceId: source.id }), 'market/plugins-unavailable')
    const updates = await env.manager.checkUpdates()
    assert.deepEqual(updates.updates, [])
  } finally {
    await stub.close()
    env.cleanup?.()
  }
})

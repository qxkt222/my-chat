// @mychat/kernel-diagnostics unit tests: reports (v6/reports read + diag-* write), log files + bounded tails
// (v6/logs), kernel status, and the panel-error ring buffer persisted in the mychat_meta global diagnostics slot.
// Pure core over real temp directories + an in-memory meta adapter (no DSH, no assembled kernel needed).
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const core = await import(pathToFileURL(path.join(PKG, 'lib', 'core.js')).href)
const {
  DEFAULT_TAIL_LINES, DiagnosticsError, MAX_LOG_TAIL_BYTES, MAX_PANEL_ERRORS, MAX_REPORT_BYTES, PACKAGE, VERSION,
  createDiagnosticsCore, isDiagnosticsReportName, isLogFileName, isSafeFileName, panelErrorsFromGlobal, reportKind, resolveDiagnosticsPaths,
} = core

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function migratedMeta() {
  return {
    schemaVersion: 1,
    createdAt: '2026-12-31T00:00:00.000Z',
    source: { app: 'my-chat', version: '0.5.0', sledSchema: 3, appMode: 'work' },
    migrationRunId: 'mig-123',
    completedAt: '2027-01-01T00:00:00.000Z',
    counts: { conversations: { src: 2, dst: 2 }, messages: { src: 10, dst: 10 } },
    retiredModules: ['rag', 'rust-mcp'],
  }
}

function makeFixture(overrides = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mychat-w6b-diag-'))
  const paths = { dataRoot: root, reportsDir: path.join(root, 'reports'), logsDir: path.join(root, 'logs'), available: true }
  const state = { value: migratedMeta(), writes: 0 }
  const meta = {
    get: () => state.value,
    set: async (value) => { state.value = value; state.writes += 1 },
  }
  const clock = { now: Date.parse('2027-01-02T03:04:05.000Z') }
  const coreInstance = createDiagnosticsCore({
    paths,
    meta,
    now: () => clock.now,
    env: { MYCHAT_GENERATION: '3' },
    version: '0.6.0',
    dshVersion: '0.4.0-rc.2',
    startedAt: clock.now,
    pid: 4242,
    probeServices: () => ({ chat: true, llm: true, extTokens: false }),
    ...overrides,
  })
  return {
    core: coreInstance, root, paths, meta, state, clock,
    cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  }
}

function expectCode(fn, code) {
  assert.throws(fn, (error) => error instanceof DiagnosticsError && error.code === code, `expected ${code}`)
}

async function expectRejectCode(promise, code) {
  await assert.rejects(promise, (error) => error instanceof DiagnosticsError && error.code === code, `expected ${code}`)
}

test('paths: MYCHAT_DATA_ROOT wins, DSH_HOME falls back to its parent (v6 root), neither → unavailable', () => {
  assert.deepEqual(resolveDiagnosticsPaths({ MYCHAT_DATA_ROOT: 'D:/x/v6', DSH_HOME: 'D:/other/dsh-home' }), { dataRoot: 'D:/x/v6', reportsDir: path.join('D:/x/v6', 'reports'), logsDir: path.join('D:/x/v6', 'logs'), available: true })
  const fromHome = resolveDiagnosticsPaths({ DSH_HOME: path.join('D:', 'root', 'v6', 'dsh-home') })
  assert.equal(fromHome.dataRoot, path.join('D:', 'root', 'v6'))
  assert.equal(fromHome.reportsDir, path.join('D:', 'root', 'v6', 'reports'))
  assert.equal(fromHome.available, true)
  assert.deepEqual(resolveDiagnosticsPaths({}), { dataRoot: '', reportsDir: '', logsDir: '', available: false })
  assert.equal(PACKAGE, '@mychat/kernel-diagnostics')
  assert.equal(VERSION, '0.6.0')
})

test('kernelStatus: version/node/platform/memory/storage counts/services/panel-error count', async () => {
  const fx = makeFixture()
  try {
    mkdirSync(fx.paths.reportsDir, { recursive: true })
    mkdirSync(fx.paths.logsDir, { recursive: true })
    writeFileSync(path.join(fx.paths.reportsDir, 'report.json'), '{}')
    writeFileSync(path.join(fx.paths.reportsDir, 'ignored.bin'), 'x')
    writeFileSync(path.join(fx.paths.logsDir, 'sidecar.log'), 'line\n')
    await fx.core.reportPanelError({ panelId: 'chat', message: 'boom' })
    fx.clock.now += 5000
    const status = await fx.core.kernelStatus()
    assert.equal(status.status, 'ok')
    assert.equal(status.package, '@mychat/kernel-diagnostics')
    assert.equal(status.version, '0.6.0')
    assert.equal(status.dshVersion, '0.4.0-rc.2')
    assert.equal(status.node, process.version)
    assert.equal(status.platform, process.platform)
    assert.equal(status.arch, process.arch)
    assert.equal(status.pid, 4242)
    assert.equal(status.uptimeMs, 5000)
    assert.equal(status.generation, '3')
    assert.equal(typeof status.memory.rss, 'number')
    assert.ok(status.memory.heapUsed > 0)
    assert.deepEqual(status.storage, { dataRootAvailable: true, reportsDir: 'ready', logsDir: 'ready', reportCount: 1, logFileCount: 1 })
    assert.equal(status.panelErrorCount, 1)
    assert.deepEqual(status.services, { chat: true, llm: true, extTokens: false })
    assert.equal(JSON.stringify(status).includes('mig-123'), false, 'kernelStatus never echoes unrelated meta')
  } finally {
    fx.cleanup()
  }
})

test('saveReport: JSON diagnostics report lands in reports dir (diag-* name), no temp files left, getReport parses it', () => {
  const fx = makeFixture()
  try {
    const saved = fx.core.saveReport({ title: 'Kernel snapshot', kind: 'diagnostics', body: { status: 'ok', services: { chat: true }, nested: [1, 2, 3] } })
    assert.match(saved.name, /^diag-20270102T030405Z-[0-9a-f]{6}\.json$/)
    assert.equal(saved.kind, 'diagnostics')
    assert.equal(saved.format, 'json')
    assert.equal(saved.createdAt, '2027-01-02T03:04:05.000Z')
    const file = path.join(fx.paths.reportsDir, saved.name)
    assert.equal(existsSync(file), true)
    assert.equal(saved.bytes, readFileSync(file).length)
    assert.deepEqual(readdirSync(fx.paths.reportsDir).filter(name => name.endsWith('.tmp')), [], 'atomic write leaves no .tmp file')
    const onDisk = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(onDisk.schemaVersion, 1)
    assert.equal(onDisk.title, 'Kernel snapshot')
    assert.equal(onDisk.app.version, '0.6.0')
    assert.equal(onDisk.app.dshVersion, '0.4.0-rc.2')
    assert.deepEqual(onDisk.body, { status: 'ok', services: { chat: true }, nested: [1, 2, 3] })
    const got = fx.core.getReport(saved.name)
    assert.equal(got.format, 'json')
    assert.equal(got.kind, 'diagnostics')
    assert.equal(got.truncated, false)
    assert.equal(got.content.body.status, 'ok')
    assert.equal(got.bytes, saved.bytes)
    // default title / kind
    const second = fx.core.saveReport({ body: {} })
    assert.equal(JSON.parse(readFileSync(path.join(fx.paths.reportsDir, second.name), 'utf8')).title, 'Diagnostics report')
    assert.notEqual(second.name, saved.name, 'random suffix keeps names unique within one second')
  } finally {
    fx.cleanup()
  }
})

test('saveReport: markdown format, validation errors (format/kind/title/body size)', () => {
  const fx = makeFixture()
  try {
    const md = fx.core.saveReport({ title: 'Summary', kind: 'crash-dump', format: 'markdown', body: '# Heading\n\nsome text' })
    assert.match(md.name, /^diag-20270102T030405Z-[0-9a-f]{6}\.md$/)
    assert.equal(md.format, 'markdown')
    const text = readFileSync(path.join(fx.paths.reportsDir, md.name), 'utf8')
    assert.ok(text.startsWith('---\ntitle: "Summary"\nkind: crash-dump\n'))
    assert.ok(text.includes('# Heading\n\nsome text'))
    const got = fx.core.getReport(md.name)
    assert.equal(got.format, 'text')
    assert.ok(got.text.includes('# Heading'))
    expectCode(() => fx.core.saveReport({ format: 'html' }), 'diagnostics/invalid-argument')
    expectCode(() => fx.core.saveReport({ kind: 'Bad Kind' }), 'diagnostics/invalid-argument')
    expectCode(() => fx.core.saveReport({ title: 'x'.repeat(201) }), 'diagnostics/invalid-argument')
    expectCode(() => fx.core.saveReport({ title: 'bad\u0000title' }), 'diagnostics/invalid-argument')
    expectCode(() => fx.core.saveReport({ body: { blob: 'y'.repeat(1024 * 1024 + 10) } }), 'diagnostics/too-large')
    expectCode(() => fx.core.saveReport('not-an-object'), 'diagnostics/invalid-argument')
  } finally {
    fx.cleanup()
  }
})

test('listReports: migration reports + diagnostics reports with kinds, stray files ignored, newest first', async () => {
  const fx = makeFixture()
  try {
    const empty = fx.core.listReports()
    assert.equal(empty.total, 0)
    assert.equal(existsSync(fx.paths.reportsDir), true, 'reports dir is created on demand')
    writeFileSync(path.join(fx.paths.reportsDir, 'migration-report.json'), JSON.stringify({ ok: true }))
    writeFileSync(path.join(fx.paths.reportsDir, 'state.json'), '{}')
    writeFileSync(path.join(fx.paths.reportsDir, 'crash-2027.log'), 'panic')
    writeFileSync(path.join(fx.paths.reportsDir, 'notes.md'), '# hi')
    writeFileSync(path.join(fx.paths.reportsDir, 'report.exe'), 'MZ')
    writeFileSync(path.join(fx.paths.reportsDir, '.hidden.json'), '{}')
    const saved = fx.core.saveReport({ title: 'later' })
    const base = Date.parse('2027-01-01T00:00:00.000Z')
    utimesSync(path.join(fx.paths.reportsDir, 'migration-report.json'), new Date(base), new Date(base))
    utimesSync(path.join(fx.paths.reportsDir, 'state.json'), new Date(base + 1000), new Date(base + 1000))
    utimesSync(path.join(fx.paths.reportsDir, 'crash-2027.log'), new Date(base + 2000), new Date(base + 2000))
    utimesSync(path.join(fx.paths.reportsDir, 'notes.md'), new Date(base + 3000), new Date(base + 3000))
    utimesSync(path.join(fx.paths.reportsDir, saved.name), new Date(base + 4000), new Date(base + 4000))
    const listed = fx.core.listReports()
    assert.equal(listed.dir, fx.paths.reportsDir)
    const names = listed.reports.map(r => r.name)
    assert.deepEqual(names, [saved.name, 'notes.md', 'crash-2027.log', 'state.json', 'migration-report.json'])
    const kinds = Object.fromEntries(listed.reports.map(r => [r.name, r.kind]))
    assert.equal(kinds[saved.name], 'diagnostics')
    assert.equal(kinds['migration-report.json'], 'migration')
    assert.equal(kinds['state.json'], 'migration')
    assert.equal(kinds['crash-2027.log'], 'crash')
    assert.equal(kinds['notes.md'], 'other')
    assert.equal(listed.total, 5)
    assert.ok(listed.reports.every(r => typeof r.bytes === 'number' && typeof r.mtimeMs === 'number'))
    assert.equal(reportKind('diag-x.json'), 'diagnostics')
    assert.equal(reportKind('migrate-verify.json'), 'migration')
  } finally {
    fx.cleanup()
  }
})

test('getReport: whitelist rejects traversal / separators / unknown extensions; missing → report-not-found; invalid JSON falls back to text; large files truncate', () => {
  const fx = makeFixture()
  try {
    mkdirSync(fx.paths.reportsDir, { recursive: true })
    writeFileSync(path.join(fx.paths.reportsDir, 'broken.json'), '{not json')
    writeFileSync(path.join(fx.paths.reportsDir, 'big.log'), 'x'.repeat(MAX_REPORT_BYTES + 100))
    writeFileSync(path.join(fx.root, 'secret.json'), '{"secret":"should-not-be-readable"}')
    for (const bad of ['../secret.json', '..\\secret.json', 'sub/dir.json', 'a\u0000b.json', '', 'report.exe', '.hidden.json', 'x'.repeat(129) + '.json', null, 42]) {
      expectCode(() => fx.core.getReport(bad), 'diagnostics/invalid-argument')
    }
    assert.equal(isSafeFileName('../x'), false)
    assert.equal(isSafeFileName('ok-name_1.json'), true)
    assert.equal(isSafeFileName('ok..json'), false)
    assert.equal(isDiagnosticsReportName('diag-1.json'), true)
    assert.equal(isDiagnosticsReportName('report.json'), false)
    expectCode(() => fx.core.getReport('missing.json'), 'diagnostics/report-not-found')
    const broken = fx.core.getReport('broken.json')
    assert.equal(broken.format, 'text')
    assert.equal(broken.text, '{not json')
    const big = fx.core.getReport('big.log')
    assert.equal(big.truncated, true)
    assert.equal(big.bytes, MAX_REPORT_BYTES + 100)
    assert.equal(big.text.length, MAX_REPORT_BYTES)
    assert.equal(big.format, 'text')
  } finally {
    fx.cleanup()
  }
})

test('deleteReport: only diag-* reports are deletable; migration reports are protected; missing → report-not-found', () => {
  const fx = makeFixture()
  try {
    const saved = fx.core.saveReport({ title: 'temp' })
    mkdirSync(fx.paths.reportsDir, { recursive: true })
    writeFileSync(path.join(fx.paths.reportsDir, 'migration-report.json'), '{"ok":true}')
    assert.deepEqual(fx.core.deleteReport(saved.name), { name: saved.name, deleted: true })
    assert.equal(existsSync(path.join(fx.paths.reportsDir, saved.name)), false)
    expectCode(() => fx.core.deleteReport('migration-report.json'), 'diagnostics/report-not-deletable')
    assert.equal(existsSync(path.join(fx.paths.reportsDir, 'migration-report.json')), true)
    expectCode(() => fx.core.deleteReport('diag-missing.json'), 'diagnostics/report-not-found')
    expectCode(() => fx.core.deleteReport('../migration-report.json'), 'diagnostics/invalid-argument')
  } finally {
    fx.cleanup()
  }
})

test('listLogFiles + tailLogs: newest log by default, explicit file, line limits, traversal rejected, bounded read', async () => {
  const fx = makeFixture()
  try {
    const empty = fx.core.tailLogs({})
    assert.equal(empty.name, null)
    assert.deepEqual(empty.lines, [])
    mkdirSync(fx.paths.logsDir, { recursive: true })
    const aLines = Array.from({ length: 300 }, (_, i) => `a-line-${i + 1}`)
    writeFileSync(path.join(fx.paths.logsDir, 'sidecar.log'), aLines.join('\n') + '\n')
    writeFileSync(path.join(fx.paths.logsDir, 'old.txt'), 'old-1\nold-2\n')
    writeFileSync(path.join(fx.paths.logsDir, 'binary.bin'), 'nope')
    const base = Date.parse('2027-01-01T00:00:00.000Z')
    await sleep(15)
    utimesSync(path.join(fx.paths.logsDir, 'old.txt'), new Date(base), new Date(base))
    utimesSync(path.join(fx.paths.logsDir, 'sidecar.log'), new Date(base + 5000), new Date(base + 5000))
    const files = fx.core.listLogFiles()
    assert.deepEqual(files.files.map(f => f.name), ['sidecar.log', 'old.txt'])
    assert.equal(files.total, 2)
    assert.equal(isLogFileName('x.bin'), false)
    assert.equal(isLogFileName('../x.log'), false)

    const tailDefault = fx.core.tailLogs({})
    assert.equal(tailDefault.name, 'sidecar.log')
    assert.equal(tailDefault.lines.length, DEFAULT_TAIL_LINES)
    assert.equal(tailDefault.lines.at(-1), 'a-line-300')
    assert.equal(tailDefault.lines[0], 'a-line-101')
    assert.equal(tailDefault.truncated, true)
    assert.equal(tailDefault.totalFiles, 2)

    const tail5 = fx.core.tailLogs({ lines: 5 })
    assert.deepEqual(tail5.lines, ['a-line-296', 'a-line-297', 'a-line-298', 'a-line-299', 'a-line-300'])
    const explicit = fx.core.tailLogs({ name: 'old.txt', lines: 10 })
    assert.equal(explicit.name, 'old.txt')
    assert.deepEqual(explicit.lines, ['old-1', 'old-2'])
    assert.equal(explicit.truncated, false)

    for (const bad of [{ lines: 0 }, { lines: 2001 }, { lines: 1.5 }, { lines: '10' }, { name: '../sidecar.log' }, { name: 'binary.bin' }, { name: 'sub/x.log' }]) {
      expectCode(() => fx.core.tailLogs(bad), 'diagnostics/invalid-argument')
    }
    expectCode(() => fx.core.tailLogs({ name: 'gone.log' }), 'diagnostics/log-not-found')
    expectCode(() => fx.core.tailLogs('nope'), 'diagnostics/invalid-argument')

    // file bigger than the 1 MB read window → only the tail window is read, flagged truncated
    const huge = path.join(fx.paths.logsDir, 'huge.log')
    writeFileSync(huge, 'HEAD\n' + 'z'.repeat(MAX_LOG_TAIL_BYTES + 500) + '\nTAIL-MARKER\n')
    const hugeTail = fx.core.tailLogs({ name: 'huge.log', lines: 2 })
    assert.equal(hugeTail.truncated, true)
    assert.equal(hugeTail.lines.at(-1), 'TAIL-MARKER')
    assert.equal(hugeTail.lines.length, 2)
    assert.ok(hugeTail.lines.join('\n').length <= MAX_LOG_TAIL_BYTES)
  } finally {
    fx.cleanup()
  }
})

test('reportPanelError: stored in mychat_meta.global.diagnostics.panelErrors; migrated meta fields preserved; validation', async () => {
  const fx = makeFixture()
  try {
    const before = fx.meta.get()
    const res = await fx.core.reportPanelError({ panelId: 'chat', message: 'TypeError: boom', stack: 'at x (chat.tsx:1:1)\nat y (z.ts:2:2)', context: { route: '#/chat', panelCount: 4 }, source: 'error-boundary', appVersion: '0.6.0' })
    assert.match(res.id, /^pe_[0-9a-f]{16}$/)
    assert.equal(res.receivedAt, '2027-01-02T03:04:05.000Z')
    assert.equal(res.total, 1)
    const after = fx.meta.get()
    // migrated metadata survives verbatim
    for (const key of ['schemaVersion', 'createdAt', 'source', 'migrationRunId', 'completedAt', 'counts', 'retiredModules']) assert.deepEqual(after[key], before[key], key)
    const stored = panelErrorsFromGlobal(after)
    assert.equal(stored.length, 1)
    assert.equal(stored[0].panelId, 'chat')
    assert.equal(stored[0].message, 'TypeError: boom')
    assert.equal(stored[0].source, 'error-boundary')
    assert.equal(stored[0].appVersion, '0.6.0')
    assert.deepEqual(stored[0].context, { route: '#/chat', panelCount: 4 })
    assert.equal(after.diagnostics.schemaVersion, 1)
    assert.equal(after.diagnostics.updatedAt, '2027-01-02T03:04:05.000Z')

    // validation
    for (const bad of [{}, { panelId: 'chat' }, { panelId: 'chat', message: '   ' }, { panelId: 'bad id', message: 'x' }, { panelId: '../x', message: 'x' }, { panelId: 'chat', message: 'm'.repeat(2001) }, { panelId: 'chat', message: 'x', stack: 's'.repeat(8001) }, { panelId: 'chat', message: 'x', context: { big: 'c'.repeat(3000) } }, { panelId: 'x'.repeat(65), message: 'x' }, 'nope']) {
      await expectRejectCode(fx.core.reportPanelError(bad), 'diagnostics/invalid-argument')
    }
    assert.equal(panelErrorsFromGlobal(fx.meta.get()).length, 1, 'rejected reports are not stored')
    // default source + no optional fields
    const minimal = await fx.core.reportPanelError({ panelId: 'notes', message: 'minor', source: undefined })
    assert.equal(minimal.total, 2)
    const second = panelErrorsFromGlobal(fx.meta.get())[1]
    assert.equal(second.source, 'manual')
    assert.equal('stack' in second, false)
    assert.equal('context' in second, false)
  } finally {
    fx.cleanup()
  }
})

test('panel-error ring buffer: capped at 100, newest first, limit/panelId/since filters', async () => {
  const fx = makeFixture()
  try {
    for (let i = 1; i <= 105; i += 1) {
      fx.clock.now += 1000
      await fx.core.reportPanelError({ panelId: i % 2 === 0 ? 'chat' : 'notes', message: `err-${i}` })
    }
    const stored = panelErrorsFromGlobal(fx.meta.get())
    assert.equal(stored.length, MAX_PANEL_ERRORS)
    assert.equal(stored[0].message, 'err-6', 'oldest 5 dropped')
    assert.equal(stored.at(-1).message, 'err-105')
    const listed = fx.core.listPanelErrors({})
    assert.equal(listed.stored, 100)
    assert.equal(listed.total, 100)
    assert.equal(listed.errors.length, 50, 'default limit 50')
    assert.equal(listed.errors[0].message, 'err-105', 'newest first')
    assert.equal(listed.errors[49].message, 'err-56')
    const byPanel = fx.core.listPanelErrors({ panelId: 'chat', limit: 200 })
    assert.equal(byPanel.total, 50)
    assert.ok(byPanel.errors.every(e => e.panelId === 'chat' && Number(e.message.slice(4)) % 2 === 0))
    assert.equal(byPanel.errors[0].message, 'err-104')
    const cutoff = stored.find(e => e.message === 'err-96').receivedAt
    const since = fx.core.listPanelErrors({ since: cutoff, limit: 200 })
    assert.equal(since.total, 10, 'err-96..err-105 are at or after the cutoff')
    assert.ok(since.errors.every(e => Date.parse(e.receivedAt) >= Date.parse(cutoff)))
    for (const bad of [{ limit: 0 }, { limit: 201 }, { limit: 1.5 }, { panelId: 'bad id' }, { since: 'not-a-date' }]) {
      expectCode(() => fx.core.listPanelErrors(bad), 'diagnostics/invalid-argument')
    }
    assert.equal(fx.core.listPanelErrors(undefined).errors.length, 50)
  } finally {
    fx.cleanup()
  }
})

test('clearPanelErrors: clears all or one panel and persists; counts reported', async () => {
  const fx = makeFixture()
  try {
    await fx.core.reportPanelError({ panelId: 'chat', message: 'a' })
    await fx.core.reportPanelError({ panelId: 'notes', message: 'b' })
    await fx.core.reportPanelError({ panelId: 'chat', message: 'c' })
    const one = await fx.core.clearPanelErrors({ panelId: 'chat' })
    assert.deepEqual(one, { cleared: 2, remaining: 1 })
    assert.deepEqual(panelErrorsFromGlobal(fx.meta.get()).map(e => e.message), ['b'])
    const rest = await fx.core.clearPanelErrors({})
    assert.deepEqual(rest, { cleared: 1, remaining: 0 })
    assert.deepEqual(panelErrorsFromGlobal(fx.meta.get()), [])
    const noop = await fx.core.clearPanelErrors({})
    assert.deepEqual(noop, { cleared: 0, remaining: 0 })
    await expectRejectCode(fx.core.clearPanelErrors({ panelId: 'bad id' }), 'diagnostics/invalid-argument')
  } finally {
    fx.cleanup()
  }
})

test('paths unavailable: reports/logs fail with diagnostics/paths-unavailable; status + panel errors still work', async () => {
  const fx = makeFixture({ paths: { dataRoot: '', reportsDir: '', logsDir: '', available: false } })
  try {
    expectCode(() => fx.core.listReports(), 'diagnostics/paths-unavailable')
    expectCode(() => fx.core.saveReport({ body: {} }), 'diagnostics/paths-unavailable')
    expectCode(() => fx.core.tailLogs({}), 'diagnostics/paths-unavailable')
    expectCode(() => fx.core.getReport('report.json'), 'diagnostics/paths-unavailable')
    expectCode(() => fx.core.deleteReport('diag-1.json'), 'diagnostics/paths-unavailable')
    const status = await fx.core.kernelStatus()
    assert.equal(status.storage.dataRootAvailable, false)
    assert.equal(status.storage.reportCount, 0)
    const reported = await fx.core.reportPanelError({ panelId: 'chat', message: 'still works' })
    assert.equal(reported.total, 1)
    assert.equal(fx.core.listPanelErrors({}).total, 1)
  } finally {
    fx.cleanup()
  }
})

test('restart persistence: a new core over the same dirs + meta sees reports, logs and panel errors', async () => {
  const fx = makeFixture()
  try {
    const saved = fx.core.saveReport({ title: 'persisted', body: { ok: true } })
    mkdirSync(fx.paths.logsDir, { recursive: true })
    writeFileSync(path.join(fx.paths.logsDir, 'sidecar.log'), 'first\nsecond\n')
    await fx.core.reportPanelError({ panelId: 'settings', message: 'kept across restart', context: { tab: 'reports' } })
    const again = createDiagnosticsCore({ paths: fx.paths, meta: fx.meta, now: () => fx.clock.now, env: {}, version: '0.6.0', dshVersion: '0.4.0-rc.2', startedAt: fx.clock.now, pid: 1, probeServices: () => ({}) })
    assert.equal(again.listReports().reports[0].name, saved.name)
    assert.equal(again.getReport(saved.name).content.body.ok, true)
    assert.deepEqual(again.tailLogs({}).lines, ['first', 'second'])
    const errors = again.listPanelErrors({})
    assert.equal(errors.total, 1)
    assert.equal(errors.errors[0].message, 'kept across restart')
    assert.equal((await again.kernelStatus()).panelErrorCount, 1)
    // a fresh meta (no diagnostics slot) reads as empty, not an error
    const freshMeta = { value: migratedMeta(), get() { return this.value }, async set(v) { this.value = v } }
    assert.deepEqual(panelErrorsFromGlobal(freshMeta.value), [])
    const freshCore = createDiagnosticsCore({ paths: fx.paths, meta: freshMeta, now: () => 1, version: '0.6.0', dshVersion: '0', probeServices: () => ({}) })
    assert.deepEqual(freshCore.listPanelErrors({}).errors, [])
  } finally {
    fx.cleanup()
  }
})

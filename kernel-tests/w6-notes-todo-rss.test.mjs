/**
 * W6-D kernel contract test (04-waves §5): the real assembled kernel serves the three W6-D namespaces
 *   - `notes` @mychat/kernel-notes → mychat_notes domain (notes/folders/revisions), inverted-index search,
 *     [[wikilinks]]/backlinks, Markdown import/export, daily notes, AI actions (auxiliary model)
 *   - `todo`  @mychat/kernel-todo  → mychat_tasks domain (tasks/projects/reminders), RRULE next occurrence,
 *     reminder receipts, AI automation via the kernel's real DSH `ctx.schedule` service
 *   - `rss`   @mychat/kernel-rss   → mychat_rss domain (feeds/items/digests), fetch against a local loopback
 *     HTTP stub, HTML sanitization of malicious feed content, Readability extraction, OPML, digests
 * over the real HTTP `/api/<ns>/<method>` gateway + real storage-domain persistence, including a full
 * stop → boot restart on the same throw-away DSH_HOME.
 *
 * No external network: the RSS feed/article stub is an in-process 127.0.0.1 server. Everything lives in the
 * harness' throw-away DSH_HOME under os.tmpdir(); ~/.dsh, %APPDATA%\com.my-chat and .credentials.yaml are
 * never touched (asserted below).
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { KernelHarness, isAssembled } from './lib/kernel.mjs'

const assembled = isAssembled()
const SEED_COUNT = 5000
const SEED_MARKER_ID = 'seed-4242'
const SEED_MARKER_QUERY = '银河系咖啡配方'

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

/** Pre-seed 5000 note records directly as per-record JSON files (same layout dsh-storage-json writes). */
function seedNotes(dshHome, count) {
  const dir = path.join(dshHome, 'data', 'mychat_notes', 'notes')
  mkdirSync(dir, { recursive: true })
  const topics = ['咖啡', '预算', '旅行', '会议', '读书', '健身']
  for (let i = 0; i < count; i += 1) {
    const topic = topics[i % topics.length]
    const marker = i === 4242 ? `${SEED_MARKER_QUERY} 唯一标记` : ''
    const record = {
      id: `seed-${i}`,
      title: `种子笔记 ${i} ${topic}`,
      contentMd: `这是第 ${i} 条种子笔记，主题是${topic}，讨论了${topic}方案与 project${i % 97} 的细节。${marker}`,
      folderId: null,
      tags: [topic],
      pinned: false,
      favorite: false,
      links: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, i % 60)).toISOString(),
      deletedAt: null,
    }
    // per-record document envelope: { version: <unit version>, record } (dsh-storage-json parseRecord); ids are plain [a-z0-9-] → k(id) === id
    writeFileSync(path.join(dir, `${k(record.id)}.json`), JSON.stringify({ version: 1, record }) + '\n')
  }
}

// ── local loopback RSS / article stub ───────────────────────────────────────────────────────────

const stubState = { requests: [], articleHits: 0 }

function rssStubXml(port) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel>
  <title>测试订阅</title>
  <link>https://example.com/</link>
  <description>本地桩订阅</description>
  <item>
    <title>第一篇文章 &amp; 安全测试</title>
    <link>http://127.0.0.1:${port}/article.html</link>
    <guid isPermaLink="false">guid-1</guid>
    <pubDate>Mon, 04 Jan 2027 08:00:00 GMT</pubDate>
    <description><![CDATA[<p>摘要 <b>加粗</b><script>alert('xss')</script><img src="/img/pic.png" onerror="alert(1)"></p>]]></description>
    <content:encoded><![CDATA[<div onclick="evil()"><p>正文第一段：量子计算研究进展。</p><a href="javascript:alert(2)">坏链接</a><a href="https://example.com/ok">好链接</a><iframe src="https://evil.example"></iframe><img src="https://example.com/pic.png" onerror="steal()"></div>]]></content:encoded>
  </item>
  <item>
    <title>第二篇 预算</title>
    <link>https://example.com/2</link>
    <guid>guid-2</guid>
    <pubDate>Tue, 05 Jan 2027 09:30:00 GMT</pubDate>
    <description><![CDATA[<p>年度预算讨论：咖啡机采购。</p>]]></description>
  </item>
  <item>
    <title>第三篇 旅行</title>
    <link>https://example.com/3</link>
    <guid>guid-3</guid>
    <pubDate>Wed, 06 Jan 2027 10:00:00 GMT</pubDate>
    <description>旅行计划 纯文本描述</description>
  </item>
</channel>
</rss>`
}

function articleStubHtml() {
  const para = 'Readability 正文段落：深入阅读这篇文章可以了解量子计算与咖啡机采购之间的有趣联系。'.repeat(6)
  return `<!doctype html><html><head><title>深入阅读</title></head><body><nav><a href="/">首页</a></nav>
  <article><h1>深入阅读：全文提取</h1><p>${para}</p><p>${para}</p>
  <p>第二段正文，包含 <a href="javascript:alert(1)">恶意链接</a> 与 <img src="/rel.png" onerror="alert(2)"> 图片。</p></article>
  <script>document.write('should be dropped')</script></body></html>`
}

function startStub() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      stubState.requests.push({ path: url.pathname, headers: req.headers })
      if (url.pathname === '/feed.xml') {
        const etag = '"feed-v1"'
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, { etag, 'last-modified': 'Mon, 04 Jan 2027 08:00:00 GMT' })
          res.end()
          return
        }
        const body = Buffer.from(rssStubXml(server.address().port), 'utf8')
        res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8', etag, 'last-modified': 'Mon, 04 Jan 2027 08:00:00 GMT', 'content-length': body.length })
        res.end(body)
        return
      }
      if (url.pathname === '/bad.xml') {
        res.writeHead(200, { 'content-type': 'text/html' })
        res.end('<html><body>this is not a feed</body></html>')
        return
      }
      if (url.pathname === '/article.html') {
        stubState.articleHits += 1
        const body = Buffer.from(articleStubHtml(), 'utf8')
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': body.length })
        res.end(body)
        return
      }
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
    })
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

async function stopStub(server) {
  if (server === null) return
  await new Promise(resolve => {
    const done = setTimeout(resolve, 300)
    if (typeof done.unref === 'function') done.unref()
    server.close(() => { clearTimeout(done); resolve() })
    try {
      server.closeAllConnections?.()
    } catch {
      /* ignore */
    }
  })
}

describe('W6-D kernel: notes / todo / rss', { skip: assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)' }, () => {
  /** @type {KernelHarness} */
  let kernel = null
  /** @type {import('node:http').Server} */
  let stub = null
  let stubBase = ''
  const memo = {}

  before(async () => {
    stub = await startStub()
    stubBase = `http://127.0.0.1:${stub.address().port}`
    kernel = new KernelHarness({ label: 'w6d' })
    seedNotes(kernel.dshHome, SEED_COUNT)
    await kernel.boot()
    await kernel.authenticate()
  })

  after(async () => {
    if (kernel !== null) {
      await kernel.stop().catch(() => {})
      kernel.cleanup()
    }
    await stopStub(stub)
  })

  it('boots with the three implemented W6-D namespaces: ping pongs, declares tools and stub:false', async () => {
    const expected = [
      ['notes', '@mychat/kernel-notes', ['note_append', 'note_list', 'note_read', 'note_search', 'note_write']],
      ['todo', '@mychat/kernel-todo', ['todo_add', 'todo_complete', 'todo_list', 'todo_update']],
      ['rss', '@mychat/kernel-rss', ['rss_list_feeds', 'rss_read_item', 'rss_search']],
    ]
    for (const [ns, pkg, tools] of expected) {
      const value = await kernel.rpcValue(ns, 'ping', {})
      assert.equal(value.pong, true, `${ns}/ping pong`)
      assert.equal(value.namespace, ns)
      assert.equal(value.package, pkg)
      assert.equal(value.stub, false, `${ns} is implemented, not the W3 stub`)
      assert.equal(value.implemented, true)
      assert.deepEqual([...value.tools].sort(), tools, `${ns} agent tools registered`)
    }
    // Wire contract: the gateway rejects unknown argument names with gateway/arguments-invalid.
    for (const [ns, method] of [['notes', 'list'], ['todo', 'list'], ['rss', 'listItems']]) {
      const bad = await kernel.rpc(ns, method, { bogusArg: 1 })
      assert.equal(bad.ok, false, `${ns}/${method} rejects unknown args`)
      assert.equal(bad.error.code, 'gateway/arguments-invalid')
    }
  })

  it('notes: 5000 pre-seeded notes — list summaries + warm full-text search under 100 ms per query', async () => {
    const listStarted = Date.now()
    const listed = await kernel.rpcValue('notes', 'list', {})
    const listMs = Date.now() - listStarted
    assert.equal(listed.total, SEED_COUNT, 'exactly the 5000 seeded notes (welcome note skipped: domain was not empty)')
    assert.equal(listed.notes.length, SEED_COUNT)
    assert.equal(listed.notes[0].contentMd, undefined, 'list returns summaries without bodies')

    // First search builds the in-process inverted index; measure warm searches over the RPC boundary.
    const warmup = await kernel.rpcValue('notes', 'search', { query: SEED_MARKER_QUERY })
    assert.ok(warmup.results.length >= 1)
    assert.equal(warmup.results[0].id, SEED_MARKER_ID, 'unique marker note ranks first')
    assert.ok(warmup.results[0].snippet.includes('银河系咖啡配方'))

    const queries = [SEED_MARKER_QUERY, '咖啡 预算', '旅行方案', 'project42 会议', '读书 健身', '种子笔记 17']
    const timings = []
    for (const query of queries) {
      const started = Date.now()
      const res = await kernel.rpcValue('notes', 'search', { query })
      const rtt = Date.now() - started
      assert.ok(res.results.length >= 1, `query ${query} returned results`)
      assert.ok(res.tookMs < 100, `search "${query}" took ${res.tookMs} ms on the server (must be < 100 ms @ 5000 notes)`)
      assert.ok(rtt < 1000, `search "${query}" round trip ${rtt} ms`)
      timings.push(res.tookMs)
    }
    memo.searchTimings = timings
    // Evidence line for the report (warm server-side tookMs per query + list round trip over 5000 summaries).
    console.log(`[w6d] notes@${SEED_COUNT}: list(5000 summaries)=${listMs}ms; warm search tookMs=[${timings.join(', ')}] ms`)
    // Filtering + ranking: tag filter narrows to the 咖啡 notes; unknown token gives nothing.
    const tagged = await kernel.rpcValue('notes', 'search', { query: '咖啡', options: { tag: '咖啡', limit: 5 } })
    assert.equal(tagged.total, 5)
    assert.ok(tagged.results.every(r => r.tags.includes('咖啡')))
    const none = await kernel.rpcValue('notes', 'search', { query: 'zzzznothing-xyz' })
    assert.equal(none.total, 0)
  })

  it('notes: create/update/revisions/restore/backlinks/export/import/folders/daily persist to mychat_notes per-record files', async () => {
    const folder = (await kernel.rpcValue('notes', 'createFolder', { input: { name: 'docs' } })).folder
    const child = (await kernel.rpcValue('notes', 'createFolder', { input: { name: 'guides', parentId: folder.id } })).folder
    const created = await kernel.rpcValue('notes', 'create', { input: { title: '部署手册', contentMd: '# 部署手册\n\n第一步：安装。', folderId: child.id, tags: ['ops'], pinned: true } })
    const noteId = created.note.id
    memo.noteId = noteId
    memo.folderId = folder.id
    assert.match(noteId, /^note-/)
    const file = kernel.homeFile('data', 'mychat_notes', 'notes', `${k(noteId)}.json`)
    assert.equal(existsSync(file), true, `per-record note file ${file}`)

    const hub = (await kernel.rpcValue('notes', 'create', { input: { title: '索引', contentMd: '参见 [[部署手册|手册]] 与 [[不存在的条目]]。' } })).note
    const target = await kernel.rpcValue('notes', 'get', { id: noteId })
    assert.deepEqual(target.backlinks.map(b => b.id), [hub.id], 'backlink resolved from [[部署手册|手册]]')
    assert.deepEqual(target.links, [])
    const hubLinks = (await kernel.rpcValue('notes', 'get', { id: hub.id })).links
    assert.deepEqual(hubLinks.map(l => [l.target, l.id, l.missing]), [['部署手册', noteId, false], ['不存在的条目', null, true]])

    const updated = await kernel.rpcValue('notes', 'update', { id: noteId, patch: { contentMd: '# 部署手册\n\n第一步：安装。\n第二步：启动。' } })
    assert.match(updated.revisionId, /^rev-/)
    memo.noteRevisionId = updated.revisionId
    const revs = await kernel.rpcValue('notes', 'revisions', { noteId })
    assert.equal(revs.total, 1)
    assert.equal(revs.revisions[0].reason, 'edit')
    assert.equal(revs.revisions[0].size, '# 部署手册\n\n第一步：安装。\n第二步：启动。'.length)
    const restored = await kernel.rpcValue('notes', 'restore', { noteId, revisionId: updated.revisionId })
    assert.equal(restored.restoredFrom, updated.revisionId)
    assert.ok(restored.note.contentMd.includes('第二步：启动。'))

    // export (wire name `export`) → Markdown with front matter under the folder path
    const exported = await kernel.rpcValue('notes', 'export', { options: { ids: [noteId] } })
    assert.equal(exported.count, 1)
    assert.equal(exported.files[0].path, 'docs/guides/部署手册.md')
    assert.ok(exported.files[0].content.startsWith('---\ntitle: "部署手册"\ntags: ["ops"]\npinned: true\nfavorite: false\n'))
    // import (wire name `import`) into a fresh folder hierarchy → notes appear and are searchable
    const imported = await kernel.rpcValue('notes', 'import', { input: { files: exported.files, folderId: folder.id } })
    assert.equal(imported.imported, 1, 'new note in docs/ (the original lives in docs/guides → different folder path)')
    assert.equal(imported.foldersCreated, 2, 'import recreates the relative folder path docs/guides under the base folder')
    const hits = await kernel.rpcValue('notes', 'search', { query: '第二步：启动', options: { limit: 10 } })
    assert.ok(hits.results.length >= 2, 'original + imported copy both match')

    // folders: rename + delete (move strategy)
    const renamed = await kernel.rpcValue('notes', 'updateFolder', { id: child.id, patch: { name: 'guides-v2' } })
    assert.equal(renamed.folder.name, 'guides-v2')
    const listedFolders = await kernel.rpcValue('notes', 'listFolders', {})
    assert.equal(listedFolders.folders.length, 4, 'docs, docs/guides-v2, plus docs/docs and docs/docs/guides recreated by import')
    // daily note: deterministic id, daily folder auto-created, template from global settings
    await kernel.rpcValue('notes', 'setGlobal', { patch: { dailyTemplate: '## {{date}} 日记\n' } })
    const daily = await kernel.rpcValue('notes', 'dailyNote', { date: '2027-01-01' })
    assert.equal(daily.created, true)
    assert.equal(daily.note.id, 'daily-2027-01-01')
    assert.equal(daily.note.contentMd, '## 2027-01-01 日记\n')
    assert.equal((await kernel.rpcValue('notes', 'dailyNote', { date: '2027-01-01' })).created, false)
    assert.equal((await kernel.rpcValue('notes', 'listFolders', {})).folders.some(f => f.name === 'daily'), true)

    // AI action on a fresh kernel without configured models → structured notes/llm-unavailable (no crash)
    const ai = await kernel.rpc('notes', 'aiAction', { request: { action: 'summarize', noteId } })
    assert.equal(ai.ok, false)
    assert.equal(ai.error.code, 'notes/llm-unavailable')

    // structured errors keep notes/* codes
    const missing = await kernel.rpc('notes', 'get', { id: 'no-such-note' })
    assert.equal(missing.ok, false)
    assert.equal(missing.error.code, 'notes/not-found')
    const badFolder = await kernel.rpc('notes', 'create', { input: { title: 'x', folderId: 'nope' } })
    assert.equal(badFolder.ok, false)
    assert.equal(badFolder.error.code, 'notes/folder-not-found')

    const stats = await kernel.rpcValue('notes', 'stats', {})
    assert.equal(stats.notes, SEED_COUNT + 4, 'seed 5000 + 部署手册 + 索引 + imported + daily')
    assert.equal(stats.indexed, true)
  })

  it('todo: CRUD, RRULE next occurrence on complete, reminders (lead/due receipts), projects — over HTTP', async () => {
    const created = await kernel.rpcValue('todo', 'create', { input: { title: '每日站会', dueAt: '2027-03-01T09:00:00Z', rrule: 'FREQ=DAILY;COUNT=3', priority: 2, tags: ['routine'], checklist: [{ text: '同步进度', done: true }] } })
    const task = created.task
    memo.todoTaskId = task.id
    assert.match(task.id, /^task-/)
    assert.equal(task.dueAt, '2027-03-01T09:00:00.000Z')
    assert.equal(task.rrule, 'FREQ=DAILY;COUNT=3')
    assert.equal(existsSync(kernel.homeFile('data', 'mychat_tasks', 'tasks', `${k(task.id)}.json`)), true)

    // complete #1 → next occurrence 03-02; completing the same task again never duplicates
    const done1 = await kernel.rpcValue('todo', 'complete', { id: task.id, options: { now: '2027-03-01T09:30:00.000Z' } })
    assert.equal(done1.task.status, 'done')
    assert.equal(done1.task.completedAt, '2027-03-01T09:30:00.000Z')
    assert.ok(done1.nextTask)
    assert.equal(done1.nextTask.dueAt, '2027-03-02T09:00:00.000Z')
    assert.equal(done1.nextTask.status, 'todo')
    assert.equal(done1.nextTask.checklist[0].done, false)
    memo.todoNextId = done1.nextTask.id
    const again = await kernel.rpcValue('todo', 'complete', { id: task.id })
    assert.equal(again.alreadyDone, true)
    assert.equal(again.nextTask, null)
    // complete #2 → 03-03, complete #3 → COUNT=3 exhausted → no further occurrence
    const done2 = await kernel.rpcValue('todo', 'complete', { id: done1.nextTask.id, options: { now: '2027-03-02T10:00:00.000Z' } })
    assert.equal(done2.nextTask.dueAt, '2027-03-03T09:00:00.000Z')
    const done3 = await kernel.rpcValue('todo', 'complete', { id: done2.nextTask.id, options: { now: '2027-03-03T10:00:00.000Z' } })
    assert.equal(done3.nextTask, null, 'COUNT=3 exhausted after three occurrences')
    assert.equal((await kernel.rpcValue('todo', 'list', { options: { tag: 'routine' } })).total, 3, 'original + 2 generated occurrences, no duplicates')

    // validation
    const bad = await kernel.rpc('todo', 'create', { input: { title: 'x', rrule: 'FREQ=HOURLY' } })
    assert.equal(bad.ok, false)
    assert.equal(bad.error.code, 'todo/invalid-argument')
    assert.equal((await kernel.rpc('todo', 'get', { id: 'missing-task' })).error.code, 'todo/not-found')

    // reminders: lead receipt at T-15min, due receipt at T, each exactly once
    const rem = (await kernel.rpcValue('todo', 'create', { input: { title: '开会', dueAt: '2027-05-01T10:00:00Z', remindBeforeMin: 15 } })).task
    memo.todoReminderTaskId = rem.id
    // the kernel booted before the task existed; explicit sweeps drive the clock deterministically
    assert.equal((await kernel.rpcValue('todo', 'sweepReminders', { now: '2027-05-01T09:44:00.000Z' })).firedCount, 0)
    const lead = await kernel.rpcValue('todo', 'sweepReminders', { now: '2027-05-01T09:50:00.000Z' })
    assert.equal(lead.firedCount, 1)
    assert.equal(lead.fired[0].taskId, rem.id)
    assert.equal(lead.fired[0].kind, 'lead')
    assert.equal((await kernel.rpcValue('todo', 'sweepReminders', { now: '2027-05-01T09:55:00.000Z' })).firedCount, 0, 'lead not repeated')
    const due = await kernel.rpcValue('todo', 'sweepReminders', { now: '2027-05-01T10:00:30.000Z' })
    assert.equal(due.firedCount, 1)
    assert.equal(due.fired[0].kind, 'due')
    assert.equal((await kernel.rpcValue('todo', 'sweepReminders', { now: '2027-05-01T10:05:00.000Z' })).firedCount, 0, 'due not repeated')
    const receipts = await kernel.rpcValue('todo', 'reminders', { options: { taskId: rem.id } })
    assert.deepEqual(receipts.receipts.map(r => r.kind).sort(), ['due', 'lead'])

    // projects
    const project = (await kernel.rpcValue('todo', 'createProject', { input: { name: '工作', color: '#336699' } })).project
    const moved = await kernel.rpcValue('todo', 'move', { id: rem.id, options: { projectId: project.id } })
    assert.equal(moved.task.projectId, project.id)
    assert.equal((await kernel.rpcValue('todo', 'list', { options: { projectId: project.id } })).total, 1)
    const names = (await kernel.rpcValue('todo', 'updateProject', { id: project.id, patch: { name: '工作-改' } })).project.name
    assert.equal(names, '工作-改')
    const delProject = await kernel.rpcValue('todo', 'deleteProject', { id: project.id })
    assert.equal(delProject.movedTasks, 1)
    assert.equal((await kernel.rpcValue('todo', 'get', { id: rem.id })).task.projectId, null)
    // reschedule / reopen / delete
    const resched = await kernel.rpcValue('todo', 'reschedule', { id: rem.id, dueAt: '2027-05-02T10:00:00Z', options: { remindBeforeMin: 5 } })
    assert.equal(resched.task.dueAt, '2027-05-02T10:00:00.000Z')
    assert.equal(resched.task.remindBeforeMin, 5)
    const reopened = await kernel.rpcValue('todo', 'reopen', { id: task.id })
    assert.equal(reopened.task.status, 'todo')
    assert.equal(reopened.task.completedAt, null)
    const dele = await kernel.rpcValue('todo', 'delete', { id: done3.task.id })
    assert.equal(dele.deleted, true)
  })

  it('todo: AI automation arms the kernel\'s real DSH schedule service (ctx.schedule); aiRuns reads it back', async () => {
    const dueAt = new Date(Date.now() + 3 * 86_400_000).toISOString()
    const created = await kernel.rpcValue('todo', 'create', { input: { title: '自动周报', dueAt, ai: { instruction: '汇总本周会话并写周报', delivery: 'new_once' } } })
    const task = created.task
    memo.aiTaskId = task.id
    assert.ok(task.ai, 'task.ai present')
    assert.equal(task.ai.lastError, undefined, `arming the real schedule must succeed, lastError=${task.ai.lastError}`)
    assert.equal(typeof task.ai.scheduleId, 'string')
    assert.ok(task.ai.scheduleId.length > 0, 'schedule id stored on the task')
    const scheduleId1 = task.ai.scheduleId

    const runs = await kernel.rpcValue('todo', 'aiRuns', { id: task.id })
    assert.equal(runs.available, true)
    assert.equal(runs.scheduleId, scheduleId1)
    assert.ok(runs.schedule, 'schedule entry read back from the real DSH schedule service')
    assert.equal(runs.schedule.id, scheduleId1)
    assert.equal(runs.schedule.status, 'active')
    assert.equal(runs.schedule.kind, 'at')
    assert.equal(runs.schedule.scheduledAt, dueAt)
    assert.equal(runs.schedule.target.kind, 'new_once')
    assert.equal(runs.nextAt, dueAt)
    assert.deepEqual(runs.runs, [])

    // Changing the instruction re-arms: a new schedule id replaces the old one.
    const changed = await kernel.rpcValue('todo', 'update', { id: task.id, patch: { ai: { instruction: '只写三条要点' } } })
    assert.equal(changed.task.ai.instruction, '只写三条要点')
    assert.equal(typeof changed.task.ai.scheduleId, 'string')
    assert.notEqual(changed.task.ai.scheduleId, scheduleId1)
    const oldView = await kernel.rpcValue('todo', 'aiRuns', { id: task.id })
    assert.equal(oldView.scheduleId, changed.task.ai.scheduleId)
    assert.equal(oldView.schedule.status, 'active')

    // Deleting the task removes its schedule from the real service → a fresh task armed with the old id would miss;
    // verify via deleting and checking a second task's schedule is independent.
    const other = (await kernel.rpcValue('todo', 'create', { input: { title: '独立任务', dueAt, ai: { instruction: '另一条指令' } } })).task
    assert.ok(other.ai.scheduleId && other.ai.scheduleId !== changed.task.ai.scheduleId)
    assert.equal((await kernel.rpcValue('todo', 'delete', { id: other.id })).deleted, true)
    const afterDelete = await kernel.rpcValue('todo', 'aiRuns', { id: task.id })
    assert.equal(afterDelete.schedule.status, 'active', 'the other task\'s deletion did not disturb this schedule')
    // runAiNow on a task without an instruction → todo/no-ai-instruction
    const plain = (await kernel.rpcValue('todo', 'create', { input: { title: '普通任务' } })).task
    const noAi = await kernel.rpc('todo', 'runAiNow', { id: plain.id })
    assert.equal(noAi.ok, false)
    assert.equal(noAi.error.code, 'todo/no-ai-instruction')
  })

  it('rss: addFeed/refresh against the local loopback stub, malicious HTML sanitized, read/star/readLater/labels, Readability extraction, OPML, digest', async () => {
    const added = await kernel.rpcValue('rss', 'addFeed', { input: { url: `${stubBase}/feed.xml` } })
    assert.equal(added.created, true)
    assert.equal(added.fetched.ok, true)
    assert.equal(added.fetched.added, 3, '3 items fetched; nothing external contacted')
    const feed = added.feed
    memo.rssFeedId = feed.id
    assert.equal(feed.title, '测试订阅', 'feed title discovered from the document')
    assert.equal(feed.siteUrl, 'https://example.com/')
    assert.equal(feed.etag, '"feed-v1"')
    assert.equal(feed.unreadCount, 3)
    assert.equal(existsSync(kernel.homeFile('data', 'mychat_rss', 'feeds', `${k(feed.id)}.json`)), true)

    const listed = await kernel.rpcValue('rss', 'listItems', { options: { feedId: feed.id, sort: 'oldest' } })
    assert.equal(listed.total, 3)
    assert.deepEqual(listed.items.map(i => i.title), ['第一篇文章 & 安全测试', '第二篇 预算', '第三篇 旅行'])
    const [evilItem, budgetItem, travelItem] = listed.items

    // Malicious HTML is sanitized before storage: script/iframe/event handlers/javascript: links are gone.
    const full = await kernel.rpcValue('rss', 'getItem', { id: evilItem.id })
    assert.equal(/<script|<iframe|onerror\s*=|onclick\s*=|javascript:/i.test(full.item.contentHtml), false, `sanitized contentHtml: ${full.item.contentHtml}`)
    assert.equal(full.item.summaryHtml.includes('<script'), false)
    assert.equal(/onerror=|alert\(/i.test(full.item.summaryHtml), false)
    assert.ok(full.item.contentHtml.includes('https://example.com/ok'), 'safe link kept')
    assert.ok(full.item.contentHtml.includes('rel="noopener noreferrer nofollow"'))
    assert.ok(full.item.contentHtml.includes('src="https://example.com/pic.png"'), 'safe image kept')
    assert.ok(full.item.contentHtml.includes('loading="lazy"'))
    assert.ok(full.item.summaryHtml.includes(`src="${stubBase}/img/pic.png"`), 'relative image resolved against the feed URL')
    assert.ok(full.item.contentText.includes('量子计算研究进展'))
    assert.equal(/alert\(|steal\(|evil\(\)/.test(full.item.contentText), false)
    assert.equal(full.feed.title, '测试订阅')

    // Readability full-text extraction on demand (fetches the item URL from the stub, sanitizes, caches).
    const extracted = await kernel.rpcValue('rss', 'getItem', { id: evilItem.id, options: { extract: true } })
    assert.equal(extracted.extracted, true, `extract error: ${extracted.extractError}`)
    assert.ok(extracted.item.contentText.includes('Readability 正文段落'))
    assert.equal(/<script|should be dropped|onerror|javascript:/i.test(extracted.item.contentHtml), false)
    assert.ok(extracted.item.readabilityAt !== null)
    assert.equal(stubState.articleHits, 1)
    const secondRead = await kernel.rpcValue('rss', 'getItem', { id: evilItem.id, options: { extract: true } })
    assert.equal(secondRead.extracted, false, 'cached readabilityAt → no second article fetch')
    assert.equal(stubState.articleHits, 1)

    // item state
    assert.equal((await kernel.rpcValue('rss', 'markRead', { ids: [travelItem.id] })).updated, 1)
    assert.deepEqual(await kernel.rpcValue('rss', 'toggleStar', { id: budgetItem.id }), { id: budgetItem.id, starred: true })
    assert.deepEqual(await kernel.rpcValue('rss', 'toggleReadLater', { id: travelItem.id }), { id: travelItem.id, readLater: true })
    assert.deepEqual(await kernel.rpcValue('rss', 'setLabels', { id: budgetItem.id, labels: ['工作', ' 工作 ', '预算'] }), { id: budgetItem.id, labels: ['工作', '预算'] })
    memo.rssStarId = budgetItem.id
    assert.equal((await kernel.rpcValue('rss', 'listItems', { options: { filter: 'unread' } })).total, 2)
    assert.equal((await kernel.rpcValue('rss', 'listItems', { options: { filter: 'starred' } })).items[0].id, budgetItem.id)
    assert.equal((await kernel.rpcValue('rss', 'listItems', { options: { filter: 'readLater' } })).items[0].id, travelItem.id)
    assert.equal((await kernel.rpcValue('rss', 'listItems', { options: { filter: 'label', label: '工作' } })).total, 1)
    assert.equal((await kernel.rpcValue('rss', 'listFeeds', {})).feeds.find(f => f.id === feed.id).unreadCount, 2)

    // keyword search over cached items (no network)
    const searched = await kernel.rpcValue('rss', 'search', { query: '咖啡机' })
    assert.equal(searched.total, 2, '第二篇 (summary) + 第一篇 (extracted full text mentions 咖啡机采购)')
    assert.equal(searched.results[0].id, budgetItem.id, 'summary hit ranks above content-only hit')
    assert.equal(searched.results.some(r => r.id === evilItem.id), true)
    assert.ok(searched.results[0].snippet.includes('咖啡机'))

    // refresh → conditional GET with the stored ETag → 304 notModified
    stubState.requests.length = 0
    const refreshed = await kernel.rpcValue('rss', 'refresh', { feedIds: [feed.id] })
    assert.equal(refreshed.refreshed, 1)
    assert.equal(refreshed.added, 0)
    assert.equal(refreshed.results[0].notModified, true)
    assert.equal(stubState.requests.find(r => r.path === '/feed.xml').headers['if-none-match'], '"feed-v1"')
    assert.equal((await kernel.rpcValue('rss', 'getFeed', { id: feed.id })).feed.lastStatus, 304)

    // failures only set lastError, never throw
    const bad = await kernel.rpcValue('rss', 'addFeed', { input: { url: `${stubBase}/bad.xml` } })
    assert.equal(bad.created, true)
    assert.equal(bad.fetched.ok, false)
    assert.ok(typeof bad.feed.lastError === 'string' && bad.feed.lastError.length > 0)
    const invalid = await kernel.rpc('rss', 'addFeed', { input: { url: 'javascript:alert(1)' } })
    assert.equal(invalid.ok, false)
    assert.equal(invalid.error.code, 'rss/invalid-url')

    // OPML export → re-import skips existing URLs
    const exported = await kernel.rpcValue('rss', 'exportOpml', {})
    assert.equal(exported.count, 2)
    assert.ok(exported.xml.includes(`xmlUrl="${stubBase}/feed.xml"`))
    const imported = await kernel.rpcValue('rss', 'importOpml', { xml: exported.xml })
    assert.equal(imported.added, 0)
    assert.equal(imported.skipped, 2)

    // digest: deterministic Markdown from cached unread items (no model configured → ai fallback, aiUsed:false)
    const digest = await kernel.rpcValue('rss', 'digest', { options: { sinceHours: 0, limit: 10 } })
    assert.equal(digest.aiUsed, false)
    assert.equal(digest.digest.itemIds.length, 2, 'the 2 unread items (travel is read)')
    assert.ok(digest.markdown.includes('## 测试订阅'))
    assert.ok(digest.markdown.includes('[第二篇 预算](https://example.com/2)'))
    assert.ok(digest.markdown.includes('年度预算讨论：咖啡机采购'))
    assert.equal(digest.markdown.includes('第三篇 旅行'), false, 'read item excluded from the digest')
    memo.rssDigestId = digest.digest.id
    const digestList = await kernel.rpcValue('rss', 'digestList', {})
    assert.ok(digestList.total >= 1)
    assert.equal(digestList.digests[0].id, digest.digest.id)

    // tools' data source over RPC: listFeeds/stats
    const stats = await kernel.rpcValue('rss', 'stats', {})
    assert.equal(stats.feeds, 2)
    assert.equal(stats.items, 3)
    assert.equal(stats.unread, 2)
    assert.equal(stats.starred, 1)
    assert.equal(stats.readLater, 1)
  })

  it('restart: a full stop + boot on the same throw-away DSH_HOME keeps notes/todo/rss state; ETag still makes the next refresh a 304', async () => {
    // Stop the kernel, then boot a fresh process against the same DSH_HOME.
    const firstStop = await kernel.stop()
    assert.equal(firstStop.graceful, true, 'kernel exits gracefully on stdin close')
    kernel.stopped = false
    await kernel.boot()
    await kernel.authenticate()

    // The seeded 5000 notes + edits are still there and the index rebuilds from the stored records.
    const note = await kernel.rpcValue('notes', 'get', { id: memo.noteId })
    assert.ok(note.note.contentMd.includes('第二步：启动。'))
    const revs = await kernel.rpcValue('notes', 'revisions', { noteId: memo.noteId })
    assert.ok(revs.total >= 1)
    const seededHit = await kernel.rpcValue('notes', 'search', { query: SEED_MARKER_QUERY })
    assert.equal(seededHit.results[0].id, SEED_MARKER_ID, 'index rebuilt after restart')
    assert.ok(seededHit.tookMs < 1000)
    assert.ok((await kernel.rpcValue('notes', 'listFolders', {})).folders.some(f => f.name === 'daily'))
    assert.equal((await kernel.rpcValue('notes', 'get', { id: 'daily-2027-01-01' })).note.contentMd, '## 2027-01-01 日记\n')

    // Todo: tasks, receipts and the real schedule survive.
    const next = await kernel.rpcValue('todo', 'get', { id: memo.todoNextId })
    assert.equal(next.task.dueAt, '2027-03-02T09:00:00.000Z')
    assert.equal(next.task.rrule, 'FREQ=DAILY;COUNT=3')
    const receipts = await kernel.rpcValue('todo', 'reminders', { options: { taskId: memo.todoReminderTaskId } })
    assert.deepEqual(receipts.receipts.map(r => r.kind).sort(), ['due', 'lead'])
    const aiTask = await kernel.rpcValue('todo', 'get', { id: memo.aiTaskId })
    assert.equal(typeof aiTask.task.ai.scheduleId, 'string')
    const aiRuns = await kernel.rpcValue('todo', 'aiRuns', { id: memo.aiTaskId })
    assert.equal(aiRuns.schedule.id, aiTask.task.ai.scheduleId, 'armed schedule persisted in the DSH schedule domain across restart')
    assert.equal(aiRuns.schedule.status, 'active')

    // RSS: read/star/labels/digest survive; stored ETag makes the first post-restart refresh a 304.
    const feed = (await kernel.rpcValue('rss', 'getFeed', { id: memo.rssFeedId })).feed
    assert.equal(feed.title, '测试订阅')
    assert.equal(feed.etag, '"feed-v1"')
    assert.equal(feed.unreadCount, 2)
    assert.equal((await kernel.rpcValue('rss', 'listItems', { options: { filter: 'starred' } })).items[0].id, memo.rssStarId)
    const stored = await kernel.rpcValue('rss', 'getItem', { id: memo.rssStarId })
    assert.deepEqual(stored.item.labels, ['工作', '预算'])
    const digest = await kernel.rpcValue('rss', 'getDigest', { id: memo.rssDigestId })
    assert.ok(digest.digest.markdown.includes('第二篇 预算'))
    stubState.requests.length = 0
    const refreshed = await kernel.rpcValue('rss', 'refresh', { feedIds: [memo.rssFeedId] })
    assert.equal(refreshed.results[0].notModified, true, 'persisted ETag survives restart → 304')
    assert.equal(stubState.requests.find(r => r.path === '/feed.xml').headers['if-none-match'], '"feed-v1"')

    // Safety: the throw-away DSH_HOME never gets a .credentials.yaml; the test root is under os.tmpdir().
    assert.equal(existsSync(kernel.homeFile('.credentials.yaml')), false, 'no .credentials.yaml under DSH_HOME')
    assert.equal(kernel.dshHome.includes('mychat-kernel-test-w6d'), true, 'DSH_HOME is the throw-away temp dir')
  })
})

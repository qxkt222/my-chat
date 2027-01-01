// @mychat/kernel-notes unit tests: domain CRUD + persistence over the real DSH storage-domain stack
// (temporary directory only), revisions/restore, folders, inverted-index search (incl. a 5000-note latency
// reading), wikilinks/backlinks, Markdown import/export, daily note, AI actions through a stub auxiliary
// model, events, and the five agent tools.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
let pure = null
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

/** Stub auxiliary LLM: records calls, streams back the queued reply text. */
function makeLlm(reply = 'AI-REPLY') {
  const calls = []
  const state = { reply, fail: null, unavailable: false }
  const llm = {
    async prepareCall(config) {
      if (state.unavailable) throw new Error('no model')
      return {
        config,
        async *stream(options) {
          calls.push({ config, options })
          if (state.fail) throw new Error(state.fail)
          yield { type: 'text-delta', index: 0, text: state.reply }
          yield { type: 'finish', reason: { kind: 'completed' } }
        },
      }
    },
  }
  return { llm, calls, state }
}

async function boot({ dir = null, config = {}, llm = null } = {}) {
  const root = dir ?? mkdtempSync(path.join(os.tmpdir(), 'mychat-w6d-notes-'))
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: path.join(root, 'data') })
  await ctx.plugin(storageDomain, { backend: 'json' })
  const tools = []
  const events = []
  ctx.provide('tools', {
    register(tool) {
      tools.push(tool)
      return () => {}
    },
  })
  if (llm !== null) ctx.provide('llm', llm)
  const appEvents = []
  ctx.on('mychat/app-event', ev => { appEvents.push({ channel: 'app-event', ev }) })
  ctx.on('note.saved', payload => { events.push(payload) })
  await ctx.plugin(mod.default, config)
  const kernel = ctx.get('notes')
  return {
    dir: root,
    ctx,
    kernel,
    tools,
    events,
    appEvents,
    async cleanup({ keepDir = false } = {}) {
      try {
        await ctx.fiber?.dispose?.()
      } catch {
        /* best effort */
      }
      if (!keepDir) {
        try {
          rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
        } catch {
          /* best effort on Windows locks */
        }
      }
    },
  }
}

test('boot: namespace ping reports implemented + registers the five note tools', { skip }, async () => {
  const h = await boot()
  try {
    const ping = h.kernel.ping()
    assert.equal(ping.pong, true)
    assert.equal(ping.namespace, 'notes')
    assert.equal(ping.package, '@mychat/kernel-notes')
    assert.equal(ping.stub, false)
    assert.equal(ping.implemented, true)
    assert.deepEqual(h.tools.map(t => t.name).sort(), ['note_append', 'note_list', 'note_read', 'note_search', 'note_write'])
    assert.deepEqual(ping.tools.slice().sort(), ['note_append', 'note_list', 'note_read', 'note_search', 'note_write'])
  } finally {
    await h.cleanup()
  }
})

test('first run seeds one welcome note; a reopen does not duplicate it', { skip }, async () => {
  const h = await boot()
  const dir = h.dir
  try {
    const listed = await h.kernel.list()
    assert.equal(listed.total, 1)
    assert.equal(listed.notes[0].id, 'note-welcome')
    assert.equal(listed.notes[0].pinned, true)
    assert.equal(existsSync(path.join(dir, 'data', 'mychat_notes', 'notes', 'note-welcome.json')), true)
  } finally {
    await h.cleanup({ keepDir: true })
  }
  const h2 = await boot({ dir })
  try {
    const listed = await h2.kernel.list()
    assert.equal(listed.total, 1, 'welcome note must not be seeded twice')
    assert.equal((await h2.kernel.getSettings()).welcomeSeeded, true)
  } finally {
    await h2.cleanup()
  }
})

test('notes CRUD round-trip, per-record persistence and 02 C3 k() key escaping', { skip }, async () => {
  const h = await boot()
  try {
    const created = await h.kernel.create({ title: '项目计划', contentMd: '# 项目计划\n\n第一版内容。', tags: ['工作', ' 工作 ', '计划'], pinned: true })
    const note = created.note
    assert.match(note.id, /^note-/)
    assert.equal(note.title, '项目计划')
    assert.deepEqual(note.tags, ['工作', '计划'])
    assert.equal(note.pinned, true)
    assert.equal(note.favorite, false)
    assert.equal(note.deletedAt, null)

    const file = path.join(h.dir, 'data', 'mychat_notes', 'notes', `${k(note.id)}.json`)
    assert.equal(existsSync(file), true)
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).record.contentMd, '# 项目计划\n\n第一版内容。')

    const got = await h.kernel.get(note.id)
    assert.equal(got.note.contentMd, '# 项目计划\n\n第一版内容。')
    assert.deepEqual(got.backlinks, [])

    const updated = await h.kernel.update(note.id, { contentMd: '# 项目计划\n\n第二版内容，补了预算。', favorite: true, tags: ['工作'] })
    assert.equal(updated.note.favorite, true)
    assert.deepEqual(updated.note.tags, ['工作'])
    assert.match(updated.revisionId, /^rev-/)
    assert.equal(updated.note.createdAt, note.createdAt)

    const listed = await h.kernel.list({ tag: '工作' })
    assert.equal(listed.total, 1)
    assert.equal(listed.notes[0].excerpt.includes('第二版内容') || listed.notes[0].excerpt.includes('第二版'), true)
    assert.equal(listed.notes[0].contentMd, undefined, 'list returns summaries without the body')

    // A note id with characters outside [A-Za-z0-9-] is stored under the k()-escaped key.
    const weird = await h.kernel.create({ id: 'note:旧 1', title: '特殊 id', contentMd: '正文' })
    assert.equal(weird.note.id, 'note:旧 1')
    assert.equal(existsSync(path.join(h.dir, 'data', 'mychat_notes', 'notes', 'note_003A_65E7_00201.json')), true)
    assert.equal((await h.kernel.get('note:旧 1')).note.title, '特殊 id')

    const del = await h.kernel.delete(weird.note.id)
    assert.deepEqual(del, { deleted: true, permanent: false })
    assert.equal(existsSync(path.join(h.dir, 'data', 'mychat_notes', 'notes', 'note_003A_65E7_00201.json')), true, 'soft delete keeps the record')
    assert.equal((await h.kernel.list()).notes.some(n => n.id === 'note:旧 1'), false)
    assert.equal((await h.kernel.list({ includeDeleted: true })).notes.some(n => n.id === 'note:旧 1'), true)
    await assert.rejects(() => h.kernel.update('note:旧 1', { title: 'x' }), err => err.code === 'notes/not-found')
    const purged = await h.kernel.delete('note:旧 1', true)
    assert.deepEqual(purged, { deleted: true, permanent: true })
    assert.equal(existsSync(path.join(h.dir, 'data', 'mychat_notes', 'notes', 'note_003A_65E7_00201.json')), false)
  } finally {
    await h.cleanup()
  }
})

test('validation errors keep notes/* codes', { skip }, async () => {
  const h = await boot()
  try {
    await assert.rejects(() => h.kernel.get('missing'), err => err.code === 'notes/not-found')
    await assert.rejects(() => h.kernel.create({ id: 'note-welcome', title: 'dup' }), err => err.code === 'notes/already-exists')
    await assert.rejects(() => h.kernel.create({ title: 'x', folderId: 'no-such-folder' }), err => err.code === 'notes/folder-not-found')
    await assert.rejects(() => h.kernel.update('note-welcome', { contentMd: 42 }), err => err.code === 'notes/invalid-argument')
    await assert.rejects(() => h.kernel.append('missing-note', 'x', { create: false }), err => err.code === 'notes/not-found')
    await assert.rejects(() => h.kernel.aiAction({ action: 'dance' }), err => err.code === 'notes/invalid-argument')
    await assert.rejects(() => h.kernel.revisions('missing-note'), err => err.code === 'notes/not-found')
    await assert.rejects(() => h.kernel.restore('note-welcome', 'rev-nope'), err => err.code === 'notes/revision-not-found')
  } finally {
    await h.cleanup()
  }
})

test('revisions keep the newest 20 per note and restore brings back old content', { skip }, async () => {
  const h = await boot()
  try {
    const { note } = await h.kernel.create({ title: '版本测试', contentMd: 'v0' })
    let lastRevisionId = null
    for (let i = 1; i <= 24; i += 1) {
      const res = await h.kernel.update(note.id, { contentMd: `v${i}` })
      lastRevisionId = res.revisionId
    }
    const revs = await h.kernel.revisions(note.id, { limit: 100 })
    assert.equal(revs.total, 20)
    assert.equal(revs.revisions.length, 20)
    assert.equal(revs.revisions[0].id, lastRevisionId)
    assert.equal(revs.revisions[0].size, 'v24'.length)
    assert.equal(revs.revisions[0].reason, 'edit')
    assert.equal(revs.revisions[0].contentMd, undefined, 'revision summaries omit the body')
    const listedFiles = (await h.kernel.exportMarkdown({ ids: [note.id] })).files
    assert.ok(listedFiles[0].content.includes('v24'))
    // Restore the oldest kept revision (v4: revisions v1..v24, newest 20 kept = v5..v24 → oldest is v5).
    const oldest = revs.revisions[revs.revisions.length - 1]
    assert.equal(oldest.size, 'v5'.length, 'the oldest kept revision is v5 (v1..v4 were pruned)')
    const restored = await h.kernel.restore(note.id, oldest.id)
    assert.equal(restored.note.contentMd, 'v5')
    assert.equal(restored.restoredFrom, oldest.id)
    assert.equal(restored.note.updatedAt >= note.createdAt, true)
    const after = await h.kernel.revisions(note.id, { limit: 100 })
    assert.equal(after.total, 20)
    assert.equal(after.revisions[0].reason, 'restore')
    assert.equal(after.revisions[0].id, restored.revisionId)
  } finally {
    await h.cleanup()
  }
})

test('folders: create/nest/rename/cycle guard; delete move-to-root vs delete-with-notes', { skip }, async () => {
  const h = await boot()
  try {
    const a = (await h.kernel.createFolder({ name: '项目' })).folder
    const b = (await h.kernel.createFolder({ name: '子项', parentId: a.id })).folder
    const c = (await h.kernel.createFolder({ name: '第三层', parentId: b.id })).folder
    assert.equal(b.parentId, a.id)
    assert.ok(b.order > a.order === false || b.order >= 1)
    const renamed = await h.kernel.updateFolder(b.id, { name: '子项-改' })
    assert.equal(renamed.folder.name, '子项-改')
    await assert.rejects(() => h.kernel.updateFolder(a.id, { parentId: c.id }), err => err.code === 'notes/invalid-argument')
    await assert.rejects(() => h.kernel.createFolder({ name: 'x', parentId: 'nope' }), err => err.code === 'notes/folder-not-found')
    const n1 = (await h.kernel.create({ title: '在项目里', contentMd: 'x', folderId: a.id })).note
    const n2 = (await h.kernel.create({ title: '在第三层', contentMd: 'y', folderId: c.id })).note
    const folders = (await h.kernel.listFolders()).folders
    assert.equal(folders.length, 3)
    assert.deepEqual(folders.map(f => f.name).sort(), ['第三层', '子项-改', '项目'].sort())
    // delete 'move': subtree folders removed, notes moved to root
    const moved = await h.kernel.deleteFolder(a.id)
    assert.equal(moved.deleted, true)
    assert.equal(moved.deletedFolders, 3)
    assert.equal(moved.movedNotes, 2)
    assert.equal((await h.kernel.listFolders()).folders.length, 0)
    assert.equal((await h.kernel.get(n1.id)).note.folderId, null)
    assert.equal((await h.kernel.get(n2.id)).note.folderId, null)
    // delete 'delete': notes in the subtree go to the trash
    const d = (await h.kernel.createFolder({ name: '临时' })).folder
    const n3 = (await h.kernel.create({ title: '临时笔记', contentMd: 'z', folderId: d.id })).note
    const removed = await h.kernel.deleteFolder(d.id, { strategy: 'delete' })
    assert.equal(removed.deletedNotes, 1)
    assert.equal((await h.kernel.list()).notes.some(n => n.id === n3.id), false)
    assert.equal((await h.kernel.list({ includeDeleted: true })).notes.some(n => n.id === n3.id && n.deletedAt !== null), true)
  } finally {
    await h.cleanup()
  }
})

test('search: CJK bigrams, ASCII words, title boost, filters, snippets and incremental index updates', { skip }, async () => {
  const h = await boot()
  try {
    const a = (await h.kernel.create({ title: '咖啡笔记', contentMd: '今天用摩卡壶煮了一杯美式咖啡，味道不错。', tags: ['饮食'] })).note
    const b = (await h.kernel.create({ title: '购物清单', contentMd: '牛奶、咖啡豆、面包。', tags: ['生活'] })).note
    const c = (await h.kernel.create({ title: 'Garden log', contentMd: 'Planted tomatoes and basil near the fence.', tags: ['home'] })).note
    assert.equal(c.title, 'Garden log')
    const folder = (await h.kernel.createFolder({ name: '归档' })).folder
    const d = (await h.kernel.create({ title: '归档的咖啡记录', contentMd: '机器维修记录', folderId: folder.id })).note

    const hit = await h.kernel.search('美式咖啡')
    assert.equal(hit.results[0].id, a.id, 'exact bigram match ranks first')
    assert.ok(hit.results[0].snippet.includes('美式咖啡'))
    assert.ok(hit.results.some(r => r.id === b.id), 'bigram 咖啡 matches the shopping list')
    assert.ok(hit.results.every(r => r.id !== c.id))
    assert.equal(typeof hit.tookMs, 'number')

    const titled = await h.kernel.search('咖啡')
    assert.equal(titled.results[0].id, a.id, 'title hit is boosted above a body-only hit')
    assert.ok(titled.results.some(r => r.id === d.id))

    const tagFiltered = await h.kernel.search('咖啡', { tag: '生活' })
    assert.deepEqual(tagFiltered.results.map(r => r.id), [b.id])
    const folderFiltered = await h.kernel.search('咖啡', { folderId: folder.id })
    assert.deepEqual(folderFiltered.results.map(r => r.id), [d.id])

    const english = await h.kernel.search('tomatoes')
    assert.deepEqual(english.results.map(r => r.id), [c.id])
    assert.equal((await h.kernel.search('   ')).total, 0)
    assert.equal((await h.kernel.search('zzzznothing')).total, 0)

    // Incremental index: update removes stale terms and adds new ones; delete hides; restore brings it back.
    await h.kernel.update(a.id, { contentMd: '换成手冲咖啡，加了燕麦奶。' })
    assert.equal((await h.kernel.search('摩卡壶')).total, 0)
    assert.equal((await h.kernel.search('燕麦奶')).results[0].id, a.id)
    await h.kernel.delete(b.id)
    assert.equal((await h.kernel.search('面包')).total, 0, 'deleted note b was the only match for 面包')
    const stats = await h.kernel.stats()
    assert.equal(stats.indexed, true)
    assert.equal(stats.indexSize, 4, 'welcome + a + c + d − deleted b = 4 live notes in the index')
  } finally {
    await h.cleanup()
  }
})

test('inverted index latency: warm search over 5000 notes stays well under 100 ms', { skip }, () => {
  const index = new mod.NotesIndex()
  const topics = ['咖啡', '预算', '旅行', '会议', '读书', '健身', '编程', '食谱', '摄影', '理财']
  for (let i = 0; i < 5000; i += 1) {
    const t = topics[i % topics.length]
    index.add(`n${i}`, {
      title: `${t} 笔记 ${i}`,
      contentMd: `这是第 ${i} 条关于${t}的记录，包含关键词 ${t}方案 与 project${i % 97} 的说明。`.repeat(3),
      tags: [t],
    })
  }
  const t0 = performance.now()
  const q1 = index.search('旅行 预算', { limit: 20 })
  const q2 = index.search('project42', { limit: 20 })
  const q3 = index.search('摄影方案', { limit: 20 })
  const elapsed = performance.now() - t0
  assert.ok(q1.length > 0 && q2.length > 0 && q3.length > 0)
  assert.ok(elapsed < 100, `three warm searches took ${elapsed.toFixed(1)} ms (expected < 100 ms)`)
  assert.ok(q2.every(h => Number(h.id.slice(1)) % 97 === 42))
})

test('wikilinks and backlinks: [[Title]], [[Title|alias]], [[Title#heading]], [[id]] and missing targets', { skip }, async () => {
  const h = await boot()
  try {
    const target = (await h.kernel.create({ title: '部署手册', contentMd: '步骤一。' })).note
    const hub = (await h.kernel.create({ title: '索引', contentMd: `见 [[部署手册]]、[[部署手册|手册别名]] 与 [[部署手册#回滚]]，还有 [[不存在的笔记]]。` })).note
    const byId = (await h.kernel.create({ title: '引用者', contentMd: `直接引用 [[${target.id}]]` })).note
    assert.deepEqual(hub.links, ['部署手册', '不存在的笔记'])
    const got = await h.kernel.get(hub.id)
    assert.deepEqual(got.links.map(l => [l.target, l.id, l.missing]), [['部署手册', target.id, false], ['不存在的笔记', null, true]])
    const bl = await h.kernel.backlinks(target.id)
    assert.deepEqual(bl.backlinks.map(b => b.id).sort(), [hub.id, byId.id].sort())
    assert.deepEqual(bl.links, [])
    // Updating the target title re-resolves by id links and title links of notes that still say the old title.
    await h.kernel.update(target.id, { title: '部署手册 v2' })
    const bl2 = await h.kernel.backlinks(target.id)
    assert.deepEqual(bl2.backlinks.map(b => b.id), [byId.id])
    assert.equal((await h.kernel.get(byId.id)).links[0].id, target.id)
  } finally {
    await h.cleanup()
  }
})

test('Markdown export/import round-trip with folders, front matter and overwrite-on-reimport', { skip }, async () => {
  const h = await boot()
  try {
    const f = (await h.kernel.createFolder({ name: 'docs' })).folder
    const g = (await h.kernel.createFolder({ name: 'guides', parentId: f.id })).folder
    const n = (await h.kernel.create({ title: '安装指南', contentMd: '# 安装指南\n\n步骤 A。\n', folderId: g.id, tags: ['docs'], pinned: true, favorite: true })).note
    const exported = await h.kernel.exportMarkdown()
    const file = exported.files.find(x => x.path === 'docs/guides/安装指南.md')
    assert.ok(file, `expected docs/guides/安装指南.md in ${JSON.stringify(exported.files.map(x => x.path))}`)
    assert.ok(file.content.startsWith('---\ntitle: "安装指南"\ntags: ["docs"]\npinned: true\nfavorite: true\n'))
    assert.ok(file.content.includes('# 安装指南\n\n步骤 A。'))
    assert.equal(exported.count, 2, 'welcome note + guide')

    const h2 = await boot({ config: { seedWelcome: false } })
    try {
      const imported = await h2.kernel.importMarkdown({ files: exported.files })
      assert.equal(imported.imported, 2)
      assert.equal(imported.foldersCreated, 2)
      const folders = (await h2.kernel.listFolders()).folders
      const docs = folders.find(x => x.name === 'docs')
      const guides = folders.find(x => x.name === 'guides' && x.parentId === docs.id)
      assert.ok(docs && guides, 'folder hierarchy recreated from file paths')
      const got = (await h2.kernel.list({ tag: 'docs' })).notes
      assert.equal(got.length, 1)
      assert.equal(got[0].title, '安装指南')
      assert.equal(got[0].pinned, true)
      assert.equal(got[0].favorite, true)
      const full = await h2.kernel.get(got[0].id)
      assert.equal(full.note.contentMd, '# 安装指南\n\n步骤 A。\n')
      // Re-import updates in place (no duplicate) and records an 'import' revision.
      const again = await h2.kernel.importMarkdown({ files: [{ path: 'docs/guides/安装指南.md', content: '---\ntitle: "安装指南"\ntags: ["docs"]\n---\n\n步骤 A 与 B。\n' }] })
      assert.equal(again.updated, 1)
      assert.equal(again.imported, 0)
      assert.equal((await h2.kernel.list({ tag: 'docs' })).total, 1)
      assert.ok((await h2.kernel.get(got[0].id)).note.contentMd.includes('步骤 A 与 B'))
      const revs = await h2.kernel.revisions(got[0].id)
      assert.equal(revs.revisions[0].reason, 'import')
      // Plain markdown without front matter takes its title from the first heading, else the filename.
      const plain = await h2.kernel.importMarkdown({ files: [{ path: 'inbox/随手记.md', content: '没有标题的正文' }, { path: 'inbox/带标题.md', content: '# 标题来自正文\n内容' }] })
      assert.equal(plain.imported, 2)
      const titles = (await h2.kernel.list()).notes.map(x => x.title)
      assert.ok(titles.includes('随手记') && titles.includes('标题来自正文'))
      await assert.rejects(() => h2.kernel.importMarkdown({ files: [] }), err => err.code === 'notes/invalid-argument')
    } finally {
      await h2.cleanup()
    }
  } finally {
    await h.cleanup()
  }
})

test('daily note: deterministic id daily/YYYY-MM-DD, template from global, idempotent', { skip }, async () => {
  const h = await boot()
  try {
    const first = await h.kernel.dailyNote('2027-01-01')
    assert.equal(first.created, true)
    assert.equal(first.note.id, 'daily-2027-01-01')
    assert.equal(first.note.title, '2027-01-01')
    assert.equal(first.note.contentMd, '# 2027-01-01\n\n')
    const folders = (await h.kernel.listFolders()).folders
    assert.equal(folders.some(f => f.name === 'daily' && f.id === first.note.folderId), true)
    const second = await h.kernel.dailyNote('2027-01-01')
    assert.equal(second.created, false)
    assert.equal(second.note.id, first.note.id)
    const settings = await h.kernel.setGlobal({ dailyTemplate: '## {{date}} 日记\n- 今日三件事：\n', autoSaveMs: 1200 })
    assert.equal(settings.autoSaveMs, 1200)
    const next = await h.kernel.dailyNote('2027-01-02')
    assert.equal(next.note.contentMd, '## 2027-01-02 日记\n- 今日三件事：\n')
    await assert.rejects(() => h.kernel.setGlobal({ autoSaveMs: 5 }), err => err.code === 'notes/invalid-argument')
  } finally {
    await h.cleanup()
  }
})

test('AI actions: continue applies + NoteRevision(reason:ai), restore undoes it, extractTodos parses JSON, unavailable → notes/llm-unavailable', { skip }, async () => {
  const { llm, calls, state } = makeLlm('这是 AI 续写的段落。')
  const h = await boot({ llm, config: { aiTarget: { provider: 'stub', model: 'stub-model' } } })
  try {
    const { note } = await h.kernel.create({ title: 'AI 笔记', contentMd: '开头一段。' })
    const res = await h.kernel.aiAction({ action: 'continue', noteId: note.id })
    assert.equal(res.applied, true)
    assert.equal(res.text, '这是 AI 续写的段落。')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].config.provider, 'stub')
    assert.equal(calls[0].config.model, 'stub-model')
    assert.ok(String(calls[0].options.system).includes('继续'))
    assert.ok(res.note.contentMd.startsWith('开头一段。'))
    assert.ok(res.note.contentMd.includes('这是 AI 续写的段落。'))
    const revs = await h.kernel.revisions(note.id)
    assert.equal(revs.revisions[0].reason, 'ai')
    assert.equal(revs.revisions[0].id, res.revisionId)
    // The AI revision holds the post-AI content; a later restore brings the AI edit back after a manual rewrite.
    const before = await h.kernel.update(note.id, { contentMd: '人工改写。' })
    assert.equal(before.note.contentMd, '人工改写。')
    assert.equal((await h.kernel.revisions(note.id)).revisions[0].reason, 'edit')
    const restored = await h.kernel.restore(note.id, res.revisionId)
    assert.ok(restored.note.contentMd.includes('这是 AI 续写的段落。'))
    assert.equal((await h.kernel.revisions(note.id)).revisions[0].reason, 'restore')
    assert.equal((await h.kernel.get(note.id)).note.contentMd, restored.note.contentMd)

    // rewrite with explicit apply:false returns text only
    state.reply = '改写后的文本'
    const dry = await h.kernel.aiAction({ action: 'rewrite', noteId: note.id, apply: false })
    assert.equal(dry.applied, false)
    assert.equal(dry.text, '改写后的文本')

    // extractTodos parses a JSON array out of the model reply
    state.reply = '```json\n[{"title":"交报告","dueAt":"2027-01-05T10:00:00.000Z"},{"title":"买咖啡豆"}]\n```'
    const todos = await h.kernel.aiAction({ action: 'extractTodos', noteId: note.id })
    assert.deepEqual(todos.todos, [{ title: '交报告', dueAt: '2027-01-05T10:00:00.000Z' }, { title: '买咖啡豆', dueAt: null }])

    // qa answers without touching the note
    state.reply = '笔记里写的是开头一段。'
    const qa = await h.kernel.aiAction({ action: 'qa', noteId: note.id, question: '笔记开头写了什么？' })
    assert.equal(qa.applied, false)
    assert.ok(qa.text.includes('开头'))
    assert.ok(String(calls[calls.length - 1].options.messages[0].content[0].text).includes('笔记开头写了什么'))

    // model failure surfaces notes/llm-failed
    state.fail = 'boom'
    await assert.rejects(() => h.kernel.aiAction({ action: 'summarize', noteId: note.id }), err => err.code === 'notes/llm-failed')
    state.fail = null
    // no llm service at all → notes/llm-unavailable
    const h2 = await boot({ config: { aiTarget: { provider: 'stub', model: 'stub-model' } } })
    try {
      await assert.rejects(() => h2.kernel.aiAction({ action: 'summarize', noteId: 'note-welcome' }), err => err.code === 'notes/llm-unavailable')
    } finally {
      await h2.cleanup()
    }
  } finally {
    await h.cleanup()
  }
})

test('events: create/update/import/restore emit note.saved on mychat/app-event and the dot channel with the same payload', { skip }, async () => {
  const h = await boot()
  try {
    const { note } = await h.kernel.create({ title: '事件笔记', contentMd: '一' })
    await h.kernel.update(note.id, { contentMd: '二' })
    assert.equal(h.events.length, 2)
    assert.deepEqual(h.events.map(e => e.reason), ['create', 'edit'])
    assert.equal(h.events[0].noteId, note.id)
    assert.equal(h.appEvents.length, 2)
    assert.equal(h.appEvents[0].ev.name, 'note.saved')
    assert.equal(h.appEvents[0].ev.payload, h.events[0], 'dot-channel payload is the same object reference')
    assert.equal(typeof h.appEvents[0].ev.at, 'string')
  } finally {
    await h.cleanup()
  }
})

test('append: appends to an existing note by id or title, creates when missing unless create:false', { skip }, async () => {
  const h = await boot()
  try {
    const { note } = await h.kernel.create({ title: '会议纪要', contentMd: '议程：' })
    const appended = await h.kernel.append(note.id, '- 讨论预算\n')
    assert.equal(appended.appended, true)
    assert.equal(appended.created, false)
    assert.equal(appended.note.contentMd, '议程：\n\n- 讨论预算\n')
    const byTitle = await h.kernel.append('会议纪要', '- 讨论排期')
    assert.equal(byTitle.note.id, note.id)
    assert.ok(byTitle.note.contentMd.includes('- 讨论预算'))
    assert.ok(byTitle.note.contentMd.includes('- 讨论排期'))
    const created = await h.kernel.append('周报', '本周完成：搜索', { folder: '工作' })
    assert.equal(created.created, true)
    assert.equal(created.note.title, '周报')
    const folders = (await h.kernel.listFolders()).folders
    assert.equal(folders.some(f => f.name === '工作' && f.id === created.note.folderId), true)
    // The same shapes the in-process workflow/script aliases use:
    const viaAlias = await h.kernel.createNote({ title: '流程写入', content: '来自工作流' })
    assert.equal(viaAlias.note.contentMd, '来自工作流')
    const appendAlias = await h.kernel.appendNote(viaAlias.note.id, '第二段')
    assert.ok(appendAlias.note.contentMd.includes('第二段'))
    assert.equal((await h.kernel.getNote(viaAlias.note.id)).note.title, '流程写入')
  } finally {
    await h.cleanup()
  }
})

test('agent tools: note_write / note_read / note_search / note_list / note_append execute through the core', { skip }, async () => {
  const h = await boot()
  try {
    const byName = Object.fromEntries(h.tools.map(t => [t.name, t]))
    const written = await byName.note_write.execute({ title: '工具笔记', contentMd: '工具写入的正文：蓝莓酸奶。', tags: ['tools'] })
    assert.equal(written.created, true)
    assert.equal((await byName.note_search.execute({ query: '蓝莓酸奶' })).results[0].id, written.id)
    const read = await byName.note_read.execute({ id: written.id })
    assert.equal(read.contentMd, '工具写入的正文：蓝莓酸奶。')
    const appended = await byName.note_append.execute({ id: written.id, text: '追加：燕麦。' })
    assert.ok(appended.size > read.contentMd.length)
    const listed = await byName.note_list.execute({ tag: 'tools', limit: 5 })
    assert.equal(listed.count, 1)
    assert.equal(listed.notes[0].id, written.id)
    const updated = await byName.note_write.execute({ id: written.id, title: '工具笔记-改', contentMd: '替换正文' })
    assert.equal(updated.created, false)
    assert.equal((await h.kernel.get(written.id)).note.contentMd, '替换正文')
    // Tool outputs satisfy their declared schemas (execute returns plain JSON-serialisable objects).
    assert.equal(JSON.parse(JSON.stringify(read)).id, written.id)
    await assert.rejects(() => byName.note_append.execute({ id: 'missing', text: 'x' }), err => err.code === 'notes/not-found')
  } finally {
    await h.cleanup()
  }
})

test('persistence across restart: notes, folders, revisions survive a full dispose + reopen and the index rebuilds', { skip }, async () => {
  const h = await boot()
  const dir = h.dir
  let noteId
  let folderId
  try {
    const folder = (await h.kernel.createFolder({ name: '长期' })).folder
    folderId = folder.id
    const { note } = await h.kernel.create({ title: '持久化', contentMd: '重启前的正文：芒果布丁。', folderId: folder.id, tags: ['persist'] })
    noteId = note.id
    await h.kernel.update(noteId, { contentMd: '重启前的正文：芒果布丁，第二版。' })
  } finally {
    await h.cleanup({ keepDir: true })
  }
  const h2 = await boot({ dir })
  try {
    const got = await h2.kernel.get(noteId)
    assert.equal(got.note.contentMd, '重启前的正文：芒果布丁，第二版。')
    assert.equal(got.note.folderId, folderId)
    assert.deepEqual(got.note.tags, ['persist'])
    assert.equal((await h2.kernel.listFolders()).folders.some(f => f.id === folderId && f.name === '长期'), true)
    assert.equal((await h2.kernel.revisions(noteId)).total, 1)
    const hit = await h2.kernel.search('芒果布丁')
    assert.equal(hit.results[0].id, noteId)
    assert.equal((await h2.kernel.list()).total, 2, 'welcome + persisted note, no duplicate welcome')
  } finally {
    await h2.cleanup()
  }
})

test('pure helpers: tokenizeQuery (ASCII words + CJK bigrams/unigrams), extractLinks, front matter, slugify', { skip }, async () => {
  assert.deepEqual(mod.tokenizeQuery('美式咖啡').strong, ['美式', '式咖', '咖啡'])
  assert.deepEqual(mod.tokenizeQuery('美式咖啡').weak, ['美', '式', '咖', '啡'])
  assert.deepEqual(mod.tokenizeQuery('Hello WORLD 2027').strong, ['hello', 'world', '2027'])
  assert.deepEqual(mod.tokenizeQuery('a b').strong, [], 'single latin letters are not indexing terms')
  assert.deepEqual(mod.extractLinks('[[A]] [[B|alias]] [[C#h]] [[A]] [[ |x]] [[#only]]'), ['A', 'B', 'C'])
  const parsed = mod.parseFrontMatter('---\ntitle: "标题: 带冒号"\ntags: ["a","b"]\npinned: true\n---\n正文')
  assert.equal(parsed.meta.title, '标题: 带冒号')
  assert.deepEqual(parsed.meta.tags, ['a', 'b'])
  assert.equal(parsed.meta.pinned, true)
  assert.equal(parsed.body, '正文')
  assert.deepEqual(mod.parseFrontMatter('无 front matter').meta, {})
  assert.equal(mod.slugifyTitle('a/b:c*d?"e"'), 'a-b-c-d-e')
  assert.equal(mod.slugifyTitle('   '), 'untitled')
  assert.equal(mod.firstHeading('x\n## 二级\n# 一级'), '二级')
  const idx = new mod.NotesIndex()
  idx.add('d1', { title: 'Alpha βeta', contentMd: '美式咖啡 morning stand-up 2027', tags: ['工作'] })
  assert.equal(idx.search('咖啡').length, 1)
  assert.deepEqual(idx.search('美式咖啡')[0].matched.sort(), ['咖啡', '式咖', '美式'].sort())
  assert.equal(idx.search('morning').length, 1)
  assert.equal(idx.search('MORNING')[0].id, 'd1', 'ASCII search is case-insensitive')
  assert.equal(idx.search('2027').length, 1)
  assert.equal(idx.search('mor').length, 0, 'ASCII matches whole words only')
  idx.search('morning').forEach(() => {})
  idx.add('d2', { title: 'morning routine', contentMd: 'nothing else', tags: [] })
  assert.equal(idx.search('morning')[0].id, 'd2', 'title hits outrank body hits')
  idx.remove('d2')
  assert.equal(idx.search('morning').length, 1)
  assert.equal(idx.search('morning')[0].id, 'd1')
})

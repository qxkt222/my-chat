// @mychat/kernel-chat — unit + integration tests over the real cordis Context + dsh-storage-domain.
// Pure tests import lib/pure.js directly; integration tests mount the built plugin lib/index.js over
// throw-away temp data roots (assembled kernel node_modules linked by ./_harness.mjs).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { dshModulesAvailable, waitForKernel, makeHarness, loadDsh, mountStorage } from './_harness.mjs'

const pure = await import(pathToFileURL(path.resolve(import.meta.dirname, '..', 'lib', 'pure.js')).href)
if (!dshModulesAvailable()) await waitForKernel(120_000)
const SKIP = dshModulesAvailable() ? false : 'assembled kernel missing (run `node scripts/assemble-kernel.mjs`)'
if (!SKIP) await waitForKernel(120_000)

async function boot(harness, dataRoot) {
  const dsh = await loadDsh(harness)
  const root = dataRoot ?? path.join(harness.dir, `data-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(root, { recursive: true })
  const st = await mountStorage(dsh, root)
  const mod = await harness.load('@mychat/kernel-chat/lib/index.js')
  await st.ctx.plugin(mod.default)
  return { dsh, ctx: st.ctx, svc: st.ctx.get('chat'), dataRoot: root, close: () => st.close() }
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure tests
// ─────────────────────────────────────────────────────────────────────────────

test('pure: k()/unk() round-trip per-record keys (unicode, colons, slashes, underscores)', () => {
  for (const raw of ['mc-work-conv-1', 'mc-tavern-a:b/c', '中文id', 'a_b-c', 'x'.repeat(40), 'sp ace', 'd:1']) {
    const escaped = pure.k(raw)
    assert.match(escaped, /^[A-Za-z0-9_-]+$/, `escaped key must be per-record safe: ${escaped}`)
    assert.equal(pure.unk(escaped), raw)
  }
  assert.equal(pure.conversationKey('mc-work-1'), 'mc-work-1')
  assert.equal(pure.conversationKey('a:b'), 'a_003Ab')
  assert.equal(pure.bookmarkKey('m 1'), 'm_00201')
  // round-trip of a literal string that merely looks like an escape is preserved by k (underscore is escaped)
  assert.equal(pure.unk(pure.k('_0041')), '_0041')
})

test('pure: normalizeChatRecord fills legacy defaults, keeps old fields and preserves createdAt on update', () => {
  const now = '2027-01-01T00:00:00.000Z'
  const fresh = pure.normalizeChatRecord({ id: 'mc-work-new1' }, undefined, now)
  assert.deepEqual(
    { id: fresh.id, kind: fresh.kind, title: fresh.title, workMode: fresh.workMode, modelName: fresh.modelName, characterId: fresh.characterId, personaId: fresh.personaId, summary: fresh.summary, summaryMsgCount: fresh.summaryMsgCount, createdAt: fresh.createdAt, updatedAt: fresh.updatedAt, pinned: fresh.pinned, archived: fresh.archived, project: fresh.project, messageCount: fresh.messageCount, agentPreset: fresh.agentPreset },
    { id: 'mc-work-new1', kind: 'work', title: '', workMode: 'work', modelName: '', characterId: '', personaId: '', summary: '', summaryMsgCount: 0, createdAt: now, updatedAt: now, pinned: false, archived: false, project: null, messageCount: 0, agentPreset: 'mychat-work' },
  )
  assert.equal('legacyId' in fresh, false, 'new 0.6.0 sessions need no legacyId/legacy')
  assert.equal('legacy' in fresh, false)

  // migrated record keeps its legacy payload and unknown fields; patch updates title/pinned, createdAt stays
  const migrated = pure.normalizeChatRecord({ id: 'mc-work-c1', legacyId: 'c1', legacy: { id: 'c1', extra: 1 }, lorebookIds: ['lb1'], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', title: '旧标题', pinned: true }, undefined, now)
  assert.equal(migrated.legacyId, 'c1')
  assert.deepEqual(migrated.legacy, { id: 'c1', extra: 1 })
  assert.deepEqual(migrated.lorebookIds, ['lb1'])
  const patched = pure.normalizeChatRecord({ title: '新标题', project: '' }, migrated, now)
  assert.equal(patched.title, '新标题')
  assert.equal(patched.project, null, 'empty project clears the assignment')
  assert.equal(patched.createdAt, '2026-01-01T00:00:00.000Z')
  assert.equal(patched.updatedAt, now)
  assert.equal(patched.pinned, true, 'unrelated flags survive')
  assert.equal(patched.legacyId, 'c1')
  assert.equal(pure.normalizeChatRecord({ workMode: '' }, undefined, now).workMode, 'work')
  assert.equal(pure.normalizeChatRecord({ pinned: 'yes' }, undefined, now).pinned, false)
})

test('pure: ordering helpers — updateOrder, nextProjectOrder, sortProjects, normalizeKbIds, normalizeDomainConversation', () => {
  assert.deepEqual(pure.updateOrder(['a', 'b'], 'c', true), ['a', 'b', 'c'])
  assert.deepEqual(pure.updateOrder(['a', 'b'], 'a', true), ['b', 'a'], 're-pin moves to the end')
  assert.deepEqual(pure.updateOrder(['a', 'b'], 'a', false), ['b'])
  assert.deepEqual(pure.updateOrder([], 'x', false), [])
  assert.equal(pure.nextProjectOrder([]), 0)
  assert.equal(pure.nextProjectOrder([{ name: 'a', order: 0 }, { name: 'b', order: 3 }]), 4)
  assert.equal(pure.nextProjectOrder([{ name: 'a', order: 0 }, { name: 'b', order: 3 }], 'b'), 1)
  assert.deepEqual(pure.sortProjects([{ name: 'b', order: 2 }, { name: 'a', order: 1 }, { name: 'c', order: 1 }]).map(p => p.name), ['a', 'c', 'b'])
  assert.deepEqual(pure.normalizeKbIds(['kb1', 'kb2', 'kb1']), ['kb1', 'kb2'])
  assert.throws(() => pure.normalizeKbIds('kb1'), TypeError)
  assert.throws(() => pure.normalizeKbIds([1]), TypeError)
  assert.throws(() => pure.requirePatch(null), TypeError)
  // migrated tavern/sim records: id = legacy id, sessionId stripped
  assert.deepEqual(pure.normalizeDomainConversation({ id: 'legacy-1', sessionId: 'mc-tavern-legacy-1', title: 't' }, 'mc-tavern-legacy-1'), { id: 'legacy-1', title: 't' })
  assert.deepEqual(pure.normalizeDomainConversation({ title: 't' }, 'mc-sim-x'), { title: 't', id: 'mc-sim-x' })
})

// ─────────────────────────────────────────────────────────────────────────────
// Integration tests
// ─────────────────────────────────────────────────────────────────────────────

test('chat integration: ping, empty state and initial global', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-chat'])
  const env = await boot(harness)
  try {
    const { svc } = env
    assert.deepEqual(svc.ping(), { pong: true, namespace: 'chat', package: '@mychat/kernel-chat', stub: false })
    assert.deepEqual(await svc.listConversations(), [])
    assert.equal(await svc.getConversation('missing'), null)
    assert.deepEqual(await svc.listProjects(), [])
    assert.deepEqual(await svc.listBookmarks(), [])
    assert.deepEqual(await svc.listQuickReplies(), [])
    assert.deepEqual(await svc.listPromptChains(), [])
    assert.deepEqual(await svc.getGlobal(), { schemaVersion: 1, active: { work: null, chat: null }, pinnedOrder: [], archivedOrder: [], updatedAt: null })
    assert.deepEqual(await svc.getConversationKb('s1'), { sessionId: 's1', kbIds: [] })
  } finally {
    await env.close()
    harness.cleanup()
  }
})

test('chat integration: conversation upsert / get / patch semantics and error codes', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-chat'])
  const env = await boot(harness)
  try {
    const { svc } = env
    const created = await svc.putConversation({ id: 'mc-work-new1', title: '新会话' })
    assert.equal(created.workMode, 'work')
    assert.equal(created.agentPreset, 'mychat-work')
    assert.equal(created.pinned, false)
    assert.equal(created.project, null)
    assert.equal(created.legacyId, undefined)
    assert.ok(created.createdAt && created.updatedAt)

    // upsert merges onto the existing record and preserves createdAt
    const updated = await svc.putConversation({ id: 'mc-work-new1', modelName: 'deepseek-chat', messageCount: 4 })
    assert.equal(updated.createdAt, created.createdAt)
    assert.equal(updated.title, '新会话', 'omitted fields survive an upsert')
    assert.equal(updated.modelName, 'deepseek-chat')
    assert.equal(updated.messageCount, 4)

    // migrated-shaped record (legacyId/legacy/lorebookIds) is stored verbatim
    const legacy = await svc.putConversation({ id: 'mc-work-c1', legacyId: 'c1', legacy: { id: 'c1', work_mode: 'chat' }, workMode: 'chat', lorebookIds: ['lb1'], title: '旧会话', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' })
    assert.equal(legacy.legacyId, 'c1')
    assert.deepEqual(legacy.legacy, { id: 'c1', work_mode: 'chat' })
    assert.equal(legacy.workMode, 'chat')

    // get / list
    const got = await svc.getConversation('mc-work-c1')
    assert.equal(got.legacyId, 'c1')
    assert.equal((await svc.listConversations()).length, 2)

    // patch: shallow merge, bumps updatedAt, cannot change id
    const patched = await svc.patchConversation('mc-work-c1', { title: '改名', summary: '摘要', summaryMsgCount: 2 })
    assert.equal(patched.title, '改名')
    assert.equal(patched.summary, '摘要')
    assert.equal(patched.summaryMsgCount, 2)
    assert.equal(patched.modelName, '', 'unrelated fields untouched')
    assert.equal(patched.createdAt, '2026-01-01T00:00:00.000Z')
    assert.ok(patched.updatedAt > '2026-01-02T00:00:00.000Z')
    await assert.rejects(svc.patchConversation('ghost', { title: 'x' }), err => err.code === 'chat/not-found')
    await assert.rejects(svc.patchConversation('mc-work-c1', { id: 'other' }), err => err.code === 'chat/invalid-argument')
    await assert.rejects(svc.patchConversation('mc-work-c1', 'nope'), err => err.code === 'chat/invalid-argument')
    await assert.rejects(svc.putConversation({ title: 'no id' }), err => err.code === 'chat/invalid-argument')
    await assert.rejects(svc.putConversation(null), err => err.code === 'chat/invalid-argument')
  } finally {
    await env.close()
    harness.cleanup()
  }
})

test('chat integration: pin / archive keep global order arrays; delete cleans bookmarks, conv_kb, order and project members', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-chat'])
  const env = await boot(harness)
  try {
    const { svc } = env
    await svc.putConversation({ id: 's1', title: 'one' })
    await svc.putConversation({ id: 's2', title: 'two' })
    await svc.putConversation({ id: 's3', title: 'three' })
    let pinned = await svc.pinConversation('s1', true)
    assert.equal(pinned.pinned, true)
    await svc.pinConversation('s3', true)
    assert.deepEqual((await svc.getGlobal()).pinnedOrder, ['s1', 's3'])
    // repinning moves to the end; unpinning removes
    await svc.pinConversation('s1', true)
    assert.deepEqual((await svc.getGlobal()).pinnedOrder, ['s3', 's1'])
    await svc.pinConversation('s3', false)
    assert.deepEqual((await svc.getGlobal()).pinnedOrder, ['s1'])
    // pinned + archived may both hold (legacy independent arrays)
    const both = await svc.archiveConversation('s1', true)
    assert.equal(both.pinned, true)
    assert.equal(both.archived, true)
    assert.deepEqual((await svc.getGlobal()).archivedOrder, ['s1'])
    await svc.archiveConversation('s2', true)
    assert.deepEqual((await svc.getGlobal()).archivedOrder, ['s1', 's2'])
    // setting pinned through putConversation keeps the global order in sync too
    await svc.putConversation({ id: 's2', pinned: true })
    assert.deepEqual((await svc.getGlobal()).pinnedOrder, ['s1', 's2'])
    await assert.rejects(svc.pinConversation('ghost', true), err => err.code === 'chat/not-found')

    // related rows for s1
    await svc.setBookmark('m1', 's1', true)
    await svc.setBookmark('m2', 's1', true)
    await svc.setBookmark('m3', 's2', true)
    await svc.setConversationKb('s1', ['kb1'])
    await svc.putProject({ name: '工作', members: ['s1', 's2'] })

    assert.deepEqual(await svc.deleteConversation('s1'), { deleted: true })
    assert.equal(await svc.getConversation('s1'), null)
    assert.deepEqual((await svc.listBookmarksBySession('s1')), [])
    assert.deepEqual((await svc.listBookmarksBySession('s2')), ['m3'])
    assert.deepEqual(await svc.getConversationKb('s1'), { sessionId: 's1', kbIds: [] })
    const g = await svc.getGlobal()
    assert.equal(g.pinnedOrder.includes('s1'), false)
    assert.equal(g.archivedOrder.includes('s1'), false)
    assert.deepEqual((await svc.listProjects())[0].members, ['s2'])
    assert.deepEqual(await svc.deleteConversation('s1'), { deleted: false })
  } finally {
    await env.close()
    harness.cleanup()
  }
})

test('chat integration: projects (assign, auto-create, rename, delete, reorder) and project errors', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-chat'])
  const env = await boot(harness)
  try {
    const { svc } = env
    for (const id of ['s1', 's2', 's3']) await svc.putConversation({ id })
    // assigning to a new project creates it at the end and records membership
    const assigned = await svc.setConversationProject('s1', 'Alpha')
    assert.equal(assigned.project, 'Alpha')
    assert.deepEqual((await svc.listProjects()).map(p => [p.name, p.order, p.members]), [['Alpha', 0, ['s1']]])
    await svc.setConversationProject('s2', 'Alpha')
    assert.deepEqual((await svc.listProjects())[0].members, ['s1', 's2'])
    await svc.setConversationProject('s3', 'Beta')
    let projects = await svc.listProjects()
    assert.deepEqual(projects.map(p => [p.name, p.order]), [['Alpha', 0], ['Beta', 1]])

    // move s1 from Alpha to Beta
    await svc.setConversationProject('s1', 'Beta')
    projects = await svc.listProjects()
    assert.deepEqual(projects.find(p => p.name === 'Alpha').members, ['s2'])
    assert.deepEqual(projects.find(p => p.name === 'Beta').members, ['s3', 's1'])

    // reorderProjects: listed names first in order, unlisted keep relative order after
    const reordered = await svc.reorderProjects(['Beta', 'Alpha', 'ghost'])
    assert.deepEqual(reordered.map(p => [p.name, p.order]), [['Beta', 0], ['Alpha', 1]])

    // rename moves conversations and keeps membership
    const renamed = await svc.renameProject('Beta', 'Gamma')
    assert.equal(renamed.name, 'Gamma')
    assert.deepEqual(renamed.members, ['s3', 's1'])
    assert.equal((await svc.getConversation('s1')).project, 'Gamma')
    assert.deepEqual((await svc.listProjects()).map(p => p.name), ['Gamma', 'Alpha'])
    await assert.rejects(svc.renameProject('Gamma', 'Alpha'), err => err.code === 'chat/conflict')
    await assert.rejects(svc.renameProject('ghost', 'X'), err => err.code === 'chat/not-found')
    assert.equal((await svc.renameProject('Gamma', 'Gamma')).name, 'Gamma')

    // putProject upsert: explicit order kept; default order appends
    const p = await svc.putProject({ name: 'Alpha', order: 7 })
    assert.equal(p.order, 7)
    assert.deepEqual(p.members, ['s2'], 'existing members survive a metadata upsert')
    const appended = await svc.putProject({ name: 'Delta' })
    assert.equal(appended.order, 8)

    // deleteProject clears conversation.project
    assert.deepEqual(await svc.deleteProject('Gamma'), { deleted: true })
    assert.equal((await svc.getConversation('s1')).project, null)
    assert.equal((await svc.getConversation('s3')).project, null)
    assert.deepEqual(await svc.deleteProject('Gamma'), { deleted: false })
    await assert.rejects(svc.setConversationProject('ghost', 'Alpha'), err => err.code === 'chat/not-found')
    await assert.rejects(svc.putProject({ name: '' }), err => err.code === 'chat/invalid-argument')
    // clearing the project removes membership
    await svc.setConversationProject('s2', null)
    assert.equal((await svc.getConversation('s2')).project, null)
    assert.deepEqual((await svc.listProjects()).find(x => x.name === 'Alpha').members, [])
  } finally {
    await env.close()
    harness.cleanup()
  }
})

test('chat integration: bookmarks, conv_kb, quick_replies, prompt_chains and active pointers', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-chat'])
  const env = await boot(harness)
  try {
    const { svc } = env
    // bookmarks keyed by messageId
    assert.deepEqual(await svc.setBookmark('m1', 's1', true), { bookmarked: true })
    await svc.setBookmark('m 2', 's2', true)
    let marks = await svc.listBookmarks()
    assert.equal(marks.length, 2)
    assert.deepEqual(marks.find(m => m.messageId === 'm 2'), { messageId: 'm 2', sessionId: 's2', bookmarked: true })
    assert.deepEqual((await svc.listBookmarksBySession('s1')).sort(), ['m1'])
    assert.deepEqual(await svc.setBookmark('m1', 's1', false), { bookmarked: false })
    assert.deepEqual(await svc.listBookmarksBySession('s1'), [])
    await assert.rejects(svc.setBookmark('', 's1', true), err => err.code === 'chat/invalid-argument')
    await assert.rejects(svc.setBookmark('m9', '', true), err => err.code === 'chat/invalid-argument')

    // conv_kb
    assert.deepEqual(await svc.setConversationKb('s1', ['kb1', 'kb2', 'kb1']), { sessionId: 's1', kbIds: ['kb1', 'kb2'] })
    assert.deepEqual(await svc.getConversationKb('s1'), { sessionId: 's1', kbIds: ['kb1', 'kb2'] })
    await assert.rejects(svc.setConversationKb('s1', 'kb1'), err => err.code === 'chat/invalid-argument')

    // quick replies (id-keyed, opaque payload)
    const reply = await svc.putQuickReply({ id: 'qr1', title: '问候', content: '你好', order: 0 })
    assert.equal(reply.content, '你好')
    await svc.putQuickReply({ id: 'qr1', content: '您好' })
    assert.equal((await svc.listQuickReplies()).length, 1)
    assert.equal((await svc.listQuickReplies())[0].content, '您好')
    assert.equal((await svc.listQuickReplies())[0].title, '问候')
    assert.deepEqual(await svc.deleteQuickReply('qr1'), { deleted: true })
    assert.deepEqual(await svc.deleteQuickReply('qr1'), { deleted: false })
    await assert.rejects(svc.putQuickReply({ content: 'no id' }), err => err.code === 'chat/invalid-argument')

    // prompt chains
    await svc.putPromptChain({ id: 'pc1', name: '链', steps: [{ role: 'user', content: 'a' }] })
    assert.equal((await svc.listPromptChains())[0].steps.length, 1)
    assert.deepEqual(await svc.deletePromptChain('pc1'), { deleted: true })
    assert.deepEqual(await svc.deletePromptChain('pc1'), { deleted: false })
    await assert.rejects(svc.putPromptChain(null), err => err.code === 'chat/invalid-argument')

    // active pointers
    const g1 = await svc.setActiveConversation('work', 's1')
    assert.deepEqual(g1.active, { work: 's1', chat: null })
    const g2 = await svc.setActiveConversation('chat', 'c9')
    assert.deepEqual(g2.active, { work: 's1', chat: 'c9' })
    const g3 = await svc.setActiveConversation('work', null)
    assert.deepEqual(g3.active, { work: null, chat: 'c9' })
    assert.ok(typeof g3.updatedAt === 'string')
    await assert.rejects(svc.setActiveConversation('other', 'x'), err => err.code === 'chat/invalid-argument')
    assert.deepEqual((await svc.getGlobal()).active, { work: null, chat: 'c9' })
  } finally {
    await env.close()
    harness.cleanup()
  }
})

test('chat.tavern.*: migrated-shaped records, put/patch/delete, lorebooks, personas and global (W8-B data plane)', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-chat'])
  const env = await boot(harness)
  try {
    const { svc } = env
    // migrated conversation record: id = legacy id, no sessionId; key = k('mc-tavern-<legacy>')
    await svc['tavern.putConversation']({ sessionId: 'mc-tavern-abc', id: 'abc', character_id: 'c1', title: '酒馆会话', variables: { mood: 'happy' }, pinned: '伏笔' })
    const got = await svc['tavern.getConversation']('mc-tavern-abc')
    assert.equal(got.sessionId, 'mc-tavern-abc')
    assert.equal(got.id, 'abc')
    assert.equal(got.character_id, 'c1')
    assert.deepEqual(got.variables, { mood: 'happy' })
    assert.equal('messages' in got, false, 'message bodies live in the DSH session log only')
    assert.equal(await svc['tavern.getConversation']('ghost'), null)

    const listed = await svc['tavern.listConversations']()
    assert.equal(listed.length, 1)
    assert.equal(listed[0].sessionId, 'mc-tavern-abc')

    // patch: shallow merge, sessionId never stored; missing → chat/not-found
    const patched = await svc['tavern.patchConversation']('mc-tavern-abc', { summary: '摘要', note: '注意', pinned: '新伏笔', sessionId: 'evil' })
    assert.equal(patched.summary, '摘要')
    assert.equal(patched.note, '注意')
    assert.equal(patched.pinned, '新伏笔')
    assert.equal(patched.sessionId, 'mc-tavern-abc')
    assert.equal(patched.character_id, 'c1')
    assert.deepEqual(patched.variables, { mood: 'happy' })
    const stored = await svc['tavern.getConversation']('mc-tavern-abc')
    assert.equal(stored.summary, '摘要')
    assert.equal(stored.sessionId, 'mc-tavern-abc')
    await assert.rejects(svc['tavern.patchConversation']('ghost', { a: 1 }), err => err.code === 'chat/not-found')
    await assert.rejects(svc['tavern.putConversation']({ title: 'no sessionId' }), err => err.code === 'chat/invalid-argument')

    // session ids with special characters survive the k() round-trip; id defaults to sessionId when absent
    await svc['tavern.putConversation']({ sessionId: 'mc-tavern-群聊:1', title: '群聊' })
    const special = await svc['tavern.getConversation']('mc-tavern-群聊:1')
    assert.equal(special.sessionId, 'mc-tavern-群聊:1')
    assert.equal(special.id, 'mc-tavern-群聊:1')
    assert.equal((await svc['tavern.listConversations']()).length, 2)

    assert.deepEqual(await svc['tavern.deleteConversation']('mc-tavern-群聊:1'), { deleted: true })
    assert.deepEqual(await svc['tavern.deleteConversation']('mc-tavern-群聊:1'), { deleted: false })

    // lorebooks
    await svc['tavern.putLorebook']({ id: 'lb1', name: '世界书', entries: [{ keys: ['龙'], content: '...' }] })
    assert.equal((await svc['tavern.listLorebooks']()).length, 1)
    assert.deepEqual((await svc['tavern.getLorebook']('lb1')).entries[0].keys, ['龙'])
    await svc['tavern.putLorebook']({ id: 'lb1', name: '改名' })
    assert.equal((await svc['tavern.getLorebook']('lb1')).name, '改名')
    assert.equal((await svc['tavern.getLorebook']('lb1')).entries.length, 1, 'upsert keeps old fields')
    assert.deepEqual(await svc['tavern.deleteLorebook']('lb1'), { deleted: true })
    assert.equal(await svc['tavern.getLorebook']('lb1'), null)
    await assert.rejects(svc['tavern.putLorebook']({ name: 'x' }), err => err.code === 'chat/invalid-argument')

    // personas
    await svc['tavern.putPersona']({ id: 'p1', name: '我', description: '用户角色', lorebookIds: ['lb1'] })
    assert.equal((await svc['tavern.listPersonas']()).length, 1)
    assert.equal((await svc['tavern.getPersona']('p1')).name, '我')
    assert.deepEqual(await svc['tavern.deletePersona']('p1'), { deleted: true })
    assert.equal(await svc['tavern.getPersona']('p1'), null)

    // global
    assert.deepEqual(await svc['tavern.getGlobal'](), { schemaVersion: 1, activePersonaId: null, enabledLorebookIds: [], globalLorebook: null })
    const g = await svc['tavern.patchGlobal']({ activePersonaId: 'p1', enabledLorebookIds: ['lb1', 'lb2'], globalLorebook: { entries: [] } })
    assert.deepEqual(g, { schemaVersion: 1, activePersonaId: 'p1', enabledLorebookIds: ['lb1', 'lb2'], globalLorebook: { entries: [] } })
    const g2 = await svc['tavern.patchGlobal']({ enabledLorebookIds: [] })
    assert.equal(g2.activePersonaId, 'p1', 'patchGlobal merges top-level keys')
    assert.deepEqual(g2.enabledLorebookIds, [])
    await assert.rejects(svc['tavern.patchGlobal']({ enabledLorebookIds: 'lb1' }), err => err.code === 'chat/invalid-argument')
    await assert.rejects(svc['tavern.patchGlobal']({ activePersonaId: 5 }), err => err.code === 'chat/invalid-argument')
  } finally {
    await env.close()
    harness.cleanup()
  }
})

test('chat.sim.*: conversation CRUD + global defaults (W8-C data plane)', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-chat'])
  const env = await boot(harness)
  try {
    const { svc } = env
    await svc['sim.putConversation']({ sessionId: 'mc-sim-x1', id: 'x1', type: 'world', stateMode: 'table', worldState: { day: 1 }, timeline: [] })
    const got = await svc['sim.getConversation']('mc-sim-x1')
    assert.equal(got.sessionId, 'mc-sim-x1')
    assert.equal(got.type, 'world')
    assert.deepEqual(got.worldState, { day: 1 })
    assert.equal((await svc['sim.listConversations']()).length, 1)
    const patched = await svc['sim.patchConversation']('mc-sim-x1', { timeLabel: '第2天', worldState: { day: 2 } })
    assert.equal(patched.timeLabel, '第2天')
    assert.deepEqual(patched.worldState, { day: 2 })
    assert.equal(patched.type, 'world')
    await assert.rejects(svc['sim.patchConversation']('ghost', {}), err => err.code === 'chat/not-found')
    assert.equal(await svc['sim.getConversation']('ghost'), null)
    await assert.rejects(svc['sim.putConversation'](null), err => err.code === 'chat/invalid-argument')
    assert.deepEqual(await svc['sim.getGlobal'](), { schemaVersion: 1, defaults: null })
    assert.deepEqual(await svc['sim.patchGlobal']({ defaults: { rounds: 3, pacing: 'slow' } }), { schemaVersion: 1, defaults: { rounds: 3, pacing: 'slow' } })
    await assert.rejects(svc['sim.patchGlobal']({ defaults: 'x' }), err => err.code === 'chat/invalid-argument')
    assert.deepEqual(await svc['sim.deleteConversation']('mc-sim-x1'), { deleted: true })
    assert.deepEqual(await svc['sim.deleteConversation']('mc-sim-x1'), { deleted: false })
  } finally {
    await env.close()
    harness.cleanup()
  }
})

test('chat integration: all three domains persist across a restart (files on disk under the same data root)', { skip: SKIP }, async () => {
  const harness = makeHarness(['kernel-chat'])
  const first = await boot(harness)
  const dataRoot = first.dataRoot
  try {
    await first.svc.putConversation({ id: 'mc-work-p1', title: '持久化', pinned: true })
    await first.svc.setConversationKb('mc-work-p1', ['kb9'])
    await first.svc.setBookmark('msg-9', 'mc-work-p1', true)
    await first.svc['tavern.putConversation']({ sessionId: 'mc-tavern-p1', id: 'p1', title: '酒馆持久化' })
    await first.svc['sim.putConversation']({ sessionId: 'mc-sim-p1', id: 'p1', title: '推演持久化' })
    await first.svc['tavern.patchGlobal']({ activePersonaId: 'p1' })
    await first.close()
  } catch (error) {
    await first.close()
    harness.cleanup()
    throw error
  }
  const second = await boot(harness, dataRoot)
  try {
    assert.equal((await second.svc.getConversation('mc-work-p1')).title, '持久化')
    assert.equal((await second.svc.getGlobal()).pinnedOrder.includes('mc-work-p1'), true)
    assert.deepEqual(await second.svc.listBookmarksBySession('mc-work-p1'), ['msg-9'])
    assert.deepEqual((await second.svc.getConversationKb('mc-work-p1')).kbIds, ['kb9'])
    assert.equal((await second.svc['tavern.getConversation']('mc-tavern-p1')).title, '酒馆持久化')
    assert.equal((await second.svc['sim.getConversation']('mc-sim-p1')).title, '推演持久化')
    assert.equal((await second.svc['tavern.getGlobal']()).activePersonaId, 'p1')
  } finally {
    await second.close()
    harness.cleanup()
  }
})

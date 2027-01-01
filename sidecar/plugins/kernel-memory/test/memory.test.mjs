// @mychat/kernel-memory unit tests: Rust-parity keyword embedding (golden digests computed from the
// legacy v0.5.0 Rust `keyword_embed`), embedding codec, ranking, domain CRUD over the real DSH
// storage-domain stack, tools, and the ≤8KB agent/pre-step injection.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

/** Build a real cordis Context mounting storage + storage-json + storage-domain + a recording fake `tools`. */
async function boot(overrides = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w5c-memory-'))
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: path.join(dir, 'data') })
  await ctx.plugin(storageDomain, { backend: 'json' })
  const tools = []
  ctx.provide('tools', {
    register(tool) {
      tools.push(tool)
      return () => {}
    },
  })
  await ctx.plugin(mod.default, overrides)
  const kernel = ctx.get('memory')
  return {
    dir,
    ctx,
    kernel,
    tools,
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

function digestF32(vec) {
  const buf = Buffer.alloc(vec.length * 4)
  for (let i = 0; i < vec.length; i += 1) buf.writeFloatLE(vec[i], i * 4)
  return createHash('sha256').update(buf).digest('hex')
}

// Golden digests: sha256 of the 1024-byte f32 LE vectors produced by the original Rust
// `rag::embedder::keyword_embed` (v0.5.0 9ebddc2) compiled unmodified with rustc.
const GOLDEN = {
  '用户偏好中文': { sha256: '7c26c7fdace7bb86f1e30c28536858d0cb47d32518ed312da0cc7c23e4083d3e', nonzero: 6, sample: [[33, 0.408248276], [159, 0.408248276], [237, 0.408248276]] },
  'hello world Hello': { sha256: 'fd320c9dc411dbb85332848b2fe0cdb43a9cece79f9508e4f486e21b58e4815a', nonzero: 14, sample: [[6, 0.185695335], [18, 0.371390671], [11, 0.185695335]] },
  '人工智能 AI 记忆 测试': { sha256: '2c039d67263ed5f58e6bc1d296cea9e74fc14b36766c2b921d204626dc0583cc', nonzero: 12, sample: [[45, 0.196116135], [47, 0.588348389], [85, 0.392232269]] },
  '': { sha256: '5f70bf18a086007016e948b04aed3b82103a36bea41755b6cddfaf10ace3c6ef', nonzero: 0, sample: [] },
  '  hello, world! 你好，世界！ ': { sha256: '834d8a181ee077e4401554033296a3173f0676d8135ef31f358f886399bf0c31', nonzero: 24, sample: [[3, 0.192450091], [6, 0.192450091], [18, 0.192450091]] },
  '用户喜欢喝美式咖啡，不加糖。': { sha256: '249d7e9e278a5c3dd2fd0552c1377f4c202dcf476a2f553b0f34d4ac9c1f57ee', nonzero: 14, sample: [[5, 0.267261237], [45, 0.267261237], [90, 0.267261237]] },
}

test('keywordEmbed is a bit-exact port of the legacy Rust keyword_embed (golden digests)', { skip }, () => {
  for (const [text, golden] of Object.entries(GOLDEN)) {
    const vec = mod.keywordEmbed(text)
    assert.equal(vec.length, 256)
    assert.equal(digestF32(vec), golden.sha256, `digest mismatch for ${JSON.stringify(text)}`)
    let nonzero = 0
    for (let i = 0; i < 256; i += 1) if (vec[i] !== 0) nonzero += 1
    assert.equal(nonzero, golden.nonzero, `nonzero count for ${JSON.stringify(text)}`)
    for (const [index, value] of golden.sample) assert.ok(Math.abs(vec[index] - value) < 1e-8, `sample ${index} for ${JSON.stringify(text)}`)
  }
})

test('embedding codec: f32le-b64 round trip, malformed → null, cosine rejects dimension mismatch', { skip }, () => {
  const vec = mod.keywordEmbed('用户偏好中文')
  const record = mod.encodeEmbedding(vec, 'keyword')
  assert.equal(record.encoding, 'f32le-b64')
  assert.equal(record.dim, 256)
  assert.equal(record.provider, 'keyword')
  assert.equal(Buffer.from(record.data, 'base64').length, 1024)
  const decoded = mod.decodeEmbedding(record)
  assert.deepEqual(Array.from(decoded), Array.from(vec))
  // Self-similarity is ~1 in f32.
  assert.ok(Math.abs(mod.cosine(vec, decoded) - 1) < 1e-6)
  // Malformed inputs read as absent (never throw).
  assert.equal(mod.decodeEmbedding(undefined), null)
  assert.equal(mod.decodeEmbedding({ encoding: 'f32le-b64', dim: 256, provider: 'keyword', data: 'AA==' }), null)
  assert.equal(mod.decodeEmbedding({ encoding: 'other', dim: 256, provider: 'keyword', data: record.data }), null)
  // Dimension mismatch → 0 (legacy rank_vector semantics).
  assert.equal(mod.cosine(new Float32Array([1, 0]), new Float32Array([1, 0, 0])), 0)
  assert.equal(mod.cosine(new Float32Array([0, 0]), new Float32Array([1, 0])), 0)
})

test('normalisation helpers: tags, weights, importance, ordering, user-text extraction', { skip }, () => {
  assert.deepEqual(mod.normalizeTags([' a ', 'b', 'a', '', 3, null, 'c']), ['a', 'b', 'c'])
  assert.deepEqual(mod.normalizeTags('not-an-array'), [])
  assert.equal(mod.normalizeWeight(0), 1)
  assert.equal(mod.normalizeWeight(-3), 1)
  assert.equal(mod.normalizeWeight(Number.NaN), 1)
  assert.equal(mod.normalizeWeight(2), 2)
  assert.equal(mod.importanceFactor(2), 1.2)
  assert.equal(mod.importanceFactor(1), 1)
  assert.equal(mod.importanceFactor(0), 1) // legacy weight 0 is not a penalty
  const ordered = mod.sortByUpdatedDesc([
    { id: 'a', updatedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'c', updatedAt: '2026-03-01T00:00:00.000Z' },
    { id: 'b', updatedAt: '2026-02-01T00:00:00.000Z' },
  ])
  assert.deepEqual(ordered.map(r => r.id), ['c', 'b', 'a'])
  // Only human-authored user/message sources feed the injection query.
  const text = mod.extractUserText([
    { role: 'user', source: { kind: 'time-context', form: 'snapshot' }, content: [{ type: 'text', text: 'clock' }] },
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '我喜欢美式咖啡' }] },
    { role: 'assistant', content: [{ type: 'text', text: '好的' }] },
  ])
  assert.equal(text, '我喜欢美式咖啡')
  assert.equal(mod.extractUserText([]), '')
})

test('domain CRUD: save/list/get/delete persist to mychat_memory per-record files; weight normalised', { skip }, async () => {
  const k = await boot()
  try {
    assert.deepEqual(k.kernel.ping(), { pong: true, namespace: 'memory', package: '@mychat/kernel-memory', stub: false })
    const created = await k.kernel.save({ content: '用户喜欢喝美式咖啡，不加糖。', tags: ['偏好', '饮食'], weight: 0 })
    assert.equal(created.created, true)
    const id = created.memory.id
    assert.ok(typeof id === 'string' && id.length > 0)
    assert.equal(created.memory.weight, 1, 'legacy normalize_weight: 0 → 1.0')
    assert.equal(created.memory.hasEmbedding, true)
    assert.equal(created.memory.embedding, undefined, 'views never carry the embedding blob')
    // Persisted as a per-record document under <dataRoot>/mychat_memory/memories/<key>.json.
    const file = path.join(k.dir, 'data', 'mychat_memory', 'memories', `${id}.json`)
    assert.equal(existsSync(file), true, `expected per-record file ${file}`)
    const stored = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(stored.record.content, '用户喜欢喝美式咖啡，不加糖。')
    assert.equal(stored.record.embedding.data, mod.encodeEmbedding(mod.keywordEmbed('用户喜欢喝美式咖啡，不加糖。')).data)
    // Update: keeps createdAt, bumps updatedAt, recomputes embedding.
    const updated = await k.kernel.save({ id, content: '用户改喝拿铁。', tags: ['饮食'], weight: 2, enabled: false })
    assert.equal(updated.created, false)
    assert.equal(updated.memory.createdAt, created.memory.createdAt)
    assert.ok(updated.memory.updatedAt >= created.memory.updatedAt)
    assert.equal(updated.memory.weight, 2)
    assert.equal(updated.memory.enabled, false)
    const list = await k.kernel.list()
    assert.equal(list.total, 1)
    assert.equal(list.memories[0].content, '用户改喝拿铁。')
    const got = await k.kernel.get(id)
    assert.equal(got.memory.id, id)
    assert.equal((await k.kernel.get('missing-id')).memory, null)
    // Invalid input is rejected as memory/invalid-argument (RemoteError code preserved).
    await assert.rejects(() => k.kernel.save({ content: '   ' }), err => err.code === 'memory/invalid-argument')
    const created2 = await k.kernel.create('第二条记忆 hello world', ['杂项'])
    assert.equal(created2.created, true)
    assert.equal((await k.kernel.list()).total, 2)
    const del = await k.kernel.delete(id)
    assert.equal(del.deleted, true)
    assert.equal(existsSync(file), false)
    assert.equal((await k.kernel.delete(id)).deleted, false)
  } finally {
    await k.cleanup()
  }
})

test('search: relevance × freshness × importance, tag filter, disabled excluded, topK clamp', { skip }, async () => {
  const k = await boot()
  try {
    const a = await k.kernel.save({ content: '用户喜欢喝美式咖啡，不加糖。', tags: ['饮食'], weight: 1 })
    const b = await k.kernel.save({ content: '用户的猫叫团子。', tags: ['宠物'], weight: 1 })
    const c = await k.kernel.save({ content: '用户喝咖啡不加糖，偏好美式咖啡。', tags: ['饮食', '偏好'], weight: 2 })
    const d = await k.kernel.save({ content: '关于咖啡的记忆但已停用', tags: ['饮食'], enabled: false })
    const hit = await k.kernel.search('美式咖啡', { topK: 5 })
    assert.ok(hit.total >= 1)
    assert.ok(hit.results.every(r => r.score > 0 && r.similarity > 0))
    assert.equal(hit.results.some(r => r.id === b.memory.id), false, 'unrelated pet memory has zero cosine')
    assert.equal(hit.results.some(r => r.id === d.memory.id), false, 'disabled memories are excluded')
    // Both coffee memories match; the favourited one (weight 2 → ×1.2) ranks first.
    const ids = hit.results.map(r => r.id)
    assert.deepEqual(ids.slice(0, 2), [c.memory.id, a.memory.id])
    assert.ok(hit.results[0].score > hit.results[1].score)
    // Tag filter keeps only memories carrying at least one requested tag.
    const pet = await k.kernel.search('咖啡', { tags: ['宠物'] })
    assert.deepEqual(pet.results, [])
    const drink = await k.kernel.search('咖啡', { tags: ['饮食'], topK: 1 })
    assert.equal(drink.results.length, 1)
    // includeDisabled surfaces the disabled match.
    const all = await k.kernel.search('咖啡', { includeDisabled: true })
    assert.equal(all.results.some(r => r.id === d.memory.id), true)
    // Empty query is rejected; tag summary is most-frequent first.
    await assert.rejects(() => k.kernel.search('  ', {}), err => err.code === 'memory/invalid-argument')
    const tags = await k.kernel.tags()
    assert.equal(tags.tags[0].tag, '饮食')
    assert.equal(tags.tags[0].count, 3)
  } finally {
    await k.cleanup()
  }
})

test('reembed: repairs missing / non-keyword embeddings, leaves good keyword vectors untouched', { skip }, async () => {
  const k = await boot()
  try {
    const table = (await k.kernel.list()).memories
    assert.equal(table.length, 0)
    // Seed records the way a damaged legacy store would look: no embedding, and an 'openai' embedding.
    const good = mod.encodeEmbedding(mod.keywordEmbed('已经正确的向量'), 'keyword')
    const first = await k.kernel.save({ content: '已经正确的向量' })
    assert.equal(first.created, true)
    // Overwrite the persisted record with a provider:'openai' embedding and add a second with none.
    const domain = k.ctx.storageDomain.get('mychat_memory')
    const memTable = domain.table('memories')
    const key1 = first.memory.id
    await memTable.put(key1, { id: key1, content: '已经正确的向量', tags: [], enabled: true, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', weight: 1, embedding: { ...good, provider: 'openai' } })
    await memTable.put('legacy-no-embedding', { id: 'legacy-no-embedding', content: '旧记忆没有向量', tags: [], enabled: true, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', weight: 1 })
    await memTable.put('legacy-good', { id: 'legacy-good', content: '已经正确的向量', tags: [], enabled: true, createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', weight: 1, embedding: mod.encodeEmbedding(mod.keywordEmbed('已经正确的向量'), 'keyword') })
    const result = await k.kernel.reembed()
    assert.equal(result.total, 3)
    assert.equal(result.updated, 2)
    assert.equal(result.skipped, 1)
    const repaired = memTable.get('legacy-no-embedding')
    assert.equal(repaired.embedding.provider, 'keyword')
    assert.equal(repaired.embedding.dim, 256)
    assert.equal(repaired.embedding.data, mod.encodeEmbedding(mod.keywordEmbed('旧记忆没有向量')).data)
    assert.equal(memTable.get(key1).embedding.provider, 'keyword')
    assert.equal(memTable.get('legacy-good').embedding.data, good.data)
  } finally {
    await k.cleanup()
  }
})

test('injection text builder: 【长期记忆】 header, ≤ maxBytes UTF-8, truncation flag, null when nothing fits', { skip }, () => {
  const small = mod.buildInjectionText([{ id: 'm1', content: '喜欢美式咖啡' }, { id: 'm2', content: '猫叫团子' }], 8192)
  assert.equal(small.text, '【长期记忆】\n喜欢美式咖啡\n猫叫团子')
  assert.deepEqual(small.ids, ['m1', 'm2'])
  assert.equal(small.bytes, Buffer.byteLength(small.text, 'utf8'))
  assert.equal(small.truncated, false)
  // 400 memories x 60 CJK chars (~180 bytes each) far exceeds 8KB → capped, never over.
  const many = Array.from({ length: 400 }, (_, i) => ({ id: `m${i}`, content: `第${i}条记忆：` + '很长的中文记忆内容'.repeat(12) }))
  const capped = mod.buildInjectionText(many, 8192)
  assert.ok(Buffer.byteLength(capped.text, 'utf8') <= 8192)
  assert.equal(capped.bytes, Buffer.byteLength(capped.text, 'utf8'))
  assert.equal(capped.truncated, true)
  assert.ok(capped.ids.length >= 1 && capped.ids.length < 400)
  assert.ok(capped.text.startsWith('【长期记忆】\n'))
  // A single oversized memory is truncated to fit and still labelled.
  const one = mod.buildInjectionText([{ id: 'big', content: '长'.repeat(10000) }], 8192)
  assert.ok(Buffer.byteLength(one.text, 'utf8') <= 8192)
  assert.equal(one.truncated, true)
  assert.deepEqual(one.ids, ['big'])
  assert.ok(one.text.endsWith('…'))
  // No content → null; tiny budget → null.
  assert.equal(mod.buildInjectionText([], 8192), null)
  assert.equal(mod.buildInjectionText([{ id: 'x', content: 'abc' }], 8), null)
})

test('agent/pre-step: injects one snapshot user message on human prompts, skips reject / non-user / lite presets', { skip }, async () => {
  const k = await boot()
  try {
    const saved = await k.kernel.save({ content: '用户喜欢喝美式咖啡，不加糖。', tags: ['饮食'] })
    const human = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '晚上想喝点咖啡' }] }
    const base = () => ({ kind: 'enter', messages: [human] })
    // 1. Human prompt in a mychat-work session → memory snapshot appended after the prompt.
    const injected = await k.ctx.waterfall('agent/pre-step', { agent: { session: { header: { agentPreset: 'mychat-work' } } } }, base)
    assert.equal(injected.kind, 'enter')
    assert.equal(injected.messages.length, 2)
    const message = injected.messages[1]
    assert.equal(message.role, 'user')
    assert.equal(message.source.kind, 'mychat-memory')
    assert.equal(message.source.form, 'snapshot')
    assert.deepEqual(message.source.memoryIds, [saved.memory.id])
    assert.ok(message.source.bytes <= 8192)
    assert.ok(message.content[0].text.startsWith('【长期记忆】\n'))
    assert.equal(Object.isFrozen(message), true, 'createUserMessage freezes the message')
    // 2. Reject decisions pass through untouched.
    const rejected = await k.ctx.waterfall('agent/pre-step', { agent: { session: { header: { agentPreset: 'mychat-work' } } } }, () => ({ kind: 'reject' }))
    assert.deepEqual(rejected, { kind: 'reject' })
    // 3. No human prompt (tool-continuation step: empty messages, or only plugin snapshots) → nothing injected.
    const emptyStep = await k.ctx.waterfall('agent/pre-step', { agent: { session: { header: { agentPreset: 'mychat-work' } } } }, () => ({ kind: 'enter', messages: [] }))
    assert.equal(emptyStep.messages.length, 0)
    const clock = { role: 'user', source: { kind: 'time-context', form: 'snapshot' }, content: [{ type: 'text', text: '我喜歡咖啡 time' }] }
    const snapshotOnly = await k.ctx.waterfall('agent/pre-step', { agent: { session: { header: { agentPreset: 'mychat-work' } } } }, () => ({ kind: 'enter', messages: [clock] }))
    assert.equal(snapshotOnly.messages.length, 1, 'plugin snapshots are not treated as a user query')
    // 4. Lite presets are skipped by default.
    for (const preset of ['chat', 'minimal']) {
      const skipped = await k.ctx.waterfall('agent/pre-step', { agent: { session: { header: { agentPreset: preset } } } }, base)
      assert.equal(skipped.messages.length, 1, `preset ${preset} must not receive memory injection`)
    }
    // 5. An unrelated prompt with zero cosine against every memory → nothing appended. (The legacy
    //    keyword embedding hashes into 256 buckets, so pick a probe that really misses the memory.)
    const memoryVec = mod.keywordEmbed('用户喜欢喝美式咖啡，不加糖。')
    const probes = ['zzzz qqqq 12345', 'qqqq wwww', 'lorem ipsum dolor', 'alpha beta gamma', 'xyzzy plugh', '0123456789 abcdef']
    const probe = probes.find(p => Math.abs(mod.cosine(mod.keywordEmbed(p), memoryVec)) === 0)
    assert.ok(probe, 'expected at least one probe with zero cosine')
    const unrelated = await k.ctx.waterfall(
      'agent/pre-step',
      { agent: { session: { header: { agentPreset: 'mychat-work' } } } },
      () => ({ kind: 'enter', messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: probe }] }] }),
    )
    assert.equal(unrelated.messages.length, 1)
    // 6. composeInjection is capped at 8KB even with many memories.
    for (let i = 0; i < 60; i += 1) await k.kernel.save({ content: `咖啡记忆 ${i} ` + '咖啡相关的长篇内容'.repeat(20) })
    const composed = await k.kernel.composeInjection('咖啡')
    assert.ok(composed !== null && composed.bytes <= 8192)
  } finally {
    await k.cleanup()
  }
})

test('agent tools: memory_search / memory_write are registered and execute against the domain', { skip }, async () => {
  const k = await boot()
  try {
    assert.deepEqual(k.tools.map(t => t.name).sort(), ['memory_search', 'memory_write'])
    const write = k.tools.find(t => t.name === 'memory_write')
    const search = k.tools.find(t => t.name === 'memory_search')
    assert.ok(write.parameters?.properties?.content, 'memory_write schema exposes content')
    assert.equal(search.parameters?.properties?.query?.type, 'string')
    const written = await write.execute({ content: '用户的项目叫 my-chat。', tags: ['工作'] }, {})
    assert.deepEqual(Object.keys(written).sort(), ['content', 'createdAt', 'id', 'tags', 'updatedAt', 'weight'])
    assert.equal(written.content, '用户的项目叫 my-chat。')
    assert.deepEqual(written.tags, ['工作'])
    const found = await search.execute({ query: 'my-chat 项目', topK: 3 }, {})
    assert.equal(found.count, 1)
    assert.equal(found.results[0].id, written.id)
    assert.deepEqual(Object.keys(found.results[0]).sort(), ['content', 'id', 'score', 'tags', 'weight'])
    // The rendered tool output is a text block listing the hit.
    const rendered = search.output.render({ query: 'my-chat 项目', topK: 3 }, found)
    assert.equal(rendered[0].type, 'text')
    assert.ok(rendered[0].text.includes('my-chat'))
    const none = await search.execute({ query: '完全无关的查询 zzz' }, {})
    assert.equal(none.count, 0)
    assert.equal(search.output.render({}, none)[0].text, 'No matching memories.')
    // Invalid args are rejected by the schema layer before execute runs.
    await assert.rejects(() => search.execute({ query: 42 }, {}))
  } finally {
    await k.cleanup()
  }
})

test('escaped keys (02 C3 k()): special-char memory ids are read/written/deleted under the k()-escaped per-record key', { skip }, async () => {
  // kernel-migrate stores `mem:<id>` records at `mychat_memory/memories/<k(id)>.json` (k: keep [0-9A-Za-z-], else _XXXX).
  const legacyId = 'mem:旧 1'
  assert.equal(mod.recordKey(legacyId), 'mem_003A_65E7_00201', 'recordKey must equal kernel-migrate k() (uppercase hex escapes)')
  assert.equal(mod.recordKey('abc-1'), 'abc-1', 'safe chars are kept verbatim')
  assert.equal(mod.recordKey('已有-abc_1'), '_5DF2_6709-abc_005F1', 'every non-[0-9A-Za-z-] char is escaped, uppercase hex')
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w5c-memory-keys-'))
  try {
    const escaped = mod.recordKey(legacyId)
    const file = path.join(dir, 'data', 'mychat_memory', 'memories', `${escaped}.json`)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(
      file,
      JSON.stringify({ version: 1, record: { id: legacyId, content: '旧键形记忆：用户喜欢喝美式咖啡。', tags: ['旧'], enabled: true, createdAt: '2025-12-01T00:00:00.000Z', updatedAt: '2025-12-02T00:00:00.000Z', weight: 1, embedding: mod.encodeEmbedding(mod.keywordEmbed('旧键形记忆：用户喜欢喝美式咖啡。'), 'keyword') } }),
    )
    writeFileSync(path.join(dir, 'data', 'mychat_memory', 'global.json'), JSON.stringify({ version: 1, record: { schemaVersion: 1 } }))
    const ctx = new Context()
    await ctx.plugin(Storage)
    await ctx.plugin(storageJson, { root: path.join(dir, 'data') })
    await ctx.plugin(storageDomain, { backend: 'json' })
    ctx.provide('tools', { register: () => () => {} })
    await ctx.plugin(mod.default, {})
    const kernel = ctx.get('memory')
    const list = await kernel.list()
    assert.equal(list.total, 1)
    assert.equal(list.memories[0].id, legacyId, 'migrated record keyed by k(id) is listed')
    assert.equal((await kernel.get(legacyId)).memory.content, '旧键形记忆：用户喜欢喝美式咖啡。')
    const hit = await kernel.search('美式咖啡', { topK: 3 })
    assert.equal(hit.results[0].id, legacyId)
    // Update touches the same escaped key (no duplicate record under an unescaped key).
    const updated = await kernel.save({ id: legacyId, content: '旧键形记忆已更新。', tags: ['新'] })
    assert.equal(updated.created, false)
    const domain = ctx.storageDomain.get('mychat_memory')
    assert.deepEqual([...domain.table('memories').keys()], [escaped])
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).record.content, '旧键形记忆已更新。')
    // Create with a new special-char id → new escaped file; delete removes exactly that file.
    const freshId = 'mem:新 2'
    const freshKey = mod.recordKey(freshId)
    assert.equal(freshKey, 'mem_003A_65B0_00202')
    const created = await kernel.create('第二条：新键形记忆', ['新'])
    assert.equal(created.created, true)
    const made = await kernel.save({ id: freshId, content: '新键形记忆内容' })
    assert.equal(made.created, true)
    assert.equal(existsSync(path.join(dir, 'data', 'mychat_memory', 'memories', `${freshKey}.json`)), true)
    assert.equal((await kernel.delete(freshId)).deleted, true)
    assert.equal(existsSync(path.join(dir, 'data', 'mychat_memory', 'memories', `${freshKey}.json`)), false)
    assert.equal((await kernel.delete(legacyId)).deleted, true)
    assert.equal(existsSync(file), false)
    try {
      await ctx.fiber?.dispose?.()
    } catch {
      /* best effort */
    }
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort */
    }
  }
})

test('migration compatibility: a kernel-migrate-shaped record (tagsRaw, keyword embedding) loads, lists and matches', { skip }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w5c-memory-mig-'))
  try {
    // Pre-seed the v6 store exactly as the migrate converter writes mychat_memory (per-record).
    const content = '用户偏好中文'
    const file = path.join(dir, 'data', 'mychat_memory', 'memories', 'legacy-1.json')
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        record: {
          id: 'legacy-1',
          content,
          tags: [],
          tagsRaw: 'not-json[',
          enabled: true,
          createdAt: '2025-12-01T00:00:00.000Z',
          updatedAt: '2025-12-02T00:00:00.000Z',
          weight: 2,
          embedding: mod.encodeEmbedding(mod.keywordEmbed(content), 'keyword'),
          futureField: 'kept',
        },
      }),
    )
    writeFileSync(path.join(dir, 'data', 'mychat_memory', 'global.json'), JSON.stringify({ version: 1, record: { schemaVersion: 1 } }))
    const ctx = new Context()
    await ctx.plugin(Storage)
    await ctx.plugin(storageJson, { root: path.join(dir, 'data') })
    await ctx.plugin(storageDomain, { backend: 'json' })
    ctx.provide('tools', { register: () => () => {} })
    await ctx.plugin(mod.default, {})
    const kernel = ctx.get('memory')
    const list = await kernel.list()
    assert.equal(list.total, 1)
    assert.equal(list.memories[0].id, 'legacy-1')
    assert.equal(list.memories[0].tags.length, 0)
    assert.equal(list.memories[0].hasEmbedding, true)
    assert.equal(list.memories[0].weight, 2)
    const hit = await kernel.search('中文偏好', { topK: 3 })
    assert.equal(hit.results.length, 1)
    assert.equal(hit.results[0].id, 'legacy-1')
    // Passthrough fields survive an in-place update.
    const updated = await kernel.save({ id: 'legacy-1', content, tags: ['偏好'] })
    assert.equal(updated.created, false)
    const domain = ctx.storageDomain.get('mychat_memory')
    assert.equal(domain.table('memories').get('legacy-1').futureField, 'kept')
    assert.equal(domain.table('memories').get('legacy-1').tagsRaw, undefined, 'normalised tags supersede tagsRaw')
    try {
      await ctx.fiber?.dispose?.()
    } catch {
      /* best effort */
    }
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort */
    }
  }
})

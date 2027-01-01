/**
 * W5-B assembled-kernel test for `@mychat/kernel-knowledge` (ns `knowledge`, 00-FREEZE C7 / FR-AGENT-3,
 * 04-waves §4 W5-B). Boots the shipped kernel over a throw-away DSH_HOME pre-seeded with a migrated-shape
 * `mychat_knowledge` domain:
 *   - 212 valid chunks + 3 bases derived from the W4 kitchen-sink legacy fixture (same record shapes the
 *     W4 converter writes: bases/documents/chunks per-record documents `{version:1, record}`),
 *   - 1 TS-parity chunk whose embedding is `keywordEmbed(content)` (the fixture's keyword vectors are synthetic),
 *   - 8300 synthetic bulk chunks → 8513 total (> 8192) so the vendor-patched storage-json record loader is
 *     exercised on reopen (W4 中途事件 2: unbounded Promise.all → EMFILE → silently missing records).
 * Then drives the Remote namespace over HTTP (`POST /api/knowledge/<method>`):
 *   keyword/hybrid search hits migrated fixture chunk ids; vector search reaches the parity chunk; the bulk
 *   tail (>8192) is searchable; keywordEmbed matches the Rust golden bits; stats counts every record; CRUD
 *   (createBase / indexDocument / getDocument / listDocuments / search / deleteDocument / deleteBase) works
 *   and persists; wire-arg errors keep the gateway contract. Finally the kernel is stopped and a second
 *   kernel boots over the SAME DSH_HOME (reopen) and re-reads the >8k chunk table + CRUD state.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { KernelHarness, isAssembled, REPO_ROOT } from './lib/kernel.mjs'

const assembled = isAssembled()
const FIXTURE_TOTAL_FIXTURE_CHUNKS = 212
const BULK_CHUNKS = 8300
const TOTAL_CHUNKS = FIXTURE_TOTAL_FIXTURE_CHUNKS + 1 + BULK_CHUNKS // fixture + parity + bulk = 8513
const PARITY_TEXT = 'TS 关键词嵌入逐位一致验证文本'
const BULK_TAIL_ID = `bulk.txt#${BULK_CHUNKS - 1}`
const BULK_TAIL_TOKEN = 'ZEBRA-8250'

/** Same escaping as the migration converter / kernel-knowledge keys.ts (02 §4). */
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

/** Local keyword_embed (Rust-parity port) used only to build the parity chunk's stored vector. */
function keywordEmbed(text) {
  const enc = new TextEncoder()
  const hash = (s) => {
    let h = 5381 & 0xff
    for (const b of enc.encode(s)) h = (h * 33 + b) & 0xff
    return h
  }
  const vec = new Float32Array(256)
  const lower = String(text).toLowerCase()
  const chars = Array.from(lower)
  for (let i = 0; i + 1 < chars.length; i += 1) vec[hash(chars[i] + chars[i + 1])] += 1
  for (const raw of lower.split(/[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/u)) {
    const cps = Array.from(raw)
    let a = 0
    let b = cps.length
    const alnum = /^[\p{Alphabetic}\p{N}]$/u
    while (a < b && !alnum.test(cps[a])) a += 1
    while (b > a && !alnum.test(cps[b - 1])) b -= 1
    if (b > a) vec[hash(cps.slice(a, b).join(''))] += 1
  }
  let sum = 0
  for (let i = 0; i < 256; i += 1) sum = Math.fround(sum + Math.fround(vec[i] * vec[i]))
  const norm = Math.fround(Math.sqrt(sum))
  if (norm > 0) for (let i = 0; i < 256; i += 1) vec[i] = Math.fround(vec[i] / norm)
  return vec
}

function storedEncoding(values, provider) {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < values.length; i += 1) view.setFloat32(i * 4, values[i], true)
  return { encoding: 'f32le-b64', dim: values.length, provider, data: Buffer.from(bytes).toString('base64') }
}

function writeRecord(dataRoot, table, key, record) {
  const dir = path.join(dataRoot, 'mychat_knowledge', table)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, `${key}.json`), `${JSON.stringify({ version: 1, record })}\n`, 'utf8')
}

/** Seed the migrated-shape mychat_knowledge domain under <DSH_HOME>/data (storage-json per-record layout). */
function seedKnowledge(dshHome) {
  const dataRoot = path.join(dshHome, 'data')
  const fixture = JSON.parse(readFileSync(path.join(REPO_ROOT, 'tests', 'fixtures', 'legacy-v050', 'kitchen-sink', 'fixture.json'), 'utf8'))
  const trees = fixture.sled.trees
  let bases = 0
  for (const [lineKey, rawValue] of Object.entries(trees.knowledge_bases ?? {})) {
    let raw
    try {
      raw = JSON.parse(rawValue)
    } catch {
      continue // corrupt record is raw-archived by the W4 converter
    }
    const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : lineKey.replace(/^kb:/, '')
    writeRecord(dataRoot, 'bases', k(id), {
      id,
      name: String(raw.name ?? id),
      description: String(raw.description ?? ''),
      createdAt: String(raw.created_at ?? ''),
      dirName: id,
      legacy: raw,
    })
    bases += 1
  }
  let chunks = 0
  for (const [lineKey, rawValue] of Object.entries(trees.knowledge_chunks ?? {})) {
    let raw
    try {
      raw = JSON.parse(rawValue)
    } catch {
      continue
    }
    let embedding
    if (Array.isArray(raw.embedding) && raw.embedding.length > 0) {
      embedding = {
        encoding: 'f32le-b64',
        dim: typeof raw.embedding_dim === 'number' ? raw.embedding_dim : 256,
        provider: typeof raw.embedding_provider === 'string' && raw.embedding_provider !== '' ? raw.embedding_provider : 'keyword',
        data: Buffer.from(Uint8Array.from(raw.embedding)).toString('base64'),
      }
    }
    const record = {
      id: typeof raw.id === 'string' && raw.id !== '' ? raw.id : lineKey,
      kbId: String(raw.kb_id ?? ''),
      fileId: String(raw.file_id ?? ''),
      chunkIndex: typeof raw.chunk_index === 'number' ? raw.chunk_index : 0,
      content: String(raw.content ?? ''),
      ...(embedding === undefined ? {} : { embedding }),
      metadataJson: String(raw.metadata_json ?? ''),
    }
    writeRecord(dataRoot, 'chunks', k(record.id), record)
    chunks += 1
  }
  // TS-parity chunk (embedding = keywordEmbed(content)) next to the fixture's 4 embedded chunks
  writeRecord(dataRoot, 'chunks', k('ts-parity#0'), {
    id: 'ts-parity#0',
    kbId: 'kb-big',
    fileId: 'parity.txt',
    chunkIndex: 0,
    content: PARITY_TEXT,
    embedding: storedEncoding(keywordEmbed(PARITY_TEXT), 'keyword'),
    metadataJson: '{}',
  })
  // bulk base + 8300 chunks; the last one carries a unique anchor token (past the 8192-file mark)
  writeRecord(dataRoot, 'bases', k('kb-bulk'), { id: 'kb-bulk', name: '批量重开库', description: '8300 chunks bulk reopen test', createdAt: '2026-02-04T00:00:00.000Z' })
  bases += 1
  for (let i = 0; i < BULK_CHUNKS; i += 1) {
    const isTail = i === BULK_CHUNKS - 1
    const record = {
      id: `bulk.txt#${i}`,
      kbId: 'kb-bulk',
      fileId: 'bulk.txt',
      chunkIndex: i,
      content: isTail ? `第 ${i} 块：批量重开读回测试，尾部锚点 ${BULK_TAIL_TOKEN}，确认全部记录都读回。` : `第 ${i} 块：批量重开读回测试文本 bulkchunk${i}，用于覆盖超过八千条记录的分块表。`,
      metadataJson: '{}',
    }
    writeRecord(dataRoot, 'chunks', k(record.id), record)
    chunks += 1
  }
  return { bases: bases, chunks: chunks + 1 }
}

describe('W5 knowledge: kernel-knowledge over the assembled kernel (search / CRUD / >8k reopen)', { skip: assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)' }, () => {
  /** @type {KernelHarness} */
  let kernel
  let seeded = null
  const state = {}

  before(async () => {
    kernel = new KernelHarness({ label: 'w5-knowledge' })
    seeded = seedKnowledge(kernel.dshHome)
    assert.equal(seeded.chunks, TOTAL_CHUNKS)
    assert.equal(seeded.bases, 4)
    await kernel.boot()
    await kernel.authenticate()
  })

  after(async () => {
    if (kernel !== undefined) {
      await kernel.stop().catch(() => {})
      kernel.cleanup()
    }
  })

  it('knowledge/ping keeps the W3 probe contract and marks the real implementation', async () => {
    const ping = await kernel.rpcValue('knowledge', 'ping', {})
    assert.equal(ping.pong, true)
    assert.equal(ping.namespace, 'knowledge')
    assert.equal(ping.package, '@mychat/kernel-knowledge')
    assert.equal(ping.stub, false, 'stub:false marks the real W5-B implementation (same as W5-A/C/D)')
    assert.equal(ping.implemented, true)
    assert.equal(ping.tool, 'knowledge_search', 'knowledge_search registered on the kernel ctx.tools')
  })

  it('knowledge/stats opens the pre-seeded mychat_knowledge domain and reads back all 8513 chunks (>8192), 4 bases', async () => {
    const started = Date.now()
    const stats = await kernel.rpcValue('knowledge', 'stats', {})
    state.statsAt = Date.now() - started
    assert.equal(stats.chunks, TOTAL_CHUNKS, `all ${TOTAL_CHUNKS} chunk records must load (vendor-patched bounded loader)`)
    assert.equal(stats.bases, 4)
    assert.equal(stats.documents, 0)
    assert.equal(stats.embeddedChunks, 5, '4 fixture chunk embeddings + 1 TS-parity vector')
    assert.deepEqual(stats.chunksByProvider, { keyword: 4, openai: 1 })
    const bases = await kernel.rpcValue('knowledge', 'listBases', {})
    assert.deepEqual(bases.map((b) => b.id).sort(), ['kb-big', 'kb-both', 'kb-bulk', 'kb-sled-only'])
    const both = await kernel.rpcValue('knowledge', 'getBase', { kbId: 'kb-both' })
    assert.equal(both.name, '双份知识库')
    assert.equal(await kernel.rpcValue('knowledge', 'getBase', { kbId: 'no-such-kb' }), null)
  })

  it('knowledge/search (keyword) hits migrated fixture chunk ids; hybrid fuses; scores are normalised 0..=1', async () => {
    const keyword = await kernel.rpcValue('knowledge', 'search', { query: '迁移对账判据 D1', options: { kbIds: ['kb-both'], mode: 'keyword', topK: 3 } })
    assert.ok(Array.isArray(keyword) && keyword.length >= 1, JSON.stringify(keyword))
    assert.equal(keyword[0].score_kind, 'bm25')
    assert.equal(keyword[0].score, 1)
    assert.ok(keyword[0].chunk_id.startsWith('guide.md#'), `migrated fixture chunk id expected, got ${keyword[0].chunk_id}`)
    assert.equal(keyword[0].kb_id, 'kb-both')
    assert.equal(keyword[0].kb_name, '双份知识库')
    assert.equal(keyword[0].file_name, 'guide.md')
    assert.ok(keyword[0].content.includes('迁移对账判据'))

    const bm25 = await kernel.rpcValue('knowledge', 'search', { query: '迁移对账判据 D1', options: { kbIds: ['kb-both'], mode: 'bm25', topK: 3 } })
    assert.deepEqual(bm25.map((r) => r.chunk_id), keyword.map((r) => r.chunk_id), 'keyword ≡ bm25 track')

    // chunks with no embedding are still found by the keyword rail (bigdoc.txt#0 has embedding:null in the legacy data)
    const bigdoc = await kernel.rpcValue('knowledge', 'search', { query: '第 0 块 合成文本', options: { kbIds: ['kb-big'], mode: 'keyword', topK: 5 } })
    assert.ok(bigdoc.some((r) => r.chunk_id === 'bigdoc.txt#0'), JSON.stringify(bigdoc.map((r) => r.chunk_id)))

    const hybrid = await kernel.rpcValue('knowledge', 'search', { query: PARITY_TEXT, options: { kbIds: ['kb-big'], mode: 'hybrid', topK: 5 } })
    assert.ok(hybrid.length >= 1)
    assert.ok(hybrid.every((r) => r.score_kind === 'rrf' && r.score >= 0 && r.score <= 1))
    assert.equal(hybrid[0].chunk_id, 'ts-parity#0', 'double-track rank-1 hit is first (BM25 + vector)')
    assert.equal(hybrid[0].score, 1, 'perfect double-track hit normalises to 1.0')

    // the tail chunk past the 8192-file mark is searchable after reopen-load
    const tail = await kernel.rpcValue('knowledge', 'search', { query: `${BULK_TAIL_TOKEN} 尾部锚点`, options: { kbIds: ['kb-bulk'], mode: 'keyword', topK: 3 } })
    assert.equal(tail[0].chunk_id, BULK_TAIL_ID, JSON.stringify(tail.map((r) => r.chunk_id)))
    assert.equal(tail[0].kb_name, '批量重开库')
  })

  it('knowledge/search (vector) reaches the TS-parity chunk with cosine 1.0 and rejects other vector spaces', async () => {
    const vector = await kernel.rpcValue('knowledge', 'search', { query: PARITY_TEXT, options: { kbIds: ['kb-big'], mode: 'vector', topK: 3 } })
    assert.equal(vector[0].chunk_id, 'ts-parity#0', JSON.stringify(vector))
    assert.equal(vector[0].score_kind, 'cosine')
    assert.ok(Math.abs(vector[0].score - 1) < 1e-6, `cosine ${vector[0].score}`)
    assert.ok(!vector.some((r) => r.chunk_id === 'bigdoc.txt#203'), 'the 384-dim openai chunk is a different vector space')
    assert.ok(vector.every((r) => ['ts-parity#0', 'bigdoc.txt#200', 'bigdoc.txt#201', 'bigdoc.txt#202'].includes(r.chunk_id)), JSON.stringify(vector.map((r) => r.chunk_id)))
  })

  it('knowledge/keywordEmbed matches the Rust golden vectors bit-for-bit over HTTP', async () => {
    const golden = JSON.parse(readFileSync(path.join(REPO_ROOT, 'sidecar', 'plugins', 'kernel-knowledge', 'test', 'golden-keyword-embed.json'), 'utf8'))
    for (const text of ['Hello world 中文分词', '使用OpenAI接口', '苹果 苹果 苹果 苹果 苹果', '']) {
      const g = golden.vectors.find((v) => v.text === text)
      const value = await kernel.rpcValue('knowledge', 'keywordEmbed', { text })
      assert.equal(value.dim, 256)
      assert.equal(value.provider, 'keyword')
      assert.equal(value.vector.length, 256)
      const vec = Float32Array.from(value.vector)
      const bits = [...new Uint32Array(vec.buffer)].map((b) => b.toString(16).padStart(8, '0'))
      const expected = new Array(256).fill('00000000')
      for (const [i, hex] of g.nonzero) expected[i] = hex
      assert.deepEqual(bits, expected, `keywordEmbed(${JSON.stringify(text)}) must equal the Rust f32 bits`)
    }
  })

  it('CRUD over HTTP: createBase → indexDocument → search → listDocuments/getDocument/listChunks → deleteDocument → deleteBase', async () => {
    const base = await kernel.rpcValue('knowledge', 'createBase', { input: { name: 'HTTP 新建库', description: 'w5-knowledge kernel test' } })
    assert.match(base.id, /^[0-9a-f-]{36}$/)
    state.baseId = base.id
    const updated = await kernel.rpcValue('knowledge', 'updateBase', { kbId: base.id, patch: { description: '更新后的描述' } })
    assert.equal(updated.description, '更新后的描述')

    const content = '火星探测器任务记录了红色星球的土壤样本与大气数据。'.repeat(6)
    const indexed = await kernel.rpcValue('knowledge', 'indexDocument', { kbId: base.id, fileId: 'mars.md', content, options: { chunkSize: 120, overlap: 20 } })
    assert.equal(indexed.kbId, base.id)
    assert.equal(indexed.provider, 'keyword')
    assert.equal(indexed.dim, 256)
    assert.ok(indexed.chunkCount >= 2, `chunkCount ${indexed.chunkCount}`)
    state.indexed = indexed

    const hits = await kernel.rpcValue('knowledge', 'search', { query: '火星探测器土壤样本', options: { kbIds: [base.id], topK: 3 } })
    assert.ok(hits.length >= 1)
    assert.ok(indexed.chunkIds.includes(hits[0].chunk_id))
    assert.equal(hits[0].kb_id, base.id)
    assert.equal(hits[0].kb_name, 'HTTP 新建库')
    assert.equal(hits[0].file_name, 'mars.md')

    const docs = await kernel.rpcValue('knowledge', 'listDocuments', { kbId: base.id })
    assert.equal(docs.length, 1)
    assert.equal(docs[0].filename, 'mars.md')
    assert.equal(docs[0].chunkCount, indexed.chunkCount)
    assert.equal(docs[0].content, undefined)
    const doc = await kernel.rpcValue('knowledge', 'getDocument', { docId: indexed.docId })
    assert.equal(doc.content, content)
    assert.match(doc.contentSha256, /^[0-9a-f]{64}$/)

    const chunks = await kernel.rpcValue('knowledge', 'listChunks', { kbId: base.id, fileId: 'mars.md' })
    assert.equal(chunks.length, indexed.chunkCount)
    assert.ok(chunks.every((c) => c.hasEmbedding && c.embeddingProvider === 'keyword' && c.embeddingDim === 256))

    const ctxOut = await kernel.rpcValue('knowledge', 'buildContext', { query: '火星探测器', options: { kbIds: [base.id] } })
    assert.ok(ctxOut.bytes <= 8192 && ctxOut.text.includes('火星探测器'))
    assert.ok(ctxOut.sources.length >= 1)

    // stats include the new records
    const stats = await kernel.rpcValue('knowledge', 'stats', {})
    assert.equal(stats.bases, 5)
    assert.equal(stats.documents, 1)
    assert.equal(stats.chunks, TOTAL_CHUNKS + indexed.chunkCount)

    // deleteDocument removes the document + chunks; deleteBase cascade on the bulk base is not touched
    const marshitBefore = await kernel.rpcValue('knowledge', 'search', { query: '火星探测器', options: { kbIds: [base.id], mode: 'keyword', topK: 3 } })
    assert.ok(marshitBefore.length >= 1)
    const del = await kernel.rpcValue('knowledge', 'deleteDocument', { kbId: base.id, fileId: 'mars.md' })
    assert.equal(del.deletedDocument, true)
    assert.equal(del.deletedChunks, indexed.chunkCount)
    const marsAfter = await kernel.rpcValue('knowledge', 'search', { query: '火星探测器', options: { kbIds: [base.id], mode: 'keyword', topK: 3 } })
    assert.equal(marsAfter.length, 0)
    assert.equal(await kernel.rpcValue('knowledge', 'getDocument', { docId: indexed.docId }), null)

    // sessionKnowledge: a session with no conv_kb mount reports an empty list; invalid ids are rejected
    const unmounted = await kernel.rpcValue('knowledge', 'sessionKnowledge', { sessionId: 'session-never-mounted' })
    assert.deepEqual(unmounted, { sessionId: 'session-never-mounted', kbIds: [] })
    const badSession = await kernel.rpc('knowledge', 'sessionKnowledge', { sessionId: '' })
    assert.equal(badSession.ok, false)
    assert.equal(badSession.error.code, 'knowledge/invalid-argument')
  })

  it('wire contract: extra args are rejected by the gateway; business errors carry knowledge/* codes', async () => {
    const extra = await kernel.rpc('knowledge', 'search', { query: 'x', bogus: 1 })
    assert.equal(extra.ok, false)
    assert.equal(extra.error.code, 'gateway/arguments-invalid')

    const badQuery = await kernel.rpc('knowledge', 'search', {})
    assert.equal(badQuery.ok, false)
    assert.equal(badQuery.error.code, 'knowledge/invalid-argument')

    const badBase = await kernel.rpc('knowledge', 'indexDocument', { kbId: 'missing-kb', fileId: 'a.md', content: 'x' })
    assert.equal(badBase.ok, false)
    assert.equal(badBase.error.code, 'knowledge/base-not-found')

    const badEmbed = await kernel.rpc('knowledge', 'search', { query: 'x', options: { provider: 'bogus' } })
    assert.equal(badEmbed.ok, false)
    assert.equal(badEmbed.error.code, 'knowledge/invalid-argument')

    const notFoundUpdate = await kernel.rpc('knowledge', 'updateBase', { kbId: 'nope', patch: { name: 'x' } })
    assert.equal(notFoundUpdate.ok, false)
    assert.equal(notFoundUpdate.error.code, 'knowledge/base-not-found')

    // optional `options` may be omitted entirely (src-json accepts missing fields)
    const noOptions = await kernel.rpc('knowledge', 'search', { query: '迁移对账判据' })
    assert.equal(noOptions.ok, true, JSON.stringify(noOptions.error ?? {}))
    assert.ok(noOptions.value.some((r) => r.chunk_id.startsWith('guide.md#')))
  })

  it('reopen: a second kernel over the same DSH_HOME reads back all >8k chunks, the bulk tail and the CRUD state', async () => {
    const stopped = await kernel.stop()
    assert.equal(stopped.graceful, true, JSON.stringify(stopped))
    assert.equal(existsSync(kernel.homeFile('.credentials.yaml')), false, 'kernel-credentials never writes .credentials.yaml')

    const second = new KernelHarness({ label: 'w5-knowledge-reopen' })
    second.dshHome = kernel.dshHome
    second.workspace = kernel.workspace
    try {
      await second.boot()
      await second.authenticate()
      const stats = await second.rpcValue('knowledge', 'stats', {})
      assert.equal(stats.bases, 5, 'the HTTP-created base persisted across the restart')
      assert.equal(stats.documents, 0, 'the deleted document stays deleted')
      assert.equal(stats.chunks, TOTAL_CHUNKS, `all ${TOTAL_CHUNKS} chunk records (incl. ${BULK_CHUNKS} bulk) re-read on reopen`)
      const tail = await second.rpcValue('knowledge', 'search', { query: `${BULK_TAIL_TOKEN} 尾部锚点`, options: { kbIds: ['kb-bulk'], mode: 'keyword', topK: 3 } })
      assert.equal(tail[0].chunk_id, BULK_TAIL_ID)
      const guide = await second.rpcValue('knowledge', 'search', { query: '迁移对账判据 D1', options: { kbIds: ['kb-both'], mode: 'keyword', topK: 3 } })
      assert.ok(guide[0].chunk_id.startsWith('guide.md#'))
      const vector = await second.rpcValue('knowledge', 'search', { query: PARITY_TEXT, options: { kbIds: ['kb-big'], mode: 'vector', topK: 3 } })
      assert.equal(vector[0].chunk_id, 'ts-parity#0')
      assert.ok(Math.abs(vector[0].score - 1) < 1e-6)
      const bases = await second.rpcValue('knowledge', 'listBases', {})
      assert.ok(bases.some((b) => b.id === state.baseId && b.description === '更新后的描述'))
    } finally {
      await second.stop().catch(() => {})
      second.cleanup()
    }
  })
})

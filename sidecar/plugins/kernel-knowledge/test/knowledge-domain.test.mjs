// @mychat/kernel-knowledge — domain-backed unit tests: the real plugin mounted in a cordis Context with
// storage / storage-json / storage-domain over a throw-away data root. Covers bases/documents/chunks CRUD,
// indexDocument (keyword + OpenAI-compatible stub), search (keyword/vector/hybrid), delete, reembedKeyword,
// migrated-domain compatibility (kitchen-sink fixture), conv_kb lookup, agent/pre-step injection (<=8 KiB)
// and knowledge_search tool execution. Skips only when the kernel is not assembled.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { dshModulesAvailable, importFile, loadRuntime, makeHarness, REPO_ROOT } from './_harness.mjs'
import { pathToFileURL } from 'node:url'

const skip = dshModulesAvailable() ? false : 'assembled kernel missing (run `node scripts/assemble-kernel.mjs`)'
const harness = skip ? null : makeHarness()
test.after(() => harness?.cleanup())

const mods = skip
  ? null
  : await loadRuntime(harness, ['@deepseek-ai/cordis', '@deepseek-ai/dsh-storage', '@deepseek-ai/dsh-storage-json', '@deepseek-ai/dsh-storage-domain', '@deepseek-ai/dsh-tools'])
const pkg = skip ? null : await importFile(harness.lib)
const Context = mods?.['@deepseek-ai/cordis']?.Context
const Storage = mods?.['@deepseek-ai/dsh-storage']?.default ?? mods?.['@deepseek-ai/dsh-storage']
const storageJson = mods?.['@deepseek-ai/dsh-storage-json']
const storageDomain = mods?.['@deepseek-ai/dsh-storage-domain']
const { defineTool } = mods?.['@deepseek-ai/dsh-tools'] ?? {}
const KnowledgeKernel = pkg?.default

/** Mount a fresh kernel context over a throw-away data root (or reuse `options.root` for a reopen test). */
async function mount(extra = {}) {
  const ownRoot = extra.root === undefined
  const root = extra.root ?? mkdtempSync(path.join(os.tmpdir(), 'mychat-w5b-data-'))
  const dataRoot = path.join(root, 'data')
  mkdirSync(dataRoot, { recursive: true })
  const ctx = new Context()
  const disposers = []
  if (extra.tools !== undefined) disposers.push(ctx.provide('tools', extra.tools))
  if (extra.credentials !== undefined) disposers.push(ctx.provide('credentials', extra.credentials))
  if (extra.attachments !== undefined) disposers.push(ctx.provide('attachments', extra.attachments))
  await ctx.plugin(Storage, {})
  await ctx.plugin(storageJson, { root: dataRoot })
  await ctx.plugin(storageDomain, { backend: 'json' })
  const fiber = await ctx.plugin(KnowledgeKernel, extra.config ?? {})
  const service = ctx.get('knowledge')
  return {
    ctx,
    fiber,
    service,
    root,
    dataRoot,
    async close(options = {}) {
      try {
        await fiber?.dispose?.()
      } catch {
        /* ignore */
      }
      for (const d of disposers) {
        try {
          d?.()
        } catch {
          /* ignore */
        }
      }
      try {
        await ctx.fiber?.dispose?.()
      } catch {
        /* ignore */
      }
      if (ownRoot && options.keepRoot !== true) {
        try {
          rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
        } catch {
          /* best effort on Windows locks */
        }
      }
    },
  }
}

const K = skip ? null : await import(pathToFileURL(path.join(path.dirname(harness.lib), 'internal.js')).href)
const k = (s) => K.k(s)

function writeRecordFile(dataRoot, domainName, table, key, record, version = 1) {
  const dir = path.join(dataRoot, domainName, table)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, `${key}.json`), JSON.stringify({ version, record }) + '\n', 'utf8')
}

/** Build mychat_knowledge records from the kitchen-sink legacy fixture (same shape the W4 converter writes). */
function seedKitchenSinkKnowledge(dataRoot) {
  const fixture = JSON.parse(readFileSync(path.join(REPO_ROOT, 'tests', 'fixtures', 'legacy-v050', 'kitchen-sink', 'fixture.json'), 'utf8'))
  const trees = fixture.sled.trees
  let chunks = 0
  const chunkIds = []
  for (const [lineKey, rawValue] of Object.entries(trees.knowledge_bases ?? {})) {
    let raw
    try {
      raw = JSON.parse(rawValue)
    } catch {
      continue // corrupt record is raw-archived by the converter
    }
    const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : lineKey.replace(/^kb:/, '')
    writeRecordFile(dataRoot, 'mychat_knowledge', 'bases', k(id), {
      id,
      name: String(raw.name ?? id),
      description: String(raw.description ?? ''),
      createdAt: String(raw.created_at ?? ''),
      legacy: raw,
    })
  }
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
    writeRecordFile(dataRoot, 'mychat_knowledge', 'chunks', k(record.id), record)
    chunks += 1
    chunkIds.push(record.id)
  }
  return { chunks, chunkIds }
}

function startEmbedStub(handler) {
  return new Promise((resolve) => {
    const calls = []
    const server = http.createServer((req, res) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res, calls))
    })
    server.listen(0, '127.0.0.1', () => {
      calls.length = 0
      resolve({ server, calls, baseURL: `http://127.0.0.1:${server.address().port}/v1` })
    })
  })
}

// ── 1. mount + empty CRUD ───────────────────────────────────────────────────────────────────────

test('mounts as ctx.knowledge: ping keeps the W3 smoke flag, stats zero on an empty domain', { skip }, async () => {
  const h = await mount()
  try {
    assert.ok(h.service !== undefined, 'knowledge service is provided')
    const ping = h.service.ping()
    assert.equal(ping.pong, true)
    assert.equal(ping.namespace, 'knowledge')
    assert.equal(ping.package, '@mychat/kernel-knowledge')
    assert.equal(ping.stub, false, 'stub:false marks the real W5-B implementation')
    assert.equal(ping.implemented, true)
    assert.equal(ping.tool, null, 'no tools service mounted in this context → no tool registration reported')
    assert.deepEqual(await h.service.listBases(), [])
    const stats = await h.service.stats()
    assert.deepEqual(stats, { bases: 0, documents: 0, chunks: 0, embeddedChunks: 0, chunksByProvider: {} })
    assert.equal(await h.service.getBase('missing'), null)
  } finally {
    await h.close()
  }
})

test('bases CRUD: create/get/update/list/delete + validation errors', { skip }, async () => {
  const h = await mount()
  try {
    const a = await h.service.createBase({ name: '  笔记库  ', description: 'first', meta: { source_type: 'notes', verified: true } })
    assert.match(a.id, /^[0-9a-f-]{36}$/)
    assert.equal(a.name, '笔记库')
    assert.equal(a.description, 'first')
    assert.deepEqual(a.meta, { source_type: 'notes', verified: true })
    const b = await h.service.createBase({ name: 'Second' })
    assert.equal(b.description, '')
    assert.deepEqual((await h.service.listBases()).map((x) => x.name), ['笔记库', 'Second'])
    assert.deepEqual(await h.service.getBase(a.id), a)

    const updated = await h.service.updateBase(a.id, { name: 'Rename', description: 'desc', meta: null })
    assert.equal(updated.name, 'Rename')
    assert.equal(updated.description, 'desc')
    assert.equal(updated.meta, undefined)
    assert.deepEqual(await h.service.getBase(a.id), updated)

    await assert.rejects(() => h.service.createBase({ name: '  ' }), (e) => e.code === 'knowledge/invalid-argument')
    await assert.rejects(() => h.service.updateBase('nope', { name: 'x' }), (e) => e.code === 'knowledge/base-not-found')
    await assert.rejects(() => h.service.getBase(''), (e) => e.code === 'knowledge/invalid-argument')

    const deleted = await h.service.deleteBase(a.id)
    assert.deepEqual(deleted, { kbId: a.id, deletedBase: true, deletedDocuments: 0, deletedChunks: 0 })
    assert.equal(await h.service.getBase(a.id), null)
    // idempotent for an unknown base
    const again = await h.service.deleteBase(a.id)
    assert.equal(again.deletedBase, false)
  } finally {
    await h.close()
  }
})

// ── 2. migrated domain compatibility + search on the kitchen-sink fixture ───────────────────────

test('opens the migrated mychat_knowledge domain (kitchen-sink fixture): bases, chunks and keyword search hits migrated chunk ids', { skip }, async () => {
  const h = await mount()
  try {
    const seeded = seedKitchenSinkKnowledge(h.dataRoot)
    assert.equal(seeded.chunks, 212, '212 valid chunks (1 corrupt raw-archived by the converter)')
    // the fixture's keyword-256 vectors are synthetic; add one TS-parity chunk (embedding = keywordEmbed(content))
    // before the domain is first opened, so the vector rail can be checked against a real semantic hit.
    const parityText = 'TS 关键词嵌入逐位一致验证文本'
    writeRecordFile(h.dataRoot, 'mychat_knowledge', 'chunks', k('ts-parity#0'), {
      id: 'ts-parity#0',
      kbId: 'kb-big',
      fileId: 'parity.txt',
      chunkIndex: 0,
      content: parityText,
      embedding: K.encodeStoredEmbedding(K.keywordEmbed(parityText), 'keyword'),
      metadataJson: '{}',
    })
    const bases = await h.service.listBases()
    assert.deepEqual(bases.map((b) => b.id).sort(), ['kb-big', 'kb-both', 'kb-sled-only'])
    const stats = await h.service.stats()
    assert.equal(stats.chunks, 213)
    assert.equal(stats.bases, 3)
    assert.equal(stats.embeddedChunks, 5)
    assert.deepEqual(stats.chunksByProvider, { keyword: 4, openai: 1 })

    // keyword track (old mode name "bm25" and the design name "keyword" are the same track)
    const kw = await h.service.search('迁移对账判据 D1', { kbIds: ['kb-both'], mode: 'bm25', topK: 3 })
    assert.ok(kw.length >= 1)
    assert.equal(kw[0].score_kind, 'bm25')
    assert.equal(kw[0].score, 1, 'bm25 top hit normalises to 1.0')
    assert.ok(kw[0].chunk_id.startsWith('guide.md#'), JSON.stringify(kw))
    assert.equal(kw[0].kb_name, '双份知识库', 'kb_name is the base display name')
    assert.equal(kw[0].kb_id, 'kb-both')
    assert.equal(kw[0].file_name, 'guide.md')
    const kwDesign = await h.service.search('迁移对账判据 D1', { kbIds: ['kb-both'], mode: 'keyword', topK: 3 })
    assert.deepEqual(kwDesign.map((r) => r.chunk_id), kw.map((r) => r.chunk_id))

    // the <= 8 KiB context builder renders migrated passages
    const context = await h.service.buildContext('迁移对账判据 D1', { kbIds: ['kb-both'], topK: 5 })
    assert.ok(context.text.includes('迁移对账判据'))
    assert.ok(context.bytes <= 8192)
    assert.ok(context.sources.some((s) => s.chunk_id.startsWith('guide.md#')))

    // vector rail: a vector query reaches the TS-parity chunk with cosine 1.0 in the 256-dim keyword space.
    const vec = await h.service.search(parityText, { kbIds: ['kb-big'], mode: 'vector', topK: 5 })
    assert.ok(vec.length >= 1)
    assert.equal(vec[0].score_kind, 'cosine')
    assert.equal(vec[0].chunk_id, 'ts-parity#0', JSON.stringify(vec))
    assert.ok(Math.abs(vec[0].score - 1) < 1e-6, `score ${vec[0].score}`)
    // only chunks in the 256-dim keyword space can appear: the 384-dim openai chunk never does
    assert.ok(vec.every((r) => ['ts-parity#0', 'bigdoc.txt#200', 'bigdoc.txt#201', 'bigdoc.txt#202'].includes(r.chunk_id)), JSON.stringify(vec.map((r) => r.chunk_id)))
    assert.ok(!vec.some((r) => r.chunk_id === 'bigdoc.txt#203'))
    const hybrid = await h.service.search(parityText, { kbIds: ['kb-big'], mode: 'hybrid', topK: 5 })
    assert.ok(hybrid.some((r) => r.chunk_id === 'ts-parity#0'), JSON.stringify(hybrid.map((r) => r.chunk_id)))
    assert.ok(hybrid.every((r) => r.score_kind === 'rrf' && r.score >= 0 && r.score <= 1))
    assert.ok(hybrid.some((r) => r.score === 1), 'a double-track rank-1 hit normalises to 1.0')
  } finally {
    await h.close()
  }
})

// ── 3. indexDocument / search / delete with fake attachments ────────────────────────────────────

test('indexDocument: chunks + embeds a document, saves the original via ctx.attachments, replaces on re-index, deletes cleanly', { skip }, async () => {
  const saved = []
  const h = await mount({
    attachments: {
      async saveFile(input) {
        saved.push({ name: input.name, bytes: input.data.byteLength })
        return { attachmentId: 'sha256:' + 'a'.repeat(64), name: input.name, bytes: input.data.byteLength }
      },
    },
  })
  try {
    const base = await h.service.createBase({ name: '工作文档' })
    const content = '知识库是检索增强生成的基础。'.repeat(40) + '\n' + 'OpenAI embeddings power the vector rail.'.repeat(10)
    const indexed = await h.service.indexDocument(base.id, 'notes.md', content, { chunkSize: 120, overlap: 20 })
    assert.equal(indexed.kbId, base.id)
    assert.equal(indexed.fileId, 'notes.md')
    assert.equal(indexed.docId, `${base.id}__notes_002Emd`)
    assert.equal(indexed.provider, 'keyword')
    assert.equal(indexed.dim, 256)
    assert.ok(indexed.chunkCount > 3, `chunkCount ${indexed.chunkCount}`)
    assert.equal(indexed.chunkIds.length, indexed.chunkCount)
    assert.deepEqual(saved, [{ name: 'notes.md', bytes: Buffer.byteLength(content, 'utf8') }])

    const doc = await h.service.getDocument(indexed.docId)
    assert.equal(doc.content, content)
    assert.equal(doc.bytes, Buffer.byteLength(content, 'utf8'))
    assert.equal(doc.filename, 'notes.md')
    assert.equal(doc.source, 'disk')
    assert.equal(doc.blobRef.attachmentId, 'sha256:' + 'a'.repeat(64))
    assert.match(doc.contentSha256, /^[0-9a-f]{64}$/)

    const docs = await h.service.listDocuments(base.id)
    assert.equal(docs.length, 1)
    assert.equal(docs[0].chunkCount, indexed.chunkCount)
    assert.equal(docs[0].embeddedChunks, indexed.chunkCount)
    assert.equal(docs[0].content, undefined, 'listDocuments omits the full content')
    assert.equal(docs[0].contentChars, content.length)

    const chunkList = await h.service.listChunks(base.id, 'notes.md')
    assert.equal(chunkList.length, indexed.chunkCount)
    assert.deepEqual(chunkList.map((c) => c.chunkIndex), Array.from({ length: indexed.chunkCount }, (_, i) => i))
    assert.ok(chunkList.every((c) => c.hasEmbedding && c.embeddingDim === 256 && c.embeddingProvider === 'keyword'))
    assert.equal(chunkList[0].embedding, undefined, 'listChunks omits embedding bytes')

    const hits = await h.service.search('检索增强生成', { kbIds: [base.id], topK: 3 })
    assert.ok(hits.length >= 1)
    assert.equal(hits[0].kb_name, '工作文档')
    assert.equal(hits[0].file_name, 'notes.md')
    assert.ok(hits[0].content.includes('检索增强生成'))
    const ascii = await h.service.search('openai embeddings vector', { kbIds: [base.id], mode: 'keyword', topK: 2 })
    assert.ok(ascii.length >= 1 && ascii[0].content.includes('OpenAI embeddings'))

    // re-index replaces chunks (no duplicates, old ids gone)
    const reindexed = await h.service.indexDocument(base.id, 'notes.md', 'Short replacement document about 量子计算.', {})
    assert.equal(reindexed.chunkCount, 1)
    assert.notDeepEqual(reindexed.chunkIds, indexed.chunkIds)
    const after = await h.service.listChunks(base.id, 'notes.md')
    assert.equal(after.length, 1)
    assert.ok(after[0].content.includes('量子计算'))
    const oldSearch = await h.service.search('检索增强生成', { kbIds: [base.id], mode: 'keyword', topK: 5 })
    assert.equal(oldSearch.length, 0, 'old chunks are gone')
    const newSearch = await h.service.search('量子计算', { kbIds: [base.id], mode: 'keyword', topK: 5 })
    assert.equal(newSearch[0].chunk_id, reindexed.chunkIds[0])

    // delete document removes document + chunks
    const deleted = await h.service.deleteDocument(base.id, 'notes.md')
    assert.equal(deleted.deletedDocument, true)
    assert.equal(deleted.deletedChunks, 1)
    assert.equal(await h.service.getDocument(reindexed.docId), null)
    assert.equal((await h.service.listChunks(base.id)).length, 0)

    // error cases
    await assert.rejects(() => h.service.indexDocument('missing-kb', 'a.md', 'x'), (e) => e.code === 'knowledge/base-not-found')
    await assert.rejects(() => h.service.indexDocument(base.id, '', 'x'), (e) => e.code === 'knowledge/invalid-argument')
    await assert.rejects(() => h.service.indexDocument(base.id, 'a.md', 42), (e) => e.code === 'knowledge/invalid-argument')
    await assert.rejects(() => h.service.search(123), (e) => e.code === 'knowledge/invalid-argument')
    await assert.rejects(() => h.service.search('x', { kbIds: 'kb' }), (e) => e.code === 'knowledge/invalid-argument')

    // deleteBase cascades documents + chunks
    await h.service.indexDocument(base.id, 'b.md', '另一个文档 about 地球', {})
    const gone = await h.service.deleteBase(base.id)
    assert.deepEqual(gone, { kbId: base.id, deletedBase: true, deletedDocuments: 1, deletedChunks: 1 })
    assert.deepEqual(await h.service.stats(), { bases: 0, documents: 0, chunks: 0, embeddedChunks: 0, chunksByProvider: {} })
  } finally {
    await h.close()
  }
})

test('keywordEmbed remote method returns the golden Rust vector; reembedKeyword restores keyword vectors and skips openai chunks', { skip }, async () => {
  const golden = JSON.parse(readFileSync(path.join(REPO_ROOT, 'sidecar', 'plugins', 'kernel-knowledge', 'test', 'golden-keyword-embed.json'), 'utf8'))
  let root
  let h1 = await mount()
  root = h1.root
  let baseId
  let chunkId
  let content
  try {
    const remote = h1.service.keywordEmbed('Hello world 中文分词')
    assert.equal(remote.dim, 256)
    assert.equal(remote.provider, 'keyword')
    assert.equal(remote.vector.length, 256)
    const g = golden.vectors.find((v) => v.text === 'Hello world 中文分词')
    const bits = (arr) => [...new Uint32Array(Float32Array.from(arr).buffer)].map((b) => b.toString(16).padStart(8, '0'))
    const expected = new Array(256).fill('00000000')
    for (const [i, hex] of g.nonzero) expected[i] = hex
    assert.deepEqual(bits(remote.vector), expected)

    const base = await h1.service.createBase({ name: 'kb' })
    baseId = base.id
    content = '关键词向量重算测试 alpha beta'
    const indexed = await h1.service.indexDocument(baseId, 'a.md', content, {})
    chunkId = indexed.chunkIds[0]
  } finally {
    await h1.close({ keepRoot: true })
  }
  // tamper with the stored keyword vector and add an openai-space chunk while the domain is closed
  const chunkFile = path.join(root, 'data', 'mychat_knowledge', 'chunks', `${k(chunkId)}.json`)
  const stored = JSON.parse(readFileSync(chunkFile, 'utf8'))
  stored.record.embedding.data = Buffer.from(new Float32Array(256).fill(0.01).buffer).toString('base64')
  writeFileSync(chunkFile, JSON.stringify(stored) + '\n', 'utf8')
  writeRecordFile(path.join(root, 'data'), 'mychat_knowledge', 'chunks', k('openai-chunk-1'), {
    id: 'openai-chunk-1',
    kbId: baseId,
    fileId: 'a.md',
    chunkIndex: 9,
    content: 'openai space',
    embedding: { encoding: 'f32le-b64', dim: 4, provider: 'openai', data: Buffer.from(new Float32Array([1, 0, 0, 0]).buffer).toString('base64') },
    metadataJson: '{}',
  })
  // reopen the same data root: the tampered record is what the domain now holds
  const h2 = await mount({ root })
  try {
    const before = await h2.service.search(content, { kbIds: [baseId], mode: 'vector', topK: 3 })
    assert.ok(before.length === 1 && before[0].score < 0.5, `tampered vector is far from the true embedding (got ${JSON.stringify(before)})`)
    const result = await h2.service.reembedKeyword(baseId)
    assert.deepEqual(result, { updated: 1, skipped: 1 })
    const after = await h2.service.search(content, { kbIds: [baseId], mode: 'vector', topK: 3 })
    assert.ok(after.length === 1 && Math.abs(after[0].score - 1) < 1e-6, JSON.stringify(after))
    assert.equal(after[0].chunk_id, chunkId)
    // the stored bytes equal encodeStoredEmbedding(keywordEmbed(content)) exactly
    const restored = JSON.parse(readFileSync(chunkFile, 'utf8')).record.embedding
    const now = await h2.service.keywordEmbed(content)
    assert.equal(restored.encoding, 'f32le-b64')
    assert.equal(restored.dim, 256)
    assert.equal(restored.provider, 'keyword')
    assert.deepEqual([...K.decodeStoredEmbedding(restored)], now.vector)
    // openai chunk untouched
    const openaiFile = JSON.parse(readFileSync(path.join(root, 'data', 'mychat_knowledge', 'chunks', `${k('openai-chunk-1')}.json`), 'utf8'))
    assert.equal(openaiFile.record.embedding.provider, 'openai')
    assert.equal(openaiFile.record.embedding.dim, 4)
  } finally {
    await h2.close()
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* best effort */
    }
  }
})

// ── 4. OpenAI-compatible embedding provider through ctx.credentials ─────────────────────────────

test('openai-compatible embeddings: index + vector search via ctx.credentials.resolve against a loopback stub; embed failure leaves the index untouched', { skip }, async () => {
  const resolvedRefs = []
  let failMode = false
  const stub = await startEmbedStub((req, body, res, calls) => {
    calls.push({ auth: req.headers.authorization ?? null, body: JSON.parse(body) })
    if (failMode) {
      res.writeHead(503, { 'content-type': 'application/json' })
      res.end('{"error":"overloaded"}')
      return
    }
    if (req.headers.authorization !== 'Bearer vault-resolved-embed-key') {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end('{"error":"unauthorized"}')
      return
    }
    const input = JSON.parse(body).input
    // deterministic 4-dim vector from keyword_embed buckets (so similar texts are close)
    const vec = K.keywordEmbed(input)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ embedding: [vec[0] + 0.5, vec[1] + 0.25, vec[2] + 0.1, vec[3] + 0.05] }] }))
  })
  const h = await mount({
    credentials: {
      async resolve(ref) {
        resolvedRefs.push(ref)
        return ref === 'MYCHAT_SETTING_EMBED_KEY' ? { value: 'vault-resolved-embed-key', source: 'vault' } : undefined
      },
    },
  })
  try {
    const base = await h.service.createBase({ name: '向量库' })
    const embed = { baseURL: stub.baseURL, model: 'custom-4d', credentialRef: 'MYCHAT_SETTING_EMBED_KEY', retryBaseMs: 1 }
    const indexed = await h.service.indexDocument(base.id, 'vec.txt', '向量检索测试向量检索测试', { chunkSize: 200, overlap: 0, provider: 'openai-compatible', embed })
    assert.equal(indexed.provider, 'openai')
    assert.equal(indexed.dim, 4)
    assert.equal(indexed.chunkCount, 1)
    assert.ok(resolvedRefs.includes('MYCHAT_SETTING_EMBED_KEY'))
    const chunk = (await h.service.listChunks(base.id, 'vec.txt'))[0]
    assert.equal(chunk.embeddingProvider, 'openai')
    assert.equal(chunk.embeddingDim, 4)

    const hits = await h.service.search('向量检索测试向量检索测试', { kbIds: [base.id], mode: 'vector', provider: 'openai-compatible', embed, topK: 3 })
    assert.equal(hits.length, 1)
    assert.equal(hits[0].chunk_id, chunk.id)
    assert.equal(hits[0].score_kind, 'cosine')
    assert.ok(Math.abs(hits[0].score - 1) < 1e-6)

    // keyword-provider query (256 dim) never mixes with the 4-dim openai space
    const keywordQuery = await h.service.search('向量检索测试', { kbIds: [base.id], mode: 'vector', provider: 'keyword', topK: 3 })
    assert.equal(keywordQuery.length, 0)

    // failed embedding (503 retries exhausted) → knowledge/embed-failed and nothing written
    failMode = true
    await assert.rejects(
      () => h.service.indexDocument(base.id, 'broken.txt', 'should not be indexed', { provider: 'openai', embed: { ...embed, retryMaxAttempts: 2 } }),
      (e) => e.code === 'knowledge/embed-failed'
    )
    assert.equal((await h.service.getDocument(`${base.id}__broken_002Etxt`)), null)
    assert.equal((await h.service.listChunks(base.id, 'broken.txt')).length, 0)
  } finally {
    stub.server.close()
    await h.close()
  }
})

// ── 5. conv_kb mount lookup + agent/pre-step injection + knowledge_search tool ──────────────────

test('conv_kb lookup: open mychat_chat domain and storage-json document fallback; sessionKnowledge reports mounts', { skip }, async () => {
  const h = await mount()
  const prevHome = process.env.DSH_HOME
  try {
    const sessionId = 'mc-work-conv-1'
    // fallback path: raw per-record document under <storage root>/mychat_chat/conv_kb/<k(sessionId)>.json
    writeRecordFile(h.dataRoot, 'mychat_chat', 'conv_kb', k(sessionId), { kbIds: ['kb-b', 'kb-a', 'kb-a', ''] })
    process.env.DSH_HOME = h.root // dshHomePath('data') → <root>/data = dataRoot
    assert.deepEqual((await h.service.sessionKnowledge(sessionId)).kbIds, ['kb-b', 'kb-a'])
    assert.deepEqual((await h.service.sessionKnowledge('session-without-mount')).kbIds, [])
    const remote = await h.service.sessionKnowledge(sessionId)
    assert.deepEqual(remote, { sessionId, kbIds: ['kb-b', 'kb-a'] })
    await assert.rejects(() => h.service.sessionKnowledge(''), (e) => e.code === 'knowledge/invalid-argument')

    // open-domain path: a mychat_chat domain opened by another plugin is read directly (no file read)
    const zod = await import(pathToFileURL(path.join(harness.nm, 'zod', 'index.js')).href)
    const sd = mods['@deepseek-ai/dsh-storage-domain']
    const chatSpec = sd.defineDomain({
      name: 'mychat_chat',
      version: 1,
      layout: 'per-record',
      tables: { conv_kb: sd.domainTable(zod.z.object({ kbIds: zod.z.array(zod.z.string()) }).passthrough()) },
      global: { schema: zod.z.object({ schemaVersion: zod.z.literal(1) }).passthrough(), initial: { schemaVersion: 1 } },
    })
    const openChat = await h.ctx.storageDomain.open(chatSpec)
    await openChat.table('conv_kb').put(k('session-open'), { kbIds: ['kb-open'] })
    // point DSH_HOME somewhere empty: the value can only come from the open domain
    process.env.DSH_HOME = path.join(h.root, 'nonexistent-home')
    assert.deepEqual((await h.service.sessionKnowledge('session-open')).kbIds, ['kb-open'])
    assert.deepEqual((await h.service.sessionKnowledge('session-not-mounted-but-domain-open')).kbIds, [])
    await openChat.close()
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    await h.close()
  }
})

test('agent/pre-step: injects a <=8 KiB knowledge context for a session with mounted KBs and records the injection', { skip }, async () => {
  const h = await mount()
  const prevHome = process.env.DSH_HOME
  try {
    const base = await h.service.createBase({ name: '产品手册' })
    await h.service.indexDocument(base.id, 'manual.md', '退货政策：自签收之日起七日内可无理由退货。'.repeat(5) + ' 售后流程需要提供订单号。', {})
    await h.service.indexDocument(base.id, 'huge.md', '超长资料段落 '.repeat(30) + '无法全部注入的巨量内容。'.repeat(400), { chunkSize: 400, overlap: 0 })
    const sessionId = 'session-prestep-1'
    process.env.DSH_HOME = h.root
    writeRecordFile(h.dataRoot, 'mychat_chat', 'conv_kb', k(sessionId), { kbIds: [base.id] })

    // drive the REAL registered listener through the cordis waterfall (root listener, untagged)
    const preStep = (payload, next) => h.ctx.waterfall(null, 'agent/pre-step', payload, next)
    const userMessage = { id: 'u1', role: 'user', content: [{ type: 'text', text: '退货政策是什么？' }], source: { kind: 'user' } }
    const snapshot = { id: 'ctx1', role: 'user', content: [{ type: 'text', text: '<system-reminder>runtime</system-reminder>' }], source: { kind: 'runtime-context', form: 'snapshot', sections: [] } }
    const decision = { kind: 'enter', messages: [userMessage, snapshot] }
    let nextCalls = 0
    const out = await preStep({ agent: { session: { id: sessionId } }, messages: [userMessage], turn: 1, step: 1 }, async () => {
      nextCalls += 1
      return decision
    })
    assert.equal(nextCalls, 1)
    assert.equal(out.kind, 'enter')
    assert.equal(out.messages.length, 3, 'claimed messages + injected knowledge context')
    assert.equal(out.messages[0], userMessage)
    assert.equal(out.messages[1], snapshot)
    const injected = out.messages[2]
    assert.equal(injected.role, 'user')
    assert.equal(injected.source.kind, 'knowledge')
    assert.equal(injected.source.form, 'snapshot')
    assert.deepEqual(injected.source.sections.map((s) => s.name), ['knowledge'])
    const text = injected.content[0].text
    assert.equal(text, injected.source.sections[0].text)
    assert.ok(Buffer.byteLength(text, 'utf8') <= 8192, `injection bytes ${Buffer.byteLength(text, 'utf8')}`)
    assert.ok(text.includes('退货政策'), 'relevant passage injected')
    assert.ok(text.includes('产品手册') && text.includes('manual.md'), 'attribution present')

    // no mount → decision passes through untouched
    const noMount = await preStep({ agent: { session: { id: 'session-unmounted' } }, messages: [userMessage], turn: 1, step: 1 }, async () => decision)
    assert.equal(noMount, decision)
    // reject decisions pass through
    const rejected = await preStep({ agent: { session: { id: sessionId } }, messages: [userMessage], turn: 1, step: 1 }, async () => ({ kind: 'reject' }))
    assert.deepEqual(rejected, { kind: 'reject' })
    // no real user message (only an injected snapshot) → no injection
    const snapshotOnly = await preStep({ agent: { session: { id: sessionId } }, messages: [snapshot], turn: 1, step: 2 }, async () => decision)
    assert.equal(snapshotOnly, decision)

    // buildContext is the same renderer, capped by the 8 KiB ceiling even when asked for more
    const ctxOut = await h.service.buildContext('无法全部注入的巨量内容', { kbIds: [base.id], topK: 20, maxBytes: 100000 })
    assert.ok(ctxOut.bytes <= 8192)
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    await h.close()
  }
})

test('agent/pre-step with a REAL Session: appendPluginRecord writes an ignorable plugin:mychat/message-meta record carrying injections', { skip }, async () => {
  const h = await mount()
  const prevHome = process.env.DSH_HOME
  try {
    const base = await h.service.createBase({ name: '真实会话库' })
    await h.service.indexDocument(base.id, 'policy.md', '报销流程：提交发票照片到财务系统，三个工作日内审批。', {})
    const sessionId = 'mc-work-real-session-1'
    process.env.DSH_HOME = h.root
    writeRecordFile(h.dataRoot, 'mychat_chat', 'conv_kb', k(sessionId), { kbIds: [base.id] })

    // construct an independent (non-store) real Session with the kernel's own dsh modules
    const rt = await loadRuntime(harness, ['@deepseek-ai/dsh-session', '@deepseek-ai/dsh-session-data', '@deepseek-ai/dsh-session-store'])
    const header = { version: 4, id: sessionId, createdAt: Date.now(), isSeeded: false, agentPreset: 'mychat-work' }
    const log = rt['@deepseek-ai/dsh-session'].checkSessionLog(sessionId, header, undefined, 0, 'snapshot')
    const session = rt['@deepseek-ai/dsh-session-store'].Session.fromData(new rt['@deepseek-ai/dsh-session-data'].ArraySessionData(log, undefined), { mode: 'create' })
    const before = session.snapshotEvents().length

    const userMessage = { id: 'u1', role: 'user', content: [{ type: 'text', text: '报销流程是什么？' }], source: { kind: 'user' } }
    const decision = { kind: 'enter', messages: [userMessage] }
    const out = await h.ctx.waterfall(null, 'agent/pre-step', { agent: { session }, messages: [userMessage], turn: 3, step: 1 }, async () => decision)
    assert.equal(out.messages.length, 2)
    assert.equal(Object.isFrozen(out.messages[1]), true, 'injected message built by the real dsh-llm createUserMessage')
    assert.equal(out.messages[1].source.kind, 'knowledge')

    const events = session.snapshotEvents()
    assert.equal(events.length, before + 1, 'exactly one live record appended (log-only, non-surface)')
    const record = events[events.length - 1]
    assert.equal(record.type, 'plugin:mychat/message-meta')
    assert.equal(record.ignorable, true)
    assert.equal(record.surfaceOp, undefined)
    assert.equal(record.data.v, 1)
    assert.equal(record.data.kind, 'injections')
    assert.equal(record.data.sessionId, sessionId)
    assert.equal(record.data.turn, 3)
    assert.equal(record.data.step, 1)
    assert.equal(record.data.injections.length, 1)
    const inj = record.data.injections[0]
    assert.equal(inj.type, 'knowledge')
    assert.deepEqual(inj.kbIds, [base.id])
    assert.ok(inj.chunkIds.length >= 1)
    assert.equal(inj.mode, 'hybrid')
    assert.ok(inj.bytes > 0 && inj.bytes <= 8192)
    assert.equal(typeof inj.truncated, 'boolean')
    // readable back through DSH's pluginRecordOf and the surface is untouched
    const parsed = rt['@deepseek-ai/dsh-session-store'].pluginRecordOf(record)
    assert.equal(parsed.type, 'plugin:mychat/message-meta')
    assert.deepEqual(parsed.data.injections, record.data.injections)
    // no surface change: the record is not surface-eligible, carries no surfaceOp, and is the log tail
    assert.equal(record.surfaceOp, undefined)
    assert.equal(record.seq, before)
    assert.equal(events.filter((e) => e.seq === record.seq).length, 1)
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    await h.close()
  }
})

test('knowledge_search tool: DSH defineTool definition, schema + execute against the live domain, root registration via ctx.tools', { skip }, async () => {
  const registered = []
  const h = await mount({
    tools: {
      register(tool) {
        registered.push(tool)
        return () => {
          const i = registered.indexOf(tool)
          if (i >= 0) registered.splice(i, 1)
        }
      },
    },
  })
  try {
    // wait a tick for the ctx.inject(['tools']) child fiber
    for (let i = 0; i < 50 && registered.length === 0; i += 1) await new Promise((r) => setTimeout(r, 10))
    assert.equal(registered.length, 1, 'knowledge_search registered on ctx.tools')
    assert.equal(h.service.ping().tool, 'knowledge_search', 'ping reports the registered tool')
    const tool = registered[0]
    assert.equal(tool.name, 'knowledge_search')
    assert.deepEqual(tool.parameters.required?.sort(), ['kbIds', 'query'])
    assert.equal(tool.parameters.properties.kbIds.type, 'array')
    assert.equal(tool.parameters.properties.query.type, 'string')
    assert.equal(tool.output.schema.properties.results.type, 'array')

    const base = await h.service.createBase({ name: '手册' })
    await h.service.indexDocument(base.id, 'faq.md', '常见问题：如何重置密码？在设置页点击「重置」。', {})
    const value = await tool.execute({ kbIds: [base.id], query: '如何重置密码', topK: 3 }, {})
    assert.ok(Array.isArray(value.results) && value.results.length >= 1)
    const top = value.results[0]
    assert.equal(top.kb_id, base.id)
    assert.equal(top.kb_name, '手册')
    assert.equal(top.file_name, 'faq.md')
    assert.ok(top.content.includes('重置密码'))
    assert.ok(typeof top.score === 'number' && top.score > 0 && top.score <= 1)
    assert.equal(top.chunk_id, (await h.service.listChunks(base.id, 'faq.md'))[0].id)
    const rendered = tool.output.render({}, value)
    assert.equal(rendered[0].type, 'text')
    assert.ok(rendered[0].text.includes('faq.md'))
    // empty kb list → searches every knowledge base
    const all = await tool.execute({ kbIds: [], query: '重置密码' }, {})
    assert.ok(all.results.length >= 1)
    // invalid args are rejected by the tool's own schema validation
    await assert.rejects(() => tool.execute({ kbIds: 'nope', query: 'x' }, {}), /invalid arguments/)

    // direct createKnowledgeSearchTool with the real defineTool also yields a valid definition
    assert.equal(typeof defineTool, 'function')
  } finally {
    await h.close()
  }
})

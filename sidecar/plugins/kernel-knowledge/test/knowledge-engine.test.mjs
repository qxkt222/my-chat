// @mychat/kernel-knowledge — pure-function unit tests (no assembled kernel needed): Rust golden
// keyword vectors (bit-exact), tokenizer/BM25/vector/RRF/normalize ports of v0.5.0 rag/search.rs,
// chunking, f32le-b64 embedding codec, OpenAI-compatible embedding client (local 127.0.0.1 stub only)
// and the <=8 KiB injection renderer. Imports the dependency-free lib/internal.js entry.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const K = await import(pathToFileURL(path.join(HERE, '..', 'lib', 'internal.js')).href)
const golden = JSON.parse(readFileSync(path.join(HERE, 'golden-keyword-embed.json'), 'utf8'))

function f32Bits(arr) {
  return [...new Uint32Array(arr.buffer, arr.byteOffset, arr.byteLength / 4)].map((b) => b.toString(16).padStart(8, '0'))
}

// ── keyword_embed golden parity with Rust ───────────────────────────────────────────────────────

test('keywordEmbed: every golden vector matches the Rust keyword_embed bit-for-bit (f32)', () => {
  assert.equal(golden.dim, 256)
  assert.equal(K.KEYWORD_EMBEDDING_DIM, 256)
  assert.ok(golden.vectors.length >= 10)
  for (const g of golden.vectors) {
    const vec = K.keywordEmbed(g.text)
    assert.ok(vec instanceof Float32Array, 'keywordEmbed returns Float32Array')
    assert.equal(vec.length, 256)
    const bits = f32Bits(vec)
    const expected = new Array(256).fill('00000000')
    for (const [index, hex] of g.nonzero) expected[index] = hex
    for (let i = 0; i < 256; i += 1) {
      if (bits[i] !== expected[i]) assert.fail(`keywordEmbed(${JSON.stringify(g.text)})[${i}] bits ${bits[i]} != Rust ${expected[i]}`)
    }
  }
})

test('keywordEmbed: deterministic, lowercase-invariant, unit length, zero vector for empty text', () => {
  assert.deepEqual(K.keywordEmbed(''), new Float32Array(256))
  assert.deepEqual(K.keywordEmbed('Hello World'), K.keywordEmbed('hello world'))
  const vec = K.keywordEmbed('The quick brown fox jumps over the lazy dog.')
  let sum = 0
  for (const x of vec) sum += x * x
  assert.ok(Math.abs(Math.sqrt(sum) - 1) < 1e-6, `unit length, got ${Math.sqrt(sum)}`)
  // "ab": bigram "ab" and word "ab" hash to the same bucket -> count 2 -> normalised 1.0 there.
  const ab = K.keywordEmbed('ab')
  assert.equal(K.hashStringMod256('ab'), 40)
  assert.equal(ab[40], 1)
  // djb2 mod 256 over UTF-8 bytes: "中" is 3 bytes (e4 b8 ad)
  let h = 5381 & 0xff
  for (const b of Buffer.from('中', 'utf8')) h = (h * 33 + b) & 0xff
  assert.equal(K.hashStringMod256('中'), h)
})

// ── tokenizer (ported from Rust rag/search.rs tests) ────────────────────────────────────────────

test('tokenize: English words and CJK bigrams', () => {
  const toks = K.tokenize('Hello world 中文分词')
  for (const expected of ['hello', 'world', '中文', '分词']) assert.ok(toks.includes(expected), `missing ${expected} in ${JSON.stringify(toks)}`)
})

test('tokenize: ASCII stays a word inside CJK text (使用OpenAI接口 → openai)', () => {
  const toks = K.tokenize('使用OpenAI接口')
  assert.ok(toks.includes('openai'), JSON.stringify(toks))
  assert.ok(toks.includes('使用'), JSON.stringify(toks))
  assert.ok(toks.includes('接口'), JSON.stringify(toks))
  assert.ok(!toks.some((t) => t.includes('使用openai')), JSON.stringify(toks))
})

test('tokenize: mixed CJK/ASCII and pure runs', () => {
  const mixed = K.tokenize('使用 GPT-4 模型')
  for (const expected of ['使用', 'gpt', '4', '模型']) assert.ok(mixed.includes(expected), `missing ${expected}: ${JSON.stringify(mixed)}`)
  assert.deepEqual(K.tokenize('中文分词'), ['中文', '分词'])
  assert.deepEqual(K.tokenize('Hello WORLD 42'), ['hello', 'world', '42'])
  assert.deepEqual(K.tokenize('!!!'), [])
  // odd-length CJK run keeps the trailing single character (Rust push_cjk_bigrams)
  assert.deepEqual(K.tokenize('中文字'), ['中文', '字'])
})

// ── BM25 ────────────────────────────────────────────────────────────────────────────────────────

function chunk(id, content, embedding) {
  return { id, kbId: 'kb', fileId: 'f', chunkIndex: 0, content, ...(embedding === undefined ? {} : { embedding }), metadataJson: '{}' }
}

test('keywordSearch: finds ASCII word inside a CJK document', () => {
  const chunks = [chunk('c1', '使用OpenAI接口'), chunk('c2', '完全无关的另一段文本')]
  const ranked = K.keywordSearch(chunks, 'openai', 5)
  assert.equal(ranked[0]?.[0], 'c1', JSON.stringify(ranked))
})

test('keywordSearch: BM25 prefers the term-dense document; empty query/collection yields nothing', () => {
  const chunks = [chunk('c1', '苹果 苹果 苹果 苹果 苹果'), chunk('c2', '香蕉 橙子 梨子 西瓜 葡萄')]
  const ranked = K.keywordSearch(chunks, '苹果', 2)
  assert.equal(ranked[0][0], 'c1')
  assert.ok(ranked[0][1] > 0)
  assert.deepEqual(K.keywordSearch(chunks, '', 2), [])
  assert.deepEqual(K.keywordSearch(chunks, '!!!', 2), [])
  assert.deepEqual(K.keywordSearch([], '苹果', 2), [])
  // BM25 constants are frozen (02 C7 / 00-FREEZE C7)
  assert.equal(K.BM25_K1, 1.2)
  assert.equal(K.BM25_B, 0.75)
  assert.equal(K.RRF_K, 60)
})

test('keywordSearch: score equals the BM25 formula (k1=1.2, b=0.75, idf=ln(...+1))', () => {
  const chunks = [chunk('a', 'alpha beta'), chunk('b', 'beta gamma'), chunk('c', 'delta')]
  const ranked = K.keywordSearch(chunks, 'alpha', 3)
  assert.equal(ranked.length, 1) // only 'a' has alpha
  const n = 3
  const df = 1
  const idf = Math.log((n - df + 0.5) / (df + 0.5) + 1)
  const dl = 2
  const avgdl = (2 + 2 + 1) / 3 // token counts of a, b, c
  const expected = (idf * (1 * (1.2 + 1))) / (1 + 1.2 * (1 - 0.75 + (0.75 * dl) / avgdl))
  assert.ok(Math.abs(ranked[0][1] - expected) < 1e-12, `${ranked[0][1]} vs ${expected}`)
})

// ── vector track + RRF + normalisation ──────────────────────────────────────────────────────────

function embOf(values, provider = 'keyword') {
  return K.encodeStoredEmbedding(values, provider)
}

test('rankVector: dimension-mismatched and provider-mismatched chunks are rejected (never scored 0 into RRF)', () => {
  const query = new Float32Array(256).fill(0.25)
  const chunks = [
    chunk('matches', '旧数据', embOf(new Float32Array(256).fill(0.25), 'keyword')),
    chunk('mismatch', '另一个空间', embOf(new Float32Array(8).fill(0.5), 'keyword')),
    chunckWithDeclaredDim(),
  ]
  const ranked = K.rankVector(chunks, query, 'keyword')
  assert.deepEqual(ranked.map(([id]) => id), ['matches'], JSON.stringify(ranked))
  assert.ok(ranked.every(([, score]) => score > 0))
  // provider guard: a 256-dim vector produced by another provider is a different space
  const otherProvider = [chunk('openai256', 'x', embOf(new Float32Array(256).fill(0.25), 'openai'))]
  assert.deepEqual(K.rankVector(otherProvider, query, 'keyword'), [])
  // without a query provider the old dimension-only rule applies
  assert.deepEqual(K.rankVector(otherProvider, query).map(([id]) => id), ['openai256'])

  function chunckWithDeclaredDim() {
    const e = embOf(new Float32Array(8).fill(0.5), 'keyword')
    return chunk('declared8', '声明的维度不匹配', { ...e, dim: 8 })
  }
})

test('rankVector: decoded-length mismatch and missing/invalid embeddings are skipped', () => {
  const query = new Float32Array(16).fill(0.5)
  const bad = embOf(new Float32Array(16).fill(0.5), 'keyword')
  const chunks = [
    chunk('wrong-decoded', 'x', { ...bad, dim: 16, data: Buffer.from(new Float32Array(10).fill(0.5).buffer).toString('base64') }),
    chunk('no-embedding', 'x'),
    chunk('bad-encoding', 'x', { encoding: 'nope', dim: 16, provider: 'keyword', data: 'AAAA' }),
    chunk('ok', 'x', bad),
  ]
  assert.deepEqual(K.rankVector(chunks, query, 'keyword').map(([id]) => id), ['ok'])
  assert.deepEqual(K.rankVector(chunks, new Float32Array(0)), [])
  assert.deepEqual(K.rankVector(chunks, null), [])
})

test('rrfFuse: k=60 reciprocal ranks; item on both tracks beats single-track items', () => {
  const kw = [['a', 9], ['b', 5]]
  const vec = [['b', 0.9], ['c', 0.8]]
  const fused = K.rrfFuse(kw, vec, 3)
  assert.equal(fused[0][0], 'b')
  assert.ok(Math.abs(fused[0][1] - (1 / 62 + 1 / 61)) < 1e-12)
  const byId = Object.fromEntries(fused)
  assert.ok(Math.abs(byId.a - 1 / 61) < 1e-12)
  assert.ok(Math.abs(byId.c - 1 / 62) < 1e-12)
  assert.equal(K.rrfFuse([], [], 3).length, 0)
  assert.equal(K.RRF_PERFECT, 2 / 61)
})

test('normalizeScores: bm25 → top=1, vector → clamp cosine, hybrid → RRF/perfect (perfect double-first = 1.0)', () => {
  const bm25 = [['c1', 12.5], ['c2', 5]]
  K.normalizeScores('bm25', bm25)
  assert.ok(Math.abs(bm25[0][1] - 1) < 1e-9)
  assert.ok(Math.abs(bm25[1][1] - 0.4) < 1e-9)

  const vector = [['c1', 1], ['c2', 0.42], ['c3', -0.3], ['c4', 1.7]]
  K.normalizeScores('vector', vector)
  assert.deepEqual(vector.map(([, s]) => s), [1, 0.42, 0, 1])

  const hybrid = [['c1', K.RRF_PERFECT], ['c2', K.RRF_PERFECT / 2]]
  K.normalizeScores('hybrid', hybrid)
  assert.ok(Math.abs(hybrid[0][1] - 1) < 1e-9)
  assert.ok(Math.abs(hybrid[1][1] - 0.5) < 1e-9)

  const empty = []
  K.normalizeScores('bm25', empty)
  assert.equal(empty.length, 0)
})

test('rankChunks: hybrid never returns zero-score mismatched-dimension chunks; matching chunks still hit', () => {
  const query = new Float32Array(256).fill(0.3)
  const wrong = [chunk('wrong', '和查询毫无关系', embOf(new Float32Array(8).fill(0.7), 'keyword'))]
  assert.deepEqual(K.rankChunks(wrong, '也无关', { mode: 'hybrid', topK: 5, queryEmb: query, queryProvider: 'keyword' }), [])
  assert.deepEqual(K.rankChunks(wrong, '', { mode: 'vector', topK: 5, queryEmb: query, queryProvider: 'keyword' }), [])
  const ok = [chunk('ok', '无关文本', embOf(new Float32Array(256).fill(0.5), 'keyword'))]
  const hybrid = K.rankChunks(ok, '找不到的词', { mode: 'hybrid', topK: 5, queryEmb: query, queryProvider: 'keyword' })
  assert.equal(hybrid.length, 1)
  assert.equal(hybrid[0][0], 'ok')
  assert.equal(hybrid[0][1], 0.5) // single-track rank-1 RRF normalised to 50%
  const vector = K.rankChunks(ok, '', { mode: 'vector', topK: 5, queryEmb: query, queryProvider: 'keyword' })
  assert.equal(vector.length, 1)
  assert.equal(vector[0][1], 1)
  assert.equal(K.normalizeMode('keyword'), 'bm25')
  assert.equal(K.normalizeMode(undefined), 'hybrid')
  assert.equal(K.scoreKindOf('bm25'), 'bm25')
  assert.equal(K.scoreKindOf('vector'), 'cosine')
  assert.equal(K.scoreKindOf('hybrid'), 'rrf')
})

// ── chunking ────────────────────────────────────────────────────────────────────────────────────

test('clampChunkParams / chunkText: ported Rust cases (overlap stepping, zero size, empty text)', () => {
  assert.deepEqual(K.clampChunkParams(0, 0), [1, 0])
  assert.deepEqual(K.clampChunkParams(4, 1), [4, 1])
  assert.deepEqual(K.clampChunkParams(4, 99), [4, 3])
  assert.deepEqual(K.clampChunkParams(999999, 10), [20000, 10])
  assert.deepEqual(K.chunkText('abcdefghij', 4, 1), ['abcd', 'defg', 'ghij'])
  assert.deepEqual(K.chunkText('abc', 0, 0), ['a', 'b', 'c'])
  assert.deepEqual(K.chunkText('   ', 500, 50), [])
  assert.deepEqual(K.chunkText('  short text  ', 500, 50), ['short text'])
  assert.deepEqual(K.chunkText('中文中文中文', 2, 0), ['中文', '中文', '中文'])
  // "whole document fits" compares the UTF-8 BYTE length with chunkSize, but slices by code points (Rust original)
  assert.deepEqual(K.chunkText('中文中文', 6, 0), ['中文中文'])
  assert.deepEqual(K.chunkText('中文中文', 3, 0), ['中文中', '文'])
})

// ── embedding codec + cosine ────────────────────────────────────────────────────────────────────

test('f32le-b64 codec round-trips and cosineSimilarity matches the Rust contract', () => {
  const vec = new Float32Array([0.5, -1.25, 3.5, 0])
  const stored = K.encodeStoredEmbedding(vec, 'keyword')
  assert.equal(stored.encoding, 'f32le-b64')
  assert.equal(stored.dim, 4)
  assert.equal(stored.provider, 'keyword')
  assert.equal(stored.data, Buffer.from(new Uint8Array(vec.buffer)).toString('base64'))
  const back = K.decodeStoredEmbedding(stored)
  assert.deepEqual([...back], [...vec])
  assert.equal(K.decodeStoredEmbedding({ encoding: 'other', dim: 4, provider: 'x', data: 'AAAA' }), null)
  assert.equal(K.decodeStoredEmbedding(null), null)
  // trailing partial bytes are ignored (Rust chunks_exact(4))
  assert.equal(K.decodeEmbeddingBytes(new Uint8Array([0, 0, 128, 63, 7])).length, 1)

  assert.equal(K.cosineSimilarity([1, 0], [1, 0]), 1)
  assert.equal(K.cosineSimilarity([1, 0], [0, 1]), 0)
  assert.equal(K.cosineSimilarity([1, 2], [1, 2, 3]), null)
  assert.equal(K.cosineSimilarity([], []), null)
  assert.equal(K.cosineSimilarity([0, 0], [1, 0]), 0)
})

// ── OpenAI-compatible embedding provider (loopback stub only; no external network) ──────────────

function startStub(handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res))
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, baseURL: `http://127.0.0.1:${server.address().port}/v1` }))
  })
}

test('parseEmbeddingResponse: strict (missing/empty/non-numeric/dimension mismatch all throw)', () => {
  assert.deepEqual(K.parseEmbeddingResponse({ data: [{ embedding: [0.5, 1] }] }, 2), [0.5, 1])
  assert.throws(() => K.parseEmbeddingResponse({ data: [] }, undefined), /no data\[0\]\.embedding/)
  assert.throws(() => K.parseEmbeddingResponse({ data: [{ embedding: [] }] }, undefined), /empty embedding/)
  assert.throws(() => K.parseEmbeddingResponse({ data: [{ embedding: [0.1, 'oops'] }] }, undefined), /non-numeric/)
  assert.throws(() => K.parseEmbeddingResponse({ data: [{ embedding: [0.1, 0.2] }] }, 1536), /dimension 2, expected 1536/)
  assert.equal(K.expectedEmbeddingDim('text-embedding-3-small'), 1536)
  assert.equal(K.expectedEmbeddingDim('text-embedding-3-large'), 3072)
  assert.equal(K.expectedEmbeddingDim('custom-model'), undefined)
  assert.equal(K.embeddingsEndpoint('http://127.0.0.1:1/v1/'), 'http://127.0.0.1:1/v1/embeddings')
  assert.equal(K.embeddingsEndpoint('http://127.0.0.1:1/v1/embeddings'), 'http://127.0.0.1:1/v1/embeddings')
})

test('requestOpenAiEmbedding: sends model+input+bearer, retries 429 with backoff, surfaces 4xx without retry', async () => {
  const calls = []
  let mode = 'retry-then-ok'
  const stub = await startStub((req, body, res) => {
    calls.push({ url: req.url, auth: req.headers.authorization ?? null, body: JSON.parse(body) })
    if (mode === 'retry-then-ok' && calls.length < 3) {
      res.writeHead(429, { 'content-type': 'application/json' })
      res.end('{"error":"rate limited"}')
      return
    }
    if (mode === 'bad-request') {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end('{"error":"bad key"}')
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ embedding: [0.25, -0.5, 0.75] }] }))
  })
  try {
    const vec = await K.requestOpenAiEmbedding('hello', { baseURL: stub.baseURL, model: 'custom-3d', apiKey: 'sk-test-canary', retryBaseMs: 1 })
    assert.deepEqual([...vec], [0.25, -0.5, 0.75])
    assert.equal(calls.length, 3)
    assert.equal(calls[0].url, '/v1/embeddings')
    assert.equal(calls[0].auth, 'Bearer sk-test-canary')
    assert.deepEqual(calls[0].body, { model: 'custom-3d', input: 'hello' })

    calls.length = 0
    mode = 'bad-request'
    await assert.rejects(() => K.requestOpenAiEmbedding('x', { baseURL: stub.baseURL, model: 'custom-3d', retryBaseMs: 1 }), /embedding API error 401/)
    assert.equal(calls.length, 1, '401 must not be retried')
    assert.equal(calls[0].auth, null, 'no credentialRef -> unauthenticated local endpoint')
  } finally {
    stub.server.close()
  }
})

test('embedText: keyword needs no credential; openai resolves the vault ref and never echoes the key in errors', async () => {
  const keyword = await K.embedText('hello world', { provider: 'keyword' })
  assert.equal(keyword.provider, 'keyword')
  assert.equal(keyword.dim, 256)
  assert.deepEqual(keyword.vector, K.keywordEmbed('hello world'))

  const stub = await startStub((req, _body, res) => {
    if (req.headers.authorization !== 'Bearer resolved-from-vault') {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end('{"error":"unauthorized"}')
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ embedding: [1, 0, 0, 0] }] }))
  })
  try {
    const resolved = []
    const ok = await K.embedText('q', { provider: 'openai-compatible', baseURL: stub.baseURL, model: 'custom-4d', credentialRef: 'MYCHAT_SETTING_EMBED_KEY', retryBaseMs: 1 }, async (ref) => {
      resolved.push(ref)
      return 'resolved-from-vault'
    })
    assert.equal(ok.provider, 'openai')
    assert.equal(ok.dim, 4)
    assert.deepEqual(resolved, ['MYCHAT_SETTING_EMBED_KEY'])

    // unresolved credential → embed-failed style error before any network call, without leaking a value
    await assert.rejects(() => K.embedText('q', { provider: 'openai', baseURL: stub.baseURL, model: 'custom-4d', credentialRef: 'MYCHAT_SETTING_EMBED_KEY', retryBaseMs: 1 }, async () => undefined), /MYCHAT_SETTING_EMBED_KEY is not configured/)
    assert.throws(() => K.normalizeProviderName('bogus'), /unsupported embedding provider/)
    assert.equal(K.normalizeProviderName('openai-compatible'), 'openai')
  } finally {
    stub.server.close()
  }
})

// ── keys + chunk-14.5 conversion helpers ────────────────────────────────────────────────────────

test('keys: k() escapes like the migration converter; doc id and conv_kb key are stable', () => {
  assert.equal(K.k('bigdoc.txt#0'), 'bigdoc_002Etxt_00230')
  assert.equal(K.k('a_b'), 'a_005Fb')
  assert.equal(K.k('kb-both'), 'kb-both')
  assert.equal(K.k('mc-work-conv-1'), 'mc-work-conv-1')
  assert.equal(K.docIdFor('kb', 'guide.md'), 'kb__guide_002Emd')
  assert.equal(K.convKbKey('session-1234-abcd'), 'session-1234-abcd')
  assert.match(K.k('中文 name/x'), /^[a-zA-Z0-9_-]+$/)
})

// ── agent/pre-step injection rendering (FR-AGENT-3: <= 8 KiB per injection) ──────────────────────

function hit(id, content, score = 0.9, kb = '知识库', file = 'doc.md') {
  return { chunk_id: id, content, score, score_kind: 'rrf', kb_name: kb, kb_id: 'kb1', file_name: file }
}

test('renderKnowledgeContext: stays <= 8192 UTF-8 bytes, never splits a multi-byte character, records included ids', () => {
  assert.equal(K.KNOWLEDGE_INJECTION_MAX_BYTES, 8192)
  assert.deepEqual(K.renderKnowledgeContext([]), { text: '', bytes: 0, truncated: false, chunkIds: [] })

  const small = K.renderKnowledgeContext([hit('c1', '内容一'), hit('c2', '内容二')])
  assert.equal(small.truncated, false)
  assert.deepEqual(small.chunkIds, ['c1', 'c2'])
  assert.equal(small.bytes, Buffer.byteLength(small.text, 'utf8'))
  assert.ok(small.bytes <= 8192)
  assert.ok(small.text.includes('内容一') && small.text.includes('内容二'))
  assert.ok(small.text.includes('知识库') && small.text.includes('doc.md'))

  // 60 CJK chunks of ~600 bytes each: far beyond 8 KiB
  const big = Array.from({ length: 60 }, (_, i) => hit(`c${i}`, `第${i}段：` + '知'.repeat(200)))
  const rendered = K.renderKnowledgeContext(big, 8192)
  assert.equal(rendered.truncated, true)
  assert.ok(rendered.bytes <= 8192, `bytes ${rendered.bytes}`)
  assert.equal(rendered.bytes, Buffer.byteLength(rendered.text, 'utf8'))
  assert.ok(rendered.chunkIds.length >= 1 && rendered.chunkIds.length < 60)
  assert.ok(rendered.text.includes('已截断'))
  assert.ok(!rendered.text.includes('\uFFFD'), 'no split code point')
  assert.deepEqual(rendered.chunkIds, big.slice(0, rendered.chunkIds.length).map((h) => h.chunk_id))

  // custom tiny budget: header alone would not fit → bounded and truncated
  const tiny = K.renderKnowledgeContext([hit('x', 'y'.repeat(100))], 40)
  assert.ok(tiny.bytes <= 40)
  assert.equal(tiny.truncated, true)
  assert.deepEqual(tiny.chunkIds, [])

  // truncateUtf8 respects code-point boundaries (3-byte CJK, 4-byte emoji)
  const cut = K.truncateUtf8('中文😀abc', 10)
  assert.equal(cut.truncated, true)
  assert.ok(cut.bytes <= 10)
  assert.ok(!cut.text.includes('\uFFFD'))
  assert.equal(K.truncateUtf8('abc', 10).truncated, false)
})

test('extractUserQuery: only real user messages count (injected snapshots/notices are ignored)', () => {
  const user = (text, kind = 'user') => ({ id: 'm', role: 'user', content: [{ type: 'text', text }], source: { kind, form: 'snapshot' } })
  assert.equal(K.extractUserQuery([user('第一问'), user('第二问')]), '第二问')
  assert.equal(K.extractUserQuery([user('真正的提问'), user('<system-reminder>ctx</system-reminder>', 'runtime-context')]), '真正的提问')
  assert.equal(K.extractUserQuery([user('   ')]), undefined)
  assert.equal(K.extractUserQuery([]), undefined)
  assert.equal(K.extractUserQuery(undefined), undefined)
  assert.equal(K.extractUserQuery([{ role: 'assistant', content: [{ type: 'text', text: 'a' }], source: { kind: 'model' } }]), undefined)
})

test('buildInjectionRecord: mychat/message-meta v1 envelope with the optional injections list', () => {
  const record = K.buildInjectionRecord({
    sessionId: 'mc-work-c1',
    turn: 2,
    step: 1,
    injections: [{ type: 'knowledge', kbIds: ['kb1'], chunkIds: ['c1'], mode: 'hybrid', bytes: 100, truncated: false }],
  })
  assert.equal(record.v, 1)
  assert.equal(record.kind, 'injections')
  assert.equal(record.sessionId, 'mc-work-c1')
  assert.equal(record.turn, 2)
  assert.equal(record.step, 1)
  assert.deepEqual(record.injections, [{ type: 'knowledge', kbIds: ['kb1'], chunkIds: ['c1'], mode: 'hybrid', bytes: 100, truncated: false }])
  assert.equal(K.INJECTION_RECORD_TYPE, 'plugin:mychat/message-meta')
  assert.equal(K.INJECTION_SOURCE_KIND, 'knowledge')
})

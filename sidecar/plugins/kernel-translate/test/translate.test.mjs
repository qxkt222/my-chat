// @mychat/kernel-translate unit tests: chunking, engine request/response specs (Google/DeepL/Libre/local),
// URL normalization, retry policy, bounded pool, config model and the retrying transport (stub fetch).
// Pure entry only — run `node sidecar/build.mjs kernel-translate` first (lib/pure.js is a build artifact).
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PURE = path.join(HERE, '..', 'lib', 'pure.js')
const skip = existsSync(PURE) ? false : 'lib/pure.js missing (run `node sidecar/build.mjs kernel-translate`)'
const P = skip ? null : await import(pathToFileURL(PURE).href)

test('chunkText: newline normalization, blank input, byte-budget aggregation and blank-line join', { skip }, () => {
  assert.deepEqual(P.chunkText('   \n\r\n  ', 4500), [])
  assert.deepEqual(P.chunkText('hello\r\nworld\rx', 4500), ['hello\nworld\nx'])
  const text = 'para one\n\npara two\n\npara three'
  const chunks = P.chunkText(text, 20)
  assert.ok(chunks.length >= 2)
  for (const chunk of chunks) assert.ok(Buffer.byteLength(chunk, 'utf8') <= 20, `chunk too big: ${JSON.stringify(chunk)}`)
  assert.equal(chunks.join('\n\n').replace(/\n\n/g, ''), 'para onepara twopara three')
  // small paragraphs aggregate into one chunk while they fit
  assert.deepEqual(P.chunkText('a\n\nb\n\nc', 100), ['a\n\nb\n\nc'])
  assert.deepEqual(P.chunkText('abc', 4500), ['abc'])
})

test('hardSplit: never cuts a multi-byte character and respects the byte budget', { skip }, () => {
  const text = '中文测试文本'
  const pieces = P.hardSplit(text, 7) // 3 bytes per CJK char → 2 chars (6 bytes) per piece
  assert.deepEqual(pieces, ['中文', '测试', '文本'])
  assert.equal(pieces.join(''), text)
  const emoji = '😀😀😀' // 4 bytes each
  const split = P.hardSplit(emoji, 8)
  assert.deepEqual(split, ['😀😀', '😀'])
  assert.equal(P.hardSplit('short', 100).length, 1)
  const longPara = '字'.repeat(3000) // 9000 bytes > CHUNK_MAX
  const chunked = P.chunkText(longPara, P.CHUNK_MAX)
  assert.ok(chunked.length >= 2)
  for (const chunk of chunked) assert.ok(Buffer.byteLength(chunk, 'utf8') <= P.CHUNK_MAX)
})

test('URL helpers: normalizeBaseUrl / hasVersionSegment / openaiApiUrl', { skip }, () => {
  assert.equal(P.normalizeBaseUrl('https://api.openai.com/v1/chat/completions'), 'https://api.openai.com')
  assert.equal(P.normalizeBaseUrl('http://localhost:11434/v1/'), 'http://localhost:11434')
  assert.equal(P.normalizeBaseUrl('https://host/v1beta/openai/'), 'https://host/v1beta/openai')
  assert.equal(P.normalizeBaseUrl('  http://127.0.0.1:8080/v1  '), 'http://127.0.0.1:8080')
  assert.equal(P.openaiApiUrl('http://localhost:11434', 'chat/completions'), 'http://localhost:11434/v1/chat/completions')
  assert.equal(P.openaiApiUrl('http://localhost:11434/v1', 'models'), 'http://localhost:11434/v1/models')
  assert.equal(P.openaiApiUrl('https://host/v1beta/openai', 'models'), 'https://host/v1beta/openai/models')
  assert.equal(P.hasVersionSegment('https://host/v1beta/openai'), true)
  assert.equal(P.hasVersionSegment('https://host/api'), false)
  assert.equal(P.truncateForError(`  ${'z'.repeat(305)}  `), `${'z'.repeat(300)}…`)
})

test('google engine: POST form request and translate_a response parsing', { skip }, () => {
  const req = P.buildGoogleRequest('hello world', 'zh-CN')
  assert.equal(req.method, 'POST')
  assert.equal(req.url, P.GOOGLE_TRANSLATE_URL)
  const params = new URLSearchParams(req.body)
  assert.equal(params.get('client'), 'gtx')
  assert.equal(params.get('sl'), 'auto')
  assert.equal(params.get('tl'), 'zh-CN')
  assert.equal(params.get('dt'), 't')
  assert.equal(params.get('q'), 'hello world')
  assert.equal(P.parseGoogleResponse(JSON.stringify([[['你好', 'hello', null], ['世界', 'world']], null, 'en'])), '你好世界')
  assert.equal(P.parseGoogleResponse('[[["only"]],null]'), 'only')
  assert.equal(P.parseGoogleResponse('{}'), '')
  assert.throws(() => P.parseGoogleResponse('not-json'), /解析失败/)
})

test('deepl engine: free vs pro host by :fx key suffix, auth header and response parsing', { skip }, () => {
  const free = P.buildDeeplRequest('hi', 'DE', 'abc:fx')
  assert.equal(free.url, 'https://api-free.deepl.com/v2/translate')
  assert.equal(free.headers.Authorization, 'DeepL-Auth-Key abc:fx')
  assert.deepEqual(JSON.parse(free.body), { text: ['hi'], target_lang: 'DE' })
  assert.equal(P.buildDeeplRequest('hi', 'DE', 'pro-key').url, 'https://api.deepl.com/v2/translate')
  assert.throws(() => P.buildDeeplRequest('hi', 'DE', '   '), /未配置 DeepL API Key/)
  assert.equal(P.parseDeeplResponse(JSON.stringify({ translations: [{ text: 'Hallo' }] })), 'Hallo')
  assert.throws(() => P.parseDeeplResponse(JSON.stringify({ translations: [] })), /DeepL 响应无译文/)
  assert.throws(() => P.parseDeeplResponse('bad'), /解析失败/)
})

test('libre engine: JSON request, URL required, error field and missing translation', { skip }, () => {
  const req = P.buildLibreRequest('bonjour', 'en', ' http://127.0.0.1:5000/ ')
  assert.equal(req.url, 'http://127.0.0.1:5000/translate')
  assert.deepEqual(JSON.parse(req.body), { q: 'bonjour', source: 'auto', target: 'en', format: 'text' })
  assert.throws(() => P.buildLibreRequest('x', 'en', '  '), /未配置 LibreTranslate 服务地址/)
  assert.equal(P.parseLibreResponse(JSON.stringify({ translatedText: 'hello' })), 'hello')
  assert.throws(() => P.parseLibreResponse(JSON.stringify({ error: 'slow down' })), /LibreTranslate: slow down/)
  assert.throws(() => P.parseLibreResponse('{}'), /LibreTranslate 响应无译文/)
})

test('local engine: system prompt, request body, timeout clamp, URL and response parsing', { skip }, () => {
  assert.equal(P.localSystemPrompt('', 'ja'), "You are a professional translator. Translate the user's text into ja. Output only the translation, without explanations or commentary.")
  assert.equal(P.localSystemPrompt('  custom prompt  ', 'ja'), 'custom prompt')
  const body = P.buildLocalBody({ model: ' qwen ', temperature: 0.2, systemPrompt: '' }, 'fr', 'hi')
  assert.equal(body.model, 'qwen')
  assert.equal(body.temperature, 0.2)
  assert.equal(body.stream, false)
  assert.equal(body.messages[0].role, 'system')
  assert.ok(body.messages[0].content.includes('into fr'))
  assert.equal(body.messages[1].content, 'hi')
  assert.equal(P.localTimeoutSecs(0), 120)
  assert.equal(P.localTimeoutSecs(undefined), 120)
  assert.equal(P.localTimeoutSecs(3), 5)
  assert.equal(P.localTimeoutSecs(9999), 600)
  assert.equal(P.localTimeoutSecs(90), 90)
  const req = P.buildLocalRequest({ baseUrl: 'http://127.0.0.1:8143/v1', apiKey: 'k', model: 'm' }, 'zh', 'text')
  assert.equal(req.url, 'http://127.0.0.1:8143/v1/chat/completions')
  assert.equal(req.headers.Authorization, 'Bearer k')
  const noKey = P.buildLocalRequest({ baseUrl: 'http://localhost:11434', model: 'm' }, 'zh', 'text')
  assert.equal(noKey.url, 'http://localhost:11434/v1/chat/completions')
  assert.equal(noKey.headers.Authorization, undefined)
  assert.throws(() => P.buildLocalRequest({ baseUrl: '', model: 'm' }, 'zh', 't'), /未配置本地模型服务地址/)
  assert.throws(() => P.buildLocalRequest({ baseUrl: 'http://x', model: ' ' }, 'zh', 't'), /未配置本地模型名称/)
  assert.equal(P.parseLocalResponse(JSON.stringify({ choices: [{ message: { content: '你好' } }] })), '你好')
  assert.throws(() => P.parseLocalResponse(JSON.stringify({ choices: [] })), /本地翻译响应无 content/)
  assert.deepEqual(P.parseModelsResponse(JSON.stringify({ data: [{ id: 'a' }, { id: 3 }, { id: 'b' }] })), ['a', 'b'])
  assert.deepEqual(P.parseModelsResponse('{}'), [])
})

test('retry policy: retryable statuses, exponential delays and retryAsync stop conditions', { skip }, async () => {
  assert.equal(P.isRetryableStatus(429), true)
  assert.equal(P.isRetryableStatus(500), true)
  assert.equal(P.isRetryableStatus(503), true)
  assert.equal(P.isRetryableStatus(400), false)
  assert.equal(P.isRetryableStatus(404), false)
  assert.equal(P.retryDelayMs(0), 400)
  assert.equal(P.retryDelayMs(1), 800)
  assert.equal(P.retryDelayMs(2, 100), 400)
  const sleeps = []
  let attempts = 0
  const value = await P.retryAsync(
    async () => {
      attempts += 1
      if (attempts < 3) throw P.retryFailure(`flaky ${attempts}`, true)
      return 'ok'
    },
    { sleep: async ms => { sleeps.push(ms) } },
  )
  assert.equal(value, 'ok')
  assert.equal(attempts, 3)
  assert.deepEqual(sleeps, [400, 800])

  let nonRetryAttempts = 0
  await assert.rejects(
    () => P.retryAsync(async () => { nonRetryAttempts += 1; throw P.retryFailure('bad key', false) }, { sleep: async () => {} }),
    /bad key/,
  )
  assert.equal(nonRetryAttempts, 1)

  let exhausted = 0
  await assert.rejects(
    () => P.retryAsync(async () => { exhausted += 1; throw P.retryFailure('still 503', true) }, { maxAttempts: 2, sleep: async () => {} }),
    /still 503/,
  )
  assert.equal(exhausted, 2)

  // plain (untagged) errors are never retried
  let plain = 0
  await assert.rejects(() => P.retryAsync(async () => { plain += 1; throw new Error('native') }, { sleep: async () => {} }), /native/)
  assert.equal(plain, 1)
})

test('runPool: bounded concurrency, input order preserved, first error propagates', { skip }, async () => {
  let inFlight = 0
  let peak = 0
  const items = [30, 5, 20, 1, 10, 2, 15]
  const results = await P.runPool(items, 3, async item => {
    inFlight += 1
    peak = Math.max(peak, inFlight)
    await new Promise(resolve => setTimeout(resolve, item))
    inFlight -= 1
    return item * 2
  })
  assert.deepEqual(results, [60, 10, 40, 2, 20, 4, 30])
  assert.ok(peak <= 3, `peak ${peak} > 3`)
  assert.ok(peak >= 2, `expected some concurrency, peak ${peak}`)
  await assert.rejects(
    () => P.runPool([1, 2, 3, 4], 2, async item => { if (item === 2) throw new Error('boom 2'); return item }),
    /boom 2/,
  )
  assert.equal(P.joinTranslatedChunks(['a', 'b', 'c']), 'a\n\nb\n\nc')
  assert.deepEqual(await P.runPool([], 3, async x => x), [])
})

test('config: defaults, tolerant parse, patch validation and vault refs', { skip }, () => {
  assert.deepEqual(P.configFromSettings(() => undefined), {
    engine: 'google',
    libreUrl: '',
    proxyUrl: '',
    localBaseUrl: '',
    localModel: '',
    localSystemPrompt: '',
    localTemperature: 0.3,
    localTimeoutSecs: 120,
  })
  const map = {
    translate_engine: 'local',
    libre_url: 'http://localhost:5000',
    translate_proxy: 'http://127.0.0.1:7890',
    translate_local_url: 'http://127.0.0.1:11434/v1',
    translate_local_model: 'qwen2.5',
    translate_local_prompt: 'Translate to {target}',
    translate_local_temperature: '0.7',
    translate_local_timeout: '45',
  }
  const parsed = P.configFromSettings(k => map[k])
  assert.equal(parsed.engine, 'local')
  assert.equal(parsed.localModel, 'qwen2.5')
  assert.equal(parsed.localTemperature, 0.7)
  assert.equal(parsed.localTimeoutSecs, 45)
  const bad = P.configFromSettings(k => ({ translate_engine: 'bogus', libre_url: 'ftp://x', translate_local_temperature: '9', translate_local_timeout: '3' })[k])
  assert.equal(bad.engine, 'google')
  assert.equal(bad.libreUrl, '')
  assert.equal(bad.localTemperature, 0.3)
  assert.equal(bad.localTimeoutSecs, 120)

  const current = P.configFromSettings(() => undefined)
  const { config, writes } = P.applyTranslateConfigPatch(current, { engine: 'libre', libreUrl: 'http://127.0.0.1:5000', localModel: 'm', localTimeoutSecs: 30 })
  assert.equal(config.engine, 'libre')
  assert.deepEqual(writes, {
    translate_engine: 'libre',
    libre_url: 'http://127.0.0.1:5000',
    translate_local_model: 'm',
    translate_local_timeout: '30',
  })
  assert.deepEqual(P.applyTranslateConfigPatch(current, {}).writes, {})
  assert.throws(() => P.applyTranslateConfigPatch(current, { engine: 'bing' }), /不支持的翻译引擎/)
  assert.throws(() => P.applyTranslateConfigPatch(current, { localTemperature: 3 }), /localTemperature/)
  assert.throws(() => P.applyTranslateConfigPatch(current, { localTimeoutSecs: 2 }), /localTimeoutSecs/)
  assert.throws(() => P.applyTranslateConfigPatch(current, { proxyUrl: 'socks5://x' }), /proxyUrl/)
  assert.equal(P.TRANSLATE_ENGINE_IDS.length, 5)
  assert.deepEqual(P.TRANSLATE_SECRET_TARGETS.map(t => [t.patchKey, t.ref]), [
    ['deepl_key', 'MYCHAT_SETTING_DEEPL_KEY'],
    ['translate_local_key', 'MYCHAT_SETTING_TRANSLATE_LOCAL_KEY'],
  ])
  assert.equal(P.resolveSecretTarget('translate_local_key').ref, 'MYCHAT_SETTING_TRANSLATE_LOCAL_KEY')
  assert.equal(P.resolveSecretTarget('nope'), null)
})

test('sendRequest: status classification, network errors, body return and oversize responses', { skip }, async () => {
  const mk = (status, body) => ({ status, arrayBuffer: async () => new TextEncoder().encode(body).buffer })
  const seen = []
  const fetchStub = async (url, init) => {
    seen.push({ url, init })
    if (url.includes('/ok')) return mk(200, 'translated')
    if (url.includes('/429')) return mk(429, 'slow')
    if (url.includes('/503')) return mk(503, 'unavailable')
    if (url.includes('/400')) return mk(400, 'bad request')
    if (url.includes('/big')) return mk(200, 'x'.repeat(64))
    if (url.includes('/throw')) throw new Error('ECONNRESET')
    return mk(404, 'nope')
  }
  const req = url => ({ url, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"a":1}' })
  assert.equal(await P.sendRequest(req('https://x/ok'), 'L', { fetchImpl: fetchStub }), 'translated')
  assert.equal(seen[0].init.method, 'POST')
  assert.equal(seen[0].init.body, '{"a":1}')
  await assert.rejects(() => P.sendRequest(req('https://x/429'), 'L', { fetchImpl: fetchStub }), err => err.retryable === true && /HTTP 429/.test(err.message))
  await assert.rejects(() => P.sendRequest(req('https://x/503'), 'L', { fetchImpl: fetchStub }), err => err.retryable === true)
  await assert.rejects(() => P.sendRequest(req('https://x/400'), 'L', { fetchImpl: fetchStub }), err => err.retryable === false && /HTTP 400: bad request/.test(err.message))
  await assert.rejects(() => P.sendRequest(req('https://x/big'), 'L', { fetchImpl: fetchStub, maxBytes: 16 }), err => err.retryable === false && /响应体过大/.test(err.message))
  await assert.rejects(() => P.sendRequest(req('https://x/throw'), 'L', { fetchImpl: fetchStub }), err => err.retryable === true && /ECONNRESET/.test(err.message))
  // GET probe request carries no body
  const seenGet = []
  await P.sendRequest({ url: 'https://x/ok', method: 'GET', headers: { Accept: 'application/json' } }, 'L', { fetchImpl: async (url, init) => { seenGet.push(init); return mk(200, '{}') } })
  assert.equal(seenGet[0].method, 'GET')
  assert.equal('body' in seenGet[0], false)
})

// @mychat/kernel-llm-template unit tests: ApiTemplate renderer + SSE parser parity with the 0.5.0
// Rust implementation, template model-id codec, and the TemplateAdapter stream contract (fake fetch).
import test from 'node:test'
import assert from 'node:assert/strict'
import { dshModulesAvailable, importFile, makeHarness } from './_harness.mjs'

const skip = dshModulesAvailable() ? false : 'assembled kernel missing (run `node scripts/assemble-kernel.mjs`)'
const harness = skip ? null : makeHarness(['kernel-llm-template'])
const T = harness ? await importFile(harness.internal) : null
const MOD = harness ? await importFile(harness.lib) : null
const { TemplateAdapter } = MOD ?? {}
test.after(() => harness?.cleanup())

const OPENAI_TPL = {
  id: 'adp-simple-1', name: '我的中转站', mode: 'simple', api_url: 'https://relay.example.invalid/v1',
  request_method: 'POST', request_headers: { 'Content-Type': 'application/json', Authorization: 'Bearer {{api_key}}' },
  sse_enabled: true, sse_data_prefix: 'data: ', sse_done_marker: '[DONE]', sse_content_path: 'choices[0].delta.content',
  response_content_path: 'choices[0].message.content',
  request_body_template: '{"model":"{{model}}","messages":{{messages}},"stream":true,"temperature":{{temperature}},"max_tokens":{{max_tokens}}}',
}
const ADVANCED_TPL = {
  id: 'adp-advanced-2', name: '高级模板', mode: 'advanced', api_url: 'https://adv.example.invalid/api/chat',
  request_method: 'POST', request_headers: { 'Content-Type': 'application/json', 'x-api-key': '{{api_key}}' },
  request_body_template: '{"input":{"messages":[{"role":"{{role}}","content":"{{content}}"}],"system":"{{system_prompt}}"},"model":"{{model}}"}',
  sse_enabled: false, sse_data_prefix: '', sse_done_marker: '', sse_content_path: '', response_content_path: 'output.text',
}

function sseStream(text) {
  const encoder = new TextEncoder()
  const chunks = typeof text === 'string' ? [encoder.encode(text)] : text.map(part => encoder.encode(part))
  let index = 0
  return new ReadableStream({
    pull(controller) {
      if (index < chunks.length) controller.enqueue(chunks[index++])
      else controller.close()
    },
  })
}
const sseResponse = (parts, status = 200) => ({ ok: status >= 200 && status < 300, status, headers: new Headers({ 'content-type': 'text/event-stream' }), body: sseStream(parts), text: async () => parts.join('') })
const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
const collect = async (iterable) => { const out = []; for await (const chunk of iterable) out.push(chunk); return out }

// ── pure helpers ───────────────────────────────────────────────────────────

test('template model id codec: tpl/<encoded adapter>/<model> round-trips models containing slashes', { skip }, () => {
  const id = T.encodeTemplateModelId('adp-simple-1', 'deepseek-ai/DeepSeek-V3')
  assert.equal(id, 'tpl/adp-simple-1/deepseek-ai/DeepSeek-V3')
  assert.deepEqual(T.decodeTemplateModelId(id), { adapterId: 'adp-simple-1', model: 'deepseek-ai/DeepSeek-V3' })
  const unicode = T.encodeTemplateModelId('adp-中文%3', '模型')
  assert.deepEqual(T.decodeTemplateModelId(unicode), { adapterId: 'adp-中文%3', model: '模型' })
  assert.equal(T.decodeTemplateModelId('gpt-4o'), undefined)
  assert.equal(T.decodeTemplateModelId('tpl/onlyadapter'), undefined)
  assert.equal(T.decodeTemplateModelId('tpl//model'), undefined)
  assert.equal(T.decodeTemplateModelId('tpl/adp/'), undefined)
  assert.equal(T.decodeTemplateModelId(42), undefined)
})

test('renderTemplateBody replaces all legacy variables with JSON-safe values', { skip }, () => {
  const body = T.renderTemplateBody(OPENAI_TPL.request_body_template, {
    model: 'stub-"model"', messages: [{ role: 'user', content: 'hi "there"' }, { role: 'assistant', content: 'ok' }],
    temperature: 0.7, apiKey: 'sk-a"b', systemPrompt: 'line1\n"quoted"', maxTokens: 512,
  })
  const parsed = JSON.parse(body)
  assert.equal(parsed.model, 'stub-"model"')
  assert.deepEqual(parsed.messages, [{ role: 'user', content: 'hi "there"' }, { role: 'assistant', content: 'ok' }])
  assert.equal(parsed.temperature, 0.7)
  assert.equal(parsed.max_tokens, 512)
  assert.equal(parsed.stream, true)
  const adv = T.renderTemplateBody(ADVANCED_TPL.request_body_template, { model: 'm', messages: [], temperature: 0.7, apiKey: 'k', systemPrompt: 'SYS', maxTokens: 0 })
  assert.equal(JSON.parse(adv).input.system, 'SYS')
  assert.equal(T.renderTemplateBody('{{knowledge_context}}', { model: 'm', messages: [], temperature: 0.7, apiKey: '', systemPrompt: '', maxTokens: 0 }), '""')
  // bare (unquoted) placeholders render exactly like the Rust renderer
  const bare = T.renderTemplateBody('{"model": {{model}}, "messages": {{messages}}, "temperature": {{temperature}}, "api_key": {{api_key}}, "system": {{system_prompt}}, "n": {{max_tokens}}, "k": {{knowledge_context}}}', { model: 'gpt', messages: [{ role: 'user', content: 'x' }], temperature: 1, apiKey: 'K', systemPrompt: 'S', maxTokens: 64 })
  assert.deepEqual(JSON.parse(bare), { model: 'gpt', messages: [{ role: 'user', content: 'x' }], temperature: 1, api_key: 'K', system: 'S', n: 64, k: '' })
  // quoted numeric placeholders stay valid JSON numbers
  assert.deepEqual(JSON.parse(T.renderTemplateBody('{"temperature": "{{temperature}}", "max_tokens": "{{max_tokens}}"}', { model: 'm', messages: [], temperature: 0.5, apiKey: '', systemPrompt: '', maxTokens: 32 })), { temperature: 0.5, max_tokens: 32 })
})

test('renderTemplateHeaders substitutes every {{api_key}} occurrence', { skip }, () => {
  assert.deepEqual(T.renderTemplateHeaders({ Authorization: 'Bearer {{api_key}}', 'x-dup': '{{api_key}}/{{api_key}}', 'Content-Type': 'application/json' }, 'KEY123'), { Authorization: 'Bearer KEY123', 'x-dup': 'KEY123/KEY123', 'Content-Type': 'application/json' })
  assert.deepEqual(T.renderTemplateHeaders(undefined, 'K'), {})
})

test('splitJsonPath / extractPath mirror the Rust path walker', { skip }, () => {
  assert.deepEqual(T.splitJsonPath('$.choices[0].delta.content'), ['choices', '0', 'delta', 'content'])
  assert.deepEqual(T.splitJsonPath('choices[0].delta.content'), ['choices', '0', 'delta', 'content'])
  assert.deepEqual(T.splitJsonPath('$.delta.message.content.text'), ['delta', 'message', 'content', 'text'])
  assert.deepEqual(T.splitJsonPath('$'), [])
  assert.deepEqual(T.splitJsonPath(''), [])
  const doc = { choices: [{ delta: { content: '你好' } }], output: { text: 'ok' }, arr: ['x', 'y'] }
  assert.equal(T.extractPath(doc, T.splitJsonPath('$.choices[0].delta.content')), '你好')
  assert.equal(T.extractPath(doc, ['arr', '1']), 'y')
  assert.equal(T.extractPath(doc, ['arr', '9']), undefined)
  assert.equal(T.extractPath(doc, ['arr', 'x']), undefined)
  assert.equal(T.extractPath(doc, ['missing', 'deep']), undefined)
  assert.equal(T.extractPath('scalar', ['a']), undefined)
})

test('stripDataPrefix accepts both "data: " and the spaceless "data:" SSE spelling', { skip }, () => {
  assert.equal(T.stripDataPrefix('data: ', 'data: {"a":1}'), '{"a":1}')
  assert.equal(T.stripDataPrefix('data: ', 'data:{"a":1}'), '{"a":1}')
  assert.equal(T.stripDataPrefix('data: ', 'data:   {"a":1}'), '  {"a":1}', 'literal prefix match keeps the extra spaces (Rust strip_prefix parity)')
  assert.equal(T.stripDataPrefix('DATA|', 'DATA|{"a":1}'), '{"a":1}')
  assert.equal(T.stripDataPrefix('DATA|', 'data: {"a":1}'), 'data: {"a":1}')
  assert.equal(T.stripDataPrefix('', 'raw line'), 'raw line')
})

test('parseSseLine: deltas, done marker, comments, in-stream errors, custom prefix/path', { skip }, () => {
  const cfg = T.sseConfigFromTemplate(OPENAI_TPL)
  assert.deepEqual(cfg, { dataPrefix: 'data: ', doneMarker: '[DONE]', contentPath: ['choices', '0', 'delta', 'content'] })
  assert.deepEqual(T.parseSseLine(cfg, 'data: {"choices":[{"delta":{"content":"你好"}}]}'), { type: 'delta', content: '你好' })
  assert.deepEqual(T.parseSseLine(cfg, 'data: {"choices":[{"delta":{}}]}'), { type: 'delta', content: '' })
  assert.deepEqual(T.parseSseLine(cfg, 'data: [DONE]'), { type: 'done' })
  assert.deepEqual(T.parseSseLine(cfg, ': keepalive'), { type: 'none' })
  assert.deepEqual(T.parseSseLine(cfg, ''), { type: 'none' })
  assert.deepEqual(T.parseSseLine(cfg, 'data: not-json'), { type: 'none' })
  assert.deepEqual(T.parseSseLine(cfg, 'data: {"error":{"message":"boom","type":"x"}}'), { type: 'error', message: '流内错误: boom' })
  assert.deepEqual(T.parseSseLine(cfg, 'data: {"error":"rate limited"}'), { type: 'error', message: '流内错误: rate limited' })
  assert.deepEqual(T.parseSseLine(cfg, 'data: {"error":null,"choices":[{"delta":{"content":"ok"}}]}'), { type: 'delta', content: 'ok' })
  // a JSON payload whose text contains the done marker is still parsed as JSON, not as done
  assert.deepEqual(T.parseSseLine(cfg, 'data: {"choices":[{"delta":{"content":"[DONE]"}}]}'), { type: 'delta', content: '[DONE]' })
  const custom = { dataPrefix: 'DATA|', doneMarker: 'END', contentPath: ['result', 'text'] }
  assert.deepEqual(T.parseSseLine(custom, 'DATA|{"result":{"text":"ok"}}'), { type: 'delta', content: 'ok' })
  assert.deepEqual(T.parseSseLine(custom, 'DATA|END'), { type: 'done' })
  const arrayPath = { dataPrefix: 'data: ', doneMarker: '[DONE]', contentPath: ['a', '1'] }
  assert.deepEqual(T.parseSseLine(arrayPath, 'data: {"a":["x","y"]}'), { type: 'delta', content: 'y' })
})

test('topLevelErrorMessage: only non-empty error values count', { skip }, () => {
  assert.equal(T.topLevelErrorMessage({ error: null }), undefined)
  assert.equal(T.topLevelErrorMessage({ error: '' }), undefined)
  assert.equal(T.topLevelErrorMessage({ error: { message: '  ' } }), undefined)
  assert.equal(T.topLevelErrorMessage({ error: {} }), undefined)
  assert.equal(T.topLevelErrorMessage({ error: { code: 500 } }), '流内错误: {"code":500}')
  assert.equal(T.topLevelErrorMessage({ error: 42 }), undefined)
  assert.equal(T.topLevelErrorMessage({}), undefined)
  assert.equal(T.topLevelErrorMessage(null), undefined)
})

test('classifyHttpStatus / clipText / withQueryParams', { skip }, () => {
  assert.equal(T.classifyHttpStatus(401), 'AUTH')
  assert.equal(T.classifyHttpStatus(403), 'AUTH')
  assert.equal(T.classifyHttpStatus(429), 'RATE_LIMIT')
  assert.equal(T.classifyHttpStatus(408), 'TIMEOUT')
  assert.equal(T.classifyHttpStatus(500), 'SERVER')
  assert.equal(T.classifyHttpStatus(404), 'INVALID_REQUEST')
  assert.equal(T.clipText('x'.repeat(3000), 2048).length, 2049)
  assert.equal(T.clipText('short'), 'short')
  assert.equal(T.withQueryParams('https://x.invalid/chat', '{"model":"m","n":2}'), 'https://x.invalid/chat?model=m&n=2')
  assert.equal(T.withQueryParams('https://x.invalid/chat?a=1', '{"b":"c"}'), 'https://x.invalid/chat?a=1&b=c')
  assert.equal(T.withQueryParams('https://x.invalid/chat', 'not json'), 'https://x.invalid/chat')
})

test('mapMessagesForTemplate: leading system joins systemPrompt; mid system → reminder; tool degrades to user', { skip }, () => {
  const mapped = T.mapMessagesForTemplate({
    system: 'TOP',
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'SYS1' }, { type: 'image', data: 'x' }] },
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'hi' }, { type: 'reasoning', text: 'hidden' }] },
      { role: 'developer', content: [{ type: 'text', text: 'DEV' }] },
      { role: 'system', content: [{ type: 'text', text: 'mid </system-reminder>' }] },
      { role: 'tool', content: [{ type: 'text', text: 'result' }] },
    ],
  })
  assert.equal(mapped.systemPrompt, 'TOP\n\nSYS1\n\nDEV')
  assert.deepEqual(mapped.messages, [
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'hi' },
    { role: 'user', content: '<system-reminder>\nmid <\\/system-reminder>\n</system-reminder>' },
    { role: 'user', content: 'result' },
  ])
  assert.equal(T.textOfContent('plain'), 'plain')
  assert.equal(T.textOfContent([{ type: 'text', text: 'a' }, { type: 'tool-call' }, { type: 'text', text: 'b' }]), 'ab')
})

// ── TemplateAdapter over a fake fetch ──────────────────────────────────────

function makeAdapter(options = {}) {
  const calls = []
  const adapters = options.adapters ?? [
    { key: 'adp-simple-1', adapterId: 'adp-simple-1', record: { id: 'adp-simple-1', name: '我的中转站', template: OPENAI_TPL }, credentialRef: 'MYCHAT_TPL_ADP_SIMPLE_1' },
    { key: 'adp-advanced-2', adapterId: 'adp-advanced-2', record: { id: 'adp-advanced-2', name: '高级模板', template: ADVANCED_TPL }, credentialRef: 'MYCHAT_TPL_ADP_ADVANCED_2' },
  ]
  const adapter = new TemplateAdapter({
    listAdapters: () => adapters,
    listLegacyModels: () => options.legacyModels ?? [{ provider: 'adp-simple-1', model: 'relay-a' }, { provider: 'adp-simple-1', model: 'deepseek-ai/Relay-B' }, { provider: 'other', model: 'x' }],
    resolveCredential: async (ref) => (options.keys ?? { MYCHAT_TPL_ADP_SIMPLE_1: 'sk-vault-canary' })[ref],
    fetchImpl: async (url, init) => { calls.push({ url, init }); return options.respond(url, init) },
  })
  return { adapter, calls }
}
const promptOptions = (model, extra = {}) => ({ provider: 'mychat-llm-template', model, system: 'SYS', messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }], temperature: 0.2, maxTokens: 128, ...extra })

test('TemplateAdapter.providerInfo/listModels/resolveModel', { skip }, async () => {
  const { adapter } = makeAdapter()
  assert.equal(adapter.providerInfo('mychat-llm-template').id, 'mychat-llm-template')
  const models = await adapter.listModels('mychat-llm-template')
  assert.deepEqual(models.map(m => m.id), ['tpl/adp-simple-1/relay-a', 'tpl/adp-simple-1/deepseek-ai/Relay-B'])
  assert.deepEqual(await adapter.listModels('openai'), [])
  const info = await adapter.resolveModel('mychat-llm-template', 'tpl/adp-simple-1/relay-a')
  assert.equal(info.id, 'tpl/adp-simple-1/relay-a')
  assert.equal(info.provider, 'mychat-llm-template')
  await assert.rejects(() => adapter.resolveModel('mychat-llm-template', 'bad-id'), (e) => e.code === 'UNKNOWN_MODEL')
  await assert.rejects(() => adapter.resolveModel('mychat-llm-template', 'tpl/ghost/m'), (e) => e.code === 'UNKNOWN_MODEL')
})

test('TemplateAdapter.stream (SSE): vault key rendered into headers, deltas assembled, finish stop', { skip }, async () => {
  const { adapter, calls } = makeAdapter({
    respond: () => sseResponse([
      'data: {"choices":[{"delta":{"content":"你"}}]}\n\ndata: {"choices":[{"delta":{"content":"好"',
      '}}]}\n\ndata: [DONE]\n\n',
    ]),
  })
  const chunks = await collect(adapter.stream(promptOptions('tpl/adp-simple-1/relay-a')))
  assert.deepEqual(chunks.map(c => c.type), ['block-start', 'text-delta', 'text-delta', 'block-end', 'usage', 'finish'])
  assert.deepEqual(chunks.filter(c => c.type === 'text-delta').map(c => c.text), ['你', '好'])
  assert.deepEqual(chunks.find(c => c.type === 'block-end').block, { type: 'text', text: '你好' })
  assert.deepEqual(chunks.at(-1).reason, { kind: 'stop' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://relay.example.invalid/v1')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-vault-canary')
  assert.equal(typeof calls[0].init.headers['user-agent'], 'string', 'attribution user-agent present')
  const body = JSON.parse(calls[0].init.body)
  assert.equal(body.model, 'relay-a')
  assert.equal(body.stream, true)
  assert.equal(body.temperature, 0.2)
  assert.equal(body.max_tokens, 128)
  assert.deepEqual(body.messages, [{ role: 'user', content: 'hello' }])
})

test('TemplateAdapter.stream (SSE): in-stream error object rejects with LlmError; empty stream finishes EMPTY_RESPONSE', { skip }, async () => {
  const { adapter } = makeAdapter({ respond: () => sseResponse(['data: {"error":{"message":"gateway exploded"}}\n']) })
  await assert.rejects(() => collect(adapter.stream(promptOptions('tpl/adp-simple-1/relay-a'))), (e) => e.code === 'INVALID_RESPONSE' && e.message.includes('gateway exploded'))
  const empty = makeAdapter({ respond: () => sseResponse(['data: [DONE]\n']) })
  const chunks = await collect(empty.adapter.stream(promptOptions('tpl/adp-simple-1/relay-a')))
  assert.equal(chunks.at(-1).type, 'finish')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'EMPTY_RESPONSE')
  assert.ok(!chunks.some(c => c.type === 'block-end'))
})

test('TemplateAdapter.stream (non-SSE): response_content_path extraction and single-shot chunks', { skip }, async () => {
  const { adapter, calls } = makeAdapter({ respond: () => jsonResponse({ output: { text: '一次性回答' } }) })
  const chunks = await collect(adapter.stream(promptOptions('tpl/adp-advanced-2/m-1')))
  assert.deepEqual(chunks.map(c => c.type), ['block-start', 'text-delta', 'block-end', 'usage', 'finish'])
  assert.deepEqual(chunks.find(c => c.type === 'block-end').block, { type: 'text', text: '一次性回答' })
  assert.equal(calls[0].init.headers['x-api-key'], '', 'adapter without a stored key renders an empty key')
  const body = JSON.parse(calls[0].init.body)
  assert.equal(body.model, 'm-1')
  assert.equal(body.input.system, 'SYS')
})

test('TemplateAdapter.stream: HTTP errors map to harness codes and never echo the key', { skip }, async () => {
  const mk = (status, text) => makeAdapter({ respond: () => new Response(text, { status }) })
  await assert.rejects(() => collect(mk(401, '{"error":"bad key"}').adapter.stream(promptOptions('tpl/adp-simple-1/relay-a'))), (e) => e.code === 'AUTH' && e.message.includes('bad key') && !e.message.includes('sk-vault-canary'))
  await assert.rejects(() => collect(mk(429, 'slow down').adapter.stream(promptOptions('tpl/adp-simple-1/relay-a'))), (e) => e.code === 'RATE_LIMIT')
  await assert.rejects(() => collect(mk(502, 'bad gateway').adapter.stream(promptOptions('tpl/adp-simple-1/relay-a'))), (e) => e.code === 'SERVER')
  await assert.rejects(() => collect(mk(400, 'bad request').adapter.stream(promptOptions('tpl/adp-simple-1/relay-a'))), (e) => e.code === 'INVALID_REQUEST')
  const broken = makeAdapter({ respond: () => new Response('not json at all', { status: 200 }) })
  await assert.rejects(() => collect(broken.adapter.stream(promptOptions('tpl/adp-advanced-2/m'))), (e) => e.code === 'MALFORMED_RESPONSE')
})

test('TemplateAdapter.stream: transport failure, abort, tool-call refusal and unknown adapter', { skip }, async () => {
  const failing = makeAdapter({ respond: () => { throw new TypeError('fetch failed: ECONNREFUSED') } })
  await assert.rejects(() => collect(failing.adapter.stream(promptOptions('tpl/adp-simple-1/relay-a'))), (e) => e.code === 'TRANSPORT' && e.message.includes('ECONNREFUSED'))
  const aborted = new AbortController()
  aborted.abort()
  const aborting = makeAdapter({ respond: (_url, init) => { if (init.signal?.aborted) { const err = new Error('aborted'); err.name = 'AbortError'; throw err } return sseResponse([]) } })
  await assert.rejects(() => collect(aborting.adapter.stream(promptOptions('tpl/adp-simple-1/relay-a', { signal: aborted.signal }))), (e) => e.code === 'ABORTED')
  const { adapter } = makeAdapter()
  // a tool list from the agent loop is ignored (legacy templates have no tool-call channel)
  const toolRun = makeAdapter({ respond: () => jsonResponse({ output: { text: 'tool-ignored' } }) })
  const toolChunks = await collect(toolRun.adapter.stream(promptOptions('tpl/adp-advanced-2/m', { tools: [{ name: 't', description: '', parameters: {} }] })))
  assert.equal(toolChunks.at(-1).reason.kind, 'stop')
  assert.equal(JSON.parse(toolRun.calls[0].init.body).tools, undefined)
  await assert.rejects(() => collect(adapter.stream(promptOptions('tpl/ghost/m'))), (e) => e.code === 'UNKNOWN_MODEL')
  await assert.rejects(() => collect(adapter.stream({ ...promptOptions('tpl/adp-simple-1/relay-a'), provider: 'openai' })), (e) => e.code === 'NO_ADAPTER')
})

test('TemplateAdapter.stream: missing vault key still sends an empty key (legacy behaviour) and multi-key env rotates', { skip }, async () => {
  const { adapter, calls } = makeAdapter({ respond: () => jsonResponse({ output: { text: 'ok' } }), keys: {} })
  await collect(adapter.stream(promptOptions('tpl/adp-advanced-2/m')))
  assert.equal(calls[0].init.headers['x-api-key'], '')
  // no template header references {{api_key}} on the openai template body path: header renders with resolved key only
  const rotated = makeAdapter({ respond: () => jsonResponse({ output: { text: 'ok' } }), keys: { MYCHAT_TPL_ADP_ADVANCED_2: 'k1, k2' } })
  await collect(rotated.adapter.stream(promptOptions('tpl/adp-advanced-2/m')))
  await collect(rotated.adapter.stream(promptOptions('tpl/adp-advanced-2/m')))
  const keys = rotated.calls.map(c => c.init.headers['x-api-key'])
  assert.deepEqual(keys.sort(), ['k1', 'k2'])
})

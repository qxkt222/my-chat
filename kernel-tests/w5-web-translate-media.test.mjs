/**
 * W5-F kernel contract test (own additions; does not edit w3-protocol-args): the assembled kernel boots with
 * `@mychat/kernel-web` (`searchWeb`), `@mychat/kernel-translate` (`translate`) and `@mychat/kernel-media`
 * (`media` + `runtimes`) mounted, and every namespace round-trips over the real HTTP `/api/<ns>/<method>`
 * gateway + WS mux with real storage-domain persistence and a test-side "Rust peer" answering the host pipe
 * (`vault.*`, `host.call`).
 *
 * No external network: provider HTTP goes to in-process loopback stub servers (127.0.0.1:0) — a SearXNG/Tavily
 * stub, a LibreTranslate/local-OpenAI stub and an image stub (sdwebui txt2img + openai images + comfyui prompt/
 * history/view). The throw-away DSH_HOME lives under os.tmpdir(); nothing touches ~/.dsh or real user data.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { KernelHarness, isAssembled } from './lib/kernel.mjs'

const assembled = isAssembled()
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 1, 2, 3, 4])
const PNG_B64 = PNG.toString('base64')
const SECRETS = { deepl: 'deepl-test-key-1234:fx', draw: 'draw-test-key-5678', tavily: 'tvly-test-key-9012', searx: 'pw-secret-3456' }

function startServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const chunks = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        try {
          handler(req, res, body)
        } catch (error) {
          res.writeHead(500, { 'content-type': 'text/plain' })
          res.end(String(error?.stack ?? error))
        }
      })
    })
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

function json(res, status, value) {
  const text = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

class PeerHarness extends KernelHarness {
  constructor(options = {}) {
    super(options)
    this.vaultStore = new Map()
    this.recordStore = new Map()
    this.hostCalls = []
    this.vaultCalls = []
    this.sdPort = 0
    this.sdRunning = true
  }

  respond(id, ok, result, error) {
    const line = ok ? `mychat-res ${JSON.stringify({ id, ok: true, result })}\n` : `mychat-res ${JSON.stringify({ id, ok: false, error })}\n`
    try {
      this.child.stdin.write(line)
    } catch {
      /* stdin closed */
    }
  }

  handleRequest(method, params) {
    if (method.startsWith('vault.')) {
      switch (method) {
        case 'vault.resolve':
          return { value: this.vaultStore.has(params.ref) ? this.vaultStore.get(params.ref) : null }
        case 'vault.describe':
          return this.vaultStore.has(params.ref) ? { configured: true, masked: '••••' + String(this.vaultStore.get(params.ref)).slice(-4) } : { configured: false }
        case 'vault.set':
          this.vaultStore.set(params.ref, params.value)
          return {}
        case 'vault.unset':
          this.vaultStore.delete(params.ref)
          return {}
        case 'vault.list':
          return [...this.vaultStore.keys()].map(ref => ({ ref, k: 'setting' }))
        case 'vault.record.get':
          return { value: this.recordStore.has(params.key) ? this.recordStore.get(params.key) : null }
        case 'vault.record.list':
          return [...this.recordStore.keys()].map(key => ({ key }))
        case 'vault.record.put':
          this.recordStore.set(params.key, params.value)
          return {}
        case 'vault.record.delete':
          this.recordStore.delete(params.key)
          return {}
        default: {
          const error = new Error(`unexpected vault method ${method}`)
          error.code = 'rpc/method-not-found'
          throw error
        }
      }
    }
    if (method === 'host.call') {
      const fn = params?.fn
      const inner = params?.params ?? {}
      this.hostCalls.push({ fn, params: inner })
      switch (fn) {
        case 'sd.status':
          return { running: this.sdRunning, port: this.sdRunning ? this.sdPort : null, pid: this.sdRunning ? 4242 : null, error: this.sdRunning ? null : 'not started' }
        case 'llama.status':
          return { running: false, port: null, pid: null, error: null }
        case 'components.status':
          return [
            { id: 'llama', installed: true, path: 'C:/stub/llama-server.exe', bytes: 100, bundled: false },
            { id: 'sdcpp', installed: false, path: null, bytes: 0, bundled: false },
          ]
        case 'components.install':
          return [{ id: inner.id, installed: true, path: `C:/stub/${inner.id}`, bytes: 1, bundled: false }]
        case 'components.start':
          if (inner.component === 'llama' && !(inner.config && inner.config.serverPath && inner.config.modelPath)) {
            const error = new Error('components.start(llama) 需要 config{serverPath,modelPath,…}')
            error.code = 'rpc/arguments-invalid'
            throw error
          }
          return { running: true, port: 8188, pid: 555, error: null }
        case 'components.stop':
          return null
        case 'tts.speak':
          if (inner.text === 'fail-tts') {
            const error = new Error('sapi boom')
            error.code = 'host/failed'
            throw error
          }
          return null
        case 'notify':
          return null
        case 'voice.transcribe':
          return 'transcribed:stub'
        default: {
          const error = new Error(`host.call 不在白名单: ${fn}`)
          error.code = 'host/forbidden'
          throw error
        }
      }
    }
    const error = new Error(`unexpected method ${method}`)
    error.code = 'rpc/method-not-found'
    throw error
  }

  onStdoutLine(line) {
    if (line.startsWith('mychat-req ')) {
      let msg
      try {
        msg = JSON.parse(line.slice('mychat-req '.length))
      } catch {
        return
      }
      if (String(msg.method ?? '').startsWith('vault.')) this.vaultCalls.push(msg.method)
      try {
        const result = this.handleRequest(msg.method, msg.params ?? {})
        this.respond(msg.id, true, result)
      } catch (error) {
        this.respond(msg.id, false, null, { code: error?.code ?? 'peer/error', message: String(error?.message ?? error) })
      }
      return
    }
    super.onStdoutLine(line)
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

describe('W5-F kernel: searchWeb / translate / media / runtimes', { skip: assembled ? false : 'kernel not assembled (run `node scripts/assemble-kernel.mjs`)' }, () => {
  /** @type {PeerHarness} */
  let kernel
  /** @type {http.Server} */
  let searchStub
  let searchBase = ''
  const searchRequests = []
  let translateStub
  let translateBase = ''
  const translateRequests = []
  let imageStub
  let imageBase = ''
  const imageRequests = []
  let comfyPolls = 0

  before(async () => {
    searchStub = await startServer((req, res, body) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      searchRequests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body })
      if (req.method === 'POST' && url.pathname === '/search') {
        json(res, 200, { results: [{ title: ' Tavily  One ', url: 'https://tavily.example/1', content: 'tvly snippet' }] })
        return
      }
      if (url.pathname === '/search') {
        const q = url.searchParams.get('q') ?? ''
        json(res, 200, {
          results: [
            { title: `结果 A ${q}`, url: 'https://a.example/1', content: 'first\n\n\n\n paragraph' },
            { title: 'bad', url: 'javascript:void(0)', content: 'dropped' },
            { title: '结果 B', url: 'https://b.example/2', snippet: 'second' },
          ],
        })
        return
      }
      json(res, 404, { error: 'not found' })
    })
    searchBase = `http://127.0.0.1:${searchStub.address().port}`

    translateStub = await startServer((req, res, body) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      let parsed = null
      try {
        parsed = JSON.parse(body || '{}')
      } catch {
        parsed = null
      }
      translateRequests.push({ method: req.method, path: url.pathname, headers: req.headers, body: parsed })
      if (req.method === 'POST' && url.pathname === '/translate') {
        json(res, 200, { translatedText: `译:${parsed?.q}` })
        return
      }
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        const user = parsed?.messages?.[1]?.content ?? ''
        json(res, 200, { choices: [{ message: { content: `本地(${parsed?.model}):${user}` } }] })
        return
      }
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        json(res, 200, { data: [{ id: 'stub-model' }, { id: 'stub-model-2' }] })
        return
      }
      json(res, 404, { error: 'not found' })
    })
    translateBase = `http://127.0.0.1:${translateStub.address().port}`

    imageStub = await startServer((req, res, body) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      let parsed = null
      try {
        parsed = JSON.parse(body || '{}')
      } catch {
        parsed = null
      }
      imageRequests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body: parsed })
      if (req.method === 'POST' && url.pathname === '/sdapi/v1/txt2img') {
        json(res, 200, { images: [PNG_B64] })
        return
      }
      if (req.method === 'GET' && url.pathname === '/sdapi/v1/sd-models') {
        json(res, 200, [{ title: 'stub-model', model_name: 'stub-model' }])
        return
      }
      if (req.method === 'GET' && url.pathname === '/sdapi/v1/samplers') {
        json(res, 200, [{ name: 'Euler a' }, { name: 'DPM++ 2M' }])
        return
      }
      if (req.method === 'POST' && url.pathname === '/v1/images/generations') {
        json(res, 200, { data: [{ b64_json: PNG_B64 }] })
        return
      }
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        json(res, 200, { data: [{ id: 'gpt-image-1' }] })
        return
      }
      if (req.method === 'POST' && url.pathname === '/prompt') {
        json(res, 200, { prompt_id: 'p-1', node_errors: {} })
        return
      }
      if (req.method === 'GET' && url.pathname === '/history/p-1') {
        comfyPolls += 1
        json(res, 200, { 'p-1': { outputs: { '9': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } }, status: { status_str: 'success' } } })
        return
      }
      if (req.method === 'GET' && url.pathname === '/view') {
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': PNG.length })
        res.end(PNG)
        return
      }
      json(res, 404, { error: 'not found' })
    })
    imageBase = `http://127.0.0.1:${imageStub.address().port}`

    kernel = new PeerHarness({ label: 'w5f', readyTimeoutMs: 30_000 })
    kernel.vaultStore.set('MYCHAT_SETTING_DEEPL_KEY', SECRETS.deepl)
    kernel.vaultStore.set('MYCHAT_SETTING_DRAW_API_KEY', SECRETS.draw)
    kernel.vaultStore.set('MYCHAT_SETTING_SEARCH_TAVILY_KEY', SECRETS.tavily)
    kernel.sdPort = imageStub.address().port
    await kernel.boot()
    await kernel.authenticate()
  })

  after(async () => {
    if (kernel !== undefined) {
      await kernel.stop().catch(() => {})
      kernel.cleanup()
    }
    for (const server of [searchStub, translateStub, imageStub]) {
      if (server !== undefined) await new Promise(resolve => server.close(resolve))
    }
  })

  it('ping keeps the W3 S1 contract on all four namespaces', async () => {
    for (const ns of ['searchWeb', 'translate', 'media', 'runtimes']) {
      const value = await kernel.rpcValue(ns, 'ping', {})
      assert.equal(value.pong, true, ns)
      assert.equal(value.namespace, ns, ns)
      assert.equal(value.stub, true, ns)
      assert.equal(value.implemented, true, ns)
    }
  })

  it('searchWeb: catalog, defaults, key states via vault.describe (never a value)', async () => {
    const catalog = await kernel.rpcValue('searchWeb', 'listProviders', {})
    assert.equal(catalog.providers.length, 17)
    assert.equal(catalog.engines.length, 11)
    assert.equal(catalog.defaults.provider, 'duckduckgo')
    const { config, keys } = await kernel.rpcValue('searchWeb', 'getConfig', {})
    assert.deepEqual(config, { provider: 'duckduckgo', mode: 'inline', searxngUrl: '', searxngUsername: '', searxngEngines: '', engine: 'bing', customEngines: [], aiSummary: false, maxResults: 10 })
    assert.equal(keys.zhipu.configured, false)
    assert.equal(keys.tavily.configured, true)
    assert.equal(keys.tavily.masked, '••••9012')
    assert.equal('value' in keys.tavily, false)
    assert.equal(keys.searxng_password.configured, false)
  })

  it('searchWeb: saveConfig writes mychat_settings plain records + vault keys; search runs against loopback SearXNG/Tavily stubs', async () => {
    const saved = await kernel.rpcValue('searchWeb', 'saveConfig', {
      request: { patch: { provider: 'searxng', searxngUrl: searchBase, maxResults: 2, mode: 'inline' }, keys: { searxng_password: SECRETS.searx } },
    })
    assert.equal(saved.config.provider, 'searxng')
    assert.equal(saved.keys.searxng_password.configured, true)
    assert.equal(kernel.vaultStore.get('MYCHAT_SETTING_SEARCH_SEARXNG_PASSWORD'), SECRETS.searx)
    // persisted in the DSH storage domain file (single-layout unit under <DSH_HOME>/data)
    const file = path.join(kernel.dshHome, 'data', 'mychat_settings.json')
    assert.ok(existsSync(file), 'mychat_settings.json must exist')
    const doc = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(doc.unit.name, 'mychat_settings')
    assert.deepEqual(doc.tables.settings['search_005Fprovider'], { kind: 'plain', value: 'searxng' })
    assert.equal(doc.tables.settings['search_005Fmax_005Fresults'].value, '2')
    assert.equal(doc.tables.settings['search_005Fsearxng_005Fpassword'].kind, 'secret')

    // no basic auth until a username is configured
    const first = await kernel.rpcValue('searchWeb', 'search', { request: { query: 'hello world' } })
    assert.equal(first.provider, 'searxng')
    assert.equal(first.results.length, 2)
    assert.deepEqual(first.results[0], { title: '结果 A hello world', url: 'https://a.example/1', snippet: 'first\n\nparagraph' })
    assert.equal(first.results[1].title, '结果 B')
    const req1 = searchRequests.at(-1)
    assert.equal(req1.method, 'GET')
    assert.equal(req1.path, '/search')
    assert.equal(req1.query.q, 'hello world')
    assert.equal(req1.query.format, 'json')
    assert.equal(req1.query.language, 'auto')
    assert.equal(req1.headers.authorization, undefined)

    // username + vault password → Basic auth on the wire
    await kernel.rpcValue('searchWeb', 'saveConfig', { request: { patch: { searxngUsername: 'alice' } } })
    await kernel.rpcValue('searchWeb', 'search', { request: { query: 'again', maxResults: 1 } })
    const req2 = searchRequests.at(-1)
    assert.equal(req2.headers.authorization, 'Basic ' + Buffer.from(`alice:${SECRETS.searx}`).toString('base64'))
    assert.equal(req2.query.q, 'again')

    // a keyed provider resolves its key from the vault (Tavily stub via apiHost override) and sends Bearer
    const tavily = await kernel.rpcValue('searchWeb', 'search', { request: { query: 'tvly q', provider: 'tavily', override: { apiHost: searchBase } } })
    assert.equal(tavily.provider, 'tavily')
    assert.deepEqual(tavily.results, [{ title: 'Tavily One', url: 'https://tavily.example/1', snippet: 'tvly snippet' }])
    const req3 = searchRequests.at(-1)
    assert.equal(req3.method, 'POST')
    assert.equal(req3.path, '/search')
    assert.equal(req3.headers.authorization, `Bearer ${SECRETS.tavily}`)
    assert.deepEqual(req3.body, JSON.stringify({ query: 'tvly q', max_results: 2 }))
  })

  it('searchWeb: missing key / bad input return structured errors; ctx.web exposes the mychat search provider', async () => {
    const noKey = await kernel.rpc('searchWeb', 'search', { request: { query: 'x', provider: 'zhipu' } })
    assert.equal(noKey.ok, false)
    assert.equal(noKey.error.code, 'searchWeb/invalid-argument')
    assert.match(noKey.error.message, /智谱/)
    const empty = await kernel.rpc('searchWeb', 'search', { request: { query: '   ' } })
    assert.equal(empty.ok, false)
    assert.equal(empty.error.code, 'searchWeb/invalid-argument')
    const badProvider = await kernel.rpc('searchWeb', 'search', { request: { query: 'x', provider: 'nope' } })
    assert.equal(badProvider.ok, false)
    // reserved vault refs are untouched by failed searches
    assert.equal(kernel.vaultStore.has('MYCHAT_SETTING_SEARCH_ZHIPU_KEY'), false)

    const web = await kernel.rpcValue('web', 'listProviders', {})
    assert.ok(web.search.some(p => p.id === 'mychat'), `ctx.web search providers: ${JSON.stringify(web.search)}`)
  })

  it('translate: libre + local engines over loopback stubs, chunking and config persistence', async () => {
    const catalog = await kernel.rpcValue('translate', 'listEngines', {})
    assert.deepEqual(catalog.engines.map(e => e.id), ['google', 'deepl', 'libre', 'local', 'auxiliary'])
    const initial = await kernel.rpcValue('translate', 'getConfig', {})
    assert.equal(initial.config.engine, 'google')
    assert.equal(initial.keys.deepl_key.configured, true)
    assert.equal(initial.keys.translate_local_key.configured, false)

    await kernel.rpcValue('translate', 'saveConfig', { request: { patch: { engine: 'libre', libreUrl: translateBase } } })
    // short text fits one chunk (paragraph aggregation up to CHUNK_MAX 4500 bytes) → exactly one request
    const beforeShort = translateRequests.length
    const short = await kernel.rpcValue('translate', 'translate', { request: { text: 'hello\n\nworld', targetLang: 'zh-CN' } })
    assert.equal(short.engine, 'libre')
    assert.equal(short.text, '译:hello\n\nworld')
    assert.equal(short.chunks, 1)
    assert.equal(translateRequests.length - beforeShort, 1)
    // two 3000-byte paragraphs exceed CHUNK_MAX → two chunks, translated concurrently, joined with a blank line
    const paraA = 'a'.repeat(3000)
    const paraB = 'b'.repeat(3000)
    const before = translateRequests.length
    const libre = await kernel.rpcValue('translate', 'translate', { request: { text: `${paraA}\n\n${paraB}`, targetLang: 'zh-CN' } })
    assert.equal(libre.engine, 'libre')
    assert.equal(libre.chunks, 2)
    assert.equal(libre.text, `译:${paraA}\n\n译:${paraB}`)
    assert.equal(translateRequests.length - before, 2)
    const libreReqs = translateRequests.slice(before)
    for (const r of libreReqs) {
      assert.equal(r.method, 'POST')
      assert.equal(r.path, '/translate')
      assert.deepEqual(Object.keys(r.body).sort(), ['format', 'q', 'source', 'target'])
      assert.equal(r.body.source, 'auto')
      assert.equal(r.body.target, 'zh-CN')
      assert.equal(r.body.format, 'text')
    }
    assert.deepEqual(libreReqs.map(r => r.body.q).sort(), [paraA, paraB])

    await kernel.rpcValue('translate', 'saveConfig', {
      request: { patch: { engine: 'local', localBaseUrl: `${translateBase}/v1`, localModel: 'stub-model', localTemperature: 0.2, localTimeoutSecs: 30 } },
    })
    const local = await kernel.rpcValue('translate', 'translate', { request: { text: 'hi there', targetLang: 'ja' } })
    assert.equal(local.engine, 'local')
    assert.equal(local.text, '本地(stub-model):hi there')
    const localReq = translateRequests.at(-1)
    assert.equal(localReq.path, '/v1/chat/completions')
    assert.equal(localReq.body.model, 'stub-model')
    assert.equal(localReq.body.temperature, 0.2)
    assert.equal(localReq.body.stream, false)
    assert.equal(localReq.body.messages[0].role, 'system')
    assert.ok(localReq.body.messages[0].content.includes('into ja'))
    assert.equal(localReq.body.messages[1].content, 'hi there')

    // override wins for one call without persisting
    const overridden = await kernel.rpcValue('translate', 'translate', { request: { text: 'a', targetLang: 'fr', override: { local: { model: 'other-model' } } } })
    assert.equal(overridden.text, '本地(other-model):a')

    const probed = await kernel.rpcValue('translate', 'probeLocal', { request: {} })
    assert.deepEqual(probed.models, ['stub-model', 'stub-model-2'])
    assert.equal(probed.url, `${translateBase}/v1/models`)

    const cfg = await kernel.rpcValue('translate', 'getConfig', {})
    assert.equal(cfg.config.engine, 'local')
    assert.equal(cfg.config.localModel, 'stub-model')
    assert.equal(cfg.config.localTimeoutSecs, 30)
    assert.equal(cfg.config.localTemperature, 0.2)
  })

  it('translate: key from vault (deepl), unset via saveConfig, auxiliary without models, input validation', async () => {
    // deepl key comes from the vault; removing it yields the "not configured" error before any HTTP is attempted
    await kernel.rpcValue('translate', 'saveConfig', { request: { keys: { deepl_key: null } } })
    assert.equal(kernel.vaultStore.has('MYCHAT_SETTING_DEEPL_KEY'), false)
    const deeplOff = await kernel.rpc('translate', 'translate', { request: { text: 'x', targetLang: 'de', engine: 'deepl' } })
    assert.equal(deeplOff.ok, false)
    assert.match(deeplOff.error.message, /未配置 DeepL API Key/)
    await kernel.rpcValue('translate', 'saveConfig', { request: { keys: { deepl_key: SECRETS.deepl } } })
    assert.equal(kernel.vaultStore.get('MYCHAT_SETTING_DEEPL_KEY'), SECRETS.deepl)

    const aux = await kernel.rpc('translate', 'translate', { request: { text: 'x', targetLang: 'zh', engine: 'auxiliary' } })
    assert.equal(aux.ok, false)
    assert.equal(aux.error.code, 'translate/not-configured')

    const badLang = await kernel.rpc('translate', 'translate', { request: { text: 'x', targetLang: 'bad lang!' } })
    assert.equal(badLang.ok, false)
    assert.equal(badLang.error.code, 'translate/invalid-argument')
    const badEngine = await kernel.rpc('translate', 'translate', { request: { text: 'x', targetLang: 'zh', engine: 'bing' } })
    assert.equal(badEngine.ok, false)
    assert.equal(badEngine.error.code, 'translate/invalid-argument')
    const blank = await kernel.rpcValue('translate', 'translate', { request: { text: '   ', targetLang: 'zh' } })
    assert.equal(blank.text, '')
    assert.equal(blank.chunks, 0)
  })

  it('media: catalog/config + sdwebui/sd-local/comfyui/openai-images generation against the loopback image stub', async () => {
    const catalog = await kernel.rpcValue('media', 'listProviders', {})
    assert.deepEqual(catalog.providers.map(p => p.id), ['sd-local', 'sdwebui', 'comfyui', 'openai-images'])
    const initial = await kernel.rpcValue('media', 'getConfig', {})
    assert.equal(initial.config.provider, 'openai-images')
    assert.equal(initial.keys.draw_api_key.configured, true)
    assert.equal(initial.keys.draw_api_key.masked, '••••5678')

    const saved = await kernel.rpcValue('media', 'saveConfig', {
      request: { patch: { provider: 'sdwebui', baseUrl: imageBase, model: 'stub-model', defaults: { steps: 12, cfgScale: 5, size: '640x480', sampler: 'Euler a', seed: 7 } } },
    })
    assert.equal(saved.config.provider, 'sdwebui')
    assert.equal(saved.config.defaults.steps, 12)
    assert.deepEqual(saved.config.defaults, { size: '640x480', steps: 12, cfgScale: 5, seed: 7, sampler: 'Euler a' })

    const genDir = path.join(kernel.tempRoot, 'files', 'generated')

    // sdwebui
    const sd = await kernel.rpcValue('media', 'imageGenerate', { request: { prompt: 'a cat', jobId: 'job-sd-1' } })
    assert.equal(sd.provider, 'sdwebui')
    assert.equal(sd.jobId, 'job-sd-1')
    assert.equal(sd.seed, 7)
    assert.equal(sd.images.length, 1)
    assert.equal(sd.images[0].mime, 'image/png')
    assert.ok(sd.images[0].path.startsWith(genDir), `path ${sd.images[0].path}`)
    assert.match(sd.images[0].relPath, /^generated\/gen-[0-9a-f]{32}\.png$/u)
    assert.deepEqual(readFileSync(sd.images[0].path).subarray(0, 8), PNG.subarray(0, 8))
    const sdReq = imageRequests.at(-1)
    assert.equal(sdReq.path, '/sdapi/v1/txt2img')
    assert.deepEqual(sdReq.body, { prompt: 'a cat', negative_prompt: '', width: 640, height: 480, steps: 12, cfg_scale: 5, sampler_name: 'Euler a', seed: 7, n: 1 })
    assert.equal(sdReq.headers.authorization, undefined)

    // probe sdwebui (uses the saved baseUrl)
    const probe = await kernel.rpcValue('media', 'imageProbe', { request: {} })
    assert.equal(probe.provider, 'sdwebui')
    assert.equal(probe.online, true)
    assert.deepEqual(probe.models, ['stub-model'])
    assert.deepEqual(probe.samplers, ['Euler a', 'DPM++ 2M'])

    // sd-local: port comes from host.call sd.status through the Rust peer
    const sdLocal = await kernel.rpcValue('media', 'imageGenerate', { request: { provider: 'sd-local', prompt: 'local cat', jobId: 'job-sdlocal-1' } })
    assert.equal(sdLocal.provider, 'sd-local')
    assert.equal(sdLocal.images.length, 1)
    assert.ok(kernel.hostCalls.some(c => c.fn === 'sd.status'), 'expected host.call sd.status')
    const sdLocalProbe = await kernel.rpcValue('media', 'imageProbe', { request: { provider: 'sd-local' } })
    assert.equal(sdLocalProbe.online, true)
    assert.equal(sdLocalProbe.port, imageStub.address().port)
    assert.deepEqual(sdLocalProbe.models, ['stub-model'])

    // sd-local when the Rust runtime is stopped → structured error, no HTTP
    kernel.sdRunning = false
    const beforeCalls = imageRequests.length
    const down = await kernel.rpc('media', 'imageGenerate', { request: { provider: 'sd-local', prompt: 'x', jobId: 'job-sdlocal-down' } })
    kernel.sdRunning = true
    assert.equal(down.ok, false)
    assert.equal(down.error.code, 'media/runtime-not-running')
    assert.equal(imageRequests.length, beforeCalls)

    // comfyui (workflow rendered server-side with the prompt, seeded result)
    const comfy = await kernel.rpcValue('media', 'imageGenerate', { request: { provider: 'comfyui', baseUrl: imageBase, model: 'ckpt.safetensors', prompt: 'comfy "cat"', negativePrompt: 'ugly', jobId: 'job-comfy-1', pollIntervalMs: 60, timeoutMs: 5000 } })
    assert.equal(comfy.provider, 'comfyui')
    assert.equal(typeof comfy.seed, 'number')
    assert.equal(comfy.images.length, 1)
    assert.equal(comfy.images[0].mime, 'image/png')
    const comfySubmit = imageRequests.find(r => r.path === '/prompt')
    assert.equal(comfySubmit.body.prompt['6'].inputs.text, 'comfy "cat"')
    assert.equal(comfySubmit.body.prompt['7'].inputs.text, 'ugly')
    assert.equal(comfySubmit.body.prompt['4'].inputs.ckpt_name, 'ckpt.safetensors')
    assert.equal(comfySubmit.body.prompt['3'].inputs.seed, comfy.seed)
    assert.ok(comfyPolls >= 1, 'expected at least one /history poll')
    assert.ok(imageRequests.some(r => r.path === '/view' && r.query.filename === 'out.png' && r.query.type === 'output'))

    // openai-images: key resolved from the vault → Bearer, b64_json saved
    const oai = await kernel.rpcValue('media', 'imageGenerate', { request: { provider: 'openai-images', baseUrl: imageBase, prompt: 'oai cat', model: 'gpt-image-1', size: '512x512', jobId: 'job-oai-1' } })
    assert.equal(oai.provider, 'openai-images')
    assert.equal(oai.images.length, 1)
    const oaiReq = imageRequests.find(r => r.path === '/v1/images/generations')
    assert.equal(oaiReq.headers.authorization, `Bearer ${SECRETS.draw}`)
    assert.deepEqual(oaiReq.body, { prompt: 'oai cat', n: 1, model: 'gpt-image-1', size: '512x512' })

    // validation errors
    const noPrompt = await kernel.rpc('media', 'imageGenerate', { request: { prompt: '  ', provider: 'sdwebui' } })
    assert.equal(noPrompt.ok, false)
    assert.equal(noPrompt.error.code, 'media/invalid-argument')
    const badProvider = await kernel.rpc('media', 'imageGenerate', { request: { prompt: 'x', provider: 'midjourney' } })
    assert.equal(badProvider.ok, false)
  })

  it('media.imageProgress streams over the WS mux: live job and late replay both end after `done`', async () => {
    const collect = async (ws, streamId, timeoutMs = 8000) => {
      const items = []
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const frame = await ws.next(Math.max(50, deadline - Date.now()))
        if (frame.streamId !== streamId) continue
        if (frame.type === 'item') items.push(frame.value)
        else if (frame.type === 'end') return items
        else if (frame.type === 'error') assert.fail(`progress stream error: ${JSON.stringify(frame.error)}`)
        if (Date.now() > deadline) assert.fail('progress stream did not end in time')
      }
    }
    let ws = await kernel.ws()
    try {
      // late subscriber: job-comfy-1 already finished in the previous test → recorded events replayed, then end
      ws.sendJson({ type: 'open', streamId: 's-late', endpoint: 'media/imageProgress', payload: { args: { request: { jobId: 'job-comfy-1' } } } })
      const replayed = await collect(ws, 's-late')
      const latePhases = replayed.map(e => e.phase)
      assert.equal(latePhases[0], 'start')
      assert.equal(latePhases.at(-1), 'done')
      for (const phase of ['submitting', 'queued', 'polling', 'downloading', 'saving', 'done']) assert.ok(latePhases.includes(phase), `missing ${phase} in ${latePhases}`)
      assert.equal(replayed.at(-1).jobId, 'job-comfy-1')
      assert.equal(replayed.at(-1).images, 1)
      assert.equal(typeof replayed.at(-1).ts, 'number')

      // live subscriber: open, then generate; events arrive as they happen and the stream ends after done
      ws.sendJson({ type: 'open', streamId: 's-live', endpoint: 'media/imageProgress', payload: { args: { request: { jobId: 'job-live-1' } } } })
      await sleep(120)
      const gen = await kernel.rpcValue('media', 'imageGenerate', { request: { provider: 'sdwebui', prompt: 'live', jobId: 'job-live-1' } })
      assert.equal(gen.images.length, 1)
      const live = await collect(ws, 's-live')
      const phases = live.map(e => e.phase)
      assert.equal(phases[0], 'start')
      assert.ok(phases.includes('submitting'))
      assert.ok(phases.includes('saving'))
      assert.equal(phases.at(-1), 'done')
      assert.ok(live.every(e => e.jobId === 'job-live-1' && e.provider === 'sdwebui'))
    } finally {
      ws.close()
    }
  })

  it('runtimes: host.call proxies for components.* / llama.status / sd.status / voice.transcribe / tts.speak', async () => {
    const components = await kernel.rpcValue('runtimes', 'componentsStatus', {})
    assert.equal(components.length, 2)
    assert.equal(components[0].id, 'llama')
    assert.equal(components[1].installed, false)

    const llama = await kernel.rpcValue('runtimes', 'llamaStatus', {})
    assert.deepEqual(llama, { running: false, port: null, pid: null, error: null })
    const sd = await kernel.rpcValue('runtimes', 'sdStatus', {})
    assert.deepEqual(sd, { running: true, port: imageStub.address().port, pid: 4242, error: null })

    const started = await kernel.rpcValue('runtimes', 'componentsStart', { request: { component: 'sdcpp', config: { modelPath: 'C:/models/m.gguf' } } })
    assert.deepEqual(started, { running: true, port: 8188, pid: 555, error: null })
    const startCall = kernel.hostCalls.findLast(c => c.fn === 'components.start')
    assert.deepEqual(startCall.params, { component: 'sdcpp', config: { modelPath: 'C:/models/m.gguf' } })

    assert.equal(await kernel.rpcValue('runtimes', 'componentsStop', { request: { component: 'sdcpp' } }), null)
    assert.ok(kernel.hostCalls.some(c => c.fn === 'components.stop' && c.params.component === 'sdcpp'))

    const installed = await kernel.rpcValue('runtimes', 'componentsInstall', { request: { id: 'llama', url: 'https://example.invalid/llama.zip', sha256: 'abc' } })
    assert.equal(installed[0].id, 'llama')
    assert.deepEqual(kernel.hostCalls.findLast(c => c.fn === 'components.install').params, { id: 'llama', url: 'https://example.invalid/llama.zip', sha256: 'abc' })

    assert.equal(await kernel.rpcValue('runtimes', 'ttsSpeak', { request: { text: 'hello', rate: 1 } }), null)
    assert.deepEqual(kernel.hostCalls.findLast(c => c.fn === 'tts.speak').params, { text: 'hello', rate: 1 })
    const ttsFail = await kernel.rpc('runtimes', 'ttsSpeak', { request: { text: 'fail-tts' } })
    assert.equal(ttsFail.ok, false)
    assert.equal(ttsFail.error.code, 'host/failed')
    assert.match(ttsFail.error.message, /sapi boom/)

    assert.equal(await kernel.rpcValue('runtimes', 'voiceTranscribe', { request: { audioPath: 'C:/tmp/a.wav' } }), 'transcribed:stub')
    assert.deepEqual(kernel.hostCalls.findLast(c => c.fn === 'voice.transcribe').params, { audioPath: 'C:/tmp/a.wav' })

    // Rust-side whitelist / argument errors pass through with their code
    const badLlama = await kernel.rpc('runtimes', 'componentsStart', { request: { component: 'llama', config: {} } })
    assert.equal(badLlama.ok, false)
    assert.equal(badLlama.error.code, 'rpc/arguments-invalid')
    const badComponent = await kernel.rpc('runtimes', 'componentsStart', { request: { component: 'whisper', config: {} } })
    assert.equal(badComponent.ok, false)
    assert.equal(badComponent.error.code, 'runtimes/invalid-argument')
    const badStop = await kernel.rpc('runtimes', 'componentsStop', { request: { component: 'nope' } })
    assert.equal(badStop.ok, false)
    assert.equal(badStop.error.code, 'runtimes/invalid-argument')
    // unknown wire args are rejected by the SRC-mode gateway contract
    const extraArg = await kernel.rpc('runtimes', 'sdStatus', { unexpected: 1 })
    assert.equal(extraArg.ok, false)
    assert.equal(extraArg.error.code, 'gateway/arguments-invalid')
  })

  it('secrets hygiene: nothing stored in .credentials.yaml, no vault value in logs', async () => {
    assert.equal(existsSync(kernel.homeFile('.credentials.yaml')), false)
    assert.equal(existsSync(kernel.homeFile('dsh-home', '.credentials.yaml')), false)
    for (const secret of Object.values(SECRETS)) {
      assert.equal(kernel.stderr.includes(secret), false, 'secret leaked to stderr')
    }
    // stdout protocol lines: only vault.set (sidecar→Rust store requests) may carry a value; never logs / other lines
    for (const line of kernel.stdoutLines) {
      if (line.startsWith('mychat-req ')) {
        const msg = JSON.parse(line.slice('mychat-req '.length))
        if (msg.method === 'vault.set') continue
      }
      for (const secret of Object.values(SECRETS)) assert.equal(line.includes(secret), false, `secret leaked in stdout line: ${line.slice(0, 80)}`)
    }
  })
})

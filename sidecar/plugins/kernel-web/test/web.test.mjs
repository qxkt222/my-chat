// @mychat/kernel-web unit tests: 17-provider table/builders/parsers, DuckDuckGo HTML parser, jump engines,
// config model and the HTTP executor (redirect/size-cap with a stub fetch). Pure entry only — no kernel needed;
// run `node sidecar/build.mjs kernel-web` first (lib/pure.js is a build artifact).
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PURE = path.join(HERE, '..', 'lib', 'pure.js')
const skip = existsSync(PURE) ? false : 'lib/pure.js missing (run `node sidecar/build.mjs kernel-web`)'
const P = skip ? null : await import(pathToFileURL(PURE).href)

test('provider table: 17 providers in frozen order with key refs', { skip }, () => {
  assert.equal(P.SEARCH_PROVIDERS.length, 17)
  assert.deepEqual(
    [...P.SEARCH_PROVIDER_IDS],
    ['zhipu', 'yuanbao', 'stepfun', 'deepseek', 'bocha', 'tavily', 'exa', 'jina', 'firecrawl', 'parallel', 'querit', 'searchapi', 'serply', 'serpkite', 'desearch', 'searxng', 'duckduckgo'],
  )
  const byId = Object.fromEntries(P.SEARCH_PROVIDERS.map(p => [p.id, p]))
  assert.equal(byId.zhipu.needsKey, true)
  assert.equal(byId.zhipu.keyRef, 'MYCHAT_SETTING_SEARCH_ZHIPU_KEY')
  assert.equal(byId.firecrawl.needsKey, false)
  assert.equal(byId.firecrawl.keyOptional, true)
  assert.equal(byId.searxng.needsHost, true)
  assert.equal(byId.searxng.keyRef, null)
  assert.equal(byId.duckduckgo.needsKey, false)
  assert.equal(P.providerKeySetting('tavily'), 'search_tavily_key')
  assert.equal(P.providerKeySetting('duckduckgo'), null)
  assert.equal(P.providerDisplayName('bocha'), '博查')
})

test('buildRequest: POST providers carry method/url/auth/body per contract', { skip }, () => {
  const zhipu = P.buildRequest({ provider: 'zhipu', query: 'rust', apiKey: 'k1', maxResults: 5 })
  assert.equal(zhipu.method, 'POST')
  assert.equal(zhipu.url, 'https://open.bigmodel.cn/api/paas/v4/web_search')
  assert.deepEqual(zhipu.headers, [['Authorization', 'Bearer k1'], ['Content-Type', 'application/json']])
  assert.deepEqual(JSON.parse(zhipu.body), { search_query: 'rust', search_engine: 'search_std', search_intent: false, count: 5 })

  const yuanbao = P.buildRequest({ provider: 'yuanbao', query: 'q', apiKey: 'k', maxResults: 11 })
  assert.equal(yuanbao.url, 'https://api.wsa.cloud.tencent.com/SearchPro')
  assert.deepEqual(JSON.parse(yuanbao.body), { Query: 'q', Cnt: 20 })
  assert.equal(JSON.parse(P.buildRequest({ provider: 'yuanbao', query: 'q', apiKey: 'k', maxResults: 50 }).body).Cnt, 50)
  assert.equal(JSON.parse(P.buildRequest({ provider: 'yuanbao', query: 'q', apiKey: 'k', maxResults: 1 }).body).Cnt, 10)

  const stepfun = P.buildRequest({ provider: 'stepfun', query: 'q', apiKey: 'k', maxResults: 30 })
  assert.equal(stepfun.url, 'https://api.stepfun.com/v1/search')
  assert.deepEqual(JSON.parse(stepfun.body), { query: 'q', n: 20 })

  const deepseek = P.buildRequest({ provider: 'deepseek', query: 'q', apiKey: 'k' })
  assert.equal(deepseek.url, 'https://api.deepseek.com/v1/tools/search')
  assert.ok(deepseek.headers.some(([n, v]) => n === 'Accept' && v === 'application/json'))

  const bocha = P.buildRequest({ provider: 'bocha', query: 'q', apiKey: 'k' })
  assert.equal(bocha.url, 'https://api.bochaai.com/v1/web-search')
  assert.equal(JSON.parse(bocha.body).summary, true)

  const tavily = P.buildRequest({ provider: 'tavily', query: 'q', apiKey: 'k' })
  assert.equal(tavily.url, 'https://api.tavily.com/search')
  assert.deepEqual(JSON.parse(tavily.body), { query: 'q', max_results: 10 })

  const exa = P.buildRequest({ provider: 'exa', query: 'q', apiKey: 'k' })
  assert.deepEqual(exa.headers[0], ['x-api-key', 'k'])
  assert.deepEqual(JSON.parse(exa.body), { query: 'q', numResults: 10, contents: { text: true } })

  const parallel = P.buildRequest({ provider: 'parallel', query: 'q', apiKey: 'k' })
  assert.deepEqual(parallel.headers[0], ['x-api-key', 'k'])
  assert.deepEqual(JSON.parse(parallel.body), { objective: 'q', search_queries: ['q'], advanced_settings: { max_results: 10 } })

  const querit = P.buildRequest({ provider: 'querit', query: 'q', apiKey: 'k' })
  assert.equal(querit.url, 'https://api.querit.ai/v1/search')

  const firecrawlNoKey = P.buildRequest({ provider: 'firecrawl', query: 'q' })
  assert.deepEqual(firecrawlNoKey.headers, [['Content-Type', 'application/json']])
  const firecrawlKey = P.buildRequest({ provider: 'firecrawl', query: 'q', apiKey: 'k' })
  assert.deepEqual(firecrawlKey.headers[0], ['Authorization', 'Bearer k'])
})

test('buildRequest: GET providers, URL encoding and apiHost override', { skip }, () => {
  const jina = P.buildRequest({ provider: 'jina', query: 'a b/c', apiKey: 'k' })
  assert.equal(jina.method, 'GET')
  assert.equal(jina.url, 'https://s.jina.ai/a%20b%2Fc')
  assert.deepEqual(jina.headers, [['Accept', 'application/json'], ['Authorization', 'Bearer k']])

  const searchapi = P.buildRequest({ provider: 'searchapi', query: 'hello world', apiKey: 'k' })
  assert.equal(searchapi.url, 'https://www.searchapi.io/api/v1/search?engine=google&q=hello%20world')

  const serply = P.buildRequest({ provider: 'serply', query: 'q', apiKey: 'k', maxResults: 7 })
  assert.equal(serply.url, 'https://api.serply.io/v1/search/?q=q&num=7')
  assert.deepEqual(serply.headers, [['Accept', 'application/json'], ['X-Api-Key', 'k']])

  const serpkite = P.buildRequest({ provider: 'serpkite', query: 'q', apiKey: 'k' })
  assert.equal(serpkite.url, 'https://api.serpkite.com/v1/search?q=q&num=10')

  const desearch = P.buildRequest({ provider: 'desearch', query: 'q', apiKey: 'raw-key' })
  assert.deepEqual(desearch.headers, [['Accept', 'application/json'], ['Authorization', 'raw-key']])
  assert.equal(desearch.url, 'https://api.desearch.ai/web?query=q')

  const zhipuHost = P.buildRequest({ provider: 'zhipu', query: 'q', apiKey: 'k', apiHost: 'https://proxy.example/web_search' })
  assert.equal(zhipuHost.url, 'https://proxy.example/web_search')
  assert.equal(P.buildRequest({ provider: 'stepfun', query: 'q', apiKey: 'k', apiHost: 'https://gw.example/v1' }).url, 'https://gw.example/v1/search')
  assert.equal(P.buildRequest({ provider: 'stepfun', query: 'q', apiKey: 'k', apiHost: 'https://gw.example' }).url, 'https://gw.example/v1/search')

  assert.throws(() => P.buildRequest({ provider: 'zhipu', query: 'q' }), /请先在设置中填写 智谱 的 API Key/)
  assert.throws(() => P.buildRequest({ provider: 'nope', query: 'q' }), /不支持的搜索服务商/)
  assert.equal(P.v1Endpoint('https://h/v1/search', '/search'), 'https://h/v1/search')
  assert.equal(P.v1Endpoint('https://h/search', '/search'), 'https://h/v1/search')
  assert.equal(P.endpointUrl('https://h/api/v1/search', '/api/v1/search'), 'https://h/api/v1/search')
})

test('buildRequest: searxng (host required, engines, basic auth) and duckduckgo', { skip }, () => {
  assert.throws(() => P.buildRequest({ provider: 'searxng', query: 'q' }), /SearXNG 实例地址/)
  const searx = P.buildRequest({ provider: 'searxng', query: 'q', apiHost: 'http://127.0.0.1:8888/', engines: ' google , bing,', basicAuthUsername: 'u', basicAuthPassword: 'p' })
  assert.equal(searx.url, 'http://127.0.0.1:8888/search?q=q&language=auto&format=json&engines=google%2Cbing')
  assert.equal(searx.headers[0][0], 'Authorization')
  assert.equal(searx.headers[0][1], 'Basic ' + Buffer.from('u:p').toString('base64'))
  const noAuth = P.buildRequest({ provider: 'searxng', query: 'q', apiHost: 'http://127.0.0.1:8888/search' })
  assert.deepEqual(noAuth.headers, [])
  assert.equal(noAuth.url, 'http://127.0.0.1:8888/search?q=q&language=auto&format=json')

  const ddg = P.buildRequest({ provider: 'duckduckgo', query: 'rust lang' })
  assert.equal(ddg.url, 'https://html.duckduckgo.com/html/?q=rust%20lang')
  assert.deepEqual(ddg.headers, [['Accept', 'text/html']])
  const ddgHost = P.buildRequest({ provider: 'duckduckgo', query: 'q', apiHost: 'http://127.0.0.1:9999' })
  assert.equal(ddgHost.url, 'http://127.0.0.1:9999/html/?q=q')
})

test('parseResponse: per-provider result paths and business errors', { skip }, () => {
  const zhipu = P.parseResponse('zhipu', JSON.stringify({ search_result: [{ title: 'T', link: 'https://a.example/', content: 'C' }, { title: 'no url' }] }))
  assert.deepEqual(zhipu, [{ title: 'T', url: 'https://a.example/', snippet: 'C' }])

  const yuanbao = P.parseResponse('yuanbao', JSON.stringify({ Response: { Pages: [JSON.stringify({ title: 'Y', url: 'https://y.example/', passage: 'P' }), { title: 'O', url: 'https://o.example/', content: 'C' }, 'not json'] } }))
  assert.deepEqual(yuanbao, [
    { title: 'Y', url: 'https://y.example/', snippet: 'P' },
    { title: 'O', url: 'https://o.example/', snippet: 'C' },
  ])
  assert.throws(() => P.parseResponse('yuanbao', JSON.stringify({ Response: { Error: { Code: 'E1', Message: 'bad' } } })), /元宝搜索错误: bad \(Code E1\)/)
  assert.throws(() => P.parseResponse('yuanbao', JSON.stringify({})), /缺少 Response/)

  assert.throws(() => P.parseResponse('bocha', JSON.stringify({ code: 401, msg: 'unauthorized' })), /博查搜索错误: unauthorized/)
  const bocha = P.parseResponse('bocha', JSON.stringify({ code: 200, data: { webPages: { value: [{ name: 'N', url: 'https://b.example/', summary: 'S' }] } } }))
  assert.deepEqual(bocha, [{ title: 'N', url: 'https://b.example/', snippet: 'S' }])

  assert.throws(() => P.parseResponse('firecrawl', JSON.stringify({ success: false, error: 'quota' })), /Firecrawl 搜索错误: quota/)
  const fc = P.parseResponse('firecrawl', JSON.stringify({ success: true, data: { web: [{ title: 'F', url: 'https://f.example/', markdown: '# md' }] } }))
  assert.deepEqual(fc, [{ title: 'F', url: 'https://f.example/', snippet: '# md' }])

  const par = P.parseResponse('parallel', JSON.stringify({ results: [{ title: 'P', url: 'https://p.example/', excerpts: [' one ', '', 'two'] }] }))
  assert.equal(par[0].snippet, 'one\n\ntwo')

  assert.throws(() => P.parseResponse('querit', JSON.stringify({ error_code: '500', error_msg: 'boom' })), /Querit 搜索错误: boom/)
  const querit = P.parseResponse('querit', JSON.stringify({ error_code: 200, results: { result: [{ site_name: 'S', url: 'https://q.example/', snippet: 'sn' }] } }))
  assert.deepEqual(querit, [{ title: 'S', url: 'https://q.example/', snippet: 'sn' }])

  const searx = P.parseResponse('searxng', JSON.stringify({ results: [{ title: 'a', url: 'ftp://bad', content: 'x' }, { title: 'b', url: 'http://ok.example/', content: 'ok', snippet: 'zz' }] }))
  assert.deepEqual(searx, [{ title: 'b', url: 'http://ok.example/', snippet: 'ok' }])

  const jinaData = P.parseResponse('jina', JSON.stringify({ data: [{ title: 'J', url: 'https://j.example/', description: 'd' }] }))
  assert.deepEqual(jinaData, [{ title: 'J', url: 'https://j.example/', snippet: 'd' }])
  const jinaResults = P.parseResponse('jina', JSON.stringify({ results: [{ title: 'J', url: 'https://j.example/', content: 'c' }] }))
  assert.equal(jinaResults[0].snippet, 'c')

  const deepseek = P.parseResponse('deepseek', JSON.stringify({ results: [{ title: 'D', url: 'https://d.example/', summary: 'sum', content: 'c' }, { title: 'E', url: 'https://e.example/', summary: 'sum' }] }))
  assert.equal(deepseek[0].snippet, 'c')
  assert.equal(deepseek[1].snippet, 'sum')

  assert.throws(() => P.parseResponse('tavily', 'not json'), /Tavily 响应不是有效的 JSON/)
  assert.throws(() => P.parseResponse('unknown-x', '{}'), /不支持的搜索服务商/)
})

test('finalize: http(s) only, title collapse, paragraph snippet normalization and 800-char cap', { skip }, () => {
  const long = 'a'.repeat(799) + 'bc'
  const items = P.finalize(
    [
      { title: '  Hello \t  world\n', url: ' https://ok.example/ ', snippet: 'p1\n\n\n\n p2   words \n line3 \n\n' },
      { title: 'bad', url: 'javascript:alert(1)', snippet: 'x' },
      { title: 'no space', url: 'https://x.example/', snippet: long },
    ],
    5,
  )
  assert.equal(items.length, 2)
  assert.equal(items[0].title, 'Hello world')
  assert.equal(items[0].url, 'https://ok.example/')
  assert.equal(items[0].snippet, 'p1\n\np2 words\nline3')
  assert.equal(items[1].snippet, `${'a'.repeat(799)}b…`)
  assert.equal(P.finalize(items, 1).length, 1)
  assert.deepEqual(P.finalize(items, 0), [])
})

test('DuckDuckGo HTML: containers, ads skipped, uddg redirect decoded once, entities', { skip }, () => {
  const html = `
  <html><body>
    <div class="result results_links result--ad"><a class="result__a" href="https://ads.example/y.js">AD</a></div>
    <div class="result results_links">
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%253Fb%3D1&amp;rut=zz">Example &amp; <b>bold</b></a>
      <a class="result__snippet">Snippet &lt;one&gt;</a>
    </div>
    <div class="result">
      <a href="https://direct.example/page" class="result__a">Direct &#39;link&#39;</a>
      <div class="result__snippet">Second&nbsp;snippet</div>
    </div>
  </body></html>`
  const items = P.parseDuckDuckGoHtml(html)
  assert.equal(items.length, 2)
  assert.equal(items[0].title, 'Example & bold')
  assert.equal(items[0].url, 'https://example.com/a%3Fb=1')
  assert.equal(items[0].snippet, 'Snippet <one>')
  assert.equal(items[1].url, 'https://direct.example/page')
  assert.equal(items[1].title, "Direct 'link'")
  assert.equal(items[1].snippet, 'Second snippet')
  assert.equal(P.decodeDdgUrl('//x.example/y.js'), null)
  assert.equal(P.decodeDdgUrl('javascript:void(0)'), null)
})

test('DuckDuckGo HTML: global fallback, anomaly page and HTTP 202 guard', { skip }, () => {
  const flat = '<a class="result__a" href="https://a.example/">A</a><a class="result__snippet">sa</a><a class="result__a" href="https://b.example/">B</a>'
  const items = P.parseDuckDuckGoHtml(flat)
  assert.deepEqual(items, [
    { title: 'A', url: 'https://a.example/', snippet: 'sa' },
    { title: 'B', url: 'https://b.example/', snippet: '' },
  ])
  assert.throws(() => P.parseDuckDuckGoHtml('<html><div id="anomaly-modal">captcha</div></html>'), /风控拦截（异常页面）/)
  assert.deepEqual(P.parseDuckDuckGoHtml('<html><body>nothing</body></html>'), [])
  assert.throws(() => P.checkDdgStatus(202), /HTTP 202/)
  P.checkDdgStatus(200)
})

test('jump engines: 11 presets, template fill and custom engine validation', { skip }, () => {
  assert.equal(P.JUMP_ENGINES.length, 11)
  assert.equal(P.JUMP_ENGINES.filter(e => e.group === 'general').length, 5)
  assert.equal(P.JUMP_ENGINES.filter(e => e.group === 'site').length, 6)
  assert.equal(P.buildJumpUrl('https://www.bing.com/search?q={query}', 'a b&c'), 'https://www.bing.com/search?q=a%20b%26c')
  const custom = P.parseCustomEngines(JSON.stringify([
    { id: 'my_engine-1', name: 'Mine', template: 'https://search.example/?q={query}' },
    { id: 'BAD ID', name: 'x', template: 'https://a/?q={query}' },
    { id: 'noq', name: 'x', template: 'https://a/?q=1' },
    { id: 'noscheme', name: 'x', template: 'search.example/?q={query}' },
    { id: 'my_engine-1', name: 'dup', template: 'https://dup/?q={query}' },
    { id: 'huge', name: 'x'.repeat(41), template: 'https://a/?q={query}' },
  ]))
  assert.deepEqual(custom, [{ id: 'my_engine-1', name: 'Mine', template: 'https://search.example/?q={query}' }])
  assert.deepEqual(P.parseCustomEngines('{bad json'), [])
  assert.equal(P.parseCustomEngines(JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ id: `e${i}`, name: `E${i}`, template: 'https://e/?q={query}' })))).length, 20)
  assert.equal(P.resolveJumpTemplate('bing', custom), 'https://www.bing.com/search?q={query}')
  assert.equal(P.resolveJumpTemplate('my_engine-1', custom), 'https://search.example/?q={query}')
  assert.equal(P.resolveJumpTemplate('missing', custom), null)
  assert.equal(P.normalizeCustomEngines([{ id: 'ok', name: 'Ok', template: 'https://o/?q={query}' }, { id: 'bad', name: 'B', template: 'nope' }]), null)
})

test('config: settings parse, patch validation, diff writes and secret targets', { skip }, () => {
  const defaults = P.configFromSettings(() => undefined)
  assert.deepEqual(defaults, { provider: 'duckduckgo', mode: 'inline', searxngUrl: '', searxngUsername: '', searxngEngines: '', engine: 'bing', customEngines: [], aiSummary: false, maxResults: 10 })
  const map = {
    search_provider: 'searxng',
    search_mode: 'jump',
    search_searxng_url: 'http://127.0.0.1:8888',
    search_searxng_username: 'u',
    search_searxng_engines: 'google,bing',
    search_engine: 'github',
    search_custom_engines: JSON.stringify([{ id: 'c1', name: 'C1', template: 'https://c/?q={query}' }]),
    search_ai_summary: '1',
    search_max_results: '99',
  }
  const parsed = P.configFromSettings(k => map[k])
  assert.equal(parsed.provider, 'searxng')
  assert.equal(parsed.mode, 'jump')
  assert.equal(parsed.engine, 'github')
  assert.equal(parsed.aiSummary, true)
  assert.equal(parsed.maxResults, 50)
  const bad = P.configFromSettings(k => ({ search_provider: 'evil', search_searxng_url: 'ftp://x', search_max_results: 'abc', search_ai_summary: '0' })[k])
  assert.equal(bad.provider, 'duckduckgo')
  assert.equal(bad.searxngUrl, '')
  assert.equal(bad.maxResults, 10)
  assert.equal(bad.aiSummary, false)

  const { config, writes } = P.applyConfigPatch(defaults, { provider: 'tavily', maxResults: 5, aiSummary: true, engine: 'c1', customEngines: [{ id: 'c1', name: 'C1', template: 'https://c/?q={query}' }] })
  assert.equal(config.provider, 'tavily')
  assert.deepEqual(writes, {
    search_provider: 'tavily',
    search_engine: 'c1',
    search_custom_engines: JSON.stringify([{ id: 'c1', name: 'C1', template: 'https://c/?q={query}' }]),
    search_ai_summary: '1',
    search_max_results: '5',
  })
  assert.deepEqual(P.applyConfigPatch(defaults, { provider: 'duckduckgo' }).writes, {})
  assert.throws(() => P.applyConfigPatch(defaults, { provider: 'x' }), /不支持的搜索服务商/)
  assert.throws(() => P.applyConfigPatch(defaults, { mode: 'x' }), /mode 只能是/)
  assert.throws(() => P.applyConfigPatch(defaults, { maxResults: 51 }), /maxResults/)
  assert.throws(() => P.applyConfigPatch(defaults, { searxngUrl: 'ftp://x' }), /SearXNG/)
  assert.throws(() => P.applyConfigPatch(defaults, { engine: 'nope' }), /未知的跳转引擎/)
  const targets = P.secretTargets()
  assert.equal(targets.length, 16)
  assert.deepEqual(P.resolveSecretTarget('zhipu_key'), { patchKey: 'zhipu_key', settingName: 'search_zhipu_key', ref: 'MYCHAT_SETTING_SEARCH_ZHIPU_KEY' })
  assert.deepEqual(P.resolveSecretTarget('searxng_password'), { patchKey: 'searxng_password', settingName: 'search_searxng_password', ref: 'MYCHAT_SETTING_SEARCH_SEARXNG_PASSWORD' })
  assert.equal(P.resolveSecretTarget('nope'), null)
})

test('text helpers: entities, strict URI encoding, secret sanitizing, error bodies', { skip }, () => {
  assert.equal(P.decodeHtmlEntities('a &amp; b &#x27;c&#39; &nbsp;&unknown; &amp'), "a & b 'c'  &unknown; &amp")
  assert.equal(P.encodeUriComponentStrict("a b!'()*~-_."), 'a%20b%21%27%28%29%2A~-_.')
  assert.equal(P.sanitizeSecret('bad key tvly-secret-1 rejected', ' tvly-secret-1 '), 'bad key *** rejected')
  assert.equal(P.sanitizeSecret('nothing here', 'k'), 'nothing here')
  assert.equal(P.isHttpUrl('https://a.example/x'), true)
  assert.equal(P.isHttpUrl(' https://a.example/ '), true)
  assert.equal(P.isHttpUrl('https://a.example/a b'), false)
  assert.equal(P.isHttpUrl('ftp://a.example/'), false)
  assert.equal(P.formatHttpError(401, JSON.stringify({ error: { message: 'denied' } })), 'HTTP 401: denied')
  assert.equal(P.formatHttpError(500, 'oops'), 'HTTP 500')
  assert.equal(P.extractErrorMessage(JSON.stringify({ Response: { Error: { Code: '7', Message: 'rate' } } })), 'rate (Code 7)')
  assert.throws(() => P.validateQuery('   '), /不能为空/)
  assert.throws(() => P.validateQuery('x'.repeat(1001)), /搜索词过长/)
  assert.equal(P.validateQuery('  hello  '), 'hello')
  assert.equal(P.percentDecodeOnce('%2520'), '%20')
  assert.equal(P.truncateErrorMessage('y'.repeat(305)), 'y'.repeat(300) + '…')
})

test('executeRequest: same-origin redirect followed, cross-origin redirect not followed, caps enforced', { skip }, async () => {
  const calls = []
  const jsonRes = (status, body, headers = {}) => ({
    status,
    headers: { get: n => headers[n.toLowerCase()] ?? null },
    body: null,
    arrayBuffer: async () => new TextEncoder().encode(body).buffer,
  })
  // same-origin redirect then 200
  const fetchOk = async (url, init) => {
    calls.push({ url, init })
    if (url.endsWith('/start')) return jsonRes(302, '', { location: '/final' })
    return jsonRes(200, '{"ok":1}')
  }
  const ok = await P.executeRequest({ method: 'GET', url: 'https://api.example/start', headers: [['Authorization', 'Bearer k']] }, 'tavily', { fetchImpl: fetchOk, timeoutMs: 5000 })
  assert.deepEqual(ok, { status: 200, body: '{"ok":1}' })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].url, 'https://api.example/final')
  assert.equal(calls[0].init.redirect, 'manual')
  assert.equal(calls[0].init.headers.Authorization, 'Bearer k')

  // cross-origin redirect: returned as 3xx, never fetched
  const crossCalls = []
  const fetchCross = async (url, init) => {
    crossCalls.push(url)
    if (crossCalls.length === 1) return jsonRes(301, '', { location: 'https://evil.example/steal' })
    return jsonRes(200, 'should not happen')
  }
  const cross = await P.executeRequest({ method: 'GET', url: 'https://api.example/a', headers: [['x-api-key', 'k']] }, 'exa', { fetchImpl: fetchCross })
  assert.equal(cross.status, 301)
  assert.equal(crossCalls.length, 1)
  assert.equal(P.sameOrigin('https://a.example/x', 'https://A.example:443/y'), true)
  assert.equal(P.sameOrigin('http://a.example/x', 'https://a.example/x'), false)
  assert.equal(P.originOf('not a url'), null)

  // redirect loop cap
  let hops = 0
  const fetchLoop = async () => {
    hops += 1
    return jsonRes(302, '', { location: `/hop${hops}` })
  }
  await assert.rejects(() => P.executeRequest({ method: 'GET', url: 'https://api.example/hop0', headers: [] }, 'tavily', { fetchImpl: fetchLoop }), /重定向次数过多/)
  assert.equal(hops, P.MAX_REDIRECTS + 1)

  // content-length cap
  const fetchBig = async () => jsonRes(200, 'x', { 'content-length': String(20 * 1024 * 1024) })
  await assert.rejects(() => P.executeRequest({ method: 'GET', url: 'https://api.example/', headers: [] }, 'tavily', { fetchImpl: fetchBig }), /响应体过大/)
  // streaming cap
  const chunk = new Uint8Array(8)
  const streaming = {
    status: 200,
    headers: { get: () => null },
    body: { getReader: () => ({ read: (() => { let i = 0; return async () => (i++ < 3 ? { done: false, value: chunk } : { done: true }) })() }) },
  }
  await assert.rejects(() => P.executeRequest({ method: 'GET', url: 'https://api.example/', headers: [] }, 'tavily', { fetchImpl: async () => streaming, maxBytes: 16 }), /响应体过大/)
  // transport error
  await assert.rejects(() => P.executeRequest({ method: 'GET', url: 'https://api.example/', headers: [] }, 'tavily', { fetchImpl: async () => { throw new Error('ECONNREFUSED') } }), /Tavily 请求失败: ECONNREFUSED/)
})

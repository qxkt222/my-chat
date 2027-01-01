// @mychat/kernel-rss unit tests: HTML sanitizer / URL checks, RSS 2.0 + Atom + RDF parsing, OPML, feed CRUD +
// bounded fetch against a local loopback HTTP stub (ETag/Last-Modified, failures → lastError only), rolling
// retention, item state + search, Readability extraction, digests (deterministic + stub auxiliary model),
// events, persistence across restart, and the three read-only agent tools.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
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

// ── local loopback HTTP stub (no external network) ──────────────────────────────────────────────

const state = { feedVersion: 1, requests: [], failFeed: false, slowFeed: false, articleHits: 0 }

function rssXml(port, version) {
  const extra =
    (version >= 2
      ? `<item><title>第四篇 新文章</title><link>https://example.com/4</link><guid>guid-4</guid><pubDate>Thu, 07 Jan 2027 11:00:00 GMT</pubDate><description><![CDATA[<p>新增的第四篇：烘焙与咖啡。</p>]]></description></item>`
      : '') +
    (version >= 3
      ? `<item><title>第五篇 新内容</title><link>https://example.com/5</link><guid>guid-5</guid><pubDate>Fri, 08 Jan 2027 12:00:00 GMT</pubDate><description><![CDATA[<p>第五篇：更多咖啡与旅行。</p>]]></description></item>`
      : '')
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel>
  <title>测试订阅</title>
  <link>https://example.com/</link>
  <description>本地桩订阅</description>
  <item>
    <title>第一篇文章 &amp; 安全测试</title>
    <link>http://127.0.0.1:${port}/article.html</link>
    <guid isPermaLink="false">guid-1</guid>
    <pubDate>Mon, 04 Jan 2027 08:00:00 GMT</pubDate>
    <description><![CDATA[<p>摘要 <b>加粗</b><script>alert('xss')</script><img src="/img/pic.png" onerror="alert(1)"></p>]]></description>
    <content:encoded><![CDATA[<div onclick="evil()"><p>正文第一段：量子计算研究进展。</p><a href="javascript:alert(2)">坏链接</a><a href="https://example.com/ok">好链接</a><iframe src="https://evil.example"></iframe><img src="https://example.com/pic.png" onerror="steal()"></div>]]></content:encoded>
  </item>
  <item>
    <title>第二篇 预算</title>
    <link>https://example.com/2</link>
    <guid>guid-2</guid>
    <pubDate>Tue, 05 Jan 2027 09:30:00 GMT</pubDate>
    <description><![CDATA[<p>年度预算讨论：咖啡机采购。</p>]]></description>
  </item>
  <item>
    <title>第三篇 旅行</title>
    <link>https://example.com/3</link>
    <guid>guid-3</guid>
    <pubDate>Wed, 06 Jan 2027 10:00:00 GMT</pubDate>
    <description>旅行计划 纯文本描述</description>
  </item>
  <item>
    <title>重复的 guid 条目</title>
    <link>https://example.com/dup</link>
    <guid>guid-2</guid>
    <pubDate>Tue, 05 Jan 2027 09:31:00 GMT</pubDate>
    <description>same guid as item 2 — must dedupe</description>
  </item>
  ${extra}
</channel>
</rss>`
}

function atomXml(port) {
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom 示例源</title>
  <link rel="alternate" href="https://atom.example.com/"/>
  <icon>https://atom.example.com/icon.png</icon>
  <subtitle>atom 描述</subtitle>
  <entry>
    <id>urn:uuid:atom-1</id>
    <title>Atom 第一篇</title>
    <link rel="alternate" href="http://127.0.0.1:${port}/article.html"/>
    <published>2027-01-07T01:02:03Z</published>
    <updated>2027-01-07T01:02:03Z</updated>
    <author><name>Alice</name></author>
    <summary>Atom 摘要文本</summary>
    <content type="html">&lt;p&gt;Atom 正文 &lt;script&gt;bad()&lt;/script&gt;内容&lt;/p&gt;</content>
  </entry>
</feed>`
}

const RDF_XML = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel rdf:about="https://rdf.example.com/"><title>RDF 示例</title><link>https://rdf.example.com/</link><description>rdf 描述</description></channel>
  <item rdf:about="https://rdf.example.com/1"><title>RDF 第一篇</title><link>https://rdf.example.com/1</link><description>RDF 描述文本</description><dc:date>2027-01-08T00:00:00Z</dc:date><dc:creator>Bob</dc:creator></item>
</rdf:RDF>`

function articleHtml() {
  const para = 'Readability 正文段落：深入阅读这篇文章可以了解量子计算与咖啡机采购之间的有趣联系。'.repeat(6)
  return `<!doctype html><html><head><title>深入阅读</title></head><body>
  <nav><a href="/">首页</a></nav>
  <article>
    <h1>深入阅读：全文提取</h1>
    <p>${para}</p>
    <p>${para}</p>
    <p>第二段正文，包含 <a href="javascript:alert(1)">恶意链接</a> 与 <img src="/rel.png" onerror="alert(2)"> 图片。</p>
  </article>
  <script>document.write('should be dropped')</script>
  </body></html>`
}

let server = null
let base = ''

async function startStub() {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    state.requests.push({ path: url.pathname, headers: req.headers })
    if (url.pathname === '/feed.xml') {
      if (state.failFeed) {
        res.writeHead(500, { 'content-type': 'text/plain' })
        res.end('boom')
        return
      }
      const etag = `"feed-v${state.feedVersion}"`
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { etag, 'last-modified': 'Mon, 04 Jan 2027 08:00:00 GMT' })
        res.end()
        return
      }
      const body = Buffer.from(rssXml(server.address().port, state.feedVersion), 'utf8')
      res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8', etag, 'last-modified': 'Mon, 04 Jan 2027 08:00:00 GMT', 'content-length': body.length })
      res.end(body)
      return
    }
    if (url.pathname === '/atom.xml') {
      const body = Buffer.from(atomXml(server.address().port), 'utf8')
      res.writeHead(200, { 'content-type': 'application/atom+xml; charset=utf-8', 'content-length': body.length })
      res.end(body)
      return
    }
    if (url.pathname === '/rdf.xml') {
      const body = Buffer.from(RDF_XML, 'utf8')
      res.writeHead(200, { 'content-type': 'application/rdf+xml; charset=utf-8', 'content-length': body.length })
      res.end(body)
      return
    }
    if (url.pathname === '/bad.xml') {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('<html><body>this is not a feed</body></html>')
      return
    }
    if (url.pathname === '/notxml.xml') {
      res.writeHead(200, { 'content-type': 'application/xml' })
      res.end('<rss><channel><item>')
      return
    }
    if (url.pathname === '/article.html') {
      state.articleHits += 1
      const body = Buffer.from(articleHtml(), 'utf8')
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': body.length })
      res.end(body)
      return
    }
    if (url.pathname === '/redirect') {
      res.writeHead(302, { location: '/feed.xml' })
      res.end()
      return
    }
    if (url.pathname === '/huge.xml') {
      res.writeHead(200, { 'content-type': 'application/rss+xml' })
      res.end('x'.repeat(200_000))
      return
    }
    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('not found')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
}

async function stopStub() {
  if (server !== null) {
    const s = server
    server = null
    await new Promise(resolve => {
      const done = setTimeout(resolve, 300)
      if (typeof done.unref === 'function') done.unref()
      s.close(() => { clearTimeout(done); resolve() })
      try {
        s.closeAllConnections?.()
      } catch {
        /* ignore */
      }
    })
  }
}

function makeLlm(reply = 'AI-DIGEST-REPLY') {
  const calls = []
  const st = { reply, fail: null }
  const llm = {
    async prepareCall(config) {
      return {
        config,
        async *stream(options) {
          calls.push({ config, options })
          if (st.fail) throw new Error(st.fail)
          yield { type: 'text-delta', index: 0, text: st.reply }
          yield { type: 'finish', reason: { kind: 'completed' } }
        },
      }
    },
  }
  return { llm, calls, state: st }
}

async function boot({ dir = null, config = {}, llm = null, fetchImpl = undefined } = {}) {
  const root = dir ?? mkdtempSync(path.join(os.tmpdir(), 'mychat-w6d-rss-'))
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: path.join(root, 'data') })
  await ctx.plugin(storageDomain, { backend: 'json' })
  const tools = []
  const events = []
  const appEvents = []
  ctx.provide('tools', {
    register(tool) {
      tools.push(tool)
      return () => {}
    },
  })
  if (llm !== null) ctx.provide('llm', llm)
  ctx.on('mychat/app-event', ev => appEvents.push(ev))
  ctx.on('rss.items.fetched', payload => events.push(payload))
  const finalConfig = { autoRefresh: false, ...config }
  if (fetchImpl !== undefined) finalConfig.fetchImpl = fetchImpl
  await ctx.plugin(mod.default, finalConfig)
  const kernel = ctx.get('rss')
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

test('boot: ping reports implemented + registers rss_list_feeds/rss_search/rss_read_item', { skip }, async () => {
  const h = await boot()
  try {
    const ping = h.kernel.ping()
    assert.equal(ping.pong, true)
    assert.equal(ping.namespace, 'rss')
    assert.equal(ping.package, '@mychat/kernel-rss')
    assert.equal(ping.stub, false)
    assert.equal(ping.implemented, true)
    assert.deepEqual(h.tools.map(t => t.name).sort(), ['rss_list_feeds', 'rss_read_item', 'rss_search'])
    assert.deepEqual(ping.tools.slice().sort(), ['rss_list_feeds', 'rss_read_item', 'rss_search'])
  } finally {
    await h.cleanup()
  }
})

test('sanitizeHtml: malicious HTML is stripped (script/iframe/event handlers/javascript: links/encoded schemes/svg/form/style/data:text)', { skip }, () => {
  const s = mod.sanitizeHtml
  const evil = [
    '<p>Hello <b>world</b><script>alert(1)</script></p>',
    '<img src="https://x/i.png" onerror="alert(1)" onload="x()" alt="pic">',
    '<a href="javascript:alert(1)">click</a>',
    '<a href="java&#x09;script:alert(1)">tab</a>',
    '<a href="  JaVaScRiPt:alert(1)">mixed</a>',
    '<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;&#58;alert(1)">num</a>',
    '<a href="vbscript:msgbox(1)">vb</a>',
    '<a href="data:text/html,<script>alert(1)</script>">data</a>',
    '<iframe src="https://evil.example"></iframe><p>after</p>',
    '<svg onload="alert(1)"><circle/></svg><math><mi>m</mi></math>',
    '<div style="background:url(javascript:alert(1))" class="x" id="y" data-x="1">styled</div>',
    '<form action="https://evil.example"><input value="x"><button onclick="y">b</button></form>tail',
    '<object data="x.swf"></object><embed src="x.swf"><p>obj</p>',
    '<style>body{display:none}</style><p>visible</p>',
    '<img src="data:image/svg+xml;base64,PHN2Zz4=" alt="svg">',
    '<a href="//evil.example/x" ping="https://t.example">proto</a>',
    '<!-- comment --><p>ok</p>',
  ]
  const joined = s(evil.join('\n'))
  assert.equal(/<script/i.test(joined), false)
  assert.equal(/<iframe/i.test(joined), false)
  assert.equal(/<svg|<math|<object|<embed|<form|<input|<button|<style|<img[^>]*svg/i.test(joined), false)
  assert.equal(/\son[a-z]+\s*=/i.test(joined), false, 'no event handler attribute survives')
  assert.equal(/\sstyle\s*=/i.test(joined), false)
  assert.equal(/javascript:/i.test(joined), false)
  assert.equal(/vbscript:|data:text\/html/i.test(joined), false)
  assert.equal(joined.includes('alert(1)'), false, 'script body dropped, attribute payloads dropped')
  assert.ok(joined.includes('<p>Hello <b>world</b></p>'))
  assert.ok(joined.includes('after'))
  assert.ok(joined.includes('<p>visible</p>'))
  assert.ok(joined.includes('<p>obj</p>'))
  assert.ok(joined.includes('tail'))
  // allowed constructs are kept and hardened
  const ok = s('<p>a <a href="https://example.com/x?a=1&b=2" title="T" target="_self">link</a> <img src="https://example.com/p.png" alt="pic" width="20" height="10"></p><ul><li>one</li></ul><table><tr><td colspan="2">c</td></tr></table>')
  assert.ok(ok.includes('<a href="https://example.com/x?a=1&amp;b=2" rel="noopener noreferrer nofollow" target="_blank" title="T">link</a>'))
  assert.ok(ok.includes('<img src="https://example.com/p.png" alt="pic" loading="lazy" decoding="async" width="20" height="10">'))
  assert.ok(ok.includes('<td colspan="2">c</td>'))
  assert.ok(ok.includes('<li>one</li>'))
  // relative URLs resolve against baseUrl; unsafe schemes still die
  const rel = s('<a href="/docs/a">d</a><img src="/rel.png" onerror="x()"><a href="javascript:x()">j</a>', { baseUrl: 'https://site.example/blog/post' })
  assert.ok(rel.includes('href="https://site.example/docs/a"'))
  assert.ok(rel.includes('src="https://site.example/rel.png"'))
  assert.equal(rel.includes('javascript:'), false)
  const withData = s('<img src="data:image/png;base64,iVBORw0KGgo=" alt="png"><a href="mailto:a@b.example">mail</a>')
  assert.ok(withData.includes('src="data:image/png;base64,iVBORw0KGgo="'))
  assert.ok(withData.includes('href="mailto:a@b.example"'))
  // htmlToText strips markup + script text
  assert.equal(mod.htmlToText(s('<p>Hello <b>world</b> &amp; friends</p><script>evil()</script><ul><li>one</li><li>two</li></ul>')), 'Hello world & friends\none\ntwo')
  assert.equal(s(null), '')
  assert.equal(s(''), '')
  // safeUrl
  assert.equal(mod.safeUrl('https://a.example/x'), 'https://a.example/x')
  assert.equal(mod.safeUrl('HTTP://A.EXAMPLE'), 'HTTP://A.EXAMPLE')
  assert.equal(mod.safeUrl('java\tscript:alert(1)'), null)
  assert.equal(mod.safeUrl(' javascript:alert(1) '), null)
  assert.equal(mod.safeUrl('data:image/png;base64,AAAA', { allowDataImage: true }), 'data:image/png;base64,AAAA')
  assert.equal(mod.safeUrl('data:image/svg+xml;base64,AAAA', { allowDataImage: true }), null)
  assert.equal(mod.safeUrl('data:image/png;base64,AAAA'), null)
  assert.equal(mod.safeUrl('mailto:a@b.c'), null)
  assert.equal(mod.safeUrl('mailto:a@b.c', { allowMailto: true }), 'mailto:a@b.c')
  assert.equal(mod.safeUrl('/relative/path', { allowRelative: false }), null)
  assert.equal(mod.safeUrl('/relative/path'), '/relative/path')
  assert.equal(mod.safeUrl('javascript:alert(1)'.replace(':', '&#58;')), null)
})

test('feed parsers: RSS 2.0 (CDATA + content:encoded + enclosure), Atom, RDF; invalid documents throw rss/parse-failed', { skip }, () => {
  const rss = mod.parseFeedXml(`<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>T &amp; Co</title><link>https://ex.com/</link><item><title>A</title><link>https://ex.com/a</link><guid isPermaLink="false">g1</guid><pubDate>Mon, 04 Jan 2027 08:00:00 GMT</pubDate><description><![CDATA[<p>sum</p>]]></description><content:encoded><![CDATA[<p>full <b>body</b></p>]]></content:encoded><enclosure url="https://ex.com/i.jpg" type="image/jpeg"/></item><item><title>B</title><guid>g2</guid><description>plain &lt;b&gt;escaped&lt;/b&gt;</description></item></channel></rss>`)
  assert.equal(rss.format, 'rss')
  assert.equal(rss.title, 'T & Co')
  assert.equal(rss.siteUrl, 'https://ex.com/')
  assert.equal(rss.items.length, 2)
  assert.equal(rss.items[0].title, 'A')
  assert.equal(rss.items[0].guid, 'g1')
  assert.equal(rss.items[0].url, 'https://ex.com/a')
  assert.equal(rss.items[0].publishedAt, '2027-01-04T08:00:00.000Z')
  assert.equal(rss.items[0].summaryHtml, '<p>sum</p>')
  assert.equal(rss.items[0].contentHtml, '<p>full <b>body</b></p>')
  assert.equal(rss.items[0].imageUrl, 'https://ex.com/i.jpg')
  assert.equal(rss.items[1].guid, 'g2')
  assert.equal(rss.items[1].url, null)
  assert.equal(rss.items[1].publishedAt, null)
  assert.ok(rss.items[1].summaryHtml.includes('<b>escaped</b>'))
  assert.equal(mod.normalizeFeedDate('not a date'), null)
  assert.equal(mod.normalizeFeedDate('2027-01-08T00:00:00+08:00'), '2027-01-07T16:00:00.000Z')

  const atom = mod.parseFeedXml(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom 源</title><link rel="self" href="https://a.ex/self"/><link rel="alternate" href="https://a.ex/"/><icon>https://a.ex/icon.png</icon><entry><id>urn:x:1</id><title>E1</title><link rel="alternate" href="https://a.ex/1"/><updated>2027-01-07T01:02:03Z</updated><author><name>Alice</name></author><summary>sum</summary><content type="html">&lt;p&gt;body&lt;/p&gt;</content></entry></feed>`)
  assert.equal(atom.format, 'atom')
  assert.equal(atom.title, 'Atom 源')
  assert.equal(atom.siteUrl, 'https://a.ex/')
  assert.equal(atom.iconUrl, 'https://a.ex/icon.png')
  assert.equal(atom.items.length, 1)
  assert.equal(atom.items[0].url, 'https://a.ex/1')
  assert.equal(atom.items[0].author, 'Alice')
  assert.equal(atom.items[0].publishedAt, '2027-01-07T01:02:03.000Z')
  assert.ok(atom.items[0].contentHtml.includes('<p>body</p>'))

  const rdf = mod.parseFeedXml(RDF_XML)
  assert.equal(rdf.format, 'rdf')
  assert.equal(rdf.title, 'RDF 示例')
  assert.equal(rdf.items[0].author, 'Bob')
  assert.equal(rdf.items[0].publishedAt, '2027-01-08T00:00:00.000Z')
  assert.equal(rdf.items[0].guid, 'https://rdf.example.com/1')

  for (const bad of ['', '<html><body>nope</body></html>', '<rss><channel><item>', '<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY x "y">]><rss/>']) {
    assert.throws(() => mod.parseFeedXml(bad), err => err.code === 'rss/parse-failed', `expected rss/parse-failed for ${bad.slice(0, 30)}`)
  }
})

test('OPML: parse nested outlines (skips non-http), build + re-parse round trip, non-OPML rejected', { skip }, () => {
  const xml = `<?xml version="1.0"?><opml version="2.0"><head><title>subs</title></head><body>
  <outline text="科技" title="科技">
    <outline type="rss" text="Atom 源" title="Atom 源" xmlUrl="https://atom.example/feed.xml" htmlUrl="https://atom.example/"/>
    <outline type="rss" text="坏地址" xmlUrl="javascript:alert(1)"/>
  </outline>
  <outline type="rss" text="RSS 源" title="RSS 源" xmlUrl="http://example.com/rss.xml"/>
  </body></opml>`
  const parsed = mod.parseOpml(xml)
  assert.deepEqual(parsed.map(o => [o.title, o.xmlUrl]), [['Atom 源', 'https://atom.example/feed.xml'], ['RSS 源', 'http://example.com/rss.xml']])
  assert.equal(parsed[0].htmlUrl, 'https://atom.example/')
  const built = mod.buildOpml([{ title: 'A & "B"', url: 'https://a.example/feed.xml', siteUrl: 'https://a.example/' }, { title: '', url: 'https://b.example/rss' }])
  assert.ok(built.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">'))
  assert.ok(built.includes('title="A &amp; &quot;B&quot;"'))
  const round = mod.parseOpml(built)
  assert.deepEqual(round.map(o => [o.title, o.xmlUrl, o.htmlUrl]), [['A & "B"', 'https://a.example/feed.xml', 'https://a.example/'], ['https://b.example/rss', 'https://b.example/rss', null]])
  assert.throws(() => mod.parseOpml('<html></html>'), err => err.code === 'rss/parse-failed')
  assert.throws(() => mod.parseOpml(''), err => err.code === 'rss/parse-failed')
})

test('addFeed + refresh against the local stub: discovers title, sanitizes item HTML, dedupes guid, persists, emits rss.items.fetched', { skip }, async () => {
  await startStub()
  state.feedVersion = 1
  state.failFeed = false
  const h = await boot()
  try {
    const added = await h.kernel.addFeed({ url: `${base}/feed.xml` })
    assert.equal(added.created, true)
    assert.equal(added.fetched.ok, true)
    assert.equal(added.fetched.added, 3, '3 unique guids stored; the duplicate guid-2 entry is skipped')
    assert.equal(added.fetched.notModified, false)
    const feed = added.feed
    assert.equal(feed.title, '测试订阅', 'feed title discovered from the document')
    assert.equal(feed.siteUrl, 'https://example.com/')
    assert.equal(feed.unreadCount, 3)
    assert.equal(feed.itemCount, 3)
    assert.equal(feed.lastError, null)
    assert.equal(feed.etag, '"feed-v1"')
    assert.equal(feed.lastStatus, 200)

    // adding the same URL again returns the existing feed without refetching
    const before = state.requests.length
    const again = await h.kernel.addFeed({ url: `${base}/feed.xml` })
    assert.equal(again.existed, true)
    assert.equal(again.created, false)
    assert.equal(state.requests.length, before)

    const items = (await h.kernel.listItems({ feedId: feed.id })).items
    assert.equal(items.length, 3)
    assert.deepEqual(items.map(i => i.title), ['第三篇 旅行', '第二篇 预算', '第一篇文章 & 安全测试'], 'newest first; duplicate guid deduped')
    assert.equal(items.some(i => i.title === '重复的 guid 条目'), false)
    const xss = items.find(i => i.title.includes('第一篇文章'))
    assert.ok(xss, 'malicious item present')
    const full = await h.kernel.getItem(xss.id)
    assert.equal(full.item.contentHtml.includes('<script'), false)
    assert.equal(/onerror|onclick|javascript:/i.test(full.item.contentHtml), false)
    assert.equal(full.item.contentHtml.includes('<iframe'), false)
    assert.ok(full.item.contentHtml.includes('https://example.com/ok'), 'safe link kept')
    assert.ok(full.item.contentHtml.includes('rel="noopener noreferrer nofollow"'))
    assert.ok(full.item.contentHtml.includes('src="https://example.com/pic.png"'), 'safe image kept')
    assert.ok(full.item.contentHtml.includes('loading="lazy"'))
    assert.ok(full.item.contentText.includes('量子计算研究进展'))
    assert.equal(/alert\(|steal\(|evil\(\)/.test(full.item.contentText), false)
    // relative image in summary resolved against the feed URL
    assert.ok(full.item.summaryHtml.includes(`src="${base}/img/pic.png"`), `summaryHtml: ${full.item.summaryHtml}`)
    assert.equal(/alert\(|xss/.test(full.item.summaryHtml), false)
    assert.equal(xss.url, `${base}/article.html`)
    const plain = items.find(i => i.title === '第三篇 旅行')
    assert.equal(plain.summaryText, '旅行计划 纯文本描述')

    // records live under DSH_HOME/data/mychat_rss/<table>/<k(id)>.json
    const feedFile = path.join(h.dir, 'data', 'mychat_rss', 'feeds', `${k(feed.id)}.json`)
    const itemFile = path.join(h.dir, 'data', 'mychat_rss', 'items', `${k(xss.id)}.json`)
    assert.equal(existsSync(feedFile), true)
    assert.equal(existsSync(itemFile), true)
    assert.equal(JSON.parse(readFileSync(itemFile, 'utf8')).record.title, '第一篇文章 & 安全测试')

    // rss.items.fetched event: both channels, same payload object
    assert.equal(h.events.length, 1)
    const ev = h.events[0]
    assert.equal(ev.feedId, feed.id)
    assert.equal(ev.count, 3)
    assert.equal(ev.items.length, 3)
    assert.equal(h.appEvents.length, 1)
    assert.equal(h.appEvents[0].name, 'rss.items.fetched')
    assert.equal(h.appEvents[0].payload, ev)
  } finally {
    await h.cleanup()
    await stopStub()
  }
})

test('refresh: ETag/Last-Modified conditional GET → 304 notModified; new version adds only the new item; HTTP failures only set lastError', { skip }, async () => {
  await startStub()
  state.feedVersion = 1
  state.failFeed = false
  const h = await boot()
  try {
    const { feed } = await h.kernel.addFeed({ url: `${base}/feed.xml` })
    state.requests.length = 0
    const second = await h.kernel.refresh([feed.id])
    assert.equal(second.refreshed, 1)
    assert.equal(second.okCount, 1)
    assert.equal(second.added, 0)
    assert.equal(second.results[0].notModified, true)
    const req = state.requests.find(r => r.path === '/feed.xml')
    assert.equal(req.headers['if-none-match'], '"feed-v1"')
    assert.equal(req.headers['if-modified-since'], 'Mon, 04 Jan 2027 08:00:00 GMT')
    const after304 = (await h.kernel.getFeed(feed.id)).feed
    assert.equal(after304.lastStatus, 304)
    assert.equal(after304.lastError, null)
    assert.equal((await h.kernel.stats()).items, 3)

    // New server version → 200 with a new etag → only the new item is added.
    state.feedVersion = 2
    const third = await h.kernel.refresh()
    assert.equal(third.okCount, 1)
    assert.equal(third.added, 1)
    assert.equal(third.results[0].notModified, false)
    assert.equal((await h.kernel.stats()).items, 4)
    const latest = (await h.kernel.listItems({ limit: 1 })).items[0]
    assert.equal(latest.title, '第四篇 新文章')
    assert.equal(h.events.length, 2, 'one event per fetch that added items')

    // HTTP 500: refresh resolves with ok:false, feed.lastError updated, items untouched.
    state.failFeed = true
    const failed = await h.kernel.refresh([feed.id])
    assert.equal(failed.okCount, 0)
    assert.equal(failed.failCount, 1)
    assert.equal(failed.results[0].ok, false)
    assert.equal(failed.results[0].error, 'HTTP 500')
    const afterFail = (await h.kernel.getFeed(feed.id)).feed
    assert.equal(afterFail.lastError, 'HTTP 500')
    assert.equal(afterFail.lastStatus, 500)
    assert.equal((await h.kernel.stats()).items, 4)
    assert.equal(h.events.length, 2, 'failed fetch emits no event')

    // Invalid feed document at /bad.xml → lastError rss/parse-failed, addFeed still succeeds.
    const bad = await h.kernel.addFeed({ url: `${base}/bad.xml` })
    assert.equal(bad.created, true)
    assert.equal(bad.fetched.ok, false)
    assert.match(bad.feed.lastError, /not an RSS|not well-formed|feed/i)
    // Non-XML at /notxml.xml
    const notxml = await h.kernel.addFeed({ url: `${base}/notxml.xml` })
    assert.equal(notxml.fetched.ok, false)
    assert.ok(notxml.feed.lastError)
    // Unreachable network (connection refused on a closed loopback port) never throws.
    const dead = await h.kernel.addFeed({ url: 'http://127.0.0.1:1/feed.xml' })
    assert.equal(dead.created, true)
    assert.equal(dead.fetched.ok, false)
    assert.ok(typeof dead.feed.lastError === 'string' && dead.feed.lastError.length > 0)
    // Redirect: /redirect → /feed.xml (followed) — creates a feed whose items come from the target.
    state.failFeed = false
    const redirected = await h.kernel.addFeed({ url: `${base}/redirect` })
    assert.equal(redirected.fetched.ok, true)
    assert.ok(redirected.fetched.added >= 1)
  } finally {
    await h.cleanup()
    await stopStub()
  }
})

test('Atom feed via addFeed + maxFeedBytes bound + invalid URLs rejected', { skip }, async () => {
  await startStub()
  const h = await boot({ config: { maxFeedBytes: 50_000 } })
  try {
    const atom = await h.kernel.addFeed({ url: `${base}/atom.xml` })
    assert.equal(atom.fetched.ok, true)
    assert.equal(atom.fetched.added, 1)
    assert.equal(atom.feed.title, 'Atom 示例源')
    assert.equal(atom.feed.siteUrl, 'https://atom.example.com/')
    assert.equal(atom.feed.iconUrl, 'https://atom.example.com/icon.png')
    const items = (await h.kernel.listItems({ feedId: atom.feed.id })).items
    assert.equal(items.length, 1)
    assert.equal(items[0].title, 'Atom 第一篇')
    assert.equal(items[0].author, 'Alice')
    assert.equal(items[0].url, `${base}/article.html`)
    assert.equal(items[0].publishedAt, '2027-01-07T01:02:03.000Z')
    assert.equal(items[0].summaryText, 'Atom 摘要文本')
    const full = await h.kernel.getItem(items[0].id)
    assert.ok(full.item.contentHtml.includes('<p>Atom 正文 内容</p>'), `atom content: ${full.item.contentHtml}`)
    assert.equal(/<script|bad\(\)/.test(full.item.contentHtml), false)

    const rdf = await h.kernel.addFeed({ url: `${base}/rdf.xml` })
    assert.equal(rdf.fetched.ok, true)
    assert.equal(rdf.feed.title, 'RDF 示例')

    // Response larger than maxFeedBytes → rss/too-large, recorded on the feed, no throw.
    const huge = await h.kernel.addFeed({ url: `${base}/huge.xml` })
    assert.equal(huge.created, true)
    assert.equal(huge.fetched.ok, false)
    assert.equal(huge.fetched.code, 'rss/too-large')
    assert.match(huge.feed.lastError, /exceeds|bytes/)

    for (const badUrl of ['', 'not a url', 'javascript:alert(1)', 'file:///C:/x.xml', 'ftp://example.com/feed']) {
      await assert.rejects(() => h.kernel.addFeed({ url: badUrl }), err => err.code === 'rss/invalid-url', `expected rss/invalid-url for ${badUrl}`)
    }
    await assert.rejects(() => h.kernel.addFeed({ title: 'no url' }), err => err.code === 'rss/invalid-url')
  } finally {
    await h.cleanup()
    await stopStub()
  }
})

test('item state: markRead / markAllRead / toggleStar / toggleReadLater / setLabels + listItems filters, sort, pagination', { skip }, async () => {
  await startStub()
  state.feedVersion = 1
  state.failFeed = false
  const h = await boot()
  try {
    const { feed } = await h.kernel.addFeed({ url: `${base}/feed.xml` })
    const all = (await h.kernel.listItems({ feedId: feed.id, sort: 'oldest' })).items
    assert.equal(all.length, 3)
    assert.deepEqual(all.map(i => i.title), ['第一篇文章 & 安全测试', '第二篇 预算', '第三篇 旅行'])
    const [first, second, third] = all

    const mark = await h.kernel.markRead([first.id])
    assert.deepEqual(mark, { updated: 1, read: true })
    assert.equal((await h.kernel.listItems({ filter: 'unread' })).total, 2)
    assert.equal((await h.kernel.listItems({ filter: 'unread' })).unread, 2)
    assert.equal((await h.kernel.markRead(first.id, false)).updated, 1, 'single id + read:false → unread again')
    assert.equal((await h.kernel.listItems({ filter: 'unread' })).total, 3)
    assert.equal((await h.kernel.markRead('missing-id')).updated, 0)
    assert.equal((await h.kernel.markRead([first.id], true)).read, true)

    assert.deepEqual(await h.kernel.toggleStar(second.id), { id: second.id, starred: true })
    assert.deepEqual(await h.kernel.toggleReadLater(third.id), { id: third.id, readLater: true })
    assert.deepEqual(await h.kernel.setLabels(second.id, ['工作', ' 工作 ', '预算', '']), { id: second.id, labels: ['工作', '预算'] })
    await h.kernel.setLabels(third.id, ['工作'])
    assert.deepEqual((await h.kernel.listItems({ filter: 'starred' })).items.map(i => i.id), [second.id])
    assert.deepEqual((await h.kernel.listItems({ filter: 'readLater' })).items.map(i => i.id), [third.id])
    assert.deepEqual((await h.kernel.listItems({ filter: 'label', label: '工作' })).items.map(i => i.id).sort(), [second.id, third.id].sort())
    assert.deepEqual((await h.kernel.listItems({ label: '预算' })).items.map(i => i.id), [second.id])
    assert.equal((await h.kernel.listItems({ query: '咖啡机' })).total, 1, 'listItems query matches summary text')
    assert.equal((await h.kernel.listItems({ query: '旅行' })).items[0].id, third.id)

    // pagination
    const page1 = await h.kernel.listItems({ feedId: feed.id, limit: 2, offset: 0 })
    assert.equal(page1.items.length, 2)
    assert.equal(page1.total, 3)
    assert.equal(page1.hasMore, true)
    const page2 = await h.kernel.listItems({ feedId: feed.id, limit: 2, offset: 2 })
    assert.equal(page2.items.length, 1)
    assert.equal(page2.hasMore, false)
    assert.equal(new Set([...page1.items, ...page2.items].map(i => i.id)).size, 3)

    // feed unread counts (first was marked read above → 2 unread)
    assert.equal((await h.kernel.listFeeds()).feeds.find(f => f.id === feed.id).unreadCount, 2)
    const allRead = await h.kernel.markAllRead(feed.id)
    assert.equal(allRead.updated, 2)
    assert.equal((await h.kernel.listFeeds()).feeds.find(f => f.id === feed.id).unreadCount, 0)
    assert.equal((await h.kernel.markAllRead(feed.id)).updated, 0)

    // validation
    await assert.rejects(() => h.kernel.getItem('missing'), err => err.code === 'rss/not-found')
    await assert.rejects(() => h.kernel.toggleStar('missing'), err => err.code === 'rss/not-found')
    await assert.rejects(() => h.kernel.setLabels('missing', ['x']), err => err.code === 'rss/not-found')
    await assert.rejects(() => h.kernel.getFeed('missing'), err => err.code === 'rss/not-found')
  } finally {
    await h.cleanup()
    await stopStub()
  }
})

test('getItem extract:true fetches the article URL, runs Readability, sanitizes, caches on the item and does not refetch', { skip }, async () => {
  await startStub()
  state.feedVersion = 1
  state.failFeed = false
  state.articleHits = 0
  const h = await boot()
  try {
    const { feed } = await h.kernel.addFeed({ url: `${base}/feed.xml` })
    const xss = (await h.kernel.listItems({ feedId: feed.id })).items.find(i => i.title.includes('第一篇文章'))
    const got = await h.kernel.getItem(xss.id, { extract: true })
    assert.equal(got.extracted, true)
    assert.equal(got.extractError, undefined)
    assert.equal(state.articleHits, 1)
    assert.ok(got.item.contentText.includes('Readability 正文段落'))
    assert.ok(got.item.readabilityAt !== null)
    assert.equal(/<script|should be dropped|onerror|javascript:/.test(got.item.contentHtml), false)
    assert.ok(got.item.contentHtml.includes(`src="${base}/rel.png"`), 'relative image resolved against article URL')
    assert.equal(got.item.title, '第一篇文章 & 安全测试', 'feed title kept')
    assert.equal(got.feed.title, '测试订阅')
    const stored = JSON.parse(readFileSync(path.join(h.dir, 'data', 'mychat_rss', 'items', `${k(xss.id)}.json`), 'utf8')).record
    assert.equal(stored.readabilityAt !== null, true)
    assert.ok(stored.contentText.includes('Readability 正文段落'))
    // Second call: cached readabilityAt → no new article request.
    const again = await h.kernel.getItem(xss.id, { extract: true })
    assert.equal(again.extracted, false)
    assert.equal(state.articleHits, 1)

    // Extraction failure (404 / dead link) keeps the existing content and never throws.
    const second = (await h.kernel.listItems({ feedId: feed.id })).items.find(i => i.title === '第二篇 预算')
    const dead = await h.kernel.getItem(second.id, { extract: true })
    assert.equal(dead.extracted, false)
    assert.ok(dead.item.contentText.includes('咖啡机采购'))
    // force:true with a non-http item URL is a no-op
    const item = await h.kernel.getItem(second.id, { extract: true, force: true })
    assert.equal(item.extracted, false)
  } finally {
    await h.cleanup()
    await stopStub()
  }
})

test('search: keyword across title/summary/content, title ranks first, feedId filter, empty query', { skip }, async () => {
  await startStub()
  state.feedVersion = 2
  state.failFeed = false
  const h = await boot()
  try {
    const { feed } = await h.kernel.addFeed({ url: `${base}/feed.xml` })
    const coffee = await h.kernel.search('咖啡')
    assert.equal(coffee.total, 2, '第四篇 (title+summary) and 第二篇 (summary) mention 咖啡')
    assert.equal(coffee.results[0].title, '第四篇 新文章', 'title + summary hit ranks first')
    assert.ok(coffee.results.some(r => r.title === '第二篇 预算'), 'summary hit included')
    assert.ok(coffee.results[0].snippet.includes('咖啡'))
    assert.ok(coffee.results.every(r => r.feedTitle === '测试订阅'))
    const onlyBudget = await h.kernel.search('预算', { feedId: feed.id })
    assert.equal(onlyBudget.total, 1)
    assert.equal(onlyBudget.results[0].title, '第二篇 预算')
    assert.equal(onlyBudget.results[0].feedId, feed.id)
    assert.equal((await h.kernel.search('量子计算', { feedId: 'other-feed' })).total, 0)
    assert.deepEqual(await h.kernel.search('   '), { query: '', results: [], total: 0 })
    const limited = await h.kernel.search('咖啡', { limit: 1 })
    assert.equal(limited.results.length, 1)
    assert.equal(limited.total, 2)
    assert.equal((await h.kernel.search('不存在的关键词zzz')).total, 0)
  } finally {
    await h.cleanup()
    await stopStub()
  }
})

test('digest: deterministic markdown from unread items, stored + listed, AI summarises with the stub model, falls back when no model', { skip }, async () => {
  await startStub()
  state.feedVersion = 1
  state.failFeed = false
  const fixedNow = '2027-01-07T12:00:00.000Z'
  const h = await boot({ config: { now: () => fixedNow } })
  try {
    const { feed } = await h.kernel.addFeed({ url: `${base}/feed.xml` })
    const [first] = (await h.kernel.listItems({ feedId: feed.id, sort: 'oldest' })).items
    await h.kernel.markRead(first.id)
    const det = await h.kernel.digest({ ai: false, sinceHours: 0 })
    assert.equal(det.aiUsed, false)
    assert.equal(det.digest.itemIds.length, 2, 'only the 2 unread items are included')
    assert.equal(det.digest.feedIds[0], feed.id)
    assert.ok(det.markdown.startsWith('# RSS 日报 · 2027-01-07'))
    assert.ok(det.markdown.includes('## 测试订阅'))
    assert.ok(det.markdown.includes('[第二篇 预算](https://example.com/2)'))
    assert.ok(det.markdown.includes('咖啡机采购'))
    assert.equal(det.markdown.includes('第一篇文章'), false, 'read item excluded')
    assert.equal(det.markdown, det.digest.markdown)

    // feedIds / limit / title options
    const scoped = await h.kernel.digest({ ai: false, sinceHours: 0, limit: 1, title: '只看一条' })
    assert.equal(scoped.digest.title, '只看一条')
    assert.equal(scoped.digest.itemIds.length, 1)
    const none = await h.kernel.digest({ ai: false, feedIds: ['no-such-feed'], sinceHours: 0 })
    assert.equal(none.digest.itemIds.length, 0)
    assert.ok(none.markdown.includes('没有符合条件的未读条目'))

    // No llm service → ai default falls back to deterministic with aiError, never throws.
    const fallback = await h.kernel.digest({ sinceHours: 0 })
    assert.equal(fallback.aiUsed, false)
    assert.ok(typeof fallback.aiError === 'string' && fallback.aiError.length > 0)
    assert.ok(fallback.markdown.includes('第二篇 预算'))

    // digestList / getDigest / deleteDigest
    const listed = await h.kernel.digestList({ limit: 2 })
    assert.equal(listed.digests.length, 2)
    assert.equal(listed.total, 4)
    const allListed = await h.kernel.digestList({ limit: 10 })
    assert.equal(allListed.digests.length, 4)
    assert.equal(allListed.digests.some(d => d.title === '只看一条'), true)
    assert.ok(allListed.digests.every(d => d.preview.length > 0))
    const full = await h.kernel.getDigest(det.digest.id)
    assert.equal(full.digest.markdown, det.markdown)
    assert.equal((await h.kernel.deleteDigest(det.digest.id)).deleted, true)
    await assert.rejects(() => h.kernel.getDigest(det.digest.id), err => err.code === 'rss/not-found')
  } finally {
    await h.cleanup()
  }
  // With a stub auxiliary model: digest is summarised, stored with aiUsed:true.
  const { llm, calls, state: llmState } = makeLlm('AI 今日要点：\n- 咖啡机采购进入预算讨论')
  const h2 = await boot({ config: { now: () => fixedNow, aiTarget: { provider: 'stub', model: 'stub-digest' } }, llm })
  try {
    await h2.kernel.addFeed({ url: `${base}/feed.xml` })
    const ai = await h2.kernel.digest({ sinceHours: 0, instruction: '用要点形式' })
    assert.equal(ai.aiUsed, true)
    assert.equal(ai.aiError, undefined)
    assert.ok(ai.markdown.includes('AI 今日要点：'))
    assert.ok(ai.markdown.includes('由辅助模型生成'))
    assert.ok(ai.markdown.includes('## 条目列表'))
    assert.equal(ai.digest.aiUsed, true)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].config.provider, 'stub')
    assert.equal(calls[0].config.model, 'stub-digest')
    assert.ok(String(calls[0].options.system).includes('RSS'))
    const userText = String(calls[0].options.messages[0].content[0].text)
    assert.ok(userText.includes('用要点形式'))
    assert.ok(userText.includes('第二篇 预算'))
    // model failure → deterministic fallback with aiError
    llmState.fail = 'model boom'
    const failed = await h2.kernel.digest({ sinceHours: 0 })
    assert.equal(failed.aiUsed, false)
    assert.match(failed.aiError, /model boom/)
    assert.ok(failed.markdown.includes('第二篇 预算'))
  } finally {
    await h2.cleanup()
    await stopStub()
  }
})

test('rolling retention: per-feed newest N (starred/readLater exempt) and max age prune older items', { skip }, async () => {
  await startStub()
  state.feedVersion = 2
  state.failFeed = false
  const h = await boot({ config: { maxItemsPerFeed: 2 } })
  try {
    // v2 feed has 4 unique items; keep the 2 newest by publishedAt (第四篇 01-07, 第三篇 01-06).
    const { feed, fetched } = await h.kernel.addFeed({ url: `${base}/feed.xml` }, { fetch: false })
    assert.equal(fetched, null)
    const first = await h.kernel.refreshFeed(feed.id)
    assert.equal(first.ok, true)
    assert.equal(first.added, 4)
    assert.equal(first.pruned, 2)
    const kept = (await h.kernel.listItems({ feedId: feed.id, sort: 'newest' })).items
    assert.deepEqual(kept.map(i => i.title), ['第四篇 新文章', '第三篇 旅行'])
    // Star the oldest kept item, shrink retention to 1 and publish a 5th item: the starred item survives the prune.
    const oldest = kept[1]
    await h.kernel.toggleStar(oldest.id)
    await h.kernel.setRetention({ maxItemsPerFeed: 1 })
    state.feedVersion = 3
    const refetch = await h.kernel.refreshFeed(feed.id)
    assert.equal(refetch.ok, true)
    assert.equal(refetch.added, 1)
    assert.equal(refetch.pruned, 1, '第四篇 pruned; starred 第三篇 exempt')
    const refetch2 = await h.kernel.refreshFeed(feed.id)
    assert.equal(refetch2.added, 0, 'pruned guids stay remembered (seenGuids) and are not resurrected as unread')
    const after = (await h.kernel.listItems({ feedId: feed.id, sort: 'newest' })).items
    assert.deepEqual(after.map(i => i.title), ['第五篇 新内容', '第三篇 旅行'])
    assert.equal(after[1].starred, true)
  } finally {
    await h.cleanup()
  }
  // Max age: age retention is measured from fetchedAt. A freshly fetched item whose pubDate is already
  // older than maxAgeDays (archived/back-dated feed) is new to the user and must survive the refresh that
  // fetched it (W9-fix P1-1 regression: stub feed dated Dec 2025 on a 2027-01-01 clock was pruned to 0);
  // it is pruned only once it has been in the library longer than maxAgeDays. The newest-N cap still
  // ranks by publishedAt and applies immediately.
  const clock = { now: '2027-01-20T00:00:00.000Z' }
  const h2 = await boot({ config: { maxAgeDays: 2, now: () => clock.now } })
  try {
    const { feed } = await h2.kernel.addFeed({ url: `${base}/feed.xml` }, { fetch: false })
    // The stub items are dated 2027-01-04..08 → all older than 2 days relative to 2027-01-20.
    const res = await h2.kernel.refreshFeed(feed.id)
    assert.equal(res.ok, true)
    assert.equal(res.added, 5)
    assert.equal(res.pruned, 0, 'freshly fetched back-dated items are not age-pruned on the same refresh')
    const kept = await h2.kernel.listItems({ feedId: feed.id, sort: 'newest' })
    assert.equal(kept.total, 5)
    assert.equal(kept.unread, 5)
    // Advance the clock past maxAgeDays since fetch and force a 200 (new etag) so the refresh runs its
    // full path: the same 5 guids are already seen (added 0), and all 5 are now pruned by age.
    clock.now = '2027-01-23T00:00:01.000Z'
    state.feedVersion = 4
    const later = await h2.kernel.refreshFeed(feed.id)
    assert.equal(later.ok, true)
    assert.equal(later.added, 0, 'already-seen guids are not re-added')
    assert.equal(later.pruned, 5, 'items kept longer than maxAgeDays since fetch are age-pruned')
    assert.equal((await h2.kernel.listItems({ feedId: feed.id })).total, 0)
  } finally {
    await h2.cleanup()
  }
  // Newest-N cap (by publishedAt) still applies immediately to a freshly fetched back-dated feed.
  const h3 = await boot({ config: { maxAgeDays: 2, maxItemsPerFeed: 2, now: () => '2027-01-20T00:00:00.000Z' } })
  try {
    const { feed } = await h3.kernel.addFeed({ url: `${base}/feed.xml` }, { fetch: false })
    const res = await h3.kernel.refreshFeed(feed.id)
    assert.equal(res.ok, true)
    assert.equal(res.added, 5)
    assert.equal(res.pruned, 3, 'only the newest-N cap prunes, by publishedAt')
    const kept = await h3.kernel.listItems({ feedId: feed.id, sort: 'newest' })
    assert.equal(kept.total, 2)
    assert.deepEqual(kept.items.map(i => i.title), ['第五篇 新内容', '第四篇 新文章'])
  } finally {
    await h3.cleanup()
    await stopStub()
  }
})

test('OPML import/export round trip, duplicate skip, fetch option, feed update/remove, stats', { skip }, async () => {
  await startStub()
  state.feedVersion = 1
  state.failFeed = false
  const h = await boot()
  try {
    const opml = `<?xml version="1.0"?><opml version="2.0"><body>
      <outline text="RSS 源" title="RSS 源" type="rss" xmlUrl="${base}/feed.xml" htmlUrl="https://example.com/"/>
      <outline text="Atom 源" title="Atom 源" type="rss" xmlUrl="${base}/atom.xml"/>
      <outline text="坏地址" xmlUrl="javascript:alert(1)"/>
      <outline text="重复" xmlUrl="${base}/feed.xml"/>
    </body></opml>`
    const imported = await h.kernel.importOpml(opml)
    assert.equal(imported.parsed, 2, 'parseOpml keeps only unique http(s) xmlUrls (javascript: and the duplicate are dropped)')
    assert.equal(imported.added, 2)
    assert.equal(imported.skipped, 0)
    assert.equal(imported.feeds[0].title, 'RSS 源')
    assert.equal(imported.feeds[0].siteUrl, 'https://example.com/')
    assert.equal((await h.kernel.listFeeds()).total, 2)
    assert.equal((await h.kernel.stats()).items, 0, 'importOpml does not fetch unless asked')

    // re-import → all skipped
    const again = await h.kernel.importOpml(opml)
    assert.equal(again.added, 0)
    assert.equal(again.skipped, 2)

    // fetch:true fetches the newly added feeds
    const fetched = await h.kernel.importOpml(`<opml version="2.0"><body><outline text="RDF" xmlUrl="${base}/rdf.xml"/></body></opml>`, { fetch: true })
    assert.equal(fetched.added, 1)
    assert.equal(fetched.results.length, 1)
    assert.equal(fetched.results[0].ok, true)
    assert.equal(fetched.feeds[0].title, 'RDF 示例')

    // exportOpml → OPML that imports cleanly into another instance
    const exported = await h.kernel.exportOpml()
    assert.equal(exported.count, 3)
    assert.ok(exported.xml.includes(`xmlUrl="${base}/feed.xml"`))
    const h2 = await boot()
    try {
      const imported2 = await h2.kernel.importOpml(exported.xml)
      assert.equal(imported2.added, 3)
      assert.equal(imported2.skipped, 0)
      assert.deepEqual((await h2.kernel.listFeeds()).feeds.map(f => f.title).sort(), (await h.kernel.listFeeds()).feeds.map(f => f.title).sort())
    } finally {
      await h2.cleanup()
    }

    // updateFeed
    const feeds = (await h.kernel.listFeeds()).feeds
    const target = feeds.find(f => f.url.endsWith('/feed.xml'))
    const updated = await h.kernel.updateFeed(target.id, { title: '改名订阅', fetchIntervalMin: 60, enabled: false, siteUrl: 'https://renamed.example/' })
    assert.equal(updated.feed.title, '改名订阅')
    assert.equal(updated.feed.fetchIntervalMin, 60)
    assert.equal(updated.feed.enabled, false)
    assert.equal(updated.feed.siteUrl, 'https://renamed.example/')
    await assert.rejects(() => h.kernel.updateFeed(target.id, { title: '  ' }), err => err.code === 'rss/invalid-argument')
    await assert.rejects(() => h.kernel.updateFeed(target.id, { fetchIntervalMin: 1 }), err => err.code === 'rss/invalid-argument')
    await assert.rejects(() => h.kernel.updateFeed(target.id, { url: 'https://other.example/feed' }), err => err.code === 'rss/invalid-argument')
    await assert.rejects(() => h.kernel.updateFeed('missing', { title: 'x' }), err => err.code === 'rss/not-found')

    // refresh() without feedIds skips disabled feeds
    const onlyEnabled = await h.kernel.refresh()
    assert.equal(onlyEnabled.results.some(r => r.feedId === target.id), false, 'disabled feed skipped by auto refresh')
    // refreshDue respects fetchIntervalMin
    const due0 = await h.kernel.refreshDue()
    assert.equal(due0.refreshed, 0, 'intervals have not elapsed')

    // removeFeed
    const removed = await h.kernel.removeFeed(target.id)
    assert.equal(removed.deleted, true)
    assert.equal(removed.removedItems, 0)
    await assert.rejects(() => h.kernel.getFeed(target.id), err => err.code === 'rss/not-found')
    const stats = await h.kernel.stats()
    assert.equal(stats.feeds, 2)
    assert.equal(stats.items, 2, 'the Atom + RDF feed items remain')
    assert.equal(typeof stats.lastRefreshAt, 'string')
    await assert.rejects(() => h.kernel.importOpml('', {}), err => err.code === 'rss/invalid-argument')
    await assert.rejects(() => h.kernel.importOpml('<html/>', {}), err => err.code === 'rss/parse-failed')
    await assert.rejects(() => h.kernel.setRetention({ maxItemsPerFeed: 0 }), err => err.code === 'rss/invalid-argument')
  } finally {
    await h.cleanup()
    await stopStub()
  }
})

test('agent tools: rss_list_feeds / rss_search / rss_read_item run on cached data only (no network)', { skip }, async () => {
  await startStub()
  state.feedVersion = 1
  state.failFeed = false
  const h = await boot()
  try {
    const { feed } = await h.kernel.addFeed({ url: `${base}/feed.xml` })
    const requestsAfterAdd = state.requests.length
    const byName = Object.fromEntries(h.tools.map(t => [t.name, t]))
    const listed = await byName.rss_list_feeds.execute({})
    assert.equal(listed.count, 1)
    assert.equal(listed.feeds[0].id, feed.id)
    assert.equal(listed.feeds[0].title, '测试订阅')
    assert.equal(listed.feeds[0].unreadCount, 3)
    const found = await byName.rss_search.execute({ query: '咖啡机' })
    assert.equal(found.count, 1)
    assert.equal(found.results[0].title, '第二篇 预算')
    assert.ok(found.results[0].snippet.includes('咖啡机'))
    const filtered = await byName.rss_search.execute({ query: '咖啡机', feedId: 'other-feed' })
    assert.equal(filtered.count, 0)
    const read = await byName.rss_read_item.execute({ id: found.results[0].id })
    assert.equal(read.id, found.results[0].id)
    assert.equal(read.feedTitle, '测试订阅')
    assert.ok(read.contentText.includes('咖啡机采购'))
    assert.equal(read.starred, false)
    assert.equal(state.requests.length, requestsAfterAdd, 'tools never touch the network')
    await assert.rejects(() => byName.rss_read_item.execute({ id: 'missing' }), err => err.code === 'rss/not-found')
    assert.ok(read.summaryText.length <= 1000)
    assert.ok(read.contentText.length <= 8000)
  } finally {
    await h.cleanup()
    await stopStub()
  }
})

test('persistence across restart: feeds, items state and digests survive; ETag kept so the next refresh is a 304', { skip }, async () => {
  await startStub()
  state.feedVersion = 1
  state.failFeed = false
  const h = await boot()
  let feedId
  let starId
  let labelId
  let digestId
  try {
    const added = await h.kernel.addFeed({ url: `${base}/feed.xml` })
    feedId = added.feed.id
    const items = (await h.kernel.listItems({ feedId, sort: 'oldest' })).items
    starId = items[0].id
    labelId = items[1].id
    await h.kernel.markRead([items[0].id])
    await h.kernel.toggleStar(starId)
    await h.kernel.setLabels(labelId, ['稍后细读'])
    const d = await h.kernel.digest({ ai: false, sinceHours: 0 })
    digestId = d.digest.id
  } finally {
    await h.cleanup({ keepDir: true })
  }
  state.requests.length = 0
  const h2 = await boot({ dir: h.dir })
  try {
    const feed = (await h2.kernel.getFeed(feedId)).feed
    assert.equal(feed.title, '测试订阅')
    assert.equal(feed.etag, '"feed-v1"')
    assert.equal(feed.unreadCount, 2)
    const items = (await h2.kernel.listItems({ feedId, sort: 'oldest' })).items
    assert.equal(items.length, 3)
    assert.equal(items[0].read, true)
    assert.equal(items[0].starred, true)
    assert.deepEqual(items[1].labels, ['稍后细读'])
    const digest = await h2.kernel.getDigest(digestId)
    assert.ok(digest.digest.markdown.includes('第二篇 预算'))
    const refreshed = await h2.kernel.refresh([feedId])
    assert.equal(refreshed.results[0].notModified, true, 'persisted ETag makes the first post-restart refresh a 304')
    assert.equal(state.requests.find(r => r.path === '/feed.xml').headers['if-none-match'], '"feed-v1"')
  } finally {
    await h2.cleanup()
    await stopStub()
  }
})


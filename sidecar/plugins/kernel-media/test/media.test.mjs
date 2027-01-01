// @mychat/kernel-media unit tests: provider normalization, request builders, ComfyUI workflow rendering,
// response/probe parsers, image sniffing + base64 decoding, config model, progress hub and the capped HTTP
// transport (stub fetch). Pure entry only — run `node sidecar/build.mjs kernel-media` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PURE = path.join(HERE, '..', 'lib', 'pure.js')
const skip = existsSync(PURE) ? false : 'lib/pure.js missing (run `node sidecar/build.mjs kernel-media`)'
const P = skip ? null : await import(pathToFileURL(PURE).href)

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const PNG_B64 = Buffer.from(PNG).toString('base64')

test('provider enum: sd-local | sdwebui | comfyui | openai-images with legacy draw_engine mapping', { skip }, () => {
  assert.deepEqual([...P.IMAGE_PROVIDER_IDS], ['sd-local', 'sdwebui', 'comfyui', 'openai-images'])
  assert.equal(P.IMAGE_PROVIDERS.length, 4)
  assert.equal(P.normalizeImageProvider('sd-local'), 'sd-local')
  assert.equal(P.normalizeImageProvider(' SDWebUI '), 'sdwebui')
  assert.equal(P.normalizeImageProvider('comfyui'), 'comfyui')
  assert.equal(P.normalizeImageProvider('openai-images'), 'openai-images')
  assert.equal(P.normalizeImageProvider('openai'), 'openai-images')
  assert.equal(P.normalizeImageProvider('chat-model'), 'openai-images')
  assert.equal(P.normalizeImageProvider(''), 'openai-images')
  assert.equal(P.normalizeImageProvider(undefined), 'openai-images')
  assert.throws(() => P.normalizeImageProvider('midjourney'), /不支持的绘图服务商/)
  assert.equal(P.getImageProvider('sd-local').needsBaseUrl, false)
  assert.equal(P.getImageProvider('openai-images').needsKey, true)
})

test('URL helpers: normalizeBaseUrl / openaiApiUrl / openaiImagesUrl', { skip }, () => {
  assert.equal(P.normalizeBaseUrl('https://api.openai.com/v1/chat/completions'), 'https://api.openai.com')
  assert.equal(P.normalizeBaseUrl('http://localhost:7860/'), 'http://localhost:7860')
  assert.equal(P.normalizeBaseUrl('https://host/v1beta/openai/'), 'https://host/v1beta/openai')
  assert.equal(P.openaiApiUrl('http://localhost:11434', 'models'), 'http://localhost:11434/v1/models')
  assert.equal(P.openaiImagesUrl('https://api.openai.com'), 'https://api.openai.com/v1/images/generations')
  assert.equal(P.openaiImagesUrl('https://api.openai.com/v1/images/generations'), 'https://api.openai.com/v1/images/generations')
  assert.equal(P.openaiImagesUrl('https://host/v1beta/openai'), 'https://host/v1beta/openai/images/generations')
  assert.equal(P.truncateForError(` ${'e'.repeat(400)} `), `${'e'.repeat(300)}…`)
})

test('parseSize / parseDim defaults and bounds', { skip }, () => {
  assert.deepEqual(P.parseSize('512x768'), [512, 768])
  assert.deepEqual(P.parseSize('512X768'), [512, 768])
  assert.deepEqual(P.parseSize(''), [1024, 1024])
  assert.deepEqual(P.parseSize('abcx128'), [1024, 128])
  assert.deepEqual(P.parseSize('abcx12'), [1024, 1024])
  assert.deepEqual(P.parseSize('8192x32'), [1024, 1024])
  assert.deepEqual(P.parseSize(undefined), [1024, 1024])
  assert.deepEqual(P.parseSize('64x4096'), [64, 4096])
})

test('renderWorkflow: single-pass placeholders, JSON escaping, literal prompt tokens survive', { skip }, () => {
  const req = { prompt: 'a "quote"\n{{seed}} $&', negativePrompt: 'bad\\thing', model: 'sd-v1', size: '640x480', steps: 12, cfgScale: 5.5, seed: 42 }
  const rendered = P.renderWorkflow(P.DEFAULT_COMFY_WORKFLOW, req)
  const parsed = JSON.parse(rendered)
  assert.equal(parsed['6'].inputs.text, 'a "quote"\n{{seed}} $&')
  assert.equal(parsed['7'].inputs.text, 'bad\\thing')
  assert.equal(parsed['4'].inputs.ckpt_name, 'sd-v1')
  assert.equal(parsed['5'].inputs.width, 640)
  assert.equal(parsed['5'].inputs.height, 480)
  assert.equal(parsed['3'].inputs.seed, 42)
  assert.equal(parsed['3'].inputs.steps, 12)
  assert.equal(parsed['3'].inputs.cfg, 5.5)
  assert.equal(parsed['3'].inputs.sampler_name, 'euler')
  assert.equal(P.jsonEscape('a"b\nc'), 'a\\"b\\nc')
  const defaults = JSON.parse(P.renderWorkflow(P.DEFAULT_COMFY_WORKFLOW, { prompt: 'p', model: 'm', sampler: ' dpm ' }, 7))
  assert.equal(defaults['3'].inputs.seed, 7)
  assert.equal(defaults['3'].inputs.steps, 20)
  assert.equal(defaults['3'].inputs.cfg, 7)
  assert.equal(defaults['3'].inputs.sampler_name, 'dpm')
  assert.equal(defaults['5'].inputs.width, 1024)
  assert.equal(P.renderWorkflow('x {{unknown}} {{open', req), 'x {{unknown}} {{open')
})

test('comfyWorkflow: model required without a custom workflow; custom JSON parsed; bad JSON rejected', { skip }, () => {
  assert.throws(() => P.comfyWorkflow({ prompt: 'p' }), /ComfyUI 需要指定模型/)
  const custom = P.comfyWorkflow({ prompt: 'p', workflowJson: '{"1":{"class_type":"X","inputs":{"t":"{{prompt}}"}}}' })
  assert.equal(custom['1'].inputs.t, 'p')
  assert.throws(() => P.comfyWorkflow({ prompt: 'p', workflowJson: '{not json' }), /工作流 JSON 解析失败/)
  const withModel = P.comfyWorkflow({ prompt: 'p', model: 'ckpt' }, 99)
  assert.equal(withModel['4'].inputs.ckpt_name, 'ckpt')
  assert.equal(withModel['3'].inputs.seed, 99)
})

test('sdwebui / openai-images request bodies', { skip }, () => {
  const sd = P.buildSdWebuiBody({ prompt: 'cat', size: '512x512' })
  assert.deepEqual(sd, { prompt: 'cat', negative_prompt: '', width: 512, height: 512, steps: 20, cfg_scale: 7, sampler_name: 'Euler a', seed: -1, n: 1 })
  const sdc = P.buildSdWebuiBody({ prompt: 'cat', negativePrompt: 'dog', size: '640x480', steps: 8, cfgScale: 4.5, seed: 123, sampler: ' DPM ' })
  assert.equal(sdc.negative_prompt, 'dog')
  assert.equal(sdc.sampler_name, 'DPM')
  assert.equal(sdc.seed, 123)
  assert.equal(sdc.steps, 8)
  assert.deepEqual(P.buildOpenAiImagesBody({ prompt: 'cat' }), { prompt: 'cat', n: 1 })
  assert.deepEqual(P.buildOpenAiImagesBody({ prompt: 'cat', model: ' gpt-image-1 ', size: '1024x1024' }), { prompt: 'cat', n: 1, model: 'gpt-image-1', size: '1024x1024' })
})

test('response parsers: openai images, sd txt2img, comfy submit and history refs', { skip }, () => {
  assert.deepEqual(P.parseOpenAiImagesResponse({ data: [{ url: 'https://img.example/a.png' }, { b64_json: 'AAA' }] }), [{ url: 'https://img.example/a.png' }, { b64Json: 'AAA' }])
  assert.throws(() => P.parseOpenAiImagesResponse({ data: [] }), /图片接口未返回图片/)
  assert.throws(() => P.parseOpenAiImagesResponse({}), /响应缺少 data 数组/)
  assert.deepEqual(P.parseSdTxt2ImgResponse({ images: ['AAA', 'BBB'] }), ['AAA', 'BBB'])
  assert.throws(() => P.parseSdTxt2ImgResponse({}), /缺少 images 数组/)
  assert.throws(() => P.parseSdTxt2ImgResponse({ images: [] }), /未返回图片/)
  assert.throws(() => P.parseSdTxt2ImgResponse({ images: [1] }), /不是字符串/)

  assert.equal(P.parseComfySubmitResponse({ prompt_id: 'pid-1' }, ''), 'pid-1')
  assert.throws(() => P.parseComfySubmitResponse({ prompt_id: 'x', node_errors: { '3': { errors: ['e'] } } }, ''), /工作流节点错误/)
  assert.equal(P.parseComfySubmitResponse({ prompt_id: 'x', node_errors: {} }, ''), 'x')
  assert.throws(() => P.parseComfySubmitResponse({}, '{"node_errors":{}}'), /缺少 prompt_id/)

  const refs = P.comfyImageRefs({
    outputs: {
      '9': { images: [{ filename: 'a.png', subfolder: 'sub', type: 'output' }, { filename: '', type: 'output' }] },
      '10': { images: [{ filename: 'b.png' }], text: ['ignored'] },
      '11': { other: true },
    },
  })
  assert.deepEqual(refs, [
    { filename: 'a.png', subfolder: 'sub', type: 'output' },
    { filename: 'b.png', subfolder: '', type: 'output' },
  ])
  assert.deepEqual(P.comfyImageRefs({}), [])
})

test('probe parsers: comfy object_info, sd models/samplers, openai models', { skip }, () => {
  assert.deepEqual(P.parseComfyCheckpoints({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [['a.safetensors', 'b.ckpt']] } } } }), ['a.safetensors', 'b.ckpt'])
  assert.deepEqual(P.parseComfySamplers({ KSampler: { input: { required: { sampler_name: [['euler', 'dpmpp_2m']] } } } }), ['euler', 'dpmpp_2m'])
  assert.deepEqual(P.parseSdModels([{ title: 'T1', model_name: 'm1' }, { model_name: 'm2' }, null]), ['T1', 'm2'])
  assert.deepEqual(P.parseSdSamplers([{ name: 'Euler a' }, { name: 'DDIM' }, {}]), ['Euler a', 'DDIM'])
  assert.deepEqual(P.parseOpenAiModels({ data: [{ id: 'dall-e-3' }, { id: 'gpt-image-1' }] }), ['dall-e-3', 'gpt-image-1'])
  assert.deepEqual(P.parseOpenAiModels({}), [])
  assert.deepEqual(P.parseComfyCheckpoints({}), [])
})

test('image bytes: data-url stripping, base64 decode, size precheck, magic sniffing and naming', { skip }, () => {
  assert.equal(P.stripDataUrl('data:image/png;base64,AAAA'), 'AAAA')
  assert.equal(P.stripDataUrl('  AAAA  '), 'AAAA')
  assert.deepEqual([...P.decodeB64Image(`data:image/png;base64,${PNG_B64}`)], [...PNG])
  assert.throws(() => P.decodeB64Image(''), /Base64 解码失败/)
  assert.throws(() => P.decodeB64Image('A'.repeat(Math.ceil((P.MAX_IMAGE_BYTES * 4) / 3) + 16)), /图片超过大小上限/)
  assert.equal(P.sniffImageMime(PNG), 'image/png')
  assert.equal(P.sniffImageMime(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg')
  assert.equal(P.sniffImageMime(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])), 'image/webp')
  assert.equal(P.sniffImageMime(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), 'image/gif')
  assert.equal(P.sniffImageMime(Uint8Array.from([1, 2, 3, 4])), null)
  assert.equal(P.extensionFor('image/jpeg'), 'jpg')
  assert.equal(P.extensionFor('image/webp'), 'webp')
  assert.match(P.uniqueImageName('image/png'), /^gen-[0-9a-f]{32}\.png$/u)
  assert.equal(P.uniqueImageName('image/webp', 'abc-123'), 'gen-abc123.webp')
  assert.equal(typeof P.randomSeed(), 'number')
})

test('config: legacy draw_* defaults parsing, patch validation, diff writes and vault ref', { skip }, () => {
  const defaults = P.configFromSettings(() => undefined)
  assert.deepEqual(defaults, {
    provider: 'openai-images',
    baseUrl: '',
    model: '',
    defaults: { size: '1024x1024', steps: 20, cfgScale: 7, seed: -1, sampler: '' },
    comfyWorkflow: '',
    sd: { serverPath: '', modelPath: '', port: 0 },
  })
  const map = {
    draw_engine: 'sdwebui',
    draw_base_url: 'http://127.0.0.1:7860',
    draw_model: 'm1',
    draw_defaults: JSON.stringify({ size: '512x512', steps: 30, cfg_scale: 6.5, seed: 9, sampler: 'Euler' }),
    draw_comfy_workflow: '{"1":{}}',
    sd_server_path: 'C:/sd/sd-server.exe',
    sd_model_path: 'C:/sd/m.safetensors',
    sd_port: '7861',
  }
  const parsed = P.configFromSettings(k => map[k])
  assert.equal(parsed.provider, 'sdwebui')
  assert.equal(parsed.baseUrl, 'http://127.0.0.1:7860')
  assert.deepEqual(parsed.defaults, { size: '512x512', steps: 30, cfgScale: 6.5, seed: 9, sampler: 'Euler' })
  assert.deepEqual(parsed.sd, { serverPath: 'C:/sd/sd-server.exe', modelPath: 'C:/sd/m.safetensors', port: 7861 })
  assert.equal(P.configFromSettings(k => ({ draw_engine: 'chat-model', draw_defaults: 'not json', sd_port: 'x' })[k]).provider, 'openai-images')
  assert.equal(P.configFromSettings(k => ({ draw_defaults: 'not json', sd_port: 'x' })[k]).defaults.steps, 20)
  assert.equal(P.configFromSettings(k => ({ sd_port: '99999' })[k]).sd.port, 0)
  assert.equal(P.parseDrawDefaults(undefined).size, '1024x1024')

  const { config, writes } = P.applyMediaConfigPatch(defaults, {
    provider: 'comfyui',
    baseUrl: 'http://127.0.0.1:8188',
    model: 'ckpt',
    defaults: { size: '768x768', steps: 25, cfg_scale: 8 },
    sd: { modelPath: 'm.gguf', port: 0 },
  })
  assert.equal(config.provider, 'comfyui')
  assert.equal(config.defaults.cfgScale, 8)
  assert.deepEqual(writes, {
    draw_engine: 'comfyui',
    draw_base_url: 'http://127.0.0.1:8188',
    draw_model: 'ckpt',
    draw_defaults: JSON.stringify({ size: '768x768', steps: 25, cfgScale: 8, seed: -1, sampler: '' }),
    sd_model_path: 'm.gguf',
  })
  assert.deepEqual(P.applyMediaConfigPatch(defaults, {}).writes, {})
  assert.throws(() => P.applyMediaConfigPatch(defaults, { provider: 'x' }), /不支持的绘图服务商/)
  assert.throws(() => P.applyMediaConfigPatch(defaults, { baseUrl: 'ftp://x' }), /baseUrl/)
  assert.throws(() => P.applyMediaConfigPatch(defaults, { defaults: { steps: 0 } }), /defaults.steps/)
  assert.throws(() => P.applyMediaConfigPatch(defaults, { defaults: { size: 'big' } }), /defaults.size/)
  assert.throws(() => P.applyMediaConfigPatch(defaults, { sd: { port: 70000 } }), /sd.port/)
  assert.deepEqual(P.MEDIA_SECRET_TARGETS.map(t => [t.patchKey, t.ref]), [['draw_api_key', 'MYCHAT_SETTING_DRAW_API_KEY']])
  assert.equal(P.resolveSecretTarget('draw_api_key').settingName, 'draw_api_key')
  assert.equal(P.resolveSecretTarget('nope'), null)
})

test('progress hub: live fan-out, per-job filter, ring replay for finished jobs, ring pruning', { skip }, () => {
  const hub = new P.ImageProgressHub()
  const all = []
  const job1 = []
  const unsubAll = hub.subscribe(null, ev => all.push(ev))
  hub.publish({ jobId: 'j1', provider: 'sdwebui', phase: 'start', ts: 1 })
  const unsubJob = hub.subscribe('j1', ev => job1.push(ev))
  hub.publish({ jobId: 'j2', provider: 'sdwebui', phase: 'start', ts: 2 })
  hub.publish({ jobId: 'j1', provider: 'sdwebui', phase: 'done', ts: 3, images: 1 })
  assert.deepEqual(job1.map(e => e.phase), ['start', 'done'])
  assert.equal(all.length, 3)
  assert.equal(hub.isTerminal('j1'), true)
  assert.equal(hub.isTerminal('j2'), false)
  unsubAll()
  unsubJob()
  // late subscriber to a finished job gets the recorded events (incl. terminal)
  const late = []
  hub.subscribe('j1', ev => late.push(ev.phase))
  assert.deepEqual(late, ['start', 'done'])
  assert.deepEqual(hub.eventsOf('unknown'), [])
  for (let i = 0; i < P.MAX_RETAINED_JOBS + 5; i += 1) hub.publish({ jobId: `k${i}`, provider: 'x', phase: 'start', ts: i })
  assert.equal(hub.size, P.MAX_RETAINED_JOBS)
  assert.deepEqual(hub.eventsOf('j1'), [])
  // per-job event ring is bounded
  const hub2 = new P.ImageProgressHub()
  for (let i = 0; i < P.MAX_EVENTS_PER_JOB + 10; i += 1) hub2.publish({ jobId: 'long', provider: 'x', phase: 'polling', ts: i, attempt: i })
  assert.equal(hub2.eventsOf('long').length, P.MAX_EVENTS_PER_JOB)
  assert.equal(hub2.eventsOf('long')[0].attempt, 10)
})

test('fetchBytes / parseJsonBody / httpErrorOf / imageBytesOf with a stub fetch', { skip }, async () => {
  const enc = s => new TextEncoder().encode(s).buffer
  const mk = (status, body, headers = {}) => ({ status, headers: { get: n => headers[n.toLowerCase()] ?? null }, body: null, arrayBuffer: async () => enc(body) })
  const fetchStub = async (url, init) => {
    if (url === 'https://x/json') return mk(200, '{"a":1}', { 'content-type': 'application/json' })
    if (url === 'https://x/404') return mk(404, 'nope')
    if (url === 'https://x/big') return mk(200, 'x', { 'content-length': '999999' })
    if (url === 'https://x/img') return mk(200, 'PNGDATA', { 'content-type': 'image/png' })
    if (url === 'https://x/html') return mk(200, '<html>', { 'content-type': 'text/html; charset=utf-8' })
    if (url === 'https://x/empty') return mk(200, '', { 'content-type': 'image/png' })
    if (url === 'https://x/throw') throw new Error('ECONNREFUSED')
    return mk(500, init.body === '{"q":1}' ? 'echo' : 'other')
  }
  const ok = await P.fetchBytes('https://x/json', { method: 'GET' }, 'L', { fetchImpl: fetchStub })
  assert.deepEqual(P.parseJsonBody(ok, 'L'), { a: 1 })
  const notFound = await P.fetchBytes('https://x/404', { method: 'GET' }, 'SD WebUI', { fetchImpl: fetchStub })
  assert.equal(notFound.status, 404)
  assert.match(P.httpErrorOf(notFound, 'SD WebUI').message, /SD WebUI 错误 404: nope/)
  await assert.rejects(() => P.fetchBytes('https://x/big', { method: 'GET' }, 'L', { fetchImpl: fetchStub, maxBytes: 10 }), /响应体过大/)
  const img = await P.fetchBytes('https://x/img', { method: 'GET' }, 'L', { fetchImpl: fetchStub, maxBytes: P.MAX_IMAGE_BYTES })
  assert.equal(P.decodeText(P.imageBytesOf(img, 'L')), 'PNGDATA')
  const html = await P.fetchBytes('https://x/html', { method: 'GET' }, 'L', { fetchImpl: fetchStub })
  assert.throws(() => P.imageBytesOf(html, 'L'), /响应不是图片\(Content-Type: text\/html/)
  assert.throws(() => P.imageBytesOf(notFound, 'L'), /L 错误 404/)
  const empty = await P.fetchBytes('https://x/empty', { method: 'GET' }, 'L', { fetchImpl: fetchStub })
  assert.throws(() => P.imageBytesOf(empty, 'L'), /下载到的图片为空/)
  await assert.rejects(() => P.fetchBytes('https://x/throw', { method: 'POST', body: '{"q":1}' }, 'ComfyUI 提交失败', { fetchImpl: fetchStub }), /ComfyUI 提交失败: ECONNREFUSED/)
  assert.throws(() => P.parseJsonBody({ status: 200, contentType: '', bytes: new TextEncoder().encode('not json') }, 'L'), /L 解析响应失败/)
})

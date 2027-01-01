/**
 * Image generation pure logic for `@mychat/kernel-media`: provider normalization (legacy `draw_engine`
 * values `openai|sdwebui|comfyui` map onto `sd-local|sdwebui|comfyui|openai-images`), request builders,
 * ComfyUI workflow rendering, response parsers, probe parsers, base64/image sniffing and naming.
 * TS port of v0.5.0 `commands/draw/{openai,sdwebui,comfyui,probe,save,types}.rs` + `net/url.rs`.
 * Pure module (no I/O): bundled into `lib/index.js` and the unit-test entry `lib/pure.js`.
 */

export const MAX_IMAGE_BYTES = 32 * 1024 * 1024
export const COMFY_POLL_INTERVAL_MS = 1000
export const COMFY_TIMEOUT_MS = 600_000

export const IMAGE_PROVIDER_IDS = ['sd-local', 'sdwebui', 'comfyui', 'openai-images'] as const
export type ImageProviderId = (typeof IMAGE_PROVIDER_IDS)[number]

export interface ImageProviderMeta {
  id: ImageProviderId
  name: string
  needsBaseUrl: boolean
  needsKey: boolean
  defaultBaseUrl?: string
  description: string
}

export const IMAGE_PROVIDERS: readonly ImageProviderMeta[] = Object.freeze([
  { id: 'sd-local', name: '内置 sd-server', needsBaseUrl: false, needsKey: false, description: 'Rust 托管的 sd.cpp sd-server（host.call sd.status 取端口；sdwebui 兼容 API）' },
  { id: 'sdwebui', name: 'SD WebUI', needsBaseUrl: true, needsKey: false, defaultBaseUrl: 'http://127.0.0.1:7860', description: 'Stable Diffusion WebUI（/sdapi/v1/txt2img）' },
  { id: 'comfyui', name: 'ComfyUI', needsBaseUrl: true, needsKey: false, defaultBaseUrl: 'http://127.0.0.1:8188', description: 'ComfyUI（/prompt + /history 轮询 + /view 下载）' },
  { id: 'openai-images', name: 'OpenAI 兼容出图', needsBaseUrl: true, needsKey: true, defaultBaseUrl: 'https://api.openai.com', description: 'OpenAI Images API（/v1/images/generations：url 或 b64_json）' },
] as const)

/** Normalize a provider id; legacy `openai` and empty map to `openai-images` (v0.5.0 default engine). */
export function normalizeImageProvider(raw: unknown): ImageProviderId {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (value === '' || value === 'openai' || value === 'chat-model') return 'openai-images'
  if ((IMAGE_PROVIDER_IDS as readonly string[]).includes(value)) return value as ImageProviderId
  throw new Error(`不支持的绘图服务商: ${String(raw)}（可选 ${IMAGE_PROVIDER_IDS.join(' | ')}）`)
}

export function getImageProvider(id: string): ImageProviderMeta | undefined {
  return IMAGE_PROVIDERS.find(p => p.id === id)
}

// ── URL helpers ────────────────────────────────────────────────────────────

/** Strip trailing `/`, `/chat/completions` and a trailing `/vN`. */
export function normalizeBaseUrl(raw: string): string {
  let base = raw.trim().replace(/\/+$/u, '')
  if (base.endsWith('/chat/completions')) base = base.slice(0, -'/chat/completions'.length).replace(/\/+$/u, '')
  const slash = base.lastIndexOf('/')
  if (slash >= 0) {
    const segment = base.slice(slash + 1)
    if (/^v\d+$/u.test(segment)) base = base.slice(0, slash)
  }
  return base.replace(/\/+$/u, '')
}

export function hasVersionSegment(base: string): boolean {
  return base.split('/').some(seg => /^v[a-z0-9]*\d[a-z0-9]*$/iu.test(seg))
}

export function openaiApiUrl(baseUrl: string, tail: string): string {
  const base = normalizeBaseUrl(baseUrl)
  return hasVersionSegment(base) ? `${base}/${tail}` : `${base}/v1/${tail}`
}

/** OpenAI-compatible image generation endpoint; a full `…/images/generations` URL is kept as given. */
export function openaiImagesUrl(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl)
  if (base.endsWith('/images/generations')) return base
  return openaiApiUrl(base, 'images/generations')
}

export function truncateForError(body: string): string {
  const trimmed = body.trim()
  let count = 0
  let out = ''
  for (const ch of trimmed) {
    if (count >= 300) return `${out}…`
    out += ch
    count += 1
  }
  return trimmed
}

// ── request model ──────────────────────────────────────────────────────────

export interface DrawRequestInput {
  provider?: string
  baseUrl?: string
  apiKey?: string
  model?: string
  prompt: string
  negativePrompt?: string
  size?: string
  steps?: number
  cfgScale?: number
  seed?: number
  sampler?: string
  workflowJson?: string
}

function parseDim(raw: string | undefined): number {
  if (raw === undefined) return 1024
  const trimmed = raw.trim()
  if (!/^\d+$/u.test(trimmed)) return 1024
  const n = Number.parseInt(trimmed, 10)
  return n >= 64 && n <= 4096 ? n : 1024
}

/** Parse `WxH` (case-insensitive `x`); invalid/missing parts fall back to 1024. */
export function parseSize(size: string | undefined): [number, number] {
  const lower = (size ?? '').trim().toLowerCase()
  const parts = lower.split('x')
  return [parseDim(parts[0]), parseDim(parts[1])]
}

/** Random non-negative 63-bit seed for ComfyUI workflow rendering. */
export function randomSeed(): number {
  return Math.floor(Math.random() * 0x7fffffff)
}

/** Escape a string for embedding inside a JSON string literal (without the surrounding quotes). */
export function jsonEscape(value: string): string {
  const quoted = JSON.stringify(value)
  return quoted.slice(1, -1)
}

/** Built-in ComfyUI txt2img workflow (API format); placeholders are filled by {@link renderWorkflow}. */
export const DEFAULT_COMFY_WORKFLOW = `{
  "4": { "class_type": "CheckpointLoaderSimple", "inputs": { "ckpt_name": "{{model}}" } },
  "5": { "class_type": "EmptyLatentImage", "inputs": { "width": {{width}}, "height": {{height}}, "batch_size": 1 } },
  "6": { "class_type": "CLIPTextEncode", "inputs": { "text": "{{prompt}}", "clip": ["4", 1] } },
  "7": { "class_type": "CLIPTextEncode", "inputs": { "text": "{{negative}}", "clip": ["4", 1] } },
  "3": { "class_type": "KSampler", "inputs": { "seed": {{seed}}, "steps": {{steps}}, "cfg": {{cfg}}, "sampler_name": "{{sampler}}", "scheduler": "normal", "denoise": 1.0, "model": ["4", 0], "positive": ["6", 0], "negative": ["7", 0], "latent_image": ["5", 0] } },
  "8": { "class_type": "VAEDecode", "inputs": { "samples": ["3", 0], "vae": ["4", 2] } },
  "9": { "class_type": "SaveImage", "inputs": { "filename_prefix": "my-chat", "images": ["8", 0] } }
}`

/**
 * Single-pass placeholder replacement (`{{prompt}} {{negative}} {{model}} {{sampler}} {{seed}} {{steps}}
 * {{width}} {{height}} {{cfg}}`). Inserted text is never re-scanned, so a prompt containing `{{seed}}`
 * stays literal. Text values are JSON-escaped.
 */
export function renderWorkflow(template: string, req: DrawRequestInput, seedOverride?: number): string {
  const [width, height] = parseSize(req.size)
  const seed = typeof req.seed === 'number' && Number.isFinite(req.seed) ? Math.trunc(req.seed) : (seedOverride ?? randomSeed())
  const steps = typeof req.steps === 'number' && Number.isFinite(req.steps) ? Math.trunc(req.steps) : 20
  const cfg = typeof req.cfgScale === 'number' && Number.isFinite(req.cfgScale) ? req.cfgScale : 7.0
  const model = (req.model ?? '').trim()
  const sampler = (req.sampler ?? '').trim() || 'euler'
  const negative = req.negativePrompt ?? ''
  const replacements: Record<string, string> = {
    '{{prompt}}': jsonEscape(req.prompt ?? ''),
    '{{negative}}': jsonEscape(negative),
    '{{model}}': jsonEscape(model),
    '{{sampler}}': jsonEscape(sampler),
    '{{seed}}': String(seed),
    '{{steps}}': String(steps),
    '{{width}}': String(width),
    '{{height}}': String(height),
    '{{cfg}}': String(cfg),
  }
  let rendered = ''
  let rest = template
  for (;;) {
    const start = rest.indexOf('{{')
    if (start < 0) {
      rendered += rest
      return rendered
    }
    rendered += rest.slice(0, start)
    const after = rest.slice(start)
    const end = after.indexOf('}}')
    if (end < 0) {
      rendered += after
      return rendered
    }
    const token = after.slice(0, end + 2)
    const value = replacements[token]
    rendered += value !== undefined ? value : token
    rest = after.slice(end + 2)
  }
}

/** Render and parse the ComfyUI workflow (custom `workflowJson` or the built-in template). */
export function comfyWorkflow(req: DrawRequestInput, seedOverride?: number): Record<string, unknown> {
  const custom = (req.workflowJson ?? '').trim()
  if (custom.length === 0 && (req.model ?? '').trim().length === 0) throw new Error('ComfyUI 需要指定模型(checkpoint 名称)')
  const rendered = renderWorkflow(custom.length > 0 ? custom : DEFAULT_COMFY_WORKFLOW, req, seedOverride)
  try {
    return JSON.parse(rendered) as Record<string, unknown>
  } catch (error) {
    throw new Error(`工作流 JSON 解析失败: ${(error as Error).message}`)
  }
}

/** `POST /sdapi/v1/txt2img` body (SD WebUI and the bundled sd-server). */
export function buildSdWebuiBody(req: DrawRequestInput): Record<string, unknown> {
  const [width, height] = parseSize(req.size)
  const sampler = (req.sampler ?? '').trim() || 'Euler a'
  return {
    prompt: req.prompt,
    negative_prompt: req.negativePrompt ?? '',
    width,
    height,
    steps: typeof req.steps === 'number' && Number.isFinite(req.steps) ? Math.trunc(req.steps) : 20,
    cfg_scale: typeof req.cfgScale === 'number' && Number.isFinite(req.cfgScale) ? req.cfgScale : 7.0,
    sampler_name: sampler,
    seed: typeof req.seed === 'number' && Number.isFinite(req.seed) ? Math.trunc(req.seed) : -1,
    n: 1,
  }
}

/** `POST /v1/images/generations` body (OpenAI-compatible). */
export function buildOpenAiImagesBody(req: DrawRequestInput): Record<string, unknown> {
  const body: Record<string, unknown> = { prompt: req.prompt, n: 1 }
  const model = (req.model ?? '').trim()
  if (model.length > 0) body.model = model
  const size = (req.size ?? '').trim()
  if (size.length > 0) body.size = size
  return body
}

// ── response parsers ───────────────────────────────────────────────────────

/** `data[]` entries of an OpenAI images response: `{url?}` or `{b64Json?}` (raw b64_json string). */
export function parseOpenAiImagesResponse(json: unknown): Array<{ url?: string; b64Json?: string }> {
  const rec = json !== null && typeof json === 'object' ? (json as Record<string, unknown>) : {}
  const items = rec.data
  if (!Array.isArray(items)) throw new Error('响应缺少 data 数组')
  if (items.length === 0) throw new Error('图片接口未返回图片')
  return items.map(item => {
    const entry = (item ?? {}) as Record<string, unknown>
    const out: { url?: string; b64Json?: string } = {}
    if (typeof entry.url === 'string' && entry.url.trim().length > 0) out.url = entry.url
    if (typeof entry.b64_json === 'string') out.b64Json = entry.b64_json
    return out
  })
}

/** `images[]` (base64 strings) of a SD WebUI / sd-server txt2img response. */
export function parseSdTxt2ImgResponse(json: unknown): string[] {
  const rec = json !== null && typeof json === 'object' ? (json as Record<string, unknown>) : {}
  const images = rec.images
  if (!Array.isArray(images)) throw new Error('SD WebUI 响应缺少 images 数组')
  if (images.length === 0) throw new Error('SD WebUI 未返回图片')
  return images.map(image => {
    if (typeof image !== 'string') throw new Error('SD WebUI 图片条目不是字符串')
    return image
  })
}

export interface ComfyImageRef {
  filename: string
  subfolder: string
  type: string
}

/** Collect `outputs.<node>.images[]` image references from a ComfyUI history entry. */
export function comfyImageRefs(entry: unknown): ComfyImageRef[] {
  const refs: ComfyImageRef[] = []
  const outputs = entry !== null && typeof entry === 'object' ? (entry as Record<string, unknown>).outputs : undefined
  if (outputs === null || typeof outputs !== 'object' || Array.isArray(outputs)) return refs
  for (const output of Object.values(outputs as Record<string, unknown>)) {
    const images = output !== null && typeof output === 'object' ? (output as Record<string, unknown>).images : undefined
    if (!Array.isArray(images)) continue
    for (const image of images) {
      const rec = image !== null && typeof image === 'object' ? (image as Record<string, unknown>) : {}
      const filename = rec.filename
      if (typeof filename !== 'string' || filename.length === 0) continue
      refs.push({
        filename,
        subfolder: typeof rec.subfolder === 'string' ? rec.subfolder : '',
        type: typeof rec.type === 'string' ? rec.type : 'output',
      })
    }
  }
  return refs
}

/** ComfyUI `/prompt` response: prompt id (throws on `node_errors` or a missing id). */
export function parseComfySubmitResponse(json: unknown, rawBody = ''): string {
  const rec = json !== null && typeof json === 'object' ? (json as Record<string, unknown>) : {}
  const nodeErrors = rec.node_errors
  if (nodeErrors !== undefined && nodeErrors !== null) {
    const hasErrors = Array.isArray(nodeErrors) ? nodeErrors.length > 0 : typeof nodeErrors === 'object' ? Object.keys(nodeErrors as object).length > 0 : false
    if (hasErrors) throw new Error(`ComfyUI 工作流节点错误: ${truncateForError(JSON.stringify(nodeErrors))}`)
  }
  const promptId = rec.prompt_id
  if (typeof promptId !== 'string' || promptId.length === 0) throw new Error(`ComfyUI 响应缺少 prompt_id: ${truncateForError(rawBody)}`)
  return promptId
}

// ── image bytes helpers ────────────────────────────────────────────────────

export function tooLargeMessage(): string {
  return `图片超过大小上限（${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))} MiB），已中止下载`
}

/** Strip a leading `data:image/…;base64,` prefix (some SD WebUI builds return one). */
export function stripDataUrl(raw: string): string {
  const trimmed = raw.trim()
  const idx = trimmed.indexOf(';base64,')
  if (idx >= 0 && trimmed.startsWith('data:')) return trimmed.slice(idx + ';base64,'.length)
  return trimmed
}

/** Decode a base64 image payload with a size pre-check (≈ 3 bytes per 4 base64 chars). */
export function decodeB64Image(raw: string): Uint8Array {
  const payload = stripDataUrl(raw).replace(/\s+/gu, '')
  if (Math.floor(payload.length / 4) * 3 > MAX_IMAGE_BYTES) throw new Error(tooLargeMessage())
  if (payload.length === 0) throw new Error('Base64 解码失败: 空内容')
  return new Uint8Array(Buffer.from(payload, 'base64'))
}

/** Sniff PNG / JPEG / WebP / GIF magic bytes → mime; null when unsupported. */
export function sniffImageMime(bytes: Uint8Array): string | null {
  const starts = (sig: number[], offset = 0): boolean => sig.every((b, i) => bytes[offset + i] === b)
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (bytes.length >= 12 && starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp'
  if (starts([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || starts([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) return 'image/gif'
  return null
}

export function extensionFor(mime: string): string {
  switch (mime) {
    case 'image/png':
      return 'png'
    case 'image/jpeg':
      return 'jpg'
    case 'image/webp':
      return 'webp'
    default:
      return 'gif'
  }
}

/** UUID-based file name so concurrent generations never collide. */
export function uniqueImageName(mime: string, token?: string): string {
  const id = (token ?? '').replace(/[^a-zA-Z0-9]/gu, '') || globalThis.crypto.randomUUID().replace(/-/gu, '')
  return `gen-${id}.${extensionFor(mime)}`
}

// ── probe parsers ──────────────────────────────────────────────────────────

function stringsAt(value: unknown, pointer: string[]): string[] {
  let current: unknown = value
  for (const key of pointer) {
    if (current === null || typeof current !== 'object') return []
    current = (current as Record<string, unknown>)[key]
  }
  return Array.isArray(current) ? current.filter((item): item is string => typeof item === 'string') : []
}

/** ComfyUI `/object_info/CheckpointLoaderSimple` → checkpoint names. */
export function parseComfyCheckpoints(json: unknown): string[] {
  return stringsAt(json, ['CheckpointLoaderSimple', 'input', 'required', 'ckpt_name', '0'])
}

/** ComfyUI `/object_info/KSampler` → sampler names. */
export function parseComfySamplers(json: unknown): string[] {
  return stringsAt(json, ['KSampler', 'input', 'required', 'sampler_name', '0'])
}

/** SD WebUI `/sdapi/v1/sd-models` → `title || model_name` list. */
export function parseSdModels(json: unknown): string[] {
  if (!Array.isArray(json)) return []
  const out: string[] = []
  for (const item of json) {
    const rec = item !== null && typeof item === 'object' ? (item as Record<string, unknown>) : {}
    const name = typeof rec.title === 'string' ? rec.title : typeof rec.model_name === 'string' ? rec.model_name : undefined
    if (name !== undefined) out.push(name)
  }
  return out
}

/** SD WebUI `/sdapi/v1/samplers` → `name` list. */
export function parseSdSamplers(json: unknown): string[] {
  if (!Array.isArray(json)) return []
  const out: string[] = []
  for (const item of json) {
    const rec = item !== null && typeof item === 'object' ? (item as Record<string, unknown>) : {}
    if (typeof rec.name === 'string') out.push(rec.name)
  }
  return out
}

/** OpenAI `/v1/models` → `data[].id`. */
export function parseOpenAiModels(json: unknown): string[] {
  const rec = json !== null && typeof json === 'object' ? (json as Record<string, unknown>) : {}
  if (!Array.isArray(rec.data)) return []
  return rec.data.map((item: any) => item?.id).filter((id: unknown): id is string => typeof id === 'string')
}

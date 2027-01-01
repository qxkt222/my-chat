/**
 * Embedding primitives — exact TypeScript port of v0.5.0 `rag/embedder.rs` (git 9ebddc2).
 *
 *  - `keywordEmbed(text)` reproduces the Rust `keyword_embed` IEEE-754 float32 result bit for bit
 *    (golden vectors in test/golden-keyword-embed.json were produced by compiling the Rust function):
 *    lowercase → character bigrams hashed with djb2 over UTF-8 bytes mod 256 → word unigrams (trimmed of
 *    non-alphanumerics) → f32 L2 normalisation. JS doubles are exact for f32 +, × and ÷ of f32 inputs
 *    (24-bit mantissas fit in 53 bits), so `Math.fround` after each step equals the Rust f32 arithmetic.
 *  - `openai` provider: POST `<baseURL>/embeddings` {model,input} with a Bearer key resolved elsewhere
 *    (never stored or logged here), 3 attempts with exponential backoff on 429/5xx, strict response parsing.
 *  - Vector storage encoding `{encoding:'f32le-b64', dim, provider, data}` (02 C7).
 */

export const KEYWORD_EMBEDDING_DIM = 256
export const DEFAULT_OPENAI_EMBED_MODEL = 'text-embedding-3-small'
export const DEFAULT_OPENAI_EMBED_BASE_URL = 'https://api.openai.com/v1'

const ENCODER = new TextEncoder()
/** Rust `char::is_whitespace` / `str::split_whitespace` (Unicode White_Space; JS `\s` misses U+0085 and adds U+FEFF). */
const RUST_WHITESPACE_RUN = /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/u
/** Rust `char::is_alphanumeric` = Alphabetic || Numeric. */
const ALNUM_CODE_POINT = /^[\p{Alphabetic}\p{N}]$/u

/** djb2 over the UTF-8 bytes of `s`, reduced mod 256 (the Rust `hash_str(s) % 256` low byte). */
export function hashStringMod256(s: string): number {
  let h = 5381 & 0xff
  for (const b of ENCODER.encode(s)) h = (h * 33 + b) & 0xff
  return h
}

/**
 * Deterministic 256-dim keyword embedding (v0.5.0 `rag/embedder.rs:37-77`), bit-exact with Rust.
 * @param text - input text.
 * @returns a unit-length Float32Array(256) (all zeros for text without bigrams/words).
 */
export function keywordEmbed(text: string): Float32Array {
  const dim = KEYWORD_EMBEDDING_DIM
  const vec = new Float32Array(dim)
  const lower = String(text ?? '').toLowerCase()

  const chars = Array.from(lower)
  for (let i = 0; i + 1 < chars.length; i += 1) {
    vec[hashStringMod256(chars[i]! + chars[i + 1]!)]! += 1
  }

  for (const raw of lower.split(RUST_WHITESPACE_RUN)) {
    if (raw === '') continue
    const cps = Array.from(raw)
    let a = 0
    let b = cps.length
    while (a < b && !ALNUM_CODE_POINT.test(cps[a]!)) a += 1
    while (b > a && !ALNUM_CODE_POINT.test(cps[b - 1]!)) b -= 1
    if (b > a) vec[hashStringMod256(cps.slice(a, b).join(''))]! += 1
  }

  let sumSq = 0
  for (let i = 0; i < dim; i += 1) {
    const x = vec[i]!
    sumSq = Math.fround(sumSq + Math.fround(x * x))
  }
  const norm = Math.fround(Math.sqrt(sumSq))
  if (norm > 0) {
    for (let i = 0; i < dim; i += 1) vec[i] = Math.fround(vec[i]! / norm)
  }
  return vec
}

/** Encode f32 values as little-endian bytes (Rust `encode_embedding`). */
export function encodeEmbeddingBytes(values: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(values.length * 4)
  const view = new DataView(out.buffer)
  for (let i = 0; i < values.length; i += 1) view.setFloat32(i * 4, values[i]!, true)
  return out
}

/** Decode little-endian f32 bytes (Rust `decode_embedding`: trailing partial bytes are ignored). */
export function decodeEmbeddingBytes(bytes: Uint8Array): Float32Array {
  const count = Math.floor(bytes.byteLength / 4)
  const out = new Float32Array(count)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let i = 0; i < count; i += 1) out[i] = view.getFloat32(i * 4, true)
  return out
}

/** Stored embedding envelope (02 §4.5 / C7). */
export interface StoredEmbedding {
  encoding: 'f32le-b64'
  dim: number
  provider: string
  data: string
}

/** Wrap one vector as the stored `f32le-b64` envelope. */
export function encodeStoredEmbedding(values: ArrayLike<number>, provider: string): StoredEmbedding {
  const bytes = encodeEmbeddingBytes(values)
  return {
    encoding: 'f32le-b64',
    dim: values.length,
    provider,
    data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64'),
  }
}

/** Decode a stored envelope; returns null when the envelope is malformed or not `f32le-b64`. */
export function decodeStoredEmbedding(embedding: unknown): Float32Array | null {
  if (embedding === null || typeof embedding !== 'object') return null
  const e = embedding as Partial<StoredEmbedding>
  if (e.encoding !== 'f32le-b64' || typeof e.data !== 'string') return null
  try {
    return decodeEmbeddingBytes(new Uint8Array(Buffer.from(e.data, 'base64')))
  } catch {
    return null
  }
}

/** Cosine similarity; null on empty input or dimension mismatch (Rust `cosine_similarity`). */
export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number | null {
  if (a.length !== b.length || a.length === 0) return null
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!
    const y = b[i]!
    dot += x * y
    na += x * x
    nb += y * y
  }
  const denom = Math.sqrt(na * nb)
  return denom === 0 ? 0 : dot / denom
}

/** Canonical provider names. `openai` and `openai-compatible` both store as `openai` (old `embedding_provider`). */
export function normalizeProviderName(name: unknown): 'keyword' | 'openai' {
  const value = typeof name === 'string' ? name.trim().toLowerCase() : ''
  if (value === '' || value === 'keyword') return 'keyword'
  if (value === 'openai' || value === 'openai-compatible' || value === 'openai-compatible-embeddings') return 'openai'
  throw new Error(`knowledge: unsupported embedding provider "${String(name)}" (expected keyword or openai-compatible)`)
}

/** Fixed output dimensions of the known OpenAI embedding models (old `expected_dimension`); unknown models are not guessed. */
export function expectedEmbeddingDim(model: string): number | undefined {
  switch (model) {
    case 'text-embedding-3-small':
    case 'text-embedding-ada-002':
      return 1536
    case 'text-embedding-3-large':
      return 3072
    default:
      return undefined
  }
}

/** Resolve the embeddings endpoint from a base URL (trailing slash tolerated, full `/embeddings` URL accepted). */
export function embeddingsEndpoint(baseURL: string): string {
  const trimmed = String(baseURL ?? '').trim().replace(/\/+$/, '')
  if (trimmed === '') throw new Error('knowledge: embedding baseURL is empty')
  return trimmed.endsWith('/embeddings') ? trimmed : `${trimmed}/embeddings`
}

/** Strict parse of `{data:[{embedding:number[]}]}` (old `parse_embedding`: missing/empty/non-numeric/dim mismatch all throw). */
export function parseEmbeddingResponse(json: any, expectedDim: number | undefined): number[] {
  const raw = json?.data?.[0]?.embedding
  if (!Array.isArray(raw)) throw new Error('embedding API response has no data[0].embedding array')
  if (raw.length === 0) throw new Error('embedding API returned an empty embedding')
  const values: number[] = []
  for (const value of raw) {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('embedding API response contains a non-numeric element')
    values.push(value)
  }
  if (expectedDim !== undefined && values.length !== expectedDim) {
    throw new Error(`embedding API returned dimension ${values.length}, expected ${expectedDim}`)
  }
  return values
}

export interface OpenAiEmbedOptions {
  baseURL: string
  model: string
  apiKey?: string
  /** @internal test hooks */
  fetchImpl?: typeof fetch
  retryBaseMs?: number
  retryMaxAttempts?: number
  timeoutMs?: number
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isRetryableStatus(code: number): boolean {
  return code === 429 || (code >= 500 && code <= 599)
}

interface AttemptFailure {
  message: string
  retryable: boolean
}

/**
 * Call an OpenAI-compatible `/embeddings` endpoint (old `openai_embed`): up to 3 attempts, exponential
 * backoff from 500 ms on network errors / 429 / 5xx, no retry for other 4xx or malformed responses.
 */
export async function requestOpenAiEmbedding(text: string, options: OpenAiEmbedOptions): Promise<Float32Array> {
  const endpoint = embeddingsEndpoint(options.baseURL)
  const model = options.model || DEFAULT_OPENAI_EMBED_MODEL
  const expectedDim = expectedEmbeddingDim(model)
  const attempts = Math.max(1, Math.trunc(options.retryMaxAttempts ?? 3))
  let delay = Math.max(0, options.retryBaseMs ?? 500)
  const fetchImpl = options.fetchImpl ?? fetch
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (typeof options.apiKey === 'string' && options.apiKey !== '') headers.authorization = `Bearer ${options.apiKey}`
  const body = JSON.stringify({ model, input: text })

  let lastError = 'embedding request retries exhausted'
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let failure: AttemptFailure | undefined
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
      })
      if (!response.ok) {
        let detail = ''
        try {
          detail = (await response.text()).slice(0, 200)
        } catch {
          detail = ''
        }
        failure = { message: `embedding API error ${response.status}${detail !== '' ? `: ${detail}` : ''}`, retryable: isRetryableStatus(response.status) }
      } else {
        let json: unknown
        try {
          json = await response.json()
        } catch (error) {
          failure = { message: `embedding API response is not valid JSON: ${String((error as Error)?.message ?? error)}`, retryable: false }
        }
        if (failure === undefined) {
          try {
            return Float32Array.from(parseEmbeddingResponse(json, expectedDim))
          } catch (error) {
            failure = { message: String((error as Error)?.message ?? error), retryable: false }
          }
        }
      }
    } catch (error) {
      failure = { message: `embedding request failed: ${String((error as Error)?.message ?? error)}`, retryable: true }
    }
    lastError = failure?.message ?? lastError
    if (failure?.retryable !== true || attempt + 1 >= attempts) break
    if (delay > 0) await sleep(delay)
    delay *= 2
  }
  throw new Error(lastError)
}

export interface EmbedRequestConfig {
  provider?: string
  baseURL?: string
  model?: string
  credentialRef?: string
  fetchImpl?: typeof fetch
  retryBaseMs?: number
  retryMaxAttempts?: number
  timeoutMs?: number
}

export interface EmbedResult {
  vector: Float32Array
  provider: 'keyword' | 'openai'
  dim: number
}

/**
 * Embed one text with the requested provider. For `openai` the optional `credentialRef` is resolved through
 * `ctx.credentials.resolve` (vault ref, never cached or logged here); absent ref = unauthenticated endpoint
 * (local llama.cpp / compatible server).
 */
export async function embedText(
  text: string,
  config: EmbedRequestConfig | undefined,
  resolveCredential?: (ref: string) => Promise<string | undefined>
): Promise<EmbedResult> {
  const provider = normalizeProviderName(config?.provider)
  if (provider === 'keyword') {
    const vector = keywordEmbed(text)
    return { vector, provider: 'keyword', dim: KEYWORD_EMBEDDING_DIM }
  }
  let apiKey: string | undefined
  const ref = typeof config?.credentialRef === 'string' ? config.credentialRef.trim() : ''
  if (ref !== '') {
    if (resolveCredential === undefined) throw new Error(`knowledge: credential ${ref} cannot be resolved (credential provider unavailable)`)
    const value = await resolveCredential(ref)
    if (typeof value !== 'string' || value === '') throw new Error(`knowledge: credential ${ref} is not configured`)
    apiKey = value
  }
  const vector = await requestOpenAiEmbedding(text, {
    baseURL: config?.baseURL ?? DEFAULT_OPENAI_EMBED_BASE_URL,
    model: config?.model ?? DEFAULT_OPENAI_EMBED_MODEL,
    apiKey,
    fetchImpl: config?.fetchImpl,
    retryBaseMs: config?.retryBaseMs,
    retryMaxAttempts: config?.retryMaxAttempts,
    timeoutMs: config?.timeoutMs,
  })
  return { vector, provider: 'openai', dim: vector.length }
}

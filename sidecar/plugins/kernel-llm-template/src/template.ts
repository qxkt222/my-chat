/**
 * Legacy my-chat ApiTemplate rendering + SSE parsing, ported 1:1 from the 0.5.0 backend
 * (`src-tauri/src/commands/chat/template.rs`, `src-tauri/src/adapters/sse_parser.rs`) — pure
 * functions, no I/O, so the template bridge stays wire-compatible with old user templates.
 *
 * Pure data only: the template JSON lives in `mychat_models.legacy_adapters.<k(id)>.template`
 * with its `api_key_encrypted` replaced by an `@@secret:REF` marker; the key value is resolved at
 * request time through `ctx.credentials.resolve(MYCHAT_TPL_…)` and never logged.
 */
export const TEMPLATE_PROVIDER_ID = 'mychat-llm-template'
export const TEMPLATE_MODEL_PREFIX = 'tpl/'

export interface TemplateMessage {
  role: string
  content: string
}

export interface ApiTemplateLike {
  id?: string
  name?: string
  mode?: string
  api_url?: string
  api_key_encrypted?: string
  request_method?: string
  request_headers?: Record<string, string>
  request_body_template?: string
  sse_enabled?: boolean
  sse_data_prefix?: string
  sse_done_marker?: string
  sse_content_path?: string
  response_content_path?: string
  [key: string]: unknown
}

/** Template model id grammar: `tpl/<encodeURIComponent(adapterId)>/<model>` (model may contain `/`). */
export function encodeTemplateModelId(adapterId: string, model: string): string {
  return `${TEMPLATE_MODEL_PREFIX}${encodeURIComponent(adapterId)}/${model}`
}

export function decodeTemplateModelId(modelId: unknown): { adapterId: string; model: string } | undefined {
  if (typeof modelId !== 'string' || !modelId.startsWith(TEMPLATE_MODEL_PREFIX)) return undefined
  const rest = modelId.slice(TEMPLATE_MODEL_PREFIX.length)
  const slash = rest.indexOf('/')
  if (slash <= 0) return undefined
  let adapterId: string
  try {
    adapterId = decodeURIComponent(rest.slice(0, slash))
  } catch {
    return undefined
  }
  const model = rest.slice(slash + 1)
  if (adapterId === '' || model === '') return undefined
  return { adapterId, model }
}

function jsonOrEmptyString(value: string): string {
  try {
    return JSON.stringify(value)
  } catch {
    return '""'
  }
}

export interface TemplateBodyVars {
  model: string
  messages: TemplateMessage[]
  temperature: number
  apiKey: string
  systemPrompt: string
  maxTokens: number
}

function numberText(value: number): string {
  return Number.isFinite(value) ? String(value) : '0'
}

/**
 * Replace template variables in the body template (Rust `render_template_body`):
 * `{{model}}` / `{{api_key}}` / `{{system_prompt}}` are JSON-quoted strings, `{{messages}}` is the
 * JSON message array, `{{temperature}}` / `{{max_tokens}}` are bare numbers, `{{knowledge_context}}`
 * renders as `""` (knowledge injection moved to the knowledge plugin).
 */
export function renderTemplateBody(template: string, vars: TemplateBodyVars): string {
  const messagesJson = JSON.stringify(vars.messages.map(message => ({ role: message.role, content: message.content })))
  const replacements: Array<[string, string]> = [
    ['model', jsonOrEmptyString(vars.model)],
    ['messages', messagesJson],
    ['temperature', numberText(vars.temperature)],
    ['api_key', jsonOrEmptyString(vars.apiKey)],
    ['system_prompt', jsonOrEmptyString(vars.systemPrompt)],
    ['knowledge_context', '""'],
    ['max_tokens', numberText(vars.maxTokens)],
  ]
  let out = String(template ?? '')
  for (const [token, value] of replacements) {
    // Legacy templates are written both as `{{model}}` (0.5.0 default form: `"model": "{{model}}"`)
    // and as bare `{{messages}}`. When the placeholder sits inside JSON quotes, the quoted form is
    // replaced as a whole so the rendered document stays valid JSON; the bare form matches the Rust
    // renderer exactly (`serde_json::to_string` values for strings, bare numbers for temperature/max_tokens).
    out = out.split(`"{{${token}}}"`).join(value)
    out = out.split(`{{${token}}}`).join(value)
  }
  return out
}

/** Render request header values: every `{{api_key}}` occurrence becomes the resolved key. */
export function renderTemplateHeaders(headers: Record<string, string> | undefined, apiKey: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (headers === undefined || headers === null || typeof headers !== 'object') return out
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value !== 'string') continue
    out[name] = value.replaceAll('{{api_key}}', apiKey)
  }
  return out
}

/** `"$.choices[0].delta.content"` → `["choices","0","delta","content"]` (Rust `split_json_path`). */
export function splitJsonPath(path: unknown): string[] {
  const clean = String(path ?? '').trim().replace(/^\$/, '').replace(/^\./, '').trim()
  if (clean === '') return []
  const out: string[] = []
  for (const seg of clean.split('.')) {
    const open = seg.indexOf('[')
    if (open >= 0) {
      const key = seg.slice(0, open)
      const idx = seg.slice(open).replace(/^\[+/, '').replace(/\]+$/, '')
      if (key !== '') out.push(key)
      out.push(idx)
    } else if (seg !== '') {
      out.push(seg)
    }
  }
  return out
}

/** Extract a value from parsed JSON by segmented path (object key or array index). */
export function extractPath(value: unknown, path: string[]): unknown {
  let current: unknown = value
  for (const key of path) {
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(key)) return undefined
      current = current[Number(key)]
    } else if (typeof current === 'object' && current !== null) {
      current = (current as Record<string, unknown>)[key]
    } else {
      return undefined
    }
    if (current === undefined) return undefined
  }
  return current
}

/**
 * Strip the SSE data prefix. SSE allows `data:{…}` and `data: {…}`: try the configured prefix
 * literally, then (only when it ends with whitespace) its trimmed form followed by optional spaces.
 */
export function stripDataPrefix(prefix: string, line: string): string {
  if (prefix === '') return line
  if (line.startsWith(prefix)) return line.slice(prefix.length)
  const bare = prefix.replace(/\s+$/g, '')
  if (bare.length < prefix.length && line.startsWith(bare)) return line.slice(bare.length).replace(/^\s+/, '')
  return line
}

/** Top-level `error` field → readable message; `null`/empty/`{}` are not errors (Rust `top_level_error_message`). */
export function topLevelErrorMessage(json: unknown): string | undefined {
  if (typeof json !== 'object' || json === null || !('error' in json)) return undefined
  const error = (json as Record<string, unknown>).error
  if (error === null || error === undefined) return undefined
  let detail: string
  if (typeof error === 'string') {
    detail = error.trim()
  } else if (typeof error === 'object') {
    const message = (error as Record<string, unknown>).message
    detail = typeof message === 'string' ? message.trim() : JSON.stringify(error)
  } else {
    return undefined
  }
  detail = detail.trim()
  if (detail === '' || detail === '{}') return undefined
  return `流内错误: ${detail}`
}

export interface SseConfig {
  dataPrefix: string
  doneMarker: string
  contentPath: string[]
}

export function sseConfigFromTemplate(template: ApiTemplateLike): SseConfig {
  return {
    dataPrefix: typeof template.sse_data_prefix === 'string' ? template.sse_data_prefix : 'data: ',
    doneMarker: typeof template.sse_done_marker === 'string' ? template.sse_done_marker : '[DONE]',
    contentPath: splitJsonPath(template.sse_content_path),
  }
}

export type SseLineResult =
  | { type: 'none' }
  | { type: 'delta'; content: string }
  | { type: 'done' }
  | { type: 'error'; message: string }

/**
 * Parse one SSE line (Rust `parse_sse_chunk`): JSON payloads win over the done marker (an error
 * event whose message contains the marker is still an error); non-JSON lines equal to the done
 * marker end the stream; anything else is ignored.
 */
export function parseSseLine(config: SseConfig, rawLine: string): SseLineResult {
  const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
  const data = stripDataPrefix(config.dataPrefix, line)
  if (data === '' || data.startsWith(':')) return { type: 'none' }
  let json: unknown
  let isJson = true
  try {
    json = JSON.parse(data)
  } catch {
    isJson = false
  }
  if (isJson) {
    const message = topLevelErrorMessage(json)
    if (message !== undefined) return { type: 'error', message }
    const extracted = extractPath(json, config.contentPath)
    const content = typeof extracted === 'string' ? extracted : ''
    return { type: 'delta', content }
  }
  if (config.doneMarker !== '' && data.trim() === config.doneMarker) return { type: 'done' }
  return { type: 'none' }
}

/** Extract rendered text from a harness content block list (text blocks joined in order). */
export function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const block of content) {
    if (typeof block === 'object' && block !== null && (block as Record<string, unknown>).type === 'text') {
      const text = (block as Record<string, unknown>).text
      if (typeof text === 'string') out += text
    }
  }
  return out
}

/**
 * Convert harness GenerateOptions messages into the template's `system_prompt` + `{role, content}`
 * list. Leading system messages and `options.system` join into the system prompt (pi-ai
 * `splitSystemPrompt` convention); mid-conversation system text becomes a `<system-reminder>` user
 * message; tool results degrade to user text (legacy templates never supported tool calls).
 */
export function mapMessagesForTemplate(options: { system?: unknown; messages?: unknown }): { systemPrompt: string; messages: TemplateMessage[] } {
  const systemParts: string[] = []
  if (typeof options.system === 'string' && options.system !== '') systemParts.push(options.system)
  const rawMessages = Array.isArray(options.messages) ? options.messages : []
  let index = 0
  while (index < rawMessages.length) {
    const message = rawMessages[index] as Record<string, unknown> | undefined
    if (message === undefined || message === null || message.role !== 'system') break
    const text = textOfContent(message.content)
    if (text !== '') systemParts.push(text)
    index++
  }
  const messages: TemplateMessage[] = []
  for (; index < rawMessages.length; index++) {
    const message = rawMessages[index] as Record<string, unknown> | undefined
    if (message === undefined || message === null) continue
    const role = String(message.role ?? '')
    const text = textOfContent(message.content)
    if (role === 'assistant') messages.push({ role: 'assistant', content: text })
    else if (role === 'user') messages.push({ role: 'user', content: text })
    else if (role === 'developer') {
      if (text !== '') systemParts.push(text)
    } else if (role === 'system') {
      messages.push({ role: 'user', content: `<system-reminder>\n${text.replaceAll('</system-reminder>', '<\\/system-reminder>')}\n</system-reminder>` })
    } else if (role === 'tool') {
      messages.push({ role: 'user', content: text })
    } else {
      messages.push({ role: 'user', content: text })
    }
  }
  return { systemPrompt: systemParts.filter(part => part !== '').join('\n\n'), messages }
}

/** Harness failure code for an HTTP status from a template endpoint. */
export function classifyHttpStatus(status: number): string {
  if (status === 401 || status === 403) return 'AUTH'
  if (status === 429) return 'RATE_LIMIT'
  if (status === 408) return 'TIMEOUT'
  if (status >= 500) return 'SERVER'
  if (status >= 400) return 'INVALID_REQUEST'
  return 'UNKNOWN'
}

/** Clip an error body for the failure message (Rust `clip(&text, 2048)`). */
export function clipText(text: string, limit = 2048): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`
}

/** Append rendered JSON body as query parameters for GET templates (Rust `.query(&params)`). */
export function withQueryParams(url: string, renderedBody: string): string {
  let params: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(renderedBody)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) params = parsed as Record<string, unknown>
  } catch {
    params = {}
  }
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue
    search.append(key, typeof value === 'string' ? value : JSON.stringify(value))
  }
  const query = search.toString()
  if (query === '') return url
  return `${url}${url.includes('?') ? '&' : '?'}${query}`
}

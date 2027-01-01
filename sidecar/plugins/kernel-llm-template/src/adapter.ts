/**
 * `mychat-llm-template` LlmAdapter bridge (03 §7.1 last row, Q3): serves legacy my-chat
 * ApiTemplates (`adapters/*.json` → `mychat_models.legacy_adapters`) as one DSH provider route
 * `mychat-llm-template` through `ctx.llm.registerAdapter`.
 *
 * Model ids: `tpl/<encodeURIComponent(adapterId)>/<model>` — the adapter template supplies the
 * endpoint/headers/body template and the model name fills `{{model}}`. The template's
 * `{{api_key}}` is the adapter's vault reference `MYCHAT_TPL_<ADAPTER>` resolved live via
 * `ctx.credentials.resolve` on every request (never cached, never logged).
 *
 * Capability ceiling (same as the old template path): text-only streaming, no tool calls. The
 * adapter yields the harness StreamChunk vocabulary (block-start / text-delta / block-end / usage /
 * finish) and throws `LlmError` with the standard failure codes on HTTP/transport failures.
 */
import { LlmAdapter, LlmError, attributionHeaders } from '@deepseek-ai/dsh-llm'
import {
  classifyHttpStatus,
  clipText,
  decodeTemplateModelId,
  encodeTemplateModelId,
  extractPath,
  mapMessagesForTemplate,
  parseSseLine,
  renderTemplateBody,
  renderTemplateHeaders,
  splitJsonPath,
  sseConfigFromTemplate,
  TEMPLATE_PROVIDER_ID,
  withQueryParams,
} from './template'
import type { ApiTemplateLike } from './template'

export { TEMPLATE_PROVIDER_ID }

export interface TemplateAdapterEntry {
  key: string
  adapterId: string
  record: Record<string, any>
  credentialRef: string
}

export interface TemplateAdapterDeps {
  /** Current legacy adapters (snapshot of `mychat_models.legacy_adapters`). */
  listAdapters: () => TemplateAdapterEntry[]
  /** Current migrated legacy model records (snapshot of `mychat_models.models`). */
  listLegacyModels?: () => Array<Record<string, any>>
  /** Resolve a vault credential ref to its value (undefined when absent / vault unavailable). */
  resolveCredential: (ref: string) => Promise<string | undefined>
  /** HTTP implementation (tests inject a stub); defaults to globalThis.fetch. */
  fetchImpl?: typeof fetch
  /** Attribution headers (DSH contract: every provider request carries them); defaults to attributionHeaders(). */
  attribution?: () => Record<string, string>
}

function isTemplateObject(value: unknown): value is ApiTemplateLike {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeApiKey(raw: string | undefined): string {
  if (typeof raw !== 'string') return ''
  // Header values cannot carry CR/LF; a multi-key legacy config rotates comma-separated keys.
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  if (!trimmed.includes(',') && !/[\r\n]/.test(trimmed)) return trimmed
  const keys = trimmed.split(',').map(key => key.trim()).filter(key => key !== '' && !/[\r\n]/.test(key))
  if (keys.length === 0) return ''
  TemplateAdapter.keyCounter = (TemplateAdapter.keyCounter + 1) % keys.length
  return keys[TemplateAdapter.keyCounter]
}

export class TemplateAdapter extends LlmAdapter {
  static keyCounter = -1
  private readonly deps: TemplateAdapterDeps

  constructor(deps: TemplateAdapterDeps) {
    super()
    this.deps = deps
  }

  providerInfo(provider: string) {
    return { id: provider, name: '遗留自定义适配器模板' }
  }

  private findAdapter(adapterId: string): TemplateAdapterEntry | undefined {
    return this.deps.listAdapters().find(entry => entry.adapterId === adapterId)
  }

  /** Migrated legacy models whose old `provider` names this adapter → template model ids. */
  async listModels(provider: string) {
    if (provider !== TEMPLATE_PROVIDER_ID) return []
    const adapters = this.deps.listAdapters()
    const legacyModels = this.deps.listLegacyModels?.() ?? []
    const out: Array<{ provider: string; id: string; name: string }> = []
    const seen = new Set<string>()
    for (const adapter of adapters) {
      const template = isTemplateObject(adapter.record.template) ? adapter.record.template : {}
      const templateId = typeof template.id === 'string' && template.id !== '' ? template.id : adapter.adapterId
      const names = new Set([adapter.adapterId, templateId, String(adapter.record.id ?? '')])
      for (const record of legacyModels) {
        if (typeof record.provider !== 'string' || !names.has(record.provider)) continue
        const model = typeof record.model === 'string' ? record.model.trim() : ''
        if (model === '') continue
        const id = encodeTemplateModelId(adapter.adapterId, model)
        if (seen.has(id)) continue
        seen.add(id)
        out.push({ provider, id, name: `${String(adapter.record.name ?? adapter.adapterId)}: ${model}` })
      }
    }
    return out
  }

  async resolveModel(provider: string, model: string) {
    if (provider !== TEMPLATE_PROVIDER_ID) throw new LlmError(`mychat-llm-template does not own provider "${String(provider)}"`, 'NO_ADAPTER')
    const decoded = decodeTemplateModelId(model)
    if (decoded === undefined) throw new LlmError(`model "${String(model)}" is not a template model id (expected tpl/<adapter>/<model>)`, 'UNKNOWN_MODEL')
    const adapter = this.findAdapter(decoded.adapterId)
    if (adapter === undefined) throw new LlmError(`legacy template adapter "${decoded.adapterId}" does not exist`, 'UNKNOWN_MODEL')
    return { provider, id: model, name: `${String(adapter.record.name ?? decoded.adapterId)}: ${decoded.model}` }
  }

  async *stream(options: any): AsyncGenerator<Record<string, unknown>, void, unknown> {
    if (options === null || typeof options !== 'object') throw new LlmError('mychat-llm-template: stream options must be an object', 'INVALID_REQUEST')
    if (options.provider !== TEMPLATE_PROVIDER_ID) throw new LlmError(`mychat-llm-template does not own provider "${String(options.provider)}"`, 'NO_ADAPTER')
    // Legacy templates have no tool-call channel (03 §7.1): a tool list supplied by the agent
    // loop is ignored — the template body only carries model/messages/system prompt.
    const decoded = decodeTemplateModelId(options.model)
    if (decoded === undefined) throw new LlmError(`model "${String(options.model)}" is not a template model id (expected tpl/<adapter>/<model>)`, 'UNKNOWN_MODEL')
    const adapter = this.findAdapter(decoded.adapterId)
    if (adapter === undefined) throw new LlmError(`legacy template adapter "${decoded.adapterId}" does not exist`, 'UNKNOWN_MODEL')
    const template = adapter.record.template
    if (!isTemplateObject(template)) throw new LlmError(`legacy template adapter "${decoded.adapterId}" has no template object`, 'INVALID_CONFIG')
    const apiUrl = typeof template.api_url === 'string' ? template.api_url.trim().replace(/\/+$/g, '') : ''
    if (apiUrl === '') throw new LlmError(`legacy template adapter "${decoded.adapterId}" has no api_url`, 'INVALID_CONFIG')

    let apiKey = ''
    try {
      apiKey = normalizeApiKey(await this.deps.resolveCredential(adapter.credentialRef))
    } catch {
      apiKey = ''
    }

    const mapped = mapMessagesForTemplate(options)
    const temperature = typeof options.temperature === 'number' && Number.isFinite(options.temperature) ? options.temperature : 0.7
    const maxTokens = typeof options.maxTokens === 'number' && Number.isFinite(options.maxTokens) ? Math.max(0, Math.trunc(options.maxTokens)) : 0
    const renderedBody = renderTemplateBody(typeof template.request_body_template === 'string' ? template.request_body_template : '', {
      model: decoded.model,
      messages: mapped.messages,
      temperature,
      apiKey,
      systemPrompt: mapped.systemPrompt,
      maxTokens,
    })
    const method = typeof template.request_method === 'string' && template.request_method.toUpperCase() === 'GET' ? 'GET' : 'POST'
    let attribution: Record<string, string> = {}
    try {
      attribution = this.deps.attribution !== undefined ? this.deps.attribution() : attributionHeaders()
    } catch {
      attribution = {}
    }
    const renderedHeaders = renderTemplateHeaders(template.request_headers, apiKey)
    const headers: Record<string, string> = {}
    for (const [name, value] of Object.entries(attribution)) headers[name.toLowerCase()] = value
    for (const [name, value] of Object.entries(renderedHeaders)) {
      // template headers win except `user-agent`/`accept-encoding` which Node fetch manages itself
      if (name.toLowerCase() === 'user-agent' && renderedHeaders[name] !== undefined) {
        delete headers['user-agent']
      }
      headers[name] = value
    }

    const fetchImpl = this.deps.fetchImpl ?? globalThis.fetch
    const signal: AbortSignal | undefined = options.signal
    const url = method === 'GET' ? withQueryParams(apiUrl, renderedBody) : apiUrl
    let response: Response
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        ...(method === 'GET' ? {} : { body: renderedBody }),
        ...(signal === undefined ? {} : { signal }),
      })
    } catch (error) {
      if (signal?.aborted) throw new LlmError('template request aborted by caller', 'ABORTED', { cause: error })
      const detail = error instanceof Error ? error.message : String(error)
      throw new LlmError(`template request to ${apiUrl} failed: ${detail}`, 'TRANSPORT', { cause: error })
    }
    if (!response.ok) {
      let text = ''
      try {
        text = await response.text()
      } catch {
        text = ''
      }
      throw new LlmError(`API error ${response.status}: ${clipText(text)}`, classifyHttpStatus(response.status), { status: response.status })
    }

    const sseEnabled = template.sse_enabled === true
    const sseConfig = sseConfigFromTemplate(template)
    if (sseEnabled) {
      const contentType = (response.headers?.get?.('content-type') ?? '').toLowerCase()
      if (!response.body && contentType.includes('application/json')) {
        // Some relays answer a JSON body with HTTP 200 for SSE requests: parse it as one non-stream reply.
        const text = await response.text()
        yield* this.nonStreamChunks(text, template)
        return
      }
      const stream: any = response.body
      let content = ''
      let started = false
      let finished = false
      let buffer = ''
      let pendingStart: Record<string, unknown> | undefined
      let pendingDelta: string | undefined
      const handleLine = (line: string): void => {
        const result = parseSseLine(sseConfig, line)
        if (result.type === 'error') {
          const error = new LlmError(result.message, 'INVALID_RESPONSE')
          throw error
        }
        if (result.type === 'done') {
          finished = true
          return
        }
        if (result.type === 'delta' && result.content !== '') {
          content += result.content
          if (!started) {
            started = true
            pendingStart = { type: 'block-start', index: 0, blockType: 'text' }
          }
          pendingDelta = result.content
        }
      }
      const drain = function* (): Generator<Record<string, unknown>> {
        if (pendingStart !== undefined) {
          yield pendingStart
          pendingStart = undefined
        }
        if (pendingDelta !== undefined) {
          yield { type: 'text-delta', index: 0, text: pendingDelta }
          pendingDelta = undefined
        }
      }
      try {
        if (stream !== null && stream !== undefined && typeof stream.getReader === 'function') {
          const reader = stream.getReader()
          const decoder = new TextDecoder()
          try {
            while (!finished) {
              const { done, value } = await reader.read()
              if (done) break
              buffer += decoder.decode(value, { stream: true })
              let newline = buffer.indexOf('\n')
              while (newline >= 0 && !finished) {
                const line = buffer.slice(0, newline)
                buffer = buffer.slice(newline + 1)
                handleLine(line)
                yield* drain()
                newline = buffer.indexOf('\n')
              }
            }
            buffer += decoder.decode()
            if (!finished && buffer !== '') handleLine(buffer)
            yield* drain()
          } finally {
            try {
              await reader.cancel()
            } catch {
              /* stream already closed */
            }
          }
        } else if (typeof stream === 'string') {
          for (const line of stream.split('\n')) {
            if (finished) break
            handleLine(line)
            yield* drain()
          }
        }
      } catch (error) {
        if (error instanceof LlmError) throw error
        if (signal?.aborted) throw new LlmError('template request aborted by caller', 'ABORTED', { cause: error })
        const detail = error instanceof Error ? error.message : String(error)
        throw new LlmError(`template stream from ${apiUrl} failed: ${detail}`, 'TRANSPORT', { cause: error })
      }
      yield* this.sseTerminalChunks(content)
      return
    }

    const text = await response.text().catch(() => '')
    yield* this.nonStreamChunks(text, template)
  }

  private nonStreamChunks(text: string, template: ApiTemplateLike): Generator<Record<string, unknown>> {
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      throw new LlmError(`Parse body: template endpoint did not answer with JSON (${clipText(text, 200)})`, 'MALFORMED_RESPONSE')
    }
    const streamError = json !== null && typeof json === 'object' && 'error' in (json as Record<string, unknown>) ? (json as Record<string, unknown>).error : undefined
    if (streamError !== undefined && streamError !== null) {
      const message = (() => {
        if (typeof streamError === 'string') return streamError.trim()
        const m = (streamError as Record<string, unknown>).message
        return typeof m === 'string' ? m.trim() : JSON.stringify(streamError)
      })()
      if (message !== '' && message !== '{}') throw new LlmError(`流内错误: ${message}`, 'INVALID_RESPONSE')
    }
    const extracted = extractPath(json, splitJsonPath(template.response_content_path))
    const content = typeof extracted === 'string' ? extracted : ''
    return this.terminalChunks(content)
  }

  /** Close an SSE turn: the deltas were already streamed; emit block-end + usage + finish. */
  private *sseTerminalChunks(content: string): Generator<Record<string, unknown>> {
    if (content === '') {
      yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
      yield { type: 'finish', reason: { kind: 'error', failure: { message: 'model returned a completed response with no content', code: 'EMPTY_RESPONSE' } } }
      return
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: content } }
    yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }

  /** Emit block-start, text-delta, block-end, usage, finish for a non-streaming JSON reply. */
  private *terminalChunks(content: string): Generator<Record<string, unknown>> {
    if (content === '') {
      yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
      yield { type: 'finish', reason: { kind: 'error', failure: { message: 'model returned a completed response with no content', code: 'EMPTY_RESPONSE' } } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: content }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: content } }
    yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/**
 * @mychat/kernel-translate — `translate` Remote namespace (owner W5-F).
 *
 * External engines (Google / DeepL / LibreTranslate) read their legacy `translate_*` settings from the shared
 * `mychat_settings` domain and the DeepL key from the DPAPI vault (`ctx.credentials`, ref
 * `MYCHAT_SETTING_DEEPL_KEY`); the local engine defaults to the `local-llama` route from `mychat_models`;
 * the `auxiliary` engine runs one-shot calls over DSH `ctx.llm` with the translation auxiliary slot
 * (`mychat_models.auxiliary.translation`, else the primary default model). Wire parameters are plain
 * identifiers (SRC mode); `signal` is the optional cancellation last parameter.
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { markRemoteMethods } from './remote-marker'
import { TranslateService } from './service'

const PACKAGE = '@mychat/kernel-translate'

function toRemoteError(error: unknown, fallbackCode: string, fallbackMessage: string): RemoteError {
  if (error !== null && typeof error === 'object' && (error as { isDSHRemoteError?: unknown }).isDSHRemoteError === true) {
    return error as RemoteError
  }
  const code = (error as { code?: unknown } | null | undefined)?.code
  const message = error instanceof Error ? error.message : String(error ?? '')
  const normalizedCode = typeof code === 'string' && code.includes('/') ? code : fallbackCode
  return new RemoteError(normalizedCode, message.length > 0 ? message : fallbackMessage)
}

export class TranslateKernel extends TypertRemoteService {
  static inject: string[] = []
  private service!: TranslateService

  constructor(ctx: Context) {
    super(ctx, 'translate')
  }

  async [Service.init]() {
    const ctx = this.ctx as any
    this.service = new TranslateService(ctx)
    ctx.effect(() => async () => {
      await this.service.dispose()
    }, 'kernel-translate.dispose')
  }

  /** Liveness probe (W3 S1 contract; `stub:true` kept for w3-smoke compatibility, `implemented` marks the real service). */
  ping() {
    return { pong: true, namespace: 'translate', package: PACKAGE, stub: true, implemented: true }
  }

  /** Engine catalog: 5 engines (`google|deepl|libre|local|auxiliary`) + defaults + secret keys. */
  listEngines() {
    return this.service.listEngines()
  }

  /** Current non-secret translate config + `{configured, masked?}` for `deepl_key` / `translate_local_key`. */
  async getConfig() {
    try {
      return await this.service.getConfig()
    } catch (error) {
      throw toRemoteError(error, 'translate/internal', 'translate.getConfig failed')
    }
  }

  /** `request = {patch?: TranslateConfigPatch, keys?: {deepl_key?: string|null, translate_local_key?: string|null}}`. */
  async saveConfig(request: any) {
    try {
      return await this.service.saveConfig(request)
    } catch (error) {
      throw toRemoteError(error, 'translate/internal', 'translate.saveConfig failed')
    }
  }

  /** `request = {text, targetLang, engine?, override?: {deeplKey?, libreUrl?, proxyUrl?, local?, concurrency?}}`. */
  async translate(request: any, signal?: AbortSignal) {
    try {
      return await this.service.translate(request, signal)
    } catch (error) {
      // Untagged failures are engine/upstream errors (e.g. missing DeepL key, HTTP 4xx, bad response body);
      // their message is the user-facing engine text and never contains a key.
      throw toRemoteError(error, 'translate/engine-error', 'translate.translate failed')
    }
  }

  /** `request = {baseUrl?, apiKey?}` → `{models, url}` via `GET {base}/v1/models` (defaults to `local-llama`). */
  async probeLocal(request: any, signal?: AbortSignal) {
    try {
      return await this.service.probeLocal(request, signal)
    } catch (error) {
      throw toRemoteError(error, 'translate/internal', 'translate.probeLocal failed')
    }
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'listEngines', invocation: { kind: 'direct' } },
      { method: 'getConfig', invocation: { kind: 'direct' } },
      { method: 'saveConfig', invocation: { kind: 'direct' } },
      { method: 'translate', invocation: { kind: 'direct' } },
      { method: 'probeLocal', invocation: { kind: 'direct' } },
    ])
  }
}

export default TranslateKernel

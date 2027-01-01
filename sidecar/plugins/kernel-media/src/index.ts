/**
 * @mychat/kernel-media — `media` + `runtimes` Remote namespaces (owner W5-F).
 *
 * `media` (FREEZE §5.2 #16, FR-MEDIA-1/FC-11): `media.imageGenerate` / `media.imageProbe` over the provider
 * enum `sd-local | sdwebui | comfyui | openai-images`; `sd-local` reads the Rust-hosted sd-server port via
 * `host.call('sd.status')`; generated images are saved atomically under `<FILES_ROOT>/generated/`;
 * `media.imageProgress` is the mux progress stream. `media` does NOT transcribe audio (FC-11).
 *
 * `runtimes` (§5.2 #17): thin proxies over the stdio host pipe `host.call` whitelist — components.*,
 * llama.status, sd.status, voice.transcribe (Rust whisper), tts.speak (Rust SAPI `host_tts_speak`).
 *
 * Wire parameters are plain identifiers (SRC mode); `signal` is the optional cancellation last parameter.
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { markRemoteMethods } from './remote-marker'
import { MediaService, RuntimesService } from './service'

const PACKAGE = '@mychat/kernel-media'

function toRemoteError(error: unknown, fallbackCode: string, fallbackMessage: string): RemoteError {
  if (error !== null && typeof error === 'object' && (error as { isDSHRemoteError?: unknown }).isDSHRemoteError === true) {
    return error as RemoteError
  }
  const code = (error as { code?: unknown } | null | undefined)?.code
  const message = error instanceof Error ? error.message : String(error ?? '')
  const normalizedCode = typeof code === 'string' && code.includes('/') ? code : fallbackCode
  return new RemoteError(normalizedCode, message.length > 0 ? message : fallbackMessage)
}

export class MediaKernelService extends TypertRemoteService {
  static inject: string[] = []
  private service!: MediaService

  constructor(ctx: Context) {
    super(ctx, 'media')
    // Same package owns a second namespace (FREEZE §5.2 #17): mount it as its own Service on the same context.
    new RuntimesKernelService(ctx)
  }

  async [Service.init]() {
    const ctx = this.ctx as any
    const runtimes = new RuntimesService(ctx)
    this.service = new MediaService(ctx, runtimes)
    ctx.effect(() => async () => {
      await this.service.dispose()
    }, 'kernel-media.dispose')
  }

  /** Liveness probe (W3 S1 contract; `stub:true` kept for w3-smoke compatibility, `implemented` marks the real service). */
  ping() {
    return { pong: true, namespace: 'media', package: PACKAGE, stub: true, implemented: true }
  }

  /** Image providers (`sd-local|sdwebui|comfyui|openai-images`) + defaults + built-in ComfyUI workflow. */
  listProviders() {
    return this.service.listProviders()
  }

  /** Current non-secret draw config (`draw_*`, `sd_*`) + `{configured, masked?}` for `draw_api_key`. */
  async getConfig() {
    try {
      return await this.service.getConfig()
    } catch (error) {
      throw toRemoteError(error, 'media/internal', 'media.getConfig failed')
    }
  }

  /** `request = {patch?: MediaConfigPatch, keys?: {draw_api_key?: string|null}}`. */
  async saveConfig(request: any) {
    try {
      return await this.service.saveConfig(request)
    } catch (error) {
      throw toRemoteError(error, 'media/internal', 'media.saveConfig failed')
    }
  }

  /**
   * `request = {provider?, prompt, negativePrompt?, size?, steps?, cfgScale?, seed?, sampler?, model?, baseUrl?,
   * apiKey?, workflowJson?, jobId?, pollIntervalMs?, timeoutMs?}` → `{provider, jobId, seed, images:[{path,
   * relPath, mime, bytes}], elapsedMs}`.
   */
  async imageGenerate(request: any, signal?: AbortSignal) {
    try {
      return await this.service.imageGenerate(request, signal)
    } catch (error) {
      throw toRemoteError(error, 'media/generate-failed', 'media.imageGenerate failed')
    }
  }

  /** `request = {provider?, baseUrl?, apiKey?}` → `{provider, online, models, samplers, port?}`. */
  async imageProbe(request: any, signal?: AbortSignal) {
    try {
      return await this.service.imageProbe(request, signal)
    } catch (error) {
      throw toRemoteError(error, 'media/probe-failed', 'media.imageProbe failed')
    }
  }

  /** Mux stream `media/imageProgress`: `request = {jobId?}`; yields ImageProgressEvent items. */
  async *imageProgress(request: any, signal?: AbortSignal) {
    yield* this.service.imageProgress(request, signal)
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'listProviders', invocation: { kind: 'direct' } },
      { method: 'getConfig', invocation: { kind: 'direct' } },
      { method: 'saveConfig', invocation: { kind: 'direct' } },
      { method: 'imageGenerate', invocation: { kind: 'direct' } },
      { method: 'imageProbe', invocation: { kind: 'direct' } },
      { method: 'imageProgress', invocation: { kind: 'direct' }, mode: 'stream' },
    ])
  }
}

export class RuntimesKernelService extends TypertRemoteService {
  static inject: string[] = []
  private readonly runtimes: RuntimesService

  constructor(ctx: Context) {
    super(ctx, 'runtimes')
    // Constructed directly by MediaKernelService (not a Loader plugin entry), so cordis never runs a
    // `[Service.init]` hook on it: the stateless host.call proxy is wired here (it resolves `mychatHost` lazily).
    this.runtimes = new RuntimesService(ctx as any)
  }

  /** Liveness probe (W3 S1 contract; `stub:true` kept for w3-smoke compatibility, `implemented` marks the real service). */
  ping() {
    return { pong: true, namespace: 'runtimes', package: PACKAGE, stub: true, implemented: true }
  }

  /** `host.call('components.status')` → `[{id, installed, path, bytes, bundled}]` (llama/sdcpp/whisper/ocr-data). */
  async componentsStatus() {
    try {
      return await this.runtimes.componentsStatus()
    } catch (error) {
      throw toRemoteError(error, 'runtimes/internal', 'runtimes.componentsStatus failed')
    }
  }

  /** `request = {id, url, sha256}` → updated component status list (long-running download). */
  async componentsInstall(request: any) {
    try {
      return await this.runtimes.componentsInstall(request)
    } catch (error) {
      throw toRemoteError(error, 'runtimes/internal', 'runtimes.componentsInstall failed')
    }
  }

  /** `request = {component:'llama'|'sdcpp', config}` → `{running, port, pid, error}`. */
  async componentsStart(request: any) {
    try {
      return await this.runtimes.componentsStart(request)
    } catch (error) {
      throw toRemoteError(error, 'runtimes/internal', 'runtimes.componentsStart failed')
    }
  }

  /** `request = {component:'llama'|'sdcpp'|'whisper'}` → null. */
  async componentsStop(request: any) {
    try {
      return await this.runtimes.componentsStop(request)
    } catch (error) {
      throw toRemoteError(error, 'runtimes/internal', 'runtimes.componentsStop failed')
    }
  }

  /** `host.call('llama.status')` → `{running, port, pid, error}`. */
  async llamaStatus() {
    try {
      return await this.runtimes.llamaStatus()
    } catch (error) {
      throw toRemoteError(error, 'runtimes/internal', 'runtimes.llamaStatus failed')
    }
  }

  /** `host.call('sd.status')` → `{running, port, pid, error}`. */
  async sdStatus() {
    try {
      return await this.runtimes.sdStatus()
    } catch (error) {
      throw toRemoteError(error, 'runtimes/internal', 'runtimes.sdStatus failed')
    }
  }

  /** `request = {audioPath}` → text (Rust whisper command via host pipe; not a `media` method, FC-11). */
  async voiceTranscribe(request: any) {
    try {
      return await this.runtimes.voiceTranscribe(request)
    } catch (error) {
      throw toRemoteError(error, 'runtimes/internal', 'runtimes.voiceTranscribe failed')
    }
  }

  /** `request = {text, rate?, volume?, voice?}` → null (Windows SAPI `host_tts_speak`). */
  async ttsSpeak(request: any) {
    try {
      return await this.runtimes.ttsSpeak(request)
    } catch (error) {
      throw toRemoteError(error, 'runtimes/internal', 'runtimes.ttsSpeak failed')
    }
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'componentsStatus', invocation: { kind: 'direct' } },
      { method: 'componentsInstall', invocation: { kind: 'direct' } },
      { method: 'componentsStart', invocation: { kind: 'direct' } },
      { method: 'componentsStop', invocation: { kind: 'direct' } },
      { method: 'llamaStatus', invocation: { kind: 'direct' } },
      { method: 'sdStatus', invocation: { kind: 'direct' } },
      { method: 'voiceTranscribe', invocation: { kind: 'direct' } },
      { method: 'ttsSpeak', invocation: { kind: 'direct' } },
    ])
  }
}

export default MediaKernelService

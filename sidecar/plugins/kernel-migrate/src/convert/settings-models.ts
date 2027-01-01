/** Converters: settings (sled settings), models (sled models), adapters (staging/adapters/*.json). */
import type { MigrateEnv } from './env'
import { LegacyArchive } from './legacy-archive'
import { clone, isObjectJson, parseJsonSafe, putRawRecord, putTyped, setGlobalIdempotent, treeLines } from './env'
import {
  MOVED_SETTING_KEYS,
  movedSettingTarget,
  normalizeSourceModel,
  reconstructAdapter,
  reconstructModel,
  reconstructSettingValue,
  settingRoundtripEqual,
} from '../inverse/domains'
import {
  asString,
  canonicalEqual,
  canonicalJson,
  isPlainObject,
  isSensitiveSettingKey,
  k,
  parseSecretMarker,
  routeIdFor,
} from '../util'

// ── settings ────────────────────────────────────────────────────────────────

export async function convertSettings(env: MigrateEnv): Promise<void> {
  const lines = treeLines(env, 'settings')
  const stat = env.report.stat('settings', 'sled:settings')
  const domain = await env.store.openDomain('mychat_settings')
  try {
    const map = new Map<string, string>()
    for (const line of lines) {
      if (line.key.startsWith('s:')) map.set(line.key.slice(2), line.value)
    }
    // Values moved to other domains (tombstoned in mychat_settings.settings).
    const moved = new Set<string>()
    let personas: any[] = []
    const personasRaw = map.get('personas')
    if (personasRaw !== undefined) {
      const parsed = parseJsonSafe(personasRaw)
      if (parsed.ok && Array.isArray(parsed.value) && parsed.value.every((p: unknown) => isPlainObject(p) && typeof p.id === 'string')) {
        personas = parsed.value
        moved.add('personas')
      } else {
        env.report.warn('settings-personas-unparsable', 'personas')
      }
    }
    env.state.personas = personas
    env.state.activePersonaId = map.has('active_persona_id') ? (map.get('active_persona_id') as string) : null
    if (map.has('active_persona_id')) moved.add('active_persona_id')
    let enabledLorebooks: string[] = []
    const enabledRaw = map.get('enabled_lorebooks')
    if (enabledRaw !== undefined) {
      const parsed = parseJsonSafe(enabledRaw)
      if (parsed.ok && Array.isArray(parsed.value) && parsed.value.every((v: unknown) => typeof v === 'string')) {
        enabledLorebooks = parsed.value
        moved.add('enabled_lorebooks')
      } else {
        env.report.warn('settings-enabled-lorebooks-unparsable', 'enabled_lorebooks')
      }
    }
    env.state.enabledLorebookIds = enabledLorebooks
    env.state.windowMode = map.has('games_window_mode') ? (map.get('games_window_mode') as string) : null
    if (map.has('games_window_mode')) moved.add('games_window_mode')

    const reconstructCtx = {
      personas: env.state.personas,
      activePersonaId: env.state.activePersonaId,
      enabledLorebookIds: env.state.enabledLorebookIds,
      windowMode: env.state.windowMode,
    }
    const total = lines.length
    let done = 0
    for (const line of lines) {
      stat.srcCount += 1
      if (!line.key.startsWith('s:')) {
        stat.rawArchived += 1
        env.report.warn('settings-unexpected-key', line.key.slice(0, 60))
        done += 1
        env.progress.tick('settings', done, total, line.key)
        continue
      }
      const name = line.key.slice(2)
      const value = line.value
      const marker = parseSecretMarker(value)
      if (isSensitiveSettingKey(name) && value !== '' && marker === null) {
        // A sensitive value must arrive redacted from the staging dump; never copy plaintext into a domain.
        stat.srcCount -= 1
        stat.rawArchived += 1
        env.report.warn('staging-unredacted-sensitive', `settings:${name}`)
        done += 1
        env.progress.tick('settings', done, total, name)
        continue
      }
      let record: any
      if (moved.has(name)) {
        record = { kind: 'moved', to: movedSettingTarget(name) }
        env.state.pendingMovedSettings.push({ name, value })
      } else if (marker !== null) {
        const locked = env.staging.secrets.get(marker.ref)?.status === 'locked'
        record = { kind: 'secret', ref: marker.ref, present: true, ...(locked ? { locked: true } : {}) }
      } else {
        record = { kind: 'plain', value }
      }
      const key = k(name)
      try {
        const result = await putTyped(env, domain, 'mychat_settings', 'settings', key, record)
        stat.dstCount += 1
        if (result === 'skipped') stat.skipped += 1
        if (!moved.has(name)) {
          const stored = domain.table('settings').get(key)
          const reconstructed = reconstructSettingValue(name, stored, reconstructCtx)
          if (settingRoundtripEqual(name, value, reconstructed)) stat.roundtripOk += 1
          else {
            stat.roundtripFail += 1
            env.report.fail('settings', name, 'd2-roundtrip', 'reconstructed setting differs from source')
          }
        }
      } catch (error) {
        env.report.fail('settings', name, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('settings', done, total, name)
    }
    await setGlobalIdempotent(env, domain, 'mychat_settings', { schemaVersion: 1 })
    env.progress.tick('settings', done, total, undefined, true)
  } finally {
    await env.store.closeDomain(domain)
  }
}

// ── models ──────────────────────────────────────────────────────────────────

interface RoutePreset {
  api: string
  baseURL: string
  /** Whether an api_url matching the preset default may be bridged to a pi-ai route directly. */
  direct: boolean
}

/** Old adapter ids (16 presets) → pi-ai route draft. Compatibility notes belong to W5-A (models). */
const ROUTE_PRESETS: Record<string, RoutePreset> = {
  'preset-openai': { api: 'openai-completions', baseURL: 'https://api.openai.com/v1', direct: true },
  openai: { api: 'openai-completions', baseURL: 'https://api.openai.com/v1', direct: true },
  'preset-deepseek': { api: 'openai-completions', baseURL: 'https://api.deepseek.com/v1', direct: true },
  deepseek: { api: 'openai-completions', baseURL: 'https://api.deepseek.com/v1', direct: true },
  'preset-claude': { api: 'anthropic-messages', baseURL: 'https://api.anthropic.com', direct: true },
  claude: { api: 'anthropic-messages', baseURL: 'https://api.anthropic.com', direct: true },
  anthropic: { api: 'anthropic-messages', baseURL: 'https://api.anthropic.com', direct: true },
  'preset-gemini': { api: 'google-generative-ai', baseURL: 'https://generativelanguage.googleapis.com', direct: true },
  gemini: { api: 'google-generative-ai', baseURL: 'https://generativelanguage.googleapis.com', direct: true },
  google: { api: 'google-generative-ai', baseURL: 'https://generativelanguage.googleapis.com', direct: true },
  'preset-mistral': { api: 'openai-completions', baseURL: 'https://api.mistral.ai/v1', direct: true },
  mistral: { api: 'openai-completions', baseURL: 'https://api.mistral.ai/v1', direct: true },
  'preset-groq': { api: 'openai-completions', baseURL: 'https://api.groq.com/openai/v1', direct: true },
  groq: { api: 'openai-completions', baseURL: 'https://api.groq.com/openai/v1', direct: true },
  'preset-openrouter': { api: 'openai-completions', baseURL: 'https://openrouter.ai/api/v1', direct: true },
  openrouter: { api: 'openai-completions', baseURL: 'https://openrouter.ai/api/v1', direct: true },
  'preset-moonshot': { api: 'openai-completions', baseURL: 'https://api.moonshot.cn/v1', direct: true },
  'preset-tongyi': { api: 'openai-completions', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', direct: true },
  'preset-wenxin': { api: 'openai-completions', baseURL: 'https://qianfan.baidubce.com/v2', direct: true },
  'preset-zhipu': { api: 'openai-completions', baseURL: 'https://open.bigmodel.cn/api/paas/v4', direct: true },
  'preset-siliconflow': { api: 'openai-completions', baseURL: 'https://api.siliconflow.cn/v1', direct: true },
  // Cohere protocol compatibility is unverified (FREEZE FR-MODEL-1): keep it as a needs-review draft only.
  'preset-cohere': { api: 'openai-completions', baseURL: 'https://api.cohere.com', direct: false },
  'preset-lingyi': { api: 'openai-completions', baseURL: 'https://api.lingyiwanwu.com/v1', direct: true },
  'preset-minimax': { api: 'openai-completions', baseURL: 'https://api.minimaxi.com/v1', direct: true },
  'preset-ollama': { api: 'openai-completions', baseURL: 'http://localhost:11434/v1', direct: true },
}

function stripTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/g, '')
}

function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]' || host === '0.0.0.0' || host === 'host.docker.internal'
  } catch {
    return false
  }
}

export interface BridgeDraft {
  bridge: 'pi-ai-route' | 'needs-review' | 'legacy-only'
  route: { api: string; baseURL: string; models: Array<{ id: string }> } | null
}

export function draftModelRoute(provider: string, apiUrl: string, model: string): BridgeDraft {
  const url = stripTrailingSlash(apiUrl)
  const modelId = model !== '' ? model : 'legacy'
  if (url === '') return { bridge: 'legacy-only', route: null }
  if (isLocalUrl(url)) return { bridge: 'pi-ai-route', route: { api: 'openai-completions', baseURL: url, models: [{ id: modelId }] } }
  if (!/^https?:\/\//i.test(url)) return { bridge: 'legacy-only', route: null }
  const preset = ROUTE_PRESETS[provider.trim().toLowerCase()]
  if (preset !== undefined) {
    if (preset.direct && url === stripTrailingSlash(preset.baseURL)) {
      return { bridge: 'pi-ai-route', route: { api: preset.api, baseURL: url, models: [{ id: modelId }] } }
    }
    return { bridge: 'needs-review', route: { api: preset.api, baseURL: url, models: [{ id: modelId }] } }
  }
  return { bridge: 'needs-review', route: { api: 'openai-completions', baseURL: url, models: [{ id: modelId }] } }
}

const MAPPED_PARAM_KEYS = new Set(['temperature', 'max_tokens', 'stop'])

export async function convertModels(env: MigrateEnv): Promise<void> {
  const lines = treeLines(env, 'models')
  const stat = env.report.stat('models', 'sled:models')
  const domain = await env.store.openDomain('mychat_models')
  try {
    const usedRouteIds = new Set<string>()
    const total = lines.length
    let done = 0
    for (const line of lines) {
      stat.srcCount += 1
      const parsed = isObjectJson(line.value)
      if (!parsed.ok) {
        stat.rawArchived += 1
        env.report.warn('corrupt-json', 'models/' + line.key)
        done += 1
        env.progress.tick('models', done, total, line.key)
        continue
      }
      const raw = parsed.value
      const keyName = line.key.startsWith('m:') ? line.key.slice(2) : line.key
      const name = typeof raw.name === 'string' && raw.name !== '' ? raw.name : keyName
      let routeId = routeIdFor(name)
      if (usedRouteIds.has(routeId)) routeId = `${routeId.slice(0, -1)}${usedRouteIds.size.toString(36)}`
      usedRouteIds.add(routeId)
      const apiKeyRaw = raw.api_key_encrypted
      const marker = parseSecretMarker(apiKeyRaw)
      if (typeof apiKeyRaw === 'string' && apiKeyRaw !== '' && marker === null) {
        // Non-empty key field that is not a redaction marker: never persist it.
        stat.rawArchived += 1
        env.report.warn('staging-unredacted-sensitive', `models:${name}`)
        done += 1
        env.progress.tick('models', done, total, name)
        continue
      }
      const credentialRef = marker?.ref ?? null
      const credentialState: 'ok' | 'locked' | 'none' =
        marker === null ? 'none' : env.staging.secrets.get(marker.ref)?.status === 'locked' ? 'locked' : 'ok'
      let params: Record<string, any> | null = null
      if (typeof raw.params_json === 'string' && raw.params_json.trim() !== '') {
        const p = parseJsonSafe(raw.params_json)
        if (p.ok && isPlainObject(p.value)) params = p.value
      }
      const paramMapping: Record<string, unknown> = {}
      if (params !== null) {
        if (typeof params.temperature === 'number') paramMapping.temperature = params.temperature
        if (typeof params.max_tokens === 'number') paramMapping.maxTokens = params.max_tokens
        if (Array.isArray(params.stop) && params.stop.every((s: unknown) => typeof s === 'string')) paramMapping.stop = params.stop
      }
      const legacyUnmappedParams = params === null ? [] : Object.keys(params).filter(key => !MAPPED_PARAM_KEYS.has(key))
      const draft = draftModelRoute(asString(raw.provider), asString(raw.api_url), asString(raw.model))
      const record: Record<string, unknown> = {
        id: routeId,
        legacyName: name,
        displayName: name,
        provider: asString(raw.provider),
        api_url: asString(raw.api_url),
        model: asString(raw.model),
        bridge: draft.bridge,
        route: draft.route,
        credentialRef,
        credentialState,
        params: params === null ? null : clone(params),
        paramMapping,
        legacyUnmappedParams,
        createdAt: null,
        updatedAt: null,
      }
      try {
        const result = await putTyped(env, domain, 'mychat_models', 'models', routeId, record)
        stat.dstCount += 1
        if (result === 'skipped') stat.skipped += 1
        env.state.modelRoutes.set(name, routeId)
        env.state.modelRecords.set(routeId, record)
        const stored = domain.table('models').get(routeId)
        if (canonicalEqual(reconstructModel(stored), normalizeSourceModel(raw))) stat.roundtripOk += 1
        else {
          stat.roundtripFail += 1
          env.report.fail('models', name, 'd2-roundtrip', 'reconstructed model differs from source')
        }
      } catch (error) {
        env.report.fail('models', name, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('models', done, total, name)
    }
    await setGlobalIdempotent(env, domain, 'mychat_models', { schemaVersion: 1 })
    env.progress.tick('models', done, total, undefined, true)
  } finally {
    await env.store.closeDomain(domain)
  }
}

export async function convertAdapters(env: MigrateEnv): Promise<void> {
  const stat = env.report.stat('adapters', 'staging:adapters')
  const domain = await env.store.openDomain('mychat_models')
  const legacy = new LegacyArchive(env.paths.dataRoot)
  try {
    const total = env.staging.adapters.length
    let done = 0
    for (const adapter of env.staging.adapters) {
      stat.srcCount += 1
      try {
        await putRawRecord(env, legacy, { ns: 'adapter', oldKey: adapter.relPath, value: adapter.raw, encoding: 'utf8' })
      } catch (error) {
        env.report.fail('adapters', adapter.relPath, 'raw-write-failed', String((error as Error)?.message ?? error))
      }
      if (adapter.parsed === null || !isPlainObject(adapter.parsed)) {
        stat.rawArchived += 1
        env.report.warn('corrupt-json', adapter.relPath)
        done += 1
        env.progress.tick('adapters', done, total, adapter.relPath)
        continue
      }
      const raw = adapter.parsed
      const stem = adapter.file.replace(/\.json$/i, '')
      const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : stem
      const apiKeyRaw = raw.api_key_encrypted
      const marker = parseSecretMarker(apiKeyRaw)
      if (typeof apiKeyRaw === 'string' && apiKeyRaw !== '' && marker === null) {
        stat.rawArchived += 1
        env.report.warn('staging-unredacted-sensitive', `adapters:${id}`)
        done += 1
        env.progress.tick('adapters', done, total, id)
        continue
      }
      const mode = asString(raw.mode, 'simple')
      const apiUrl = asString(raw.api_url)
      const record: Record<string, unknown> = {
        id,
        name: asString(raw.name, id),
        mode,
        api_url: apiUrl,
        needsReview: mode === 'simple' && /^https?:\/\//i.test(apiUrl.trim()),
        credentialRef: marker?.ref ?? null,
        template: clone(raw),
        createdAt: typeof raw.created_at === 'string' ? raw.created_at : null,
        updatedAt: typeof raw.updated_at === 'string' ? raw.updated_at : null,
      }
      const key = k(id)
      try {
        const result = await putTyped(env, domain, 'mychat_models', 'legacy_adapters', key, record)
        stat.dstCount += 1
        if (result === 'skipped') stat.skipped += 1
        const stored = domain.table('legacy_adapters').get(key)
        if (canonicalJson(reconstructAdapter(stored)) === canonicalJson(raw)) stat.roundtripOk += 1
        else {
          stat.roundtripFail += 1
          env.report.fail('adapters', id, 'd2-roundtrip', 'reconstructed adapter template differs from source')
        }
      } catch (error) {
        env.report.fail('adapters', id, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('adapters', done, total, id)
    }
    env.progress.tick('adapters', done, total, undefined, true)
  } finally {
    await env.store.closeDomain(domain)
  }
}

export { MOVED_SETTING_KEYS }

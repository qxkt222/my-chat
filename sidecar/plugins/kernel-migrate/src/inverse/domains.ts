/**
 * Inverse (reconstruction) functions for the migration domains: stored typed record → old v0.5.0 shape, normalised like the D2 round-trip check. Shared by converters and verify; no forward converter imports its callers.
 */
import {
  asNumber,
  asString,
  byteArrayFrom,
  canonicalJson,
  cloneJson,
  decodeEmbedding,
  isPlainObject,
  parseSecretMarker,
  SECRET_PREFIX,
} from '../util'

// ── settings ────────────────────────────────────────────────────────────────

export interface SettingsReconstructContext {
  personas: any[]
  activePersonaId: string | null
  enabledLorebookIds: string[]
  windowMode: string | null
}

export const MOVED_SETTING_KEYS = ['personas', 'active_persona_id', 'enabled_lorebooks', 'games_window_mode'] as const

export function movedSettingTarget(key: string): string | null {
  switch (key) {
    case 'personas':
      return 'mychat_tavern.personas'
    case 'active_persona_id':
      return 'mychat_tavern.global.activePersonaId'
    case 'enabled_lorebooks':
      return 'mychat_tavern.global.enabledLorebookIds'
    case 'games_window_mode':
      return 'mychat_games.global.windowMode'
    default:
      return null
  }
}

function sortedCanonicalArray(values: unknown[]): unknown[] {
  return values.slice().sort((a, b) => {
    const ca = canonicalJson(a)
    const cb = canonicalJson(b)
    return ca < cb ? -1 : ca > cb ? 1 : 0
  })
}

/**
 * Reconstruct the redacted source string of a settings entry from its stored record.
 * Moved keys return `{ kind: 'json', value }` carrying the parsed old JSON value so the caller compares
 * order-insensitively for arrays (JSON formatting and array order are not preserved across the move).
 */
export function reconstructSettingValue(
  name: string,
  record: any,
  ctx: SettingsReconstructContext,
): { kind: 'string'; value: string } | { kind: 'json'; value: unknown } | null {
  if (!isPlainObject(record)) return null
  if (record.kind === 'plain') return { kind: 'string', value: record.value }
  if (record.kind === 'secret') return { kind: 'string', value: `${SECRET_PREFIX}${record.ref}` }
  if (record.kind === 'moved') {
    switch (name) {
      case 'personas':
        return { kind: 'json', value: sortedCanonicalArray(ctx.personas) }
      case 'active_persona_id':
        return { kind: 'string', value: ctx.activePersonaId ?? '' }
      case 'enabled_lorebooks':
        return { kind: 'json', value: sortedCanonicalArray(ctx.enabledLorebookIds) }
      case 'games_window_mode':
        return { kind: 'string', value: ctx.windowMode ?? '' }
      default:
        return null
    }
  }
  return null
}

/** Whether the reconstructed setting equals the (redacted) source string. */
export function settingRoundtripEqual(
  name: string,
  sourceValue: string,
  reconstructed: ReturnType<typeof reconstructSettingValue>,
): boolean {
  if (reconstructed === null) return false
  if (reconstructed.kind === 'string') return reconstructed.value === sourceValue
  let parsed: unknown
  try {
    parsed = JSON.parse(sourceValue)
  } catch {
    return false
  }
  if (Array.isArray(parsed) && Array.isArray(reconstructed.value)) {
    return canonicalJson(sortedCanonicalArray(parsed)) === canonicalJson(reconstructed.value)
  }
  return canonicalJson(parsed) === canonicalJson(reconstructed.value)
}

// ── models / adapters ───────────────────────────────────────────────────────

export function normalizeSourceModel(raw: any): Record<string, unknown> {
  let params: Record<string, any> | null = null
  const rawParams = raw?.params_json
  if (typeof rawParams === 'string' && rawParams.trim() !== '') {
    try {
      const parsed = JSON.parse(rawParams)
      if (isPlainObject(parsed)) params = parsed
    } catch {
      params = null
    }
  }
  return {
    name: asString(raw?.name),
    provider: asString(raw?.provider),
    api_url: asString(raw?.api_url),
    model: asString(raw?.model),
    api_key_encrypted: asString(raw?.api_key_encrypted),
    params,
  }
}

export function reconstructModel(record: any): Record<string, unknown> {
  return {
    name: record.legacyName,
    provider: record.provider,
    api_url: record.api_url,
    model: record.model,
    api_key_encrypted: record.credentialRef ? `${SECRET_PREFIX}${record.credentialRef}` : '',
    params: record.params ?? null,
  }
}

export function reconstructAdapter(record: any): unknown {
  return record.template
}

// ── skills ──────────────────────────────────────────────────────────────────

function jsonArrayOrRaw(rawText: unknown): string[] | { raw: string } {
  const text = asString(rawText)
  try {
    const parsed = JSON.parse(text)
    if (Array.isArray(parsed) && parsed.every(v => typeof v === 'string')) return parsed as string[]
  } catch {
    /* fall through */
  }
  return { raw: text }
}

export function normalizeSourceSkill(raw: any): Record<string, unknown> {
  return {
    id: asString(raw?.id),
    name: asString(raw?.name),
    description: asString(raw?.description),
    system_prompt: asString(raw?.system_prompt),
    model: asString(raw?.model),
    temperature: typeof raw?.temperature === 'number' ? raw.temperature : null,
    category: asString(raw?.category),
    tags: jsonArrayOrRaw(raw?.tags_json),
    tools: jsonArrayOrRaw(raw?.tools_json),
    memory_tags: jsonArrayOrRaw(raw?.memory_tags),
    lite_enabled: raw?.lite_enabled === true,
    created_at: asString(raw?.created_at),
    updated_at: asString(raw?.updated_at),
  }
}

export function reconstructSkill(record: any): Record<string, unknown> {
  return {
    id: record.id,
    name: record.name,
    description: record.description,
    system_prompt: record.systemPrompt,
    model: record.model,
    temperature: record.temperature ?? null,
    category: record.category,
    tags: record.tagsRaw !== undefined ? { raw: record.tagsRaw } : record.tags,
    tools: record.toolsRaw !== undefined ? { raw: record.toolsRaw } : record.tools,
    memory_tags: record.memoryTagsRaw !== undefined ? { raw: record.memoryTagsRaw } : record.memoryTags,
    lite_enabled: record.liteEnabled,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
  }
}

// ── memory ──────────────────────────────────────────────────────────────────

export function normalizeSourceMemory(raw: any): Record<string, unknown> {
  const bytes = byteArrayFrom(raw?.embedding)
  return {
    id: asString(raw?.id),
    content: asString(raw?.content),
    tags: jsonArrayOrRaw(raw?.tags_json),
    enabled: raw?.enabled === true,
    created_at: asString(raw?.created_at),
    updated_at: asString(raw?.updated_at),
    embedding: bytes === null ? null : Array.from(bytes),
    weight: asNumber(raw?.weight, 0),
  }
}

export function reconstructMemory(record: any): Record<string, unknown> {
  return {
    id: record.id,
    content: record.content,
    tags: record.tagsRaw !== undefined ? { raw: record.tagsRaw } : record.tags,
    enabled: record.enabled,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    embedding: record.embedding ? decodeEmbedding(record.embedding) : null,
    weight: record.weight,
  }
}

// ── knowledge ───────────────────────────────────────────────────────────────

export function normalizeSourceKnowledgeBase(raw: any): Record<string, unknown> {
  return {
    id: asString(raw?.id),
    name: asString(raw?.name),
    description: asString(raw?.description),
    created_at: asString(raw?.created_at),
  }
}

export function reconstructKnowledgeBase(record: any): Record<string, unknown> {
  return {
    id: record.id,
    name: record.name,
    description: record.description,
    created_at: record.createdAt,
  }
}

export function reconstructKnowledgeFile(record: any): Record<string, unknown> {
  return {
    id: record.legacyFileId ?? record.id,
    kb_id: record.kbId,
    filename: record.filename,
    content: record.content,
  }
}

export function reconstructKnowledgeChunk(record: any): Record<string, unknown> {
  const emb = record.embedding
  return {
    id: record.id,
    kb_id: record.kbId,
    file_id: record.fileId,
    chunk_index: record.chunkIndex,
    content: record.content,
    embedding: emb ? decodeEmbedding(emb) : null,
    embeddingProvider: emb ? emb.provider : null,
    embeddingDim: emb ? emb.dim : null,
    metadata_json: record.metadataJson,
  }
}

export function normalizeSourceKnowledgeChunk(raw: any): Record<string, unknown> {
  const bytes = byteArrayFrom(raw?.embedding)
  return {
    id: asString(raw?.id),
    kb_id: asString(raw?.kb_id),
    file_id: asString(raw?.file_id),
    chunk_index: asNumber(raw?.chunk_index, 0),
    content: asString(raw?.content),
    embedding: bytes === null ? null : Array.from(bytes),
    embeddingProvider: bytes === null ? null : typeof raw?.embedding_provider === 'string' ? raw.embedding_provider : 'keyword',
    embeddingDim: bytes === null ? null : typeof raw?.embedding_dim === 'number' ? raw.embedding_dim : 256,
    metadata_json: asString(raw?.metadata_json),
  }
}

// ── mcp ─────────────────────────────────────────────────────────────────────

export function normalizeSourceMcpServer(raw: any): Record<string, unknown> {
  const env: Record<string, string> = {}
  if (isPlainObject(raw?.env)) {
    for (const [key, value] of Object.entries(raw.env)) env[key] = asString(value)
  }
  return {
    id: asString(raw?.id),
    name: asString(raw?.name),
    command: asString(raw?.command),
    args: Array.isArray(raw?.args) ? raw.args.map((a: unknown) => asString(a)) : [],
    env,
    enabled: raw?.enabled === undefined ? true : raw.enabled === true,
    created_at: asString(raw?.created_at),
  }
}

export function reconstructMcpServer(record: any): Record<string, unknown> {
  return {
    id: record.id,
    name: record.name,
    command: record.command,
    args: record.args ?? [],
    env: record.env ?? {},
    enabled: record.enabled,
    created_at: record.createdAt ?? '',
  }
}

export function reconstructMcpPolicy(record: any): Record<string, unknown> {
  return { server_id: record.serverId, tool: record.tool, action: record.action }
}

export function normalizeSourceMcpPolicy(raw: any, parsedFromKey: { serverId: string; tool: string }): Record<string, unknown> {
  return {
    server_id: typeof raw?.server_id === 'string' ? raw.server_id : parsedFromKey.serverId,
    tool: typeof raw?.tool === 'string' ? raw.tool : parsedFromKey.tool,
    action: asString(raw?.action),
  }
}

export function reconstructMcpGrant(record: any): Record<string, unknown> {
  return { server_id: record.serverId, tool: record.tool, expires_at: record.expiresAt }
}

export function normalizeSourceMcpGrant(raw: any, parsedFromKey: { serverId: string; tool: string }): Record<string, unknown> {
  return {
    server_id: typeof raw?.server_id === 'string' ? raw.server_id : parsedFromKey.serverId,
    tool: typeof raw?.tool === 'string' ? raw.tool : parsedFromKey.tool,
    expires_at: asNumber(raw?.expires_at, 0),
  }
}

export function reconstructMcpAudit(record: any): Record<string, unknown> {
  return {
    ts: record.ts,
    server_id: record.serverId,
    server_name: record.serverName,
    tool: record.tool,
    args_preview: record.argsPreview,
    ok: record.ok,
  }
}

export function normalizeSourceMcpAudit(raw: any): Record<string, unknown> {
  return {
    ts: asNumber(raw?.ts, 0),
    server_id: asString(raw?.server_id),
    server_name: asString(raw?.server_name),
    tool: asString(raw?.tool),
    args_preview: asString(raw?.args_preview),
    ok: raw?.ok === true,
  }
}

export function reconstructMcpLite(record: any): string {
  return record.on ? '1' : '0'
}

// ── teams ───────────────────────────────────────────────────────────────────

export function reconstructTeam(record: any): unknown {
  return cloneJson(record)
}

export function reconstructTeamMessage(record: any): Record<string, unknown> {
  return { role: record.role, content: record.content, created_at: record.createdAt }
}

// ── draw ────────────────────────────────────────────────────────────────────

export function reconstructDraw(record: any): Record<string, unknown> {
  return { id: record.id, prompt: record.prompt, image_path: record.legacyImagePath, created_at: record.createdAt }
}

// ── games ───────────────────────────────────────────────────────────────────

export function normalizeSourceGameScore(entry: unknown): Record<string, any> | null {
  if (!isPlainObject(entry)) return null
  if (typeof entry.best !== 'number' || typeof entry.plays !== 'number' || typeof entry.updatedAt !== 'number') return null
  return cloneJson(entry)
}

export function normalizeSourceGameKeybinds(entry: unknown): Record<string, any> | null {
  if (!isPlainObject(entry)) return null
  for (const value of Object.values(entry)) {
    if (!Array.isArray(value) || !value.every(v => typeof v === 'string')) return null
  }
  return cloneJson(entry)
}

// ── plugins ─────────────────────────────────────────────────────────────────

export function reconstructPluginManifest(record: any): unknown {
  return record.manifest
}

export function reconstructLegacyV1Record(record: any): unknown {
  return record.record
}

export function kvKeyOf(record: any): string {
  return record.ns === 'storage' ? `app_plugin_storage_v1:${record.pluginId}:${record.key}` : `plugin_setting:${record.pluginId}:${record.key}`
}

// ── prefs ───────────────────────────────────────────────────────────────────

export function reconstructPrefValue(record: any): string {
  return record.value
}

// ── legacy raw ──────────────────────────────────────────────────────────────

export function reconstructLegacyRaw(record: any): { ns: string; key: string; encoding: string; value: string } {
  return { ns: record.ns, key: record.key, encoding: record.encoding, value: record.value }
}

/** Persona record → old v0.5.0 shape: legacyAvatarPath (kept when the avatar was repointed) wins as avatarPath. */
export function legacyPersonaFromRecord(record: any): any {
  if (record === null || typeof record !== 'object') return record
  const out = JSON.parse(JSON.stringify(record))
  if (typeof out.legacyAvatarPath === 'string') {
    out.avatarPath = out.legacyAvatarPath
    delete out.legacyAvatarPath
  }
  return out
}

/** True when a value is a `@@secret:REF` marker string. */
export function isSecretMarkerText(value: unknown): boolean {
  return parseSecretMarker(value) !== null
}

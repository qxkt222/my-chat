/**
 * @mychat/kernel-skills — pure core (no DSH/IO imports; unit-testable on its own).
 *
 * The `mychat_skills` domain is the single source of truth (FR-AGENT-2); the files
 * `$DSH_HOME/skills/<slug>/SKILL.md` are a ONE-WAY projection regenerated from the domain by this
 * package (and only this package at runtime). The renderer is byte-identical to the migration
 * converter (`kernel-migrate/src/convert/skills-memory.ts:renderSkillMarkdown`) so regenerating a
 * migrated skill never rewrites a differing file.
 *
 * Legacy (v0.5.0 `Skill` JSON) fields are adapted here: `system_prompt`, `tags_json`, `tools_json`,
 * `memory_tags`, `lite_enabled`, `created_at`, `updated_at`. `tools_json` → tool allowlist
 * (`legacyToolAllowlist`): legacy `server/tool` MCP references map to the DSH MCP tool name
 * `mcp__<serverName>__<tool>` (00-FREEZE R24); `plugin/<id>/<tool>` references pass through.
 */
import { createHash } from 'node:crypto'

export const PACKAGE = '@mychat/kernel-skills'
export const SKILL_FILE_NAME = 'SKILL.md'
export const PROJECTION_MANIFEST = '.mychat-projection.json'
const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/

export interface SkillRecord {
  id: string
  name: string
  slug: string
  description: string
  systemPrompt: string
  model: string
  temperature: number | null
  category: string
  tags: string[]
  tagsRaw?: string
  tools: string[]
  toolsRaw?: string
  memoryTags: string[]
  memoryTagsRaw?: string
  liteEnabled: boolean
  createdAt: string
  updatedAt: string
  dshSkillFile: string
  legacy: Record<string, unknown>
  [extra: string]: unknown
}

export interface SkillView {
  id: string
  name: string
  slug: string
  description: string
  systemPrompt: string
  model: string
  temperature: number | null
  category: string
  tags: string[]
  tools: string[]
  memoryTags: string[]
  liteEnabled: boolean
  createdAt: string
  updatedAt: string
  dshSkillFile: string
  legacy?: Record<string, unknown>
}

export function sha1Hex(data: string): string {
  return createHash('sha1').update(data, 'utf8').digest('hex')
}

/** Same algorithm as kernel-migrate `slugify` (02 §4.7: slug `[a-z0-9][a-z0-9-]*`). */
export function slugify(input: unknown, fallback = 'skill', maxLen = 64): string {
  let slug = String(input ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
  if (slug.length > maxLen) slug = slug.slice(0, maxLen).replace(/-+$/g, '')
  return slug.length === 0 ? fallback : slug
}

export function isValidSlug(slug: unknown): slug is string {
  return typeof slug === 'string' && slug.length > 0 && slug.length <= 64 && SLUG_RE.test(slug)
}

/**
 * Slug assignment mirroring the migration converter: base `slugify(name || id)`; on collision
 * append `-<sha1(id)[:4]>`, then `-2`, `-3`, … until unique.
 */
export function assignSlug(name: unknown, id: string, taken: ReadonlySet<string>): string {
  const base = slugify(typeof name === 'string' && name.trim() !== '' ? name : id, 'skill', 64)
  let slug = base
  if (taken.has(slug)) slug = `${base}-${sha1Hex(id).slice(0, 4)}`
  let n = 2
  const head = slug
  while (taken.has(slug)) slug = `${head}-${n++}`
  return slug
}

/** Escape an id into a domain table key (`k()` from 02 §4: `[a-zA-Z0-9_-]` kept, else `_XXXX`). */
export function recordKey(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    const code = value.charCodeAt(i)
    const safe = (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-'
    out += safe ? ch : `_${code.toString(16).toUpperCase().padStart(4, '0')}`
  }
  return out
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function yamlJson(value: unknown): string {
  return JSON.stringify(value)
}

/** Relative DSH skill file path for a slug. */
export function dshSkillFileFor(slug: string): string {
  return `skills/${slug}/${SKILL_FILE_NAME}`
}

/**
 * SKILL.md projection for `dsh-skill-filesystem` (02 §4.7). Byte-identical to the migration
 * converter's renderer: frontmatter `name` = slug, `description` = legacy description,
 * `whenToUse` = category, `metadata.mychat` = `{legacyId,tags,liteEnabled,tools,memoryTags}`;
 * body = systemPrompt.
 */
export function renderSkillMarkdown(record: any): string {
  const slug = str(record?.slug)
  const name = str(record?.name)
  const description = str(record?.description)
  const lines: string[] = ['---', `name: ${slug}`, `description: ${yamlJson(description !== '' ? description : name !== '' ? name : slug)}`]
  if (typeof record?.category === 'string' && record.category !== '') lines.push(`whenToUse: ${yamlJson(record.category)}`)
  lines.push('metadata:')
  lines.push(
    `  mychat: ${yamlJson({
      legacyId: record?.id,
      tags: Array.isArray(record?.tags) ? record.tags : [],
      liteEnabled: record?.liteEnabled === true,
      tools: Array.isArray(record?.tools) ? record.tools : [],
      memoryTags: Array.isArray(record?.memoryTags) ? record.memoryTags : [],
    })}`,
  )
  lines.push('---', '', typeof record?.systemPrompt === 'string' ? record.systemPrompt : '', '')
  return lines.join('\n')
}

/** Parse a persisted / legacy JSON-array field. Returns `{list, raw?}` where `raw` marks corrupt input kept verbatim. */
export function parseStringArrayField(input: unknown, field: string): { list: string[]; raw?: string } {
  if (input === undefined || input === null) return { list: [] }
  if (Array.isArray(input)) return { list: input.filter((v): v is string => typeof v === 'string') }
  if (typeof input !== 'string') return { list: [], raw: JSON.stringify(input) }
  const text = input.trim()
  if (text === '') return { list: [] }
  try {
    const parsed: unknown = JSON.parse(text)
    if (Array.isArray(parsed) && parsed.every(v => typeof v === 'string')) return { list: parsed as string[] }
  } catch {
    /* not JSON — fall through and keep the raw text */
  }
  return { list: [], raw: input }
}

export interface NormalizeOptions {
  now: string
  takenSlugs: ReadonlySet<string>
  newId?: () => string
}

function pickDefined(candidates: unknown[]): unknown {
  for (const candidate of candidates) if (candidate !== undefined) return candidate
  return undefined
}

/**
 * Adapt a save() payload (new-style fields or legacy v0.5.0 names) into a domain record.
 * Existing records keep their slug (DSH skill names stay stable across edits); new records get
 * a fresh unique slug.
 */
export function normalizeSkillInput(input: any, existing: SkillRecord | null, options: NormalizeOptions): SkillRecord {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('skill must be an object')
  const id = typeof input.id === 'string' && input.id.trim() !== '' ? input.id.trim() : existing?.id ?? (options.newId ? options.newId() : newSkillId())
  const nameRaw = pickDefined([input.name, existing?.name])
  const name = typeof nameRaw === 'string' ? nameRaw.trim() : ''
  if (name === '') throw new TypeError('skill.name must be a non-empty string')
  const description = str(pickDefined([input.description, existing?.description]))
  const systemPrompt = str(pickDefined([input.systemPrompt, input.system_prompt, existing?.systemPrompt]))
  const model = str(pickDefined([input.model, existing?.model]))
  const temperatureRaw = pickDefined([input.temperature, existing?.temperature])
  const temperature = typeof temperatureRaw === 'number' && Number.isFinite(temperatureRaw) ? temperatureRaw : null
  const category = str(pickDefined([input.category, existing?.category]))
  const liteRaw = pickDefined([input.liteEnabled, input.lite_enabled, existing?.liteEnabled])
  const liteEnabled = liteRaw === true

  const tagsSource = pickDefined([input.tags, input.tags_json, existing?.tags])
  const toolsSource = pickDefined([input.tools, input.tools_json, existing?.tools])
  const memorySource = pickDefined([input.memoryTags, input.memory_tags, existing?.memoryTags])
  const tags = parseStringArrayField(tagsSource, 'tags')
  const tools = parseStringArrayField(toolsSource, 'tools')
  const memoryTags = parseStringArrayField(memorySource, 'memoryTags')

  // Slug: keep a valid existing slug; otherwise assign (name/id normalised; collisions get -<sha1(id)[:4]>).
  let slug: string
  if (existing && isValidSlug(existing.slug)) slug = existing.slug
  else slug = assignSlug(name, id, options.takenSlugs)

  const createdAt = str(pickDefined([existing?.createdAt, input.createdAt, input.created_at])) || options.now
  const legacyRaw = pickDefined([input.legacy, existing?.legacy])
  const legacy = legacyRaw && typeof legacyRaw === 'object' && !Array.isArray(legacyRaw) ? (legacyRaw as Record<string, unknown>) : {}

  const record: SkillRecord = {
    id,
    name,
    slug,
    description,
    systemPrompt,
    model,
    temperature,
    category,
    tags: tags.list,
    ...(tags.raw !== undefined ? { tagsRaw: tags.raw } : {}),
    tools: tools.list,
    ...(tools.raw !== undefined ? { toolsRaw: tools.raw } : {}),
    memoryTags: memoryTags.list,
    ...(memoryTags.raw !== undefined ? { memoryTagsRaw: memoryTags.raw } : {}),
    liteEnabled,
    createdAt,
    updatedAt: options.now,
    dshSkillFile: dshSkillFileFor(slug),
    legacy,
  }
  // Preserve unknown passthrough fields of an existing record.
  if (existing) {
    for (const [key, value] of Object.entries(existing)) {
      if (!(key in record)) record[key] = value as any
    }
  }
  return record
}

export function toView(record: SkillRecord, includeLegacy = false): SkillView {
  const view: SkillView = {
    id: str(record.id),
    name: str(record.name),
    slug: str(record.slug),
    description: str(record.description),
    systemPrompt: str(record.systemPrompt),
    model: str(record.model),
    temperature: typeof record.temperature === 'number' && Number.isFinite(record.temperature) ? record.temperature : null,
    category: str(record.category),
    tags: Array.isArray(record.tags) ? record.tags : [],
    tools: Array.isArray(record.tools) ? record.tools : [],
    memoryTags: Array.isArray(record.memoryTags) ? record.memoryTags : [],
    liteEnabled: record.liteEnabled === true,
    createdAt: str(record.createdAt),
    updatedAt: str(record.updatedAt),
    dshSkillFile: str(record.dshSkillFile),
  }
  if (includeLegacy) {
    const legacy = record.legacy && typeof record.legacy === 'object' && !Array.isArray(record.legacy) ? record.legacy : {}
    view.legacy = legacy
  }
  return view
}

/** Sort list order: newest first (legacy `list_skills`: created_at DESC), id ASC as tiebreak. */
export function sortForList(records: readonly SkillRecord[]): SkillRecord[] {
  return [...records].sort((a, b) => {
    const ac = String(a.createdAt ?? '')
    const bc = String(b.createdAt ?? '')
    if (ac !== bc) return ac < bc ? 1 : -1
    if (a.id === b.id) return 0
    return a.id < b.id ? -1 : 1
  })
}

/** Normalise a legacy MCP server reference to the DSH `mcp__<serverName>__*` name segment. */
export function normalizeServerName(name: unknown): string {
  const out = String(name ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .slice(0, 32)
  return out.length === 0 ? 'server' : out
}

export interface ToolAllowEntry {
  ref: string
  kind: 'mcp' | 'mcp-dsh' | 'plugin'
  tool: string
}

export interface ToolAllowlist {
  allow: string[]
  mapped: ToolAllowEntry[]
  unmapped: string[]
}

/**
 * Legacy `tools_json` → DSH tool allowlist adapter:
 *  - `server/tool` (legacy MCP reference) → `mcp__<normalizeServerName(server)>__<tool>`
 *  - `mcp__…` (already a DSH MCP tool name) → kept as-is
 *  - `plugin/<pluginId>/<tool> [json args]` → `plugin/<pluginId>/<tool>` (args dropped)
 *  - anything else → `unmapped` (excluded from `allow`)
 */
export function legacyToolAllowlist(tools: unknown): ToolAllowlist {
  const allow: string[] = []
  const mapped: ToolAllowEntry[] = []
  const unmapped: string[] = []
  const seen = new Set<string>()
  const push = (tool: string, ref: string, kind: ToolAllowEntry['kind']) => {
    if (!seen.has(tool)) {
      seen.add(tool)
      allow.push(tool)
    }
    mapped.push({ ref, kind, tool })
  }
  for (const raw of Array.isArray(tools) ? tools : []) {
    if (typeof raw !== 'string') continue
    const ref = raw.trim()
    if (ref === '') continue
    if (ref.startsWith('mcp__')) {
      const tool = ref.split(/\s+/)[0]!
      push(tool, ref, 'mcp-dsh')
      continue
    }
    const pluginMatch = /^plugin\/([^\s/]+)\/([^\s]+)(?:\s+[\s\S]*)?$/.exec(ref)
    if (pluginMatch) {
      push(`plugin/${pluginMatch[1]}/${pluginMatch[2]}`, ref, 'plugin')
      continue
    }
    const slash = ref.indexOf('/')
    if (slash > 0) {
      const server = ref.slice(0, slash).trim()
      const rest = ref.slice(slash + 1).trim()
      const toolName = rest.split(/\s+/)[0] ?? ''
      if (server !== '' && toolName !== '') {
        push(`mcp__${normalizeServerName(server)}__${toolName}`, ref, 'mcp')
        continue
      }
    }
    unmapped.push(ref)
  }
  return { allow, mapped, unmapped }
}

export function newSkillId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `sk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

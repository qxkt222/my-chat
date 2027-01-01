/**
 * Jump-mode engines (open in the system browser) and custom URL templates.
 * Pure module (TS port of v0.5.0 `src/lib/websearch/engines.ts`, contract §2.3).
 */

export interface JumpEngine {
  id: string
  name: string
  group: 'general' | 'site'
  template: string
}

export interface CustomEngine {
  id: string
  name: string
  template: string
}

/** Preset jump engines: 5 general + 6 site engines (fixed order). */
export const JUMP_ENGINES: readonly JumpEngine[] = Object.freeze([
  { id: 'bing', name: 'Bing', group: 'general', template: 'https://www.bing.com/search?q={query}' },
  { id: 'google', name: 'Google', group: 'general', template: 'https://www.google.com/search?q={query}' },
  { id: 'duckduckgo', name: 'DuckDuckGo', group: 'general', template: 'https://duckduckgo.com/?q={query}' },
  { id: 'baidu', name: '百度', group: 'general', template: 'https://www.baidu.com/s?wd={query}' },
  { id: 'sogou', name: '搜狗', group: 'general', template: 'https://www.sogou.com/web?query={query}' },
  { id: 'github', name: 'GitHub', group: 'site', template: 'https://github.com/search?q={query}' },
  { id: 'bilibili', name: '哔哩哔哩', group: 'site', template: 'https://search.bilibili.com/all?keyword={query}' },
  { id: 'zhihu', name: '知乎', group: 'site', template: 'https://www.zhihu.com/search?type=content&q={query}' },
  { id: 'youtube', name: 'YouTube', group: 'site', template: 'https://www.youtube.com/results?search_query={query}' },
  { id: 'weibo', name: '微博', group: 'site', template: 'https://s.weibo.com/weibo?q={query}' },
  { id: 'xiaohongshu', name: '小红书', group: 'site', template: 'https://www.xiaohongshu.com/search_result?keyword={query}' },
] as const)

export const JUMP_ENGINE_IDS: readonly string[] = Object.freeze(JUMP_ENGINES.map(e => e.id))

/** Fill `{query}` with the URI-encoded query (all occurrences). */
export function buildJumpUrl(template: string, query: string): string {
  return template.split('{query}').join(encodeURIComponent(query))
}

const CUSTOM_ENGINE_ID = /^[a-z0-9_-]{1,32}$/u
export const MAX_CUSTOM_ENGINES = 20
export const MAX_CUSTOM_ENGINE_NAME = 40

function validTemplate(template: unknown): template is string {
  if (typeof template !== 'string') return false
  const t = template.trim()
  return t.includes('{query}') && (t.startsWith('http://') || t.startsWith('https://'))
}

/** Parse user custom engines: bad JSON / invalid entries dropped; ids unique; ≤20 entries. */
export function parseCustomEngines(raw: unknown): CustomEngine[] {
  let list: unknown = raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.length === 0) return []
    try {
      list = JSON.parse(trimmed)
    } catch {
      return []
    }
  }
  if (!Array.isArray(list)) return []
  const out: CustomEngine[] = []
  const seen = new Set<string>()
  for (const entry of list) {
    if (out.length >= MAX_CUSTOM_ENGINES) break
    if (entry === null || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id.trim() : ''
    const name = typeof rec.name === 'string' ? rec.name.trim() : ''
    const template = typeof rec.template === 'string' ? rec.template.trim() : ''
    if (!CUSTOM_ENGINE_ID.test(id) || seen.has(id)) continue
    if (name.length === 0 || [...name].length > MAX_CUSTOM_ENGINE_NAME) continue
    if (!validTemplate(template)) continue
    seen.add(id)
    out.push({ id, name, template })
  }
  return out
}

/** Resolve the URL template of a jump engine id (preset or custom); null when unknown. */
export function resolveJumpTemplate(engineId: string, custom: readonly CustomEngine[]): string | null {
  const id = engineId.trim()
  const preset = JUMP_ENGINES.find(e => e.id === id)
  if (preset !== undefined) return preset.template
  const mine = custom.find(e => e.id === id)
  return mine === undefined ? null : mine.template
}

/** Validate custom engines for a config save (same normalization as parseCustomEngines). */
export function normalizeCustomEngines(value: unknown): CustomEngine[] | null {
  if (typeof value === 'string') return parseCustomEngines(value)
  if (!Array.isArray(value)) return null
  const normalized = parseCustomEngines(JSON.stringify(value))
  // Reject (rather than silently drop) when the caller passed structured entries that are invalid.
  if (normalized.length !== value.length) return null
  return normalized
}

/**
 * AI captioning helpers for `@mychat/kernel-gallery` (design 03 §4.7): one-shot multimodal call through
 * the DSH `llm` service. The target route/model is the primary default from `mychat_models.defaults`
 * (tolerant read-only snapshot: open domain when present, else `<DSH_HOME>/data/mychat_models.json`),
 * overridable per request with `{provider, model}`.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

export interface CaptionTarget {
  provider: string
  model: string
}

export const CAPTION_MODES = ['caption', 'tags', 'both'] as const
export type CaptionMode = (typeof CAPTION_MODES)[number]

export const CAPTION_SYSTEM_PROMPT =
  '你是一个图像标注助手。请用简体中文为图片写一句简洁准确的描述（不超过 120 字），并给出 3 到 8 个简短标签。' +
  '只输出一个 JSON 对象，格式：{"caption":"...","tags":["..."]}，不要输出其他文字。'

export const CAPTION_TAGS_SYSTEM_PROMPT =
  '你是一个图像打标助手。请为图片给出 3 到 8 个简短标签（每个不超过 16 字，描述主体、风格、场景或情绪）。' +
  '只输出一个 JSON 对象，格式：{"tags":["..."]}，不要输出其他文字。'

export function captionSystemPrompt(mode: unknown): string {
  return mode === 'tags' ? CAPTION_TAGS_SYSTEM_PROMPT : CAPTION_SYSTEM_PROMPT
}

export function normalizeCaptionMode(mode: unknown): CaptionMode {
  if (mode === undefined || mode === null || mode === '') return 'both'
  if ((CAPTION_MODES as readonly string[]).includes(mode as string)) return mode as CaptionMode
  throw Object.assign(new Error(`mode must be one of ${CAPTION_MODES.join('|')}`), { code: 'gallery/invalid-argument' })
}

function asRecord(value: unknown): Record<string, any> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : null
}

/** Tolerantly extract `{provider, model}` from a `mychat_models.defaults` record. */
export function pickCaptionTarget(value: unknown): CaptionTarget | null {
  const rec = asRecord(value)
  if (rec === null) return null
  if (typeof rec.provider === 'string' && typeof rec.model === 'string' && rec.provider.trim() !== '' && rec.model.trim() !== '') {
    return { provider: rec.provider.trim(), model: rec.model.trim() }
  }
  if (typeof rec.routeId === 'string' && typeof rec.model === 'string' && rec.routeId.trim() !== '' && rec.model.trim() !== '') {
    return { provider: rec.routeId.trim(), model: rec.model.trim() }
  }
  if (typeof rec.defaultRoute === 'string' && typeof rec.defaultModel === 'string' && rec.defaultRoute.trim() !== '' && rec.defaultModel.trim() !== '') {
    return { provider: rec.defaultRoute.trim(), model: rec.defaultModel.trim() }
  }
  if (rec.model !== null && typeof rec.model === 'object') {
    const inner = pickCaptionTarget(rec.model)
    if (inner !== null) return inner
  }
  for (const key of ['primary', 'default', 'main', 'chat', 'work', 'selected']) {
    if (rec[key] !== undefined) {
      const inner = pickCaptionTarget(rec[key])
      if (inner !== null) return inner
    }
  }
  return null
}

/** Resolve the caption model: explicit `{provider, model}` override → `defaults.primary` → `defaults.default`. */
export function resolveCaptionTarget(defaults: Record<string, any> | null | undefined, override?: { provider?: unknown; model?: unknown } | null): CaptionTarget | null {
  if (override !== null && override !== undefined && typeof override.provider === 'string' && typeof override.model === 'string' && override.provider.trim() !== '' && override.model.trim() !== '') {
    return { provider: override.provider.trim(), model: override.model.trim() }
  }
  const d = asRecord(defaults)
  if (d === null) return null
  if (d.primary !== undefined) {
    const t = pickCaptionTarget(d.primary)
    if (t !== null) return t
  }
  return pickCaptionTarget(d)
}

function storageRootDir(env: Record<string, string | undefined>): string {
  if (typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '') return path.join(env.DSH_HOME, 'data')
  if (typeof env.MYCHAT_DATA_ROOT === 'string' && env.MYCHAT_DATA_ROOT.trim() !== '') return path.join(env.MYCHAT_DATA_ROOT, 'dsh-home', 'data')
  return ''
}

/** Read-only tolerant snapshot of `mychat_models.defaults` (open domain first, else the JSON unit file). */
export function readModelsDefaults(ctx: any, env: Record<string, string | undefined> = process.env): Record<string, any> {
  try {
    const facility = typeof ctx?.get === 'function' ? ctx.get('storageDomain') : ctx?.storageDomain
    const domain = typeof facility?.get === 'function' ? facility.get('mychat_models') : undefined
    if (domain !== undefined && domain !== null && typeof domain.table === 'function') {
      const table = domain.table('defaults')
      if (table !== undefined && typeof table.entries === 'function') {
        return asRecord(Object.fromEntries(table.entries())) ?? {}
      }
    }
  } catch {
    /* fall through to the unit file */
  }
  try {
    const root = storageRootDir(env)
    if (root === '') return {}
    const file = path.join(root, 'mychat_models.json')
    if (!existsSync(file)) return {}
    const doc = JSON.parse(readFileSync(file, 'utf8'))
    return asRecord(doc?.tables?.defaults) ?? {}
  } catch {
    return {}
  }
}

/** Parse the model reply into `{caption, tags}` — JSON (optionally fenced) or plain text fallback. */
export function parseCaptionResponse(text: string): { caption: string | null; tags: string[] } {
  const raw = String(text ?? '').trim()
  if (raw === '') return { caption: null, tags: [] }
  const candidates: string[] = []
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw)
  if (fenced !== null) candidates.push(fenced[1]!.trim())
  candidates.push(raw)
  const first = raw.indexOf('{')
  const last = raw.lastIndexOf('}')
  if (first >= 0 && last > first) candidates.push(raw.slice(first, last + 1))
  for (const candidate of candidates) {
    let doc: any
    try {
      doc = JSON.parse(candidate)
    } catch {
      continue
    }
    const rec = asRecord(doc)
    if (rec === null) continue
    const captionRaw = rec.caption ?? rec.description ?? rec.title
    const caption = typeof captionRaw === 'string' && captionRaw.trim() !== '' ? captionRaw.trim().slice(0, 4000) : null
    let tags: string[] = []
    const tagsRaw = rec.tags ?? rec.labels
    if (Array.isArray(tagsRaw)) tags = tagsRaw.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => t.trim().replace(/\s+/g, ' ').slice(0, 64))
    else if (typeof tagsRaw === 'string') tags = tagsRaw.split(/[,，、;；]/).map((t) => t.trim()).filter((t) => t !== '').map((t) => t.slice(0, 64))
    const unique: string[] = []
    for (const tag of tags) if (!unique.includes(tag)) unique.push(tag)
    if (caption !== null || unique.length > 0) return { caption, tags: unique.slice(0, 32) }
  }
  return { caption: raw.slice(0, 4000), tags: [] }
}

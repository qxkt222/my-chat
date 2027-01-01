/**
 * @mychat/kernel-characters — pure helpers (00-FREEZE §5.1 #33: `mychat_characters` single / table `index`).
 *
 * Character card JSON files (`v6/files/characters/<id>.json`) remain the source of truth for card
 * content (02 §3.3); the domain only carries the library index (order / favorites). Pure functions here
 * have no DSH imports and are built as a standalone entry (`lib/pure.js`).
 */

/** Character ids double as file stems: no path separators, no dots, no traversal (1..128 chars). */
export const CHARACTER_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

/** Escape a per-record key into `[a-zA-Z0-9_-]` (same k() as kernel-migrate util.ts). */
export function k(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    const code = value.charCodeAt(i)
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-') {
      out += ch
    } else {
      out += '_' + code.toString(16).toUpperCase().padStart(4, '0')
    }
  }
  return out
}

export function isValidCharacterId(id: unknown): id is string {
  return typeof id === 'string' && CHARACTER_ID_PATTERN.test(id)
}

/** File name of one character card inside `v6/files/characters/` (id already validated). */
export function characterFileName(id: string): string {
  if (!isValidCharacterId(id)) throw new TypeError(`character id 必须匹配 [A-Za-z0-9_-]{1,128}（收到 ${JSON.stringify(id)}）`)
  return `${id}.json`
}

export function isPlainObject(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Normalise a submitted card before writing: requires a valid `id`, keeps every other field verbatim
 * (legacy + V2/V3 fields pass through), fills non-breaking defaults for the handful of display fields.
 */
export function normalizeCharacterCard(input: Record<string, any>, fallbackId?: string): Record<string, any> {
  const card: Record<string, any> = { ...input }
  const id = typeof card.id === 'string' && card.id !== '' ? card.id : fallbackId
  if (!isValidCharacterId(id)) throw new TypeError(`character id 必须匹配 [A-Za-z0-9_-]{1,128}（收到 ${JSON.stringify(card.id)}）`)
  card.id = id
  card.name = typeof card.name === 'string' ? card.name : ''
  card.favorite = card.favorite === true
  return card
}

export interface CharacterIndexEntry {
  id: string
  order: number
  favorite: boolean
  updatedAt?: string
}

/** Overlay the index (order / favorite) onto one card record for listing. */
export function overlayIndex(card: Record<string, any>, entry: CharacterIndexEntry | undefined): Record<string, any> {
  if (entry === undefined) return { ...card, order: null, favorite: card.favorite === true }
  return { ...card, order: entry.order, favorite: entry.favorite === true }
}

/** Sort cards by index order (unindexed last), then name, then id. */
export function sortCharacters(cards: ReadonlyArray<Record<string, any>>, index: ReadonlyMap<string, CharacterIndexEntry>): Record<string, any>[] {
  const keyOf = (card: Record<string, any>): number => {
    const entry = index.get(String(card.id))
    return entry !== undefined && typeof entry.order === 'number' && Number.isFinite(entry.order) ? entry.order : Number.MAX_SAFE_INTEGER
  }
  return [...cards].sort((a, b) => {
    const ao = keyOf(a)
    const bo = keyOf(b)
    if (ao !== bo) return ao - bo
    const an = String(a.name ?? '')
    const bn = String(b.name ?? '')
    if (an !== bn) return an < bn ? -1 : 1
    const ai = String(a.id)
    const bi = String(b.id)
    return ai < bi ? -1 : ai > bi ? 1 : 0
  })
}

/** Next order value after the highest indexed order (-1 when the index is empty). */
export function nextIndexOrder(entries: ReadonlyArray<{ order?: unknown }>, excludeId?: string): number {
  let max = -1
  for (const entry of entries) {
    const id = (entry as { id?: string }).id
    if (excludeId !== undefined && id === excludeId) continue
    if (typeof entry.order === 'number' && Number.isFinite(entry.order) && entry.order > max) max = entry.order
  }
  return max + 1
}

/** Build the next index entry for one card (preserves an existing order; new cards go to the end). */
export function mergeIndexEntry(existing: CharacterIndexEntry | undefined, id: string, patch: { favorite?: boolean; order?: number }, all: ReadonlyArray<{ order?: unknown }>, nowIso: string): CharacterIndexEntry {
  const order = typeof patch.order === 'number' && Number.isFinite(patch.order) ? patch.order : (existing?.order ?? nextIndexOrder(all, id))
  const favorite = typeof patch.favorite === 'boolean' ? patch.favorite : (existing?.favorite ?? false)
  return { id, order, favorite, updatedAt: nowIso }
}

/**
 * Pure helpers for kernel-notes (dependency-free; covered by unit tests):
 *  - tokenizer + in-process inverted index (ASCII words + CJK unigrams/bigrams) for sub-100ms @ 5000 notes;
 *  - `[[wikilink]]` parsing;
 *  - Markdown YAML-ish front-matter parse/serialize + filename slugs.
 */

export const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/

export interface QueryTokens {
  /** Discriminating tokens: ASCII words and CJK bigrams. */
  strong: string[]
  /** Fallback tokens: single CJK characters (used only when a query has no strong token). */
  weak: string[]
}

function isAsciiWordChar(code: number): boolean {
  return (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f
}

export function tokenizeQuery(text: string): QueryTokens {
  const strong: string[] = []
  const weak: string[] = []
  const seenS = new Set<string>()
  const seenW = new Set<string>()
  const pushS = (t: string): void => {
    if (!seenS.has(t)) {
      seenS.add(t)
      strong.push(t)
    }
  }
  const pushW = (t: string): void => {
    if (!seenW.has(t)) {
      seenW.add(t)
      weak.push(t)
    }
  }
  const src = String(text ?? '').toLowerCase()
  let i = 0
  while (i < src.length) {
    const ch = src[i]!
    const code = src.charCodeAt(i)
    if (isAsciiWordChar(code)) {
      let j = i + 1
      while (j < src.length && isAsciiWordChar(src.charCodeAt(j))) j += 1
      const word = src.slice(i, j)
      if (word.length >= 2 || /[0-9]/.test(word)) pushS(word)
      i = j
      continue
    }
    if (CJK_RE.test(ch)) {
      let j = i
      while (j < src.length && CJK_RE.test(src[j]!)) j += 1
      const run = src.slice(i, j)
      for (let p = 0; p < run.length; p += 1) {
        pushW(run[p]!)
        if (p + 1 < run.length) pushS(run.slice(p, p + 2))
      }
      i = j
      continue
    }
    i += 1
  }
  return { strong, weak }
}

/** Index terms for a document: ASCII words + CJK bigrams (strong) and CJK unigrams (weak). */
export function tokenizeDoc(text: string): { strong: string[]; weak: string[] } {
  return tokenizeQuery(text)
}

function bump(map: Map<string, number>, key: string, by: number): void {
  map.set(key, (map.get(key) ?? 0) + by)
}

export interface IndexedFields {
  title: string
  contentMd: string
  tags: string[]
}

export interface IndexHit {
  id: string
  score: number
  matched: string[]
}

/**
 * In-process inverted index with weighted fields (title ×3, tags ×2, body ×1).
 * Add/remove keep it in sync with writes; `search` is O(matched postings).
 */
export class NotesIndex {
  private readonly postings = new Map<string, Map<string, number>>()
  private readonly docTerms = new Map<string, Map<string, number>>()
  private readonly docStrong = new Map<string, Set<string>>()
  private totalDocs = 0

  get size(): number {
    return this.totalDocs
  }

  private static termsOf(fields: IndexedFields): { all: Map<string, number>; strong: Set<string> } {
    const all = new Map<string, number>()
    const strong = new Set<string>()
    const add = (text: string, weight: number): void => {
      const { strong: s, weak: w } = tokenizeDoc(text)
      for (const t of s) {
        bump(all, t, weight)
        strong.add(t)
      }
      for (const t of w) bump(all, t, weight)
    }
    add(fields.title ?? '', 3)
    add((fields.tags ?? []).join(' '), 2)
    add(fields.contentMd ?? '', 1)
    return { all, strong }
  }

  add(id: string, fields: IndexedFields): void {
    if (this.docTerms.has(id)) this.remove(id)
    const { all, strong } = NotesIndex.termsOf(fields)
    this.docTerms.set(id, all)
    this.docStrong.set(id, strong)
    for (const [term, tf] of all) {
      let posting = this.postings.get(term)
      if (posting === undefined) {
        posting = new Map()
        this.postings.set(term, posting)
      }
      posting.set(id, tf)
    }
    this.totalDocs += 1
  }

  remove(id: string): void {
    const terms = this.docTerms.get(id)
    if (terms === undefined) return
    for (const term of terms.keys()) {
      const posting = this.postings.get(term)
      if (posting === undefined) continue
      posting.delete(id)
      if (posting.size === 0) this.postings.delete(term)
    }
    this.docTerms.delete(id)
    this.docStrong.delete(id)
    this.totalDocs = Math.max(0, this.totalDocs - 1)
  }

  has(id: string): boolean {
    return this.docTerms.has(id)
  }

  clear(): void {
    this.postings.clear()
    this.docTerms.clear()
    this.docStrong.clear()
    this.totalDocs = 0
  }

  /**
   * Rank documents for `query`. Strong tokens (words / CJK bigrams) are required; a single-CJK-char query
   * falls back to unigrams. Score = Σ idf(t) · (1 + ln tf(t)); tf already carries field weights.
   */
  search(query: string, options: { limit?: number } = {}): IndexHit[] {
    const { strong, weak } = tokenizeQuery(query)
    const tokens = strong.length > 0 ? strong : weak
    if (tokens.length === 0 || this.totalDocs === 0) return []
    const scores = new Map<string, number>()
    const matchedBy = new Map<string, string[]>()
    const n = this.totalDocs
    for (const token of tokens) {
      const posting = this.postings.get(token)
      if (posting === undefined) continue
      const df = posting.size
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5))
      for (const [id, tf] of posting) {
        scores.set(id, (scores.get(id) ?? 0) + idf * (1 + Math.log(1 + tf)))
        const list = matchedBy.get(id)
        if (list === undefined) matchedBy.set(id, [token])
        else list.push(token)
      }
    }
    const hits: IndexHit[] = []
    for (const [id, score] of scores) hits.push({ id, score, matched: matchedBy.get(id) ?? [] })
    hits.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const limit = Number.isFinite(options.limit) ? Math.max(1, Math.trunc(options.limit as number)) : hits.length
    return hits.slice(0, limit)
  }
}

/** Parse `[[Target]]`, `[[Target|alias]]`, `[[Target#section]]` into unique link targets (order preserved). */
export function extractLinks(contentMd: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const src = String(contentMd ?? '')
  const re = /\[\[([^\[\]\n]+?)\]\]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src)) !== null) {
    const inner = m[1]!
    const target = inner.split('|')[0]!.split('#')[0]!.trim()
    if (target === '' || seen.has(target)) continue
    seen.add(target)
    out.push(target)
  }
  return out
}

export interface FrontMatter {
  title?: string
  tags?: string[]
  pinned?: boolean
  favorite?: boolean
  createdAt?: string
  updatedAt?: string
  folder?: string
  [k: string]: unknown
}

/** Split `---\nkey: value\n---\nbody`; tolerant: no front matter → `{meta:{}, body: md}`. */
export function parseFrontMatter(md: string): { meta: FrontMatter; body: string } {
  const src = String(md ?? '')
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(src)
  if (m === null) return { meta: {}, body: src }
  const meta: FrontMatter = {}
  for (const rawLine of m[1]!.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    const raw = line.slice(idx + 1).trim()
    let value: unknown = raw
    if (raw.startsWith('"') || raw.startsWith('[') || raw.startsWith('{')) {
      try {
        value = JSON.parse(raw)
      } catch {
        value = raw
      }
    } else if (raw === 'true' || raw === 'false') {
      value = raw === 'true'
    }
    if (key === 'tags' && !Array.isArray(value)) value = String(value).split(',').map(s => s.trim()).filter(Boolean)
    meta[key] = value
  }
  if (meta.title !== undefined && typeof meta.title !== 'string') meta.title = String(meta.title)
  if (Array.isArray(meta.tags)) meta.tags = meta.tags.map(t => String(t).trim()).filter(Boolean)
  return { meta, body: src.slice(m[0]!.length) }
}

/** Serialize front matter + body (JSON-quoted scalars, deterministic key order). */
export function serializeNoteFile(note: { title: string; contentMd: string; tags?: string[]; pinned?: boolean; favorite?: boolean; createdAt?: string; updatedAt?: string }): string {
  const lines = ['---', `title: ${JSON.stringify(note.title ?? '')}`, `tags: ${JSON.stringify(note.tags ?? [])}`, `pinned: ${note.pinned === true}`, `favorite: ${note.favorite === true}`]
  if (note.createdAt) lines.push(`createdAt: ${JSON.stringify(note.createdAt)}`)
  if (note.updatedAt) lines.push(`updatedAt: ${JSON.stringify(note.updatedAt)}`)
  lines.push('---', '')
  const body = String(note.contentMd ?? '').replace(/\r\n/g, '\n')
  return lines.join('\n') + (body.endsWith('\n') ? body : body + '\n')
}

/** Filesystem-safe file stem from a note title (keeps unicode letters/digits, collapses the rest to '-'). */
export function slugifyTitle(title: string): string {
  const cleaned = String(title ?? '')
    .trim()
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80)
  return cleaned === '' ? 'untitled' : cleaned
}

/** First ATX heading of a markdown body (`# Title`), if any. */
export function firstHeading(md: string): string | null {
  const m = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m.exec(String(md ?? ''))
  return m === null ? null : m[1]!.trim()
}

/** Build a highlighted text snippet around the first matching query token. */
export function makeSnippet(contentMd: string, tokens: string[], maxLen = 160): string {
  const text = String(contentMd ?? '').replace(/[#>*`_\[\]()!-]/g, ' ').replace(/\s+/g, ' ').trim()
  if (text.length <= maxLen) return text
  const lower = text.toLowerCase()
  let best = -1
  for (const token of tokens) {
    if (token === '') continue
    const idx = lower.indexOf(token)
    if (idx >= 0 && (best < 0 || idx < best)) best = idx
  }
  if (best < 0) return text.slice(0, maxLen) + '…'
  const start = Math.max(0, best - 40)
  const end = Math.min(text.length, start + maxLen)
  return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '')
}

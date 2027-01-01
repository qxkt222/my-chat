/**
 * NotesCore — the domain-backed notes service (`mychat_notes`, per-record tables notes/folders/revisions + global).
 * Owns: notes/folders/revisions CRUD, in-process inverted-index full-text search, `[[wikilink]]` resolution +
 * backlinks, Markdown import/export, daily notes, AI actions (through the auxiliary model) and the first-run
 * welcome note. The cordis Remote wrapper + agent tools live in index.ts / tool.ts.
 *
 * Nothing here logs note content; persistence goes through `ctx.storageDomain` only.
 */
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { AIUnavailableError, resolveTargetFor, runAuxiliary } from './ai'
import type { NotesDomain, NoteFolderRecord, NoteRecord, NoteRevisionRecord } from './domain'
import { notesSpec } from './domain'
import { extractLinks, firstHeading, makeSnippet, NotesIndex, parseFrontMatter, serializeNoteFile, slugifyTitle, tokenizeQuery } from './pure'
import { emitAppEvent } from './events'
import { k } from './keys'

export const PACKAGE = '@mychat/kernel-notes'
export const REVISION_LIMIT = 20
export const DEFAULT_SEARCH_LIMIT = 20
export const MAX_SEARCH_LIMIT = 100
export const NOTE_EVENTS = ['note.saved'] as const
export const DEFAULT_DAILY_TEMPLATE = '# {{date}}\n\n'
export const WELCOME_TITLE = '欢迎使用 my-chat 笔记'
export const WELCOME_BODY = [
  '# 欢迎使用 my-chat 笔记',
  '',
  '- 用 Markdown 书写，支持 `[[双链]]` 与反向链接。',
  '- 右侧「AI 动作」可以续写、改写、摘要、翻译、提取待办或问答；结果会产生一条可恢复的修订记录。',
  '- 通过导入 / 导出与 `.md` 文件互通。',
  '',
  '试着链接到 [[欢迎使用 my-chat 笔记]]，或在聊天里让助手写入笔记。',
  '',
].join('\n')

const REVISION_REASONS = new Set(['edit', 'ai', 'import', 'restore'])
const AI_ACTIONS = new Set(['continue', 'rewrite', 'summarize', 'translate', 'extractTodos', 'qa'])

export class NotesError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'NotesError'
    this.code = code
  }
}

export function asObject(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {}
}

function invalid(message: string): NotesError {
  return new NotesError('notes/invalid-argument', message)
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw invalid(`${name} must be a non-empty string`)
  return value.trim()
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

export function normalizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string') continue
    const tag = raw.trim().slice(0, 64)
    if (tag !== '' && !out.includes(tag)) out.push(tag)
    if (out.length >= 50) break
  }
  return out
}

function normalizeTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const t = value.replace(/\s+/g, ' ').trim().slice(0, 300)
  return t === '' ? null : t
}

function round(n: number, digits = 3): number {
  const f = 10 ** digits
  return Math.round(n * f) / f
}

export interface NotesConfig {
  now?: () => string
  seedWelcome?: boolean
  aiTarget?: { provider: string; model: string }
  [k: string]: unknown
}

export class NotesCore {
  private readonly ctx: any
  private readonly config: NotesConfig
  private readonly index = new NotesIndex()
  private indexReady = false
  private domainPromise: Promise<NotesDomain> | undefined
  private disposed = false
  private revSeq = 0

  constructor(ctx: any, config: NotesConfig = {}) {
    this.ctx = ctx
    this.config = config ?? {}
  }

  private now(): string {
    return typeof this.config.now === 'function' ? this.config.now() : new Date().toISOString()
  }

  private warn(message: string): void {
    try {
      const logger = this.ctx?.logger
      if (logger && typeof logger.warn === 'function') logger.warn(`kernel-notes: ${message}`)
    } catch {
      /* logging must never break the turn */
    }
  }

  private emit(name: string, payload: Record<string, unknown>): void {
    emitAppEvent(this.ctx, name, payload, this.now())
  }

  // ── domain lifecycle ────────────────────────────────────────────────────────────────────────

  private storageDomain(): any {
    let sd: any
    try {
      sd = typeof this.ctx?.get === 'function' ? this.ctx.get('storageDomain') : undefined
    } catch {
      sd = undefined
    }
    if (sd === undefined || sd === null) sd = this.ctx?.storageDomain
    if (sd === undefined || sd === null || typeof sd.open !== 'function') throw new NotesError('notes/internal', 'storageDomain service is unavailable')
    return sd
  }

  async ensureDomain(): Promise<NotesDomain> {
    if (this.disposed) throw new NotesError('notes/internal', 'notes service is disposed')
    if (this.domainPromise === undefined) {
      this.domainPromise = (async () => {
        const domain = (await this.storageDomain().open(notesSpec)) as NotesDomain
        if (this.disposed) {
          await domain.close().catch(() => {})
          throw new NotesError('notes/internal', 'notes service is disposed')
        }
        return domain
      })()
    }
    try {
      return await this.domainPromise
    } catch (error) {
      this.domainPromise = undefined
      if (error instanceof NotesError) throw error
      throw new NotesError('notes/internal', `cannot open mychat_notes: ${String((error as Error)?.message ?? error)}`)
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.indexReady = false
    this.index.clear()
    const pending = this.domainPromise
    this.domainPromise = undefined
    if (pending === undefined) return
    try {
      const domain = await pending
      await domain.close()
    } catch {
      /* best effort teardown */
    }
  }

  private async tables(): Promise<{ notes: NotesDomain['table'] extends (name: any) => infer R ? R : never; folders: any; revisions: any; global: any }> {
    const domain = await this.ensureDomain()
    return { notes: domain.table('notes'), folders: domain.table('folders'), revisions: domain.table('revisions'), global: domain.global } as any
  }

  private allNotes(table: any): NoteRecord[] {
    const out: NoteRecord[] = []
    for (const [, value] of table.entries()) if (value !== null && typeof value === 'object') out.push(value as NoteRecord)
    return out
  }

  private requireNote(table: any, id: unknown): NoteRecord {
    const noteId = requireString(id, 'id')
    const note = table.get(k(noteId)) as NoteRecord | undefined
    if (note === undefined || note === null) throw new NotesError('notes/not-found', `note ${noteId} not found`)
    return note
  }

  private liveNote(table: any, id: unknown): NoteRecord {
    const note = this.requireNote(table, id)
    if (typeof note.deletedAt === 'string' && note.deletedAt !== '') throw new NotesError('notes/not-found', `note ${note.id} is in the trash`)
    return note
  }

  private async checkFolder(folders: any, folderId: unknown): Promise<string | null> {
    if (folderId === undefined || folderId === null || folderId === '') return null
    if (typeof folderId !== 'string') throw invalid('folderId must be a string or null')
    if (folders.get(k(folderId)) === undefined) throw new NotesError('notes/folder-not-found', `folder ${folderId} not found`)
    return folderId
  }

  /**
   * Resolve `{folderId?, folder?}`: an explicit folderId must exist; a `folder` NAME picks the first top-level
   * folder with that name, creating it when missing (convenience for workflow/script steps and agents).
   */
  private async folderFromInput(folders: any, o: Record<string, any>): Promise<string | null> {
    if (o.folderId !== undefined) return this.checkFolder(folders, o.folderId)
    if (typeof o.folder !== 'string' || o.folder.trim() === '') return null
    const name = o.folder.trim().toLowerCase()
    for (const [, f] of folders.entries()) {
      if ((f.parentId ?? null) === null && String(f.name ?? '').trim().toLowerCase() === name) return f.id as string
    }
    return (await this.createFolder({ name: o.folder.trim() })).folder.id
  }

  // ── index ───────────────────────────────────────────────────────────────────────────────────

  private async ensureIndex(): Promise<void> {
    if (this.indexReady) return
    const { notes } = await this.tables()
    this.index.clear()
    for (const note of this.allNotes(notes)) {
      if (typeof note.deletedAt === 'string' && note.deletedAt !== '') continue
      this.index.add(note.id, { title: note.title ?? '', contentMd: note.contentMd ?? '', tags: Array.isArray(note.tags) ? note.tags : [] })
    }
    this.indexReady = true
  }

  private reindex(note: NoteRecord): void {
    if (!this.indexReady) return
    if (typeof note.deletedAt === 'string' && note.deletedAt !== '') this.index.remove(note.id)
    else this.index.add(note.id, { title: note.title ?? '', contentMd: note.contentMd ?? '', tags: Array.isArray(note.tags) ? note.tags : [] })
  }

  // ── views ───────────────────────────────────────────────────────────────────────────────────

  private summary(note: NoteRecord) {
    const content = typeof note.contentMd === 'string' ? note.contentMd : ''
    return {
      id: note.id,
      title: note.title ?? '',
      folderId: note.folderId ?? null,
      tags: Array.isArray(note.tags) ? [...note.tags] : [],
      pinned: note.pinned === true,
      favorite: note.favorite === true,
      links: Array.isArray(note.links) ? [...note.links] : [],
      createdAt: note.createdAt ?? '',
      updatedAt: note.updatedAt ?? '',
      deletedAt: note.deletedAt ?? null,
      excerpt: makeSnippet(content, [], 120),
      size: content.length,
    }
  }

  private view(note: NoteRecord): NoteRecord {
    return {
      ...note,
      folderId: note.folderId ?? null,
      tags: Array.isArray(note.tags) ? [...note.tags] : [],
      pinned: note.pinned === true,
      favorite: note.favorite === true,
      links: Array.isArray(note.links) ? [...note.links] : [],
      deletedAt: note.deletedAt ?? null,
    }
  }

  // ── first-run welcome note ──────────────────────────────────────────────────────────────────

  /** Seed one welcome note on a fresh domain (no notes yet and `welcomeSeeded` flag absent). Never throws. */
  async ensureWelcome(): Promise<{ seeded: boolean }> {
    try {
      if (this.config.seedWelcome === false) return { seeded: false }
      const { notes, global } = await this.tables()
      const g = global.get() ?? {}
      if (g.welcomeSeeded === true) return { seeded: false }
      let seeded = false
      if (notes.size === 0) {
        const ts = this.now()
        const note: NoteRecord = {
          id: 'note-welcome',
          title: WELCOME_TITLE,
          contentMd: WELCOME_BODY,
          folderId: null,
          tags: ['欢迎'],
          pinned: true,
          favorite: false,
          links: extractLinks(WELCOME_BODY),
          createdAt: ts,
          updatedAt: ts,
          deletedAt: null,
        }
        await notes.put(k(note.id), note)
        seeded = true
        if (this.indexReady) this.reindex(note)
      }
      await global.set({ ...g, schemaVersion: 1, welcomeSeeded: true })
      return { seeded }
    } catch (error) {
      this.warn(`welcome note skipped: ${String((error as Error)?.message ?? error)}`)
      return { seeded: false }
    }
  }

  // ── notes CRUD ──────────────────────────────────────────────────────────────────────────────

  async list(options?: unknown) {
    const opts = asObject(options)
    const { notes } = await this.tables()
    const includeDeleted = opts.includeDeleted === true
    const folderId = typeof opts.folderId === 'string' ? opts.folderId : null
    const tag = typeof opts.tag === 'string' && opts.tag.trim() !== '' ? opts.tag.trim() : null
    const filterFolder = opts.folderId !== undefined && opts.folderId !== null
    const list = this.allNotes(notes).filter(note => {
      const deleted = typeof note.deletedAt === 'string' && note.deletedAt !== ''
      if (deleted && !includeDeleted) return false
      if (filterFolder && (note.folderId ?? null) !== folderId) return false
      if (tag !== null && !(Array.isArray(note.tags) && note.tags.includes(tag))) return false
      return true
    })
    list.sort((a, b) => {
      const pa = a.pinned === true ? 1 : 0
      const pb = b.pinned === true ? 1 : 0
      if (pa !== pb) return pb - pa
      const ua = a.updatedAt ?? ''
      const ub = b.updatedAt ?? ''
      if (ua !== ub) return ua < ub ? 1 : -1
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
    return { notes: list.map(n => this.summary(n)), total: list.length }
  }

  async get(id?: unknown) {
    const { notes } = await this.tables()
    const note = this.requireNote(notes, id)
    const others = this.allNotes(notes).filter(n => n.id !== note.id && !(typeof n.deletedAt === 'string' && n.deletedAt !== ''))
    return { note: this.view(note), ...this.linkView(note, others) }
  }

  private linkView(note: NoteRecord, others: NoteRecord[]) {
    const byId = new Map<string, NoteRecord>()
    const byTitle = new Map<string, NoteRecord>()
    for (const n of others) {
      byId.set(n.id, n)
      const key = (n.title ?? '').trim().toLowerCase()
      if (key !== '' && !byTitle.has(key)) byTitle.set(key, n)
    }
    const targets = Array.isArray(note.links) ? note.links : []
    const links = targets.map(target => {
      const hit = byId.get(target) ?? byTitle.get(target.trim().toLowerCase())
      return { target, id: hit?.id ?? null, title: hit?.title ?? null, missing: hit === undefined }
    })
    const ownTitle = (note.title ?? '').trim().toLowerCase()
    const backlinks: Array<{ id: string; title: string; excerpt: string }> = []
    for (const n of others) {
      const nLinks = Array.isArray(n.links) ? n.links : []
      const hit = nLinks.some(t => t === note.id || (ownTitle !== '' && t.trim().toLowerCase() === ownTitle))
      if (hit) backlinks.push({ id: n.id, title: n.title ?? '', excerpt: makeSnippet(n.contentMd ?? '', [ownTitle, note.id].filter(Boolean), 80) })
    }
    return { links, backlinks }
  }

  async create(input?: unknown) {
    const o = asObject(input)
    const { notes, folders } = await this.tables()
    const contentMd = typeof o.contentMd === 'string' ? o.contentMd : typeof o.content === 'string' ? o.content : ''
    const title = normalizeTitle(o.title) ?? firstHeading(contentMd) ?? '未命名笔记'
    const tags = normalizeTags(o.tags)
    const folderId = await this.folderFromInput(folders, o)
    const id = typeof o.id === 'string' && o.id.trim() !== '' ? o.id.trim() : `note-${randomUUID()}`
    if (notes.get(k(id)) !== undefined) throw new NotesError('notes/already-exists', `note ${id} already exists`)
    const ts = this.now()
    const note: NoteRecord = {
      id,
      title,
      contentMd,
      folderId,
      tags,
      pinned: o.pinned === true,
      favorite: o.favorite === true,
      links: extractLinks(contentMd),
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    }
    await notes.put(k(id), note)
    this.reindex(note)
    this.emit('note.saved', { noteId: id, title, folderId, reason: 'create' })
    return { note: this.view(note) }
  }

  /**
   * Append text to a note. `noteId` is an id first, then an exact / case-insensitive title; when nothing
   * matches a new note is created (options.create === false makes it strict). Returns `{note, created, appended}`.
   */
  async append(noteId?: unknown, text?: unknown, options?: unknown) {
    const opts = asObject(options)
    if (typeof text !== 'string' || text.trim() === '') throw invalid('text must be a non-empty string')
    const ref = requireString(noteId, 'noteId')
    const { notes, folders } = await this.tables()
    let note: NoteRecord | undefined = notes.get(k(ref)) as NoteRecord | undefined
    if (note !== undefined && typeof note.deletedAt === 'string' && note.deletedAt !== '') note = undefined
    if (note === undefined) {
      const lower = ref.trim().toLowerCase()
      for (const [, n] of notes.entries()) {
        if (typeof n.deletedAt === 'string' && n.deletedAt !== '') continue
        if ((n.title ?? '').trim().toLowerCase() === lower) {
          note = n
          break
        }
      }
    }
    const chunk = text.replace(/\r\n/g, '\n')
    if (note === undefined) {
      if (opts.create === false) throw new NotesError('notes/not-found', `note ${ref} not found`)
      const folderId = await this.folderFromInput(folders, opts)
      const title = normalizeTitle(opts.title) ?? normalizeTitle(ref) ?? '未命名笔记'
      const created = await this.create({ title, contentMd: chunk.endsWith('\n') ? chunk : chunk + '\n', folderId })
      return { note: created.note, created: true, appended: true }
    }
    const base = (note.contentMd ?? '').replace(/\s+$/, '')
    const nextContent = `${base === '' ? '' : base + '\n\n'}${chunk.trim()}\n`
    const updated = await this.update(note.id, { contentMd: nextContent, reason: typeof opts.reason === 'string' ? opts.reason : 'edit' })
    return { note: updated.note, created: false, appended: true, revisionId: updated.revisionId }
  }

  async update(id?: unknown, patch?: unknown) {
    const p = asObject(patch)
    const { notes } = await this.tables()
    const current = this.liveNote(notes, id)
    const next: NoteRecord = { ...current }
    if (p.title !== undefined) next.title = normalizeTitle(p.title) ?? '未命名笔记'
    let contentChanged = false
    if (p.contentMd !== undefined) {
      if (typeof p.contentMd !== 'string') throw invalid('contentMd must be a string')
      if (p.contentMd !== current.contentMd) {
        next.contentMd = p.contentMd
        contentChanged = true
      }
    }
    if (p.folderId !== undefined) next.folderId = await this.checkFolder((await this.tables()).folders, p.folderId)
    if (p.tags !== undefined) next.tags = normalizeTags(p.tags)
    if (p.pinned !== undefined) next.pinned = p.pinned === true
    if (p.favorite !== undefined) next.favorite = p.favorite === true
    next.links = extractLinks(next.contentMd ?? '')
    next.deletedAt = null
    next.updatedAt = this.now()
    const reason = typeof p.reason === 'string' && REVISION_REASONS.has(p.reason) ? (p.reason as NoteRevisionRecord['reason']) : 'edit'
    await notes.put(k(current.id), next)
    this.reindex(next)
    let revisionId: string | null = null
    if (contentChanged || next.title !== current.title) revisionId = await this.pushRevision(next, reason)
    this.emit('note.saved', { noteId: next.id, title: next.title, folderId: next.folderId ?? null, reason })
    return { note: this.view(next), revisionId }
  }

  async delete(id?: unknown, permanent?: unknown) {
    const { notes, revisions } = await this.tables()
    const note = this.requireNote(notes, id)
    if (permanent === true) {
      await notes.delete(k(note.id))
      for (const [key, rev] of [...revisions.entries()]) if (rev.noteId === note.id) await revisions.delete(key)
      this.index.remove(note.id)
      return { deleted: true, permanent: true }
    }
    if (typeof note.deletedAt === 'string' && note.deletedAt !== '') return { deleted: true, permanent: false, alreadyDeleted: true }
    const ts = this.now()
    const next: NoteRecord = { ...note, deletedAt: ts, updatedAt: ts }
    await notes.put(k(note.id), next)
    this.index.remove(note.id)
    return { deleted: true, permanent: false }
  }

  // ── revisions ───────────────────────────────────────────────────────────────────────────────

  private async pushRevision(note: NoteRecord, reason: NoteRevisionRecord['reason']): Promise<string> {
    const { revisions } = await this.tables()
    this.revSeq = (this.revSeq + 1) % 1296
    const stamp = Date.now().toString(36).padStart(9, '0')
    const seq = this.revSeq.toString(36).padStart(2, '0')
    const id = `rev-${stamp}-${seq}-${randomUUID().slice(0, 4)}`
    const rev: NoteRevisionRecord = { id, noteId: note.id, title: note.title ?? '', contentMd: note.contentMd ?? '', createdAt: this.now(), reason }
    await revisions.put(k(id), rev)
    // Keep the newest REVISION_LIMIT revisions per note (ids sort chronologically).
    const mine: Array<[string, NoteRevisionRecord]> = []
    for (const [key, value] of revisions.entries()) if (value?.noteId === note.id) mine.push([key, value])
    if (mine.length > REVISION_LIMIT) {
      mine.sort((a, b) => (a[1].id < b[1].id ? -1 : a[1].id > b[1].id ? 1 : 0))
      for (const [key] of mine.slice(0, mine.length - REVISION_LIMIT)) await revisions.delete(key)
    }
    return id
  }

  async revisions(noteId?: unknown, options?: unknown) {
    const opts = asObject(options)
    const { notes, revisions } = await this.tables()
    const note = this.requireNote(notes, noteId)
    const limit = clampInt(opts.limit, REVISION_LIMIT, 1, 100)
    const mine: NoteRevisionRecord[] = []
    for (const [, value] of revisions.entries()) if (value?.noteId === note.id) mine.push(value)
    mine.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    return {
      noteId: note.id,
      revisions: mine.slice(0, limit).map(r => ({ id: r.id, noteId: r.noteId, title: r.title ?? '', createdAt: r.createdAt, reason: r.reason, size: (r.contentMd ?? '').length })),
      total: mine.length,
    }
  }

  async restore(noteId?: unknown, revisionId?: unknown) {
    const { notes, revisions } = await this.tables()
    const note = this.liveNote(notes, noteId)
    const revId = requireString(revisionId, 'revisionId')
    const rev = revisions.get(k(revId)) as NoteRevisionRecord | undefined
    if (rev === undefined || rev.noteId !== note.id) throw new NotesError('notes/revision-not-found', `revision ${revId} not found for note ${note.id}`)
    const next: NoteRecord = {
      ...note,
      title: typeof rev.title === 'string' && rev.title !== '' ? rev.title : note.title,
      contentMd: rev.contentMd ?? '',
      links: extractLinks(rev.contentMd ?? ''),
      updatedAt: this.now(),
    }
    await notes.put(k(note.id), next)
    this.reindex(next)
    const newRevisionId = await this.pushRevision(next, 'restore')
    this.emit('note.saved', { noteId: next.id, title: next.title, folderId: next.folderId ?? null, reason: 'restore' })
    return { note: this.view(next), revisionId: newRevisionId, restoredFrom: rev.id }
  }

  // ── search / backlinks ──────────────────────────────────────────────────────────────────────

  async search(query?: unknown, options?: unknown) {
    const opts = asObject(options)
    const q = typeof query === 'string' ? query.trim() : ''
    if (q === '') return { query: '', results: [], total: 0, tookMs: 0 }
    const limit = clampInt(opts.limit, DEFAULT_SEARCH_LIMIT, 1, MAX_SEARCH_LIMIT)
    const t0 = performance.now()
    await this.ensureIndex()
    const { notes } = await this.tables()
    const tokens = tokenizeQuery(q)
    const tokenList = tokens.strong.length > 0 ? tokens.strong : tokens.weak
    const hits = this.index.search(q, { limit: Math.max(limit * 4, 100) })
    const filterFolder = opts.folderId !== undefined && opts.folderId !== null
    const folderId = typeof opts.folderId === 'string' ? opts.folderId : null
    const tag = typeof opts.tag === 'string' && opts.tag.trim() !== '' ? opts.tag.trim() : null
    const includeDeleted = opts.includeDeleted === true
    const results: Array<Record<string, unknown>> = []
    for (const hit of hits) {
      const note = notes.get(k(hit.id)) as NoteRecord | undefined
      if (note === undefined || note === null) continue
      const deleted = typeof note.deletedAt === 'string' && note.deletedAt !== ''
      if (deleted && !includeDeleted) continue
      if (filterFolder && (note.folderId ?? null) !== folderId) continue
      if (tag !== null && !(Array.isArray(note.tags) && note.tags.includes(tag))) continue
      results.push({
        id: note.id,
        title: note.title ?? '',
        folderId: note.folderId ?? null,
        tags: Array.isArray(note.tags) ? note.tags : [],
        pinned: note.pinned === true,
        updatedAt: note.updatedAt ?? '',
        score: round(hit.score, 4),
        snippet: makeSnippet(note.contentMd ?? '', tokenList),
        deleted: deleted || undefined,
      })
      if (results.length >= limit) break
    }
    return { query: q, results, total: results.length, tookMs: round(performance.now() - t0, 2) }
  }

  async backlinks(id?: unknown) {
    const { notes } = await this.tables()
    const note = this.requireNote(notes, id)
    const others = this.allNotes(notes).filter(n => n.id !== note.id && !(typeof n.deletedAt === 'string' && n.deletedAt !== ''))
    return { id: note.id, title: note.title ?? '', ...this.linkView(note, others) }
  }

  // ── markdown import / export ────────────────────────────────────────────────────────────────

  private folderPath(folders: NoteFolderRecord[], folderId: string | null | undefined): string {
    const byId = new Map(folders.map(f => [f.id, f]))
    const parts: string[] = []
    const seen = new Set<string>()
    let cur = folderId ?? null
    while (cur !== null && cur !== undefined && !seen.has(cur)) {
      seen.add(cur)
      const f = byId.get(cur)
      if (f === undefined) break
      parts.unshift(slugifyTitle(f.name))
      cur = f.parentId ?? null
    }
    return parts.join('/')
  }

  async exportMarkdown(options?: unknown) {
    const opts = asObject(options)
    const { notes, folders } = await this.tables()
    const ids = Array.isArray(opts.ids) ? new Set(opts.ids.filter((x: unknown): x is string => typeof x === 'string')) : null
    const filterFolder = typeof opts.folderId === 'string' ? opts.folderId : null
    const folderList = [...folders.entries()].map(([, f]) => f as NoteFolderRecord)
    const list = this.allNotes(notes)
      .filter(n => !(typeof n.deletedAt === 'string' && n.deletedAt !== ''))
      .filter(n => (ids === null || ids.has(n.id)) && (filterFolder === null || (n.folderId ?? null) === filterFolder))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const used = new Set<string>()
    const files: Array<{ path: string; content: string }> = []
    for (const note of list) {
      const prefix = this.folderPath(folderList, note.folderId)
      const base = slugifyTitle(note.title ?? '') || slugifyTitle(note.id)
      let name = `${base}.md`
      let candidate = prefix === '' ? name : `${prefix}/${name}`
      if (used.has(candidate.toLowerCase())) {
        name = `${base}-${note.id.slice(-8).replace(/[^a-zA-Z0-9_-]/g, '') || 'copy'}.md`
        candidate = prefix === '' ? name : `${prefix}/${name}`
      }
      used.add(candidate.toLowerCase())
      files.push({ path: candidate, content: serializeNoteFile(note) })
    }
    return { files, count: files.length }
  }

  async importMarkdown(input?: unknown) {
    const o = asObject(input)
    const files = Array.isArray(o.files) ? o.files : []
    if (files.length === 0) throw invalid('files must be a non-empty array of {path?, content}')
    const { notes, folders } = await this.tables()
    const baseFolderId = await this.checkFolder(folders, o.folderId)
    const folderIndex = new Map<string, NoteFolderRecord>()
    for (const [, f] of folders.entries()) folderIndex.set(`${f.parentId ?? ''}\u0000${f.name}`, f as NoteFolderRecord)
    const existingByKey = new Map<string, NoteRecord>()
    for (const n of this.allNotes(notes)) {
      if (typeof n.deletedAt === 'string' && n.deletedAt !== '') continue
      existingByKey.set(`${n.folderId ?? ''}\u0000${(n.title ?? '').trim().toLowerCase()}`, n)
    }
    let foldersCreated = 0
    const ensureFolder = async (name: string, parentId: string | null): Promise<string> => {
      const clean = name.trim().slice(0, 120) || 'folder'
      const key = `${parentId ?? ''}\u0000${clean}`
      const hit = folderIndex.get(key)
      if (hit !== undefined) return hit.id
      const ts = this.now()
      const siblings = [...folderIndex.values()].filter(f => (f.parentId ?? null) === parentId)
      const order = siblings.reduce((m, f) => Math.max(m, Number(f.order) || 0), 0) + 1
      const folder: NoteFolderRecord = { id: `folder-${randomUUID()}`, name: clean, parentId, order, createdAt: ts, updatedAt: ts }
      await folders.put(k(folder.id), folder)
      folderIndex.set(key, folder)
      foldersCreated += 1
      return folder.id
    }
    let imported = 0
    let updated = 0
    let skipped = 0
    const touched: Array<Record<string, unknown>> = []
    for (const raw of files) {
      const f = asObject(raw)
      const rel = String(f.path ?? f.name ?? 'note.md').replace(/\\/g, '/').split('/').filter(seg => seg !== '' && seg !== '.' && seg !== '..')
      if (rel.length === 0) {
        skipped += 1
        continue
      }
      const fileName = rel.pop()!
      let folderId: string | null = baseFolderId
      for (const seg of rel) folderId = await ensureFolder(seg, folderId)
      const content = typeof f.content === 'string' ? f.content : ''
      const { meta, body } = parseFrontMatter(content)
      const title = normalizeTitle(meta.title) ?? firstHeading(body) ?? normalizeTitle(fileName.replace(/\.md$/i, '')) ?? '未命名笔记'
      const ts = this.now()
      const key = `${folderId ?? ''}\u0000${title.toLowerCase()}`
      const existing = existingByKey.get(key)
      const bodyMd = body.replace(/^\r?\n/, '')
      if (existing !== undefined && o.mode !== 'duplicate') {
        const next: NoteRecord = {
          ...existing,
          title,
          contentMd: bodyMd,
          tags: meta.tags !== undefined ? normalizeTags(meta.tags) : existing.tags,
          pinned: typeof meta.pinned === 'boolean' ? meta.pinned : existing.pinned,
          favorite: typeof meta.favorite === 'boolean' ? meta.favorite : existing.favorite,
          links: extractLinks(bodyMd),
          updatedAt: ts,
        }
        await notes.put(k(existing.id), next)
        this.reindex(next)
        await this.pushRevision(next, 'import')
        updated += 1
        touched.push(this.summary(next))
        continue
      }
      const id = `note-${randomUUID()}`
      const note: NoteRecord = {
        id,
        title,
        contentMd: bodyMd,
        folderId,
        tags: meta.tags !== undefined ? normalizeTags(meta.tags) : [],
        pinned: meta.pinned === true,
        favorite: meta.favorite === true,
        links: extractLinks(bodyMd),
        createdAt: typeof meta.createdAt === 'string' && meta.createdAt !== '' ? meta.createdAt : ts,
        updatedAt: typeof meta.updatedAt === 'string' && meta.updatedAt !== '' ? meta.updatedAt : ts,
        deletedAt: null,
      }
      await notes.put(k(id), note)
      existingByKey.set(key, note)
      this.reindex(note)
      await this.pushRevision(note, 'import')
      imported += 1
      touched.push(this.summary(note))
    }
    for (const summary of touched) {
      this.emit('note.saved', { noteId: summary.id, title: summary.title, folderId: summary.folderId ?? null, reason: 'import' })
    }
    return { imported, updated, skipped, foldersCreated, notes: touched }
  }

  // ── folders ─────────────────────────────────────────────────────────────────────────────────

  async listFolders() {
    const { folders } = await this.tables()
    const list = [...folders.entries()].map(([, f]) => f as NoteFolderRecord)
    list.sort((a, b) => (Number(a.order) !== Number(b.order) ? Number(a.order) - Number(b.order) : a.name.localeCompare(b.name)))
    return { folders: list.map(f => ({ ...f, parentId: f.parentId ?? null })) }
  }

  async createFolder(input?: unknown) {
    const o = asObject(input)
    const name = typeof o.name === 'string' ? o.name.trim().slice(0, 120) : ''
    if (name === '') throw invalid('name must be a non-empty string')
    const { folders } = await this.tables()
    const parentId = await this.checkFolder(folders, o.parentId)
    const siblings = [...folders.entries()].map(([, f]) => f as NoteFolderRecord).filter(f => (f.parentId ?? null) === parentId)
    const order = Number.isFinite(Number(o.order)) && o.order !== undefined && o.order !== null ? Math.trunc(Number(o.order)) : siblings.reduce((m, f) => Math.max(m, Number(f.order) || 0), 0) + 1
    const ts = this.now()
    const folder: NoteFolderRecord = { id: typeof o.id === 'string' && o.id.trim() !== '' ? o.id.trim() : `folder-${randomUUID()}`, name, parentId, order, createdAt: ts, updatedAt: ts }
    if (folders.get(k(folder.id)) !== undefined) throw new NotesError('notes/already-exists', `folder ${folder.id} already exists`)
    await folders.put(k(folder.id), folder)
    return { folder }
  }

  async updateFolder(id?: unknown, patch?: unknown) {
    const p = asObject(patch)
    const { folders } = await this.tables()
    const folderId = requireString(id, 'id')
    const current = folders.get(k(folderId)) as NoteFolderRecord | undefined
    if (current === undefined) throw new NotesError('notes/folder-not-found', `folder ${folderId} not found`)
    const next: NoteFolderRecord = { ...current }
    if (p.name !== undefined) {
      const name = typeof p.name === 'string' ? p.name.trim().slice(0, 120) : ''
      if (name === '') throw invalid('name must be a non-empty string')
      next.name = name
    }
    if (p.parentId !== undefined) {
      const parentId = await this.checkFolder(folders, p.parentId)
      // Reject cycles: the new parent must not be this folder or one of its descendants.
      let cur: string | null = parentId
      const seen = new Set<string>()
      while (cur !== null && !seen.has(cur)) {
        if (cur === current.id) throw invalid('parentId would create a folder cycle')
        seen.add(cur)
        const f = folders.get(k(cur)) as NoteFolderRecord | undefined
        cur = f?.parentId ?? null
      }
      next.parentId = parentId
    }
    if (p.order !== undefined && Number.isFinite(Number(p.order))) next.order = Math.trunc(Number(p.order))
    next.updatedAt = this.now()
    await folders.put(k(folderId), next)
    return { folder: next }
  }

  async deleteFolder(id?: unknown, options?: unknown) {
    const opts = asObject(options)
    const { notes, folders } = await this.tables()
    const folderId = requireString(id, 'id')
    const target = folders.get(k(folderId)) as NoteFolderRecord | undefined
    if (target === undefined) throw new NotesError('notes/folder-not-found', `folder ${folderId} not found`)
    const strategy = opts.strategy === 'delete' ? 'delete' : 'move'
    const all = [...folders.entries()].map(([, f]) => f as NoteFolderRecord)
    // Collect the folder subtree.
    const subtree = new Set<string>([folderId])
    let grew = true
    while (grew) {
      grew = false
      for (const f of all) if ((f.parentId ?? null) !== null && subtree.has(f.parentId ?? '') && !subtree.has(f.id)) {
        subtree.add(f.id)
        grew = true
      }
    }
    let movedNotes = 0
    let deletedNotes = 0
    const ts = this.now()
    for (const [key, note] of [...notes.entries()]) {
      if (!subtree.has(note.folderId ?? '')) continue
      if (strategy === 'delete') {
        if (!(typeof note.deletedAt === 'string' && note.deletedAt !== '')) {
          await notes.put(key, { ...note, deletedAt: ts, updatedAt: ts })
          this.index.remove(note.id)
          deletedNotes += 1
        }
      } else {
        await notes.put(key, { ...note, folderId: null, updatedAt: ts })
        movedNotes += 1
      }
    }
    for (const fid of subtree) await folders.delete(k(fid))
    return { deleted: true, deletedFolders: subtree.size, movedNotes, deletedNotes }
  }

  // ── daily note / settings / stats ──────────────────────────────────────────────────────────

  async dailyNote(date?: unknown) {
    const { notes, folders } = await this.tables()
    let day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date.trim()) ? date.trim() : ''
    if (day === '') {
      const d = new Date()
      day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    }
    const id = `daily-${day}`
    const existing = notes.get(k(id)) as NoteRecord | undefined
    if (existing !== undefined && !(typeof existing.deletedAt === 'string' && existing.deletedAt !== '')) {
      return { note: this.view(existing), created: false }
    }
    let dailyFolder: NoteFolderRecord | undefined
    for (const [, f] of folders.entries()) if (f.name === 'daily' && (f.parentId ?? null) === null) dailyFolder = f as NoteFolderRecord
    if (dailyFolder === undefined) dailyFolder = (await this.createFolder({ name: 'daily' })).folder
    const g = (await this.tables()).global.get() ?? {}
    const template = typeof g.dailyTemplate === 'string' && g.dailyTemplate !== '' ? g.dailyTemplate : DEFAULT_DAILY_TEMPLATE
    const contentMd = template.split('{{date}}').join(day)
    const ts = this.now()
    const note: NoteRecord = {
      id,
      title: day,
      contentMd,
      folderId: dailyFolder.id,
      tags: ['daily'],
      pinned: false,
      favorite: false,
      links: extractLinks(contentMd),
      createdAt: existing?.createdAt ?? ts,
      updatedAt: ts,
      deletedAt: null,
    }
    await notes.put(k(id), note)
    this.reindex(note)
    this.emit('note.saved', { noteId: id, title: day, folderId: dailyFolder.id, reason: 'create' })
    return { note: this.view(note), created: true }
  }

  async getSettings() {
    const g = (await this.tables()).global.get() ?? {}
    return {
      dailyTemplate: typeof g.dailyTemplate === 'string' && g.dailyTemplate !== '' ? g.dailyTemplate : DEFAULT_DAILY_TEMPLATE,
      autoSaveMs: Number.isFinite(Number(g.autoSaveMs)) ? Number(g.autoSaveMs) : 800,
      welcomeSeeded: g.welcomeSeeded === true,
    }
  }

  async setGlobal(patch?: unknown) {
    const p = asObject(patch)
    const { global } = await this.tables()
    const g = global.get() ?? {}
    const next: Record<string, any> = { ...g, schemaVersion: 1 }
    if (p.dailyTemplate !== undefined) {
      if (typeof p.dailyTemplate !== 'string') throw invalid('dailyTemplate must be a string')
      next.dailyTemplate = p.dailyTemplate
    }
    if (p.autoSaveMs !== undefined) {
      const n = Number(p.autoSaveMs)
      if (!Number.isFinite(n) || n < 100 || n > 60000) throw invalid('autoSaveMs must be between 100 and 60000')
      next.autoSaveMs = Math.trunc(n)
    }
    await global.set(next)
    return this.getSettings()
  }

  async stats() {
    const { notes, folders, revisions } = await this.tables()
    const all = this.allNotes(notes)
    let deleted = 0
    let bytes = 0
    const tagCounts = new Map<string, number>()
    for (const n of all) {
      if (typeof n.deletedAt === 'string' && n.deletedAt !== '') deleted += 1
      bytes += (n.contentMd ?? '').length
      for (const tag of Array.isArray(n.tags) ? n.tags : []) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1)
    }
    const tags = [...tagCounts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => (b.count !== a.count ? b.count - a.count : a.tag.localeCompare(b.tag)))
    return { notes: all.length - deleted, deleted, folders: folders.size, revisions: revisions.size, bytes, tags, indexed: this.indexReady, indexSize: this.index.size }
  }

  // ── AI actions ─────────────────────────────────────────────────────────────────────────────

  private buildPrompts(action: string, req: Record<string, any>, base: string): { system: string; user: string } {
    const instruction = typeof req.instruction === 'string' ? req.instruction.trim() : ''
    const targetLang = typeof req.targetLang === 'string' && req.targetLang.trim() !== '' ? req.targetLang.trim() : 'zh-CN'
    switch (action) {
      case 'continue':
        return {
          system: '你是笔记写作助手。请紧接用户给出的 Markdown 笔记继续写下去，保持原有语言、语气与 Markdown 结构；只输出续写的正文，不要重复原文，不要解释。',
          user: `${instruction !== '' ? instruction + '\n\n' : ''}${base}`,
        }
      case 'rewrite':
        return {
          system: '你是笔记编辑助手。请在不改变原意的前提下改写 / 润色用户给出的 Markdown 笔记，使其更清晰流畅；只输出改写后的 Markdown 正文。',
          user: `${instruction !== '' ? instruction + '\n\n' : ''}${base}`,
        }
      case 'summarize':
        return {
          system: '你是笔记摘要助手。请用简洁的 Markdown 摘要概括用户给出的笔记（要点列表 + 一句话结论）；只输出摘要。',
          user: `${instruction !== '' ? instruction + '\n\n' : ''}${base}`,
        }
      case 'translate':
        return {
          system: `你是翻译助手。请把用户给出的 Markdown 笔记翻译为 ${targetLang}，保留 Markdown 格式、代码块与链接；只输出译文。`,
          user: base,
        }
      case 'extractTodos':
        return {
          system: '你是待办提取助手。请从用户给出的笔记中提取可执行的待办事项，只输出一个 JSON 数组，不要输出其它文字。数组元素形如 {"title":"事项","dueAt":"可选的 ISO 时间或 null"}。没有可提取事项时输出 []。',
          user: base,
        }
      case 'qa':
        return {
          system: '你是笔记问答助手。仅依据下面的笔记内容回答用户的问题；笔记中没有的信息请明确说明。',
          user: `笔记：\n${base.slice(0, 12000)}\n\n问题：${typeof req.question === 'string' && req.question.trim() !== '' ? req.question.trim() : instruction || '请总结这篇笔记'}`,
        }
      default:
        throw invalid(`unknown AI action: ${action}`)
    }
  }

  private static parseTodos(text: string): Array<{ title: string; dueAt: string | null }> {
    const trimmed = text.trim()
    const candidates: string[] = [trimmed]
    const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
    if (fence !== null) candidates.unshift(fence[1]!.trim())
    const bracket = trimmed.indexOf('[')
    const lastBracket = trimmed.lastIndexOf(']')
    if (bracket >= 0 && lastBracket > bracket) candidates.unshift(trimmed.slice(bracket, lastBracket + 1))
    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(candidate)
        if (Array.isArray(parsed)) {
          const out: Array<{ title: string; dueAt: string | null }> = []
          for (const item of parsed) {
            if (typeof item === 'string' && item.trim() !== '') out.push({ title: item.trim(), dueAt: null })
            else if (item !== null && typeof item === 'object' && typeof (item as any).title === 'string' && (item as any).title.trim() !== '') {
              out.push({ title: String((item as any).title).trim(), dueAt: typeof (item as any).dueAt === 'string' && (item as any).dueAt !== '' ? (item as any).dueAt : null })
            }
          }
          return out
        }
      } catch {
        /* try next candidate */
      }
    }
    const lines = trimmed.split(/\r?\n/).map(l => l.replace(/^\s*(?:[-*+]|\d+[.)])\s*(?:\[[ xX]\]\s*)?/, '').trim()).filter(l => l !== '')
    return lines.map(title => ({ title, dueAt: null }))
  }

  async aiAction(request?: unknown) {
    const req = asObject(request)
    const action = typeof req.action === 'string' ? req.action.trim() : ''
    if (!AI_ACTIONS.has(action)) throw invalid(`action must be one of ${[...AI_ACTIONS].join(' | ')}`)
    const { notes } = await this.tables()
    let note: NoteRecord | null = null
    if (req.noteId !== undefined && req.noteId !== null && req.noteId !== '') note = this.liveNote(notes, req.noteId)
    let base = note?.contentMd ?? ''
    if (typeof req.contentMd === 'string') base = req.contentMd
    if ((action === 'qa' || action === 'extractTodos' || action === 'summarize' || action === 'rewrite' || action === 'continue') && base.trim() === '' && action !== 'qa') {
      throw invalid('note content is empty')
    }
    const { system, user } = this.buildPrompts(action, req, base)
    const target = resolveTargetFor(this.ctx, this.config, ['notes', 'auto-review', 'translation'])
    if (target === null) throw new AIUnavailableError('llm-unavailable', '未配置可用的辅助模型（mychat_models 中无 routes / defaults / auxiliary）')
    const text = await runAuxiliary(this.ctx, target, system, user, { maxTokens: 2048 })
    const result: Record<string, any> = { action, text, applied: false, route: target }
    if (action === 'extractTodos') {
      result.todos = NotesCore.parseTodos(text)
      return result
    }
    const defaultApply = note !== null && ['continue', 'rewrite', 'summarize', 'translate'].includes(action)
    const apply = req.apply === undefined ? defaultApply : req.apply === true
    if (apply && note !== null) {
      let nextContent: string
      if (action === 'continue') nextContent = `${base.replace(/\s+$/, '')}\n\n${text.trim()}\n`
      else nextContent = text.trim() + '\n'
      const updated = await this.update(note.id, { contentMd: nextContent, reason: 'ai' })
      result.applied = true
      result.note = updated.note
      result.revisionId = updated.revisionId
    }
    return result
  }
}

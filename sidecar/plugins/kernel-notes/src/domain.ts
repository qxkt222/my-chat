/**
 * `mychat_notes` storage-domain spec (00-FREEZE §5.1 #18) — per-record layout, tables
 * `notes` / `folders` / `revisions` + global `{schemaVersion:1, welcomeSeeded?, dailyTemplate?, autoSaveMs?}`.
 * `.passthrough()` everywhere so future fields round-trip; per-record keys go through `k()` (SAFE_KEY_RE).
 */
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

export const noteSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    contentMd: z.string(),
    folderId: z.string().nullable().optional(),
    tags: z.array(z.string()),
    pinned: z.boolean(),
    favorite: z.boolean(),
    links: z.array(z.string()),
    createdAt: z.string(),
    updatedAt: z.string(),
    deletedAt: z.string().nullable().optional(),
  })
  .passthrough()

export const folderSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    parentId: z.string().nullable(),
    order: z.number(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .passthrough()

export const revisionSchema = z
  .object({
    id: z.string(),
    noteId: z.string(),
    title: z.string().optional(),
    contentMd: z.string(),
    createdAt: z.string(),
    reason: z.enum(['edit', 'ai', 'import', 'restore']),
  })
  .passthrough()

const globalV1 = z.object({ schemaVersion: z.literal(1) }).passthrough()
const initialV1 = { schemaVersion: 1 as const }

export const notesSpec = defineDomain({
  name: 'mychat_notes',
  version: 1,
  layout: 'per-record',
  tables: {
    notes: domainTable(noteSchema),
    folders: domainTable(folderSchema),
    revisions: domainTable(revisionSchema),
  },
  global: { schema: globalV1, initial: initialV1 },
})

export interface NoteRecord {
  id: string
  title: string
  contentMd: string
  folderId?: string | null
  tags: string[]
  pinned: boolean
  favorite: boolean
  links: string[]
  createdAt: string
  updatedAt: string
  deletedAt?: string | null
  [k: string]: unknown
}

export interface NoteFolderRecord {
  id: string
  name: string
  parentId: string | null
  order: number
  createdAt: string
  updatedAt: string
  [k: string]: unknown
}

export interface NoteRevisionRecord {
  id: string
  noteId: string
  title?: string
  contentMd: string
  createdAt: string
  reason: 'edit' | 'ai' | 'import' | 'restore'
  [k: string]: unknown
}

/** Minimal table handle surface used from dsh-storage-domain (KvTableImpl). */
export interface DomainTable<T> {
  get(key: string): T | undefined
  put(key: string, value: T): Promise<void>
  delete(key: string): Promise<boolean>
  deleteMany(keys: string[]): Promise<number>
  keys(): IterableIterator<string>
  entries(): IterableIterator<[string, T]>
  readonly size: number
}

export interface NotesDomain {
  table(name: 'notes'): DomainTable<NoteRecord>
  table(name: 'folders'): DomainTable<NoteFolderRecord>
  table(name: 'revisions'): DomainTable<NoteRevisionRecord>
  readonly global: { get(): Record<string, any>; set(value: Record<string, any>): Promise<void> }
  close(): Promise<void>
}

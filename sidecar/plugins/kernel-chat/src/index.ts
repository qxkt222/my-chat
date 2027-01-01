/**
 * @mychat/kernel-chat — `chat` Remote namespace (W5-D): my-chat conversation metadata + tavern/sim domains.
 *
 * 00-FREEZE §5.1 / §5.2 / 02 §4.4, §4.11, §4.12:
 *   - `mychat_chat` (per-record): conversations, projects, bookmarks, conv_kb, quick_replies, prompt_chains
 *     + global {active, pinnedOrder, archivedOrder, updatedAt}. Holds the my-chat side metadata of both
 *     migrated (`mc-work-*`, `legacyId`/`legacy` present) and new 0.6.0 work sessions (`agentPreset:
 *     'mychat-work'`; DSH session logs are the single source of message bodies, 02 C2/R26).
 *   - `mychat_tavern` / `mychat_sim` (per-record) are opened and written ONLY here; extension methods
 *     `chat.tavern.*` / `chat.sim.*` (04-waves W8 note; W8-B/C call `kernel.rpc('chat', 'tavern.*')`).
 *     In-process, `ctx.get('chat')['tavern.getConversation'](sessionId)` is the same surface that
 *     kernel-rp / kernel-sim use from `agent/pre-step`.
 *   - `mychat_characters` is NOT here (kernel-characters).
 *
 * Keys are `k(sessionId)` / `k(id)` (same escape as kernel-migrate `util.ts`), so migrated rows written by
 * the W4 migrate CLI are read and extended in place.
 */
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { markRemoteMethods } from './remote-marker'
import {
  bookmarkKey,
  conversationKey,
  isPlainObject,
  nextProjectOrder,
  normalizeChatRecord,
  normalizeDomainConversation,
  normalizeKbIds,
  projectKey,
  recordKey,
  requirePatch,
  sortProjects,
  unk,
  updateOrder,
} from './pure'

export * from './pure'

const PACKAGE = '@mychat/kernel-chat'
const SERVICE = 'chat'

// ── domain specs (frozen §5.1 / 02 §4.4, §4.11, §4.12; all passthrough so unknown fields survive) ──

const chatSpec = defineDomain({
  name: 'mychat_chat',
  version: 1,
  layout: 'per-record',
  tables: {
    conversations: domainTable(
      z
        .object({
          id: z.string(),
          kind: z.literal('work').default('work'),
          title: z.string().default(''),
          workMode: z.string().default('work'),
          modelName: z.string().default(''),
          characterId: z.string().default(''),
          personaId: z.string().default(''),
          summary: z.string().default(''),
          summaryMsgCount: z.number().default(0),
          createdAt: z.string().default(''),
          updatedAt: z.string().default(''),
          pinned: z.boolean().default(false),
          archived: z.boolean().default(false),
          project: z.string().nullable().default(null),
          messageCount: z.number().default(0),
          agentPreset: z.string().default('mychat-work'),
        })
        .passthrough(),
    ),
    projects: domainTable(z.object({ name: z.string(), order: z.number().default(0) }).passthrough()),
    bookmarks: domainTable(z.object({ sessionId: z.string(), bookmarked: z.literal(true) }).passthrough()),
    conv_kb: domainTable(z.object({ kbIds: z.array(z.string()) }).passthrough()),
    quick_replies: domainTable(z.object({ id: z.string() }).passthrough()),
    prompt_chains: domainTable(z.object({ id: z.string() }).passthrough()),
  },
  global: {
    schema: z
      .object({
        schemaVersion: z.literal(1),
        active: z.object({ work: z.string().nullable(), chat: z.string().nullable() }).passthrough(),
        pinnedOrder: z.array(z.string()),
        archivedOrder: z.array(z.string()),
        updatedAt: z.string().nullable(),
      })
      .passthrough(),
    initial: { schemaVersion: 1 as const, active: { work: null, chat: null }, pinnedOrder: [], archivedOrder: [], updatedAt: null },
  },
})

const tavernSpec = defineDomain({
  name: 'mychat_tavern',
  version: 1,
  layout: 'per-record',
  tables: {
    conversations: domainTable(z.object({ id: z.string() }).passthrough()),
    lorebooks: domainTable(z.object({ id: z.string() }).passthrough()),
    personas: domainTable(z.object({ id: z.string() }).passthrough()),
  },
  global: {
    schema: z
      .object({
        schemaVersion: z.literal(1),
        activePersonaId: z.string().nullable(),
        enabledLorebookIds: z.array(z.string()),
        globalLorebook: z.record(z.string(), z.any()).nullable(),
      })
      .passthrough(),
    initial: { schemaVersion: 1 as const, activePersonaId: null, enabledLorebookIds: [], globalLorebook: null },
  },
})

const simSpec = defineDomain({
  name: 'mychat_sim',
  version: 1,
  layout: 'per-record',
  tables: {
    conversations: domainTable(z.object({ id: z.string() }).passthrough()),
  },
  global: {
    schema: z.object({ schemaVersion: z.literal(1), defaults: z.record(z.string(), z.any()).nullable() }).passthrough(),
    initial: { schemaVersion: 1 as const, defaults: null },
  },
})

function fail(code: string, message: string): never {
  throw new RemoteError(code, message, {})
}

function nowIso(): string {
  return new Date().toISOString()
}

function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T)
}

export class ChatKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']

  private readonly domains = new Map<string, Promise<any>>()

  constructor(ctx: any) {
    super(ctx, SERVICE)
    const own: any = (this as any).ctx
    own.effect(() => () => {
      const pending = [...this.domains.values()]
      this.domains.clear()
      for (const p of pending) {
        p.then((domain: any) => domain?.close?.()).catch(() => {})
      }
    })
  }

  // ── infrastructure ──────────────────────────────────────────────────────────────────────────

  private get c(): any {
    return (this as any).ctx
  }

  private getService(name: string): any {
    try {
      const ctx = this.c
      if (ctx && typeof ctx.get === 'function') return ctx.get(name)
    } catch {
      /* absent */
    }
    return undefined
  }

  private domain(name: 'chat' | 'tavern' | 'sim'): Promise<any> {
    let pending = this.domains.get(name)
    if (pending === undefined) {
      const storage = this.getService('storageDomain')
      if (storage === undefined || typeof storage.open !== 'function') {
        return Promise.reject(new RemoteError('chat/storage-unavailable', 'storage-domain service is not available', {}))
      }
      const spec = name === 'chat' ? chatSpec : name === 'tavern' ? tavernSpec : simSpec
      pending = Promise.resolve()
        .then(() => storage.open(spec))
        .catch((error: any) => {
          this.domains.delete(name)
          throw new RemoteError('chat/storage-unavailable', `domain could not be opened (${name}): ${String(error?.message ?? error)}`, {})
        })
      this.domains.set(name, pending)
      pending.catch(() => {})
    }
    return pending
  }

  private chat(): Promise<any> {
    return this.domain('chat')
  }

  private async setGlobal(domain: any, next: Record<string, any>, touch = true): Promise<any> {
    const value = { ...next, ...(touch ? { updatedAt: nowIso() } : {}) }
    await domain.global.set(value)
    return clone(value)
  }

  private chatGlobal(domain: any): Record<string, any> {
    const g = domain.global.get()
    return {
      schemaVersion: 1,
      active: { work: g?.active?.work ?? null, chat: g?.active?.chat ?? null },
      pinnedOrder: Array.isArray(g?.pinnedOrder) ? [...g.pinnedOrder] : [],
      archivedOrder: Array.isArray(g?.archivedOrder) ? [...g.archivedOrder] : [],
      updatedAt: g?.updatedAt ?? null,
      ...(isPlainObject(g) ? Object.fromEntries(Object.entries(g).filter(([key]) => !['schemaVersion', 'active', 'pinnedOrder', 'archivedOrder', 'updatedAt'].includes(key))) : {}),
    }
  }

  private records(domain: any, table: string): any[] {
    const out: any[] = []
    for (const [, record] of domain.table(table).entries()) out.push(record)
    return out
  }

  /** Liveness probe (kept from the W3-A stub; the wire contract tests `ping` on every namespace). */
  ping() {
    return { pong: true, namespace: SERVICE, package: PACKAGE, stub: false }
  }

  // ── mychat_chat · conversations ─────────────────────────────────────────────────────────────

  async listConversations(): Promise<any[]> {
    const domain = await this.chat()
    return this.records(domain, 'conversations').map(clone)
  }

  async getConversation(sessionId: string): Promise<any | null> {
    if (typeof sessionId !== 'string' || sessionId === '') return null
    const domain = await this.chat()
    const record = domain.table('conversations').get(conversationKey(sessionId))
    return record === undefined ? null : clone(record)
  }

  /** Upsert one conversation metadata record. `record.id` (the DSH sessionId) is required. */
  async putConversation(record: any): Promise<any> {
    if (!isPlainObject(record)) fail('chat/invalid-argument', 'putConversation: record 必须是对象')
    if (typeof record.id !== 'string' || record.id === '') fail('chat/invalid-argument', 'putConversation: record.id（sessionId）必填')
    const domain = await this.chat()
    const table = domain.table('conversations')
    const key = conversationKey(record.id)
    const existing = table.get(key)
    const merged = normalizeChatRecord(record, existing, nowIso())
    await table.put(key, merged)
    await this.syncOrders(domain, merged)
    return clone(merged)
  }

  /** Shallow-merge `patch` into an existing conversation record (missing → `chat/not-found`). */
  async patchConversation(sessionId: string, patch: any): Promise<any> {
    if (typeof sessionId !== 'string' || sessionId === '') fail('chat/invalid-argument', 'patchConversation: sessionId 必填')
    let body: Record<string, any>
    try {
      body = requirePatch(patch)
    } catch (error) {
      fail('chat/invalid-argument', String((error as Error)?.message ?? error))
    }
    if (body.id !== undefined && body.id !== sessionId) fail('chat/invalid-argument', 'patchConversation: 不能修改 id')
    const domain = await this.chat()
    const table = domain.table('conversations')
    const key = conversationKey(sessionId)
    const existing = table.get(key)
    if (existing === undefined) fail('chat/not-found', `会话元数据不存在：${sessionId}`)
    const nextInput = { ...body, id: sessionId }
    if (typeof nextInput.updatedAt !== 'string' || nextInput.updatedAt === '') delete nextInput.updatedAt
    const merged = normalizeChatRecord(nextInput, existing, nowIso())
    await table.put(key, merged)
    await this.syncOrders(domain, merged)
    return clone(merged)
  }

  /** Delete conversation metadata plus its bookmarks, conv_kb row, order entries and project membership. */
  async deleteConversation(sessionId: string): Promise<{ deleted: boolean }> {
    if (typeof sessionId !== 'string' || sessionId === '') fail('chat/invalid-argument', 'deleteConversation: sessionId 必填')
    const domain = await this.chat()
    const deleted = await domain.table('conversations').delete(conversationKey(sessionId))
    if (!deleted) return { deleted: false }
    await domain.table('conv_kb').delete(conversationKey(sessionId))
    const bookmarkKeys = [...domain.table('bookmarks').keys()].filter(key => domain.table('bookmarks').get(key)?.sessionId === sessionId)
    if (bookmarkKeys.length > 0) await domain.table('bookmarks').deleteMany(bookmarkKeys)
    for (const project of this.records(domain, 'projects')) {
      if (!Array.isArray(project.members)) continue
      if (project.members.includes(sessionId)) {
        await domain.table('projects').put(projectKey(project.name), { ...project, members: project.members.filter((m: string) => m !== sessionId) })
      }
    }
    const g = this.chatGlobal(domain)
    const pinnedOrder = g.pinnedOrder.filter((id: string) => id !== sessionId)
    const archivedOrder = g.archivedOrder.filter((id: string) => id !== sessionId)
    if (pinnedOrder.length !== g.pinnedOrder.length || archivedOrder.length !== g.archivedOrder.length) {
      await this.setGlobal(domain, { ...g, pinnedOrder, archivedOrder })
    }
    return { deleted: true }
  }

  private async syncOrders(domain: any, record: Record<string, any>): Promise<void> {
    const g = this.chatGlobal(domain)
    let pinnedOrder = g.pinnedOrder
    let archivedOrder = g.archivedOrder
    if (record.pinned === true) pinnedOrder = updateOrder(pinnedOrder, record.id, true)
    else if (pinnedOrder.includes(record.id)) pinnedOrder = updateOrder(pinnedOrder, record.id, false)
    if (record.archived === true) archivedOrder = updateOrder(archivedOrder, record.id, true)
    else if (archivedOrder.includes(record.id)) archivedOrder = updateOrder(archivedOrder, record.id, false)
    if (pinnedOrder !== g.pinnedOrder || archivedOrder !== g.archivedOrder) {
      await this.setGlobal(domain, { ...g, pinnedOrder, archivedOrder })
    }
  }

  async pinConversation(sessionId: string, pinned: boolean): Promise<any> {
    return this.patchConversation(sessionId, { pinned: pinned === true })
  }

  async archiveConversation(sessionId: string, archived: boolean): Promise<any> {
    return this.patchConversation(sessionId, { archived: archived === true })
  }

  /** Assign (or clear with null/'') the project of one conversation; a new project name is created on demand. */
  async setConversationProject(sessionId: string, project: string | null): Promise<any> {
    if (typeof sessionId !== 'string' || sessionId === '') fail('chat/invalid-argument', 'setConversationProject: sessionId 必填')
    if (project !== null && typeof project !== 'string') fail('chat/invalid-argument', 'setConversationProject: project 只能是字符串或 null')
    const target = typeof project === 'string' && project.trim() !== '' ? project : null
    const domain = await this.chat()
    const convTable = domain.table('conversations')
    const existing = convTable.get(conversationKey(sessionId))
    if (existing === undefined) fail('chat/not-found', `会话元数据不存在：${sessionId}`)
    const prev = typeof existing.project === 'string' && existing.project !== '' ? existing.project : null
    if (prev !== null && prev !== target) {
      const oldProject = domain.table('projects').get(projectKey(prev))
      if (oldProject !== undefined && Array.isArray(oldProject.members) && oldProject.members.includes(sessionId)) {
        await domain.table('projects').put(projectKey(prev), { ...oldProject, members: oldProject.members.filter((m: string) => m !== sessionId) })
      }
    }
    if (target !== null) {
      const projectRecord = domain.table('projects').get(projectKey(target))
      if (projectRecord === undefined) {
        await domain.table('projects').put(projectKey(target), { name: target, order: nextProjectOrder(this.records(domain, 'projects')), members: [sessionId] })
      } else {
        const members: string[] = Array.isArray(projectRecord.members) ? projectRecord.members : []
        if (!members.includes(sessionId)) await domain.table('projects').put(projectKey(target), { ...projectRecord, members: [...members, sessionId] })
      }
    }
    const merged = normalizeChatRecord({ project: target }, existing, nowIso())
    await convTable.put(conversationKey(sessionId), merged)
    return clone(merged)
  }

  // ── mychat_chat · global ────────────────────────────────────────────────────────────────────

  async getGlobal(): Promise<any> {
    const domain = await this.chat()
    return this.chatGlobal(domain)
  }

  /** Set the active work/chat conversation pointer (`mode` = 'work' | 'chat'; `sessionId` = string | null). */
  async setActiveConversation(mode: string, sessionId: string | null): Promise<any> {
    if (mode !== 'work' && mode !== 'chat') fail('chat/invalid-argument', `mode 只能是 work 或 chat（收到 ${String(mode)}）`)
    if (sessionId !== null && typeof sessionId !== 'string') fail('chat/invalid-argument', 'sessionId 只能是字符串或 null')
    const domain = await this.chat()
    const g = this.chatGlobal(domain)
    const next = { ...g, active: { ...g.active, [mode]: sessionId === '' ? null : sessionId } }
    return this.setGlobal(domain, next)
  }

  // ── mychat_chat · projects ──────────────────────────────────────────────────────────────────

  async listProjects(): Promise<any[]> {
    const domain = await this.chat()
    return sortProjects(this.records(domain, 'projects')).map(clone)
  }

  /** Upsert a project `{name, order?, members?}`; a missing order appends at the end. */
  async putProject(project: any): Promise<any> {
    if (!isPlainObject(project)) fail('chat/invalid-argument', 'putProject: project 必须是对象')
    if (typeof project.name !== 'string' || project.name.trim() === '') fail('chat/invalid-argument', 'putProject: name 必填')
    const domain = await this.chat()
    const table = domain.table('projects')
    const key = projectKey(project.name)
    const existing = table.get(key)
    const all = this.records(domain, 'projects')
    const derivedMembers = this.records(domain, 'conversations').filter(c => c.project === project.name).map(c => c.id)
    const order = typeof project.order === 'number' && Number.isFinite(project.order) ? project.order : existing?.order ?? nextProjectOrder(all, project.name)
    const members = Array.isArray(project.members) ? project.members.filter((m: unknown) => typeof m === 'string') : (existing?.members ?? derivedMembers)
    const record = { ...(existing ?? {}), ...project, name: project.name, order, members }
    await table.put(key, record)
    return clone(record)
  }

  /** Delete a project; conversations assigned to it become unassigned. */
  async deleteProject(name: string): Promise<{ deleted: boolean }> {
    if (typeof name !== 'string' || name === '') fail('chat/invalid-argument', 'deleteProject: name 必填')
    const domain = await this.chat()
    const deleted = await domain.table('projects').delete(projectKey(name))
    if (!deleted) return { deleted: false }
    for (const conv of this.records(domain, 'conversations')) {
      if (conv.project === name) {
        await domain.table('conversations').put(conversationKey(conv.id), normalizeChatRecord({ project: null }, conv, nowIso()))
      }
    }
    return { deleted: true }
  }

  async renameProject(oldName: string, newName: string): Promise<any> {
    if (typeof oldName !== 'string' || oldName === '') fail('chat/invalid-argument', 'renameProject: oldName 必填')
    if (typeof newName !== 'string' || newName.trim() === '') fail('chat/invalid-argument', 'renameProject: newName 必填')
    const domain = await this.chat()
    const table = domain.table('projects')
    const existing = table.get(projectKey(oldName))
    if (existing === undefined) fail('chat/not-found', `项目不存在：${oldName}`)
    if (newName === oldName) return clone(existing)
    if (table.get(projectKey(newName)) !== undefined) fail('chat/conflict', `项目已存在：${newName}`)
    const members = Array.isArray(existing.members) ? existing.members : this.records(domain, 'conversations').filter(c => c.project === oldName).map(c => c.id)
    const renamed = { ...existing, name: newName, members }
    await table.put(projectKey(newName), renamed)
    await table.delete(projectKey(oldName))
    for (const conv of this.records(domain, 'conversations')) {
      if (conv.project === oldName) {
        await domain.table('conversations').put(conversationKey(conv.id), normalizeChatRecord({ project: newName }, conv, nowIso()))
      }
    }
    return clone(renamed)
  }

  /** Reorder projects according to the given name list; unlisted projects keep their relative order after it. */
  async reorderProjects(names: string[]): Promise<any[]> {
    if (!Array.isArray(names) || names.some(n => typeof n !== 'string')) fail('chat/invalid-argument', 'reorderProjects: names 必须是字符串数组')
    const domain = await this.chat()
    const table = domain.table('projects')
    const all = sortProjects(this.records(domain, 'projects'))
    const known = new Set(all.map(p => p.name))
    const ordered = [...new Set(names)].filter(n => known.has(n))
    const rest = all.map(p => p.name).filter(n => !ordered.includes(n))
    const finalOrder = [...ordered, ...rest]
    for (let i = 0; i < finalOrder.length; i += 1) {
      const name = finalOrder[i]!
      const record = table.get(projectKey(name))
      if (record !== undefined && record.order !== i) await table.put(projectKey(name), { ...record, order: i })
    }
    return (await this.listProjects()) as any[]
  }

  // ── mychat_chat · bookmarks (key = k(messageId)) ───────────────────────────────────────────

  async listBookmarks(): Promise<any[]> {
    const domain = await this.chat()
    return [...domain.table('bookmarks').entries()].map(([key, record]) => ({ messageId: unk(key), ...clone(record) }))
  }

  async listBookmarksBySession(sessionId: string): Promise<string[]> {
    const domain = await this.chat()
    return [...domain.table('bookmarks').entries()].filter(([, record]) => record.sessionId === sessionId).map(([key]) => unk(key))
  }

  async setBookmark(messageId: string, sessionId: string, bookmarked: boolean): Promise<{ bookmarked: boolean }> {
    if (typeof messageId !== 'string' || messageId === '') fail('chat/invalid-argument', 'setBookmark: messageId 必填')
    const domain = await this.chat()
    const key = bookmarkKey(messageId)
    if (bookmarked === true) {
      if (typeof sessionId !== 'string' || sessionId === '') fail('chat/invalid-argument', 'setBookmark: sessionId 必填')
      await domain.table('bookmarks').put(key, { sessionId, bookmarked: true })
      return { bookmarked: true }
    }
    await domain.table('bookmarks').delete(key)
    return { bookmarked: false }
  }

  // ── mychat_chat · conv_kb ──────────────────────────────────────────────────────────────────

  async getConversationKb(sessionId: string): Promise<{ sessionId: string; kbIds: string[] }> {
    if (typeof sessionId !== 'string' || sessionId === '') fail('chat/invalid-argument', 'getConversationKb: sessionId 必填')
    const domain = await this.chat()
    const record = domain.table('conv_kb').get(conversationKey(sessionId))
    return { sessionId, kbIds: Array.isArray(record?.kbIds) ? [...record.kbIds] : [] }
  }

  async setConversationKb(sessionId: string, kbIds: string[]): Promise<{ sessionId: string; kbIds: string[] }> {
    if (typeof sessionId !== 'string' || sessionId === '') fail('chat/invalid-argument', 'setConversationKb: sessionId 必填')
    let normalized: string[]
    try {
      normalized = normalizeKbIds(kbIds)
    } catch (error) {
      fail('chat/invalid-argument', String((error as Error)?.message ?? error))
    }
    const domain = await this.chat()
    await domain.table('conv_kb').put(conversationKey(sessionId), { kbIds: normalized })
    return { sessionId, kbIds: normalized }
  }

  // ── mychat_chat · quick_replies / prompt_chains (generic id-keyed records) ────────────────

  async listQuickReplies(): Promise<any[]> {
    const domain = await this.chat()
    return this.records(domain, 'quick_replies').map(clone)
  }

  async putQuickReply(reply: any): Promise<any> {
    return this.putIdRecord('quick_replies', reply, 'putQuickReply')
  }

  async deleteQuickReply(id: string): Promise<{ deleted: boolean }> {
    return this.deleteIdRecord('quick_replies', id, 'deleteQuickReply')
  }

  async listPromptChains(): Promise<any[]> {
    const domain = await this.chat()
    return this.records(domain, 'prompt_chains').map(clone)
  }

  async putPromptChain(chain: any): Promise<any> {
    return this.putIdRecord('prompt_chains', chain, 'putPromptChain')
  }

  async deletePromptChain(id: string): Promise<{ deleted: boolean }> {
    return this.deleteIdRecord('prompt_chains', id, 'deletePromptChain')
  }

  private async putIdRecord(tableName: 'quick_replies' | 'prompt_chains', record: any, what: string): Promise<any> {
    if (!isPlainObject(record)) fail('chat/invalid-argument', `${what}: record 必须是对象`)
    if (typeof record.id !== 'string' || record.id === '') fail('chat/invalid-argument', `${what}: id 必填`)
    const domain = await this.chat()
    const table = domain.table(tableName)
    const key = recordKey(record.id)
    const existing = table.get(key)
    const next = { ...(existing ?? {}), ...record, id: record.id }
    await table.put(key, next)
    return clone(next)
  }

  private async deleteIdRecord(tableName: 'quick_replies' | 'prompt_chains', id: string, what: string): Promise<{ deleted: boolean }> {
    if (typeof id !== 'string' || id === '') fail('chat/invalid-argument', `${what}: id 必填`)
    const domain = await this.chat()
    const deleted = await domain.table(tableName).delete(recordKey(id))
    return { deleted: Boolean(deleted) }
  }

  // ── mychat_tavern / mychat_sim shared per-record conversation helpers ──────────────────────

  private async listDomainConversations(kind: 'tavern' | 'sim'): Promise<any[]> {
    const domain = await this.domain(kind)
    return [...domain.table('conversations').entries()].map(([key, record]) => ({ ...clone(record), sessionId: unk(key) }))
  }

  private async getDomainConversation(kind: 'tavern' | 'sim', sessionId: string): Promise<any | null> {
    if (typeof sessionId !== 'string' || sessionId === '') return null
    const domain = await this.domain(kind)
    const record = domain.table('conversations').get(conversationKey(sessionId))
    return record === undefined ? null : { ...clone(record), sessionId }
  }

  private async putDomainConversation(kind: 'tavern' | 'sim', record: any): Promise<any> {
    if (!isPlainObject(record)) fail('chat/invalid-argument', `${kind}.putConversation: record 必须是对象`)
    if (typeof record.sessionId !== 'string' || record.sessionId === '') fail('chat/invalid-argument', `${kind}.putConversation: record.sessionId 必填`)
    const domain = await this.domain(kind)
    const stored = normalizeDomainConversation(record, record.sessionId)
    await domain.table('conversations').put(conversationKey(record.sessionId), stored)
    return { ...clone(stored), sessionId: record.sessionId }
  }

  private async patchDomainConversation(kind: 'tavern' | 'sim', sessionId: string, patch: any): Promise<any> {
    if (typeof sessionId !== 'string' || sessionId === '') fail('chat/invalid-argument', `${kind}.patchConversation: sessionId 必填`)
    let body: Record<string, any>
    try {
      body = requirePatch(patch)
    } catch (error) {
      fail('chat/invalid-argument', String((error as Error)?.message ?? error))
    }
    const domain = await this.domain(kind)
    const key = conversationKey(sessionId)
    const existing = domain.table('conversations').get(key)
    if (existing === undefined) fail('chat/not-found', `${kind} 会话不存在：${sessionId}`)
    const { sessionId: _ignored, ...rest } = body
    const merged = { ...existing, ...rest, id: existing.id }
    await domain.table('conversations').put(key, merged)
    return { ...clone(merged), sessionId }
  }

  private async deleteDomainConversation(kind: 'tavern' | 'sim', sessionId: string): Promise<{ deleted: boolean }> {
    if (typeof sessionId !== 'string' || sessionId === '') fail('chat/invalid-argument', `${kind}.deleteConversation: sessionId 必填`)
    const domain = await this.domain(kind)
    const deleted = await domain.table('conversations').delete(conversationKey(sessionId))
    return { deleted: Boolean(deleted) }
  }

  // ── chat.tavern.* (mychat_tavern; W8-B / kernel-rp data plane) ────────────────────────────

  async ['tavern.listConversations'](): Promise<any[]> {
    return this.listDomainConversations('tavern')
  }

  async ['tavern.getConversation'](sessionId: string): Promise<any | null> {
    return this.getDomainConversation('tavern', sessionId)
  }

  async ['tavern.putConversation'](record: any): Promise<any> {
    return this.putDomainConversation('tavern', record)
  }

  async ['tavern.patchConversation'](sessionId: string, patch: any): Promise<any> {
    return this.patchDomainConversation('tavern', sessionId, patch)
  }

  async ['tavern.deleteConversation'](sessionId: string): Promise<{ deleted: boolean }> {
    return this.deleteDomainConversation('tavern', sessionId)
  }

  async ['tavern.listLorebooks'](): Promise<any[]> {
    const domain = await this.domain('tavern')
    return this.records(domain, 'lorebooks').map(clone)
  }

  async ['tavern.getLorebook'](id: string): Promise<any | null> {
    if (typeof id !== 'string' || id === '') return null
    const domain = await this.domain('tavern')
    const record = domain.table('lorebooks').get(recordKey(id))
    return record === undefined ? null : clone(record)
  }

  async ['tavern.putLorebook'](record: any): Promise<any> {
    return this.putTavernIdRecord('lorebooks', record, 'tavern.putLorebook')
  }

  async ['tavern.deleteLorebook'](id: string): Promise<{ deleted: boolean }> {
    return this.deleteTavernIdRecord('lorebooks', id, 'tavern.deleteLorebook')
  }

  async ['tavern.listPersonas'](): Promise<any[]> {
    const domain = await this.domain('tavern')
    return this.records(domain, 'personas').map(clone)
  }

  async ['tavern.getPersona'](id: string): Promise<any | null> {
    if (typeof id !== 'string' || id === '') return null
    const domain = await this.domain('tavern')
    const record = domain.table('personas').get(recordKey(id))
    return record === undefined ? null : clone(record)
  }

  async ['tavern.putPersona'](record: any): Promise<any> {
    return this.putTavernIdRecord('personas', record, 'tavern.putPersona')
  }

  async ['tavern.deletePersona'](id: string): Promise<{ deleted: boolean }> {
    return this.deleteTavernIdRecord('personas', id, 'tavern.deletePersona')
  }

  async ['tavern.getGlobal'](): Promise<any> {
    const domain = await this.domain('tavern')
    const g = domain.global.get()
    return {
      ...clone(g),
      schemaVersion: 1,
      activePersonaId: g?.activePersonaId ?? null,
      enabledLorebookIds: Array.isArray(g?.enabledLorebookIds) ? [...g.enabledLorebookIds] : [],
      globalLorebook: g?.globalLorebook ?? null,
    }
  }

  async ['tavern.patchGlobal'](patch: any): Promise<any> {
    let body: Record<string, any>
    try {
      body = requirePatch(patch)
    } catch (error) {
      fail('chat/invalid-argument', String((error as Error)?.message ?? error))
    }
    if (body.activePersonaId !== undefined && body.activePersonaId !== null && typeof body.activePersonaId !== 'string') {
      fail('chat/invalid-argument', 'activePersonaId 只能是字符串或 null')
    }
    if (body.enabledLorebookIds !== undefined && (!Array.isArray(body.enabledLorebookIds) || body.enabledLorebookIds.some((v: unknown) => typeof v !== 'string'))) {
      fail('chat/invalid-argument', 'enabledLorebookIds 必须是字符串数组')
    }
    if (body.globalLorebook !== undefined && body.globalLorebook !== null && !isPlainObject(body.globalLorebook)) {
      fail('chat/invalid-argument', 'globalLorebook 只能是对象或 null')
    }
    const domain = await this.domain('tavern')
    const current = await this['tavern.getGlobal']()
    const next = { ...current, ...body, schemaVersion: 1 }
    await domain.global.set(next)
    return clone(next)
  }

  private async putTavernIdRecord(tableName: 'lorebooks' | 'personas', record: any, what: string): Promise<any> {
    if (!isPlainObject(record)) fail('chat/invalid-argument', `${what}: record 必须是对象`)
    if (typeof record.id !== 'string' || record.id === '') fail('chat/invalid-argument', `${what}: id 必填`)
    const domain = await this.domain('tavern')
    const table = domain.table(tableName)
    const key = recordKey(record.id)
    const next = { ...(table.get(key) ?? {}), ...record, id: record.id }
    await table.put(key, next)
    return clone(next)
  }

  private async deleteTavernIdRecord(tableName: 'lorebooks' | 'personas', id: string, what: string): Promise<{ deleted: boolean }> {
    if (typeof id !== 'string' || id === '') fail('chat/invalid-argument', `${what}: id 必填`)
    const domain = await this.domain('tavern')
    const deleted = await domain.table(tableName).delete(recordKey(id))
    return { deleted: Boolean(deleted) }
  }

  // ── chat.sim.* (mychat_sim; W8-C data plane) ──────────────────────────────────────────────

  async ['sim.listConversations'](): Promise<any[]> {
    return this.listDomainConversations('sim')
  }

  async ['sim.getConversation'](sessionId: string): Promise<any | null> {
    return this.getDomainConversation('sim', sessionId)
  }

  async ['sim.putConversation'](record: any): Promise<any> {
    return this.putDomainConversation('sim', record)
  }

  async ['sim.patchConversation'](sessionId: string, patch: any): Promise<any> {
    return this.patchDomainConversation('sim', sessionId, patch)
  }

  async ['sim.deleteConversation'](sessionId: string): Promise<{ deleted: boolean }> {
    return this.deleteDomainConversation('sim', sessionId)
  }

  async ['sim.getGlobal'](): Promise<any> {
    const domain = await this.domain('sim')
    const g = domain.global.get()
    return { ...clone(g), schemaVersion: 1, defaults: g?.defaults ?? null }
  }

  async ['sim.patchGlobal'](patch: any): Promise<any> {
    let body: Record<string, any>
    try {
      body = requirePatch(patch)
    } catch (error) {
      fail('chat/invalid-argument', String((error as Error)?.message ?? error))
    }
    if (body.defaults !== undefined && body.defaults !== null && !isPlainObject(body.defaults)) {
      fail('chat/invalid-argument', 'defaults 只能是对象或 null')
    }
    const domain = await this.domain('sim')
    const current = await this['sim.getGlobal']()
    const next = { ...current, ...body, schemaVersion: 1 }
    await domain.global.set(next)
    return clone(next)
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'listConversations', invocation: { kind: 'direct' } },
      { method: 'getConversation', invocation: { kind: 'direct' } },
      { method: 'putConversation', invocation: { kind: 'direct' } },
      { method: 'patchConversation', invocation: { kind: 'direct' } },
      { method: 'deleteConversation', invocation: { kind: 'direct' } },
      { method: 'pinConversation', invocation: { kind: 'direct' } },
      { method: 'archiveConversation', invocation: { kind: 'direct' } },
      { method: 'setConversationProject', invocation: { kind: 'direct' } },
      { method: 'getGlobal', invocation: { kind: 'direct' } },
      { method: 'setActiveConversation', invocation: { kind: 'direct' } },
      { method: 'listProjects', invocation: { kind: 'direct' } },
      { method: 'putProject', invocation: { kind: 'direct' } },
      { method: 'deleteProject', invocation: { kind: 'direct' } },
      { method: 'renameProject', invocation: { kind: 'direct' } },
      { method: 'reorderProjects', invocation: { kind: 'direct' } },
      { method: 'listBookmarks', invocation: { kind: 'direct' } },
      { method: 'listBookmarksBySession', invocation: { kind: 'direct' } },
      { method: 'setBookmark', invocation: { kind: 'direct' } },
      { method: 'getConversationKb', invocation: { kind: 'direct' } },
      { method: 'setConversationKb', invocation: { kind: 'direct' } },
      { method: 'listQuickReplies', invocation: { kind: 'direct' } },
      { method: 'putQuickReply', invocation: { kind: 'direct' } },
      { method: 'deleteQuickReply', invocation: { kind: 'direct' } },
      { method: 'listPromptChains', invocation: { kind: 'direct' } },
      { method: 'putPromptChain', invocation: { kind: 'direct' } },
      { method: 'deletePromptChain', invocation: { kind: 'direct' } },
      { method: 'tavern.listConversations', invocation: { kind: 'direct' } },
      { method: 'tavern.getConversation', invocation: { kind: 'direct' } },
      { method: 'tavern.putConversation', invocation: { kind: 'direct' } },
      { method: 'tavern.patchConversation', invocation: { kind: 'direct' } },
      { method: 'tavern.deleteConversation', invocation: { kind: 'direct' } },
      { method: 'tavern.listLorebooks', invocation: { kind: 'direct' } },
      { method: 'tavern.getLorebook', invocation: { kind: 'direct' } },
      { method: 'tavern.putLorebook', invocation: { kind: 'direct' } },
      { method: 'tavern.deleteLorebook', invocation: { kind: 'direct' } },
      { method: 'tavern.listPersonas', invocation: { kind: 'direct' } },
      { method: 'tavern.getPersona', invocation: { kind: 'direct' } },
      { method: 'tavern.putPersona', invocation: { kind: 'direct' } },
      { method: 'tavern.deletePersona', invocation: { kind: 'direct' } },
      { method: 'tavern.getGlobal', invocation: { kind: 'direct' } },
      { method: 'tavern.patchGlobal', invocation: { kind: 'direct' } },
      { method: 'sim.listConversations', invocation: { kind: 'direct' } },
      { method: 'sim.getConversation', invocation: { kind: 'direct' } },
      { method: 'sim.putConversation', invocation: { kind: 'direct' } },
      { method: 'sim.patchConversation', invocation: { kind: 'direct' } },
      { method: 'sim.deleteConversation', invocation: { kind: 'direct' } },
      { method: 'sim.getGlobal', invocation: { kind: 'direct' } },
      { method: 'sim.patchGlobal', invocation: { kind: 'direct' } },
    ])
  }
}

export default ChatKernel

/**
 * @mychat/kernel-ext-api — DSH-backed implementation of the `/ext/v1` backend contract (./server.ts).
 *
 * Everything here reaches sibling kernel services through `ctx.get(name)` (never DSH imports), so the ext
 * API stays decoupled from DSH internals and from the packages that are still being written in parallel:
 *   - conversations / runs → `sessionController` (DSH `session` namespace: list/create/rename/selectModel/
 *     prompt/cancel/wait/events/state) + `chat` metadata (kernel-chat `mychat_chat.conversations`);
 *   - models → `llm.listProviders()/listModels()` (redacted: id/name/inputModalities only) + `agentDefaultModel`;
 *   - notes / tasks / workflows → `ctx.get('notes')`, `ctx.get('todo')`, `ctx.get('workflows')` with a small
 *     tolerant method-name probe (documented in docs/ext-api.md §6);
 *   - admin status → `diagnostics.kernelStatus()` when the diagnostics plugin is loaded.
 *
 * Run watcher: after `sessionController.prompt` is admitted, a background loop polls `wait()` and the
 * session event page; `assistant/message` → `delta`, `tool/call` / `tool/result` → `tool`, then `done`.
 */
import path from 'node:path'
import { CodedError, MAX_RUN_LIFETIME_MS, lastAssistantText, projectMessages, runSignalsFromEvents } from './core'
import type { ExtBackend, ExtConversation, ExtMessage, ExtModel, ExtProviderModels, ExtWorkflowsResource, RunHooks } from './server'

export interface DshBackendOptions {
  ctx: any
  env?: Record<string, string | undefined>
  now?: () => number
  log?: (message: string) => void
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  return String((error as Error)?.message ?? error).slice(0, 300)
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : ''
}

function toIso(value: unknown, fallbackMs: number): string {
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString()
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return new Date(value).toISOString()
  return new Date(fallbackMs).toISOString()
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs)
    timer.unref?.()
    promise.then(
      value => {
        clearTimeout(timer)
        resolve(value)
      },
      error => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

function titleFromItem(item: any): string {
  const projections = item?.projections
  const title = projections?.values?.title ?? projections?.title ?? item?.title
  if (typeof title === 'string') return title
  if (isPlainObject(title)) {
    if (typeof title.text === 'string') return title.text
    if (typeof title.title === 'string') return title.title
  }
  const metadata = projections?.values?.sessionListMetadata
  if (isPlainObject(metadata) && typeof metadata.title === 'string') return metadata.title
  return ''
}

function encodeCursor(offset: number): string {
  return Buffer.from(`off:${offset}`, 'utf8').toString('base64url')
}

function decodeCursor(cursor: string | null): number {
  if (cursor === null || cursor === '') return 0
  try {
    const text = Buffer.from(cursor, 'base64url').toString('utf8')
    const match = /^off:(\d{1,9})$/.exec(text)
    if (match !== null) return Number(match[1])
  } catch {
    /* fallthrough */
  }
  throw new CodedError('invalid_argument', 'invalid cursor')
}

/**
 * Unwrap a kernel-notes / kernel-todo multi-key wrapper into the primary object plus its extra keys:
 *   {note, links, backlinks}      → {...note, links, backlinks}
 *   {note, revisionId}            → {...note, revisionId}
 *   {task, nextTask, alreadyDone} → {...task, nextTask, alreadyDone}
 *   {note} / {task}               → note / task
 * Bare objects and unknown wrapper shapes are returned unchanged.
 */
function primaryResult(result: unknown, key: string, extras: readonly string[]): unknown {
  if (!isPlainObject(result)) return result
  const main = result[key]
  if (!isPlainObject(main)) return result
  if (!Object.keys(result).every(name => name === key || extras.includes(name))) return result
  const out: Record<string, unknown> = { ...main }
  for (const extra of extras) if (extra in result) out[extra] = result[extra]
  return out
}

/** Truthy query flag (`true`, `'true'`, `'1'`, `1`). */
function flag(value: unknown): boolean {
  return value === true || value === 'true' || value === '1' || value === 1
}

/** Trimmed non-empty string or undefined. */
function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

/** Page size from an ext-api query (`limit` was already validated by the server when present). */
function pageSize(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? Math.min(500, value) : fallback
}

function deletedFlag(result: unknown): boolean {
  if (result === true) return true
  if (result === false || result === null || result === undefined) return false
  if (isPlainObject(result)) {
    if (typeof result.deleted === 'boolean') return result.deleted
    return true
  }
  return true
}

/** Map a kernel-notes / kernel-todo service error: domain validation errors → 400, not-found handled by callers. */
function resourceError(error: unknown, label: string): never {
  if (error instanceof CodedError) throw error
  const code = errorCode(error)
  if (/invalid|already[-_]?exists|project[-_]?not[-_]?found|folder[-_]?not[-_]?found/i.test(code)) throw new CodedError('invalid_argument', errorMessage(error))
  throw new CodedError('upstream_error', `${label} failed: ${errorMessage(error)}`)
}

export function createDshBackend(options: DshBackendOptions): ExtBackend {
  const ctx = options.ctx
  const env = options.env ?? process.env
  const now = options.now ?? (() => Date.now())
  const log = options.log ?? (() => {})
  const runControllers = new Map<string, { conversationId: string; controller: AbortController }>()
  // DSH session-controller reads/writes take an AbortSignal; reusing one never-aborted signal is safe.
  const noSignal = new AbortController().signal

  const get = (name: string): any => {
    try {
      return typeof ctx?.get === 'function' ? ctx.get(name) : undefined
    } catch {
      return undefined
    }
  }

  const dataRoot = (): string => {
    const explicit = typeof env.MYCHAT_DATA_ROOT === 'string' ? env.MYCHAT_DATA_ROOT.trim() : ''
    if (explicit.length > 0) return explicit
    const home = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
    if (home.length > 0) return path.dirname(home)
    return ''
  }

  const defaultWorkspace = (): string => {
    const explicit = typeof env.MYCHAT_WORKSPACE === 'string' ? env.MYCHAT_WORKSPACE.trim() : ''
    if (explicit.length > 0) return explicit
    const root = dataRoot()
    if (root.length > 0) return path.join(root, 'workspace')
    return process.cwd()
  }

  const requireSession = (): any => {
    const sc = get('sessionController')
    if (sc === undefined || sc === null) throw new CodedError('not_available', 'session controller is not available in this kernel')
    return sc
  }

  const mergeConversation = (id: string, item: any, meta: any): ExtConversation => {
    const nowMs = now()
    const metaTitle = isPlainObject(meta) && typeof meta.title === 'string' ? meta.title : ''
    const title = metaTitle.length > 0 ? metaTitle : titleFromItem(item)
    const createdIso = toIso(meta?.createdAt ?? item?.createdAt, nowMs)
    const updatedIso = toIso(item?.updatedAt ?? meta?.updatedAt ?? item?.createdAt ?? meta?.createdAt, Date.parse(createdIso))
    const preset = (isPlainObject(meta) && typeof meta.agentPreset === 'string' && meta.agentPreset) || (typeof item?.agentPreset === 'string' ? item.agentPreset : '')
    return {
      id,
      title,
      preset,
      cwd: typeof item?.cwd === 'string' ? item.cwd : null,
      createdAt: createdIso,
      updatedAt: updatedIso,
      running: item?.running === true,
      ...(isPlainObject(meta) && typeof meta.pinned === 'boolean' ? { pinned: meta.pinned } : {}),
      ...(isPlainObject(meta) && typeof meta.archived === 'boolean' ? { archived: meta.archived } : {}),
      ...(isPlainObject(meta) ? { project: typeof meta.project === 'string' ? meta.project : null } : {}),
      ...(isPlainObject(meta) && typeof meta.messageCount === 'number' ? { messageCount: meta.messageCount } : {}),
      ...(item === null || item === undefined ? { available: false } : { available: true }),
      ...(isPlainObject(meta) && meta.source === 'ext-api' ? { source: 'ext-api' } : {}),
    }
  }

  const invoke = async (service: any, candidates: readonly string[], args: unknown[]): Promise<{ method: string; result: unknown } | null> => {
    if (service === undefined || service === null) return null
    for (const name of candidates) {
      let fn: unknown
      try {
        fn = service[name]
      } catch {
        fn = undefined
      }
      if (typeof fn === 'function') {
        const result = await (fn as (...a: unknown[]) => unknown).apply(service, args)
        return { method: name, result }
      }
    }
    return null
  }

  // ── notes / tasks / workflows resource adapters ──────────────────────────────────────────────
  //
  // Real service contracts (docs/kernel-namespaces.md §notes / §todo, verified against kernel-notes /
  // kernel-todo 0.6.0):
  //   notes.list(options?={folderId?, tag?, includeDeleted?}) → {notes:[summary], total}
  //   notes.search(query, options?={folderId?, tag?, limit?≤100, includeDeleted?}) → {query, results[], total, tookMs}
  //   notes.get(id) → {note, links, backlinks};  notes.update(id, {title?, contentMd?, folderId?, tags?, pinned?, favorite?, reason?}) → {note, revisionId}
  //   notes.create(input) → {note};  notes.delete(id, permanent?) → {deleted, permanent?}
  //   todo.list(options?={status?: string|string[], projectId?, tag?, hideDone?, from?, to?}) → {tasks, total}
  //   todo.get(id) → {task};  todo.create/update → {task};  todo.complete(id, options?) → {task, nextTask, alreadyDone?};  todo.delete(id) → {deleted}
  //
  // The ext-api query vocabulary is mapped onto those option names; `limit`/`cursor` are applied here
  // (the services have no cursor pagination).

  const notesResource = {
    async list(query: Record<string, unknown>): Promise<unknown> {
      const service = get('notes')
      if (service === undefined) throw new CodedError('not_available', 'notes service is not available in this kernel')
      const folderId = nonEmptyString(query.folderId) ?? nonEmptyString(query.folder)
      const tag = nonEmptyString(query.tag)
      const includeDeleted = flag(query.includeDeleted)
      const limit = pageSize(query.limit, 50)
      const offset = decodeCursor(typeof query.cursor === 'string' && query.cursor.length > 0 ? query.cursor : null)
      const q = nonEmptyString(query.q)
      try {
        if (q !== undefined) {
          // `q` → kernel-notes full-text search (notes.search); window is capped at 100 results by the service.
          const options: Record<string, unknown> = {}
          if (folderId !== undefined) options.folderId = folderId
          if (tag !== undefined) options.tag = tag
          if (includeDeleted) options.includeDeleted = true
          options.limit = Math.min(100, offset + limit)
          const call = await invoke(service, ['search'], [q, options])
          if (call === null) throw new CodedError('not_available', 'notes service exposes no search method')
          const res = call.result
          const results = isPlainObject(res) && Array.isArray(res.results) ? res.results : Array.isArray(res) ? res : []
          const total = isPlainObject(res) && typeof res.total === 'number' ? res.total : results.length
          const items = results.slice(offset, offset + limit)
          const end = offset + items.length
          const nextCursor = end < total && end < 100 ? encodeCursor(end) : null
          return { q, items, total, nextCursor, ...(isPlainObject(res) && typeof res.tookMs === 'number' ? { tookMs: res.tookMs } : {}) }
        }
        const options: Record<string, unknown> = {}
        if (folderId !== undefined) options.folderId = folderId
        if (tag !== undefined) options.tag = tag
        if (includeDeleted) options.includeDeleted = true
        const call = await invoke(service, ['list'], [options])
        if (call === null) throw new CodedError('not_available', 'notes service exposes no list method')
        const res = call.result
        const notes = isPlainObject(res) && Array.isArray(res.notes) ? res.notes : Array.isArray(res) ? res : []
        const total = isPlainObject(res) && typeof res.total === 'number' ? res.total : notes.length
        const items = notes.slice(offset, offset + limit)
        const end = offset + items.length
        return { items, total, nextCursor: end < total ? encodeCursor(end) : null }
      } catch (error) {
        resourceError(error, 'notes.list')
      }
    },
    async get(id: string): Promise<unknown> {
      const service = get('notes')
      if (service === undefined) throw new CodedError('not_available', 'notes service is not available in this kernel')
      try {
        const call = await invoke(service, ['get', 'getNote'], [id])
        if (call === null) throw new CodedError('not_available', 'notes service exposes no get method')
        // {note, links, backlinks} → {...note, links, backlinks}
        const value = primaryResult(call.result, 'note', ['links', 'backlinks'])
        return value === undefined || value === null ? null : value
      } catch (error) {
        if (error instanceof CodedError) throw error
        if (/not[-_]?found/i.test(errorCode(error))) return null
        resourceError(error, 'notes.get')
      }
    },
    async create(body: Record<string, unknown>): Promise<unknown> {
      const service = get('notes')
      if (service === undefined) throw new CodedError('not_available', 'notes service is not available in this kernel')
      try {
        // ext-api accepts `content`; kernel-notes prefers `contentMd` (also accepts `content`).
        const input: Record<string, unknown> = { ...body }
        if (input.content !== undefined && input.contentMd === undefined) {
          input.contentMd = input.content
          delete input.content
        }
        const call = await invoke(service, ['create', 'createNote'], [input])
        if (call === null) throw new CodedError('not_available', 'notes service exposes no create method')
        // {note} → note
        const value = primaryResult(call.result, 'note', [])
        return value === undefined || value === null ? null : value
      } catch (error) {
        resourceError(error, 'notes.create')
      }
    },
    async update(id: string, patch: Record<string, unknown>): Promise<unknown> {
      const service = get('notes')
      if (service === undefined) throw new CodedError('not_available', 'notes service is not available in this kernel')
      try {
        // kernel-notes.update only reads `contentMd` and `folderId`; map the ext-api aliases.
        const mapped: Record<string, unknown> = { ...patch }
        if (mapped.content !== undefined) {
          if (mapped.contentMd === undefined) mapped.contentMd = mapped.content
          delete mapped.content
        }
        if (mapped.folder !== undefined) {
          const folderName = typeof mapped.folder === 'string' ? mapped.folder.trim() : ''
          delete mapped.folder
          if (folderName.length > 0 && mapped.folderId === undefined) {
            const listed = await invoke(service, ['listFolders'], [])
            const folders = listed !== null && isPlainObject(listed.result) && Array.isArray(listed.result.folders) ? listed.result.folders : []
            const hit = folders.find((folder: any) => folder !== null && typeof folder === 'object' && folder.name === folderName && typeof folder.id === 'string')
            if (hit === undefined) throw new CodedError('invalid_argument', `notes folder ${JSON.stringify(folderName)} not found`)
            mapped.folderId = hit.id
          }
        }
        const call = await invoke(service, ['update', 'updateNote', 'patchNote'], [id, mapped])
        if (call === null) throw new CodedError('not_available', 'notes service exposes no update method')
        // {note, revisionId} → {...note, revisionId}
        const value = primaryResult(call.result, 'note', ['revisionId'])
        return value === undefined || value === null ? null : value
      } catch (error) {
        if (error instanceof CodedError) throw error
        if (/not[-_]?found/i.test(errorCode(error))) return null
        resourceError(error, 'notes.update')
      }
    },
    async remove(id: string, options?: { permanent?: boolean }): Promise<unknown> {
      const service = get('notes')
      if (service === undefined) throw new CodedError('not_available', 'notes service is not available in this kernel')
      try {
        // kernel-notes.delete(id, permanent?) — default soft delete; `?permanent=true` deletes permanently.
        const args = options?.permanent === true ? [id, true] : [id]
        const call = await invoke(service, ['delete', 'remove'], args)
        if (call === null) throw new CodedError('not_available', 'notes service exposes no delete method')
        return deletedFlag(call.result)
      } catch (error) {
        if (error instanceof CodedError) throw error
        if (/not[-_]?found/i.test(errorCode(error))) return false
        resourceError(error, 'notes.delete')
      }
    },
  }

  const tasksResource = {
    async list(query: Record<string, unknown>): Promise<unknown> {
      const service = get('todo')
      if (service === undefined) throw new CodedError('not_available', 'todo service is not available in this kernel')
      // ext-api query → kernel-todo options: project|projectId → projectId; status "todo,done" → ['todo','done'];
      // tag; hideDone; from/to (dueAt ISO range).
      const options: Record<string, unknown> = {}
      const projectId = nonEmptyString(query.projectId) ?? nonEmptyString(query.project)
      if (projectId !== undefined) options.projectId = projectId
      const rawStatus = query.status
      let statuses: string[] = []
      if (typeof rawStatus === 'string') statuses = rawStatus.split(',').map(part => part.trim()).filter(Boolean)
      else if (Array.isArray(rawStatus)) statuses = rawStatus.filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
      if (statuses.length === 1) options.status = statuses[0]
      else if (statuses.length > 1) options.status = statuses
      const tag = nonEmptyString(query.tag)
      if (tag !== undefined) options.tag = tag
      if (flag(query.hideDone)) options.hideDone = true
      const from = nonEmptyString(query.from)
      const to = nonEmptyString(query.to)
      if (from !== undefined) options.from = from
      if (to !== undefined) options.to = to
      const limit = pageSize(query.limit, 100)
      const offset = decodeCursor(typeof query.cursor === 'string' && query.cursor.length > 0 ? query.cursor : null)
      try {
        const call = await invoke(service, ['list'], [options])
        if (call === null) throw new CodedError('not_available', 'todo service exposes no list method')
        const res = call.result
        const tasks = isPlainObject(res) && Array.isArray(res.tasks) ? res.tasks : Array.isArray(res) ? res : []
        const total = isPlainObject(res) && typeof res.total === 'number' ? res.total : tasks.length
        const items = tasks.slice(offset, offset + limit)
        const end = offset + items.length
        return { items, total, nextCursor: end < total ? encodeCursor(end) : null }
      } catch (error) {
        resourceError(error, 'todo.list')
      }
    },
    async get(id: string): Promise<unknown> {
      const service = get('todo')
      if (service === undefined) throw new CodedError('not_available', 'todo service is not available in this kernel')
      try {
        const call = await invoke(service, ['get', 'getTask'], [id])
        if (call === null) throw new CodedError('not_available', 'todo service exposes no get method')
        const value = primaryResult(call.result, 'task', [])
        return value === undefined || value === null ? null : value
      } catch (error) {
        if (error instanceof CodedError) throw error
        if (/not[-_]?found/i.test(errorCode(error))) return null
        resourceError(error, 'todo.get')
      }
    },
    async create(body: Record<string, unknown>): Promise<unknown> {
      const service = get('todo')
      if (service === undefined) throw new CodedError('not_available', 'todo service is not available in this kernel')
      try {
        const input: Record<string, unknown> = { ...body }
        if (input.project !== undefined && input.projectId === undefined) {
          input.projectId = input.project
          delete input.project
        }
        const call = await invoke(service, ['create', 'createTask', 'addTask'], [input])
        if (call === null) throw new CodedError('not_available', 'todo service exposes no create method')
        const value = primaryResult(call.result, 'task', [])
        return value === undefined || value === null ? null : value
      } catch (error) {
        resourceError(error, 'todo.create')
      }
    },
    async update(id: string, patch: Record<string, unknown>): Promise<unknown> {
      const service = get('todo')
      if (service === undefined) throw new CodedError('not_available', 'todo service is not available in this kernel')
      try {
        const mapped: Record<string, unknown> = { ...patch }
        if (mapped.project !== undefined) {
          if (mapped.projectId === undefined) mapped.projectId = mapped.project
          delete mapped.project
        }
        const call = await invoke(service, ['update', 'updateTask', 'patchTask'], [id, mapped])
        if (call === null) throw new CodedError('not_available', 'todo service exposes no update method')
        const value = primaryResult(call.result, 'task', [])
        return value === undefined || value === null ? null : value
      } catch (error) {
        if (error instanceof CodedError) throw error
        if (/not[-_]?found/i.test(errorCode(error))) return null
        resourceError(error, 'todo.update')
      }
    },
    async complete(id: string, body: Record<string, unknown>): Promise<unknown> {
      const service = get('todo')
      if (service === undefined) throw new CodedError('not_available', 'todo service is not available in this kernel')
      try {
        // todo.complete(id, options?={now?}) → {task, nextTask|null, alreadyDone?}
        const options: Record<string, unknown> = {}
        if (body.now !== undefined) options.now = body.now
        const call = await invoke(service, ['complete', 'completeTask'], [id, options])
        if (call === null) throw new CodedError('not_available', 'todo service exposes no complete method')
        // {task, nextTask, alreadyDone?} → {...task, nextTask, alreadyDone?}
        const value = primaryResult(call.result, 'task', ['nextTask', 'alreadyDone'])
        return value === undefined || value === null ? null : value
      } catch (error) {
        if (error instanceof CodedError) throw error
        if (/not[-_]?found/i.test(errorCode(error))) return null
        resourceError(error, 'todo.complete')
      }
    },
    async remove(id: string): Promise<unknown> {
      const service = get('todo')
      if (service === undefined) throw new CodedError('not_available', 'todo service is not available in this kernel')
      try {
        const call = await invoke(service, ['delete', 'deleteTask', 'remove'], [id])
        if (call === null) throw new CodedError('not_available', 'todo service exposes no delete method')
        return deletedFlag(call.result)
      } catch (error) {
        if (error instanceof CodedError) throw error
        if (/not[-_]?found/i.test(errorCode(error))) return false
        resourceError(error, 'todo.delete')
      }
    },
  }

  const workflowsResource: ExtWorkflowsResource = {
    async list(): Promise<unknown> {
      const service = get('workflows')
      if (service === undefined) throw new CodedError('not_available', 'workflows service is not available in this kernel')
      const call = await invoke(service, ['listWorkflows', 'list'], [])
      if (call === null) throw new CodedError('not_available', 'workflows service exposes no list method')
      const result = call.result
      if (Array.isArray(result)) return { workflows: result, total: result.length }
      if (isPlainObject(result)) {
        const workflows = Array.isArray(result.workflows) ? result.workflows : []
        return { ...result, workflows, total: typeof result.total === 'number' ? result.total : workflows.length }
      }
      return { workflows: [], total: 0 }
    },
    async run(id: string, body: Record<string, unknown>): Promise<unknown> {
      const service = get('workflows')
      if (service === undefined) throw new CodedError('not_available', 'workflows service is not available in this kernel')
      const trigger = { kind: 'api', ...(isPlainObject(body.payload) ? { payload: body.payload } : {}) }
      try {
        const call = await invoke(service, ['runWorkflow', 'run', 'trigger'], [id, trigger])
        if (call === null) throw new CodedError('not_available', 'workflows service exposes no run method')
        return call.result
      } catch (error) {
        if (error instanceof CodedError) throw error
        if (/not[-_]?found/i.test(errorCode(error))) throw new CodedError('workflow_not_found', `workflow ${JSON.stringify(id)} was not found`)
        throw new CodedError('upstream_error', `workflows.run failed: ${errorMessage(error)}`)
      }
    },
  }

  // ── run watcher ──────────────────────────────────────────────────────────────────────────────

  const watchRun = async (input: { conversationId: string; runId: string; afterSeq: number; requestId: string; hooks: RunHooks }): Promise<void> => {
    const sc = requireSession()
    const { conversationId, runId, hooks, requestId } = input
    let lastSeq = input.afterSeq
    let sawAssistant = false
    let userMessageReported = false
    const startedAt = now()
    const finishOnce = (status: 'completed' | 'failed' | 'cancelled' | 'timeout', data: Record<string, unknown>): void => {
      try {
        hooks.finish(status, data)
      } catch {
        /* ignore */
      }
    }
    try {
      for (;;) {
        if (hooks.signal.aborted) {
          finishOnce('cancelled', {})
          return
        }
        if (now() - startedAt > MAX_RUN_LIFETIME_MS) {
          finishOnce('timeout', { error: { code: 'run_timeout', message: 'run exceeded the maximum lifetime' } })
          return
        }
        let waited: any = null
        let waitFailed: unknown = null
        try {
          waited = await sc.wait({ sessionId: conversationId, timeoutMs: 750, afterSeq: lastSeq, maxMessages: 50 }, hooks.signal)
        } catch (error) {
          if (hooks.signal.aborted) {
            finishOnce('cancelled', {})
            return
          }
          waitFailed = error
        }
        let records: unknown[] = []
        try {
          const page = await sc.events({ address: { kind: 'session', sessionId: conversationId } }, noSignal)
          records = Array.isArray(page?.records) ? page.records : []
        } catch {
          records = []
        }
        if (!userMessageReported) {
          for (const record of records) {
            const ev = (record as any)?.event ?? record
            if (ev?.type === 'user/message' && ev?.data?.source?.kind === 'user' && ev?.data?.source?.rpcId === requestId && typeof ev?.data?.id === 'string') {
              userMessageReported = true
              try {
                hooks.userMessage?.(ev.data.id)
              } catch {
                /* ignore */
              }
              break
            }
          }
        }
        const { signals, lastSeq: nextSeq } = runSignalsFromEvents(records, lastSeq)
        for (const signal of signals) {
          if (signal.event === 'delta') sawAssistant = true
          hooks.emit(signal.event, signal.data)
        }
        if (nextSeq > lastSeq) lastSeq = nextSeq
        // Output records from wait may carry assistant messages not yet visible in the page window.
        const outRecords = Array.isArray(waited?.output?.records) ? waited.output.records : []
        if (outRecords.length > 0) {
          const outNew = runSignalsFromEvents(outRecords, -1)
          // Only use them when the page was empty (avoid duplicating deltas already emitted from the page).
          if (signals.length === 0 && outNew.signals.length > 0) {
            for (const signal of outNew.signals) {
              if (signal.event === 'delta') sawAssistant = true
              hooks.emit(signal.event, signal.data)
            }
          }
          const tail = lastAssistantText(outRecords, -1)
          if (tail.text.length > 0) sawAssistant = true
        }
        if (waitFailed !== null) {
          if (/not[-_]?found/i.test(errorCode(waitFailed))) {
            finishOnce('failed', { error: { code: 'conversation_not_found', message: `session ${JSON.stringify(conversationId)} is not attached` } })
            return
          }
          if (/timeout/i.test(errorCode(waitFailed))) continue
          if (/abort|cancel/i.test(errorCode(waitFailed))) {
            finishOnce('cancelled', {})
            return
          }
          continue
        }
        const reason = typeof waited?.reason === 'string' ? waited.reason : ''
        if (reason === 'idle' || reason === 'input-required') {
          // One last sweep so events appended between wait() and the state snapshot are not lost.
          try {
            const page = await sc.events({ address: { kind: 'session', sessionId: conversationId } }, noSignal)
            const tail = runSignalsFromEvents(Array.isArray(page?.records) ? page.records : [], lastSeq)
            for (const signal of tail.signals) {
              if (signal.event === 'delta') sawAssistant = true
              hooks.emit(signal.event, signal.data)
            }
          } catch {
            /* ignore */
          }
          if (sawAssistant) finishOnce('completed', {})
          else finishOnce('failed', { error: { code: 'run_no_output', message: 'the turn ended without an assistant message' } })
          return
        }
      }
    } catch (error) {
      if (hooks.signal.aborted) finishOnce('cancelled', {})
      else finishOnce('failed', { error: { code: 'run_failed', message: errorMessage(error) } })
    } finally {
      runControllers.delete(runId)
    }
  }

  return {
    async listModels() {
      const llm = get('llm')
      const providers: ExtProviderModels[] = []
      let list: any[] = []
      if (llm !== undefined && typeof llm.listProviders === 'function') {
        try {
          const listed = await llm.listProviders()
          list = Array.isArray(listed) ? listed : Array.isArray(listed?.providers) ? listed.providers : []
        } catch {
          list = []
        }
      }
      for (const provider of list) {
        const id = typeof provider?.id === 'string' ? provider.id : ''
        if (id === '') continue
        let models: ExtModel[] = []
        if (typeof llm?.listModels === 'function') {
          try {
            const rows = await withTimeout(Promise.resolve(llm.listModels(id)), 3000)
            if (Array.isArray(rows)) {
              models = rows
                .map((row: any): ExtModel => ({
                  id: String(row?.id ?? ''),
                  ...(typeof row?.name === 'string' && row.name.length > 0 ? { name: row.name } : {}),
                  ...(Array.isArray(row?.inputModalities) ? { inputModalities: row.inputModalities.map(String) } : {}),
                }))
                .filter(model => model.id.length > 0)
            }
          } catch {
            models = []
          }
        }
        providers.push({ id, ...(typeof provider?.name === 'string' ? { name: provider.name } : {}), models })
      }
      let def: { provider: string; model: string } | null = null
      try {
        const adm = get('agentDefaultModel')
        if (adm !== undefined && typeof adm.currentSelection === 'function') {
          const selected = adm.currentSelection()
          if (typeof selected?.provider === 'string' && typeof selected?.model === 'string' && selected.provider.length > 0 && selected.model.length > 0) {
            def = { provider: selected.provider, model: selected.model }
          }
        }
      } catch {
        def = null
      }
      return { default: def, providers }
    },

    async listConversations({ limit, cursor }) {
      const sc = requireSession()
      if (typeof sc.list !== 'function') throw new CodedError('not_available', 'session controller exposes no list method')
      const offset = decodeCursor(cursor)
      const metas = new Map<string, any>()
      const chat = get('chat')
      if (chat !== undefined && typeof chat.listConversations === 'function') {
        try {
          const rows = await chat.listConversations()
          if (Array.isArray(rows)) for (const row of rows) if (row !== null && typeof row === 'object' && typeof row.id === 'string') metas.set(row.id, row)
        } catch (error) {
          log(`ext-api: chat.listConversations failed: ${errorMessage(error)}`)
        }
      }
      let items: any[] = []
      try {
        const listed = await sc.list({}, noSignal)
        items = Array.isArray(listed?.items) ? listed.items : Array.isArray(listed) ? listed : []
      } catch (error) {
        throw new CodedError('upstream_error', `session list failed: ${errorMessage(error)}`)
      }
      const conversations: ExtConversation[] = []
      const seen = new Set<string>()
      for (const item of items) {
        const id = typeof item?.sessionId === 'string' ? item.sessionId : typeof item?.id === 'string' ? item.id : ''
        if (id === '' || seen.has(id)) continue
        seen.add(id)
        conversations.push(mergeConversation(id, item, metas.get(id)))
      }
      for (const [id, meta] of metas) {
        if (seen.has(id)) continue
        conversations.push(mergeConversation(id, null, meta))
      }
      conversations.sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
      const page = conversations.slice(offset, offset + limit)
      const nextCursor = offset + limit < conversations.length ? encodeCursor(offset + limit) : null
      return { items: page, nextCursor }
    },

    async createConversation(input) {
      const sc = requireSession()
      if (typeof sc.create !== 'function') throw new CodedError('not_available', 'session controller exposes no create method')
      const preset = input.preset ?? 'mychat-work'
      const cwd = typeof input.cwd === 'string' && input.cwd.length > 0 ? input.cwd : defaultWorkspace()
      let created: any
      try {
        created = await sc.create({ cwd, agentPreset: preset })
      } catch (error) {
        throw new CodedError('upstream_error', `session create failed: ${errorMessage(error)}`)
      }
      const sessionId = typeof created?.sessionId === 'string' ? created.sessionId : ''
      if (sessionId === '') throw new CodedError('upstream_error', 'session create returned no sessionId')
      if (input.model !== undefined) {
        if (typeof sc.selectModel !== 'function') throw new CodedError('not_available', 'session controller exposes no selectModel method')
        try {
          await sc.selectModel({ sessionId, provider: input.model.provider, model: input.model.model })
        } catch (error) {
          throw new CodedError('invalid_argument', `model selection failed: ${errorMessage(error)}`)
        }
      }
      if (input.title !== undefined) {
        if (typeof sc.rename !== 'function') throw new CodedError('not_available', 'session controller exposes no rename method')
        try {
          await sc.rename({ sessionId, title: input.title })
        } catch (error) {
          throw new CodedError('upstream_error', `session rename failed: ${errorMessage(error)}`)
        }
      }
      const iso = new Date(now()).toISOString()
      const chat = get('chat')
      if (chat !== undefined && typeof chat.putConversation === 'function') {
        try {
          await chat.putConversation({
            id: sessionId,
            kind: 'work',
            title: input.title ?? '',
            agentPreset: preset,
            workMode: 'work',
            createdAt: iso,
            updatedAt: iso,
            source: 'ext-api',
            ...(input.metadata === undefined ? {} : { extMetadata: input.metadata }),
          })
        } catch (error) {
          log(`ext-api: chat.putConversation failed: ${errorMessage(error)}`)
        }
      }
      return {
        id: sessionId,
        title: input.title ?? '',
        preset: typeof created?.agentPreset === 'string' && created.agentPreset.length > 0 ? created.agentPreset : preset,
        cwd,
        createdAt: iso,
        updatedAt: iso,
        running: false,
        source: 'ext-api',
      }
    },

    async getConversation(id) {
      const sc = get('sessionController')
      const chat = get('chat')
      let meta: any = null
      if (chat !== undefined && typeof chat.getConversation === 'function') {
        try {
          meta = await chat.getConversation(id)
        } catch {
          meta = null
        }
      }
      let records: unknown[] = []
      let missing = false
      if (sc !== undefined && typeof sc.events === 'function') {
        try {
          const page = await sc.events({ address: { kind: 'session', sessionId: id } }, noSignal)
          records = Array.isArray(page?.records) ? page.records : []
        } catch (error) {
          if (/not[-_]?found/i.test(errorCode(error))) missing = true
          else if (meta !== null && meta !== undefined) missing = true
          else throw new CodedError('upstream_error', `session read failed: ${errorMessage(error)}`)
        }
      } else {
        missing = true
      }
      if (missing && (meta === null || meta === undefined)) return null
      let running = false
      let cwd: string | undefined
      try {
        if (sc !== undefined && typeof sc.state === 'function') {
          const state = await sc.state({ sessionId: id }, noSignal)
          running = state?.running === true
        }
      } catch {
        running = false
      }
      if (meta !== null && meta !== undefined && typeof meta.cwd === 'string') cwd = meta.cwd
      const conversation = mergeConversation(id, missing ? null : { sessionId: id, running, ...(cwd === undefined ? {} : { cwd }) }, meta)
      const messages: ExtMessage[] = missing ? [] : projectMessages(records)
      return { conversation, messages }
    },

    async startRun({ conversationId, runId, text, requestId, hooks }) {
      const sc = requireSession()
      if (typeof sc.prompt !== 'function') throw new CodedError('not_available', 'session controller exposes no prompt method')
      let afterSeq = -1
      try {
        if (typeof sc.state === 'function') {
          const state = await sc.state({ sessionId: conversationId }, noSignal)
          if (typeof state?.cursor === 'number') afterSeq = state.cursor
        }
      } catch {
        afterSeq = -1
      }
      try {
        await sc.prompt({ requestId, sessionId: conversationId, mode: 'queue', content: [{ type: 'text', text }] }, new AbortController().signal)
      } catch (error) {
        if (/not[-_]?found/i.test(errorCode(error))) throw new CodedError('conversation_not_found', `conversation ${JSON.stringify(conversationId)} was not found`)
        throw new CodedError('upstream_error', `prompt failed: ${errorMessage(error)}`)
      }
      // The admitted user/message is appended by the agent loop right after followup(); poll the event
      // page briefly so the HTTP response can carry the user message id (null if it is not visible yet).
      let messageId: string | null = null
      for (let attempt = 0; attempt < 4 && messageId === null; attempt += 1) {
        try {
          const page = await sc.events({ address: { kind: 'session', sessionId: conversationId } }, noSignal)
          const records = Array.isArray(page?.records) ? page.records : []
          for (const record of records) {
            const ev = record?.event ?? record
            if (ev?.type === 'user/message' && ev?.data?.source?.rpcId === requestId && typeof ev?.data?.id === 'string') messageId = ev.data.id
          }
        } catch {
          messageId = null
        }
        if (messageId === null && attempt < 3) await new Promise<void>(resolve => setTimeout(resolve, 60))
      }
      const controller = new AbortController()
      const linked = (): void => controller.abort()
      if (hooks.signal.aborted) controller.abort()
      else hooks.signal.addEventListener?.('abort', linked, { once: true })
      runControllers.set(runId, { conversationId, controller })
      const watcherHooks: RunHooks = { ...hooks, signal: controller.signal }
      void watchRun({ conversationId, runId, afterSeq, requestId, hooks: watcherHooks }).catch((error) => {
        log(`ext-api: run watcher crashed: ${errorMessage(error)}`)
        try {
          hooks.finish('failed', { error: { code: 'run_failed', message: errorMessage(error) } })
        } catch {
          /* ignore */
        }
      })
      return { messageId }
    },

    async cancelRun(conversationId) {
      let aborted = 0
      for (const [runId, entry] of [...runControllers]) {
        if (entry.conversationId === conversationId) {
          entry.controller.abort()
          runControllers.delete(runId)
          aborted += 1
        }
      }
      let accepted = false
      const sc = get('sessionController')
      if (sc !== undefined && typeof sc.cancel === 'function') {
        try {
          const result = await sc.cancel({ sessionId: conversationId })
          accepted = result?.accepted !== false
        } catch (error) {
          if (!/not[-_]?found/i.test(errorCode(error))) accepted = false
        }
      }
      return { cancelled: aborted > 0 || accepted }
    },

    notes: notesResource,
    tasks: tasksResource,
    workflows: workflowsResource,

    async diagnosticsStatus() {
      const diagnostics = get('diagnostics')
      if (diagnostics !== undefined && typeof diagnostics.kernelStatus === 'function') {
        try {
          return await diagnostics.kernelStatus()
        } catch (error) {
          return { error: errorMessage(error) }
        }
      }
      return null
    },
  }
}

/**
 * @mychat/kernel-notes — `notes` Remote namespace + agent tools `note_search / note_read / note_list /
 * note_write / note_append` (00-FREEZE §5.2 #22, 03 §4.1; owner W6-D).
 *
 * Domain: `mychat_notes` (per-record: notes / folders / revisions + global). Wire parameters are plain
 * identifiers (SRC mode); optional trailing args may be omitted. Every thrown error is a `RemoteError` with a
 * `notes/*` code or the original one.
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { markRemoteMethods } from './remote-marker'
import { AIUnavailableError } from './ai'
import { NotesCore, NotesError, PACKAGE } from './core'
import type { NotesConfig } from './core'
import { createNotesTools, NOTE_TOOL_NAMES } from './tool'

export { NotesCore, NotesError, PACKAGE }
export { NotesIndex, tokenizeQuery, tokenizeDoc, extractLinks, parseFrontMatter, serializeNoteFile, slugifyTitle, firstHeading, makeSnippet } from './pure'
export { emitAppEvent } from './events'

function toRemoteError(error: unknown, fallbackCode: string, fallbackMessage: string): RemoteError {
  if (error !== null && typeof error === 'object' && (error as { isDSHRemoteError?: unknown }).isDSHRemoteError === true) return error as RemoteError
  const message = error instanceof Error ? error.message : String(error ?? '')
  if (error instanceof NotesError) return new RemoteError(error.code, message.length > 0 ? message : fallbackMessage)
  if (error instanceof AIUnavailableError) return new RemoteError(`notes/${error.code}`, message.length > 0 ? message : fallbackMessage)
  const rawCode = (error as { code?: unknown } | null | undefined)?.code
  const code = typeof rawCode === 'string' && rawCode.includes('/') ? rawCode : fallbackCode
  return new RemoteError(code, message.length > 0 ? message : fallbackMessage)
}

export class NotesKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']
  private core: NotesCore | undefined
  private readonly config: NotesConfig
  private toolsRegistered: string[] = []

  constructor(ctx: Context, config: NotesConfig = {}) {
    super(ctx, 'notes')
    this.config = config !== null && typeof config === 'object' ? config : {}
  }

  /** The core exists from construction so Remote methods never race on [Service.init]. */
  private get c(): NotesCore {
    if (this.core === undefined) this.core = new NotesCore(this.ctx as any, this.config)
    return this.core
  }

  async [Service.init](): Promise<void> {
    const ctx = this.ctx as any
    this.c
    ctx.effect(
      () => async () => {
        await this.c.dispose()
      },
      'kernel-notes.dispose'
    )
    try {
      await this.c.ensureWelcome()
    } catch {
      /* first-run seeding is best effort */
    }
    try {
      ctx.inject(['tools'], (toolCtx: any) => {
        try {
          if (!toolCtx.tools || typeof toolCtx.tools.register !== 'function') return
          const registered: string[] = []
          for (const tool of createNotesTools(this.c)) {
            const dispose = toolCtx.tools.register(tool)
            registered.push(tool.name)
            toolCtx.effect(
              () => () => {
                try {
                  if (typeof dispose === 'function') dispose()
                } catch {
                  /* best effort */
                }
                this.toolsRegistered = this.toolsRegistered.filter(n => n !== tool.name)
              },
              `kernel-notes.${tool.name}.dispose`
            )
          }
          this.toolsRegistered = registered
        } catch (error) {
          toolCtx.logger?.warn?.(`kernel-notes: cannot register tools: ${String((error as Error)?.message ?? error)}`)
        }
      })
    } catch (error) {
      ctx.logger?.warn?.(`kernel-notes: tools service injection failed: ${String((error as Error)?.message ?? error)}`)
    }
  }

  /** Liveness probe (W3 S1 contract). */
  ping() {
    return { pong: true, namespace: 'notes', package: PACKAGE, stub: false, implemented: true, tools: this.toolsRegistered.filter(n => (NOTE_TOOL_NAMES as readonly string[]).includes(n)) }
  }

  // ── notes ────────────────────────────────────────────────────────────────────────────────────

  async list(options?: unknown) {
    try {
      return await this.c.list(options)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.list failed')
    }
  }

  async get(id?: unknown) {
    try {
      return await this.c.get(id)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.get failed')
    }
  }

  async create(input?: unknown) {
    try {
      return await this.c.create(input)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.create failed')
    }
  }

  async update(id?: unknown, patch?: unknown) {
    try {
      return await this.c.update(id, patch)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.update failed')
    }
  }

  async delete(id?: unknown, permanent?: unknown) {
    try {
      return await this.c.delete(id, permanent)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.delete failed')
    }
  }

  async append(noteId?: unknown, text?: unknown, options?: unknown) {
    try {
      return await this.c.append(noteId, text, options)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.append failed')
    }
  }

  async search(query?: unknown, options?: unknown) {
    try {
      return await this.c.search(query, options)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.search failed')
    }
  }

  async backlinks(id?: unknown) {
    try {
      return await this.c.backlinks(id)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.backlinks failed')
    }
  }

  /** Wire name `export` (exportName); method name avoids the JS keyword. */
  async exportMarkdown(options?: unknown) {
    try {
      return await this.c.exportMarkdown(options)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.export failed')
    }
  }

  /** Wire name `import` (exportName). */
  async importMarkdown(input?: unknown) {
    try {
      return await this.c.importMarkdown(input)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.import failed')
    }
  }

  async revisions(noteId?: unknown, options?: unknown) {
    try {
      return await this.c.revisions(noteId, options)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.revisions failed')
    }
  }

  async restore(noteId?: unknown, revisionId?: unknown) {
    try {
      return await this.c.restore(noteId, revisionId)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.restore failed')
    }
  }

  async aiAction(request?: unknown) {
    try {
      return await this.c.aiAction(request)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.aiAction failed')
    }
  }

  // ── folders ─────────────────────────────────────────────────────────────────────────────────

  async listFolders() {
    try {
      return await this.c.listFolders()
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.listFolders failed')
    }
  }

  async createFolder(input?: unknown) {
    try {
      return await this.c.createFolder(input)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.createFolder failed')
    }
  }

  async updateFolder(id?: unknown, patch?: unknown) {
    try {
      return await this.c.updateFolder(id, patch)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.updateFolder failed')
    }
  }

  async deleteFolder(id?: unknown, options?: unknown) {
    try {
      return await this.c.deleteFolder(id, options)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.deleteFolder failed')
    }
  }

  // ── daily / settings / stats ────────────────────────────────────────────────────────────────

  async dailyNote(date?: unknown) {
    try {
      return await this.c.dailyNote(date)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.dailyNote failed')
    }
  }

  async getSettings() {
    try {
      return await this.c.getSettings()
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.getSettings failed')
    }
  }

  async setGlobal(patch?: unknown) {
    try {
      return await this.c.setGlobal(patch)
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.setGlobal failed')
    }
  }

  async stats() {
    try {
      return await this.c.stats()
    } catch (error) {
      throw toRemoteError(error, 'notes/internal', 'notes.stats failed')
    }
  }

  // ── in-process aliases (workflow steps / scripts via ctx.get('notes')) ─────────────────────

  /** Alias of `create` (in-process convenience for kernel-workflows / kernel-scripts). */
  async createNote(input?: unknown) {
    return this.create(input)
  }

  /** Alias of `append` (in-process convenience). */
  async appendNote(noteId?: unknown, text?: unknown, options?: unknown) {
    return this.append(noteId, text, options)
  }

  /** Alias of `get` (in-process convenience). */
  async getNote(id?: unknown) {
    return this.get(id)
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'list', invocation: { kind: 'direct' } },
      { method: 'get', invocation: { kind: 'direct' } },
      { method: 'create', invocation: { kind: 'direct' } },
      { method: 'update', invocation: { kind: 'direct' } },
      { method: 'delete', invocation: { kind: 'direct' } },
      { method: 'append', invocation: { kind: 'direct' } },
      { method: 'search', invocation: { kind: 'direct' } },
      { method: 'backlinks', invocation: { kind: 'direct' } },
      { method: 'exportMarkdown', exportName: 'export', invocation: { kind: 'direct' } },
      { method: 'importMarkdown', exportName: 'import', invocation: { kind: 'direct' } },
      { method: 'revisions', invocation: { kind: 'direct' } },
      { method: 'restore', invocation: { kind: 'direct' } },
      { method: 'aiAction', invocation: { kind: 'direct' } },
      { method: 'listFolders', invocation: { kind: 'direct' } },
      { method: 'createFolder', invocation: { kind: 'direct' } },
      { method: 'updateFolder', invocation: { kind: 'direct' } },
      { method: 'deleteFolder', invocation: { kind: 'direct' } },
      { method: 'dailyNote', invocation: { kind: 'direct' } },
      { method: 'getSettings', invocation: { kind: 'direct' } },
      { method: 'setGlobal', invocation: { kind: 'direct' } },
      { method: 'stats', invocation: { kind: 'direct' } },
    ])
  }
}

export default NotesKernel

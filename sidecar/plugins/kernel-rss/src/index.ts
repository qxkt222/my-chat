/**
 * @mychat/kernel-rss — `rss` Remote namespace + read-only agent tools `rss_list_feeds / rss_search /
 * rss_read_item` (00-FREEZE §5.2 #24, 03 §4.4; owner W6-D).
 *
 * Domain: `mychat_rss` (per-record: feeds / items / digests + global). Item HTML is sanitized before storage;
 * fetching uses the global fetch (bounded, conditional headers); failures only update `feed.lastError`.
 * Emits `rss.items.fetched` via `mychat/app-event` (+ dot-name channel, same payload object).
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { markRemoteMethods } from './remote-marker'
import { RssCore, RssError, PACKAGE } from './core'
import type { RssConfig } from './core'
import { FeedParseError } from './feed'
import { RssFetchError } from './net'
import { createRssTools, RSS_TOOL_NAMES } from './tool'

export { RssCore, RssError, PACKAGE }
export { sanitizeHtml, htmlToText, stripHtmlToText, safeUrl } from './sanitize'
export { parseFeedXml, parseOpml, buildOpml, normalizeFeedDate } from './feed'
export { emitAppEvent } from './events'

function toRemoteError(error: unknown, fallbackCode: string, fallbackMessage: string): RemoteError {
  if (error !== null && typeof error === 'object' && (error as { isDSHRemoteError?: unknown }).isDSHRemoteError === true) return error as RemoteError
  const message = error instanceof Error ? error.message : String(error ?? '')
  if (error instanceof RssError) return new RemoteError(error.code, message.length > 0 ? message : fallbackMessage)
  if (error instanceof FeedParseError) return new RemoteError(error.code, message.length > 0 ? message : fallbackMessage)
  if (error instanceof RssFetchError) return new RemoteError(error.code, message.length > 0 ? message : fallbackMessage)
  const rawCode = (error as { code?: unknown } | null | undefined)?.code
  const code = typeof rawCode === 'string' && rawCode.includes('/') ? rawCode : fallbackCode
  return new RemoteError(code, message.length > 0 ? message : fallbackMessage)
}

export class RssKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']
  private core: RssCore | undefined
  private readonly config: RssConfig
  private toolsRegistered: string[] = []

  constructor(ctx: Context, config: RssConfig = {}) {
    super(ctx, 'rss')
    this.config = config !== null && typeof config === 'object' ? config : {}
  }

  private get c(): RssCore {
    if (this.core === undefined) this.core = new RssCore(this.ctx as any, this.config)
    return this.core
  }

  async [Service.init](): Promise<void> {
    const ctx = this.ctx as any
    this.c
    ctx.effect(
      () => async () => {
        await this.c.dispose()
      },
      'kernel-rss.dispose'
    )
    this.c.startRefreshTimer()
    try {
      ctx.inject(['tools'], (toolCtx: any) => {
        try {
          if (!toolCtx.tools || typeof toolCtx.tools.register !== 'function') return
          const registered: string[] = []
          for (const tool of createRssTools(this.c)) {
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
              `kernel-rss.${tool.name}.dispose`
            )
          }
          this.toolsRegistered = registered
        } catch (error) {
          toolCtx.logger?.warn?.(`kernel-rss: cannot register tools: ${String((error as Error)?.message ?? error)}`)
        }
      })
    } catch (error) {
      ctx.logger?.warn?.(`kernel-rss: tools service injection failed: ${String((error as Error)?.message ?? error)}`)
    }
  }

  ping() {
    return { pong: true, namespace: 'rss', package: PACKAGE, stub: false, implemented: true, tools: this.toolsRegistered.filter(n => (RSS_TOOL_NAMES as readonly string[]).includes(n)) }
  }

  // ── feeds ───────────────────────────────────────────────────────────────────────────────────

  async listFeeds() {
    try {
      return await this.c.listFeeds()
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.listFeeds failed')
    }
  }

  async getFeed(id?: unknown) {
    try {
      return await this.c.getFeed(id)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.getFeed failed')
    }
  }

  async addFeed(input?: unknown, options?: unknown) {
    try {
      return await this.c.addFeed(input, options)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.addFeed failed')
    }
  }

  async updateFeed(id?: unknown, patch?: unknown) {
    try {
      return await this.c.updateFeed(id, patch)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.updateFeed failed')
    }
  }

  async removeFeed(id?: unknown, options?: unknown) {
    try {
      return await this.c.removeFeed(id, options)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.removeFeed failed')
    }
  }

  // ── fetching ────────────────────────────────────────────────────────────────────────────────

  async refresh(feedIds?: unknown, options?: unknown) {
    try {
      return await this.c.refresh(feedIds, options)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.refresh failed')
    }
  }

  async refreshFeed(id?: unknown, options?: unknown) {
    try {
      return await this.c.refreshFeedById(id, options)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.refreshFeed failed')
    }
  }

  async refreshDue() {
    try {
      return await this.c.refreshDue()
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.refreshDue failed')
    }
  }

  // ── items ───────────────────────────────────────────────────────────────────────────────────

  async listItems(options?: unknown) {
    try {
      return await this.c.listItems(options)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.listItems failed')
    }
  }

  async getItem(id?: unknown, options?: unknown) {
    try {
      return await this.c.getItem(id, options)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.getItem failed')
    }
  }

  async markRead(ids?: unknown, read?: unknown) {
    try {
      return await this.c.markRead(ids, read)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.markRead failed')
    }
  }

  async markAllRead(feedId?: unknown) {
    try {
      return await this.c.markAllRead(feedId)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.markAllRead failed')
    }
  }

  async toggleStar(id?: unknown) {
    try {
      return await this.c.toggleStar(id)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.toggleStar failed')
    }
  }

  async toggleReadLater(id?: unknown) {
    try {
      return await this.c.toggleReadLater(id)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.toggleReadLater failed')
    }
  }

  async setLabels(id?: unknown, labels?: unknown) {
    try {
      return await this.c.setLabels(id, labels)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.setLabels failed')
    }
  }

  async search(query?: unknown, options?: unknown) {
    try {
      return await this.c.search(query, options)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.search failed')
    }
  }

  // ── digests ─────────────────────────────────────────────────────────────────────────────────

  async digest(options?: unknown) {
    try {
      return await this.c.digest(options)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.digest failed')
    }
  }

  async digestList(options?: unknown) {
    try {
      return await this.c.digestList(options)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.digestList failed')
    }
  }

  async getDigest(id?: unknown) {
    try {
      return await this.c.getDigest(id)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.getDigest failed')
    }
  }

  async deleteDigest(id?: unknown) {
    try {
      return await this.c.deleteDigest(id)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.deleteDigest failed')
    }
  }

  // ── OPML / retention / stats ────────────────────────────────────────────────────────────────

  async importOpml(xml?: unknown, options?: unknown) {
    try {
      return await this.c.importOpml(xml, options)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.importOpml failed')
    }
  }

  async exportOpml() {
    try {
      return await this.c.exportOpml()
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.exportOpml failed')
    }
  }

  async stats() {
    try {
      return await this.c.stats()
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.stats failed')
    }
  }

  async setRetention(options?: unknown) {
    try {
      return await this.c.setRetention(options)
    } catch (error) {
      throw toRemoteError(error, 'rss/internal', 'rss.setRetention failed')
    }
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'listFeeds', invocation: { kind: 'direct' } },
      { method: 'getFeed', invocation: { kind: 'direct' } },
      { method: 'addFeed', invocation: { kind: 'direct' } },
      { method: 'updateFeed', invocation: { kind: 'direct' } },
      { method: 'removeFeed', invocation: { kind: 'direct' } },
      { method: 'refresh', invocation: { kind: 'direct' } },
      { method: 'refreshFeed', invocation: { kind: 'direct' } },
      { method: 'refreshDue', invocation: { kind: 'direct' } },
      { method: 'listItems', invocation: { kind: 'direct' } },
      { method: 'getItem', invocation: { kind: 'direct' } },
      { method: 'markRead', invocation: { kind: 'direct' } },
      { method: 'markAllRead', invocation: { kind: 'direct' } },
      { method: 'toggleStar', invocation: { kind: 'direct' } },
      { method: 'toggleReadLater', invocation: { kind: 'direct' } },
      { method: 'setLabels', invocation: { kind: 'direct' } },
      { method: 'search', invocation: { kind: 'direct' } },
      { method: 'digest', invocation: { kind: 'direct' } },
      { method: 'digestList', invocation: { kind: 'direct' } },
      { method: 'getDigest', invocation: { kind: 'direct' } },
      { method: 'deleteDigest', invocation: { kind: 'direct' } },
      { method: 'importOpml', invocation: { kind: 'direct' } },
      { method: 'exportOpml', invocation: { kind: 'direct' } },
      { method: 'stats', invocation: { kind: 'direct' } },
      { method: 'setRetention', invocation: { kind: 'direct' } },
    ])
  }
}

export default RssKernel

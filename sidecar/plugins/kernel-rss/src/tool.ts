/**
 * Agent tools for rss (04-waves §5 W6-D): `rss_list_feeds`, `rss_search`, `rss_read_item` — all read-only and
 * served from cached items (no network access from a tool call).
 */
import { defineTool } from '@deepseek-ai/dsh-tools'

export const RSS_TOOL_NAMES = ['rss_list_feeds', 'rss_search', 'rss_read_item'] as const

export interface RssToolDeps {
  listFeeds(): Promise<any>
  search(query: string, options?: unknown): Promise<any>
  getItem(id: string, options?: unknown): Promise<any>
}

function clip(text: unknown, max: number): string {
  const s = typeof text === 'string' ? text : ''
  return s.length <= max ? s : s.slice(0, max - 1) + '…'
}

export function createRssTools(deps: RssToolDeps): any[] {
  const listTool = defineTool({
    name: 'rss_list_feeds',
    host: 'independent',
    description: "List the user's RSS/Atom subscriptions (feed id, title, url, unread count, last fetch time and last error). Use it to find feed ids for rss_search.",
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          feeds: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                title: { type: 'string', required: true },
                url: { type: 'string', required: true },
                unreadCount: { type: 'integer', required: true },
                itemCount: { type: 'integer', required: true },
                enabled: { type: 'boolean', required: true },
                lastFetchedAt: { type: 'string' },
                lastError: { type: 'string' },
              },
            },
          },
          count: { type: 'integer', required: true },
        },
      },
      render: (_args: any, value: any) => [
        {
          type: 'text',
          text: value.count === 0 ? 'rss_list_feeds: no subscriptions.' : value.feeds.map((f: any) => `- [${f.id}] ${f.title} (${f.unreadCount}/${f.itemCount} unread) ${f.url}${f.lastError ? ` — last error: ${f.lastError}` : ''}`).join('\n'),
        },
      ],
    },
    async execute() {
      const listed = await deps.listFeeds()
      const feeds = (listed.feeds ?? []).map((f: any) => ({
        id: String(f.id),
        title: String(f.title ?? ''),
        url: String(f.url ?? ''),
        unreadCount: Number(f.unreadCount) || 0,
        itemCount: Number(f.itemCount) || 0,
        enabled: f.enabled !== false,
        ...(f.lastFetchedAt ? { lastFetchedAt: String(f.lastFetchedAt) } : {}),
        ...(f.lastError ? { lastError: String(f.lastError) } : {}),
      }))
      return { feeds, count: feeds.length }
    },
    presentCall: () => ({ card: 'generic', title: 'List RSS feeds', kind: 'read' }),
  })

  const searchTool = defineTool({
    name: 'rss_search',
    host: 'independent',
    description: "Search the user's cached RSS/Atom items by keywords (title, summary, cached full text, author). Returns matching item ids with snippets; pass an id to rss_read_item to read it. No network is used.",
    parameters: {
      query: { type: 'string', required: true, description: 'Keywords to look for (all terms must match).' },
      feedId: { type: 'string', description: 'Optional: restrict to one feed id.' },
      limit: { type: 'integer', description: 'Maximum number of results (default 10, max 50).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          results: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                feedId: { type: 'string', required: true },
                feedTitle: { type: 'string', required: true },
                title: { type: 'string', required: true },
                url: { type: 'string' },
                publishedAt: { type: 'string', required: true },
                snippet: { type: 'string', required: true },
              },
            },
          },
          count: { type: 'integer', required: true },
        },
      },
      render: (_args: any, value: any) => [
        {
          type: 'text',
          text: value.count === 0 ? 'rss_search: no matching items.' : value.results.map((r: any) => `- [${r.id}] ${r.title} (${r.feedTitle}, ${r.publishedAt})${r.url ? ` ${r.url}` : ''} — ${r.snippet}`).join('\n'),
        },
      ],
    },
    async execute(args: any) {
      const limit = Number.isFinite(args?.limit) ? Math.min(Math.max(Math.trunc(args.limit), 1), 50) : 10
      const options: Record<string, unknown> = { limit }
      if (typeof args?.feedId === 'string' && args.feedId !== '') options.feedId = args.feedId
      const found = await deps.search(args.query, options)
      const results = (found.results ?? []).map((r: any) => ({
        id: String(r.id),
        feedId: String(r.feedId),
        feedTitle: String(r.feedTitle ?? ''),
        title: String(r.title ?? ''),
        ...(r.url ? { url: String(r.url) } : {}),
        publishedAt: String(r.publishedAt ?? ''),
        snippet: String(r.snippet ?? ''),
      }))
      return { results, count: results.length }
    },
    presentCall: (args: any) => ({ card: 'generic', title: 'Search RSS', kind: 'search', rawInput: args?.query }),
  })

  const readTool = defineTool({
    name: 'rss_read_item',
    host: 'independent',
    description: "Read one cached RSS/Atom item by id (from rss_search or rss_list_feeds results): title, source, author, published time and cached plain text of the body (truncated). No network is used.",
    parameters: {
      id: { type: 'string', required: true, description: 'The item id to read.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          feedId: { type: 'string', required: true },
          feedTitle: { type: 'string', required: true },
          title: { type: 'string', required: true },
          url: { type: 'string' },
          author: { type: 'string' },
          publishedAt: { type: 'string', required: true },
          summaryText: { type: 'string', required: true },
          contentText: { type: 'string', required: true },
          labels: { type: 'array', required: true, items: { type: 'string' } },
          starred: { type: 'boolean', required: true },
          read: { type: 'boolean', required: true },
        },
      },
      render: (_args: any, value: any) => [
        {
          type: 'text',
          text: `# ${value.title} [${value.id}]\n来源：${value.feedTitle}${value.author ? ` · ${value.author}` : ''} · ${value.publishedAt}${value.url ? `\n${value.url}` : ''}\n\n${value.summaryText}\n\n${value.contentText}`,
        },
      ],
    },
    async execute(args: any) {
      const got = await deps.getItem(args.id, {})
      const item = got.item
      return {
        id: String(item.id),
        feedId: String(item.feedId),
        feedTitle: String(got.feed?.title ?? ''),
        title: String(item.title ?? ''),
        ...(item.url ? { url: String(item.url) } : {}),
        ...(item.author ? { author: String(item.author) } : {}),
        publishedAt: String(item.publishedAt ?? ''),
        summaryText: clip(item.summaryText, 1000),
        contentText: clip(item.contentText || item.summaryText, 8000),
        labels: Array.isArray(item.labels) ? item.labels.map(String) : [],
        starred: item.starred === true,
        read: item.read === true,
      }
    },
    presentCall: (args: any) => ({ card: 'generic', title: 'Read RSS item', kind: 'read', rawInput: args?.id }),
  })

  return [listTool, searchTool, readTool]
}

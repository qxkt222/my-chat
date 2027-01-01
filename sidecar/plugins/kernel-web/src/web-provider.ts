/**
 * DSH `ctx.web` search provider backed by the my-chat search aggregator.
 *
 * Registered as id `mychat`. With no `web.searchProvider` configured and no other usable provider
 * registered (the my-chat kernel bundles no DeepSeek search provider), `ctx.web.search()` selects this
 * single usable provider for the model-facing `web_search` tool (dsh-tool-web).
 */
import { WebError } from '@deepseek-ai/dsh-web'
import type { SearchWebService } from './service'

export const WEB_PROVIDER_ID = 'mychat'
export const WEB_PROVIDER_TITLE = 'my-chat 搜索聚合'

export interface WebSearchSource {
  url: string
  title?: string
  snippet?: string
}

export interface WebSearchProvider {
  id: string
  title: string
  description: string
  available(): boolean
  ready(llmProvider?: string): boolean
  search(request: { query?: unknown; maxResults?: unknown }, signal?: AbortSignal): Promise<{ sources: WebSearchSource[]; truncated: boolean }>
}

export function createWebSearchProvider(service: SearchWebService): WebSearchProvider {
  return {
    id: WEB_PROVIDER_ID,
    title: WEB_PROVIDER_TITLE,
    description: 'my-chat 搜索聚合（17 家服务商；设置存 mychat_settings search_*，密钥存 vault）',
    available: () => true,
    ready: () => true,
    async search(request, signal) {
      const query = typeof request?.query === 'string' ? request.query : ''
      const maxResults = typeof request?.maxResults === 'number' && Number.isFinite(request.maxResults) ? request.maxResults : undefined
      try {
        const result = (await service.search({ query, ...(maxResults !== undefined ? { maxResults } : {}) }, signal)) as {
          results: Array<{ title: string; url: string; snippet: string }>
          truncated: boolean
        }
        return {
          sources: result.results.map(item => ({
            url: item.url,
            ...(item.title.length > 0 ? { title: item.title } : {}),
            ...(item.snippet.length > 0 ? { snippet: item.snippet } : {}),
          })),
          truncated: result.truncated === true,
        }
      } catch (error) {
        throw new WebError(`my-chat web search failed: ${(error as Error)?.message ?? String(error)}`, 'WEB_PROVIDER_FAILED')
      }
    },
  }
}

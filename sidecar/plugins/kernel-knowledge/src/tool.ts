/**
 * `knowledge_search` agent tool (00-FREEZE R9 / C7): searches the user's knowledge bases and returns
 * attributed passages. Registered on the root tool registry by kernel-knowledge (presets that restrict
 * tools through `tool-registry-native` keep their own allow lists).
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { SearchResult } from './engine'

export const KNOWLEDGE_SEARCH_TOOL_NAME = 'knowledge_search'
export const TOOL_DESCRIPTION =
  "Search the user's my-chat knowledge bases (retrieval-augmented generation) for passages relevant to a query. " +
  'Returns the best-matching chunks with knowledge-base and file attribution. Use it when the user asks about ' +
  'documents they imported into their knowledge bases, or when their mounted knowledge bases may hold the answer.'

export interface KnowledgeSearchArgs {
  kbIds: string[]
  query: string
  mode?: string
  topK?: number
}

export interface KnowledgeSearchDeps {
  search(query: string, options: { kbIds?: string[]; mode?: string; topK?: number }): Promise<SearchResult[]>
}

/** DSH schema DSL (dsh-tools): implicit parameter map, explicit `required: true` per property, object nodes need `additionalProperties`. */
export function knowledgeSearchParameters(): Record<string, unknown> {
  return {
    kbIds: {
      type: 'array',
      required: true,
      description: 'Knowledge base ids to search (from the user\'s mounted/mounted-in-chat knowledge bases). An empty array searches every knowledge base.',
      items: { type: 'string', description: 'A knowledge base id.' },
    },
    query: { type: 'string', required: true, description: 'What to look for, phrased as a natural-language query.' },
    mode: { type: 'string', description: 'Retrieval mode: "hybrid" (default; BM25 + vector fused with RRF), "keyword" (BM25 only) or "vector" (cosine only).' },
    topK: { type: 'integer', description: 'Maximum number of passages to return (default 5, at most 20).' },
  }
}

export function knowledgeSearchOutputSchema(): Record<string, unknown> {
  return {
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
            chunk_id: { type: 'string', required: true },
            content: { type: 'string', required: true },
            score: { type: 'number', required: true },
            score_kind: { type: 'string', required: true },
            kb_id: { type: 'string', required: true },
            kb_name: { type: 'string', required: true },
            file_name: { type: 'string', required: true },
          },
        },
      },
    },
  }
}

/** Build the DSH tool definition (dsh-tools `defineTool`) backed by the given search function. */
export function createKnowledgeSearchTool(deps: KnowledgeSearchDeps): any {
  return defineTool({
    name: KNOWLEDGE_SEARCH_TOOL_NAME,
    description: TOOL_DESCRIPTION,
    parameters: knowledgeSearchParameters(),
    output: {
      schema: knowledgeSearchOutputSchema(),
      render: (_args: unknown, value: { results: SearchResult[] }) => {
        if (value.results.length === 0) return [{ type: 'text', text: 'knowledge_search: no matching passages.' }]
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args: KnowledgeSearchArgs) {
      const results = await deps.search(args.query, { kbIds: args.kbIds, mode: args.mode, topK: args.topK })
      return {
        results: results.map((r) => ({
          chunk_id: r.chunk_id,
          content: r.content,
          score: r.score,
          score_kind: r.score_kind,
          kb_id: r.kb_id,
          kb_name: r.kb_name,
          file_name: r.file_name,
        })),
      }
    },
  })
}

/**
 * Agent tools for `@mychat/kernel-gallery` (design 03 §4.7): `gallery_search` (tags / prompt / source /
 * caption) and `gallery_tag` (add tags to one asset).
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { GalleryCore } from './core'

export const GALLERY_TOOL_NAMES = ['gallery_search', 'gallery_tag'] as const

export function createGalleryTools(core: GalleryCore): any[] {
  const searchTool = defineTool({
    name: 'gallery_search',
    host: 'independent',
    description: "Search the user's image gallery by tag, caption, drawing prompt, source (draw/import/screenshot/avatar), album or favorite. Returns matching assets with ids and a short description.",
    parameters: {
      query: { type: 'string', description: 'Text to match against tags, captions and drawing prompts (may be empty when a filter is given).' },
      source: { type: 'string', description: 'Filter by origin: draw | import | screenshot | avatar.' },
      tag: { type: 'string', description: 'Keep only assets carrying this exact tag.' },
      albumId: { type: 'string', description: 'Keep only assets in this album id.' },
      limit: { type: 'integer', description: 'Maximum number of results (default 10, at most 50).' },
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
                source: { type: 'string', required: true },
                detail: { type: 'string', required: true },
                relPath: { type: 'string', required: true },
                createdAt: { type: 'string', required: true },
              },
            },
          },
          count: { type: 'integer', required: true },
        },
      },
      render: (_args: any, value: any) =>
        value.count === 0 ? [{ type: 'text', text: 'gallery_search: no matching images.' }] : [{ type: 'text', text: value.results.map((r: any) => `- [${r.source}] ${r.detail || r.id} (${r.id})`).join('\n') }],
    },
    execute: async (args: any) => core.toolSearch(args?.query, { source: args?.source, tag: args?.tag, albumId: args?.albumId, limit: args?.limit }),
    presentCall: (args: any) => ({ card: 'generic', title: 'Search gallery', kind: 'other', rawInput: args?.query ?? args?.tag ?? args?.source ?? '' }),
  })

  const tagTool = defineTool({
    name: 'gallery_tag',
    host: 'independent',
    description: "Add one or more tags to an image in the user's gallery (existing tags are kept).",
    parameters: {
      id: { type: 'string', required: true, description: 'Asset id from gallery_search.' },
      tags: { type: 'array', required: true, items: { type: 'string', description: 'A tag (short word or phrase).' }, description: 'Tags to add.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          tags: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args: any, value: any) => [{ type: 'text', text: `gallery_tag ${value.id}: ${value.tags.join(', ')}` }],
    },
    execute: async (args: any) => core.toolTag(args?.id, args?.tags),
    presentCall: (args: any) => ({ card: 'generic', title: 'Tag image', kind: 'other', rawInput: `${args?.id ?? ''}: ${Array.isArray(args?.tags) ? args.tags.join(', ') : ''}` }),
  })

  return [searchTool, tagTool]
}

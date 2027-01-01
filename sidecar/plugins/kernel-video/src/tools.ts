/**
 * Agent tools for `@mychat/kernel-video` (design 03 §4.6): `video_search`, `video_play`.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { VideoCore } from './core'

export const VIDEO_TOOL_NAMES = ['video_search', 'video_play'] as const

export function createVideoTools(core: VideoCore): any[] {
  const searchTool = defineTool({
    name: 'video_search',
    host: 'independent',
    description: "Search the user's local video library by title or tag. Returns matching videos with ids, watch state and resume position.",
    parameters: {
      query: { type: 'string', required: true, description: 'What to look for (video title or tag).' },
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
                title: { type: 'string', required: true },
                detail: { type: 'string', required: true },
                path: { type: 'string', required: true },
                durationMs: { type: 'number', required: true },
              },
            },
          },
          count: { type: 'integer', required: true },
        },
      },
      render: (_args: any, value: any) =>
        value.count === 0 ? [{ type: 'text', text: 'video_search: no matching videos.' }] : [{ type: 'text', text: value.results.map((r: any) => `- ${r.title} (${r.detail}) [${r.id}]`).join('\n') }],
    },
    execute: async (args: any) => core.toolSearch(args?.query, args?.limit),
    presentCall: (args: any) => ({ card: 'generic', title: 'Search videos', kind: 'other', rawInput: args?.query }),
  })

  const playTool = defineTool({
    name: 'video_play',
    host: 'independent',
    description: 'Open a local video in the my-chat player by id, title or title fragment. Resumes from the remembered position when available.',
    parameters: {
      query: { type: 'string', required: true, description: 'Video id, title, or a fragment of the title/tags.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          found: { type: 'boolean', required: true },
          id: { type: 'string', required: true },
          title: { type: 'string', required: true },
          path: { type: 'string', required: true },
          resumePositionMs: { type: 'number', required: true },
          watched: { type: 'boolean', required: true },
        },
      },
      render: (_args: any, value: any) => [{ type: 'text', text: value.found ? `Playing ${value.title}${value.resumePositionMs > 0 ? ` from ${Math.round(value.resumePositionMs / 1000)}s` : ''}` : 'video_play: no matching video.' }],
    },
    execute: async (args: any) => core.toolPlay(args?.query),
    presentCall: (args: any) => ({ card: 'generic', title: 'Play video', kind: 'other', rawInput: args?.query }),
  })

  return [searchTool, playTool]
}

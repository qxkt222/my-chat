/**
 * Agent tools for `@mychat/kernel-music` (design 03 §4.5): `music_search`, `music_play`, `music_control`.
 * Registered on the root tool registry; all logic lives in MusicCore so unit tests drive it directly.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { MusicCore } from './core'

export const MUSIC_TOOL_NAMES = ['music_search', 'music_play', 'music_control'] as const

function searchItemsSchema(): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      kind: { type: 'string', required: true, description: '"track" or "episode".' },
      id: { type: 'string', required: true },
      title: { type: 'string', required: true },
      detail: { type: 'string', required: true, description: 'Artist — album for tracks, show title for episodes.' },
      path: { type: 'string', required: true, description: 'Absolute file path (tracks) or audio URL (episodes).' },
      durationMs: { type: 'number', required: true },
    },
  }
}

export function createMusicTools(core: MusicCore): any[] {
  const searchTool = defineTool({
    name: 'music_search',
    host: 'independent',
    description: "Search the user's local music library (tracks by title/artist/album) and podcast episodes by title/show. Returns matching items with ids.",
    parameters: {
      query: { type: 'string', required: true, description: 'What to look for (song title, artist, album, podcast or episode name).' },
      limit: { type: 'integer', description: 'Maximum number of results (default 10, at most 50).' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { results: { type: 'array', required: true, items: searchItemsSchema() }, count: { type: 'integer', required: true } } },
      render: (_args: any, value: any) =>
        value.count === 0
          ? [{ type: 'text', text: 'music_search: no matching music or podcast episodes.' }]
          : [{ type: 'text', text: value.results.map((r: any) => `- [${r.kind}] ${r.title}${r.detail ? ` — ${r.detail}` : ''} (${r.id})`).join('\n') }],
    },
    execute: async (args: any) => core.toolSearch(args?.query, args?.limit),
    presentCall: (args: any) => ({ card: 'generic', title: 'Search music', kind: 'other', rawInput: args?.query }),
  })

  const playTool = defineTool({
    name: 'music_play',
    host: 'independent',
    description: "Start playing music or a podcast episode in the my-chat player. Queues the whole album (tracks) or show (episodes) starting at the best match for the query.",
    parameters: {
      query: { type: 'string', required: true, description: 'Song title, artist, album or podcast/episode name to play.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          playing: { type: 'boolean', required: true },
          reason: { type: 'string', required: true, description: 'Empty when playing; "no-match" when nothing matched.' },
          title: { type: 'string', required: true },
          queueLength: { type: 'integer', required: true },
        },
      },
      render: (_args: any, value: any) => [{ type: 'text', text: value.playing ? `Now playing: ${value.title} (queue of ${value.queueLength})` : `music_play: no match (${value.reason})` }],
    },
    execute: async (args: any) => {
      const result = await core.toolPlay(args?.query)
      return { playing: result.playing === true, reason: result.playing === true ? '' : String(result.reason ?? 'no-match'), title: result.title ?? '', queueLength: result.queueLength ?? 0 }
    },
    presentCall: (args: any) => ({ card: 'generic', title: 'Play music', kind: 'other', rawInput: args?.query }),
  })

  const controlTool = defineTool({
    name: 'music_control',
    host: 'independent',
    description: 'Control the my-chat music player: play, pause, toggle, stop, next, prev, seek (value = milliseconds), volume (value = 0..1) or mode (value = order|shuffle|repeat-all|repeat-one).',
    parameters: {
      action: { type: 'string', required: true, description: 'play | pause | toggle | stop | next | prev | seek | volume | mode' },
      value: { type: 'string', description: 'Numeric string for seek/volume, or the mode name for mode.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          action: { type: 'string', required: true },
          paused: { type: 'boolean', required: true },
          mode: { type: 'string', required: true },
          positionMs: { type: 'number', required: true },
          volume: { type: 'number', required: true },
        },
      },
      render: (_args: any, value: any) => [{ type: 'text', text: `music_control ${value.action}: ${value.ok ? 'ok' : 'no-op'} (mode=${value.mode}, paused=${value.paused}, positionMs=${value.positionMs}, volume=${value.volume})` }],
    },
    execute: async (args: any) => {
      const result = await core.toolControl(args?.action, args?.value)
      const s = result.playerState
      return { ok: result.ok, action: result.action, paused: s.paused, mode: s.mode, positionMs: s.positionMs, volume: s.volume }
    },
    presentCall: (args: any) => ({ card: 'generic', title: 'Control music', kind: 'other', rawInput: `${args?.action ?? ''} ${args?.value ?? ''}`.trim() }),
  })

  return [searchTool, playTool, controlTool]
}

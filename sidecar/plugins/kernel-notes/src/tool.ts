/**
 * Agent tools for notes (04-waves §5 W6-D): `note_search`, `note_read`, `note_list`, `note_write`, `note_append`.
 * Registered on the root tool registry by kernel-notes; write tools pass through DSH's `tools/pre-execute`
 * approval policy like every other tool (read-only ones are allowed by default presets, writes follow the
 * session permission preset).
 */
import { defineTool } from '@deepseek-ai/dsh-tools'

export const NOTE_TOOL_NAMES = ['note_search', 'note_read', 'note_list', 'note_write', 'note_append'] as const

export interface NotesToolDeps {
  search(query: string, options?: unknown): Promise<any>
  get(id: string): Promise<any>
  list(options?: unknown): Promise<any>
  create(input: unknown): Promise<any>
  update(id: string, patch: unknown): Promise<any>
  append(noteId: string, text: string, options?: unknown): Promise<any>
}

const str = (description: string, required = false): Record<string, unknown> => (required ? { type: 'string', required: true, description } : { type: 'string', description })
const strArray = (description: string): Record<string, unknown> => ({ type: 'array', items: { type: 'string' }, description })
const int = (description: string): Record<string, unknown> => ({ type: 'integer', description })

function compactNote(note: any) {
  return {
    id: String(note.id),
    title: String(note.title ?? ''),
    folderId: note.folderId === null || note.folderId === undefined ? null : String(note.folderId),
    tags: Array.isArray(note.tags) ? note.tags.map(String) : [],
    updatedAt: String(note.updatedAt ?? ''),
  }
}

export function createNotesTools(deps: NotesToolDeps): any[] {
  const searchTool = defineTool({
    name: 'note_search',
    host: 'independent',
    description:
      "Full-text search the user's local my-chat notes (title, tags and Markdown body) and return matching note ids with highlighted snippets. Use it before reading a note when the user asks about something they wrote down.",
    parameters: {
      query: str('Keywords or a phrase to look for (Chinese text matches by character bigrams, English by words).', true),
      folderId: str('Optional: restrict to notes directly inside this folder id.'),
      tag: str('Optional: restrict to notes carrying this exact tag.'),
      limit: int('Maximum number of results to return (default 8, max 50).'),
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
                folderId: { type: 'string' },
                updatedAt: { type: 'string', required: true },
                score: { type: 'number', required: true },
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
          text: value.count === 0 ? 'note_search: no matching notes.' : value.results.map((r: any) => `- [${r.id}] ${r.title} — ${r.snippet}`).join('\n'),
        },
      ],
    },
    async execute(args: any) {
      const limit = Number.isFinite(args?.limit) ? Math.min(Math.max(Math.trunc(args.limit), 1), 50) : 8
      const options: Record<string, unknown> = { limit }
      if (typeof args?.folderId === 'string' && args.folderId !== '') options.folderId = args.folderId
      if (typeof args?.tag === 'string' && args.tag !== '') options.tag = args.tag
      const found = await deps.search(args.query, options)
      const results = (found.results ?? []).map((r: any) => ({ id: r.id, title: r.title, folderId: r.folderId ?? undefined, updatedAt: r.updatedAt, score: r.score, snippet: r.snippet }))
      return { results, count: results.length }
    },
    presentCall: (args: any) => ({ card: 'generic', title: 'Search notes', kind: 'search', rawInput: args?.query }),
  })

  const readTool = defineTool({
    name: 'note_read',
    host: 'independent',
    description: "Read one my-chat note by id: returns the Markdown body, tags, outgoing [[wikilinks]] and backlinks. Use after note_search or note_list.",
    parameters: {
      id: str('The note id (from note_search / note_list).', true),
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          title: { type: 'string', required: true },
          contentMd: { type: 'string', required: true },
          tags: { type: 'array', required: true, items: { type: 'string' } },
          backlinks: { type: 'array', required: true, items: { type: 'object', additionalProperties: true, properties: { id: { type: 'string', required: true }, title: { type: 'string' } } } },
        },
      },
      render: (_args: any, value: any) => {
        const back = value.backlinks.length > 0 ? `\n\nBacklinks: ${value.backlinks.map((b: any) => `${b.title} (${b.id})`).join(', ')}` : ''
        return [{ type: 'text', text: `# ${value.title} [${value.id}]\n\n${value.contentMd}${back}` }]
      },
    },
    async execute(args: any) {
      const got = await deps.get(args.id)
      const note = got.note
      return {
        id: String(note.id),
        title: String(note.title ?? ''),
        contentMd: String(note.contentMd ?? ''),
        tags: Array.isArray(note.tags) ? note.tags.map(String) : [],
        backlinks: (got.backlinks ?? []).map((b: any) => ({ id: String(b.id), title: String(b.title ?? '') })),
      }
    },
    presentCall: (args: any) => ({ card: 'generic', title: 'Read note', kind: 'read', rawInput: args?.id }),
  })

  const listTool = defineTool({
    name: 'note_list',
    host: 'independent',
    description: "List the user's my-chat notes (newest/pinned first) with ids, titles, folders, tags and short excerpts. Use it to discover notes before reading or appending.",
    parameters: {
      folderId: str('Optional: only notes directly inside this folder id.'),
      tag: str('Optional: only notes carrying this exact tag.'),
      limit: int('Maximum number of notes to return (default 30, max 200).'),
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          notes: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                title: { type: 'string', required: true },
                folderId: { type: 'string' },
                tags: { type: 'array', required: true, items: { type: 'string' } },
                updatedAt: { type: 'string', required: true },
                excerpt: { type: 'string', required: true },
              },
            },
          },
          count: { type: 'integer', required: true },
        },
      },
      render: (_args: any, value: any) => [
        {
          type: 'text',
          text: value.count === 0 ? 'note_list: no notes.' : value.notes.map((n: any) => `- [${n.id}] ${n.title}${n.tags.length ? ` (${n.tags.join(', ')})` : ''} — ${n.excerpt}`).join('\n'),
        },
      ],
    },
    async execute(args: any) {
      const limit = Number.isFinite(args?.limit) ? Math.min(Math.max(Math.trunc(args.limit), 1), 200) : 30
      const options: Record<string, unknown> = {}
      if (typeof args?.folderId === 'string' && args.folderId !== '') options.folderId = args.folderId
      if (typeof args?.tag === 'string' && args.tag !== '') options.tag = args.tag
      const listed = await deps.list(options)
      const notes = (listed.notes ?? []).slice(0, limit).map((n: any) => ({
        id: n.id,
        title: n.title,
        folderId: n.folderId ?? undefined,
        tags: n.tags,
        updatedAt: n.updatedAt,
        excerpt: n.excerpt,
      }))
      return { notes, count: notes.length }
    },
    presentCall: () => ({ card: 'generic', title: 'List notes', kind: 'read' }),
  })

  const writeTool = defineTool({
    name: 'note_write',
    host: 'independent',
    description:
      "Create a new my-chat note or overwrite an existing one. Without `id` a new note is created (title + Markdown content); with `id` the existing note's title/body (and optionally folder/tags) is replaced and a revision is kept.",
    parameters: {
      title: str('Note title.', true),
      contentMd: str('Full Markdown body of the note.', true),
      id: str('Existing note id to update; omit to create a new note.'),
      folderId: str('Optional folder id (new notes: where to place; updates: move to this folder).'),
      tags: strArray('Optional full tag list for the note.'),
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          title: { type: 'string', required: true },
          created: { type: 'boolean', required: true },
          folderId: { type: 'string' },
          updatedAt: { type: 'string', required: true },
        },
      },
      render: (_args: any, value: any) => [{ type: 'text', text: `${value.created ? 'Created' : 'Updated'} note ${value.id}: ${value.title}` }],
    },
    async execute(args: any) {
      let saved: any
      let created: boolean
      if (typeof args?.id === 'string' && args.id.trim() !== '') {
        const patch: Record<string, unknown> = { title: args.title, contentMd: args.contentMd }
        if (typeof args.folderId === 'string' && args.folderId !== '') patch.folderId = args.folderId
        if (Array.isArray(args.tags)) patch.tags = args.tags
        saved = await deps.update(args.id.trim(), patch)
        created = false
      } else {
        const input: Record<string, unknown> = { title: args.title, contentMd: args.contentMd }
        if (typeof args.folderId === 'string' && args.folderId !== '') input.folderId = args.folderId
        if (Array.isArray(args.tags)) input.tags = args.tags
        saved = await deps.create(input)
        created = true
      }
      const note = saved.note
      return {
        id: String(note.id),
        title: String(note.title ?? ''),
        created,
        ...(note.folderId ? { folderId: String(note.folderId) } : {}),
        updatedAt: String(note.updatedAt ?? ''),
      }
    },
    presentCall: (args: any) => ({ card: 'generic', title: 'Write note', kind: 'write', rawInput: args?.title }),
  })

  const appendTool = defineTool({
    name: 'note_append',
    host: 'independent',
    description: "Append a Markdown block to the end of an existing my-chat note (by id). The note must exist; a revision is kept so the append can be undone.",
    parameters: {
      id: str('The existing note id to append to.', true),
      text: str('Markdown text to append (a blank line separates it from the existing body).', true),
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          title: { type: 'string', required: true },
          size: { type: 'integer', required: true },
          updatedAt: { type: 'string', required: true },
        },
      },
      render: (_args: any, value: any) => [{ type: 'text', text: `Appended to note ${value.id}: ${value.title} (${value.size} chars)` }],
    },
    async execute(args: any) {
      const saved = await deps.append(args.id, args.text, { create: false })
      return { id: String(saved.note.id), title: String(saved.note.title ?? ''), size: String(saved.note.contentMd ?? '').length, updatedAt: String(saved.note.updatedAt ?? '') }
    },
    presentCall: (args: any) => ({ card: 'generic', title: 'Append to note', kind: 'write', rawInput: args?.id }),
  })

  return [searchTool, readTool, listTool, writeTool, appendTool]
}

export { compactNote }

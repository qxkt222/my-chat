/**
 * The 16 migration storage domains (00-FREEZE §5.1 A / 02 §4): all `mychat_` prefixed, `version: 1`, `.passthrough()` so unknown old fields survive a round trip; schemas double as zod validation on open/write.
 */
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

const globalV1 = z.object({ schemaVersion: z.literal(1) }).passthrough()
const initialV1 = { schemaVersion: 1 as const }

const embeddingSchema = z
  .object({
    encoding: z.literal('f32le-b64'),
    dim: z.number(),
    provider: z.string(),
    data: z.string(),
  })
  .passthrough()

// ── 1. mychat_meta (single, global only) ───────────────────────────────────
export const metaSpec = defineDomain({
  name: 'mychat_meta',
  version: 1,
  tables: {},
  global: {
    schema: z
      .object({
        schemaVersion: z.literal(1),
        createdAt: z.string(),
        source: z
          .object({
            app: z.string(),
            version: z.string(),
            sledSchema: z.number().nullable(),
            appMode: z.string().nullable(),
          })
          .passthrough(),
        migrationRunId: z.string(),
        completedAt: z.string().optional(),
        counts: z.record(z.string(), z.object({ src: z.number(), dst: z.number() }).passthrough()),
        retiredModules: z.array(z.string()),
      })
      .passthrough(),
    initial: {
      schemaVersion: 1 as const,
      createdAt: '1970-01-01T00:00:00.000Z',
      source: { app: 'my-chat', version: '0.5.0', sledSchema: null, appMode: null },
      migrationRunId: '',
      counts: {},
      retiredModules: [],
    },
  },
})

// ── 2. mychat_settings (single) ────────────────────────────────────────────
const settingValueSchema = z.union([
  z.object({ kind: z.literal('plain'), value: z.string() }).passthrough(),
  z.object({ kind: z.literal('secret'), ref: z.string(), present: z.boolean(), locked: z.boolean().optional() }).passthrough(),
  z.object({ kind: z.literal('moved'), to: z.string() }).passthrough(),
])
export const settingsSpec = defineDomain({
  name: 'mychat_settings',
  version: 1,
  tables: { settings: domainTable(settingValueSchema) },
  global: { schema: globalV1, initial: initialV1 },
})

// ── 3. mychat_models (single) ──────────────────────────────────────────────
const routeSchema = z
  .object({
    api: z.string().nullable(),
    baseURL: z.string().nullable(),
    models: z.array(z.object({ id: z.string() }).passthrough()),
    compat: z.record(z.string(), z.any()).optional(),
    reasoningEffort: z.string().optional(),
  })
  .passthrough()
const modelRecordSchema = z
  .object({
    id: z.string(),
    legacyName: z.string(),
    displayName: z.string(),
    provider: z.string(),
    api_url: z.string(),
    model: z.string(),
    bridge: z.enum(['pi-ai-route', 'needs-review', 'legacy-only']),
    route: routeSchema.nullable(),
    credentialRef: z.string().nullable(),
    credentialState: z.enum(['ok', 'locked', 'none']),
    params: z.record(z.string(), z.any()).nullable(),
    paramMapping: z
      .object({
        temperature: z.number().optional(),
        maxTokens: z.number().optional(),
        stop: z.array(z.string()).optional(),
      })
      .passthrough(),
    legacyUnmappedParams: z.array(z.string()),
    createdAt: z.string().nullable(),
    updatedAt: z.string().nullable(),
  })
  .passthrough()
const legacyAdapterSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    mode: z.string(),
    api_url: z.string(),
    needsReview: z.boolean(),
    credentialRef: z.string().nullable(),
    template: z.record(z.string(), z.any()),
    createdAt: z.string().nullable(),
    updatedAt: z.string().nullable(),
  })
  .passthrough()
export const modelsSpec = defineDomain({
  name: 'mychat_models',
  version: 1,
  tables: {
    models: domainTable(modelRecordSchema),
    legacy_adapters: domainTable(legacyAdapterSchema),
    // 0.6.0 runtime tables owned by @mychat/kernel-providers (W5-A) in the SAME domain (00-FREEZE §5.1 #3):
    // routes / defaults / auxiliary / runtime. They carry no migration source data, so the migrate CLI
    // never writes them — but they MUST be declared here: the single-layout storage backend only keeps
    // the tables a spec declares, so a forced re-run opening + writing mychat_models would otherwise
    // drop these tables. Loose schemas accept exactly what kernel-providers stores.
    routes: domainTable(z.any()),
    defaults: domainTable(z.any()),
    auxiliary: domainTable(z.any()),
    runtime: domainTable(z.any()),
  },
  global: { schema: globalV1, initial: initialV1 },
})

// ── 4. mychat_chat (per-record) ────────────────────────────────────────────
const chatConversationSchema = z
  .object({
    id: z.string(),
    legacyId: z.string(),
    kind: z.literal('work'),
    title: z.string(),
    workMode: z.string(),
    modelName: z.string(),
    characterId: z.string(),
    personaId: z.string(),
    lorebookIds: z.array(z.string()).optional(),
    summary: z.string(),
    summaryMsgCount: z.number(),
    createdAt: z.string(),
    updatedAt: z.string(),
    pinned: z.boolean(),
    archived: z.boolean(),
    project: z.string().nullable(),
    messageCount: z.number(),
    agentPreset: z.string(),
    legacy: z.record(z.string(), z.any()),
  })
  .passthrough()
export const chatSpec = defineDomain({
  name: 'mychat_chat',
  version: 1,
  layout: 'per-record',
  tables: {
    conversations: domainTable(chatConversationSchema),
    projects: domainTable(z.object({ name: z.string(), order: z.number() }).passthrough()),
    bookmarks: domainTable(z.object({ sessionId: z.string(), bookmarked: z.literal(true) }).passthrough()),
    conv_kb: domainTable(z.object({ kbIds: z.array(z.string()) }).passthrough()),
    quick_replies: domainTable(z.object({ id: z.string() }).passthrough()),
    prompt_chains: domainTable(z.object({ id: z.string() }).passthrough()),
  },
  global: {
    schema: z
      .object({
        schemaVersion: z.literal(1),
        active: z.object({ work: z.string().nullable(), chat: z.string().nullable() }).passthrough(),
        pinnedOrder: z.array(z.string()),
        archivedOrder: z.array(z.string()),
        updatedAt: z.string().nullable(),
      })
      .passthrough(),
    initial: { schemaVersion: 1 as const, active: { work: null, chat: null }, pinnedOrder: [], archivedOrder: [], updatedAt: null },
  },
})

// ── 5. mychat_knowledge (per-record) ───────────────────────────────────────
const knowledgeBaseSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    createdAt: z.string(),
    meta: z
      .object({
        source_type: z.string().optional(),
        verified: z.boolean().optional(),
        source_url: z.string().optional(),
      })
      .passthrough()
      .optional(),
    dirName: z.string().optional(),
    source: z.enum(['sled', 'dir-only']).optional(),
  })
  .passthrough()
const knowledgeDocumentSchema = z
  .object({
    id: z.string(),
    kbId: z.string(),
    filename: z.string(),
    content: z.string(),
    contentSha256: z.string(),
    bytes: z.number(),
    source: z.enum(['disk', 'sled', 'both']),
    blobRef: z.object({ attachmentId: z.string(), name: z.string(), bytes: z.number() }).passthrough().optional(),
    legacyFileId: z.string().optional(),
    legacyContentSha256: z.string().nullable().optional(),
    legacyContentMatch: z.boolean().optional(),
  })
  .passthrough()
const knowledgeChunkSchema = z
  .object({
    id: z.string(),
    kbId: z.string(),
    fileId: z.string(),
    chunkIndex: z.number(),
    content: z.string(),
    embedding: embeddingSchema.optional(),
    metadataJson: z.string(),
  })
  .passthrough()
export const knowledgeSpec = defineDomain({
  name: 'mychat_knowledge',
  version: 1,
  layout: 'per-record',
  tables: {
    bases: domainTable(knowledgeBaseSchema),
    documents: domainTable(knowledgeDocumentSchema),
    chunks: domainTable(knowledgeChunkSchema),
  },
  global: { schema: globalV1, initial: initialV1 },
})

// ── 6. mychat_memory (per-record) ──────────────────────────────────────────
export const memorySpec = defineDomain({
  name: 'mychat_memory',
  version: 1,
  layout: 'per-record',
  tables: {
    memories: domainTable(
      z
        .object({
          id: z.string(),
          content: z.string(),
          tags: z.array(z.string()),
          tagsRaw: z.string().optional(),
          enabled: z.boolean(),
          createdAt: z.string(),
          updatedAt: z.string(),
          weight: z.number(),
          embedding: embeddingSchema.optional(),
        })
        .passthrough(),
    ),
  },
  global: { schema: globalV1, initial: initialV1 },
})

// ── 7. mychat_skills (single) ──────────────────────────────────────────────
export const skillsSpec = defineDomain({
  name: 'mychat_skills',
  version: 1,
  tables: {
    skills: domainTable(
      z
        .object({
          id: z.string(),
          name: z.string(),
          slug: z.string(),
          description: z.string(),
          systemPrompt: z.string(),
          model: z.string(),
          temperature: z.number().nullable(),
          category: z.string(),
          tags: z.array(z.string()),
          tagsRaw: z.string().optional(),
          tools: z.array(z.string()),
          toolsRaw: z.string().optional(),
          memoryTags: z.array(z.string()),
          memoryTagsRaw: z.string().optional(),
          liteEnabled: z.boolean(),
          createdAt: z.string(),
          updatedAt: z.string(),
          dshSkillFile: z.string(),
          legacy: z.record(z.string(), z.any()),
        })
        .passthrough(),
    ),
  },
  global: { schema: globalV1, initial: initialV1 },
})

// ── 8. mychat_mcp (single) ─────────────────────────────────────────────────
export const mcpSpec = defineDomain({
  name: 'mychat_mcp',
  version: 1,
  tables: {
    servers: domainTable(
      z
        .object({
          id: z.string(),
          name: z.string(),
          serverName: z.string(),
          transport: z.literal('stdio'),
          command: z.string(),
          args: z.array(z.string()),
          env: z.record(z.string(), z.string()),
          enabled: z.boolean(),
          createdAt: z.string().nullable(),
          legacy: z.record(z.string(), z.any()).optional(),
        })
        .passthrough(),
    ),
    policies: domainTable(
      z
        .object({
          serverId: z.string(),
          tool: z.string(),
          action: z.enum(['allow', 'ask', 'deny']),
          legacyKey: z.string().optional(),
        })
        .passthrough(),
    ),
    grants: domainTable(
      z.object({ serverId: z.string(), tool: z.string(), expiresAt: z.number() }).passthrough(),
    ),
    audit: domainTable(
      z
        .object({
          ts: z.number(),
          serverId: z.string(),
          serverName: z.string(),
          tool: z.string(),
          argsPreview: z.string(),
          ok: z.boolean(),
        })
        .passthrough(),
    ),
    lite_tools: domainTable(z.object({ serverId: z.string(), tool: z.string(), on: z.boolean() }).passthrough()),
  },
  global: {
    schema: z.object({ schemaVersion: z.literal(1), route: z.literal('dsh-mcp-client') }).passthrough(),
    initial: { schemaVersion: 1 as const, route: 'dsh-mcp-client' as const },
  },
})

// ── 9. mychat_teams (single) ───────────────────────────────────────────────
export const teamsSpec = defineDomain({
  name: 'mychat_teams',
  version: 1,
  tables: {
    teams: domainTable(z.object({ id: z.string() }).passthrough()),
    messages: domainTable(
      z
        .object({
          teamId: z.string(),
          seq: z.number(),
          role: z.string(),
          content: z.string(),
          createdAt: z.string(),
        })
        .passthrough(),
    ),
  },
  global: { schema: globalV1, initial: initialV1 },
})

// ── 10. mychat_draw (single) ───────────────────────────────────────────────
export const drawSpec = defineDomain({
  name: 'mychat_draw',
  version: 1,
  tables: {
    history: domainTable(
      z
        .object({
          id: z.string(),
          prompt: z.string(),
          imageFile: z.string().nullable(),
          legacyImagePath: z.string(),
          createdAt: z.string(),
        })
        .passthrough(),
    ),
  },
  global: { schema: globalV1, initial: initialV1 },
})

// ── 11. mychat_tavern (per-record) ─────────────────────────────────────────
export const tavernSpec = defineDomain({
  name: 'mychat_tavern',
  version: 1,
  layout: 'per-record',
  tables: {
    conversations: domainTable(z.object({ id: z.string() }).passthrough()),
    lorebooks: domainTable(z.object({ id: z.string() }).passthrough()),
    personas: domainTable(z.object({ id: z.string() }).passthrough()),
  },
  global: {
    schema: z
      .object({
        schemaVersion: z.literal(1),
        activePersonaId: z.string().nullable(),
        enabledLorebookIds: z.array(z.string()),
        globalLorebook: z.record(z.string(), z.any()).nullable(),
      })
      .passthrough(),
    initial: { schemaVersion: 1 as const, activePersonaId: null, enabledLorebookIds: [], globalLorebook: null },
  },
})

// ── 12. mychat_sim (per-record) ────────────────────────────────────────────
export const simSpec = defineDomain({
  name: 'mychat_sim',
  version: 1,
  layout: 'per-record',
  tables: {
    conversations: domainTable(z.object({ id: z.string() }).passthrough()),
  },
  global: {
    schema: z.object({ schemaVersion: z.literal(1), defaults: z.record(z.string(), z.any()).nullable() }).passthrough(),
    initial: { schemaVersion: 1 as const, defaults: null },
  },
})

// ── 13. mychat_games (single) ──────────────────────────────────────────────
export const gamesSpec = defineDomain({
  name: 'mychat_games',
  version: 1,
  tables: {
    scores: domainTable(z.object({ best: z.number(), plays: z.number(), updatedAt: z.number() }).passthrough()),
    saves: domainTable(z.object({ state: z.any() }).passthrough()),
    keybinds: domainTable(z.object({ binds: z.record(z.string(), z.array(z.string())) }).passthrough()),
  },
  global: {
    schema: z.object({ schemaVersion: z.literal(1), windowMode: z.string().nullable() }).passthrough(),
    initial: { schemaVersion: 1 as const, windowMode: null },
  },
})

// ── 14. mychat_plugins (single) ────────────────────────────────────────────
export const pluginsSpec = defineDomain({
  name: 'mychat_plugins',
  version: 1,
  tables: {
    plugins: domainTable(
      // Shared with @mychat/kernel-plugins (W6-C): migrated rows are source:'user-v2' with the full shape
      // below, but 0.6.0 runtime rows (e.g. source:'v3', or a v3 install's own fields) live in the same
      // table. Loose schema: only id/source are typed (both optional), every other field — whatever its
      // name or shape — passes through untouched so runtime rows never fail validation on open/verify
      // and are written back verbatim by single-layout rewrites.
      z
        .object({
          id: z.string().optional(),
          source: z.string().optional(),
        })
        .passthrough(),
    ),
    legacy_v1: domainTable(
      z
        .object({
          id: z.string(),
          enabled: z.boolean(),
          record: z.record(z.string(), z.any()).nullable(),
          builtin: z.boolean(),
        })
        .passthrough(),
    ),
    kv: domainTable(
      z
        .object({
          pluginId: z.string(),
          key: z.string(),
          ns: z.enum(['storage', 'settings']),
          value: z.string(),
        })
        .passthrough(),
    ),
  },
  global: { schema: globalV1, initial: initialV1 },
})

// ── 15. mychat_prefs (single) ──────────────────────────────────────────────
export const prefsSpec = defineDomain({
  name: 'mychat_prefs',
  version: 1,
  tables: {
    prefs: domainTable(z.object({ key: z.string(), value: z.string(), used: z.boolean() }).passthrough()),
  },
  global: { schema: globalV1, initial: initialV1 },
})

// ── 16. mychat_legacy (per-record raw archive) ─────────────────────────────
export const LEGACY_NAMESPACES = [
  'sled',
  'ls',
  'report',
  'protection',
  'plugin_mode',
  'app_mode',
  'character',
  'tavern_file',
  'sim_file',
  'adapter',
  'lorebook_file',
  'misc',
] as const
export const legacySpec = defineDomain({
  name: 'mychat_legacy',
  version: 1,
  layout: 'per-record',
  tables: {
    records: domainTable(
      z
        .object({
          ns: z.enum(LEGACY_NAMESPACES),
          key: z.string(),
          encoding: z.enum(['utf8', 'json', 'base64']),
          value: z.string(),
          sha256: z.string(),
        })
        .passthrough(),
    ),
  },
  global: { schema: globalV1, initial: initialV1 },
})

export const MIGRATION_DOMAINS = {
  mychat_meta: metaSpec,
  mychat_settings: settingsSpec,
  mychat_models: modelsSpec,
  mychat_chat: chatSpec,
  mychat_knowledge: knowledgeSpec,
  mychat_memory: memorySpec,
  mychat_skills: skillsSpec,
  mychat_mcp: mcpSpec,
  mychat_teams: teamsSpec,
  mychat_draw: drawSpec,
  mychat_tavern: tavernSpec,
  mychat_sim: simSpec,
  mychat_games: gamesSpec,
  mychat_plugins: pluginsSpec,
  mychat_prefs: prefsSpec,
  mychat_legacy: legacySpec,
} as const

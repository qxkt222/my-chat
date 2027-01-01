#!/usr/bin/env node
/**
 * tests/fixtures/authoring/gen-fixtures.mjs — deterministic generator for the synthetic v0.5.0
 * legacy data fixtures under tests/fixtures/legacy-v050/{minimal,kitchen-sink}/.
 *
 *   node tests/fixtures/authoring/gen-fixtures.mjs            # (re)write both fixtures
 *   node tests/fixtures/authoring/gen-fixtures.mjs --check    # exit 1 if checked-in files differ
 *
 * Everything here is SYNTHETIC (design/02-data-migration.md §11.2). No real user data was read.
 * Old formats were transcribed from the v0.5.0 sources at git commit 9ebddc2 (src-tauri/src/db/**,
 * commands/mcp/**, src/types/**, src/stores/**) — see tests/README.md for the source map.
 *
 * Placeholders resolved at materialization time by tests/fixtures/lib/fixture-builder.mjs:
 *   @@OLDROOT@@             absolute path of the materialized legacy root (backslash form)
 *   @@dpapi:<label>@@       base64 DPAPI blob of secrets.dpapi[label] (fresh per run; DPAPI is user-bound)
 *   @@dpapi-locked:<label>@@base64 of deterministic non-DPAPI bytes → CryptUnprotectData must fail (locked path)
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT_ROOT = path.resolve(HERE, '..', 'legacy-v050')

// ── helpers ──────────────────────────────────────────────────────────────────
const j = v => JSON.stringify(v)
const sha256Hex = s => createHash('sha256').update(s).digest('hex')

/** Deterministic f32-le byte buffer (dim floats) used as fake embeddings. */
function f32Bytes(dim, seed) {
  const buf = Buffer.alloc(dim * 4)
  for (let i = 0; i < dim; i++) {
    buf.writeFloatLE(Math.fround(Math.sin((i + 1) * (seed + 1) * 0.6180339887498949) * 0.5), i * 4)
  }
  return buf
}
/** serde_json serializes `Vec<u8>` as a JSON array of byte values. */
const vecU8 = buf => Array.from(buf)

function b64(s) {
  return Buffer.from(s, 'utf8').toString('base64')
}

// ── tiny PNG writer (valid RGBA PNG, optional tEXt chunks) ──────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const typeBuf = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])))
  return Buffer.concat([len, typeBuf, data, crc])
}
function makePng({ width = 4, height = 4, rgba = [26, 111, 181, 255], text = {} } = {}) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  const chunks = [sig, pngChunk('IHDR', ihdr)]
  for (const [keyword, value] of Object.entries(text)) {
    chunks.push(pngChunk('tEXt', Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(value, 'latin1')])))
  }
  const stride = 1 + width * 4
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0
    for (let x = 0; x < width; x++) {
      const off = y * stride + 1 + x * 4
      raw[off] = rgba[0]
      raw[off + 1] = rgba[1]
      raw[off + 2] = rgba[2]
      raw[off + 3] = rgba[3]
    }
  }
  chunks.push(pngChunk('IDAT', deflateSync(raw)))
  chunks.push(pngChunk('IEND', Buffer.alloc(0)))
  return Buffer.concat(chunks)
}

// ── synthetic secret material (FAKE values; leak probes) ─────────────────────
const DPAPI = {
  model_deepseek: 'SYNTH_DPAPI_MODEL_DEEPSEEK_7f3a91c2',
  model_openai: 'SYNTH_DPAPI_MODEL_OPENAI_92b4c0d1',
  setting_deepl: 'SYNTH_DPAPI_SETTING_DEEPL_1a2b3c4d',
  setting_draw: 'SYNTH_DPAPI_SETTING_DRAW_4d5e6f70',
  setting_tavily: 'SYNTH_DPAPI_SETTING_TAVILY_778899aa',
  setting_searchengine: 'SYNTH_DPAPI_SETTING_SEARCHENGINE_a1b2c3d4',
  setting_webdav: 'SYNTH_DPAPI_SETTING_WEBDAV_d4e5f607',
  setting_connprofiles:
    '[{"id":"cp-1","name":"中转站","api_url":"https://relay.example.invalid/v1","api_key":"SYNTH_DPAPI_CONNPROFILE_APIKEY_0f1e2d3c","model":"gpt-4o-mini","created_at":"2026-01-05T00:00:00.000Z"}]',
  mcp_token: 'SYNTH_DPAPI_MCP_TOKEN_e1f2a3b4',
  mcp_apikey: 'SYNTH_DPAPI_MCP_APIKEY_b4c5d6e7',
  mcp_loglevel: 'SYNTH_DPAPI_MCP_LOGLEVEL_c9d0e1f2',
}
const PLAINTEXT_THAT_MUST_NEVER_REACH_V6 = {
  translate_local_key: 'SYNTH_PLAIN_SETTING_TRANSLATE_LOCAL_556677',
  mcp_env_apibase: 'SYNTH_PLAIN_MCP_ENV_APIBASE_9a8b7c6d',
  adapter_simple_1: 'SYNTH_PLAINTEXT_ADAPTER_KEY_SIMPLE_1_3c4d',
  adapter_adv_2: 'SYNTH_PLAINTEXT_ADAPTER_KEY_ADVANCED_2_5e6f',
  adapter_cn_3: 'SYNTH_PLAINTEXT_ADAPTER_KEY_CN_3_7a8b',
}
/** Every probe string must be absent from everything written under <v6> after migration. */
const LEAK_PROBES = [
  ...Object.values(DPAPI),
  'SYNTH_DPAPI_CONNPROFILE_APIKEY_0f1e2d3c',
  ...Object.values(PLAINTEXT_THAT_MUST_NEVER_REACH_V6),
]
const SECRETS_BLOCK = { dpapi: DPAPI, plaintext: PLAINTEXT_THAT_MUST_NEVER_REACH_V6, probes: LEAK_PROBES }

// ── shared shapes ────────────────────────────────────────────────────────────
const LONG_TITLE =
  '关于旧版数据迁移到新内核过程中的全部注意事项与逐条核对清单（超长标题：域内保留完整原文，DSH 会话日志里是展示用截断版）'

function msg(o) {
  // Full v0.5.0 Message as serde_json writes it (all fields present).
  return {
    id: o.id,
    conv_id: o.conv_id,
    role: o.role,
    content: o.content,
    timestamp: o.timestamp,
    token_count: o.token_count ?? 0,
    model: o.model ?? '',
    reasoning: o.reasoning ?? '',
    seq: o.seq ?? 0,
    error: o.error ?? '',
    error_kind: o.error_kind ?? '',
    bookmarked: o.bookmarked ?? false,
  }
}

// ════════════════════════════════════════════════════════════════════════════
// minimal fixture — 1 conversation / 2 messages / 1 model (empty key) / empty kb / default settings
// ════════════════════════════════════════════════════════════════════════════
function buildMinimal() {
  const conv = {
    id: 'conv-min-1',
    title: '最小会话',
    model_name: 'Local Echo',
    system_prompt: '你是一个简洁的助手。',
    created_at: '2026-01-02T03:04:05.000Z',
    updated_at: '2026-01-02T03:04:09.000Z',
    character_id: '',
    persona_id: '',
    summary: '',
    summary_msg_count: 0,
    work_mode: 'work',
  }
  const m1 = msg({ id: 'msg-min-1', conv_id: 'conv-min-1', role: 'user', content: '你好', timestamp: '2026-01-02T03:04:05.100Z', token_count: 2, seq: 1 })
  const m2 = msg({
    id: 'msg-min-2',
    conv_id: 'conv-min-1',
    role: 'assistant',
    content: '你好！有什么可以帮你？',
    timestamp: '2026-01-02T03:04:09.000Z',
    token_count: 9,
    model: 'Local Echo',
    seq: 2,
  })
  const model = {
    name: 'Local Echo',
    provider: 'openai',
    api_url: 'http://127.0.0.1:8143/v1',
    api_key_encrypted: '',
    model: 'echo-1',
    params_json: '{"temperature":0.2,"max_tokens":512}',
  }
  const localStorage = {
    theme: 'dark',
    accentHue: '262',
    fontSize: 'medium',
    locale: 'zh',
    nav_panel: 'dashboard',
    sidebar_collapsed: '0',
    chat_convlist_collapsed: '0',
    category_shell_v1: j({ top: 'work' }),
    fav_convs: j(['conv-min-1']),
    arc_convs: j([]),
    conv_active_work: 'conv-min-1',
    work_sub_mode: 'work',
  }
  return {
    fixture: {
      format: 'mychat-legacy-v050-fixture@1',
      name: 'minimal',
      description: '02 §11.2 minimal: 1 conversation / 2 messages / 1 model (empty key) / empty knowledge / default settings.',
      appVersion: '0.5.0',
      sledSchemaVersion: 3,
      appMode: 'normal',
      emptyDirs: ['conversations', 'skills', 'knowledge', 'adapters', 'characters', 'characters/avatars', 'presets', 'tavern', 'simulation', 'games', 'plugins'],
      localStorageFile: 'localstorage.json',
      diskDir: 'disk',
      secrets: SECRETS_BLOCK,
      sled: {
        trees: {
          conversations: { 'c:conv-min-1': j(conv) },
          messages: { 'm:conv-min-1:msg-min-1': j(m1), 'm:conv-min-1:msg-min-2': j(m2) },
          models: { 'm:Local Echo': j(model) },
          settings: { 's:active_model': 'Local Echo', 's:active_model#chat': 'Local Echo' },
          db_meta: { 'meta:version': '3' },
        },
      },
      expectations: {
        conversations: 1,
        messages: 2,
        models: 1,
        settings: 2,
        lockedSecrets: 0,
        localStorageKeys: Object.keys(localStorage).length,
        trees: ['conversations', 'messages', 'models', 'settings', 'db_meta'],
      },
    },
    localStorage,
    files: {
      // minimal root files (v0.5.0 always writes schema_version.txt and app_mode.txt)
      'app_mode.txt': 'normal',
      'schema_version.txt': '3',
    },
  }
}

// ════════════════════════════════════════════════════════════════════════════
// kitchen-sink fixture — every old storage location, edge cases included (02 §11.2)
// ════════════════════════════════════════════════════════════════════════════
function buildKitchenSink() {
  const files = {} // rel path under old root → string | Buffer
  const trees = {}

  // ── conversations ────────────────────────────────────────────────────────
  const convAlpha = {
    id: 'conv-alpha',
    title: LONG_TITLE,
    model_name: 'DeepSeek 主力',
    system_prompt: '你是测试助手。\n保持简洁，必要时分点回答。',
    created_at: '2026-03-01T08:00:00.000Z',
    updated_at: '2026-03-01T08:02:31.000Z',
    character_id: '',
    persona_id: '',
    summary: '用户要求总结一段文字，随后追问原因。',
    summary_msg_count: 4,
    work_mode: 'work',
  }
  const convBetaLegacy = {
    // Old data: work_mode / character_id / persona_id / summary / summary_msg_count absent → serde defaults.
    id: 'conv-beta',
    title: 'Legacy Beta 会话 (旧版缺字段)',
    model_name: 'Legacy Model',
    system_prompt: '',
    created_at: '2025-12-01T00:00:00.000Z',
    updated_at: '2025-12-01T00:00:20.000Z',
  }
  const convGamma = {
    id: 'conv-gamma',
    title: '代码讨论 · chat 模式',
    model_name: 'OpenAI 兼容',
    system_prompt: '你是一个 SQL 助手，只输出 SQL。',
    created_at: '2026-03-02T09:00:00.000Z',
    updated_at: '2026-03-02T09:00:10.000Z',
    character_id: '',
    persona_id: 'persona-1',
    summary: '',
    summary_msg_count: 0,
    work_mode: 'chat',
  }
  const convEmpty = {
    id: 'conv-空会话',
    title: '空会话（无消息）',
    model_name: 'DeepSeek 主力',
    system_prompt: '空会话也保留系统提示。',
    created_at: '2026-03-03T00:00:00.000Z',
    updated_at: '2026-03-03T00:00:00.000Z',
    character_id: '',
    persona_id: '',
    summary: '',
    summary_msg_count: 0,
    work_mode: 'work',
  }
  trees.conversations = {
    'c:conv-alpha': j(convAlpha),
    'c:conv-beta': j(convBetaLegacy),
    'c:conv-gamma': j(convGamma),
    'c:conv-空会话': j(convEmpty),
  }

  // ── messages ─────────────────────────────────────────────────────────────
  trees.messages = {
    // conv-alpha: multi-turn, multi-answer (same ms, seq orders), reasoning, bookmark, error/error_kind, unicode+% msg id
    'm:conv-alpha:msg-a1': j(
      msg({ id: 'msg-a1', conv_id: 'conv-alpha', role: 'user', content: '你好，帮我总结一下这段文字。', timestamp: '2026-03-01T08:00:01.000Z', token_count: 12, seq: 1 }),
    ),
    'm:conv-alpha:msg-a2': j(
      msg({
        id: 'msg-a2',
        conv_id: 'conv-alpha',
        role: 'assistant',
        content: '好的，总结如下：\n1. 迁移必须无损。\n2. 旧根只读即备份。',
        timestamp: '2026-03-01T08:00:05.000Z',
        token_count: 80,
        model: 'DeepSeek 主力',
        reasoning: '先理解用户意图，再分点总结。',
        seq: 2,
        bookmarked: true,
      }),
    ),
    'm:conv-alpha:消息-用户%3': j(
      msg({ id: '消息-用户%3', conv_id: 'conv-alpha', role: 'user', content: '第二个问题：为什么？', timestamp: '2026-03-01T08:01:00.000Z', token_count: 6, seq: 3 }),
    ),
    'm:conv-alpha:msg-a4': j(
      msg({
        id: 'msg-a4',
        conv_id: 'conv-alpha',
        role: 'assistant',
        content: '回答 A：因为需要保持旧版可回退。',
        timestamp: '2026-03-01T08:01:10.000Z',
        token_count: 14,
        model: 'DeepSeek 主力',
        seq: 4,
      }),
    ),
    'm:conv-alpha:msg-a5': j(
      msg({
        id: 'msg-a5',
        conv_id: 'conv-alpha',
        role: 'assistant',
        content: '回答 B：旧根只读，天然就是备份。',
        timestamp: '2026-03-01T08:01:10.000Z',
        token_count: 15,
        model: 'OpenAI 兼容',
        seq: 5,
      }),
    ),
    'm:conv-alpha:msg-a6': j(
      msg({
        id: 'msg-a6',
        conv_id: 'conv-alpha',
        role: 'assistant',
        content: '',
        timestamp: '2026-03-01T08:02:00.000Z',
        token_count: 0,
        model: 'DeepSeek 主力',
        seq: 6,
        error: '上游超时（30s）',
        error_kind: 'timeout',
      }),
    ),
    'm:conv-alpha:msg-a7': j(
      msg({
        id: 'msg-a7',
        conv_id: 'conv-alpha',
        role: 'assistant',
        content: '',
        timestamp: '2026-03-01T08:02:30.000Z',
        token_count: 0,
        model: 'DeepSeek 主力',
        seq: 7,
        error: '请求过于频繁',
        error_kind: 'rate_limit',
      }),
    ),
    // corrupt JSON record inside a known tree
    'm:conv-alpha:broken-json': '{"id":"broken-json","conv_id":"conv-alpha","role":"assistant",',

    // conv-beta: leading assistant, legacy rows missing optional fields (model/seq/reasoning/error/bookmarked)
    'm:conv-beta:msg-b0': j({ id: 'msg-b0', conv_id: 'conv-beta', role: 'assistant', content: '（开场白）这是一条没有前置用户消息的旧 assistant。', timestamp: '2025-12-01T00:00:00.000Z', token_count: 15, model: 'Legacy Model' }),
    'm:conv-beta:msg-b1': j({ id: 'msg-b1', conv_id: 'conv-beta', role: 'user', content: '继续。', timestamp: '2025-12-01T00:00:10.000Z', token_count: 2 }),
    'm:conv-beta:msg-b2': j({ id: 'msg-b2', conv_id: 'conv-beta', role: 'assistant', content: '好的。', timestamp: '2025-12-01T00:00:20.000Z', token_count: 1, model: 'Legacy Model' }),

    // conv-gamma: identical timestamps ordered by seq; mid-conversation system message; unparsable timestamp; no reply → MYCHAT_LEGACY_NO_REPLY
    'm:conv-gamma:msg-c1': j(msg({ id: 'msg-c1', conv_id: 'conv-gamma', role: 'user', content: '写一个 SQL 查询。', timestamp: '2026-03-02T09:00:00.000Z', token_count: 5, seq: 1 })),
    'm:conv-gamma:msg-c2': j(
      msg({ id: 'msg-c2', conv_id: 'conv-gamma', role: 'assistant', content: 'SELECT 1;', timestamp: '2026-03-02T09:00:00.000Z', token_count: 3, model: 'OpenAI 兼容', reasoning: '简单。', seq: 2 }),
    ),
    'm:conv-gamma:msg-c3': j(msg({ id: 'msg-c3', conv_id: 'conv-gamma', role: 'user', content: '再来一个。', timestamp: '2026-03-02T09:00:00.000Z', token_count: 3, seq: 3 })),
    'm:conv-gamma:msg-c4': j(msg({ id: 'msg-c4', conv_id: 'conv-gamma', role: 'system', content: '【系统插入】注意保持中文。', timestamp: '2026-03-02T09:00:05.000Z', token_count: 9, seq: 4 })),
    'm:conv-gamma:msg-c5': j(msg({ id: 'msg-c5', conv_id: 'conv-gamma', role: 'assistant', content: 'SELECT 2;', timestamp: '2026-03-02T09:00:10.000Z', token_count: 3, model: 'OpenAI 兼容', seq: 5 })),
    'm:conv-gamma:msg-c6': j(msg({ id: 'msg-c6', conv_id: 'conv-gamma', role: 'user', content: '这条消息的时间戳无法解析。', timestamp: 'not-a-date', token_count: 8, seq: 6 })),

    // orphan message whose conversation record does not exist
    'm:conv-ghost:msg-x1': j(msg({ id: 'msg-x1', conv_id: 'conv-ghost', role: 'user', content: '孤儿消息：所属会话不存在。', timestamp: '2026-03-03T00:00:00.000Z', token_count: 3, seq: 1 })),
  }

  // ── models ───────────────────────────────────────────────────────────────
  trees.models = {
    'm:DeepSeek 主力': j({
      name: 'DeepSeek 主力',
      provider: 'deepseek',
      api_url: 'https://api.deepseek.com/v1',
      api_key_encrypted: 'ENC:@@dpapi:model_deepseek@@',
      model: 'deepseek-chat',
      params_json: '{"temperature":0.7,"max_tokens":2048,"top_p":0.95,"frequency_penalty":0.1,"context_window":65536}',
    }),
    'm:OpenAI 兼容': j({
      name: 'OpenAI 兼容',
      provider: 'openai',
      api_url: 'https://api.openai.com/v1',
      api_key_encrypted: 'ENC:@@dpapi:model_openai@@',
      model: 'gpt-4o-mini',
      params_json: '{"temperature":0.3,"top_k":40,"repetition_penalty":1.05,"context_window":128000}',
    }),
    'm:Local Ollama': j({
      name: 'Local Ollama',
      provider: 'ollama',
      api_url: 'http://127.0.0.1:11434/v1',
      api_key_encrypted: '',
      model: 'qwen2.5:7b',
      params_json: '',
    }),
    'm:Locked Key Model': j({
      name: 'Locked Key Model',
      provider: 'openai',
      api_url: 'https://locked.example.invalid/v1',
      api_key_encrypted: 'ENC:@@dpapi-locked:model@@',
      model: 'locked-model',
      params_json: '{"temperature":0.5}',
      api_key_locked: false,
    }),
    'm:坏模型记录': '{not json',
  }

  // ── settings ─────────────────────────────────────────────────────────────
  const regexRules = [{ id: 'rx-1', name: '去重空白', pattern: '\\n{3,}', replacement: '\\n\\n', enabled: true, flags: 'g' }]
  const modelWrappers = [{ id: 'mw-1', name: '写作模式', description: '模型+提示词打包', modelName: 'DeepSeek 主力', kbId: 'kb-both', systemPrompt: '你是写作助手。', created_at: '2026-01-10T00:00:00.000Z' }]
  const personas = [
    { id: 'persona-1', name: '旅人', description: '一位穿越者', avatarPath: '@@OLDROOT@@\\characters\\avatars\\persona-persona-1.png', lorebookIds: ['lore-1'], created_at: '2026-01-01T00:00:00.000Z' },
    // legacy single-value lorebookId (old data) → runtime merges into lorebookIds
    { id: 'persona-2', name: '旧单值', description: '', avatarPath: '', lorebookId: 'lore-1', created_at: '2025-11-01T00:00:00.000Z' },
  ]
  trees.settings = {
    's:active_model': 'DeepSeek 主力',
    's:active_model#chat': 'OpenAI 兼容',
    's:default_parameters#chat': '{"temperature":0.5,"top_p":0.9}',
    's:thinking_config#chat': '{"enabled":true,"budget":4096}',
    's:global_instruction#chat': '始终使用简体中文回答。',
    's:regex_rules': j(regexRules),
    's:model_wrappers': j(modelWrappers),
    's:presets': '[]',
    's:tavern_assistant': '{"enabled":true,"instruction":"保持角色一致。"}',
    's:personas': j(personas),
    's:active_persona_id': 'persona-1',
    's:enabled_lorebooks': j(['lore-1', '中文世界书']),
    's:games_window_mode': 'standalone',
    's:search_engine': 'tavily',
    's:translate_provider': 'deepl',
    's:draw_provider': 'sdwebui',
    's:report_dir': 'reports',
    's:report_keep': '{"plugin-hot-start":20,"plugin-load-error":20,"baseline":1,"plugin-mode-changes":20}',
    's:work_summary_threshold': '20',
    's:empty_value': '',
    's:unicode_value': '中文值：带冒号: 和 % 号',
    // sensitive keys (ENC: + DPAPI blob)
    's:deepl_key': 'ENC:@@dpapi:setting_deepl@@',
    's:draw_api_key': 'ENC:@@dpapi:setting_draw@@',
    's:search_tavily_key': 'ENC:@@dpapi:setting_tavily@@',
    's:search_myengine_key': 'ENC:@@dpapi:setting_searchengine@@',
    's:webdav_password': 'ENC:@@dpapi:setting_webdav@@',
    's:connection_profiles': 'ENC:@@dpapi:setting_connprofiles@@',
    // legacy plaintext sensitive value (old lazy migration never ran) → still sensitive by key suffix
    's:translate_local_key': PLAINTEXT_THAT_MUST_NEVER_REACH_V6.translate_local_key,
    // locked ciphertext (cannot be unprotected under this user) → locked entry, no vault value
    's:legacy_cloud_secret': 'ENC:@@dpapi-locked:setting@@',
  }

  // ── knowledge_bases / knowledge_files / knowledge_chunks ─────────────────
  const kbChunksBig = {}
  const bigFileId = 'bigdoc.txt'
  for (let i = 0; i < 205; i++) {
    const id = `bigdoc.txt#${i}`
    const chunk = {
      id,
      kb_id: 'kb-big',
      file_id: bigFileId,
      chunk_index: i,
      content: `第 ${i} 块：这是用于覆盖“超过 200 个分块”场景的合成文本。`,
      embedding: null,
      metadata_json: i === 204 ? '{"page":3,"source":"import"}' : '{}',
    }
    if (i >= 200 && i <= 202) {
      chunk.embedding = vecU8(f32Bytes(256, 10 + i))
      chunk.embedding_provider = 'keyword'
      chunk.embedding_dim = 256
    } else if (i === 203) {
      chunk.embedding = vecU8(f32Bytes(384, 9))
      chunk.embedding_provider = 'openai'
      chunk.embedding_dim = 384
    }
    kbChunksBig[`kc:kb-big:${bigFileId}:${i}`] = j(chunk)
  }
  kbChunksBig[`kc:kb-big:${bigFileId}:bad`] = '{bad chunk json'

  const kbBothChunks = {}
  for (let i = 0; i < 5; i++) {
    kbBothChunks[`kc:kb-both:guide.md:${i}`] = j({
      id: `guide.md#${i}`,
      kb_id: 'kb-both',
      file_id: 'guide.md',
      chunk_index: i,
      content: `指南分块 ${i}：迁移对账判据 D1–D6。`,
      embedding: null,
      metadata_json: '{}',
    })
  }
  // old two-generation key layout: the key carries the filename, the payload carries a generated file_id
  kbBothChunks['kc:kb-both:legacy-gen.md:0'] = j({
    id: 'legacy-gen.md#0',
    kb_id: 'kb-both',
    file_id: 'gen-file-id-1',
    chunk_index: 0,
    content: '旧键布局分块：键里放 filename，载荷 file_id 是生成 id。',
    embedding: null,
    metadata_json: '{"layout":"legacy"}',
  })
  // orphan chunk: no matching document
  kbBothChunks['kc:kb-both:ghost.md:0'] = j({
    id: 'ghost.md#0',
    kb_id: 'kb-both',
    file_id: 'ghost.md',
    chunk_index: 0,
    content: '孤儿分块：对应文档不存在。',
    embedding: null,
    metadata_json: '{}',
  })

  trees.knowledge_bases = {
    'kb:kb-sled-only': j({ id: 'kb-sled-only', name: '仅 sled 知识库', description: '只在 sled 里存在，没有磁盘目录。', created_at: '2026-02-01T00:00:00.000Z' }),
    'kb:kb-both': j({ id: 'kb-both', name: '双份知识库', description: '磁盘与 sled 都有（内容不一致样例）。', created_at: '2026-02-02T00:00:00.000Z' }),
    'kb:kb-big': j({ id: 'kb-big', name: '大知识库（205 块）', description: '覆盖 >200 chunk / 无 embedding / keyword 256 / openai 384。', created_at: '2026-02-03T00:00:00.000Z' }),
    'kb:kb-broken': '{broken kb json',
  }
  trees.knowledge_files = {
    'kf:kb-sled-only:notes.txt': j({ id: 'kf-sled-1', kb_id: 'kb-sled-only', filename: 'notes.txt', content: '来自 sled 的原文：只有索引没有目录文件。' }),
    // same (kbId, filename) as knowledge/kb-both/guide.md but different content → legacyContentMatch=false, both kept
    'kf:kb-both:guide.md': j({ id: 'file-guide-sled', kb_id: 'kb-both', filename: 'guide.md', content: 'sled 旧版正文 v1（与磁盘不一致）。' }),
    'kf:kb-both:only-sled.md': j({ id: 'file-only-sled', kb_id: 'kb-both', filename: 'only-sled.md', content: '只在 sled 的文件：仅索引没有磁盘文件。' }),
    'kf:kb-both:legacy-gen.md': j({ id: 'gen-file-id-1', kb_id: 'kb-both', filename: 'legacy-gen.md', content: '生成 id 的旧式文件记录。' }),
    'kf:kb-big:bigdoc.txt': j({ id: 'bigdoc.txt', kb_id: 'kb-big', filename: 'bigdoc.txt', content: '大文档：共 205 个分块。' }),
    'kf:kb-bad-record': '{not a file record',
  }
  trees.knowledge_chunks = { ...kbChunksBig, ...kbBothChunks }

  // ── memories ─────────────────────────────────────────────────────────────
  trees.memories = {
    'mem:mem-1': j({
      id: 'mem-1',
      content: '用户喜欢在晚上写代码，并且偏好简洁的回答。',
      tags_json: '["喜好","习惯"]',
      enabled: true,
      created_at: '2026-02-10T10:00:00.000Z',
      updated_at: '2026-02-11T10:00:00.000Z',
      embedding: vecU8(f32Bytes(256, 4)),
      weight: 1.5,
    }),
    // legacy: embedding absent (serde default → None), weight absent (→ 0), tags_json is not valid JSON → keep tagsRaw
    'mem:mem-2': j({
      id: 'mem-2',
      content: '用户住在海边。',
      tags_json: 'not-json-tags',
      enabled: false,
      created_at: '2026-02-12T10:00:00.000Z',
      updated_at: '2026-02-12T10:00:00.000Z',
    }),
    'mem:mem-3': j({
      id: 'mem-3',
      content: '用户正在学习 Rust 与 TypeScript。',
      tags_json: '["学习"]',
      enabled: true,
      created_at: '2026-02-13T10:00:00.000Z',
      updated_at: '2026-02-13T10:00:00.000Z',
      embedding: vecU8(f32Bytes(384, 5)),
      weight: 2,
    }),
    'mem:记忆-中文': j({
      id: '记忆-中文',
      content: '中文 id 的记忆记录（覆盖 k() 转义）。',
      tags_json: '["中文"]',
      enabled: true,
      created_at: '2026-02-14T10:00:00.000Z',
      updated_at: '2026-02-14T10:00:00.000Z',
      embedding: null,
      weight: 1,
    }),
    'mem:mem-bad': '{oops',
  }

  // ── skills ───────────────────────────────────────────────────────────────
  trees.skills = {
    'sk:skill-1': j({
      id: 'skill-1',
      name: '翻译助手',
      description: '中英互译，保持术语一致',
      system_prompt: '你是一个专业翻译。只输出译文。',
      model: 'DeepSeek 主力',
      temperature: 0.2,
      category: '翻译',
      tags_json: '["语言","翻译"]',
      created_at: '2026-02-20T00:00:00.000Z',
      updated_at: '2026-02-20T00:00:00.000Z',
      tools_json: '["web_search"]',
      memory_tags: '["喜好"]',
      lite_enabled: true,
    }),
    // legacy minimal (tools_json / memory_tags / lite_enabled absent → defaults; temperature null)
    'sk:skill-2-legacy': j({
      id: 'skill-2-legacy',
      name: 'Legacy Summarizer',
      description: '旧版技能（缺新字段）',
      system_prompt: '总结用户的输入。',
      model: '',
      temperature: null,
      category: '总结',
      tags_json: '[]',
      created_at: '2025-10-01T00:00:00.000Z',
      updated_at: '2025-10-01T00:00:00.000Z',
    }),
    // unicode+% id/name → slug normalization
    'sk:skill-中文%名': j({
      id: 'skill-中文%名',
      name: '写作润色：高级版',
      description: '覆盖 slug 归一（中文与符号）',
      system_prompt: '润色用户的文本。',
      model: 'OpenAI 兼容',
      temperature: 0.7,
      category: '写作',
      tags_json: '["写作"]',
      created_at: '2026-02-21T00:00:00.000Z',
      updated_at: '2026-02-21T00:00:00.000Z',
      tools_json: '[]',
      memory_tags: '',
      lite_enabled: false,
    }),
    'sk:sk-bad': '{bad skill',
  }

  // ── mcp_* ────────────────────────────────────────────────────────────────
  trees.mcp_servers = {
    'ms:3f2a': j({
      id: '3f2a',
      name: '文件系统 MCP',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', 'D:\\docs'],
      env: {
        TOKEN: 'enc:v1:@@dpapi:mcp_token@@',
        // legacy plaintext env value (old data before lazy encryption) — must enter the vault too
        API_BASE: PLAINTEXT_THAT_MUST_NEVER_REACH_V6.mcp_env_apibase,
        EMPTY_VAR: '',
        LOG_LEVEL: 'enc:v1:@@dpapi:mcp_loglevel@@',
      },
      enabled: true,
      created_at: '2026-02-05T00:00:00.000Z',
    }),
    'ms:mcp-中文-2': j({
      id: 'mcp-中文-2',
      name: '搜索服务 (中文)',
      command: 'python',
      args: ['-m', 'mcp_server'],
      env: { API_KEY: 'enc:v1:@@dpapi:mcp_apikey@@' },
      enabled: false,
      created_at: '2026-02-06T00:00:00.000Z',
    }),
    'ms:ms-bad': '{bad server json',
  }
  trees.mcp_permissions = {
    // new US (0x1F) separated key
    'mp:3f2a\u001fread_file': j({ server_id: '3f2a', tool: 'read_file', action: 'allow' }),
    'mp:3f2a\u001f*': j({ server_id: '3f2a', tool: '*', action: 'ask' }),
    // legacy colon-joined key coexisting with new-format keys
    'mp:mcp-中文-2:search': j({ server_id: 'mcp-中文-2', tool: 'search', action: 'deny' }),
    // tool name containing ':' (US key keeps it unambiguous)
    'mp:mcp-中文-2\u001fweb:fetch': j({ server_id: 'mcp-中文-2', tool: 'web:fetch', action: 'allow' }),
    'mp:3f2a\u001fbroken': '{bad permission',
  }
  trees.mcp_grants = {
    'mg:3f2a\u001fwrite_file': j({ server_id: '3f2a', tool: 'write_file', expires_at: 0 }),
    'mg:3f2a\u001fdelete_file': j({ server_id: '3f2a', tool: 'delete_file', expires_at: 4102444800 }),
    'mg:mcp-中文-2:search': j({ server_id: 'mcp-中文-2', tool: 'search', expires_at: 4102444800 }),
  }
  trees.mcp_audit = {
    'ma:1767225600000:000001:read_file': j({ ts: 1767225600000, server_id: '3f2a', server_name: '文件系统 MCP', tool: 'read_file', args_preview: '{"path":"[REDACTED]"}', ok: true }),
    'ma:1767225660000:000002:write_file': j({ ts: 1767225660000, server_id: '3f2a', server_name: '文件系统 MCP', tool: 'write_file', args_preview: '{"path":"a.txt","content":"…"}', ok: false }),
    'ma:1767225720000:000003:search': j({ ts: 1767225720000, server_id: 'mcp-中文-2', server_name: '搜索服务 (中文)', tool: 'search', args_preview: '{"q":"[REDACTED]"}', ok: true }),
  }
  trees.mcp_lite_tools = {
    // raw plain UTF-8 "1" / "0" values, key has NO prefix (US separated)
    '3f2a\u001fread_file': '1',
    '3f2a\u001fwrite_file': '0',
    'mcp-中文-2\u001fsearch': '1',
  }

  // ── teams / team_messages ────────────────────────────────────────────────
  trees.teams = {
    'team:team-1': j({
      id: 'team-1',
      name: '研究小组',
      manager: { model: 'DeepSeek 主力', system_prompt: '你是组长，负责分派任务。', temperature: 0.4 },
      workers: [
        {
          id: 'w1',
          name: '资料员',
          description: '负责查资料',
          system_prompt: '你负责查资料。',
          model: 'OpenAI 兼容',
          skills: ['skill-1'],
          mcp_tools: ['mcp__filesystem__read_file'],
          can_talk_to: ['w2'],
          budget: { max_tokens: 4096, max_steps: 8, timeout_secs: 120 },
          persistent: true,
          enabled: true,
        },
        { id: 'w2', name: '审校', description: '负责校对', system_prompt: '你负责校对。', model: '', skills: [], mcp_tools: [], can_talk_to: [], persistent: false, enabled: false },
      ],
      created_at: '2026-02-15T00:00:00.000Z',
      updated_at: '2026-02-15T01:00:00.000Z',
    }),
    'team:team-中文%2': j({
      id: 'team-中文%2',
      name: '团队 二',
      manager: { model: 'Local Ollama' },
      workers: [],
      created_at: '2026-02-16T00:00:00.000Z',
      updated_at: '2026-02-16T00:00:00.000Z',
    }),
  }
  trees.team_messages = {
    // counter key without the `tm:` prefix (written by v0.5.0 next_seq)
    '!seq': '3',
    'tm:team-1:00000000000000000001': j({ role: 'manager', content: '请开始调研。', created_at: '2026-03-01T10:00:00.000Z' }),
    'tm:team-1:00000000000000000002': j({ role: 'w1', content: '已找到三篇资料。', created_at: '2026-03-01T10:01:00.000Z' }),
    // team id "team-中文%2" is %-escaped in the key (encode_component: % → %25)
    'tm:team-中文%252:00000000000000000003': j({ role: 'manager', content: '好的，继续。', created_at: '2026-03-01T10:02:00.000Z' }),
    'tm:team-1:broken': '{bad team message',
  }

  // ── draw_history ─────────────────────────────────────────────────────────
  trees.draw_history = {
    'dh:draw-1': j({ id: 'draw-1', prompt: '一只在雨中的猫，水彩风格', image_path: '@@OLDROOT@@\\generated\\draw-0001.png', created_at: '2026-03-02T12:00:00Z' }),
    'dh:draw-2': j({ id: 'draw-2', prompt: '赛博朋克城市夜景', image_path: '@@OLDROOT@@\\generated\\missing-image.png', created_at: '2026-03-02T12:05:00Z' }),
    // id escaped in key ('draw:3' → dh:draw%3A3)
    'dh:draw%3A3': j({ id: 'draw:3', prompt: '星夜下的灯塔（id 含冒号）', image_path: '@@OLDROOT@@\\generated\\sub\\nested-draw.png', created_at: '2026-03-02T12:10:00Z' }),
    'dh:bad': '{bad draw record',
  }

  // ── plugins (legacy declarative v1) ──────────────────────────────────────
  const weatherManifest = {
    schemaVersion: 1,
    id: 'weather-v1',
    name: '天气助手',
    version: '1.0.0',
    description: '查询天气的示例声明式插件',
    author: 'fixture',
    commands: [{ name: 'weather', description: '查询天气', template: '请查询 {{city}} 的天气' }],
    prompts: [{ id: 'p1', label: '天气播报', template: '今天天气：{{content}}' }],
    http: [{ id: 'get-weather', method: 'GET', urlTemplate: 'https://api.weather.invalid/v1/now?city={{city}}', headers: {} }],
    transforms: [{ id: 't1', pattern: '\\bfoo\\b', replacement: 'bar', stage: 'output' }],
  }
  trees.plugins = {
    'pl:weather-v1': j(weatherManifest),
    // id "中文%插件:id" → % → %25, : → %3A
    'pl:中文%25插件%3Aid': j({ schemaVersion: 1, id: '中文%插件:id', name: '中文插件', version: '0.1.0', description: 'id 含 % 与 :', author: 'fixture', commands: [], prompts: [], http: [], transforms: [] }),
    'pl:broken': '{bad plugin',
  }

  // ── db_meta + unknown tree ───────────────────────────────────────────────
  trees.db_meta = { 'meta:version': '3' }
  trees.zzz_unknown = {
    'u:alpha': j({ hello: 'world', nested: { a: [1, 2, 3] }, 中文键: '值' }),
    '未知键%:中文': 'not-json-plain-text',
  }

  // ════════════════════════════════════════════════════════════════════════
  // disk tree (old root) — files copied verbatim / read by the migrator
  // ════════════════════════════════════════════════════════════════════════
  const cardTextPng = makePng({ width: 6, height: 6, rgba: [200, 120, 80, 255], text: { chara: b64('{"name":"艾琳","spec":"chara_card_v2"}') } })
  const avatar1 = makePng({ width: 8, height: 8, rgba: [26, 111, 181, 255], text: { chara: b64('{"name":"艾琳"}') } })
  const avatar2 = makePng({ width: 4, height: 4, rgba: [10, 20, 30, 255] })
  const personaAvatar = makePng({ width: 4, height: 4, rgba: [90, 200, 90, 255] })
  const happyPng = makePng({ width: 4, height: 4, rgba: [255, 220, 0, 255] })
  const sadPng = makePng({ width: 4, height: 4, rgba: [60, 90, 200, 255] })
  const drawPng = makePng({ width: 5, height: 5, rgba: [128, 64, 192, 255] })
  const nestedDrawPng = makePng({ width: 3, height: 3, rgba: [0, 128, 128, 255] })
  const exportPng = makePng({ width: 2, height: 2, rgba: [255, 0, 0, 255], text: { chara: b64('{"name":"导出角色"}') } })

  // characters
  files['characters/char-card-1.json'] = j({
    id: 'char-card-1',
    specVersion: '2',
    name: '艾琳',
    description: '一位在雨夜酒馆工作的调酒师。',
    personality: '冷静、细心、偶尔毒舌。',
    scenario: '雨夜的酒馆，客人不多。',
    first_mes: '（擦着杯子）欢迎光临。',
    mes_example: '<START>\n{{user}}: 来一杯热红酒。\n{{char}}: 好的，稍等。',
    creator_notes: '合成角色卡（fixture）',
    system_prompt: '扮演艾琳，保持角色一致。',
    post_history_instructions: '回复不超过 120 字。',
    alternate_greetings: ['（抬头）又是这样的雨天。', '（放下杯子）今天想喝点什么？'],
    tags: ['酒馆', '调酒师', '合成'],
    creator: 'fixture',
    character_version: '1.2.0',
    character_book: {
      name: '艾琳的世界书',
      description: '内嵌世界书',
      scan_depth: 4,
      token_budget: 512,
      entries: [{ keys: ['酒馆', '热红酒'], content: '酒馆位于港口边，热红酒是招牌。', enabled: true, insertion_order: 100, position: 'after_char', case_sensitive: false, probability: 100, recursive: false, regex: false, match_whole_words: true, min_activations: 1, sticky: false, cooldown: 0 }],
    },
    extensions: { emotions: { happy: { name: '开心', source: 'emotions/char-card-1/happy.png' }, sad: { name: '难过', source: 'emotions/char-card-1/sad.png' } } },
    depth_prompt: { depth: 4, prompt: '（提示：保持雨夜氛围。）' },
    avatarPath: '@@OLDROOT@@\\characters\\avatars\\char-card-1.png',
    presetId: 'preset-1',
    lorebookIds: ['lore-1'],
    favorite: true,
    created_at: '2026-01-10T00:00:00.000Z',
    updated_at: '2026-02-10T00:00:00.000Z',
  })
  // legacy V1 flat card: missing newer optional fields, specVersion ""
  files['characters/char-card-2-legacy.json'] = j({
    id: 'char-card-2-legacy',
    specVersion: '',
    name: '旧角色',
    description: '旧版 V1 角色卡（缺新字段）。',
    personality: '',
    scenario: '',
    first_mes: '你好，旅人。',
    mes_example: '',
    creator_notes: '',
    system_prompt: '',
    post_history_instructions: '',
    alternate_greetings: [],
    tags: [],
    creator: '',
    character_version: '',
    avatarPath: '@@OLDROOT@@\\characters\\avatars\\char-card-2-legacy.png',
    created_at: '2025-09-01T00:00:00.000Z',
    updated_at: '2025-09-01T00:00:00.000Z',
  })
  files['characters/avatars/char-card-1.png'] = avatar1
  files['characters/avatars/char-card-2-legacy.png'] = avatar2
  files['characters/avatars/persona-persona-1.png'] = personaAvatar
  files['characters/avatars/emotions/char-card-1/happy.png'] = happyPng
  files['characters/avatars/emotions/char-card-1/sad.png'] = sadPng

  // lorebooks (incl. bad JSON + Chinese filename)
  const lore1 = {
    name: '港口世界书',
    description: '港口城市设定',
    scan_depth: 4,
    token_budget: 1024,
    entries: [
      { keys: ['港口', '码头'], content: '港口终年起雾，夜里能听见钟声。', enabled: true, insertion_order: 100, position: 'before_char' },
      { keys: ['钟楼'], keyssecondary: ['午夜'], content: '钟楼在午夜会多敲一下。', constant: false, selective: true, insertion_order: 90, enabled: true, comment: '传说条目' },
    ],
  }
  files['lorebooks/lore-1.json'] = j(lore1)
  files['lorebooks/中文世界书.json'] = j({ name: '中文世界书', entries: [{ keys: ['魔法'], content: '魔法需要等价交换。', enabled: true }] })
  files['lorebooks/lore-bad.json'] = '{ "name": "坏世界书", "entries": [ ' // truncated on purpose
  files['lorebook.json'] = j({ name: '全局世界书', entries: [{ keys: ['系统'], content: '全局生效的设定条目。', constant: true, enabled: true }] })

  // presets + roster index
  files['presets/preset-1.json'] = j({
    id: 'preset-1',
    name: '基础角色扮演',
    description: '带宏占位符的主提示词',
    template: '你是 {{char}}，正在与 {{user}} 对话。\n{{description}}\n{{personality}}',
    is_preset: true,
    created_at: '2026-01-01T00:00:00.000Z',
    enabled: true,
    group: '包A',
    order: 2,
  })
  files['presets/preset-2.json'] = j({ id: 'preset-2', name: '旧预设', description: '缺 enabled/group/order 字段', template: '{{char}} 与 {{user}}', is_preset: false, created_at: '2025-08-01T00:00:00.000Z' })
  files['presets/roster-index.json'] = j({ groupOrder: ['包A', '默认'], entryOrder: { 包A: ['preset-1'] }, updated_at: '2026-02-01T00:00:00.000Z' })

  // tavern sessions
  const tav1 = {
    id: 'tav-1',
    character_id: 'char-card-1',
    character_name: '艾琳',
    persona_id: 'persona-1',
    model_name: 'DeepSeek 主力',
    samplerPresetId: 'sp-1',
    lorebookIds: ['lore-1'],
    summary: '客人在雨夜来到酒馆，点了一杯热红酒。',
    summary_msg_count: 4,
    note: '（雨夜氛围）',
    note_depth: 2,
    note_position: 'in_chat',
    note_role: 'system',
    variables: { 好感: '3', 地点: '酒馆' },
    timedLore: { stickyContents: ['钟楼在午夜会多敲一下。'], cooldownLeft: { 钟楼: 2 } },
    pinned: '客人点了热红酒。',
    groupCharIds: ['char-card-1', 'char-card-2-legacy'],
    activeCharId: 'char-card-1',
    autoRespond: true,
    queueIndex: 1,
    attachments: [{ id: 'att-1', name: '港口地图.txt', content: '港口地图：北为钟楼。', created_at: '2026-03-05T19:00:00.000Z' }],
    title: '雨夜酒馆（第一章）',
    created_at: '2026-03-05T19:59:00.000Z',
    updated_at: '2026-03-05T20:02:00.000Z',
    messages: [
      msg({ id: 'm-t1', conv_id: 'tav-1', role: 'user', content: '（推门而入）雨下得真大。', timestamp: '2026-03-05T20:00:00.000Z', token_count: 10, seq: 1 }),
      // contentDrift: variants[variantIndex] !== content → both values preserved, drift flagged
      { ...msg({ id: 'm-t2', conv_id: 'tav-1', role: 'assistant', content: '欢迎光临', timestamp: '2026-03-05T20:00:05.000Z', token_count: 30, model: '艾琳', reasoning: '思考：雨夜来客。', seq: 2 }), variants: ['欢迎光临', '欢迎来到酒馆', '哦？有客人来了。'], variantIndex: 1 },
      // no drift: variants[variantIndex] === content
      { ...msg({ id: 'm-t3', conv_id: 'tav-1', role: 'assistant', content: '要喝点什么？', timestamp: '2026-03-05T20:00:30.000Z', token_count: 18, model: '艾琳', seq: 3 }), variants: ['要喝点什么？', '想喝什么？'], variantIndex: 0, translation: 'What would you like to drink?' },
      msg({ id: 'm-t4', conv_id: 'tav-1', role: 'system', content: '【系统提示】雨夜，酒馆里只有一位客人。', timestamp: '2026-03-05T20:01:00.000Z', token_count: 12, seq: 4 }),
      msg({ id: 'm-t5', conv_id: 'tav-1', role: 'user', content: '来一杯热红酒。', timestamp: '2026-03-05T20:01:30.000Z', token_count: 6, seq: 5 }),
      { ...msg({ id: 'm-t6', conv_id: 'tav-1', role: 'assistant', content: '', timestamp: '2026-03-05T20:01:40.000Z', token_count: 0, model: '艾琳', seq: 6, error: '连接超时', error_kind: 'timeout' }), variants: [''], variantIndex: 0 },
      msg({ id: 'm-t7', conv_id: 'tav-1', role: 'assistant', content: '（转身去取酒）', timestamp: '2026-03-05T20:02:00.000Z', token_count: 14, model: '艾琳', seq: 7 }),
    ],
  }
  files['tavern/tav-1.json'] = j(tav1)
  files['tavern/tav-2-simple.json'] = j({
    id: 'tav-2-simple',
    character_id: 'char-card-2-legacy',
    character_name: '旧角色',
    title: '简单酒馆会话',
    created_at: '2026-01-20T00:00:00.000Z',
    updated_at: '2026-01-20T00:01:00.000Z',
    messages: [
      msg({ id: 'm-t2-1', conv_id: 'tav-2-simple', role: 'user', content: '你好。', timestamp: '2026-01-20T00:00:10.000Z', token_count: 2, seq: 1 }),
      msg({ id: 'm-t2-2', conv_id: 'tav-2-simple', role: 'assistant', content: '你好，旅人。', timestamp: '2026-01-20T00:01:00.000Z', token_count: 6, model: '旧角色', seq: 2 }),
    ],
  })
  files['tavern/酒馆会话-三.json'] = j({
    id: '酒馆会话-三',
    character_id: '',
    character_name: '',
    model_name: 'OpenAI 兼容',
    title: '群聊·中文文件名',
    groupCharIds: ['char-card-1', 'char-card-2-legacy'],
    activeCharId: 'char-card-1',
    autoRespond: false,
    queueIndex: 0,
    created_at: '2026-03-06T00:00:00.000Z',
    updated_at: '2026-03-06T00:02:00.000Z',
    messages: [
      msg({ id: 'm-t3-1', conv_id: '酒馆会话-三', role: 'user', content: '（看向两人）谁先来？', timestamp: '2026-03-06T00:00:10.000Z', token_count: 7, seq: 1 }),
      msg({ id: 'm-t3-2', conv_id: '酒馆会话-三', role: 'assistant', content: '我先来。', timestamp: '2026-03-06T00:01:00.000Z', token_count: 4, model: '艾琳', seq: 2 }),
      msg({ id: 'm-t3-3', conv_id: '酒馆会话-三', role: 'assistant', content: '那我补充一句。', timestamp: '2026-03-06T00:02:00.000Z', token_count: 6, model: '旧角色', seq: 3 }),
    ],
  })
  files['tavern/tav-bad.json'] = '{ 这条不是合法 JSON'

  // simulation sessions
  files['simulation/sim-1.json'] = j({
    id: 'sim-1',
    title: '王国兴衰·第一章',
    created_at: '2026-03-06T10:00:00.000Z',
    updated_at: '2026-03-06T10:30:00.000Z',
    type: 'story',
    stateMode: 'table',
    pacing: 'turn',
    stateUpdate: 'every',
    autoRounds: 3,
    setup: '中世纪王国遭遇大旱，玩家是国王的顾问。',
    worldState: '旱灾持续，粮价上涨。',
    stateTable: { 王都: '人口 10 万，存粮 30%', 邻国: '态度：观望' },
    timeLabel: '第 3 天',
    timeline: [
      { time: '第 1 天', event: '旱灾开始', kind: 'event' },
      { time: '第 1 天', event: '首次状态刷新', kind: 'log' },
      { time: '第 2 天', event: '使者出发', kind: 'milestone' },
    ],
    model_name: 'DeepSeek 主力',
    samplerPresetId: 'sp-1',
    summary: '王国遭遇旱灾，国王派出使者。',
    summary_msg_count: 2,
    stateSyncCount: 1,
    note: '（保持严肃基调）',
    pinned: '存粮 30%。',
    anchor: '回锚摘要：旱灾第 1 天。',
    anchor_msg_count: 4,
    observerMode: false,
    messages: [
      msg({ id: 'm-s1', conv_id: 'sim-1', role: 'user', content: '开始推演：王国遭遇旱灾。', timestamp: '2026-03-06T10:00:10.000Z', token_count: 9, seq: 1 }),
      msg({ id: 'm-s2', conv_id: 'sim-1', role: 'assistant', content: '第 1 天：田地里裂开了口子。', timestamp: '2026-03-06T10:00:20.000Z', token_count: 20, model: 'DeepSeek 主力', seq: 2 }),
      msg({ id: 'm-s3', conv_id: 'sim-1', role: 'system', content: '【状态刷新】粮仓：-5%', timestamp: '2026-03-06T10:00:25.000Z', token_count: 8, seq: 3 }),
      msg({ id: 'm-s4', conv_id: 'sim-1', role: 'user', content: '派使者去邻国求援。', timestamp: '2026-03-06T10:10:00.000Z', token_count: 9, seq: 4 }),
      msg({ id: 'm-s5', conv_id: 'sim-1', role: 'assistant', content: '第 2 天：使者出发了。', timestamp: '2026-03-06T10:10:10.000Z', token_count: 12, model: 'DeepSeek 主力', seq: 5 }),
      msg({ id: 'm-s6', conv_id: 'sim-1', role: 'assistant', content: '', timestamp: '2026-03-06T10:11:00.000Z', token_count: 0, model: 'DeepSeek 主力', seq: 6, error: '模型拒绝：内容不合规', error_kind: 'rejected' }),
    ],
  })
  files['simulation/sim-2-legacy.json'] = j({
    id: 'sim-2-legacy',
    title: '沙盒·旧版',
    created_at: '2025-12-15T00:00:00.000Z',
    updated_at: '2025-12-15T00:05:00.000Z',
    type: 'sandbox',
    stateMode: 'text',
    pacing: 'time',
    stateUpdate: 'lazy',
    autoRounds: 1,
    setup: '',
    worldState: '',
    stateTable: {},
    timeLabel: '',
    timeline: [],
    messages: [
      msg({ id: 'm-s2-1', conv_id: 'sim-2-legacy', role: 'user', content: '开始沙盒。', timestamp: '2025-12-15T00:00:10.000Z', token_count: 4, seq: 1 }),
      msg({ id: 'm-s2-2', conv_id: 'sim-2-legacy', role: 'assistant', content: '世界开始运转。', timestamp: '2025-12-15T00:05:00.000Z', token_count: 8, model: 'Legacy Model', seq: 2 }),
    ],
  })
  files['simulation/sim-bad.json'] = '{'

  // adapters (api_key_encrypted is PLAINTEXT in v0.5.0 despite its name)
  const adapterBase = {
    request_method: 'POST',
    request_headers: { 'Content-Type': 'application/json', Authorization: 'Bearer {{api_key}}' },
    sse_enabled: true,
    sse_data_prefix: 'data: ',
    sse_done_marker: '[DONE]',
    sse_content_path: 'choices[0].delta.content',
    response_content_path: 'choices[0].message.content',
    category: 'custom',
    is_preset: false,
  }
  files['adapters/adp-simple-1.json'] = j({
    id: 'adp-simple-1',
    name: '我的中转站',
    mode: 'simple',
    api_url: 'https://relay.example.invalid/v1',
    api_key_encrypted: PLAINTEXT_THAT_MUST_NEVER_REACH_V6.adapter_simple_1,
    ...adapterBase,
    request_body_template: '{"model":"{{model}}","messages":{{messages}},"stream":true}',
    created_at: '2026-01-15T00:00:00.000Z',
    updated_at: '2026-01-15T00:00:00.000Z',
  })
  files['adapters/adp-advanced-2.json'] = j({
    id: 'adp-advanced-2',
    name: '高级模板（自定义）',
    mode: 'advanced',
    api_url: 'https://adv.example.invalid/api/chat',
    api_key_encrypted: PLAINTEXT_THAT_MUST_NEVER_REACH_V6.adapter_adv_2,
    request_method: 'POST',
    request_headers: { 'Content-Type': 'application/json', 'x-api-key': '{{api_key}}' },
    request_body_template: '{"input":{"messages":[{"role":"{{role}}","content":"{{content}}"}]},"model":"{{model}}"}',
    sse_enabled: false,
    sse_data_prefix: '',
    sse_done_marker: '',
    sse_content_path: '',
    response_content_path: 'output.text',
    category: 'custom',
    is_preset: false,
    created_at: '2026-01-16T00:00:00.000Z',
    updated_at: '2026-01-16T00:00:00.000Z',
  })
  files['adapters/adp-empty-key.json'] = j({
    id: 'adp-empty-key',
    name: '无密钥本地模板',
    mode: 'simple',
    api_url: 'http://127.0.0.1:8000/v1',
    api_key_encrypted: '',
    ...adapterBase,
    request_body_template: '{"model":"{{model}}","messages":{{messages}}}',
    created_at: '2026-01-17T00:00:00.000Z',
    updated_at: '2026-01-17T00:00:00.000Z',
  })
  files['adapters/adp-中文%3.json'] = j({
    id: 'adp-中文%',
    name: '中文适配器',
    mode: 'simple',
    api_url: 'https://cn.example.invalid/v1',
    api_key_encrypted: PLAINTEXT_THAT_MUST_NEVER_REACH_V6.adapter_cn_3,
    ...adapterBase,
    request_body_template: '{"model":"{{model}}","messages":{{messages}}}',
    created_at: '2026-01-18T00:00:00.000Z',
    updated_at: '2026-01-18T00:00:00.000Z',
  })
  files['adapters/bad-adapter.json'] = '{ "id": "bad-adapter", '

  // user games (games/<id>/manifest.json + entry + assets)
  files['games/user-snake/manifest.json'] = j({
    schemaVersion: 1,
    id: 'user-snake',
    name: '贪吃蛇 Pro',
    description: '用户导入的贪吃蛇',
    category: 'casual',
    controls: { move: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'], pause: ['p'] },
    hasScore: true,
    hasSave: true,
    entry: 'game.js',
  })
  files['games/user-snake/game.js'] = "export function mount(container, api) {\n  container.textContent = 'snake (fixture)';\n}\n"
  files['games/user-snake/assets/logo.png'] = makePng({ width: 4, height: 4, rgba: [0, 200, 100, 255] })
  files['games/user-maze/manifest.json'] = j({ schemaVersion: 1, id: 'user-maze', name: '迷宫', entry: 'game.mjs' })
  files['games/user-maze/game.mjs'] = "export default { mount(container) { container.textContent = 'maze (fixture)'; } };\n"

  // user plugins v2 (plugins/<id>/manifest.json + entry)
  files['plugins/hello-panel/manifest.json'] = j({
    schemaVersion: 2,
    id: 'hello-panel',
    name: '你好面板',
    version: '1.0.0',
    description: '示例用户插件（fixture）',
    author: 'fixture',
    icon: 'Puzzle',
    category: 'work',
    scope: { level: 'global' },
    panel: { id: 'hello-panel', labelKey: '你好面板', group: '工具' },
    commands: [{ id: 'say-hi', title: '打招呼' }],
    tools: [{ id: 'hello', title: '你好工具', description: '返回问候', parameters: { type: 'object', properties: {} } }],
    permissions: ['notify', 'storage', 'settings'],
    entry: 'index.js',
  })
  files['plugins/hello-panel/index.js'] = "export function activate(ctx) {\n  ctx.log?.('hello-panel activated (fixture)');\n}\nexport function deactivate() {}\n"
  files['plugins/hello-panel/README.txt'] = '合成用户插件（fixture）——不包含可执行的真实逻辑。'
  files['plugins/disabled-tool/manifest.json'] = j({ schemaVersion: 2, id: 'disabled-tool', name: '停用工具', version: '0.1.0', category: 'work', permissions: ['storage'], entry: 'main.mjs' })
  files['plugins/disabled-tool/main.mjs'] = 'export function activate() {}\n'
  files['plugins/broken-manifest/manifest.json'] = '{ bad manifest json'

  // knowledge dirs (disk truth for documents)
  files['knowledge/kb-both/guide.md'] = '磁盘版正文 v2 —— 与 sled 不一致。\n\n迁移对账判据：D1–D6。\n'
  files['knowledge/kb-both/extra.txt'] = '只在磁盘的文档：量子计算入门。'
  files['knowledge/dir-only-kb/readme.txt'] = '只在目录里的知识库：本地部署笔记。'

  // generated images (named by draw_history image_path)
  files['generated/draw-0001.png'] = drawPng
  files['generated/sub/nested-draw.png'] = nestedDrawPng

  // exports
  files['exports/char-card-1.png'] = exportPng
  files['exports/export-note.txt'] = '导出物示例文本。'
  files['exports/user-snake.mychat-game'] = 'PK-fake-zip-archive-for-fixture (.mychat-game)'
  files['exports/角色-艾琳.png'] = exportPng

  // reports (4 categories + baseline/extra.json)
  files['reports/plugin-load-error/1767225600000-err1.json'] = j({ time: 1767225600000, category: 'plugin-load-error', pluginId: 'broken-plugin', phase: 'cold', stage: 'import', message: '导入失败：语法错误', stack: 'SyntaxError: Unexpected token' })
  files['reports/plugin-hot-start/1767225600000-hot1.json'] = j({ time: 1767225600000, category: 'plugin-hot-start', pluginId: 'hello-panel', phase: 'hot', stage: 'activate', message: '热启动失败示例' })
  files['reports/baseline/1767225600000-baseline.json'] = j({ time: 1767225600000, category: 'baseline', id: 'baseline', models: [], kv: [] })
  files['reports/baseline/extra.json'] = j({ model_extra: ['x'], updated_at: '2026-01-01T00:00:00.000Z' })
  files['reports/plugin-mode-changes/1767225600000-change1.json'] = j({ id: 'change-1', time: 1767225600000, category: 'plugin-mode-changes', path: 'src/panels/x.ts', action: 'accepted', accepted_at: 1767225650000 })

  // protection + plugin-mode + app_mode + misc root files
  files['protection/protected.json'] = j({
    version: 1,
    algorithm: 'sha256',
    files: [
      { path: 'src-tauri/src/guard.rs', sha256: sha256Hex('fixture guard.rs content') },
      { path: 'src-tauri/src/protection.rs', sha256: sha256Hex('fixture protection.rs content') },
    ],
  })
  files['protection/status.json'] = j({ checked_at: 1767225600000, ok: true, readonly: false, violations: [] })
  files['plugin-mode/pending/change-1.json'] = j({ id: 'change-1', time: 1767225600000, path: 'src/panels/x.ts', old_exists: true, old_content: '// old', new_content: '// new' })
  files['plugin-mode/changes/change-0.json'] = j({ id: 'change-0', time: 1767225500000, path: 'src/a.ts', old_exists: false, old_content: null, new_content: '// new file', action: 'accepted', accepted_at: 1767225550000 })
  files['plugin-mode/snapshots/snap-1/content'] = 'original file content snapshot (fixture)\n'

  // root files
  files['app_mode.txt'] = 'plugin'
  files['schema_version.txt'] = '3'
  files['startup.marker'] = 'ok'
  files['chat_errors.log'] = '[2026-03-01T08:00:00Z] DB_CORRUPT: list_msgs: key=m:conv-alpha:broken-json (EOF)\n'
  // non-migrated (derived / re-downloadable / shared binary dir)
  files['updates/app-0.5.1-update.part'] = 'partial-download-marker'
  files['components/llama/llama-server.stub'] = 'stub-binary-marker (not a real binary)'
  files['components/whisper/readme.txt'] = 'stub component dir'

  // ── localStorage (all known keys + 3 unknown keys) ───────────────────────
  const localStorage = {
    fav_convs: j(['conv-alpha', 'conv-beta', 'conv-gamma']),
    arc_convs: j(['conv-beta', 'conv-空会话']),
    chat_projects: j({ 'conv-alpha': '项目甲', 'conv-gamma': '项目乙', 'conv-beta': '项目甲', 'conv-ghost': '孤儿项目' }),
    conv_active_work: 'conv-alpha',
    conv_active_chat: 'conv-gamma',
    'conv_kb:conv-alpha': j(['kb-both', 'kb-sled-only']),
    'conv_kb:conv-gamma': j(['kb-big']),
    quick_replies: j([{ id: 'qr-custom-1', name: '旁白', template: '（旁白）{{input}}', icon: '🎬' }]),
    prompt_chains: j([{ id: 'chain-1', name: '三步润色', description: '摘要→扩写→润色', steps: ['总结：{{input}}', '扩写：{{input}}', '润色：{{input}}'] }]),
    theme: 'dark',
    accentHue: '262',
    fontSize: 'medium',
    locale: 'zh',
    nav_panel: 'chat',
    sidebar_collapsed: '1',
    chat_convlist_collapsed: '0',
    category_shell_v1: j({ top: 'entertain', scopes: { chat: { level: 'global' } } }),
    'voice.modelTier': 'small',
    'my-chat.backupDir': 'D:\\my-chat-backups',
    search_history_v1: j(['量子计算', 'Rust sled', '酒馆 角色卡']),
    bg_tasks: j([{ id: 'task-1', title: '批量摘要', progress: 100, status: 'done', result: '完成 12 条', created_at: '2026-03-01T09:00:00.000Z' }]),
    work_sub_mode: 'chat',
    work_auto_summarize: '1',
    work_temp_mode: '0',
    tavern_auto_translate: '1',
    tavern_auto_summarize: '0',
    tavern_auto_swipe: '1',
    tavern_translate_target: '中文',
    sim_auto_summarize: '1',
    kb_meta: j({ 'kb-both': { source_type: 'local', verified: true, source_url: '' }, 'dir-only-kb': { source_type: 'url', verified: false, source_url: 'https://example.invalid/docs' } }),
    games_scores_v1: j({ snake: { best: 1200, plays: 8, updatedAt: 1767225600000 }, '2048': { best: 4096, plays: 2, updatedAt: 1767225500000 }, brokenScoreGame: { best: 'not-a-number', plays: 1, updatedAt: 1 } }),
    games_saves_v1: j({ snake: { snake: [{ x: 1, y: 2 }], dir: 'up', score: 300 }, maze: { level: 3, moves: 42 } }),
    games_keybinds_v1: j({ snake: { up: ['ArrowUp', 'w'], down: ['ArrowDown', 's'] } }),
    sim_defaults: j({ type: 'story', stateMode: 'text', pacing: 'turn', stateUpdate: 'every', autoRounds: 5, setup: '中世纪王国' }),
    app_plugins_enabled_v1: j({ 'hello-panel': true, 'disabled-tool': false, 'ghost-plugin': true }),
    'app_plugin_storage_v1:hello-panel:token': 'hello-panel-saved-value-1',
    'app_plugin_storage_v1:hello-panel:prefs': j({ color: 'teal', n: 3 }),
    'app_plugin_storage_v1:disabled-tool:data': 'disabled-tool-data',
    'plugin_setting:hello-panel:api_base': 'https://plugin.example.invalid/api',
    plugin_enabled: j(['translator', 'summarizer']),
    plugin_records_v1: j([{ ...weatherManifest, enabled: true }]),
    plugin_deleted_ids_v1: j(['old-plugin-x']),
    plugin_http_grants_v1: j(['weather-v1::get-weather']),
    fetched_models_cache: j({ timestamp: 1767225600000, models: ['m1', 'm2'] }),
    cache_stats: j([{ ts: 1767225600000, hits: 10, misses: 2 }]),
    __baseline_probe__: 'probe-value',
    // 3 unknown keys (must be raw-archived + listed in report warnings, never dropped)
    zz_unknown_key_1: 'opaque-value-1',
    实验性开关: 'true',
    'some.third.party.cache': j({ x: 1 }),
  }

  // ── fixture manifest ─────────────────────────────────────────────────────
  const allTrees = [
    'conversations',
    'messages',
    'models',
    'settings',
    'knowledge_bases',
    'knowledge_files',
    'knowledge_chunks',
    'memories',
    'skills',
    'mcp_servers',
    'mcp_permissions',
    'mcp_grants',
    'mcp_audit',
    'mcp_lite_tools',
    'teams',
    'team_messages',
    'draw_history',
    'plugins',
    'db_meta',
  ]
  for (const t of allTrees) {
    if (!trees[t]) throw new Error(`generator bug: tree ${t} missing`)
  }
  const treeOrder = {}
  for (const t of [...allTrees, 'zzz_unknown']) treeOrder[t] = trees[t]
  const countKeys = obj => Object.keys(obj).length
  const expectations = {
    trees: [...allTrees, 'zzz_unknown'],
    treeCounts: Object.fromEntries(Object.entries(treeOrder).map(([k, v]) => [k, countKeys(v)])),
    conversations: countKeys(trees.conversations),
    messages: countKeys(trees.messages),
    models: countKeys(trees.models),
    settings: countKeys(trees.settings),
    localStorageKeys: Object.keys(localStorage).length,
    localStorageUnknownKeys: ['zz_unknown_key_1', '实验性开关', 'some.third.party.cache'],
    corruptJsonRecords: [
      'messages/m:conv-alpha:broken-json',
      'models/m:坏模型记录',
      'knowledge_bases/kb:kb-broken',
      'knowledge_files/kf:kb-bad-record',
      'knowledge_chunks/kc:kb-big:bigdoc.txt:bad',
      'memories/mem:mem-bad',
      'skills/sk:sk-bad',
      'mcp_servers/ms:ms-bad',
      'mcp_permissions/mp:3f2a\u001fbroken',
      'team_messages/tm:team-1:broken',
      'draw_history/dh:bad',
      'plugins/pl:broken',
    ],
    badJsonFiles: ['lorebooks/lore-bad.json', 'tavern/tav-bad.json', 'simulation/sim-bad.json', 'adapters/bad-adapter.json', 'plugins/broken-manifest/manifest.json'],
    lockedSecrets: 2,
    vaultEntriesExpected: { 'model-key': 2, setting: 7, 'mcp-env': 4, 'template-key': 3 },
    derivedGalleryAssets: 3,
    sessionCount: { work: 4, tavern: 3, sim: 2 },
  }

  return {
    fixture: {
      format: 'mychat-legacy-v050-fixture@1',
      name: 'kitchen-sink',
      description: '02 §11.2 kitchen-sink: all 19 sled trees + unknown tree + corrupt JSON + plaintext adapter keys + DPAPI ciphertexts (runtime), full disk tree, full localStorage key set.',
      appVersion: '0.5.0',
      sledSchemaVersion: 3,
      appMode: 'plugin',
      emptyDirs: ['conversations', 'skills'],
      localStorageFile: 'localstorage.json',
      diskDir: 'disk',
      secrets: SECRETS_BLOCK,
      sled: { trees: treeOrder },
      expectations,
    },
    localStorage,
    files,
  }
}

// ════════════════════════════════════════════════════════════════════════════
// writer
// ════════════════════════════════════════════════════════════════════════════
function writeFixture(name, built) {
  const dir = path.join(OUT_ROOT, name)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(path.join(dir, 'disk'), { recursive: true })
  writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(built.fixture, null, 2) + '\n', 'utf8')
  writeFileSync(path.join(dir, 'localstorage.json'), JSON.stringify(built.localStorage, null, 2) + '\n', 'utf8')
  for (const [rel, content] of Object.entries(built.files)) {
    const abs = path.join(dir, 'disk', ...rel.split('/'))
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, typeof content === 'string' ? content : content)
  }
  return dir
}

function listTree(dir) {
  const out = []
  const walk = rel => {
    for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) walk(r)
      else out.push(r)
    }
  }
  walk('')
  return out
}

function snapshotTree(dir) {
  const snap = {}
  for (const rel of listTree(dir)) {
    const buf = readFileSync(path.join(dir, rel))
    snap[rel] = sha256Hex(buf)
  }
  return snap
}

const minimal = buildMinimal()
const kitchen = buildKitchenSink()

if (process.argv.includes('--check')) {
  // Re-generate into a temp dir and compare hashes with the checked-in fixtures.
  const tmpRoot = path.join(OUT_ROOT, '.check-tmp')
  rmSync(tmpRoot, { recursive: true, force: true })
  const saved = OUT_ROOT
  // writeFixture writes under OUT_ROOT; emulate by temporarily pointing through a copy check
  let ok = true
  for (const [name, built] of [
    ['minimal', minimal],
    ['kitchen-sink', kitchen],
  ]) {
    const before = snapshotTree(path.join(saved, name))
    const tmpDir = path.join(tmpRoot, name)
    mkdirSync(path.join(tmpDir, 'disk'), { recursive: true })
    writeFileSync(path.join(tmpDir, 'fixture.json'), JSON.stringify(built.fixture, null, 2) + '\n', 'utf8')
    writeFileSync(path.join(tmpDir, 'localstorage.json'), JSON.stringify(built.localStorage, null, 2) + '\n', 'utf8')
    for (const [rel, content] of Object.entries(built.files)) {
      const abs = path.join(tmpDir, 'disk', ...rel.split('/'))
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, content)
    }
    const after = snapshotTree(tmpDir)
    const beforeKeys = Object.keys(before).sort()
    const afterKeys = Object.keys(after).sort()
    const same = j(beforeKeys) === j(afterKeys) && beforeKeys.every(k => before[k] === after[k])
    if (!same) {
      ok = false
      console.error(`[gen-fixtures] ${name}: checked-in fixture differs from generator output`)
    }
  }
  rmSync(tmpRoot, { recursive: true, force: true })
  console.log(ok ? '[gen-fixtures] --check: fixtures up to date' : '[gen-fixtures] --check: FAILED')
  process.exit(ok ? 0 : 1)
}

const dirA = writeFixture('minimal', minimal)
const dirB = writeFixture('kitchen-sink', kitchen)
const count = dir => listTree(dir).length
console.log(`[gen-fixtures] wrote ${path.relative(process.cwd(), dirA)} (${count(dirA)} files) and ${path.relative(process.cwd(), dirB)} (${count(dirB)} files)`)

/**
 * @mychat/kernel-providers — the 16 provider preset cards (03-product-ui-ecosystem §7.1) as data,
 * with credential references finalised by 00-FREEZE R18 / FR-CRED-2 (`MYCHAT_MODEL_<ROUTE>`).
 *
 * Pure data + lookup helpers; no I/O, no DSH imports. Consumed by the `providers` Remote namespace
 * (`presets()`, `routes.put()` preset defaults, `routes.importLegacy()` route targeting) and by the
 * unit tests. Base URLs of built-in routes are the pi-ai catalog defaults; custom routes carry the
 * endpoint and protocol explicitly because pi-ai ships no catalog entry for them.
 */

export type PresetCategory = 'official' | 'domestic' | 'aggregator' | 'local'

export interface PresetModel {
  id: string
  name?: string
}

export interface PresetCard {
  /** Legacy preset id (`preset-*`, 03 §7.1 first column). */
  id: string
  name: string
  category: PresetCategory
  /** pi-ai route id this preset maps to (FC-10). */
  routeId: string
  /** `builtin`: a route pi-ai's installed catalog already describes; `custom`: declared by my-chat. */
  routeKind: 'builtin' | 'custom'
  /** Wire protocol; null on builtin routes means "use the installed catalog's protocol". */
  api: 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai' | null
  /** Display hint for builtin routes whose protocol comes from the catalog. */
  apiHint?: string
  /** Recommended endpoint; null for the dynamic local llama-server route. */
  baseURL: string | null
  /** Old my-chat preset `api_url` (03 §7.1 column 4). */
  legacyApiUrl: string
  /** Normalized URLs that identify "the preset's default endpoint" during legacy import (FR-MODEL-1). */
  matchBaseUrls: string[]
  /** Vault credential reference (R18); null for local routes. */
  credentialRef: string | null
  /** Example / default model ids (empty = endpoint discovery or the catalog). */
  defaultModels: PresetModel[]
  /** Route-level compat switches to seed on creation (optional). */
  compat?: Record<string, unknown>
  /** False when protocol/endpoint compatibility is unverified in DSH source (cohere, qianfan). */
  verified: boolean
  notes: string
  /** Old `model.provider` spellings (besides `id` and `routeId`) that identify this preset. */
  providerAliases: string[]
  /** Additional optional built-in pi-ai routes mentioned by the design for this vendor. */
  optionalBuiltinRoutes?: string[]
}

const OPENAI_COMPAT = 'openai-completions' as const

export const PRESET_CARDS: readonly PresetCard[] = Object.freeze([
  {
    id: 'preset-openai', name: 'OpenAI (GPT)', category: 'official', routeId: 'openai', routeKind: 'builtin',
    api: null, apiHint: 'openai-responses', baseURL: 'https://api.openai.com/v1', legacyApiUrl: 'https://api.openai.com',
    matchBaseUrls: ['https://api.openai.com/v1', 'https://api.openai.com'], credentialRef: 'MYCHAT_MODEL_OPENAI',
    defaultModels: [], verified: true,
    notes: 'pi-ai 目录内置（默认 openai-responses）；可 models[] 覆盖；需严格等价旧行为可用自定义 openai-completions + 同 baseURL',
    providerAliases: ['openai'],
  },
  {
    id: 'preset-claude', name: 'Anthropic Claude', category: 'official', routeId: 'anthropic', routeKind: 'builtin',
    api: 'anthropic-messages', baseURL: 'https://api.anthropic.com', legacyApiUrl: 'https://api.anthropic.com/v1',
    matchBaseUrls: ['https://api.anthropic.com', 'https://api.anthropic.com/v1'], credentialRef: 'MYCHAT_MODEL_ANTHROPIC',
    defaultModels: [], verified: true,
    notes: 'pi-ai 目录内置 anthropic-messages（工具/思考/提示缓存可用）；旧拼接模板废弃',
    providerAliases: ['anthropic', 'claude'],
  },
  {
    id: 'preset-gemini', name: 'Google Gemini', category: 'official', routeId: 'google', routeKind: 'builtin',
    api: 'google-generative-ai', baseURL: 'https://generativelanguage.googleapis.com/v1beta',
    legacyApiUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    matchBaseUrls: ['https://generativelanguage.googleapis.com/v1beta', 'https://generativelanguage.googleapis.com'],
    credentialRef: 'MYCHAT_MODEL_GOOGLE', defaultModels: [], verified: true,
    notes: 'pi-ai 目录内置原生 google-generative-ai；旧 contents 拼接模板废弃',
    providerAliases: ['google', 'gemini'],
  },
  {
    id: 'preset-deepseek', name: 'DeepSeek', category: 'official', routeId: 'deepseek', routeKind: 'builtin',
    api: null, apiHint: 'openai-completions', baseURL: 'https://api.deepseek.com', legacyApiUrl: 'https://api.deepseek.com',
    matchBaseUrls: ['https://api.deepseek.com', 'https://api.deepseek.com/v1'], credentialRef: 'MYCHAT_MODEL_DEEPSEEK',
    defaultModels: [], verified: true,
    notes: 'pi-ai 目录内置路由（统一路线）；deepseek-official（dsh-llm-deepseek）未随 my-chat vendor，不启用',
    providerAliases: ['deepseek'],
    optionalBuiltinRoutes: ['deepseek-official'],
  },
  {
    id: 'preset-tongyi', name: '通义 Qwen', category: 'domestic', routeId: 'qwen-dashscope', routeKind: 'custom',
    api: OPENAI_COMPAT, baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    legacyApiUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    matchBaseUrls: ['https://dashscope.aliyuncs.com/compatible-mode/v1'], credentialRef: 'MYCHAT_MODEL_QWEN_DASHSCOPE',
    defaultModels: [{ id: 'qwen-max' }, { id: 'qwen-plus' }, { id: 'qwen-turbo' }], verified: true,
    notes: '自定义路由；示例模型可经「从端点发现模型」替换；pi-ai 目录中的 qwen-token-plan* 是另一端点',
    providerAliases: ['qwen-dashscope', 'dashscope', 'qwen'],
  },
  {
    id: 'preset-wenxin', name: '百度文心', category: 'domestic', routeId: 'qianfan', routeKind: 'custom',
    api: OPENAI_COMPAT, baseURL: 'https://qianfan.baidubce.com/v2', legacyApiUrl: 'https://qianfan.baidubce.com/v2',
    matchBaseUrls: ['https://qianfan.baidubce.com/v2'], credentialRef: 'MYCHAT_MODEL_QIANFAN',
    defaultModels: [], verified: false,
    notes: '千帆 v2 的 OpenAI 兼容性与 Bearer 鉴权未在 DSH 源码验证；旧模板实际不发送 key，迁移后请重新填 key 并填写模型（ernie-*）',
    providerAliases: ['qianfan', 'wenxin', 'ernie'],
  },
  {
    id: 'preset-zhipu', name: '智谱 AI (GLM)', category: 'domestic', routeId: 'zhipu', routeKind: 'custom',
    api: OPENAI_COMPAT, baseURL: 'https://open.bigmodel.cn/api/paas/v4', legacyApiUrl: 'https://open.bigmodel.cn/api/paas/v4',
    matchBaseUrls: ['https://open.bigmodel.cn/api/paas/v4'], credentialRef: 'MYCHAT_MODEL_ZHIPU',
    defaultModels: [{ id: 'glm-4.5' }, { id: 'glm-4-flash' }], verified: true,
    notes: '保留旧 baseURL；可选内置 zai-coding-cn 是 Coding Plan 专用端点，不能直接替换',
    providerAliases: ['zhipu', 'glm'],
    optionalBuiltinRoutes: ['zai-coding-cn'],
  },
  {
    id: 'preset-minimax', name: 'MiniMax (海螺)', category: 'domestic', routeId: 'minimax-openai', routeKind: 'custom',
    api: OPENAI_COMPAT, baseURL: 'https://api.minimax.chat/v1', legacyApiUrl: 'https://api.minimax.chat/v1',
    matchBaseUrls: ['https://api.minimax.chat/v1', 'https://api.minimaxi.com/v1'], credentialRef: 'MYCHAT_MODEL_MINIMAX_OPENAI',
    defaultModels: [], verified: true,
    notes: '保留旧协议/端点；可选内置 minimax-cn 为 anthropic-messages 端点，不能直接替换',
    providerAliases: ['minimax', 'minimax-openai'],
    optionalBuiltinRoutes: ['minimax-cn'],
  },
  {
    id: 'preset-moonshot', name: 'Kimi (Moonshot)', category: 'domestic', routeId: 'moonshotai-cn', routeKind: 'builtin',
    api: null, apiHint: 'openai-completions', baseURL: 'https://api.moonshot.cn/v1', legacyApiUrl: 'https://api.moonshot.cn/v1',
    matchBaseUrls: ['https://api.moonshot.cn/v1'], credentialRef: 'MYCHAT_MODEL_MOONSHOTAI_CN',
    defaultModels: [], verified: true, notes: 'pi-ai 目录内置路由；海外版 moonshotai 可选',
    providerAliases: ['moonshot', 'moonshotai', 'moonshotai-cn', 'kimi'],
    optionalBuiltinRoutes: ['moonshotai'],
  },
  {
    id: 'preset-lingyi', name: '零一万物 Yi', category: 'domestic', routeId: 'lingyi', routeKind: 'custom',
    api: OPENAI_COMPAT, baseURL: 'https://api.lingyiwanwu.com/v1', legacyApiUrl: 'https://api.lingyiwanwu.com/v1',
    matchBaseUrls: ['https://api.lingyiwanwu.com/v1'], credentialRef: 'MYCHAT_MODEL_LINGYI',
    defaultModels: [], verified: true, notes: '不在 pi-ai 内置目录；服务现状未测；需用户填写模型（yi-*）',
    providerAliases: ['lingyi'],
  },
  {
    id: 'preset-siliconflow', name: '硅基流动 SiliconFlow', category: 'domestic', routeId: 'siliconflow', routeKind: 'custom',
    api: OPENAI_COMPAT, baseURL: 'https://api.siliconflow.cn/v1', legacyApiUrl: 'https://api.siliconflow.cn/v1',
    matchBaseUrls: ['https://api.siliconflow.cn/v1'], credentialRef: 'MYCHAT_MODEL_SILICONFLOW',
    defaultModels: [], verified: true, notes: '不在 pi-ai 内置目录；需用户填写模型（如 deepseek-ai/DeepSeek-V3）',
    providerAliases: ['siliconflow'],
  },
  {
    id: 'preset-openrouter', name: 'OpenRouter', category: 'aggregator', routeId: 'openrouter', routeKind: 'builtin',
    api: null, apiHint: 'openai-completions', baseURL: 'https://openrouter.ai/api/v1', legacyApiUrl: 'https://openrouter.ai/api/v1',
    matchBaseUrls: ['https://openrouter.ai/api/v1'], credentialRef: 'MYCHAT_MODEL_OPENROUTER',
    defaultModels: [], verified: true, notes: 'pi-ai 目录内置路由',
    providerAliases: ['openrouter'],
  },
  {
    id: 'preset-groq', name: 'Groq', category: 'official', routeId: 'groq', routeKind: 'builtin',
    api: null, apiHint: 'openai-completions', baseURL: 'https://api.groq.com/openai/v1', legacyApiUrl: 'https://api.groq.com/openai/v1',
    matchBaseUrls: ['https://api.groq.com/openai/v1'], credentialRef: 'MYCHAT_MODEL_GROQ',
    defaultModels: [], verified: true, notes: 'pi-ai 目录内置路由',
    providerAliases: ['groq'],
  },
  {
    id: 'preset-mistral', name: 'Mistral AI', category: 'official', routeId: 'mistral', routeKind: 'builtin',
    api: null, apiHint: 'openai-completions', baseURL: 'https://api.mistral.ai', legacyApiUrl: 'https://api.mistral.ai',
    matchBaseUrls: ['https://api.mistral.ai', 'https://api.mistral.ai/v1'], credentialRef: 'MYCHAT_MODEL_MISTRAL',
    defaultModels: [], verified: true, notes: 'pi-ai 目录内置路由',
    providerAliases: ['mistral'],
  },
  {
    id: 'preset-cohere', name: 'Cohere', category: 'official', routeId: 'cohere', routeKind: 'custom',
    api: OPENAI_COMPAT, baseURL: 'https://api.cohere.ai/compatibility/v1', legacyApiUrl: 'https://api.cohere.ai',
    matchBaseUrls: ['https://api.cohere.ai', 'https://api.cohere.com', 'https://api.cohere.ai/compatibility/v1'],
    credentialRef: 'MYCHAT_MODEL_COHERE', defaultModels: [], verified: false,
    notes: 'OpenAI 兼容端点（https://api.cohere.ai/compatibility/v1）为推断值、未验证；保底走 mychat-llm-template 旧模板桥',
    providerAliases: ['cohere'],
  },
  {
    id: 'preset-ollama', name: 'Ollama (Local)', category: 'local', routeId: 'ollama', routeKind: 'custom',
    api: OPENAI_COMPAT, baseURL: 'http://127.0.0.1:11434/v1', legacyApiUrl: 'http://localhost:11434/v1',
    matchBaseUrls: ['http://localhost:11434/v1', 'http://127.0.0.1:11434/v1'], credentialRef: null,
    defaultModels: [], compat: { supportsDeveloperRole: false, supportsReasoningEffort: false }, verified: true,
    notes: '本地路由无需凭据（省略 apiKeyEnv）；模型可由 GET /v1/models 发现；compat 建议按模型设置',
    providerAliases: ['ollama'],
  },
])

/** Built-in llama-server (my-chat managed GGUF runtime) — not one of the 16 legacy presets, but a card. */
export const LOCAL_LLAMA_CARD: PresetCard = Object.freeze({
  id: 'local-runtime-llama', name: '内置 llama-server (本地 GGUF)', category: 'local', routeId: 'local-llama', routeKind: 'custom',
  api: OPENAI_COMPAT, baseURL: null, legacyApiUrl: '', matchBaseUrls: [], credentialRef: null,
  defaultModels: [], verified: true,
  notes: 'baseURL 由 overlay 编译器按 mychat_models.runtime.llama.llamaPort 生成 http://127.0.0.1:<port>/v1（默认 8143）；无凭据；模型来自 GET /v1/models',
  providerAliases: ['local-llama'],
})

/** Legacy template bridge route id (FC-10) — provider served by `@mychat/kernel-llm-template`. */
export const TEMPLATE_CARD = Object.freeze({
  id: 'mychat-llm-template', routeId: 'mychat-llm-template', name: '遗留自定义适配器模板（mychat-llm-template）', category: 'legacy',
  notes: '旧 ApiTemplate（adapters/*.json）经 @mychat/kernel-llm-template 的 LlmAdapter 桥继续可用；不支持 tool-call；凭据引用 MYCHAT_TPL_<ADAPTER>',
})

export const PRESET_IDS: readonly string[] = Object.freeze(PRESET_CARDS.map(card => card.id))

function normUrl(url: string): string {
  return url.trim().replace(/\/+$/g, '').toLowerCase()
}

/** Look up a card by preset id, route id or a legacy `model.provider` spelling. */
export function findPresetCard(idOrProvider: string): PresetCard | undefined {
  const needle = String(idOrProvider ?? '').trim().toLowerCase()
  if (needle === '') return undefined
  if (needle === LOCAL_LLAMA_CARD.routeId) return LOCAL_LLAMA_CARD
  for (const card of PRESET_CARDS) {
    if (card.id.toLowerCase() === needle || card.routeId.toLowerCase() === needle) return card
    if (card.providerAliases.some(alias => alias.toLowerCase() === needle)) return card
  }
  return undefined
}

/** True when `baseURL` equals one of the preset's known default endpoints (FR-MODEL-1 preset match). */
export function matchesPresetBaseUrl(card: PresetCard, baseURL: string): boolean {
  const target = normUrl(baseURL)
  if (target === '') return false
  return card.matchBaseUrls.some(url => normUrl(url) === target)
}

/** The preset a legacy `models` record belongs to when provider AND api_url match its defaults (FR-MODEL-1). */
export function matchLegacyModelToPreset(provider: string, baseURL: string): PresetCard | undefined {
  const card = findPresetCard(provider)
  if (card === undefined) return undefined
  if (!matchesPresetBaseUrl(card, baseURL)) return undefined
  return card
}

/** Build a new route record from a preset card (R18 refs; builtin routes keep catalog api/baseURL nulls). */
export function routeFromPresetCard(card: PresetCard, routeId?: string, now: string = new Date().toISOString()): Record<string, unknown> {
  const id = routeId ?? card.routeId
  const record: Record<string, unknown> = {
    routeId: id,
    presetId: card.id,
    displayName: card.name,
    api: card.routeKind === 'builtin' && card.api === null ? null : card.api,
    baseURL: card.baseURL,
    models: card.defaultModels.map(model => ({ ...model })),
    credentialRef: card.credentialRef,
    builtin: card.routeKind === 'builtin',
    enabled: true,
    source: 'preset',
    createdAt: now,
    updatedAt: now,
  }
  if (card.compat !== undefined) record.compat = { ...card.compat }
  return record
}

/** Public card view returned by `providers/presets` (no mutable internals). */
export function presetCardsView(): Array<Record<string, unknown>> {
  return PRESET_CARDS.map(card => ({
    id: card.id,
    name: card.name,
    category: card.category,
    routeId: card.routeId,
    routeKind: card.routeKind,
    api: card.api,
    ...(card.apiHint === undefined ? {} : { apiHint: card.apiHint }),
    baseURL: card.baseURL,
    legacyApiUrl: card.legacyApiUrl,
    credentialRef: card.credentialRef,
    defaultModels: card.defaultModels.map(model => ({ ...model })),
    ...(card.compat === undefined ? {} : { compat: { ...card.compat } }),
    verified: card.verified,
    notes: card.notes,
    ...(card.optionalBuiltinRoutes === undefined ? {} : { optionalBuiltinRoutes: [...card.optionalBuiltinRoutes] }),
  }))
}

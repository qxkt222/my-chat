// @mychat/kernel-providers unit tests: 16 preset cards (03 §7.1 data), R18 credential refs,
// route/defaults/auxiliary/runtime validation, discovery/connection-test orchestration,
// FR-MODEL-1 legacy import planning.
import test from 'node:test'
import assert from 'node:assert/strict'
import { dshModulesAvailable, importFile, makeHarness } from './_harness.mjs'

const skip = dshModulesAvailable() ? false : 'assembled kernel missing (run `node scripts/assemble-kernel.mjs`)'
const harness = skip ? null : makeHarness(['kernel-providers'])
const P = harness ? await importFile(harness.internal) : null
test.after(() => harness?.cleanup())

const throwsCode = (fn, code) => {
  assert.throws(fn, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`)
    return true
  })
}

// ── presets ────────────────────────────────────────────────────────────────

test('16 preset cards: ids, categories, routes, builtin/custom split, R18 credential refs', { skip }, () => {
  const cards = P.PRESET_CARDS
  assert.equal(cards.length, 16)
  assert.deepEqual(P.PRESET_IDS, [
    'preset-openai', 'preset-claude', 'preset-gemini', 'preset-deepseek', 'preset-tongyi', 'preset-wenxin', 'preset-zhipu', 'preset-minimax',
    'preset-moonshot', 'preset-lingyi', 'preset-siliconflow', 'preset-openrouter', 'preset-groq', 'preset-mistral', 'preset-cohere', 'preset-ollama',
  ])
  const builtin = cards.filter(c => c.routeKind === 'builtin').map(c => c.routeId).sort()
  assert.deepEqual(builtin, ['anthropic', 'deepseek', 'google', 'groq', 'mistral', 'moonshotai-cn', 'openai', 'openrouter'])
  const custom = cards.filter(c => c.routeKind === 'custom').map(c => c.routeId).sort()
  assert.deepEqual(custom, ['cohere', 'lingyi', 'minimax-openai', 'ollama', 'qianfan', 'qwen-dashscope', 'siliconflow', 'zhipu'])
  assert.equal(new Set(cards.map(c => c.id)).size, 16)
  assert.equal(new Set(cards.map(c => c.routeId)).size, 16)
  for (const card of cards) {
    if (card.routeId === 'ollama') {
      assert.equal(card.credentialRef, null)
    } else {
      assert.match(card.credentialRef, /^MYCHAT_MODEL_[A-Z0-9_]+$/)
      assert.equal(card.credentialRef, P.modelCredentialRef(card.routeId), `${card.id} ref derives from routeId`)
      assert.ok(card.credentialRef.length <= 64)
    }
    assert.ok(card.notes.length > 0)
  }
  assert.deepEqual(cards.filter(c => !c.verified).map(c => c.id), ['preset-wenxin', 'preset-cohere'])
  assert.equal(cards.find(c => c.id === 'preset-tongyi').credentialRef, 'MYCHAT_MODEL_QWEN_DASHSCOPE')
  assert.equal(cards.find(c => c.id === 'preset-moonshot').credentialRef, 'MYCHAT_MODEL_MOONSHOTAI_CN')
  assert.equal(cards.find(c => c.id === 'preset-minimax').credentialRef, 'MYCHAT_MODEL_MINIMAX_OPENAI')
})

test('preset card view is public-safe (no internal aliases) and carries hints/optional routes', { skip }, () => {
  const view = P.presetCardsView()
  assert.equal(view.length, 16)
  for (const card of view) assert.equal(card.providerAliases, undefined)
  const openai = view.find(c => c.id === 'preset-openai')
  assert.equal(openai.api, null)
  assert.equal(openai.apiHint, 'openai-responses')
  assert.equal(openai.baseURL, 'https://api.openai.com/v1')
  assert.deepEqual(view.find(c => c.id === 'preset-tongyi').defaultModels.map(m => m.id), ['qwen-max', 'qwen-plus', 'qwen-turbo'])
  assert.deepEqual(view.find(c => c.id === 'preset-deepseek').optionalBuiltinRoutes, ['deepseek-official'])
  assert.deepEqual(view.find(c => c.id === 'preset-ollama').compat, { supportsDeveloperRole: false, supportsReasoningEffort: false })
})

test('findPresetCard resolves ids, route ids, legacy provider spellings and the local llama card', { skip }, () => {
  assert.equal(P.findPresetCard('preset-deepseek').routeId, 'deepseek')
  assert.equal(P.findPresetCard('DeepSeek').routeId, 'deepseek')
  assert.equal(P.findPresetCard('claude').id, 'preset-claude')
  assert.equal(P.findPresetCard('moonshotai-cn').id, 'preset-moonshot')
  assert.equal(P.findPresetCard('local-llama').id, 'local-runtime-llama')
  assert.equal(P.findPresetCard('nope'), undefined)
  assert.equal(P.findPresetCard(''), undefined)
})

test('matchLegacyModelToPreset requires both provider and default endpoint (FR-MODEL-1)', { skip }, () => {
  assert.equal(P.matchLegacyModelToPreset('preset-deepseek', 'https://api.deepseek.com/v1')?.routeId, 'deepseek')
  assert.equal(P.matchLegacyModelToPreset('preset-deepseek', 'https://api.deepseek.com/')?.routeId, 'deepseek')
  assert.equal(P.matchLegacyModelToPreset('preset-deepseek', 'https://relay.example.invalid/v1'), undefined)
  assert.equal(P.matchLegacyModelToPreset('preset-openai', 'https://api.openai.com/v1')?.routeId, 'openai')
  assert.equal(P.matchLegacyModelToPreset('preset-cohere', 'https://api.cohere.ai')?.routeId, 'cohere')
  assert.equal(P.matchLegacyModelToPreset('unknown-provider', 'https://api.deepseek.com/v1'), undefined)
  assert.equal(P.matchLegacyModelToPreset('preset-claude', 'https://api.anthropic.com/v1')?.routeId, 'anthropic')
})

test('routeFromPresetCard: builtin cards keep catalog api null; custom cards carry api/baseURL/models', { skip }, () => {
  const now = '2026-01-01T00:00:00.000Z'
  const deepseek = P.routeFromPresetCard(P.findPresetCard('preset-deepseek'), undefined, now)
  assert.equal(deepseek.routeId, 'deepseek')
  assert.equal(deepseek.api, null)
  assert.equal(deepseek.baseURL, 'https://api.deepseek.com')
  assert.equal(deepseek.credentialRef, 'MYCHAT_MODEL_DEEPSEEK')
  assert.equal(deepseek.builtin, true)
  assert.deepEqual(deepseek.models, [])
  const qwen = P.routeFromPresetCard(P.findPresetCard('preset-tongyi'), undefined, now)
  assert.equal(qwen.routeId, 'qwen-dashscope')
  assert.equal(qwen.api, 'openai-completions')
  assert.equal(qwen.builtin, false)
  assert.deepEqual(qwen.models.map(m => m.id), ['qwen-max', 'qwen-plus', 'qwen-turbo'])
  const ollama = P.routeFromPresetCard(P.findPresetCard('preset-ollama'), undefined, now)
  assert.equal(ollama.credentialRef, null)
  assert.deepEqual(ollama.compat, { supportsDeveloperRole: false, supportsReasoningEffort: false })
})

// ── credential refs ────────────────────────────────────────────────────────

test('R18 credential refs mirror the Rust migration helpers', { skip }, () => {
  assert.equal(P.modelCredentialRef('openai'), 'MYCHAT_MODEL_OPENAI')
  assert.equal(P.modelCredentialRef('moonshotai-cn'), 'MYCHAT_MODEL_MOONSHOTAI_CN')
  assert.equal(P.modelCredentialRef('local-llama'), 'MYCHAT_MODEL_LOCAL_LLAMA')
  assert.equal(P.modelCredentialRef('custom-my-relay'), 'MYCHAT_MODEL_CUSTOM_MY_RELAY')
  assert.equal(P.modelCredentialRef('a--b__c..d'), 'MYCHAT_MODEL_A_B_C_D')
  assert.equal(P.modelCredentialRef('中文'), 'MYCHAT_MODEL_ROUTE')
  const longRef = P.modelCredentialRef('custom-' + 'z'.repeat(90))
  assert.ok(longRef.length <= 64 && /^MYCHAT_MODEL_[A-Z0-9_]+$/.test(longRef) && /_[0-9A-F]{6}$/.test(longRef))
  // Rust util.rs: template_ref("my-adapter.1") == "MYCHAT_TPL_MY_ADAPTER_1", template_ref("") == "MYCHAT_TPL_ADAPTER"
  assert.equal(P.templateCredentialRef('my-adapter.1'), 'MYCHAT_TPL_MY_ADAPTER_1')
  assert.equal(P.templateCredentialRef(''), 'MYCHAT_TPL_ADAPTER')
  assert.equal(P.isValidCredentialRef('MYCHAT_MODEL_OPENAI', 'model'), true)
  assert.equal(P.isValidCredentialRef('OPENAI_API_KEY', 'model'), false)
  assert.equal(P.isValidCredentialRef('MYCHAT_TPL_X', 'template'), true)
  assert.equal(P.isValidCredentialRef('MYCHAT_MODEL_X', 'template'), false)
})

test('effectiveRouteCredentialRef: explicit ref wins, non-local derives, local/template are null', { skip }, () => {
  assert.equal(P.effectiveRouteCredentialRef({ routeId: 'stub-route' }), 'MYCHAT_MODEL_STUB_ROUTE')
  assert.equal(P.effectiveRouteCredentialRef({ routeId: 'stub-route', credentialRef: 'MYCHAT_MODEL_MC_OLD_ABC123' }), 'MYCHAT_MODEL_MC_OLD_ABC123')
  assert.equal(P.effectiveRouteCredentialRef({ routeId: 'stub-route', credentialRef: 'not-a-ref' }), 'MYCHAT_MODEL_STUB_ROUTE')
  assert.equal(P.effectiveRouteCredentialRef({ routeId: 'ollama', credentialRef: 'MYCHAT_MODEL_OLLAMA' }), null)
  assert.equal(P.effectiveRouteCredentialRef({ routeId: 'local-llama' }), null)
  assert.equal(P.effectiveRouteCredentialRef({ routeId: 'mychat-llm-template' }), null)
  assert.equal(P.effectiveTemplateCredentialRef({ credentialRef: null }, 'my-adapter.1'), 'MYCHAT_TPL_MY_ADAPTER_1')
  assert.equal(P.effectiveTemplateCredentialRef({ credentialRef: 'MYCHAT_TPL_CUSTOM' }, 'my-adapter.1'), 'MYCHAT_TPL_CUSTOM')
})

// ── route validation ───────────────────────────────────────────────────────

test('normalizeRouteInput: preset seed, explicit overrides, timestamps and extra profile fields', { skip }, () => {
  const now = '2026-03-03T00:00:00.000Z'
  const seeded = P.normalizeRouteInput({ presetId: 'preset-tongyi' }, { now })
  assert.equal(seeded.routeId, 'qwen-dashscope')
  assert.equal(seeded.presetId, 'preset-tongyi')
  assert.equal(seeded.credentialRef, 'MYCHAT_MODEL_QWEN_DASHSCOPE')
  assert.deepEqual(seeded.models.map(m => m.id), ['qwen-max', 'qwen-plus', 'qwen-turbo'])
  assert.equal(seeded.enabled, true)
  assert.equal(seeded.createdAt, now)
  assert.equal(seeded.updatedAt, now)

  const custom = P.normalizeRouteInput({
    routeId: 'stub-route', displayName: '  Stub Route  ', api: 'openai-completions', baseURL: 'http://127.0.0.1:9999/v1/',
    models: [{ id: 'stub-model-a', name: 'Stub A', contextWindow: 32000, maxTokens: 4096, input: ['text'], unknown: 'x' }, { id: 'stub-model-b' }],
    compat: { supportsDeveloperRole: false }, reasoningEffort: 'high', retryPolicy: { maxRetries: 2 }, streamIdleTimeoutMs: 60000, bogusField: 'drop',
  }, { now })
  assert.equal(custom.displayName, 'Stub Route')
  assert.equal(custom.baseURL, 'http://127.0.0.1:9999/v1')
  assert.equal(custom.credentialRef, 'MYCHAT_MODEL_STUB_ROUTE')
  assert.equal(custom.builtin, false)
  assert.equal(custom.source, 'custom')
  assert.deepEqual(custom.models[0], { id: 'stub-model-a', name: 'Stub A', contextWindow: 32000, maxTokens: 4096, input: ['text'] })
  assert.deepEqual(custom.compat, { supportsDeveloperRole: false })
  assert.equal(custom.reasoningEffort, 'high')
  assert.deepEqual(custom.retryPolicy, { maxRetries: 2 })
  assert.equal(custom.bogusField, undefined)

  const existing = { ...custom, createdAt: '2025-01-01T00:00:00.000Z' }
  const updated = P.normalizeRouteInput({ ...custom, baseURL: 'http://127.0.0.1:9998/v1' }, { existing, now })
  assert.equal(updated.createdAt, '2025-01-01T00:00:00.000Z', 'createdAt preserved on update')
  assert.equal(updated.updatedAt, now)
  assert.equal(updated.baseURL, 'http://127.0.0.1:9998/v1')
})

test('normalizeRouteInput: custom routes require api + baseURL + non-empty models; builtin preset routes do not', { skip }, () => {
  throwsCode(() => P.normalizeRouteInput({ routeId: 'no-api', baseURL: 'https://a.invalid', models: [{ id: 'm' }] }), 'providers/invalid-route')
  throwsCode(() => P.normalizeRouteInput({ routeId: 'no-url', api: 'openai-completions', models: [{ id: 'm' }] }), 'providers/invalid-route')
  throwsCode(() => P.normalizeRouteInput({ routeId: 'no-models', api: 'openai-completions', baseURL: 'https://a.invalid', models: [] }), 'providers/invalid-route')
  const builtin = P.normalizeRouteInput({ presetId: 'preset-deepseek', routeId: 'deepseek' })
  assert.equal(builtin.builtin, true)
  assert.equal(builtin.api, null)
  assert.deepEqual(builtin.models, [])
})

test('normalizeRouteInput rejects bad ids, protocols, URLs, models, refs and reserved route ids', { skip }, () => {
  const base = { routeId: 'ok-route', api: 'openai-completions', baseURL: 'https://a.invalid/v1', models: [{ id: 'm' }] }
  throwsCode(() => P.normalizeRouteInput({ ...base, routeId: 'Bad_ID' }), 'providers/invalid-route')
  throwsCode(() => P.normalizeRouteInput({ ...base, routeId: '-leading' }), 'providers/invalid-route')
  throwsCode(() => P.normalizeRouteInput({ ...base, routeId: 'mychat-llm-template' }), 'providers/invalid-route')
  throwsCode(() => P.normalizeRouteInput({ ...base, routeId: '' }), 'providers/invalid-route')
  throwsCode(() => P.normalizeRouteInput({ ...base, api: 'grpc' }), 'providers/invalid-route')
  throwsCode(() => P.normalizeRouteInput({ ...base, baseURL: 'ftp://a.invalid' }), 'providers/invalid-route')
  throwsCode(() => P.normalizeRouteInput({ ...base, baseURL: 'not a url' }), 'providers/invalid-route')
  throwsCode(() => P.normalizeRouteInput({ ...base, models: [{ id: '' }] }), 'providers/invalid-route')
  throwsCode(() => P.normalizeRouteInput({ ...base, models: [{ id: 'm' }, { id: 'm' }] }), 'providers/invalid-route')
  throwsCode(() => P.normalizeRouteInput({ ...base, models: [{ id: 'm', contextWindow: -1 }] }), 'providers/invalid-route')
  throwsCode(() => P.normalizeRouteInput({ ...base, models: [{ id: 'm', input: ['audio'] }] }), 'providers/invalid-route')
  throwsCode(() => P.normalizeRouteInput({ ...base, credentialRef: 'OPENAI_API_KEY' }), 'providers/invalid-route')
  throwsCode(() => P.normalizeRouteInput({ ...base, reasoningEffort: 'turbo' }), 'providers/invalid-route')
  throwsCode(() => P.normalizeRouteInput({ ...base, presetId: 'preset-nope' }), 'providers/invalid-route')
  throwsCode(() => P.normalizeRouteInput('nope'), 'providers/invalid-route')
})

test('normalizeRouteInput: local routes never keep a credential ref; explicit model reasoningEfforts/compat pass through', { skip }, () => {
  const local = P.normalizeRouteInput({ routeId: 'ollama', api: 'openai-completions', baseURL: 'http://127.0.0.1:11434/v1', models: [{ id: 'llama3' }], credentialRef: 'MYCHAT_MODEL_OLLAMA' })
  assert.equal(local.credentialRef, null)
  const r = P.normalizeRouteInput({
    routeId: 'r', api: 'openai-completions', baseURL: 'https://a.invalid/v1',
    models: [{ id: 'm', reasoningEfforts: false }, { id: 'n', reasoningEfforts: { high: 'high', off: null }, compat: { supportsStore: false } }],
  })
  assert.equal(r.models[0].reasoningEfforts, false)
  assert.deepEqual(r.models[1].reasoningEfforts, { high: 'high', off: null })
  assert.deepEqual(r.models[1].compat, { supportsStore: false })
})

// ── defaults / auxiliary / runtime validation ──────────────────────────────

const sampleRoutes = () => ({
  'stub-route': { routeId: 'stub-route', enabled: true, builtin: false, models: [{ id: 'm1' }, { id: 'm2' }], api: 'openai-completions', baseURL: 'http://127.0.0.1:1/v1' },
  deepseek: { routeId: 'deepseek', enabled: true, builtin: true, models: [], api: null, baseURL: 'https://api.deepseek.com' },
  off: { routeId: 'off', enabled: false, builtin: false, models: [{ id: 'x' }], api: 'openai-completions', baseURL: 'http://127.0.0.1:2/v1' },
  'mychat-llm-template': { routeId: 'mychat-llm-template', enabled: true, models: [], template: true },
})

test('normalizeDefaultsInput: valid selection, clearing, catalog-builtin models, template route, rejections', { skip }, () => {
  const routes = sampleRoutes()
  const d = P.normalizeDefaultsInput({ defaultRoute: 'stub-route', defaultModel: 'm1', reasoningEffort: 'medium', temperature: 0.7, maxTokens: 1024, topP: 0.9, stop: ['END'] }, routes, 'T')
  assert.deepEqual(d, { key: 'default', defaultRoute: 'stub-route', defaultModel: 'm1', updatedAt: 'T', reasoningEffort: 'medium', temperature: 0.7, maxTokens: 1024, topP: 0.9, stop: ['END'] })
  assert.deepEqual(P.normalizeDefaultsInput({ defaultRoute: null }, routes, 'T'), { key: 'default', defaultRoute: null, defaultModel: null, updatedAt: 'T' })
  // builtin route without an explicit models[] serves the catalog → any model id allowed
  assert.equal(P.normalizeDefaultsInput({ defaultRoute: 'deepseek', defaultModel: 'deepseek-chat' }, routes).defaultModel, 'deepseek-chat')
  // template bridge route takes any model id
  assert.equal(P.normalizeDefaultsInput({ defaultRoute: 'mychat-llm-template', defaultModel: 'tpl/a/m' }, routes).defaultRoute, 'mychat-llm-template')
  throwsCode(() => P.normalizeDefaultsInput({ defaultRoute: 'stub-route', defaultModel: 'not-offered' }, routes), 'providers/invalid-default')
  throwsCode(() => P.normalizeDefaultsInput({ defaultRoute: 'missing', defaultModel: 'm1' }, routes), 'providers/route-not-found')
  throwsCode(() => P.normalizeDefaultsInput({ defaultRoute: 'off', defaultModel: 'x' }, routes), 'providers/route-not-found')
  throwsCode(() => P.normalizeDefaultsInput({ defaultRoute: 'stub-route' }, routes), 'providers/invalid-default')
  throwsCode(() => P.normalizeDefaultsInput({ defaultRoute: 'stub-route', defaultModel: 'm1', reasoningEffort: 'ultra' }, routes), 'providers/invalid-default')
  throwsCode(() => P.normalizeDefaultsInput({ defaultRoute: 'stub-route', defaultModel: 'm1', maxTokens: 1.5 }, routes), 'providers/invalid-default')
  throwsCode(() => P.normalizeDefaultsInput({ defaultRoute: 'stub-route', defaultModel: 'm1', stop: [1] }, routes), 'providers/invalid-default')
  throwsCode(() => P.normalizeDefaultsInput(null, routes), 'providers/invalid-default')
})

test('normalizeAuxiliaryInput: four slots, auto/primary/specific modes, rejections', { skip }, () => {
  const routes = sampleRoutes()
  assert.deepEqual(P.normalizeAuxiliaryInput({ slot: 'session-title', mode: 'auto' }, routes, 'T'), { slot: 'session-title', record: { slot: 'session-title', mode: 'auto', updatedAt: 'T', routeId: null, model: null } })
  assert.equal(P.normalizeAuxiliaryInput({ slot: 'translation', mode: 'primary', reasoningEffort: 'low' }, routes, 'T').record.reasoningEffort, 'low')
  const specific = P.normalizeAuxiliaryInput({ slot: 'timeline-report', mode: 'specific', routeId: 'stub-route', model: 'm2' }, routes, 'T')
  assert.deepEqual(specific, { slot: 'timeline-report', record: { slot: 'timeline-report', mode: 'specific', updatedAt: 'T', routeId: 'stub-route', model: 'm2' } })
  throwsCode(() => P.normalizeAuxiliaryInput({ slot: 'bogus', mode: 'auto' }, routes), 'providers/invalid-auxiliary')
  throwsCode(() => P.normalizeAuxiliaryInput({ slot: 'session-title', mode: 'whatever' }, routes), 'providers/invalid-auxiliary')
  throwsCode(() => P.normalizeAuxiliaryInput({ slot: 'session-title', mode: 'specific', routeId: 'stub-route' }, routes), 'providers/invalid-auxiliary')
  throwsCode(() => P.normalizeAuxiliaryInput({ slot: 'session-title', mode: 'specific', routeId: 'stub-route', model: 'nope' }, routes), 'providers/invalid-auxiliary')
  throwsCode(() => P.normalizeAuxiliaryInput({ slot: 'session-title', mode: 'specific', routeId: 'off', model: 'x' }, routes), 'providers/route-not-found')
  assert.deepEqual(P.AUXILIARY_SLOTS, ['session-title', 'translation', 'timeline-report', 'auto-review'])
})

test('normalizeRuntimeInput: llama port bounds and omission', { skip }, () => {
  assert.deepEqual(P.normalizeRuntimeInput({ llamaPort: 8143 }, 'T'), { key: 'llama', updatedAt: 'T', llamaPort: 8143 })
  assert.deepEqual(P.normalizeRuntimeInput({}, 'T'), { key: 'llama', updatedAt: 'T' })
  throwsCode(() => P.normalizeRuntimeInput({ llamaPort: 0 }), 'providers/invalid-runtime')
  throwsCode(() => P.normalizeRuntimeInput({ llamaPort: 65536 }), 'providers/invalid-runtime')
  throwsCode(() => P.normalizeRuntimeInput({ llamaPort: 1.5 }), 'providers/invalid-runtime')
  throwsCode(() => P.normalizeRuntimeInput({ llamaPort: '8143' }), 'providers/invalid-runtime')
  throwsCode(() => P.normalizeRuntimeInput(null), 'providers/invalid-runtime')
})

test('normalizeDiscoveryRequest / planDiscovery build the exact llm-pi-ai request shape', { skip }, () => {
  const routes = sampleRoutes()
  const getRoute = id => routes[id]
  assert.deepEqual(P.normalizeDiscoveryRequest({ routeId: ' x ', baseURL: 'http://127.0.0.1:9/v1/', api: 'openai-completions', apiKey: 'k', extra: 1 }), { routeId: 'x', baseURL: 'http://127.0.0.1:9/v1', api: 'openai-completions', apiKey: 'k' })
  throwsCode(() => P.normalizeDiscoveryRequest({ baseURL: 'ftp://x' }), 'providers/invalid-argument')
  throwsCode(() => P.normalizeDiscoveryRequest({ api: 'grpc' }), 'providers/invalid-argument')
  throwsCode(() => P.normalizeDiscoveryRequest('x'), 'providers/invalid-argument')

  const stored = P.planDiscovery({ routeId: 'stub-route' }, getRoute)
  assert.deepEqual(stored, { settingsNs: 'llm-pi-ai', request: { provider: 'stub-route', baseURL: 'http://127.0.0.1:1/v1', api: 'openai-completions' }, provider: 'stub-route', template: false })
  const override = P.planDiscovery({ routeId: 'stub-route', baseURL: 'http://127.0.0.1:7/v1', api: 'openai-responses' }, getRoute)
  assert.equal(override.request.baseURL, 'http://127.0.0.1:7/v1')
  assert.equal(override.request.api, 'openai-responses')
  const catalog = P.planDiscovery({ routeId: 'deepseek' }, getRoute)
  assert.deepEqual(catalog.request, { provider: 'deepseek', baseURL: 'https://api.deepseek.com' })
  const template = P.planDiscovery({ routeId: 'mychat-llm-template' }, getRoute)
  assert.equal(template.template, true)
  assert.deepEqual(template.request, {})
  throwsCode(() => P.planDiscovery({ routeId: 'missing' }, getRoute), 'providers/route-not-found')
  const draft = P.planDiscovery({ provider: 'custom-x', baseURL: 'http://127.0.0.1:5/v1', api: 'openai-completions', apiKey: 'one-shot' }, getRoute)
  assert.deepEqual(draft.request, { provider: 'custom-x', baseURL: 'http://127.0.0.1:5/v1', api: 'openai-completions', apiKey: 'one-shot' })
  throwsCode(() => P.planDiscovery({}, getRoute), 'providers/invalid-argument')
})

test('runDiscoverModels delegates to ctx.llm.discoverModels("llm-pi-ai") and maps failures', { skip }, async () => {
  const routes = sampleRoutes()
  const calls = []
  const llm = {
    async discoverModels(settingsNs, request) {
      calls.push({ settingsNs, request })
      if (request.provider === 'boom') {
        const error = new Error('could not reach http://127.0.0.1:1/v1/models')
        error.code = 'DISCOVERY_FAILED'
        throw error
      }
      return [{ id: 'stub-model-a', name: 'Stub A' }, { id: 'stub-model-b' }]
    },
  }
  const models = await P.runDiscoverModels(llm, { routeId: 'stub-route' }, id => routes[id])
  assert.deepEqual(models.map(m => m.id), ['stub-model-a', 'stub-model-b'])
  assert.equal(calls[0].settingsNs, 'llm-pi-ai')
  assert.deepEqual(calls[0].request, { provider: 'stub-route', baseURL: 'http://127.0.0.1:1/v1', api: 'openai-completions' })
  await assert.rejects(() => P.runDiscoverModels(llm, { provider: 'boom', baseURL: 'http://127.0.0.1:1/v1' }, id => routes[id]), (error) => {
    assert.equal(error.code, 'providers/discover-failed')
    assert.equal(error.details.upstreamCode, 'DISCOVERY_FAILED')
    assert.ok(error.message.includes('could not reach'))
    return true
  })
  await assert.rejects(() => P.runDiscoverModels(llm, { routeId: 'mychat-llm-template' }, id => routes[id]), (error) => error.code === 'providers/discover-unsupported')
})

test('runConnectionTest returns structured results for pi-ai, template and upstream failures', { skip }, async () => {
  const routes = sampleRoutes()
  const getRoute = id => routes[id]
  const okLlm = { async discoverModels() { return [{ id: 'm1' }] }, listProviders: () => [{ id: 'mychat-llm-template', name: 'tpl' }], async listModels() { return [{ provider: 'mychat-llm-template', id: 'tpl/a/m' }] } }
  const ok = await P.runConnectionTest(okLlm, { routeId: 'stub-route' }, getRoute)
  assert.equal(ok.ok, true)
  assert.equal(ok.kind, 'pi-ai')
  assert.equal(ok.provider, 'stub-route')
  assert.deepEqual(ok.models, [{ id: 'm1' }])
  assert.ok(typeof ok.latencyMs === 'number' && ok.latencyMs >= 0)

  const failingLlm = { async discoverModels() { const e = new Error('no credential for provider route "stub-route"; its profile resolves MYCHAT_MODEL_STUB_ROUTE, which is not set'); e.code = 'MISSING_CREDENTIAL'; throw e } }
  const failed = await P.runConnectionTest(failingLlm, { routeId: 'stub-route' }, getRoute)
  assert.equal(failed.ok, false)
  assert.equal(failed.error.code, 'MISSING_CREDENTIAL')
  assert.ok(failed.error.message.includes('MISSING_CREDENTIAL') || failed.error.message.includes('no credential'))

  const tplOk = await P.runConnectionTest(okLlm, { routeId: 'mychat-llm-template' }, getRoute)
  assert.equal(tplOk.ok, true)
  assert.equal(tplOk.kind, 'template')
  assert.deepEqual(tplOk.models, [{ provider: 'mychat-llm-template', id: 'tpl/a/m' }])
  const tplInactive = await P.runConnectionTest({ async discoverModels() { return [] }, listProviders: () => [] }, { routeId: 'mychat-llm-template' }, getRoute)
  assert.equal(tplInactive.ok, false)
  assert.equal(tplInactive.error.code, 'providers/template-bridge-inactive')
})

// ── FR-MODEL-1 legacy import ───────────────────────────────────────────────

function legacyModel(id, over = {}) {
  const displayName = over.displayName ?? over.legacyName ?? id
  return {
    id, legacyName: id, provider: 'preset-deepseek', api_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat',
    bridge: 'pi-ai-route', route: { api: 'openai-completions', baseURL: 'https://api.deepseek.com/v1', models: [{ id: 'deepseek-chat' }] },
    credentialRef: null, credentialState: 'none', params: null, paramMapping: {}, legacyUnmappedParams: [], createdAt: null, updatedAt: null,
    ...over,
    displayName,
  }
}

test('planLegacyImport: preset match joins the canonical route; models merge; legacy refs are preserved', { skip }, () => {
  const models = {
    m1: legacyModel('m1', { legacyName: 'DS-1', displayName: 'DeepSeek 主力', model: 'deepseek-chat', credentialRef: 'MYCHAT_MODEL_MC_DS_1_ABC123', credentialState: 'ok' }),
    m2: legacyModel('m2', { legacyName: 'DS-2', displayName: 'DeepSeek 推理', model: 'deepseek-reasoner', route: { api: 'openai-completions', baseURL: 'https://api.deepseek.com/v1', models: [{ id: 'deepseek-reasoner' }] } }),
  }
  const plan = P.planLegacyImport(models, {}, 'T')
  assert.equal(plan.summary.total, 2)
  assert.equal(plan.upserts.length, 1)
  const route = plan.upserts[0]
  assert.equal(route.routeId, 'deepseek')
  assert.equal(route.presetId, 'preset-deepseek')
  assert.equal(route.builtin, true)
  assert.equal(route.api, 'openai-completions')
  assert.equal(route.baseURL, 'https://api.deepseek.com')
  assert.deepEqual(route.models.map(m => m.id), ['deepseek-chat', 'deepseek-reasoner'])
  assert.equal(route.credentialRef, 'MYCHAT_MODEL_MC_DS_1_ABC123', 'vault entry written by migration keeps naming the same key')
  assert.deepEqual(route.legacyModelIds, ['m1', 'm2'])
  assert.deepEqual(plan.createdRouteIds, ['deepseek'])
  assert.deepEqual(plan.updatedRouteIds, [])
  // idempotent: importing again against the produced route changes nothing
  const again = P.planLegacyImport(models, { deepseek: route }, 'T2')
  assert.equal(again.upserts.length, 0)
  assert.equal(again.summary.imported, 2)
})

test('planLegacyImport: non-default endpoints become custom-<slug>; skips legacy-only, no-route, locked and bad protocol', { skip }, () => {
  const models = {
    a: legacyModel('a', { legacyName: 'My 中转站!!', displayName: 'My 中转站!!', provider: 'preset-openai', model: 'gpt-x', route: { api: 'openai-completions', baseURL: 'https://relay.example.invalid/v1', models: [{ id: 'gpt-x' }] }, credentialRef: 'MYCHAT_MODEL_MC_MY_X_111111', credentialState: 'ok' }),
    b: legacyModel('b', { bridge: 'legacy-only', route: null }),
    c: legacyModel('c', { credentialState: 'locked' }),
    d: legacyModel('d', { route: { api: 'weird-proto', baseURL: 'https://x.invalid', models: [{ id: 'm' }] } }),
    e: legacyModel('e', { legacyName: 'Ollama local', provider: 'preset-ollama', model: 'qwen3', route: { api: 'openai-completions', baseURL: 'http://localhost:11434/v1', models: [{ id: 'qwen3' }] }, credentialRef: null }),
    f: legacyModel('f', { legacyName: 'Custom GPU', provider: 'my-adapter', model: 'm', route: { api: 'openai-completions', baseURL: 'http://127.0.0.1:8000/v1', models: [{ id: 'm' }] } }),
  }
  const plan = P.planLegacyImport(models, {}, 'T')
  const byId = Object.fromEntries(plan.upserts.map(r => [r.routeId, r]))
  assert.ok(byId['custom-my'])
  assert.equal(byId['custom-my'].baseURL, 'https://relay.example.invalid/v1')
  assert.equal(byId['custom-my'].presetId, null)
  assert.equal(byId['custom-my'].builtin, false)
  assert.equal(byId['custom-my'].credentialRef, 'MYCHAT_MODEL_MC_MY_X_111111')
  assert.equal(byId.ollama.credentialRef, null)
  assert.equal(byId.ollama.presetId, 'preset-ollama')
  assert.equal(byId['custom-custom-gpu'].baseURL, 'http://127.0.0.1:8000/v1')
  assert.equal(byId['custom-custom-gpu'].credentialRef, 'MYCHAT_MODEL_CUSTOM_CUSTOM_GPU')
  const reasons = Object.fromEntries(plan.skipped.map(s => [s.id, s.reason]))
  assert.deepEqual(reasons, { b: 'legacy-only', c: 'credential-locked', d: 'unsupported-protocol' })
  assert.equal(plan.summary.total, 6)
  assert.equal(plan.summary.imported, 3)
  assert.equal(plan.summary.skipped, 3)
})

test('planLegacyImport: colliding custom route ids get a hash suffix; existing routes merge without losing config', { skip }, () => {
  const models = {
    a: legacyModel('a', { legacyName: 'same', provider: 'x', model: 'm1', route: { api: 'openai-completions', baseURL: 'https://one.invalid/v1', models: [{ id: 'm1' }] } }),
    b: legacyModel('b', { legacyName: 'same', provider: 'x', model: 'm2', route: { api: 'openai-completions', baseURL: 'https://two.invalid/v1', models: [{ id: 'm2' }] } }),
  }
  const plan = P.planLegacyImport(models, {}, 'T')
  assert.equal(plan.upserts.length, 2)
  assert.ok(plan.upserts.some(r => r.routeId === 'custom-same'))
  assert.ok(plan.upserts.every(r => r.routeId === 'custom-same' || /^custom-same-[0-9a-f]{6}$/.test(r.routeId)))
  const hashed = plan.upserts.find(r => r.routeId !== 'custom-same')
  assert.match(hashed.routeId, /^custom-same-[0-9a-f]{6}$/)
  assert.equal(hashed.baseURL, 'https://two.invalid/v1')

  const existing = {
    'custom-stub-route': { routeId: 'custom-stub-route', presetId: null, displayName: 'Mine', api: 'openai-completions', baseURL: 'http://127.0.0.1:8000/v1', models: [{ id: 'mine-1' }], credentialRef: 'MYCHAT_MODEL_CUSTOM_STUB_ROUTE', builtin: false, enabled: true, source: 'custom', createdAt: 'C0' },
  }
  const merge = P.planLegacyImport({
    z: legacyModel('z', { legacyName: 'Stub Route', provider: 'whatever', model: 'm9', route: { api: 'openai-completions', baseURL: 'http://127.0.0.1:8000/v1/', models: [{ id: 'm9' }] }, credentialRef: 'MYCHAT_MODEL_MC_OLD_999999', credentialState: 'ok' }),
  }, existing, 'T')
  assert.equal(merge.upserts.length, 1)
  const merged = merge.upserts[0]
  assert.equal(merged.routeId, 'custom-stub-route')
  assert.deepEqual(merged.models.map(m => m.id), ['mine-1', 'm9'])
  assert.equal(merged.credentialRef, 'MYCHAT_MODEL_CUSTOM_STUB_ROUTE', 'existing route keeps its own credential ref')
  assert.equal(merged.createdAt, 'C0')
  assert.deepEqual(merge.updatedRouteIds, ['custom-stub-route'])
  assert.deepEqual(merge.createdRouteIds, [])
})

test('slug mirrors the Rust migration slug rules', { skip }, () => {
  assert.equal(P.slug('DeepSeek 主力'), 'deepseek')
  assert.equal(P.slug('  My---Relay!! '), 'my-relay')
  assert.equal(P.slug('中文'), 'model')
  assert.equal(P.slug('a'.repeat(40)), 'a'.repeat(32))
  assert.equal(P.slug('ab-' + 'c'.repeat(40)).length, 32)
})

// ── W8-fix-routes: legacy-model compatibility bridge (pure planning helpers) ───────────────────

function bridgeRecord(id, over = {}) {
  return {
    id,
    legacyName: over.legacyName ?? id,
    displayName: over.displayName ?? over.legacyName ?? id,
    model: over.model ?? 'vendor-model',
    ...over,
  }
}

test('legacyModelAliases / legacyRecordId: migrated selection model name, display alias and vendor id', { skip }, () => {
  const rec = bridgeRecord('mc-deepseek-b99ac4', { legacyName: 'DeepSeek 主力', displayName: 'DeepSeek 主力', model: 'deepseek-chat' })
  assert.equal(P.legacyRecordId(rec), 'mc-deepseek-b99ac4')
  assert.equal(P.legacyRecordId({ id: '', key: 'mc-from-key' }), 'mc-from-key')
  assert.equal(P.legacyRecordId(null), null)
  assert.deepEqual(P.legacyModelAliases(rec), ['DeepSeek 主力', 'deepseek-chat'])
  assert.deepEqual(P.legacyModelAliases({ legacyName: 'same', displayName: 'same', model: 'same' }), ['same'])
  assert.deepEqual(P.legacyModelAliases({}), [])
  assert.equal(P.legacyRecordName(rec), 'DeepSeek 主力')
  assert.equal(P.legacyRecordName({}), '')
})

test('resolveLegacyTarget: a user-chosen default model (non legacy-import) wins over imported legacy routes', { skip }, () => {
  const record = bridgeRecord('mc-deepseek-b99ac4', { legacyName: 'DeepSeek 主力', model: 'deepseek-chat' })
  const routes = [
    { routeId: 'stub-route', source: 'custom', enabled: true, models: [{ id: 'stub-model-a' }] },
    { routeId: 'deepseek', source: 'legacy-import', enabled: true, builtin: true, models: [{ id: 'deepseek-chat' }], legacyModelIds: ['mc-deepseek-b99ac4'] },
  ]
  const registered = ['stub-route', 'deepseek', 'mc-deepseek-b99ac4']
  const target = P.resolveLegacyTarget(record, routes, { defaultRoute: 'stub-route', defaultModel: 'stub-model-a' }, registered)
  assert.deepEqual(target, { provider: 'stub-route', model: 'stub-model-a', via: 'default' })
})

test('resolveLegacyTarget: with a legacy-import default each old model forwards to its own imported route (vendor model id)', { skip }, () => {
  const ds = bridgeRecord('mc-deepseek-b99ac4', { legacyName: 'DeepSeek 主力', model: 'deepseek-chat' })
  const oa = bridgeRecord('mc-openai-83a19c', { legacyName: 'OpenAI 兼容', model: 'gpt-4o-mini' })
  const locked = bridgeRecord('mc-locked-key-model-e01a50', { legacyName: 'Locked Key Model', model: 'locked-model' })
  const routes = [
    { routeId: 'deepseek', source: 'legacy-import', enabled: true, builtin: true, models: [{ id: 'deepseek-chat' }], legacyModelIds: ['mc-deepseek-b99ac4'] },
    { routeId: 'openai', source: 'legacy-import', enabled: true, builtin: true, models: [{ id: 'gpt-4o-mini' }], legacyModelIds: ['mc-openai-83a19c'] },
  ]
  const registered = ['deepseek', 'openai', 'mc-deepseek-b99ac4', 'mc-openai-83a19c', 'mc-locked-key-model-e01a50']
  const def = { defaultRoute: 'deepseek', defaultModel: 'deepseek-chat' }
  assert.deepEqual(P.resolveLegacyTarget(ds, routes, def, registered), { provider: 'deepseek', model: 'deepseek-chat', via: 'imported' })
  assert.deepEqual(P.resolveLegacyTarget(oa, routes, def, registered), { provider: 'openai', model: 'gpt-4o-mini', via: 'imported' })
  // record skipped by the import (credential-locked) still falls back to the current default
  assert.deepEqual(P.resolveLegacyTarget(locked, routes, def, registered), { provider: 'deepseek', model: 'deepseek-chat', via: 'default' })
})

test('resolveLegacyTarget: nothing configured / unregistered / disabled / stale default → null', { skip }, () => {
  const record = bridgeRecord('mc-relay-0a1b2c', { legacyName: 'Relay Model', model: 'relay-vendor-model' })
  const routes = [
    { routeId: 'custom-relay-model', source: 'legacy-import', enabled: true, models: [{ id: 'relay-vendor-model' }], legacyModelIds: ['mc-relay-0a1b2c'] },
    { routeId: 'off-route', source: 'legacy-import', enabled: false, models: [{ id: 'm' }], legacyModelIds: ['mc-relay-0a1b2c'] },
    { routeId: 'self-route', source: 'custom', enabled: true, models: [{ id: 'm' }] },
  ]
  const all = ['custom-relay-model', 'off-route', 'self-route', 'mc-relay-0a1b2c']
  // no defaults, unregistered imported route → null
  assert.equal(P.resolveLegacyTarget(record, routes, {}, ['mc-relay-0a1b2c']), null)
  assert.equal(P.resolveLegacyTarget(record, routes, undefined, all) !== null, true, 'imported route found when registered')
  // default route not registered → skipped; falls back to the imported route
  assert.deepEqual(P.resolveLegacyTarget(record, routes, { defaultRoute: 'ghost-route', defaultModel: 'x' }, all), { provider: 'custom-relay-model', model: 'relay-vendor-model', via: 'imported' })
  // default naming itself → skipped
  assert.deepEqual(P.resolveLegacyTarget(record, routes, { defaultRoute: 'mc-relay-0a1b2c', defaultModel: 'relay-vendor-model' }, all), { provider: 'custom-relay-model', model: 'relay-vendor-model', via: 'imported' })
  // default model not offered by its route → skipped; falls back to the imported route
  assert.deepEqual(P.resolveLegacyTarget(record, routes, { defaultRoute: 'self-route', defaultModel: 'not-in-models' }, all), { provider: 'custom-relay-model', model: 'relay-vendor-model', via: 'imported' })
  // no imported route and no usable default → null (adapter raises NO_MODEL)
  assert.equal(P.resolveLegacyTarget(record, [{ routeId: 'off-route', source: 'legacy-import', enabled: false, models: [{ id: 'm' }], legacyModelIds: ['mc-relay-0a1b2c'] }], {}, all), null)
})

test('mapLegacyHistoryMessages: re-attributes assistant history authored under the legacy provider id (keeps replayState)', { skip }, () => {
  const target = { provider: 'stub-route', model: 'stub-model-a', via: 'default' }
  const user = { role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user', rpcId: 'r1' } }
  const legacyAssistant = { role: 'assistant', content: [{ type: 'text', text: 'old' }], source: { kind: 'model', provider: 'mc-deepseek-b99ac4', model: 'DeepSeek 主力', replayState: { sig: 1 } } }
  const otherAssistant = { role: 'assistant', content: [{ type: 'text', text: 'new' }], source: { kind: 'model', provider: 'stub-route', model: 'stub-model-a' } }
  const input = Object.freeze([user, legacyAssistant, otherAssistant])
  const out = P.mapLegacyHistoryMessages(input, 'mc-deepseek-b99ac4', target)
  assert.equal(out.length, 3)
  assert.equal(out[0], user, 'non-model messages are passed through by reference')
  assert.equal(out[2], otherAssistant, 'messages already attributed to another provider are untouched')
  assert.deepEqual(out[1].source, { kind: 'model', provider: 'stub-route', model: 'stub-model-a', replayState: { sig: 1 } })
  assert.equal(legacyAssistant.source.provider, 'mc-deepseek-b99ac4', 'input message not mutated')
  assert.equal(P.mapLegacyHistoryMessages(undefined, 'mc-deepseek-b99ac4', target), undefined)
})

/**
 * `@mychat/kernel-providers/internal` — diagnostic/test entry (lib/internal.js): pure preset cards,
 * credential-ref derivation, input validation, discovery/test orchestration and legacy-import
 * planning. No DSH imports; never imported by the running kernel.
 */
export {
  findPresetCard,
  LOCAL_LLAMA_CARD,
  matchLegacyModelToPreset,
  matchesPresetBaseUrl,
  PRESET_CARDS,
  PRESET_IDS,
  presetCardsView,
  routeFromPresetCard,
  TEMPLATE_CARD,
} from './presets'
export type { PresetCard, PresetCategory, PresetModel } from './presets'
export {
  effectiveRouteCredentialRef,
  effectiveTemplateCredentialRef,
  isLocalRouteId,
  isValidCredentialRef,
  LOCAL_ROUTE_IDS,
  MODEL_REF_PREFIX,
  MODEL_REF_RE,
  modelCredentialRef,
  sanitizeUpper,
  TEMPLATE_PROVIDER_ID,
  TEMPLATE_REF_PREFIX,
  TEMPLATE_REF_RE,
  templateCredentialRef,
} from './refs'
export {
  AUXILIARY_MODES,
  AUXILIARY_SLOTS,
  modelAllowedOnRoute,
  normalizeAuxiliaryInput,
  normalizeDefaultsInput,
  normalizeDiscoveryRequest,
  normalizeRouteIdInput,
  normalizeRouteInput,
  normalizeRuntimeInput,
  PROTOCOL_APIS,
  ProvidersError,
  ROUTE_EXTRA_FIELDS,
  ROUTE_ID_RE,
  routeSelectable,
  THINKING_LEVELS,
} from './validate'
export type { DiscoveryRequest } from './validate'
export { LLM_PI_AI_SETTINGS_NS, planDiscovery, runConnectionTest, runDiscoverModels } from './ops'
export type { ConnectionTestResult, DiscoveryPlan, LlmDiscoveryLike } from './ops'
export { planLegacyImport, slug } from './legacy-import'
export type { LegacyImportPlan, LegacyImportSkipped } from './legacy-import'
export { legacyModelAliases, legacyRecordId, legacyRecordName, mapLegacyHistoryMessages, resolveLegacyTarget } from './legacy-bridge'
export type { LegacyTarget } from './legacy-bridge'

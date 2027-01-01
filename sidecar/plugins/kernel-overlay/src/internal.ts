/**
 * `@mychat/kernel-overlay/internal` — diagnostic/test entry (lib/internal.js): the pure compiler,
 * CLI option parsing and artifact constants. Never imported by the running kernel.
 */
export {
  AUXILIARY_SLOTS,
  buildAuxiliaryOverrides,
  buildMcpServers,
  buildPluginInserts,
  compileOverlay,
  DEFAULT_LLAMA_PORT,
  effectiveCredentialRef,
  isLocalRouteId,
  LLM_PI_AI_BASELINE_CONFIG,
  LOCAL_ROUTE_IDS,
  mapMcpEnvValue,
  modelCredentialRef,
  normalizeBaseUrl,
  OVERLAY_FILENAME,
  OVERLAY_HEADER,
  parseStorageDocument,
  PLUGINS_OVERLAY_DIRNAME,
  PROTOCOL_APIS,
  resolveDefaultSelection,
  resolveLlamaPort,
  routeToProfile,
  sanitizeModelEntry,
  sanitizeUpper,
  TEMPLATE_PROVIDER_ID,
  templateCredentialRef,
  THINKING_LEVELS,
} from './overlay'
export { parseCliArgs, runOverlay, UsageError } from './cli'
export type { CliOptions, RunResult } from './cli'
export type { CompileInput, CompileResult, CompileSummary, PluginFragmentInput } from './overlay'

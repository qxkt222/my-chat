/**
 * `@mychat/kernel-llm-template/internal` — diagnostic/test entry (lib/internal.js): the pure
 * ApiTemplate renderer / SSE parser / model-id codec. No DSH imports; never imported by the kernel.
 */
export {
  classifyHttpStatus,
  clipText,
  decodeTemplateModelId,
  encodeTemplateModelId,
  extractPath,
  mapMessagesForTemplate,
  parseSseLine,
  renderTemplateBody,
  renderTemplateHeaders,
  splitJsonPath,
  sseConfigFromTemplate,
  stripDataPrefix,
  TEMPLATE_MODEL_PREFIX,
  TEMPLATE_PROVIDER_ID,
  textOfContent,
  topLevelErrorMessage,
  withQueryParams,
} from './template'
export type { ApiTemplateLike, SseConfig, SseLineResult, TemplateBodyVars, TemplateMessage } from './template'

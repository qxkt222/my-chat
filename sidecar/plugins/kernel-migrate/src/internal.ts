/**
 * `@mychat/kernel-migrate/internal` — diagnostic/test entry (lib/internal.js): primitives, session build/inverse, domain specs, phase runners. Never imported by the running kernel.
 */
export {
  b64Encode,
  byteArrayFrom,
  canonicalEqual,
  canonicalJson,
  cloneJson,
  decodeEmbedding,
  decodeEscapedComponent,
  encodeEmbedding,
  isPlainObject,
  isSensitiveSettingKey,
  k,
  keyHash,
  nowIso,
  parseEpochMs,
  parseSecretMarker,
  recordKey,
  routeIdFor,
  SECRET_PREFIX,
  sha1Hex,
  sha256Hex,
  slugify,
  toPosix,
  unk,
  uuidv5,
} from './util'
export { resolvePaths, FatalMigrationError } from './paths'
export { sweepStaleTmpFiles, sweepStaleTmpInDir, writeFileAtomic, isOwnTmpName, isDomainRecordTmpName } from './atomic'
export { loadStaging, KNOWN_TREES } from './staging'
export { openMigrateStore } from './store'
export { MIGRATION_DOMAINS, LEGACY_NAMESPACES } from './domains/specs'
export {
  AGENT_PRESET_BY_KIND,
  SESSION_PREFIX_BY_KIND,
  normalizeMessage,
  normalizeTavernConversation,
  normalizeTavernMessageForCompare,
  normalizeWorkConversation,
  normalizeWorkMessageForCompare,
  prepareMessages,
  sessionIdFor,
} from './session/model'
export { buildSessionEvents, mapErrorCode, META_EVENT_TYPE, NO_REPLY_CODE } from './session/build'
export { toLegacy } from './session/inverse'
export { eventsHash, headerMatches, readExistingSession, writeSessionLog } from './session/write'
export { ReportBuilder } from './runtime'
export { buildChecks, runConvert, computeFingerprint } from './convert/convert'
export { runVerify } from './verify/verify'
export { draftModelRoute } from './convert/settings-models'
export { renderSkillMarkdown } from './convert/skills-memory'
export { normalizeServerName } from './convert/mcp-teams'
export { BUILTIN_LEGACY_PLUGIN_IDS, splitPluginKvLsKey, PREF_USED_KEYS } from './convert/misc-domains'
export { classifyPath } from './convert/manifest'
export { LegacyArchive } from './convert/legacy-archive'
export {
  kvKeyOf,
  legacyPersonaFromRecord,
  reconstructAdapter,
  reconstructDraw,
  reconstructKnowledgeChunk,
  reconstructMemory,
  reconstructMcpServer,
  reconstructModel,
  reconstructPrefValue,
  reconstructSettingValue,
  reconstructSkill,
  settingRoundtripEqual,
} from './inverse/domains'

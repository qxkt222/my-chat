// app/onboarding/index.ts — 迁移首启向导公共出口（W8-G）。
export { OnboardingGate } from "./OnboardingGate";
export type { OnboardingGateProps } from "./OnboardingGate";
export { MigrationWizard } from "./MigrationWizard";
export type { MigrationWizardProps } from "./MigrationWizard";
export { decideOnboarding } from "./gate";
export type { OnboardingDecision } from "./gate";
export { reloadProvidersAfterMigration } from "./providers-reload";
export type { ProvidersReloadResult, ReloadProvidersOptions } from "./providers-reload";
export { createOnboardingT } from "./i18n";
export type { OnboardingT } from "./i18n";
export { collectLocalStorageEntries } from "./storage";
export type { LegacyStorageEntry, StorageLike } from "./storage";
export {
  asPhase,
  formatBytes,
  needsMigration,
  normalizeDone,
  normalizeProgress,
  parseInventory,
  parseReport,
  preflightBlockReason,
  REPORT_CHECK_IDS,
  REPORT_RELATIVE_PATH,
  summarizeEntities,
} from "./report";
export type {
  MigrationCheck,
  MigrationDone,
  MigrationInventory,
  MigrationPhase,
  MigrationProgress,
  MigrationReport,
  MigrationWarning,
} from "./report";

// panels/models/types.ts — 模型与服务商面板的归一类型（W8-G）。
// 形状真相源：docs/models-contract.md §1–§3/§5、docs/kernel-namespaces.md §providers/§runtimes、DSH llm 原生 Remote。

import type { JsonValue } from "@/kernel/types";

export type ProviderCategory = "official" | "domestic" | "aggregator" | "local" | "custom";

export interface PresetModel {
  id: string;
  name?: string;
}

/** `providers/presets` 的卡片（03 §7.1 / models-contract §3）。 */
export interface PresetCard {
  id: string;
  name: string;
  category: string;
  routeId: string;
  routeKind: string;
  api: string | null;
  apiHint?: string;
  baseURL: string | null;
  legacyApiUrl: string;
  credentialRef: string | null;
  defaultModels: PresetModel[];
  compat?: Record<string, JsonValue>;
  verified: boolean;
  notes: string;
  optionalBuiltinRoutes?: string[];
}

export interface TemplateCard {
  id: string;
  name: string;
  [key: string]: unknown;
}

export interface ProviderCatalog {
  presets: PresetCard[];
  extra: PresetCard[];
  template: TemplateCard | null;
  credentialRefRule: string;
  templateRefRule: string;
  auxiliarySlots: string[];
  protocols: string[];
  presetCount: number;
}

export interface ModelEntry {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  input?: string[];
  reasoningEfforts?: false | Record<string, string | null>;
  compat?: Record<string, JsonValue>;
}

export interface RetryPolicy {
  maxRetries?: number;
  retryableCodes?: string[];
  initialDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
}

/** `routes[routeId]`（models-contract §1.1）。 */
export interface RouteRecord {
  routeId: string;
  presetId: string | null;
  displayName: string;
  api: string | null;
  baseURL: string | null;
  models: ModelEntry[];
  compat?: Record<string, JsonValue>;
  reasoningEffort?: string;
  credentialRef: string | null;
  builtin: boolean;
  enabled: boolean;
  source: string;
  retryPolicy?: RetryPolicy;
  streamIdleTimeoutMs?: number;
  defaultContextWindow?: number;
  defaultMaxTokens?: number;
}

export interface DefaultsRecord {
  defaultRoute: string | null;
  defaultModel: string | null;
  reasoningEffort?: string;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  stop?: string[];
}

export type AuxiliaryMode = "auto" | "primary" | "specific";

export interface AuxRecord {
  slot: string;
  mode: AuxiliaryMode;
  routeId: string | null;
  model: string | null;
  reasoningEffort?: string;
}

export interface AuxiliaryState {
  slots: Record<string, AuxRecord>;
  slotNames: string[];
}

export interface RuntimeInfo {
  llamaPort: number;
  stored: number | null;
}

export interface CredentialInfo {
  ref: string;
  kind: string;
  configured: boolean;
  writable: boolean;
  masked?: string;
}

export interface TestConnectionResult {
  ok: boolean;
  kind: string;
  provider?: string;
  models: string[];
  latencyMs: number;
  error?: { code: string; message: string };
}

export interface DiscoveredModel {
  id: string;
  name?: string;
}

export interface ComponentStatus {
  id: string;
  installed: boolean;
  path: string | null;
  bytes: number;
  bundled: boolean;
}

export interface ProcStatus {
  running: boolean;
  port: number | null;
  pid: number | null;
  error: string | null;
}

export interface LlmProvider {
  id: string;
  name: string;
}

export type KnownErrorCode = "MISSING_CREDENTIAL" | "NO_MODEL" | "RATE_LIMIT" | "SCHEMA_TOO_NEW";

export interface ClassifiedError {
  code: string;
  message: string;
  known: KnownErrorCode | null;
}

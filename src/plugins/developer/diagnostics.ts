// plugins/developer/diagnostics.ts — 插件诊断报告（插件中心「开发者」tab；README §5.7 诊断可导出）。
//
// 纯数据组装：面板把各数据面读数（已安装 / 内核审计 / 前端沙箱审计 / 市场源 / 脚本 / 旧格式 / v2 扫描）
// 交给 buildPluginDiagnosticsReport，产出可 JSON 序列化的报告（含 schemaVersion/kind/generatedAt/appVersion），
// 可复制到剪贴板或写入 `<dataRoot>/reports/`。绝不包含凭据/令牌（调用方只传已脱敏读数）。

import type { PluginAuditEntry } from "../v3/audit";

export const PLUGIN_DIAGNOSTICS_KIND = "plugin-diagnostics" as const;

export interface PluginDiagnosticsInput {
  appVersion: string;
  generatedAt?: string;
  installed?: unknown[];
  kernelAudit?: unknown[];
  uiAudit?: readonly PluginAuditEntry[];
  marketSources?: unknown[];
  scripts?: unknown[];
  legacy?: Record<string, unknown>;
  v2?: Record<string, unknown>;
  v3?: Record<string, unknown>;
  errors?: string[];
}

export interface PluginDiagnosticsReport {
  schemaVersion: 1;
  kind: typeof PLUGIN_DIAGNOSTICS_KIND;
  generatedAt: string;
  appVersion: string;
  summary: {
    installed: number;
    kernelAudit: number;
    uiAudit: number;
    marketSources: number;
    scripts: number;
    errors: number;
  };
  sections: {
    installed: unknown[];
    kernelAudit: unknown[];
    uiAudit: PluginAuditEntry[];
    marketSources: unknown[];
    scripts: unknown[];
    legacy: Record<string, unknown>;
    v2: Record<string, unknown>;
    v3: Record<string, unknown>;
    errors: string[];
  };
}

function toJsonSafe<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** 组装插件诊断报告（对象；无凭据字段）。 */
export function buildPluginDiagnosticsReport(
  input: PluginDiagnosticsInput
): PluginDiagnosticsReport {
  const installed = toJsonSafe(asArray(input.installed));
  const kernelAudit = toJsonSafe(asArray(input.kernelAudit));
  const uiAudit = toJsonSafe([...(input.uiAudit ?? [])]);
  const marketSources = toJsonSafe(asArray(input.marketSources));
  const scripts = toJsonSafe(asArray(input.scripts));
  const errors = asArray(input.errors).filter((e): e is string => typeof e === "string");
  return {
    schemaVersion: 1,
    kind: PLUGIN_DIAGNOSTICS_KIND,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    appVersion: input.appVersion,
    summary: {
      installed: installed.length,
      kernelAudit: kernelAudit.length,
      uiAudit: uiAudit.length,
      marketSources: marketSources.length,
      scripts: scripts.length,
      errors: errors.length,
    },
    sections: {
      installed,
      kernelAudit,
      uiAudit,
      marketSources,
      scripts,
      legacy: toJsonSafe(input.legacy ?? {}),
      v2: toJsonSafe(input.v2 ?? {}),
      v3: toJsonSafe(input.v3 ?? {}),
      errors,
    },
  };
}

/** 报告 → 格式化 JSON 文本（保存/复制用）。 */
export function formatPluginDiagnosticsReport(report: PluginDiagnosticsReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

/** 诊断报告文件名（写入 `<dataRoot>/reports/`；时间戳 YYYYMMDDTHHMMSSZ 近似，避免特殊字符）。 */
export function diagnosticsReportFileName(date: Date): string {
  const iso = date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
  return `plugins-diag-${iso}.json`;
}

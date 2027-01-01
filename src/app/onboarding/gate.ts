// app/onboarding/gate.ts — 「是否需要迁移首启向导」的共用判定（bootstrap 延后内核启动 与 OnboardingGate 共用同一逻辑）。
// 只经 PanelHostApi：host.fs.{dataRoot,readText}（读 <v6>/migration/state.json）+ host.migration.preflight()。
import type { PanelHostApi } from "@/host/types";
import { needsMigration, parseInventory, type MigrationInventory } from "./report";

export interface OnboardingDecision {
  needs: boolean;
  inventory: MigrationInventory | null;
}

function joinPath(root: string, ...parts: readonly string[]): string {
  const sep = root.includes("\\") ? "\\" : "/";
  const base = root.replace(/[\\/]+$/, "");
  return [base, ...parts].join(sep);
}

/**
 * 判定是否需要迁移首启向导：
 *   · 快速路径：`<v6>/migration/state.json` 的 phase === "complete" → `{needs:false}`（不调用 v6_preflight，
 *     避免每次启动都触发旧 sled 快照复制）；
 *   · state.json 不可读（未迁移 / 非 Tauri / 回滚后）→ `host.migration.preflight()` → Inventory：
 *     旧根存在且 v6 未 complete → `{needs:true, inventory}`；否则 `{needs:false, inventory}`；
 *   · 预检抛错 / 返回不可解析 → 上抛由调用方处理（bootstrap 按「无需迁移」立即启动内核；Gate 不显示遮罩）。
 */
export async function decideOnboarding(host: PanelHostApi): Promise<OnboardingDecision> {
  try {
    const root = await host.fs.dataRoot();
    const text = await host.fs.readText(joinPath(root, "migration", "state.json"));
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>)["phase"] === "complete"
    ) {
      return { needs: false, inventory: null };
    }
  } catch {
    // 没有 state.json（尚未迁移）/ 非 Tauri 环境：回退完整预检。
  }
  const inventory = parseInventory(await host.migration.preflight());
  if (inventory === null) return { needs: false, inventory: null };
  return { needs: needsMigration(inventory), inventory };
}

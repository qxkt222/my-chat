// lib/plugin-mode.ts — 插件模式改动门面（契约 §3.2）
//
// 现阶段唯一受认可的应用/插件改动入口：暂存 → 行级 diff 二次确认 → 接受/拒绝 → 改动记录。
//   - computeLineDiff / formatDiff：纯函数（逐行 LCS，可单测）
//   - proposePluginWrite(path, content)：pluginStageWrite → askConfirm(含截断 diff) →
//       接受：pluginAcceptChange + writePluginModeChange(decision:"accepted")
//       拒绝：pluginRejectChange + writePluginModeChange(decision:"rejected")
//   - rollbackPluginChange(id, path?)：pluginRollbackChange + writePluginModeChange(action:"rollback", 带 path)
// 失败时 IPC 错误向上抛（不在此 toast，由调用方处理）；报告写入失败不影响主流程。

import { askConfirm } from "@/components/ui/ConfirmDialog";
import { showToast } from "@/components/ui/Toast";
import { t } from "@/lib/i18n";
import {
  pluginAcceptChange,
  pluginRejectChange,
  pluginRollbackChange,
  pluginStageWrite,
} from "@/lib/ipc/plugin-mode";
import { writePluginModeChange, type PluginModeChangeEntry } from "@/lib/reports";

export type DiffKind = "same" | "add" | "del";

export interface DiffLine {
  kind: DiffKind;
  text: string;
}

/** 确认框里最多展示的 diff 行数 / 字符数（超出截断加 "…"）。 */
export const DIFF_CONFIRM_MAX_LINES = 60;
export const DIFF_CONFIRM_MAX_CHARS = 3000;

/** LCS 矩阵规模上限：任一方行数超过此值或 m*n 超过上限时只返回摘要，不跑矩阵。 */
export const DIFF_MAX_LINES = 2000;
export const DIFF_MAX_CELLS = 4_000_000;

const PREFIX: Record<DiffKind, string> = { same: " ", add: "+", del: "-" };

/** 暂存命令返回的改动记录（Rust pending/<id>.json 的形状）。 */
export interface StagedChange {
  id: string;
  path: string;
  old_exists: boolean;
  old_content: string | null;
  new_content: string;
  time: number;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
}

/**
 * 逐行 diff（LCS）：按 old → new 顺序输出 same/add/del 行。
 * 空串视为 0 行；CRLF/CR 先归一为 LF。
 * 规模超限（任一方 > DIFF_MAX_LINES 行或 m*n > DIFF_MAX_CELLS）时不跑矩阵，
 * 只返回两行摘要，避免大文件把渲染进程卡死。
 */
export function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const m = a.length;
  const n = b.length;
  if (m > DIFF_MAX_LINES || n > DIFF_MAX_LINES || m * n > DIFF_MAX_CELLS) {
    return [
      { kind: "del", text: `<旧文件 ${m} 行>` },
      { kind: "add", text: `<新文件 ${n} 行>` },
    ];
  }
  // dp[i][j] = LCS(a[i..], b[j..])
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    if (row === undefined || nextRow === undefined) continue;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) row[j] = (nextRow[j + 1] ?? 0) + 1;
      else row[j] = Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m || j < n) {
    if (i < m && j < n && a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] ?? "" });
      i += 1;
      j += 1;
      continue;
    }
    const delScore = i < m ? (dp[i + 1]?.[j] ?? 0) : -1;
    const addScore = j < n ? (dp[i]?.[j + 1] ?? 0) : -1;
    if (i < m && delScore >= addScore) {
      out.push({ kind: "del", text: a[i] ?? "" });
      i += 1;
    } else {
      out.push({ kind: "add", text: b[j] ?? "" });
      j += 1;
    }
  }
  return out;
}

/** 行前缀格式化：same=" " / add="+" / del="-"（不输出 diff --git 头）。 */
export function formatDiff(diff: DiffLine[]): string {
  return diff.map((line) => `${PREFIX[line.kind]}${line.text}`).join("\n");
}

/** 截断过长的 diff 文本，避免确认框被超大文件撑爆。 */
function truncateDiff(formatted: string): string {
  const lines = formatted.split("\n");
  let out = formatted;
  if (lines.length > DIFF_CONFIRM_MAX_LINES) {
    out = `${lines.slice(0, DIFF_CONFIRM_MAX_LINES).join("\n")}\n…`;
  }
  if (out.length > DIFF_CONFIRM_MAX_CHARS) {
    out = `${out.slice(0, DIFF_CONFIRM_MAX_CHARS)}…`;
  }
  return out;
}

function parseStagedChange(
  raw: string,
  fallbackPath: string,
  fallbackContent: string
): StagedChange {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error("staged change is not an object");
  const id = parsed.id;
  if (typeof id !== "string" || id === "") throw new Error("staged change missing id");
  const oldContent = parsed.old_content;
  return {
    id,
    path: typeof parsed.path === "string" && parsed.path !== "" ? parsed.path : fallbackPath,
    old_exists: parsed.old_exists === true,
    old_content: typeof oldContent === "string" ? oldContent : null,
    new_content: typeof parsed.new_content === "string" ? parsed.new_content : fallbackContent,
    time: typeof parsed.time === "number" ? parsed.time : 0,
  };
}

/** 报告写入：自身失败也不能影响改动流程。 */
async function safeWriteChange(entry: PluginModeChangeEntry): Promise<void> {
  try {
    await writePluginModeChange(entry);
  } catch {
    // writePluginModeChange 自身已静默；这里兜底 mock/替换实现抛错的场景
  }
}

/**
 * 提议一次插件/应用改动：暂存 → 展示 diff 二次确认 → 接受或拒绝。
 * 返回 "accepted" / "rejected"；暂存、解析、接受失败时 toast("error") 并返回 "rejected"。
 */
export async function proposePluginWrite(
  path: string,
  content: string
): Promise<"accepted" | "rejected"> {
  let stagedRaw: string;
  try {
    stagedRaw = await pluginStageWrite(path, content);
  } catch (err) {
    showToast("error", t("pluginMode.stageFailed", { error: errorMessage(err) }));
    return "rejected";
  }

  let change: StagedChange;
  try {
    change = parseStagedChange(stagedRaw, path, content);
  } catch (err) {
    showToast("error", t("pluginMode.stageFailed", { error: errorMessage(err) }));
    return "rejected";
  }

  const oldText = change.old_exists ? (change.old_content ?? "") : "";
  const diff = computeLineDiff(oldText, change.new_content);
  const visibleDiff = truncateDiff(formatDiff(diff));

  let confirmed = false;
  try {
    confirmed = await askConfirm(
      t("pluginMode.confirmWrite", { path: change.path, diff: visibleDiff })
    );
  } catch {
    confirmed = false;
  }

  if (confirmed) {
    try {
      await pluginAcceptChange(change.id);
    } catch (err) {
      showToast("error", t("pluginMode.acceptFailed", { error: errorMessage(err) }));
      return "rejected";
    }
    await safeWriteChange({
      id: change.id,
      path: change.path,
      action: "write",
      decision: "accepted",
      message: t("pluginMode.reportAccepted", { path: change.path }),
    });
    return "accepted";
  }

  try {
    await pluginRejectChange(change.id);
  } catch (err) {
    showToast("error", t("pluginMode.rejectFailed", { error: errorMessage(err) }));
  }
  await safeWriteChange({
    id: change.id,
    path: change.path,
    action: "write",
    decision: "rejected",
    message: t("pluginMode.reportRejected", { path: change.path }),
  });
  return "rejected";
}

/**
 * 一键回滚某条已接受的改动：调 Rust 恢复快照并写 plugin-mode-changes 报告（带 path）。
 * IPC 失败时把错误原样抛给调用方（由调用方负责 showToast，门面不 toast，避免双提示）。
 */
export async function rollbackPluginChange(id: string, path?: string): Promise<void> {
  await pluginRollbackChange(id);
  await safeWriteChange({
    id,
    ...(path !== undefined ? { path } : {}),
    action: "rollback",
    message: t("pluginMode.reportRollback", { id }),
  });
}

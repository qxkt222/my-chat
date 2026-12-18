// lib/plugin-mode.test.ts — 行级 diff + 插件模式改动门面（契约 §3.2）
import { describe, it, expect, vi, beforeEach } from "vitest";

const ipc = vi.hoisted(() => ({
  pluginStageWrite: vi.fn(),
  pluginAcceptChange: vi.fn(),
  pluginRejectChange: vi.fn(),
  pluginRollbackChange: vi.fn(),
}));
vi.mock("@/lib/ipc/plugin-mode", () => ipc);

const confirm = vi.hoisted(() => ({ askConfirm: vi.fn() }));
vi.mock("@/components/ui/ConfirmDialog", () => confirm);

const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock("@/components/ui/Toast", () => toast);

const reports = vi.hoisted(() => ({ writePluginModeChange: vi.fn() }));
vi.mock("@/lib/reports", () => reports);

const i18n = vi.hoisted(() => ({
  t: vi.fn((key: string, vars?: Record<string, string | number>) =>
    vars === undefined ? key : `${key} ${JSON.stringify(vars)}`
  ),
}));
vi.mock("@/lib/i18n", () => i18n);

import {
  DIFF_CONFIRM_MAX_LINES,
  DIFF_MAX_LINES,
  computeLineDiff,
  formatDiff,
  proposePluginWrite,
  rollbackPluginChange,
} from "./plugin-mode";

const CHANGE_ID = "1700000000000-001";
const TARGET = "/app/src/plugins/demo/index.ts";

function stagedJson(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: CHANGE_ID,
    path: TARGET,
    old_exists: true,
    old_content: "line1\nold",
    new_content: "line1\nnew",
    time: 1700000000000,
    ...over,
  });
}

beforeEach(() => {
  ipc.pluginStageWrite.mockReset();
  ipc.pluginAcceptChange.mockReset();
  ipc.pluginRejectChange.mockReset();
  ipc.pluginRollbackChange.mockReset();
  confirm.askConfirm.mockReset();
  toast.showToast.mockReset();
  reports.writePluginModeChange.mockReset();
  reports.writePluginModeChange.mockResolvedValue(undefined);
  i18n.t.mockClear();
});

describe("computeLineDiff", () => {
  it("完全相同 → 全 same", () => {
    expect(computeLineDiff("a\nb", "a\nb")).toEqual([
      { kind: "same", text: "a" },
      { kind: "same", text: "b" },
    ]);
  });

  it("替换一行 → same + del + add", () => {
    expect(computeLineDiff("a\nb\nc", "a\nx\nc")).toEqual([
      { kind: "same", text: "a" },
      { kind: "del", text: "b" },
      { kind: "add", text: "x" },
      { kind: "same", text: "c" },
    ]);
  });

  it("插入一行", () => {
    expect(computeLineDiff("a\nc", "a\nb\nc")).toEqual([
      { kind: "same", text: "a" },
      { kind: "add", text: "b" },
      { kind: "same", text: "c" },
    ]);
  });

  it("删除一行", () => {
    expect(computeLineDiff("a\nb", "a")).toEqual([
      { kind: "same", text: "a" },
      { kind: "del", text: "b" },
    ]);
  });

  it("空旧文本 → 全部 add；空新文本 → 全部 del；两边空 → []", () => {
    expect(computeLineDiff("", "n1\nn2")).toEqual([
      { kind: "add", text: "n1" },
      { kind: "add", text: "n2" },
    ]);
    expect(computeLineDiff("o1", "")).toEqual([{ kind: "del", text: "o1" }]);
    expect(computeLineDiff("", "")).toEqual([]);
  });

  it("CRLF / CR 归一为 LF 后比较", () => {
    expect(computeLineDiff("a\r\nb\r\n", "a\nb\n")).toEqual([
      { kind: "same", text: "a" },
      { kind: "same", text: "b" },
      { kind: "same", text: "" },
    ]);
  });

  it("重复行仍按 LCS 产出合法序列", () => {
    expect(computeLineDiff("x\nx", "x")).toEqual([
      { kind: "same", text: "x" },
      { kind: "del", text: "x" },
    ]);
  });

  it("任一方超过 DIFF_MAX_LINES 行 → 不跑矩阵，返回两行摘要", () => {
    const bigOld = Array.from({ length: DIFF_MAX_LINES + 1 }, (_, i) => `o${i}`).join("\n");
    expect(computeLineDiff(bigOld, "new\nfile")).toEqual([
      { kind: "del", text: `<旧文件 ${DIFF_MAX_LINES + 1} 行>` },
      { kind: "add", text: "<新文件 2 行>" },
    ]);

    const bigNew = Array.from({ length: DIFF_MAX_LINES + 5 }, (_, i) => `n${i}`).join("\n");
    expect(computeLineDiff("old", bigNew)).toEqual([
      { kind: "del", text: "<旧文件 1 行>" },
      { kind: "add", text: `<新文件 ${DIFF_MAX_LINES + 5} 行>` },
    ]);
  });

  it("恰好在 DIFF_MAX_LINES 行边界内仍走正常 LCS diff", () => {
    const lines = Array.from({ length: DIFF_MAX_LINES }, (_, i) => `l${i}`);
    const diff = computeLineDiff(lines.join("\n"), "l0");
    expect(diff[0]).toEqual({ kind: "same", text: "l0" });
    expect(diff.some((d) => d.text.startsWith("<旧文件"))).toBe(false);
    expect(diff).toHaveLength(DIFF_MAX_LINES);
  });
});

describe("formatDiff", () => {
  it("按 same/add/del 加前缀", () => {
    expect(
      formatDiff([
        { kind: "same", text: "a" },
        { kind: "del", text: "b" },
        { kind: "add", text: "c" },
      ])
    ).toBe(" a\n-b\n+c");
  });
});

describe("proposePluginWrite — 接受", () => {
  it("stage → 确认文案含 diff → accept → 写 accepted 报告 → 返回 accepted", async () => {
    ipc.pluginStageWrite.mockResolvedValue(stagedJson());
    ipc.pluginAcceptChange.mockResolvedValue(TARGET);
    confirm.askConfirm.mockResolvedValue(true);

    const result = await proposePluginWrite(TARGET, "line1\nnew");

    expect(result).toBe("accepted");
    expect(ipc.pluginStageWrite).toHaveBeenCalledWith(TARGET, "line1\nnew");
    expect(confirm.askConfirm).toHaveBeenCalledTimes(1);
    const message = String(confirm.askConfirm.mock.calls[0]?.[0] ?? "");
    expect(message).toContain("pluginMode.confirmWrite");
    expect(message).toContain(TARGET);
    expect(message).toContain(" line1");
    expect(message).toContain("-old");
    expect(message).toContain("+new");
    expect(ipc.pluginAcceptChange).toHaveBeenCalledWith(CHANGE_ID);
    expect(ipc.pluginRejectChange).not.toHaveBeenCalled();
    expect(reports.writePluginModeChange).toHaveBeenCalledWith(
      expect.objectContaining({
        id: CHANGE_ID,
        path: TARGET,
        action: "write",
        decision: "accepted",
      })
    );
  });

  it("old_exists=false 时旧文本按空处理（diff 全为 +）", async () => {
    ipc.pluginStageWrite.mockResolvedValue(
      stagedJson({ old_exists: false, old_content: null, new_content: "brand\nnew" })
    );
    ipc.pluginAcceptChange.mockResolvedValue(TARGET);
    confirm.askConfirm.mockResolvedValue(true);

    const result = await proposePluginWrite(TARGET, "brand\nnew");

    expect(result).toBe("accepted");
    const message = String(confirm.askConfirm.mock.calls[0]?.[0] ?? "");
    expect(message).toContain("+brand");
    expect(message).not.toContain("-brand");
  });

  it("报告写入失败不影响 accepted 结果", async () => {
    ipc.pluginStageWrite.mockResolvedValue(stagedJson());
    ipc.pluginAcceptChange.mockResolvedValue(TARGET);
    confirm.askConfirm.mockResolvedValue(true);
    reports.writePluginModeChange.mockRejectedValue(new Error("disk full"));

    await expect(proposePluginWrite(TARGET, "line1\nnew")).resolves.toBe("accepted");
  });
});

describe("proposePluginWrite — 拒绝与失败", () => {
  it("确认框拒绝 → rejectChange → 写 rejected 报告 → 返回 rejected", async () => {
    ipc.pluginStageWrite.mockResolvedValue(stagedJson());
    ipc.pluginRejectChange.mockResolvedValue(undefined);
    confirm.askConfirm.mockResolvedValue(false);

    const result = await proposePluginWrite(TARGET, "line1\nnew");

    expect(result).toBe("rejected");
    expect(ipc.pluginRejectChange).toHaveBeenCalledWith(CHANGE_ID);
    expect(ipc.pluginAcceptChange).not.toHaveBeenCalled();
    expect(reports.writePluginModeChange).toHaveBeenCalledWith(
      expect.objectContaining({
        id: CHANGE_ID,
        path: TARGET,
        action: "write",
        decision: "rejected",
      })
    );
    expect(toast.showToast).not.toHaveBeenCalled();
  });

  it("stage 失败 → showToast error，返回 rejected，不弹确认", async () => {
    ipc.pluginStageWrite.mockRejectedValue(new Error("只读保护状态"));

    const result = await proposePluginWrite(TARGET, "x");

    expect(result).toBe("rejected");
    expect(toast.showToast).toHaveBeenCalledWith(
      "error",
      expect.stringContaining("pluginMode.stageFailed")
    );
    expect(String(toast.showToast.mock.calls[0]?.[1] ?? "")).toContain("只读保护状态");
    expect(confirm.askConfirm).not.toHaveBeenCalled();
    expect(reports.writePluginModeChange).not.toHaveBeenCalled();
  });

  it("stage 返回非法 JSON → showToast error，返回 rejected", async () => {
    ipc.pluginStageWrite.mockResolvedValue("{bad");

    await expect(proposePluginWrite(TARGET, "x")).resolves.toBe("rejected");
    expect(toast.showToast).toHaveBeenCalledWith(
      "error",
      expect.stringContaining("pluginMode.stageFailed")
    );
    expect(confirm.askConfirm).not.toHaveBeenCalled();
  });

  it("stage 返回缺少 id → showToast error，返回 rejected", async () => {
    ipc.pluginStageWrite.mockResolvedValue(JSON.stringify({ path: TARGET }));

    await expect(proposePluginWrite(TARGET, "x")).resolves.toBe("rejected");
    expect(toast.showToast).toHaveBeenCalledWith("error", expect.any(String));
    expect(confirm.askConfirm).not.toHaveBeenCalled();
  });

  it("accept 失败 → showToast error，返回 rejected，不写 accepted 报告", async () => {
    ipc.pluginStageWrite.mockResolvedValue(stagedJson());
    confirm.askConfirm.mockResolvedValue(true);
    ipc.pluginAcceptChange.mockRejectedValue(new Error("write denied"));

    await expect(proposePluginWrite(TARGET, "line1\nnew")).resolves.toBe("rejected");
    expect(toast.showToast).toHaveBeenCalledWith(
      "error",
      expect.stringContaining("pluginMode.acceptFailed")
    );
    expect(reports.writePluginModeChange).not.toHaveBeenCalled();
  });

  it("reject 失败 → showToast error，仍写 rejected 报告并返回 rejected", async () => {
    ipc.pluginStageWrite.mockResolvedValue(stagedJson());
    confirm.askConfirm.mockResolvedValue(false);
    ipc.pluginRejectChange.mockRejectedValue(new Error("reject boom"));

    await expect(proposePluginWrite(TARGET, "line1\nnew")).resolves.toBe("rejected");
    expect(toast.showToast).toHaveBeenCalledWith(
      "error",
      expect.stringContaining("pluginMode.rejectFailed")
    );
    expect(reports.writePluginModeChange).toHaveBeenCalledWith(
      expect.objectContaining({ decision: "rejected" })
    );
  });

  it("askConfirm 自身抛错 → 视为拒绝并走 reject 流程", async () => {
    ipc.pluginStageWrite.mockResolvedValue(stagedJson());
    confirm.askConfirm.mockRejectedValue(new Error("dialog broke"));
    ipc.pluginRejectChange.mockResolvedValue(undefined);

    await expect(proposePluginWrite(TARGET, "line1\nnew")).resolves.toBe("rejected");
    expect(ipc.pluginRejectChange).toHaveBeenCalledWith(CHANGE_ID);
  });

  it("超长 diff 在确认文案中被截断（含 … 且不含末尾行）", async () => {
    const lines = Array.from({ length: DIFF_CONFIRM_MAX_LINES + 10 }, (_, i) => `l${i}`);
    ipc.pluginStageWrite.mockResolvedValue(
      stagedJson({ old_exists: false, old_content: null, new_content: lines.join("\n") })
    );
    confirm.askConfirm.mockResolvedValue(false);
    ipc.pluginRejectChange.mockResolvedValue(undefined);

    await proposePluginWrite(TARGET, lines.join("\n"));
    const message = String(confirm.askConfirm.mock.calls[0]?.[0] ?? "");
    expect(message).toContain("…");
    expect(message).toContain("+l0");
    expect(message).toContain(`+l${DIFF_CONFIRM_MAX_LINES - 1}`);
    expect(message).not.toContain(`+l${DIFF_CONFIRM_MAX_LINES + 5}`);
  });
});

describe("rollbackPluginChange", () => {
  it("调用 Rust 回滚并写带 path 的 rollback 报告", async () => {
    ipc.pluginRollbackChange.mockResolvedValue(undefined);

    await expect(rollbackPluginChange(CHANGE_ID, TARGET)).resolves.toBeUndefined();

    expect(ipc.pluginRollbackChange).toHaveBeenCalledWith(CHANGE_ID);
    expect(reports.writePluginModeChange).toHaveBeenCalledWith(
      expect.objectContaining({
        id: CHANGE_ID,
        path: TARGET,
        action: "rollback",
        message: expect.stringContaining("pluginMode.reportRollback"),
      })
    );
    expect(toast.showToast).not.toHaveBeenCalled();
  });

  it("不传 path 时报告仍写出（不含 path 字段）", async () => {
    ipc.pluginRollbackChange.mockResolvedValue(undefined);

    await rollbackPluginChange(CHANGE_ID);
    const entry = reports.writePluginModeChange.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(entry.id).toBe(CHANGE_ID);
    expect(entry.action).toBe("rollback");
    expect("path" in entry).toBe(false);
  });

  it("回滚失败 → 抛错、不 toast（由调用方提示）、不写报告", async () => {
    ipc.pluginRollbackChange.mockRejectedValue(new Error("snapshot missing"));

    await expect(rollbackPluginChange(CHANGE_ID, TARGET)).rejects.toThrow("snapshot missing");
    expect(toast.showToast).not.toHaveBeenCalled();
    expect(reports.writePluginModeChange).not.toHaveBeenCalled();
  });

  it("报告写入失败不影响回滚成功", async () => {
    ipc.pluginRollbackChange.mockResolvedValue(undefined);
    reports.writePluginModeChange.mockRejectedValue(new Error("report failed"));

    await expect(rollbackPluginChange(CHANGE_ID, TARGET)).resolves.toBeUndefined();
  });
});

// @vitest-environment jsdom
//
// P0 —— 模型/服务商删除必须二次确认。
//
// 验收实测：点模型卡删除图标不弹确认，服务商直接删除；API Key 只存在这条
// 配置里，删掉不可恢复。这里钉住三件事：
//   1. 点删除先 askConfirm，文案写明 API Key 与模型配置不可恢复；
//   2. 取消 → 列表与 store 都不变、不落库；
//   3. 确认 → 删除并按 store 刷新列表；落库失败要 toast。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));

const db = vi.hoisted(() => ({
  saveModel: vi.fn(async (_model: Record<string, unknown>) => undefined),
  saveSetting: vi.fn(async (_key: string, _value: string) => undefined),
  getSetting: vi.fn(async (_key: string) => ""),
  listModels: vi.fn(async (): Promise<Array<Record<string, string>>> => []),
  deleteModel: vi.fn(async (_name: string) => undefined),
}));

vi.mock("@/lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tauri")>();
  return {
    ...actual,
    dbSaveModel: db.saveModel,
    dbSaveSetting: db.saveSetting,
    dbGetSetting: db.getSetting,
    dbListModelsDecrypted: db.listModels,
    dbDeleteModel: db.deleteModel,
    logDiag: vi.fn(),
  };
});

const dialog = vi.hoisted(() => ({ askConfirm: vi.fn(async (_message: string) => true) }));

vi.mock("@/components/ui/ConfirmDialog", () => ({
  askConfirm: dialog.askConfirm,
  ConfirmDialogHost: () => null,
}));

import { ModelsPanel } from "./ModelsPanel";
import { ToastContainer } from "@/components/ui/Toast";
import { useSettingsStore } from "@/stores/useSettingsStore";
import type { ModelConfig } from "@/types";

function scoped(activeModel: string) {
  return {
    activeModel,
    defaultParameters: {},
    budgetConfig: { mode: "auto" as const, usage_pct: 90, default_context_window: 8192 },
    globalInstruction: "",
    thinkingEnabled: true,
    reasoningEffort: "high" as const,
    stoppingStrings: [],
  };
}

function mkModel(name: string): ModelConfig {
  return {
    name,
    provider: "openai",
    api_url: "https://example.invalid/v1",
    api_key: "sk-secret",
    model: name,
  };
}

function resetStore(): void {
  useSettingsStore.setState({
    models: [mkModel("m1")],
    activeModel: "m1",
    scope: "work",
    scopes: { work: scoped("m1"), chat: scoped("m1") },
    defaultParameters: { temperature: 0.7, max_tokens: 2048 },
    loaded: true,
  });
}

function renderPanel(): void {
  render(
    <>
      <ModelsPanel />
      <ToastContainer />
    </>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  dialog.askConfirm.mockResolvedValue(true);
  db.deleteModel.mockResolvedValue(undefined);
  localStorage.clear();
  resetStore();
});

afterEach(cleanup);

describe("模型删除二次确认（P0）", () => {
  it("点删除先弹确认，文案写明 API Key 与模型配置不可恢复", async () => {
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "删除 m1" }));

    await waitFor(() => expect(dialog.askConfirm).toHaveBeenCalledTimes(1));
    const message = String(dialog.askConfirm.mock.calls[0]?.[0] ?? "");
    expect(message).toContain("m1");
    expect(message).toContain("API Key");
    expect(message).toContain("不可恢复");
  });

  it("取消后列表与 store 都不变，且不落库", async () => {
    dialog.askConfirm.mockResolvedValue(false);
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "删除 m1" }));

    await waitFor(() => expect(dialog.askConfirm).toHaveBeenCalledTimes(1));
    expect(useSettingsStore.getState().models.map((m) => m.name)).toEqual(["m1"]);
    expect(db.deleteModel).not.toHaveBeenCalled();
    expect(screen.queryAllByText("m1").length).toBeGreaterThan(0);
  });

  it("确认后从 store 删除并刷新列表", async () => {
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "删除 m1" }));

    await waitFor(() => expect(useSettingsStore.getState().models).toHaveLength(0));
    expect(db.deleteModel).toHaveBeenCalledWith("m1");
    await waitFor(() => expect(screen.queryAllByText("m1")).toHaveLength(0));
  });

  it("落库失败弹 toast，不静默吞掉", async () => {
    db.deleteModel.mockRejectedValueOnce(new Error("db locked"));
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "删除 m1" }));

    await screen.findByText(/删除失败/);
  });

  it("「服务商与连接」tab 的删除同样先确认", async () => {
    renderPanel();

    fireEvent.click(screen.getByRole("tab", { name: "服务商与连接" }));
    fireEvent.click(screen.getByRole("button", { name: "删除 m1" }));

    await waitFor(() => expect(dialog.askConfirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(useSettingsStore.getState().models).toHaveLength(0));
    expect(db.deleteModel).toHaveBeenCalledWith("m1");
  });

  it("「服务商与连接」tab 取消后服务商仍在列表与 store，且不落库", async () => {
    dialog.askConfirm.mockResolvedValue(false);
    renderPanel();

    fireEvent.click(screen.getByRole("tab", { name: "服务商与连接" }));
    fireEvent.click(screen.getByRole("button", { name: "删除 m1" }));

    await waitFor(() => expect(dialog.askConfirm).toHaveBeenCalledTimes(1));
    expect(useSettingsStore.getState().models.map((m) => m.name)).toEqual(["m1"]);
    expect(db.deleteModel).not.toHaveBeenCalled();
    expect(screen.queryAllByText("m1").length).toBeGreaterThan(0);
  });
});

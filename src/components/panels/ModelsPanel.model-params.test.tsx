// @vitest-environment jsdom
//
// T-095/096/097/098 —— 从设置弹窗迁到「模型与服务商」面板。
//
// 迁移口径：只改「怎么找到元素」。语义不变：
//   T-095 清空单模型温度后保存，params_json 不再包含 temperature；
//   T-096 删模型清理两个 scope 的 activeModel；
//   T-097 保存失败有提示、面板不关闭；
//   T-098 per-model 参数是草稿：取消后 store 与后续落库都还是旧值。

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));

const mock = vi.hoisted(() => ({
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
    dbSaveModel: mock.saveModel,
    dbSaveSetting: mock.saveSetting,
    dbGetSetting: mock.getSetting,
    dbListModelsDecrypted: mock.listModels,
    dbDeleteModel: mock.deleteModel,
    logDiag: vi.fn(),
  };
});

import { ModelsPanel } from "./ModelsPanel";
import { ToastContainer } from "@/components/ui/Toast";
import { useSettingsStore, type SettingsScope } from "@/stores/useSettingsStore";
import type { ModelConfig, ModelParameters } from "@/types";

const realSave = useSettingsStore.getState().save;

function scoped(activeModel: string, parameters: ModelParameters = {}) {
  return {
    activeModel,
    defaultParameters: parameters,
    budgetConfig: { mode: "auto" as const, usage_pct: 90, default_context_window: 8192 },
    globalInstruction: "",
    thinkingEnabled: true,
    reasoningEffort: "high" as const,
    stoppingStrings: [],
  };
}

function mkModel(name: string, parameters?: ModelParameters): ModelConfig {
  return {
    name,
    provider: "openai",
    api_url: "https://example.invalid/v1",
    api_key: "k",
    model: name,
    ...(parameters ? { parameters } : {}),
  };
}

function resetStore(scope: SettingsScope = "work") {
  const values = {
    work: scoped("m1"),
    chat: scoped("m1"),
  };
  useSettingsStore.setState({
    models: [mkModel("m1", { temperature: 0.3 })],
    activeModel: "m1",
    defaultParameters: { temperature: 0.7, max_tokens: 2048 },
    scope,
    scopes: values,
    loaded: true,
    save: realSave,
  });
}

function lastSavedParams(): unknown {
  const call = mock.saveModel.mock.calls.at(-1)?.[0];
  if (!call) throw new Error("dbSaveModel 未被调用");
  return JSON.parse(String(call.params_json));
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetStore();
});

afterEach(cleanup);

function renderPanel() {
  render(
    <>
      <ModelsPanel />
      <ToastContainer />
    </>
  );
}

describe("T-095 清空 per-model 参数回退 scope 默认", () => {
  it("清空温度后保存，params_json 不再包含 temperature", async () => {
    renderPanel();
    const temp = screen.getByLabelText("温度") as HTMLInputElement;
    expect(temp.value).toBe("0.3");

    fireEvent.change(temp, { target: { value: "" } });
    expect(temp.value).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(useSettingsStore.getState().models[0]?.parameters?.temperature).toBeUndefined()
    );

    expect(lastSavedParams()).toEqual({});
  });
});

describe("T-098 取消不回滚 per-model 草稿", () => {
  it("改温度后点取消，store 与后续 save 落库都还是旧值", async () => {
    renderPanel();
    const temp = screen.getByLabelText("温度") as HTMLInputElement;

    fireEvent.change(temp, { target: { value: "1.5" } });
    // 草稿只在本组件内，未写全局 store
    expect(useSettingsStore.getState().models[0]?.parameters?.temperature).toBe(0.3);

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(useSettingsStore.getState().models[0]?.parameters?.temperature).toBe(0.3);

    // 之后任何一次 save（例如别处触发）都不能把已取消的值写进库
    await useSettingsStore.getState().save();
    expect(lastSavedParams()).toEqual({ temperature: 0.3 });
  });
});

describe("T-097 保存失败有提示且面板保留", () => {
  it("s.save() reject → toast 出现、面板仍在", async () => {
    useSettingsStore.setState({
      save: vi.fn(async () => {
        throw new Error("disk full");
      }),
    });
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await screen.findByText(/保存失败/);
    // 面板没有「关闭」语义，保存失败后仍然停留在模型页
    expect(screen.getByLabelText("温度")).toBeTruthy();
  });
});

describe("T-096 删模型清理两个 scope 的 activeModel", () => {
  it("删除后 work/chat 都不再指向已删名字", () => {
    useSettingsStore.setState({
      models: [mkModel("m1"), mkModel("m2")],
      activeModel: "m1",
      scopes: { work: scoped("m1"), chat: scoped("m1") },
    });

    useSettingsStore.getState().removeModel("m1");
    const st = useSettingsStore.getState();

    expect(st.models.map((m) => m.name)).toEqual(["m2"]);
    expect(st.activeModel).toBe("");
    expect(st.scopes.work.activeModel).toBe("");
    expect(st.scopes.chat.activeModel).toBe("");
    expect(mock.deleteModel).toHaveBeenCalledWith("m1");
  });
});

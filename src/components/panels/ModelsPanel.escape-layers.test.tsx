// @vitest-environment jsdom
//
// T-102 —— Esc 层级回归，从设置弹窗迁到「模型与服务商」面板。
//
// 场景：模型面板 → 点「添加模型」打开向导 → 按一次 Esc。
// 期望：只关向导，面板仍在；第二层 Esc 不会顺带把面板或全局「停止生成」触发。
// 旧实现两层各挂一个 window keydown，一次 Esc 两层全关。

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));

import { ModelsPanel } from "./ModelsPanel";
import { useSettingsStore } from "@/stores/useSettingsStore";

afterEach(cleanup);

beforeEach(() => {
  localStorage.clear();
  useSettingsStore.setState({
    models: [],
    activeModel: "",
    scope: "work",
    loaded: true,
  });
});

describe("T-102 Esc 只关最上层", () => {
  it("向导内按 Esc 只关向导，模型面板保留；再按一次也不会关掉面板", async () => {
    render(<ModelsPanel />);

    fireEvent.click(screen.getByText("添加模型"));
    expect(screen.getAllByText("选择 AI 服务商").length).toBeGreaterThan(0);

    fireEvent.keyDown(document, { key: "Escape" });

    await waitFor(() => expect(screen.queryAllByText("选择 AI 服务商")).toHaveLength(0));
    // 面板还在 —— 一次 Esc 不能关两层
    expect(screen.getAllByText("模型与服务商").length).toBeGreaterThan(0);

    // 第二层 Esc：面板没有「关闭」语义，仍停留在模型页
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getAllByText("模型与服务商").length).toBeGreaterThan(0);
  });
});

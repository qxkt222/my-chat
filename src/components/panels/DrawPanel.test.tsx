// @vitest-environment jsdom
//
// panels/DrawPanel.test.tsx — 绘图设置迁到「绘图」面板后的最小回归。
//
// 旧 SettingsDrawing.test.tsx 断言的是设置弹窗里的绘图 tab；新架构下同一
// DrawingTab 由 DrawPanel 的右侧抽屉承载。这里只钉最关键的一条：参数可保存
// （切换引擎 → 立即 save_setting 落库，并填默认端口）。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  convertFileSrc: (p: string) => `asset://${p}`,
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@/workspaces/DrawingWorkspace", () => ({
  DrawingWorkspace: () => <div data-testid="drawing-workspace" />,
}));

import { DrawPanel } from "./DrawPanel";
import { useAppConfigStore } from "@/stores/useAppConfigStore";
import {
  DEFAULT_DRAW_CONFIG,
  DEFAULT_DRAW_DEFAULTS,
  useSettingsStore,
} from "@/stores/useSettingsStore";

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(() => Promise.resolve(undefined));
  useAppConfigStore.setState({ locale: "zh" });
  useSettingsStore.setState({
    drawConfig: { ...DEFAULT_DRAW_CONFIG, defaults: { ...DEFAULT_DRAW_DEFAULTS } },
  });
});

afterEach(cleanup);

describe("DrawPanel — 绘图设置", () => {
  it("打开设置抽屉后切换引擎，参数立即落库并填默认端口", async () => {
    render(<DrawPanel />);
    expect(screen.getByTestId("drawing-workspace")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.change(screen.getByLabelText(/引擎/), { target: { value: "comfyui" } });

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("save_setting", {
        key: "draw_engine",
        value: "comfyui",
      })
    );
    expect((screen.getByLabelText(/服务地址/) as HTMLInputElement).value).toBe(
      "http://127.0.0.1:8188"
    );
  });
});

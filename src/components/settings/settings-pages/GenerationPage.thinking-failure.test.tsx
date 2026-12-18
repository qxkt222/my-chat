// @vitest-environment jsdom
//
// T-097 后半 + 开关即时保存：思考开关是 floating promise，save() 失败必须被
// catch 并 toast，不能让 rejection 冒到控制台（用户以为已保存、实际没落盘）。
// 从 SettingsDialog「通用」tab 迁到「设置 → 生成」。

import { describe, it, afterEach, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));

import { GenerationPage } from "./GenerationPage";
import { ToastContainer } from "@/components/ui/Toast";
import { useSettingsStore } from "@/stores/useSettingsStore";

afterEach(cleanup);

beforeEach(() => {
  localStorage.clear();
  useSettingsStore.setState({
    models: [],
    activeModel: "",
    scope: "work",
    thinkingEnabled: true,
    reasoningEffort: "high",
    loaded: true,
  });
});

describe("思考开关的浮动 promise 被 catch", () => {
  it("save() reject → toast「保存失败」出现", async () => {
    useSettingsStore.setState({
      save: vi.fn(async () => {
        throw new Error("disk full");
      }),
    });

    render(
      <>
        <GenerationPage />
        <ToastContainer />
      </>
    );

    fireEvent.click(screen.getByRole("switch", { name: "思考模式" }));
    await screen.findByText(/保存失败/);
  });
});

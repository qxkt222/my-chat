// @vitest-environment jsdom
//
// 设置「跨 scope 串值」回归（2026-10-23），从 SettingsDialog 迁到「设置 → 生成」。
//
// 原场景：Header 常驻挂载弹窗，useState 在挂载那刻捕获旧 scope 值，切过
// 对话/工作 子模式后再打开设置，点保存把旧 scope 的采样参数写进新 scope。
// 新架构下设置是面板，切 scope 时面板可能一直挂着 —— 这套断言仍然有效：
//   1. 切 workSubMode 后重新进入「生成」，表单值来自新 scope；
//   2. 点「保存」写回的是新 scope 的值（断言 setDefaultParameters 实参）；
//   3. 编辑期间无关 store 更新不覆盖草稿；
//   4. 离开再回来丢弃未保存编辑，回到 store 值。

import { describe, it, expect, afterEach, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));

import { GenerationPage } from "./GenerationPage";
import { useSettingsStore } from "@/stores/useSettingsStore";
import type { ModelConfig } from "@/types";

afterEach(cleanup);

function mkModel(name: string): ModelConfig {
  return {
    name,
    provider: "openai",
    api_url: "https://example.invalid/v1",
    api_key: "k",
    model: name,
  };
}

/** 一个字段完整的 scope 值（缺字段会让 zustand state 类型不成立） */
function scoped(activeModel: string, temperature: number, max_tokens: number) {
  return {
    activeModel,
    defaultParameters: { temperature, max_tokens },
    budgetConfig: { mode: "auto" as const, usage_pct: 90, default_context_window: 8192 },
    globalInstruction: "",
    thinkingEnabled: true,
    reasoningEffort: "high" as const,
    stoppingStrings: [],
  };
}

const WORK = scoped("work-model", 0.2, 111);
const CHAT = scoped("chat-model", 0.95, 950);

/** 上一个用例可能替换了 action，每个用例开始前还原真实实现。 */
const realSetDefaultParameters = useSettingsStore.getState().setDefaultParameters;

beforeEach(() => {
  useSettingsStore.setState({
    setDefaultParameters: realSetDefaultParameters,
    models: [mkModel("work-model"), mkModel("chat-model")],
    scope: "work",
    scopes: { work: WORK, chat: CHAT },
    activeModel: WORK.activeModel,
    defaultParameters: { ...WORK.defaultParameters },
    stoppingStrings: [],
  });
});

/** 模拟用户在 ChatView 里切子模式：写子模式 + 切设置 scope（真实路径） */
function switchSubMode(m: "chat" | "work") {
  act(() => {
    useSettingsStore.getState().applyScope(m);
  });
}

function inputs(container: HTMLElement) {
  const range = container.querySelector('input[type="range"]') as HTMLInputElement | null;
  const num = container.querySelector('input[type="number"]') as HTMLInputElement | null;
  if (!range || !num) throw new Error("生成页缺少 temperature / max_tokens 输入框");
  return { range, num };
}

describe("切换 scope 后重新进入「生成」，表单同步到新 scope", () => {
  it("temperature / max_tokens 都是新 scope 的 store 值", () => {
    const { unmount } = render(<GenerationPage />);
    unmount();

    switchSubMode("chat");
    const { container } = render(<GenerationPage />);

    const { range, num } = inputs(container);
    expect(range.value).toBe("0.95");
    expect(num.value).toBe("950");
  });

  it("保存时写回的是新 scope 的值（不是进入面板时捕获的旧值）", async () => {
    const setDefaultParameters = vi.fn();
    useSettingsStore.setState({ setDefaultParameters });

    const { unmount } = render(<GenerationPage />);
    unmount();
    switchSubMode("chat");
    render(<GenerationPage />);

    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(setDefaultParameters).toHaveBeenCalledWith({ temperature: 0.95, max_tokens: 950 });
    });
  });

  it("编辑期间用户改的值，不会因为无关重渲染被 store 覆盖", () => {
    const { rerender, container } = render(<GenerationPage />);
    const { range } = inputs(container);

    fireEvent.change(range, { target: { value: "1.8" } });
    expect(range.value).toBe("1.8");

    // store 变了但 scope 没变（例如别的地方更新了模型列表）
    act(() => {
      useSettingsStore.setState({ models: [...useSettingsStore.getState().models] });
    });
    rerender(<GenerationPage />);

    const again = container.querySelector('input[type="range"]') as HTMLInputElement;
    expect(again.value).toBe("1.8");
  });

  it("离开再进入会丢弃未保存的编辑，重新回到 store 值", () => {
    const first = render(<GenerationPage />);
    const { range } = inputs(first.container);
    fireEvent.change(range, { target: { value: "1.8" } });
    first.unmount();

    const second = render(<GenerationPage />);
    const reopened = inputs(second.container);
    expect(reopened.range.value).toBe("0.2");
  });
});

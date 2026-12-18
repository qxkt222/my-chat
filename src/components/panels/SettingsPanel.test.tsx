// @vitest-environment jsdom
//
// 设置面板（B1-B）行为测试：
//   · 深链接 #/settings?tab=<id> 落到对应子页；
//   · 左侧二级导航可切换；
//   · 顶部搜索跨子页命中后切页，并把高亮挂到目标节点上。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));

import { SettingsPanel } from "./SettingsPanel";
import { useNavStore } from "@/router/useNavStore";

// jsdom 没有实现 scrollIntoView；设置搜索会调用它，这里补一个空实现。
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  window.history.replaceState(null, "", "#/settings?tab=appearance");
  useNavStore.setState({ panel: "settings", params: { tab: "appearance" } });
  localStorage.clear();
});

afterEach(cleanup);

describe("设置面板深链接", () => {
  it("params.tab=generation 直接渲染「生成」子页", () => {
    useNavStore.setState({ panel: "settings", params: { tab: "generation" } });
    render(<SettingsPanel />);

    expect(screen.getByText("默认采样参数")).toBeTruthy();
    const nav = screen.getByTestId("settings-subnav");
    expect(within(nav).getByRole("button", { name: "生成" }).getAttribute("aria-current")).toBe(
      "page"
    );
  });

  it("未知 tab 回落到外观", () => {
    useNavStore.setState({ panel: "settings", params: { tab: "nope" } });
    render(<SettingsPanel />);

    expect(screen.getByText("主题")).toBeTruthy();
  });
});

describe("设置面板二级导航", () => {
  it("点「快捷键」切到快捷键页", () => {
    render(<SettingsPanel />);

    fireEvent.click(screen.getByRole("button", { name: "快捷键" }));
    expect(screen.getByText("Ctrl+K")).toBeTruthy();
  });
});

describe("设置面板搜索", () => {
  it("搜索「字号」→ 结果切到外观并高亮目标", async () => {
    useNavStore.setState({ panel: "settings", params: { tab: "generation" } });
    render(<SettingsPanel />);

    const input = screen.getByLabelText("搜索设置项…");
    fireEvent.change(input, { target: { value: "字号" } });

    const results = screen.getByTestId("settings-search-results");
    fireEvent.click(within(results).getByText("字号"));

    await waitFor(() => {
      const target = document.getElementById("setting-appearance-font-size");
      expect(target).not.toBeNull();
      expect(target?.className).toContain("ring-2");
    });
  });
});

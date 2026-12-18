// @vitest-environment jsdom
//
// 子功能设置对话框行为测试（docs/category-shell-contract.md §5.2 / §7）：
// 初始值回显、三级 radio 切换、总功能/子功能下拉联动、保存、恢复默认、关闭。
// 文案用 key 断言（i18n mock t(key) => key）；Toast 的 showToast 用 mock 断言。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen } from "@testing-library/react";

const { showToastMock } = vi.hoisted(() => ({ showToastMock: vi.fn() }));

vi.mock("@/components/ui/Toast", () => ({ showToast: showToastMock }));
vi.mock("@/lib/i18n", () => ({
  useT: () => (key: string) => key,
  t: (key: string) => key,
}));

import { SubfeatureSettingsDialog } from "./SubfeatureSettingsDialog";
import { useNavStore } from "@/router/useNavStore";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";
import {
  __resetCategoryShellForTests,
  useCategoryShellStore,
} from "@/stores/useCategoryShellStore";

const SHELL_KEY = "category_shell_v1";

function combobox(name: string): HTMLSelectElement {
  return screen.getByRole("combobox", { name }) as HTMLSelectElement;
}

function optionValues(select: HTMLSelectElement): string[] {
  return Array.from(select.options).map((o) => o.value);
}

beforeEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  localStorage.clear();
  window.history.replaceState(null, "", "#/dashboard");
  usePluginRuntimeStore.setState({
    enabled: {},
    status: {},
    errors: {},
    pendingRestart: {},
    initialized: false,
  });
  useNavStore.setState({ panel: "chat", params: {} });
  __resetCategoryShellForTests();
  useCategoryShellStore.getState().init();
  showToastMock.mockReset();
});

afterEach(() => {
  cleanup();
  __resetCategoryShellForTests();
});

describe("SubfeatureSettingsDialog 渲染与初始值", () => {
  it("panelId=null 不渲染；未知 panelId 不渲染", () => {
    const { container } = render(<SubfeatureSettingsDialog panelId={null} onClose={vi.fn()} />);
    expect(container.innerHTML).toBe("");
    cleanup();

    const unknown = render(<SubfeatureSettingsDialog panelId="ghost" onClose={vi.fn()} />);
    expect(unknown.container.innerHTML).toBe("");
  });

  it("chat 默认 scope 为子通用：top radio 选中、所属总功能默认 work、不显示子功能下拉", () => {
    render(<SubfeatureSettingsDialog panelId="chat" onClose={vi.fn()} />);

    expect(screen.getByText("category.settingsTitle")).toBeTruthy();
    expect(screen.getByText("header.chat")).toBeTruthy();
    expect((screen.getByTestId("scope-radio-top") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByTestId("scope-radio-global") as HTMLInputElement).checked).toBe(false);
    expect((screen.getByTestId("scope-radio-panel") as HTMLInputElement).checked).toBe(false);
    expect(combobox("category.scope.topField").value).toBe("work");
    expect(screen.queryByRole("combobox", { name: "category.scope.panelField" })).toBeNull();
  });

  it("已有专用覆盖时回显所属总功能与子功能", () => {
    useCategoryShellStore
      .getState()
      .setScope("chat", { level: "panel", top: "work", panel: "team" });
    render(<SubfeatureSettingsDialog panelId="chat" onClose={vi.fn()} />);

    expect((screen.getByTestId("scope-radio-panel") as HTMLInputElement).checked).toBe(true);
    expect(combobox("category.scope.topField").value).toBe("work");
    expect(combobox("category.scope.panelField").value).toBe("team");
  });
});

describe("SubfeatureSettingsDialog 保存", () => {
  it("切到全通用 → 保存：写 overrides、toast、关闭", () => {
    const onClose = vi.fn();
    render(<SubfeatureSettingsDialog panelId="chat" onClose={onClose} />);

    fireEvent.click(screen.getByTestId("scope-radio-global"));
    expect(screen.queryByRole("combobox", { name: "category.scope.topField" })).toBeNull();

    fireEvent.click(screen.getByTestId("scope-save"));

    expect(useCategoryShellStore.getState().overrides).toEqual({
      chat: { level: "global" },
    });
    expect(showToastMock).toHaveBeenCalledWith("success", "category.savedToast");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("切到专用 → 选子功能 team → 保存：写入 panel scope", () => {
    const onClose = vi.fn();
    render(<SubfeatureSettingsDialog panelId="chat" onClose={onClose} />);

    fireEvent.click(screen.getByTestId("scope-radio-panel"));
    const sub = combobox("category.scope.panelField");
    // 工作 13 个排除自己 chat → 12 个候选，按注册顺序
    expect(optionValues(sub)).toHaveLength(12);
    expect(optionValues(sub)).not.toContain("chat");
    expect(sub.value).toBe("dashboard");

    fireEvent.change(sub, { target: { value: "team" } });
    fireEvent.click(screen.getByTestId("scope-save"));

    expect(useCategoryShellStore.getState().overrides).toEqual({
      chat: { level: "panel", top: "work", panel: "team" },
    });
    expect(showToastMock).toHaveBeenCalledWith("success", "category.savedToast");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("切换总功能到娱乐：子功能候选变为娱乐面板并重置为第一个候选", () => {
    const onClose = vi.fn();
    render(<SubfeatureSettingsDialog panelId="chat" onClose={onClose} />);

    fireEvent.click(screen.getByTestId("scope-radio-panel"));
    fireEvent.change(combobox("category.scope.topField"), { target: { value: "entertain" } });

    const sub = combobox("category.scope.panelField");
    expect(optionValues(sub)).toEqual([
      "roleplay",
      "simulate",
      "search",
      "games",
      "characters",
      "lorebook",
    ]);
    expect(sub.value).toBe("roleplay");

    fireEvent.click(screen.getByTestId("scope-save"));
    expect(useCategoryShellStore.getState().overrides).toEqual({
      chat: { level: "panel", top: "entertain", panel: "roleplay" },
    });
  });

  it("P3-12：setScope 返回 false（校验失败）→ 不弹成功 toast、不关闭", () => {
    const onClose = vi.fn();
    const realSetScope = useCategoryShellStore.getState().setScope;
    useCategoryShellStore.setState({ setScope: () => false });
    try {
      render(<SubfeatureSettingsDialog panelId="chat" onClose={onClose} />);
      fireEvent.click(screen.getByTestId("scope-radio-global"));
      fireEvent.click(screen.getByTestId("scope-save"));

      expect(showToastMock).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(useCategoryShellStore.getState().overrides).toEqual({});
    } finally {
      useCategoryShellStore.setState({ setScope: realSetScope });
    }
  });
});

describe("SubfeatureSettingsDialog 恢复默认与取消", () => {
  it("有覆盖时显示恢复默认；点击后删除 override、toast、关闭", () => {
    useCategoryShellStore.getState().setScope("chat", { level: "global" });
    const onClose = vi.fn();
    render(<SubfeatureSettingsDialog panelId="chat" onClose={onClose} />);

    expect((screen.getByTestId("scope-radio-global") as HTMLInputElement).checked).toBe(true);
    const reset = screen.getByTestId("scope-reset");
    expect(reset.textContent).toContain("category.reset");

    fireEvent.click(reset);

    expect(useCategoryShellStore.getState().overrides).toEqual({});
    expect(showToastMock).toHaveBeenCalledWith("success", "category.resetToast");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("无覆盖时不显示恢复默认按钮", () => {
    render(<SubfeatureSettingsDialog panelId="chat" onClose={vi.fn()} />);
    expect(screen.queryByTestId("scope-reset")).toBeNull();
  });

  it("取消/关闭调用 onClose 且不写覆盖", () => {
    const onClose = vi.fn();
    render(<SubfeatureSettingsDialog panelId="chat" onClose={onClose} />);

    fireEvent.click(screen.getByTestId("scope-radio-global"));
    fireEvent.click(screen.getByText("category.cancel"));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(useCategoryShellStore.getState().overrides).toEqual({});
    expect(localStorage.getItem(SHELL_KEY)).toBeNull();
  });
});

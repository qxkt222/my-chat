// @vitest-environment jsdom
//
// 分类壳侧栏行为测试（docs/category-shell-contract.md §7）：
// 总功能切换、顶层 13/6 列表、全通用/专用覆盖、⚙ 打开子功能设置、
// 停用/失败过滤、team 徽标、折叠持久化、点击导航。
// 只测行为，不绑 DOM 结构；文案用 key 断言（i18n mock t(key) => key）。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, act } from "@testing-library/react";

vi.mock("@/lib/i18n", () => ({
  useT: () => (key: string) => key,
  t: (key: string) => key,
}));

import { Sidebar } from "./Sidebar";
import { useNavStore } from "@/router/useNavStore";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";
import { useTeamStore } from "@/stores/useTeamStore";
import {
  __resetCategoryShellForTests,
  useCategoryShellStore,
} from "@/stores/useCategoryShellStore";

const WORK_PANELS = [
  "dashboard",
  "chat",
  "team",
  "translate",
  "draw",
  "knowledge",
  "skills",
  "memory",
  "mcp",
  "plugins",
  "presets",
  "models",
  "settings",
];
const ENTERTAIN_PANELS = ["roleplay", "simulate", "search", "games", "characters", "lorebook"];
const SHELL_KEY = "category_shell_v1";

function linkIds(): string[] {
  return Array.from(document.querySelectorAll<HTMLAnchorElement>("a[data-panel]")).map(
    (a) => a.dataset.panel ?? ""
  );
}

function seedAndInit(data: { top?: string; scopes?: Record<string, unknown> }): void {
  localStorage.setItem(SHELL_KEY, JSON.stringify(data));
  useCategoryShellStore.getState().init();
}

beforeEach(async () => {
  // 先让上一用例导航留下的异步 hashchange 落地，再彻底复位。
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
  useTeamStore.setState({ running: false });
  __resetCategoryShellForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  __resetCategoryShellForTests();
});

describe("Sidebar 分类壳默认（工作）", () => {
  it("默认 top=work：工作 tab 选中，顶层 13 个面板按注册顺序显示", () => {
    render(<Sidebar />);
    expect(screen.getByTestId("sidebar-top-work").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("sidebar-top-entertain").getAttribute("aria-selected")).toBe("false");
    expect(screen.getByTestId("sidebar-top-switch").getAttribute("role")).toBe("tablist");
    expect(screen.getByRole("navigation", { name: "category.navLabel" })).toBeTruthy();
    expect(linkIds()).toEqual(WORK_PANELS);
    expect(document.querySelectorAll("a[data-panel]")).toHaveLength(13);
  });

  it("当前 panel 有 aria-current 与激活样式，其它没有", () => {
    useNavStore.setState({ panel: "team", params: {} });
    render(<Sidebar />);

    const active = screen.getByRole("link", { name: "team.title" });
    expect(active.getAttribute("aria-current")).toBe("page");
    expect(active.className).toContain("bg-blue-50");

    const other = screen.getByRole("link", { name: "header.translate" });
    expect(other.getAttribute("aria-current")).toBeNull();
  });

  it("团队运行中时显示徽标", () => {
    useTeamStore.setState({ running: true });
    render(<Sidebar />);
    const team = screen.getByRole("link", { name: /team\.title/ });
    expect(team.textContent).toContain("1");
  });

  it("点击入口触发 navigate 并写 hash", () => {
    render(<Sidebar />);
    fireEvent.click(screen.getByRole("link", { name: "header.translate" }));

    expect(useNavStore.getState().panel).toBe("translate");
    expect(window.location.hash).toBe("#/translate");
  });
});

describe("Sidebar 总功能切换", () => {
  it("点「娱乐」tab：当前 panel 不在娱乐 → 顶层 6 个并导航到 roleplay", () => {
    render(<Sidebar />);
    fireEvent.click(screen.getByTestId("sidebar-top-entertain"));

    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(useNavStore.getState().panel).toBe("roleplay");
    expect(screen.getByTestId("sidebar-top-entertain").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("sidebar-top-work").getAttribute("aria-selected")).toBe("false");
    expect(linkIds()).toEqual(ENTERTAIN_PANELS);
    expect(document.querySelectorAll("a[data-panel]")).toHaveLength(6);
  });

  it("当前 panel 属于娱乐时 init 后 top=entertain，直接显示 6 个娱乐面板", () => {
    useNavStore.setState({ panel: "roleplay", params: {} });
    useCategoryShellStore.getState().init();
    render(<Sidebar />);

    expect(useCategoryShellStore.getState().top).toBe("entertain");
    expect(screen.getByTestId("sidebar-top-entertain").getAttribute("aria-selected")).toBe("true");
    expect(linkIds()).toEqual(ENTERTAIN_PANELS);
  });
});

describe("Sidebar 通用程度覆盖", () => {
  it("全通用（global）：work 与 entertain 顶层都出现 translate", () => {
    seedAndInit({ top: "work", scopes: { translate: { level: "global" } } });
    render(<Sidebar />);

    // translate 本就在工作顶层：全通用后工作仍 13 个（含 translate）
    expect(linkIds()).toHaveLength(13);
    expect(linkIds()).toContain("translate");

    fireEvent.click(screen.getByTestId("sidebar-top-entertain"));
    expect(useCategoryShellStore.getState().top).toBe("entertain");
    // 娱乐默认 6 个 + 全通用的 translate
    expect(linkIds()).toHaveLength(7);
    expect(linkIds()).toContain("translate");
    expect(linkIds()).toEqual(
      expect.arrayContaining([
        "roleplay",
        "simulate",
        "search",
        "games",
        "characters",
        "lorebook",
        "translate",
      ])
    );
  });

  it("全通用（global）的娱乐面板也出现在工作顶层（两边都出现）", () => {
    seedAndInit({ top: "work", scopes: { roleplay: { level: "global" } } });
    render(<Sidebar />);

    expect(linkIds()).toHaveLength(14);
    expect(linkIds()).toContain("roleplay");
    expect(linkIds()).toContain("dashboard");

    fireEvent.click(screen.getByTestId("sidebar-top-entertain"));
    expect(linkIds()).toEqual(ENTERTAIN_PANELS);
  });

  it("专用（panel）：只在父面板激活或自身激活时作为附加条目出现", () => {
    useNavStore.setState({ panel: "chat", params: {} });
    seedAndInit({
      top: "work",
      scopes: { translate: { level: "panel", top: "work", panel: "chat" } },
    });
    render(<Sidebar />);

    // 顶层 12 个（不含 translate），附加条目 1 个
    expect(document.querySelectorAll("nav > ul > li")).toHaveLength(12);
    expect(linkIds()).toHaveLength(13);
    expect(document.querySelectorAll('li[data-attached="true"]')).toHaveLength(1);
    const attachedList = screen.getByTestId("attached-chat");
    expect(attachedList.querySelector('a[data-panel="translate"]')).not.toBeNull();
    expect(
      document.querySelectorAll('li[data-attached="true"] a[data-panel="translate"]')
    ).toHaveLength(1);

    // 当前 panel 为 team：父面板未激活、附加条目也未激活 → 不出现
    act(() => {
      useNavStore.setState({ panel: "team" });
    });
    expect(document.querySelectorAll('li[data-attached="true"]')).toHaveLength(0);
    expect(screen.queryByTestId("attached-chat")).toBeNull();
    expect(linkIds()).toHaveLength(12);

    // 当前 panel 为 translate 自身：仍挂在 chat 下且为激活态
    act(() => {
      useNavStore.setState({ panel: "translate" });
    });
    const attachedLink = document.querySelector(
      'li[data-attached="true"] a[data-panel="translate"]'
    );
    expect(attachedLink).not.toBeNull();
    expect(attachedLink?.getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("attached-chat")).toBeTruthy();
  });
});

describe("Sidebar ⚙ 子功能设置入口", () => {
  it("点击 ⚙ 打开对话框、不触发导航；取消关闭", () => {
    render(<Sidebar />);
    expect(useNavStore.getState().panel).toBe("chat");

    fireEvent.click(screen.getByTestId("subfeature-settings-team"));
    expect(screen.getByText("category.settingsTitle")).toBeTruthy();
    expect(useNavStore.getState().panel).toBe("chat");

    fireEvent.click(screen.getByText("category.cancel"));
    expect(screen.queryByText("category.settingsTitle")).toBeNull();
  });
});

describe("Sidebar 折叠", () => {
  it("折叠后隐藏文字与 ⚙，总功能切为图标按钮；展开恢复", () => {
    render(<Sidebar />);
    expect(screen.getByTestId("app-sidebar").getAttribute("data-collapsed")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "nav.collapse" }));
    expect(localStorage.getItem("sidebar_collapsed")).toBe("1");
    expect(screen.getByTestId("app-sidebar").getAttribute("data-collapsed")).toBe("true");
    expect(screen.queryByText("team.title")).toBeNull();
    expect(screen.queryByTestId("subfeature-settings-chat")).toBeNull();
    expect(screen.queryByTestId("subfeature-settings-team")).toBeNull();
    // 总功能切为图标按钮（aria-label 仍可访问）
    expect(screen.getByRole("tab", { name: "category.work" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "category.entertain" })).toBeTruthy();
    expect(screen.queryByText("category.work")).toBeNull();
    expect(document.querySelectorAll("a[data-panel]")).toHaveLength(13);

    fireEvent.click(screen.getByRole("button", { name: "nav.expand" }));
    expect(localStorage.getItem("sidebar_collapsed")).toBe("0");
    expect(screen.getByTestId("app-sidebar").getAttribute("data-collapsed")).toBe("false");
    expect(screen.getByText("team.title")).toBeTruthy();
    expect(screen.getByTestId("subfeature-settings-chat")).toBeTruthy();
    expect(screen.getByText("category.work")).toBeTruthy();
  });

  it("折叠状态从 localStorage 恢复", () => {
    localStorage.setItem("sidebar_collapsed", "1");
    render(<Sidebar />);
    expect(screen.getByTestId("app-sidebar").getAttribute("data-collapsed")).toBe("true");
    expect(screen.queryByTestId("subfeature-settings-chat")).toBeNull();
  });

  it("P3-13：localStorage 读取/写入抛错时不崩溃（按展开渲染，点击仍可切换内存态）", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage disabled");
    });
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage disabled");
    });
    render(<Sidebar />);
    expect(screen.getByTestId("app-sidebar").getAttribute("data-collapsed")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "nav.collapse" }));
    expect(setItemSpy).toHaveBeenCalledWith("sidebar_collapsed", "1");
    expect(screen.getByTestId("app-sidebar").getAttribute("data-collapsed")).toBe("true");
  });
});

describe("Sidebar 插件停用 / 加载失败过滤", () => {
  it("停用面板后对应入口消失，其余 12 个仍在", () => {
    render(<Sidebar />);
    act(() => {
      usePluginRuntimeStore.getState().disable("translate");
    });

    expect(document.querySelector('a[data-panel="translate"]')).toBeNull();
    expect(document.querySelectorAll("a[data-panel]")).toHaveLength(12);
  });

  it("加载失败（status=failed）的面板不显示，恢复可用后重新出现", () => {
    render(<Sidebar />);
    act(() => {
      usePluginRuntimeStore.setState({ status: { mcp: "failed" } });
    });
    expect(document.querySelector('a[data-panel="mcp"]')).toBeNull();
    expect(document.querySelectorAll("a[data-panel]")).toHaveLength(12);

    act(() => {
      usePluginRuntimeStore.setState({ status: { mcp: "active" } });
    });
    expect(document.querySelector('a[data-panel="mcp"]')).not.toBeNull();
    expect(document.querySelectorAll("a[data-panel]")).toHaveLength(13);
  });

  it("顶层为空时显示 category.empty 占位", () => {
    useNavStore.setState({ panel: "roleplay", params: {} });
    const disabled: Record<string, boolean> = {};
    for (const id of WORK_PANELS) disabled[id] = false;
    usePluginRuntimeStore.setState({ enabled: disabled });
    render(<Sidebar />);

    expect(screen.getByTestId("sidebar-empty").textContent).toBe("category.empty");
    expect(document.querySelectorAll("a[data-panel]")).toHaveLength(0);
  });
});

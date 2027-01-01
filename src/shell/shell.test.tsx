// @vitest-environment jsdom
// src/shell/shell.test.tsx — 新壳集成测试（mock kernel + mock host + 27 面板存根，不加载真实面板模块）：
//   壳骨架 / 侧栏导航 / 回退与旧别名 / 跨空间深链 / 全局快捷键 / Ctrl+N 面板新建 / 固定项 / 用户键位覆盖 /
//   ui 服务（toast / 通知 / inspector / nowplaying / confirm）/ 主题·强调色·空间气质。
// 命令面板/前缀/引用见 commandPalette.test.tsx；降级见 degradation.test.tsx；次级窗口见 secondaryLaunch.test.tsx。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AppServicesProvider } from "@/app/services";
import { navigateHash } from "@/app/router/hashRouter";
import { t, resetLocaleForTests } from "@/lib/i18n";
import { clearPanelLazyCacheForTests } from "@/panels/host";
import { createMockServices, type MockServices } from "@/test/mockKernel";
import { ShellLayout } from "./ShellLayout";
import { resetBuiltinPaletteProvidersForTests } from "./paletteBuiltin";
import { clearReferenceSourcesForTests } from "./paletteReferences";
import { resetShellStoreForTests, useShellStore } from "./state/shellStore";
import { bindUiNavigate, registerNowPlayingControls, uiServices } from "./ui-services";
import { PANEL_NEW_EVENT, type PanelNewEventDetail } from "./useGlobalKeymap";

function makeServices(): MockServices {
  return createMockServices();
}

function renderShell(mock: MockServices): void {
  render(
    <AppServicesProvider services={mock.services}>
      <ShellLayout />
    </AppServicesProvider>
  );
}

function panelId(): string | null {
  return screen.getByTestId("panel-host").getAttribute("data-panel-id");
}

beforeEach(() => {
  clearPanelLazyCacheForTests();
  resetShellStoreForTests();
  resetLocaleForTests();
  resetBuiltinPaletteProvidersForTests();
  clearReferenceSourcesForTests();
  window.location.hash = "";
  bindUiNavigate(navigateHash);
  document.documentElement.classList.remove("dark");
  delete document.body.dataset["space"];
  delete document.body.dataset["accent"];
  delete document.documentElement.dataset["space"];
  delete document.documentElement.dataset["accent"];
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ShellLayout 壳骨架与导航（mock kernel/host）", () => {
  it("渲染 Topbar + Sidebar(工作 6 组) + PanelHost(dashboard) + StatusBar；内核 pill 就绪", async () => {
    const mock = makeServices();
    renderShell(mock);
    expect(screen.getByTestId("shell-root")).toBeTruthy();
    expect(screen.getByTestId("topbar")).toBeTruthy();
    expect(screen.getByTestId("statusbar")).toBeTruthy();
    expect(await screen.findByTestId("panel-dashboard")).toBeTruthy();
    expect(panelId()).toBe("dashboard");

    // 工作空间侧栏：6 个非空组，无 play 组
    for (const g of ["overview", "work", "productivity", "resource", "tools", "system"]) {
      expect(screen.getByTestId(`sidebar-group-${g}`)).toBeTruthy();
    }
    expect(screen.queryByTestId("sidebar-group-play")).toBeNull();
    expect(screen.getByTestId("nav-chat")).toBeTruthy();
    expect(screen.getByTestId("nav-notes")).toBeTruthy();
    expect(screen.queryByTestId("nav-music")).toBeNull();
    // 侧栏底部：命令面板入口 + 设置 + 折叠
    expect(screen.getByTestId("sidebar-palette")).toBeTruthy();
    expect(screen.getByTestId("nav-settings-footer")).toBeTruthy();
    expect(screen.getByTestId("sidebar-toggle")).toBeTruthy();

    const pill = screen.getByTestId("kernel-pill");
    expect(pill.getAttribute("data-state")).toBe("ready");
    expect(pill.textContent).toContain("就绪");
    expect(screen.getByTestId("status-kernel").textContent).toContain("0.4.0-rc.2");
    expect(screen.queryByTestId("kernel-banner")).toBeNull();
  });

  it("点击侧栏切换面板；未知 hash 回退 dashboard；旧 settings tab 别名 performance → reports", async () => {
    const mock = makeServices();
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");

    fireEvent.click(screen.getByTestId("nav-chat"));
    expect(window.location.hash).toBe("#/chat");
    expect(await screen.findByTestId("panel-chat")).toBeTruthy();
    expect(panelId()).toBe("chat");
    expect(screen.getByTestId("breadcrumb-panel").textContent).toBe("对话");
    expect(useShellStore.getState().activePanelId).toBe("chat");

    act(() => {
      navigateHash("#/no-such-panel");
    });
    expect(await waitFor(() => expect(panelId()).toBe("dashboard"))).toBeTruthy();

    act(() => {
      navigateHash("#/settings?tab=performance");
    });
    await waitFor(() => {
      expect(panelId()).toBe("settings");
    });
    expect(screen.getByTestId("breadcrumb-panel").textContent).toBe("设置");
    expect(screen.getByTestId("panel-settings").textContent).toBe("tab=reports");

    // 旧 app-plugins tab → plugins?tab=installed（跨面板别名）
    act(() => {
      navigateHash("#/settings?tab=app-plugins");
    });
    await waitFor(() => {
      expect(panelId()).toBe("plugins");
    });
    expect(screen.getByTestId("panel-plugins").textContent).toContain("tab=installed");
  });

  it("跨空间深链：#/music 自动切到娱乐空间并显示 play 组；空间拨盘切回工作", async () => {
    const mock = makeServices();
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");
    act(() => {
      navigateHash("#/music");
    });
    expect(await screen.findByTestId("panel-music")).toBeTruthy();
    expect(useShellStore.getState().space).toBe("entertain");
    expect(screen.getByTestId("sidebar-group-play")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-group-productivity")).toBeNull();
    expect(screen.getByTestId("nav-companion")).toBeTruthy();
    expect(screen.getByTestId("breadcrumb-panel").textContent).toBe("音乐播客");

    fireEvent.click(screen.getByRole("tab", { name: "工作" }));
    expect(useShellStore.getState().space).toBe("work");
    expect(screen.getByTestId("sidebar-group-productivity")).toBeTruthy();
  });

  it("最近访问：访问过的面板进入 recent 并排到命令面板跳转段前面；固定项可跳转", async () => {
    const mock = makeServices();
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");
    act(() => {
      navigateHash("#/notes");
    });
    await waitFor(() => {
      expect(panelId()).toBe("notes");
    });
    expect(useShellStore.getState().recent[0]).toBe("notes");
    act(() => {
      useShellStore.getState().togglePinned("chat");
    });
    expect(useShellStore.getState().pinned).toEqual(["chat"]);
    fireEvent.keyDown(window, { key: "1", ctrlKey: true, altKey: true });
    expect(window.location.hash).toBe("#/chat");
    await waitFor(() => {
      expect(panelId()).toBe("chat");
    });
  });
});

describe("全局快捷键（FC-14）", () => {
  it("Ctrl+B 折叠侧栏、Ctrl+\\ 切检查器（Topbar 按钮同步）、Ctrl+Shift+L 切主题、Alt+2 切娱乐空间、Ctrl+2 跳 team", async () => {
    const mock = makeServices();
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");

    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    expect(useShellStore.getState().sidebarCollapsed).toBe(true);
    fireEvent.keyDown(window, { key: "\\", ctrlKey: true });
    expect(useShellStore.getState().inspectorOpen).toBe(true);
    expect(screen.getByTestId("inspector")).toBeTruthy();
    fireEvent.click(screen.getByTestId("topbar-inspector"));
    expect(useShellStore.getState().inspectorOpen).toBe(false);
    fireEvent.click(screen.getByTestId("topbar-inspector"));
    expect(useShellStore.getState().inspectorOpen).toBe(true);

    fireEvent.keyDown(window, { key: "L", ctrlKey: true, shiftKey: true });
    expect(useShellStore.getState().theme).toBe("light"); // system → light → dark → system
    fireEvent.keyDown(window, { key: "L", ctrlKey: true, shiftKey: true });
    expect(useShellStore.getState().theme).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    fireEvent.keyDown(window, { key: "L", ctrlKey: true, shiftKey: true });
    expect(useShellStore.getState().theme).toBe("system");
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    fireEvent.keyDown(window, { key: "2", altKey: true });
    expect(useShellStore.getState().space).toBe("entertain");
    expect(document.body.dataset["space"]).toBe("entertain");
    fireEvent.keyDown(window, { key: "2", ctrlKey: true });
    expect(window.location.hash).toBe("#/team");
    await screen.findByTestId("panel-team");
    // 进入工作空间面板会自动把空间切回 work
    expect(useShellStore.getState().space).toBe("work");
    expect(document.body.dataset["space"]).toBe("work");

    // 旧 8 条冻结键：Ctrl+3 translate / Ctrl+, settings
    fireEvent.keyDown(window, { key: "3", ctrlKey: true });
    expect(window.location.hash).toBe("#/translate");
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    expect(window.location.hash).toBe("#/settings");
  });

  it("键位覆盖：uiServices.setKeyBinding 落盘 mychat_shell.keymap 并即时生效；reset 恢复默认", async () => {
    const mock = makeServices();
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");

    const res = uiServices.setKeyBinding("palette.open", "Ctrl+P");
    expect(res.ok).toBe(true);
    expect(window.localStorage.getItem("mychat_shell.keymap")).toBe(
      JSON.stringify({ "palette.open": "Ctrl+P" })
    );
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(screen.queryByTestId("command-palette")).toBeNull();
    fireEvent.keyDown(window, { key: "p", ctrlKey: true });
    expect(screen.getByTestId("command-palette")).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId("palette-input"), { key: "Escape" });
    expect(screen.queryByTestId("command-palette")).toBeNull();

    // 撞车被拒绝且不改存储
    const dup = uiServices.setKeyBinding("theme.toggle", "Ctrl+P");
    expect(dup).toMatchObject({ ok: false, error: "conflict", conflictWith: ["palette.open"] });

    uiServices.resetKeyBinding("palette.open");
    fireEvent.keyDown(window, { key: "p", ctrlKey: true });
    expect(screen.queryByTestId("command-palette")).toBeNull();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(screen.getByTestId("command-palette")).toBeTruthy();
  });

  it("Ctrl+N 面板上下文新建：派发 mc:panel-new(panelId)；面板 preventDefault 接管时不弹提示；未接管则提示", async () => {
    const mock = makeServices();
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");
    act(() => {
      navigateHash("#/notes");
    });
    await waitFor(() => {
      expect(panelId()).toBe("notes");
    });

    const seen: (string | null)[] = [];
    const listener = (event: Event): void => {
      seen.push((event as CustomEvent<PanelNewEventDetail>).detail.panelId);
    };
    window.addEventListener(PANEL_NEW_EVENT, listener);
    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    expect(seen).toEqual(["notes"]);
    // 无人 preventDefault → 出提示 toast
    expect(await screen.findByTestId("toast-host")).toBeTruthy();
    expect(screen.getByTestId("toast-item").textContent).toContain("当前面板没有可新建的内容");
    window.removeEventListener(PANEL_NEW_EVENT, listener);

    // 面板接管：preventDefault 后不弹提示
    act(() => {
      useShellStore.getState().dismissToast(useShellStore.getState().toasts[0]?.id ?? "");
    });
    const claim = (event: Event): void => {
      event.preventDefault();
    };
    window.addEventListener(PANEL_NEW_EVENT, claim);
    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    expect(screen.queryByTestId("toast-host")).toBeNull();
    window.removeEventListener(PANEL_NEW_EVENT, claim);
  });

  it("输入法组合/重复按键不触发；输入框内单键不触发但 Ctrl+K 放行", async () => {
    const mock = makeServices();
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");
    fireEvent.keyDown(window, { key: "b", ctrlKey: true, isComposing: true });
    expect(useShellStore.getState().sidebarCollapsed).toBe(false);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true, repeat: true });
    expect(screen.queryByTestId("command-palette")).toBeNull();

    const input = document.createElement("input");
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: "k", ctrlKey: true });
    expect(screen.getByTestId("command-palette")).toBeTruthy();
    input.remove();
  });
});

describe("主题 / 强调色 / 空间气质（W7-A）", () => {
  it("强调色预设写 body[data-accent] 与 html[data-accent]；主题写 html.dark；空间气质随 space 切换", async () => {
    const mock = makeServices();
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");
    act(() => {
      useShellStore.getState().setAccent("purple");
    });
    expect(document.body.dataset["accent"]).toBe("purple");
    expect(document.documentElement.dataset["accent"]).toBe("purple");
    act(() => {
      useShellStore.getState().setTheme("dark");
    });
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    act(() => {
      useShellStore.getState().setSpace("entertain");
    });
    expect(document.body.dataset["space"]).toBe("entertain");
    expect(document.documentElement.dataset["space"]).toBe("entertain");
  });

  it("SpaceDial 气质开关：关闭「按空间变气质」后娱乐空间也保持紧凑（data-space=work）；再次开启恢复宽松", async () => {
    const mock = makeServices();
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");
    fireEvent.keyDown(window, { key: "2", altKey: true });
    expect(useShellStore.getState().space).toBe("entertain");
    expect(document.body.dataset["space"]).toBe("entertain");

    const toggle = screen.getByTestId("space-tone-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    expect(useShellStore.getState().spaceTone).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(document.body.dataset["space"]).toBe("work");
    expect(document.documentElement.dataset["space"]).toBe("work");
    expect(window.localStorage.getItem("mc_shell_space_tone")).toBe("0");
    expect(screen.getByTestId("shell-root").getAttribute("data-space-tone")).toBe("off");

    fireEvent.click(toggle);
    expect(useShellStore.getState().spaceTone).toBe(true);
    expect(document.body.dataset["space"]).toBe("entertain");
  });

  it("mc-theme.css 定义全部 5 个强调色预设（浅色 + 深色）与娱乐空间气质变量", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const cssText = fs.readFileSync(path.resolve(__dirname, "../styles/mc-theme.css"), "utf-8");
    for (const accent of ["cyan", "purple", "orange", "green"]) {
      expect(cssText).toContain(`body[data-accent="${accent}"]`);
      expect(cssText).toContain(`html.dark body[data-accent="${accent}"]`);
    }
    // 默认蓝色由 :root 提供
    expect(cssText).toMatch(/:root\s*\{[^}]*--mc-brand-500:\s*#1a6fb5/s);
    expect(cssText).toContain('[data-space="entertain"]');
    expect(cssText).toContain('[data-space="work"]');
    // 深色仍用 html.dark（不改 .dark 契约）
    expect(cssText).toContain("html.dark body");
  });
});

describe("ui 服务：toast / 通知中心 / inspector / nowPlaying / confirm", () => {
  it("toast/notification/inspector/nowPlaying 驱动壳 UI；toast 可关闭；通知可逐条移除与清空", async () => {
    const mock = makeServices();
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");

    act(() => {
      uiServices.toast("info", "已保存");
      uiServices.notify("内核就绪", "内核 0.4.0-rc.2");
      uiServices.setInspector({
        id: "outline",
        title: "大纲",
        node: <div data-testid="inspector-custom">custom</div>,
      });
      uiServices.setStatusBarItem({ id: "ctx", label: "上下文 12%", align: "right" });
      uiServices.setNowPlaying({ kind: "track", title: "晴天", subtitle: "周杰伦", playing: true });
    });
    expect(screen.getByTestId("toast-host").textContent).toContain("已保存");
    expect(screen.getByTestId("topbar-unread").textContent).toBe("1");
    expect(screen.getByTestId("inspector-custom")).toBeTruthy();
    expect(screen.getByTestId("status-item-ctx").textContent).toBe("上下文 12%");
    expect(screen.getByTestId("nowplaying-title").textContent).toBe("晴天");

    // toast 关闭按钮
    fireEvent.click(screen.getByTestId("toast-dismiss"));
    expect(screen.queryByTestId("toast-host")).toBeNull();

    // 通知中心：打开即标已读；逐条移除；清空
    fireEvent.click(screen.getByTestId("topbar-notifications"));
    expect(await screen.findByTestId("notification-item")).toBeTruthy();
    // 打开即全部标已读 → 未读角标消失
    expect(screen.queryByTestId("topbar-unread")).toBeNull();
    act(() => {
      uiServices.notify("第二条");
      uiServices.notify("第三条");
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("notification-item")).toHaveLength(3);
    });
    const firstDismiss = screen.getAllByTestId("notification-dismiss")[0];
    if (firstDismiss === undefined) throw new Error("no dismiss button");
    fireEvent.click(firstDismiss);
    expect(screen.getAllByTestId("notification-item")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("notifications-clear"));
    expect(screen.getByTestId("notifications-empty")).toBeTruthy();
    // 关闭通知中心（点确定）
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: t("dialog.ok") }));

    act(() => {
      uiServices.clearInspector();
      uiServices.setNowPlaying(null);
    });
    expect(screen.queryByTestId("nowplaying-bar")).toBeNull();
  });

  it("NowPlaying：进度条、迷你条折叠/展开、无控制器时传输键禁用；注册控制器后可用；关闭清空", async () => {
    const mock = makeServices();
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");
    act(() => {
      uiServices.setNowPlaying({
        kind: "episode",
        title: "第 1 期",
        playing: true,
        progressMs: 30000,
        durationMs: 120000,
      });
    });
    const bar = screen.getByTestId("nowplaying-bar");
    expect(bar.getAttribute("data-collapsed")).toBe("false");
    expect(screen.getByTestId("nowplaying-sub").textContent).toContain("播客");
    expect(screen.getByTestId("nowplaying-progress").getAttribute("aria-valuenow")).toBe("25");
    expect((screen.getByTestId("nowplaying-toggle-play") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("nowplaying-prev") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("nowplaying-next") as HTMLButtonElement).disabled).toBe(true);

    const toggle = vi.fn();
    const next = vi.fn();
    const off = registerNowPlayingControls({ toggle, next });
    act(() => {
      // 触发一次 store 变更让按钮重新求值（真实 app 由控制器在挂载时注册）
      uiServices.setNowPlaying({
        kind: "episode",
        title: "第 1 期",
        playing: true,
        progressMs: 30000,
        durationMs: 120000,
      });
    });
    fireEvent.click(screen.getByTestId("nowplaying-toggle-play"));
    fireEvent.click(screen.getByTestId("nowplaying-next"));
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
    off();
    expect(uiServices.nowPlayingAction("toggle")).toBe(false);

    // 折叠为迷你条 → 展开
    fireEvent.click(screen.getByTestId("nowplaying-toggle"));
    expect(screen.getByTestId("nowplaying-bar").getAttribute("data-collapsed")).toBe("true");
    expect(screen.getByTestId("nowplaying-title").textContent).toBe("第 1 期");
    fireEvent.click(screen.getByTestId("nowplaying-toggle"));
    expect(screen.getByTestId("nowplaying-bar").getAttribute("data-collapsed")).toBe("false");

    // 关闭清空
    fireEvent.click(screen.getByTestId("nowplaying-close"));
    expect(screen.queryByTestId("nowplaying-bar")).toBeNull();
    expect(useShellStore.getState().nowPlaying).toBeNull();
  });

  it("确认框：ui.confirm 返回 Promise；确定 → true、取消 → false；危险操作按钮可辨；新请求让旧请求按取消结算", async () => {
    const mock = makeServices();
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");

    let p1!: Promise<boolean>;
    act(() => {
      p1 = uiServices.confirm({
        title: "删除会话？",
        message: "不可恢复",
        danger: true,
        confirmLabel: "删除",
        cancelLabel: "取消",
      });
    });
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("删除会话？")).toBeTruthy();
    expect(screen.getByTestId("confirm-message").textContent).toBe("不可恢复");
    expect(screen.getByTestId("confirm-ok").className).toContain("dangerButton");
    fireEvent.click(screen.getByTestId("confirm-ok"));
    await expect(p1).resolves.toBe(true);
    expect(screen.queryByTestId("confirm-ok")).toBeNull();

    let p2!: Promise<boolean>;
    act(() => {
      p2 = uiServices.confirm({ title: "继续？" });
    });
    fireEvent.click(await screen.findByTestId("confirm-cancel"));
    await expect(p2).resolves.toBe(false);

    // 新请求覆盖未决旧请求：旧的按取消(false) 结算
    let p3!: Promise<boolean>;
    let p4!: Promise<boolean>;
    act(() => {
      p3 = uiServices.confirm({ title: "旧请求" });
    });
    act(() => {
      p4 = uiServices.confirm({ title: "新请求" });
    });
    await expect(p3).resolves.toBe(false);
    fireEvent.click(await screen.findByTestId("confirm-ok"));
    await expect(p4).resolves.toBe(true);
  });
});

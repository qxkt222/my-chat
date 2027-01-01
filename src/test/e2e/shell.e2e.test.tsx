// @vitest-environment jsdom
// src/test/e2e/shell.e2e.test.tsx — 壳级全应用联调（W9-I）：真实 27 面板 loaders + mockKernel 默认应答表 + mockHost。
// 覆盖：路由表（27 面板 + 旧别名 + 回退）/ 整壳导航与跨空间深链 / 命令面板（跳转段 + 搜索段 + 真实面板承接）/
//   @ 引用源（真实 notes 面板注册 → 命令面板）/ 深链（notes?id、todo?tab、gallery?asset、settings 旧 tab 别名、translate 参数）/
//   通知中心 / 次级窗口（#/video?mini=、#/games?play=…&standalone=1 + SecondaryWindowHost 真实面板）/ 内核降级占位 /
//   NowPlayingBar 与状态栏（ui 服务）。
// 既有的 src/shell/*.test.tsx 用 27 面板存根；本文件补的是「真实面板 + 默认 RPC 应答」的跨层联调。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { navigateHash, resolveRoute } from "@/app/router/hashRouter";
import { BUILTIN_PANEL_IDS } from "@/panels/loaders";
import { resolveCurrentRoute } from "@/shell/route";
import { SecondaryWindowHost } from "@/shell/SecondaryWindowHost";
import { uiServices } from "@/shell/ui-services";
import {
  captureConsoleError,
  createE2EServices,
  flushAsync,
  renderNode,
  renderShell,
  resetShellSingletons,
  stubMediaElements,
} from "./harness";

function openPalette(): HTMLInputElement {
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  return screen.getByTestId("palette-input") as HTMLInputElement;
}

function navTo(hash: string): void {
  act(() => {
    navigateHash(hash);
  });
}

beforeEach(() => {
  resetShellSingletons();
  stubMediaElements();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("路由表 / 深链解析（真实注册表）", () => {
  it("27 个内置面板 id 逐个解析：panelId 不变、space 正确、不重定向；旧别名与未知回退", () => {
    const ctx = createE2EServices();
    expect(ctx.registry.list({ includeDisabled: true })).toHaveLength(27);
    for (const id of BUILTIN_PANEL_IDS) {
      const route = resolveCurrentRoute(ctx.registry, `#/${id}`);
      expect(route.panelId).toBe(id);
      expect(route.redirected).toBe(false);
      expect(route.space).toBe(ctx.registry.get(id)?.def.space);
      expect(route.raw).toBe(`#/${id}`);
    }
    // 旧别名
    expect(resolveCurrentRoute(ctx.registry, "#/translation").panelId).toBe("translate");
    expect(resolveCurrentRoute(ctx.registry, "#/drawing").panelId).toBe("draw");
    expect(resolveCurrentRoute(ctx.registry, "#/home").panelId).toBe("dashboard");
    // 旧 settings tab 别名：performance → reports（页内 tab）
    const legacySettings = resolveCurrentRoute(ctx.registry, "#/settings?tab=performance");
    expect(legacySettings.panelId).toBe("settings");
    expect(legacySettings.params["tab"]).toBe("reports");
    // 未知面板回退 dashboard；空 hash = 默认落点
    expect(resolveCurrentRoute(ctx.registry, "#/no-such-panel").panelId).toBe("dashboard");
    expect(resolveCurrentRoute(ctx.registry, "").panelId).toBe("dashboard");
    // 深链参数原样保留
    const notesDeep = resolveCurrentRoute(ctx.registry, "#/notes?id=n-2");
    expect(notesDeep.params).toEqual({ id: "n-2" });
    const gamesDeep = resolveCurrentRoute(ctx.registry, "#/games?play=snake&standalone=1");
    expect(gamesDeep.params).toEqual({ play: "snake", standalone: "1" });
  });
});

describe("整壳 + 真实面板", () => {
  it("整壳渲染真实 dashboard → 侧栏点 nav-notes 渲染真实笔记面板；跨空间 #/music 自动切娱乐并渲染真实音乐面板", async () => {
    const ctx = createE2EServices({ mode: "seeded" });
    renderShell(ctx);
    expect(screen.getByTestId("shell-root")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("panel-dashboard")).toBeTruthy(), {
      timeout: 8000,
    });
    await waitFor(() =>
      expect(screen.getByTestId("panel-dashboard").textContent).toContain("示例会话")
    );
    expect(screen.getByTestId("sidebar-group-work")).toBeTruthy();

    fireEvent.click(screen.getByTestId("nav-notes"));
    expect(window.location.hash).toBe("#/notes");
    await waitFor(() => expect(screen.getByTestId("panel-notes")).toBeTruthy(), {
      timeout: 8000,
    });
    await waitFor(() =>
      expect(screen.getByTestId("panel-notes").textContent).toContain("欢迎使用笔记")
    );
    expect(screen.getByTestId("breadcrumb-panel").textContent).toBe("笔记");

    navTo("#/music");
    await waitFor(() => expect(screen.getByTestId("panel-music")).toBeTruthy(), {
      timeout: 8000,
    });
    await waitFor(() => expect(screen.getByTestId("panel-music").textContent).toContain("晨光"));
    expect(screen.getByTestId("sidebar-group-play")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-group-work")).toBeNull();
  }, 15000);

  it("命令面板（真实面板）：Ctrl+K 列出 27 面板跳转；输入「笔记」Enter → 真实笔记面板", async () => {
    const ctx = createE2EServices({ mode: "empty" });
    renderShell(ctx);
    await waitFor(() => expect(screen.getByTestId("panel-dashboard")).toBeTruthy(), {
      timeout: 8000,
    });
    const input = openPalette();
    await waitFor(() => expect(screen.getByTestId("palette-item-jump:notes")).toBeTruthy(), {
      timeout: 5000,
    });
    for (const id of BUILTIN_PANEL_IDS) {
      expect(screen.getByTestId(`palette-item-jump:${id}`)).toBeTruthy();
    }
    fireEvent.change(input, { target: { value: "笔记" } });
    await waitFor(() => expect(screen.getByTestId("palette-item-jump:notes")).toBeTruthy());
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.queryByTestId("command-palette")).toBeNull();
    expect(window.location.hash).toBe("#/notes");
    await waitFor(() => expect(screen.getByTestId("panel-notes")).toBeTruthy(), {
      timeout: 8000,
    });
    await waitFor(() => expect(screen.getByTestId("notes-search")).toBeTruthy());
  }, 15000);

  it("命令面板搜索段：设置页跳转带 tab 并激活真实设置面板对应页；全库搜索入口 → #/search?q= 真实搜索面板承接", async () => {
    const ctx = createE2EServices({ mode: "seeded" });
    renderShell(ctx);
    await waitFor(() => expect(screen.getByTestId("panel-dashboard")).toBeTruthy(), {
      timeout: 8000,
    });
    let input = openPalette();
    fireEvent.change(input, { target: { value: "快捷键" } });
    await waitFor(
      () => expect(screen.getByTestId("palette-item-search:settings:shortcuts")).toBeTruthy(),
      { timeout: 5000 }
    );
    fireEvent.click(screen.getByTestId("palette-item-search:settings:shortcuts"));
    expect(window.location.hash).toBe("#/settings?tab=shortcuts");
    await waitFor(() => expect(screen.getByTestId("panel-settings")).toBeTruthy(), {
      timeout: 8000,
    });
    await waitFor(() =>
      expect(screen.getByTestId("settings-tab-shortcuts").getAttribute("data-active")).toBe("true")
    );

    input = openPalette();
    fireEvent.change(input, { target: { value: "量子 纠缠" } });
    await waitFor(
      () => expect(screen.getByTestId("palette-item-search:everywhere:量子 纠缠")).toBeTruthy(),
      { timeout: 5000 }
    );
    fireEvent.click(screen.getByTestId("palette-item-search:everywhere:量子 纠缠"));
    expect(window.location.hash).toBe(`#/search?q=${encodeURIComponent("量子 纠缠")}`);
    await waitFor(() => expect(screen.getByTestId("panel-search")).toBeTruthy(), {
      timeout: 8000,
    });
    await waitFor(() => expect(screen.getByTestId("search-input")).toBeTruthy());
  }, 15000);

  it("@ 引用源：真实 notes 面板注册 @笔记 → 命令面板 @ 查询列出笔记 → 点击跳 #/notes?id= 并打开该笔记", async () => {
    const ctx = createE2EServices({ mode: "seeded" });
    renderShell(ctx);
    await waitFor(() => expect(screen.getByTestId("panel-dashboard")).toBeTruthy(), {
      timeout: 8000,
    });
    navTo("#/notes");
    await waitFor(() => expect(screen.getByTestId("panel-notes")).toBeTruthy(), {
      timeout: 8000,
    });
    await waitFor(() => expect(screen.getByTestId("notes-search")).toBeTruthy());
    await flushAsync(2);

    const input = openPalette();
    fireEvent.change(input, { target: { value: "@项目" } });
    await waitFor(() => expect(screen.getByTestId("palette-item-ref:note:note:n-2")).toBeTruthy(), {
      timeout: 5000,
    });
    expect(screen.getByTestId("palette-item-ref:note:note:n-2").textContent).toContain("项目计划");
    fireEvent.click(screen.getByTestId("palette-item-ref:note:note:n-2"));
    expect(window.location.hash).toBe("#/notes?id=n-2");
    await waitFor(() =>
      expect((screen.getByTestId("notes-title-input") as HTMLInputElement).value).toBe("项目计划")
    );
  }, 15000);
});

describe("深链（真实面板）", () => {
  it("#/notes?id=n-2：笔记面板直接打开「项目计划」；#/translate?to=en&text=hello：翻译面板带入参数", async () => {
    const ctx = createE2EServices({ mode: "seeded" });
    renderShell(ctx);
    await waitFor(() => expect(screen.getByTestId("panel-dashboard")).toBeTruthy(), {
      timeout: 8000,
    });
    navTo("#/notes?id=n-2");
    await waitFor(() => expect(screen.getByTestId("panel-notes")).toBeTruthy(), {
      timeout: 8000,
    });
    await waitFor(() =>
      expect((screen.getByTestId("notes-title-input") as HTMLInputElement).value).toBe("项目计划")
    );

    navTo("#/translate?to=en&text=hello");
    await waitFor(() => expect(screen.getByTestId("panel-translate")).toBeTruthy(), {
      timeout: 8000,
    });
    await waitFor(() =>
      expect((screen.getByTestId("translate-source") as HTMLTextAreaElement).value).toBe("hello")
    );
    expect((screen.getByTestId("translate-target") as HTMLSelectElement).value).toBe("en");
  }, 15000);

  it("#/todo?tab=automation 打开自动化 tab；#/gallery?asset=asset-1 打开灯箱；#/settings?tab=performance 归一到 reports", async () => {
    const ctx = createE2EServices({ mode: "seeded" });
    renderShell(ctx);
    await waitFor(() => expect(screen.getByTestId("panel-dashboard")).toBeTruthy(), {
      timeout: 8000,
    });
    navTo("#/todo?tab=automation");
    await waitFor(() => expect(screen.getByTestId("panel-todo")).toBeTruthy(), { timeout: 8000 });
    await waitFor(() => expect(screen.getByTestId("auto-list").textContent).toContain("每日摘要"));

    navTo("#/gallery?asset=asset-1");
    await waitFor(() => expect(screen.getByTestId("panel-gallery")).toBeTruthy(), {
      timeout: 8000,
    });
    await waitFor(() => expect(screen.getByTestId("gallery-lightbox")).toBeTruthy(), {
      timeout: 5000,
    });
    expect(screen.getByTestId("gallery-lightbox").textContent).toContain("示例图片");

    navTo("#/settings?tab=performance");
    await waitFor(() => expect(screen.getByTestId("panel-settings")).toBeTruthy(), {
      timeout: 8000,
    });
    expect(window.location.hash).toBe("#/settings?tab=performance");
    await waitFor(() =>
      expect(screen.getByTestId("settings-tab-reports").getAttribute("data-active")).toBe("true")
    );
  }, 15000);
});

describe("通知中心 / NowPlaying / 状态栏（壳 ui 服务 + 真实壳）", () => {
  it("uiServices.notify → 顶栏未读角标 → 打开通知中心显示条目并标已读 → 清空", async () => {
    const ctx = createE2EServices();
    renderShell(ctx);
    await waitFor(() => expect(screen.getByTestId("panel-dashboard")).toBeTruthy(), {
      timeout: 8000,
    });
    act(() => {
      uiServices.notify("构建完成", "内核已就绪");
    });
    await waitFor(() => expect(screen.getByTestId("topbar-unread").textContent).toBe("1"));
    fireEvent.click(screen.getByTestId("topbar-notifications"));
    await waitFor(() => expect(screen.getByTestId("notification-list")).toBeTruthy());
    const items = screen.getAllByTestId("notification-item");
    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toContain("构建完成");
    expect(items[0]?.textContent).toContain("内核已就绪");
    fireEvent.click(screen.getByTestId("notifications-clear"));
    await waitFor(() => expect(screen.getByTestId("notifications-empty")).toBeTruthy());
    expect(screen.queryByTestId("notification-item")).toBeNull();
  }, 15000);

  it("uiServices.setNowPlaying → NowPlayingBar 显示/折叠/关闭；setStatusBarItem → 状态栏条目", async () => {
    const ctx = createE2EServices();
    renderShell(ctx);
    await waitFor(() => expect(screen.getByTestId("panel-dashboard")).toBeTruthy(), {
      timeout: 8000,
    });
    act(() => {
      uiServices.setNowPlaying({
        kind: "track",
        title: "晨光",
        subtitle: "示例歌手",
        playing: true,
        progressMs: 1000,
        durationMs: 210000,
      });
      uiServices.setStatusBarItem({ id: "e2e-status", label: "E2E 状态" });
    });
    await waitFor(() => expect(screen.getByTestId("nowplaying-title").textContent).toBe("晨光"));
    expect(screen.getByTestId("status-item-e2e-status").textContent).toBe("E2E 状态");
    fireEvent.click(screen.getByTestId("nowplaying-toggle"));
    await waitFor(() => expect(screen.getByTestId("nowplaying-expand")).toBeTruthy());
    act(() => {
      uiServices.setNowPlaying(null);
      uiServices.removeStatusBarItem("e2e-status");
    });
    await waitFor(() => expect(screen.queryByTestId("nowplaying-bar")).toBeNull());
    expect(screen.queryByTestId("status-item-e2e-status")).toBeNull();
  }, 15000);
});

describe("次级窗口（真实面板）", () => {
  it("主窗口壳：#/video?mini=v-1 → openSecondary(pip-v-1) 并回 #/video 渲染真实视频面板", async () => {
    const ctx = createE2EServices({ mode: "seeded" });
    renderShell(ctx);
    await waitFor(() => expect(screen.getByTestId("panel-dashboard")).toBeTruthy(), {
      timeout: 8000,
    });
    navTo("#/video?mini=v-1");
    await waitFor(() => expect(ctx.host.openedSecondary).toHaveLength(1));
    expect(ctx.host.openedSecondary[0]).toMatchObject({
      label: "pip-v-1",
      hash: "#/video?mini=v-1",
      width: 480,
      height: 300,
    });
    expect(window.location.hash).toBe("#/video");
    await waitFor(() => expect(screen.getByTestId("panel-video")).toBeTruthy(), {
      timeout: 8000,
    });
    await waitFor(() =>
      expect(screen.getByTestId("panel-video").textContent).toContain("示例视频")
    );
  }, 15000);

  it("主窗口壳：#/games?play=snake&standalone=1 → openSecondary(game-snake) 并回 #/games 渲染真实游戏面板", async () => {
    const ctx = createE2EServices();
    renderShell(ctx);
    await waitFor(() => expect(screen.getByTestId("panel-dashboard")).toBeTruthy(), {
      timeout: 8000,
    });
    navTo("#/games?play=snake&standalone=1");
    await waitFor(() => expect(ctx.host.openedSecondary).toHaveLength(1));
    expect(ctx.host.openedSecondary[0]).toMatchObject({
      label: "game-snake",
      hash: "#/games?play=snake&standalone=1",
      width: 1024,
      height: 768,
    });
    expect(window.location.hash).toBe("#/games");
    await waitFor(() => expect(screen.getByTestId("panel-games")).toBeTruthy(), {
      timeout: 8000,
    });
    await waitFor(() => expect(screen.getByTestId("games-grid")).toBeTruthy());
  }, 15000);

  it("SecondaryWindowHost（pip-v-1）：渲染真实 video 迷你页（video-mini），关闭按钮调 host.window.closeSelf", async () => {
    const ctx = createE2EServices({ mode: "seeded" });
    const route = resolveRoute("#/video?mini=v-1", {
      isKnown: (id) => ctx.registry.get(id) !== undefined,
      isAvailable: (id) => ctx.registry.get(id) !== undefined,
      fallback: "dashboard",
      spaceOf: (id) => ctx.registry.get(id)?.def.space,
    });
    renderNode(ctx, <SecondaryWindowHost label="pip-v-1" route={route} />);
    const win = await screen.findByTestId("secondary-window");
    expect(win.getAttribute("data-window-kind")).toBe("pip");
    await waitFor(() => expect(screen.getByTestId("video-mini")).toBeTruthy(), { timeout: 8000 });
    await waitFor(() =>
      expect(screen.getByTestId("video-mini-title").textContent).toBe("示例视频")
    );
    fireEvent.click(screen.getByTestId("secondary-close"));
    await waitFor(() => expect(ctx.host.windowState.closed).toBe(1));
  }, 15000);

  it("SecondaryWindowHost（game-snake）：standalone=1 直接进入独立游戏（GameShell），标题条为游戏窗口", async () => {
    const ctx = createE2EServices();
    const route = resolveRoute("#/games?play=snake&standalone=1", {
      isKnown: (id) => ctx.registry.get(id) !== undefined,
      isAvailable: (id) => ctx.registry.get(id) !== undefined,
      fallback: "dashboard",
      spaceOf: (id) => ctx.registry.get(id)?.def.space,
    });
    renderNode(ctx, <SecondaryWindowHost label="game-snake" route={route} />);
    const win = await screen.findByTestId("secondary-window");
    expect(win.getAttribute("data-window-kind")).toBe("game");
    expect(screen.getByTestId("secondary-title").textContent).toBe("游戏窗口");
    await waitFor(() => expect(screen.getByTestId("game-back")).toBeTruthy(), { timeout: 8000 });
    expect(screen.queryByTestId("games-grid")).toBeNull();
    // 独立窗口内返回 → 关闭当前窗口（非 Tauri 环境下走 navigate 兜底，不崩）。
    fireEvent.click(screen.getByTestId("game-back"));
    await flushAsync(2);
    expect(screen.getByTestId("secondary-window")).toBeTruthy();
  }, 15000);
});

describe("内核降级 + 真实面板", () => {
  it("内核 starting：壳显示降级横幅，真实 notes 面板显示「内核未就绪」占位（不崩）；ready 后自动加载真实内容", async () => {
    const cap = captureConsoleError();
    try {
      const ctx = createE2EServices({
        mode: "seeded",
        kernelOptions: { info: { state: "starting" } },
      });
      renderShell(ctx);
      await waitFor(() => expect(screen.getByTestId("kernel-banner")).toBeTruthy(), {
        timeout: 8000,
      });
      expect(screen.getByTestId("kernel-banner").getAttribute("data-state")).toBe("starting");
      navTo("#/notes");
      await waitFor(() => expect(screen.getByTestId("notes-kernel-not-ready")).toBeTruthy(), {
        timeout: 8000,
      });
      expect(screen.queryByTestId("notes-search")).toBeNull();

      act(() => {
        ctx.kernel.setState("ready");
      });
      await waitFor(() => expect(screen.queryByTestId("kernel-banner")).toBeNull(), {
        timeout: 5000,
      });
      await waitFor(() => expect(screen.getByTestId("notes-search")).toBeTruthy(), {
        timeout: 5000,
      });
      await waitFor(() =>
        expect(screen.getByTestId("panel-notes").textContent).toContain("欢迎使用笔记")
      );
    } finally {
      cap.restore();
    }
    expect(cap.messages).toEqual([]);
  }, 15000);
});

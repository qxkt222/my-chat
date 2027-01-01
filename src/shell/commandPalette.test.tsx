// @vitest-environment jsdom
// src/shell/commandPalette.test.tsx — 命令面板（Ctrl+K）：三段混排（跳转/搜索/命令）、> 命令模式、
// @ 引用、/ slash 命令、Ctrl+Shift+F 全局搜索、provider 动态注册/注销、异步 provider 与取消、键盘导航。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AppServicesProvider } from "@/app/services";
import { navigateHash } from "@/app/router/hashRouter";
import { resetLocaleForTests } from "@/lib/i18n";
import { clearPanelLazyCacheForTests } from "@/panels/host";
import { createMockServices, type MockServices } from "@/test/mockKernel";
import { ShellLayout } from "./ShellLayout";
import { resetBuiltinPaletteProvidersForTests, SETTINGS_PALETTE_PAGES } from "./paletteBuiltin";
import {
  clearReferenceSourcesForTests,
  createReferenceRegistry,
  referenceRegistry,
  type PaletteReference,
} from "./paletteReferences";
import { createPaletteRegistry, selectProviders, type PaletteProvider } from "./paletteRegistry";
import { resetShellStoreForTests, useShellStore } from "./state/shellStore";
import { bindUiNavigate, uiServices } from "./ui-services";

function renderShell(mock: MockServices = createMockServices()): MockServices {
  render(
    <AppServicesProvider services={mock.services}>
      <ShellLayout />
    </AppServicesProvider>
  );
  return mock;
}

function openWithCtrlK(): HTMLInputElement {
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  return screen.getByTestId("palette-input") as HTMLInputElement;
}

function type(input: HTMLInputElement, value: string): void {
  fireEvent.change(input, { target: { value } });
}

beforeEach(() => {
  clearPanelLazyCacheForTests();
  resetShellStoreForTests();
  resetLocaleForTests();
  resetBuiltinPaletteProvidersForTests();
  clearReferenceSourcesForTests();
  window.location.hash = "";
  bindUiNavigate(navigateHash);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("selectProviders（前缀 → provider 过滤，纯函数）", () => {
  const providers: PaletteProvider[] = [
    { id: "jump", section: "jump", search: () => [] },
    { id: "search", section: "search", search: () => [] },
    { id: "cmd", section: "command", search: () => [] },
    { id: "gt", section: "command", prefix: ">", search: () => [] },
    { id: "ref", section: "search", prefix: "@", search: () => [] },
    { id: "slash", section: "command", prefix: "/", search: () => [] },
  ];
  const ids = (prefix: "" | ">" | "@" | "/", text: string): string[] =>
    selectProviders(providers, { prefix, text }).map((p) => p.id);

  it("默认段：jump+cmd 始终参与；search 仅在有输入时参与；带 prefix 的 provider 不参与", () => {
    expect(ids("", "")).toEqual(["jump", "cmd"]);
    expect(ids("", "主题")).toEqual(["jump", "search", "cmd"]);
  });
  it("> 命令：section=command 且（无 prefix 或 prefix='>'）", () => {
    expect(ids(">", "")).toEqual(["cmd", "gt"]);
  });
  it("@ 引用：只取 prefix='@'", () => {
    expect(ids("@", "")).toEqual(["ref"]);
  });
  it("/ slash：只取 prefix='/'", () => {
    expect(ids("/", "")).toEqual(["slash"]);
  });
  it("createPaletteRegistry：注册/注销通知订阅者并递增版本号", () => {
    const registry = createPaletteRegistry();
    let notified = 0;
    const off = registry.subscribe(() => {
      notified += 1;
    });
    const unregister = registry.registerProvider({ id: "x", section: "command", search: () => [] });
    expect(registry.providers().map((p) => p.id)).toEqual(["x"]);
    expect(registry.version()).toBe(1);
    unregister();
    expect(registry.providers()).toEqual([]);
    expect(registry.version()).toBe(2);
    expect(notified).toBe(2);
    off();
  });
});

describe("命令面板：三段（跳转 / 搜索 / 命令）", () => {
  it("Ctrl+K 打开：空输入列出跳转（27 面板存根）与命令段；不列搜索段", async () => {
    renderShell();
    await screen.findByTestId("panel-dashboard");
    const input = openWithCtrlK();
    expect(input.value).toBe("");
    // 全量并行跑（isolate:false、多文件争 CPU）时首个 provider 结果可能晚于 1s 默认超时，放宽等待上限
    await waitFor(
      () => {
        expect(screen.getByTestId("palette-item-jump:dashboard")).toBeTruthy();
      },
      { timeout: 5000 }
    );
    expect(screen.getByTestId("palette-item-jump:chat")).toBeTruthy();
    expect(screen.getByTestId("palette-item-jump:notes")).toBeTruthy();
    expect(screen.getByTestId("palette-item-jump:companion")).toBeTruthy();
    expect(screen.getByTestId("palette-item-cmd:settings")).toBeTruthy();
    expect(screen.getByTestId("palette-section-jump")).toBeTruthy();
    expect(screen.getByTestId("palette-section-command")).toBeTruthy();
    expect(screen.queryByTestId("palette-section-search")).toBeNull();
    // 固定优先：把 notes 钉住后重新打开，默认列表第一项是 notes
    fireEvent.keyDown(input, { key: "Escape" });
    act(() => {
      useShellStore.getState().togglePinned("notes");
    });
    openWithCtrlK();
    await waitFor(
      () => {
        expect(screen.getAllByTestId(/^palette-item-jump:/)[0]?.getAttribute("data-testid")).toBe(
          "palette-item-jump:notes"
        );
      },
      { timeout: 5000 }
    );
    expect(screen.getByTestId("palette-item-jump:notes").textContent).toContain("固定");
  });

  it("输入即三段混排：查「设置」→ 跳转 + 搜索（设置页 + 全库搜索入口）+ 命令 三段都出现；Enter 执行跳转并关闭", async () => {
    renderShell();
    await screen.findByTestId("panel-dashboard");
    const input = openWithCtrlK();
    type(input, "设置");
    await waitFor(() => {
      expect(screen.getByTestId("palette-section-jump")).toBeTruthy();
      expect(screen.getByTestId("palette-section-search")).toBeTruthy();
      expect(screen.getByTestId("palette-section-command")).toBeTruthy();
    });
    expect(screen.getByTestId("palette-item-jump:settings")).toBeTruthy();
    expect(screen.getByTestId("palette-item-cmd:settings")).toBeTruthy();
    // 搜索段：设置项（10 页）+ 全库搜索入口 + 笔记搜索入口
    expect(screen.getByTestId("palette-item-search:settings:shortcuts")).toBeTruthy();
    expect(screen.getByTestId("palette-item-search:settings:kernel")).toBeTruthy();
    expect(screen.getByTestId("palette-item-search:everywhere:设置")).toBeTruthy();

    // 输入「笔记」过滤后 Enter 跳转到 notes
    type(input, "笔记");
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-jump:notes")).toBeTruthy();
    });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.queryByTestId("command-palette")).toBeNull();
    expect(window.location.hash).toBe("#/notes");
    expect(await screen.findByTestId("panel-notes")).toBeTruthy();
  });

  it("搜索段动作：设置页跳转带 tab；全库搜索 → #/search?q=…；笔记搜索 → #/notes?q=…", async () => {
    const mock = renderShell();
    await screen.findByTestId("panel-dashboard");

    let input = openWithCtrlK();
    type(input, "快捷键");
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-search:settings:shortcuts")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("palette-item-search:settings:shortcuts"));
    expect(window.location.hash).toBe("#/settings?tab=shortcuts");
    await waitFor(() => {
      expect(screen.getByTestId("panel-host").getAttribute("data-panel-id")).toBe("settings");
    });

    input = openWithCtrlK();
    type(input, "量子 纠缠");
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-search:everywhere:量子 纠缠")).toBeTruthy();
      expect(screen.getByTestId("palette-item-search:notes:量子 纠缠")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("palette-item-search:everywhere:量子 纠缠"));
    expect(window.location.hash).toBe(`#/search?q=${encodeURIComponent("量子 纠缠")}`);
    await waitFor(() => {
      expect(screen.getByTestId("panel-host").getAttribute("data-panel-id")).toBe("search");
    });

    input = openWithCtrlK();
    type(input, "读书笔记");
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-search:notes:读书笔记")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("palette-item-search:notes:读书笔记"));
    expect(window.location.hash).toBe(`#/notes?q=${encodeURIComponent("读书笔记")}`);
    expect(mock.services.registry.get("notes")).toBeTruthy();
  });

  it("键盘：ArrowDown/ArrowUp 循环选择、Enter 执行选中项、Esc 关闭；点击遮罩关闭", async () => {
    renderShell();
    await screen.findByTestId("panel-dashboard");
    const input = openWithCtrlK();
    type(input, ">theme");
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-cmd:theme")).toBeTruthy();
    });
    // 命令段唯一命中：cmd:theme（切主题）
    const before = useShellStore.getState().theme;
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(useShellStore.getState().theme).not.toBe(before);
    expect(screen.queryByTestId("command-palette")).toBeNull();

    const input2 = openWithCtrlK();
    type(input2, "zzz-不存在");
    await waitFor(() => {
      expect(screen.getByTestId("palette-empty")).toBeTruthy();
    });
    fireEvent.keyDown(input2, { key: "Enter" }); // 无结果不报错
    fireEvent.keyDown(input2, { key: "Escape" });
    expect(screen.queryByTestId("command-palette")).toBeNull();

    openWithCtrlK();
    fireEvent.mouseDown(screen.getByTestId("command-palette"));
    expect(screen.queryByTestId("command-palette")).toBeNull();
  });
});

describe("命令面板：> 命令模式 / @ 引用 / / slash / Ctrl+Shift+F", () => {
  it("`>` 只看命令：无跳转段；执行命令（切换深浅色）；补齐 SETTINGS_PALETTE_PAGES 10 项", async () => {
    expect(SETTINGS_PALETTE_PAGES).toHaveLength(10);
    renderShell();
    await screen.findByTestId("panel-dashboard");
    const input = openWithCtrlK();
    type(input, ">");
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-cmd:theme")).toBeTruthy();
    });
    expect(screen.queryByTestId("palette-item-jump:dashboard")).toBeNull();
    expect(screen.queryByTestId("palette-section-jump")).toBeNull();
    expect(screen.queryByTestId("palette-item-search:settings:appearance")).toBeNull();
    // 标题/占位进入命令模式
    expect(screen.getByTestId("command-palette").getAttribute("data-prefix")).toBe(">");
    expect(input.placeholder).toContain("命令模式");

    // 过滤：> 主题 → 只剩 theme 命令
    type(input, ">主题");
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-cmd:theme")).toBeTruthy();
    });
    const themeBefore = useShellStore.getState().theme;
    fireEvent.keyDown(input, { key: "Enter" });
    expect(useShellStore.getState().theme).not.toBe(themeBefore);
    expect(screen.queryByTestId("command-palette")).toBeNull();

    // paletteCommandsOnly 兼容入口：初始输入即 ">"
    act(() => {
      useShellStore.getState().openPalette({ commandsOnly: true });
    });
    const input2 = screen.getByTestId("palette-input") as HTMLInputElement;
    expect(input2.value).toBe(">");
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-cmd:settings")).toBeTruthy();
    });
    expect(screen.queryByTestId("palette-item-jump:dashboard")).toBeNull();
  });

  it("强调色与空间气质命令：cmd:accent-purple 改强调色；cmd:space-tone 切换气质", async () => {
    renderShell();
    await screen.findByTestId("panel-dashboard");
    let input = openWithCtrlK();
    type(input, ">紫色");
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-cmd:accent-purple")).toBeTruthy();
    });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(useShellStore.getState().accent).toBe("purple");
    expect(document.body.dataset["accent"]).toBe("purple");

    input = openWithCtrlK();
    type(input, ">气质");
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-cmd:space-tone")).toBeTruthy();
    });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(useShellStore.getState().spaceTone).toBe(false);
  });

  it("`/` 只列 slash 命令（标题以 / 开头），Enter 执行（/sidebar 折叠侧栏）", async () => {
    renderShell();
    await screen.findByTestId("panel-dashboard");
    const input = openWithCtrlK();
    type(input, "/");
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-slash:theme")).toBeTruthy();
    });
    expect(screen.getByTestId("command-palette").getAttribute("data-prefix")).toBe("/");
    expect(screen.queryByTestId("palette-item-jump:dashboard")).toBeNull();
    expect(screen.queryByTestId("palette-item-cmd:theme")).toBeNull();
    expect(screen.getByTestId("palette-item-slash:theme").textContent).toContain("/theme");
    expect(screen.getByTestId("palette-item-slash:settings").textContent).toContain("/settings");

    type(input, "/sidebar");
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-slash:sidebar")).toBeTruthy();
    });
    const collapsedBefore = useShellStore.getState().sidebarCollapsed;
    fireEvent.keyDown(input, { key: "Enter" });
    expect(useShellStore.getState().sidebarCollapsed).toBe(!collapsedBefore);
    expect(screen.queryByTestId("command-palette")).toBeNull();
  });

  it("`@` 只列引用：面板经 uiServices.registerReferenceSource 注册来源；Enter 执行引用回调", async () => {
    const mock = renderShell();
    await screen.findByTestId("panel-dashboard");
    const picked: string[] = [];
    const allRefs: PaletteReference[] = [
      {
        id: "c1",
        kind: "character",
        title: "艾莉丝",
        subtitle: "角色卡 · 奇幻",
        keywords: ["elf"],
        run: () => {
          picked.push("c1");
        },
      },
      {
        id: "n1",
        kind: "note",
        title: "架构笔记",
        run: () => {
          picked.push("n1");
        },
      },
    ];
    const off = uiServices.registerReferenceSource({
      id: "mock.characters",
      search: (q) =>
        allRefs.filter(
          (r) => q === "" || r.title.includes(q) || r.keywords?.some((k) => k.includes(q)) === true
        ),
    });

    const input = openWithCtrlK();
    type(input, "@");
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-ref:character:c1")).toBeTruthy();
      expect(screen.getByTestId("palette-item-ref:note:n1")).toBeTruthy();
    });
    expect(screen.getByTestId("command-palette").getAttribute("data-prefix")).toBe("@");
    expect(screen.queryByTestId("palette-item-jump:dashboard")).toBeNull();
    expect(screen.getByTestId("palette-item-ref:character:c1").textContent).toContain("@艾莉丝");
    expect(screen.getByTestId("palette-item-ref:character:c1").textContent).toContain(
      "角色卡 · 奇幻"
    );
    expect(screen.getByTestId("palette-item-ref:note:n1").textContent).toContain("笔记");

    type(input, "@艾莉丝");
    await waitFor(() => {
      expect(screen.queryByTestId("palette-item-ref:note:n1")).toBeNull();
      expect(screen.getByTestId("palette-item-ref:character:c1")).toBeTruthy();
    });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(picked).toEqual(["c1"]);
    expect(mock.navigations).toEqual([]);

    // 注销来源后 @ 不再有结果
    off();
    const input2 = openWithCtrlK();
    type(input2, "@艾");
    await waitFor(() => {
      expect(screen.getByTestId("palette-empty")).toBeTruthy();
    });
  });

  it("引用源聚合：多个来源合并；失败来源被吞掉；createReferenceRegistry 可独立单测", async () => {
    const reg = createReferenceRegistry();
    const v = reg.version();
    const un1 = reg.register({
      id: "a",
      search: async () => [{ id: "1", kind: "session", title: "会话一", run: () => undefined }],
    });
    const un2 = reg.register({
      id: "b",
      search: async () => {
        throw new Error("boom");
      },
    });
    expect(reg.version()).toBe(v + 2);
    expect(reg.sources().map((s) => s.id)).toEqual(["a", "b"]);
    un1();
    un2();
    expect(reg.sources()).toEqual([]);
    expect(referenceRegistry).toBeTruthy();

    renderShell();
    await screen.findByTestId("panel-dashboard");
    uiServices.registerReferenceSource({
      id: "ok",
      search: () => [{ id: "s1", kind: "session", title: "会话一", run: () => undefined }],
    });
    uiServices.registerReferenceSource({
      id: "bad",
      search: () => {
        throw new Error("boom");
      },
    });
    const input = openWithCtrlK();
    type(input, "@会话");
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-ref:session:s1")).toBeTruthy();
    });
  });

  it("Ctrl+Shift+F：以 search 模式打开（只列搜索段，空输入也列），不显示跳转/命令段", async () => {
    renderShell();
    await screen.findByTestId("panel-dashboard");
    fireEvent.keyDown(window, { key: "F", ctrlKey: true, shiftKey: true });
    expect(screen.getByTestId("command-palette").getAttribute("data-mode")).toBe("search");
    const input = screen.getByTestId("palette-input") as HTMLInputElement;
    expect(input.value).toBe("");
    await waitFor(() => {
      expect(screen.getByTestId("palette-section-search")).toBeTruthy();
    });
    expect(screen.queryByTestId("palette-item-jump:dashboard")).toBeNull();
    expect(screen.queryByTestId("palette-item-cmd:settings")).toBeNull();

    type(input, "笔记");
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-search:notes:笔记")).toBeTruthy();
    });
    expect(screen.queryByTestId("palette-item-jump:notes")).toBeNull();
  });
});

describe("命令面板：provider 动态注册（面板上下文命令 / 插件 / legacy / 脚本）", () => {
  it("registerPaletteProvider 注册的 provider 立即生效；注销后消失；异步 provider 的结果可被排序", async () => {
    renderShell();
    await screen.findByTestId("panel-dashboard");
    const ran: string[] = [];
    const unregister = uiServices.registerPaletteProvider({
      id: "panel.notes.commands",
      section: "command",
      search: async (q) => {
        await Promise.resolve();
        return q.includes("新建") || q === ""
          ? [
              {
                id: "notes.new",
                section: "command",
                title: "新建笔记",
                keywords: ["new"],
                run: () => {
                  ran.push("notes.new");
                },
              },
            ]
          : [];
      },
    });
    const input = openWithCtrlK();
    type(input, ">新建笔记");
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-notes.new")).toBeTruthy();
    });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(ran).toEqual(["notes.new"]);

    unregister();
    const input2 = openWithCtrlK();
    type(input2, ">新建笔记");
    await waitFor(() => {
      expect(screen.queryByTestId("palette-item-notes.new")).toBeNull();
    });
  });

  it("异步 provider 抛错不影响其它 provider；新输入取消旧查询（AbortSignal）", async () => {
    renderShell();
    await screen.findByTestId("panel-dashboard");
    const signals: AbortSignal[] = [];
    const resolvers: ((
      items: { id: string; section: "command"; title: string; run: () => void }[]
    ) => void)[] = [];
    uiServices.registerPaletteProvider({
      id: "test.slow",
      section: "command",
      search: (_q, signal) => {
        signals.push(signal);
        return new Promise((resolve) => {
          resolvers.push(resolve);
        });
      },
    });
    uiServices.registerPaletteProvider({
      id: "test.boom",
      section: "command",
      search: () => {
        throw new Error("provider failed");
      },
    });
    uiServices.registerPaletteProvider({
      id: "test.fast",
      section: "command",
      search: (q) =>
        q === "slow-b"
          ? [
              {
                id: "fast.item",
                section: "command",
                title: "slow-b 快速结果",
                run: () => undefined,
              },
            ]
          : [],
    });
    const input = openWithCtrlK();
    type(input, ">slow-a");
    await waitFor(() => {
      expect(signals.length).toBeGreaterThan(0);
    });
    // 最近一次（查询 "slow-a"）的 signal 尚未中止
    const slowASignal = signals[signals.length - 1];
    const resolveSlowA = resolvers[resolvers.length - 1];
    expect(slowASignal?.aborted).toBe(false);
    type(input, ">slow-b");
    await waitFor(() => {
      expect(slowASignal?.aborted).toBe(true);
    });
    // 其它 provider 的结果不受拖慢/抛错影响
    await waitFor(() => {
      expect(screen.getByTestId("palette-item-fast.item")).toBeTruthy();
    });
    // 迟到的旧查询结果被丢弃（不覆盖新查询；标题本可命中 slow-a，但请求已随新输入被中止）
    resolveSlowA?.([
      { id: "late", section: "command", title: "slow-a 迟到结果", run: () => undefined },
    ]);
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByTestId("palette-item-late")).toBeNull();
    expect(screen.getByTestId("palette-item-fast.item")).toBeTruthy();
  });
});

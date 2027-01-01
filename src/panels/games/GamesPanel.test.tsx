// @vitest-environment jsdom
// panels/games/GamesPanel.test.tsx — 小游戏面板：三态 / 关键交互（搜索、分类、开局、记分、退出）/ 独立窗口 /
// 用户游戏导入导出删除 / 内核不可用降级仍可玩 / i18n 分片回退。内核与宿主均为内存 fake。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { JsonObject, KernelClient } from "@/kernel/types";
import { KernelRpcError } from "@/kernel/types";
import type { PanelHostApi, OpenSecondaryOptions, HostFsStat } from "@/host/types";
import { t as globalT, resetLocaleForTests, setLocale } from "@/lib/i18n";
import { resetShellStoreForTests, useShellStore } from "@/shell/state/shellStore";
import { zipFiles } from "@/lib/zip";
import type { PanelEventBus, PanelProps } from "../types";
import GamesPanel from "./index";

// ── 内置游戏替身（避免把 34 款真实游戏拉进本测试的模块图；工厂内自建组件，避免 vi.mock 提升问题）──

vi.mock("@/games/builtin", async () => {
  const React = await import("react");
  const makeMeta = (
    id: string,
    patch: {
      category: "arcade" | "puzzle";
      order: number;
      hasScore?: boolean;
      hasSave?: boolean;
      controls?: Record<string, string[]>;
    }
  ): Record<string, unknown> => ({
    id,
    titleKey: `games.${id}.title`,
    descKey: `games.${id}.desc`,
    category: patch.category,
    controls: patch.controls ?? { up: ["ArrowUp"] },
    hasScore: patch.hasScore ?? true,
    hasSave: patch.hasSave ?? true,
    order: patch.order,
    width: 0,
    height: 0,
    source: "builtin",
  });
  const ProbeGame = (props: { api: { recordScore(score: number): boolean }; best: number }) =>
    React.createElement(
      "div",
      { "data-testid": "probe-game" },
      React.createElement("span", { "data-testid": "probe-best" }, String(props.best)),
      React.createElement("button", {
        type: "button",
        "data-testid": "probe-score",
        onClick: () => props.api.recordScore(42),
      }),
      React.createElement("button", {
        type: "button",
        "data-testid": "probe-bad-score",
        onClick: () => props.api.recordScore(5),
      })
    );
  return {
    BUILTIN_GAMES: [
      { meta: makeMeta("snake", { category: "arcade", order: 1 }), Component: ProbeGame },
      {
        meta: makeMeta("g2048", {
          category: "puzzle",
          order: 2,
          hasScore: false,
          hasSave: false,
          controls: {},
        }),
        Component: ProbeGame,
      },
      { meta: makeMeta("minesweeper", { category: "puzzle", order: 3 }), Component: ProbeGame },
    ],
  };
});

// ── fake kernel / host / events ──────────────────────────────────

interface KernelState {
  scores: Record<string, { best: number; plays: number; updatedAt: number }>;
  saves: Record<string, unknown>;
  keybinds: Record<string, Record<string, string[]>>;
  windowMode: string | null;
  calls: Array<{ method: string; args: JsonObject }>;
  fail: boolean;
}

function makeKernel(): { client: KernelClient; state: KernelState } {
  const state: KernelState = {
    scores: {},
    saves: {},
    keybinds: {},
    windowMode: null,
    calls: [],
    fail: false,
  };
  const rpc = async <T,>(ns: string, method: string, args: JsonObject = {}): Promise<T> => {
    if (ns !== "games") throw new KernelRpcError(`unknown ns ${ns}`, "ns");
    state.calls.push({ method, args });
    if (state.fail) throw new KernelRpcError("kernel/starting", "kernel is starting");
    switch (method) {
      case "listScores":
        return Object.entries(state.scores).map(([gameId, r]) => ({ gameId, ...r })) as T;
      case "listSaves":
        return Object.entries(state.saves).map(([gameId, s]) => ({ gameId, state: s })) as T;
      case "listKeybinds":
        return Object.entries(state.keybinds).map(([gameId, binds]) => ({ gameId, binds })) as T;
      case "getGlobal":
        return { schemaVersion: 1, windowMode: state.windowMode } as T;
      case "recordScore": {
        const gameId = args["gameId"] as string;
        const score = Number(args["score"] ?? 0);
        const prev = state.scores[gameId] ?? { best: 0, plays: 0, updatedAt: 0 };
        const record = { best: Math.max(prev.best, score), plays: prev.plays + 1, updatedAt: 1 };
        state.scores[gameId] = record;
        return { record, isNewBest: score > prev.best } as T;
      }
      case "putSave":
        state.saves[args["gameId"] as string] = args["state"];
        return { gameId: args["gameId"], state: args["state"] } as T;
      case "deleteSave":
        delete state.saves[args["gameId"] as string];
        return { deleted: true } as T;
      case "putKeybinds":
        state.keybinds[args["gameId"] as string] = args["binds"] as Record<string, string[]>;
        return { gameId: args["gameId"], binds: args["binds"] } as T;
      case "deleteKeybinds":
        delete state.keybinds[args["gameId"] as string];
        return { deleted: true } as T;
      case "removeGame":
        delete state.scores[args["gameId"] as string];
        delete state.saves[args["gameId"] as string];
        delete state.keybinds[args["gameId"] as string];
        return {
          gameId: args["gameId"],
          removed: { score: true, save: true, keybinds: true },
        } as T;
      case "setWindowMode":
        state.windowMode = args["windowMode"] as string;
        return { schemaVersion: 1, windowMode: state.windowMode } as T;
      default:
        throw new KernelRpcError(`games/${method}`, "unknown method");
    }
  };
  const client: KernelClient = {
    rpc: rpc as KernelClient["rpc"],
    stream: () => (async function* () {})(),
    events: () => (async function* () {})(),
    status: () => ({
      state: "ready",
      version: "0.6.0",
      dshVersion: "0.4.0",
      latencyMs: 1,
      generation: 1,
    }),
    subscribeStatus: () => () => undefined,
  };
  return { client, state };
}

function makeFs(root = "/data/v6/files") {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>(["/data", "/data/v6", "/data/v6/files"]);
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const parentOf = (p: string): string => {
    const i = p.lastIndexOf("/");
    return i <= 0 ? "" : p.slice(0, i);
  };
  const ensure = (p: string): void => {
    let cur = parentOf(p);
    while (cur !== "") {
      dirs.add(cur);
      cur = parentOf(cur);
    }
  };
  const fs = {
    files,
    dirs,
    async readText(path: string) {
      const d = files.get(path);
      if (d === undefined) throw new Error(`read ${path}`);
      return dec.decode(d);
    },
    async readBytes(path: string) {
      const d = files.get(path);
      if (d === undefined) throw new Error(`read ${path}`);
      return d;
    },
    async writeText(path: string, content: string) {
      ensure(path);
      files.set(path, enc.encode(content));
    },
    async writeBytes(path: string, data: Uint8Array) {
      ensure(path);
      files.set(path, data);
    },
    async list(path: string) {
      if (!dirs.has(path)) throw new Error(`list ${path}`);
      const prefix = `${path}/`;
      const names = new Set<string>();
      for (const f of files.keys())
        if (f.startsWith(prefix)) names.add(f.slice(prefix.length).split("/")[0] ?? "");
      for (const d of dirs)
        if (d.startsWith(prefix)) names.add(d.slice(prefix.length).split("/")[0] ?? "");
      names.delete("");
      return [...names].sort();
    },
    async stat(path: string): Promise<HostFsStat> {
      const isFile = files.has(path);
      const isDir = dirs.has(path);
      return {
        exists: isFile || isDir,
        isFile,
        isDir,
        size: isFile ? (files.get(path)?.length ?? 0) : 0,
        modifiedMs: null,
      };
    },
    async mkdir(path: string) {
      ensure(`${path}/x`);
    },
    async remove(path: string) {
      const prefix = `${path}/`;
      files.delete(path);
      dirs.delete(path);
      for (const f of [...files.keys()]) if (f.startsWith(prefix)) files.delete(f);
      for (const d of [...dirs]) if (d.startsWith(prefix)) dirs.delete(d);
    },
    async rename(from: string, to: string) {
      const d = files.get(from);
      if (d !== undefined) {
        files.delete(from);
        files.set(to, d);
      }
    },
    async dataRoot() {
      return "/data/v6";
    },
    async filesRoot() {
      return root;
    },
  };
  return fs;
}

function seedUserGame(fs: ReturnType<typeof makeFs>, id: string, name: string) {
  const dir = `/data/v6/files/games/${id}`;
  fs.dirs.add("/data/v6/files/games");
  fs.dirs.add(dir);
  fs.files.set(
    `${dir}/manifest.json`,
    new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, id, name, description: "demo" }))
  );
  fs.files.set(`${dir}/game.js`, new TextEncoder().encode("export function mount() {}"));
}

function makeEvents(): PanelEventBus {
  const map = new Map<string, Set<(p: never) => void>>();
  return {
    on(event, handler) {
      const set = map.get(event) ?? new Set();
      set.add(handler as (p: never) => void);
      map.set(event, set);
      return () => {
        set.delete(handler as (p: never) => void);
      };
    },
    off(event, handler) {
      map.get(event)?.delete(handler as (p: never) => void);
    },
    emit(event, payload) {
      for (const h of [...(map.get(event) ?? [])]) (h as (p: unknown) => void)(payload);
    },
  };
}

function makeHost(fs: ReturnType<typeof makeFs>) {
  const openSecondary = vi.fn<(opts: OpenSecondaryOptions) => Promise<void>>(() =>
    Promise.resolve()
  );
  const closeSelf = vi.fn<() => Promise<void>>(() => Promise.resolve());
  const openFile = vi.fn<() => Promise<string>>(() => Promise.resolve(""));
  const host = {
    fs,
    dialog: { openFile },
    window: { openSecondary, closeSelf, setAlwaysOnTop: vi.fn(), setMiniMode: vi.fn() },
  } as unknown as PanelHostApi;
  return { host, openSecondary, closeSelf, openFile };
}

const i18n = {
  t: (key: string, vars?: Record<string, string | number>) => globalT(key, vars),
  locale: "zh-CN" as const,
};

function setup(params = "") {
  const kernel = makeKernel();
  const fs = makeFs();
  const hostFixture = makeHost(fs);
  const navigate = vi.fn();
  const props: PanelProps = {
    panelId: "games",
    params: new URLSearchParams(params),
    navigate,
    host: hostFixture.host,
    kernel: kernel.client,
    i18n,
    events: makeEvents(),
  };
  return { props, kernel, fs, hostFixture, navigate };
}

beforeEach(() => {
  resetLocaleForTests();
  resetShellStoreForTests();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  delete (window as unknown as Record<string, unknown>)["__TAURI_INTERNALS__"];
});

describe("GamesPanel 首页三态", () => {
  it("加载中 → 显示 LoadingState；加载完成后显示内置网格与卡片信息", async () => {
    const { props, kernel } = setup();
    kernel.state.scores["snake"] = { best: 88, plays: 3, updatedAt: 1 };
    render(<GamesPanel {...props} />);
    expect(screen.getByTestId("panel-games")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("games-grid")).toBeTruthy());
    expect(screen.getByTestId("game-card-snake")).toBeTruthy();
    expect(screen.getByTestId("game-best-snake").textContent).toBe("最高 88 · 3 次");
    expect(screen.getByTestId("game-best-g2048").textContent).toBe("");
    expect(screen.getByTestId("game-best-minesweeper").textContent).toBe("尚未游玩");
    expect(screen.getByTestId("games-user-empty")).toBeTruthy();
  });

  it("内核失败（降级）：显示 degraded 横幅但游戏仍可玩、可本地记分", async () => {
    const { props, kernel } = setup();
    kernel.state.fail = true;
    render(<GamesPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("games-degraded")).toBeTruthy());
    expect(screen.getByTestId("games-degraded").textContent).toContain("内核暂不可用");
    // 仍可开局并记分（内存模式）
    fireEvent.click(screen.getByTestId("game-play-snake"));
    expect(screen.getByTestId("game-shell")).toBeTruthy();
    fireEvent.click(screen.getByTestId("probe-score"));
    expect(screen.getByTestId("probe-best").textContent).toBe("42");
    expect(screen.getByTestId("game-best").textContent).toContain("42");
  });

  it("降级后恢复：点重试重新拉取内核数据，横幅消失", async () => {
    const { props, kernel } = setup();
    kernel.state.fail = true;
    render(<GamesPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("games-degraded")).toBeTruthy());

    kernel.state.fail = false;
    kernel.state.scores["snake"] = { best: 300, plays: 9, updatedAt: 1 };
    fireEvent.click(screen.getByTestId("games-retry"));
    await waitFor(() => expect(screen.queryByTestId("games-degraded")).toBeNull());
    expect(screen.getByTestId("game-best-snake").textContent).toBe("最高 300 · 9 次");
  });
});

describe("GamesPanel 搜索 / 分类 / 开局", () => {
  it("搜索按名称过滤；分类按钮只留该分类；无匹配显示空态", async () => {
    const { props } = setup();
    render(<GamesPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("games-grid")).toBeTruthy());
    const search = screen.getByPlaceholderText("搜索小游戏…");
    fireEvent.change(search, { target: { value: "2048" } });
    expect(screen.queryByTestId("game-card-snake")).toBeNull();
    expect(screen.getByTestId("game-card-g2048")).toBeTruthy();

    fireEvent.change(search, { target: { value: "no-such-game" } });
    expect(screen.getByTestId("games-no-match")).toBeTruthy();

    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(screen.getByTestId("games-filter-puzzle"));
    expect(screen.getByTestId("game-card-g2048")).toBeTruthy();
    expect(screen.getByTestId("game-card-minesweeper")).toBeTruthy();
    expect(screen.queryByTestId("game-card-snake")).toBeNull();
    fireEvent.click(screen.getByTestId("games-filter-all"));
    expect(screen.getByTestId("game-card-snake")).toBeTruthy();
  });

  it("应用内开局：GameShell 渲染游戏；新纪录写内核并提示；同分不提示；返回回列表", async () => {
    const { props, kernel } = setup();
    render(<GamesPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("games-grid")).toBeTruthy());
    fireEvent.click(screen.getByTestId("game-play-snake"));
    expect(screen.getByTestId("game-shell").getAttribute("data-game-shell")).toBe("snake");
    expect(screen.getByTestId("game-title").textContent).toBe("贪吃蛇");

    fireEvent.click(screen.getByTestId("probe-score"));
    expect(screen.getByTestId("game-best").textContent).toContain("42");
    await waitFor(() => expect(kernel.state.scores["snake"]?.best).toBe(42));
    const toasts = useShellStore.getState().toasts;
    expect(toasts.some((x) => x.kind === "success" && x.message.includes("新纪录 42"))).toBe(true);

    fireEvent.click(screen.getByTestId("probe-bad-score"));
    expect(useShellStore.getState().toasts.filter((x) => x.kind === "success")).toHaveLength(1);

    fireEvent.click(screen.getByTestId("game-back"));
    expect(screen.queryByTestId("game-shell")).toBeNull();
    expect(screen.getByTestId("game-best-snake").textContent).toBe("最高 42 · 2 次");
  });

  it("独立窗口模式：切换后写内核 setWindowMode；点开始调用 host.window.openSecondary，不内联开局", async () => {
    const { props, kernel, hostFixture } = setup();
    render(<GamesPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("games-grid")).toBeTruthy());
    fireEvent.change(screen.getByTestId("games-window-mode"), { target: { value: "window" } });
    await waitFor(() => expect(kernel.state.windowMode).toBe("window"));

    fireEvent.click(screen.getByTestId("game-play-snake"));
    await waitFor(() => expect(hostFixture.openSecondary).toHaveBeenCalledTimes(1));
    expect(hostFixture.openSecondary).toHaveBeenCalledWith({
      label: "game-snake",
      hash: "#/games?play=snake&standalone=1",
      width: 960,
      height: 720,
      title: "贪吃蛇 · My Chat",
    });
    expect(screen.queryByTestId("game-shell")).toBeNull();
  });

  it("独立窗口模式由内核 getGlobal.windowMode 决定（window 时直接开窗）", async () => {
    const { props, kernel, hostFixture } = setup();
    kernel.state.windowMode = "window";
    render(<GamesPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("games-grid")).toBeTruthy());
    expect((screen.getByTestId("games-window-mode") as HTMLSelectElement).value).toBe("window");
    fireEvent.click(screen.getByTestId("game-play-g2048"));
    await waitFor(() => expect(hostFixture.openSecondary).toHaveBeenCalledTimes(1));
    expect(hostFixture.openSecondary.mock.calls[0]?.[0].label).toBe("game-g2048");
  });
});

describe("GamesPanel 独立窗口路由 #/games?play=&standalone=1", () => {
  it("standalone=1 + play=snake：直接进入 GameShell（独立形态）；在 game-* 窗口里返回 → closeSelf", async () => {
    (window as unknown as Record<string, unknown>)["__TAURI_INTERNALS__"] = {
      metadata: { currentWindow: { label: "game-snake" } },
    };
    const { props, hostFixture } = setup("play=snake&standalone=1");
    render(<GamesPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("game-shell")).toBeTruthy());
    expect(screen.getByTestId("game-shell").getAttribute("data-standalone")).toBe("true");
    expect(screen.queryByTestId("panel-games")).toBeNull();
    fireEvent.click(screen.getByTestId("game-back"));
    await waitFor(() => expect(hostFixture.closeSelf).toHaveBeenCalledTimes(1));
    expect(hostFixture.closeSelf).toHaveBeenCalledTimes(1);
  });

  it("standalone=1 在主窗口（非 game-* label）返回 → navigate('#/games')，不关主窗口", async () => {
    const { props, hostFixture, navigate } = setup("play=snake&standalone=1");
    render(<GamesPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("game-shell")).toBeTruthy());
    fireEvent.click(screen.getByTestId("game-back"));
    expect(navigate).toHaveBeenCalledWith("#/games", { replace: true });
    expect(hostFixture.closeSelf).not.toHaveBeenCalled();
  });

  it("standalone=1 未知 id：显示找不到要游玩的游戏", async () => {
    const { props } = setup("play=ghost&standalone=1");
    render(<GamesPanel {...props} />);
    await waitFor(() =>
      expect(screen.getByTestId("standalone-missing").textContent).toContain(
        "找不到要游玩的游戏：ghost"
      )
    );
  });

  it("主窗口 #/games?play=g2048（无 standalone）：直接进入该游戏；退出后清 play 参数", async () => {
    const { props, navigate } = setup("play=g2048");
    render(<GamesPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("game-shell")).toBeTruthy());
    expect(screen.getByTestId("game-shell").getAttribute("data-game-shell")).toBe("g2048");
    fireEvent.click(screen.getByTestId("game-back"));
    expect(navigate).toHaveBeenCalledWith("#/games", { replace: true });
    expect(screen.getByTestId("panel-games")).toBeTruthy();
  });
});

describe("GamesPanel 用户游戏：扫描 / 导出 / 删除 / 导入", () => {
  it("扫描出用户游戏并显示；坏目录进 games-user-errors 不崩", async () => {
    const { props, fs } = setup();
    seedUserGame(fs, "my-game", "My Game");
    fs.dirs.add("/data/v6/files/games/broken");
    fs.files.set("/data/v6/files/games/broken/manifest.json", new TextEncoder().encode("{oops"));
    render(<GamesPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("user-game-my-game")).toBeTruthy());
    expect(screen.getByTestId("games-user-errors").textContent).toContain("broken");
    expect(screen.getByTestId("games-user-errors").textContent).toContain("部分自定义游戏加载失败");
  });

  it("导出用户游戏：写 <filesRoot>/exports/<id>.mychat-game 并 toast 成功", async () => {
    const { props, fs } = setup();
    seedUserGame(fs, "my-game", "My Game");
    render(<GamesPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("user-game-export-my-game")).toBeTruthy());
    fireEvent.click(screen.getByTestId("user-game-export-my-game"));
    await waitFor(
      () =>
        expect(useShellStore.getState().toasts.some((x) => x.message.includes("已导出到"))).toBe(
          true
        ),
      { timeout: 3000 }
    );
    expect(fs.files.has("/data/v6/files/exports/my-game.mychat-game")).toBe(true);
  });

  it("删除用户游戏：确认后删目录 + games/removeGame 清数据 + 列表移除；取消则不动", async () => {
    const { props, fs, kernel } = setup();
    seedUserGame(fs, "my-game", "My Game");
    kernel.state.scores["my-game"] = { best: 3, plays: 1, updatedAt: 1 };
    render(<GamesPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("user-game-delete-my-game")).toBeTruthy());

    // 取消
    fireEvent.click(screen.getByTestId("user-game-delete-my-game"));
    await waitFor(() => expect(useShellStore.getState().confirm).not.toBeNull());
    useShellStore.getState().resolveConfirm(false);
    await waitFor(() => expect(useShellStore.getState().confirm).toBeNull());
    expect(fs.dirs.has("/data/v6/files/games/my-game")).toBe(true);

    // 确认
    fireEvent.click(screen.getByTestId("user-game-delete-my-game"));
    await waitFor(() => expect(useShellStore.getState().confirm?.title).toBe("删除自定义游戏"));
    useShellStore.getState().resolveConfirm(true);
    await waitFor(() => expect(screen.queryByTestId("user-game-my-game")).toBeNull());
    expect(fs.dirs.has("/data/v6/files/games/my-game")).toBe(false);
    expect(
      kernel.state.calls.some((c) => c.method === "removeGame" && c.args["gameId"] === "my-game")
    ).toBe(true);
    await waitFor(() =>
      expect(
        useShellStore.getState().toasts.some((x) => x.message.includes("已删除「My Game」"))
      ).toBe(true)
    );
  });

  it("导入 .mychat-game：选文件 → 解压落盘 → 列表出现；坏包 toast 错误", async () => {
    const { props, fs, hostFixture } = setup();
    const zip = await zipFiles([
      {
        name: "manifest.json",
        data: new TextEncoder().encode(
          JSON.stringify({ schemaVersion: 1, id: "zipped", name: "Zipped" })
        ),
      },
      { name: "game.js", data: new TextEncoder().encode("export function mount() {}") },
    ]);
    fs.files.set("/picked/zipped.mychat-game", zip);
    fs.files.set("/picked/bad.mychat-game", new TextEncoder().encode("not a zip"));
    render(<GamesPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("games-import")).toBeTruthy());

    hostFixture.openFile.mockResolvedValueOnce("/picked/zipped.mychat-game");
    fireEvent.click(screen.getByTestId("games-import"));
    await waitFor(() => expect(screen.getByTestId("user-game-zipped")).toBeTruthy());
    expect(
      useShellStore.getState().toasts.some((x) => x.message.includes("已导入「zipped」"))
    ).toBe(true);

    hostFixture.openFile.mockResolvedValueOnce("/picked/bad.mychat-game");
    // 确定性前置：等第一次导入收尾、导入按钮脱离 disabled（setImporting(false) 已提交渲染）再点击；
    // 否则第二次点击可能落在 store 更新已提交、importing 仍为 true 的窗口里被 disabled 吞掉。
    await waitFor(() =>
      expect((screen.getByTestId("games-import") as HTMLButtonElement).disabled).toBe(false)
    );
    fireEvent.click(screen.getByTestId("games-import"));
    await waitFor(
      () =>
        expect(
          useShellStore
            .getState()
            .toasts.some((x) => x.kind === "error" && x.message.includes("导入失败"))
        ).toBe(true),
      { timeout: 3000 }
    );
  });

  it("导入时用户取消选文件（返回空串）→ 不导入、不提示", async () => {
    const { props, hostFixture } = setup();
    hostFixture.openFile.mockResolvedValueOnce("");
    render(<GamesPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("games-grid")).toBeTruthy());
    const before = useShellStore.getState().toasts.length;
    fireEvent.click(screen.getByTestId("games-import"));
    await waitFor(() => expect(hostFixture.openFile).toHaveBeenCalledTimes(1));
    expect(useShellStore.getState().toasts.length).toBe(before);
  });
});

describe("GamesPanel i18n", () => {
  it("v6/games 分片回退：zh 默认、en 切英文；旧 games.* key 走全局 i18n", async () => {
    setLocale("en");
    const { props, kernel } = setup();
    kernel.state.fail = true;
    const enI18n = {
      t: (key: string, vars?: Record<string, string | number>) => globalT(key, vars),
      locale: "en" as const,
    };
    const { unmount } = render(<GamesPanel {...props} i18n={enI18n} />);
    await waitFor(() => expect(screen.getByTestId("games-degraded")).toBeTruthy());
    const banner = screen.getByTestId("games-degraded");
    expect(within(banner).getByText(/Kernel unavailable/)).toBeTruthy();
    expect(screen.getByText("Games")).toBeTruthy();
    unmount();

    resetLocaleForTests();
    const second = setup();
    second.kernel.state.fail = true;
    render(<GamesPanel {...second.props} />);
    await waitFor(() => expect(screen.getByTestId("games-degraded")).toBeTruthy());
    expect(screen.getByTestId("games-degraded").textContent).toContain("内核暂不可用");
  });
});

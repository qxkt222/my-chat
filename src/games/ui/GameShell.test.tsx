// @vitest-environment jsdom
// games/ui/GameShell.test.tsx — 游戏外壳（契约 §8.3；0.6.0 W7-B：服务面经 props 注入，不再依赖全局 store）

import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { GameShell } from "./GameShell";
import { createFakeShellServices } from "./test-services";
import type {
  GameApi,
  GameEntry,
  GameMeta,
  GameProps,
  UserGameEntry,
  UserGameManifest,
} from "@/games/types";

function FakeGame({ api, best }: GameProps) {
  const [count, setCount] = useState(0);
  const loaded = api.loadState<{ n: number }>();
  return (
    <div
      data-game="fake"
      onKeyDown={(e) => {
        if (e.key === "x") setCount((c) => c + 1);
      }}
    >
      <span data-testid="fake-count">{count}</span>
      <span data-testid="fake-best">{best}</span>
      <span data-testid="fake-loaded">{loaded ? String(loaded.n) : "none"}</span>
      <span data-testid="fake-action-w">{api.actionOf("w") ?? "none"}</span>
      <span data-testid="fake-action-arrow">{api.actionOf("ArrowUp") ?? "none"}</span>
      <span data-testid="fake-keys-up">{api.keyList("up").join(",")}</span>
      <button type="button" data-testid="fake-inc" onClick={() => setCount((c) => c + 1)}>
        inc
      </button>
      <button type="button" data-testid="fake-score" onClick={() => api.recordScore(42)}>
        score
      </button>
      <button type="button" data-testid="fake-save" onClick={() => api.saveState({ n: 7 })}>
        save
      </button>
      <button type="button" data-testid="fake-clear" onClick={() => api.clearSave()}>
        clear
      </button>
      <button type="button" data-testid="fake-exit" onClick={() => api.exit()}>
        exit
      </button>
    </div>
  );
}

const META: GameMeta = {
  id: "fake",
  titleKey: "games.fake.title",
  descKey: "games.fake.desc",
  category: "arcade",
  controls: { up: ["ArrowUp"], pause: ["p"], restart: ["r"] },
  hasScore: true,
  hasSave: true,
  order: 1,
  width: 0,
  height: 0,
  source: "builtin",
};
const ENTRY: GameEntry = { meta: META, Component: FakeGame };

afterEach(() => {
  cleanup();
});

describe("GameShell", () => {
  it("顶栏显示返回 / 标题 / 最高分 / 重开 / 键位；返回调用 onExit", () => {
    const onExit = vi.fn();
    const services = createFakeShellServices();
    render(<GameShell entry={ENTRY} onExit={onExit} services={services} />);
    expect(screen.getByTestId("game-title").textContent).toBe("games.fake.title");
    expect(screen.getByTestId("game-best").textContent).toBe("games.best 0");
    expect(screen.getByTestId("game-restart")).toBeTruthy();
    expect(screen.getByTestId("game-keymap-toggle")).toBeTruthy();
    expect(document.querySelector('[data-game="fake"]')).not.toBeNull();

    fireEvent.click(screen.getByTestId("game-back"));
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it("重开通过 key 重挂载游戏组件（内部状态清零）", () => {
    const services = createFakeShellServices();
    render(<GameShell entry={ENTRY} onExit={vi.fn()} services={services} />);
    fireEvent.click(screen.getByTestId("fake-inc"));
    fireEvent.click(screen.getByTestId("fake-inc"));
    expect(screen.getByTestId("fake-count").textContent).toBe("2");
    fireEvent.click(screen.getByTestId("game-restart"));
    expect(screen.getByTestId("fake-count").textContent).toBe("0");
  });

  it("recordScore 写服务面、新纪录 toast 一次并刷新最高分", () => {
    const services = createFakeShellServices();
    render(<GameShell entry={ENTRY} onExit={vi.fn()} services={services} />);
    fireEvent.click(screen.getByTestId("fake-score"));
    expect(services.scores["fake"]?.best).toBe(42);
    expect(services.toastMock).toHaveBeenCalledTimes(1);
    expect(services.toastMock).toHaveBeenCalledWith("success", 'games.newRecord:{"score":42}');
    expect(screen.getByTestId("fake-best").textContent).toBe("42");
    expect(screen.getByTestId("game-best").textContent).toContain("42");

    // 同分不算新纪录，不再 toast
    fireEvent.click(screen.getByTestId("fake-score"));
    expect(services.toastMock).toHaveBeenCalledTimes(1);
  });

  it("saveState / loadState / clearSave 走服务面，重挂载后可恢复", () => {
    const services = createFakeShellServices();
    render(<GameShell entry={ENTRY} onExit={vi.fn()} services={services} />);
    fireEvent.click(screen.getByTestId("fake-save"));
    expect(services.saves["fake"]).toEqual({ n: 7 });
    fireEvent.click(screen.getByTestId("game-restart"));
    expect(screen.getByTestId("fake-loaded").textContent).toBe("7");

    fireEvent.click(screen.getByTestId("fake-clear"));
    expect(services.saves["fake"]).toBeUndefined();
    fireEvent.click(screen.getByTestId("game-restart"));
    expect(screen.getByTestId("fake-loaded").textContent).toBe("none");
  });

  it("actionOf / keyList 使用合并后的键位（用户覆盖生效）", () => {
    const services = createFakeShellServices();
    services.setKeybind("fake", "up", ["w"]);
    render(<GameShell entry={ENTRY} onExit={vi.fn()} services={services} />);
    expect(screen.getByTestId("fake-action-w").textContent).toBe("up");
    expect(screen.getByTestId("fake-action-arrow").textContent).toBe("none");
    expect(screen.getByTestId("fake-keys-up").textContent).toBe("w");
  });

  it("键位编辑器浮层开关不卸载游戏", () => {
    const services = createFakeShellServices();
    render(<GameShell entry={ENTRY} onExit={vi.fn()} services={services} />);
    fireEvent.click(screen.getByTestId("fake-inc"));
    expect(screen.getByTestId("fake-count").textContent).toBe("1");

    fireEvent.click(screen.getByTestId("game-keymap-toggle"));
    expect(screen.getByTestId("keymap-editor")).toBeTruthy();
    expect(screen.getByTestId("fake-count").textContent).toBe("1");

    fireEvent.click(screen.getByTestId("keymap-done"));
    expect(screen.queryByTestId("keymap-editor")).toBeNull();
    expect(screen.getByTestId("fake-count").textContent).toBe("1");
  });

  it("键位编辑器打开时游戏区域收不到按键；关闭后恢复", () => {
    const services = createFakeShellServices();
    render(<GameShell entry={ENTRY} onExit={vi.fn()} services={services} />);
    const game = document.querySelector('[data-game="fake"]') as Element;
    fireEvent.keyDown(game, { key: "x" });
    expect(screen.getByTestId("fake-count").textContent).toBe("1");

    fireEvent.click(screen.getByTestId("game-keymap-toggle"));
    fireEvent.keyDown(game, { key: "x" });
    expect(screen.getByTestId("fake-count").textContent).toBe("1");

    fireEvent.click(screen.getByTestId("keymap-done"));
    fireEvent.keyDown(game, { key: "x" });
    expect(screen.getByTestId("fake-count").textContent).toBe("2");
  });

  it("api.exit 等于 onExit；standalone 透传到 data-standalone", () => {
    const onExit = vi.fn();
    const services = createFakeShellServices();
    render(<GameShell entry={ENTRY} onExit={onExit} standalone services={services} />);
    fireEvent.click(screen.getByTestId("fake-exit"));
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("game-shell").getAttribute("data-standalone")).toBe("true");
  });
});

describe("GameShell 用户游戏 api 稳定性（P2-2）", () => {
  function makeUserEntry(): GameEntry {
    const manifest: UserGameManifest = {
      schemaVersion: 1,
      id: "ugame",
      name: "User Game",
      description: "",
      entry: "game.js",
    };
    const meta: GameMeta = {
      id: "ugame",
      titleKey: "User Game",
      descKey: "",
      category: "casual",
      controls: { up: ["ArrowUp"] },
      hasScore: true,
      hasSave: true,
      order: 1000,
      width: 0,
      height: 0,
      source: "user",
    };
    const user: UserGameEntry = {
      meta,
      dir: "/app/games/ugame",
      entryPath: "/app/games/ugame/game.js",
      manifest,
    };
    return { meta, user };
  }

  function setupMount() {
    const services = createFakeShellServices();
    const captured: { api: GameApi | null } = { api: null };
    const destroy = vi.fn();
    const mount = vi.fn((_container: HTMLElement, api: GameApi) => {
      captured.api = api;
      return destroy;
    });
    services.loadUserModuleMock.mockResolvedValue({ mount });
    return { services, mount, destroy, captured };
  }

  function apiOf(captured: { api: GameApi | null }): GameApi {
    if (captured.api === null) throw new Error("用户游戏尚未 mount");
    return captured.api;
  }

  it("父组件重渲染/新内联 onExit、计分、改键均不销毁重挂载", async () => {
    const { services, mount, destroy, captured } = setupMount();
    const entry = makeUserEntry();

    const { rerender } = render(<GameShell entry={entry} onExit={() => {}} services={services} />);
    await waitFor(() => expect(mount).toHaveBeenCalledTimes(1));
    expect(services.loadUserModuleMock).toHaveBeenCalledWith("/app/games/ugame/game.js");
    expect(services.loadUserModuleMock).toHaveBeenCalledTimes(1);

    // 父组件重渲染（模拟面板因 scores 等 state 重渲染）并传新的内联 onExit
    rerender(<GameShell entry={entry} onExit={() => {}} services={services} />);
    rerender(<GameShell entry={entry} onExit={() => {}} services={services} />);
    expect(mount).toHaveBeenCalledTimes(1);
    expect(destroy).not.toHaveBeenCalled();

    // 计分：best 更新导致 GameShell 重渲染，api 引用不变 → 不重挂载
    act(() => {
      expect(apiOf(captured).recordScore(10)).toBe(true);
    });
    expect(screen.getByTestId("game-best").textContent).toContain("10");
    expect(mount).toHaveBeenCalledTimes(1);
    expect(destroy).not.toHaveBeenCalled();
    expect(services.loadUserModuleMock).toHaveBeenCalledTimes(1);

    // 改键：actionOf/keyList 实时读服务面新键位，api 引用不变 → 不重挂载
    act(() => {
      services.setKeybind("ugame", "up", ["w"]);
    });
    expect(apiOf(captured).actionOf("w")).toBe("up");
    expect(apiOf(captured).actionOf("ArrowUp")).toBeNull();
    expect(apiOf(captured).keyList("up")).toEqual(["w"]);
    expect(mount).toHaveBeenCalledTimes(1);
    expect(destroy).not.toHaveBeenCalled();
    expect(services.loadUserModuleMock).toHaveBeenCalledTimes(1);
  });

  it("api.exit 始终调用最新的 onExit（父组件换 onExit 后不陈旧）", async () => {
    const { services, mount, destroy, captured } = setupMount();
    const entry = makeUserEntry();
    const first = vi.fn();
    const second = vi.fn();

    const { rerender } = render(<GameShell entry={entry} onExit={first} services={services} />);
    await waitFor(() => expect(mount).toHaveBeenCalledTimes(1));

    rerender(<GameShell entry={entry} onExit={second} services={services} />);
    act(() => {
      apiOf(captured).exit();
    });

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(destroy).not.toHaveBeenCalled();
  });
});

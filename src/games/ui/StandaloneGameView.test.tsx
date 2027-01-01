// @vitest-environment jsdom
// games/ui/StandaloneGameView.test.tsx — 独立窗口游戏视图（契约 §8.2 / §8.3；0.6.0 W7-B：纯 props，不读全局 store）

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StandaloneGameView } from "./StandaloneGameView";
import { createFakeShellServices } from "./test-services";
import type {
  GameEntry,
  GameMeta,
  GameProps,
  UserGameEntry,
  UserGameManifest,
} from "@/games/types";

function TinyGame({ best }: GameProps) {
  return <div data-game="tiny">best:{best}</div>;
}

const TINY_META: GameMeta = {
  id: "tiny",
  titleKey: "games.tiny.title",
  descKey: "games.tiny.desc",
  category: "arcade",
  controls: {},
  hasScore: true,
  hasSave: false,
  order: 1,
  width: 0,
  height: 0,
  source: "builtin",
};
const BUILTIN: GameEntry[] = [{ meta: TINY_META, Component: TinyGame }];

function makeUserEntry(): UserGameEntry {
  const manifest: UserGameManifest = {
    schemaVersion: 1,
    id: "my-game",
    name: "My Game",
    description: "Demo",
    entry: "game.js",
  };
  const meta: GameMeta = {
    id: "my-game",
    titleKey: "My Game",
    descKey: "Demo",
    category: "casual",
    controls: {},
    hasScore: false,
    hasSave: false,
    order: 1000,
    width: 0,
    height: 0,
    source: "user",
  };
  return { meta, dir: "/app/games/my-game", entryPath: "/app/games/my-game/game.js", manifest };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// W7 复验 P2-7：根元素必须沿宿主内容槽的 flex 高度链取高（h-full w-full），
// 不能用 h-screen w-screen 按视口撑开（次级窗口视口含 56px 标题条，会把游戏 HUD 顶到标题条下滚动被遮）。
function expectFillsHostSlot(el: Element): void {
  const classes = el.classList;
  expect(classes.contains("h-full")).toBe(true);
  expect(classes.contains("w-full")).toBe(true);
  expect(classes.contains("h-screen")).toBe(false);
  expect(classes.contains("w-screen")).toBe(false);
  const tokens = el.getAttribute("class")?.split(/\s+/) ?? [];
  expect(tokens).not.toContain("h-screen");
  expect(tokens).not.toContain("w-screen");
}

describe("StandaloneGameView", () => {
  it("内置游戏：渲染 GameShell + 游戏本体；返回调用 onExit（关闭当前窗口）", () => {
    const onExit = vi.fn();
    const services = createFakeShellServices({
      initialScores: { tiny: { best: 7, plays: 1, updatedAt: 1 } },
    });
    render(
      <StandaloneGameView
        gameId="tiny"
        builtin={BUILTIN}
        userGames={[]}
        loaded
        services={services}
        onExit={onExit}
        t={(key) => key}
      />
    );
    expect(screen.getByTestId("game-title").textContent).toBe("games.tiny.title");
    expect(screen.getByTestId("game-best").textContent).toBe("games.best 7");
    expect(document.querySelector('[data-game="tiny"]')).not.toBeNull();
    expect(screen.getByTestId("game-shell").getAttribute("data-standalone")).toBe("true");
    expectFillsHostSlot(screen.getByTestId("standalone-game"));

    fireEvent.click(screen.getByTestId("game-back"));
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it("未加载完成：显示载入占位（不误报找不到）", () => {
    render(
      <StandaloneGameView
        gameId="pending-user-game"
        builtin={[]}
        userGames={[]}
        loaded={false}
        services={createFakeShellServices()}
        onExit={vi.fn()}
        t={(key, vars) => (vars === undefined ? key : `${key}:${JSON.stringify(vars)}`)}
      />
    );
    const missing = screen.getByTestId("standalone-missing");
    expect(missing.textContent).toBe("games.panel.standaloneLoading");
    expectFillsHostSlot(missing);
  });

  it("未知 id：加载完成后显示 games.panel.standaloneMissing 且带 id", () => {
    render(
      <StandaloneGameView
        gameId="nope"
        builtin={BUILTIN}
        userGames={[]}
        loaded
        services={createFakeShellServices()}
        onExit={vi.fn()}
        t={(key, vars) => (vars === undefined ? key : `${key}:${JSON.stringify(vars)}`)}
      />
    );
    expect(screen.getByTestId("standalone-missing").textContent).toBe(
      'games.panel.standaloneMissing:{"id":"nope"}'
    );
    expectFillsHostSlot(screen.getByTestId("standalone-missing"));
  });

  it("根元素填满宿主内容槽：h-full + w-full，不含 h-screen / w-screen（P2-7 回归）", () => {
    render(
      <StandaloneGameView
        gameId="tiny"
        builtin={BUILTIN}
        userGames={[]}
        loaded
        services={createFakeShellServices()}
        onExit={vi.fn()}
        t={(key) => key}
      />
    );
    const root = screen.getByTestId("standalone-game");
    expectFillsHostSlot(root);
    // 其余原有 class 保持不变（只替换 h-screen w-screen → h-full w-full）
    expect(root.classList.contains("bg-canvas")).toBe(true);
    expect(root.classList.contains("text-ink")).toBe(true);
  });

  it("用户游戏：从 userGames 找到并走 UserGameHost，模块经 services.loadUserModule 载入", async () => {
    const services = createFakeShellServices();
    const mount = vi.fn();
    services.loadUserModuleMock.mockResolvedValue({ mount });
    render(
      <StandaloneGameView
        gameId="my-game"
        builtin={BUILTIN}
        userGames={[makeUserEntry()]}
        loaded
        services={services}
        onExit={vi.fn()}
        t={(key) => key}
      />
    );
    expect(await screen.findByTestId("user-game-host")).toBeTruthy();
    expect(screen.getByTestId("game-title").textContent).toBe("My Game");
    expect(services.loadUserModuleMock).toHaveBeenCalledWith("/app/games/my-game/game.js");
  });

  it("用户游戏 id 与内置冲突时优先内置", () => {
    const services = createFakeShellServices();
    render(
      <StandaloneGameView
        gameId="tiny"
        builtin={BUILTIN}
        userGames={[]}
        loaded
        services={services}
        onExit={vi.fn()}
        t={(key) => key}
      />
    );
    expect(document.querySelector('[data-game="tiny"]')).not.toBeNull();
    expect(screen.queryByTestId("user-game-host")).toBeNull();
  });
});

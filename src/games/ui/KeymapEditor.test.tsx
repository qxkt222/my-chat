// @vitest-environment jsdom
// games/ui/KeymapEditor.test.tsx — 键位映射编辑（契约 §4 / §8.3）

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/lib/i18n", () => ({
  useT: () => (key: string) => key,
}));

import { KeymapEditor } from "./KeymapEditor";
import { __resetGamesStoreForTests, useGamesStore } from "@/stores/useGamesStore";
import type { GameMeta } from "@/games/types";

const META: GameMeta = {
  id: "demo",
  titleKey: "games.demo.title",
  descKey: "games.demo.desc",
  category: "arcade",
  controls: { up: ["ArrowUp"], pause: ["Space", "p"] },
  hasScore: true,
  hasSave: false,
  order: 1,
  width: 0,
  height: 0,
  source: "builtin",
};

beforeEach(() => {
  localStorage.clear();
  __resetGamesStoreForTests();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("KeymapEditor", () => {
  it("列出动作与当前有效键位（默认键位展示为标签）", () => {
    render(<KeymapEditor meta={META} gameId="demo" onClose={vi.fn()} />);
    expect(screen.getByText("games.keymapTitle")).toBeTruthy();
    expect(screen.getByText("games.keymapHint")).toBeTruthy();
    expect(screen.getByText("games.action.up")).toBeTruthy();
    expect(screen.getByTestId("keys-up").textContent).toBe("↑");
    expect(screen.getByTestId("keys-pause").textContent).toBe("Space / p");
    expect(screen.getByTestId("rebind-up")).toBeTruthy();
    expect(screen.getByTestId("keymap-reset")).toBeTruthy();
    expect(screen.getByTestId("keymap-done")).toBeTruthy();
  });

  it("点改键进入录制，下一次 keydown 即写入 store 并结束录制", () => {
    render(<KeymapEditor meta={META} gameId="demo" onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId("rebind-up"));
    expect(screen.getByTestId("recording-up").textContent).toBe("games.keymapPress");

    fireEvent.keyDown(window, { key: "W" });
    expect(useGamesStore.getState().keybinds.demo?.up).toEqual(["w"]);
    expect(screen.queryByTestId("recording-up")).toBeNull();
    expect(screen.getByTestId("keys-up").textContent).toBe("w");
  });

  it("纯修饰键被忽略；Esc 取消录制不改键位", () => {
    render(<KeymapEditor meta={META} gameId="demo" onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId("rebind-pause"));
    fireEvent.keyDown(window, { key: "Shift" });
    fireEvent.keyDown(window, { key: "Control" });
    expect(screen.getByTestId("recording-pause")).toBeTruthy();
    expect(useGamesStore.getState().keybinds.demo).toBeUndefined();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("recording-pause")).toBeNull();
    expect(useGamesStore.getState().keybinds.demo).toBeUndefined();
    expect(screen.getByTestId("keys-pause").textContent).toBe("Space / p");
  });

  it("录制时按键被 window 捕获并 stopImmediatePropagation，游戏容器收不到", () => {
    const gameKey = vi.fn();
    render(
      <div data-testid="game-area" onKeyDown={gameKey}>
        <KeymapEditor meta={META} gameId="demo" onClose={vi.fn()} />
      </div>
    );
    fireEvent.click(screen.getByTestId("rebind-up"));
    fireEvent.keyDown(screen.getByTestId("game-area"), { key: "k" });
    expect(gameKey).not.toHaveBeenCalled();
    expect(useGamesStore.getState().keybinds.demo?.up).toEqual(["k"]);
  });

  it("恢复默认清空覆盖；完成按钮调用 onClose", () => {
    useGamesStore.getState().setKeybind("demo", "up", ["w"]);
    const onClose = vi.fn();
    render(<KeymapEditor meta={META} gameId="demo" onClose={onClose} />);
    expect(screen.getByTestId("keys-up").textContent).toBe("w");

    fireEvent.click(screen.getByTestId("keymap-reset"));
    expect(useGamesStore.getState().keybinds.demo).toBeUndefined();
    expect(screen.getByTestId("keys-up").textContent).toBe("↑");

    fireEvent.click(screen.getByTestId("keymap-done"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

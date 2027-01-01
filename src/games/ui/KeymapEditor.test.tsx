// @vitest-environment jsdom
// games/ui/KeymapEditor.test.tsx — 键位映射编辑（契约 §4 / §8.3；0.6.0 W7-B：服务面注入）

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { KeymapEditor } from "./KeymapEditor";
import { createFakeShellServices } from "./test-services";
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("KeymapEditor", () => {
  it("列出动作与当前有效键位（默认键位展示为标签）", () => {
    const services = createFakeShellServices();
    render(<KeymapEditor meta={META} gameId="demo" services={services} onClose={vi.fn()} />);
    expect(screen.getByText("games.keymapTitle")).toBeTruthy();
    expect(screen.getByText("games.keymapHint")).toBeTruthy();
    expect(screen.getByText("games.action.up")).toBeTruthy();
    expect(screen.getByTestId("keys-up").textContent).toBe("↑");
    expect(screen.getByTestId("keys-pause").textContent).toBe("Space / p");
    expect(screen.getByTestId("rebind-up")).toBeTruthy();
    expect(screen.getByTestId("keymap-reset")).toBeTruthy();
    expect(screen.getByTestId("keymap-done")).toBeTruthy();
  });

  it("点改键进入录制，下一次 keydown 即写入服务面并结束录制", () => {
    const services = createFakeShellServices();
    render(<KeymapEditor meta={META} gameId="demo" services={services} onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId("rebind-up"));
    expect(screen.getByTestId("recording-up").textContent).toBe("games.keymapPress");

    fireEvent.keyDown(window, { key: "W" });
    expect(services.keybinds["demo"]?.["up"]).toEqual(["w"]);
    expect(screen.queryByTestId("recording-up")).toBeNull();
    expect(screen.getByTestId("keys-up").textContent).toBe("w");
  });

  it("纯修饰键被忽略；Esc 取消录制不改键位", () => {
    const services = createFakeShellServices();
    render(<KeymapEditor meta={META} gameId="demo" services={services} onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId("rebind-pause"));
    fireEvent.keyDown(window, { key: "Shift" });
    fireEvent.keyDown(window, { key: "Control" });
    expect(screen.getByTestId("recording-pause")).toBeTruthy();
    expect(services.keybinds["demo"]).toBeUndefined();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("recording-pause")).toBeNull();
    expect(services.keybinds["demo"]).toBeUndefined();
    expect(screen.getByTestId("keys-pause").textContent).toBe("Space / p");
  });

  it("录制时按键被 window 捕获并 stopImmediatePropagation，游戏容器收不到", () => {
    const services = createFakeShellServices();
    const gameKey = vi.fn();
    render(
      <div data-testid="game-area" onKeyDown={gameKey}>
        <KeymapEditor meta={META} gameId="demo" services={services} onClose={vi.fn()} />
      </div>
    );
    fireEvent.click(screen.getByTestId("rebind-up"));
    fireEvent.keyDown(screen.getByTestId("game-area"), { key: "k" });
    expect(gameKey).not.toHaveBeenCalled();
    expect(services.keybinds["demo"]?.["up"]).toEqual(["k"]);
  });

  it("恢复默认清空覆盖；完成按钮调用 onClose", () => {
    const services = createFakeShellServices();
    services.setKeybind("demo", "up", ["w"]);
    const onClose = vi.fn();
    render(<KeymapEditor meta={META} gameId="demo" services={services} onClose={onClose} />);
    expect(screen.getByTestId("keys-up").textContent).toBe("w");

    fireEvent.click(screen.getByTestId("keymap-reset"));
    expect(services.keybinds["demo"]).toBeUndefined();
    expect(screen.getByTestId("keys-up").textContent).toBe("↑");

    fireEvent.click(screen.getByTestId("keymap-done"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("服务面键位变化（另一处改键）时编辑器同步刷新", () => {
    const services = createFakeShellServices();
    render(<KeymapEditor meta={META} gameId="demo" services={services} onClose={vi.fn()} />);
    expect(screen.getByTestId("keys-up").textContent).toBe("↑");
    act(() => {
      services.setKeybind("demo", "up", ["i", "w"]);
    });
    expect(screen.getByTestId("keys-up").textContent).toBe("i / w");
  });
});

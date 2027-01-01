// @vitest-environment jsdom
// games/ui/UserGameHost.test.tsx — 用户游戏 ESM 挂载 / 卸载 / 错误态（0.6.0 W7-B：模块载入经 services 注入）

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { UserGameHost } from "./UserGameHost";
import { GameShell } from "./GameShell";
import { createFakeShellServices } from "./test-services";
import { createFakeApi } from "@/games/test-helpers";
import type { GameApi, GameMeta, UserGameEntry, UserGameManifest } from "@/games/types";

function makeEntry(): UserGameEntry {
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

const ts = (key: string, vars?: Record<string, string | number>) =>
  `${key}:${JSON.stringify(vars ?? {})}`;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("UserGameHost", () => {
  it("加载模块后调 mount(container, api)，卸载时调 destroy", async () => {
    const destroy = vi.fn();
    const mount = vi.fn(() => destroy);
    const services = createFakeShellServices({ t: ts });
    services.loadUserModuleMock.mockResolvedValue({ mount });
    const api = createFakeApi();

    const { unmount } = render(<UserGameHost entry={makeEntry()} api={api} services={services} />);
    expect(screen.getByTestId("user-game-host")).toBeTruthy();
    await waitFor(() => expect(mount).toHaveBeenCalledTimes(1));
    expect(services.loadUserModuleMock).toHaveBeenCalledWith("/app/games/my-game/game.js");
    const [container, passedApi] = mount.mock.calls[0] as unknown as [HTMLElement, GameApi];
    expect(container).toBe(screen.getByTestId("user-game-host"));
    expect(passedApi).toBe(api);

    unmount();
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("mount 返回 void 时卸载不报错", async () => {
    const services = createFakeShellServices({ t: ts });
    services.loadUserModuleMock.mockResolvedValue({ mount: vi.fn() });
    const { unmount } = render(
      <UserGameHost entry={makeEntry()} api={createFakeApi()} services={services} />
    );
    await waitFor(() => expect(services.loadUserModuleMock).toHaveBeenCalledTimes(1));
    expect(() => unmount()).not.toThrow();
  });

  it("加载失败显示 games.loadError", async () => {
    const services = createFakeShellServices({ t: ts });
    services.loadUserModuleMock.mockRejectedValue(new Error("entry missing"));
    render(<UserGameHost entry={makeEntry()} api={createFakeApi()} services={services} />);
    await waitFor(() => {
      const el = screen.getByTestId("user-game-error");
      expect(el.textContent).toContain("games.loadError");
      expect(el.textContent).toContain("entry missing");
    });
  });

  it("mount 抛错同样显示错误态", async () => {
    const services = createFakeShellServices({ t: ts });
    services.loadUserModuleMock.mockResolvedValue({
      mount: vi.fn(() => {
        throw new Error("mount boom");
      }),
    });
    render(<UserGameHost entry={makeEntry()} api={createFakeApi()} services={services} />);
    await waitFor(() => {
      expect(screen.getByTestId("user-game-error").textContent).toContain("mount boom");
    });
  });

  it("GameShell 渲染用户游戏条目：走 UserGameHost，返回按钮触发 onExit", async () => {
    const services = createFakeShellServices({ t: ts });
    services.loadUserModuleMock.mockResolvedValue({ mount: vi.fn() });
    const onExit = vi.fn();
    const entry = makeEntry();
    render(
      <GameShell entry={{ meta: entry.meta, user: entry }} onExit={onExit} services={services} />
    );
    expect(await screen.findByTestId("user-game-host")).toBeTruthy();
    fireEvent.click(screen.getByTestId("game-back"));
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});

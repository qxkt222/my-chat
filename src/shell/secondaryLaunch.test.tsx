// @vitest-environment jsdom
// src/shell/secondaryLaunch.test.tsx — 次级窗口（FC-13）：
//   · detectSecondaryLaunch 纯函数：`#/games?play=snake&standalone=1` → game-snake；`#/video?mini=<id>` → pip-<id>；其余 null；
//   · 主窗口壳：深链 → mock host 收到 openSecondary（label/hash/尺寸），主窗口回根路由；openSecondary 失败 → toast 不崩；
//   · SecondaryWindowHost：game-*/pip-* label 判定、标题条、PanelHost 渲染、关闭按钮调 host.window.closeSelf。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AppServicesProvider } from "@/app/services";
import { navigateHash, parseHash, resolveRoute } from "@/app/router/hashRouter";
import { resetLocaleForTests } from "@/lib/i18n";
import { clearPanelLazyCacheForTests } from "@/panels/host";
import type { PanelDefV3, PanelProps } from "@/panels/types";
import { createMockServices, type MockServices } from "@/test/mockKernel";
import { ShellLayout } from "./ShellLayout";
import { resetBuiltinPaletteProvidersForTests } from "./paletteBuiltin";
import { clearReferenceSourcesForTests } from "./paletteReferences";
import {
  classifyWindowLabel,
  detectSecondaryLaunch,
  GAME_WINDOW_SIZE,
  PIP_WINDOW_SIZE,
  sanitizeLabelPart,
  SecondaryWindowHost,
} from "./SecondaryWindowHost";
import { resetShellStoreForTests } from "./state/shellStore";
import { bindUiNavigate } from "./ui-services";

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

describe("detectSecondaryLaunch（纯函数）", () => {
  it("games + standalone=1 → game-<play>，hash 保留参数，主窗口回 #/games", () => {
    const launch = detectSecondaryLaunch(parseHash("#/games?play=snake&standalone=1"));
    expect(launch).toEqual({
      kind: "game",
      label: "game-snake",
      hash: "#/games?play=snake&standalone=1",
      width: GAME_WINDOW_SIZE.width,
      height: GAME_WINDOW_SIZE.height,
      title: "games · snake",
      redirectHash: "#/games",
    });
  });

  it("games + standalone=1 但缺 play → game-window；不带 standalone 或 standalone=0 → null", () => {
    expect(detectSecondaryLaunch(parseHash("#/games?standalone=1"))?.label).toBe("game-window");
    expect(detectSecondaryLaunch(parseHash("#/games?play=snake"))).toBeNull();
    expect(detectSecondaryLaunch(parseHash("#/games?play=snake&standalone=0"))).toBeNull();
    // 普通面板带 standalone 也不开次级窗口
    expect(detectSecondaryLaunch(parseHash("#/notes?standalone=1"))).toBeNull();
  });

  it("video + mini=<id> → pip-<id>，主窗口回 #/video；无 mini → null", () => {
    const launch = detectSecondaryLaunch(parseHash("#/video?mini=v12"));
    expect(launch).toEqual({
      kind: "pip",
      label: "pip-v12",
      hash: "#/video?mini=v12",
      width: PIP_WINDOW_SIZE.width,
      height: PIP_WINDOW_SIZE.height,
      title: "pip · v12",
      redirectHash: "#/video",
    });
    expect(detectSecondaryLaunch(parseHash("#/video"))).toBeNull();
    expect(detectSecondaryLaunch(parseHash("#/video?mini="))).toBeNull();
  });

  it("sanitizeLabelPart：非 [A-Za-z0-9_-] 折成 '-' 并截断；空 → window", () => {
    expect(sanitizeLabelPart("snake")).toBe("snake");
    expect(sanitizeLabelPart("my game/2!")).toBe("my-game-2");
    expect(sanitizeLabelPart("  --  ")).toBe("window");
    expect(sanitizeLabelPart("")).toBe("window");
    expect(sanitizeLabelPart("a".repeat(60))).toHaveLength(32);
    // 恶意输入不能逃出 label 前缀
    expect(sanitizeLabelPart("../pip-x ")).toBe("pip-x");
    expect(detectSecondaryLaunch(parseHash("#/games?play=../evil&standalone=1"))?.label).toBe(
      "game-evil"
    );
  });
});

describe("主窗口壳：深链开次级窗口（mock host）", () => {
  function renderShell(mock: MockServices): void {
    render(
      <AppServicesProvider services={mock.services}>
        <ShellLayout />
      </AppServicesProvider>
    );
  }

  it("#/games?play=snake&standalone=1 → openSecondary({label:'game-snake', …})，主窗口回 #/games 并渲染 games 面板", async () => {
    const mock = createMockServices();
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");

    act(() => {
      navigateHash("#/games?play=snake&standalone=1");
    });
    await waitFor(() => {
      expect(mock.host.openedSecondary).toHaveLength(1);
    });
    expect(mock.host.openedSecondary[0]).toMatchObject({
      label: "game-snake",
      hash: "#/games?play=snake&standalone=1",
      width: GAME_WINDOW_SIZE.width,
      height: GAME_WINDOW_SIZE.height,
    });
    await waitFor(() => {
      expect(window.location.hash).toBe("#/games");
    });
    await waitFor(() => {
      expect(screen.getByTestId("panel-host").getAttribute("data-panel-id")).toBe("games");
    });
    // 只开一次（回根路由后不再触发）
    expect(mock.host.openedSecondary).toHaveLength(1);
    // 主窗口仍显示（没有进入次级窗口宿主）
    expect(screen.queryByTestId("secondary-window")).toBeNull();
  });

  it("#/video?mini=v12 → openSecondary({label:'pip-v12', …})，主窗口回 #/video", async () => {
    const mock = createMockServices();
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");
    act(() => {
      navigateHash("#/video?mini=v12");
    });
    await waitFor(() => {
      expect(mock.host.openedSecondary).toHaveLength(1);
    });
    expect(mock.host.openedSecondary[0]).toMatchObject({
      label: "pip-v12",
      hash: "#/video?mini=v12",
      width: PIP_WINDOW_SIZE.width,
      height: PIP_WINDOW_SIZE.height,
    });
    await waitFor(() => {
      expect(window.location.hash).toBe("#/video");
    });
    await waitFor(() => {
      expect(screen.getByTestId("panel-host").getAttribute("data-panel-id")).toBe("video");
    });
  });

  it("openSecondary 失败（非 Tauri/宿主报错）→ 不崩，弹错误 toast，主窗口仍回根路由", async () => {
    const mock = createMockServices();
    mock.services.host.window.openSecondary = async () => {
      throw new Error("not tauri");
    };
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");
    act(() => {
      navigateHash("#/games?play=snake&standalone=1");
    });
    await waitFor(() => {
      expect(screen.getByTestId("toast-host").textContent).toContain("无法打开独立窗口");
    });
    expect(window.location.hash).toBe("#/games");
    expect(screen.getByTestId("panel-host").getAttribute("data-panel-id")).toBe("games");
  });
});

describe("SecondaryWindowHost（次级窗口内的渲染）", () => {
  function renderSecondary(label: string, hash: string, mock: MockServices): void {
    const route = resolveRoute(hash, {
      isKnown: (id) => mock.registry.get(id) !== undefined,
      fallback: "dashboard",
      spaceOf: (id) => mock.registry.get(id)?.def.space,
    });
    render(
      <AppServicesProvider services={mock.services}>
        <SecondaryWindowHost label={label} route={route} />
      </AppServicesProvider>
    );
  }

  it("game-snake：标题条=游戏窗口 + PanelHost 渲染 games + 参数原样传给面板；关闭调 host.window.closeSelf", async () => {
    const mock = createMockServices();
    const seen: string[] = [];
    function GamesStub(props: PanelProps) {
      seen.push(props.params.toString());
      return <div data-testid="games-standalone">play={props.params.get("play")}</div>;
    }
    const def: PanelDefV3 = {
      schemaVersion: 3,
      id: "games2",
      name: "Games2",
      version: "0.6.0",
      space: "entertain",
      scope: { level: "top", top: "entertain" },
      group: "create",
      order: 9000,
    };
    mock.registry.register(def, { default: GamesStub });
    renderSecondary("game-snake", "#/games2?play=snake&standalone=1", mock);
    const root = screen.getByTestId("secondary-window");
    expect(root.getAttribute("data-window-kind")).toBe("game");
    expect(screen.getByTestId("secondary-title").textContent).toBe("游戏窗口");
    expect(await screen.findByTestId("games-standalone")).toBeTruthy();
    expect(screen.getByTestId("games-standalone").textContent).toBe("play=snake");
    expect(seen[0]).toBe("play=snake&standalone=1");
    expect(classifyWindowLabel("game-snake")).toBe("game");

    fireEvent.click(screen.getByTestId("secondary-close"));
    await waitFor(() => {
      expect(mock.host.windowState.closed).toBe(1);
    });
  });

  it("pip-v12：标题=画中画、kind=pip；PanelHost 收到 video 参数", async () => {
    const mock = createMockServices();
    renderSecondary("pip-v12", "#/video?mini=v12", mock);
    const root = screen.getByTestId("secondary-window");
    expect(root.getAttribute("data-window-kind")).toBe("pip");
    expect(screen.getByTestId("secondary-title").textContent).toBe("画中画");
    expect(await screen.findByTestId("panel-video")).toBeTruthy();
    expect(screen.getByTestId("panel-video").textContent).toBe("mini=v12");
    expect(classifyWindowLabel("pip-v12")).toBe("pip");
  });

  it("secondary-*：标题=面板 id；未知 label 归 secondary", () => {
    const mock = createMockServices();
    renderSecondary("secondary-1", "#/notes?tab=2", mock);
    expect(screen.getByTestId("secondary-window").getAttribute("data-window-kind")).toBe(
      "secondary"
    );
    expect(screen.getByTestId("secondary-title").textContent).toBe("notes");
    expect(classifyWindowLabel("other")).toBe("secondary");
    expect(classifyWindowLabel(null)).toBe("main");
    expect(classifyWindowLabel("main")).toBe("main");
  });

  it("主窗口（label=main）不会渲染 SecondaryWindowHost 的关闭按钮语义（classify=main）", () => {
    expect(classifyWindowLabel("main")).toBe("main");
    expect(classifyWindowLabel("")).toBe("main");
    expect(classifyWindowLabel("secondary-x")).toBe("secondary");
  });
});

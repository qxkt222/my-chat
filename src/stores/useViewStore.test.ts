// @vitest-environment jsdom
// stores/useViewStore.test.ts — 旧视图适配层的兼容契约。
//
// 未迁移的调用点（AppShell / Header / StatusBar / CommandPalette）仍按
// useViewStore 读写；B0 期间必须保持它们的行为不变，同时内部落到新导航。

import { beforeEach, describe, expect, it } from "vitest";
import { useViewStore } from "./useViewStore";
import { useNavStore } from "@/router/useNavStore";

beforeEach(() => {
  window.history.replaceState(null, "", "#/chat");
  useNavStore.setState({ panel: "chat", params: {} });
  useViewStore.setState({ view: "chat" });
});

describe("useViewStore 适配层", () => {
  it("setView 更新 view、nav panel 与 hash", () => {
    useViewStore.getState().setView("translation");
    expect(useViewStore.getState().view).toBe("translation");
    expect(useNavStore.getState().panel).toBe("translate");
    expect(window.location.hash).toBe("#/translate");
  });

  it("nav 面板变化会映射回旧 view", () => {
    useNavStore.getState().navigate("team");
    expect(useViewStore.getState().view).toBe("team");

    useNavStore.getState().navigate("draw");
    expect(useViewStore.getState().view).toBe("drawing");
  });

  it("没有旧视图的面板保持上一个 view（旧壳看不懂新面板）", () => {
    useViewStore.getState().setView("drawing");
    useNavStore.getState().navigate("settings");
    expect(useNavStore.getState().panel).toBe("settings");
    expect(useViewStore.getState().view).toBe("drawing");
  });

  it("旧式 setState({ view }) 仍然可读（兼容现有测试与未迁移代码）", () => {
    useViewStore.setState({ view: "team" });
    expect(useViewStore.getState().view).toBe("team");
    // setState 不经过 navigate，不应擅自改 hash
    expect(window.location.hash).toBe("#/chat");
  });
});

// @vitest-environment jsdom
// router/useNavStore.test.ts — 导航状态的读写与 hash 同步。
//
// 行为契约：
//   1. navigate() 同时更新内存状态与地址栏；
//   2. 只改 hash（模拟前进/后退/手改地址）时，hashchange 能回填状态；
//   3. 初始值从当前 hash 读；
//   4. 重启后恢复上次面板（hash 为空时读 localStorage["nav_panel"]）。

import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";
import { useNavStore } from "./useNavStore";

function resetTo(hash: string): void {
  // replaceState 不会派发 hashchange，适合做测试前置。
  window.history.replaceState(null, "", hash);
  useNavStore.setState({ panel: "dashboard", params: {} });
}

beforeEach(async () => {
  window.localStorage.clear();
  usePluginRuntimeStore.setState({
    enabled: {},
    status: {},
    errors: {},
    pendingRestart: {},
    initialized: false,
  });
  resetTo("#/dashboard");
  // 上一用例 navigate 设置的 location.hash 会留下一个异步 hashchange 任务；
  // 让它在本地存储断言/动态 import 之前先落地，避免它中途改写 nav_panel。
  await new Promise((resolve) => setTimeout(resolve, 0));
});

describe("useNavStore.navigate", () => {
  it("更新 state 并写入 hash", () => {
    useNavStore.getState().navigate("chat", { conv: "42" });
    expect(useNavStore.getState().panel).toBe("chat");
    expect(useNavStore.getState().params).toEqual({ conv: "42" });
    expect(window.location.hash).toBe("#/chat?conv=42");
  });

  it("不带参数时清空旧参数", () => {
    useNavStore.getState().navigate("chat", { conv: "42" });
    useNavStore.getState().navigate("team");
    expect(useNavStore.getState().params).toEqual({});
    expect(window.location.hash).toBe("#/team");
  });

  it("重复导航到同一 hash 不报错", () => {
    useNavStore.getState().navigate("draw");
    expect(() => useNavStore.getState().navigate("draw")).not.toThrow();
    expect(useNavStore.getState().panel).toBe("draw");
  });
});

describe("hashchange 回填", () => {
  it("外部改 hash 后派发 hashchange，状态跟着变", () => {
    window.location.hash = "#/settings?tab=appearance";
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    expect(useNavStore.getState().panel).toBe("settings");
    expect(useNavStore.getState().params).toEqual({ tab: "appearance" });
  });

  it("非法 hash 回填为 dashboard", () => {
    window.location.hash = "#/does-not-exist";
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    expect(useNavStore.getState().panel).toBe("dashboard");
  });
});

describe("初始化", () => {
  it("初始 panel 从当前 hash 读", async () => {
    window.history.replaceState(null, "", "#/draw?x=1");
    vi.resetModules();
    const mod = await import("./useNavStore");
    expect(mod.useNavStore.getState().panel).toBe("draw");
    expect(mod.useNavStore.getState().params).toEqual({ x: "1" });
  });
});

describe("导航持久化", () => {
  it("navigate 把 panel 写进 localStorage[nav_panel]", () => {
    useNavStore.getState().navigate("knowledge");
    expect(window.localStorage.getItem("nav_panel")).toBe("knowledge");
  });

  it("hash 为空时，重新初始化 store 恢复上次 panel，且不改写 hash", async () => {
    // 直接写入上次会话的持久化值（等价于上次 navigate 的结果），避免 navigate 设置
    // location.hash 后 replaceState 留下的异步 hashchange 事件在 resetModules 后触发。
    window.localStorage.setItem("nav_panel", "knowledge");
    // 模拟重启：地址栏没有 hash（不是 #/dashboard，而是彻底为空）。
    window.history.replaceState(null, "", "/");

    vi.resetModules();
    const mod = await import("./useNavStore");

    expect(mod.useNavStore.getState().panel).toBe("knowledge");
    expect(window.location.hash).toBe("");
  });

  it("hash 里的合法 panel 优先于 localStorage", async () => {
    window.localStorage.setItem("nav_panel", "draw");
    window.history.replaceState(null, "", "#/knowledge");

    vi.resetModules();
    const mod = await import("./useNavStore");

    expect(mod.useNavStore.getState().panel).toBe("knowledge");
    // 深链落地后同样记成下次启动的落点。
    expect(window.localStorage.getItem("nav_panel")).toBe("knowledge");
  });

  it("localStorage 里是非法 panel 时回落到 dashboard", async () => {
    window.localStorage.setItem("nav_panel", "not-a-panel");
    window.history.replaceState(null, "", "/");

    vi.resetModules();
    const mod = await import("./useNavStore");

    expect(mod.useNavStore.getState().panel).toBe("dashboard");
  });

  it("外部 hashchange 也会更新持久化的 panel", () => {
    window.location.hash = "#/settings?tab=appearance";
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    expect(useNavStore.getState().panel).toBe("settings");
    expect(window.localStorage.getItem("nav_panel")).toBe("settings");
  });
});

describe("插件停用回退", () => {
  it("当前面板被停用 → 自动回退 dashboard 并写 hash / nav_panel", () => {
    useNavStore.getState().navigate("draw");
    expect(useNavStore.getState().panel).toBe("draw");

    usePluginRuntimeStore.getState().disable("draw");

    expect(useNavStore.getState().panel).toBe("dashboard");
    expect(window.location.hash).toBe("#/dashboard");
    expect(window.localStorage.getItem("nav_panel")).toBe("dashboard");
  });

  it("navigate 到已停用面板时回退到 dashboard，且不写入原面板参数", () => {
    usePluginRuntimeStore.getState().disable("chat");
    useNavStore.getState().navigate("chat", { conv: "42" });

    expect(useNavStore.getState().panel).toBe("dashboard");
    expect(useNavStore.getState().params).toEqual({});
    expect(window.location.hash).toBe("#/dashboard");
    expect(window.localStorage.getItem("nav_panel")).toBe("dashboard");
  });

  it("dashboard 也被停用时回退到第一个可用面板", () => {
    usePluginRuntimeStore.getState().disable("dashboard");

    expect(useNavStore.getState().panel).toBe("chat");
    expect(window.location.hash).toBe("#/chat");

    useNavStore.getState().navigate("dashboard");
    expect(useNavStore.getState().panel).toBe("chat");
    expect(window.location.hash).toBe("#/chat");
  });

  it("localStorage[nav_panel] 指向已停用面板时回落 dashboard", async () => {
    window.localStorage.setItem("nav_panel", "draw");
    window.localStorage.setItem("app_plugins_enabled_v1", JSON.stringify({ draw: false }));
    window.history.replaceState(null, "", "/");

    vi.resetModules();
    const mod = await import("./useNavStore");

    expect(mod.useNavStore.getState().panel).toBe("dashboard");
    expect(mod.useNavStore.getState().params).toEqual({});
  });

  it("hash 指向已停用面板时初始回退 dashboard（保留 query 参数）", async () => {
    window.history.replaceState(null, "", "#/draw?x=1");
    window.localStorage.setItem("app_plugins_enabled_v1", JSON.stringify({ draw: false }));

    vi.resetModules();
    const mod = await import("./useNavStore");

    expect(mod.useNavStore.getState().panel).toBe("dashboard");
    expect(mod.useNavStore.getState().params).toEqual({ x: "1" });
  });

  it("外部 hashchange 指向已停用面板 → 回填 dashboard 并持久化", () => {
    usePluginRuntimeStore.getState().disable("draw");

    window.location.hash = "#/draw?x=1";
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    expect(useNavStore.getState().panel).toBe("dashboard");
    expect(useNavStore.getState().params).toEqual({ x: "1" });
    expect(window.localStorage.getItem("nav_panel")).toBe("dashboard");
  });

  it("dashboard 停用且 hash 指向停用面板 → hashchange 落到第一个可用面板", () => {
    usePluginRuntimeStore.setState({ enabled: { dashboard: false, draw: false } });

    window.location.hash = "#/draw?x=1";
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    expect(useNavStore.getState().panel).toBe("chat");
    expect(useNavStore.getState().params).toEqual({ x: "1" });
  });
});

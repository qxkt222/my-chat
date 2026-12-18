// router/hashRouter.test.ts — parseHash / buildHash 的纯函数契约。
//
// 覆盖：合法面板、非法面板回落、空 hash、多参数、解码、尾斜杠、
// build → parse 往返。node 环境即可，不依赖 window。

import { beforeEach, describe, expect, it } from "vitest";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";
import { buildHash, navigate, parseHash } from "./hashRouter";

beforeEach(() => {
  usePluginRuntimeStore.setState({
    enabled: {},
    status: {},
    errors: {},
    pendingRestart: {},
    initialized: false,
  });
});

describe("parseHash", () => {
  it("合法面板 + 无参数", () => {
    expect(parseHash("#/chat")).toEqual({ panel: "chat", params: {} });
  });

  it("单个查询参数", () => {
    expect(parseHash("#/chat?conv=abc")).toEqual({
      panel: "chat",
      params: { conv: "abc" },
    });
  });

  it("多个参数与 settings 深链", () => {
    expect(parseHash("#/settings?tab=appearance&scope=global")).toEqual({
      panel: "settings",
      params: { tab: "appearance", scope: "global" },
    });
  });

  it("空 hash、裸 #、#/ 都回落 dashboard", () => {
    expect(parseHash("")).toEqual({ panel: "dashboard", params: {} });
    expect(parseHash("#")).toEqual({ panel: "dashboard", params: {} });
    expect(parseHash("#/")).toEqual({ panel: "dashboard", params: {} });
  });

  it("非法面板回落 dashboard，但保留参数", () => {
    expect(parseHash("#/nope?x=1")).toEqual({ panel: "dashboard", params: { x: "1" } });
  });

  it("大小写敏感：Chat 不是 chat", () => {
    expect(parseHash("#/Chat").panel).toBe("dashboard");
  });

  it("容忍尾斜杠、无 #、无参数值的参数", () => {
    expect(parseHash("#/team/?team=7")).toEqual({ panel: "team", params: { team: "7" } });
    expect(parseHash("draw")).toEqual({ panel: "draw", params: {} });
    expect(parseHash("#/chat?conv")).toEqual({ panel: "chat", params: { conv: "" } });
  });

  it("对参数做百分号解码，坏编码原样保留", () => {
    expect(parseHash("#/chat?conv=a%20b").params["conv"]).toBe("a b");
    expect(parseHash("#/chat?conv=%E0%A4%A").params["conv"]).toBe("%E0%A4%A");
  });

  it("空片段被忽略", () => {
    expect(parseHash("#/chat?a=1&&b=2&")).toEqual({
      panel: "chat",
      params: { a: "1", b: "2" },
    });
  });
});

describe("buildHash", () => {
  it("无参数只输出面板", () => {
    expect(buildHash("chat")).toBe("#/chat");
    expect(buildHash("dashboard", {})).toBe("#/dashboard");
  });

  it("参数按传入顺序编码", () => {
    expect(buildHash("chat", { conv: "a b", mode: "1" })).toBe("#/chat?conv=a%20b&mode=1");
  });

  it("build 后 parse 能还原", () => {
    const hash = buildHash("settings", { tab: "appearance" });
    expect(parseHash(hash)).toEqual({ panel: "settings", params: { tab: "appearance" } });
  });
});

describe("navigate（无 window 环境）", () => {
  it("不抛错、不依赖 window", () => {
    expect(() => navigate("chat")).not.toThrow();
  });
});

describe("parseHash 与插件运行时", () => {
  it("已停用面板的 hash 回退 dashboard，但保留参数", () => {
    usePluginRuntimeStore.getState().disable("chat");
    expect(parseHash("#/chat?conv=abc&x=1")).toEqual({
      panel: "dashboard",
      params: { conv: "abc", x: "1" },
    });
  });

  it("加载失败（failed）面板的 hash 同样回落 dashboard 并保留参数", () => {
    usePluginRuntimeStore.setState({ status: { draw: "failed" } });
    expect(parseHash("#/draw?x=1")).toEqual({ panel: "dashboard", params: { x: "1" } });
  });

  it("pending-restart 状态同样不可用", () => {
    usePluginRuntimeStore.setState({ status: { team: "pending-restart" } });
    expect(parseHash("#/team?team=7").panel).toBe("dashboard");
  });

  it("其它可用面板不受停用影响", () => {
    usePluginRuntimeStore.getState().disable("chat");
    expect(parseHash("#/team?team=7")).toEqual({ panel: "team", params: { team: "7" } });
  });

  it("dashboard 也被停用时：停用面板 / 非法 / 空 hash 回退到第一个可用面板（保留参数）", () => {
    usePluginRuntimeStore.setState({ enabled: { dashboard: false, draw: false } });
    expect(parseHash("#/draw?x=1")).toEqual({ panel: "chat", params: { x: "1" } });
    expect(parseHash("#/nope?x=2")).toEqual({ panel: "chat", params: { x: "2" } });
    expect(parseHash("")).toEqual({ panel: "chat", params: {} });
    expect(parseHash("#/team")).toEqual({ panel: "team", params: {} });
  });
});

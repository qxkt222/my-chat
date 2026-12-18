// @vitest-environment jsdom
//
// 推演默认玩法：保存后能读回；损坏数据逐项回落，不因 localStorage 脏数据崩溃。

import { describe, it, expect, beforeEach } from "vitest";
import { DEFAULT_SIM_DEFAULTS, loadSimDefaults, saveSimDefaults } from "./defaults";

beforeEach(() => {
  localStorage.clear();
});

describe("推演默认配置", () => {
  it("没有保存过时返回内置默认值", () => {
    expect(loadSimDefaults()).toEqual(DEFAULT_SIM_DEFAULTS);
  });

  it("保存后能原样读回", () => {
    saveSimDefaults({
      type: "tactical",
      stateMode: "table",
      pacing: "auto",
      stateUpdate: "inline",
      autoRounds: 6,
      setup: "末世废土",
    });
    expect(loadSimDefaults()).toEqual({
      type: "tactical",
      stateMode: "table",
      pacing: "auto",
      stateUpdate: "inline",
      autoRounds: 6,
      setup: "末世废土",
    });
  });

  it("损坏 JSON 回落为内置默认值", () => {
    localStorage.setItem("sim_defaults", "{not-json");
    expect(loadSimDefaults()).toEqual(DEFAULT_SIM_DEFAULTS);
  });

  it("非法字段逐项回落，合法字段保留", () => {
    localStorage.setItem(
      "sim_defaults",
      JSON.stringify({ type: "nope", pacing: "time", autoRounds: 99 })
    );
    const d = loadSimDefaults();
    expect(d.type).toBe(DEFAULT_SIM_DEFAULTS.type);
    expect(d.pacing).toBe("time");
    expect(d.autoRounds).toBe(10);
  });
});

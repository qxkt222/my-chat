// @vitest-environment jsdom
// stores/useCacheStatsStore.test.ts — prompt cache 命中率统计
//
// 这个 store 只服务一个诊断面板，但逻辑有三处容易错：localStorage 持久化、
// 100 条上限、hit+miss 为 0 时不污染均值。全部钉住。

import { describe, it, expect, beforeEach, vi } from "vitest";
import { useCacheStatsStore } from "./useCacheStatsStore";

const KEY = "cache_stats";

beforeEach(() => {
  localStorage.clear();
  useCacheStatsStore.setState({ records: [] });
  vi.restoreAllMocks();
});

describe("useCacheStatsStore", () => {
  it("记录一条并写进 localStorage", () => {
    useCacheStatsStore.getState().recordCache("m1", 8, 2);

    const records = useCacheStatsStore.getState().records;
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ model: "m1", hit: 8, miss: 2 });
    expect(JSON.parse(localStorage.getItem(KEY) ?? "[]")).toHaveLength(1);
  });

  it("hit + miss <= 0 时整条丢弃", () => {
    useCacheStatsStore.getState().recordCache("m1", 0, 0);
    useCacheStatsStore.getState().recordCache("m1", 0, -1);

    expect(useCacheStatsStore.getState().records).toHaveLength(0);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("超过 100 条时丢弃最旧的", () => {
    for (let i = 0; i < 105; i++) {
      useCacheStatsStore.getState().recordCache("m", i, 1);
    }

    const records = useCacheStatsStore.getState().records;
    expect(records).toHaveLength(100);
    expect(records[0]?.hit).toBe(5); // 前 5 条被挤掉
    expect(records[99]?.hit).toBe(104);
  });

  it("avgRate 汇总全部记录并四舍五入", () => {
    useCacheStatsStore.getState().recordCache("a", 8, 2);
    useCacheStatsStore.getState().recordCache("b", 2, 8);

    expect(useCacheStatsStore.getState().avgRate()).toBe(50);
  });

  it("avgRate 在无记录时返回 null", () => {
    expect(useCacheStatsStore.getState().avgRate()).toBeNull();
  });

  it("clear 同时清内存与 localStorage", () => {
    useCacheStatsStore.getState().recordCache("m", 1, 0);
    useCacheStatsStore.getState().clear();

    expect(useCacheStatsStore.getState().records).toEqual([]);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("localStorage 里的坏 JSON 会让初始值回退为空数组", async () => {
    vi.resetModules();
    localStorage.setItem(KEY, "{not-json");
    const { useCacheStatsStore: fresh } = await import("./useCacheStatsStore");

    expect(fresh.getState().records).toEqual([]);
  });
});

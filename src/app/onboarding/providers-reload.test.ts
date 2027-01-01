// app/onboarding/providers-reload.test.ts — 迁移完成后 providers 域重载（W8-fix2 / W8 accept-3 §5-1）。
import { describe, expect, it } from "vitest";
import { KERNEL_LOCAL_CODES } from "@/kernel/types";
import { createMockKernel, MOCK_KERNEL_BASE_URL } from "@/test/mockKernel";
import { reloadProvidersAfterMigration } from "./providers-reload";

describe("reloadProvidersAfterMigration（providers/reload）", () => {
  it("内核 starting → 等 ready → providers/reload；restartRequired 时等下一代 ready（gen1 → gen2）", async () => {
    const mk = createMockKernel({ info: { state: "starting", generation: 0 } });
    mk.handle("providers", "reload", () => {
      // 模拟 Rust 计划内重启：响应返回后内核以 generation=2 重新 ready。
      setTimeout(() => {
        mk.setInfo({ state: "ready", generation: 2, baseUrl: MOCK_KERNEL_BASE_URL });
      }, 25);
      return {
        reloaded: true,
        imported: ["custom-relay-model"],
        restartRequired: true,
        models: 1,
        routes: 1,
        defaults: 1,
      };
    });
    setTimeout(() => {
      mk.setInfo({ state: "ready", generation: 1, baseUrl: MOCK_KERNEL_BASE_URL });
    }, 5);
    const result = await reloadProvidersAfterMigration(mk.client, { timeoutMs: 2000 });
    expect(result).toEqual({
      reloaded: true,
      imported: ["custom-relay-model"],
      restartRequired: true,
      models: 1,
      routes: 1,
      defaults: 1,
    });
    const call = mk.calls.find((c) => c.ns === "providers" && c.method === "reload");
    expect(call?.args).toEqual({});
  });

  it("已 ready 且无需重启（已导入/无旧模型）→ 一次 RPC 即返回，不等待 generation 变化", async () => {
    const mk = createMockKernel({ rpc: {} });
    mk.handle("providers", "reload", {
      reloaded: true,
      imported: [],
      restartRequired: false,
      models: 0,
      routes: 0,
      defaults: 0,
    });
    const result = await reloadProvidersAfterMigration(mk.client, { timeoutMs: 2000 });
    expect(result.imported).toEqual([]);
    expect(result.restartRequired).toBe(false);
    expect(mk.calls.filter((c) => c.ns === "providers" && c.method === "reload")).toHaveLength(1);
  });

  it("gen1 在响应送达前被计划内重启杀掉（RPC 传输错误）→ 等 ready 后幂等重试一次", async () => {
    const mk = createMockKernel({ rpc: {} });
    mk.failNext("providers", "reload", KERNEL_LOCAL_CODES.starting, "kernel is restarting");
    let handled = 0;
    mk.handle("providers", "reload", () => {
      handled += 1;
      return {
        reloaded: true,
        imported: [],
        restartRequired: false,
        models: 1,
        routes: 0,
        defaults: 0,
      };
    });
    const result = await reloadProvidersAfterMigration(mk.client, { timeoutMs: 2000 });
    expect(handled).toBe(1);
    expect(mk.calls.filter((c) => c.ns === "providers" && c.method === "reload")).toHaveLength(2);
    expect(result.restartRequired).toBe(false);
  });

  it("返回形状非法 → kernel/bad-envelope", async () => {
    const mk = createMockKernel({ rpc: {} });
    mk.handle("providers", "reload", { unexpected: true });
    await expect(
      reloadProvidersAfterMigration(mk.client, { timeoutMs: 2000 })
    ).rejects.toMatchObject({
      code: KERNEL_LOCAL_CODES.badEnvelope,
    });
  });

  it("restartRequired 但内核未回到新一代 → kernel/timeout", async () => {
    const mk = createMockKernel({ rpc: {} });
    mk.handle("providers", "reload", {
      reloaded: true,
      imported: ["custom-relay-model"],
      restartRequired: true,
      models: 1,
      routes: 1,
      defaults: 1,
    });
    await expect(reloadProvidersAfterMigration(mk.client, { timeoutMs: 40 })).rejects.toMatchObject(
      {
        code: KERNEL_LOCAL_CODES.timeout,
      }
    );
  });
});

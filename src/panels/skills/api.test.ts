// @vitest-environment jsdom
// src/panels/skills/api.test.ts — 技能面板数据访问层：wire 实参形状钉死 + 原生目录降级（W8-F）。
// 对照 docs/kernel-namespaces.md §skillStore：list [] · get ['id'] · save ['skill'] · delete ['id'] ·
// regenerate [] · toolAllowlist ['id'] · projectionStatus []；DSH 原生 session/list ['_request'] → skills/list ['request']。

import { describe, expect, it } from "vitest";
import { KernelRpcError, type JsonObject } from "@/kernel/types";
import { createMockKernel } from "@/test/mockKernel";
import * as api from "./api";

function argsOf(
  calls: { ns: string; method: string; args: JsonObject }[],
  key: string
): JsonObject[] {
  const [ns, method] = key.split("/");
  return calls.filter((call) => call.ns === ns && call.method === method).map((call) => call.args);
}

describe("skillStore wire 实参（第三参顶层键 = 方法形参名）", () => {
  it("list/get/save/delete/regenerate/toolAllowlist/projectionStatus 逐端点核对实参键", async () => {
    const k = createMockKernel();
    k.handle("skillStore", "list", () => ({ skills: [], total: 0 }));
    k.handle("skillStore", "get", () => ({ skill: null }));
    k.handle("skillStore", "save", () => ({
      skill: { id: "sk-1", name: "n", slug: "n" },
      created: true,
      projection: { ok: true, written: true, removedPrevious: false },
    }));
    k.handle("skillStore", "delete", () => ({ deleted: true, projectionRemoved: true }));
    k.handle("skillStore", "regenerate", () => ({
      written: 1,
      unchanged: 2,
      removed: ["a"],
      total: 3,
    }));
    k.handle("skillStore", "toolAllowlist", () => ({
      skillId: "sk-1",
      tools: [],
      allow: [],
      mapped: [],
      unmapped: [],
    }));
    k.handle("skillStore", "projectionStatus", () => ({
      skillsRoot: "C:/dsh/skills",
      available: true,
      manifest: [],
      entries: [],
      lastError: null,
    }));

    expect(await api.listSkills(k.client)).toEqual([]);
    expect(await api.getSkill(k.client, "sk-1")).toBeNull();
    const saved = await api.saveSkill(k.client, { id: "sk-1", name: "n" });
    expect(saved.created).toBe(true);
    expect(saved.projection).toEqual({
      ok: true,
      written: true,
      removedPrevious: false,
      error: null,
    });
    expect(await api.deleteSkill(k.client, "sk-1")).toEqual({
      deleted: true,
      projectionRemoved: true,
    });
    expect(await api.regenerateSkills(k.client)).toEqual({
      written: 1,
      unchanged: 2,
      removed: ["a"],
      total: 3,
    });
    expect((await api.toolAllowlist(k.client, "sk-1")).skillId).toBe("sk-1");
    expect((await api.projectionStatus(k.client)).skillsRoot).toBe("C:/dsh/skills");

    expect(argsOf(k.calls, "skillStore/list")).toEqual([{}]);
    expect(argsOf(k.calls, "skillStore/get")).toEqual([{ id: "sk-1" }]);
    expect(argsOf(k.calls, "skillStore/save")).toEqual([{ skill: { id: "sk-1", name: "n" } }]);
    expect(argsOf(k.calls, "skillStore/delete")).toEqual([{ id: "sk-1" }]);
    expect(argsOf(k.calls, "skillStore/regenerate")).toEqual([{}]);
    expect(argsOf(k.calls, "skillStore/toolAllowlist")).toEqual([{ id: "sk-1" }]);
    expect(argsOf(k.calls, "skillStore/projectionStatus")).toEqual([{}]);
  });

  it("save 返回无 skill 视图时抛带错误码的异常；内核错误经 describeRpcError 保留 code/message", async () => {
    const k = createMockKernel();
    k.handle("skillStore", "save", () => ({ created: false }));
    await expect(api.saveSkill(k.client, { name: "x" })).rejects.toMatchObject({
      code: "skillStore/invalid-response",
    });
    k.handle("skillStore", "delete", () => {
      throw new KernelRpcError("skillStore/invalid-argument", "id 不能为空");
    });
    await expect(api.deleteSkill(k.client, " ")).rejects.toMatchObject({
      code: "skillStore/invalid-argument",
    });
    try {
      await api.deleteSkill(k.client, " ");
      expect.unreachable();
    } catch (err) {
      expect(api.describeRpcError(err)).toEqual({
        code: "skillStore/invalid-argument",
        message: "id 不能为空",
      });
    }
    expect(api.describeRpcError({ code: "x/y", message: "m" })).toEqual({
      code: "x/y",
      message: "m",
    });
    expect(api.describeRpcError("plain")).toEqual({ code: "", message: "plain" });
    expect(api.describeRpcError(new Error("boom"))).toEqual({ code: "", message: "boom" });
  });
});

describe("DSH 原生 skills 只读目录（session/list → skills/list）", () => {
  it("优先选非空白会话，并按要求包装 wire 实参（_request / request.sessionId）", async () => {
    const k = createMockKernel();
    k.handle("session", "list", () => ({
      items: [
        { sessionId: "s-blank", blank: true },
        { sessionId: "s-ready", blank: false },
      ],
    }));
    k.handle("skills", "list", () => ({
      skills: [
        {
          name: "w5c-catalog-skill",
          description: "discoverable",
          modelInvocable: true,
          path: "/x/SKILL.md",
        },
      ],
    }));
    const catalog = await api.listNativeSkills(k.client);
    expect(catalog).toEqual({
      status: "ready",
      reasonCode: "none",
      reason: "",
      skills: [
        {
          name: "w5c-catalog-skill",
          description: "discoverable",
          whenToUse: null,
          modelInvocable: true,
          path: "/x/SKILL.md",
        },
      ],
    });
    expect(argsOf(k.calls, "session/list")).toEqual([{ _request: {} }]);
    expect(argsOf(k.calls, "skills/list")).toEqual([{ request: { sessionId: "s-ready" } }]);
  });

  it("没有任何会话 → unavailable/no-session，且不调用 skills/list（不创建会话）", async () => {
    const k = createMockKernel();
    k.handle("session", "list", () => ({ items: [] }));
    const catalog = await api.listNativeSkills(k.client);
    expect(catalog).toEqual({
      status: "unavailable",
      skills: [],
      reasonCode: "no-session",
      reason: "",
    });
    expect(argsOf(k.calls, "skills/list")).toHaveLength(0);
  });

  it("session/list 失败或 skills/list 失败 → unavailable/error 带 code: message；绝不抛错", async () => {
    const k1 = createMockKernel();
    k1.handle("session", "list", () => {
      throw new KernelRpcError("session/unavailable", "no session service");
    });
    expect(await api.listNativeSkills(k1.client)).toEqual({
      status: "unavailable",
      skills: [],
      reasonCode: "error",
      reason: "session/unavailable: no session service",
    });

    const k2 = createMockKernel();
    k2.handle("session", "list", () => ({ items: [{ sessionId: "s-1" }] }));
    k2.handle("skills", "list", () => {
      throw new KernelRpcError("gateway/not-found", "skills/list not registered");
    });
    expect(await api.listNativeSkills(k2.client)).toEqual({
      status: "unavailable",
      skills: [],
      reasonCode: "error",
      reason: "gateway/not-found: skills/list not registered",
    });
  });
});

// @vitest-environment jsdom
// src/panels/mcp/mcp.api.test.ts — MCP 面板数据访问层：`mcpPolicy` 全部端点的 wire 实参顶层键钉死（W8-F）。
// 对照 docs/kernel-namespaces.md §mcpPolicy（W5-D）方法表「wire args（顺序）」。

import { describe, expect, it } from "vitest";
import { KernelRpcError, type JsonObject } from "@/kernel/types";
import { createMockKernel } from "@/test/mockKernel";
import * as api from "./api";

function argsOf(
  calls: { ns: string; method: string; args: JsonObject }[],
  method: string
): JsonObject[] {
  return calls
    .filter((call) => call.ns === "mcpPolicy" && call.method === method)
    .map((call) => call.args);
}

const SERVER: JsonObject = {
  id: "mcp-1",
  name: "fs",
  serverName: "fs",
  transport: "stdio",
  command: "npx",
  args: ["-y", "server"],
  env: { API_KEY: "@@secret:MYCHAT_MCP_MCP_1_API_KEY" },
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("mcpPolicy wire 实参（第三参顶层键 = 方法形参名）", () => {
  it("服务器 / 策略 / 授权 / lite / 审计 / 预览 / 管理器透传 逐端点核对实参键", async () => {
    const k = createMockKernel();
    k.handle("mcpPolicy", "listServers", () => [SERVER]);
    k.handle("mcpPolicy", "putServer", () => SERVER);
    k.handle("mcpPolicy", "setServerEnabled", () => ({ ...SERVER, enabled: false }));
    k.handle("mcpPolicy", "deleteServer", () => ({ deleted: true }));
    k.handle("mcpPolicy", "listPolicies", () => [
      { serverId: "mcp-1", tool: "echo", action: "allow" },
    ]);
    k.handle("mcpPolicy", "setPolicy", (args) =>
      args["action"] === "clear"
        ? null
        : {
            serverId: String(args["serverId"] ?? ""),
            tool: String(args["tool"] ?? ""),
            action: String(args["action"] ?? ""),
          }
    );
    k.handle("mcpPolicy", "listGrants", () => [{ serverId: "mcp-1", tool: "echo", expiresAt: 0 }]);
    k.handle("mcpPolicy", "grantTool", (args) => ({
      serverId: String(args["serverId"] ?? ""),
      tool: String(args["tool"] ?? ""),
      expiresAt: 0,
    }));
    k.handle("mcpPolicy", "grantOnce", (args) => ({
      serverId: String(args["serverId"] ?? ""),
      tool: String(args["tool"] ?? ""),
      expiresAt: 0,
      oneTime: true,
    }));
    k.handle("mcpPolicy", "revokeTool", () => ({ revoked: true }));
    k.handle("mcpPolicy", "listLiteTools", () => ({ allows: [], excludes: [] }));
    k.handle("mcpPolicy", "setLiteTool", (args) => ({
      allows:
        args["allowed"] === true
          ? [{ serverId: String(args["serverId"] ?? ""), tool: String(args["tool"] ?? "") }]
          : [],
      excludes: [],
    }));
    k.handle("mcpPolicy", "listAudit", () => []);
    k.handle("mcpPolicy", "evaluateTool", () => ({
      isMcp: true,
      decision: "allow",
      viaGrant: false,
    }));
    k.handle("mcpPolicy", "managerList", () => ({ available: true, servers: [] }));
    k.handle("mcpPolicy", "managerRestart", () => ({ available: true, ok: true }));
    k.handle("mcpPolicy", "managerProbe", () => ({
      available: true,
      result: { ok: true, toolNames: ["echo"], truncated: false },
    }));

    expect(await api.listServers(k.client)).toHaveLength(1);
    expect((await api.putServer(k.client, { name: "fs", command: "npx" })).id).toBe("mcp-1");
    expect((await api.setServerEnabled(k.client, "mcp-1", false)).enabled).toBe(false);
    expect(await api.deleteServer(k.client, "mcp-1")).toBe(true);
    expect(await api.listPolicies(k.client)).toHaveLength(1);
    expect(await api.setPolicy(k.client, "mcp-1", "echo", "deny")).toEqual({
      serverId: "mcp-1",
      tool: "echo",
      action: "deny",
    });
    expect(await api.setPolicy(k.client, "mcp-1", "echo", "clear")).toBeNull();
    expect(await api.listGrants(k.client)).toEqual([
      { serverId: "mcp-1", tool: "echo", expiresAt: 0, oneTime: false },
    ]);
    expect(await api.grantTool(k.client, "mcp-1", "*", 0)).toEqual({
      serverId: "mcp-1",
      tool: "*",
      expiresAt: 0,
      oneTime: false,
    });
    expect(await api.grantOnce(k.client, "mcp-1", "echo")).toEqual({
      serverId: "mcp-1",
      tool: "echo",
      expiresAt: 0,
      oneTime: true,
    });
    expect(await api.revokeTool(k.client, "mcp-1", "echo")).toBe(true);
    expect(await api.listLiteTools(k.client)).toEqual({ allows: [], excludes: [] });
    expect(await api.setLiteTool(k.client, "mcp-1", "echo", true)).toEqual({
      allows: [{ serverId: "mcp-1", tool: "echo" }],
      excludes: [],
    });
    expect(await api.listAudit(k.client, 500)).toEqual([]);
    expect(await api.evaluateTool(k.client, "mcp__fs__echo")).toMatchObject({
      isMcp: true,
      decision: "allow",
    });
    expect(await api.managerList(k.client)).toEqual({ available: true, servers: [], error: null });
    expect(await api.managerRestart(k.client, "fs")).toEqual({
      available: true,
      ok: true,
      error: null,
    });
    const probe = await api.managerProbe(k.client, "fs");
    expect(probe.available).toBe(true);
    expect(probe.outcome).toMatchObject({ ok: true, toolNames: ["echo"] });

    expect(argsOf(k.calls, "listServers")).toEqual([{}]);
    expect(argsOf(k.calls, "putServer")).toEqual([{ server: { name: "fs", command: "npx" } }]);
    expect(argsOf(k.calls, "setServerEnabled")).toEqual([{ id: "mcp-1", enabled: false }]);
    expect(argsOf(k.calls, "deleteServer")).toEqual([{ id: "mcp-1" }]);
    expect(argsOf(k.calls, "listPolicies")).toEqual([{}]);
    expect(argsOf(k.calls, "setPolicy")).toEqual([
      { serverId: "mcp-1", tool: "echo", action: "deny" },
      { serverId: "mcp-1", tool: "echo", action: "clear" },
    ]);
    expect(argsOf(k.calls, "listGrants")).toEqual([{}]);
    expect(argsOf(k.calls, "grantTool")).toEqual([
      { serverId: "mcp-1", tool: "*", grantMinutes: 0 },
    ]);
    expect(argsOf(k.calls, "grantOnce")).toEqual([{ serverId: "mcp-1", tool: "echo" }]);
    expect(argsOf(k.calls, "revokeTool")).toEqual([{ serverId: "mcp-1", tool: "echo" }]);
    expect(argsOf(k.calls, "listLiteTools")).toEqual([{}]);
    expect(argsOf(k.calls, "setLiteTool")).toEqual([
      { serverId: "mcp-1", tool: "echo", allowed: true },
    ]);
    expect(argsOf(k.calls, "listAudit")).toEqual([{ limit: 500 }]);
    expect(argsOf(k.calls, "evaluateTool")).toEqual([{ toolName: "mcp__fs__echo" }]);
    expect(argsOf(k.calls, "managerList")).toEqual([{}]);
    expect(argsOf(k.calls, "managerRestart")).toEqual([{ name: "fs" }]);
    expect(argsOf(k.calls, "managerProbe")).toEqual([{ name: "fs" }]);
    expect(k.calls.every((call) => call.ns === "mcpPolicy")).toBe(true);
  });

  it("putServer 返回无记录 / 内核错误 → 抛带错误码的异常；错误经 describeRpcError 保留 code/message", async () => {
    const k = createMockKernel();
    k.handle("mcpPolicy", "putServer", () => null);
    await expect(api.putServer(k.client, { name: "x" })).rejects.toMatchObject({
      code: "mcp/invalid-response",
    });
    k.handle("mcpPolicy", "setServerEnabled", () => {
      throw new KernelRpcError("mcp/conflict", "serverName 已被占用");
    });
    try {
      await api.setServerEnabled(k.client, "mcp-1", true);
      expect.unreachable();
    } catch (err) {
      expect(api.describeRpcError(err)).toEqual({
        code: "mcp/conflict",
        message: "serverName 已被占用",
      });
    }
  });
});

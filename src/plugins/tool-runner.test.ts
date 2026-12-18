// plugins/tool-runner.test.ts — 模型工具扩展点：列表过滤 / 调用 / tools_json 引用解析
import { describe, it, expect, vi, beforeEach } from "vitest";

const toastMock = vi.hoisted(() => ({ showToast: vi.fn() }));
const reportsMock = vi.hoisted(() => ({ writeReport: vi.fn() }));
vi.mock("@/components/ui/Toast", () => toastMock);
vi.mock("@/lib/reports", () => reportsMock);

import {
  callPluginTool,
  listEnabledPluginTools,
  parsePluginToolRef,
  PLUGIN_TOOL_PREFIX,
} from "./tool-runner";
import { registerBuiltin, resetRegistry } from "./registry";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";
import type {
  PluginCommandContext,
  PluginHostContext,
  PluginManifestV2,
  PluginTool,
} from "./types";

function manifest(id: string, over: Partial<PluginManifestV2> = {}): PluginManifestV2 {
  return {
    schemaVersion: 2,
    id,
    name: id,
    version: "1.0.0",
    category: "work",
    scope: { level: "top", top: "work" },
    ...over,
  };
}

function tool(name: string, execute: PluginTool["execute"]): PluginTool {
  return { name, description: name, parameters: {}, execute };
}

function resetRuntime(
  state: { enabled?: Record<string, boolean>; status?: Record<string, string> } = {}
) {
  usePluginRuntimeStore.setState({
    enabled: state.enabled ?? {},
    status: (state.status ?? {}) as never,
    errors: {},
    pendingRestart: {},
    initialized: false,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetRegistry();
  resetRuntime();
});

describe("parsePluginToolRef", () => {
  it("非 plugin/ 开头返回 null（交给原 MCP 路径）", () => {
    expect(parsePluginToolRef("srv-1/t1")).toBeNull();
    expect(parsePluginToolRef("")).toBeNull();
    expect(parsePluginToolRef(" plugins/echo/say")).toBeNull();
  });

  it("无参数 → args = {}", () => {
    expect(parsePluginToolRef("plugin/echo/say")).toEqual({
      ok: true,
      fullName: "echo/say",
      args: {},
    });
  });

  it("空白后接 JSON 参数 → 解析为 args", () => {
    expect(parsePluginToolRef('plugin/echo/say {"text":"hi","n":2}')).toEqual({
      ok: true,
      fullName: "echo/say",
      args: { text: "hi", n: 2 },
    });
    expect(parsePluginToolRef("  plugin/echo/say   [1,2]  ")).toEqual({
      ok: true,
      fullName: "echo/say",
      args: [1, 2],
    });
  });

  it("格式错误 / JSON 非法 → ok:false 带 error", () => {
    const missingTool = parsePluginToolRef("plugin/echo");
    expect(missingTool?.ok).toBe(false);
    const tooMany = parsePluginToolRef("plugin/echo/say/extra");
    expect(tooMany?.ok).toBe(false);
    const badJson = parsePluginToolRef("plugin/echo/say {oops");
    expect(badJson?.ok).toBe(false);
    if (badJson && !badJson.ok) expect(badJson.error).toContain("JSON");
    expect(PLUGIN_TOOL_PREFIX).toBe("plugin/");
  });
});

describe("listEnabledPluginTools", () => {
  it("只返回启用且状态非 failed / pending-restart 的插件工具", () => {
    registerBuiltin({
      manifest: manifest("ok", { tools: [tool("a", async () => "a")] }),
    });
    registerBuiltin({
      manifest: manifest("off", { tools: [tool("b", async () => "b")] }),
    });
    registerBuiltin({
      manifest: manifest("failed", { tools: [tool("c", async () => "c")] }),
    });
    registerBuiltin({
      manifest: manifest("pending", { tools: [tool("d", async () => "d")] }),
    });
    registerBuiltin({ manifest: manifest("empty") });
    resetRuntime({
      enabled: { ok: true, off: false, failed: true, pending: true, empty: true },
      status: { failed: "failed", pending: "pending-restart", ok: "active" } as never,
    });

    const listed = listEnabledPluginTools();
    expect(listed.map((x) => `${x.pluginId}/${x.tool.name}`)).toEqual(["ok/a"]);
  });

  it("idle / loading 均视为可用（冷启动前按启用表直接可用）", () => {
    registerBuiltin({ manifest: manifest("idle", { tools: [tool("a", async () => "a")] }) });
    registerBuiltin({ manifest: manifest("loading", { tools: [tool("b", async () => "b")] }) });
    resetRuntime({ status: { loading: "loading" } as never });
    expect(listEnabledPluginTools().map((x) => `${x.pluginId}/${x.tool.name}`)).toEqual([
      "idle/a",
      "loading/b",
    ]);
  });
});

describe("callPluginTool", () => {
  it("成功：把 args 透传给 tool.execute 并返回其结果（带宿主 ctx）", async () => {
    const execute = vi.fn(async (args: unknown) => `got:${JSON.stringify(args)}`);
    registerBuiltin({ manifest: manifest("echo", { tools: [tool("say", execute)] }) });
    resetRuntime({ status: { echo: "active" } as never });

    await expect(callPluginTool("echo/say", { text: "hi" })).resolves.toBe('got:{"text":"hi"}');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(
      { text: "hi" },
      expect.objectContaining({
        navigate: expect.any(Function) as unknown,
        notify: expect.any(Function) as unknown,
        storage: expect.any(Object) as unknown,
        http: expect.any(Object) as unknown,
        settings: expect.any(Object) as unknown,
      })
    );
  });

  it("内置插件（source 缺省 builtin）不受权限限制：ctx.notify 可用", async () => {
    const toastSpy = toastMock.showToast;
    const execute = vi.fn(async (_args: unknown, ctx?: PluginCommandContext) => {
      ctx?.notify("from builtin tool");
      return "ok";
    });
    registerBuiltin({ manifest: manifest("echo", { tools: [tool("say", execute)] }) });
    resetRuntime({ status: { echo: "active" } as never });

    await expect(callPluginTool("echo/say", {})).resolves.toBe("ok");
    expect(toastSpy).toHaveBeenCalledWith("info", "from builtin tool");
  });

  it("user 插件工具：未声明 http 权限时在 execute 内调用 ctx.http.fetch 抛权限错误", async () => {
    const execute = vi.fn(async (_args: unknown, ctx?: PluginCommandContext) => {
      await (ctx as unknown as PluginHostContext).http.fetch("https://example.com");
      return "unreachable";
    });
    registerBuiltin({
      source: "user",
      manifest: manifest("untrusted", { tools: [tool("probe", execute)] }),
    });
    resetRuntime({ status: { untrusted: "active" } as never });

    await expect(callPluginTool("untrusted/probe", {})).rejects.toThrow(
      "插件「untrusted」未声明权限：http"
    );
  });

  it("user 插件工具：声明 http 权限后 ctx.http.fetch 可用", async () => {
    const fetchMock = vi.fn(async () => ({
      status: 200,
      type: "basic",
      text: async () => "body",
    }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const execute = vi.fn(async (_args: unknown, ctx?: PluginCommandContext) => {
        const res = await (ctx as unknown as PluginHostContext).http.fetch("https://example.com");
        return `${res.status}:${res.text}`;
      });
      registerBuiltin({
        source: "user",
        manifest: manifest("trusted", {
          permissions: ["http"],
          tools: [tool("probe", execute)],
        }),
      });
      resetRuntime({ status: { trusted: "active" } as never });
      await expect(callPluginTool("trusted/probe", {})).resolves.toBe("200:body");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("插件未注册 / 工具不存在 / 工具名非法 → 抛 Error", async () => {
    registerBuiltin({ manifest: manifest("echo", { tools: [tool("say", async () => "x")] }) });
    await expect(callPluginTool("ghost/say", {})).rejects.toThrow(/ghost/);
    await expect(callPluginTool("echo/nope", {})).rejects.toThrow(/echo\/nope/);
    await expect(callPluginTool("bad-name", {})).rejects.toThrow();
  });

  it("插件停用 / 状态 failed / pending-restart → 抛 Error 且不执行工具", async () => {
    const execute = vi.fn(async () => "should not run");
    registerBuiltin({ manifest: manifest("echo", { tools: [tool("say", execute)] }) });

    resetRuntime({ enabled: { echo: false }, status: { echo: "active" } as never });
    await expect(callPluginTool("echo/say", {})).rejects.toThrow(/echo/);

    resetRuntime({ status: { echo: "failed" } as never });
    await expect(callPluginTool("echo/say", {})).rejects.toThrow(/echo/);

    resetRuntime({ status: { echo: "pending-restart" } as never });
    await expect(callPluginTool("echo/say", {})).rejects.toThrow(/echo/);

    expect(execute).not.toHaveBeenCalled();
  });

  it("tool.execute 抛错原样向上传播", async () => {
    registerBuiltin({
      manifest: manifest("echo", {
        tools: [
          tool("boom", async () => {
            throw new Error("execute exploded");
          }),
        ],
      }),
    });
    resetRuntime({ status: { echo: "active" } as never });
    await expect(callPluginTool("echo/boom", {})).rejects.toThrow("execute exploded");
  });
});

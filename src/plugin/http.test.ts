// @vitest-environment jsdom
// plugin/http.test.ts — 受限网络能力：https 白名单、首次授权、重定向/响应边界

import { describe, it, expect, beforeEach, vi } from "vitest";
import type { DeclarativeHttp } from "./schema";
import {
  PluginHttpError,
  buildHttpUrl,
  executeHttp,
  grantHttp,
  isHttpGranted,
  listHttpGrants,
  revokeHttp,
} from "./http";

function spec(overrides: Partial<DeclarativeHttp> = {}): DeclarativeHttp {
  return {
    id: "search",
    method: "GET",
    urlTemplate: "https://api.example.com/search",
    headers: {},
    ...overrides,
  };
}

interface FakeResponseInit {
  status?: number;
  body?: string;
  url?: string;
  type?: ResponseType;
}

function fakeResponse(init: FakeResponseInit = {}): Response {
  const status = init.status ?? 200;
  return {
    ok: status >= 200 && status < 300,
    status,
    type: init.type ?? "basic",
    url: init.url ?? "https://api.example.com/search",
    headers: { get: () => null },
    text: async () => init.body ?? "ok",
  } as unknown as Response;
}

function codeOf(fn: () => unknown): string {
  try {
    fn();
    return "none";
  } catch (e) {
    return e instanceof PluginHttpError ? e.code : "other";
  }
}

async function rejectionCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "none";
  } catch (e) {
    return e instanceof PluginHttpError ? e.code : "other";
  }
}

beforeEach(() => {
  localStorage.clear();
});

describe("buildHttpUrl", () => {
  it("替换模板变量并做 URL 编码", () => {
    const url = buildHttpUrl("https://api.example.com/q?x={{q}}", { q: "a b&c" });
    expect(url.toString()).toBe("https://api.example.com/q?x=a%20b%26c");
  });

  it("拒绝 http / javascript / 相对地址 / 账号密码 / 未填变量", () => {
    expect(codeOf(() => buildHttpUrl("http://example.com"))).toBe("invalid-url");
    expect(codeOf(() => buildHttpUrl("javascript:alert(1)"))).toBe("invalid-url");
    expect(codeOf(() => buildHttpUrl("/relative"))).toBe("invalid-url");
    expect(codeOf(() => buildHttpUrl("https://u:p@example.com"))).toBe("invalid-url");
    expect(codeOf(() => buildHttpUrl("https://example.com/{{missing}}"))).toBe("invalid-url");
  });
});

describe("executeHttp 授权", () => {
  it("未授权且没有 authorize 回调时拦截", async () => {
    const code = await rejectionCode(
      executeHttp({ pluginId: "p", spec: spec(), fetchImpl: vi.fn() as unknown as typeof fetch })
    );
    expect(code).toBe("authorization-required");
  });

  it("用户拒绝授权 → authorization-denied，且不发请求", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const code = await rejectionCode(
      executeHttp({
        pluginId: "p",
        spec: spec(),
        fetchImpl,
        authorize: async () => false,
      })
    );
    expect(code).toBe("authorization-denied");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("授权通过后发请求并持久化授权", async () => {
    const fetchImpl = vi.fn(async () => fakeResponse({ body: "hello" })) as unknown as typeof fetch;
    const result = await executeHttp({
      pluginId: "p",
      spec: spec(),
      fetchImpl,
      authorize: async () => true,
    });
    expect(result.body).toBe("hello");
    expect(result.status).toBe(200);
    expect(isHttpGranted("p", "search")).toBe(true);
    expect(listHttpGrants("p")).toContain("p::search");
  });

  it("已授权时直接请求；撤销后重新要求授权", async () => {
    grantHttp("p", "search");
    const fetchImpl = vi.fn(async () => fakeResponse({ body: "ok" })) as unknown as typeof fetch;
    await expect(executeHttp({ pluginId: "p", spec: spec(), fetchImpl })).resolves.toMatchObject({
      body: "ok",
    });

    revokeHttp("p", "search");
    expect(isHttpGranted("p", "search")).toBe(false);
    const code = await rejectionCode(executeHttp({ pluginId: "p", spec: spec(), fetchImpl }));
    expect(code).toBe("authorization-required");
  });
});

describe("executeHttp 响应边界", () => {
  beforeEach(() => grantHttp("p", "search"));

  it("拒绝重定向（manual 模式）", async () => {
    const fetchImpl = vi.fn(async () =>
      fakeResponse({ status: 302, type: "opaqueredirect" })
    ) as unknown as typeof fetch;
    expect(await rejectionCode(executeHttp({ pluginId: "p", spec: spec(), fetchImpl }))).toBe(
      "redirect-blocked"
    );
  });

  it("非 2xx 返回 http-error 并带状态码", async () => {
    const fetchImpl = vi.fn(async () => fakeResponse({ status: 500 })) as unknown as typeof fetch;
    try {
      await executeHttp({ pluginId: "p", spec: spec(), fetchImpl });
      throw new Error("应当失败");
    } catch (e) {
      expect(e).toBeInstanceOf(PluginHttpError);
      if (e instanceof PluginHttpError) {
        expect(e.code).toBe("http-error");
        expect(e.status).toBe(500);
      }
    }
  });

  it("拒绝受保护 header", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const code = await rejectionCode(
      executeHttp({
        pluginId: "p",
        spec: spec({ headers: { Host: "evil.example" } }),
        fetchImpl,
      })
    );
    expect(code).toBe("forbidden-header");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("超长响应被截断并标记", async () => {
    const fetchImpl = vi.fn(async () =>
      fakeResponse({ body: "x".repeat(50) })
    ) as unknown as typeof fetch;
    const result = await executeHttp({
      pluginId: "p",
      spec: spec(),
      fetchImpl,
      maxChars: 10,
    });
    expect(result.truncated).toBe(true);
    expect(result.body).toHaveLength(10);
  });
});

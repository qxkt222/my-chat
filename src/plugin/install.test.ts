// plugin/install.test.ts — URL 安装的安全边界

import { describe, it, expect, vi } from "vitest";
import { MAX_PLUGIN_BYTES, PluginInstallError, assertInstallUrl, fetchPluginJson } from "./install";

interface FakeResponseInit {
  status?: number;
  body?: string;
  url?: string;
  type?: ResponseType;
  contentLength?: string | null;
}

function fakeResponse(init: FakeResponseInit = {}): Response {
  const status = init.status ?? 200;
  return {
    ok: status >= 200 && status < 300,
    status,
    type: init.type ?? "basic",
    url: init.url ?? "https://example.com/plugin.json",
    headers: { get: () => init.contentLength ?? null },
    text: async () => init.body ?? '{"schemaVersion":1,"id":"a.b","name":"B","version":"1.0.0"}',
  } as unknown as Response;
}

function codeOf(fn: () => unknown): string {
  try {
    fn();
    return "none";
  } catch (e) {
    return e instanceof PluginInstallError ? e.code : "other";
  }
}

async function rejectionCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "none";
  } catch (e) {
    return e instanceof PluginInstallError ? e.code : "other";
  }
}

describe("assertInstallUrl", () => {
  it("接受 https", () => {
    expect(assertInstallUrl("https://example.com/plugin.json").protocol).toBe("https:");
  });

  it("拒绝 http / file / javascript / 相对地址 / 账号密码", () => {
    expect(codeOf(() => assertInstallUrl("http://example.com/p.json"))).toBe("insecure-url");
    expect(codeOf(() => assertInstallUrl("file:///C:/p.json"))).toBe("insecure-url");
    expect(codeOf(() => assertInstallUrl("javascript:alert(1)"))).toBe("insecure-url");
    expect(codeOf(() => assertInstallUrl("/p.json"))).toBe("invalid-url");
    expect(codeOf(() => assertInstallUrl("https://u:p@example.com/p.json"))).toBe("invalid-url");
  });

  it("在发起任何网络请求之前拒绝非 https", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    expect(await rejectionCode(fetchPluginJson("http://example.com/p.json", fetchImpl))).toBe(
      "insecure-url"
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("fetchPluginJson", () => {
  it("下载并返回 JSON 文本", async () => {
    const fetchImpl = vi.fn(async () =>
      fakeResponse({ body: '{"hello":1}' })
    ) as unknown as typeof fetch;
    await expect(fetchPluginJson("https://example.com/p.json", fetchImpl)).resolves.toBe(
      '{"hello":1}'
    );
  });

  it("拒绝重定向", async () => {
    const fetchImpl = vi.fn(async () =>
      fakeResponse({ status: 302, type: "opaqueredirect" })
    ) as unknown as typeof fetch;
    expect(await rejectionCode(fetchPluginJson("https://example.com/p.json", fetchImpl))).toBe(
      "insecure-url"
    );
  });

  it("拒绝跳到非 https 的最终地址", async () => {
    const fetchImpl = vi.fn(async () =>
      fakeResponse({ url: "http://example.com/p.json" })
    ) as unknown as typeof fetch;
    expect(await rejectionCode(fetchPluginJson("https://example.com/p.json", fetchImpl))).toBe(
      "insecure-url"
    );
  });

  it("按 content-length 与正文长度拒绝超大文件", async () => {
    const byHeader = vi.fn(async () =>
      fakeResponse({ contentLength: String(MAX_PLUGIN_BYTES + 1) })
    ) as unknown as typeof fetch;
    expect(await rejectionCode(fetchPluginJson("https://example.com/p.json", byHeader))).toBe(
      "too-large"
    );

    const byBody = vi.fn(async () =>
      fakeResponse({ body: "x".repeat(MAX_PLUGIN_BYTES + 1) })
    ) as unknown as typeof fetch;
    expect(await rejectionCode(fetchPluginJson("https://example.com/p.json", byBody))).toBe(
      "too-large"
    );
  });

  it("网络错误归一为 fetch-failed", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(await rejectionCode(fetchPluginJson("https://example.com/p.json", fetchImpl))).toBe(
      "fetch-failed"
    );
  });
});

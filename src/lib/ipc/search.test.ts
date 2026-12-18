// lib/ipc/search.test.ts — web_search IPC 包装：命令名与参数字段名对账（契约 §1.1 / §2.1）
import { describe, it, expect, vi, beforeEach } from "vitest";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { webSearch } from "./search";

beforeEach(() => {
  invokeMock.mockReset();
});

describe("webSearch", () => {
  it("调用 web_search 并透传全部参数键（camelCase）", async () => {
    invokeMock.mockResolvedValue('{"provider":"tavily","query":"rust","results":[]}');
    const raw = await webSearch("rust", {
      provider: "tavily",
      apiKey: "k-123",
      maxResults: 5,
      apiHost: "https://host.example",
      engines: "google,bing",
      basicAuthUsername: "user",
      basicAuthPassword: "pass",
    });

    expect(invokeMock).toHaveBeenCalledTimes(1);
    const [cmd, payload] = invokeMock.mock.calls[0] ?? [];
    expect(cmd).toBe("web_search");
    expect(payload).toEqual({
      query: "rust",
      provider: "tavily",
      apiKey: "k-123",
      maxResults: 5,
      apiHost: "https://host.example",
      engines: "google,bing",
      basicAuthUsername: "user",
      basicAuthPassword: "pass",
    });
    expect(raw).toContain('"results"');
  });

  it("只传 provider 时 payload 仅含 query / provider（可选键省略）", async () => {
    invokeMock.mockResolvedValue("{}");
    await webSearch("rust", { provider: "duckduckgo" });

    expect(invokeMock).toHaveBeenCalledWith("web_search", {
      query: "rust",
      provider: "duckduckgo",
    });
  });

  it("逐个参数键都能透传（searxng 场景）", async () => {
    invokeMock.mockResolvedValue("{}");
    await webSearch("q", {
      provider: "searxng",
      maxResults: 10,
      apiHost: "http://localhost:8888",
      engines: "google",
      basicAuthUsername: "u",
      basicAuthPassword: "p",
    });

    const payload = invokeMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual(
      [
        "query",
        "provider",
        "maxResults",
        "apiHost",
        "engines",
        "basicAuthUsername",
        "basicAuthPassword",
      ].sort()
    );
  });

  it("IPC reject 原样抛给调用方", async () => {
    invokeMock.mockRejectedValue(new Error("HTTP 401: invalid api key"));
    await expect(webSearch("q", { provider: "tavily", apiKey: "bad" })).rejects.toThrow(
      "HTTP 401: invalid api key"
    );
  });
});

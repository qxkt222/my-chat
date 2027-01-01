// src/kernel/rpc.test.ts — F7 一元 RPC 线协议：信封 / rpcId / 错误映射 / multipart / 取消与超时。
import { describe, expect, it } from "vitest";
import { buildRpcRequest, parseRpcResponse, rpcCall, rpcEndpoint, rpcValue } from "./rpc";
import { KERNEL_LOCAL_CODES, KernelRpcError, isJsonValue } from "./types";

const BASE = "http://127.0.0.1:5555/g/nonce";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function okEnvelope(rpcId: string, value: unknown): unknown {
  return { type: "server-response", rpcId, result: { ok: true, value } };
}

describe("信封与端点", () => {
  it("buildRpcRequest 生成 client-request 信封（type/rpcId/method/payload.args）", () => {
    const env = buildRpcRequest("session", "list", { _request: {} }, "rpc-fixed");
    expect(env).toEqual({
      type: "client-request",
      rpcId: "rpc-fixed",
      method: "session/list",
      payload: { args: { _request: {} } },
    });
    expect(env.rpcId).toBe("rpc-fixed");
    expect(buildRpcRequest("session", "list").rpcId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(buildRpcRequest("providers", "routes.put").rpcId).not.toBe(
      buildRpcRequest("providers", "routes.put").rpcId
    );
  });

  it("rpcEndpoint 拒绝非法段（空 / .. / 空白）", () => {
    expect(rpcEndpoint("knowledge", "search")).toBe("knowledge/search");
    expect(rpcEndpoint("$events", "result")).toBe("$events/result");
    expect(() => rpcEndpoint("session", "../x")).toThrow(KernelRpcError);
    expect(() => rpcEndpoint("", "list")).toThrow(KernelRpcError);
    expect(() => rpcEndpoint("ns", "a b")).toThrow(KernelRpcError);
  });

  it("parseRpcResponse：ok / error / rpcId 不一致 / 坏信封", () => {
    expect(parseRpcResponse(okEnvelope("id1", { x: 1 }), "id1")).toEqual({
      ok: true,
      value: { x: 1 },
    });
    const fail = parseRpcResponse(
      {
        type: "server-response",
        rpcId: "id1",
        result: {
          ok: false,
          error: { code: "session/not-found", message: "nope", details: { id: "s" } },
        },
      },
      "id1"
    );
    expect(fail).toEqual({
      ok: false,
      error: { code: "session/not-found", message: "nope", details: { id: "s" } },
    });
    expect(() => parseRpcResponse(okEnvelope("other", 1), "id1")).toThrowError(
      expect.objectContaining({ code: KERNEL_LOCAL_CODES.rpcIdMismatch })
    );
    expect(() => parseRpcResponse({ type: "nope" }, "id1")).toThrowError(
      expect.objectContaining({ code: KERNEL_LOCAL_CODES.badEnvelope })
    );
    expect(() =>
      parseRpcResponse({ type: "server-response", rpcId: "id1", result: { ok: false } }, "id1")
    ).toThrowError(expect.objectContaining({ code: KERNEL_LOCAL_CODES.badEnvelope }));
  });

  it("isJsonValue 只接受有限 JSON 值", () => {
    expect(isJsonValue({ a: [1, "x", null, true] })).toBe(true);
    expect(isJsonValue(Number.NaN)).toBe(false);
    expect(isJsonValue(undefined)).toBe(false);
  });
});

describe("rpcCall（POST {baseUrl}/api/<ns>/<method>）", () => {
  it("成功：URL / 头 / 信封与 args 正确；返回 value", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      const body = JSON.parse(String(init?.body)) as { rpcId: string };
      return jsonResponse(okEnvelope(body.rpcId, { items: [], total: 0 }));
    };
    const value = await rpcValue<{ items: unknown[]; total: number }>(
      `${BASE}/`,
      "session",
      "list",
      { _request: {} },
      { fetchImpl }
    );
    expect(value).toEqual({ items: [], total: 0 });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}/api/session/list`);
    expect(calls[0]?.init.method).toBe("POST");
    expect((calls[0]?.init.headers as Record<string, string>)["content-type"]).toBe(
      "application/json"
    );
    const sent = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
    expect(sent["type"]).toBe("client-request");
    expect(sent["method"]).toBe("session/list");
    expect(sent["payload"]).toEqual({ args: { _request: {} } });
  });

  it("result.ok=false → 抛 KernelRpcError（带 code/message/details）", async () => {
    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { rpcId: string };
      return jsonResponse({
        type: "server-response",
        rpcId: body.rpcId,
        result: {
          ok: false,
          error: {
            code: "gateway/arguments-invalid",
            message: "bad args",
            details: { field: "request" },
          },
        },
      });
    };
    await expect(rpcCall(BASE, "session", "create", {}, { fetchImpl })).rejects.toMatchObject({
      name: "KernelRpcError",
      code: "gateway/arguments-invalid",
      message: "bad args",
      details: { field: "request" },
    });
  });

  it("HTTP 状态映射：401/403/404/415/503(kernel_starting)/503 → 本地错误码", async () => {
    const cases: [number, string, string][] = [
      [401, "unauthorized", KERNEL_LOCAL_CODES.unauthorized],
      [403, "forbidden", KERNEL_LOCAL_CODES.forbidden],
      [404, "not found", KERNEL_LOCAL_CODES.notFound],
      [415, "unsupported", KERNEL_LOCAL_CODES.unsupportedMedia],
      [503, JSON.stringify({ error: "kernel_starting" }), KERNEL_LOCAL_CODES.starting],
      [503, "oops", KERNEL_LOCAL_CODES.starting],
      [500, "boom", KERNEL_LOCAL_CODES.httpError],
    ];
    for (const [status, text, expected] of cases) {
      const fetchImpl: typeof fetch = async () => new Response(text, { status });
      await expect(rpcCall(BASE, "session", "list", {}, { fetchImpl })).rejects.toMatchObject({
        code: expected,
      });
    }
  });

  it("multipart 回包：metadata 信封 + 字节 part 按 path 还原 null 占位符", async () => {
    const bytes = new Uint8Array([1, 2, 3, 250]);
    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { rpcId: string };
      const form = new FormData();
      form.set(
        "metadata",
        JSON.stringify({
          ...(okEnvelope(body.rpcId, {
            name: "a.bin",
            data: { blob: null },
            files: [null],
          }) as object),
          attachments: [
            { path: ["data", "blob"], codec: "bytes", part: "bytes-0" },
            { path: ["files", 0], codec: "bytes", part: "bytes-1" },
          ],
        })
      );
      form.set("bytes-0", new Blob([bytes]));
      form.set("bytes-1", new Blob([new Uint8Array([9])]));
      return new Response(form);
    };
    const result = await rpcCall(BASE, "files", "read", {}, { fetchImpl });
    expect(result.attachments).toHaveLength(2);
    expect(result.attachments[0]?.path).toEqual(["data", "blob"]);
    const value = result.value as unknown as {
      name: string;
      data: { blob: Uint8Array };
      files: Uint8Array[];
    };
    expect(value.name).toBe("a.bin");
    expect(Array.from(value.data.blob)).toEqual([1, 2, 3, 250]);
    expect(Array.from(value.files[0] ?? [])).toEqual([9]);
  });

  it("multipart 回包：附件 path 指向非 null 占位符 → bad-envelope", async () => {
    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { rpcId: string };
      const form = new FormData();
      form.set(
        "metadata",
        JSON.stringify({
          ...(okEnvelope(body.rpcId, { blob: "not-null" }) as object),
          attachments: [{ path: ["blob"], codec: "bytes", part: "bytes-0" }],
        })
      );
      form.set("bytes-0", new Blob([new Uint8Array([1])]));
      return new Response(form);
    };
    await expect(rpcCall(BASE, "files", "read", {}, { fetchImpl })).rejects.toMatchObject({
      code: KERNEL_LOCAL_CODES.badEnvelope,
    });
  });

  it("调用方已取消 → kernel/aborted；超时 → kernel/timeout", async () => {
    const controller = new AbortController();
    controller.abort();
    const abortingFetch: typeof fetch = async (_input, init) => {
      init?.signal?.throwIfAborted();
      return jsonResponse({});
    };
    await expect(
      rpcCall(BASE, "a", "b", {}, { fetchImpl: abortingFetch, signal: controller.signal })
    ).rejects.toMatchObject({
      code: KERNEL_LOCAL_CODES.aborted,
    });

    const hangingFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    await expect(
      rpcCall(BASE, "a", "b", {}, { fetchImpl: hangingFetch, timeoutMs: 5 })
    ).rejects.toMatchObject({
      code: KERNEL_LOCAL_CODES.timeout,
    });
  });

  it("非 JSON 回包 → bad-envelope；网络失败 → transport", async () => {
    const htmlFetch: typeof fetch = async () =>
      new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
    await expect(rpcCall(BASE, "a", "b", {}, { fetchImpl: htmlFetch })).rejects.toMatchObject({
      code: KERNEL_LOCAL_CODES.badEnvelope,
    });
    const downFetch: typeof fetch = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(rpcCall(BASE, "a", "b", {}, { fetchImpl: downFetch })).rejects.toMatchObject({
      code: KERNEL_LOCAL_CODES.transport,
    });
  });
});

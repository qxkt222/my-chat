// src/panels/draw/api.test.ts — wire 实参形状钉死（W7-fix；node 环境）。
// 依据：kernel-tests/w3-protocol-args.test.mjs 头注（payload.args 顶层键必须恰好 = Host 方法形参名，否则
// gateway 返回 gateway/arguments-invalid）+ docs/kernel-namespaces.md §media/runtimes（W5-F）与 §gallery（W6-E）
// 的「wire args（顺序）」表 + 内核源码形参（kernel-media/src/index.ts、kernel-gallery/src/index.ts）。
// 本文件对每个 api 函数断言：传给 kernel.rpc / kernel.stream 的 args 顶层键 == 文档 argNames（顺序一致），
// 且包裹后的真实负载正确（不丢失字段、不多加字段）。

import { describe, expect, it } from "vitest";
import type { JsonObject, JsonValue, KernelClient, KernelEvent } from "@/kernel/types";
import * as api from "./api";
import type { ImageProgressEvent } from "./types";

interface Recorded {
  ns: string;
  method: string;
  args: JsonObject;
  signal: AbortSignal | undefined;
}

function createRecorder(
  responses: Record<string, JsonValue>,
  streamItems: Record<string, JsonValue[]> = {}
): { kernel: KernelClient; rpcCalls: Recorded[]; streamCalls: Recorded[] } {
  const rpcCalls: Recorded[] = [];
  const streamCalls: Recorded[] = [];
  const kernel: KernelClient = {
    async rpc<T = JsonValue>(ns: string, method: string, args: JsonObject = {}): Promise<T> {
      rpcCalls.push({ ns, method, args, signal: undefined });
      const key = `${ns}/${method}`;
      const res = responses[key];
      if (res === undefined) throw new Error(`no canned response: ${key}`);
      return res as T;
    },
    stream(ns, method, args = {}, opts = {}) {
      streamCalls.push({ ns, method, args, signal: opts.signal });
      const items = streamItems[`${ns}/${method}`] ?? [];
      return {
        async *[Symbol.asyncIterator]() {
          for (const item of items) yield item;
        },
      };
    },
    events: () => ({
      async *[Symbol.asyncIterator](): AsyncIterator<KernelEvent> {
        await Promise.resolve();
      },
    }),
    status: () => ({
      state: "ready",
      version: "0.6.0",
      dshVersion: "0.4.0-rc.2",
      latencyMs: 1,
      generation: 1,
    }),
    subscribeStatus: () => () => undefined,
  };
  return { kernel, rpcCalls, streamCalls };
}

const RESPONSES: Record<string, JsonValue> = {
  "media/listProviders": {
    providers: [
      {
        id: "sdwebui",
        name: "SD WebUI",
        needsBaseUrl: true,
        needsKey: false,
        defaultBaseUrl: "http://127.0.0.1:7860",
      },
    ],
  },
  "media/getConfig": {
    config: { provider: "sdwebui", baseUrl: "http://127.0.0.1:7860" },
    keys: { draw_api_key: { configured: false } },
  },
  "media/saveConfig": {
    config: { provider: "sdwebui" },
    keys: { draw_api_key: { configured: false } },
  },
  "media/imageGenerate": {
    provider: "sdwebui",
    jobId: "job-1",
    seed: 5,
    images: [{ path: "C:/x/a.png", relPath: "generated/a.png", mime: "image/png", bytes: 1 }],
    elapsedMs: 10,
  },
  "media/imageProbe": { provider: "sdwebui", online: true, models: [], samplers: [] },
  "runtimes/sdStatus": { running: false, port: null, pid: null, error: null },
  "runtimes/componentsStart": { running: true, port: 7861, pid: 1, error: null },
  "runtimes/componentsStop": null,
  "gallery/drawHistory": { items: [], total: 0 },
  "gallery/ingestDraw": { asset: { id: "drw-1" }, deduped: false },
  "gallery/get": {
    id: "a1",
    relPath: "media/gallery/orig/ab/x.png",
    thumbPath: "",
    prompt: "p",
    sourceRef: null,
  },
};

const GENERATE_REQUEST: api.DrawGenerateRequest = {
  jobId: "job-1",
  provider: "sdwebui",
  prompt: "a cat",
  negativePrompt: "blurry",
  size: "512x512",
  steps: 20,
  cfgScale: 7,
  seed: -1,
  sampler: "Euler a",
  model: "sdxl",
  baseUrl: "http://127.0.0.1:7860",
  apiKey: "sk-x",
};

/** 调一遍全部 api 函数，返回记录器。 */
async function exerciseAll(): Promise<ReturnType<typeof createRecorder>> {
  const rec = createRecorder(RESPONSES, {
    "media/imageProgress": [
      { jobId: "job-1", provider: "sdwebui", phase: "progress", percent: 50, ts: 1 },
      { jobId: "job-1", provider: "sdwebui", phase: "done", ts: 2 },
    ],
  });
  const { kernel } = rec;
  await api.listProviders(kernel);
  await api.getConfig(kernel);
  await api.saveConfig(kernel, { provider: "sdwebui" });
  await api.generateImage(kernel, GENERATE_REQUEST);
  await api.probeImage(kernel, {
    provider: "openai-images",
    baseUrl: "https://api.openai.com",
    apiKey: "sk-x",
  });
  await api.sdStatus(kernel);
  await api.sdStart(kernel, { serverPath: "", modelPath: "C:/m.safetensors", port: 0 });
  await api.sdStop(kernel);
  await api.drawHistory(kernel, { limit: 100 });
  await api.ingestDraw(kernel, {
    relPath: "generated/a.png",
    prompt: "a cat",
    negative: "blurry",
    model: "sdxl",
    steps: 20,
    cfg: 7,
    seed: 5,
    sampler: "Euler a",
    size: "512x512",
  });
  await api.getAsset(kernel, "a1");
  const controller = new AbortController();
  for await (const ev of api.imageProgressStream(kernel, "job-1", controller.signal)) {
    void ev;
  }
  return rec;
}

describe("wire 实参形状（docs/kernel-namespaces.md「wire args（顺序）」）", () => {
  it("每个 api 调用的 args 顶层键恰好等于文档 argNames（顺序一致），方法清单无遗漏", async () => {
    const { rpcCalls, streamCalls } = await exerciseAll();
    const all = [...rpcCalls, ...streamCalls];
    const keysByEndpoint: Record<string, string[]> = {};
    for (const call of all) {
      keysByEndpoint[`${call.ns}/${call.method}`] = Object.keys(call.args);
    }
    // 官方 wire args（顺序 = 形参顺序）：
    //   media/listProviders [], media/getConfig [], media/saveConfig ['request'],
    //   media/imageGenerate ['request'], media/imageProbe ['request'], media/imageProgress ['request']（stream），
    //   runtimes/sdStatus [], runtimes/componentsStart ['request'], runtimes/componentsStop ['request'],
    //   gallery/drawHistory ['options'], gallery/ingestDraw ['request'], gallery/get ['id']。
    expect(keysByEndpoint).toEqual({
      "media/listProviders": [],
      "media/getConfig": [],
      "media/saveConfig": ["request"],
      "media/imageGenerate": ["request"],
      "media/imageProbe": ["request"],
      "runtimes/sdStatus": [],
      "runtimes/componentsStart": ["request"],
      "runtimes/componentsStop": ["request"],
      "gallery/drawHistory": ["options"],
      "gallery/ingestDraw": ["request"],
      "gallery/get": ["id"],
      "media/imageProgress": ["request"],
    });
    // 12 个端点各调用 1 次（不重不漏）
    expect(all).toHaveLength(12);
    expect(rpcCalls).toHaveLength(11);
    expect(streamCalls).toHaveLength(1);
  });

  it("包裹后的真实负载：request / options 内层对象与调用入参一一对应，undefined 字段不下发", async () => {
    const { rpcCalls, streamCalls } = await exerciseAll();
    const argsOf = (key: string): JsonObject | undefined =>
      rpcCalls.find((c) => `${c.ns}/${c.method}` === key)?.args;

    // 零参：空对象
    expect(argsOf("media/listProviders")).toEqual({});
    expect(argsOf("media/getConfig")).toEqual({});
    expect(argsOf("runtimes/sdStatus")).toEqual({});

    // media/saveConfig { request: { patch } }
    expect(argsOf("media/saveConfig")).toEqual({ request: { patch: { provider: "sdwebui" } } });

    // media/imageGenerate { request: <请求对象（展平在 request 内，不是顶层）> }
    expect(argsOf("media/imageGenerate")).toEqual({ request: GENERATE_REQUEST });

    // media/imageProbe { request: { provider, baseUrl?, apiKey? } }
    expect(argsOf("media/imageProbe")).toEqual({
      request: { provider: "openai-images", baseUrl: "https://api.openai.com", apiKey: "sk-x" },
    });

    // runtimes/componentsStart { request: { component: 'sdcpp', config } }（serverPath 空、port 0 → 不下发）
    expect(argsOf("runtimes/componentsStart")).toEqual({
      request: { component: "sdcpp", config: { modelPath: "C:/m.safetensors" } },
    });

    // runtimes/componentsStop { request: { component: 'sdcpp' } }
    expect(argsOf("runtimes/componentsStop")).toEqual({ request: { component: "sdcpp" } });

    // gallery/drawHistory { options: <options> }
    expect(argsOf("gallery/drawHistory")).toEqual({ options: { limit: 100 } });

    // gallery/ingestDraw { request: <input> }
    expect(argsOf("gallery/ingestDraw")).toEqual({
      request: {
        relPath: "generated/a.png",
        prompt: "a cat",
        negative: "blurry",
        model: "sdxl",
        steps: 20,
        cfg: 7,
        seed: 5,
        sampler: "Euler a",
        size: "512x512",
      },
    });

    // gallery/get { id }
    expect(argsOf("gallery/get")).toEqual({ id: "a1" });

    // media/imageProgress（stream）{ request: { jobId } }
    expect(streamCalls[0]?.ns).toBe("media");
    expect(streamCalls[0]?.method).toBe("imageProgress");
    expect(streamCalls[0]?.args).toEqual({ request: { jobId: "job-1" } });
  });

  it("generateImage 的可选字段缺省时不出现（undefined 不下发）；probe 无 baseUrl/apiKey 时只发 provider", async () => {
    const rec = createRecorder(RESPONSES);
    await api.generateImage(rec.kernel, {
      jobId: "job-2",
      provider: "sd-local",
      prompt: "only prompt",
      size: "512x512",
      steps: 10,
      cfgScale: 5,
      seed: 1,
    });
    expect(rec.rpcCalls[0]?.args).toEqual({
      request: {
        jobId: "job-2",
        provider: "sd-local",
        prompt: "only prompt",
        size: "512x512",
        steps: 10,
        cfgScale: 5,
        seed: 1,
      },
    });
    expect(Object.keys(rec.rpcCalls[0]?.args ?? {})).toEqual(["request"]);
    const inner = rec.rpcCalls[0]?.args.request;
    const innerKeys =
      typeof inner === "object" && inner !== null && !Array.isArray(inner)
        ? Object.keys(inner)
        : [];
    expect(innerKeys).not.toContain("apiKey");
    expect(innerKeys).not.toContain("baseUrl");

    await api.probeImage(rec.kernel, { provider: "sd-local" });
    expect(rec.rpcCalls[1]?.args).toEqual({ request: { provider: "sd-local" } });
  });

  it("sdStart：serverPath 非空、port>0 时写入 config", async () => {
    const rec = createRecorder(RESPONSES);
    await api.sdStart(rec.kernel, {
      serverPath: " C:/bin/sd-server.exe ",
      modelPath: "C:/m.safetensors",
      port: 7862,
    });
    expect(rec.rpcCalls[0]?.args).toEqual({
      request: {
        component: "sdcpp",
        config: {
          modelPath: "C:/m.safetensors",
          serverPath: "C:/bin/sd-server.exe",
          port: 7862,
        },
      },
    });
  });

  it("imageProgressStream：signal 作为 stream opts 传入，流事件被解析为类型化对象", async () => {
    const rec = createRecorder(RESPONSES, {
      "media/imageProgress": [
        { jobId: "job-1", provider: "sdwebui", phase: "progress", percent: 50, ts: 1 },
        { garbage: true },
        { jobId: "job-1", provider: "sdwebui", phase: "done", ts: 2 },
      ],
    });
    const controller = new AbortController();
    const events: ImageProgressEvent[] = [];
    for await (const ev of api.imageProgressStream(rec.kernel, "job-1", controller.signal)) {
      events.push(ev);
    }
    expect(rec.streamCalls[0]?.signal).toBe(controller.signal);
    expect(events).toEqual([
      { jobId: "job-1", provider: "sdwebui", phase: "progress", ts: 1, percent: 50 },
      { jobId: "job-1", provider: "sdwebui", phase: "done", ts: 2 },
    ]);
  });
});

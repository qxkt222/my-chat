// @vitest-environment jsdom
// src/panels/draw/draw.test.tsx — 绘图面板组件测试（W7-D，mock kernel）：
// 三态（加载/就绪/错误重试）、内核降级占位、表单校验、生成成功+进度流+自动入库+历史刷新、
// 生成失败、取消、入库失败重试+跳转图库、继续编辑、服务商切换+连接测试、sd-server 启停、历史合并、深链参数、英文回退。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PanelHostApi } from "@/host/types";
import { tIn } from "@/lib/i18n";
import type {
  JsonObject,
  JsonValue,
  KernelClient,
  KernelConnState,
  KernelEvent,
  KernelStatus,
} from "@/kernel/types";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";
import DrawPanel from "./index";

// ── mock kernel ────────────────────────────────────────────────────────────

type RpcHandler = (args: JsonObject) => JsonValue | Promise<JsonValue>;
type StreamHandler = (
  args: JsonObject,
  signal: AbortSignal | undefined
) => AsyncIterable<JsonValue>;

interface MockKernel {
  client: KernelClient;
  handlers: Map<string, RpcHandler>;
  streams: Map<string, StreamHandler>;
  rpcCalls: { key: string; args: JsonObject }[];
  streamCalls: { key: string; args: JsonObject; signal: AbortSignal | undefined }[];
  setState: (s: KernelConnState) => void;
  callsOf: (key: string) => JsonObject[];
}

function emptyStream<T = JsonValue>(): AsyncIterable<T> {
  return {
    async *[Symbol.asyncIterator]() {
      await Promise.resolve();
    },
  };
}

function createMockKernel(initial: KernelConnState = "ready"): MockKernel {
  let state: KernelConnState = initial;
  const listeners = new Set<(s: KernelStatus) => void>();
  const handlers = new Map<string, RpcHandler>();
  const streams = new Map<string, StreamHandler>();
  const rpcCalls: MockKernel["rpcCalls"] = [];
  const streamCalls: MockKernel["streamCalls"] = [];
  const status = (): KernelStatus => ({
    state,
    version: "0.6.0",
    dshVersion: "0.4.0-rc.2",
    latencyMs: 3,
    generation: 1,
  });
  const client: KernelClient = {
    async rpc<T = JsonValue>(ns: string, method: string, args: JsonObject = {}): Promise<T> {
      const key = `${ns}/${method}`;
      rpcCalls.push({ key, args });
      const handler = handlers.get(key);
      if (handler === undefined) throw new Error(`no mock handler: ${key}`);
      return (await handler(args)) as T;
    },
    stream(ns, method, args = {}, opts = {}) {
      const key = `${ns}/${method}`;
      streamCalls.push({ key, args, signal: opts.signal });
      const handler = streams.get(key);
      if (handler === undefined) return emptyStream();
      return handler(args, opts.signal);
    },
    events: () => emptyStream<KernelEvent>(),
    status,
    subscribeStatus: (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
  return {
    client,
    handlers,
    streams,
    rpcCalls,
    streamCalls,
    setState: (s) => {
      state = s;
      for (const fn of [...listeners]) fn(status());
    },
    callsOf: (key) => rpcCalls.filter((c) => c.key === key).map((c) => c.args),
  };
}

/** 可控的异步流（测试手动 push 进度事件；signal 中止即结束）。 */
interface Channel {
  push: (v: JsonValue) => void;
  iterate: (signal?: AbortSignal) => AsyncIterable<JsonValue>;
}

function makeChannel(): Channel {
  const queue: JsonValue[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  const notify = (): void => {
    if (wake !== null) {
      const w = wake;
      wake = null;
      w();
    }
  };
  const finish = (): void => {
    ended = true;
    notify();
  };
  return {
    push(v) {
      if (ended) return;
      queue.push(v);
      notify();
    },
    iterate(signal) {
      if (signal !== undefined) {
        if (signal.aborted) ended = true;
        else signal.addEventListener("abort", finish, { once: true });
      }
      return {
        async *[Symbol.asyncIterator]() {
          for (;;) {
            while (queue.length > 0) {
              const v = queue.shift();
              if (v !== undefined) yield v;
            }
            if (ended || signal?.aborted === true) return;
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
        },
      };
    },
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function codedError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

// ── fixtures ───────────────────────────────────────────────────────────────

const PROVIDERS: JsonValue = [
  {
    id: "sd-local",
    name: "内置 sd-server",
    needsBaseUrl: false,
    needsKey: false,
    description: "sd",
  },
  {
    id: "sdwebui",
    name: "SD WebUI",
    needsBaseUrl: true,
    needsKey: false,
    defaultBaseUrl: "http://127.0.0.1:7860",
    description: "webui",
  },
  {
    id: "comfyui",
    name: "ComfyUI",
    needsBaseUrl: true,
    needsKey: false,
    defaultBaseUrl: "http://127.0.0.1:8188",
    description: "comfy",
  },
  {
    id: "openai-images",
    name: "OpenAI Images",
    needsBaseUrl: true,
    needsKey: true,
    defaultBaseUrl: "https://api.openai.com",
    description: "openai",
  },
];

const DEFAULT_CONFIG = {
  provider: "openai-images",
  baseUrl: "",
  model: "",
  defaults: { size: "1024x1024", steps: 20, cfgScale: 7, seed: -1, sampler: "" },
  comfyWorkflow: "",
  sd: { serverPath: "", modelPath: "", port: 0 },
};

interface ConfigOverrides {
  provider?: string;
  baseUrl?: string;
  model?: string;
  defaults?: Partial<{
    size: string;
    steps: number;
    cfgScale: number;
    seed: number;
    sampler: string;
  }>;
  sd?: Partial<{ serverPath: string; modelPath: string; port: number }>;
  key?: { configured: boolean; masked?: string };
}

function buildConfig(o: ConfigOverrides): JsonValue {
  const key = o.key;
  return {
    config: {
      provider: o.provider ?? DEFAULT_CONFIG.provider,
      baseUrl: o.baseUrl ?? DEFAULT_CONFIG.baseUrl,
      model: o.model ?? DEFAULT_CONFIG.model,
      defaults: { ...DEFAULT_CONFIG.defaults, ...(o.defaults ?? {}) },
      comfyWorkflow: "",
      sd: { ...DEFAULT_CONFIG.sd, ...(o.sd ?? {}) },
    },
    keys: {
      draw_api_key:
        key?.masked !== undefined
          ? { configured: key.configured, masked: key.masked }
          : { configured: key?.configured ?? false },
    },
  };
}

function setupDefaults(k: MockKernel, o: ConfigOverrides = {}): void {
  k.handlers.set("media/listProviders", () => ({
    providers: PROVIDERS,
    defaults: {},
    defaultComfyWorkflow: "{}",
    secretKeys: [],
  }));
  k.handlers.set("media/getConfig", () => buildConfig(o));
  k.handlers.set("media/saveConfig", () => buildConfig(o));
  k.handlers.set("runtimes/sdStatus", () => ({
    running: false,
    port: null,
    pid: null,
    error: null,
  }));
  k.handlers.set("gallery/drawHistory", () => ({ items: [], total: 0 }));
}

// ── props / render helpers ─────────────────────────────────────────────────

const zhI18n: PanelI18n = {
  t: (key, vars) => tIn("zh", key, vars),
  locale: "zh-CN",
};

const enI18n: PanelI18n = {
  t: (key, vars) => tIn("en", key, vars),
  locale: "en",
};

const stubEvents: PanelEventBus = {
  on: () => () => undefined,
  off: () => undefined,
  emit: () => undefined,
};

function makeProps(
  kernel: MockKernel,
  opts: { params?: URLSearchParams; navigate?: PanelProps["navigate"]; i18n?: PanelI18n } = {}
): PanelProps {
  return {
    panelId: "draw",
    params: opts.params ?? new URLSearchParams(),
    navigate: opts.navigate ?? (() => undefined),
    host: {} as unknown as PanelHostApi,
    kernel: kernel.client,
    i18n: opts.i18n ?? zhI18n,
    events: stubEvents,
  };
}

let kernels: MockKernel[] = [];

function newKernel(initial: KernelConnState = "ready"): MockKernel {
  const k = createMockKernel(initial);
  kernels.push(k);
  return k;
}

beforeEach(() => {
  kernels = [];
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function waitForm(): Promise<HTMLElement> {
  return await screen.findByTestId("draw-form");
}

async function typeInto(testId: string, value: string): Promise<void> {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
}

async function click(testId: string): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByTestId(testId));
  });
}

async function pushEv(ch: Channel, ev: JsonValue): Promise<void> {
  await act(async () => {
    ch.push(ev);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** 取 wire args 中 `request` 包裹的内层负载（单参 request 方法：`{ request: <payload> }`）。 */
function reqOf(call: JsonObject | undefined): JsonObject {
  const v = call?.request;
  return typeof v === "object" && v !== null && !Array.isArray(v) ? v : {};
}

function inputValue(testId: string): string {
  return (screen.getByTestId(testId) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement)
    .value;
}

const OK_IMAGE = {
  path: "C:/v6/files/generated/gen-1.png",
  relPath: "generated/gen-1.png",
  mime: "image/png",
  bytes: 2048,
};

// ── tests ──────────────────────────────────────────────────────────────────

describe("三态：加载 / 就绪 / 错误重试", () => {
  it("加载态 → 就绪：按 media.getConfig 回填默认值；结果区与历史区显示空态", async () => {
    const k = newKernel();
    setupDefaults(k, {
      provider: "sdwebui",
      baseUrl: "http://127.0.0.1:7860",
      defaults: { size: "768x768", steps: 28, cfgScale: 6.5, seed: 42, sampler: "Euler a" },
    });
    render(<DrawPanel {...makeProps(k)} />);
    expect(screen.getByTestId("draw-loading")).toBeTruthy();

    await waitForm();
    expect(inputValue("draw-provider")).toBe("sdwebui");
    expect(inputValue("draw-base-url")).toBe("http://127.0.0.1:7860");
    expect(inputValue("draw-size")).toBe("768x768");
    expect(inputValue("draw-steps")).toBe("28");
    expect(inputValue("draw-cfg")).toBe("6.5");
    expect(inputValue("draw-seed")).toBe("42");
    expect(inputValue("draw-sampler")).toBe("Euler a");
    expect(screen.getByTestId("draw-empty")).toBeTruthy();

    await screen.findByTestId("draw-history-empty");
    // 零参方法 wire args = {}；gallery/drawHistory 单参 options → { options: … }
    expect(k.callsOf("media/listProviders")).toEqual([{}]);
    expect(k.callsOf("media/getConfig")).toEqual([{}]);
    expect(k.callsOf("gallery/drawHistory")).toEqual([{ options: { limit: 100 } }]);
    expect(k.callsOf("runtimes/sdStatus")).toEqual([{}]);
    // sd-local 才显示 sd-server 盒
    expect(screen.queryByTestId("draw-sd")).toBeNull();
  });

  it("加载失败 → 错误态（错误码 + 消息）；点击重试后第二次成功恢复就绪", async () => {
    const k = newKernel();
    setupDefaults(k);
    let attempts = 0;
    k.handlers.set("media/getConfig", () => {
      attempts += 1;
      if (attempts === 1) throw codedError("media/internal", "配置读取失败 boom");
      return buildConfig({});
    });
    render(<DrawPanel {...makeProps(k)} />);
    const err = await screen.findByTestId("draw-boot-error");
    expect(err.textContent).toContain("加载绘图配置失败");
    expect(screen.getByTestId("draw-boot-error-code").textContent).toBe("media/internal");
    expect(err.textContent).toContain("配置读取失败 boom");

    await click("draw-boot-retry");
    await waitForm();
    expect(screen.queryByTestId("draw-boot-error")).toBeNull();
    expect(attempts).toBe(2);
  });

  it("内核未就绪 → 降级占位且不发 RPC；恢复 ready 自动加载；掉线再恢复保留已编辑内容；degraded 仍可用", async () => {
    const k = newKernel("connecting");
    setupDefaults(k);
    render(<DrawPanel {...makeProps(k)} />);
    const degraded = screen.getByTestId("draw-degraded");
    expect(degraded.textContent).toContain("等待内核就绪");
    expect(k.rpcCalls).toHaveLength(0);
    expect(screen.queryByTestId("draw-form")).toBeNull();

    act(() => {
      k.setState("ready");
    });
    await waitForm();
    await typeInto("draw-prompt", "persist me");

    act(() => {
      k.setState("down");
    });
    expect(screen.getByTestId("draw-degraded").textContent).toContain("内核不可用，绘图暂不可用");
    expect(screen.queryByTestId("draw-form")).toBeNull();

    act(() => {
      k.setState("degraded");
    });
    await waitForm();
    expect(screen.getByTestId("draw-kernel-degraded").textContent).toContain("内核响应较慢");
    expect(inputValue("draw-prompt")).toBe("persist me");
  });
});

describe("表单校验", () => {
  it("空提示词/非法步数/CFG/种子/服务地址逐项报错且不调用 imageGenerate；修改后对应错误清除", async () => {
    const k = newKernel();
    setupDefaults(k, { provider: "sdwebui", baseUrl: "http://127.0.0.1:7860" });
    render(<DrawPanel {...makeProps(k)} />);
    await waitForm();

    await click("draw-generate");
    expect(screen.getByTestId("draw-field-error-prompt").textContent).toBe("请填写提示词");
    expect(k.callsOf("media/imageGenerate")).toHaveLength(0);

    await typeInto("draw-prompt", "a cat");
    expect(screen.queryByTestId("draw-field-error-prompt")).toBeNull();

    await typeInto("draw-steps", "0");
    await click("draw-generate");
    expect(screen.getByTestId("draw-field-error-steps").textContent).toContain("1–150");

    await typeInto("draw-steps", "20");
    await typeInto("draw-cfg", "99");
    await click("draw-generate");
    expect(screen.getByTestId("draw-field-error-cfg").textContent).toContain("0–30");

    await typeInto("draw-cfg", "7");
    await typeInto("draw-seed", "-5");
    await click("draw-generate");
    expect(screen.getByTestId("draw-field-error-seed").textContent).toContain("-1");

    await typeInto("draw-seed", "-1");
    await typeInto("draw-base-url", "ftp://bad");
    await click("draw-generate");
    expect(screen.getByTestId("draw-field-error-baseUrl").textContent).toContain("http://");

    await typeInto("draw-base-url", "");
    await click("draw-generate");
    expect(screen.getByTestId("draw-field-error-baseUrl").textContent).toBe("请填写服务地址");

    expect(k.callsOf("media/imageGenerate")).toHaveLength(0);
  });
});

describe("生成：进度流 / 结果区 / 自动入库 / 历史", () => {
  it("提交 media.imageGenerate → 进度流更新阶段与百分比 → 结果区显示图片/种子/耗时 → 自动入库 → 刷新历史", async () => {
    const k = newKernel();
    setupDefaults(k, {
      provider: "sdwebui",
      baseUrl: "http://127.0.0.1:7860",
      defaults: { size: "512x512", steps: 24, cfgScale: 6.5, seed: -1, sampler: "Euler a" },
    });
    const ch = makeChannel();
    k.streams.set("media/imageProgress", (_args, signal) => ch.iterate(signal));
    const gen = deferred<JsonValue>();
    k.handlers.set("media/imageGenerate", () => gen.promise);
    const ingestCalls: JsonObject[] = [];
    k.handlers.set("gallery/ingestDraw", (args) => {
      ingestCalls.push(args);
      return { asset: { id: "drw-1" }, deduped: false };
    });
    let historyCalls = 0;
    k.handlers.set("gallery/drawHistory", () => {
      historyCalls += 1;
      if (historyCalls === 1) return { items: [], total: 0 };
      return {
        total: 1,
        items: [
          {
            id: "drw-1",
            legacyId: null,
            prompt: "a cat",
            image_path: "media/gallery/orig/ab/ab.png",
            relPath: "media/gallery/orig/ab/ab.png",
            createdAt: "2026-01-01T00:00:00.000Z",
            origin: "gallery",
            assetId: "drw-1",
            model: "sdxl",
            favorite: false,
            asset: {
              id: "drw-1",
              relPath: "media/gallery/orig/ab/ab.png",
              thumbPath: "media/gallery/thumbs/drw-1.webp",
            },
          },
        ],
      };
    });

    render(<DrawPanel {...makeProps(k)} />);
    await waitForm();
    await screen.findByTestId("draw-history-empty");

    await typeInto("draw-prompt", "a cat");
    await typeInto("draw-negative", "blurry");
    await click("draw-generate");

    expect(screen.getByTestId("draw-progress")).toBeTruthy();
    const genCalls = k.callsOf("media/imageGenerate");
    expect(genCalls).toHaveLength(1);
    // wire 形状：顶层键恰好是 Host 形参名 `request`（不是展平的请求对象）
    expect(Object.keys(genCalls[0] ?? {})).toEqual(["request"]);
    const args = reqOf(genCalls[0]);
    const jobId = String(args.jobId);
    expect(jobId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(args).toMatchObject({
      jobId,
      provider: "sdwebui",
      prompt: "a cat",
      negativePrompt: "blurry",
      size: "512x512",
      steps: 24,
      cfgScale: 6.5,
      seed: -1,
      sampler: "Euler a",
      baseUrl: "http://127.0.0.1:7860",
    });
    expect("apiKey" in args).toBe(false);
    expect(k.streamCalls).toHaveLength(1);
    expect(k.streamCalls[0]?.key).toBe("media/imageProgress");
    // stream wire 形状：{ request: { jobId } }
    expect(k.streamCalls[0]?.args).toEqual({ request: { jobId } });

    await pushEv(ch, { jobId, provider: "sdwebui", phase: "submitting", ts: 1 });
    await waitFor(() => {
      expect(screen.getByTestId("draw-progress-label").textContent).toBe("已提交任务…");
    });
    await pushEv(ch, { jobId, provider: "sdwebui", phase: "polling", attempt: 2, ts: 2 });
    await waitFor(() => {
      expect(screen.getByTestId("draw-progress-label").textContent).toBe("等待结果…");
      expect(screen.getByTestId("draw-progress-percent").textContent).toBe("38%");
    });
    await pushEv(ch, {
      jobId,
      provider: "sdwebui",
      phase: "downloading",
      step: 1,
      totalSteps: 2,
      ts: 3,
    });
    await waitFor(() => {
      expect(screen.getByTestId("draw-progress-label").textContent).toBe("下载图片…");
      expect(screen.getByTestId("draw-progress-percent").textContent).toBe("73%");
    });

    await act(async () => {
      gen.resolve({
        provider: "sdwebui",
        jobId,
        seed: 12345,
        images: [OK_IMAGE],
        elapsedMs: 2500,
      });
    });

    await screen.findByTestId("draw-result");
    expect(screen.getByTestId("draw-result-image-0").getAttribute("src")).toBe(
      "http://mcmedia.localhost/files/generated/gen-1.png"
    );
    expect(screen.getByTestId("draw-result-seed").textContent).toBe("种子 12345");
    expect(screen.getByTestId("draw-result-elapsed").textContent).toBe("耗时 2.5 秒");
    expect(screen.getByTestId("draw-result-meta").textContent).toContain("SD WebUI");
    expect(screen.getByTestId("draw-result-meta").textContent).toContain("尺寸 512x512");

    await waitFor(() => {
      expect(ingestCalls).toHaveLength(1);
    });
    // wire 形状：gallery/ingestDraw { request: <input> }
    expect(Object.keys(ingestCalls[0] ?? {})).toEqual(["request"]);
    expect(reqOf(ingestCalls[0])).toEqual({
      relPath: "generated/gen-1.png",
      prompt: "a cat",
      negative: "blurry",
      steps: 24,
      cfg: 6.5,
      size: "512x512",
      sampler: "Euler a",
      seed: 12345,
    });
    const openBtn = await screen.findByTestId("draw-result-open-0");
    expect(openBtn.textContent).toBe("在图库中查看");
    expect(screen.queryByTestId("draw-result-ingest-0")).toBeNull();
    expect(screen.getByTestId("draw-result-card-0").textContent).toContain("已存入图库");

    await waitFor(() => {
      expect(historyCalls).toBe(2);
    });
    await screen.findByTestId("draw-history-item-0");
    expect(screen.getByTestId("draw-history-thumb-0").getAttribute("src")).toBe(
      "http://mcmedia.localhost/files/media/gallery/thumbs/drw-1.webp"
    );
    expect(screen.getByTestId("draw-history-continue-0").textContent).toBe("a cat");
    expect(screen.getByTestId("draw-history-count").textContent).toBe("共 1 条");
    expect(k.streamCalls[0]?.signal?.aborted).toBe(true);
  });

  it("入库去重时显示「已在图库中（去重）」", async () => {
    const k = newKernel();
    setupDefaults(k, { provider: "sdwebui", baseUrl: "http://127.0.0.1:7860" });
    k.handlers.set("media/imageGenerate", () => ({
      provider: "sdwebui",
      jobId: "j",
      seed: null,
      images: [OK_IMAGE],
      elapsedMs: 300,
    }));
    k.handlers.set("gallery/ingestDraw", () => ({ asset: { id: "drw-1" }, deduped: true }));
    render(<DrawPanel {...makeProps(k)} />);
    await waitForm();
    await typeInto("draw-prompt", "dog");
    await click("draw-generate");
    await screen.findByTestId("draw-result-open-0");
    expect(screen.getByTestId("draw-result-card-0").textContent).toContain("已在图库中（去重）");
    expect(screen.getByTestId("draw-result-seed").textContent).toBe("随机种子");
    expect(screen.getByTestId("draw-result-elapsed").textContent).toBe("耗时 0.3 秒");
  });

  it("生成失败：已知错误码显示具体提示 + 原始消息；再次生成成功恢复；未知错误码走通用模板", async () => {
    const k = newKernel();
    setupDefaults(k, { provider: "sdwebui", baseUrl: "http://127.0.0.1:7860" });
    k.handlers.set("gallery/ingestDraw", () => ({ asset: { id: "drw-1" }, deduped: false }));
    let attempt = 0;
    k.handlers.set("media/imageGenerate", () => {
      attempt += 1;
      if (attempt === 1) throw codedError("media/runtime-not-running", "sd-server 端口未监听");
      if (attempt === 2) throw codedError("weird/code", "kaboom");
      return { provider: "sdwebui", jobId: "j", seed: 5, images: [OK_IMAGE], elapsedMs: 100 };
    });
    render(<DrawPanel {...makeProps(k)} />);
    await waitForm();
    await typeInto("draw-prompt", "a cat");

    await click("draw-generate");
    const errBox = await screen.findByTestId("draw-error");
    expect(errBox.textContent).toContain("本地 sd-server 未运行");
    expect(screen.getByTestId("draw-error-code").textContent).toBe("media/runtime-not-running");
    expect(screen.getByTestId("draw-error-detail").textContent).toBe("sd-server 端口未监听");
    // 失败后表单仍在，可直接重试
    expect(screen.getByTestId("draw-generate")).toBeTruthy();

    await click("draw-generate");
    await waitFor(() => {
      expect(screen.getByTestId("draw-error-title").textContent).toBe("生成失败：kaboom");
    });
    expect(screen.getByTestId("draw-error-code").textContent).toBe("weird/code");
    // 未知错误码走通用模板：消息已并入标题，不再单列 detail
    expect(screen.queryByTestId("draw-error-detail")).toBeNull();

    await click("draw-generate");
    await screen.findByTestId("draw-result");
    expect(screen.queryByTestId("draw-error")).toBeNull();
    expect(attempt).toBe(3);
  });

  it("生成接口返回空图片列表 → 视为失败（media/no-image），不入库", async () => {
    const k = newKernel();
    setupDefaults(k, { provider: "sdwebui", baseUrl: "http://127.0.0.1:7860" });
    k.handlers.set("media/imageGenerate", () => ({
      provider: "sdwebui",
      jobId: "j",
      seed: 1,
      images: [],
      elapsedMs: 10,
    }));
    render(<DrawPanel {...makeProps(k)} />);
    await waitForm();
    await typeInto("draw-prompt", "a cat");
    await click("draw-generate");
    await screen.findByTestId("draw-error");
    expect(screen.getByTestId("draw-error-code").textContent).toBe("media/no-image");
    expect(screen.getByTestId("draw-error-title").textContent).toContain("生成接口未返回图片");
    expect(k.callsOf("gallery/ingestDraw")).toHaveLength(0);
  });

  it("取消等待：显示已取消、中止进度订阅、迟到的结果被忽略且不入库", async () => {
    const k = newKernel();
    setupDefaults(k, { provider: "sdwebui", baseUrl: "http://127.0.0.1:7860" });
    const ch = makeChannel();
    k.streams.set("media/imageProgress", (_args, signal) => ch.iterate(signal));
    const gen = deferred<JsonValue>();
    k.handlers.set("media/imageGenerate", () => gen.promise);
    k.handlers.set("gallery/ingestDraw", () => ({ asset: { id: "drw-1" }, deduped: false }));

    render(<DrawPanel {...makeProps(k)} />);
    await waitForm();
    await typeInto("draw-prompt", "a cat");
    await click("draw-generate");
    expect(screen.getByTestId("draw-progress")).toBeTruthy();

    await click("draw-cancel");
    expect(screen.getByTestId("draw-canceled").textContent).toContain("已取消等待");
    expect(k.streamCalls[0]?.signal?.aborted).toBe(true);

    await act(async () => {
      gen.resolve({ provider: "sdwebui", jobId: "j", seed: 1, images: [OK_IMAGE], elapsedMs: 10 });
    });
    // 迟到结果被忽略
    expect(screen.queryByTestId("draw-result")).toBeNull();
    expect(screen.getByTestId("draw-canceled")).toBeTruthy();
    expect(k.callsOf("gallery/ingestDraw")).toHaveLength(0);
  });
});

describe("送入图库 / 继续编辑", () => {
  it("自动入库失败 → 显示原因与「送入图库」按钮；手动重试成功 → 「在图库中查看」跳转 #/gallery?asset=", async () => {
    const k = newKernel();
    setupDefaults(k, { provider: "sdwebui", baseUrl: "http://127.0.0.1:7860" });
    k.handlers.set("media/imageGenerate", () => ({
      provider: "sdwebui",
      jobId: "j",
      seed: 3,
      images: [OK_IMAGE],
      elapsedMs: 100,
    }));
    let ingestAttempt = 0;
    k.handlers.set("gallery/ingestDraw", () => {
      ingestAttempt += 1;
      if (ingestAttempt === 1) throw codedError("gallery/files-root-unavailable", "no files root");
      return { asset: { id: "drw-9" }, deduped: false };
    });
    const navigate = vi.fn((_hash: string, _opts?: { replace?: boolean }): void => undefined);

    render(<DrawPanel {...makeProps(k, { navigate })} />);
    await waitForm();
    await typeInto("draw-prompt", "a cat");
    await click("draw-generate");

    const retryBtn = await screen.findByTestId("draw-result-ingest-0");
    expect(retryBtn.textContent).toBe("送入图库");
    expect(screen.getByTestId("draw-result-card-0").textContent).toContain(
      "存入图库失败：no files root"
    );
    expect(screen.queryByTestId("draw-result-open-0")).toBeNull();

    await click("draw-result-ingest-0");
    const openBtn = await screen.findByTestId("draw-result-open-0");
    expect(openBtn.textContent).toBe("在图库中查看");
    expect(ingestAttempt).toBe(2);
    expect(k.callsOf("gallery/ingestDraw")).toHaveLength(2);

    await click("draw-result-open-0");
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate.mock.calls[0]?.[0]).toBe("#/gallery?asset=drw-9");
  });

  it("继续编辑：把结果任务的提示词/负向/尺寸/步数/CFG/实际种子/采样器/模型回填表单，保留当前服务商", async () => {
    const k = newKernel();
    setupDefaults(k, {
      provider: "sdwebui",
      baseUrl: "http://127.0.0.1:7860",
      defaults: { size: "512x512", steps: 24, cfgScale: 6.5, seed: -1, sampler: "Euler a" },
    });
    k.handlers.set("media/imageGenerate", () => ({
      provider: "sdwebui",
      jobId: "j",
      seed: 777,
      images: [OK_IMAGE],
      elapsedMs: 100,
    }));
    k.handlers.set("gallery/ingestDraw", () => ({ asset: { id: "drw-1" }, deduped: false }));

    render(<DrawPanel {...makeProps(k)} />);
    await waitForm();
    await typeInto("draw-prompt", "a cat");
    await typeInto("draw-negative", "blurry");
    await typeInto("draw-model", "sdxl");
    await click("draw-generate");
    await screen.findByTestId("draw-result");

    // 用户改了表单
    await typeInto("draw-prompt", "changed");
    await typeInto("draw-seed", "5");
    await typeInto("draw-steps", "99");
    await typeInto("draw-model", "other");

    await click("draw-result-continue-0");
    expect(inputValue("draw-prompt")).toBe("a cat");
    expect(inputValue("draw-negative")).toBe("blurry");
    expect(inputValue("draw-size")).toBe("512x512");
    expect(inputValue("draw-steps")).toBe("24");
    expect(inputValue("draw-cfg")).toBe("6.5");
    expect(inputValue("draw-seed")).toBe("777");
    expect(inputValue("draw-sampler")).toBe("Euler a");
    expect(inputValue("draw-model")).toBe("sdxl");
    expect(inputValue("draw-provider")).toBe("sdwebui");
  });
});

describe("服务商切换与连接测试", () => {
  it("切到 sdwebui：baseUrl 填默认地址并持久化 saveConfig；probe 在线/离线/失败三态；openai-images 才显示 API Key", async () => {
    const k = newKernel();
    setupDefaults(k, {});
    let probeMode: "online" | "offline" | "error" = "online";
    k.handlers.set("media/imageProbe", () => {
      if (probeMode === "error") throw codedError("media/not-configured", "未配置服务地址");
      if (probeMode === "offline")
        return { provider: "sdwebui", online: false, models: [], samplers: [] };
      return {
        provider: "sdwebui",
        online: true,
        models: ["m1", "m2"],
        samplers: ["Euler a"],
        port: 7860,
      };
    });
    render(<DrawPanel {...makeProps(k)} />);
    await waitForm();
    // 初始 openai-images：显示 API Key，baseUrl 空（配置值）
    expect(screen.getByTestId("draw-api-key")).toBeTruthy();
    expect(inputValue("draw-base-url")).toBe("");

    await typeInto("draw-provider", "sdwebui");
    expect(inputValue("draw-base-url")).toBe("http://127.0.0.1:7860");
    await waitFor(() => {
      expect(k.callsOf("media/saveConfig")).toHaveLength(1);
    });
    // wire 形状：media/saveConfig { request: { patch } }
    expect(k.callsOf("media/saveConfig")[0]).toEqual({
      request: { patch: { provider: "sdwebui" } },
    });
    expect(screen.queryByTestId("draw-api-key")).toBeNull();
    expect(screen.getByTestId("draw-model")).toBeTruthy();
    expect(screen.getByTestId("draw-provider-desc").textContent).toContain(
      "Stable Diffusion WebUI"
    );

    await click("draw-probe");
    const status = await screen.findByTestId("draw-probe-status");
    expect(status.textContent).toBe("在线 · 2 个模型 · 1 个采样器");
    expect(status.getAttribute("data-online")).toBe("true");
    // wire 形状：media/imageProbe { request: { provider, baseUrl, apiKey? } }
    expect(k.callsOf("media/imageProbe")[0]).toEqual({
      request: { provider: "sdwebui", baseUrl: "http://127.0.0.1:7860" },
    });
    expect(document.querySelectorAll("#draw-sampler-options option")).toHaveLength(1);
    expect(document.querySelectorAll("#draw-model-options option")).toHaveLength(2);

    probeMode = "offline";
    await click("draw-probe");
    await waitFor(() => {
      expect(screen.getByTestId("draw-probe-status").textContent).toBe(
        "未连接（服务未启动或地址不可达）"
      );
    });
    expect(screen.getByTestId("draw-probe-status").getAttribute("data-online")).toBe("false");

    probeMode = "error";
    await click("draw-probe");
    await waitFor(() => {
      expect(screen.getByTestId("draw-probe-status").textContent).toBe(
        "连接测试失败：未配置服务地址"
      );
    });

    // 切回 openai-images（= 已保存配置的 provider）：沿用配置的 baseUrl（空串），输入 apiKey 后 probe 透传；
    // 空 baseUrl 不发送（由 media 回退到默认地址）。
    await typeInto("draw-provider", "openai-images");
    expect(inputValue("draw-base-url")).toBe("");
    await waitFor(() => {
      expect(screen.getByTestId("draw-api-key")).toBeTruthy();
    });
    await typeInto("draw-api-key", "sk-test");
    probeMode = "online";
    await click("draw-probe");
    await waitFor(() => {
      expect(k.callsOf("media/imageProbe")).toHaveLength(4);
    });
    expect(k.callsOf("media/imageProbe")[3]).toEqual({
      request: { provider: "openai-images", apiKey: "sk-test" },
    });
  });

  it("已保存密钥时 apiKey 占位显示掩码；配置 provider 与配置一致时沿用配置 baseUrl", async () => {
    const k = newKernel();
    setupDefaults(k, {
      provider: "openai-images",
      baseUrl: "https://img.example.com/v1",
      key: { configured: true, masked: "sk-…abcd" },
    });
    render(<DrawPanel {...makeProps(k)} />);
    await waitForm();
    expect(inputValue("draw-base-url")).toBe("https://img.example.com/v1");
    const keyInput = screen.getByTestId("draw-api-key");
    expect(keyInput.getAttribute("placeholder")).toBe("已保存密钥 sk-…abcd，留空保持不变");
    expect(screen.getByTestId("draw-provider-desc").textContent).toContain("OpenAI Images API");
  });
});

describe("内置 sd-server（sd-local，经 runtimes）", () => {
  it("状态来自 runtimes.sdStatus；启动/停止经 componentsStart/Stop；生成请求 provider=sd-local 且不带 baseUrl/model", async () => {
    const k = newKernel();
    setupDefaults(k, {
      provider: "sd-local",
      sd: { serverPath: "", modelPath: "C:/models/sd.safetensors", port: 0 },
    });
    let running = false;
    k.handlers.set("runtimes/sdStatus", () =>
      running
        ? { running: true, port: 7861, pid: 42, error: null }
        : { running: false, port: null, pid: null, error: null }
    );
    k.handlers.set("runtimes/componentsStart", () => {
      running = true;
      return { running: true, port: 7861, pid: 42, error: null };
    });
    k.handlers.set("runtimes/componentsStop", () => {
      running = false;
      return null;
    });
    k.handlers.set("media/imageGenerate", () => ({
      provider: "sd-local",
      jobId: "j",
      seed: 9,
      images: [OK_IMAGE],
      elapsedMs: 50,
    }));
    k.handlers.set("gallery/ingestDraw", () => ({ asset: { id: "drw-1" }, deduped: false }));

    render(<DrawPanel {...makeProps(k)} />);
    await waitForm();
    expect(screen.getByTestId("draw-sd-status").textContent).toBe("未运行");
    expect(screen.queryByTestId("draw-model")).toBeNull();
    expect(screen.queryByTestId("draw-base-url")).toBeNull();
    expect((screen.getByTestId("draw-sd-stop") as HTMLButtonElement).disabled).toBe(true);

    await click("draw-sd-start");
    await waitFor(() => {
      expect(screen.getByTestId("draw-sd-status").textContent).toBe("运行中 · 端口 7861");
    });
    // wire 形状：runtimes/componentsStart { request: { component, config } }
    expect(k.callsOf("runtimes/componentsStart")[0]).toEqual({
      request: { component: "sdcpp", config: { modelPath: "C:/models/sd.safetensors" } },
    });
    expect((screen.getByTestId("draw-sd-start") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("draw-sd-stop") as HTMLButtonElement).disabled).toBe(false);

    // sd-local 出图：不发送 baseUrl/model/apiKey
    await typeInto("draw-prompt", "a cat");
    await click("draw-generate");
    const genCall = k.callsOf("media/imageGenerate")[0] ?? {};
    expect(Object.keys(genCall)).toEqual(["request"]);
    const genArgs = reqOf(genCall);
    expect(genArgs).toMatchObject({ provider: "sd-local", prompt: "a cat" });
    expect("baseUrl" in genArgs).toBe(false);
    expect("model" in genArgs).toBe(false);
    expect("apiKey" in genArgs).toBe(false);
    await screen.findByTestId("draw-result");

    await click("draw-sd-stop");
    await waitFor(() => {
      expect(screen.getByTestId("draw-sd-status").textContent).toBe("未运行");
    });
    // wire 形状：runtimes/componentsStop { request: { component: 'sdcpp' } }
    expect(k.callsOf("runtimes/componentsStop")[0]).toEqual({
      request: { component: "sdcpp" },
    });

    const statusCallsBefore = k.callsOf("runtimes/sdStatus").length;
    await click("draw-sd-refresh");
    await waitFor(() => {
      expect(k.callsOf("runtimes/sdStatus").length).toBe(statusCallsBefore + 1);
    });
  });

  it("sd-local 未配置模型路径时点击启动：本地提示、不调用 componentsStart", async () => {
    const k = newKernel();
    setupDefaults(k, { provider: "sd-local", sd: { modelPath: "" } });
    render(<DrawPanel {...makeProps(k)} />);
    await waitForm();
    await click("draw-sd-start");
    expect(screen.getByTestId("draw-sd-error").textContent).toBe(
      "请先在「设置 → 绘图」中配置 sd-server 模型路径"
    );
    expect(k.callsOf("runtimes/componentsStart")).toHaveLength(0);
  });

  it("sd-server 启停失败（rpc 抛错）→ 在 sd 盒内显示错误消息", async () => {
    const k = newKernel();
    setupDefaults(k, {
      provider: "sd-local",
      sd: { modelPath: "C:/models/sd.safetensors", port: 7862 },
    });
    k.handlers.set("runtimes/componentsStart", () => {
      throw codedError("host/failed", "spawn failed");
    });
    render(<DrawPanel {...makeProps(k)} />);
    await waitForm();
    await click("draw-sd-start");
    await waitFor(() => {
      expect(screen.getByTestId("draw-sd-error").textContent).toContain("spawn failed");
    });
    // 指定了 port 时下发 port；serverPath 为空不下发
    expect(k.callsOf("runtimes/componentsStart")[0]).toEqual({
      request: {
        component: "sdcpp",
        config: { modelPath: "C:/models/sd.safetensors", port: 7862 },
      },
    });
    expect(screen.getByTestId("draw-sd-status").textContent).toBe("未运行");
  });
});

describe("历史（gallery.drawHistory 合并 mychat_draw）", () => {
  const LEGACY_ITEM = {
    id: "draw-1",
    legacyId: "1",
    prompt: "old cat",
    image_path: "C:/legacy/old.png",
    relPath: "generated/old.png",
    createdAt: "2025-12-01T08:30:00.000Z",
    origin: "legacy",
    assetId: "draw-1",
    model: null,
    favorite: false,
    asset: { id: "draw-1", relPath: "generated/old.png", thumbPath: "generated/old.png" },
  };
  const GALLERY_ITEM = {
    id: "drw-2",
    legacyId: null,
    prompt: "new dog",
    image_path: "media/gallery/orig/ab/xx.png",
    relPath: "media/gallery/orig/ab/xx.png",
    createdAt: "2026-01-01T10:00:00.000Z",
    origin: "gallery",
    assetId: "drw-2",
    model: "sdxl",
    favorite: false,
    asset: {
      id: "drw-2",
      relPath: "media/gallery/orig/ab/xx.png",
      thumbPath: "media/gallery/thumbs/drw-2.webp",
    },
  };

  it("legacy + gallery 合并视图：缩略图/来源徽标/计数；点击回填提示词并由 gallery.get 补齐参数；补齐失败给出提示", async () => {
    const k = newKernel();
    setupDefaults(k, { provider: "sdwebui", baseUrl: "http://127.0.0.1:7860" });
    k.handlers.set("gallery/drawHistory", () => ({ items: [LEGACY_ITEM, GALLERY_ITEM], total: 2 }));
    k.handlers.set("gallery/get", (args) => {
      if (args.id === "draw-1") {
        return {
          id: "draw-1",
          relPath: "generated/old.png",
          thumbPath: "generated/old.png",
          prompt: "old cat",
          sourceRef: {
            prompt: "old cat",
            negative: "blurry",
            model: "sd15",
            steps: 30,
            cfg: 6.5,
            seed: 123,
            sampler: "Euler a",
            size: "768x768",
          },
        };
      }
      throw codedError("gallery/asset-not-found", "missing");
    });

    render(<DrawPanel {...makeProps(k)} />);
    await waitForm();
    await screen.findByTestId("draw-history-item-0");
    expect(screen.getAllByTestId(/^draw-history-item-/)).toHaveLength(2);
    expect(screen.getByTestId("draw-history-thumb-0").getAttribute("src")).toBe(
      "http://mcmedia.localhost/files/generated/old.png"
    );
    expect(screen.getByTestId("draw-history-thumb-1").getAttribute("src")).toBe(
      "http://mcmedia.localhost/files/media/gallery/thumbs/drw-2.webp"
    );
    expect(screen.getByTestId("draw-history-origin-0").textContent).toBe("旧数据");
    expect(screen.getByTestId("draw-history-origin-1").textContent).toBe("图库");
    expect(screen.getByTestId("draw-history-count").textContent).toBe("共 2 条");
    expect(screen.getByTestId("draw-history-continue-1").textContent).toBe("new dog");
    // wire 形状：gallery/drawHistory { options: … }；gallery/get { id }
    expect(k.callsOf("gallery/drawHistory")[0]).toEqual({ options: { limit: 100 } });

    // 点击旧记录 → 先回填提示词/模型，再经 gallery.get 补齐 sourceRef
    await click("draw-history-continue-0");
    expect(inputValue("draw-prompt")).toBe("old cat");
    await waitFor(() => {
      expect(inputValue("draw-steps")).toBe("30");
    });
    expect(k.callsOf("gallery/get")[0]).toEqual({ id: "draw-1" });
    expect(inputValue("draw-negative")).toBe("blurry");
    expect(inputValue("draw-cfg")).toBe("6.5");
    expect(inputValue("draw-seed")).toBe("123");
    expect(inputValue("draw-sampler")).toBe("Euler a");
    expect(inputValue("draw-model")).toBe("sd15");
    expect(inputValue("draw-size")).toBe("768x768");

    // 点击图库记录但 gallery.get 失败 → 只回填提示词并给提示
    await click("draw-history-continue-1");
    expect(inputValue("draw-prompt")).toBe("new dog");
    await waitFor(() => {
      expect(screen.getByTestId("draw-notice").textContent).toBe("无法读取完整参数，已回填提示词");
    });
    expect(inputValue("draw-steps")).toBe("30");
  });

  it("历史加载失败 → 错误态 + 重试成功；刷新按钮重新拉取", async () => {
    const k = newKernel();
    setupDefaults(k);
    let calls = 0;
    k.handlers.set("gallery/drawHistory", () => {
      calls += 1;
      if (calls === 1) throw codedError("gallery/internal", "db locked");
      if (calls === 2) return { items: [], total: 0 };
      return { items: [GALLERY_ITEM], total: 1 };
    });
    render(<DrawPanel {...makeProps(k)} />);
    await waitForm();
    const err = await screen.findByTestId("draw-history-error");
    expect(err.textContent).toContain("加载历史失败");
    expect(err.textContent).toContain("db locked");

    await click("draw-history-retry");
    await screen.findByTestId("draw-history-empty");
    expect(screen.queryByTestId("draw-history-error")).toBeNull();

    await click("draw-history-refresh");
    await screen.findByTestId("draw-history-item-0");
    expect(calls).toBe(3);
  });
});

describe("深链参数与英文回退", () => {
  it("?prompt=… 等查询参数在首次加载后回填表单（provider 覆盖时用其默认地址）", async () => {
    const k = newKernel();
    setupDefaults(k, { provider: "openai-images", baseUrl: "" });
    const params = new URLSearchParams(
      "prompt=a%20cat&negative=blurry&size=768x768&steps=12&cfg=5.5&seed=7&sampler=Euler%20a&provider=sdwebui"
    );
    render(<DrawPanel {...makeProps(k, { params })} />);
    await waitForm();
    expect(inputValue("draw-prompt")).toBe("a cat");
    expect(inputValue("draw-negative")).toBe("blurry");
    expect(inputValue("draw-size")).toBe("768x768");
    expect(inputValue("draw-steps")).toBe("12");
    expect(inputValue("draw-cfg")).toBe("5.5");
    expect(inputValue("draw-seed")).toBe("7");
    expect(inputValue("draw-sampler")).toBe("Euler a");
    expect(inputValue("draw-provider")).toBe("sdwebui");
    expect(inputValue("draw-base-url")).toBe("http://127.0.0.1:7860");
  });

  it("英文 locale：未注册全局 i18n 时回退 drawV6Messages 的 en 文案", async () => {
    const k = newKernel();
    setupDefaults(k);
    render(<DrawPanel {...makeProps(k, { i18n: enI18n })} />);
    await waitForm();
    expect(screen.getByTestId("panel-draw").querySelector("h1")?.textContent).toBe("Draw");
    expect(screen.getByTestId("draw-generate").textContent).toBe("Generate");
    expect(screen.getByTestId("draw-probe").textContent).toBe("Test connection");
    expect(screen.getByTestId("draw-empty").textContent).toContain("Generated images appear here");
  });
});

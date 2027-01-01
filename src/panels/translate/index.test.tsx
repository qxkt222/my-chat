// @vitest-environment jsdom
// src/panels/translate/index.test.tsx — 翻译面板用例（W7-C；三态 / 引擎切换 / 语言码映射 / 错误边界 / 降级）。
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import type { PanelHostApi } from "@/host/types";
import type { PanelI18n, PanelProps } from "../types";
import { createPanelEventBus } from "../host";
import { deferred } from "@/test/helpers";
import { translateV6Messages } from "@/lib/i18n/v6/translate";
import TranslatePanel from "./index";

type Handler = (args: JsonObject) => unknown | Promise<unknown>;

interface RpcCall {
  ns: string;
  method: string;
  args: JsonObject;
}

function createKernel(handlers: Record<string, Handler>) {
  const calls: RpcCall[] = [];
  const table = { ...handlers };
  const rpc = vi.fn(
    async (ns: string, method: string, args: JsonObject = {}): Promise<JsonValue> => {
      calls.push({ ns, method, args });
      const handler = table[`${ns}/${method}`];
      if (handler === undefined) {
        throw Object.assign(new Error(`unhandled ${ns}/${method}`), { code: "test/unhandled" });
      }
      return (await handler(args)) as JsonValue;
    }
  );
  const kernel: KernelClient = {
    rpc: rpc as unknown as KernelClient["rpc"],
    stream: () =>
      (async function* () {
        /* no stream frames in tests */
      })(),
    events: () =>
      (async function* () {
        /* no events in tests */
      })(),
    status: () => ({
      state: "ready",
      version: "0.6.0",
      dshVersion: "0.4.0-rc.2",
      latencyMs: 1,
      generation: 1,
    }),
    subscribeStatus: () => () => undefined,
  };
  return { kernel, calls, table };
}

function createHost() {
  const clip: string[] = [];
  const clipboardWrite = vi.fn(async (text: string): Promise<void> => {
    clip.push(text);
  });
  const host = {
    clipboard: {
      writeText: clipboardWrite,
      readText: vi.fn(async () => ""),
      readImage: vi.fn(async () => null),
    },
    opener: {
      openUrl: vi.fn(async () => undefined),
      revealPath: vi.fn(async () => undefined),
    },
  } as unknown as PanelHostApi;
  return { host, clip, clipboardWrite };
}

const I18N: PanelI18n = { t: (key) => key, locale: "zh-CN" };

const CONFIG = {
  engine: "google",
  libreUrl: "",
  proxyUrl: "",
  localBaseUrl: "",
  localModel: "",
  localSystemPrompt: "",
  localTemperature: 0.3,
  localTimeoutSecs: 120,
};

const KEYS_EMPTY = {
  deepl_key: { configured: false },
  translate_local_key: { configured: false },
};

const CATALOG = {
  engines: [
    { id: "google", name: "Google 翻译", needsKey: false, needsUrl: false, description: "" },
    { id: "deepl", name: "DeepL", needsKey: true, needsUrl: false, description: "" },
    { id: "libre", name: "LibreTranslate", needsKey: false, needsUrl: true, description: "" },
    { id: "local", name: "本地模型", needsKey: false, needsUrl: true, description: "" },
    { id: "auxiliary", name: "辅助模型", needsKey: false, needsUrl: false, description: "" },
  ],
  defaults: CONFIG,
  secretKeys: [],
};

function baseHandlers(): Record<string, Handler> {
  return {
    "translate/listEngines": () => CATALOG,
    "translate/getConfig": () => ({ config: { ...CONFIG }, keys: KEYS_EMPTY }),
  };
}

function makeProps(
  kernel: KernelClient,
  host: PanelHostApi,
  overrides: { params?: string; navigate?: (hash: string) => void } = {}
): PanelProps {
  return {
    panelId: "translate",
    params: new URLSearchParams(overrides.params ?? ""),
    navigate: overrides.navigate ?? vi.fn(),
    host,
    kernel,
    i18n: I18N,
    events: createPanelEventBus(),
  };
}

async function renderReady(handlers: Record<string, Handler>, params = "") {
  const k = createKernel(handlers);
  const h = createHost();
  const navigate = vi.fn();
  render(<TranslatePanel {...makeProps(k.kernel, h.host, { params, navigate })} />);
  await screen.findByTestId("translate-engine");
  return { ...k, ...h, navigate };
}

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  cleanup();
});

describe("TranslatePanel 三态", () => {
  it("先显示加载态，引擎清单与配置就绪后渲染双栏工作区", async () => {
    const gate = deferred<unknown>();
    const handlers = baseHandlers();
    handlers["translate/listEngines"] = () => gate.promise;
    const k = createKernel(handlers);
    const h = createHost();
    render(<TranslatePanel {...makeProps(k.kernel, h.host)} />);

    expect(screen.getByTestId("translate-loading")).toBeTruthy();
    expect(screen.getByTestId("translate-loading").textContent).toContain("正在加载翻译引擎…");

    gate.resolve(CATALOG);
    await screen.findByTestId("translate-engine");
    expect(screen.queryByTestId("translate-loading")).toBeNull();
    expect((screen.getByTestId("translate-engine") as HTMLSelectElement).value).toBe("google");
    expect((screen.getByTestId("translate-target") as HTMLSelectElement).value).toBe("zh-CN");
    expect((screen.getByTestId("translate-source") as HTMLTextAreaElement).value).toBe("");
    expect(screen.getByTestId("translate-submit")).toHaveProperty("disabled", true);
    // 先调 listEngines + getConfig，均为空参
    expect(k.calls.map((c) => `${c.ns}/${c.method}`)).toEqual([
      "translate/listEngines",
      "translate/getConfig",
    ]);
    expect(k.calls[0]?.args).toEqual({});
  });

  it("加载失败显示错误态（角色 alert + 原因），点重试后恢复就绪", async () => {
    let fail = true;
    const handlers = baseHandlers();
    handlers["translate/listEngines"] = () => {
      if (fail) throw Object.assign(new Error("内核暂不可用"), { code: "translate/internal" });
      return CATALOG;
    };
    const k = createKernel(handlers);
    const h = createHost();
    render(<TranslatePanel {...makeProps(k.kernel, h.host)} />);

    const alert = await screen.findByTestId("translate-load-error");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("加载翻译配置失败");
    expect(alert.textContent).toContain("内核暂不可用");

    fail = false;
    fireEvent.click(screen.getByTestId("translate-retry"));
    await screen.findByTestId("translate-engine");
    expect(screen.queryByTestId("translate-load-error")).toBeNull();
  });
});

describe("TranslatePanel 语言与翻译", () => {
  it("未手动选择目标语言时按原文语种自动建议（中文→en，英文→zh-CN），手动选择后不再改动", async () => {
    await renderReady(baseHandlers());
    const source = screen.getByTestId("translate-source");
    const target = screen.getByTestId("translate-target") as HTMLSelectElement;

    fireEvent.change(source, { target: { value: "你好，世界" } });
    expect(target.value).toBe("en");
    fireEvent.change(source, { target: { value: "Hello world" } });
    expect(target.value).toBe("zh-CN");

    fireEvent.change(target, { target: { value: "ja" } });
    fireEvent.change(source, { target: { value: "再见了" } });
    expect(target.value).toBe("ja");
  });

  it("翻译调用 translate/translate（wire request 携带映射后的语言码）并把译文写入右栏与元信息", async () => {
    const handlers = baseHandlers();
    handlers["translate/translate"] = (args) => {
      const request = args.request as Record<string, unknown>;
      return {
        engine: "google",
        targetLang: request.targetLang,
        text: "你好，世界",
        chunks: 2,
        elapsedMs: 87,
        proxyIgnored: false,
      };
    };
    const { calls } = await renderReady(handlers);

    fireEvent.change(screen.getByTestId("translate-source"), { target: { value: "Hello world" } });
    fireEvent.click(screen.getByTestId("translate-submit"));

    await waitFor(() => {
      expect((screen.getByTestId("translate-output") as HTMLTextAreaElement).value).toBe(
        "你好，世界"
      );
    });
    const call = calls.find((c) => c.ns === "translate" && c.method === "translate");
    expect(call?.args).toEqual({
      request: { text: "Hello world", targetLang: "zh-CN", engine: "google" },
    });
    const meta = screen.getByTestId("translate-meta");
    expect(meta.textContent).toContain("2 块");
    expect(meta.textContent).toContain("87 ms");
    expect(screen.queryByTestId("translate-error")).toBeNull();
  });

  it("翻译中先显示忙碌态并清空旧译文；成功后恢复按钮可用", async () => {
    const gate = deferred<unknown>();
    const handlers = baseHandlers();
    let first = true;
    handlers["translate/translate"] = () => {
      if (first) {
        first = false;
        return gate.promise;
      }
      return {
        engine: "google",
        targetLang: "zh-CN",
        text: "ok",
        chunks: 1,
        elapsedMs: 1,
        proxyIgnored: false,
      };
    };
    await renderReady(handlers);
    fireEvent.change(screen.getByTestId("translate-source"), { target: { value: "one" } });
    fireEvent.click(screen.getByTestId("translate-submit"));
    expect(screen.getByTestId("translate-busy").textContent).toBe("翻译中…");
    expect(screen.getByTestId("translate-submit")).toHaveProperty("disabled", true);

    gate.resolve({
      engine: "google",
      targetLang: "zh-CN",
      text: "第一段",
      chunks: 1,
      elapsedMs: 5,
      proxyIgnored: false,
    });
    await waitFor(() => {
      expect((screen.getByTestId("translate-output") as HTMLTextAreaElement).value).toBe("第一段");
    });
    expect(screen.queryByTestId("translate-busy")).toBeNull();
    expect(screen.getByTestId("translate-submit")).toHaveProperty("disabled", false);
  });

  it("翻译失败显示错误码与文案；再次点击重试可成功并清除错误", async () => {
    let attempt = 0;
    const handlers = baseHandlers();
    handlers["translate/translate"] = () => {
      attempt += 1;
      if (attempt === 1) {
        throw Object.assign(new Error("未配置辅助模型或主模型"), {
          code: "translate/not-configured",
        });
      }
      return {
        engine: "google",
        targetLang: "zh-CN",
        text: "恢复了",
        chunks: 1,
        elapsedMs: 3,
        proxyIgnored: false,
      };
    };
    await renderReady(handlers);
    fireEvent.change(screen.getByTestId("translate-source"), { target: { value: "retry me" } });
    fireEvent.click(screen.getByTestId("translate-submit"));

    const alert = await screen.findByTestId("translate-error");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("翻译失败");
    expect(alert.textContent).toContain("translate/not-configured");
    expect(alert.textContent).toContain("未配置辅助模型或主模型");
    expect(screen.queryByTestId("translate-meta")).toBeNull();

    fireEvent.click(screen.getByTestId("translate-submit"));
    await waitFor(() => {
      expect((screen.getByTestId("translate-output") as HTMLTextAreaElement).value).toBe("恢复了");
    });
    expect(screen.queryByTestId("translate-error")).toBeNull();
  });

  it("Ctrl+Enter 触发翻译；纯空白输入禁用提交按钮", async () => {
    const handlers = baseHandlers();
    handlers["translate/translate"] = () => ({
      engine: "google",
      targetLang: "zh-CN",
      text: "done",
      chunks: 1,
      elapsedMs: 2,
      proxyIgnored: false,
    });
    const { calls } = await renderReady(handlers);
    const source = screen.getByTestId("translate-source");
    fireEvent.change(source, { target: { value: "   \n  " } });
    expect(screen.getByTestId("translate-submit")).toHaveProperty("disabled", true);

    fireEvent.change(source, { target: { value: "shortcut" } });
    fireEvent.keyDown(source, { key: "Enter", ctrlKey: true });
    await waitFor(() => {
      expect(calls.some((c) => c.method === "translate")).toBe(true);
    });
    await waitFor(() => {
      expect((screen.getByTestId("translate-output") as HTMLTextAreaElement).value).toBe("done");
    });
  });

  it("复制、替换原文、追加到原文、清空 均按预期作用于文本区", async () => {
    const handlers = baseHandlers();
    handlers["translate/translate"] = () => ({
      engine: "google",
      targetLang: "zh-CN",
      text: "译文甲",
      chunks: 1,
      elapsedMs: 1,
      proxyIgnored: false,
    });
    const { clipboardWrite } = await renderReady(handlers);
    const source = screen.getByTestId("translate-source") as HTMLTextAreaElement;
    fireEvent.change(source, { target: { value: "原文" } });
    fireEvent.click(screen.getByTestId("translate-submit"));
    await waitFor(() => {
      expect((screen.getByTestId("translate-output") as HTMLTextAreaElement).value).toBe("译文甲");
    });

    fireEvent.click(screen.getByTestId("translate-copy"));
    await waitFor(() => {
      expect(clipboardWrite).toHaveBeenCalledWith("译文甲");
    });
    expect(screen.getByTestId("translate-copy").textContent).toContain("已复制");

    fireEvent.click(screen.getByTestId("translate-append"));
    expect(source.value).toBe("原文\n译文甲");

    fireEvent.click(screen.getByTestId("translate-replace"));
    expect(source.value).toBe("译文甲");

    fireEvent.click(screen.getByTestId("translate-clear"));
    expect(source.value).toBe("");
    expect((screen.getByTestId("translate-output") as HTMLTextAreaElement).value).toBe("");
    expect(screen.getByTestId("translate-submit")).toHaveProperty("disabled", true);
  });
});

describe("TranslatePanel 引擎配置（translate ns）", () => {
  it("切换引擎走 saveConfig；DeepL 引擎把 en 映射为 EN，并展示已配置的密钥掩码", async () => {
    const handlers = baseHandlers();
    handlers["translate/saveConfig"] = (args) => {
      const request = args.request as { patch?: { engine?: string } };
      return {
        config: { ...CONFIG, engine: request.patch?.engine ?? "google" },
        keys: {
          deepl_key: { configured: true, masked: "sk-****abcd" },
          translate_local_key: { configured: false },
        },
      };
    };
    handlers["translate/translate"] = (args) => {
      const request = args.request as Record<string, unknown>;
      return {
        engine: "deepl",
        targetLang: request.targetLang,
        text: "Hello",
        chunks: 1,
        elapsedMs: 9,
        proxyIgnored: false,
      };
    };
    const { calls } = await renderReady(handlers);

    fireEvent.change(screen.getByTestId("translate-engine"), { target: { value: "deepl" } });
    await waitFor(() => {
      expect(calls.some((c) => c.method === "saveConfig")).toBe(true);
    });
    const saveCall = calls.find((c) => c.method === "saveConfig");
    expect(saveCall?.args).toEqual({ request: { patch: { engine: "deepl" } } });
    expect((screen.getByTestId("translate-engine") as HTMLSelectElement).value).toBe("deepl");

    fireEvent.click(screen.getByTestId("translate-toggle-settings"));
    expect(screen.getByTestId("translate-deepl-status").textContent).toBe("已配置 sk-****abcd");

    fireEvent.change(screen.getByTestId("translate-source"), { target: { value: "你好" } });
    fireEvent.click(screen.getByTestId("translate-submit"));
    await waitFor(() => {
      expect((screen.getByTestId("translate-output") as HTMLTextAreaElement).value).toBe("Hello");
    });
    const translateCall = calls.find((c) => c.method === "translate");
    expect(translateCall?.args).toEqual({
      request: { text: "你好", targetLang: "EN", engine: "deepl" },
    });
  });

  it("切换引擎保存失败时回滚到原引擎", async () => {
    const handlers = baseHandlers();
    handlers["translate/saveConfig"] = () => {
      throw Object.assign(new Error("未知引擎"), { code: "translate/invalid-argument" });
    };
    await renderReady(handlers);
    const select = screen.getByTestId("translate-engine") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "libre" } });
    await waitFor(() => {
      expect(select.value).toBe("google");
    });
  });

  it("DeepL 密钥经 saveConfig keys 写入与清除，输入框不回显", async () => {
    const handlers = baseHandlers();
    handlers["translate/getConfig"] = () => ({
      config: { ...CONFIG, engine: "deepl" },
      keys: { deepl_key: { configured: false }, translate_local_key: { configured: false } },
    });
    let configured = false;
    handlers["translate/saveConfig"] = (args) => {
      const request = args.request as { keys?: { deepl_key?: string | null } };
      const key = request.keys?.deepl_key;
      configured = typeof key === "string" && key !== "";
      return {
        config: { ...CONFIG, engine: "deepl" },
        keys: {
          deepl_key: configured
            ? { configured: true, masked: "sk-****wxyz" }
            : { configured: false },
          translate_local_key: { configured: false },
        },
      };
    };
    const { calls } = await renderReady(handlers);
    fireEvent.click(screen.getByTestId("translate-toggle-settings"));
    expect(screen.getByTestId("translate-deepl-status").textContent).toBe("未配置");

    const keyInput = screen.getByTestId("translate-deepl-key") as HTMLInputElement;
    expect(keyInput.type).toBe("password");
    fireEvent.change(keyInput, { target: { value: "sk-secret-wxyz" } });
    fireEvent.click(screen.getByTestId("translate-deepl-save"));

    await waitFor(() => {
      expect(screen.getByTestId("translate-deepl-status").textContent).toBe("已配置 sk-****wxyz");
    });
    expect(calls.find((c) => c.method === "saveConfig")?.args).toEqual({
      request: { keys: { deepl_key: "sk-secret-wxyz" } },
    });
    expect(keyInput.value).toBe("");

    fireEvent.click(screen.getByTestId("translate-deepl-clear"));
    await waitFor(() => {
      expect(screen.getByTestId("translate-deepl-status").textContent).toBe("未配置");
    });
    expect(calls.filter((c) => c.method === "saveConfig").at(-1)?.args).toEqual({
      request: { keys: { deepl_key: null } },
    });
  });

  it("本地引擎：拉取模型（probeLocal）并点选模型后保存地址与模型", async () => {
    const handlers = baseHandlers();
    handlers["translate/getConfig"] = () => ({
      config: {
        ...CONFIG,
        engine: "local",
        localBaseUrl: "http://127.0.0.1:11434",
        localModel: "",
      },
      keys: KEYS_EMPTY,
    });
    handlers["translate/probeLocal"] = () => ({
      models: ["qwen2.5:7b", "llama3.1:8b"],
      url: "http://127.0.0.1:11434/v1/models",
    });
    handlers["translate/saveConfig"] = (args) => {
      const request = args.request as { patch?: Record<string, unknown> };
      return {
        config: { ...CONFIG, engine: "local", ...(request.patch ?? {}) },
        keys: KEYS_EMPTY,
      };
    };
    const { calls } = await renderReady(handlers);
    fireEvent.click(screen.getByTestId("translate-toggle-settings"));
    fireEvent.click(screen.getByTestId("translate-local-probe"));

    await screen.findByTestId("translate-local-models");
    expect(calls.find((c) => c.method === "probeLocal")?.args).toEqual({
      request: { baseUrl: "http://127.0.0.1:11434" },
    });
    fireEvent.click(screen.getByText("qwen2.5:7b"));
    expect((screen.getByTestId("translate-local-model") as HTMLInputElement).value).toBe(
      "qwen2.5:7b"
    );

    fireEvent.click(screen.getByTestId("translate-local-save"));
    await waitFor(() => {
      expect(calls.filter((c) => c.method === "saveConfig").at(-1)?.args).toEqual({
        request: { patch: { localBaseUrl: "http://127.0.0.1:11434", localModel: "qwen2.5:7b" } },
      });
    });
  });

  it("辅助模型引擎展示路由目标，并可跳转模型面板；代理未生效时有提示", async () => {
    const handlers = baseHandlers();
    handlers["translate/getConfig"] = () => ({
      config: { ...CONFIG, engine: "auxiliary", proxyUrl: "http://proxy.invalid:8080" },
      keys: KEYS_EMPTY,
    });
    handlers["translate/translate"] = () => ({
      engine: "auxiliary",
      targetLang: "zh-CN",
      text: "摘要式译文",
      chunks: 1,
      elapsedMs: 40,
      proxyIgnored: true,
      route: { provider: "stub-route", model: "stub-model" },
    });
    const { navigate } = await renderReady(handlers);
    fireEvent.change(screen.getByTestId("translate-source"), { target: { value: "Hello" } });
    fireEvent.click(screen.getByTestId("translate-submit"));
    await screen.findByTestId("translate-meta-route");
    expect(screen.getByTestId("translate-meta-route").textContent).toBe(
      "路由 stub-route/stub-model"
    );
    expect(screen.getByTestId("translate-proxy-ignored").textContent).toContain("HTTP 代理");

    fireEvent.click(screen.getByTestId("translate-toggle-settings"));
    fireEvent.click(screen.getByTestId("translate-open-models"));
    expect(navigate).toHaveBeenCalledWith("#/models");
  });
});

describe("translate i18n 分片", () => {
  it('面板源码里 t("panels.translate.*") 引用的每个 key 都在分片中有 zh 与 en', () => {
    const src = readFileSync(path.join(__dirname, "index.tsx"), "utf8");
    const used = new Set<string>();
    for (const match of src.matchAll(/\bt\(\s*"(panels\.translate\.[A-Za-z0-9_.]+)"/g)) {
      used.add(match[1] ?? "");
    }
    // 引擎名映射表里的字面量 key 也必须在分片中定义
    for (const match of src.matchAll(/"(panels\.translate\.engine\.[a-z]+)"/g)) {
      used.add(match[1] ?? "");
    }
    expect(used.size).toBeGreaterThan(20);
    for (const key of used) {
      const entry = translateV6Messages[key];
      expect(entry, `missing key ${key}`).toBeDefined();
      expect(entry?.zh.length ?? 0).toBeGreaterThan(0);
      expect(entry?.en.length ?? 0).toBeGreaterThan(0);
    }
  });
});

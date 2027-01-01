// src/panels/translate/translate-lib.test.ts — lib/translate.ts 接线层单测（W7-C；纯函数 + RPC 封装/校验）。
import { describe, expect, it, vi } from "vitest";
import type { JsonObject, JsonValue } from "@/kernel/types";
import {
  DEFAULT_TARGET_LANG,
  TRANSLATE_ENGINE_IDS,
  TRANSLATE_LANGS,
  byteLength,
  charCount,
  containsChinese,
  fetchTranslateConfig,
  fetchTranslateEngines,
  isSupportedLang,
  langCode,
  langLabel,
  probeLocalModels,
  saveTranslateConfig,
  suggestTarget,
  translateText,
  type TranslateRpc,
} from "@/lib/translate";

function createRpc(answer: (ns: string, method: string, args: JsonObject) => unknown) {
  const calls: { ns: string; method: string; args: JsonObject }[] = [];
  const rpc = vi.fn(
    async (ns: string, method: string, args: JsonObject = {}): Promise<JsonValue> => {
      calls.push({ ns, method, args });
      return (await answer(ns, method, args)) as JsonValue;
    }
  );
  const client: TranslateRpc = { rpc: rpc as unknown as TranslateRpc["rpc"] };
  return { client, calls };
}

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

describe("lib/translate 语言表与映射", () => {
  it("语言表为 7 种语言，码为 BCP-47 且唯一；默认目标 zh-CN", () => {
    expect(TRANSLATE_LANGS.map((l) => l.code)).toEqual([
      "zh-CN",
      "en",
      "ja",
      "ko",
      "fr",
      "de",
      "ru",
    ]);
    expect(new Set(TRANSLATE_LANGS.map((l) => l.code)).size).toBe(7);
    expect(DEFAULT_TARGET_LANG).toBe("zh-CN");
    expect(isSupportedLang("zh-CN")).toBe(true);
    expect(isSupportedLang("xx")).toBe(false);
    expect(langLabel("ja")).toBe("日本語");
    expect(langLabel("unknown")).toBe("unknown");
  });

  it("langCode 按引擎映射：google/local/auxiliary 原样，deepl 大写，libre 短码；未知语言/引擎返回 undefined", () => {
    expect(TRANSLATE_ENGINE_IDS).toEqual(["google", "deepl", "libre", "local", "auxiliary"]);
    expect(langCode("zh-CN", "google")).toBe("zh-CN");
    expect(langCode("zh-CN", "local")).toBe("zh-CN");
    expect(langCode("zh-CN", "auxiliary")).toBe("zh-CN");
    expect(langCode("zh-CN", "deepl")).toBe("ZH");
    expect(langCode("en", "deepl")).toBe("EN");
    expect(langCode("ja", "deepl")).toBe("JA");
    expect(langCode("zh-CN", "libre")).toBe("zh");
    expect(langCode("ru", "libre")).toBe("ru");
    expect(langCode("en", "bing")).toBeUndefined();
    expect(langCode("xx", "google")).toBeUndefined();
  });

  it("containsChinese / suggestTarget / charCount / byteLength", () => {
    expect(containsChinese("你好")).toBe(true);
    expect(containsChinese("hello")).toBe(false);
    expect(suggestTarget("你好世界")).toBe("en");
    expect(suggestTarget("hello world")).toBe("zh-CN");
    expect(suggestTarget("")).toBe("zh-CN");
    // 码点计数（emoji 算 1 字）与 UTF-8 字节数（中文 3 字节）
    expect(charCount("a😀中")).toBe(3);
    expect(byteLength("中")).toBe(3);
    expect(byteLength("ab")).toBe(2);
  });
});

describe("lib/translate RPC 封装", () => {
  it("fetchTranslateEngines 调 listEngines 并归一引擎清单；无效数据抛错", async () => {
    const { client, calls } = createRpc((_ns, method) => {
      if (method === "listEngines") {
        return {
          engines: [
            {
              id: "google",
              name: "Google 翻译",
              needsKey: false,
              needsUrl: false,
              description: "免费",
            },
            { id: "deepl", name: "DeepL", needsKey: true, needsUrl: false, description: "" },
            { bad: true },
          ],
          defaults: CONFIG,
        };
      }
      return null;
    });
    const catalog = await fetchTranslateEngines(client);
    expect(calls).toEqual([{ ns: "translate", method: "listEngines", args: {} }]);
    expect(catalog.engines.map((e) => e.id)).toEqual(["google", "deepl"]);
    expect(catalog.engines[1]?.needsKey).toBe(true);
    expect(catalog.defaults).toEqual(CONFIG);

    const broken = createRpc(() => ({ engines: [] }));
    await expect(fetchTranslateEngines(broken.client)).rejects.toThrow("未返回任何引擎");
    const garbage = createRpc(() => "nope");
    await expect(fetchTranslateEngines(garbage.client)).rejects.toThrow("无效数据");
  });

  it("fetchTranslateConfig / saveTranslateConfig 解析 {config, keys}，saveConfig 仅带传入字段", async () => {
    const { client, calls } = createRpc((_ns, method, args) => {
      if (method === "getConfig") {
        return {
          config: { ...CONFIG, engine: "deepl", libreUrl: "https://libre.example" },
          keys: {
            deepl_key: { configured: true, masked: "sk-****abcd" },
            translate_local_key: { configured: false },
          },
        };
      }
      if (method === "saveConfig") {
        const request = args.request as { patch?: Record<string, unknown> };
        return {
          config: { ...CONFIG, ...(request.patch ?? {}) },
          keys: { deepl_key: { configured: false }, translate_local_key: { configured: false } },
        };
      }
      return null;
    });
    const snap = await fetchTranslateConfig(client);
    expect(snap.config.engine).toBe("deepl");
    expect(snap.config.libreUrl).toBe("https://libre.example");
    expect(snap.keys.deepl_key).toEqual({ configured: true, masked: "sk-****abcd" });

    const saved = await saveTranslateConfig(client, {
      patch: { engine: "libre", libreUrl: "" },
      keys: { deepl_key: null },
    });
    expect(saved.config.engine).toBe("libre");
    expect(calls.at(-1)).toEqual({
      ns: "translate",
      method: "saveConfig",
      args: { request: { patch: { engine: "libre", libreUrl: "" }, keys: { deepl_key: null } } },
    });

    // 只传 keys：request 里不出现 patch
    await saveTranslateConfig(client, { keys: { translate_local_key: "k" } });
    expect(calls.at(-1)?.args).toEqual({ request: { keys: { translate_local_key: "k" } } });

    const bad = createRpc(() => ({ nope: true }));
    await expect(fetchTranslateConfig(bad.client)).rejects.toThrow("格式无效");
  });

  it("probeLocalModels 只带非空参数并解析 models/url", async () => {
    const { client, calls } = createRpc(() => ({
      models: ["qwen2.5:7b", "", 42, "llama3"],
      url: "http://127.0.0.1:11434/v1/models",
    }));
    const result = await probeLocalModels(client, { baseUrl: "", apiKey: "" });
    expect(calls.at(-1)?.args).toEqual({ request: {} });
    expect(result.models).toEqual(["qwen2.5:7b", "llama3"]);
    expect(result.url).toBe("http://127.0.0.1:11434/v1/models");

    await probeLocalModels(client, { baseUrl: "http://127.0.0.1:11434" });
    expect(calls.at(-1)?.args).toEqual({ request: { baseUrl: "http://127.0.0.1:11434" } });

    const bad = createRpc(() => ({ models: "x" }));
    await expect(probeLocalModels(bad.client)).rejects.toThrow("无效数据");
  });

  it("translateText：按引擎映射 targetLang、透传 override、校验响应、拒绝不支持语言（不发 RPC）", async () => {
    const { client, calls } = createRpc(() => ({
      engine: "deepl",
      targetLang: "ZH",
      text: "你好",
      chunks: 2,
      elapsedMs: 55,
      proxyIgnored: true,
      route: { provider: "p", model: "m" },
    }));
    const res = await translateText(client, {
      text: "hello",
      targetLang: "zh-CN",
      engine: "deepl",
      override: { concurrency: 2 },
    });
    expect(calls.at(-1)).toEqual({
      ns: "translate",
      method: "translate",
      args: {
        request: {
          text: "hello",
          targetLang: "ZH",
          engine: "deepl",
          override: { concurrency: 2 },
        },
      },
    });
    expect(res).toEqual({
      engine: "deepl",
      targetLang: "ZH",
      text: "你好",
      chunks: 2,
      elapsedMs: 55,
      proxyIgnored: true,
      route: { provider: "p", model: "m" },
    });

    await expect(
      translateText(client, { text: "x", targetLang: "xx", engine: "google" })
    ).rejects.toThrow("不支持的目标语言或引擎");
    expect(calls.filter((c) => c.method === "translate")).toHaveLength(1);

    const bad = createRpc(() => ({ text: 123 }));
    await expect(
      translateText(bad.client, { text: "x", targetLang: "en", engine: "google" })
    ).rejects.toThrow("无效结果");
  });
});

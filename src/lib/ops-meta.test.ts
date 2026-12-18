// lib/ops-meta.test.ts — 可选组件元数据契约
//
// 钉住：4 个组件 id 与顺序、i18n key 命名、默认 URL 与 fetch-runtimes.mjs 同源、
// sha256 只能是 64 位小写 hex 或空串、isComponentId 的类型守卫语义。

import { describe, it, expect } from "vitest";
import { COMPONENT_IDS, OCR_DATA_DEFAULT_SHA256, OPS_COMPONENTS, isComponentId } from "./ops-meta";

describe("COMPONENT_IDS", () => {
  it("四个组件按 llama / sdcpp / whisper / ocr-data 顺序登记", () => {
    expect(COMPONENT_IDS).toEqual(["llama", "sdcpp", "whisper", "ocr-data"]);
  });

  it("OPS_COMPONENTS 与 COMPONENT_IDS 一一对应且不重复", () => {
    expect(OPS_COMPONENTS.map((c) => c.id)).toEqual([...COMPONENT_IDS]);
    expect(new Set(OPS_COMPONENTS.map((c) => c.id)).size).toBe(4);
  });
});

describe("OPS_COMPONENTS 元数据", () => {
  it("nameKey / descKey 使用 performance.component.<id>.name|desc", () => {
    for (const c of OPS_COMPONENTS) {
      expect(c.nameKey).toBe(`performance.component.${c.id}.name`);
      expect(c.descKey).toBe(`performance.component.${c.id}.desc`);
    }
  });

  it("defaultSha256 为 64 位小写 hex 或空串", () => {
    for (const c of OPS_COMPONENTS) {
      expect(c.defaultSha256).toMatch(/^(?:[0-9a-f]{64})?$/);
    }
    // 有默认 URL 的源里，OCR 语言包必须带实测 sha256
    const ocr = OPS_COMPONENTS.find((c) => c.id === "ocr-data");
    expect(ocr?.defaultSha256).toBe(OCR_DATA_DEFAULT_SHA256);
    expect(ocr?.defaultSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("llama / sdcpp 默认 URL 来自 fetch-runtimes.mjs 的当前下载源", () => {
    const llama = OPS_COMPONENTS.find((c) => c.id === "llama");
    const sdcpp = OPS_COMPONENTS.find((c) => c.id === "sdcpp");
    expect(llama?.defaultUrl).toBe(
      "https://github.com/ggml-org/llama.cpp/releases/download/b12600/llama-b12600-bin-win-cpu-x64.zip"
    );
    expect(sdcpp?.defaultUrl).toBe(
      "https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1106-532d2c1/sd-master-532d2c1-bin-win-cpu-x64.zip"
    );
    // 未提供校验和：留空串，由用户可选填写
    expect(llama?.defaultSha256).toBe("");
    expect(sdcpp?.defaultSha256).toBe("");
  });

  it("whisper 无默认 URL（提示用户填写）；ocr-data 指向 chi_sim 语言包", () => {
    const whisper = OPS_COMPONENTS.find((c) => c.id === "whisper");
    const ocr = OPS_COMPONENTS.find((c) => c.id === "ocr-data");
    expect(whisper?.defaultUrl).toBe("");
    expect(whisper?.defaultSha256).toBe("");
    expect(ocr?.defaultUrl).toBe("https://tessdata.projectnaptha.com/4.0.0/chi_sim.traineddata.gz");
  });
});

describe("isComponentId", () => {
  it("合法 id 返回 true", () => {
    for (const id of COMPONENT_IDS) expect(isComponentId(id)).toBe(true);
  });

  it("未知/空串/大小写不符返回 false", () => {
    expect(isComponentId("")).toBe(false);
    expect(isComponentId("LLAMA")).toBe(false);
    expect(isComponentId("ocr_data")).toBe(false);
    expect(isComponentId("other")).toBe(false);
  });
});

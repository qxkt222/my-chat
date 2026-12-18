// plugin/schema.test.ts — 声明式插件清单校验
//
// 钉住安装入口的边界：畸形 JSON、非 https 网络能力、非法正则、重复 id
// 都必须在落库之前被拒绝，否则坏数据会进入 localStorage / DB。

import { describe, it, expect } from "vitest";
import {
  normalizePluginRecord,
  normalizePluginRecords,
  parsePluginJson,
  pluginCapabilities,
  toPluginRecord,
  validatePluginManifest,
} from "./schema";

const validRaw = {
  schemaVersion: 1,
  id: "example.summarize",
  name: "总结",
  version: "1.0.0",
  description: "总结当前对话",
  author: "tester",
  commands: [{ name: "summarize", description: "总结", template: "请总结：{{conversation}}" }],
  prompts: [{ id: "daily", label: "日报", template: "请生成日报：{{conversation}}" }],
  http: [
    {
      id: "search",
      method: "GET",
      urlTemplate: "https://api.example.com/search?q={{query}}",
      headers: { Accept: "application/json" },
    },
  ],
  transforms: [{ id: "strip", pattern: "\\s+", replacement: " " }],
};

function expectError(raw: unknown, fragment: string) {
  const result = validatePluginManifest(raw);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.errors.join("\n")).toContain(fragment);
  }
}

describe("validatePluginManifest", () => {
  it("接受完整清单并归一化可选字段", () => {
    const result = validatePluginManifest(validRaw);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.commands).toHaveLength(1);
    expect(result.value.transforms[0]?.stage).toBe("both");
    expect(result.value.http[0]?.method).toBe("GET");
  });

  it("缺省数组归一为空数组，description/author 归一为空串", () => {
    const result = validatePluginManifest({
      schemaVersion: 1,
      id: "x.min",
      name: "Min",
      version: "0.1.0",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.commands).toEqual([]);
    expect(result.value.prompts).toEqual([]);
    expect(result.value.http).toEqual([]);
    expect(result.value.transforms).toEqual([]);
    expect(result.value.description).toBe("");
    expect(result.value.author).toBe("");
  });

  it("拒绝非对象与错误的 schemaVersion", () => {
    expect(validatePluginManifest(null).ok).toBe(false);
    expectError({ ...validRaw, schemaVersion: 2 }, "schemaVersion");
  });

  it("拒绝缺失/非法 id", () => {
    const withoutId: Record<string, unknown> = { ...validRaw };
    delete withoutId.id;
    expectError(withoutId, "id");
    expectError({ ...validRaw, id: "含中文 id" }, "id");
  });

  it("拒绝 http:// 等非 https 网络能力", () => {
    expectError(
      { ...validRaw, http: [{ id: "bad", method: "GET", urlTemplate: "http://example.com/x" }] },
      "只允许 https://"
    );
    expectError(
      { ...validRaw, http: [{ id: "bad", method: "GET", urlTemplate: "javascript:alert(1)" }] },
      "只允许 https://"
    );
  });

  it("拒绝带账号密码的 URL", () => {
    expectError(
      {
        ...validRaw,
        http: [{ id: "bad", method: "GET", urlTemplate: "https://user:pass@example.com/x" }],
      },
      "账号密码"
    );
  });

  it("拒绝非法正则与重复的提示词 id", () => {
    expectError(
      { ...validRaw, transforms: [{ id: "bad", pattern: "([", replacement: "" }] },
      "不是合法正则"
    );
    expectError(
      {
        ...validRaw,
        prompts: [
          { id: "dup", label: "A", template: "a" },
          { id: "dup", label: "B", template: "b" },
        ],
      },
      "重复"
    );
  });

  it("拒绝覆盖 host 等受保护 header", () => {
    expectError(
      {
        ...validRaw,
        http: [
          {
            id: "bad",
            method: "GET",
            urlTemplate: "https://example.com",
            headers: { Host: "evil.example" },
          },
        ],
      },
      "不允许覆盖"
    );
  });

  it("模板与正则保留原始空白（trim 会改变语义）", () => {
    const result = validatePluginManifest({
      ...validRaw,
      commands: [{ name: "echo", template: "  前后空格  \n" }],
      transforms: [{ id: "lead", pattern: "^ ", replacement: "" }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.commands[0]?.template).toBe("  前后空格  \n");
    expect(result.value.transforms[0]?.pattern).toBe("^ ");
  });

  it("允许 transform 指定 stage，拒绝未知 stage", () => {
    const ok = validatePluginManifest({
      ...validRaw,
      transforms: [{ id: "t", pattern: "a", replacement: "b", stage: "output" }],
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value.transforms[0]?.stage).toBe("output");

    expectError(
      { ...validRaw, transforms: [{ id: "t", pattern: "a", replacement: "b", stage: "nope" }] },
      "stage"
    );
  });
});

describe("parsePluginJson / records", () => {
  it("解析合法 JSON，拒绝损坏 JSON", () => {
    expect(parsePluginJson(JSON.stringify(validRaw)).ok).toBe(true);
    const bad = parsePluginJson("{ not json");
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors[0]).toContain("JSON 解析失败");
  });

  it("toPluginRecord 默认停用", () => {
    const result = validatePluginManifest(validRaw);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = toPluginRecord(result.value);
    expect(record.enabled).toBe(false);
    expect(record.id).toBe("example.summarize");
  });

  it("normalizePluginRecord 接受 JSON 字符串与包了一层的记录", () => {
    const result = validatePluginManifest(validRaw);
    if (!result.ok) return;
    const record = toPluginRecord(result.value, true);

    expect(normalizePluginRecord(JSON.stringify(record))?.enabled).toBe(true);
    expect(normalizePluginRecord({ record_json: JSON.stringify(record) })?.id).toBe(
      "example.summarize"
    );
    expect(normalizePluginRecord({ enabled: true, manifest: result.value })?.enabled).toBe(true);
    expect(normalizePluginRecord({ manifest: JSON.stringify(result.value) })?.id).toBe(
      "example.summarize"
    );
    expect(normalizePluginRecord("not json")).toBeNull();
  });

  it("normalizePluginRecords 去重并丢弃非法项", () => {
    const result = validatePluginManifest(validRaw);
    if (!result.ok) return;
    const record = toPluginRecord(result.value);
    const records = normalizePluginRecords([
      record,
      { ...record, enabled: true },
      { id: "broken" },
      null,
    ]);
    expect(records).toHaveLength(1);
    expect(records[0]?.enabled).toBe(false);
    expect(normalizePluginRecords({ records: [record] })).toHaveLength(1);
    expect(normalizePluginRecords(JSON.stringify([record]))).toHaveLength(1);
  });
});

describe("pluginCapabilities", () => {
  it("按四类声明生成能力标签", () => {
    const result = validatePluginManifest(validRaw);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(pluginCapabilities(result.value)).toEqual(["command", "prompt", "http", "transform"]);
  });
});

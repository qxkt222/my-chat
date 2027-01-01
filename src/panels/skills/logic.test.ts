// src/panels/skills/logic.test.ts — 技能面板纯函数 + 归一器测试（W8-F；node 环境）。
// 覆盖：SKILL.md 渲染与内核投影格式对齐 / 搜索过滤 / 旧字段适配 / 草稿校验与载荷 / 错误码映射 /
// 原生目录与 skillStore 返回归一 / i18n 分片 key 与面板源码引用一致（zh+en 非空）。

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { skillsV6Messages } from "@/lib/i18n/v6/skills";
import {
  normalizeAllowlist,
  normalizeNativeSkills,
  normalizeProjectionStatus,
  normalizeSessionRefs,
  normalizeSkillView,
} from "./api";
import { createSkillsT } from "./i18n";
import {
  LEGACY_FIELD_KEYS,
  describeSkillError,
  draftFromSkill,
  draftToSavePayload,
  emptyDraft,
  errorMessageKey,
  filterSkills,
  formatIsoTime,
  invocationCommand,
  isGenericErrorKey,
  isKernelUsable,
  isSchemaTooNew,
  legacyEntries,
  parseTemperature,
  renderSkillMarkdown,
  skillPayloadFromView,
  splitLines,
  splitList,
  toolKindLabelKey,
  validateDraft,
} from "./logic";
import type { SkillView } from "./types";

function skill(overrides: Partial<SkillView> = {}): SkillView {
  return {
    id: "sk-1",
    name: "写作助手",
    slug: "writing-helper",
    description: "帮你润色段落",
    systemPrompt: "你是写作助手。",
    model: "deepseek-chat",
    temperature: 0.7,
    category: "写作",
    tags: ["写作", "润色"],
    tools: ["srv/t1"],
    memoryTags: ["偏好"],
    liteEnabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T03:04:05.000Z",
    dshSkillFile: "skills/writing-helper/SKILL.md",
    legacy: null,
    toolsRaw: null,
    memoryTagsRaw: null,
    tagsRaw: null,
    ...overrides,
  };
}

const t = createSkillsT({ locale: "zh-CN", t: (key) => key });
const tEn = createSkillsT({ locale: "en", t: (key) => key });

describe("renderSkillMarkdown：SKILL.md 预览与内核投影格式一致", () => {
  it("frontmatter name=slug、description JSON、whenToUse=category、metadata.mychat 五字段、正文=systemPrompt、以换行结尾", () => {
    const md = renderSkillMarkdown(skill());
    expect(md).toBe(
      [
        "---",
        "name: writing-helper",
        'description: "帮你润色段落"',
        'whenToUse: "写作"',
        "metadata:",
        '  mychat: {"legacyId":"sk-1","tags":["写作","润色"],"liteEnabled":true,"tools":["srv/t1"],"memoryTags":["偏好"]}',
        "---",
        "",
        "你是写作助手。",
        "",
      ].join("\n")
    );
    expect(md.endsWith("---\n\n你是写作助手。\n")).toBe(true);
  });

  it("描述为空回退名称（名称也空回退 slug）；category 为空不输出 whenToUse", () => {
    const md = renderSkillMarkdown(skill({ description: "", name: "只有名字", category: "" }));
    expect(md).toContain('description: "只有名字"\n');
    expect(md).not.toContain("whenToUse");
    const md2 = renderSkillMarkdown(
      skill({ description: "", name: "", slug: "only-slug", category: "" })
    );
    expect(md2).toContain('description: "only-slug"\n');
  });
});

describe("filterSkills：名称/描述/slug/分类/标签搜索", () => {
  const a = skill({
    id: "a",
    name: "Alpha",
    slug: "alpha-slug",
    description: "first",
    category: "",
    tags: ["t1"],
    memoryTags: ["m1"],
  });
  const b = skill({
    id: "b",
    name: "Beta",
    slug: "beta-slug",
    description: "second",
    category: "写作",
    tags: ["摘要"],
  });
  it("空查询返回全部（新数组）；大小写不敏感命中名称/描述/slug/分类/标签/记忆标签", () => {
    expect(filterSkills([a, b], "").map((s) => s.id)).toEqual(["a", "b"]);
    expect(filterSkills([a, b], "  ").map((s) => s.id)).toEqual(["a", "b"]);
    expect(filterSkills([a, b], "ALPHA").map((s) => s.id)).toEqual(["a"]);
    expect(filterSkills([a, b], "second").map((s) => s.id)).toEqual(["b"]);
    expect(filterSkills([a, b], "beta-SLUG").map((s) => s.id)).toEqual(["b"]);
    expect(filterSkills([a, b], "写作").map((s) => s.id)).toEqual(["b"]);
    expect(filterSkills([a, b], "m1").map((s) => s.id)).toEqual(["a"]);
    expect(filterSkills([a, b], "不存在")).toEqual([]);
  });
});

describe("legacyEntries：旧字段适配展示", () => {
  it("按固定顺序提取 legacy 中的 model/temperature/tools_json/memory_tags/lite_enabled", () => {
    const legacy = {
      memory_tags: '["偏好"]',
      model: "gpt-x",
      temperature: 0.3,
      tools_json: '["srv/t1"]',
      lite_enabled: true,
      unknown_extra: "ignored",
    };
    expect(legacyEntries(skill({ legacy }))).toEqual([
      { key: "model", value: "gpt-x" },
      { key: "temperature", value: "0.3" },
      { key: "tools_json", value: '["srv/t1"]' },
      { key: "memory_tags", value: '["偏好"]' },
      { key: "lite_enabled", value: "true" },
    ]);
    expect(LEGACY_FIELD_KEYS).toEqual([
      "model",
      "temperature",
      "tools_json",
      "memory_tags",
      "lite_enabled",
    ]);
  });

  it("legacy 为 null 或缺少这些键 → 空数组（面板隐藏旧字段区块）", () => {
    expect(legacyEntries(skill({ legacy: null }))).toEqual([]);
    expect(legacyEntries(skill({ legacy: { other: 1 } }))).toEqual([]);
    expect(legacyEntries(skill({ legacy: { model: "m", lite_enabled: false } }))).toEqual([
      { key: "model", value: "m" },
      { key: "lite_enabled", value: "false" },
    ]);
  });
});

describe("草稿 / 校验 / 保存载荷", () => {
  it("draftFromSkill → draftToSavePayload 往返保留全部字段；id 仅在编辑时携带", () => {
    const source = skill();
    const draft = draftFromSkill(source);
    expect(draft).toMatchObject({
      id: "sk-1",
      name: "写作助手",
      temperature: "0.7",
      tagsText: "写作, 润色",
      toolsText: "srv/t1",
      memoryTagsText: "偏好",
      liteEnabled: true,
    });
    expect(draftToSavePayload(draft)).toEqual({
      id: "sk-1",
      name: "写作助手",
      description: "帮你润色段落",
      systemPrompt: "你是写作助手。",
      model: "deepseek-chat",
      temperature: 0.7,
      category: "写作",
      tags: ["写作", "润色"],
      tools: ["srv/t1"],
      memoryTags: ["偏好"],
      liteEnabled: true,
    });
    const fresh = draftToSavePayload({
      ...emptyDraft(),
      name: "  新技能  ",
      tagsText: "a，b\nA, c",
    });
    expect(fresh).toEqual({
      name: "新技能",
      description: "",
      systemPrompt: "",
      model: "",
      temperature: null,
      category: "",
      tags: ["a", "b", "A", "c"],
      tools: [],
      memoryTags: [],
      liteEnabled: false,
    });
    expect("id" in fresh).toBe(false);
  });

  it("splitList 去空去重（逗号/中文逗号/换行）；splitLines 每行一项保序不去重", () => {
    expect(splitList(" a, b，c\n d ,, a ")).toEqual(["a", "b", "c", "d"]);
    expect(splitLines(" srv/t1 \n\n mcp__s__t \r\nsrv/t1 ")).toEqual([
      "srv/t1",
      "mcp__s__t",
      "srv/t1",
    ]);
  });

  it("parseTemperature：空 → null；0–2 合法；越界/非数字非法；validateDraft 报告字段错误 key", () => {
    expect(parseTemperature("")).toEqual({ ok: true, value: null });
    expect(parseTemperature(" 0 ")).toEqual({ ok: true, value: 0 });
    expect(parseTemperature("2")).toEqual({ ok: true, value: 2 });
    expect(parseTemperature("1.25")).toEqual({ ok: true, value: 1.25 });
    expect(parseTemperature("2.1")).toEqual({ ok: false });
    expect(parseTemperature("-0.1")).toEqual({ ok: false });
    expect(parseTemperature("abc")).toEqual({ ok: false });

    expect(validateDraft({ ...emptyDraft(), name: "ok" })).toEqual({});
    expect(validateDraft({ ...emptyDraft(), name: "  ", temperature: "9" })).toEqual({
      name: "panel.skills.editor.errName",
      temperature: "panel.skills.editor.errTemperature",
    });
    expect(() => draftToSavePayload({ ...emptyDraft(), name: "x", temperature: "3" })).toThrow();
  });

  it("skillPayloadFromView 切换 liteEnabled 并保留全部字段（供对话模式开关 save）", () => {
    const source = skill({ liteEnabled: true });
    expect(skillPayloadFromView(source, { liteEnabled: false })).toEqual({
      id: "sk-1",
      name: "写作助手",
      description: "帮你润色段落",
      systemPrompt: "你是写作助手。",
      model: "deepseek-chat",
      temperature: 0.7,
      category: "写作",
      tags: ["写作", "润色"],
      tools: ["srv/t1"],
      memoryTags: ["偏好"],
      liteEnabled: false,
    });
    expect(skillPayloadFromView(source)["liteEnabled"]).toBe(true);
  });
});

describe("错误码映射 / 只读判定 / 杂项", () => {
  it("errorMessageKey 覆盖 skillStore 错误码与内核不可用码；未知码落 generic", () => {
    expect(errorMessageKey("skillStore/invalid-argument")).toBe("panel.skills.err.invalidArgument");
    expect(errorMessageKey("skillStore/not-found")).toBe("panel.skills.err.notFound");
    expect(errorMessageKey("skillStore/skills-home-unavailable")).toBe(
      "panel.skills.err.skillsHomeUnavailable"
    );
    expect(errorMessageKey("skillStore/store-unavailable")).toBe(
      "panel.skills.err.storeUnavailable"
    );
    expect(errorMessageKey("kernel/not-ready")).toBe("panel.skills.err.kernelUnavailable");
    expect(errorMessageKey("SCHEMA_TOO_NEW")).toBe("panel.skills.err.schemaTooNew");
    expect(errorMessageKey("weird/code")).toBe("panel.skills.err.generic");
    expect(isGenericErrorKey("panel.skills.err.generic")).toBe(true);
    expect(isGenericErrorKey("panel.skills.err.notFound")).toBe(false);
  });

  it("describeSkillError 用错误码 key 插值 message，zh/en 都可用", () => {
    expect(
      describeSkillError(t, { code: "skillStore/invalid-argument", message: "name 不能为空" })
    ).toBe("技能数据不合法：name 不能为空");
    expect(describeSkillError(t, { code: "skillStore/not-found", message: "gone" })).toBe(
      "技能不存在（可能已被删除）"
    );
    expect(describeSkillError(tEn, { code: "other", message: "boom" })).toBe("Action failed: boom");
    expect(describeSkillError(t, { code: "", message: "网络断了" })).toBe("操作失败：网络断了");
  });

  it("isSchemaTooNew 识别 SCHEMA_TOO_NEW / schema-too-new 等变体", () => {
    expect(isSchemaTooNew("SCHEMA_TOO_NEW")).toBe(true);
    expect(isSchemaTooNew("storage/schema-too-new")).toBe(true);
    expect(isSchemaTooNew("schema_too_new")).toBe(true);
    expect(isSchemaTooNew("skillStore/not-found")).toBe(false);
    expect(isSchemaTooNew("")).toBe(false);
  });

  it("isKernelUsable：ready/degraded 可用；connecting/down 不可用", () => {
    expect(isKernelUsable("ready")).toBe(true);
    expect(isKernelUsable("degraded")).toBe(true);
    expect(isKernelUsable("connecting")).toBe(false);
    expect(isKernelUsable("down")).toBe(false);
  });

  it("toolKindLabelKey / invocationCommand / formatIsoTime", () => {
    expect(toolKindLabelKey("mcp")).toBe("panel.skills.tools.kind.mcp");
    expect(toolKindLabelKey("mcp-dsh")).toBe("panel.skills.tools.kind.mcp-dsh");
    expect(toolKindLabelKey("plugin")).toBe("panel.skills.tools.kind.plugin");
    expect(toolKindLabelKey("weird")).toBe("panel.skills.tools.kind.other");
    expect(invocationCommand("writing-helper")).toBe("/writing-helper");
    const local = new Date(2026, 0, 2, 3, 4, 5);
    expect(formatIsoTime(local.toISOString())).toBe("2026-01-02 03:04");
    expect(formatIsoTime("")).toBe("");
    expect(formatIsoTime("not-a-date")).toBe("not-a-date");
  });
});

describe("wire 返回归一器（宽容任意 JSON）", () => {
  it("normalizeSkillView：缺 id 丢弃；字段容错；legacy 仅对象保留；坏数组降级为空", () => {
    expect(normalizeSkillView(null)).toBeNull();
    expect(normalizeSkillView({ name: "no-id" })).toBeNull();
    const view = normalizeSkillView({
      id: "sk-9",
      name: "N",
      slug: "n",
      description: 42,
      systemPrompt: "p",
      model: null,
      temperature: "hot",
      category: undefined,
      tags: ["a", 1, "b"],
      tools: "srv/t",
      memoryTags: null,
      liteEnabled: "yes",
      createdAt: "c",
      updatedAt: "u",
      dshSkillFile: "skills/n/SKILL.md",
      legacy: { model: "m" },
      toolsRaw: "[bad",
    });
    expect(view).not.toBeNull();
    expect(view).toMatchObject({
      id: "sk-9",
      name: "N",
      description: "",
      temperature: null,
      category: "",
      tags: ["a", "b"],
      tools: [],
      memoryTags: [],
      liteEnabled: false,
      legacy: { model: "m" },
      toolsRaw: "[bad",
      memoryTagsRaw: null,
    });
  });

  it("normalizeAllowlist：mapped/unmapped/allow/tools 归一，非对象项丢弃", () => {
    const allow = normalizeAllowlist({
      skillId: "sk-1",
      tools: ["srv-1/t1", "plugin/echo/say", 3],
      allow: ["mcp__srv-1__t1"],
      mapped: [{ ref: "srv-1/t1", kind: "mcp", tool: "mcp__srv-1__t1" }, null, "junk"],
      unmapped: ["??"],
    });
    expect(allow).toEqual({
      skillId: "sk-1",
      tools: ["srv-1/t1", "plugin/echo/say"],
      allow: ["mcp__srv-1__t1"],
      mapped: [{ ref: "srv-1/t1", kind: "mcp", tool: "mcp__srv-1__t1" }],
      unmapped: ["??"],
    });
    expect(normalizeAllowlist(null)).toEqual({
      skillId: "",
      tools: [],
      allow: [],
      mapped: [],
      unmapped: [],
    });
  });

  it("normalizeProjectionStatus：available/entries/lastError 归一", () => {
    const status = normalizeProjectionStatus({
      skillsRoot: "C:/x/skills",
      available: true,
      manifest: ["a"],
      entries: [
        { id: "sk-1", slug: "a", file: "skills/a/SKILL.md", exists: true, bytes: 12 },
        null,
      ],
      lastError: null,
    });
    expect(status).toEqual({
      skillsRoot: "C:/x/skills",
      available: true,
      manifest: ["a"],
      entries: [{ id: "sk-1", slug: "a", file: "skills/a/SKILL.md", exists: true, bytes: 12 }],
      lastError: null,
    });
    expect(normalizeProjectionStatus("junk")).toEqual({
      skillsRoot: "",
      available: false,
      manifest: [],
      entries: [],
      lastError: null,
    });
  });

  it("normalizeSessionRefs 兼容 {items} 与裸数组；normalizeNativeSkills 丢弃无名项", () => {
    expect(
      normalizeSessionRefs({ items: [{ sessionId: "s1", blank: true }, { id: "s2" }, { nope: 1 }] })
    ).toEqual([
      { sessionId: "s1", blank: true },
      { sessionId: "s2", blank: false },
    ]);
    expect(normalizeSessionRefs([{ sessionId: "x" }])).toEqual([{ sessionId: "x", blank: false }]);
    expect(normalizeSessionRefs(null)).toEqual([]);
    expect(
      normalizeNativeSkills({
        skills: [
          { name: "w5c-demo", description: "d", modelInvocable: true },
          { description: "no name" },
          {
            name: "w5c-catalog",
            description: "d2",
            whenToUse: "u",
            modelInvocable: false,
            path: "/x/SKILL.md",
          },
        ],
      })
    ).toEqual([
      { name: "w5c-demo", description: "d", whenToUse: null, modelInvocable: true, path: null },
      {
        name: "w5c-catalog",
        description: "d2",
        whenToUse: "u",
        modelInvocable: false,
        path: "/x/SKILL.md",
      },
    ]);
  });
});

describe("skills i18n 分片", () => {
  it("分片每个条目 zh 与 en 非空；所有 key 以 panel.skills. 开头", () => {
    const keys = Object.keys(skillsV6Messages);
    expect(keys.length).toBeGreaterThan(90);
    for (const key of keys) {
      expect(key.startsWith("panel.skills."), key).toBe(true);
      const entry = skillsV6Messages[key];
      expect(entry?.zh.length ?? 0, key).toBeGreaterThan(0);
      expect(entry?.en.length ?? 0, key).toBeGreaterThan(0);
    }
  });

  it('面板源码里 t("panel.skills.*") 字面量与错误码映射表引用的 key 都在分片中有定义', () => {
    const dir = __dirname;
    const files = readdirSync(dir).filter(
      (name) => /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && name !== "i18n.ts"
    );
    const used = new Set<string>();
    for (const file of files) {
      const src = readFileSync(path.join(dir, file), "utf8");
      for (const match of src.matchAll(/t\(\s*"(panel\.skills\.[A-Za-z0-9_.]+)"/g)) {
        used.add(match[1] ?? "");
      }
      for (const match of src.matchAll(/"(panel\.skills\.[A-Za-z0-9_.]+)"/g)) {
        used.add(match[1] ?? "");
      }
    }
    expect(used.size).toBeGreaterThan(60);
    for (const key of used) {
      expect(skillsV6Messages[key], `missing key ${key}`).toBeDefined();
    }
  });
});

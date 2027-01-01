// panels/presets/presets.logic.test.ts — presets 面板纯函数层 + API 归一器（node 环境）。
import { describe, expect, it } from "vitest";
import { BUILTIN_REGEX_RULES, type RegexRule } from "@/lib/regex-format";
import {
  normalizeFileList,
  normalizeSettingView,
  normalizeUsageReport,
  describeError,
} from "./api";
import {
  cacheHitTone,
  createPresetObject,
  draftFromRule,
  effectiveFlags,
  formatDateTime,
  formatIsoDateTime,
  formatPercent,
  formatTokenCount,
  interpretImport,
  interpretRegexSuite,
  isValidPresetFileName,
  mergeBuiltinRules,
  mergePresetContent,
  mergeRules,
  parseRegexRulesDetailed,
  placementOf,
  presetFieldsFromContent,
  pressurePercent,
  previewRegex,
  removeRule,
  ruleFromDraft,
  serializeRegexRules,
  shortSessionId,
  slugifyPresetName,
  toggleRule,
  validateRegexDraft,
} from "./logic";

describe("预设文件名规则", () => {
  it("isValidPresetFileName：只收 basename 的 .json；拒绝路径/点段/非 json/超长", () => {
    expect(isValidPresetFileName("Writer.json")).toBe(true);
    expect(isValidPresetFileName("imp-1234_ab-cd.json")).toBe(true);
    expect(isValidPresetFileName("a.b.c.json")).toBe(true);
    for (const bad of [
      "",
      ".json",
      "../x.json",
      "a/b.json",
      "a\\b.json",
      "a..b.json",
      "noext",
      "x.JSON",
      "中文.json",
      `${"a".repeat(129)}.json`,
    ]) {
      expect(isValidPresetFileName(bad), bad).toBe(false);
    }
  });

  it("slugifyPresetName：ASCII 折叠、去尾点、中文回退唯一 preset-*.json", () => {
    expect(slugifyPresetName("Writer")).toBe("Writer.json");
    expect(slugifyPresetName("My Prompt.json")).toBe("My-Prompt.json");
    expect(slugifyPresetName("  Hello, World!  ")).toBe("Hello-World.json");
    expect(slugifyPresetName("占位名称")).toMatch(/^preset-[a-z0-9]+-[a-z0-9]+\.json$/);
    expect(isValidPresetFileName(slugifyPresetName("占位名称"))).toBe(true);
    expect(isValidPresetFileName(slugifyPresetName("../../etc/passwd"))).toBe(true);
  });
});

describe("预设内容解析 / 生成", () => {
  it("presetFieldsFromContent：PromptPreset → 字段；名册索引/非对象/坏 JSON → null", () => {
    const f = presetFieldsFromContent(
      JSON.stringify({ name: "A", description: "D", template: "T", enabled: true })
    );
    expect(f).toEqual({ name: "A", description: "D", template: "T", enabled: true });
    // 只有 name 的旧条目也算预设；enabled 只认 === true
    expect(presetFieldsFromContent(JSON.stringify({ name: "Old", template: "x" }))).toEqual({
      name: "Old",
      description: "",
      template: "x",
      enabled: false,
    });
    expect(presetFieldsFromContent(JSON.stringify({ groupOrder: [], entryOrder: {} }))).toBeNull();
    expect(presetFieldsFromContent("[1,2]")).toBeNull();
    expect(presetFieldsFromContent("{bad")).toBeNull();
    expect(presetFieldsFromContent(JSON.stringify({ id: "x" }))).toBeNull();
  });

  it("createPresetObject：生成带 id/created_at/group 的 PromptPreset", () => {
    const p = createPresetObject(
      { name: "  Writer ", description: " d ", template: "T", enabled: true },
      "imp-fixed"
    );
    expect(p.id).toBe("imp-fixed");
    expect(p.name).toBe("Writer");
    expect(p.description).toBe("d");
    expect(p.template).toBe("T");
    expect(p.enabled).toBe(true);
    expect(p.group).toBe("Writer");
    expect(p.order).toBe(0);
    expect(Number.isFinite(Date.parse(p.created_at))).toBe(true);
  });

  it("mergePresetContent：保留未知字段、覆盖结构化字段、无 id 时补 id；坏原内容 → null", () => {
    const original = JSON.stringify({
      id: "keep-id",
      name: "old",
      extra: { a: 1 },
      enabled: false,
    });
    const merged = mergePresetContent(original, {
      name: "new",
      description: "desc",
      template: "T",
      enabled: true,
    });
    expect(merged).not.toBeNull();
    const parsed = JSON.parse(merged ?? "{}") as Record<string, unknown>;
    expect(parsed["id"]).toBe("keep-id");
    expect(parsed["extra"]).toEqual({ a: 1 });
    expect(parsed["name"]).toBe("new");
    expect(parsed["description"]).toBe("desc");
    expect(parsed["template"]).toBe("T");
    expect(parsed["enabled"]).toBe(true);

    const noId = JSON.parse(
      mergePresetContent(JSON.stringify({ template: "T" }), {
        name: "N",
        description: "",
        template: "T2",
        enabled: false,
      }) ?? "{}"
    ) as Record<string, unknown>;
    expect(typeof noId["id"]).toBe("string");

    // 空原内容 + base → 以 base 为底
    const base = createPresetObject({ name: "B", description: "", template: "T", enabled: false });
    const fromBase = JSON.parse(
      mergePresetContent(
        null,
        { name: "B2", description: "d", template: "T2", enabled: true },
        base
      ) ?? "{}"
    ) as Record<string, unknown>;
    expect(fromBase["id"]).toBe(base.id);
    expect(fromBase["name"]).toBe("B2");

    expect(
      mergePresetContent("{broken", { name: "x", description: "", template: "t", enabled: true })
    ).toBeNull();
    expect(
      mergePresetContent("[1]", { name: "x", description: "", template: "t", enabled: true })
    ).toBeNull();
  });
});

describe("导入识别 interpretImport", () => {
  it("单条酒馆预设 {name, system_prompt} → 1 条预设（启用）", () => {
    const out = interpretImport(
      JSON.stringify({ name: "RP Pack", system_prompt: "You are a narrator of great skill." })
    );
    expect(out.kind).toBe("presets");
    if (out.kind === "presets") {
      expect(out.presets).toHaveLength(1);
      expect(out.presets[0]?.name).toBe("RP Pack");
      expect(out.presets[0]?.enabled).toBe(true);
    }
  });

  it("ImpExp 整包 {prompts, prompt_order} → 默认组合(不启用) + 各独立条目", () => {
    const raw = JSON.stringify({
      name: "Kit",
      prompts: [
        {
          identifier: "main",
          name: "Main",
          content: "Main prompt content long enough",
          enabled: true,
        },
        { identifier: "jb", name: "Jailbreak", content: "Jailbreak content long enough" },
      ],
      prompt_order: [{ order: [{ identifier: "main", enabled: true }] }],
    });
    const out = interpretImport(raw);
    expect(out.kind).toBe("presets");
    if (out.kind === "presets") {
      expect(out.presets).toHaveLength(3);
      expect(out.presets[0]?.enabled).toBe(false);
      expect(out.presets[0]?.name).toContain("默认组合");
      expect(out.presets[1]?.enabled).toBe(true);
      expect(out.presets[2]?.enabled).toBe(false);
    }
  });

  it("正则套件 → kind regex；随机 JSON/坏 JSON/空串 → invalid", () => {
    expect(interpretImport(JSON.stringify([{ findRegex: "/a/g", replaceString: "b" }])).kind).toBe(
      "regex"
    );
    expect(interpretImport(JSON.stringify({ hello: "world" })).kind).toBe("invalid");
    expect(interpretImport("{oops").kind).toBe("invalid");
    expect(interpretImport("   ").kind).toBe("invalid");
    expect(interpretImport(JSON.stringify([{ noRegex: true }])).kind).toBe("invalid");
  });
});

describe("正则规则纯函数", () => {
  it("parseRegexRulesDetailed / serializeRegexRules：空值、合法数组、坏 JSON、非数组", () => {
    expect(parseRegexRulesDetailed(null)).toEqual({ rules: [], error: null });
    expect(parseRegexRulesDetailed("  ")).toEqual({ rules: [], error: null });
    const rules: RegexRule[] = [
      {
        id: "r1",
        name: "A",
        pattern: "a",
        replacement: "b",
        enabled: true,
        flags: "gi",
        placement: [1, 2],
      },
      {
        id: "r2",
        name: "B",
        pattern: "c",
        replacement: "",
        enabled: false,
        minDepth: 0,
        maxDepth: 3,
      },
    ];
    const parsed = parseRegexRulesDetailed(JSON.stringify(rules));
    expect(parsed.error).toBeNull();
    expect(parsed.rules).toEqual(rules);
    expect(JSON.parse(serializeRegexRules(parsed.rules))).toEqual(rules);

    const bad = parseRegexRulesDetailed("{not json");
    expect(bad.rules).toEqual([]);
    expect(typeof bad.error).toBe("string");
    expect(parseRegexRulesDetailed('{"a":1}').error).toBe("not an array");

    // 无 pattern 的条目被跳过；缺 id/name 的补默认
    const lenient = parseRegexRulesDetailed(
      JSON.stringify([{ pattern: "x" }, { name: "no-pattern" }, "str"])
    );
    expect(lenient.error).toBeNull();
    expect(lenient.rules).toHaveLength(1);
    expect(lenient.rules[0]?.pattern).toBe("x");
    expect(lenient.rules[0]?.enabled).toBe(false);
    expect(typeof lenient.rules[0]?.id).toBe("string");
  });

  it("effectiveFlags：只留 gimsuy 且必含 g", () => {
    expect(effectiveFlags(undefined)).toBe("g");
    expect(effectiveFlags("")).toBe("g");
    expect(effectiveFlags("i")).toBe("gi");
    expect(effectiveFlags("ig")).toBe("gi");
    expect(effectiveFlags("gimsuy")).toBe("gimsuy");
    expect(effectiveFlags("gx!")).toBe("g");
  });

  it("validateRegexDraft：空 → required；坏正则 → invalid；合法 → null", () => {
    expect(validateRegexDraft({ pattern: "  ", flags: "g" })).toEqual({ pattern: "required" });
    expect(validateRegexDraft({ pattern: "(", flags: "g" })).toEqual({ pattern: "invalid" });
    expect(validateRegexDraft({ pattern: "a+", flags: "g" })).toEqual({ pattern: null });
    expect(validateRegexDraft({ pattern: "a+", flags: "!!!" })).toEqual({ pattern: null });
  });

  it("ruleFromDraft / draftFromRule / placementOf：新建、编辑保留扩展字段、默认显示", () => {
    const created = ruleFromDraft({
      name: "  ",
      pattern: "\\d+",
      flags: "i",
      replacement: "#",
      enabled: true,
      display: true,
      prompt: true,
    });
    expect(created.id).toMatch(/^rule-/);
    expect(created.name).toBe("regex");
    expect(created.flags).toBe("gi");
    expect(created.placement).toEqual([1, 2]);

    const none = ruleFromDraft({
      name: "N",
      pattern: "a",
      flags: "",
      replacement: "",
      enabled: false,
      display: false,
      prompt: false,
    });
    expect(none.placement).toEqual([1]);

    const existing: RegexRule = {
      id: "r9",
      name: "Old",
      pattern: "a",
      replacement: "b",
      enabled: true,
      placement: [2],
      minDepth: 1,
      maxDepth: 5,
    };
    expect(draftFromRule(existing)).toEqual({
      id: "r9",
      name: "Old",
      pattern: "a",
      flags: "g",
      replacement: "b",
      enabled: true,
      display: false,
      prompt: true,
    });
    const edited = ruleFromDraft(
      {
        id: "r9",
        name: "New",
        pattern: "c",
        flags: "g",
        replacement: "d",
        enabled: false,
        display: true,
        prompt: false,
      },
      existing
    );
    expect(edited.id).toBe("r9");
    expect(edited.minDepth).toBe(1);
    expect(edited.maxDepth).toBe(5);
    expect(edited.placement).toEqual([1]);

    expect(placementOf({ placement: undefined })).toEqual({ display: true, prompt: false });
    expect(placementOf({ placement: [2] })).toEqual({ display: false, prompt: true });
  });

  it("toggleRule / removeRule / mergeRules / mergeBuiltinRules", () => {
    const a: RegexRule = { id: "a", name: "A", pattern: "a", replacement: "", enabled: true };
    const b: RegexRule = { id: "b", name: "B", pattern: "b", replacement: "", enabled: false };
    expect(toggleRule([a, b], "a").map((r) => r.enabled)).toEqual([false, false]);
    expect(toggleRule([a, b], "zzz")).toEqual([a, b]);
    expect(removeRule([a, b], "a")).toEqual([b]);

    const a2: RegexRule = { ...a, name: "A2" };
    const c: RegexRule = { id: "c", name: "C", pattern: "c", replacement: "", enabled: true };
    const merged = mergeRules([a, b], [a2, c]);
    expect(merged.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(merged[0]?.name).toBe("A2");

    const first = mergeBuiltinRules([]);
    expect(first.added).toBe(BUILTIN_REGEX_RULES.length);
    expect(first.rules).toHaveLength(BUILTIN_REGEX_RULES.length);
    const second = mergeBuiltinRules(first.rules);
    expect(second.added).toBe(0);
    expect(second.rules).toHaveLength(BUILTIN_REGEX_RULES.length);
    // 返回的是副本：改结果不影响内置常量
    const touched = mergeBuiltinRules([]).rules;
    const target = touched[0];
    if (target !== undefined) target.name = "mutated";
    expect(BUILTIN_REGEX_RULES[0]?.name).not.toBe("mutated");
  });

  it("interpretRegexSuite + previewRegex：酒馆套件解析 / 非套件 null / 规则应用", () => {
    expect(interpretRegexSuite("")).toBeNull();
    expect(interpretRegexSuite(JSON.stringify({ a: 1 }))).toBeNull();
    const suite = interpretRegexSuite(
      JSON.stringify([
        {
          id: "t1",
          scriptName: "Strip",
          findRegex: "/\\(OOC:.*?\\)/gi",
          replaceString: "",
          placement: [1],
        },
        {
          id: "t2",
          scriptName: "PromptOnly",
          findRegex: "/x/",
          replaceString: "y",
          placement: [2],
          disabled: true,
        },
      ])
    );
    expect(suite).not.toBeNull();
    expect(suite?.rules).toHaveLength(2);
    expect(suite?.displayCount).toBe(1);
    expect(suite?.promptCount).toBe(1);
    expect(suite?.disabledCount).toBe(1);
    expect(suite?.rules[0]?.flags).toBe("gi");

    const rules: RegexRule[] = [
      { id: "ooc", name: "ooc", pattern: "\\(OOC:\\s*.*?\\)", replacement: "", enabled: true },
      { id: "caps", name: "caps", pattern: "([A-Z]+)", replacement: "$1", enabled: true },
    ];
    expect(previewRegex("hello (OOC: note) world", rules)).toBe("hello  world");
    // 禁用规则不生效；placement 只含 2 的规则不作用于显示
    const oocRule = rules[0];
    expect(oocRule).toBeDefined();
    if (oocRule !== undefined) {
      expect(previewRegex("x (OOC: y)", [{ ...oocRule, enabled: false }])).toBe("x (OOC: y)");
      expect(previewRegex("x (OOC: y)", [{ ...oocRule, placement: [2] }])).toBe("x (OOC: y)");
    }
  });
});

describe("API 归一器与错误文本", () => {
  it("normalizeFileList：宽容解析 files/summary；缺字段按默认", () => {
    const list = normalizeFileList({
      dir: "C:/v6/files/presets",
      files: [
        {
          name: "a.json",
          kind: "preset",
          bytes: 12.9,
          mtimeMs: 5,
          summary: { id: "a", name: "A", description: null, enabled: true, group: "G", order: 2 },
          parseError: false,
        },
        { name: "roster-index.json", kind: "roster-index", summary: null },
        { name: "bad.json", parseError: true, summary: "nope" },
        { kind: "preset" },
        "garbage",
      ],
      total: 99,
    });
    expect(list.dir).toBe("C:/v6/files/presets");
    expect(list.files.map((f) => f.name)).toEqual(["a.json", "roster-index.json", "bad.json"]);
    expect(list.total).toBe(3);
    expect(list.files[0]?.bytes).toBe(12);
    expect(list.files[0]?.summary).toEqual({
      id: "a",
      name: "A",
      description: null,
      enabled: true,
      group: "G",
      order: 2,
    });
    expect(list.files[1]?.summary).toBeNull();
    expect(list.files[2]?.kind).toBe("preset");
    expect(list.files[2]?.parseError).toBe(true);
    expect(list.files[2]?.summary).toBeNull();
    expect(normalizeFileList(null)).toEqual({ dir: "", files: [], total: 0 });
  });

  it("normalizeSettingView：plain/secret/moved/missing 与非法输入", () => {
    expect(
      normalizeSettingView(
        { key: "regex_rules", kind: "plain", value: "[]", present: true, locked: false, to: null },
        "x"
      )
    ).toEqual({
      key: "regex_rules",
      kind: "plain",
      value: "[]",
      present: true,
      locked: false,
      to: null,
    });
    expect(
      normalizeSettingView({ kind: "secret", present: true, locked: true, value: "leak" }, "k")
    ).toEqual({
      key: "k",
      kind: "secret",
      value: null,
      present: true,
      locked: true,
      to: null,
    });
    expect(normalizeSettingView({ kind: "moved", to: "vault:deepl" }, "k")).toEqual({
      key: "k",
      kind: "moved",
      value: null,
      present: false,
      locked: false,
      to: "vault:deepl",
    });
    expect(normalizeSettingView({ kind: "weird" }, "k").kind).toBe("missing");
    expect(normalizeSettingView(undefined, "k")).toEqual({
      key: "k",
      kind: "missing",
      value: null,
      present: false,
      locked: false,
      to: null,
    });
  });

  it("normalizeUsageReport：totals 求和兜底、sessionList 过滤、命中率 clamp", () => {
    const report = normalizeUsageReport({
      generatedAt: "2026-01-01T00:00:00.000Z",
      sessions: 2,
      totals: {
        uncachedInputTokens: 10,
        outputTokens: 20,
        cacheReadTokens: 30,
        cacheWriteTokens: 40,
      },
      cacheHitRate: 1.7,
      sessionList: [
        {
          sessionId: "s1",
          agentPreset: "mychat-work",
          createdAt: 123,
          totals: {
            uncachedInputTokens: 1,
            outputTokens: 2,
            cacheReadTokens: 3,
            cacheWriteTokens: 4,
          },
          totalTokens: 10,
          cacheHitRate: 0.5,
          pressureTokens: 100,
          contextWindow: 200,
        },
        { sessionId: "" },
        { agentPreset: "x" },
        { sessionId: "s2", totals: { outputTokens: 5 } },
      ],
    });
    expect(report.sessions).toBe(2);
    expect(report.totals).toEqual({
      uncachedInputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 30,
      cacheWriteTokens: 40,
      totalTokens: 100,
    });
    expect(report.cacheHitRate).toBe(1);
    expect(report.sessionList).toHaveLength(2);
    expect(report.sessionList[0]).toMatchObject({
      sessionId: "s1",
      totalTokens: 10,
      cacheHitRate: 0.5,
    });
    expect(report.sessionList[1]).toMatchObject({
      sessionId: "s2",
      agentPreset: null,
      totalTokens: 5,
      cacheHitRate: null,
      pressureTokens: null,
      contextWindow: null,
    });
    expect(normalizeUsageReport("x").sessions).toBe(0);
    expect(normalizeUsageReport(null).cacheHitRate).toBeNull();
  });

  it("describeError：带 code/message 的对象、Error、字符串", () => {
    expect(describeError({ code: "presets/file-not-found", message: "gone" })).toBe(
      "presets/file-not-found: gone"
    );
    expect(describeError({ code: "c" })).toBe("c");
    expect(describeError({ message: "m" })).toBe("m");
    expect(describeError(new Error("boom"))).toBe("boom");
    expect(describeError("plain")).toBe("plain");
    expect(describeError({})).toBe("[object Object]");
  });
});

describe("用量格式化", () => {
  it("formatTokenCount / formatPercent / shortSessionId / pressurePercent / cacheHitTone", () => {
    expect(formatTokenCount(0)).toBe("0");
    expect(formatTokenCount(999)).toBe("999");
    expect(formatTokenCount(12345)).toBe("12,345");
    expect(formatTokenCount(1234567.9)).toBe("1,234,567");
    expect(formatTokenCount(-5)).toBe("0");
    expect(formatTokenCount(Number.NaN)).toBe("0");

    expect(formatPercent(null)).toBe("—");
    expect(formatPercent(0)).toBe("0.0%");
    expect(formatPercent(0.8342)).toBe("83.4%");
    expect(formatPercent(0.5)).toBe("50.0%");
    expect(formatPercent(Number.NaN)).toBe("—");

    expect(shortSessionId("short")).toBe("short");
    expect(shortSessionId("0123456789abcdef")).toBe("01234567…");

    expect(pressurePercent({ pressureTokens: 500, contextWindow: 1000 })).toBe(50);
    expect(pressurePercent({ pressureTokens: 2000, contextWindow: 1000 })).toBe(100);
    expect(pressurePercent({ pressureTokens: null, contextWindow: 1000 })).toBeNull();
    expect(pressurePercent({ pressureTokens: 5, contextWindow: 0 })).toBeNull();
    expect(pressurePercent({ pressureTokens: 5, contextWindow: null })).toBeNull();

    expect(cacheHitTone(0.7)).toBe("success");
    expect(cacheHitTone(0.5)).toBe("success");
    expect(cacheHitTone(0.3)).toBe("warning");
    expect(cacheHitTone(0.1)).toBe("danger");
    expect(cacheHitTone(null)).toBe("neutral");
  });

  it("formatDateTime / formatIsoDateTime：本地时间、坏值 —", () => {
    const ms = new Date(2026, 2, 5, 9, 7).getTime();
    expect(formatDateTime(ms)).toBe("2026-03-05 09:07");
    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime(Number.NaN)).toBe("—");
    expect(formatIsoDateTime("")).toBe("—");
    expect(formatIsoDateTime("not-a-date")).toBe("not-a-date");
    expect(formatIsoDateTime(new Date(ms).toISOString())).toBe("2026-03-05 09:07");
  });
});

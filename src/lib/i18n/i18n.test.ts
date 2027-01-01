// src/lib/i18n/i18n.test.ts — i18n 接线：旧 1327 key 保留 + v6/shell.ts 注册 + 无冲突 + t/tIn/useT 语义。
import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCALE,
  getLocale,
  getLocaleTag,
  hasMessage,
  listMessageKeys,
  normalizeLocale,
  resetLocaleForTests,
  setLocale,
  subscribeLocale,
  t,
  tIn,
} from "./index";
import { shellV6Messages } from "./v6/shell";
import { drawV6Messages } from "./v6/draw";
import { gamesV6Messages } from "./v6/games";
import { charactersV6Messages } from "./v6/characters";
import { lorebookV6Messages } from "./v6/lorebook";
import { translateV6Messages } from "./v6/translate";
import { searchV6Messages } from "./v6/search";
import { presetsV6Messages } from "./v6/presets";
import { dashboardV6Messages } from "./v6/dashboard";
import { chatV6Messages } from "./v6/chat";
import { roleplayV6Messages } from "./v6/roleplay";
import { simulateV6Messages } from "./v6/simulate";
import { teamV6Messages } from "./v6/team";
import { knowledgeV6Messages } from "./v6/knowledge";
import { memoryV6Messages } from "./v6/memory";
import { skillsV6Messages } from "./v6/skills";
import { mcpV6Messages } from "./v6/mcp";
import { modelsV6Messages } from "./v6/models";
import { settingsV6Messages } from "./v6/settings";
import { onboardingV6Messages } from "./v6/onboarding";
import { pluginsV6Messages } from "./v6/plugins";
import { notesV6Messages } from "./v6/notes";
import { rssV6Messages } from "./v6/rss";
import { todoV6Messages } from "./v6/todo";
import { galleryV6Messages } from "./v6/gallery";
import { musicV6Messages } from "./v6/music";
import { videoV6Messages } from "./v6/video";
import { codeV6Messages } from "./v6/code";
import { companionV6Messages } from "./v6/companion";
import { shellMessages } from "./shell";
import { settingsMessages } from "./settings";
import { gamesMessages } from "./games";
import { chatMessages } from "./chat";
import { tavernMessages } from "./tavern";
import { knowledgeMessages } from "./knowledge";
import { miscMessages } from "./misc";
import { teamMessages } from "./team";
import { searchMessages } from "./search";
import { categoryMessages } from "./category";
import { performanceMessages } from "./performance";
import { pluginsEcoMessages } from "./plugins-eco";

describe("i18n v6 分片接线（FC-15）", () => {
  it("旧 12 分片合计 1327 key 原样保留（不删旧 key）", () => {
    const shards = [
      shellMessages,
      chatMessages,
      tavernMessages,
      settingsMessages,
      knowledgeMessages,
      miscMessages,
      teamMessages,
      searchMessages,
      categoryMessages,
      gamesMessages,
      performanceMessages,
      pluginsEcoMessages,
    ];
    const total = shards.reduce((n, s) => n + Object.keys(s).length, 0);
    expect(total).toBe(1327);
    expect(hasMessage("header.chat")).toBe(true);
    expect(hasMessage("nav.dashboard")).toBe(true);
    expect(hasMessage("settings.title")).toBe(true);
  });

  it("v6 分片（shell + 各面板 owner）全部已注册、分片间/与旧 key 无冲突；每个条目 zh/en 齐全非空", () => {
    const shards: Record<string, Record<string, Record<string, string>>> = {
      shell: shellV6Messages,
      draw: drawV6Messages,
      games: gamesV6Messages,
      characters: charactersV6Messages,
      lorebook: lorebookV6Messages,
      translate: translateV6Messages,
      search: searchV6Messages,
      presets: presetsV6Messages,
      dashboard: dashboardV6Messages,
      chat: chatV6Messages,
      roleplay: roleplayV6Messages,
      simulate: simulateV6Messages,
      team: teamV6Messages,
      knowledge: knowledgeV6Messages,
      memory: memoryV6Messages,
      skills: skillsV6Messages,
      mcp: mcpV6Messages,
      models: modelsV6Messages,
      settings: settingsV6Messages,
      onboarding: onboardingV6Messages,
      plugins: pluginsV6Messages,
      // W9 面板 v6 分片（8 个）
      notes: notesV6Messages,
      rss: rssV6Messages,
      todo: todoV6Messages,
      gallery: galleryV6Messages,
      music: musicV6Messages,
      video: videoV6Messages,
      code: codeV6Messages,
      companion: companionV6Messages,
    };
    const v6Keys = Object.keys(shellV6Messages);
    expect(v6Keys.length).toBeGreaterThan(120);

    const oldKeys = new Set<string>([
      ...Object.keys(shellMessages),
      ...Object.keys(chatMessages),
      ...Object.keys(settingsMessages),
      ...Object.keys(gamesMessages),
      ...Object.keys(tavernMessages),
      ...Object.keys(knowledgeMessages),
      ...Object.keys(miscMessages),
      ...Object.keys(teamMessages),
      ...Object.keys(searchMessages),
      ...Object.keys(categoryMessages),
      ...Object.keys(performanceMessages),
      ...Object.keys(pluginsEcoMessages),
    ]);

    // 所有 v6 分片合计（按唯一 key 计；分片间重复视为错误，避免静默覆盖）
    const seen = new Map<string, string>();
    const duplicates: string[] = [];
    let totalEntries = 0;
    const emptyShards: string[] = [];
    const oldConflicts: string[] = [];
    const unregistered: string[] = [];
    const badEntries: string[] = [];
    for (const [name, shard] of Object.entries(shards)) {
      const keys = Object.keys(shard);
      if (keys.length === 0) emptyShards.push(name);
      totalEntries += keys.length;
      for (const key of keys) {
        if (seen.has(key)) duplicates.push(`${key} (${seen.get(key)} / ${name})`);
        seen.set(key, name);
        if (oldKeys.has(key)) oldConflicts.push(`${name}:${key}`);
        if (!hasMessage(key)) unregistered.push(`${name}:${key}`);
        const entry = shard[key];
        const zh = entry?.["zh"];
        const en = entry?.["en"];
        if (
          typeof zh !== "string" ||
          zh.length === 0 ||
          typeof en !== "string" ||
          en.length === 0
        ) {
          badEntries.push(`${name}:${key}`);
        }
      }
    }
    // 一次性断言（逐 key 调 expect 在 ~900 条规模下会拖慢到超时）：把问题收集成列表再比对。
    expect(emptyShards).toEqual([]);
    expect(duplicates).toEqual([]);
    expect(oldConflicts).toEqual([]);
    expect(unregistered).toEqual([]);
    expect(badEntries).toEqual([]);
    expect(seen.size).toBe(totalEntries);
    // 已注册 key 总数 = 旧 1327 + v6 全部分片（按已注册分片计算，不写死面板分片数量）
    expect(listMessageKeys().length).toBe(1327 + seen.size);
  });

  it("新 8 面板 nav.* 与 8 组 group.* 齐备", () => {
    for (const id of ["notes", "todo", "code", "rss", "music", "video", "gallery", "companion"]) {
      expect(hasMessage(`nav.${id}`)).toBe(true);
    }
    for (const g of [
      "overview",
      "work",
      "productivity",
      "create",
      "play",
      "resource",
      "tools",
      "system",
    ]) {
      expect(hasMessage(`group.${g}`)).toBe(true);
    }
  });

  it("tIn：zh 默认、en 取英文、缺失 en 回退 zh、缺 key 返回 key 本身；插值为字面替换（$& 不解析）", () => {
    expect(tIn("zh", "nav.notes")).toBe("笔记");
    expect(tIn("en", "nav.notes")).toBe("Notes");
    expect(tIn("en-US", "nav.notes")).toBe("Notes");
    expect(tIn("zh", "kernel.error.rpcFailed", { message: "boom" })).toContain("boom");
    expect(tIn("en", "kernel.pill.version", { version: "0.4.0-rc.2" })).toBe("Kernel 0.4.0-rc.2");
    expect(tIn("zh", "no.such.key")).toBe("no.such.key");
    // $& 在替换值中按字面输出
    expect(tIn("zh", "kernel.error.rpcFailed", { message: "$& $' $$" })).toBe(
      "内核调用失败：$& $' $$"
    );
  });

  it("setLocale / t / subscribeLocale / getLocaleTag；相同值不通知；resetLocaleForTests 复位", () => {
    resetLocaleForTests();
    expect(getLocale()).toBe("zh");
    expect(getLocaleTag()).toBe("zh-CN");
    expect(DEFAULT_LOCALE).toBe("zh");
    expect(t("nav.notes")).toBe("笔记");
    let notified = 0;
    const off = subscribeLocale(() => {
      notified += 1;
    });
    setLocale("en");
    expect(notified).toBe(1);
    expect(getLocale()).toBe("en");
    expect(getLocaleTag()).toBe("en");
    expect(t("nav.notes")).toBe("Notes");
    setLocale("en");
    expect(notified).toBe(1); // 相同值不重复通知
    setLocale("zh-CN");
    expect(getLocale()).toBe("zh");
    expect(notified).toBe(2);
    off();
    setLocale("en");
    expect(notified).toBe(2);
    resetLocaleForTests();
    expect(getLocale()).toBe("zh");
  });

  it("normalizeLocale：en / en-US / en_GB → en；其它 → zh", () => {
    expect(normalizeLocale("en")).toBe("en");
    expect(normalizeLocale("EN-us")).toBe("en");
    expect(normalizeLocale("en_GB")).toBe("en");
    expect(normalizeLocale("zh-CN")).toBe("zh");
    expect(normalizeLocale(null)).toBe("zh");
    expect(normalizeLocale("fr")).toBe("zh");
    expect(normalizeLocale(undefined)).toBe("zh");
  });

  it("门禁 ui-contract 的引用面：所有内置面板 nameKey 存在", async () => {
    const panels = (await import("@/panels/builtin.panels.json")).default as {
      id: string;
      nameKey?: string;
    }[];
    for (const p of panels) {
      expect(p.nameKey, p.id).toBeDefined();
      expect(hasMessage(p.nameKey ?? ""), `${p.id} → ${p.nameKey}`).toBe(true);
    }
  });
});

// src/app/command-palette/command-palette.test.ts — 命令面板纯逻辑：前缀解析（> @ /）与混合打分排序。
import { describe, expect, it } from "vitest";
import {
  groupBySection,
  isPalettePrefix,
  paletteModeForPrefix,
  parsePaletteQuery,
  rankPaletteItems,
  scorePaletteItem,
  shouldAutoSpaceAfterPrefix,
  type RankablePaletteItem,
} from "./index";

describe("parsePaletteQuery（> 命令 / @ 引用 / / slash）", () => {
  it("无前缀：trim 后整体为查询文本", () => {
    expect(parsePaletteQuery("")).toEqual({ prefix: "", text: "", raw: "" });
    expect(parsePaletteQuery("  笔记 ")).toEqual({ prefix: "", text: "笔记", raw: "  笔记 " });
  });

  it("> 前缀 → 命令模式（前缀只在首个非空白字符生效）", () => {
    expect(parsePaletteQuery(">")).toEqual({ prefix: ">", text: "", raw: ">" });
    expect(parsePaletteQuery("  > 主题 ")).toEqual({ prefix: ">", text: "主题", raw: "  > 主题 " });
    // 前缀不在开头 → 当普通文本
    const mid = parsePaletteQuery("a > b");
    expect(mid.prefix).toBe("");
    expect(mid.text).toBe("a > b");
  });

  it("@ 前缀 → 引用；/ 前缀 → slash 命令；前缀后可直接跟内容", () => {
    expect(parsePaletteQuery("@角色")).toEqual({ prefix: "@", text: "角色", raw: "@角色" });
    expect(parsePaletteQuery("/theme")).toEqual({ prefix: "/", text: "theme", raw: "/theme" });
    expect(parsePaletteQuery("@ 会话 12")).toEqual({
      prefix: "@",
      text: "会话 12",
      raw: "@ 会话 12",
    });
  });

  it("paletteModeForPrefix / isPalettePrefix / shouldAutoSpaceAfterPrefix", () => {
    expect(paletteModeForPrefix("")).toBe("default");
    expect(paletteModeForPrefix(">")).toBe("commands");
    expect(paletteModeForPrefix("@")).toBe("references");
    expect(paletteModeForPrefix("/")).toBe("slash");
    expect(isPalettePrefix(">")).toBe(true);
    expect(isPalettePrefix("@")).toBe(true);
    expect(isPalettePrefix("/")).toBe(true);
    expect(isPalettePrefix("x")).toBe(false);
    expect(shouldAutoSpaceAfterPrefix("", ">")).toBe(true);
    expect(shouldAutoSpaceAfterPrefix(" ", "@")).toBe(true);
    expect(shouldAutoSpaceAfterPrefix(">", ">>")).toBe(false);
    expect(shouldAutoSpaceAfterPrefix("", "a")).toBe(false);
  });
});

describe("scorePaletteItem / rankPaletteItems（输入即混合排序）", () => {
  const item = (over: Partial<RankablePaletteItem> & { id: string }): RankablePaletteItem => ({
    title: over.id,
    section: "jump",
    ...over,
  });

  it("打分：标题完全相等 > 前缀 > 词段前缀 > 包含 > 关键词 > 副标题 > id", () => {
    const title = item({ id: "a", title: "主题" });
    expect(scorePaletteItem(title, "主题")).toBe(100);
    expect(scorePaletteItem(title, "主")).toBe(90);
    const seg = item({ id: "b", title: "设置 › 快捷键" });
    expect(scorePaletteItem(seg, "快捷键")).toBe(75); // 词段前缀
    expect(scorePaletteItem(seg, "快捷")).toBe(75); // 仍是从词段开头
    expect(scorePaletteItem(seg, "键")).toBe(65); // 仅包含
    const kw = item({ id: "c", title: "切换深浅色", keywords: ["theme", "主题"] });
    expect(scorePaletteItem(kw, "theme")).toBe(85);
    expect(scorePaletteItem(kw, "the")).toBe(75);
    expect(scorePaletteItem(kw, "主题")).toBe(85);
    expect(scorePaletteItem(kw, "深浅")).toBe(65);
    expect(scorePaletteItem(kw, "不存在的词")).toBe(0);
    expect(scorePaletteItem(title, "  ")).toBe(1); // 空查询全部同分
  });

  it("排序：分高者先；同分按段序 jump → search → command；再按原序（稳定）", () => {
    const items: RankablePaletteItem[] = [
      item({ id: "c1", title: "设置 › 快捷键", section: "command" }),
      item({ id: "s1", title: "设置 › 外观", section: "search" }),
      item({ id: "j1", title: "跳转到「设置」", section: "jump", keywords: ["设置"] }),
      item({ id: "c2", title: "打开设置", section: "command" }),
      item({ id: "j2", title: "跳转到「模型」", section: "jump" }),
    ];
    const ranked = rankPaletteItems(items, "设置");
    const ids = ranked.map((i) => i.id);
    // c1/s1 标题前缀 90（同分按段序 search 先于 command）；j1 关键词精确 85；c2 标题包含 65；j2 不匹配
    expect(ids).toEqual(["s1", "c1", "j1", "c2"]);

    // 分数更高者压过段序：命令项标题完全相等（100）排在跳转项（前缀 90）之前
    const withExact = [
      item({ id: "jump", title: "设置 › 外观", section: "jump" }),
      item({ id: "cmd", title: "设置", section: "command" }),
    ];
    expect(rankPaletteItems(withExact, "设置").map((i) => i.id)).toEqual(["cmd", "jump"]);
  });

  it("空查询保持原顺序；sections 选项限制排序范围", () => {
    const items: RankablePaletteItem[] = [
      item({ id: "a", title: "A", section: "command" }),
      item({ id: "b", title: "B", section: "jump" }),
    ];
    expect(rankPaletteItems(items, "").map((i) => i.id)).toEqual(["a", "b"]);
    expect(rankPaletteItems(items, "", { sections: ["jump"] }).map((i) => i.id)).toEqual(["b"]);
  });

  it("groupBySection 只合并相邻同段项（调用方保证传入的已是按段分好或段连续的列表）", () => {
    const items: RankablePaletteItem[] = [
      item({ id: "a", section: "jump" }),
      item({ id: "b", section: "jump" }),
      item({ id: "c", section: "command" }),
    ];
    expect(groupBySection(items).map((g) => [g.section, g.items.map((i) => i.id)])).toEqual([
      ["jump", ["a", "b"]],
      ["command", ["c"]],
    ]);
  });
});

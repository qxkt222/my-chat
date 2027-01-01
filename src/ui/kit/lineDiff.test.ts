// src/ui/kit/lineDiff.test.ts — 行级 diff / 统一补丁解析纯函数。
import { describe, expect, it } from "vitest";
import { buildDiff, diffLines, parseUnifiedPatch, splitLines } from "./lineDiff";

describe("splitLines", () => {
  it("空串 → []；去掉末尾换行；CRLF 归一；保留中间空行", () => {
    expect(splitLines("")).toEqual([]);
    expect(splitLines("a\n")).toEqual(["a"]);
    expect(splitLines("a\r\nb\r\n")).toEqual(["a", "b"]);
    expect(splitLines("a\n\nb")).toEqual(["a", "", "b"]);
  });
});

describe("diffLines（LCS 行级 diff）", () => {
  it("相同文本 → 全 same、统计 0/0；空→空 无行", () => {
    const same = diffLines("a\nb", "a\nb");
    expect(same.lines.map((l) => [l.type, l.text, l.oldNo, l.newNo])).toEqual([
      ["same", "a", 1, 1],
      ["same", "b", 2, 2],
    ]);
    expect(same.stats).toEqual({ added: 0, removed: 0 });
    expect(diffLines("", "")).toEqual({ lines: [], stats: { added: 0, removed: 0 } });
  });

  it("修改一行：-old 在 +new 之前；行号正确", () => {
    const r = diffLines("a\nb\nc", "a\nB\nc");
    expect(r.lines.map((l) => [l.type, l.text])).toEqual([
      ["same", "a"],
      ["remove", "b"],
      ["add", "B"],
      ["same", "c"],
    ]);
    expect(r.stats).toEqual({ added: 1, removed: 1 });
    expect(r.lines[1]).toMatchObject({ oldNo: 2 });
    expect(r.lines[1]?.newNo).toBeUndefined();
    expect(r.lines[2]).toMatchObject({ newNo: 2 });
    expect(r.lines[2]?.oldNo).toBeUndefined();
  });

  it("纯新增 / 纯删除 / 全文替换", () => {
    expect(diffLines("", "x\ny").lines.map((l) => l.type)).toEqual(["add", "add"]);
    expect(diffLines("", "x\ny").stats).toEqual({ added: 2, removed: 0 });
    expect(diffLines("x\ny", "").stats).toEqual({ added: 0, removed: 2 });
    expect(diffLines("x\ny", "").lines.map((l) => [l.type, l.oldNo])).toEqual([
      ["remove", 1],
      ["remove", 2],
    ]);
    const replace = diffLines("a\nb", "c\nd");
    expect(replace.stats).toEqual({ added: 2, removed: 2 });
    expect(replace.lines.map((l) => l.type)).toEqual(["remove", "remove", "add", "add"]);
  });

  it("插入到中间与删除中间行：未变行保持 same 并各得正确新旧行号", () => {
    const ins = diffLines("a\nc", "a\nb\nc");
    expect(ins.lines.map((l) => [l.type, l.text])).toEqual([
      ["same", "a"],
      ["add", "b"],
      ["same", "c"],
    ]);
    expect(ins.lines[2]).toMatchObject({ oldNo: 2, newNo: 3 });
    const del = diffLines("a\nb\nc", "a\nc");
    expect(del.lines.map((l) => [l.type, l.text])).toEqual([
      ["same", "a"],
      ["remove", "b"],
      ["same", "c"],
    ]);
    expect(del.stats).toEqual({ added: 0, removed: 1 });
  });

  it("确定性：同输入多次结果一致；重复行也能对齐", () => {
    const before = "x\nx\ny\nx";
    const after = "x\ny\nx\nx";
    const r1 = diffLines(before, after);
    const r2 = diffLines(before, after);
    expect(r1).toEqual(r2);
    // 重建 after：same + add 行拼起来 = 新文件
    const rebuilt = r1.lines
      .filter((l) => l.type !== "remove")
      .map((l) => l.text)
      .join("\n");
    expect(rebuilt).toBe(after);
    expect(r1.stats.added + r1.stats.removed).toBeGreaterThan(0);
  });
});

describe("parseUnifiedPatch", () => {
  it("解析 @@ hunk：+ 新增 / - 删除 / 空格上下文；忽略文件头与 \\ No newline", () => {
    const patch = [
      "diff --git a/a.txt b/a.txt",
      "index 111..222 100644",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1,3 +1,4 @@",
      " line1",
      "-line2",
      "+line2 changed",
      "+line2.5",
      " line3",
      "\\ No newline at end of file",
    ].join("\n");
    const r = parseUnifiedPatch(patch);
    expect(r.stats).toEqual({ added: 2, removed: 1 });
    expect(r.lines.map((l) => [l.type, l.text, l.oldNo, l.newNo])).toEqual([
      ["same", "line1", 1, 1],
      ["remove", "line2", 2, undefined],
      ["add", "line2 changed", undefined, 2],
      ["add", "line2.5", undefined, 3],
      ["same", "line3", 3, 4],
    ]);
  });

  it("空补丁/非 diff 文本 → 无行；buildDiff 优先 patch，否则走 before/after", () => {
    expect(parseUnifiedPatch("").lines).toEqual([]);
    expect(parseUnifiedPatch("just some text").lines).toEqual([]);
    const fromPatch = buildDiff({ patch: "@@ -1 +1 @@\n-a\n+b", before: "zzz", after: "yyy" });
    expect(fromPatch.lines.map((l) => [l.type, l.text])).toEqual([
      ["remove", "a"],
      ["add", "b"],
    ]);
    const fromText = buildDiff({ before: "zzz", after: "yyy" });
    expect(fromText.lines.map((l) => [l.type, l.text])).toEqual([
      ["remove", "zzz"],
      ["add", "yyy"],
    ]);
    expect(buildDiff({ patch: "", before: "a", after: "a" }).lines.map((l) => l.type)).toEqual([
      "same",
    ]);
  });
});

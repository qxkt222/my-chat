// components/simulation/presets.test.ts — 推演骰子回归
//
// 旧实现 `r.threshold != null ? r.text : r.text` 两支相同，阈值判定等于没写。
// 契约：
//   1. 有阈值 → 文本包含「判定 / 阈值 / 成功或失败」；
//   2. 无阈值 → 普通掷骰文本；
//   3. 掷骰是随机的（多次结果不应全部相同），且落在骰面范围内。

import { describe, it, expect } from "vitest";
import { rollDice } from "@/lib/sim-prompt";
import { formatDiceForInput } from "./presets";

describe("formatDiceForInput", () => {
  it("有阈值时输出判定文本（含阈值和成败）", () => {
    const line = formatDiceForInput({
      dice: "D100",
      roll: 42,
      threshold: 50,
      pass: false,
      text: "42 < 50 → 失败",
    });
    expect(line).toContain("判定");
    expect(line).toContain("42");
    expect(line).toContain("50");
    expect(line).toContain("失败");
  });

  it("无阈值时输出普通掷骰文本（不出现判定字样）", () => {
    const line = formatDiceForInput({
      dice: "D20",
      roll: 7,
      threshold: null,
      pass: null,
      text: "7",
    });
    expect(line).not.toContain("判定");
    expect(line).toContain("D20");
    expect(line).toContain("7");
  });

  it("rollDice 落在骰面范围内且多次结果随机", () => {
    const rolls = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const r = rollDice("D100");
      expect(r.roll).toBeGreaterThanOrEqual(1);
      expect(r.roll).toBeLessThanOrEqual(100);
      rolls.add(r.roll);
    }
    expect(rolls.size).toBeGreaterThan(1);
  });

  it("阈值判定与点数一致", () => {
    const r = rollDice("D20", 11);
    expect(r.threshold).toBe(11);
    expect(r.pass).toBe(r.roll >= 11);
  });
});

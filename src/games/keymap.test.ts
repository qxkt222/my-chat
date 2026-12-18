// games/keymap.test.ts — 键位归一、合并、解析、展示标签（契约 §4）
import { describe, it, expect } from "vitest";
import {
  MAX_KEYS_PER_ACTION,
  formatKeyLabel,
  mergeKeymap,
  normalizeKey,
  normalizeKeys,
  resolveAction,
} from "./keymap";

describe("normalizeKey", () => {
  it("空格 → Space", () => {
    expect(normalizeKey(" ")).toBe("Space");
  });

  it("单字符字母转小写，数字与符号保持", () => {
    expect(normalizeKey("A")).toBe("a");
    expect(normalizeKey("p")).toBe("p");
    expect(normalizeKey("1")).toBe("1");
    expect(normalizeKey("?")).toBe("?");
  });

  it("多字符键名（方向键/功能键）原样返回", () => {
    expect(normalizeKey("ArrowUp")).toBe("ArrowUp");
    expect(normalizeKey("Enter")).toBe("Enter");
    expect(normalizeKey("Escape")).toBe("Escape");
    expect(normalizeKey("Shift")).toBe("Shift");
    expect(normalizeKey("")).toBe("");
  });
});

describe("normalizeKeys", () => {
  it("逐个归一、去重、去空、保序", () => {
    expect(normalizeKeys(["W", "w", "", " ", "ArrowUp", " "])).toEqual(["w", "Space", "ArrowUp"]);
  });

  it("上限 4 个（MAX_KEYS_PER_ACTION）", () => {
    expect(MAX_KEYS_PER_ACTION).toBe(4);
    expect(normalizeKeys(["a", "b", "c", "d", "e", "f"])).toEqual(["a", "b", "c", "d"]);
  });

  it("空数组与全空输入返回空数组", () => {
    expect(normalizeKeys([])).toEqual([]);
    expect(normalizeKeys(["", ""])).toEqual([]);
  });
});

describe("mergeKeymap", () => {
  const controls = {
    up: ["ArrowUp", "W"],
    action: [" "],
  };

  it("无覆盖时归一化默认键位，返回新对象", () => {
    const merged = mergeKeymap(controls);
    expect(merged).toEqual({ up: ["ArrowUp", "w"], action: ["Space"] });
    expect(merged).not.toBe(controls);
    expect(merged.up).not.toBe(controls.up);
    // 不改入参
    expect(controls.up).toEqual(["ArrowUp", "W"]);
  });

  it("覆盖整体替代该动作默认键位（并归一化）", () => {
    const merged = mergeKeymap(controls, { up: ["I", "K"], action: ["Enter"] });
    expect(merged).toEqual({ up: ["i", "k"], action: ["Enter"] });
  });

  it("覆盖里多余的动作（controls 未声明）被忽略", () => {
    const merged = mergeKeymap(controls, { jump: ["j"] });
    expect(merged).toEqual({ up: ["ArrowUp", "w"], action: ["Space"] });
    expect("jump" in merged).toBe(false);
  });

  it("空覆盖数组回退到默认键位", () => {
    expect(mergeKeymap(controls, { up: [] })).toEqual({
      up: ["ArrowUp", "w"],
      action: ["Space"],
    });
  });

  it("不修改传入的 overrides", () => {
    const overrides = { up: ["X"] };
    const merged = mergeKeymap(controls, overrides);
    expect(merged.up).toEqual(["x"]);
    expect(overrides.up).toEqual(["X"]);
  });
});

describe("resolveAction", () => {
  const keymap = mergeKeymap({ up: ["ArrowUp", "W"], action: [" "], pause: ["p"] });

  it("归一化后匹配动作", () => {
    expect(resolveAction(keymap, "W")).toBe("up");
    expect(resolveAction(keymap, "arrowup")).toBeNull(); // 多字符键名区分大小写
    expect(resolveAction(keymap, "ArrowUp")).toBe("up");
    expect(resolveAction(keymap, " ")).toBe("action");
    expect(resolveAction(keymap, "P")).toBe("pause");
  });

  it("无匹配或空键返回 null", () => {
    expect(resolveAction(keymap, "z")).toBeNull();
    expect(resolveAction(keymap, "")).toBeNull();
  });

  it("同一键出现在多个动作时返回第一个动作", () => {
    const overlapping = { first: ["x"], second: ["x"] };
    expect(resolveAction(overlapping, "x")).toBe("first");
  });
});

describe("formatKeyLabel", () => {
  it("方向键用箭头，Escape → Esc，其余原样", () => {
    expect(formatKeyLabel("ArrowUp")).toBe("↑");
    expect(formatKeyLabel("ArrowDown")).toBe("↓");
    expect(formatKeyLabel("ArrowLeft")).toBe("←");
    expect(formatKeyLabel("ArrowRight")).toBe("→");
    expect(formatKeyLabel("Escape")).toBe("Esc");
    expect(formatKeyLabel("Enter")).toBe("Enter");
    expect(formatKeyLabel("Space")).toBe("Space");
    expect(formatKeyLabel("p")).toBe("p");
  });
});

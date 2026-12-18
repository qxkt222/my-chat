// @vitest-environment jsdom
// games/builtin/memory.test.tsx — 记忆翻牌纯逻辑 + 渲染冒烟

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { createFakeApi, renderGame } from "@/games/test-helpers";
import MemoryGame, {
  MEMORY_PAIRS,
  createDeck,
  createInitialState,
  createRng,
  flipCard,
  resolveMismatch,
  scoreMemory,
} from "./memory";

afterEach(() => {
  cleanup();
});

function pairIndices(): Map<string, number[]> {
  const deck = createDeck(createRng(5));
  const map = new Map<string, number[]>();
  deck.forEach((card, index) => {
    const list = map.get(card.emoji) ?? [];
    list.push(index);
    map.set(card.emoji, list);
  });
  return map;
}

describe("memory 纯逻辑", () => {
  it("createDeck：16 张牌、8 对 emoji、同 seed 确定", () => {
    const deck = createDeck(createRng(5));
    expect(deck).toHaveLength(MEMORY_PAIRS * 2);
    const counts = new Map<string, number>();
    for (const card of deck) counts.set(card.emoji, (counts.get(card.emoji) ?? 0) + 1);
    expect(counts.size).toBe(MEMORY_PAIRS);
    expect([...counts.values()].every((n) => n === 2)).toBe(true);
    expect(createDeck(createRng(5))).toEqual(deck);
  });

  it("flipCard：两张相同 → 配对保持、moves +1；两张不同 → 保留 flipped 等 resolveMismatch", () => {
    const pairs = [...pairIndices().values()];
    const firstPair = pairs[0];
    if (!firstPair || firstPair[0] === undefined || firstPair[1] === undefined) {
      throw new Error("missing pair");
    }
    let state = createInitialState(createRng(5));
    state = flipCard(state, firstPair[0]);
    expect(state.flipped).toEqual([firstPair[0]]);
    expect(state.moves).toBe(0);
    state = flipCard(state, firstPair[1]);
    expect(state.flipped).toEqual([]);
    expect(state.moves).toBe(1);
    expect(state.matchedPairs).toBe(1);
    expect(state.cards[firstPair[0]]?.matched).toBe(true);
    expect(state.cards[firstPair[1]]?.matched).toBe(true);

    const a = pairs[1]?.[0];
    const b = pairs[2]?.[0];
    if (a === undefined || b === undefined) throw new Error("missing pair");
    let mismatch = createInitialState(createRng(5));
    mismatch = flipCard(mismatch, a);
    mismatch = flipCard(mismatch, b);
    expect(mismatch.flipped).toHaveLength(2);
    expect(mismatch.moves).toBe(1);
    expect(mismatch.matchedPairs).toBe(0);
    // 两张未翻回前不能继续翻
    expect(flipCard(mismatch, pairs[3]?.[0] ?? 0)).toBe(mismatch);
    const resolved = resolveMismatch(mismatch);
    expect(resolved.flipped).toEqual([]);
    expect(resolved.moves).toBe(1);
    expect(resolveMismatch(resolved)).toBe(resolved);
  });

  it("配对全部完成 → over；分数公式 max(0, 120 - moves*5 - seconds)", () => {
    let state = createInitialState(createRng(5));
    for (const list of pairIndices().values()) {
      state = flipCard(state, list[0] ?? 0);
      state = flipCard(state, list[1] ?? 0);
    }
    expect(state.matchedPairs).toBe(MEMORY_PAIRS);
    expect(state.moves).toBe(MEMORY_PAIRS);
    expect(state.over).toBe(true);
    expect(scoreMemory(8, 10)).toBe(70);
    expect(scoreMemory(0, 0)).toBe(120);
    expect(scoreMemory(100, 100)).toBe(0);
  });
});

describe("memory 渲染冒烟", () => {
  it("挂载 16 张卡；点两张不同的牌步数 +1", () => {
    const api = createFakeApi();
    const { container } = renderGame(MemoryGame, { api, best: 0 });
    expect(container.querySelector('[data-game="memory"]')).not.toBeNull();
    const cards = container.querySelectorAll('[data-testid^="memory-card-"]');
    expect(cards).toHaveLength(16);

    // 初始牌组由固定 seed 洗牌，找两张不同 emoji 的牌
    const deck = createInitialState(createRng(64)).cards;
    const first = 0;
    const second = deck.findIndex((card, index) => index > 0 && card.emoji !== deck[0]?.emoji);
    expect(second).toBeGreaterThan(0);

    fireEvent.click(screen.getByTestId(`memory-card-${first}`));
    expect(screen.getByTestId(`memory-card-${first}`).getAttribute("data-shown")).toBe("true");
    fireEvent.click(screen.getByTestId(`memory-card-${second}`));
    expect(screen.getByTestId("memory-moves").textContent).toContain("1");
    expect(screen.getByTestId(`memory-card-${second}`).getAttribute("data-shown")).toBe("true");
  });
});

// @vitest-environment jsdom
// games/builtin/twentyfour.test.tsx — 24 点逻辑与渲染冒烟
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import {
  applyOp,
  canMake24,
  chooseOp,
  create24State,
  createRng,
  generate24,
  makeFrac,
  score24,
  selectCard,
  type TwentyFourState,
} from "./twentyfour";
import TwentyFourGame from "./twentyfour";
import { renderGame } from "@/games/test-helpers";

afterEach(() => cleanup());

function stateOf(nums: number[]): TwentyFourState {
  return {
    cards: nums.map((v) => ({ n: v, d: 1, expr: String(v) })),
    selected: [],
    op: null,
    moves: 0,
    status: "playing",
  };
}

describe("twentyfour 纯逻辑", () => {
  it("canMake24：有解与无解判定", () => {
    expect(canMake24([3, 3, 8, 8])).toBe(true);
    expect(canMake24([1, 2, 3, 4])).toBe(true);
    expect(canMake24([6, 6, 6, 6])).toBe(true);
    expect(canMake24([1, 1, 1, 1])).toBe(false);
    expect(canMake24([13, 13, 13, 13])).toBe(false);
  });

  it("applyOp / makeFrac：有理数精确运算与除零", () => {
    expect(applyOp(makeFrac(1), makeFrac(2), "/")).toEqual({ n: 1, d: 2 });
    expect(applyOp(makeFrac(1), makeFrac(0), "/")).toBeNull();
    expect(applyOp(makeFrac(1, 2), makeFrac(1, 2), "+")).toEqual({ n: 1, d: 1 });
    expect(applyOp(makeFrac(1), makeFrac(3), "-")).toEqual({ n: -2, d: 1 });
    expect(applyOp(makeFrac(2, 3), makeFrac(3, 2), "*")).toEqual({ n: 1, d: 1 });
    expect(makeFrac(6, -4)).toEqual({ n: -3, d: 2 });
  });

  it("generate24：1..13 四个数且保证有解", () => {
    for (const seed of [1, 7, 230, 999]) {
      const nums = generate24(createRng(seed));
      expect(nums.length).toBe(4);
      expect(nums.every((v) => Number.isInteger(v) && v >= 1 && v <= 13)).toBe(true);
      expect(canMake24(nums)).toBe(true);
    }
    const st = create24State(createRng(230));
    expect(st.cards.length).toBe(4);
    expect(st.status).toBe("playing");
  });

  it("selectCard / chooseOp：8/(3-8/3)=24 三步合成获胜", () => {
    let s = stateOf([3, 3, 8, 8]);
    // 8 / 3
    s = selectCard(s, 2);
    s = chooseOp(s, "/");
    expect(s.op).toBe("/");
    s = selectCard(s, 0);
    expect(s.moves).toBe(1);
    expect(s.cards.length).toBe(3);
    expect(s.cards[2]).toMatchObject({ n: 8, d: 3 });
    expect(s.status).toBe("playing");
    // 3 - 8/3 = 1/3
    s = selectCard(s, 0);
    s = chooseOp(s, "-");
    s = selectCard(s, 2);
    expect(s.cards.length).toBe(2);
    expect(s.cards[1]).toMatchObject({ n: 1, d: 3 });
    expect(s.status).toBe("playing");
    // 8 / (1/3) = 24
    s = selectCard(s, 0);
    s = chooseOp(s, "/");
    s = selectCard(s, 1);
    expect(s.cards.length).toBe(1);
    expect(s.cards[0]).toMatchObject({ n: 24, d: 1 });
    expect(s.moves).toBe(3);
    expect(s.status).toBe("won");
    expect(score24(s.moves)).toBe(940);
    expect(selectCard(s, 0)).toBe(s);
  });

  it("无解分支判负；点已选牌取消选择；score24", () => {
    let s = stateOf([3, 3, 8, 8]);
    s = selectCard(s, 0);
    s = selectCard(s, 0);
    expect(s.selected).toEqual([]);
    // 8 - 8 = 0 → 剩 3,3,0 无解
    let dead = selectCard(stateOf([3, 3, 8, 8]), 2);
    dead = chooseOp(dead, "-");
    dead = selectCard(dead, 3);
    expect(dead.cards.length).toBe(3);
    expect(dead.status).toBe("lost");
    expect(chooseOp(dead, "+")).toBe(dead);
    expect(score24(0)).toBe(1000);
    expect(score24(3)).toBe(940);
    expect(score24(60)).toBe(0);
  });
});

describe("twentyfour 组件", () => {
  it("渲染冒烟：4 张数字牌与 4 个运算符按钮，卸载不报错", () => {
    const { container, getByTestId, unmount } = renderGame(TwentyFourGame, { best: 900 });
    expect(container.querySelector('[data-game="twentyfour"]')).not.toBeNull();
    for (let i = 0; i < 4; i++) expect(getByTestId(`tf-card-${i}`)).toBeTruthy();
    for (const op of ["+", "-", "*", "/"]) expect(getByTestId(`tf-op-${op}`)).toBeTruthy();
    expect(() => unmount()).not.toThrow();
  });

  it("点选牌与运算符：选中高亮，点下第二张牌即合并并计步", () => {
    const r = renderGame(TwentyFourGame, { best: 0 });
    fireEvent.click(r.getByTestId("tf-card-0"));
    expect(r.getByTestId("tf-card-0").getAttribute("data-selected")).toBe("true");
    fireEvent.click(r.getByTestId("tf-op-+"));
    expect(r.getByTestId("tf-op-+").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(r.getByTestId("tf-card-1"));
    expect(r.getByTestId("tf-moves").textContent).toContain("1");
    expect(r.getByTestId("tf-cards").children.length).toBe(3);
  });
});

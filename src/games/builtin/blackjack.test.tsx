// @vitest-environment jsdom
// games/builtin/blackjack.test.tsx — 21 点纯逻辑 + 渲染冒烟
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { createFakeApi, renderGame } from "@/games/test-helpers";
import BlackjackGame, {
  dealerShouldHit,
  dealInitial,
  handValue,
  hit,
  scoreBlackjack,
  settleRound,
  stand,
  type BlackjackState,
  type PlayingCard,
  type Rank,
} from "./blackjack";

afterEach(() => cleanup());

const c = (rank: Rank): PlayingCard => ({ rank, suit: "♠" });

describe("blackjack 纯逻辑", () => {
  it("handValue：A 算 1/11、JQK 算 10，爆牌时 A 降为 1", () => {
    expect(handValue([c("A"), c("K")])).toBe(21);
    expect(handValue([c("A"), c("A"), c("9")])).toBe(21);
    expect(handValue([c("10"), c("J"), c("Q")])).toBe(30);
    expect(handValue([c("A"), c("5")])).toBe(16);
  });

  it("dealerShouldHit：<17 必拿、≥17 停牌", () => {
    expect(dealerShouldHit([c("10"), c("6")])).toBe(true);
    expect(dealerShouldHit([c("A"), c("5")])).toBe(true);
    expect(dealerShouldHit([c("10"), c("7")])).toBe(false);
    expect(dealerShouldHit([c("A"), c("6")])).toBe(false);
  });

  it("settleRound：爆牌先判，其次比大小，相等平局", () => {
    expect(settleRound([c("10"), c("9")], [c("10"), c("8")])).toBe("win");
    expect(settleRound([c("10"), c("8")], [c("10"), c("9")])).toBe("lose");
    expect(settleRound([c("10"), c("9")], [c("10"), c("9")])).toBe("draw");
    expect(settleRound([c("10"), c("9"), c("5")], [c("10"), c("9")])).toBe("lose");
    expect(settleRound([c("10"), c("9")], [c("10"), c("9"), c("5")])).toBe("win");
  });

  it("hit：安全补牌继续；超过 21 立即爆牌判负", () => {
    const safe: BlackjackState = {
      deck: [c("2"), c("3")],
      player: [c("10"), c("5")],
      dealer: [c("10"), c("8")],
      phase: "player",
      result: null,
    };
    const afterSafe = hit(safe);
    expect(handValue(afterSafe.player)).toBe(17);
    expect(afterSafe.phase).toBe("player");
    expect(afterSafe.deck).toHaveLength(1);

    const bust: BlackjackState = {
      deck: [c("K")],
      player: [c("10"), c("9")],
      dealer: [c("10"), c("8")],
      phase: "player",
      result: null,
    };
    const afterBust = hit(bust);
    expect(afterBust.phase).toBe("over");
    expect(afterBust.result).toBe("lose");
  });

  it("stand：庄家 <17 连续补牌直到 ≥17，再结算", () => {
    const state: BlackjackState = {
      deck: [c("5"), c("10")],
      player: [c("10"), c("8")],
      dealer: [c("10"), c("6")],
      phase: "player",
      result: null,
    };
    const after = stand(state);
    expect(handValue(after.dealer)).toBe(21);
    expect(after.phase).toBe("over");
    expect(after.result).toBe("lose");

    const stand17: BlackjackState = {
      deck: [c("9")],
      player: [c("10"), c("9")],
      dealer: [c("10"), c("7")],
      phase: "player",
      result: null,
    };
    const done = stand(stand17);
    expect(handValue(done.dealer)).toBe(17);
    expect(done.result).toBe("win");
  });

  it("dealInitial 发 2+2 张，余 48 张；scoreBlackjack 胜 100 / 平 50 / 负 10", () => {
    const s = dealInitial(() => 0.3);
    expect(s.player).toHaveLength(2);
    expect(s.dealer).toHaveLength(2);
    expect(s.deck).toHaveLength(48);
    expect(s.phase).toBe("player");
    expect(scoreBlackjack("win")).toBe(100);
    expect(scoreBlackjack("draw")).toBe(50);
    expect(scoreBlackjack("lose")).toBe(10);
  });
});

describe("blackjack 渲染", () => {
  it("挂载牌桌：庄家第二张暗牌；停牌后结算、显示结果并记录一次分数", () => {
    const api = createFakeApi();
    const { container, unmount } = renderGame(BlackjackGame, { api });
    expect(container.querySelector('[data-game="blackjack"]')).toBeTruthy();
    expect(screen.getByTestId("blackjack-dealer-card-1").textContent).toBe("🂠");
    expect(screen.getByTestId("blackjack-player-card-0")).toBeTruthy();

    fireEvent.click(screen.getByTestId("blackjack-stand"));
    expect(screen.getByTestId("blackjack-over")).toBeTruthy();
    expect(screen.getByTestId("blackjack-dealer-card-1").textContent).not.toBe("🂠");
    expect(api.recordScore).toHaveBeenCalledTimes(1);
    unmount();
  });
});

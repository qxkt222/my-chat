// @vitest-environment jsdom
// games/builtin/reaction.test.tsx — 反应测试纯逻辑 + 初始渲染/提前点击冒烟（不依赖真实计时）
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderGame } from "@/games/test-helpers";
import ReactionGame, {
  REACTION_MAX_MS,
  REACTION_MIN_MS,
  nextPhase,
  reactionDelay,
  reactionScore,
} from "./reaction";

afterEach(() => cleanup());

describe("reaction 纯逻辑", () => {
  it("reactionDelay：落在 1.2–3s 区间内", () => {
    expect(reactionDelay(() => 0)).toBe(REACTION_MIN_MS);
    expect(reactionDelay(() => 0.999999)).toBe(REACTION_MAX_MS);
    expect(reactionDelay(() => 0.5)).toBe(2100);
    for (const r of [0.1, 0.25, 0.75, 0.9]) {
      const d = reactionDelay(() => r);
      expect(d).toBeGreaterThanOrEqual(REACTION_MIN_MS);
      expect(d).toBeLessThanOrEqual(REACTION_MAX_MS);
    }
  });

  it("reactionScore：越快越高，下限 0", () => {
    expect(reactionScore(0)).toBe(1000);
    expect(reactionScore(200)).toBe(900);
    expect(reactionScore(201)).toBe(899);
    expect(reactionScore(500)).toBe(750);
    expect(reactionScore(3000)).toBe(0);
    expect(reactionScore(9000)).toBe(0);
  });

  it("nextPhase：开始/绿灯/点击的状态迁移", () => {
    expect(nextPhase("idle", "start")).toBe("waiting");
    expect(nextPhase("idle", "tap")).toBe("waiting");
    expect(nextPhase("waiting", "go")).toBe("ready");
    expect(nextPhase("waiting", "tap")).toBe("early");
    expect(nextPhase("ready", "tap")).toBe("result");
    expect(nextPhase("ready", "start")).toBe("ready");
    expect(nextPhase("early", "start")).toBe("waiting");
    expect(nextPhase("result", "tap")).toBe("waiting");
    expect(nextPhase("idle", "go")).toBe("idle");
  });
});

describe("reaction 渲染", () => {
  it("初始渲染为 idle；提前点击变 waiting → early（失败重开）；unmount 清理定时器", () => {
    const { container, unmount } = renderGame(ReactionGame);
    expect(container.querySelector('[data-game="reaction"]')).toBeTruthy();
    const pad = screen.getByTestId("reaction-pad");
    expect(pad.getAttribute("data-phase")).toBe("idle");
    expect(pad.textContent).toContain("点击开始");

    fireEvent.click(pad);
    expect(pad.getAttribute("data-phase")).toBe("waiting");

    fireEvent.click(pad);
    expect(pad.getAttribute("data-phase")).toBe("early");
    expect(pad.textContent).toContain("太早了");

    fireEvent.click(pad);
    expect(pad.getAttribute("data-phase")).toBe("waiting");
    unmount();
  });
});

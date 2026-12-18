// games/builtin/hanoi.tsx — 汉诺塔（契约 docs/games-contract.md §9，order 220）
//
// DOM 3 柱，可选 4/5/6 盘（默认 4）：left/right（←→/ad）移动光标柱，
// action（Space/Enter）选源柱（高亮）→ 移到光标柱；小盘不能压大盘；
// 所有盘移到最右柱即胜。分数 = max(0, 1000 - (moves - (2^n - 1)) * 20)。
// 纯逻辑 createHanoi / canMoveHanoi / selectPeg / moveCursor / scoreHanoi 导出供单测。

import { useCallback, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "hanoi",
  titleKey: "games.hanoi.title",
  descKey: "games.hanoi.desc",
  category: "puzzle",
  controls: {
    left: ["ArrowLeft", "a"],
    right: ["ArrowRight", "d"],
    action: ["Space", "Enter"],
    restart: ["r"],
  },
  hasScore: true,
  hasSave: false,
  order: 220,
  width: 0,
  height: 0,
};

export const HANOI_PEGS = 3;
export const HANOI_DEFAULT_DISKS = 4;
export const HANOI_DISK_OPTIONS = [4, 5, 6] as const;
const DISK_COLORS = ["#ef4444", "#f59e0b", "#eab308", "#22c55e", "#3b82f6", "#a855f7"];

export interface HanoiState {
  disks: number;
  /** 每柱从底到顶排列（值越大盘越大） */
  pegs: number[][];
  /** 键盘光标所在柱 0..2 */
  cursor: number;
  /** 已拾取的源柱；null = 未选 */
  selected: number | null;
  moves: number;
  won: boolean;
}

export function createHanoi(disks = HANOI_DEFAULT_DISKS): HanoiState {
  const first = Array.from({ length: disks }, (_, i) => disks - i);
  return { disks, pegs: [first, [], []], cursor: 0, selected: null, moves: 0, won: false };
}

export function minHanoiMoves(disks: number): number {
  return 2 ** disks - 1;
}

/** 顶盘 from 能否放到 to 上（空柱或更大盘之上）。 */
export function canMoveHanoi(
  pegs: readonly (readonly number[])[],
  from: number,
  to: number
): boolean {
  if (from === to) return false;
  const src = pegs[from];
  const dst = pegs[to];
  if (!src || !dst) return false;
  const top = src[src.length - 1];
  if (top === undefined) return false;
  const dstTop = dst[dst.length - 1];
  return dstTop === undefined || top < dstTop;
}

/** left/right 移动光标（循环 0→1→2→0）。 */
export function moveCursor(state: HanoiState, delta: number): HanoiState {
  if (state.won) return state;
  const cursor = (((state.cursor + delta) % HANOI_PEGS) + HANOI_PEGS) % HANOI_PEGS;
  return { ...state, cursor };
}

/**
 * 点击/操作某柱：
 * - 未选源柱：该柱非空则拾取其顶盘（selected = peg）；
 * - 再点同一柱：取消拾取；
 * - 点另一柱：合法则移动并步数 +1（最右柱集齐全部盘即胜），非法则保持拾取状态。
 */
export function selectPeg(state: HanoiState, peg: number): HanoiState {
  if (state.won || peg < 0 || peg >= HANOI_PEGS) return state;
  if (state.selected === null) {
    const src = state.pegs[peg];
    if (!src || src.length === 0) return { ...state, cursor: peg };
    return { ...state, cursor: peg, selected: peg };
  }
  if (state.selected === peg) return { ...state, cursor: peg, selected: null };
  if (!canMoveHanoi(state.pegs, state.selected, peg)) return { ...state, cursor: peg };
  const from = state.selected;
  const fromPeg = state.pegs[from];
  const moving = fromPeg?.[fromPeg.length - 1];
  if (moving === undefined) return { ...state, cursor: peg, selected: null };
  const pegs = state.pegs.map((p, i) => {
    if (i === from) return p.slice(0, -1);
    if (i === peg) return [...p, moving];
    return [...p];
  });
  const moves = state.moves + 1;
  const won = (pegs[HANOI_PEGS - 1]?.length ?? 0) === state.disks;
  return { ...state, pegs, cursor: peg, selected: null, moves, won };
}

export function scoreHanoi(moves: number, disks: number): number {
  const extra = Math.max(0, moves - minHanoiMoves(disks));
  return Math.max(0, 1000 - extra * 20);
}

export default function HanoiGame({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<HanoiState>(() => createHanoi(HANOI_DEFAULT_DISKS));
  const stateRef = useRef<HanoiState>(state);
  const [finalScore, setFinalScore] = useState<number | null>(null);

  const commit = useCallback(
    (next: HanoiState) => {
      const cur = stateRef.current;
      if (next === cur) return;
      stateRef.current = next;
      setState(next);
      if (next.won && !cur.won) {
        const score = scoreHanoi(next.moves, next.disks);
        setFinalScore(score);
        api.recordScore(score);
      }
    },
    [api]
  );

  const reset = useCallback((disks: number) => {
    const fresh = createHanoi(disks);
    stateRef.current = fresh;
    setFinalScore(null);
    setState(fresh);
  }, []);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === null) return;
      const cur = stateRef.current;
      if (action === "restart") {
        reset(cur.disks);
        return;
      }
      if (action === "left") {
        commit(moveCursor(cur, -1));
        return;
      }
      if (action === "right") {
        commit(moveCursor(cur, 1));
        return;
      }
      if (action === "action") commit(selectPeg(cur, cur.cursor));
    },
    [api, commit, reset]
  );
  const { ref: stageRef, onKeyDown } = useGameInput(onKey, { enabled: !state.won });

  const minMoves = minHanoiMoves(state.disks);

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="hanoi"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="hanoi-moves">
          👣 {state.moves} / {minMoves}
        </span>
        <span data-testid="hanoi-best">
          {t("games.best")} {Math.max(best, finalScore ?? 0)}
        </span>
        <span className="flex items-center gap-sp-1">
          {HANOI_DISK_OPTIONS.map((n) => (
            <button
              key={n}
              type="button"
              data-testid={`hanoi-disks-${n}`}
              onClick={() => reset(n)}
              className="h-6 w-6 rounded-[4px] text-fs-12"
              style={{
                background: state.disks === n ? "#1d4ed8" : "#334155",
                color: "#f8fafc",
              }}
            >
              {n}
            </button>
          ))}
        </span>
      </div>
      <div className="flex items-end gap-sp-4" data-testid="hanoi-board">
        {state.pegs.map((peg, pegIndex) => {
          const isCursor = state.cursor === pegIndex;
          const isSelected = state.selected === pegIndex;
          return (
            <button
              key={pegIndex}
              type="button"
              data-testid={`hanoi-peg-${pegIndex}`}
              data-selected={isSelected ? "true" : "false"}
              aria-pressed={isSelected}
              onClick={() => commit(selectPeg(stateRef.current, pegIndex))}
              className="flex w-[140px] flex-col-reverse items-center justify-start gap-[3px] rounded-[var(--radius-sm)] pb-sp-1 focus:outline-none"
              style={{
                height: 220,
                background: isSelected ? "#1d4ed855" : isCursor ? "#33415555" : "transparent",
                borderBottom: `4px solid ${isCursor ? "#60a5fa" : "#64748b"}`,
              }}
            >
              {peg.map((size) => (
                <span
                  key={size}
                  className="block rounded-full"
                  style={{
                    width: 24 + size * 16,
                    height: 18,
                    background: DISK_COLORS[size - 1] ?? "#94a3b8",
                    boxShadow:
                      isSelected && peg[peg.length - 1] === size ? "0 0 0 2px #fff" : "none",
                  }}
                />
              ))}
            </button>
          );
        })}
      </div>
      {state.won && (
        <div
          data-testid="hanoi-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">🏆</div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? 0}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? 0)}
          </div>
          <Button
            size="sm"
            variant="primary"
            data-testid="hanoi-restart"
            onClick={() => reset(stateRef.current.disks)}
          >
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}

// games/ui/test-services.ts — 测试用 GameShellServices 内存实现（仅被 *.test.tsx 引入，非生产代码）。
// 语义与 @/games/store 对齐：computeScore 只升不降、键位覆盖 normalizeKeys、状态变更通知订阅者。

import { vi } from "vitest";
import { computeScore, type GameScoreRecord } from "@/games/storage";
import { normalizeKeys } from "@/games/keymap";
import type { UserGameModule } from "@/games/types";
import type { GameShellServices } from "./services";

export interface FakeShellServices extends GameShellServices {
  scores: Record<string, GameScoreRecord>;
  saves: Record<string, unknown>;
  keybinds: Record<string, Record<string, string[]>>;
  toastMock: ReturnType<typeof vi.fn>;
  loadUserModuleMock: ReturnType<typeof vi.fn>;
  emit(): void;
}

export interface FakeShellOptions {
  t?: (key: string, vars?: Record<string, string | number>) => string;
  now?: () => number;
  loadUserModule?: (entryPath: string) => Promise<UserGameModule>;
  initialScores?: Record<string, GameScoreRecord>;
  initialSaves?: Record<string, unknown>;
  initialKeybinds?: Record<string, Record<string, string[]>>;
}

export function createFakeShellServices(opts: FakeShellOptions = {}): FakeShellServices {
  const listeners = new Set<() => void>();
  const now = opts.now ?? (() => 1_700_000_000_000);
  const t =
    opts.t ??
    ((key: string, vars?: Record<string, string | number>) =>
      vars === undefined ? key : `${key}:${JSON.stringify(vars)}`);
  const scores: Record<string, GameScoreRecord> = { ...(opts.initialScores ?? {}) };
  const saves: Record<string, unknown> = { ...(opts.initialSaves ?? {}) };
  const keybinds: Record<string, Record<string, string[]>> = { ...(opts.initialKeybinds ?? {}) };
  const toastMock = vi.fn();
  const loadUserModuleMock = vi.fn(
    opts.loadUserModule ?? (() => Promise.reject(new Error("loadUserModule not configured")))
  );
  const emit = (): void => {
    for (const listener of [...listeners]) listener();
  };

  return {
    scores,
    saves,
    keybinds,
    toastMock,
    loadUserModuleMock,
    emit,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getBest: (gameId) => scores[gameId]?.best ?? 0,
    getKeybinds: (gameId) => keybinds[gameId],
    recordScore: (gameId, score) => {
      const { record, isNewBest } = computeScore(scores[gameId], score, now());
      scores[gameId] = record;
      emit();
      return isNewBest;
    },
    saveState: (gameId, state) => {
      saves[gameId] = state;
      emit();
    },
    loadState: (gameId) =>
      Object.prototype.hasOwnProperty.call(saves, gameId) ? (saves[gameId] ?? null) : null,
    clearSave: (gameId) => {
      delete saves[gameId];
      emit();
    },
    setKeybind: (gameId, action, keys) => {
      const actions = { ...(keybinds[gameId] ?? {}) };
      const normalized = normalizeKeys(keys);
      if (normalized.length === 0) delete actions[action];
      else actions[action] = normalized;
      if (Object.keys(actions).length === 0) delete keybinds[gameId];
      else keybinds[gameId] = actions;
      emit();
    },
    resetKeybinds: (gameId) => {
      delete keybinds[gameId];
      emit();
    },
    loadUserModule: (entryPath) => loadUserModuleMock(entryPath) as Promise<UserGameModule>,
    toast: toastMock,
    t,
  };
}

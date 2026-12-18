// stores/useSimulationStore/defaults.ts — 新建推演的默认配置
//
// 设置 → 推演 里保存的「默认玩法」落到 localStorage；新建推演弹层从这里
// 初始化，用户不用每次重新选一套状态/节奏/回合数。

import type { SimPacing, SimStateMode, SimStateUpdate, SimType } from "@/types";

export interface SimDefaults {
  type: SimType;
  stateMode: SimStateMode;
  pacing: SimPacing;
  stateUpdate: SimStateUpdate;
  autoRounds: number;
  setup: string;
}

export const DEFAULT_SIM_DEFAULTS: SimDefaults = {
  type: "story",
  stateMode: "text",
  pacing: "turn",
  stateUpdate: "every",
  autoRounds: 3,
  setup: "",
};

const KEY = "sim_defaults";

const TYPES: SimType[] = ["story", "sandbox", "tactical"];
const STATE_MODES: SimStateMode[] = ["text", "table", "none"];
const PACINGS: SimPacing[] = ["turn", "time", "auto"];
const UPDATES: SimStateUpdate[] = ["every", "lazy", "inline"];

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/** 读取默认配置；损坏/缺字段时逐项回落到内置默认值。 */
export function loadSimDefaults(): SimDefaults {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_SIM_DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<SimDefaults> & Record<string, unknown>;
    const rounds = Number(parsed.autoRounds);
    return {
      type: pick(parsed.type, TYPES, DEFAULT_SIM_DEFAULTS.type),
      stateMode: pick(parsed.stateMode, STATE_MODES, DEFAULT_SIM_DEFAULTS.stateMode),
      pacing: pick(parsed.pacing, PACINGS, DEFAULT_SIM_DEFAULTS.pacing),
      stateUpdate: pick(parsed.stateUpdate, UPDATES, DEFAULT_SIM_DEFAULTS.stateUpdate),
      autoRounds: Number.isFinite(rounds) && rounds >= 1 ? Math.min(10, Math.round(rounds)) : 3,
      setup: typeof parsed.setup === "string" ? parsed.setup : "",
    };
  } catch {
    return { ...DEFAULT_SIM_DEFAULTS };
  }
}

export function saveSimDefaults(defaults: SimDefaults): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(defaults));
  } catch {
    // localStorage 不可用（隐私模式/配额满）时放弃保存，不影响会话创建
  }
}

// stores/useSettingsStore/defaults.ts — 设置 store 的默认值与启动初值（从 useSettingsStore.ts 拆出）
//
// 这些都是与 store 状态无关的常量/纯函数；修改默认参数时只看这一个文件。
import type { BudgetConfig, ModelParameters, SamplerPreset } from "@/types";
import type { DrawConfig, DrawDefaults, ScopedSettingsValues, SettingsScope } from "./types";

export const DEFAULT_DRAW_DEFAULTS: DrawDefaults = {
  size: "1024x1024",
  steps: 20,
  cfgScale: 7,
  seed: -1,
  sampler: "",
};

export const DEFAULT_DRAW_CONFIG: DrawConfig = {
  engine: "chat-model",
  baseUrl: "",
  apiKey: "",
  model: "",
  defaults: { ...DEFAULT_DRAW_DEFAULTS },
  comfyWorkflow: "",
};

export const DEFAULT_PARAMS: ModelParameters = { temperature: 0.7, max_tokens: 2048 };

/** Token 预算默认:自动模式 + 90% 使用率 + 缺省 8k 窗口 */
export const DEFAULT_BUDGET: BudgetConfig = {
  mode: "auto",
  usage_pct: 90,
  default_context_window: 8192,
};

export const BUILTIN_SAMPLERS: SamplerPreset[] = [
  {
    id: "sampler-default-rp",
    name: "RP 默认(酒馆风格)",
    temperature: 0.8,
    top_p: 0.95,
    repetition_penalty: 1.1,
  },
  {
    id: "sampler-local-dry",
    name: "本地后端(DRY+重复抑制)",
    temperature: 0.9,
    dry_multiplier: 0.8,
    dry_base: 1.75,
    dry_allowed_length: 2,
  },
];

const WORK_SUB_MODE_STORAGE_KEY = "work_sub_mode";

/**
 * 启动时读子模式。直接读 localStorage（key 与 useConversationStore/helpers 共用），
 * 而不是反向 import 会话 store，避免循环依赖。
 */
export function readInitialScope(): SettingsScope {
  try {
    if (
      typeof localStorage !== "undefined" &&
      localStorage.getItem(WORK_SUB_MODE_STORAGE_KEY) === "chat"
    ) {
      return "chat";
    }
  } catch {
    /* ignore */
  }
  return "work";
}

export function defaultScopedValues(): ScopedSettingsValues {
  return {
    activeModel: "",
    defaultParameters: { ...DEFAULT_PARAMS },
    budgetConfig: { ...DEFAULT_BUDGET },
    globalInstruction: "",
    thinkingEnabled: true,
    reasoningEffort: "high",
    stoppingStrings: [],
  };
}

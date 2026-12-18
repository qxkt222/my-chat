// stores/useSettingsStore/parse.ts — 持久化值读取/解析（从 useSettingsStore.ts 拆出）
//
// 全部是「读库 → 收敛成合法结构」的纯逻辑：坏一条只回退该条，不拖垮其它设置。
import type { ModelParameters } from "@/types";
import { sanitizeContextWindow } from "@/lib/context-budget";
import { sanitizeBudgetConfig, sanitizeStringArray } from "@/lib/persist-sanitize";
import { dbGetSetting } from "@/lib/tauri";
import { DEFAULT_DRAW_DEFAULTS, DEFAULT_PARAMS } from "./defaults";
import type {
  DrawConfig,
  DrawDefaults,
  DrawEngineSetting,
  ScopedSettingsValues,
  SettingsScope,
} from "./types";

export function parseParams(raw: string | undefined): ModelParameters {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const out: ModelParameters = {};
    if (typeof obj.temperature === "number") out.temperature = obj.temperature;
    if (typeof obj.max_tokens === "number") out.max_tokens = obj.max_tokens;
    // Token 预算:模型上下文窗口(缺省保守 8192,可手动覆盖)。
    // T-112: 0/NaN/负数与过小值在这里就收敛,坏数据不得进入发送链路。
    const contextWindow = sanitizeContextWindow(obj.context_window);
    if (contextWindow !== undefined) out.context_window = contextWindow;
    if (typeof obj.top_p === "number") out.top_p = obj.top_p;
    if (typeof obj.top_k === "number") out.top_k = obj.top_k;
    if (typeof obj.repetition_penalty === "number") out.repetition_penalty = obj.repetition_penalty;
    if (typeof obj.frequency_penalty === "number") out.frequency_penalty = obj.frequency_penalty;
    if (typeof obj.presence_penalty === "number") out.presence_penalty = obj.presence_penalty;
    if (typeof obj.min_p === "number") out.min_p = obj.min_p;
    if (typeof obj.mirostat === "number") out.mirostat = obj.mirostat;
    if (typeof obj.mirostat_tau === "number") out.mirostat_tau = obj.mirostat_tau;
    if (typeof obj.mirostat_eta === "number") out.mirostat_eta = obj.mirostat_eta;
    if (typeof obj.dry_multiplier === "number") out.dry_multiplier = obj.dry_multiplier;
    if (typeof obj.dry_base === "number") out.dry_base = obj.dry_base;
    if (typeof obj.dry_allowed_length === "number") out.dry_allowed_length = obj.dry_allowed_length;
    if (typeof obj.dry_penalty_last_n === "number") out.dry_penalty_last_n = obj.dry_penalty_last_n;
    return out;
  } catch {
    return {};
  }
}

export function parseDrawDefaults(raw: string | undefined): DrawDefaults {
  if (!raw) return { ...DEFAULT_DRAW_DEFAULTS };
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const num = (camel: string, snake: string, fallback: number): number => {
      const v = obj[camel] ?? obj[snake];
      return typeof v === "number" && Number.isFinite(v) ? v : fallback;
    };
    return {
      size: typeof obj.size === "string" && obj.size.trim() ? obj.size : DEFAULT_DRAW_DEFAULTS.size,
      steps: num("steps", "steps", DEFAULT_DRAW_DEFAULTS.steps),
      cfgScale: num("cfgScale", "cfg_scale", DEFAULT_DRAW_DEFAULTS.cfgScale),
      seed: num("seed", "seed", DEFAULT_DRAW_DEFAULTS.seed),
      sampler: typeof obj.sampler === "string" ? obj.sampler : DEFAULT_DRAW_DEFAULTS.sampler,
    };
  } catch {
    return { ...DEFAULT_DRAW_DEFAULTS };
  }
}

export function parseDrawEngine(raw: string | undefined): DrawEngineSetting {
  return raw === "openai" || raw === "comfyui" || raw === "sdwebui" ? raw : "chat-model";
}

/**
 * 读全局绘图配置。单个 key 失败只回退默认值,不拖垮其它设置
 * (与 readScopedValues 同样是「坏一条不影响全局」的策略)。
 *
 * 传入 `kv`（dbGetSettings 批量读取结果）时只从映射取值，不再逐键发 IPC
 * （启动合批，docs/ops-update-contract.md §4）；不传时保持逐键读取的旧行为。
 */
export async function readDrawConfig(kv?: Record<string, string>): Promise<DrawConfig> {
  const safe = async (key: string): Promise<string> => {
    if (kv) return kv[key] ?? "";
    try {
      return (await dbGetSetting(key)) || "";
    } catch {
      return "";
    }
  };
  const [engine, baseUrl, apiKey, model, defaults, comfyWorkflow] = await Promise.all([
    safe("draw_engine"),
    safe("draw_base_url"),
    safe("draw_api_key"),
    safe("draw_model"),
    safe("draw_defaults"),
    safe("draw_comfy_workflow"),
  ]);
  return {
    engine: parseDrawEngine(engine),
    baseUrl,
    apiKey,
    model,
    defaults: parseDrawDefaults(defaults),
    comfyWorkflow,
  };
}

/** 工作 scope 沿用历史 key；对话 scope 用 `${key}#chat` —— 旧数据天然继续属于「工作」 */
export function scopedSettingKey(base: string, scope: SettingsScope): string {
  return scope === "chat" ? `${base}#chat` : base;
}

/**
 * 读一套 scope 的值。fallback 是「这个 key 缺失时」的取值：
 * 工作 scope 传默认值，对话 scope 传工作 scope 的值（首次继承，不落盘）。
 *
 * 传入 `kv`（dbGetSettings 批量读取结果）时只从映射取值（缺失按空串），
 * 不再逐键发 dbGetSetting；不传时保持旧行为。
 */
export async function readScopedValues(
  scope: SettingsScope,
  fallback: ScopedSettingsValues,
  kv?: Record<string, string>
): Promise<ScopedSettingsValues> {
  const values: ScopedSettingsValues = {
    activeModel: fallback.activeModel,
    defaultParameters: { ...fallback.defaultParameters },
    budgetConfig: { ...fallback.budgetConfig },
    globalInstruction: fallback.globalInstruction,
    thinkingEnabled: fallback.thinkingEnabled,
    reasoningEffort: fallback.reasoningEffort,
    stoppingStrings: [...fallback.stoppingStrings],
  };
  const read = (base: string): Promise<string> => {
    if (kv) return Promise.resolve(kv[scopedSettingKey(base, scope)] ?? "");
    return dbGetSetting(scopedSettingKey(base, scope));
  };

  try {
    const raw = await read("active_model");
    if (raw) values.activeModel = raw;
  } catch {
    /* ignore */
  }
  try {
    const raw = await read("default_parameters");
    if (raw) values.defaultParameters = { ...DEFAULT_PARAMS, ...parseParams(raw) };
  } catch {
    /* ignore */
  }
  try {
    const raw = await read("thinking_config");
    if (raw) {
      const cfg = JSON.parse(raw) as { enabled?: unknown; effort?: unknown };
      if (typeof cfg.enabled === "boolean") values.thinkingEnabled = cfg.enabled;
      // 逐字面量比较而不是 includes()：这样 TS 会把类型收窄，不需要断言
      if (
        cfg.effort === "low" ||
        cfg.effort === "medium" ||
        cfg.effort === "high" ||
        cfg.effort === "max"
      ) {
        values.reasoningEffort = cfg.effort;
      }
    }
  } catch {
    /* ignore bad JSON */
  }
  try {
    const raw = await read("global_instruction");
    if (raw) values.globalInstruction = raw;
  } catch {
    /* ignore */
  }
  try {
    const raw = await read("budget_config");
    if (raw) values.budgetConfig = sanitizeBudgetConfig(JSON.parse(raw));
  } catch {
    /* ignore */
  }
  try {
    const raw = await read("stopping_strings");
    if (raw) values.stoppingStrings = sanitizeStringArray(JSON.parse(raw));
  } catch {
    /* ignore */
  }
  return values;
}

/** 把补丁写进当前 scope；调用处仍需同步顶层字段（顶层 = 当前 scope 的镜像） */
export function patchScope(
  state: { scope: SettingsScope; scopes: Record<SettingsScope, ScopedSettingsValues> },
  patch: Partial<ScopedSettingsValues>
): Record<SettingsScope, ScopedSettingsValues> {
  return {
    ...state.scopes,
    [state.scope]: { ...state.scopes[state.scope], ...patch },
  };
}

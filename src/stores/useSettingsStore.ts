// stores/useSettingsStore.ts — 设置 store 入口
//
// 拆分说明（只搬家，不改行为）：
//   子目录 useSettingsStore/ 下按职责存放类型、默认值与持久化解析；
//   本文件保留 create() 组装、状态字段与 action 实现。
//   外部 `import ... from "@/stores/useSettingsStore"` 的路径与公开名称不变。
import { create } from "zustand";
import type {
  ModelParameters,
  SamplerPreset,
  ModelWrapper,
  ProjectInstruction,
  ConnectionProfile,
} from "@/types";
import { BUILTIN_REGEX_RULES, type RegexRule } from "@/lib/regex-format";
import { sanitizeConnectionProfiles, sanitizeRegexRules } from "@/lib/persist-sanitize";
import {
  dbSaveModel,
  dbListModelsDecrypted,
  dbDeleteModel,
  dbGetSettings,
  dbSaveSetting,
  logDiag,
} from "@/lib/tauri";
import {
  BUILTIN_SAMPLERS,
  DEFAULT_BUDGET,
  DEFAULT_DRAW_CONFIG,
  DEFAULT_DRAW_DEFAULTS,
  DEFAULT_PARAMS,
  defaultScopedValues,
  readInitialScope,
} from "./useSettingsStore/defaults";
import {
  parseParams,
  patchScope,
  readDrawConfig,
  readScopedValues,
  scopedSettingKey,
} from "./useSettingsStore/parse";
import { normalizeApiUrl } from "./useSettingsStore/api-url";
import type { SettingsState, SettingsScope, ScopedSettingsValues } from "./useSettingsStore/types";

// 公开类型/常量/函数（名称与拆分前完全一致）
export type {
  SettingsScope,
  DrawEngineSetting,
  DrawDefaults,
  DrawConfig,
  ScopedSettingsValues,
} from "./useSettingsStore/types";
export type { ApiUrlNormalization } from "./useSettingsStore/api-url";
export { DEFAULT_DRAW_DEFAULTS, DEFAULT_DRAW_CONFIG } from "./useSettingsStore/defaults";
export { scopedSettingKey } from "./useSettingsStore/parse";
export { normalizeApiUrl } from "./useSettingsStore/api-url";

/** 两套 scope 各自读取的 6 个基础键（对话 scope 加 `#chat` 后缀）。 */
const SCOPED_LOAD_KEYS = [
  "active_model",
  "default_parameters",
  "thinking_config",
  "global_instruction",
  "budget_config",
  "stopping_strings",
] as const;

/** 全局设置键（不分 scope）。 */
const GLOBAL_LOAD_KEYS = [
  "sampler_presets",
  "regex_rules",
  "model_wrappers",
  "project_instructions",
  "draw_engine",
  "draw_base_url",
  "draw_api_key",
  "draw_model",
  "draw_defaults",
  "draw_comfy_workflow",
  "connection_profiles",
] as const;

/**
 * 启动时一次批量读取的全部设置键（23 键）：
 * 工作 scope 6 + 对话 scope 6 + 全局 5 + 绘图 6。顺序与 load() 解析顺序无关。
 */
export const SETTINGS_LOAD_KEYS: readonly string[] = [
  ...SCOPED_LOAD_KEYS,
  ...SCOPED_LOAD_KEYS.map((k) => scopedSettingKey(k, "chat")),
  ...GLOBAL_LOAD_KEYS,
];

export const useSettingsStore = create<SettingsState>((set, get) => ({
  appDir: "",
  models: [],
  activeModel: "",
  defaultParameters: { ...DEFAULT_PARAMS },
  scope: readInitialScope(),
  scopes: {
    work: defaultScopedValues(),
    chat: defaultScopedValues(),
  },
  samplerPresets: [...BUILTIN_SAMPLERS],
  regexRules: [...BUILTIN_REGEX_RULES],
  modelWrappers: [],
  projectInstructions: [],
  globalInstruction: "",
  budgetConfig: { ...DEFAULT_BUDGET },
  stoppingStrings: [],
  connectionProfiles: [],
  loaded: false,
  thinkingEnabled: true,
  reasoningEffort: "high",
  drawConfig: { ...DEFAULT_DRAW_CONFIG, defaults: { ...DEFAULT_DRAW_DEFAULTS } },

  load: async () => {
    try {
      // 启动合批（docs/ops-update-contract.md §4）：模型列表 + 全部设置键各 1 次 IPC 并行。
      // list_models_decrypted returns API keys already decrypted by Rust (DPAPI).
      // 批量读取失败按空映射走默认值（与原逐键 try/catch 的「读不到用默认」一致）。
      const readSettings = async (): Promise<Record<string, string>> => {
        try {
          const raw: unknown = await dbGetSettings([...SETTINGS_LOAD_KEYS]);
          return typeof raw === "object" && raw !== null ? (raw as Record<string, string>) : {};
        } catch {
          return {};
        }
      };
      const [models, kv] = await Promise.all([dbListModelsDecrypted(), readSettings()]);
      // 两套 scope 的值：工作沿用历史 key，对话用 `${key}#chat`。
      // 对话首次没有自己的值时继承工作值 —— 只在内存里继承，不落盘。
      const workValues = await readScopedValues("work", defaultScopedValues(), kv);
      const chatValues = await readScopedValues("chat", workValues, kv);
      // Load sampler presets (酒馆 API 响应配置存档)
      let samplerPresets: SamplerPreset[] = [...BUILTIN_SAMPLERS];
      try {
        const raw = kv["sampler_presets"] ?? "";
        if (raw) samplerPresets = [...BUILTIN_SAMPLERS, ...(JSON.parse(raw) as SamplerPreset[])];
      } catch {
        /* ignore */
      }
      // Load regex rules (AI 回复后处理;内置 + 自定义)
      let regexRules: RegexRule[] = [...BUILTIN_REGEX_RULES];
      try {
        const raw = kv["regex_rules"] ?? "";
        // 坏 placement（如 "2"）曾一路带到渲染层 → TypeError 白屏；这里先收敛成合法结构
        if (raw) regexRules = sanitizeRegexRules(JSON.parse(raw));
      } catch {
        /* ignore */
      }
      // Load model wrappers (模型包装器:模型+知识库+工具+人设)
      let modelWrappers: ModelWrapper[] = [];
      try {
        const raw = kv["model_wrappers"] ?? "";
        if (raw) modelWrappers = JSON.parse(raw) as ModelWrapper[];
      } catch {
        /* ignore */
      }
      // Load project instructions (三层指令作用域:项目级)
      let projectInstructions: ProjectInstruction[] = [];
      try {
        const raw = kv["project_instructions"] ?? "";
        if (raw) projectInstructions = JSON.parse(raw) as ProjectInstruction[];
      } catch {
        /* ignore */
      }
      // Load drawing config (全局:引擎/服务地址/密钥/默认参数/ComfyUI 工作流)
      const drawConfig = await readDrawConfig(kv);
      // Load connection profiles (酒馆 Connection Profiles)
      let connectionProfiles: ConnectionProfile[] = [];
      try {
        const raw = kv["connection_profiles"] ?? "";
        if (raw) connectionProfiles = sanitizeConnectionProfiles(JSON.parse(raw));
      } catch {
        /* ignore */
      }
      // Defensive filter: records with an unusable api_url stay in the DB
      // (Rust self-heal keeps them too) but are not offered to the UI. Missing
      // schemes are repaired here so legacy `localhost:11434/v1` keeps working.
      // F2: per-model parameters come from the persisted params_json record.
      const skippedModels: string[] = [];
      // T-040：Rust 解不开密文时返回 api_key_locked 标记 + 空 key。空值只代表
      // 「本次拿不到明文」，不是「用户清空了 key」——Rust 的 save_model 收到空
      // key 会保留原密文，这里额外留痕，避免用户以为 key 丢了。
      const lockedModels: string[] = [];
      const validModels = models.flatMap((m) => {
        const normalized = normalizeApiUrl(String(m.api_url || ""));
        if (!normalized.ok) {
          skippedModels.push(m.name);
          return [];
        }
        if ((m as { api_key_locked?: boolean }).api_key_locked) lockedModels.push(m.name);
        return [
          {
            name: m.name,
            provider: m.provider,
            api_url: normalized.url,
            api_key: m.api_key_encrypted || "",
            model: m.model,
            parameters: parseParams(m.params_json),
          },
        ];
      });
      if (skippedModels.length > 0) {
        // 不静默：记录仍在数据库里，只是本轮不可用（Rust 自愈同样保留记录）
        logDiag(
          `settings.load: 跳过 api_url 非 http(s) 的模型（记录已保留）: ${skippedModels.join(", ")}`
        );
      }
      if (lockedModels.length > 0) {
        // 不静默：密文仍在库中，本次只是拿不到明文（重启/换账户常见）
        logDiag(
          `settings.load: ${lockedModels.join(", ")} 的 API key 解密失败（密文仍在库中，需重新输入 key 才能使用）`
        );
      }
      // Remap active_model if it pointed at a dropped record ("DeepSeek " → "DeepSeek")
      // 两套 scope 各自修复，避免对话 scope 的历史值在切换后指向不存在的模型。
      const remapActive = (name: string): string => {
        if (!name) return "";
        if (validModels.some((m) => m.name === name)) return name;
        const trimmed = name.trim();
        const match = validModels.find((m) => m.name === trimmed);
        if (match) return match.name;
        // 不静默清空：数据库里的 active_model 保留，前端只是本轮没有可用模型
        logDiag(`settings.load: active_model「${name}」不可用，已临时清空（数据库记录保留）`);
        return "";
      };
      const scopes: Record<SettingsScope, ScopedSettingsValues> = {
        work: { ...workValues, activeModel: remapActive(workValues.activeModel) },
        chat: { ...chatValues, activeModel: remapActive(chatValues.activeModel) },
      };
      // 顶层字段始终呈现当前 scope（启动时按 localStorage 的 work_sub_mode 决定）
      const current = scopes[get().scope];
      set({
        models: validModels,
        scopes,
        activeModel: current.activeModel,
        defaultParameters: current.defaultParameters,
        samplerPresets,
        regexRules,
        modelWrappers,
        projectInstructions,
        globalInstruction: current.globalInstruction,
        budgetConfig: current.budgetConfig,
        stoppingStrings: current.stoppingStrings,
        connectionProfiles,
        drawConfig,
        loaded: true,
        thinkingEnabled: current.thinkingEnabled,
        reasoningEffort: current.reasoningEffort,
      });
    } catch {
      set({ loaded: true });
    }
  },

  save: async () => {
    const { models, activeModel, defaultParameters, scope, thinkingEnabled, reasoningEffort } =
      get();
    // Upsert per model — save_model overwrites by name, so a mid-loop failure
    // (network, disk) no longer wipes every model the way delete-all + rewrite did.
    for (const m of models) {
      await dbSaveModel({
        name: m.name,
        provider: m.provider || "",
        api_url: m.api_url,
        api_key_encrypted: m.api_key,
        model: m.model,
        // T-028: 没有 per-model 参数就写 "{}"，**不要**把当前 scope 的默认值烧进来。
        // defaultParameters 是当前 scope 的镜像；旧写法会让「对话」里新增的模型带
        // 显式参数，重启后跨 scope 生效（发送端 useChatStore 先取 model.parameters）。
        // 发送端已有回退逻辑：model.parameters?.x ?? 当前 scope 默认值。
        params_json: JSON.stringify(m.parameters ?? {}),
      });
    }
    // 只写当前 scope 的三个 key（预算/全局指令/停止串由各自 setter 即时落盘）
    await dbSaveSetting(scopedSettingKey("active_model", scope), activeModel);
    await dbSaveSetting(
      scopedSettingKey("default_parameters", scope),
      JSON.stringify(defaultParameters)
    );
    await dbSaveSetting(
      scopedSettingKey("thinking_config", scope),
      JSON.stringify({ enabled: thinkingEnabled, effort: reasoningEffort })
    );
  },

  applyScope: (mode) =>
    set((s) => ({
      scope: mode,
      ...s.scopes[mode],
    })),

  addModel: (model) => set((s) => ({ models: [...s.models, model] })),
  updateModel: (name, patch) =>
    set((s) => ({
      models: s.models.map((m) => (m.name === name ? { ...m, ...patch } : m)),
    })),
  removeModel: (name) => {
    // Persist the deletion explicitly — save() now upserts (no more
    // delete-all + rewrite), so a locally-removed model would otherwise
    // come back on the next save/restart.
    //
    // 返回值让调用方（模型面板）能 await 删除结果：落库失败时面板要弹 toast，
    // 否则用户以为删掉了，重启后模型又「复活」。内存状态仍然先同步移除，
    // 保证 UI 立刻响应；失败只影响持久化。
    const persisted = dbDeleteModel(name).catch((e: unknown) => {
      // 落库失败会让这个模型在下次 save / restart 时「复活」—— 必须留痕
      logDiag(`dbDeleteModel failed: ${String(e)} name=${name}`);
      throw e;
    });
    set((s) => {
      // T-096: 模型列表是全局的，两个 scope 的 activeModel 都可能指向它。
      // 只清当前 scope 会让另一个 scope 残留已删名字 —— 切过去后 select
      // 没有匹配项、发送按钮直接置灰。
      const scopes = {
        work: { ...s.scopes.work },
        chat: { ...s.scopes.chat },
      };
      if (scopes.work.activeModel === name) scopes.work.activeModel = "";
      if (scopes.chat.activeModel === name) scopes.chat.activeModel = "";
      return {
        models: s.models.filter((m) => m.name !== name),
        activeModel: s.activeModel === name ? "" : s.activeModel,
        scopes,
      };
    });
    return persisted;
  },
  setActiveModel: (name) =>
    set((s) => ({
      activeModel: name,
      scopes: patchScope(s, { activeModel: name }),
    })),
  setDefaultParameters: (params) =>
    set((s) => ({
      defaultParameters: params,
      scopes: patchScope(s, { defaultParameters: params }),
    })),
  setThinkingConfig: (enabled, effort) =>
    set((s) => ({
      thinkingEnabled: enabled,
      reasoningEffort: effort,
      scopes: patchScope(s, { thinkingEnabled: enabled, reasoningEffort: effort }),
    })),

  setDrawConfig: async (patch) => {
    set((s) => ({ drawConfig: { ...s.drawConfig, ...patch } }));
    const jobs: Promise<void>[] = [];
    if (patch.engine !== undefined) jobs.push(dbSaveSetting("draw_engine", patch.engine));
    if (patch.baseUrl !== undefined) jobs.push(dbSaveSetting("draw_base_url", patch.baseUrl));
    // `_key` 后缀由 Rust 侧自动 DPAPI 加密/解密
    if (patch.apiKey !== undefined) jobs.push(dbSaveSetting("draw_api_key", patch.apiKey));
    if (patch.model !== undefined) jobs.push(dbSaveSetting("draw_model", patch.model));
    if (patch.defaults !== undefined)
      jobs.push(dbSaveSetting("draw_defaults", JSON.stringify(patch.defaults)));
    if (patch.comfyWorkflow !== undefined)
      jobs.push(dbSaveSetting("draw_comfy_workflow", patch.comfyWorkflow));
    try {
      await Promise.all(jobs);
    } catch (e) {
      logDiag(`setDrawConfig failed: ${String(e)}`);
    }
  },

  persistActiveModel: (name) => {
    const scope = get().scope;
    set((s) => ({
      activeModel: name,
      scopes: patchScope(s, { activeModel: name }),
    }));
    dbSaveSetting(scopedSettingKey("active_model", scope), name).catch((e: unknown) => {
      logDiag(`persistActiveModel failed: ${String(e)} name=${name} scope=${scope}`);
    });
  },

  persistModel: (name) => {
    const m = get().models.find((x) => x.name === name);
    if (!m) return;
    dbSaveModel({
      name: m.name,
      provider: m.provider || "",
      api_url: m.api_url,
      // T-040：空 key（解密失败/未填）不会覆盖库中已有密文 —— Rust save_model
      // 对此做了保留；这里与 save() 的 T-028 写法保持一致。
      api_key_encrypted: m.api_key,
      model: m.model,
      // T-028/T-040：无 per-model 参数写 "{}"，不把当前 scope 默认值烧进记录
      params_json: JSON.stringify(m.parameters ?? {}),
    }).catch((e: unknown) => {
      // 保存模型失败 = 用户以为存了其实没存，最该留痕的一类
      logDiag(`dbSaveModel failed: ${String(e)} name=${name}`);
    });
  },

  saveSamplerPreset: async (p) => {
    const presets = get().samplerPresets.filter((x) => x.id !== p.id);
    presets.push(p);
    set({ samplerPresets: presets });
    await dbSaveSetting(
      "sampler_presets",
      JSON.stringify(presets.filter((x) => !x.id.startsWith("sampler-")))
    );
  },

  removeSamplerPreset: async (id) => {
    const presets = get().samplerPresets.filter((x) => x.id !== id);
    set({ samplerPresets: presets });
    await dbSaveSetting(
      "sampler_presets",
      JSON.stringify(presets.filter((x) => !x.id.startsWith("sampler-")))
    );
  },

  applySamplerToActive: async (s) => {
    const name = get().activeModel;
    if (!name) return;
    const m = get().models.find((x) => x.name === name);
    if (!m) return;
    const params: ModelParameters = { ...(m.parameters || {}), ...s };
    get().updateModel(name, { parameters: params });
    get().persistModel(name);
  },

  saveRegexRule: async (r) => {
    const rules = get().regexRules.some((x) => x.id === r.id)
      ? get().regexRules.map((x) => (x.id === r.id ? r : x))
      : [...get().regexRules, r];
    set({ regexRules: rules });
    await dbSaveSetting("regex_rules", JSON.stringify(rules));
  },

  removeRegexRule: async (id) => {
    const rules = get().regexRules.filter((x) => x.id !== id);
    set({ regexRules: rules });
    await dbSaveSetting("regex_rules", JSON.stringify(rules));
  },

  toggleRegexRule: async (id) => {
    const rules = get().regexRules.map((x) => (x.id === id ? { ...x, enabled: !x.enabled } : x));
    set({ regexRules: rules });
    await dbSaveSetting("regex_rules", JSON.stringify(rules));
  },

  saveModelWrapper: async (w) => {
    const list = get().modelWrappers.filter((x) => x.id !== w.id);
    list.push(w);
    set({ modelWrappers: list });
    await dbSaveSetting("model_wrappers", JSON.stringify(list));
  },

  removeModelWrapper: async (id) => {
    const list = get().modelWrappers.filter((x) => x.id !== id);
    set({ modelWrappers: list });
    await dbSaveSetting("model_wrappers", JSON.stringify(list));
  },

  saveProjectInstruction: async (p) => {
    const list = get().projectInstructions.filter((x) => x.id !== p.id);
    list.push(p);
    set({ projectInstructions: list });
    await dbSaveSetting("project_instructions", JSON.stringify(list));
  },

  removeProjectInstruction: async (id) => {
    const list = get().projectInstructions.filter((x) => x.id !== id);
    set({ projectInstructions: list });
    await dbSaveSetting("project_instructions", JSON.stringify(list));
  },

  setGlobalInstruction: async (s) => {
    const scope = get().scope;
    set((st) => ({
      globalInstruction: s,
      scopes: patchScope(st, { globalInstruction: s }),
    }));
    await dbSaveSetting(scopedSettingKey("global_instruction", scope), s);
  },

  setStoppingStrings: async (ss) => {
    const scope = get().scope;
    set((st) => ({
      stoppingStrings: ss,
      scopes: patchScope(st, { stoppingStrings: ss }),
    }));
    await dbSaveSetting(scopedSettingKey("stopping_strings", scope), JSON.stringify(ss));
  },

  saveConnectionProfile: async (p) => {
    const list = get().connectionProfiles.filter((x) => x.id !== p.id);
    list.push(p);
    set({ connectionProfiles: list });
    await dbSaveSetting("connection_profiles", JSON.stringify(list));
  },

  removeConnectionProfile: async (id) => {
    const list = get().connectionProfiles.filter((x) => x.id !== id);
    set({ connectionProfiles: list });
    await dbSaveSetting("connection_profiles", JSON.stringify(list));
  },

  applyConnectionProfile: async (id) => {
    const p = get().connectionProfiles.find((x) => x.id === id);
    if (!p) return false;
    const name = get().activeModel;
    if (!name) return false;
    // 覆盖当前激活模型的连接信息并落盘(api_key 走 save_model 加密)
    get().updateModel(name, { api_url: p.api_url, api_key: p.api_key, model: p.model });
    await get().persistModel(name);
    return true;
  },

  setBudgetConfig: async (cfg) => {
    const scope = get().scope;
    set((st) => ({
      budgetConfig: cfg,
      scopes: patchScope(st, { budgetConfig: cfg }),
    }));
    await dbSaveSetting(scopedSettingKey("budget_config", scope), JSON.stringify(cfg));
  },
}));

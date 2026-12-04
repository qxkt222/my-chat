// stores/useSettingsStore/types.ts — 设置 store 的状态与公开类型（从 useSettingsStore.ts 拆出）
//
// 只放类型：运行时默认值/解析函数分别在 defaults.ts 与 parse.ts。
import type {
  DrawEngine,
  ModelConfig,
  ModelParameters,
  SamplerPreset,
  ModelWrapper,
  ProjectInstruction,
  BudgetConfig,
  ConnectionProfile,
} from "@/types";
import type { RegexRule } from "@/lib/regex-format";

/** 工作区子模式：设置「值」按这两套分开存（数据类内容仍全局共享） */
export type SettingsScope = "chat" | "work";

// ── 绘图全局配置(阶段 2c2):不分 scope,引擎/服务地址与对话行为无关 ──
/** 绘图引擎设置：chat-model = 沿用当前聊天模型(旧行为)，其余为独立出图服务 */
export type DrawEngineSetting = DrawEngine | "chat-model";

/** 默认出图参数(存为 `draw_defaults` JSON) */
export interface DrawDefaults {
  size: string;
  steps: number;
  cfgScale: number;
  seed: number;
  sampler: string;
}

export interface DrawConfig {
  engine: DrawEngineSetting;
  baseUrl: string;
  apiKey: string;
  model: string;
  defaults: DrawDefaults;
  comfyWorkflow: string;
}

/** 每个 scope 独立的一份设置值 */
export interface ScopedSettingsValues {
  activeModel: string;
  defaultParameters: ModelParameters;
  budgetConfig: BudgetConfig;
  globalInstruction: string;
  thinkingEnabled: boolean;
  reasoningEffort: "low" | "medium" | "high" | "max";
  stoppingStrings: string[];
}

export interface SettingsState {
  appDir: string;
  models: ModelConfig[];
  activeModel: string;
  defaultParameters: ModelParameters;
  loaded: boolean;
  /** 当前编辑/生效的子模式 scope */
  scope: SettingsScope;
  /** 两套独立设置值（顶层字段始终是 scope 对应的一份） */
  scopes: Record<SettingsScope, ScopedSettingsValues>;
  /** 采样器预设(酒馆 API 响应配置存档) */
  samplerPresets: SamplerPreset[];
  /** AI 回复 Regex 后处理规则(内置 + 自定义) */
  regexRules: RegexRule[];
  /** 模型包装器预设(模型+知识库+工具+人设 打包,Open WebUI 式) */
  modelWrappers: ModelWrapper[];
  /** 三层指令作用域:项目级指令(全局 < 项目/知识库 < 会话) */
  projectInstructions: ProjectInstruction[];
  /** 全局自定义指令(作用域最低层) */
  globalInstruction: string;
  /** Token 预算系统配置(监控 + 手动/自动双模式) */
  budgetConfig: BudgetConfig;
  /** 停止字符串(酒馆 Stopping Strings):生成到这些串时提前终止;每行一个 */
  stoppingStrings: string[];
  /** 连接配置档案(酒馆 Connection Profiles):多套 API 连接一键切换 */
  connectionProfiles: ConnectionProfile[];
  /** Reasoning model controls (global): thinking on/off + effort level */
  thinkingEnabled: boolean;
  reasoningEffort: "low" | "medium" | "high" | "max";
  /** 绘图全局配置(引擎/服务地址/密钥/默认参数/ComfyUI 工作流) */
  drawConfig: DrawConfig;
  /** 更新并立即落盘绘图配置(设置键:draw_engine/draw_base_url/draw_api_key/…) */
  setDrawConfig: (patch: Partial<DrawConfig>) => Promise<void>;
  load: () => Promise<void>;
  save: () => Promise<void>;
  /** 切换生效 scope：把顶层字段换成该 scope 的值（不落盘） */
  applyScope: (mode: SettingsScope) => void;
  addModel: (model: ModelConfig) => void;
  updateModel: (name: string, patch: Partial<ModelConfig>) => void;
  removeModel: (name: string) => void;
  setActiveModel: (name: string) => void;
  setDefaultParameters: (params: ModelParameters) => void;
  setThinkingConfig: (enabled: boolean, effort: "low" | "medium" | "high" | "max") => void;
  /** Token 预算:保存配置(自动/手动 + 使用率 + 缺省窗口) */
  setBudgetConfig: (cfg: BudgetConfig) => Promise<void>;
  /** F5 轻量持久化：只写 active_model 单条设置（不重写全部模型） */
  persistActiveModel: (name: string) => void;
  /** F5 轻量持久化：只重写单个模型记录（含其 parameters） */
  persistModel: (name: string) => void;
  /** 采样器预设 CRUD */
  saveSamplerPreset: (p: SamplerPreset) => Promise<void>;
  removeSamplerPreset: (id: string) => Promise<void>;
  /** 采样器应用到当前模型(合并进 model.parameters 并落盘) */
  applySamplerToActive: (s: Omit<SamplerPreset, "id" | "name">) => Promise<void>;
  /** Regex 规则:保存(增改)/删除/切换启用 */
  saveRegexRule: (r: RegexRule) => Promise<void>;
  removeRegexRule: (id: string) => Promise<void>;
  toggleRegexRule: (id: string) => Promise<void>;
  /** 模型包装器:保存/删除/应用(切模型 + 切知识库 + 注入指令) */
  saveModelWrapper: (w: ModelWrapper) => Promise<void>;
  removeModelWrapper: (id: string) => Promise<void>;
  /** 项目级指令:保存/删除 */
  saveProjectInstruction: (p: ProjectInstruction) => Promise<void>;
  removeProjectInstruction: (id: string) => Promise<void>;
  setGlobalInstruction: (s: string) => Promise<void>;
  setStoppingStrings: (ss: string[]) => Promise<void>;
  /** 连接档案:保存当前模型连接为档案 */
  saveConnectionProfile: (p: ConnectionProfile) => Promise<void>;
  /** 连接档案:删除 */
  removeConnectionProfile: (id: string) => Promise<void>;
  /** 连接档案:应用到当前激活模型(覆盖 api_url/api_key/model 并落盘) */
  applyConnectionProfile: (id: string) => Promise<boolean>;
}

// panels/types.ts — 面板契约 v3（FC-01 / FC-02，03 §3.1–3.3）。
// PanelDefV3 = builtin.panels.json 条目 / 插件 contributes.panels 条目；
// PanelModule = 面板入口模块（default 组件 + 可选 onCommand / keepAlive）；
// PanelProps = 壳传给面板的全部能力（host/kernel 已按 capabilities 收窄）。

import type { ComponentType } from "react";
import type { PanelHostApi } from "@/host/types";
import type { JsonValue, KernelClient, KernelEvent } from "@/kernel/types";

/** 空间（旧 category）：work | entertain。 */
export type Space = "work" | "entertain";

/** 8 个分组 id，数组顺序即侧栏展示顺序（03 §1.4 冻结）。 */
export const GROUP_IDS = [
  "overview",
  "work",
  "productivity",
  "create",
  "play",
  "resource",
  "tools",
  "system",
] as const;
export type GroupId = (typeof GROUP_IDS)[number];

export const SPACE_IDS: readonly Space[] = ["work", "entertain"];

/** 面板来源：builtin | user | market（运行时填；磁盘清单省略时按 builtin）。 */
export type PanelSource = "builtin" | "user" | "market";

/** 面板作用域（与 v2 同义，原样迁移）。 */
export interface PanelScope {
  level: "global" | "top" | "panel";
  top?: Space;
  panel?: string;
}

export type PanelWindowMode = "main" | "standalone";

export interface PanelWindow {
  mode: PanelWindowMode;
}

export interface PanelSettingsPage {
  id?: string;
  labelKey?: string;
  searchItems?: { id: string; labelKey: string; keywords?: string[] }[];
}

/** builtin.panels.json 条目（schemaVersion 3；FC-01 字段表）。 */
export interface PanelDefV3 {
  schemaVersion: 3;
  /** `^[a-z][a-z0-9-]{1,31}$`；全局唯一。 */
  id: string;
  /** 显示名（中文原文/兜底）。 */
  name: string;
  /** i18n key（内置用；沿用旧 labelKey 值）。 */
  nameKey?: string;
  descriptionKey?: string;
  /** SemVer 子集；内置 = 应用版本 0.6.0。 */
  version: string;
  source?: PanelSource;
  space: Space;
  scope: PanelScope;
  group: GroupId;
  /** 组内排序，缺省 1000。 */
  order?: number;
  /** lucide 名 | 单字符/emoji | data:image/svg+xml;base64,… */
  icon?: string;
  /** 展示/默认快捷键（如 Ctrl+1）；全局唯一。 */
  shortcut?: string;
  keywords?: string[];
  window?: PanelWindow;
  /** 能力令牌子集（FC-03）；内置可省（视为 builtin）。 */
  capabilities?: string[];
  /** 缺省 true；settings 为 false（防自锁）。 */
  disableable?: boolean;
  settingsPage?: PanelSettingsPage;
  /** 仅兼容层使用。 */
  legacy?: { v2Id?: string };
}

/** 面板加载/生命周期状态机（03 §3.4）：registered → idle → loading → active | failed；+ disabled / pending-restart。 */
export type PanelStatus =
  "registered" | "idle" | "loading" | "active" | "failed" | "disabled" | "pending-restart";

/** 状态机合法转移表（含自环；非法转移由 registry.setStatus 拒绝）。 */
export const PANEL_STATUS_TRANSITIONS: Record<PanelStatus, readonly PanelStatus[]> = {
  registered: ["registered", "idle", "loading", "disabled", "failed"],
  idle: ["idle", "loading", "disabled", "registered", "failed"],
  loading: ["loading", "active", "failed", "disabled", "idle"],
  active: ["active", "loading", "disabled", "failed", "pending-restart", "idle"],
  failed: ["failed", "loading", "disabled", "idle", "registered"],
  disabled: ["disabled", "idle", "registered"],
  "pending-restart": ["pending-restart", "loading", "idle", "disabled", "active"],
};

export function canTransitionPanelStatus(from: PanelStatus, to: PanelStatus): boolean {
  return PANEL_STATUS_TRANSITIONS[from].includes(to);
}

/** 面板错误（加载失败 / 渲染崩溃 / 停用原因）。 */
export interface PanelError {
  code: string;
  message: string;
  stack?: string;
  reportId?: string;
}

/** 面板可用性的运行时切片（status 为 failed/pending-restart/disabled 或停用时不可用）。 */
export interface PanelRuntimeState {
  status: Record<string, PanelStatus>;
  enabled?: Record<string, boolean>;
}

export function isPanelStatusAvailable(status: PanelStatus): boolean {
  return status !== "failed" && status !== "pending-restart" && status !== "disabled";
}

/** 面板事件总线（PanelProps.events）：activate / deactivate / params 等。 */
export type PanelEventName =
  "activate" | "deactivate" | "params" | "kernel:ready" | "kernel:status";
export interface PanelEventMap {
  activate: undefined;
  deactivate: undefined;
  params: URLSearchParams;
  "kernel:ready": { generation: number };
  "kernel:status": { state: "connecting" | "ready" | "degraded" | "down" };
}

export interface PanelEventBus {
  on<K extends keyof PanelEventMap>(
    event: K,
    handler: (payload: PanelEventMap[K]) => void
  ): () => void;
  off<K extends keyof PanelEventMap>(event: K, handler: (payload: PanelEventMap[K]) => void): void;
  emit<K extends keyof PanelEventMap>(event: K, payload: PanelEventMap[K]): void;
}

/** 面板 i18n 面（PanelProps.i18n）。 */
export interface PanelI18n {
  t(key: string, vars?: Record<string, string | number>): string;
  locale: "zh-CN" | "en";
}

/** 面板导航函数（PanelProps.navigate）：hash 形式（`#/<panelId>?k=v`）或 panelId。 */
export type PanelNavigate = (hash: string, opts?: { replace?: boolean }) => void;

/** 面板命令上下文（PanelModule.onCommand，可选）。 */
export interface PanelCommandContext {
  panelId: string;
  params: URLSearchParams;
  navigate: PanelNavigate;
}

/** 面板入口模块（src/panels/<id>/index.tsx 的模块形状）。 */
export interface PanelModule {
  default: ComponentType<PanelProps>;
  onCommand?: (ctx: PanelCommandContext) => void | Promise<void>;
  /** 导航离开时保留挂载（上限 2 个，LRU；仅 chat/code 建议 true）。 */
  keepAlive?: boolean;
}

/** 面板 props（PanelProps v3，03 §3.2 冻结字段）。 */
export interface PanelProps {
  panelId: string;
  /** hash 查询串（如 ?tab=appearance、?play=snake&standalone=1）。 */
  params: URLSearchParams;
  navigate: PanelNavigate;
  host: PanelHostApi;
  kernel: KernelClient;
  i18n: PanelI18n;
  events: PanelEventBus;
}

/** 面板 loader：动态 import 返回 PanelModule。 */
export type PanelLoader = () => Promise<PanelModule>;

/** 已注册面板记录。 */
export interface RegisteredPanel {
  def: PanelDefV3;
  status: PanelStatus;
  detail?: PanelError;
  module?: PanelModule;
  loader?: PanelLoader;
  /** 是否由内置清单注册。 */
  builtin: boolean;
  /** keepAlive：离开时保留挂载（模块声明或 def.legacy 扩展）。 */
  keepAlive: boolean;
}

export interface PanelListOptions {
  space?: Space;
  group?: GroupId;
  includeDisabled?: boolean;
}

/** PanelRegistry（03 §3.1 冻结接口）。 */
export interface PanelRegistry {
  register(def: PanelDefV3, moduleOrLoader?: PanelModule | PanelLoader): () => void;
  update(id: string, patch: Partial<PanelDefV3>): void;
  remove(id: string): void;
  get(id: string): RegisteredPanel | undefined;
  list(opts?: PanelListOptions): RegisteredPanel[];
  setStatus(id: string, status: PanelStatus, detail?: PanelError): void;
  subscribe(fn: () => void): () => void;
  version(): number;
}

/** 面板被命令面板/快捷键调起时的上下文（同 PanelCommandContext）。 */
export type { JsonValue, KernelEvent };

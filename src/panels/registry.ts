// panels/registry.ts — PanelRegistry v3（03 §3.1 冻结接口）：内置 27 面板来自 builtin.panels.json + loaders.ts；
// 插件面板由运行时 register(def, module) 追加。状态机 registered → idle → loading → active | failed（+disabled/pending-restart）。
// 本文件不依赖 React；壳组件用 useSyncExternalStore(registry.subscribe, registry.version) 订阅。

import builtinPanels from "./builtin.panels.json";
import { BUILTIN_PANEL_IDS, PANEL_LOADERS } from "./loaders";
import {
  GROUP_IDS,
  PANEL_STATUS_TRANSITIONS,
  canTransitionPanelStatus,
  isPanelStatusAvailable,
  type GroupId,
  type PanelDefV3,
  type PanelError,
  type PanelListOptions,
  type PanelLoader,
  type PanelModule,
  type PanelRegistry,
  type PanelScope,
  type PanelStatus,
  type RegisteredPanel,
  type Space,
} from "./types";

export const DEFAULT_PANEL_ID = "dashboard";
export const EXPECTED_BUILTIN_PANEL_COUNT = 27;

const PANEL_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;
const SHORTCUT_PATTERN = /^(?:(?:Ctrl|Alt|Shift)\+)+[A-Za-z0-9,.;/\-[\]\\=]+$/;
const GROUP_SET: ReadonlySet<string> = new Set<string>(GROUP_IDS);
const SPACE_SET: ReadonlySet<string> = new Set<string>(["work", "entertain"]);

export interface PanelValidationResult {
  ok: boolean;
  errors: string[];
  def?: PanelDefV3;
}

/** 校验一条面板清单定义（schemaVersion 3）。 */
export function validatePanelDef(
  raw: unknown,
  opts: { allowNonBuiltin?: boolean } = {}
): PanelValidationResult {
  const errors: string[] = [];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ["entry is not an object"] };
  }
  const r = raw as Record<string, unknown>;
  if (r.schemaVersion !== 3) errors.push("schemaVersion must be 3");
  const id = r.id;
  if (typeof id !== "string" || !PANEL_ID_PATTERN.test(id)) errors.push("invalid id");
  if (typeof r.name !== "string" || r.name.trim() === "") errors.push("name is required");
  if (typeof r.nameKey !== "string" && (typeof r.name !== "string" || r.name === "")) {
    errors.push("nameKey or name is required");
  }
  if (typeof r.version !== "string" || r.version === "") errors.push("version is required");
  if (typeof r.space !== "string" || !SPACE_SET.has(r.space)) errors.push("invalid space");
  if (typeof r.group !== "string" || !GROUP_SET.has(r.group)) errors.push("invalid group");
  if (typeof r.shortcut === "string" && !SHORTCUT_PATTERN.test(r.shortcut))
    errors.push("invalid shortcut");
  const scope = r.scope;
  if (typeof scope !== "object" || scope === null || Array.isArray(scope)) {
    errors.push("scope is required");
  } else {
    const s = scope as Record<string, unknown>;
    if (s.level !== "global" && s.level !== "top" && s.level !== "panel")
      errors.push("invalid scope.level");
  }
  if (r.order !== undefined && (typeof r.order !== "number" || !Number.isFinite(r.order))) {
    errors.push("order must be a finite number");
  }
  if (r.disableable !== undefined && typeof r.disableable !== "boolean") {
    errors.push("disableable must be boolean");
  }
  if (!opts.allowNonBuiltin && r.source !== undefined && r.source !== "builtin") {
    errors.push("builtin manifest entries must be source=builtin");
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, errors: [], def: raw as PanelDefV3 };
}

function isLoader(value: PanelModule | PanelLoader): value is PanelLoader {
  return typeof value === "function";
}

function defScopeOf(space: Space): PanelScope {
  return { level: "top", top: space };
}

/** 创建独立的面板注册表（应用单例见文件底部 defaultRegistry；测试各自 createPanelRegistry）。 */
export function createPanelRegistry(): PanelRegistry {
  const entries = new Map<string, RegisteredPanel>();
  const seq = new Map<string, number>();
  let counter = 0;
  let version = 0;
  const listeners = new Set<() => void>();

  const bump = (): void => {
    version += 1;
    for (const l of listeners) l();
  };

  const registry: PanelRegistry = {
    register(def, moduleOrLoader) {
      const result = validatePanelDef(def, { allowNonBuiltin: true });
      if (!result.ok) {
        throw new Error(
          `Invalid panel definition (${String(def.id)}): ${result.errors.join("; ")}`
        );
      }
      if (entries.has(def.id)) {
        throw new Error(`Panel already registered: ${def.id}`);
      }
      const module =
        moduleOrLoader !== undefined && !isLoader(moduleOrLoader) ? moduleOrLoader : undefined;
      const loader =
        moduleOrLoader !== undefined && isLoader(moduleOrLoader) ? moduleOrLoader : undefined;
      counter += 1;
      seq.set(def.id, counter);
      const record: RegisteredPanel = {
        def,
        status: "registered",
        builtin: def.source === "builtin",
        keepAlive: module?.keepAlive === true,
        ...(module === undefined ? {} : { module }),
        ...(loader === undefined ? {} : { loader }),
      };
      entries.set(def.id, record);
      bump();
      return () => {
        if (entries.get(def.id) === record) registry.remove(def.id);
      };
    },
    update(id, patch) {
      const record = entries.get(id);
      if (record === undefined) return;
      record.def = { ...record.def, ...patch, id: record.def.id };
      bump();
    },
    remove(id) {
      if (!entries.delete(id)) return;
      seq.delete(id);
      bump();
    },
    get(id) {
      return entries.get(id);
    },
    list(opts?: PanelListOptions) {
      const out: RegisteredPanel[] = [];
      for (const record of entries.values()) {
        if (opts?.space !== undefined && record.def.space !== opts.space) continue;
        if (opts?.group !== undefined && record.def.group !== opts.group) continue;
        if (opts?.includeDisabled !== true && record.status === "disabled") continue;
        out.push(record);
      }
      out.sort((a, b) => {
        const ga = GROUP_IDS.indexOf(a.def.group);
        const gb = GROUP_IDS.indexOf(b.def.group);
        if (ga !== gb) return ga - gb;
        const oa = a.def.order ?? 1000;
        const ob = b.def.order ?? 1000;
        if (oa !== ob) return oa - ob;
        return (seq.get(a.def.id) ?? 0) - (seq.get(b.def.id) ?? 0);
      });
      return out;
    },
    setStatus(id, status, detail) {
      const record = entries.get(id);
      if (record === undefined) return;
      if (!canTransitionPanelStatus(record.status, status)) return;
      record.status = status;
      if (detail !== undefined) record.detail = detail;
      else if (status !== "failed") delete record.detail;
      bump();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    version() {
      return version;
    },
  };
  return registry;
}

/**
 * 把 builtin.panels.json 的 27 条 + PANEL_LOADERS 注册进 registry（幂等：已存在的 id 跳过）。
 * 校验：27 条、id 集合与 loaders 全等、快捷键唯一、nameKey 存在。
 */
export function registerBuiltinPanels(
  registry: PanelRegistry,
  opts: { hasMessage?: (key: string) => boolean } = {}
): void {
  const defs = builtinPanels as unknown[];
  const errors: string[] = [];
  if (defs.length !== EXPECTED_BUILTIN_PANEL_COUNT) {
    errors.push(`builtin panels must be ${EXPECTED_BUILTIN_PANEL_COUNT}, got ${defs.length}`);
  }
  const seenIds = new Set<string>();
  const seenShortcuts = new Set<string>();
  const loaderIds = Object.keys(PANEL_LOADERS);
  for (const raw of defs) {
    const res = validatePanelDef(raw);
    if (!res.ok || res.def === undefined) {
      errors.push(`${String((raw as { id?: unknown }).id)}: ${res.errors.join("; ")}`);
      continue;
    }
    const def = res.def;
    if (seenIds.has(def.id)) errors.push(`duplicate panel id: ${def.id}`);
    seenIds.add(def.id);
    if (def.shortcut !== undefined) {
      if (seenShortcuts.has(def.shortcut)) errors.push(`duplicate shortcut: ${def.shortcut}`);
      seenShortcuts.add(def.shortcut);
    }
    if (
      def.nameKey !== undefined &&
      opts.hasMessage !== undefined &&
      !opts.hasMessage(def.nameKey)
    ) {
      errors.push(`missing i18n key for ${def.id}: ${def.nameKey}`);
    }
    if (!(def.id in PANEL_LOADERS)) errors.push(`missing loader for ${def.id}`);
  }
  for (const id of loaderIds) {
    if (!seenIds.has(id)) errors.push(`loader without manifest entry: ${id}`);
  }
  if (errors.length > 0) {
    throw new Error(`builtin panels invalid: ${errors.join(" | ")}`);
  }
  for (const raw of defs) {
    const def = raw as PanelDefV3;
    if (registry.get(def.id) !== undefined) continue;
    const loader = PANEL_LOADERS[def.id as keyof typeof PANEL_LOADERS];
    registry.register(def, loader);
  }
  // 注册完成后统一进入 idle（registered → idle）。
  for (const id of BUILTIN_PANEL_IDS) {
    const rec = registry.get(id);
    if (rec !== undefined && rec.status === "registered") registry.setStatus(id, "idle");
  }
}

/** 面板是否可用：已注册 + 状态可用 + 未被显式停用（enabled[id] === false）。 */
export function isPanelAvailable(
  registry: PanelRegistry,
  id: string,
  enabled?: Record<string, boolean>
): boolean {
  const record = registry.get(id);
  if (record === undefined) return false;
  if (enabled?.[id] === false) return false;
  return isPanelStatusAvailable(record.status);
}

/** 回退落点（旧 resolveFallbackPanel 语义保留）：dashboard 可用则 dashboard，否则第一个可用面板。 */
export function resolveFallbackPanel(
  registry: PanelRegistry,
  enabled?: Record<string, boolean>
): string {
  if (isPanelAvailable(registry, DEFAULT_PANEL_ID, enabled)) return DEFAULT_PANEL_ID;
  const first = registry
    .list({ includeDisabled: true })
    .find((r) => isPanelAvailable(registry, r.def.id, enabled));
  return first?.def.id ?? DEFAULT_PANEL_ID;
}

/** 侧栏分组：仅返回当前空间内有成员的分组（组顺序 = GROUP_IDS）；无成员组不渲染。 */
export function buildSidebarGroups(
  registry: PanelRegistry,
  space: Space,
  opts: { includeDisabled?: boolean } = {}
): { group: GroupId; panels: RegisteredPanel[] }[] {
  const out: { group: GroupId; panels: RegisteredPanel[] }[] = [];
  for (const group of GROUP_IDS) {
    const panels = registry.list({
      space,
      group,
      includeDisabled: opts.includeDisabled === true,
    });
    if (panels.length > 0) out.push({ group, panels });
  }
  return out;
}

/** 空间内的面板数（校验 17 / 10）。 */
export function countPanelsInSpace(registry: PanelRegistry, space: Space): number {
  return registry.list({ space, includeDisabled: true }).length;
}

/** 由面板条目派生作用域（预留：插件条目缺省 scope 时用）。 */
export function defaultScopeFor(space: Space): PanelScope {
  return defScopeOf(space);
}

/** 状态机转移表（供测试/诊断读取）。 */
export { PANEL_STATUS_TRANSITIONS };

/** 应用级默认注册表（builtin 27 条已注册；插件运行时向它 register 用户面板）。 */
export const defaultRegistry: PanelRegistry = createPanelRegistry();
registerBuiltinPanels(defaultRegistry);

/** 面板状态的中文可诊断名（测试/报告用）。 */
export function describePanelStatus(status: PanelStatus): string {
  return status;
}

/** 把失败详情规格化为 PanelError（Error/字符串/未知）。 */
export function toPanelError(err: unknown, code = "PANEL_RUNTIME_ERROR"): PanelError {
  if (err instanceof Error) {
    return {
      code,
      message: err.message,
      ...(err.stack === undefined ? {} : { stack: err.stack }),
    };
  }
  return { code, message: String(err) };
}

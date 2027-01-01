// shell/paletteReferences.ts — 命令面板 `@` 引用源注册表（03 §1.3：引用 会话/笔记/角色/知识库）。
// 聊天输入框与命令面板共用同一 provider 机制：拥有数据的面板/模块调用
//   uiServices.registerReferenceSource({ id, search(q, signal) })
// 注册自己的引用来源（如会话 → session.list、笔记 → notes 域、角色卡 → characters 域、知识库 → knowledge 域）。
// W7-A 只提供注册表与聚合 provider（builtin.references），不臆造内核方法名。

export type ReferenceKind = "session" | "note" | "character" | "knowledge" | "other";

export interface PaletteReference {
  id: string;
  kind: ReferenceKind;
  title: string;
  subtitle?: string;
  keywords?: string[];
  /** 选中引用后的动作（如导航到对应面板并带上参数，或插入到输入框）。 */
  run: () => void | Promise<void>;
}

export interface ReferenceSource {
  id: string;
  search(query: string, signal: AbortSignal): PaletteReference[] | Promise<PaletteReference[]>;
}

export interface ReferenceRegistry {
  register(source: ReferenceSource): () => void;
  sources(): readonly ReferenceSource[];
  subscribe(fn: () => void): () => void;
  version(): number;
}

export function createReferenceRegistry(): ReferenceRegistry {
  const sources = new Map<string, ReferenceSource>();
  const listeners = new Set<() => void>();
  let version = 0;
  const bump = (): void => {
    version += 1;
    for (const l of listeners) l();
  };
  return {
    register(source) {
      sources.set(source.id, source);
      bump();
      return () => {
        if (sources.get(source.id) === source) {
          sources.delete(source.id);
          bump();
        }
      };
    },
    sources() {
      return [...sources.values()];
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
}

/** 壳级单例（uiServices.registerReferenceSource 写入这里）。 */
export const referenceRegistry: ReferenceRegistry = createReferenceRegistry();

/** 仅测试用：清空经 registerReferenceSource 注册的全部引用源。 */
export function clearReferenceSourcesForTests(): void {
  for (const un of [...clearFns]) un();
  clearFns.length = 0;
}

const clearFns: (() => void)[] = [];

/** 供 uiServices.registerReferenceSource 使用：注册并记录注销函数，便于测试清理。 */
export function registerReferenceSource(source: ReferenceSource): () => void {
  const off = referenceRegistry.register(source);
  clearFns.push(off);
  return () => {
    off();
    const idx = clearFns.indexOf(off);
    if (idx >= 0) clearFns.splice(idx, 1);
  };
}

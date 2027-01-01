// shell/paletteRegistry.ts — 命令面板 provider 注册表（03 §1.3）。
// 面板/插件在挂载时注册本面板的上下文命令与搜索 provider：registerProvider({id, section, search(q, signal)})。
// 内置 provider（跳转 27 面板 + 设置项搜索 + 壳命令 + `/` slash 命令 + `@` 引用）由 shell/paletteBuiltin.ts 提供；
// 前缀语义（`>` 命令 / `@` 引用 / `/` slash）由 app/command-palette 的纯解析器决定：
//   · prefix 缺省 → 参与默认段（无前缀）与 `>`（仅 section === "command" 时）；
//   · prefix === ">" → 只在 `>` 模式出现；
//   · prefix === "@" → 只在 `@` 模式出现（引用）；
//   · prefix === "/" → 只在 `/` 模式出现（slash 命令）。

import type { PalettePrefix } from "@/app/command-palette";
import type { ReactNode } from "react";

export type PaletteSection = "jump" | "search" | "command";

export interface PaletteItem {
  id: string;
  section: PaletteSection;
  title: string;
  subtitle?: string;
  keywords?: string[];
  /** 可选右侧提示（快捷键/路径），纯展示。 */
  shortcut?: string;
  /** 可选前置图标节点（壳内置项用；不参与匹配）。 */
  icon?: ReactNode;
  /** 命中后执行（面板跳转/壳命令/插件命令）。 */
  run: () => void | Promise<void>;
}

export interface PaletteProvider {
  id: string;
  section: PaletteSection;
  /** 该 provider 只响应某个前缀；缺省 = 默认段（三段混排），命令段 provider 也参与 `>`。 */
  prefix?: PalettePrefix;
  /** 查询（空串 = 列出全部/最近）；signal 在查询被新输入取代时中止。 */
  search(query: string, signal: AbortSignal): PaletteItem[] | Promise<PaletteItem[]>;
}

export interface PaletteRegistry {
  registerProvider(provider: PaletteProvider): () => void;
  providers(): readonly PaletteProvider[];
  subscribe(fn: () => void): () => void;
  version(): number;
}

export function createPaletteRegistry(): PaletteRegistry {
  const providers = new Map<string, PaletteProvider>();
  const listeners = new Set<() => void>();
  let version = 0;
  const bump = (): void => {
    version += 1;
    for (const l of listeners) l();
  };
  return {
    registerProvider(provider) {
      providers.set(provider.id, provider);
      bump();
      return () => {
        if (providers.get(provider.id) === provider) {
          providers.delete(provider.id);
          bump();
        }
      };
    },
    providers() {
      return [...providers.values()];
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

/** 壳级单例（内置 provider 在模块加载时注册；插件经 ui 服务注册）。 */
export const paletteRegistry: PaletteRegistry = createPaletteRegistry();

/** 简单子串匹配（标题 + 关键词 + 副标题；大小写不敏感）。 */
export function paletteItemMatches(item: PaletteItem, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  const haystack = [item.title, item.subtitle ?? "", ...(item.keywords ?? [])]
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

export interface ProviderQueryContext {
  /** 解析后的前缀（"" = 默认段）。 */
  prefix: PalettePrefix | "";
  /** 去掉前缀后的查询文本。 */
  text: string;
}

/**
 * 前缀 → 参与查询的 provider 过滤（纯函数，单测在 shell/paletteBuiltin.test.ts）。
 *   · ""：无 prefix 的 provider；搜索段（section === "search"）只在有输入时参与；
 *   · ">"：section === "command" 且（无 prefix 或 prefix === ">"）；
 *   · "@"：prefix === "@"；
 *   · "/"：prefix === "/"。
 */
export function selectProviders(
  providers: readonly PaletteProvider[],
  ctx: ProviderQueryContext
): PaletteProvider[] {
  return providers.filter((p) => {
    switch (ctx.prefix) {
      case ">":
        return p.section === "command" && (p.prefix === undefined || p.prefix === ">");
      case "@":
        return p.prefix === "@";
      case "/":
        return p.prefix === "/";
      default:
        if (p.prefix !== undefined) return false;
        if (p.section === "search") return ctx.text !== "";
        return true;
    }
  });
}

// shell/CommandPalette.tsx — 命令面板（Ctrl+K，03 §1.3）：
//   · 三段（跳转 / 搜索 / 命令）输入即混排（打分排序在 app/command-palette/rank.ts）；
//   · 前缀：`>` 只看命令、`@` 只看引用（会话/笔记/角色/知识库）、`/` 只看 slash 命令；
//   · Ctrl+Shift+F 以 search 模式打开（只查搜索段，空输入也列）；
//   · provider 注册：内置见 paletteBuiltin.ts；外部经 uiServices.registerPaletteProvider 动态增删。
// 输入/选中态放在 PaletteSession 里并以 paletteSeq 为 key —— 每次打开重新挂载，避免 effect 里 setState。

import {
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { parsePaletteQuery, rankPaletteItems, type PalettePrefix } from "@/app/command-palette";
import { useT } from "@/lib/i18n";
import { ListRow } from "@/ui/kit";
import {
  paletteItemMatches,
  paletteRegistry,
  selectProviders,
  type PaletteItem,
  type PaletteProvider,
} from "./paletteRegistry";
import { referenceRegistry } from "./paletteReferences";
import { useShellStore, type PaletteOpenMode } from "./state/shellStore";
import css from "./shell.module.css";

const SECTION_ORDER: readonly PaletteItem["section"][] = ["jump", "search", "command"];

function collectProviders(
  mode: PaletteOpenMode,
  prefix: PalettePrefix | "",
  text: string
): PaletteProvider[] {
  const providers = paletteRegistry.providers();
  if (prefix !== "") return selectProviders(providers, { prefix, text });
  if (mode === "search") {
    // 全局搜索（Ctrl+Shift+F）：只看搜索段；空输入也列（近期/建议）。
    return providers.filter((p) => p.prefix === undefined && p.section === "search");
  }
  return selectProviders(providers, { prefix: "", text });
}

/** 按固定段序（跳转 → 搜索 → 命令）分组；组内保持打分顺序。 */
function groupRanked(
  items: readonly PaletteItem[]
): { section: PaletteItem["section"]; items: PaletteItem[] }[] {
  const out: { section: PaletteItem["section"]; items: PaletteItem[] }[] = [];
  for (const section of SECTION_ORDER) {
    const subset = items.filter((item) => item.section === section);
    if (subset.length > 0) out.push({ section, items: subset });
  }
  return out;
}

function placeholderKey(mode: PaletteOpenMode, prefix: PalettePrefix | ""): string {
  if (prefix === ">") return "shells.palette.placeholder.commands";
  if (prefix === "@") return "shells.palette.placeholder.references";
  if (prefix === "/") return "shells.palette.placeholder.slash";
  if (mode === "search") return "shells.palette.placeholder.search";
  return "shells.palette.placeholder";
}

function headingOverride(mode: PaletteOpenMode, prefix: PalettePrefix | ""): string | null {
  if (prefix === "@") return "shells.palette.section.reference";
  if (prefix === "/") return "shells.palette.section.slash";
  if (prefix === ">") return "shells.palette.section.command";
  if (mode === "search") return "shells.palette.section.search";
  return null;
}

function PaletteSession({
  mode,
  initialQuery,
  onClose,
}: {
  mode: PaletteOpenMode;
  initialQuery: string;
  onClose: () => void;
}): ReactNode {
  const t = useT();
  const [query, setQuery] = useState(initialQuery);
  const [items, setItems] = useState<PaletteItem[]>([]);
  const [selected, setSelected] = useState(0);
  const version = useSyncExternalStore(
    paletteRegistry.subscribe,
    paletteRegistry.version,
    paletteRegistry.version
  );
  const refVersion = useSyncExternalStore(
    referenceRegistry.subscribe,
    referenceRegistry.version,
    referenceRegistry.version
  );

  const parsed = useMemo(() => parsePaletteQuery(query), [query]);
  const effectiveMode: PaletteOpenMode =
    mode === "commands" && parsed.prefix === "" ? "commands" : mode;

  useEffect(() => {
    const controller = new AbortController();
    // commands 模式（无 `>` 前缀的入口）默认等价于 `>`。
    const prefix: PalettePrefix | "" =
      parsed.prefix !== "" ? parsed.prefix : mode === "commands" ? ">" : "";
    const providers = collectProviders(mode === "commands" ? "default" : mode, prefix, parsed.text);
    const text = parsed.text;
    // 逐 provider 就绪即合并（慢 provider / 抛错 provider 不阻塞其它 provider 的结果）。
    const collected: PaletteItem[] = [];
    const flush = (): void => {
      if (controller.signal.aborted) return;
      setItems(rankPaletteItems(collected, text));
      setSelected((current) => Math.min(current, Math.max(0, collected.length - 1)));
    };
    if (providers.length === 0) {
      // 空 provider 集：微任务里清空（不在 effect 体内同步 setState，避免级联渲染告警）
      void Promise.resolve().then(() => {
        if (!controller.signal.aborted) flush();
      });
    }
    for (const provider of providers) {
      void Promise.resolve()
        .then(() => provider.search(text, controller.signal))
        .then((out) => {
          if (controller.signal.aborted) return;
          collected.push(...out.filter((item) => paletteItemMatches(item, text)));
          flush();
        })
        .catch(() => {
          // 单个 provider 失败不影响其它 provider
        });
    }
    return () => {
      controller.abort();
    };
  }, [mode, parsed.prefix, parsed.text, version, refVersion]);

  // Esc 无论焦点在哪都关闭命令面板（浮层语义）。
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const grouped = useMemo(() => groupRanked(items), [items]);

  const runItem = (item: PaletteItem | undefined): void => {
    if (item === undefined) return;
    onClose();
    try {
      const result = item.run();
      if (result !== undefined) void Promise.resolve(result).catch(() => undefined);
    } catch {
      // 命令失败不影响壳（错误由命令自身提示）
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (items.length > 0) setSelected((i) => (i + 1) % items.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (items.length > 0) setSelected((i) => (i - 1 + items.length) % items.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      runItem(items[selected]);
    }
  };

  const heading = headingOverride(effectiveMode, parsed.prefix);

  return (
    <div
      className={css.paletteRoot}
      data-testid="command-palette"
      data-prefix={parsed.prefix}
      data-mode={effectiveMode}
      role="dialog"
      aria-modal="true"
      aria-label={t("shells.palette.title")}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={css.palettePanel}>
        <div className={css.paletteHeader}>
          <input
            className={css.paletteInput}
            data-testid="palette-input"
            autoFocus
            value={query}
            placeholder={t(placeholderKey(effectiveMode, parsed.prefix))}
            aria-label={t("shells.palette.title")}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setSelected(0);
            }}
            onKeyDown={onKeyDown}
          />
          <button
            type="button"
            className={css.chip}
            onClick={onClose}
            aria-label={t("shells.palette.close")}
          >
            Esc
          </button>
        </div>
        <div className={css.paletteList} role="listbox" data-testid="palette-list">
          {items.length === 0 ? (
            <p className={css.inspectorEmpty} data-testid="palette-empty">
              {t("shells.palette.empty")}
            </p>
          ) : (
            grouped.map((group) => (
              <div
                key={group.section}
                data-testid={`palette-section-${group.section}`}
                data-section={group.section}
              >
                <div className={css.paletteSection}>
                  {heading ?? t(`shells.palette.section.${group.section}`)}
                </div>
                {group.items.map((item) => {
                  const index = items.indexOf(item);
                  return (
                    <ListRow
                      key={item.id}
                      title={item.title}
                      subtitle={item.subtitle}
                      leading={item.icon}
                      trailing={
                        item.shortcut === undefined ? undefined : (
                          <span className={css.shortcutHint}>{item.shortcut}</span>
                        )
                      }
                      active={index === selected}
                      selected={index === selected}
                      onClick={() => {
                        runItem(item);
                      }}
                      testId={`palette-item-${item.id}`}
                    />
                  );
                })}
              </div>
            ))
          )}
        </div>
        <div className={css.paletteFooter}>
          <span>{t("shells.palette.hint.navigate")}</span>
          <span>{t("shells.palette.hint.run")}</span>
          <span>{t("shells.palette.hint.close")}</span>
          <span className={css.paletteFooterSpacer} />
          <span>{t("shells.palette.hint.prefixes")}</span>
        </div>
      </div>
    </div>
  );
}

/** 壳级命令面板：仅当 store.paletteOpen 时挂载会话。 */
export function CommandPalette(): ReactNode {
  const open = useShellStore((s) => s.paletteOpen);
  const seq = useShellStore((s) => s.paletteSeq);
  const mode = useShellStore((s) => s.paletteMode);
  const initialQuery = useShellStore((s) => s.paletteInitialQuery);
  const closePalette = useShellStore((s) => s.closePalette);
  if (!open) return null;
  return (
    <PaletteSession key={seq} mode={mode} initialQuery={initialQuery} onClose={closePalette} />
  );
}

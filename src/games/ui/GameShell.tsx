// games/ui/GameShell.tsx — 游戏外壳（契约 docs/games-contract.md §8.3；0.6.0 W7-B 适配）
//
// 顶部条：返回 / 标题 / 最高分 / 重开（key 自增重挂载）/ 键位映射开关。
// 主体：内置游戏组件或 UserGameHost；键位编辑器为右上浮层，不卸载游戏。
// 0.6.0：不再 import 旧 `@/stores/useGamesStore` / `@/components/ui/Toast` / `@/lib/i18n`；
//   分数/存档/键位/提示/文案全部经 `services`（`GameShellServices`，面板注入；生产 = games/store）。

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { ArrowLeft, Keyboard, RotateCcw } from "lucide-react";
import { mergeKeymap, resolveAction } from "@/games/keymap";
import type { GameApi, GameEntry } from "@/games/types";
import { Button } from "@/ui/legacy-compat";
import { KeymapEditor } from "./KeymapEditor";
import type { GameShellServices } from "./services";
import { UserGameHost } from "./UserGameHost";

export interface GameShellProps {
  entry: GameEntry;
  onExit: () => void;
  standalone?: boolean;
  /** 面板注入的服务面（分数/存档/键位/提示/文案/用户游戏模块载入）。 */
  services: GameShellServices;
}

export function GameShell({ entry, onExit, standalone = false, services }: GameShellProps) {
  const meta = entry.meta;
  const id = meta.id;
  const [runId, setRunId] = useState(0);
  const [keymapOpen, setKeymapOpen] = useState(false);
  const best = useSyncExternalStore(
    services.subscribe,
    () => services.getBest(id),
    () => services.getBest(id)
  );
  const Component = entry.Component;
  const controls = meta.controls;
  const editorRef = useRef<HTMLDivElement | null>(null);
  // onExit / services 放 ref 里：父组件传内联 onExit 或换 services 引用时 api 保持同一引用，
  // 避免 UserGameHost 销毁重挂载（契约 §8.3：浮层与计分不卸载游戏）。
  const onExitRef = useRef(onExit);
  const servicesRef = useRef(services);
  useEffect(() => {
    onExitRef.current = onExit;
    servicesRef.current = services;
  }, [onExit, services]);

  const t = services.t;

  const api = useMemo<GameApi>(() => {
    // 键位在调用时实时读（KeymapEditor 改键不再重建 api → 用户游戏不重挂载）。
    const mergedKeys = (): Record<string, string[]> =>
      mergeKeymap(controls, servicesRef.current.getKeybinds(id));
    return {
      recordScore: (score: number): boolean => {
        const isNew = servicesRef.current.recordScore(id, score);
        if (isNew) {
          servicesRef.current.toast(
            "success",
            servicesRef.current.t("games.newRecord", { score: Math.round(score) })
          );
        }
        return isNew;
      },
      saveState: (state: unknown): void => {
        servicesRef.current.saveState(id, state);
      },
      loadState: <T,>(): T | null => servicesRef.current.loadState(id) as T | null,
      clearSave: (): void => {
        servicesRef.current.clearSave(id);
      },
      actionOf: (key: string): string | null => resolveAction(mergedKeys(), key),
      keyList: (action: string): string[] => mergedKeys()[action] ?? [],
      exit: (): void => {
        onExitRef.current();
      },
    };
  }, [id, controls]);

  // 键位编辑器打开时：阻止事件从主体（游戏区域）冒泡到游戏容器；编辑器内部的按键交给编辑器自己处理。
  const onBodyKeyDownCapture = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!keymapOpen) return;
      const editor = editorRef.current;
      if (editor !== null && e.target instanceof Node && editor.contains(e.target)) return;
      e.stopPropagation();
    },
    [keymapOpen]
  );

  return (
    <div
      className="flex h-full min-h-0 w-full flex-1 flex-col bg-canvas text-ink"
      data-testid="game-shell"
      data-game-shell={id}
      data-standalone={standalone ? "true" : "false"}
    >
      <div className="flex shrink-0 items-center gap-sp-2 border-b border-line bg-surface px-sp-3 py-sp-2">
        <Button
          variant="ghost"
          size="sm"
          data-testid="game-back"
          icon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
          onClick={onExit}
        >
          {t("games.back")}
        </Button>
        <h3 data-testid="game-title" className="truncate text-fs-15 font-semibold text-ink">
          {t(meta.titleKey)}
        </h3>
        {meta.hasScore && (
          <span data-testid="game-best" className="text-fs-12 text-ink-mute">
            {t("games.best")} {best}
          </span>
        )}
        <div className="ml-auto flex items-center gap-sp-2">
          <Button
            variant="ghost"
            size="sm"
            data-testid="game-restart"
            icon={<RotateCcw className="h-4 w-4" aria-hidden="true" />}
            onClick={() => setRunId((n) => n + 1)}
          >
            {t("games.restart")}
          </Button>
          <Button
            variant={keymapOpen ? "accent" : "ghost"}
            size="sm"
            data-testid="game-keymap-toggle"
            icon={<Keyboard className="h-4 w-4" aria-hidden="true" />}
            onClick={() => setKeymapOpen((v) => !v)}
          >
            {t("games.keymap")}
          </Button>
        </div>
      </div>
      <div
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-surface-2"
        onKeyDownCapture={onBodyKeyDownCapture}
      >
        {Component !== undefined ? (
          <Component key={runId} api={api} best={best} />
        ) : entry.user !== undefined ? (
          <UserGameHost key={runId} entry={entry.user} api={api} services={services} />
        ) : null}
        {keymapOpen && (
          <div
            ref={editorRef}
            data-testid="keymap-editor"
            className="absolute right-sp-3 top-sp-3 z-10 w-[280px] rounded-[var(--radius-md)] border border-line bg-surface p-sp-3 shadow-[var(--shadow-pop)]"
            onKeyDown={(e) => e.stopPropagation()}
          >
            <KeymapEditor
              meta={meta}
              gameId={id}
              services={services}
              onClose={() => setKeymapOpen(false)}
            />
          </div>
        )}
      </div>
    </div>
  );
}

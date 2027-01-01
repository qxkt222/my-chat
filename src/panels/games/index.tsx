// panels/games/index.tsx — 小游戏面板入口（PanelModule.default；0.6.0 W7-B 真实实现，替换 W3-C 占位）。
//
// 路由：
//   · `#/games`                → GamesHome（内置 34 款 + 自定义游戏；导入/导出/删除/窗口模式/搜索/分类）
//   · `#/games?play=<id>`      → 应用内直接进入 GameShell
//   · `#/games?play=<id>&standalone=1` → 独立窗口 StandaloneGameView（由 host.window.openSecondary 打开）
// 数据：分数/存档/键位/窗口模式经内核 `games` ns（@/games/store）；用户游戏目录 `<filesRoot>/games`
// 经 host.fs；`.mychat-game` 导入导出沿 `lib/zip`。内核不可用时降级为内存模式仍可游玩（degraded 横幅）。

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { BUILTIN_GAMES } from "@/games/builtin";
import { createGamesStore, createShellServices } from "@/games/store";
import { GameShell } from "@/games/ui/GameShell";
import { StandaloneGameView } from "@/games/ui/StandaloneGameView";
import { closeCurrentGameWindow, openGameWindow } from "@/games/window";
import type { GameEntry } from "@/games/types";
import { classifyWindowLabel, currentWindowLabel } from "@/shell/SecondaryWindowHost";
import { uiServices } from "@/shell/ui-services";
import type { PanelProps } from "../types";
import { GamesHome } from "./GamesHome";
import { makeGamesT } from "./i18n";
import css from "./GamesPanel.module.css";

const BUILTIN_IDS: readonly string[] = BUILTIN_GAMES.map((g) => g.meta.id);

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export default function GamesPanel(props: PanelProps): ReactNode {
  const { params, host, kernel, i18n, navigate } = props;
  const t = useMemo(() => makeGamesT(i18n), [i18n]);
  // 每面板实例一份 store（创建一次；内核/宿主经 props 注入，不持全局单例）。
  const [store] = useState(() => createGamesStore({ kernel, host: { fs: host.fs } }));
  const snapshot = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const shellServices = useMemo(
    () =>
      createShellServices(store, {
        t,
        toast: (kind, message) => {
          uiServices.toast(kind, message);
        },
        fs: host.fs,
      }),
    [store, t, host]
  );

  const standalone = params.get("standalone") === "1";
  const playParam = params.get("play") ?? "";
  const [activeId, setActiveId] = useState<string | null>(() =>
    standalone || playParam === "" ? null : playParam
  );
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    void store.load(BUILTIN_IDS);
  }, [store]);

  // 退出当前游戏：独立窗口里关闭本窗口；主窗口里清除 play 参数回列表。
  const exitToHub = useCallback(() => {
    setActiveId(null);
    if (standalone) {
      if (classifyWindowLabel(currentWindowLabel()) === "game") {
        void closeCurrentGameWindow(host.window);
      } else {
        navigate("#/games", { replace: true });
      }
      return;
    }
    if (params.get("play") !== null) navigate("#/games", { replace: true });
  }, [standalone, host, navigate, params]);

  const entries = useMemo<GameEntry[]>(
    () => [
      ...BUILTIN_GAMES,
      ...snapshot.userGames.map((game) => ({ meta: game.meta, user: game })),
    ],
    [snapshot.userGames]
  );
  const activeEntry = activeId === null ? undefined : entries.find((e) => e.meta.id === activeId);

  const handlePlay = useCallback(
    (entry: GameEntry) => {
      const meta = entry.meta;
      if (snapshot.windowMode === "window") {
        void openGameWindow(host.window, meta.id, t(meta.titleKey));
        return;
      }
      setActiveId(meta.id);
    },
    [snapshot.windowMode, host, t]
  );

  const handleSetWindowMode = useCallback(
    (mode: "inline" | "window") => {
      void store.setWindowMode(mode).then((ok) => {
        if (!ok) uiServices.toast("error", t("games.panel.degraded"));
      });
    },
    [store, t]
  );

  const handleImport = useCallback(() => {
    void (async () => {
      try {
        const path = await host.dialog.openFile({
          filters: [{ name: t("games.panel.import"), extensions: ["mychat-game", "zip"] }],
        });
        if (path === "") return;
        setImporting(true);
        const result = await store.importGame(path, BUILTIN_IDS);
        setImporting(false);
        if (result.ok) {
          uiServices.toast("success", t("games.importSuccess", { name: result.id ?? "" }));
        } else {
          uiServices.toast("error", t("games.importFailed", { error: result.error ?? "" }));
        }
      } catch (err) {
        setImporting(false);
        uiServices.toast("error", t("games.importFailed", { error: errorMessage(err) }));
      }
    })();
  }, [host, store, t]);

  const handleRemove = useCallback(
    (id: string, name: string) => {
      void (async () => {
        const confirmed = await uiServices.confirm({
          title: t("games.panel.deleteConfirmTitle"),
          message: `${t("games.deleteConfirm", { name })} ${t("games.panel.removeDataHint")}`,
          confirmLabel: t("games.delete"),
          cancelLabel: t("games.action.cancel"),
          danger: true,
        });
        if (!confirmed) return;
        const result = await store.removeUserGame(id);
        if (result.ok) {
          uiServices.toast("success", t("games.deleted", { name }));
          if (activeId === id) setActiveId(null);
        } else {
          uiServices.toast("error", t("games.deleteFailed", { error: result.error ?? "" }));
        }
      })();
    },
    [store, t, activeId]
  );

  const handleExport = useCallback(
    (id: string) => {
      void (async () => {
        const result = await store.exportGame(id);
        if (result.ok) {
          uiServices.toast("success", t("games.exportSuccess", { path: result.path ?? "" }));
        } else {
          uiServices.toast("error", t("games.exportFailed", { error: result.error ?? "" }));
        }
      })();
    },
    [store, t]
  );

  if (standalone) {
    return (
      <StandaloneGameView
        gameId={playParam}
        builtin={BUILTIN_GAMES}
        userGames={snapshot.userGames}
        loaded={snapshot.loaded}
        services={shellServices}
        onExit={exitToHub}
        t={t}
      />
    );
  }

  if (activeEntry !== undefined) {
    return (
      <div className={css.shell} data-panel-id="games">
        <GameShell entry={activeEntry} onExit={exitToHub} services={shellServices} />
      </div>
    );
  }

  return (
    <GamesHome
      snapshot={snapshot}
      builtin={BUILTIN_GAMES}
      importing={importing}
      t={t}
      actions={{
        play: handlePlay,
        setWindowMode: handleSetWindowMode,
        importGame: handleImport,
        refresh: () => {
          void store.scanUserGames(BUILTIN_IDS);
        },
        retry: () => {
          void store.reload(BUILTIN_IDS);
        },
        removeUserGame: handleRemove,
        exportGame: handleExport,
      }}
    />
  );
}

// games/ui/StandaloneGameView.tsx — 独立窗口游戏视图（契约 docs/games-contract.md §8.2 / §8.3）
//
// 独立窗口 URL：`/#/games?play=<id>&standalone=1`（由 games/window.ts 打开）。
// 自行注入内置游戏并触发 store.load()（独立窗口里 GamesPanel 可能没挂载）；
// 按 id 在内置 / 用户游戏中查找，找不到显示 games.loadError；退出 = 关闭当前窗口。

import { useEffect, useMemo } from "react";
import { BUILTIN_GAMES } from "@/games/builtin";
import { closeCurrentGameWindow } from "@/games/window";
import { useGamesStore } from "@/stores/useGamesStore";
import type { GameEntry } from "@/games/types";
import { useT } from "@/lib/i18n";
import { GameShell } from "./GameShell";

export interface StandaloneGameViewProps {
  gameId: string;
}

export function StandaloneGameView({ gameId }: StandaloneGameViewProps) {
  const t = useT();
  const userGames = useGamesStore((s) => s.userGames);
  const loaded = useGamesStore((s) => s.loaded);

  useEffect(() => {
    useGamesStore.getState().setBuiltin(BUILTIN_GAMES);
    void useGamesStore.getState().load();
  }, []);

  const entry = useMemo<GameEntry | null>(() => {
    const builtin = BUILTIN_GAMES.find((g) => g.meta.id === gameId);
    if (builtin !== undefined) return builtin;
    const user = userGames.find((g) => g.meta.id === gameId);
    if (user !== undefined) return { meta: user.meta, user };
    return null;
  }, [gameId, userGames]);

  if (entry === null) {
    return (
      <div
        data-testid="standalone-missing"
        className="flex h-screen w-screen items-center justify-center bg-canvas p-sp-5 text-fs-13 text-ink-mute"
      >
        {loaded ? t("games.loadError", { error: gameId || "-" }) : t("games.title")}
      </div>
    );
  }

  return (
    <div className="h-screen w-screen bg-canvas text-ink" data-testid="standalone-game">
      <GameShell
        entry={entry}
        standalone
        onExit={() => {
          void closeCurrentGameWindow();
        }}
      />
    </div>
  );
}

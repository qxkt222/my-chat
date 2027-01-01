// games/ui/StandaloneGameView.tsx — 独立窗口游戏视图（契约 docs/games-contract.md §8.2 / §8.3；0.6.0 W7-B 适配）
//
// 独立窗口 URL：`/#/games?play=<id>&standalone=1`（由 games/window.ts 经 host.window.openSecondary 打开）。
// 0.6.0：不再读全局 store / 直接注入 BUILTIN_GAMES；由面板把内置/用户游戏列表、加载状态、
// 退出动作（关闭本窗口）、注入服务传入（纯 props，便于测试）。
// 按 id 在内置 / 用户游戏中查找，找不到显示「找不到要游玩的游戏」。

import { useMemo } from "react";
import type { GameEntry, UserGameEntry } from "@/games/types";
import { GameShell } from "./GameShell";
import type { GameShellServices, GameTranslate } from "./services";

export interface StandaloneGameViewProps {
  gameId: string;
  /** 内置游戏列表（由面板注入；本组件不 import @/games/builtin）。 */
  builtin: readonly GameEntry[];
  /** 用户游戏列表（来自 games store，经 host.fs 扫描）。 */
  userGames: readonly UserGameEntry[];
  /** 数据是否已加载完成（false 时显示「正在载入」占位而不是「找不到」）。 */
  loaded: boolean;
  services: GameShellServices;
  /** 退出：关闭当前窗口（面板注入 closeCurrentGameWindow）。 */
  onExit: () => void;
  t: GameTranslate;
}

export function StandaloneGameView(props: StandaloneGameViewProps) {
  const { gameId, builtin, userGames, loaded, services, onExit, t } = props;
  const entry = useMemo<GameEntry | null>(() => {
    const builtinEntry = builtin.find((g) => g.meta.id === gameId);
    if (builtinEntry !== undefined) return builtinEntry;
    const user = userGames.find((g) => g.meta.id === gameId);
    if (user !== undefined) return { meta: user.meta, user };
    return null;
  }, [gameId, builtin, userGames]);

  // 根元素填满次级窗口宿主的内容槽（PanelHost .slot / SecondaryWindowHost .secondaryBody）。
  // 不用 h-screen w-screen：次级窗口视口含 56px 自有标题条，按视口撑开会把游戏 HUD 顶到标题条下
  // 滚动 45px 而被遮；h-full w-full 沿 flex 高度链取到内容区实际高度（W7 复验 P2-7）。
  if (entry === null) {
    return (
      <div
        data-testid="standalone-missing"
        className="flex h-full w-full items-center justify-center bg-canvas p-sp-5 text-fs-13 text-ink-mute"
      >
        {loaded
          ? t("games.panel.standaloneMissing", { id: gameId || "-" })
          : t("games.panel.standaloneLoading")}
      </div>
    );
  }

  return (
    <div className="h-full w-full bg-canvas text-ink" data-testid="standalone-game">
      <GameShell entry={entry} standalone onExit={onExit} services={services} />
    </div>
  );
}

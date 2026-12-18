// games/ui/UserGameHost.tsx — 用户游戏宿主（契约 docs/games-contract.md §2 / §6）
//
// 读取用户游戏入口 ESM（blob import）→ 调 mount(container, api) → 卸载时调 destroy。
// 失败时显示 games.loadError（中文原因来自 loadUserGameModule / mount 异常）。

import { useEffect, useRef, useState } from "react";
import { loadUserGameModule } from "@/games/user-games";
import type { GameApi, UserGameEntry } from "@/games/types";
import { useT } from "@/lib/i18n";

export interface UserGameHostProps {
  entry: UserGameEntry;
  api: GameApi;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function UserGameHost({ entry, api }: UserGameHostProps) {
  const t = useT();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let destroy: (() => void) | undefined;
    const run = async (): Promise<void> => {
      try {
        const mod = await loadUserGameModule(entry.entryPath);
        if (!alive || !containerRef.current) return;
        const result = mod.mount(containerRef.current, api);
        if (typeof result === "function") destroy = result;
      } catch (err) {
        if (alive) setError(errorMessage(err));
      }
    };
    void run();
    return () => {
      alive = false;
      if (typeof destroy === "function") destroy();
    };
  }, [entry.entryPath, api]);

  if (error !== null) {
    return (
      <div data-testid="user-game-error" className="p-sp-4 text-fs-13 text-danger">
        {t("games.loadError", { error })}
      </div>
    );
  }

  return <div ref={containerRef} className="h-full w-full" data-testid="user-game-host" />;
}

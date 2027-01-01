// games/ui/UserGameHost.tsx — 用户游戏宿主（契约 docs/games-contract.md §2 / §6；0.6.0 W7-B 适配）
//
// 读取用户游戏入口 ESM（经注入的 services.loadUserModule → host.fs 读 `<filesRoot>/games/<id>/<entry>`
// → blob import）→ 调 mount(container, api) → 卸载时调 destroy。
// 失败时显示 games.loadError（中文原因来自 loadUserModule / mount 异常）。

import { useEffect, useRef, useState } from "react";
import type { GameApi, UserGameEntry } from "@/games/types";
import type { GameShellServices } from "./services";

export interface UserGameHostProps {
  entry: UserGameEntry;
  api: GameApi;
  /** 模块载入 + 文案（来自 GameShellServices；不直接触碰 host/内核）。 */
  services: Pick<GameShellServices, "loadUserModule" | "t">;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function UserGameHost({ entry, api, services }: UserGameHostProps) {
  const t = services.t;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(services.loadUserModule);
  useEffect(() => {
    loadRef.current = services.loadUserModule;
  }, [services.loadUserModule]);

  useEffect(() => {
    let alive = true;
    let destroy: (() => void) | undefined;
    const run = async (): Promise<void> => {
      try {
        const mod = await loadRef.current(entry.entryPath);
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

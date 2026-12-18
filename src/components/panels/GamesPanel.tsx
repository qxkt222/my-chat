// components/panels/GamesPanel.tsx — 小游戏面板（契约 docs/games-contract.md §8.2）
//
// 外层 GamesPanel：standalone=1（独立窗口）→ 只渲染 StandaloneGameView；
// 否则渲染列表视图 GamesListPanel（内置游戏网格 + 自定义游戏区 + 导入/刷新/窗口模式）。
// 点击「开始」：inline → 面板内 GameShell（activeId）；window → openGameWindow 独立窗口。

import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, RefreshCw, Upload } from "lucide-react";
import { BUILTIN_GAMES } from "@/games/builtin";
import { openGameWindow } from "@/games/window";
import { exportGameArchive } from "@/games/user-games";
import { GameShell } from "@/games/ui/GameShell";
import { StandaloneGameView } from "@/games/ui/StandaloneGameView";
import { useNavStore } from "@/router/useNavStore";
import { useGamesStore } from "@/stores/useGamesStore";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { Select } from "@/components/ui/Select";
import { Badge } from "@/components/ui/Badge";
import { showToast } from "@/components/ui/Toast";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { pickFile } from "@/lib/ipc/fs";
import { useT } from "@/lib/i18n";
import type { GameEntry } from "@/games/types";

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function GamesPanel() {
  const params = useNavStore((s) => s.params);
  if (params.standalone === "1") {
    return <StandaloneGameView gameId={params.play ?? ""} />;
  }
  return <GamesListPanel />;
}

function GamesListPanel() {
  const t = useT();
  const builtin = useGamesStore((s) => s.builtin);
  const userGames = useGamesStore((s) => s.userGames);
  const userErrors = useGamesStore((s) => s.userErrors);
  const scores = useGamesStore((s) => s.scores);
  const windowMode = useGamesStore((s) => s.windowMode);
  const scanning = useGamesStore((s) => s.scanning);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    useGamesStore.getState().setBuiltin(BUILTIN_GAMES);
    void useGamesStore.getState().load();
  }, []);

  const entries = useMemo<GameEntry[]>(
    () => [...builtin, ...userGames.map((game) => ({ meta: game.meta, user: game }))],
    [builtin, userGames]
  );
  const activeEntry = activeId === null ? undefined : entries.find((e) => e.meta.id === activeId);

  const handlePlay = useCallback(
    async (entry: GameEntry): Promise<void> => {
      const meta = entry.meta;
      if (windowMode === "window") {
        await openGameWindow(meta.id, t(meta.titleKey));
        return;
      }
      setActiveId(meta.id);
    },
    [windowMode, t]
  );

  const handleWindowMode = useCallback(async (value: string): Promise<void> => {
    const mode = value === "window" ? "window" : "inline";
    try {
      await useGamesStore.getState().setWindowMode(mode);
    } catch (err) {
      showToast("error", errorMessage(err));
    }
  }, []);

  const handleImport = useCallback(async (): Promise<void> => {
    try {
      const path = await pickFile("游戏包", ["mychat-game", "zip"]);
      if (!path) return;
      setImporting(true);
      const result = await useGamesStore.getState().importGame(path);
      setImporting(false);
      if (result.ok) {
        showToast("success", t("games.importSuccess", { name: result.id ?? "" }));
      } else {
        showToast("error", t("games.importFailed", { error: result.error ?? "" }));
      }
    } catch (err) {
      setImporting(false);
      showToast("error", t("games.importFailed", { error: errorMessage(err) }));
    }
  }, [t]);

  const handleDelete = useCallback(
    async (id: string, name: string): Promise<void> => {
      const confirmed = await askConfirm(t("games.deleteConfirm", { name }));
      if (!confirmed) return;
      const result = await useGamesStore.getState().removeUserGame(id);
      if (result.ok) {
        showToast("success", t("games.deleted", { name }));
      } else {
        showToast("error", t("games.deleteFailed", { error: result.error ?? "" }));
      }
    },
    [t]
  );

  const handleExport = useCallback(
    async (id: string): Promise<void> => {
      try {
        const result = await exportGameArchive(id);
        if (result.ok) {
          showToast("success", t("games.exportSuccess", { path: result.path }));
        } else {
          showToast("error", t("games.exportFailed", { error: result.error }));
        }
      } catch (err) {
        showToast("error", t("games.exportFailed", { error: errorMessage(err) }));
      }
    },
    [t]
  );

  if (activeEntry !== undefined) {
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-panel="games">
        <GameShell entry={activeEntry} onExit={() => setActiveId(null)} />
      </div>
    );
  }

  const actions = (
    <>
      <Select
        aria-label={t("games.windowMode")}
        data-testid="games-window-mode"
        className="w-[130px]"
        value={windowMode}
        onChange={(value) => {
          void handleWindowMode(value);
        }}
        options={[
          { value: "inline", label: t("games.windowMode.inline") },
          { value: "window", label: t("games.windowMode.window") },
        ]}
      />
      <Button
        size="sm"
        variant="primary"
        data-testid="games-import"
        loading={importing}
        icon={<Upload className="h-4 w-4" aria-hidden="true" />}
        onClick={() => {
          void handleImport();
        }}
      >
        {t("games.import")}
      </Button>
      <IconButton
        label={t("games.refresh")}
        data-testid="games-refresh"
        disabled={scanning}
        icon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
        onClick={() => {
          void useGamesStore.getState().scanUserGames();
        }}
      />
    </>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-panel="games">
      <Panel title={t("games.title")} subtitle={t("games.subtitle")} actions={actions}>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-sp-3">
          {builtin.map((entry) => {
            const meta = entry.meta;
            const best = scores[meta.id]?.best ?? 0;
            return (
              <div
                key={meta.id}
                data-testid={`game-card-${meta.id}`}
                className="flex flex-col gap-sp-1 rounded-[var(--radius-md)] border border-line bg-surface p-sp-3"
              >
                <div className="flex items-center justify-between gap-sp-2">
                  <h3 className="truncate text-fs-13 font-semibold text-ink">{t(meta.titleKey)}</h3>
                  <Badge tone="neutral">{meta.category}</Badge>
                </div>
                <p className="line-clamp-2 min-h-[2.5em] text-fs-12 leading-lh-body text-ink-mute">
                  {t(meta.descKey)}
                </p>
                <div className="mt-sp-1 flex items-center justify-between gap-sp-2">
                  <span data-testid={`game-best-${meta.id}`} className="text-fs-11 text-ink-dim">
                    {meta.hasScore && best > 0 ? `${t("games.best")} ${best}` : ""}
                  </span>
                  <Button
                    size="sm"
                    variant="primary"
                    data-testid={`game-play-${meta.id}`}
                    onClick={() => {
                      void handlePlay(entry);
                    }}
                  >
                    {t("games.start")}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>

        <section className="mt-sp-5 flex flex-col gap-sp-2">
          <h3 className="text-fs-15 font-semibold text-ink">{t("games.userGames")}</h3>
          {userGames.length === 0 ? (
            <p data-testid="games-user-empty" className="text-fs-12 text-ink-mute">
              {t("games.userEmpty")}
            </p>
          ) : (
            <ul className="flex flex-col gap-sp-2">
              {userGames.map((game) => {
                const id = game.meta.id;
                const name = game.meta.titleKey;
                const desc = game.meta.descKey;
                return (
                  <li
                    key={id}
                    data-testid={`user-game-${id}`}
                    className="flex items-center gap-sp-2 rounded-[var(--radius-md)] border border-line bg-surface p-sp-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-sp-2">
                        <span className="truncate text-fs-13 font-medium text-ink">{name}</span>
                        <Badge tone="blue">{t("games.userBadge")}</Badge>
                      </div>
                      {desc !== "" && <p className="truncate text-fs-12 text-ink-mute">{desc}</p>}
                    </div>
                    <Button
                      size="sm"
                      variant="primary"
                      data-testid={`user-game-play-${id}`}
                      onClick={() => {
                        void handlePlay({ meta: game.meta, user: game });
                      }}
                    >
                      {t("games.start")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid={`user-game-export-${id}`}
                      icon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                      onClick={() => {
                        void handleExport(id);
                      }}
                    >
                      {t("plugins.exportPlugin")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid={`user-game-delete-${id}`}
                      onClick={() => {
                        void handleDelete(id, name);
                      }}
                    >
                      {t("games.delete")}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          {userErrors.length > 0 && (
            <div
              data-testid="games-user-errors"
              className="rounded-[var(--radius-sm)] border border-line bg-danger-bg p-sp-2 text-fs-11 text-danger"
            >
              <p className="font-medium">{t("games.scanErrors")}</p>
              <ul className="mt-sp-1 list-disc pl-sp-4">
                {userErrors.map((message, index) => (
                  <li key={index}>{message}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </Panel>
    </div>
  );
}

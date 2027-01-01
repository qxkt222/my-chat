// panels/games/GamesHome.tsx — 小游戏首页（列表视图）：内置 34 款网格 + 自定义游戏区 + 导入/刷新/窗口模式。
// 数据全部来自 props（store 快照 + actions），本组件不发内核调用；降级态（内核不可用）只提示不阻断游玩。

import { useMemo, useState, type ReactNode } from "react";
import { Download, Plus, RefreshCw, Upload } from "lucide-react";
import type { GameEntry, GameMeta } from "@/games/types";
import type { GamesSnapshot, GameWindowMode } from "@/games/store";
import { Button, SearchField, Tag } from "@/ui/primitives";
import { EmptyState, LoadingState } from "@/ui/kit";
import type { GamesTranslate } from "./i18n";
import css from "./GamesPanel.module.css";

const CATEGORIES: readonly GameMeta["category"][] = [
  "arcade",
  "puzzle",
  "board",
  "word",
  "card",
  "casual",
];

export interface GamesHomeActions {
  play(entry: GameEntry): void;
  setWindowMode(mode: GameWindowMode): void;
  importGame(): void;
  refresh(): void;
  retry(): void;
  removeUserGame(id: string, name: string): void;
  exportGame(id: string): void;
}

export interface GamesHomeProps {
  snapshot: GamesSnapshot;
  builtin: readonly GameEntry[];
  importing: boolean;
  t: GamesTranslate;
  actions: GamesHomeActions;
}

function matches(meta: GameMeta, q: string, category: GameMeta["category"] | "all"): boolean {
  if (category !== "all" && meta.category !== category) return false;
  if (q === "") return true;
  const haystack = [meta.id, meta.titleKey, meta.descKey, meta.category].join(" ").toLowerCase();
  return haystack.includes(q);
}

export function GamesHome(props: GamesHomeProps): ReactNode {
  const { snapshot, builtin, importing, t, actions } = props;
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<GameMeta["category"] | "all">("all");

  const q = query.trim().toLowerCase();
  const visibleBuiltin = useMemo(
    () =>
      builtin.filter((entry) => {
        const meta = entry.meta;
        if (category !== "all" && meta.category !== category) return false;
        if (q === "") return true;
        const title = t(meta.titleKey).toLowerCase();
        const desc = t(meta.descKey).toLowerCase();
        return matches(meta, q, category) || title.includes(q) || desc.includes(q);
      }),
    [builtin, category, q, t]
  );

  const totalCount = builtin.length + snapshot.userGames.length;

  return (
    <section className={css.root} data-testid="panel-games" data-panel-id="games">
      <header className={css.header}>
        <div className={css.headerText}>
          <h1 className={css.title}>{t("games.title")}</h1>
          <p className={css.subtitle}>
            {t("games.subtitle")} · {t("games.panel.count", { n: totalCount })}
          </p>
        </div>
        <div className={css.headerActions}>
          <label className={css.windowMode}>
            <span className={css.srOnly}>{t("games.windowMode")}</span>
            <select
              aria-label={t("games.windowMode")}
              data-testid="games-window-mode"
              className={css.select}
              value={snapshot.windowMode}
              onChange={(e) => {
                actions.setWindowMode(e.target.value === "window" ? "window" : "inline");
              }}
            >
              <option value="inline">{t("games.windowMode.inline")}</option>
              <option value="window">{t("games.windowMode.window")}</option>
            </select>
          </label>
          <Button
            variant="primary"
            size="sm"
            data-testid="games-import"
            disabled={importing}
            icon={<Upload size={14} aria-hidden="true" />}
            onClick={actions.importGame}
          >
            {t("games.panel.import")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            data-testid="games-refresh"
            disabled={snapshot.scanning}
            icon={<RefreshCw size={14} aria-hidden="true" />}
            onClick={actions.refresh}
          >
            {t("games.refresh")}
          </Button>
        </div>
      </header>

      {snapshot.degraded && (
        <div className={css.degraded} role="status" data-testid="games-degraded">
          <span>{t("games.panel.degraded")}</span>
          <Button variant="outline" size="sm" data-testid="games-retry" onClick={actions.retry}>
            {t("games.panel.retry")}
          </Button>
        </div>
      )}

      <div className={css.toolbar}>
        <SearchField
          className={css.search}
          placeholder={t("games.panel.searchPlaceholder")}
          value={query}
          onChange={setQuery}
          onClear={() => {
            setQuery("");
          }}
          clearLabel={t("games.action.cancel")}
          aria-label={t("games.panel.searchPlaceholder")}
        />
        <div className={css.filters} role="group" aria-label={t("games.panel.allCategories")}>
          <button
            type="button"
            className={css.filter}
            data-active={category === "all" ? "true" : "false"}
            data-testid="games-filter-all"
            onClick={() => {
              setCategory("all");
            }}
          >
            {t("games.panel.allCategories")}
          </button>
          {CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              className={css.filter}
              data-active={category === c ? "true" : "false"}
              data-testid={`games-filter-${c}`}
              onClick={() => {
                setCategory(c);
              }}
            >
              {t(`games.panel.category.${c}`)}
            </button>
          ))}
        </div>
      </div>

      {!snapshot.loaded ? (
        <LoadingState label={t("games.panel.loading")} testId="games-loading" />
      ) : visibleBuiltin.length === 0 ? (
        <EmptyState
          title={t("games.panel.noMatch")}
          description={t("games.panel.noMatchDesc")}
          testId="games-no-match"
        />
      ) : (
        <ul className={css.grid} data-testid="games-grid">
          {visibleBuiltin.map((entry) => {
            const meta = entry.meta;
            const title = t(meta.titleKey);
            const record = snapshot.scores[meta.id];
            const best = record?.best ?? 0;
            return (
              <li key={meta.id} className={css.card} data-testid={`game-card-${meta.id}`}>
                <div className={css.cardHead}>
                  <h3 className={css.cardTitle}>{title}</h3>
                  <Tag tone="neutral">{t(`games.panel.category.${meta.category}`)}</Tag>
                </div>
                <p className={css.cardDesc}>{t(meta.descKey)}</p>
                <div className={css.cardFoot}>
                  <span className={css.cardBest} data-testid={`game-best-${meta.id}`}>
                    {meta.hasScore
                      ? best > 0
                        ? t("games.panel.currentRecord", { best, plays: record?.plays ?? 0 })
                        : t("games.panel.neverPlayed")
                      : ""}
                  </span>
                  <Button
                    variant="primary"
                    size="sm"
                    data-testid={`game-play-${meta.id}`}
                    aria-label={t("games.panel.playAria", { name: title })}
                    icon={<Plus size={14} aria-hidden="true" />}
                    onClick={() => {
                      actions.play(entry);
                    }}
                  >
                    {t("games.start")}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <section className={css.userSection} data-testid="games-user-section">
        <h2 className={css.sectionTitle}>
          {t("games.panel.userSection")}
          {snapshot.userGames.length > 0 && (
            <span className={css.sectionCount}>
              {t("games.panel.userCount", { n: snapshot.userGames.length })}
            </span>
          )}
        </h2>
        {snapshot.userGames.length === 0 ? (
          <p className={css.userEmpty} data-testid="games-user-empty">
            {t("games.userEmpty")}
          </p>
        ) : (
          <ul className={css.userList}>
            {snapshot.userGames.map((game) => {
              const id = game.meta.id;
              const name = game.meta.titleKey;
              const desc = game.meta.descKey;
              return (
                <li key={id} className={css.userRow} data-testid={`user-game-${id}`}>
                  <div className={css.userInfo}>
                    <div className={css.userNameRow}>
                      <span className={css.userName}>{name}</span>
                      <Tag tone="info">{t("games.userBadge")}</Tag>
                    </div>
                    {desc !== "" && <p className={css.userDesc}>{desc}</p>}
                  </div>
                  <Button
                    variant="primary"
                    size="sm"
                    data-testid={`user-game-play-${id}`}
                    onClick={() => {
                      actions.play({ meta: game.meta, user: game });
                    }}
                  >
                    {t("games.start")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    data-testid={`user-game-export-${id}`}
                    aria-label={t("games.panel.exportAria", { name })}
                    icon={<Download size={14} aria-hidden="true" />}
                    onClick={() => {
                      actions.exportGame(id);
                    }}
                  >
                    {t("games.panel.export")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    data-testid={`user-game-delete-${id}`}
                    aria-label={t("games.panel.deleteAria", { name })}
                    onClick={() => {
                      actions.removeUserGame(id, name);
                    }}
                  >
                    {t("games.delete")}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        {snapshot.userErrors.length > 0 && (
          <div className={css.userErrors} role="alert" data-testid="games-user-errors">
            <p className={css.userErrorsTitle}>{t("games.scanErrors")}</p>
            <ul className={css.userErrorsList}>
              {snapshot.userErrors.map((message, index) => (
                <li key={index}>{message}</li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </section>
  );
}

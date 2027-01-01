// panels/plugins/LegacyTab.tsx — 「旧格式」页签：三套旧格式的导入导出 / 管理。
//   · `.mychat-plugin`（v2）：导入（host.fs + lib/zip，限额 ≤5MB / ≤100 文件 / 单文件 ≤2MB）→ 落盘 `<filesRoot>/plugins/<id>/`；
//     导出到 `<filesRoot>/exports/<id>-<version>.mychat-plugin`；删除（移除目录）。
//   · `.mychat-game`：导入前校验 → 可玩（应用内 `#/games?play=<id>` / 独立窗口 `game-<id>` @1024×768）；导出 / 删除。
//   · legacy v1 声明式聊天插件：8 内置（映射到新内核能力，解释器运行）/ 粘贴 JSON 导入 / 移除。

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Button, Switch, Tag } from "@/ui/primitives";
import { LoadingState } from "@/ui/kit";
import type { PanelHostApi } from "@/host/types";
import type { KernelClient } from "@/kernel/types";
import type { PluginAuditTrail } from "@/plugins/v3/audit";
import { BUILTIN_GAMES } from "@/games/builtin";
import type { UserGameEntry } from "@/games/types";
import { exportUserPluginArchive, importUserPluginArchive } from "@/plugins/v2/archive";
import { V2PluginHost } from "@/plugins/v2/runtime";
import type { V2PluginRecord } from "@/plugins/v2/types";
import {
  exportGameArchiveFile,
  gamePlayHash,
  gameStandaloneWindowOptions,
  importGameArchive,
  listUserGames,
  removeUserGameDir,
} from "@/plugins/game/compat";
import type { LegacyPluginHost } from "@/legacy-plugins/pipeline";
import type { ChatPlugin, SlashCommandInfo } from "@/legacy-plugins/types";
import * as api from "./api";
import { createLegacyHost, createV2Host } from "./runtime";
import type { PluginsT } from "./i18n";
import css from "./plugins.module.css";

export interface LegacyTabProps {
  kernel: KernelClient;
  host: PanelHostApi;
  t: PluginsT;
  audit: PluginAuditTrail;
  navigate: (hash: string) => void;
}

type Notice = { kind: "ok" | "error" | "info"; text: string } | null;

const GAME_BUILTIN_IDS: readonly string[] = BUILTIN_GAMES.map((g) => g.meta.id);
const ARCHIVE_FILTERS = [{ name: "mychat-plugin", extensions: ["mychat-plugin", "zip"] }];
const GAME_FILTERS = [{ name: "mychat-game", extensions: ["mychat-game", "zip"] }];

export function LegacyTab({ kernel, host, t, audit, navigate }: LegacyTabProps): ReactNode {
  const [filesRoot, setFilesRoot] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [v2Records, setV2Records] = useState<V2PluginRecord[]>([]);
  const [v2Errors, setV2Errors] = useState<string[]>([]);
  const [games, setGames] = useState<UserGameEntry[]>([]);
  const [gameErrors, setGameErrors] = useState<string[]>([]);
  const [v2Host, setV2Host] = useState<V2PluginHost | null>(null);
  const [legacy, setLegacy] = useState<LegacyPluginHost>(() => createLegacyHost({ kernel, host }));
  const [legacyList, setLegacyList] = useState<ChatPlugin[]>(() => legacy.list());
  const [legacySlash, setLegacySlash] = useState<SlashCommandInfo[]>(() => legacy.slashCommands());
  const [declarativeText, setDeclarativeText] = useState("");

  const refreshLegacy = useCallback(
    (next?: LegacyPluginHost): void => {
      const target = next ?? legacy;
      if (next !== undefined) setLegacy(next);
      setLegacyList(target.list());
      setLegacySlash(target.slashCommands());
    },
    [legacy]
  );

  const refreshGames = useCallback(
    async (root: string): Promise<void> => {
      const res = await listUserGames(host.fs, root, GAME_BUILTIN_IDS);
      setGames(res.games);
      setGameErrors(res.errors);
    },
    [host]
  );

  const refreshV2 = useCallback(async (v2: V2PluginHost): Promise<void> => {
    await v2.scan();
    setV2Records(v2.list());
    setV2Errors(v2.lastScanErrors());
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const root = (await host.fs.filesRoot()).replace(/[\\/]+$/, "");
        if (!alive) return;
        setFilesRoot(root);
        const v2 = createV2Host({ kernel, host, filesRoot: root, audit });
        setV2Host(v2);
        await refreshV2(v2);
        if (alive) await refreshGames(root);
      } catch (err) {
        if (alive) setGameErrors([api.describeError(err)]);
      }
    })();
    return () => {
      alive = false;
    };
  }, [host, kernel, audit, refreshV2, refreshGames]);

  const runAction = useCallback(
    async (fn: () => Promise<void>): Promise<void> => {
      setBusy(true);
      try {
        await fn();
      } catch (err) {
        setNotice({
          kind: "error",
          text: t("panel.plugins.actionFailed", { message: api.describeError(err) }),
        });
      } finally {
        setBusy(false);
      }
    },
    [t]
  );

  // ── v2 .mychat-plugin ──
  const handleImportV2 = (): void => {
    void runAction(async () => {
      if (filesRoot === null) throw new Error(t("panel.plugins.kernelUnavailable"));
      const path = await host.dialog.openFile({ filters: ARCHIVE_FILTERS });
      if (path === "") return;
      const existing = v2Records;
      const res = await importUserPluginArchive(host.fs, filesRoot, path, {
        existingPluginIds: existing.map((r) => r.manifest.id),
        existingPanelIds: existing.map((r) => r.manifest.panel?.id ?? r.manifest.id),
      });
      if (!res.ok) {
        setNotice({ kind: "error", text: res.error });
        return;
      }
      if (v2Host !== null) await refreshV2(v2Host);
      setNotice({
        kind: "ok",
        text: t("panel.plugins.legacy.importedV2", { name: res.manifest.name }),
      });
    });
  };

  const handleExportV2 = (record: V2PluginRecord): void => {
    void runAction(async () => {
      if (filesRoot === null) throw new Error(t("panel.plugins.kernelUnavailable"));
      const res = await exportUserPluginArchive(host.fs, filesRoot, {
        id: record.manifest.id,
        version: record.manifest.version,
        source: "user",
      });
      if (!res.ok) {
        setNotice({ kind: "error", text: res.error });
        return;
      }
      setNotice({ kind: "ok", text: t("panel.plugins.legacy.exported", { path: res.path }) });
    });
  };

  const handleDeleteV2 = (record: V2PluginRecord): void => {
    void runAction(async () => {
      await host.fs.remove(record.dir);
      if (v2Host !== null) await refreshV2(v2Host);
      setNotice({
        kind: "ok",
        text: t("panel.plugins.legacy.deletedV2", { name: record.manifest.name }),
      });
    });
  };

  // ── .mychat-game ──
  const handleImportGame = (): void => {
    void runAction(async () => {
      if (filesRoot === null) throw new Error(t("panel.plugins.kernelUnavailable"));
      const path = await host.dialog.openFile({ filters: GAME_FILTERS });
      if (path === "") return;
      const res = await importGameArchive(host.fs, filesRoot, path, GAME_BUILTIN_IDS);
      if (!res.ok) {
        setNotice({ kind: "error", text: res.error });
        return;
      }
      await refreshGames(filesRoot);
      setNotice({ kind: "ok", text: t("panel.plugins.legacy.importedGame", { name: res.id }) });
    });
  };

  const handleExportGame = (game: UserGameEntry): void => {
    void runAction(async () => {
      if (filesRoot === null) throw new Error(t("panel.plugins.kernelUnavailable"));
      const res = await exportGameArchiveFile(host.fs, filesRoot, game.meta.id);
      if (!res.ok) {
        setNotice({ kind: "error", text: res.error });
        return;
      }
      setNotice({ kind: "ok", text: t("panel.plugins.legacy.exported", { path: res.path }) });
    });
  };

  const handleRemoveGame = (game: UserGameEntry): void => {
    void runAction(async () => {
      if (filesRoot === null) throw new Error(t("panel.plugins.kernelUnavailable"));
      const res = await removeUserGameDir(host.fs, filesRoot, game.meta.id);
      if (!res.ok) {
        setNotice({ kind: "error", text: res.error });
        return;
      }
      await refreshGames(filesRoot);
      setNotice({
        kind: "ok",
        text: t("panel.plugins.legacy.gameRemoved", { name: game.meta.titleKey }),
      });
    });
  };

  const handlePlayWindow = (game: UserGameEntry): void => {
    void runAction(async () => {
      await host.window.openSecondary(
        gameStandaloneWindowOptions(game.meta.id, game.meta.titleKey)
      );
    });
  };

  // ── legacy v1 ──
  const handleToggleLegacy = (id: string, next: boolean): void => {
    legacy.setEnabled(id, next);
    refreshLegacy();
  };

  const handleInstallDeclarative = (): void => {
    const res = legacy.installDeclarative(declarativeText);
    if (!res.ok) {
      setNotice({
        kind: "error",
        text: t("panel.plugins.legacy.v1InstallFailed", { message: res.errors.join("；") }),
      });
      return;
    }
    setDeclarativeText("");
    refreshLegacy();
    const installed = legacy.get(res.id);
    setNotice({
      kind: "ok",
      text: t("panel.plugins.legacy.v1Installed", { name: installed?.manifest.name ?? res.id }),
    });
  };

  const handleRemoveDeclarative = (id: string): void => {
    if (legacy.removeDeclarative(id)) {
      refreshLegacy();
      setNotice({ kind: "ok", text: t("panel.plugins.legacy.deletedV2", { name: id }) });
    }
  };

  const slashByPlugin = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const cmd of legacySlash) {
      const plugin = legacyList.find((p) => p.manifest.name === cmd.plugin);
      const key = plugin?.manifest.id ?? cmd.plugin;
      const list = map[key] ?? (map[key] = []);
      list.push(cmd.usage);
    }
    return map;
  }, [legacySlash, legacyList]);

  if (filesRoot === null && v2Errors.length === 0 && gameErrors.length === 0) {
    return <LoadingState label={t("panel.plugins.loading")} testId="plugins-legacy-loading" />;
  }

  return (
    <div className={css.tabBody} data-testid="plugins-legacy">
      {notice !== null && (
        <div
          className={css.notice}
          data-kind={notice.kind}
          role="status"
          data-testid="plugins-legacy-notice"
        >
          <span>{notice.text}</span>
          <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
            {t("panel.plugins.close")}
          </Button>
        </div>
      )}

      {/* ── v2 .mychat-plugin ── */}
      <section className={css.section} data-testid="plugins-legacy-v2">
        <h3 className={css.sectionTitle}>{t("panel.plugins.legacy.sectionV2")}</h3>
        <p className={css.hint}>{t("panel.plugins.legacy.v2Hint")}</p>
        <div className={css.toolbar}>
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={handleImportV2}
            data-testid="plugins-legacy-import-v2"
          >
            {t("panel.plugins.legacy.importV2")}
          </Button>
        </div>
        {v2Errors.length > 0 && (
          <div className={css.notice} data-kind="error" data-testid="plugins-legacy-v2-errors">
            <span>
              {t("panel.plugins.installed.v2ScanErrors")}：{v2Errors.join("；")}
            </span>
          </div>
        )}
        {v2Records.length === 0 ? (
          <p className={css.hint} data-testid="plugins-legacy-v2-empty">
            {t("panel.plugins.legacy.v2Empty")}
          </p>
        ) : (
          <ul className={css.list}>
            {v2Records.map((record) => (
              <li
                key={record.manifest.id}
                className={css.row}
                data-testid={`plugins-legacy-v2-row-${record.manifest.id}`}
              >
                <div className={css.rowMain}>
                  <div className={css.rowTitle}>
                    <strong>{record.manifest.name}</strong>
                    <Tag tone="neutral">{t("panel.plugins.installed.format.v2")}</Tag>
                    <span className={css.muted}>{record.manifest.version}</span>
                  </div>
                  <div className={css.rowMeta}>
                    <code className={css.code}>{record.manifest.id}</code>
                    {v2Host?.isEnabled(record.manifest.id) === true && (
                      <Tag tone="success">{t("panel.plugins.installed.legacyEnabled")}</Tag>
                    )}
                  </div>
                </div>
                <div className={css.rowActions}>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => handleExportV2(record)}
                    data-testid={`plugins-legacy-export-v2-${record.manifest.id}`}
                  >
                    {t("panel.plugins.legacy.export")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => handleDeleteV2(record)}
                    data-testid={`plugins-legacy-delete-v2-${record.manifest.id}`}
                  >
                    {t("panel.plugins.legacy.delete")}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ── .mychat-game ── */}
      <section className={css.section} data-testid="plugins-legacy-game">
        <h3 className={css.sectionTitle}>{t("panel.plugins.legacy.sectionGame")}</h3>
        <p className={css.hint}>{t("panel.plugins.legacy.gameHint")}</p>
        <div className={css.toolbar}>
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={handleImportGame}
            data-testid="plugins-legacy-import-game"
          >
            {t("panel.plugins.legacy.importGame")}
          </Button>
        </div>
        {gameErrors.length > 0 && (
          <div className={css.notice} data-kind="error" data-testid="plugins-legacy-game-errors">
            <span>{gameErrors.join("；")}</span>
          </div>
        )}
        {games.length === 0 ? (
          <p className={css.hint} data-testid="plugins-legacy-game-empty">
            {t("panel.plugins.legacy.gameEmpty")}
          </p>
        ) : (
          <ul className={css.list}>
            {games.map((game) => (
              <li
                key={game.meta.id}
                className={css.row}
                data-testid={`plugins-legacy-game-row-${game.meta.id}`}
              >
                <div className={css.rowMain}>
                  <div className={css.rowTitle}>
                    <strong>{game.meta.titleKey}</strong>
                    <Tag tone="info">{t("panel.plugins.installed.format.v2")}</Tag>
                    <span className={css.muted}>{game.meta.category}</span>
                    {game.meta.hasScore && <Tag tone="neutral">score</Tag>}
                    {game.meta.hasSave && <Tag tone="neutral">save</Tag>}
                  </div>
                  <div className={css.rowMeta}>
                    <code className={css.code}>{game.meta.id}</code>
                    {game.meta.descKey !== "" && (
                      <span className={css.muted}>{game.meta.descKey}</span>
                    )}
                  </div>
                </div>
                <div className={css.rowActions}>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={busy}
                    onClick={() => navigate(gamePlayHash(game.meta.id))}
                    data-testid={`plugins-legacy-play-${game.meta.id}`}
                  >
                    {t("panel.plugins.legacy.play")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => handlePlayWindow(game)}
                    data-testid={`plugins-legacy-play-window-${game.meta.id}`}
                  >
                    {t("panel.plugins.legacy.playWindow")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => handleExportGame(game)}
                    data-testid={`plugins-legacy-export-game-${game.meta.id}`}
                  >
                    {t("panel.plugins.legacy.exportGame")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => handleRemoveGame(game)}
                    data-testid={`plugins-legacy-remove-game-${game.meta.id}`}
                  >
                    {t("panel.plugins.legacy.removeGame")}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ── legacy v1 声明式 ── */}
      <section className={css.section} data-testid="plugins-legacy-v1">
        <h3 className={css.sectionTitle}>{t("panel.plugins.legacy.sectionV1")}</h3>
        <p className={css.hint}>{t("panel.plugins.legacy.v1Hint")}</p>
        <div className={css.formColumn}>
          <textarea
            className={css.textarea}
            rows={4}
            value={declarativeText}
            placeholder={t("panel.plugins.legacy.v1ImportPlaceholder")}
            onChange={(ev) => setDeclarativeText(ev.target.value)}
            aria-label={t("panel.plugins.legacy.v1ImportPlaceholder")}
            data-testid="plugins-legacy-v1-text"
          />
          <div className={css.toolbar}>
            <Button
              variant="primary"
              size="sm"
              disabled={declarativeText.trim() === ""}
              onClick={handleInstallDeclarative}
              data-testid="plugins-legacy-v1-install"
            >
              {t("panel.plugins.legacy.v1Install")}
            </Button>
          </div>
        </div>
        <ul className={css.list}>
          {legacyList.map((plugin) => {
            const commands = slashByPlugin[plugin.manifest.id] ?? [];
            return (
              <li
                key={plugin.manifest.id}
                className={css.row}
                data-testid={`plugins-legacy-v1-row-${plugin.manifest.id}`}
              >
                <div className={css.rowMain}>
                  <div className={css.rowTitle}>
                    <strong>{plugin.manifest.name}</strong>
                    <Tag tone={plugin.source === "builtin" ? "outline" : "info"}>
                      {plugin.source === "builtin"
                        ? t("panel.plugins.legacy.v1BuiltinTag")
                        : t("panel.plugins.legacy.v1InstalledTag")}
                    </Tag>
                    <span className={css.muted}>{plugin.manifest.version}</span>
                  </div>
                  <div className={css.rowMeta}>
                    <code className={css.code}>{plugin.manifest.id}</code>
                    <span className={css.muted}>{plugin.manifest.description}</span>
                  </div>
                  <p
                    className={css.desc}
                    data-testid={`plugins-legacy-v1-commands-${plugin.manifest.id}`}
                  >
                    {commands.length === 0
                      ? t("panel.plugins.legacy.v1NoCommands")
                      : t("panel.plugins.legacy.v1Commands", { list: commands.join(" ") })}
                  </p>
                </div>
                <div className={css.rowActions}>
                  <Switch
                    checked={plugin.enabled}
                    label={t("panel.plugins.installed.enable")}
                    onChange={(next) => handleToggleLegacy(plugin.manifest.id, next)}
                  />
                  {plugin.source === "installed" && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleRemoveDeclarative(plugin.manifest.id)}
                      data-testid={`plugins-legacy-v1-remove-${plugin.manifest.id}`}
                    >
                      {t("panel.plugins.legacy.v1Remove")}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

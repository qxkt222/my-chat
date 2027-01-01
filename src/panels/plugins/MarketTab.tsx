// panels/plugins/MarketTab.tsx — 「市场」页签：`market` ns（docs/plugin-market-contract.md）。
// 索引源管理（url / 本地文件）、browse 搜索/刷新、安装/更新/卸载（含 Host 半二次确认）、检查更新。
// 无内置官方源：没有索引源时 `browse` 零网络请求，只显示空态与「添加索引源」。

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Button, Input, Switch, Tag } from "@/ui/primitives";
import { EmptyState, ErrorState, LoadingState } from "@/ui/kit";
import type { PanelHostApi } from "@/host/types";
import type { KernelClient } from "@/kernel/types";
import { describePermissionRisks } from "@/plugins/v3/permissions";
import * as api from "./api";
import { PermissionDialog } from "./PermissionDialog";
import type { PluginsT } from "./i18n";
import css from "./plugins.module.css";

export interface MarketTabProps {
  kernel: KernelClient;
  host: PanelHostApi;
  t: PluginsT;
}

type Notice = { kind: "ok" | "error" | "info"; text: string } | null;

interface PendingMarketAction {
  mode: "install" | "update";
  inspect: api.InspectResult;
  sourceLabel: string;
  input: api.MarketInstallInput;
}

/** 市场索引条目 + 选中版本 → PermissionDialog 所需的 InspectResult 形状（权限/风险来自索引声明）。 */
export function marketItemToInspect(
  item: api.MarketItem,
  version: api.MarketVersionView
): api.InspectResult {
  const risks = describePermissionRisks({
    permissions: version.permissions,
    host: version.host ? { permissions: [] } : null,
  });
  return {
    id: item.id,
    name: item.name,
    version: version.version,
    description: item.description,
    author: item.author,
    engines: { mychat: "" },
    engineSatisfied: version.engineCompatible,
    engineMessage: version.unsupportedReason,
    permissions: version.permissions,
    risks,
    hasUi: false,
    uiEntry: null,
    host: version.host
      ? { present: true, permissions: [], rows: [], packageName: "", hostVersion: "" }
      : null,
    sha256: version.sha256,
    sizeBytes: version.sizeBytes ?? 0,
    extractedBytes: 0,
    fileCount: 0,
  };
}

function pickInstallVersion(item: api.MarketItem): api.MarketVersionView | null {
  for (const v of item.versions) {
    if (v.version === item.latestInstallableVersion) return v;
  }
  for (const v of item.versions) {
    if (v.installable && v.engineCompatible) return v;
  }
  return null;
}

const SOURCE_URL_RE = /^https?:\/\//i;

export function MarketTab({ kernel, t }: MarketTabProps): ReactNode {
  const [sources, setSources] = useState<api.MarketSource[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState("");
  const [items, setItems] = useState<api.MarketItem[]>([]);
  const [browseErrors, setBrowseErrors] = useState<api.MarketBrowseIssue[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [sourceInput, setSourceInput] = useState("");
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<PendingMarketAction | null>(null);
  const [updates, setUpdates] = useState<Record<string, string>>({});
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let stale = false;
    const run = (): void => {
      api.browseMarket(kernel, { refresh: true }).then(
        (res) => {
          if (stale) return;
          setItems(res.items);
          setBrowseErrors(res.errors);
          setWarnings(res.warnings);
          setStatus("ready");
        },
        (err: unknown) => {
          if (stale) return;
          setLoadError(api.describeError(err));
          setStatus("error");
        }
      );
    };
    api.listMarketSources(kernel).then(
      (list) => {
        if (stale) return;
        setSources(list);
        run();
      },
      (err: unknown) => {
        if (stale) return;
        setLoadError(api.describeError(err));
        setStatus("error");
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, nonce]);

  const refetch = useCallback((): void => {
    setNonce((n) => n + 1);
  }, []);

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

  const handleAddSource = (): void => {
    const raw = sourceInput.trim();
    if (raw === "") return;
    void runAction(async () => {
      const input = SOURCE_URL_RE.test(raw) ? { url: raw } : { path: raw };
      await api.addMarketSource(kernel, input);
      setSourceInput("");
      setNotice(null);
      refetch();
    });
  };

  const handleRemoveSource = (id: string): void => {
    void runAction(async () => {
      await api.removeMarketSource(kernel, id);
      refetch();
    });
  };

  const handleToggleSource = (source: api.MarketSource, next: boolean): void => {
    void runAction(async () => {
      await api.setMarketSourceEnabled(kernel, source.id, next);
      refetch();
    });
  };

  const handleSearch = (): void => {
    void runAction(async () => {
      const q = query.trim();
      const res = await api.browseMarket(
        kernel,
        q === "" ? { refresh: true } : { q, refresh: true }
      );
      setItems(res.items);
      setBrowseErrors(res.errors);
      setWarnings(res.warnings);
    });
  };

  const handleCheckUpdates = (): void => {
    void runAction(async () => {
      const res = await api.checkMarketUpdates(kernel);
      const map: Record<string, string> = {};
      for (const u of res.updates) map[u.id] = u.latestVersion;
      setUpdates(map);
      setNotice({
        kind: res.updates.length > 0 ? "ok" : "info",
        text:
          res.updates.length > 0
            ? t("panel.plugins.market.updatesFound", { n: res.updates.length })
            : t("panel.plugins.market.noUpdates"),
      });
    });
  };

  const openInstall = (item: api.MarketItem): void => {
    const version = pickInstallVersion(item);
    if (version === null) {
      setNotice({ kind: "error", text: t("panel.plugins.market.noVersion") });
      return;
    }
    setDialog({
      mode: "install",
      inspect: marketItemToInspect(item, version),
      sourceLabel: `${item.sourceTitle || item.sourceId}`,
      input: { id: item.id, version: version.version, sourceId: item.sourceId },
    });
  };

  const openUpdate = (item: api.MarketItem): void => {
    const version = pickInstallVersion(item);
    if (version === null) {
      setNotice({ kind: "error", text: t("panel.plugins.market.noVersion") });
      return;
    }
    setDialog({
      mode: "update",
      inspect: marketItemToInspect(item, version),
      sourceLabel: `${item.sourceTitle || item.sourceId}`,
      input: { id: item.id, version: version.version, sourceId: item.sourceId },
    });
  };

  const handleConfirm = (opts: { confirmHost: boolean }): void => {
    const pending = dialog;
    if (pending === null) return;
    void runAction(async () => {
      const input: api.MarketInstallInput = { ...pending.input, confirmHost: opts.confirmHost };
      if (pending.mode === "install") await api.installFromMarket(kernel, input);
      else await api.updateFromMarket(kernel, input);
      setDialog(null);
      setNotice({
        kind: "ok",
        text:
          pending.mode === "install"
            ? t("panel.plugins.market.installedToast", { name: pending.inspect.name })
            : t("panel.plugins.market.updatedToast", {
                name: pending.inspect.name,
                version: pending.inspect.version,
              }),
      });
      refetch();
    });
  };

  const handleUninstall = (item: api.MarketItem): void => {
    void runAction(async () => {
      await api.uninstallFromMarket(kernel, { id: item.id });
      setNotice({
        kind: "ok",
        text: t("panel.plugins.market.installedUninstall", { name: item.name }),
      });
      refetch();
    });
  };

  const visibleItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === "") return items;
    return items.filter((item) =>
      [item.id, item.name, item.description, item.author, ...item.tags].some((v) =>
        v.toLowerCase().includes(q)
      )
    );
  }, [items, query]);

  if (status === "loading") {
    return <LoadingState label={t("panel.plugins.loading")} testId="plugins-market-loading" />;
  }
  if (status === "error") {
    return (
      <ErrorState
        title={t("panel.plugins.loadFailed")}
        message={loadError}
        testId="plugins-market-error"
        actions={
          <Button variant="outline" size="sm" onClick={refetch} data-testid="plugins-market-retry">
            {t("panel.plugins.retry")}
          </Button>
        }
      />
    );
  }

  return (
    <div className={css.tabBody} data-testid="plugins-market">
      <section className={css.section} data-testid="plugins-market-sources">
        <h3 className={css.sectionTitle}>{t("panel.plugins.market.sources")}</h3>
        <div className={css.toolbar}>
          <Input
            className={css.growInput ?? ""}
            value={sourceInput}
            placeholder={t("panel.plugins.market.addSourcePlaceholder")}
            onChange={(ev) => setSourceInput(ev.target.value)}
            aria-label={t("panel.plugins.market.addSourcePlaceholder")}
            data-testid="plugins-market-source-input"
          />
          <Button
            variant="primary"
            size="sm"
            disabled={busy || sourceInput.trim() === ""}
            onClick={handleAddSource}
            data-testid="plugins-market-source-add"
          >
            {t("panel.plugins.market.add")}
          </Button>
        </div>
        {sources.length === 0 ? (
          <div className={css.emptyBox} data-testid="plugins-market-sources-empty">
            <strong>{t("panel.plugins.market.noSources")}</strong>
            <p className={css.hint}>{t("panel.plugins.market.noSourcesHint")}</p>
          </div>
        ) : (
          <ul className={css.list}>
            {sources.map((source) => (
              <li
                key={source.id}
                className={css.row}
                data-testid={`plugins-market-source-${source.id}`}
              >
                <div className={css.rowMain}>
                  <div className={css.rowTitle}>
                    <strong>{source.title}</strong>
                    <Tag tone="info">
                      {source.kind === "local"
                        ? t("panel.plugins.market.source.local")
                        : t("panel.plugins.market.source.url")}
                    </Tag>
                    {source.lastError !== null && (
                      <Tag tone="danger">{t("panel.plugins.market.sourceErrors")}</Tag>
                    )}
                  </div>
                  <div className={css.rowMeta}>
                    <code className={css.code}>
                      {source.kind === "local" ? source.path : source.url}
                    </code>
                    {source.lastError !== null && (
                      <span className={css.errorText}>
                        {t("panel.plugins.market.source.error", { message: source.lastError })}
                      </span>
                    )}
                  </div>
                </div>
                <div className={css.rowActions}>
                  <Switch
                    checked={source.enabled}
                    disabled={busy}
                    label={t("panel.plugins.installed.enable")}
                    onChange={(next) => handleToggleSource(source, next)}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => handleRemoveSource(source.id)}
                    data-testid={`plugins-market-source-remove-${source.id}`}
                  >
                    {t("panel.plugins.market.source.remove")}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className={css.toolbar}>
        <Input
          className={css.growInput ?? ""}
          value={query}
          placeholder={t("panel.plugins.market.searchPlaceholder")}
          onChange={(ev) => setQuery(ev.target.value)}
          onKeyDown={(ev) => {
            if (ev.key === "Enter") handleSearch();
          }}
          aria-label={t("panel.plugins.market.searchPlaceholder")}
          data-testid="plugins-market-search"
        />
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={handleSearch}
          data-testid="plugins-market-refresh"
        >
          {t("panel.plugins.market.refresh")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={handleCheckUpdates}
          data-testid="plugins-market-check-updates"
        >
          {t("panel.plugins.market.checkUpdates")}
        </Button>
        <span className={css.count}>
          {t("panel.plugins.market.count", { n: visibleItems.length })}
        </span>
      </div>

      {notice !== null && (
        <div
          className={css.notice}
          data-kind={notice.kind}
          role="status"
          data-testid="plugins-market-notice"
        >
          <span>{notice.text}</span>
          <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
            {t("panel.plugins.close")}
          </Button>
        </div>
      )}

      {browseErrors.length > 0 && (
        <div className={css.notice} data-kind="error" data-testid="plugins-market-errors">
          <span>
            {t("panel.plugins.market.sourceErrors")}：
            {browseErrors.map((e) => `${e.sourceId}: ${e.message}`).join("；")}
          </span>
        </div>
      )}
      {warnings.length > 0 && (
        <p className={css.hint} data-testid="plugins-market-warnings">
          {warnings.join("；")}
        </p>
      )}

      {sources.length === 0 && (
        <p className={css.hint}>{t("panel.plugins.market.noSourcesHint")}</p>
      )}
      {visibleItems.length === 0 ? (
        <EmptyState
          title={
            query.trim() === ""
              ? t("panel.plugins.market.empty")
              : t("panel.plugins.market.noMatch")
          }
          testId="plugins-market-empty"
        />
      ) : (
        <ul className={css.cardGrid} data-testid="plugins-market-items">
          {visibleItems.map((item) => {
            const updateVersion =
              updates[item.id] ?? (item.updateAvailable ? item.latestInstallableVersion : null);
            return (
              <li key={item.id} className={css.card} data-testid={`plugins-market-item-${item.id}`}>
                <div className={css.rowTitle}>
                  <strong>{item.name}</strong>
                  <Tag tone="info">
                    {t("panel.plugins.market.version", { version: item.latestVersion })}
                  </Tag>
                  {item.host && <Tag tone="danger">{t("panel.plugins.market.hostBadge")}</Tag>}
                  {item.badges.map((b) => (
                    <Tag key={b} tone="neutral">
                      {b}
                    </Tag>
                  ))}
                </div>
                <div className={css.rowMeta}>
                  <code className={css.code}>{item.id}</code>
                  {item.author !== "" && <span className={css.muted}>{item.author}</span>}
                  <span className={css.muted}>
                    {t("panel.plugins.market.sourceLabel", {
                      source: item.sourceTitle || item.sourceId,
                    })}
                  </span>
                </div>
                {item.description !== "" && <p className={css.desc}>{item.description}</p>}
                <div className={css.permLine}>
                  <span className={css.muted}>{t("panel.plugins.installed.permissions")}：</span>
                  {item.permissions.length === 0 ? (
                    <span className={css.muted}>{t("panel.plugins.installed.noPermissions")}</span>
                  ) : (
                    item.permissions.map((p) => (
                      <code key={p} className={css.code}>
                        {p}
                      </code>
                    ))
                  )}
                </div>
                <div className={css.rowActions}>
                  {item.installedVersion === null ? (
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={() => openInstall(item)}
                      data-testid={`plugins-market-install-${item.id}`}
                    >
                      {t("panel.plugins.market.install")}
                    </Button>
                  ) : (
                    <>
                      <Tag tone="success">
                        {t("panel.plugins.market.installed", { version: item.installedVersion })}
                      </Tag>
                      {updateVersion !== null && (
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={busy}
                          onClick={() => openUpdate(item)}
                          data-testid={`plugins-market-update-${item.id}`}
                        >
                          {t("panel.plugins.market.update", { version: updateVersion })}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => handleUninstall(item)}
                        data-testid={`plugins-market-uninstall-${item.id}`}
                      >
                        {t("panel.plugins.market.uninstall")}
                      </Button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <PermissionDialog
        open={dialog !== null}
        mode={dialog?.mode ?? "install"}
        inspect={dialog?.inspect ?? null}
        sourceLabel={dialog?.sourceLabel ?? ""}
        busy={busy}
        onCancel={() => setDialog(null)}
        onConfirm={handleConfirm}
        t={t}
      />
    </div>
  );
}

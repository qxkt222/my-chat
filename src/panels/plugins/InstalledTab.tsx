// panels/plugins/InstalledTab.tsx — 「已安装」页签：v3 / v2 / legacy 三轨列表 + 启停 / 重载 / 卸载 / 更新 + 权限确认。
// 数据面：kernel `plugins` ns（listInstalled/setEnabled/setHostEnabled/uninstall/inspectZip/installFromZip/updateFromZip）、
// v2 兼容宿主（V2PluginHost：扫描 `<filesRoot>/plugins` + Blob import）、legacy v1 管线（LegacyPluginHost）。

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Checkbox, Modal, Switch, Tag } from "@/ui/primitives";
import { EmptyState, ErrorState, LoadingState } from "@/ui/kit";
import type { PanelHostApi } from "@/host/types";
import type { KernelClient } from "@/kernel/types";
import type { PluginAuditTrail } from "@/plugins/v3/audit";
import { V2PluginHost } from "@/plugins/v2/runtime";
import type { V2PluginRecord } from "@/plugins/v2/types";
import type { LegacyPluginHost } from "@/legacy-plugins/pipeline";
import type { ChatPlugin } from "@/legacy-plugins/types";
import * as api from "./api";
import { PermissionDialog } from "./PermissionDialog";
import { createLegacyHost, createV2Host, pickAndReadBase64 } from "./runtime";
import type { PluginsT } from "./i18n";
import css from "./plugins.module.css";

export interface InstalledTabProps {
  kernel: KernelClient;
  host: PanelHostApi;
  t: PluginsT;
  audit: PluginAuditTrail;
}

type Notice = { kind: "ok" | "error" | "info"; text: string } | null;

interface PendingDialog {
  mode: "install" | "update";
  inspect: api.InspectResult;
  zipBase64: string;
  sourcePath: string;
  expectedSha256: string;
}

interface PendingUninstall {
  id: string;
  name: string;
}

export function InstalledTab({ kernel, host, t, audit }: InstalledTabProps): ReactNode {
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [list, setList] = useState<api.InstalledPlugin[]>([]);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<PendingDialog | null>(null);
  const [pendingUninstall, setPendingUninstall] = useState<PendingUninstall | null>(null);
  const [purgeData, setPurgeData] = useState(false);
  const [nonce, setNonce] = useState(0);
  const seq = useRef(0);

  // ── legacy v1 管线 + v2 兼容宿主（本页签实例持有）──
  const [legacy, setLegacy] = useState<LegacyPluginHost>(() => createLegacyHost({ kernel, host }));
  const [legacyList, setLegacyList] = useState<ChatPlugin[]>(() => legacy.list());
  const [v2Host, setV2Host] = useState<V2PluginHost | null>(null);
  const [v2Records, setV2Records] = useState<V2PluginRecord[]>([]);
  const [v2Errors, setV2Errors] = useState<string[]>([]);
  const [v2Scanning, setV2Scanning] = useState(true);

  const refreshLegacy = useCallback(
    (nextHost?: LegacyPluginHost) => {
      if (nextHost !== undefined) {
        setLegacy(nextHost);
        setLegacyList(nextHost.list());
      } else {
        setLegacyList(legacy.list());
      }
    },
    [legacy]
  );

  const refreshV2 = useCallback(async (target: V2PluginHost) => {
    await target.scan();
    setV2Records(target.list());
    setV2Errors(target.lastScanErrors());
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const root = await host.fs.filesRoot();
        const v2 = createV2Host({ kernel, host, filesRoot: root, audit });
        if (!alive) return;
        setV2Host(v2);
        await refreshV2(v2);
      } catch (err) {
        if (alive) {
          setV2Errors([api.describeError(err)]);
          setV2Scanning(false);
        }
        return;
      }
      if (alive) setV2Scanning(false);
    })();
    return () => {
      alive = false;
    };
  }, [kernel, host, audit, refreshV2]);

  // ── v3 列表 ──
  useEffect(() => {
    let stale = false;
    const mine = ++seq.current;
    api.listInstalledPlugins(kernel).then(
      (res) => {
        if (stale || seq.current !== mine) return;
        setList(res);
        setStatus("ready");
        setLoadError("");
      },
      (err: unknown) => {
        if (stale || seq.current !== mine) return;
        setLoadError(api.describeError(err));
        setStatus("error");
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, nonce]);

  const reload = useCallback((): void => {
    setStatus("loading");
    setNonce((n) => n + 1);
  }, []);

  const refetch = useCallback((): void => {
    setNonce((n) => n + 1);
  }, []);

  const v3Plugins = useMemo(() => list.filter((p) => p.format === "v3"), [list]);
  const v2Plugins = useMemo(() => list.filter((p) => p.format === "v2"), [list]);

  // ── v3 操作 ──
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

  const handleToggleUi = (plugin: api.InstalledPlugin, next: boolean): void => {
    void runAction(async () => {
      await api.setPluginEnabled(kernel, plugin.id, next);
      setNotice({
        kind: "ok",
        text: t(
          next ? "panel.plugins.installed.enabledToast" : "panel.plugins.installed.disabledToast",
          { name: plugin.name }
        ),
      });
      refetch();
    });
  };

  const handleToggleHost = (plugin: api.InstalledPlugin, next: boolean): void => {
    void runAction(async () => {
      const res = await api.setPluginHostEnabled(kernel, plugin.id, next);
      const restart = res["restartRequired"] === true;
      setNotice({
        kind: "info",
        text: restart
          ? t("panel.plugins.installed.restartRequired")
          : t("panel.plugins.installed.availableSoon"),
      });
      refetch();
    });
  };

  const handleUninstallConfirm = (): void => {
    const target = pendingUninstall;
    if (target === null) return;
    setPendingUninstall(null);
    void runAction(async () => {
      await api.uninstallPlugin(kernel, target.id, { purgeData, actor: "user" });
      setNotice({
        kind: "ok",
        text: t("panel.plugins.installed.uninstalled", { name: target.name }),
      });
      setPurgeData(false);
      refetch();
    });
  };

  const openFromFile = useCallback(
    async (mode: "install" | "update"): Promise<void> => {
      setNotice(null);
      try {
        const picked = await pickAndReadBase64(host, [
          { name: t("panel.plugins.installed.installV3"), extensions: ["zip", "mychat3"] },
        ]);
        if (picked === null) return;
        setBusy(true);
        try {
          const inspect = await api.inspectPluginZip(kernel, { zipBase64: picked.base64 });
          setDialog({
            mode,
            inspect,
            zipBase64: picked.base64,
            sourcePath: picked.path,
            expectedSha256: inspect.sha256,
          });
        } finally {
          setBusy(false);
        }
      } catch (err) {
        setBusy(false);
        setNotice({
          kind: "error",
          text: t("panel.plugins.perm.inspectFailed", { message: api.describeError(err) }),
        });
      }
    },
    [host, kernel, t]
  );

  const handleConfirmDialog = (opts: { confirmHost: boolean }): void => {
    const pending = dialog;
    if (pending === null) return;
    void runAction(async () => {
      const input: api.ZipInstallInput = {
        zipBase64: pending.zipBase64,
        expectedSha256: pending.expectedSha256,
        confirmHost: opts.confirmHost,
        origin: { type: "file", ref: pending.sourcePath },
        actor: "user",
      };
      const res =
        pending.mode === "install"
          ? await api.installPluginFromZip(kernel, input)
          : await api.updatePluginFromZip(kernel, input);
      setDialog(null);
      const restart = res["restartRequired"] === true;
      const base = t(
        pending.mode === "install" ? "panel.plugins.perm.installed" : "panel.plugins.perm.updated",
        { name: pending.inspect.name, version: pending.inspect.version }
      );
      setNotice({
        kind: "ok",
        text: restart ? `${base} · ${t("panel.plugins.installed.restartRequired")}` : base,
      });
      refetch();
    });
  };

  // ── v2 操作 ──
  const handleV2Enable = (id: string): void => {
    if (v2Host === null) return;
    void (async () => {
      setBusy(true);
      const res = await v2Host.enable(id);
      setBusy(false);
      if (res.ok) {
        setNotice({
          kind: "ok",
          text: t("panel.plugins.installed.enabledToast", {
            name: res.record?.manifest.name ?? id,
          }),
        });
      } else {
        setNotice({
          kind: "error",
          text: t("panel.plugins.actionFailed", { message: res.error ?? "" }),
        });
      }
      await refreshV2(v2Host);
    })();
  };

  const handleV2Disable = (id: string): void => {
    if (v2Host === null) return;
    v2Host.disable(id);
    setNotice({ kind: "ok", text: t("panel.plugins.installed.disabledToast", { name: id }) });
    void refreshV2(v2Host);
  };

  const handleV2Reload = (): void => {
    if (v2Host === null) return;
    void (async () => {
      setV2Scanning(true);
      await refreshV2(v2Host);
      setV2Scanning(false);
    })();
  };

  // ── legacy 操作 ──
  const handleLegacyToggle = (id: string, next: boolean): void => {
    legacy.setEnabled(id, next);
    refreshLegacy();
  };

  const handleLegacyReload = (): void => {
    refreshLegacy(createLegacyHost({ kernel, host }));
    setNotice({ kind: "ok", text: t("panel.plugins.installed.reloadedLegacy") });
  };

  // ── 渲染 ──
  if (status === "loading") {
    return <LoadingState label={t("panel.plugins.loading")} testId="plugins-installed-loading" />;
  }
  if (status === "error") {
    return (
      <ErrorState
        title={t("panel.plugins.loadFailed")}
        message={loadError}
        testId="plugins-installed-error"
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={reload}
            data-testid="plugins-installed-retry"
          >
            {t("panel.plugins.retry")}
          </Button>
        }
      />
    );
  }

  // 空态：既没有内核注册表插件（v3/v2），也没有扫描到的 v2 用户插件（legacy 内置恒在，不计入）。
  const allEmpty = list.length === 0 && v2Records.length === 0;

  return (
    <div className={css.tabBody} data-testid="plugins-installed">
      <div className={css.toolbar}>
        <Button
          variant="primary"
          size="sm"
          disabled={busy}
          onClick={() => void openFromFile("install")}
          data-testid="plugins-install-v3"
        >
          {t("panel.plugins.installed.installV3")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={reload}
          data-testid="plugins-installed-refresh"
        >
          {t("panel.plugins.refresh")}
        </Button>
        <span className={css.count}>{t("panel.plugins.installed.count", { n: list.length })}</span>
      </div>

      {notice !== null && (
        <div
          className={css.notice}
          data-kind={notice.kind}
          role="status"
          data-testid="plugins-installed-notice"
        >
          <span>{notice.text}</span>
          <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
            {t("panel.plugins.close")}
          </Button>
        </div>
      )}

      {allEmpty && (
        <EmptyState
          title={t("panel.plugins.installed.empty")}
          description={t("panel.plugins.installed.emptyHint")}
          testId="plugins-installed-empty"
        />
      )}

      {/* ── v3 插件 ── */}
      <section className={css.section} data-testid="plugins-v3-section">
        <h3 className={css.sectionTitle}>{t("panel.plugins.installed.section.v3")}</h3>
        {v3Plugins.length === 0 ? (
          <p className={css.hint}>{t("panel.plugins.installed.section.v3Empty")}</p>
        ) : (
          <ul className={css.list}>
            {v3Plugins.map((plugin) => (
              <li key={plugin.id} className={css.row} data-testid={`plugins-v3-row-${plugin.id}`}>
                <div className={css.rowMain}>
                  <div className={css.rowTitle}>
                    <strong>{plugin.name}</strong>
                    <Tag tone="info">{t("panel.plugins.installed.format.v3")}</Tag>
                    <span className={css.muted}>{plugin.version}</span>
                    {plugin.host !== null && (
                      <Tag tone="danger">{t("panel.plugins.installed.hostHalf")}</Tag>
                    )}
                  </div>
                  <div className={css.rowMeta}>
                    <code className={css.code}>{plugin.id}</code>
                    {plugin.author !== "" && <span className={css.muted}>{plugin.author}</span>}
                  </div>
                  {plugin.description !== "" && <p className={css.desc}>{plugin.description}</p>}
                  <div className={css.permLine}>
                    <span className={css.muted}>{t("panel.plugins.installed.permissions")}：</span>
                    {plugin.permissions.length === 0 ? (
                      <span className={css.muted}>
                        {t("panel.plugins.installed.noPermissions")}
                      </span>
                    ) : (
                      plugin.permissions.map((p) => (
                        <code key={p} className={css.code}>
                          {p}
                        </code>
                      ))
                    )}
                  </div>
                  {plugin.host !== null && (
                    <div className={css.hostLine} data-testid={`plugins-v3-host-${plugin.id}`}>
                      <Switch
                        checked={plugin.host.enabled}
                        disabled={busy}
                        label={t("panel.plugins.installed.hostHalf")}
                        onChange={(next) => handleToggleHost(plugin, next)}
                      />
                      <span className={css.muted}>
                        {plugin.host.enabled
                          ? t("panel.plugins.installed.hostEnabledHint")
                          : t("panel.plugins.installed.hostDisabledHint")}
                      </span>
                    </div>
                  )}
                </div>
                <div className={css.rowActions}>
                  <Switch
                    checked={plugin.enabled}
                    disabled={busy}
                    label={t("panel.plugins.installed.enable")}
                    onChange={(next) => handleToggleUi(plugin, next)}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => void openFromFile("update")}
                    data-testid={`plugins-v3-update-${plugin.id}`}
                  >
                    {t("panel.plugins.installed.update")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      setPurgeData(false);
                      setPendingUninstall({ id: plugin.id, name: plugin.name });
                    }}
                    data-testid={`plugins-v3-uninstall-${plugin.id}`}
                  >
                    {t("panel.plugins.installed.uninstall")}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ── v2 兼容插件（内核注册表里的旧行 + 扫描到的用户插件）── */}
      <section className={css.section} data-testid="plugins-v2-section">
        <h3 className={css.sectionTitle}>{t("panel.plugins.installed.section.v2")}</h3>
        <p className={css.hint}>{t("panel.plugins.installed.v2DefaultOff")}</p>
        {v2Errors.length > 0 && (
          <div className={css.notice} data-kind="error" data-testid="plugins-v2-scan-errors">
            <span>
              {t("panel.plugins.installed.v2ScanErrors")}：{v2Errors.join("；")}
            </span>
          </div>
        )}
        <div className={css.toolbar}>
          <Button
            variant="outline"
            size="sm"
            disabled={v2Host === null || v2Scanning}
            onClick={handleV2Reload}
            data-testid="plugins-v2-reload"
          >
            {t("panel.plugins.installed.reload")}
          </Button>
        </div>
        {v2Records.length === 0 && v2Plugins.length === 0 ? (
          <p className={css.hint}>{t("panel.plugins.legacy.v2Empty")}</p>
        ) : (
          <ul className={css.list}>
            {v2Records.map((record) => {
              const enabled = v2Host?.isEnabled(record.manifest.id) ?? false;
              return (
                <li
                  key={record.manifest.id}
                  className={css.row}
                  data-testid={`plugins-v2-row-${record.manifest.id}`}
                >
                  <div className={css.rowMain}>
                    <div className={css.rowTitle}>
                      <strong>{record.manifest.name}</strong>
                      <Tag tone="neutral">{t("panel.plugins.installed.format.v2")}</Tag>
                      <span className={css.muted}>{record.manifest.version}</span>
                      <Tag
                        tone={
                          record.status === "failed" ? "danger" : enabled ? "success" : "outline"
                        }
                      >
                        {t(`panel.plugins.installed.v2Status.${record.status}`)}
                      </Tag>
                    </div>
                    <div className={css.rowMeta}>
                      <code className={css.code}>{record.manifest.id}</code>
                    </div>
                    {record.error !== undefined && (
                      <p
                        className={css.errorText}
                        data-testid={`plugins-v2-error-${record.manifest.id}`}
                      >
                        {record.error}
                      </p>
                    )}
                  </div>
                  <div className={css.rowActions}>
                    <Switch
                      checked={enabled}
                      disabled={busy || v2Host === null}
                      label={t("panel.plugins.installed.enable")}
                      onChange={(next) =>
                        next
                          ? handleV2Enable(record.manifest.id)
                          : handleV2Disable(record.manifest.id)
                      }
                    />
                  </div>
                </li>
              );
            })}
            {v2Plugins
              .filter((p) => !v2Records.some((r) => r.manifest.id === p.id))
              .map((plugin) => (
                <li
                  key={`reg-${plugin.id}`}
                  className={css.row}
                  data-testid={`plugins-v2-registry-row-${plugin.id}`}
                >
                  <div className={css.rowMain}>
                    <div className={css.rowTitle}>
                      <strong>{plugin.name}</strong>
                      <Tag tone="neutral">{t("panel.plugins.installed.format.v2")}</Tag>
                      <span className={css.muted}>{plugin.version}</span>
                    </div>
                    <div className={css.rowMeta}>
                      <code className={css.code}>{plugin.id}</code>
                    </div>
                  </div>
                </li>
              ))}
          </ul>
        )}
      </section>

      {/* ── legacy v1 ── */}
      <section className={css.section} data-testid="plugins-legacy-section">
        <h3 className={css.sectionTitle}>{t("panel.plugins.installed.section.legacy")}</h3>
        <div className={css.toolbar}>
          <Button
            variant="outline"
            size="sm"
            onClick={handleLegacyReload}
            data-testid="plugins-legacy-reload"
          >
            {t("panel.plugins.installed.reload")}
          </Button>
          <span className={css.count}>
            {t("panel.plugins.installed.legacyBuiltinCount", { n: legacyList.length })}
          </span>
        </div>
        <ul className={css.list}>
          {legacyList.map((plugin) => (
            <li
              key={plugin.manifest.id}
              className={css.row}
              data-testid={`plugins-legacy-row-${plugin.manifest.id}`}
            >
              <div className={css.rowMain}>
                <div className={css.rowTitle}>
                  <strong>{plugin.manifest.name}</strong>
                  <Tag tone="outline">{t("panel.plugins.installed.format.legacy")}</Tag>
                  <span className={css.muted}>{plugin.manifest.version}</span>
                </div>
                <div className={css.rowMeta}>
                  <code className={css.code}>{plugin.manifest.id}</code>
                  <span className={css.muted}>{plugin.manifest.description}</span>
                </div>
              </div>
              <div className={css.rowActions}>
                <Switch
                  checked={plugin.enabled}
                  label={t("panel.plugins.installed.enable")}
                  onChange={(next) => handleLegacyToggle(plugin.manifest.id, next)}
                />
              </div>
            </li>
          ))}
        </ul>
      </section>

      <PermissionDialog
        open={dialog !== null}
        mode={dialog?.mode ?? "install"}
        inspect={dialog?.inspect ?? null}
        sourceLabel={dialog?.sourcePath ?? t("panel.plugins.perm.unknownSource")}
        busy={busy}
        onCancel={() => setDialog(null)}
        onConfirm={handleConfirmDialog}
        t={t}
      />

      <Modal
        open={pendingUninstall !== null}
        onClose={() => setPendingUninstall(null)}
        title={t("panel.plugins.installed.uninstall")}
        closeLabel={t("panel.plugins.close")}
        tone="warning"
        footer={
          <div className={css.modalActions}>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPendingUninstall(null)}
              data-testid="plugins-uninstall-cancel"
            >
              {t("panel.plugins.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleUninstallConfirm}
              data-testid="plugins-uninstall-confirm"
            >
              {t("panel.plugins.installed.uninstall")}
            </Button>
          </div>
        }
      >
        <p data-testid="plugins-uninstall-message">
          {t("panel.plugins.installed.uninstallConfirm", { name: pendingUninstall?.name ?? "" })}
        </p>
        <Checkbox
          checked={purgeData}
          onChange={(next) => setPurgeData(next)}
          label={t("panel.plugins.installed.uninstallPurge")}
        />
      </Modal>
    </div>
  );
}

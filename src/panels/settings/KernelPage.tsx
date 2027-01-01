// panels/settings/KernelPage.tsx — 内核与安全页：权限预设（permissionPresets/catalog 只读）、
// 外部 API 开关（extTokens/getState|setConfig）、MCP 策略摘要（mcpPolicy/listServers|listPolicies）、
// 脚本宿主摘要（scripts/list）、随包 Node / DSH 版本（diagnostics/kernelStatus）。
// 各数据源独立容错（任一命名空间不可用不让整页失败）；没有内核 API 的开关只显示状态/说明，不造假开关。
import { useCallback, useState, type ReactNode } from "react";
import { Button, Switch } from "@/ui/primitives";
import type { KernelClient } from "@/kernel/types";
import {
  diagKernelStatus,
  extGetState,
  extSetConfig,
  mcpListPolicies,
  mcpListServers,
  permissionPresetsCatalog,
  scriptsList,
} from "./api";
import {
  classifyError,
  normalizeExtState,
  normalizeKernelStatus,
  normalizeMcpSummary,
  normalizePermissionPresets,
  normalizeScriptsSummary,
  type ClassifiedError,
  type ExtState,
  type KernelStatusInfo,
  type KnownErrorCode,
  type PermissionPresetInfo,
} from "./logic";
import { ErrorBanner, LoadingBlock, useLoader } from "./shared";
import type { SettingsT } from "./i18n";
import css from "./settings.module.css";

export interface KernelPageProps {
  kernel: KernelClient;
  t: SettingsT;
}

interface KernelData {
  presets: PermissionPresetInfo[];
  ext: ExtState | null;
  status: KernelStatusInfo | null;
  scripts: { total: number; enabled: number } | null;
  mcp: { servers: number; policies: number } | null;
}

async function settle<T>(job: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await job();
  } catch {
    return fallback;
  }
}

export function KernelPage({ kernel, t }: KernelPageProps): ReactNode {
  const load = useCallback(async (): Promise<KernelData> => {
    const [presetsRaw, extRaw, statusRaw, scriptsRaw, serversRaw, policiesRaw] = await Promise.all([
      settle(() => permissionPresetsCatalog(kernel), null),
      settle(() => extGetState(kernel), null),
      settle(() => diagKernelStatus(kernel), null),
      settle(() => scriptsList(kernel), null),
      settle(() => mcpListServers(kernel), null),
      settle(() => mcpListPolicies(kernel), null),
    ]);
    return {
      presets: normalizePermissionPresets(presetsRaw),
      ext: extRaw === null ? null : normalizeExtState(extRaw),
      status: statusRaw === null ? null : normalizeKernelStatus(statusRaw),
      scripts: scriptsRaw === null ? null : normalizeScriptsSummary(scriptsRaw),
      mcp:
        serversRaw === null && policiesRaw === null
          ? null
          : normalizeMcpSummary(serversRaw, policiesRaw),
    };
  }, [kernel]);
  const loader = useLoader(load);
  const reload = loader.reload;
  const data = loader.data;

  const [extOverride, setExtOverride] = useState<ExtState | null>(null);
  const [toggling, setToggling] = useState(false);
  const [error, setError] = useState<ClassifiedError | null>(null);
  const [message, setMessage] = useState("");

  const ext = extOverride ?? data?.ext ?? null;
  const isReadonly = error?.known === "SCHEMA_TOO_NEW";

  const handleToggleApi = useCallback(
    (next: boolean): void => {
      if (isReadonly) return;
      setError(null);
      setMessage("");
      setToggling(true);
      void (async () => {
        try {
          const state = normalizeExtState(await extSetConfig(kernel, { enabled: next }));
          setExtOverride(state);
          setMessage(
            t("panel.settings.kernel.externalApi") +
              "：" +
              t(
                state.enabled
                  ? "panel.settings.kernel.externalApiOn"
                  : "panel.settings.kernel.externalApiOff"
              )
          );
        } catch (err) {
          setError(classifyError(err));
        } finally {
          setToggling(false);
        }
      })();
    },
    [isReadonly, kernel, t]
  );

  const handleFix = useCallback((_known: KnownErrorCode): void => undefined, []);

  if (loader.loading && data === null) {
    return (
      <div className={css.body} data-testid="settings-page-kernel">
        <LoadingBlock t={t} />
      </div>
    );
  }

  return (
    <div className={css.body} data-testid="settings-page-kernel">
      <p className={css.hint}>{t("panel.settings.kernel.desc")}</p>
      {loader.error !== null && (
        <ErrorBanner error={loader.error} t={t} onRetry={reload} onFix={handleFix} />
      )}
      {error !== null && <ErrorBanner error={error} t={t} onFix={handleFix} />}
      {message !== "" && (
        <div
          className={css.notice}
          data-kind="ok"
          role="status"
          data-testid="settings-kernel-message"
        >
          <span>{message}</span>
        </div>
      )}

      <section className={css.section} data-testid="settings-kernel-permissions">
        <h3 className={css.sectionTitle}>{t("panel.settings.kernel.permissions")}</h3>
        {data === null || data.presets.length === 0 ? (
          <p className={css.hint} data-testid="settings-kernel-permissions-empty">
            {t("panel.settings.kernel.permissionsEmpty")}
          </p>
        ) : (
          <ul className={css.list}>
            {data.presets.map((p) => (
              <li key={p.id} className={css.listItem} data-testid={`settings-permission-${p.id}`}>
                <span className={css.listMain}>
                  <span className={css.text}>{p.name}</span>
                  <span className={css.hint}>
                    {p.description === "" ? p.id : `${p.id} · ${p.description}`}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className={css.hint}>
          {t("panel.settings.kernel.approval")}：{t("panel.settings.kernel.approvalDesc")}
        </p>
      </section>

      <section className={css.section} data-testid="settings-kernel-api">
        <h3 className={css.sectionTitle}>{t("panel.settings.kernel.externalApi")}</h3>
        <div className={css.row}>
          <Switch
            checked={ext?.enabled === true}
            disabled={isReadonly || toggling || ext === null}
            label={t("panel.settings.kernel.externalApiToggle")}
            onChange={handleToggleApi}
          />
          <span className={css.text}>{t("panel.settings.kernel.externalApiToggle")}</span>
          <span
            className={css.badge}
            data-tone={ext?.enabled === true ? "ok" : undefined}
            data-testid="settings-kernel-api-state"
          >
            {ext === null
              ? t("panel.settings.about.unknown")
              : t(
                  ext.enabled
                    ? "panel.settings.kernel.externalApiOn"
                    : "panel.settings.kernel.externalApiOff"
                )}
          </span>
        </div>
        <p className={css.hint}>{t("panel.settings.kernel.sandboxNote")}</p>
      </section>

      <section className={css.section} data-testid="settings-kernel-runtime">
        <h3 className={css.sectionTitle}>{t("panel.settings.kernel.nodeVersion")}</h3>
        <dl className={css.kv}>
          <dt>{t("panel.settings.kernel.nodeVersion")}</dt>
          <dd data-testid="settings-kernel-node">
            {data?.status?.node !== undefined && data.status.node !== "" ? data.status.node : "—"}
          </dd>
          <dt>{t("panel.settings.kernel.dshVersion")}</dt>
          <dd data-testid="settings-kernel-dsh">
            {data?.status?.dshVersion !== undefined && data.status.dshVersion !== ""
              ? data.status.dshVersion
              : "—"}
          </dd>
        </dl>
      </section>

      <section className={css.section} data-testid="settings-kernel-mcp">
        <h3 className={css.sectionTitle}>{t("panel.settings.kernel.mcp")}</h3>
        <p className={css.text} data-testid="settings-kernel-mcp-summary">
          {data?.mcp === null || data?.mcp === undefined
            ? t("panel.settings.about.unknown")
            : t("panel.settings.kernel.mcpSummary", {
                servers: data.mcp.servers,
                policies: data.mcp.policies,
              })}
        </p>
      </section>

      <section className={css.section} data-testid="settings-kernel-scripts">
        <h3 className={css.sectionTitle}>{t("panel.settings.kernel.scripts")}</h3>
        <p className={css.text} data-testid="settings-kernel-scripts-summary">
          {data?.scripts === null || data?.scripts === undefined
            ? t("panel.settings.about.unknown")
            : t("panel.settings.kernel.scriptsSummary", {
                total: data.scripts.total,
                enabled: data.scripts.enabled,
              })}
        </p>
      </section>

      <div className={css.actions}>
        <Button size="sm" variant="outline" data-testid="settings-kernel-refresh" onClick={reload}>
          {t("panel.settings.refresh")}
        </Button>
      </div>
    </div>
  );
}

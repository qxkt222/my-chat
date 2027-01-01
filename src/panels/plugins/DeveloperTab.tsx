// panels/plugins/DeveloperTab.tsx — 「开发者」页签：
//   · v3 插件模板生成（plugin.json + ui/index.js，可写入 `<filesRoot>/exports/dev-plugins/<id>/`）；
//   · 诊断报告（已安装 / 内核审计 / 沙箱越权审计 / 市场源 / 脚本 → JSON；可保存到 v6/reports 或复制）；
//   · 审计列表（内核 `plugins/listAudit` + 前端沙箱越权轨迹）；
//   · 沙箱预览（在 sandbox iframe 中运行已装 v3 插件的 UI 半：srcdoc + postMessage 白名单 RPC）。

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Checkbox, Input, Tag } from "@/ui/primitives";
import { EmptyState } from "@/ui/kit";
import type { PanelHostApi } from "@/host/types";
import type { KernelClient } from "@/kernel/types";
import type { PluginAuditTrail } from "@/plugins/v3/audit";
import { V3SandboxHost, type SandboxSession } from "@/plugins/v3/sandbox";
import {
  buildV3Template,
  validateV3TemplateInput,
  type V3TemplateInput,
  type V3TemplateOutput,
} from "@/plugins/developer/template";
import {
  buildPluginDiagnosticsReport,
  diagnosticsReportFileName,
  formatPluginDiagnosticsReport,
  type PluginDiagnosticsReport,
} from "@/plugins/developer/diagnostics";
import * as api from "./api";
import { saveTemplateToExports } from "./runtime";
import type { PluginsT } from "./i18n";
import css from "./plugins.module.css";

export interface DeveloperTabProps {
  kernel: KernelClient;
  host: PanelHostApi;
  t: PluginsT;
  audit: PluginAuditTrail;
  navigate: (hash: string) => void;
}

type Notice = { kind: "ok" | "error" | "info"; text: string } | null;

const APP_VERSION = "0.6.0";

export function DeveloperTab({ kernel, host, t, audit, navigate }: DeveloperTabProps): ReactNode {
  // ── 模板 ──
  const [tplId, setTplId] = useState("com.example.hello");
  const [tplName, setTplName] = useState("Hello Plugin");
  const [tplDesc, setTplDesc] = useState("");
  const [withPanel, setWithPanel] = useState(true);
  const [withStorage, setWithStorage] = useState(true);
  const [withNotify, setWithNotify] = useState(false);
  const [withNotesRead, setWithNotesRead] = useState(true);
  const [tplErrors, setTplErrors] = useState<string[]>([]);
  const [tplOut, setTplOut] = useState<V3TemplateOutput | null>(null);

  // ── 诊断 / 审计 ──
  const [report, setReport] = useState<PluginDiagnosticsReport | null>(null);
  const [, setAuditTick] = useState(0);
  const [kernelAudit, setKernelAudit] = useState<api.KernelAuditRecord[]>([]);
  const [installedV3, setInstalledV3] = useState<api.InstalledPlugin[]>([]);

  // ── 沙箱预览 ──
  const [sandboxPluginId, setSandboxPluginId] = useState<string>("");
  const [pendingSandbox, setPendingSandbox] = useState<api.InstalledPlugin | null>(null);
  const [sandboxStatus, setSandboxStatus] = useState<
    "idle" | "loading" | "active" | "failed" | "disposed"
  >("idle");
  const [sandboxError, setSandboxError] = useState("");
  const sandboxHostRef = useRef<V3SandboxHost | null>(null);
  const sessionRef = useRef<SandboxSession | null>(null);
  const sandboxContainerRef = useRef<HTMLDivElement | null>(null);

  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [, setFilesRoot] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const root = await host.fs.filesRoot();
        if (alive) setFilesRoot(root);
      } catch {
        // 宿主不可用：保存模板时会报错
      }
      try {
        const list = await api.listInstalledPlugins(kernel);
        if (alive) setInstalledV3(list.filter((p) => p.format === "v3"));
      } catch {
        // 内核未就绪：忽略
      }
      try {
        const records = await api.listPluginAudit(kernel, { limit: 100 });
        if (alive) setKernelAudit(records);
      } catch {
        // 同上
      }
    })();
    return () => {
      alive = false;
    };
  }, [kernel, host]);

  // 前端沙箱审计轨迹变化 → 重渲染
  useEffect(() => {
    const unsub = audit.subscribe(() => setAuditTick((n) => n + 1));
    return unsub;
  }, [audit]);

  // 每次渲染从审计轨迹取最新快照（auditTick 仅用于触发重渲染）。
  const uiAudit = audit.list({ limit: 100 });

  // 卸载时关闭沙箱
  useEffect(
    () => () => {
      sessionRef.current?.unmount();
      sessionRef.current = null;
    },
    []
  );

  const sandboxable = useMemo(
    () => installedV3.filter((p) => p.uiEntry !== null && p.enabled),
    [installedV3]
  );

  // ── 模板动作 ──
  const handleGenerate = (): void => {
    const input: V3TemplateInput = {
      id: tplId,
      name: tplName,
      description: tplDesc,
      withPanel,
      withStorage,
      withNotify,
      withNotesRead,
    };
    const errors = validateV3TemplateInput(input);
    setTplErrors(errors);
    if (errors.length > 0) {
      setTplOut(null);
      return;
    }
    try {
      setTplOut(buildV3Template(input));
      setNotice(null);
    } catch (err) {
      setTplOut(null);
      setNotice({
        kind: "error",
        text: t("panel.plugins.actionFailed", { message: api.describeError(err) }),
      });
    }
  };

  const handleSaveTemplate = (): void => {
    if (tplOut === null) return;
    void (async () => {
      setBusy(true);
      try {
        const root = await host.fs.filesRoot();
        const dir = await saveTemplateToExports(host, root, tplOut.manifest.id, tplOut.files);
        setNotice({ kind: "ok", text: t("panel.plugins.dev.savedTo", { path: dir }) });
      } catch (err) {
        setNotice({
          kind: "error",
          text: t("panel.plugins.actionFailed", { message: api.describeError(err) }),
        });
      } finally {
        setBusy(false);
      }
    })();
  };

  // ── 诊断报告 ──
  const handleGenerateReport = (): void => {
    void (async () => {
      setBusy(true);
      const errors: string[] = [];
      const safe = async <T,>(p: Promise<T>, fallback: T): Promise<T> => {
        try {
          return await p;
        } catch (err) {
          errors.push(api.describeError(err));
          return fallback;
        }
      };
      const installed = await safe(api.listInstalledPlugins(kernel), []);
      const kAudit = await safe(api.listPluginAudit(kernel, { limit: 100 }), []);
      setKernelAudit(kAudit);
      setInstalledV3(installed.filter((p) => p.format === "v3"));
      const sources = await safe(api.listMarketSources(kernel), []);
      const scripts = await safe(api.listScripts(kernel), {
        scripts: [],
        total: 0,
        hooks: [],
        permissions: [],
      });
      const rep = buildPluginDiagnosticsReport({
        appVersion: APP_VERSION,
        installed,
        kernelAudit: kAudit,
        uiAudit: audit.list({ limit: 200 }),
        marketSources: sources,
        scripts: scripts.scripts,
        v2: { count: installed.filter((p) => p.format === "v2").length },
        v3: { count: installed.filter((p) => p.format === "v3").length },
        legacy: { builtin: true },
        errors,
      });
      setReport(rep);
      setBusy(false);
    })();
  };

  const handleSaveReport = (): void => {
    if (report === null) return;
    void (async () => {
      setBusy(true);
      try {
        const dataRoot = await host.fs.dataRoot();
        const root = dataRoot.replace(/[\\/]+$/, "");
        const path = `${root}/reports/${diagnosticsReportFileName(new Date(report.generatedAt))}`;
        try {
          await host.fs.mkdir(`${root}/reports`);
        } catch {
          // 目录可能已存在
        }
        await host.fs.writeText(path, formatPluginDiagnosticsReport(report));
        setNotice({ kind: "ok", text: t("panel.plugins.dev.diagSaved", { path }) });
      } catch (err) {
        setNotice({
          kind: "error",
          text: t("panel.plugins.actionFailed", { message: api.describeError(err) }),
        });
      } finally {
        setBusy(false);
      }
    })();
  };

  const handleCopyReport = (): void => {
    if (report === null) return;
    void (async () => {
      try {
        await host.clipboard.writeText(formatPluginDiagnosticsReport(report));
        setNotice({ kind: "ok", text: t("panel.plugins.dev.diagCopied") });
      } catch (err) {
        setNotice({
          kind: "error",
          text: t("panel.plugins.actionFailed", { message: api.describeError(err) }),
        });
      }
    })();
  };

  // ── 沙箱预览 ──
  const openSandbox = useCallback((plugin: api.InstalledPlugin): void => {
    sessionRef.current?.unmount();
    sessionRef.current = null;
    setSandboxError("");
    setSandboxPluginId(plugin.id);
    setSandboxStatus("loading");
    setPendingSandbox(plugin);
  }, []);

  // 容器在 status !== idle 后才渲染：拿到 ref 后在 effect 里创建沙箱宿主并挂载 iframe。
  useEffect(() => {
    if (pendingSandbox === null) return;
    const container = sandboxContainerRef.current;
    if (container === null) {
      setSandboxStatus("failed");
      setSandboxError("container-unavailable");
      return;
    }
    const plugin = pendingSandbox;
    // 沙箱内 host:* 仅安全子集（dialog/window/clipboard/opener/notify）；面板实例的 host 已是内置面板 host（不含 secrets）
    const hostApi = new V3SandboxHost({ kernel, host, navigate, audit });
    sandboxHostRef.current = hostApi;
    const manifest = {
      schemaVersion: 3 as const,
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      engines: { mychat: "*" },
      permissions: plugin.permissions,
      ...(plugin.uiEntry !== null
        ? {
            ui: {
              entry: plugin.uiEntry,
              contributes: { panels: [], settingsPages: [], commands: [], palette: false },
            },
          }
        : {}),
    };
    const session = hostApi.mount(
      { id: plugin.id, manifest, entry: plugin.uiEntry ?? "" },
      container
    );
    sessionRef.current = session;
    void session.ready.then(
      (info) => {
        if (sessionRef.current !== session) return;
        if (info.error !== undefined) {
          setSandboxStatus("failed");
          setSandboxError(info.error);
        } else {
          setSandboxStatus("active");
        }
      },
      (err: unknown) => {
        if (sessionRef.current !== session) return;
        setSandboxStatus("failed");
        setSandboxError(api.describeError(err));
      }
    );
  }, [pendingSandbox, kernel, host, audit, navigate]);

  const closeSandbox = useCallback((): void => {
    sessionRef.current?.unmount();
    sessionRef.current = null;
    setPendingSandbox(null);
    setSandboxStatus("disposed");
  }, []);

  return (
    <div className={css.tabBody} data-testid="plugins-developer">
      {notice !== null && (
        <div
          className={css.notice}
          data-kind={notice.kind}
          role="status"
          data-testid="plugins-dev-notice"
        >
          <span>{notice.text}</span>
          <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
            {t("panel.plugins.close")}
          </Button>
        </div>
      )}

      {/* ── 模板 ── */}
      <section className={css.section} data-testid="plugins-dev-template">
        <h3 className={css.sectionTitle}>{t("panel.plugins.dev.templateTitle")}</h3>
        <div className={css.formGrid}>
          <label className={css.field}>
            <span>{t("panel.plugins.dev.id")}</span>
            <Input
              value={tplId}
              onChange={(ev) => setTplId(ev.target.value)}
              data-testid="plugins-dev-id"
            />
          </label>
          <label className={css.field}>
            <span>{t("panel.plugins.dev.name")}</span>
            <Input
              value={tplName}
              onChange={(ev) => setTplName(ev.target.value)}
              data-testid="plugins-dev-name"
            />
          </label>
          <label className={css.field}>
            <span>{t("panel.plugins.dev.description")}</span>
            <Input
              value={tplDesc}
              onChange={(ev) => setTplDesc(ev.target.value)}
              data-testid="plugins-dev-desc"
            />
          </label>
        </div>
        <div className={css.chipRow}>
          <Checkbox
            checked={withPanel}
            onChange={(n) => setWithPanel(n)}
            label={t("panel.plugins.dev.withPanel")}
          />
          <Checkbox
            checked={withStorage}
            onChange={(n) => setWithStorage(n)}
            label={t("panel.plugins.dev.withStorage")}
          />
          <Checkbox
            checked={withNotify}
            onChange={(n) => setWithNotify(n)}
            label={t("panel.plugins.dev.withNotify")}
          />
          <Checkbox
            checked={withNotesRead}
            onChange={(n) => setWithNotesRead(n)}
            label={t("panel.plugins.dev.withNotesRead")}
          />
        </div>
        {tplErrors.length > 0 && (
          <ul className={css.errorList} data-testid="plugins-dev-template-errors">
            {tplErrors.map((code) => (
              <li key={code} className={css.errorText}>
                {t(`panel.plugins.dev.error.${code}`)}
              </li>
            ))}
          </ul>
        )}
        <div className={css.toolbar}>
          <Button
            variant="primary"
            size="sm"
            onClick={handleGenerate}
            data-testid="plugins-dev-generate"
          >
            {t("panel.plugins.dev.generate")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busy || tplOut === null}
            onClick={handleSaveTemplate}
            data-testid="plugins-dev-save-template"
          >
            {t("panel.plugins.dev.saveToExports")}
          </Button>
        </div>
        {tplOut !== null && (
          <div className={css.field} data-testid="plugins-dev-preview">
            <span className={css.muted}>{t("panel.plugins.dev.preview")}</span>
            <pre
              className={css.pre}
            >{`// plugin.json\n${tplOut.manifestText}\n// ui/index.js\n${tplOut.entrySource}`}</pre>
          </div>
        )}
      </section>

      {/* ── 沙箱预览 ── */}
      <section className={css.section} data-testid="plugins-dev-sandbox">
        <h3 className={css.sectionTitle}>{t("panel.plugins.dev.sandboxTitle")}</h3>
        <p className={css.hint}>{t("panel.plugins.dev.sandboxHint")}</p>
        {sandboxable.length === 0 ? (
          <p className={css.hint} data-testid="plugins-dev-sandbox-empty">
            {t("panel.plugins.dev.sandboxOnlyV3")}
          </p>
        ) : (
          <div className={css.toolbar}>
            {sandboxable.map((plugin) => (
              <Button
                key={plugin.id}
                variant="outline"
                size="sm"
                onClick={() => openSandbox(plugin)}
                data-testid={`plugins-dev-sandbox-open-${plugin.id}`}
              >
                {t("panel.plugins.dev.sandboxOpen")} · {plugin.name}
              </Button>
            ))}
          </div>
        )}
        {sandboxStatus !== "idle" && (
          <div
            className={css.sandboxWrap}
            data-testid="plugins-dev-sandbox-status"
            data-status={sandboxStatus}
          >
            <div className={css.toolbar}>
              <Tag
                tone={
                  sandboxStatus === "failed"
                    ? "danger"
                    : sandboxStatus === "active"
                      ? "success"
                      : "info"
                }
              >
                {sandboxStatus === "loading" && t("panel.plugins.dev.sandboxStatus.loading")}
                {sandboxStatus === "active" && t("panel.plugins.dev.sandboxStatus.active")}
                {sandboxStatus === "failed" &&
                  t("panel.plugins.dev.sandboxStatus.failed", { message: sandboxError })}
                {sandboxStatus === "disposed" && t("panel.plugins.dev.sandboxStatus.disposed")}
              </Tag>
              <code className={css.code}>{sandboxPluginId}</code>
              <Button
                variant="ghost"
                size="sm"
                onClick={closeSandbox}
                data-testid="plugins-dev-sandbox-close"
              >
                {t("panel.plugins.dev.sandboxClose")}
              </Button>
            </div>
            <div
              ref={sandboxContainerRef}
              className={css.sandboxFrame}
              data-testid="plugins-dev-sandbox-frame"
            />
          </div>
        )}
      </section>

      {/* ── 诊断报告 ── */}
      <section className={css.section} data-testid="plugins-dev-diagnostics">
        <h3 className={css.sectionTitle}>{t("panel.plugins.dev.diagTitle")}</h3>
        <p className={css.hint}>{t("panel.plugins.dev.diagHint")}</p>
        <div className={css.toolbar}>
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={handleGenerateReport}
            data-testid="plugins-dev-diag-generate"
          >
            {t("panel.plugins.dev.diagGenerate")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busy || report === null}
            onClick={handleSaveReport}
            data-testid="plugins-dev-diag-save"
          >
            {t("panel.plugins.dev.diagSave")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={report === null}
            onClick={handleCopyReport}
            data-testid="plugins-dev-diag-copy"
          >
            {t("panel.plugins.dev.diagCopy")}
          </Button>
        </div>
        {report !== null && (
          <pre className={css.pre} data-testid="plugins-dev-diag-report">
            {formatPluginDiagnosticsReport(report)}
          </pre>
        )}
      </section>

      {/* ── 审计 ── */}
      <section className={css.section} data-testid="plugins-dev-audit">
        <h3 className={css.sectionTitle}>{t("panel.plugins.dev.auditTitle")}</h3>
        <h4 className={css.subTitle}>{t("panel.plugins.dev.auditUi")}</h4>
        {uiAudit.length === 0 ? (
          <p className={css.hint} data-testid="plugins-dev-ui-audit-empty">
            {t("panel.plugins.dev.auditEmpty")}
          </p>
        ) : (
          <ul className={css.logList} data-testid="plugins-dev-ui-audit-list">
            {uiAudit.map((entry) => (
              <li key={entry.id} className={css.logLine} data-action={entry.action}>
                <code className={css.code}>{entry.action}</code>
                <span>{entry.pluginId}</span>
                <span className={css.muted}>{entry.ts}</span>
                {entry.detail !== undefined && (
                  <code className={css.code}>{JSON.stringify(entry.detail)}</code>
                )}
              </li>
            ))}
          </ul>
        )}
        <h4 className={css.subTitle}>{t("panel.plugins.dev.auditKernel")}</h4>
        {kernelAudit.length === 0 ? (
          <EmptyState
            title={t("panel.plugins.dev.auditEmpty")}
            testId="plugins-dev-kernel-audit-empty"
          />
        ) : (
          <ul className={css.logList} data-testid="plugins-dev-kernel-audit-list">
            {kernelAudit.map((entry) => (
              <li key={entry.id} className={css.logLine} data-action={entry.action}>
                <code className={css.code}>{entry.action}</code>
                <span>{entry.pluginId}</span>
                <span className={css.muted}>{entry.ts}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

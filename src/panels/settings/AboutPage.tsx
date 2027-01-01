// panels/settings/AboutPage.tsx — 关于页：应用版本（host.app.version）+ 内核/DSH/Node/平台（diagnostics/kernelStatus）
// + 第三方许可说明与可读入口（W10-fix：懒加载包内同源 THIRD_PARTY_NOTICES.txt 全文，模态展示）。
// kernelStatus 不可用时降级为「未知」，app.version 仍显示。
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { PanelHostApi } from "@/host/types";
import type { KernelClient } from "@/kernel/types";
import { Button, Modal } from "@/ui/primitives";
import { diagKernelStatus } from "./api";
import { normalizeKernelStatus, type KernelStatusInfo } from "./logic";
import { LoadingBlock, useLoader } from "./shared";
import type { SettingsT } from "./i18n";
import css from "./settings.module.css";

/** 许可全文行数（末尾换行不额外计一行）。 */
function countLines(text: string): number {
  if (text === "") return 0;
  const parts = text.split("\n");
  return text.endsWith("\n") ? parts.length - 1 : parts.length;
}

export interface AboutPageProps {
  kernel: KernelClient;
  host: PanelHostApi;
  t: SettingsT;
}

interface AboutData {
  appVersion: string | null;
  status: KernelStatusInfo | null;
}

function formatUptime(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return h > 0 ? `${h}h ${m}m ${s}s` : m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function AboutPage({ kernel, host, t }: AboutPageProps): ReactNode {
  const load = useCallback(async (): Promise<AboutData> => {
    let appVersion: string | null = null;
    try {
      appVersion = await host.app.version();
    } catch {
      appVersion = null;
    }
    let status: KernelStatusInfo | null = null;
    try {
      status = normalizeKernelStatus(await diagKernelStatus(kernel));
    } catch {
      status = null;
    }
    return { appVersion, status };
  }, [host, kernel]);
  const loader = useLoader(load);

  // 第三方许可全文：仅在首次打开浮层时懒加载（Vite `?raw` → 独立 chunk，不拖首屏）。
  const [licenseOpen, setLicenseOpen] = useState(false);
  const [notices, setNotices] = useState<string | null>(null);
  const [noticesFailed, setNoticesFailed] = useState(false);
  useEffect(() => {
    if (!licenseOpen || notices !== null || noticesFailed) return;
    let cancelled = false;
    import("../../../src-tauri/resources/kernel/THIRD_PARTY_NOTICES.txt?raw")
      .then((mod) => {
        if (!cancelled) setNotices(mod.default);
      })
      .catch(() => {
        if (!cancelled) setNoticesFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [licenseOpen, notices, noticesFailed]);
  const noticeLines = useMemo(() => (notices === null ? 0 : countLines(notices)), [notices]);

  if (loader.loading && loader.data === null) {
    return (
      <div className={css.body} data-testid="settings-page-about">
        <LoadingBlock t={t} />
      </div>
    );
  }

  const data = loader.data;
  const unknown = t("panel.settings.about.unknown");
  return (
    <div className={css.body} data-testid="settings-page-about">
      <p className={css.hint}>{t("panel.settings.about.desc")}</p>
      <section className={css.section} data-testid="settings-about-info">
        <dl className={css.kv}>
          <dt>{t("panel.settings.about.appVersion")}</dt>
          <dd data-testid="settings-about-app-version">
            {data?.appVersion !== null && data?.appVersion !== undefined && data.appVersion !== ""
              ? data.appVersion
              : unknown}
          </dd>
          <dt>{t("panel.settings.about.kernelVersion")}</dt>
          <dd data-testid="settings-about-kernel-version">
            {data?.status !== null && data?.status !== undefined && data.status.version !== ""
              ? data.status.version
              : unknown}
          </dd>
          <dt>{t("panel.settings.about.dshVersion")}</dt>
          <dd data-testid="settings-about-dsh-version">
            {data?.status !== null && data?.status !== undefined && data.status.dshVersion !== ""
              ? data.status.dshVersion
              : unknown}
          </dd>
          <dt>{t("panel.settings.about.node")}</dt>
          <dd data-testid="settings-about-node">
            {data?.status !== null && data?.status !== undefined && data.status.node !== ""
              ? data.status.node
              : unknown}
          </dd>
          <dt>{t("panel.settings.about.platform")}</dt>
          <dd data-testid="settings-about-platform">
            {data?.status !== null && data?.status !== undefined && data.status.platform !== ""
              ? `${data.status.platform}/${data.status.arch}`
              : unknown}
          </dd>
          <dt>{t("panel.settings.about.uptime")}</dt>
          <dd>{formatUptime(data?.status?.uptimeMs ?? null)}</dd>
        </dl>
      </section>
      <section className={css.section} data-testid="settings-about-license">
        <h3 className={css.sectionTitle}>{t("panel.settings.about.licenseTitle")}</h3>
        <p className={css.hint}>{t("panel.settings.about.licenseDesc")}</p>
        <div className={css.actions}>
          <Button
            variant="outline"
            size="sm"
            data-testid="settings-about-license-open"
            aria-haspopup="dialog"
            onClick={() => setLicenseOpen(true)}
          >
            {t("panel.settings.about.licenseOpen")}
          </Button>
        </div>
      </section>
      <Modal
        open={licenseOpen}
        onClose={() => setLicenseOpen(false)}
        title={t("panel.settings.about.licenseModalTitle")}
        closeLabel={t("panel.settings.about.licenseClose")}
        {...(notices !== null
          ? { description: t("panel.settings.about.licenseLines", { n: noticeLines }) }
          : {})}
        className={css.licenseDialog ?? ""}
        footer={
          <Button
            variant="outline"
            size="sm"
            data-modal-autofocus
            data-testid="settings-about-license-close"
            onClick={() => setLicenseOpen(false)}
          >
            {t("panel.settings.about.licenseClose")}
          </Button>
        }
      >
        {notices !== null ? (
          <pre className={css.licenseText} data-testid="settings-about-license-text" tabIndex={0}>
            {notices}
          </pre>
        ) : (
          <p className={css.hint} data-testid="settings-about-license-status">
            {noticesFailed
              ? t("panel.settings.about.licenseLoadFailed")
              : t("panel.settings.about.licenseLoading")}
          </p>
        )}
      </Modal>
    </div>
  );
}

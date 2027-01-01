// shell/KernelPill.tsx — 顶栏内核状态 pill（F11 态机：starting/ready/restarting/failed）。
// 点击展开内核诊断浮层（状态/版本/generation/延迟/错误 + 重试/重启）；降级（W7-A）：
//   · restarting（sidecar 被杀后 Rust 守护重连中）→ pill 显示「重连中…」，浮层可手动重启；
//   · failed → pill 显示「内核未能启动」，浮层可重试（runtime.restart）。
// 诊断信息只含 kernel_info 公开字段（state/generation/kernelVersion/error）与前端测得的延迟；
// 不含 baseUrl/token/cookie/dshPort（FREEZE §12.6：网关信息不下发/不展示）。

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAppServices, useKernelInfo, useKernelStatus } from "@/app/services";
import { useT } from "@/lib/i18n";
import css from "./shell.module.css";

export function KernelPill(): ReactNode {
  const t = useT();
  const { runtime } = useAppServices();
  const info = useKernelInfo(runtime);
  const status = useKernelStatus(runtime);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const stateLabel = t(`kernel.state.${info.state}`);
  const title =
    info.kernelVersion === ""
      ? stateLabel
      : t("kernel.pill.version", { version: info.kernelVersion });
  const busy = info.state === "starting" || info.state === "restarting";

  const restart = (reason: string): void => {
    void runtime.restart(reason).catch(() => undefined);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent): void => {
      if (rootRef.current !== null && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className={css.pillWrap} ref={rootRef}>
      <button
        type="button"
        className={css.pill}
        data-state={info.state}
        data-testid="kernel-pill"
        title={info.error ?? title}
        aria-label={t("kernel.pill.label", { state: stateLabel })}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
        }}
      >
        <span className={css.pillDot} aria-hidden="true" />
        {stateLabel}
      </button>
      {open && (
        <div
          className={css.kernelPopover}
          role="dialog"
          aria-label={t("shells.kernel.diagnostics")}
          data-testid="kernel-popover"
        >
          <div className={css.kernelPopoverTitle}>{t("shells.kernel.diagnostics")}</div>
          <dl className={css.kernelMeta}>
            <dt>{t("shells.kernel.state")}</dt>
            <dd data-testid="kernel-popover-state">
              {stateLabel}
              {status.state === "degraded" ? ` · ${t("kernel.state.degraded")}` : ""}
            </dd>
            <dt>{t("shells.kernel.version")}</dt>
            <dd data-testid="kernel-popover-version">
              {info.kernelVersion === "" ? "—" : info.kernelVersion}
            </dd>
            <dt>{t("shells.kernel.generation")}</dt>
            <dd data-testid="kernel-popover-generation">{info.generation}</dd>
            <dt>{t("shells.statusbar.latency")}</dt>
            <dd data-testid="kernel-popover-latency">
              {status.latencyMs === null
                ? "—"
                : t("shells.statusbar.latencyMs", { ms: Math.round(status.latencyMs) })}
            </dd>
            {info.error !== undefined && (
              <>
                <dt>{t("shells.kernel.error")}</dt>
                <dd className={css.kernelError} data-testid="kernel-popover-error">
                  {info.error}
                </dd>
              </>
            )}
          </dl>
          <div className={css.kernelActions}>
            {info.state === "failed" && (
              <button
                type="button"
                className={css.chipPrimary}
                data-testid="kernel-retry"
                onClick={() => {
                  restart("ui-retry");
                }}
              >
                {t("kernel.retry")}
              </button>
            )}
            <button
              type="button"
              className={css.chip}
              data-testid="kernel-restart"
              disabled={busy}
              onClick={() => {
                restart("ui-restart");
              }}
            >
              {t("kernel.restart")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// shell/StatusBar.tsx — 底部状态栏（24px）：内核版本/连接态 · 延迟 · 模型 · 面板/插件注入项（ui.statusBar.set）。
// 降级：内核非 ready 时内核项显示连接态并带 warning tone（data-tone），不阻塞其它项。

import type { ReactNode } from "react";
import { useAppServices, useKernelInfo, useKernelStatus } from "@/app/services";
import { useT } from "@/lib/i18n";
import { useShellStore, type StatusBarItem } from "./state/shellStore";
import css from "./shell.module.css";

function sortItems(items: StatusBarItem[]): StatusBarItem[] {
  return items.sort((a, b) => (a.order ?? 1000) - (b.order ?? 1000) || a.id.localeCompare(b.id));
}

export function StatusBar(): ReactNode {
  const t = useT();
  const { runtime } = useAppServices();
  const info = useKernelInfo(runtime);
  const status = useKernelStatus(runtime);
  const statusItems = useShellStore((s) => s.statusItems);
  const all = sortItems(Object.values(statusItems));
  const leftItems = all.filter((i) => i.align === "left");
  const rightItems = all.filter((i) => i.align !== "left");
  const ready = info.state === "ready";
  const kernelText =
    ready && info.kernelVersion !== "" ? info.kernelVersion : t(`kernel.state.${info.state}`);

  return (
    <footer className={css.statusbar} data-testid="statusbar">
      <span
        className={css.statusItem}
        data-testid="status-kernel"
        data-tone={ready ? "default" : "warning"}
        data-state={info.state}
      >
        {t("shells.statusbar.kernel")} {kernelText}
        {status.state === "degraded" ? ` · ${t("kernel.state.degraded")}` : ""}
      </span>
      <span className={css.statusItem} data-testid="status-latency">
        {t("shells.statusbar.latency")}{" "}
        {status.latencyMs === null
          ? "—"
          : t("shells.statusbar.latencyMs", { ms: Math.round(status.latencyMs) })}
      </span>
      <span className={css.statusItem} data-testid="status-model">
        {t("shells.statusbar.model")} {t("shells.topbar.noModel")}
      </span>
      {leftItems.map((item) => (
        <span
          key={item.id}
          className={css.statusItem}
          data-tone={item.tone ?? "default"}
          data-testid={`status-item-${item.id}`}
        >
          {item.label}
        </span>
      ))}
      <span className={css.spacer} />
      {rightItems.map((item) => (
        <span
          key={item.id}
          className={css.statusItem}
          data-tone={item.tone ?? "default"}
          data-testid={`status-item-${item.id}`}
        >
          {item.label}
        </span>
      ))}
    </footer>
  );
}

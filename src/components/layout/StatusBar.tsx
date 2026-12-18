// components/layout/StatusBar.tsx — 底部状态栏（docs/ui-redesign.md §4.3）
//
// 36px 浅色 --surface：左=状态点+当前面板，中=运行中任务，右=命令面板提示。
// 「运行中」的判定收在 useRunningTasks，与 Topbar 的指示同源。

import { Badge, StatusDot } from "@/components/ui/Badge";
import { useT } from "@/lib/i18n";
import { ROUTES } from "@/router/routes";
import { useNavStore } from "@/router/useNavStore";
import { useRunningTasks } from "./useRunningTasks";

export function StatusBar() {
  const t = useT();
  const panel = useNavStore((s) => s.panel);
  const running = useRunningTasks();
  const busy = running.length > 0;
  // 面板注册表里查不到（异常/热替换瞬间）时退化成显示 panel id，不白屏。
  const labelKey = ROUTES[panel]?.labelKey ?? panel;

  return (
    <footer className="flex h-[var(--status-h)] shrink-0 items-center gap-sp-2 border-t border-line bg-surface px-sp-3 text-fs-11 text-ink-dim">
      <StatusDot
        tone={busy ? "blue" : "success"}
        pulse={busy}
        label={t(busy ? "status.generating" : "status.ready")}
      />
      <span className="shrink-0 text-fs-12 text-ink-dim">
        {t(busy ? "status.generating" : "status.ready")} · {t(labelKey)}
      </span>

      <div className="flex flex-1 justify-center gap-sp-2">
        {running.map((task) => (
          <Badge key={task.id} tone="blue">
            {t(task.labelKey)}
          </Badge>
        ))}
      </div>

      <div className="flex flex-1 justify-end">
        <span className="truncate text-ink-mute">{t("status.paletteHint")}</span>
      </div>
    </footer>
  );
}

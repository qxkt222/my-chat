// settings-pages/ShortcutsPage.tsx — 设置 → 快捷键。
//
// 只读清单：快捷键在 App / routes 里冻结（Ctrl+1..7、Ctrl+,），这里展示，
// 不提供自定义 —— 改键位要动全局监听，属于后续批次。

import { useT } from "@/lib/i18n";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { SHORTCUTS } from "@/router/routes";

interface ShortcutRow {
  keys: string;
  labelKey: string;
}

const ROWS: readonly ShortcutRow[] = [
  { keys: "Ctrl+1 … Ctrl+7", labelKey: "settings.shortcutPanelSwitch" },
  { keys: "Ctrl+,", labelKey: "settings.panel.openSettings" },
  { keys: "Ctrl+K", labelKey: "settings.shortcutCommandPalette" },
  { keys: "Ctrl+N", labelKey: "settings.shortcutNewChat" },
  { keys: "Ctrl+W", labelKey: "settings.shortcutTabs" },
  { keys: "Ctrl+Tab / Ctrl+Shift+Tab", labelKey: "settings.shortcutTabs" },
  { keys: "Alt+↑ / Alt+↓", labelKey: "settings.shortcutModel" },
  { keys: "Alt+← / Alt+→", labelKey: "settings.shortcutModel" },
  { keys: "Esc", labelKey: "settings.shortcutStop" },
];

export function ShortcutsPage() {
  const t = useT();
  const panelShortcuts = Object.keys(SHORTCUTS).length;

  return (
    <div className="space-y-sp-4">
      <p className="text-fs-12 text-ink-mute">{t("settings.shortcutsHint")}</p>
      <div id="setting-shortcuts" data-setting-item>
        <Card
          title={
            <span className="flex items-center gap-sp-2">
              {t("settings.page.shortcuts")}
              <Badge tone="neutral">{panelShortcuts}</Badge>
            </span>
          }
          bodyClassName="divide-y divide-[var(--line)] p-0"
        >
          {ROWS.map((row) => (
            <div
              key={`${row.keys}:${row.labelKey}`}
              className="flex items-center justify-between gap-sp-4 px-sp-4 py-sp-2"
            >
              <span className="text-fs-13 text-ink">{t(row.labelKey)}</span>
              <kbd className="rounded-[var(--radius-xs)] border border-line bg-surface-2 px-sp-2 py-[2px] font-mono text-fs-11 text-ink-dim">
                {row.keys}
              </kbd>
            </div>
          ))}
        </Card>
      </div>
    </div>
  );
}

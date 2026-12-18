// settings-pages/AppearancePage.tsx — 设置 → 外观。
//
// 即时保存类：主题 / 字号 / 语言改动立刻写 store + localStorage 并应用到根节点，
// 没有「保存」按钮 —— 与「生成」页的草稿保存形成明确分工（任务书要求）。

import { useThemeStore } from "@/stores/useThemeStore";
import { useAppConfigStore, applyFontSize } from "@/stores/useAppConfigStore";
import { useT } from "@/lib/i18n";
import { Card } from "@/components/ui/Card";
import { Select } from "@/components/ui/Select";
import { Badge } from "@/components/ui/Badge";
import type { ThemeMode } from "@/types";

const THEME_OPTIONS: { value: ThemeMode; labelKey: string }[] = [
  { value: "light", labelKey: "theme.light" },
  { value: "dark", labelKey: "theme.dark" },
  { value: "system", labelKey: "theme.system" },
];

export function AppearancePage() {
  const t = useT();
  const theme = useThemeStore((s) => s.theme);
  const setTheme = useThemeStore((s) => s.setTheme);
  const cfg = useAppConfigStore();

  const changeTheme = (value: string) => {
    const next: ThemeMode = value === "light" || value === "dark" ? value : "system";
    setTheme(next);
    // 两套 store 历史上都存了 theme；一起写，避免消费方读到过期值。
    cfg.setTheme(next);
  };

  const changeFontSize = (value: string) => {
    const next = value === "small" || value === "large" ? value : "medium";
    cfg.setFontSize(next);
    applyFontSize(next);
  };

  const changeLocale = (value: string) => {
    cfg.setLocale(value === "en" ? "en" : "zh");
  };

  return (
    <div className="space-y-sp-4">
      <p className="text-fs-12 text-ink-mute">{t("settings.appearanceHint")}</p>

      <Card
        title={
          <span className="flex items-center gap-sp-2">
            {t("settings.theme")}
            <Badge tone="blue">{t("settings.instantTag")}</Badge>
          </span>
        }
        bodyClassName="space-y-sp-2"
      >
        <div id="setting-appearance-theme" data-setting-item className="max-w-[280px]">
          <Select
            aria-label={t("settings.theme")}
            value={theme}
            onChange={changeTheme}
            options={THEME_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
          />
          <p className="mt-sp-1 text-fs-11 text-ink-mute">{t("settings.themeHint")}</p>
        </div>
      </Card>

      <Card title={t("settings.fontSize")} bodyClassName="space-y-sp-2">
        <div
          id="setting-appearance-font-size"
          data-setting-item
          className="flex max-w-[420px] items-center gap-sp-3"
        >
          <Select
            aria-label={t("settings.fontSize")}
            className="max-w-[200px]"
            value={cfg.fontSize}
            onChange={changeFontSize}
            options={[
              { value: "small", label: t("settings.small") },
              { value: "medium", label: t("settings.medium") },
              { value: "large", label: t("settings.large") },
            ]}
          />
          <span className="text-fs-12 text-ink-mute">Aa 14px</span>
        </div>
      </Card>

      <Card title={t("settings.language")} bodyClassName="space-y-sp-2">
        <div id="setting-appearance-language" data-setting-item className="max-w-[200px]">
          <Select
            aria-label={t("settings.language")}
            value={cfg.locale}
            onChange={changeLocale}
            options={[
              { value: "zh", label: "中文" },
              { value: "en", label: "English" },
            ]}
          />
        </div>
      </Card>
    </div>
  );
}

// settings-pages/AboutPage.tsx — 设置 → 关于。
//
// 版本号来自后端 get_app_version（env!("CARGO_PKG_VERSION")）；读取失败回退到
// 上次发布的版本号常量，保证页面始终有版本可显示。

import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { ROUTES } from "@/router/routes";
import { getAppVersion } from "@/lib/tauri";

const FALLBACK_VERSION = "0.5.0";

export function AboutPage() {
  const t = useT();
  const [version, setVersion] = useState<string>(FALLBACK_VERSION);

  useEffect(() => {
    let alive = true;
    void getAppVersion()
      .then((v) => {
        if (alive && typeof v === "string" && v.trim() !== "") setVersion(v);
      })
      .catch(() => {
        // 读取版本失败保持回退常量
      });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div className="space-y-sp-4">
      <Card bodyClassName="space-y-sp-3">
        <div className="flex items-center gap-sp-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-md)] bg-blue-50 text-fs-18 font-semibold text-blue-600">
            AI
          </div>
          <div className="min-w-0">
            <div className="text-fs-15 font-semibold text-ink">{t("app.title")}</div>
            <div id="setting-about-version" data-setting-item className="text-fs-12 text-ink-mute">
              {t("settings.about.version", { version })}
            </div>
          </div>
        </div>
        <p className="text-fs-13 leading-lh-body text-ink-dim">{t("settings.about.desc")}</p>
      </Card>

      <Card title={t("settings.about.runtime")} bodyClassName="space-y-sp-2">
        <p className="text-fs-13 text-ink">{t("settings.about.runtimeValue")}</p>
        <p className="text-fs-12 text-ink-mute">
          {t("settings.page.subtitle")} · {Object.keys(ROUTES).length} panels
        </p>
      </Card>

      <Card title={t("settings.page.data")} bodyClassName="space-y-sp-2">
        <p className="text-fs-12 leading-lh-body text-ink-mute">
          {t("settings.about.dataLocation")}
        </p>
        <Badge tone="success">local-first</Badge>
      </Card>
    </div>
  );
}

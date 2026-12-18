// settings-pages/DataPage.tsx — 设置 → 数据（导入导出 / 本地备份 / WebDAV）。
//
// DataManager 自带完整的保存与确认语义（每条备份操作即时生效），这里只做
// 分区包装：备份与 WebDAV 两个搜索锚点。DataManager 由 B5-V 接管，只 import。

import { useT } from "@/lib/i18n";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { DataManager } from "../DataManager";

export function DataPage() {
  const t = useT();
  return (
    <div className="space-y-sp-4">
      <p className="text-fs-12 text-ink-mute">{t("settings.dataHint")}</p>
      {/* DataManager 内部同时包含「本地备份」与「WebDAV」两块；搜索锚点共用同一容器，
          两个入口跳到这里后都能看见完整的数据面板。 */}
      <div id="setting-data-backup" data-setting-item>
        <Card
          title={
            <span className="flex items-center gap-sp-2">
              {t("data.localBackup")}
              <Badge tone="blue">{t("settings.instantTag")}</Badge>
            </span>
          }
        >
          <DataManager />
        </Card>
      </div>
    </div>
  );
}

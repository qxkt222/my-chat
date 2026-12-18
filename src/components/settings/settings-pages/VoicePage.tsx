// settings-pages/VoicePage.tsx — 设置 → 语音。
//
// 组件由 B5-V 交付（@/components/voice），包含模型档位、下载进度与录音设置。
// 本页只做分区包装，不改组件内部实现。

import { useT } from "@/lib/i18n";
import { Card } from "@/components/ui/Card";
import { VoiceSettings } from "@/components/voice";

export function VoicePage() {
  const t = useT();
  return (
    <div className="space-y-sp-4">
      <p className="text-fs-12 text-ink-mute">{t("settings.voiceHint")}</p>
      <div id="setting-voice" data-setting-item>
        <Card title={t("settings.voice")}>
          <VoiceSettings />
        </Card>
      </div>
    </div>
  );
}

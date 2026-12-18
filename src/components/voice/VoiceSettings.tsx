// components/voice/VoiceSettings.tsx — 设置里的语音面板（模型档位 + 状态）
//
// 挂载点由设置面板负责（不在本批修改 SettingsDialog）。组件自包含：
// 进入即检测一次模型状态，档位选择写入 localStorage，缺模型时可就地下载。

import { useEffect } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SectionCard } from "@/components/ui/Card";
import { Select } from "@/components/ui/Select";
import { showToast } from "@/components/ui/Toast";
import { useVoiceStore } from "@/stores/useVoiceStore";
import type { WhisperModelSize } from "@/lib/ipc/voice";
import { MODEL_LABEL, MODEL_SIZE_MB, voicePhaseLabel } from "./VoiceDownloadDialog";

const TIER_OPTIONS = (["tiny", "base", "small"] as const).map((value) => ({
  value,
  label: `${MODEL_LABEL[value]}（约 ${MODEL_SIZE_MB[value]}MB）`,
}));

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "—";
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb.toFixed(0)} MB`;
}

export function VoiceSettings() {
  const phase = useVoiceStore((s) => s.phase);
  const tier = useVoiceStore((s) => s.tier);
  const status = useVoiceStore((s) => s.status);
  const backendReady = useVoiceStore((s) => s.backendReady);
  const percent = useVoiceStore((s) => s.downloadPercent);
  const error = useVoiceStore((s) => s.error);
  const setTier = useVoiceStore((s) => s.setTier);
  const refreshStatus = useVoiceStore((s) => s.refreshStatus);
  const startDownload = useVoiceStore((s) => s.startDownload);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const downloading = phase === "downloading";
  const modelPresent = status?.modelPresent === true;
  const backendMissing = backendReady === false;

  const handleDownload = async () => {
    const ok = await startDownload();
    if (ok) {
      showToast("success", "语音模型下载完成");
      return;
    }
    const latest = useVoiceStore.getState().error;
    if (latest !== null) showToast("error", latest.message);
  };

  return (
    <SectionCard title="语音输入（本地 Whisper）">
      <div className="flex flex-col gap-sp-3">
        <div className="flex flex-wrap items-center gap-sp-2">
          {backendMissing ? (
            <Badge tone="danger">后端未就绪</Badge>
          ) : modelPresent ? (
            <Badge tone="success">已就绪</Badge>
          ) : (
            <Badge tone="warning">未下载模型</Badge>
          )}
          <span className="text-fs-12 text-ink-dim">{voicePhaseLabel(phase)}</span>
          {modelPresent && (
            <span className="text-fs-11 text-ink-mute">
              {formatBytes(status?.modelSize ?? 0)} · {status?.modelPath ?? ""}
            </span>
          )}
        </div>

        <label className="flex max-w-[360px] flex-col gap-sp-1">
          <span className="text-fs-12 text-ink-dim">模型档位</span>
          <Select
            value={tier}
            options={TIER_OPTIONS}
            onChange={(value) => {
              setTier(value as WhisperModelSize);
            }}
            disabled={downloading || backendMissing}
          />
          <span className="text-fs-11 text-ink-mute">
            档位越高识别越准、占用磁盘越多。切换档位后需要重新下载对应模型。
          </span>
        </label>

        {downloading && (
          <div className="flex max-w-[360px] flex-col gap-sp-1">
            <div className="flex items-center justify-between text-fs-12 text-ink-dim">
              <span>正在下载 {MODEL_LABEL[tier]}</span>
              <span>{percent}%</span>
            </div>
            <div
              className="h-2 overflow-hidden rounded-full bg-surface-2"
              role="progressbar"
              aria-label="模型下载进度"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <div
                className="h-full rounded-full bg-blue-500 transition-[width] duration-200"
                style={{ width: `${percent}%` }}
              />
            </div>
          </div>
        )}

        {error !== null && (
          <p
            role="alert"
            className="rounded-[var(--radius-sm)] bg-danger-bg p-sp-2 text-fs-12 text-danger"
          >
            {error.message}
          </p>
        )}

        <div className="flex items-center gap-sp-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void refreshStatus()}
            disabled={downloading}
          >
            重新检测
          </Button>
          {!modelPresent && !backendMissing && (
            <Button size="sm" onClick={() => void handleDownload()} disabled={downloading}>
              {downloading ? "下载中…" : "下载模型"}
            </Button>
          )}
        </div>
      </div>
    </SectionCard>
  );
}

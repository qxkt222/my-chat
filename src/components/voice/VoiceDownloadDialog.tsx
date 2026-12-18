// components/voice/VoiceDownloadDialog.tsx — 首次使用语音时的模型下载引导
//
// 产品默认 small（约 466MB）。下载期间进度来自 whisper-download-progress 事件；
// 取不到事件时进度条停在 0，但下载本身继续（wrapper 已把「订阅失败」与
// 「下载失败」分开）。取消按钮调用 whisper_cancel，后端未实现时也能让 UI
// 回到 needsModel，不会卡死。

import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { showToast } from "@/components/ui/Toast";
import { useVoiceStore, type VoicePhase } from "@/stores/useVoiceStore";
import type { WhisperModelSize } from "@/lib/ipc/voice";

/** 各档位的大致体积（展示文案用，真实大小以后端返回为准）。 */
export const MODEL_SIZE_MB: Record<WhisperModelSize, number> = {
  tiny: 75,
  base: 142,
  small: 466,
};

export const MODEL_LABEL: Record<WhisperModelSize, string> = {
  tiny: "轻量 tiny",
  base: "标准 base",
  small: "高质量 small",
};

const TIER_OPTIONS = (["tiny", "base", "small"] as const).map((value) => ({
  value,
  label: `${MODEL_LABEL[value]}（约 ${MODEL_SIZE_MB[value]}MB）`,
}));

interface Props {
  open: boolean;
  onClose: () => void;
}

export function VoiceDownloadDialog({ open, onClose }: Props) {
  const tier = useVoiceStore((s) => s.tier);
  const phase = useVoiceStore((s) => s.phase);
  const percent = useVoiceStore((s) => s.downloadPercent);
  const error = useVoiceStore((s) => s.error);
  const backendReady = useVoiceStore((s) => s.backendReady);
  const setTier = useVoiceStore((s) => s.setTier);
  const startDownload = useVoiceStore((s) => s.startDownload);
  const cancelDownload = useVoiceStore((s) => s.cancelDownload);
  const backendMissing = backendReady === false;
  const downloading = phase === "downloading";

  const handleDownload = async () => {
    const ok = await startDownload();
    if (ok) {
      showToast("success", "语音模型下载完成，现在可以开始录音了");
      onClose();
    } else {
      const latest = useVoiceStore.getState().error;
      if (latest !== null) showToast("error", latest.message);
    }
  };

  const handleCancel = async () => {
    await cancelDownload();
    showToast("info", "已取消下载");
  };

  return (
    <Dialog
      open={open}
      // 下载中不允许直接关掉弹窗：关掉后进度就看不到了，用户会以为没反应
      onClose={downloading ? () => undefined : onClose}
      title="语音输入需要先下载模型"
      footer={
        downloading ? (
          <Button variant="ghost" size="sm" onClick={() => void handleCancel()}>
            取消下载
          </Button>
        ) : (
          <>
            <Button variant="ghost" size="sm" onClick={onClose}>
              稍后再说
            </Button>
            <Button size="sm" disabled={backendMissing} onClick={() => void handleDownload()}>
              下载模型
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-sp-3">
        <p className="text-fs-13 leading-lh-body text-ink">
          语音识别在本机完成，模型下载后即可离线使用。默认档位为「高质量 small」（约
          466MB），你也可以先下载更小的档位试用。
        </p>

        {!downloading && (
          <label className="flex flex-col gap-sp-1">
            <span className="text-fs-12 text-ink-dim">模型档位</span>
            <Select
              value={tier}
              options={TIER_OPTIONS}
              onChange={(value) => {
                setTier(value as WhisperModelSize);
              }}
              disabled={backendMissing}
            />
          </label>
        )}

        {downloading && (
          <div className="flex flex-col gap-sp-1">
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
            <p className="text-fs-11 text-ink-mute">
              下载可能需要几分钟，期间请保持网络连接。模型只保存在本机，不会上传。
            </p>
          </div>
        )}

        {backendMissing && (
          <p
            role="alert"
            className="rounded-[var(--radius-sm)] bg-warning-bg p-sp-2 text-fs-12 text-warning"
          >
            后端未就绪：当前版本没有语音命令，暂时无法下载模型。
          </p>
        )}

        {error !== null && error.kind !== "backend" && (
          <p
            role="alert"
            className="rounded-[var(--radius-sm)] bg-danger-bg p-sp-2 text-fs-12 text-danger"
          >
            {error.message}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** 供测试与外部（如设置页）复用的阶段 → 文案映射。 */
export function voicePhaseLabel(phase: VoicePhase): string {
  switch (phase) {
    case "checking":
      return "正在检测语音模型…";
    case "needsModel":
      return "未下载语音模型";
    case "downloading":
      return "模型下载中";
    case "ready":
      return "语音输入就绪";
    case "recording":
      return "录音中";
    case "transcribing":
      return "正在转写…";
    default:
      return "语音输入未启用";
  }
}

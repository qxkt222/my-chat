// components/voice/VoiceInputButton.tsx — 输入框旁的麦克风按钮
//
// 挂在聊天输入框右侧（由 B2 对话面板消费，只传 onTranscribed）。点击后的
// 主流程：
//   首次 → 检测模型 → 缺失则打开下载引导（不直接下载，避免误触几百 MB）
//   就绪 → 开始录音 → 停止 → Blob 落临时文件 → whisper_transcribe → 回调文本
// 任何一步失败都 toast 中文原因；后端命令不存在时显示「后端未就绪」而不是崩。

import { useState } from "react";
import { Loader2, Mic, Square } from "lucide-react";
import { IconButton } from "@/components/ui/IconButton";
import { Button } from "@/components/ui/Button";
import { showToast } from "@/components/ui/Toast";
import { errorMessage } from "@/lib/ipc/voice";
import { useVoiceStore } from "@/stores/useVoiceStore";
import { useMediaRecorder, describeRecorderError } from "./useMediaRecorder";
import { saveRecordingToTemp } from "./persistRecording";
import { VoiceDownloadDialog } from "./VoiceDownloadDialog";

interface Props {
  /** 转写完成：把文本插入输入框光标处（由宿主组件实现） */
  onTranscribed: (text: string) => void;
  disabled?: boolean;
}

/** 秒数 → mm:ss（录音计时展示）。 */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
  const ss = String(seconds % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function WaveBars() {
  return (
    <div aria-hidden="true" className="flex h-5 items-end gap-[3px]">
      {[0, 1, 2, 3, 4].map((i) => (
        <span
          key={i}
          className="w-[3px] animate-pulse rounded-full bg-blue-500"
          style={{
            height: `${6 + (i % 3) * 5}px`,
            animationDelay: `${i * 120}ms`,
          }}
        />
      ))}
    </div>
  );
}

export function VoiceInputButton({ onTranscribed, disabled = false }: Props) {
  const [guideOpen, setGuideOpen] = useState(false);
  const phase = useVoiceStore((s) => s.phase);
  const refreshStatus = useVoiceStore((s) => s.refreshStatus);
  const beginRecording = useVoiceStore((s) => s.beginRecording);
  const cancelRecording = useVoiceStore((s) => s.cancelRecording);
  const recordingFailed = useVoiceStore((s) => s.recordingFailed);
  const transcribe = useVoiceStore((s) => s.transcribe);
  const recorder = useMediaRecorder();

  const finishRecording = async () => {
    let blob: Blob;
    try {
      blob = await recorder.stop();
    } catch (err) {
      const message = describeRecorderError(err);
      recordingFailed(message);
      showToast("error", message);
      return;
    }

    // MediaRecorder 在设备异常时可能只给一个空 Blob；后端会以「文件为空」拒绝，
    // 这里提前拦下并给出更贴近原因的提示
    if (blob.size === 0) {
      cancelRecording();
      showToast("info", "没有录到音频，请检查麦克风后重试");
      return;
    }

    try {
      const audioPath = await saveRecordingToTemp(blob);
      const text = await transcribe(audioPath);
      if (text === null) {
        const latest = useVoiceStore.getState().error;
        if (latest !== null) showToast("error", latest.message);
        return;
      }
      const trimmed = text.trim();
      if (trimmed === "") {
        showToast("info", "没有识别到语音内容，请再试一次");
        return;
      }
      onTranscribed(trimmed);
      showToast("success", "语音已转写并插入输入框");
    } catch (err) {
      const message = `保存录音失败：${errorMessage(err)}`;
      recordingFailed(message);
      showToast("error", message);
    }
  };

  const startFlow = async () => {
    if (useVoiceStore.getState().backendReady === null) {
      await refreshStatus();
    }
    const state = useVoiceStore.getState();

    if (state.backendReady === false) {
      showToast("error", "后端未就绪，语音输入暂不可用");
      return;
    }
    if (state.status?.modelPresent !== true) {
      setGuideOpen(true);
      return;
    }
    if (!recorder.supported) {
      const message =
        "当前环境不支持网页录音（MediaRecorder 不可用），请检查 WebView2 组件或改用桌面端录音";
      recordingFailed(message);
      showToast("error", message);
      return;
    }

    try {
      await recorder.start();
      beginRecording();
    } catch (err) {
      const message = describeRecorderError(err);
      recordingFailed(message);
      showToast("error", message);
    }
  };

  const handleMicClick = () => {
    if (phase === "recording") {
      void finishRecording();
      return;
    }
    if (phase === "transcribing") return;
    void startFlow();
  };

  const handleCancelRecording = () => {
    recorder.cancel();
    cancelRecording();
  };

  const recording = phase === "recording";
  const transcribing = phase === "transcribing";
  const label = recording ? "停止录音" : transcribing ? "正在转写" : "语音输入";

  return (
    <div className="relative" data-testid="voice-input">
      <IconButton
        icon={
          recording ? (
            <Square className="h-4 w-4" />
          ) : transcribing ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Mic className="h-4 w-4" />
          )
        }
        label={label}
        onClick={handleMicClick}
        disabled={disabled || transcribing}
        className={recording ? "bg-blue-50 text-blue-600" : undefined}
      />

      {recording && (
        <div
          role="status"
          aria-live="polite"
          className="absolute bottom-full right-0 z-30 mb-sp-2 flex items-center gap-sp-2 rounded-[var(--radius-md)] border border-line bg-surface px-sp-2 py-sp-1 shadow-[var(--shadow-pop)]"
        >
          <span className="text-fs-12 tabular-nums text-ink">
            {formatDuration(recorder.seconds)}
          </span>
          <WaveBars />
          <Button size="sm" variant="primary" onClick={() => void finishRecording()}>
            停止
          </Button>
          <Button size="sm" variant="ghost" onClick={handleCancelRecording}>
            取消
          </Button>
        </div>
      )}

      <VoiceDownloadDialog open={guideOpen} onClose={() => setGuideOpen(false)} />
    </div>
  );
}

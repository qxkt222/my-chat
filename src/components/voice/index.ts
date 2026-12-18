// components/voice — 语音输入对外入口
//
// B2 对话面板挂载 <VoiceInputButton onTranscribed={insertAtCursor} />；
// 设置面板挂载 <VoiceSettings />。其余组件（下载引导、录音 hook）由本模块内部使用。

export { VoiceInputButton, formatDuration } from "./VoiceInputButton";
export { VoiceSettings } from "./VoiceSettings";
export {
  VoiceDownloadDialog,
  voicePhaseLabel,
  MODEL_LABEL,
  MODEL_SIZE_MB,
} from "./VoiceDownloadDialog";
export {
  useMediaRecorder,
  isMediaRecorderSupported,
  describeRecorderError,
} from "./useMediaRecorder";
export { saveRecordingToTemp, bytesToBase64, voiceTempDir } from "./persistRecording";

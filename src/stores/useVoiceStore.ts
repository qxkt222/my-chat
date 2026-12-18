// stores/useVoiceStore.ts — 本地 Whisper 语音输入状态机（docs/ui-redesign.md §8.2）
//
// 状态机：
//   idle ──refreshStatus──▶ checking ──有模型──▶ ready
//                                      └无模型──▶ needsModel ──startDownload──▶ downloading ──▶ ready
//   ready ──beginRecording──▶ recording ──transcribe──▶ transcribing ──▶ ready
//   任意阶段的后端缺失 ──▶ idle + backendReady=false（UI 显示「后端未就绪」）
//
// 录音本身（MediaRecorder）留在组件层：它依赖浏览器 API，放进 store 会让
// 单元测试必须伪造 window，且 store 在应用生命周期里是单例，容易夹带设备
// 句柄。store 只负责「阶段、模型状态、下载进度、错误」这些纯数据。

import { create } from "zustand";
import {
  errorMessage,
  isBackendUnavailable,
  onWhisperDownloadProgress,
  whisperCancel,
  whisperDownloadModel,
  whisperStatus,
  whisperTranscribe,
  type WhisperModelSize,
  type WhisperStatus,
} from "@/lib/ipc/voice";

export type VoicePhase =
  | "idle" // 尚未检测或后端不可用
  | "checking" // 正在查询模型状态
  | "needsModel" // 后端可用，但模型未下载
  | "downloading"
  | "ready" // 模型就绪，可录音
  | "recording"
  | "transcribing";

export type VoiceErrorKind = "backend" | "download" | "permission" | "transcribe" | "unknown";

export interface VoiceError {
  kind: VoiceErrorKind;
  message: string;
}

interface VoiceState {
  phase: VoicePhase;
  tier: WhisperModelSize;
  status: WhisperStatus | null;
  /** null = 尚未检测；false = 后端命令不存在；true = 后端可用 */
  backendReady: boolean | null;
  downloadPercent: number;
  error: VoiceError | null;
  /** 用户点了「取消下载」后置位，用来吞掉下载命令的取消错误 */
  cancelRequested: boolean;

  setTier: (tier: WhisperModelSize) => void;
  refreshStatus: () => Promise<void>;
  startDownload: () => Promise<boolean>;
  cancelDownload: () => Promise<void>;
  beginRecording: () => void;
  cancelRecording: () => void;
  recordingFailed: (message: string) => void;
  transcribe: (audioPath: string) => Promise<string | null>;
  cancelTranscription: () => Promise<void>;
  clearError: () => void;
  reset: () => void;
}

const TIER_KEY = "voice.modelTier";
const TIERS: readonly WhisperModelSize[] = ["tiny", "base", "small"];

/** 读取上次选择的档位；localStorage 不可用（Node 测试）时回落到默认 small。 */
export function readModelTier(): WhisperModelSize {
  try {
    const stored = localStorage.getItem(TIER_KEY);
    if (stored !== null && (TIERS as readonly string[]).includes(stored)) {
      return stored as WhisperModelSize;
    }
  } catch {
    // 隐私模式 / 非浏览器环境：用默认值即可，不影响功能
  }
  return "small";
}

function persistTier(tier: WhisperModelSize) {
  try {
    localStorage.setItem(TIER_KEY, tier);
  } catch {
    // 存不下就只在本次会话生效
  }
}

/** 模型就绪与否决定回到哪个阶段；录音中/转写中不能被状态刷新打断。 */
function settledPhase(status: WhisperStatus | null): VoicePhase {
  return status?.modelPresent === true ? "ready" : "needsModel";
}

const INITIAL = {
  phase: "idle" as VoicePhase,
  tier: readModelTier(),
  status: null as WhisperStatus | null,
  backendReady: null as boolean | null,
  downloadPercent: 0,
  error: null as VoiceError | null,
  cancelRequested: false,
};

export const useVoiceStore = create<VoiceState>((set, get) => ({
  ...INITIAL,

  setTier: (tier) => {
    persistTier(tier);
    set({ tier });
  },

  refreshStatus: async () => {
    const { phase } = get();
    // 正在做的事不能被一次状态查询覆盖（否则进度条/计时会闪回）
    if (phase === "recording" || phase === "transcribing" || phase === "downloading") {
      return;
    }
    set({ phase: "checking", error: null });
    try {
      const status = await whisperStatus();
      set({
        status,
        backendReady: true,
        phase: settledPhase(status),
        error: null,
      });
    } catch (err) {
      if (isBackendUnavailable(err)) {
        set({
          backendReady: false,
          phase: "idle",
          status: null,
          error: { kind: "backend", message: "后端未就绪，语音输入暂不可用" },
        });
      } else {
        set({
          backendReady: true,
          phase: "idle",
          error: { kind: "unknown", message: `读取语音模型状态失败：${errorMessage(err)}` },
        });
      }
    }
  },

  startDownload: async () => {
    const { tier } = get();
    set({ phase: "downloading", downloadPercent: 0, error: null, cancelRequested: false });

    // 订阅失败不影响下载本身（WebView 事件偶发不可用）
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await onWhisperDownloadProgress((percent) => {
        set({ downloadPercent: percent });
      });
    } catch {
      unlisten = undefined;
    }

    try {
      await whisperDownloadModel(tier);
      const status = await whisperStatus();
      set({
        status,
        backendReady: true,
        phase: settledPhase(status),
        downloadPercent: 100,
        error: null,
      });
      return true;
    } catch (err) {
      if (get().cancelRequested) {
        // 取消是用户意图，不显示成错误
        set({ phase: "needsModel", downloadPercent: 0, error: null, cancelRequested: false });
        return false;
      }
      if (isBackendUnavailable(err)) {
        set({
          backendReady: false,
          phase: "idle",
          downloadPercent: 0,
          error: { kind: "backend", message: "后端未就绪，无法下载语音模型" },
        });
      } else {
        set({
          phase: "needsModel",
          downloadPercent: 0,
          error: { kind: "download", message: `模型下载失败：${errorMessage(err)}` },
        });
      }
      return false;
    } finally {
      unlisten?.();
    }
  },

  cancelDownload: async () => {
    set({ cancelRequested: true, phase: "needsModel", downloadPercent: 0 });
    try {
      await whisperCancel();
    } catch {
      // 后端没有单独的下载取消命令；失败也不阻塞 UI 回到可用状态
    }
  },

  beginRecording: () => {
    set({ phase: "recording", error: null });
  },

  cancelRecording: () => {
    set({ phase: settledPhase(get().status), error: null });
  },

  recordingFailed: (message) => {
    set({
      phase: settledPhase(get().status),
      error: { kind: "permission", message },
    });
  },

  transcribe: async (audioPath) => {
    if (get().backendReady === false) {
      set({ error: { kind: "backend", message: "后端未就绪，无法转写语音" } });
      return null;
    }
    set({ phase: "transcribing", error: null });
    try {
      const text = await whisperTranscribe(audioPath);
      set({ phase: settledPhase(get().status) });
      return text;
    } catch (err) {
      if (isBackendUnavailable(err)) {
        set({
          backendReady: false,
          phase: "idle",
          error: { kind: "backend", message: "后端未就绪，无法转写语音" },
        });
      } else {
        set({
          phase: settledPhase(get().status),
          error: { kind: "transcribe", message: `语音转写失败：${errorMessage(err)}` },
        });
      }
      return null;
    }
  },

  cancelTranscription: async () => {
    set({ phase: settledPhase(get().status) });
    try {
      await whisperCancel();
    } catch {
      // 取消是尽力而为：后端已经结束或不可用时都应该让 UI 回到可用状态
    }
  },

  clearError: () => set({ error: null }),

  reset: () => set({ ...INITIAL, tier: readModelTier() }),
}));

// stores/useVoiceStore.test.ts — 语音状态机
//
// 覆盖：模型检测（有/无/后端缺失）、下载进度与取消、录音阶段流转、
// 转写成功/失败。录音设备本身在组件测试里验证，这里只钉纯状态。

import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  whisperStatus: vi.fn(),
  whisperDownloadModel: vi.fn(),
  whisperTranscribe: vi.fn(),
  whisperCancel: vi.fn(),
  onWhisperDownloadProgress: vi.fn(),
}));

vi.mock("@/lib/ipc/voice", () => ({
  whisperStatus: mocks.whisperStatus,
  whisperDownloadModel: mocks.whisperDownloadModel,
  whisperTranscribe: mocks.whisperTranscribe,
  whisperCancel: mocks.whisperCancel,
  onWhisperDownloadProgress: mocks.onWhisperDownloadProgress,
  isBackendUnavailable: (err: unknown) =>
    err instanceof Error && /not found|__TAURI_INTERNALS__/.test(err.message),
  errorMessage: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  BackendUnavailableError: class BackendUnavailableError extends Error {},
}));

import { useVoiceStore } from "./useVoiceStore";

const PRESENT = {
  modelPresent: true,
  modelPath: "C:/data/whisper/ggml-small.bin",
  modelSize: 488_000_000,
};
const ABSENT = { modelPresent: false, modelPath: "C:/data/whisper/ggml-small.bin", modelSize: 0 };

function resetStore() {
  useVoiceStore.setState({
    phase: "idle",
    status: null,
    backendReady: null,
    downloadPercent: 0,
    error: null,
    cancelRequested: false,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetStore();
  mocks.onWhisperDownloadProgress.mockResolvedValue(() => undefined);
  mocks.whisperCancel.mockResolvedValue(undefined);
});

describe("useVoiceStore — 模型检测", () => {
  it("模型存在时进入 ready", async () => {
    mocks.whisperStatus.mockResolvedValue(PRESENT);
    await useVoiceStore.getState().refreshStatus();

    const state = useVoiceStore.getState();
    expect(state.phase).toBe("ready");
    expect(state.backendReady).toBe(true);
    expect(state.status?.modelPresent).toBe(true);
  });

  it("模型缺失时进入 needsModel（不自动下载）", async () => {
    mocks.whisperStatus.mockResolvedValue(ABSENT);
    await useVoiceStore.getState().refreshStatus();

    expect(useVoiceStore.getState().phase).toBe("needsModel");
    expect(useVoiceStore.getState().backendReady).toBe(true);
    expect(mocks.whisperDownloadModel).not.toHaveBeenCalled();
  });

  it("后端命令不存在时回到 idle 并标记 backendReady=false，不抛错", async () => {
    mocks.whisperStatus.mockRejectedValue(new Error("Command whisper_status not found"));

    await expect(useVoiceStore.getState().refreshStatus()).resolves.toBeUndefined();

    const state = useVoiceStore.getState();
    expect(state.phase).toBe("idle");
    expect(state.backendReady).toBe(false);
    expect(state.error?.kind).toBe("backend");
  });
});

describe("useVoiceStore — 模型下载", () => {
  it("下载中接收进度事件，完成后进入 ready", async () => {
    let emitProgress: ((percent: number) => void) | undefined;
    mocks.onWhisperDownloadProgress.mockImplementation((cb: (percent: number) => void) => {
      emitProgress = cb;
      return Promise.resolve(() => undefined);
    });
    mocks.whisperDownloadModel.mockImplementation(async () => {
      emitProgress?.(42);
      emitProgress?.(100);
    });
    mocks.whisperStatus.mockResolvedValue(PRESENT);

    const ok = await useVoiceStore.getState().startDownload();

    expect(ok).toBe(true);
    expect(mocks.whisperDownloadModel).toHaveBeenCalledWith("small");
    expect(useVoiceStore.getState().phase).toBe("ready");
    expect(useVoiceStore.getState().downloadPercent).toBe(100);
  });

  it("下载失败时回到 needsModel 并给出 download 错误", async () => {
    mocks.whisperDownloadModel.mockRejectedValue(new Error("连接超时"));

    const ok = await useVoiceStore.getState().startDownload();

    expect(ok).toBe(false);
    const state = useVoiceStore.getState();
    expect(state.phase).toBe("needsModel");
    expect(state.error?.kind).toBe("download");
    expect(state.error?.message).toContain("连接超时");
  });

  it("用户取消后不把取消当成错误", async () => {
    let rejectDownload: ((err: Error) => void) | undefined;
    mocks.whisperDownloadModel.mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectDownload = reject;
        })
    );

    const pending = useVoiceStore.getState().startDownload();
    await Promise.resolve();
    await useVoiceStore.getState().cancelDownload();
    rejectDownload?.(new Error("已取消"));
    const ok = await pending;

    expect(ok).toBe(false);
    expect(mocks.whisperCancel).toHaveBeenCalledTimes(1);
    expect(useVoiceStore.getState().phase).toBe("needsModel");
    expect(useVoiceStore.getState().error).toBeNull();
  });
});

describe("useVoiceStore — 录音与转写", () => {
  it("beginRecording / cancelRecording 在 ready 与 recording 之间流转", async () => {
    mocks.whisperStatus.mockResolvedValue(PRESENT);
    await useVoiceStore.getState().refreshStatus();

    useVoiceStore.getState().beginRecording();
    expect(useVoiceStore.getState().phase).toBe("recording");

    useVoiceStore.getState().cancelRecording();
    expect(useVoiceStore.getState().phase).toBe("ready");
  });

  it("录音失败回到 ready 并记录权限错误", async () => {
    mocks.whisperStatus.mockResolvedValue(PRESENT);
    await useVoiceStore.getState().refreshStatus();
    useVoiceStore.getState().beginRecording();

    useVoiceStore.getState().recordingFailed("麦克风权限被拒绝");

    expect(useVoiceStore.getState().phase).toBe("ready");
    expect(useVoiceStore.getState().error?.kind).toBe("permission");
  });

  it("转写成功返回文本并回到 ready", async () => {
    mocks.whisperStatus.mockResolvedValue(PRESENT);
    await useVoiceStore.getState().refreshStatus();
    mocks.whisperTranscribe.mockResolvedValue("你好，世界");

    const text = await useVoiceStore.getState().transcribe("/tmp/rec.webm");

    expect(text).toBe("你好，世界");
    expect(mocks.whisperTranscribe).toHaveBeenCalledWith("/tmp/rec.webm");
    expect(useVoiceStore.getState().phase).toBe("ready");
  });

  it("转写失败返回 null 并记录 transcribe 错误", async () => {
    mocks.whisperStatus.mockResolvedValue(PRESENT);
    await useVoiceStore.getState().refreshStatus();
    mocks.whisperTranscribe.mockRejectedValue(new Error("模型文件损坏"));

    const text = await useVoiceStore.getState().transcribe("/tmp/rec.webm");

    expect(text).toBeNull();
    const state = useVoiceStore.getState();
    expect(state.phase).toBe("ready");
    expect(state.error?.kind).toBe("transcribe");
    expect(state.error?.message).toContain("模型文件损坏");
  });

  it("后端未就绪时转写直接返回 null，不调用后端命令", async () => {
    useVoiceStore.setState({ backendReady: false });

    const text = await useVoiceStore.getState().transcribe("/tmp/rec.webm");

    expect(text).toBeNull();
    expect(mocks.whisperTranscribe).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().error?.kind).toBe("backend");
  });
});

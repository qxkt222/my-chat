// @vitest-environment jsdom
//
// VoiceInputButton 的端到端行为（不含真实麦克风）：
//   1. 模型缺失 → 打开下载引导，确认后调 whisper_download_model；
//   2. 模型就绪 → getUserMedia → recording；停止后落临时文件并转写，
//      文本通过 onTranscribed 回传；
//   3. 后端未就绪 → toast 说明，不碰录音设备；
//   4. 环境不支持 MediaRecorder → 明确降级提示；
//   5. 空转写结果不插入输入框。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  whisperStatus: vi.fn(),
  whisperDownloadModel: vi.fn(),
  whisperTranscribe: vi.fn(),
  whisperCancel: vi.fn(),
  onWhisperDownloadProgress: vi.fn(),
  saveRecordingToTemp: vi.fn(),
  showToast: vi.fn(),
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

vi.mock("./persistRecording", () => ({
  saveRecordingToTemp: mocks.saveRecordingToTemp,
}));

vi.mock("@/components/ui/Toast", () => ({ showToast: mocks.showToast }));

import { VoiceInputButton, formatDuration } from "./VoiceInputButton";
import { useVoiceStore } from "@/stores/useVoiceStore";

const PRESENT = { modelPresent: true, modelPath: "C:/whisper/ggml-small.bin", modelSize: 1 };
const ABSENT = { modelPresent: false, modelPath: "C:/whisper/ggml-small.bin", modelSize: 0 };

class FakeMediaRecorder {
  static isTypeSupported() {
    return true;
  }
  state = "inactive";
  mimeType = "audio/webm";
  private listeners = new Map<string, Array<(event: unknown) => void>>();

  constructor(_stream: unknown, _options?: unknown) {
    void _stream;
    void _options;
  }
  addEventListener(type: string, cb: (event: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    const dataEvent = { data: new Blob(["voice"], { type: "audio/webm" }) };
    this.listeners.get("dataavailable")?.forEach((cb) => cb(dataEvent));
    this.listeners.get("stop")?.forEach((cb) => cb({ type: "stop" }));
  }
}

const originalMediaDevices = navigator.mediaDevices;

function installRecorder() {
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [] });
  Object.defineProperty(navigator, "mediaDevices", {
    value: { getUserMedia },
    configurable: true,
  });
  return getUserMedia;
}

function setReadyState() {
  useVoiceStore.setState({
    phase: "ready",
    backendReady: true,
    status: PRESENT,
    error: null,
    downloadPercent: 0,
    cancelRequested: false,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.onWhisperDownloadProgress.mockResolvedValue(() => undefined);
  mocks.whisperDownloadModel.mockResolvedValue(undefined);
  mocks.whisperStatus.mockResolvedValue(PRESENT);
  mocks.whisperTranscribe.mockResolvedValue("你好，世界");
  mocks.whisperCancel.mockResolvedValue(undefined);
  mocks.saveRecordingToTemp.mockResolvedValue("/app/voice-temp/rec.webm");
  useVoiceStore.setState({
    phase: "idle",
    backendReady: null,
    status: null,
    error: null,
    downloadPercent: 0,
    cancelRequested: false,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, "mediaDevices", {
    value: originalMediaDevices,
    configurable: true,
  });
});

describe("VoiceInputButton — 模型下载引导", () => {
  it("模型缺失时打开引导，确认后按当前档位下载", async () => {
    useVoiceStore.setState({ phase: "needsModel", backendReady: true, status: ABSENT });
    render(<VoiceInputButton onTranscribed={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "语音输入" }));

    expect(await screen.findByText("语音输入需要先下载模型")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "下载模型" }));

    await waitFor(() => {
      expect(mocks.whisperDownloadModel).toHaveBeenCalledWith("small");
    });
    await waitFor(() => {
      expect(mocks.showToast).toHaveBeenCalledWith("success", expect.stringContaining("下载完成"));
    });
  });
});

describe("VoiceInputButton — 录音与转写", () => {
  it("录音→停止→保存→转写→插入输入框", async () => {
    const getUserMedia = installRecorder();
    setReadyState();
    const onTranscribed = vi.fn();
    render(<VoiceInputButton onTranscribed={onTranscribed} />);

    fireEvent.click(screen.getByRole("button", { name: "语音输入" }));

    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(useVoiceStore.getState().phase).toBe("recording"));
    expect(screen.getByRole("button", { name: "停止录音" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "停止" }));

    await waitFor(() => expect(onTranscribed).toHaveBeenCalledWith("你好，世界"));
    expect(mocks.saveRecordingToTemp).toHaveBeenCalledTimes(1);
    expect(mocks.whisperTranscribe).toHaveBeenCalledWith("/app/voice-temp/rec.webm");
    expect(useVoiceStore.getState().phase).toBe("ready");
  });

  it("转写结果为空时不插入输入框", async () => {
    installRecorder();
    mocks.whisperTranscribe.mockResolvedValue("   ");
    setReadyState();
    const onTranscribed = vi.fn();
    render(<VoiceInputButton onTranscribed={onTranscribed} />);

    fireEvent.click(screen.getByRole("button", { name: "语音输入" }));
    await waitFor(() => expect(useVoiceStore.getState().phase).toBe("recording"));
    fireEvent.click(screen.getByRole("button", { name: "停止" }));

    await waitFor(() => {
      expect(mocks.showToast).toHaveBeenCalledWith("info", expect.stringContaining("没有识别到"));
    });
    expect(onTranscribed).not.toHaveBeenCalled();
  });
});

describe("VoiceInputButton — 降级与错误", () => {
  it("后端未就绪时提示且不打开录音设备", () => {
    useVoiceStore.setState({ phase: "idle", backendReady: false, status: null });
    render(<VoiceInputButton onTranscribed={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "语音输入" }));

    expect(mocks.showToast).toHaveBeenCalledWith("error", "后端未就绪，语音输入暂不可用");
  });

  it("环境不支持 MediaRecorder 时给出降级提示", () => {
    setReadyState();
    render(<VoiceInputButton onTranscribed={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "语音输入" }));

    expect(mocks.showToast).toHaveBeenCalledWith(
      "error",
      expect.stringContaining("不支持网页录音")
    );
    expect(useVoiceStore.getState().error?.kind).toBe("permission");
    expect(useVoiceStore.getState().phase).toBe("ready");
  });
});

describe("formatDuration", () => {
  it("按 mm:ss 补零", () => {
    expect(formatDuration(0)).toBe("00:00");
    expect(formatDuration(65)).toBe("01:05");
    expect(formatDuration(3599)).toBe("59:59");
  });
});

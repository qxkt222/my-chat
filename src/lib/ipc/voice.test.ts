// lib/ipc/voice.test.ts — Whisper wrapper 的 IPC 契约
//
// 钉三件事：
//   1. 参数名（audioPath / size）与命令名和后端冻结契约一致；
//   2. status 字段同时接受 camelCase 与 snake_case，后端 rename 策略变了 UI 也不瞎；
//   3. 「命令不存在」统一翻译成 BackendUnavailableError，UI 才能显示后端未就绪。

import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));

import {
  BackendUnavailableError,
  isBackendUnavailable,
  onWhisperDownloadProgress,
  whisperDownloadModel,
  whisperStatus,
  whisperTranscribe,
} from "./voice";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("whisperStatus", () => {
  it("接受 camelCase 字段", async () => {
    mocks.invoke.mockResolvedValue({
      modelPresent: true,
      modelPath: "C:/whisper/small.bin",
      modelSize: 123,
    });
    await expect(whisperStatus()).resolves.toEqual({
      modelPresent: true,
      modelPath: "C:/whisper/small.bin",
      modelSize: 123,
    });
  });

  it("接受 snake_case 字段（后端未加 rename_all 时）", async () => {
    mocks.invoke.mockResolvedValue({
      model_present: false,
      model_path: "C:/whisper/small.bin",
      model_size: 0,
    });
    await expect(whisperStatus()).resolves.toEqual({
      modelPresent: false,
      modelPath: "C:/whisper/small.bin",
      modelSize: 0,
    });
  });

  it("字段缺失时回落为未下载", async () => {
    mocks.invoke.mockResolvedValue({});
    await expect(whisperStatus()).resolves.toEqual({
      modelPresent: false,
      modelPath: "",
      modelSize: 0,
    });
  });
});

describe("命令参数与错误分类", () => {
  it("whisper_download_model 传 size", async () => {
    mocks.invoke.mockResolvedValue(undefined);
    await whisperDownloadModel("base");
    expect(mocks.invoke).toHaveBeenCalledWith("whisper_download_model", { size: "base" });
  });

  it("whisper_transcribe 传 camelCase audioPath", async () => {
    mocks.invoke.mockResolvedValue("文本");
    await whisperTranscribe("C:/tmp/rec.webm");
    expect(mocks.invoke).toHaveBeenCalledWith("whisper_transcribe", {
      audioPath: "C:/tmp/rec.webm",
    });
  });

  it("命令未注册 → BackendUnavailableError", async () => {
    mocks.invoke.mockRejectedValue("Command whisper_status not found");
    await expect(whisperStatus()).rejects.toBeInstanceOf(BackendUnavailableError);
    expect(isBackendUnavailable(new Error("Command whisper_status not found"))).toBe(true);
  });

  it("业务错误原样上抛，不误判为后端缺失", async () => {
    mocks.invoke.mockRejectedValue(new Error("模型文件损坏"));
    await expect(whisperTranscribe("x.webm")).rejects.toThrow("模型文件损坏");
    expect(isBackendUnavailable(new Error("模型文件损坏"))).toBe(false);
  });
});

describe("onWhisperDownloadProgress", () => {
  it("把事件 payload 的 percent 规整到 0..100 后回调", async () => {
    let handler: ((event: { payload: { percent: number } }) => void) | undefined;
    mocks.listen.mockImplementation((_name: string, cb: typeof handler) => {
      handler = cb;
      return Promise.resolve(() => undefined);
    });

    const received: number[] = [];
    await onWhisperDownloadProgress((percent) => received.push(percent));
    handler?.({ payload: { percent: 140 } });
    handler?.({ payload: { percent: -3 } });
    handler?.({ payload: { percent: 42 } });

    expect(received).toEqual([100, 0, 42]);
  });
});

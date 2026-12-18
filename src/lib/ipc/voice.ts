// lib/ipc/voice.ts — 本地 Whisper 语音输入的前端 wrapper（docs/ui-redesign.md §8.2）
//
// 后端命令由 B5-BE 并行实现，命令名与参数已冻结：
//   whisper_status / whisper_download_model / whisper_transcribe / whisper_cancel
//   事件 whisper-download-progress {percent}
//
// 这里把「命令尚未注册」统一翻译成 BackendUnavailableError：UI 只需要判断
// 这一种错误就能展示「后端未就绪」，而不是把 Tauri 的英文报错直接甩给用户。

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** 可选模型档位。small 是产品默认（约 466MB）。 */
export type WhisperModelSize = "tiny" | "base" | "small";

export interface WhisperStatus {
  /** 模型文件是否已下载到本机 */
  modelPresent: boolean;
  /** 模型文件绝对路径；未下载时后端返回计划路径 */
  modelPath: string;
  /** 模型文件字节数；未下载时为 0 */
  modelSize: number;
}

export interface WhisperDownloadProgress {
  percent: number;
}

/** 后端命令未注册 / 应用不在 Tauri 环境里时抛出，UI 据此显示「后端未就绪」。 */
export class BackendUnavailableError extends Error {
  readonly command: string;

  constructor(command: string) {
    super(`后端未就绪：${command} 命令不可用`);
    this.name = "BackendUnavailableError";
    this.command = command;
  }
}

/**
 * 判断一个错误是否意味着「后端命令根本不存在」。
 *
 * Tauri v2 对未注册命令的报错形如 `Command xxx not found`；在非 Tauri 环境
 * （浏览器里跑 Vite）里 invoke 会因读不到 __TAURI_INTERNALS__ 抛 TypeError。
 * 两类都归为「后端未就绪」，其余错误（网络、参数、业务失败）原样上抛。
 */
export function isBackendUnavailable(err: unknown): boolean {
  if (err instanceof BackendUnavailableError) return true;
  const message = err instanceof Error ? err.message : String(err);
  return /__TAURI_INTERNALS__|reading 'invoke'|command\s+[\w-]+\s+not found|unknown command|command\s+[\w-]+\s+not (?:registered|allowed)/i.test(
    message
  );
}

/** 把任意错误转成可展示的一行文本（保留后端的中文提示）。 */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/** 统一 invoke：补错误分类，避免每个调用点复制一遍 try/catch。 */
async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (err) {
    if (isBackendUnavailable(err)) throw new BackendUnavailableError(command);
    throw err;
  }
}

/** 后端若未加 serde(rename_all="camelCase")，字段会是 snake_case；两种都认。 */
interface RawWhisperStatus {
  modelPresent?: boolean;
  modelPath?: string;
  modelSize?: number;
  model_present?: boolean;
  model_path?: string;
  model_size?: number;
}

/** 查询模型状态（是否存在、路径、大小）。 */
export async function whisperStatus(): Promise<WhisperStatus> {
  const raw = await call<RawWhisperStatus>("whisper_status");
  return {
    modelPresent: raw.modelPresent ?? raw.model_present ?? false,
    modelPath: raw.modelPath ?? raw.model_path ?? "",
    modelSize: raw.modelSize ?? raw.model_size ?? 0,
  };
}

/** 下载指定档位的模型；进度通过 whisper-download-progress 事件推送。 */
export function whisperDownloadModel(size: WhisperModelSize): Promise<void> {
  return call<void>("whisper_download_model", { size });
}

/** 转写一个本地音频文件；后端返回纯文本。 */
export function whisperTranscribe(audioPath: string): Promise<string> {
  return call<string>("whisper_transcribe", { audioPath });
}

/** 取消正在进行的转写（或下载）。 */
export function whisperCancel(): Promise<void> {
  return call<void>("whisper_cancel");
}

/**
 * 订阅下载进度。返回取消订阅函数。
 *
 * 注意：listen 本身也是异步的；在非 Tauri 环境里会失败。调用方应当把
 * 「订阅失败」与「下载失败」分开处理——拿不到进度条时下载仍可继续。
 */
export function onWhisperDownloadProgress(handler: (percent: number) => void): Promise<UnlistenFn> {
  return listen<WhisperDownloadProgress>("whisper-download-progress", (event) => {
    const percent = Number(event.payload?.percent);
    if (Number.isFinite(percent)) handler(Math.min(100, Math.max(0, percent)));
  });
}

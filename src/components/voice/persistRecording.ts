// components/voice/persistRecording.ts — 把 MediaRecorder 的 Blob 落成临时文件
//
// 后端 whisper_transcribe 接收的是「本地文件路径」，不接受内存里的音频数据。
// 前端能复用的既有能力是 write_file_bytes(base64) + get_app_dir()，因此：
//   应用数据目录/voice-temp/rec-<时间戳>.webm
// 每次录音都会产生一个小文件；后端转写完成后由后端或系统清理（前端不做
// 删除，避免和后端正在读的文件抢句柄）。

import { createDir, getAppDir, writeFileBytes } from "@/lib/ipc/fs";

/** Uint8Array → base64。分块处理，避免超大参数触发调用栈上限。 */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x2000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** 录音临时目录（与应用数据同盘，避免跨盘复制）。 */
export function voiceTempDir(appDir: string): string {
  const base = appDir.replace(/[\\/]+$/, "");
  return `${base}\\voice-temp`;
}

/**
 * 把录音 Blob 写入临时目录并返回绝对路径。
 *
 * create_dir 在目录已存在时可能报错；这属于正常情况，忽略即可——真正的
 * 失败会在 write_file_bytes 上暴露（权限/磁盘满）。
 */
export async function saveRecordingToTemp(blob: Blob): Promise<string> {
  const appDir = await getAppDir();
  const dir = voiceTempDir(appDir);
  try {
    await createDir(dir);
  } catch {
    // 目录已存在或无权限创建子目录：继续尝试写文件，让错误在写入处集中报
  }
  const suffix = Math.random().toString(36).slice(2, 8);
  const path = `${dir}\\rec-${Date.now()}-${suffix}.webm`;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  await writeFileBytes(path, bytesToBase64(bytes));
  return path;
}

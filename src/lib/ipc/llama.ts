import { invoke } from "@tauri-apps/api/core";
import type { LlamaConfig, LlamaStatus } from "@/types";

// ── 内置 llama.cpp 运行时（用户自备 llama-server.exe + GGUF）──
/** 启动（或重启）内置运行时；重复调用会先停掉旧进程。失败时 reject 可读错误。 */
export function llamaStart(cfg: LlamaConfig): Promise<LlamaStatus> {
  return invoke("llama_start", { cfg });
}
/** 停止内置运行时（幂等）。 */
export function llamaStop(): Promise<void> {
  return invoke("llama_stop");
}
/** 查询内置运行时状态；进程异常退出时 error 带原因。 */
export function llamaStatus(): Promise<LlamaStatus> {
  return invoke("llama_status");
}

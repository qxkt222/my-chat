import { invoke } from "@tauri-apps/api/core";
import type { BundledRuntimes, SdConfig, SdStatus } from "@/types";

// ── 内置运行时（llama-server / sd-server）──

/** 查询随应用分发的运行时路径；文件不存在时对应字段为 null。 */
export function bundledRuntimes(): Promise<BundledRuntimes> {
  return invoke("bundled_runtimes");
}

/** 启动（或重启）内置 sd-server；重复调用会先停掉旧进程。 */
export function sdStart(cfg: SdConfig): Promise<SdStatus> {
  return invoke("sd_start", { cfg });
}

/** 停止内置 sd-server（幂等）。 */
export function sdStop(): Promise<void> {
  return invoke("sd_stop");
}

/** 查询内置 sd-server 状态；进程异常退出时 error 带原因。 */
export function sdStatus(): Promise<SdStatus> {
  return invoke("sd_status");
}

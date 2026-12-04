// ── 内置运行时（随应用分发的 llama-server / sd-server）──

/** `bundled_runtimes` 返回：文件存在才有路径，否则 null */
export interface BundledRuntimes {
  llamaServer: string | null;
  sdServer: string | null;
}

/** `sd_start` 的启动配置（Rust `SdConfig`，camelCase 走 serde） */
export interface SdConfig {
  /** .safetensors / .ckpt / .gguf 模型绝对路径 */
  modelPath: string;
  /** sd-server.exe 路径；缺省用内置 */
  serverPath?: string | null;
  /** 端口；缺省时后端自动分配 */
  port?: number | null;
  /** 追加到命令行的额外参数 */
  extraArgs?: string[] | null;
}

/** `sd_start` / `sd_status` 的运行状态（Rust `SdStatus`） */
export interface SdStatus {
  running: boolean;
  port?: number | null;
  pid?: number | null;
  /** 最近一次启动失败或进程异常退出的可读原因 */
  error?: string | null;
}

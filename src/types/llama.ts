// ── 内置 llama.cpp 运行时（用户自备 llama-server.exe + GGUF）──
/** `llama_start` 的启动配置（Rust `LlamaConfig`，camelCase 走 serde） */
export interface LlamaConfig {
  /** llama-server.exe 绝对路径 */
  serverPath: string;
  /** .gguf 模型绝对路径 */
  modelPath: string;
  /** 上下文长度；缺省 4096（由后端补默认值） */
  ctxSize?: number;
  /** 卸载到 GPU 的层数；缺省 0（纯 CPU） */
  nGpuLayers?: number;
  /** 端口；缺省时后端自动分配 */
  port?: number;
  /** 追加到命令行的额外参数 */
  extraArgs?: string[];
}

/** `llama_start` / `llama_status` 的运行状态（Rust `LlamaStatus`） */
export interface LlamaStatus {
  running: boolean;
  port?: number;
  pid?: number;
  /** 最近一次启动失败或进程异常退出的可读原因 */
  error?: string;
}

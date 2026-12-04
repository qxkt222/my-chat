// ── Drawing (OpenAI 兼容 / ComfyUI / SD WebUI) ───────────
/** 绘图引擎：openai = /images/generations 兼容端点 */
export type DrawEngine = "openai" | "comfyui" | "sdwebui";

/** `generate_image` 的请求结构（Rust `DrawRequest`） */
export interface DrawRequest {
  engine: DrawEngine;
  /** 服务根地址（Rust 侧归一化：去尾斜杠 / `/chat/completions` / 尾部 `/vN`） */
  baseUrl: string;
  apiKey?: string | null;
  model?: string | null;
  prompt: string;
  negativePrompt?: string | null;
  size: string;
  steps?: number | null;
  cfgScale?: number | null;
  seed?: number | null;
  sampler?: string | null;
  workflowJson?: string | null;
}

/** 已落盘的生成图片（Rust `GenImage`） */
export interface GenImage {
  path: string;
  mime: string;
}

/** 出图服务探测结果（Rust `DrawServiceInfo`） */
export interface DrawServiceInfo {
  online: boolean;
  models: string[];
  samplers: string[];
}

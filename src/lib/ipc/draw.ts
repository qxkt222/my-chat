import { invoke } from "@tauri-apps/api/core";
import type { DrawEngine, DrawRequest, DrawServiceInfo, GenImage } from "@/types";

// ── Drawing (OpenAI 兼容 / ComfyUI / SD WebUI) ──────────
/**
 * 生成图片。
 * - 新调用方：传 `DrawRequest`，返回多图 `GenImage[]`；
 * - 旧调用方（DrawingWorkspace / image-gen 插件，2c 前保留）：传完整的
 *   `.../images/generations` URL + 位置参数，返回首图路径（兼容旧行为）。
 */
export function generateImage(req: DrawRequest): Promise<GenImage[]>;
export function generateImage(
  url: string,
  apiKey: string,
  prompt: string,
  model: string,
  size: string
): Promise<string>;
export function generateImage(
  requestOrUrl: DrawRequest | string,
  apiKey = "",
  prompt = "",
  model = "",
  size = "1024x1024"
): Promise<GenImage[] | string> {
  if (typeof requestOrUrl === "string") {
    const req: DrawRequest = {
      engine: "openai",
      baseUrl: requestOrUrl,
      apiKey,
      prompt,
      model,
      size,
    };
    return invoke<GenImage[]>("generate_image", { req }).then((images) => images[0]?.path ?? "");
  }
  return invoke<GenImage[]>("generate_image", { req: requestOrUrl });
}

/** 探测绘图服务：online / 模型列表 / 采样器列表 */
export function probeDrawService(
  engine: DrawEngine,
  baseUrl: string,
  apiKey = ""
): Promise<DrawServiceInfo> {
  return invoke("probe_draw_service", { engine, baseUrl, apiKey });
}

import { invoke } from "@tauri-apps/api/core";
import type { DrawEngine, DrawRequest, DrawServiceInfo, GenImage } from "@/types";
import { logDiag } from "./diag";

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

// ── 绘图历史落库（B5-BE 提供；命令未就绪时静默降级） ──────
//
// 历史是旁路能力：列表读不到就展示空历史，写入/删除失败只记诊断，
// 不影响本次出图结果与任务队列。

export interface DrawHistoryItem {
  id: string;
  prompt: string;
  image_path: string;
  created_at: string;
}

/** 读取全部绘图历史；命令不存在或读取失败时返回空数组。 */
export async function drawHistoryList(): Promise<DrawHistoryItem[]> {
  try {
    const rows = await invoke<DrawHistoryItem[]>("draw_history_list");
    return Array.isArray(rows) ? rows : [];
  } catch (e) {
    logDiag(`draw_history_list failed: ${String(e)}`);
    return [];
  }
}

/** 保存一条历史，返回后端生成的 id；失败返回 null。`id` 传 null 表示新建。 */
export async function drawHistorySave(
  id: string | null,
  prompt: string,
  imagePath: string
): Promise<string | null> {
  try {
    return await invoke<string>("draw_history_save", { id, prompt, imagePath });
  } catch (e) {
    logDiag(`draw_history_save failed: ${String(e)}`);
    return null;
  }
}

/** 删除一条历史；失败返回 false（界面可提示但不阻塞）。 */
export async function drawHistoryDelete(id: string): Promise<boolean> {
  try {
    await invoke("draw_history_delete", { id });
    return true;
  } catch (e) {
    logDiag(`draw_history_delete failed: ${String(e)}`);
    return false;
  }
}

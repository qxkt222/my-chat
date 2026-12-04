import { invoke } from "@tauri-apps/api/core";

/**
 * 把一条诊断写进后端 `chat_errors.log`。
 *
 * 非流式路径（渲染层、导入导出等）没有 `streamChat` 内部那个 `diag` 可用，
 * 需要一条公共通道 —— 否则这些地方只能 `console.error`，而 webview 的控制台
 * 用户根本看不到，等于没记。
 *
 * 落盘失败就放弃（避免「记日志失败 → 再记日志」的递归）——这里是有意为之的静默。
 */
export function logDiag(message: string): void {
  invoke("log_diag", { message }).catch(() => {
    // 有意静默：这一层就是日志自身的出口，它失败时再记日志会无限递归。
    // 全仓最后一处「空 catch」就是这里，且是唯一合理的一处。
  });
}

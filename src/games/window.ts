// games/window.ts — 独立游戏窗口（契约 §8.4）
//
// 标签：`game-${gameId}`（gameId 只允许 [a-z0-9-]，防止 label 注入）。
// 已存在同 label 窗口 → 聚焦；否则 new WebviewWindow 打开
// `/#/games?play=<id>&standalone=1`（App 在 standalone=1 时只渲染 StandaloneGameView）。
// 失败：logDiag + 中文 toast（i18n games.openWindowFailed）；closeCurrentGameWindow
// 失败只 logDiag 不 toast。

import { logDiag } from "@/lib/tauri";
import { showToast } from "@/components/ui/Toast";
import { t } from "@/lib/i18n";

const GAME_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** 等待 tauri://created 的最长时间；超时视作成功（不阻塞打开窗口）。 */
const WINDOW_READY_TIMEOUT_MS = 3000;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface OnceCapableWindow {
  once?: (event: string, handler: (event: unknown) => void) => Promise<unknown> | unknown;
}

/**
 * 等待新窗口的 `tauri://created` 或 `tauri://error` 事件竞态。
 * - created → resolve；error → reject（payload 作为错误消息）；
 * - 3 秒超时视作成功；`once` 不可用（旧 mock/环境不支持）直接返回 null 跳过等待。
 */
function waitForWindowCreated(win: unknown): Promise<void> | null {
  const once = (win as OnceCapableWindow | null)?.once;
  if (typeof once !== "function") return null;
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      fn();
    };
    timer = setTimeout(() => finish(resolve), WINDOW_READY_TIMEOUT_MS);
    try {
      void Promise.resolve(once.call(win, "tauri://created", () => finish(resolve))).catch(
        () => undefined
      );
      void Promise.resolve(
        once.call(win, "tauri://error", (event: unknown) => {
          const payload = (event as { payload?: unknown } | null)?.payload ?? event;
          const msg =
            typeof payload === "string" && payload.length > 0
              ? payload
              : errorMessage(payload ?? "window create failed");
          finish(() => reject(new Error(msg)));
        })
      ).catch(() => undefined);
    } catch {
      // 注册监听失败不阻断打开流程
      finish(resolve);
    }
  });
}

/** 打开（或聚焦已有的）独立游戏窗口。 */
export async function openGameWindow(gameId: string, title: string): Promise<void> {
  try {
    if (!GAME_ID_RE.test(gameId)) {
      throw new Error(`invalid game id: ${gameId}`);
    }
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const label = `game-${gameId}`;
    const existing = await WebviewWindow.getByLabel(label);
    if (existing) {
      await existing.setFocus();
      return;
    }
    const url = `/#/games?play=${encodeURIComponent(gameId)}&standalone=1`;
    const win = new WebviewWindow(label, {
      url,
      title: `${title} · My Chat`,
      width: 960,
      height: 720,
      minWidth: 480,
      minHeight: 360,
      resizable: true,
      center: true,
    });
    const ready = waitForWindowCreated(win);
    if (ready !== null) await ready;
  } catch (err) {
    const msg = errorMessage(err);
    logDiag(`openGameWindow failed: ${msg}`);
    showToast("error", t("games.openWindowFailed", { error: msg }));
  }
}

/** 关闭当前窗口（独立游戏窗口里的「返回/退出」）。 */
export async function closeCurrentGameWindow(): Promise<void> {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().close();
  } catch (err) {
    logDiag(`closeCurrentGameWindow failed: ${errorMessage(err)}`);
  }
}

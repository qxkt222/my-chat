// games/window.ts — 独立游戏窗口（契约 §8.4；0.6.0 宿主适配 W7-B）
//
// 0.6.0 起独立窗口统一经宿主桥 `host.window.openSecondary`（Rust `host_window_open_secondary`）打开：
// 标签 `game-${gameId}`（gameId 只允许 [a-z0-9-]，防止 label 注入），hash 路由
// `#/games?play=<id>&standalone=1`（Shell 的 SecondaryWindowHost 按 label 前缀 `game-` 识别）。
// 关闭走 `host.window.closeSelf()`。不再直接 import `@tauri-apps/api/webviewWindow`。
// 失败：toast（旧 key `games.openWindowFailed`）+ 不抛；关闭失败静默（不打扰用户）。

import { showToast } from "@/ui/legacy-compat";
import { t } from "@/lib/i18n";
import type { OpenSecondaryOptions } from "@/host/types";

const GAME_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** 打开独立窗口所需的最小宿主能力面（`PanelProps.host.window` 结构兼容）。 */
export interface GameWindowHost {
  openSecondary(opts: OpenSecondaryOptions): Promise<void>;
  closeSelf(): Promise<void>;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 独立游戏窗口的 hash 路由（契约冻结形态）。 */
export function gameWindowHash(gameId: string): string {
  return `#/games?play=${encodeURIComponent(gameId)}&standalone=1`;
}

/** 独立游戏窗口的 label（`game-` 前缀与 capabilities/default.json 对齐）。 */
export function gameWindowLabel(gameId: string): string {
  return `game-${gameId}`;
}

/** 打开（或聚焦已有的）独立游戏窗口；非法 id / 宿主失败一律 toast 错误，不抛。 */
export async function openGameWindow(
  host: Pick<GameWindowHost, "openSecondary">,
  gameId: string,
  title: string
): Promise<void> {
  try {
    if (!GAME_ID_RE.test(gameId)) {
      throw new Error(`invalid game id: ${gameId}`);
    }
    await host.openSecondary({
      label: gameWindowLabel(gameId),
      hash: gameWindowHash(gameId),
      width: 960,
      height: 720,
      title: `${title} · My Chat`,
    });
  } catch (err) {
    showToast("error", t("games.openWindowFailed", { error: errorMessage(err) }));
  }
}

/** 关闭当前窗口（独立游戏窗口里的「返回/退出」）。失败静默，不抛。 */
export async function closeCurrentGameWindow(
  host: Pick<GameWindowHost, "closeSelf">
): Promise<void> {
  try {
    await host.closeSelf();
  } catch {
    // 关闭失败不打扰用户（窗口可能已销毁）
  }
}

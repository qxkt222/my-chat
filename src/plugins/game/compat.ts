// plugins/game/compat.ts — `.mychat-game` 兼容层（03 §5.4 / 04-waves W8-H「.mychat-game 兼容层」）。
//
// 复用（只读）W7-B 的 `src/games/user-games.ts`（zip 限额 ≤5MB / ≤100 条 / 单文件 ≤2MB、manifest 校验、
// 落盘 `<filesRoot>/games/<id>/`、扫描）与 `src/games/window.ts`（独立窗口 label 前缀 `game-*` + hash 路由），
// 窗口尺寸统一取壳侧 `GAME_WINDOW_SIZE`（1024×768）。本模块只做面板侧编排：
//   导入（校验后落盘）→ 列表 → 可玩（应用内 `#/games?play=<id>` / 独立窗口 `game-<id>` @1024×768）→ 导出 / 删除。
// 不改 `src/games/**`、`src/panels/games/**`。

import type { GameFs, ImportGameZipResult } from "@/games/user-games";
import {
  exportGameArchive,
  gamesDirOf,
  importGameZip,
  scanUserGames,
  type ExportGameResult,
} from "@/games/user-games";
import type { UserGameEntry } from "@/games/types";
import { gameWindowHash, gameWindowLabel } from "@/games/window";
import type { OpenSecondaryOptions } from "@/host/types";
import { GAME_WINDOW_SIZE } from "@/shell";

const GAME_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function gamesDirFromRoot(filesRoot: string): string {
  return gamesDirOf(filesRoot);
}

/** 应用内游玩 hash：`#/games?play=<id>`（games 面板的 play 参数）。 */
export function gamePlayHash(gameId: string): string {
  return `#/games?play=${encodeURIComponent(gameId)}`;
}

/** 独立窗口参数：label `game-<id>`、hash `#/games?play=<id>&standalone=1`、尺寸 = GAME_WINDOW_SIZE（1024×768）。 */
export function gameStandaloneWindowOptions(gameId: string, title: string): OpenSecondaryOptions {
  return {
    label: gameWindowLabel(gameId),
    hash: gameWindowHash(gameId),
    width: GAME_WINDOW_SIZE.width,
    height: GAME_WINDOW_SIZE.height,
    title: `${title} · My Chat`,
  };
}

/** 导入 `.mychat-game`（读源 zip → 解压 → 校验 → 落盘 `<filesRoot>/games/<id>/`）。 */
export async function importGameArchive(
  fs: GameFs,
  filesRoot: string,
  sourcePath: string,
  builtinIds: readonly string[]
): Promise<ImportGameZipResult> {
  return importGameZip(fs, sourcePath, { builtinIds, gamesDir: gamesDirFromRoot(filesRoot) });
}

/** 导出用户游戏为 `<filesRoot>/exports/<id>.mychat-game`。 */
export async function exportGameArchiveFile(
  fs: GameFs,
  filesRoot: string,
  gameId: string
): Promise<ExportGameResult> {
  return exportGameArchive(fs, filesRoot, gameId);
}

/** 扫描已安装的用户游戏（按 id 排序；坏掉的只进 errors）。 */
export async function listUserGames(
  fs: Pick<GameFs, "list" | "readText" | "mkdir">,
  filesRoot: string,
  builtinIds: readonly string[]
): Promise<{ games: UserGameEntry[]; errors: string[] }> {
  return scanUserGames(fs, gamesDirFromRoot(filesRoot), { builtinIds });
}

/** 删除用户游戏目录（`<filesRoot>/games/<id>`）；id 非法直接拒绝。 */
export async function removeUserGameDir(
  fs: Pick<GameFs, "remove">,
  filesRoot: string,
  gameId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!GAME_ID_RE.test(gameId)) return { ok: false, error: `无效的游戏 id：${gameId}` };
  try {
    await fs.remove(`${gamesDirFromRoot(filesRoot)}/${gameId}`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

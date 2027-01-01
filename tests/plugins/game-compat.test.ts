// @vitest-environment jsdom
// tests/plugins/game-compat.test.ts — `.mychat-game` 兼容层：导入前校验 → 落盘 → 可玩（mount(container, api)）
// → 独立窗口参数（label game-*、1024×768）→ 导出 / 删除。复用 W7-B 的 src/games/user-games.ts（只读）。

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createMockHost } from "@/test/mockHost";
import { loadUserGameModule } from "@/games/user-games";
import {
  exportGameArchiveFile,
  gamePlayHash,
  gameStandaloneWindowOptions,
  gamesDirFromRoot,
  importGameArchive,
  listUserGames,
  removeUserGameDir,
} from "@/plugins/game/compat";
import { GAME_WINDOW_SIZE } from "@/shell/SecondaryWindowHost";

const FIXTURES = path.resolve(__dirname, "../fixtures/plugins");
const FILES_ROOT = "C:/mock/com.my-chat/v6/files";
const BUILTIN_IDS = ["snake", "2048"];
const GAME_ZIP = (): Uint8Array =>
  new Uint8Array(readFileSync(path.join(FIXTURES, "zips/game-sample.mychat-game")));

/** jsdom 未实现 URL.createObjectURL：用桩替换（loadUserGameModule 内 Blob → URL → loader → revoke）。 */
function stubObjectUrl(): () => void {
  const urlApi = URL as unknown as {
    createObjectURL?: (blob: Blob) => string;
    revokeObjectURL?: (url: string) => void;
  };
  const prevCreate = urlApi.createObjectURL;
  const prevRevoke = urlApi.revokeObjectURL;
  urlApi.createObjectURL = () => "blob:game-fixture";
  urlApi.revokeObjectURL = () => undefined;
  return () => {
    urlApi.createObjectURL = prevCreate;
    urlApi.revokeObjectURL = prevRevoke;
  };
}

describe(".mychat-game 兼容层", () => {
  it("导入夹具 zip → 校验落盘 <filesRoot>/games/<id>/ → 列表可见", async () => {
    const host = createMockHost();
    host.setFile("/picked/game-sample.mychat-game", GAME_ZIP());
    const res = await importGameArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/game-sample.mychat-game",
      BUILTIN_IDS
    );
    expect(res).toEqual({ ok: true, id: "fixture-dodge" });
    expect(host.getFile(`${FILES_ROOT}/games/fixture-dodge/manifest.json`)).toBeDefined();
    expect(host.getFile(`${FILES_ROOT}/games/fixture-dodge/game.js`)).toBeDefined();

    const listed = await listUserGames(host.host.fs, FILES_ROOT, BUILTIN_IDS);
    expect(listed.errors).toEqual([]);
    expect(listed.games).toHaveLength(1);
    const meta = listed.games[0]?.meta;
    expect(meta?.id).toBe("fixture-dodge");
    expect(meta?.titleKey).toBe("Fixture Dodge");
    expect(meta?.source).toBe("user");
    expect(meta?.hasScore).toBe(true);
    expect(meta?.hasSave).toBe(true);
    expect(meta?.category).toBe("casual");
    expect(meta?.controls["left"]).toContain("ArrowLeft");
    expect(gamesDirFromRoot(FILES_ROOT)).toBe(`${FILES_ROOT}/games`);
  });

  it("可玩：读取入口源码 → loadUserGameModule 取 mount → mount(container, api) 后可交互（点击计分/存档）", async () => {
    const host = createMockHost();
    host.setFile("/picked/game-sample.mychat-game", GAME_ZIP());
    await importGameArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/game-sample.mychat-game",
      BUILTIN_IDS
    );
    const entryPath = `${FILES_ROOT}/games/fixture-dodge/game.js`;
    const src = await host.host.fs.readText(entryPath);

    // 测试侧把夹具 ESM 入口载入为可执行模块（真实导出 mount；等价于生产 Blob URL import 的产物）。
    const loader = async (): Promise<unknown> => {
      const body = `${src.replace(/export\s+function\s+mount/, "function mount")}\nreturn { mount };`;
      // 夹具源码在测试内求值：显式类型断言包装，避免把 Function 当作 any 调用。
      const evaluate = new Function(body) as () => unknown;
      return evaluate();
    };
    const restoreUrl = stubObjectUrl();
    let mod: Awaited<ReturnType<typeof loadUserGameModule>>;
    try {
      mod = await loadUserGameModule(host.host.fs, entryPath, loader);
    } finally {
      restoreUrl();
    }
    expect(typeof mod.mount).toBe("function");

    const container = document.createElement("div");
    const events: string[] = [];
    let score = 0;
    const api = {
      recordScore: (n: number) => {
        events.push(`score:${n}`);
        score = n;
        return true;
      },
      saveState: (state: unknown) => {
        events.push(`save:${JSON.stringify(state)}`);
      },
      loadState: () => null,
      clearSave: () => undefined,
      actionOf: () => null,
      keyList: () => [],
      exit: () => events.push("exit"),
    };
    const cleanup = mod.mount(container, api);
    const button = container.querySelector("button");
    expect(button).not.toBeNull();
    expect(button?.textContent).toBe("dodge");
    button?.click();
    button?.click();
    expect(score).toBe(2);
    expect(events).toContain("score:1");
    expect(events).toContain("score:2");
    expect(events).toContain('save:{"score":2}');
    if (typeof cleanup === "function") cleanup();
  });

  it("loadUserGameModule 也接受 default.mount 形态；缺 mount 报错", async () => {
    const host = createMockHost();
    host.setFile(`${FILES_ROOT}/games/x/game.js`, "export default { mount() {} }");
    const restoreUrl = stubObjectUrl();
    try {
      const viaDefault = await loadUserGameModule(
        host.host.fs,
        `${FILES_ROOT}/games/x/game.js`,
        async () => ({
          default: { mount: () => undefined },
        })
      );
      expect(typeof viaDefault.mount).toBe("function");
      await expect(
        loadUserGameModule(host.host.fs, `${FILES_ROOT}/games/x/game.js`, async () => ({
          nope: true,
        }))
      ).rejects.toThrow("未导出 mount");
    } finally {
      restoreUrl();
    }
  });

  it("重复导入/与内置冲突被拒（导入前校验）", async () => {
    const host = createMockHost();
    host.setFile("/picked/game-sample.mychat-game", GAME_ZIP());
    await importGameArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/game-sample.mychat-game",
      BUILTIN_IDS
    );
    const again = await importGameArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/game-sample.mychat-game",
      BUILTIN_IDS
    );
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error).toContain("已存在");

    // 与内置 id 冲突：把内置 id 列表设为 fixture-dodge
    const host2 = createMockHost();
    host2.setFile("/picked/game-sample.mychat-game", GAME_ZIP());
    const conflict = await importGameArchive(
      host2.host.fs,
      FILES_ROOT,
      "/picked/game-sample.mychat-game",
      ["fixture-dodge"]
    );
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.error).toContain("内置游戏冲突");
  });

  it("游玩路径：应用内 hash + 独立窗口（label game-<id>、1024×768）", () => {
    expect(gamePlayHash("fixture-dodge")).toBe("#/games?play=fixture-dodge");
    const opts = gameStandaloneWindowOptions("fixture-dodge", "Fixture Dodge");
    expect(opts.label).toBe("game-fixture-dodge");
    expect(opts.hash).toBe("#/games?play=fixture-dodge&standalone=1");
    expect(opts.width).toBe(1024);
    expect(opts.height).toBe(768);
    expect(opts.width).toBe(GAME_WINDOW_SIZE.width);
    expect(opts.height).toBe(GAME_WINDOW_SIZE.height);
    expect(opts.title).toBe("Fixture Dodge · My Chat");
  });

  it("导出 .mychat-game → <filesRoot>/exports/<id>.mychat-game；删除用户游戏；非法 id 拒绝", async () => {
    const host = createMockHost();
    host.setFile("/picked/game-sample.mychat-game", GAME_ZIP());
    await importGameArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/game-sample.mychat-game",
      BUILTIN_IDS
    );
    const exported = await exportGameArchiveFile(host.host.fs, FILES_ROOT, "fixture-dodge");
    expect(exported.ok).toBe(true);
    if (exported.ok) expect(exported.path).toBe(`${FILES_ROOT}/exports/fixture-dodge.mychat-game`);
    expect(host.getFile(`${FILES_ROOT}/exports/fixture-dodge.mychat-game`)).toBeDefined();

    const bad = await removeUserGameDir(host.host.fs, FILES_ROOT, "../evil");
    expect(bad.ok).toBe(false);
    const removed = await removeUserGameDir(host.host.fs, FILES_ROOT, "fixture-dodge");
    expect(removed.ok).toBe(true);
    const after = await listUserGames(host.host.fs, FILES_ROOT, BUILTIN_IDS);
    expect(after.games).toEqual([]);
  });
});

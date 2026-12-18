// games/user-games.test.ts — manifest 校验、目录扫描、ESM 加载、zip 导入（契约 §6）
import { beforeEach, describe, it, expect, vi } from "vitest";
import { unzip, zipFiles, type ZipEntryInput } from "@/lib/zip";
import {
  GAMES_DIR_NAME,
  MAX_ENTRY_BYTES,
  exportGameArchive,
  gamesDirOf,
  importGameZip,
  loadUserGameModule,
  scanUserGames,
  userEntryFromManifest,
  validateUserGameManifest,
  type ModuleLoader,
} from "./user-games";
import type { UserGameManifest } from "./types";

const fs = vi.hoisted(() => ({
  getAppDir: vi.fn<() => Promise<string>>(),
  listDir: vi.fn<(path: string) => Promise<string[]>>(),
  readFile: vi.fn<(path: string) => Promise<string>>(),
  readFileBytes: vi.fn<(path: string) => Promise<string>>(),
  writeFile: vi.fn<(path: string, content: string) => Promise<void>>(),
  writeFileBytes: vi.fn<(path: string, data: string) => Promise<void>>(),
  createDir: vi.fn<(path: string) => Promise<void>>(),
  deleteItem: vi.fn<(path: string) => Promise<void>>(),
}));

vi.mock("@/lib/ipc/fs", () => fs);

const enc = new TextEncoder();

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function textEntry(name: string, text: string): ZipEntryInput {
  return { name, data: enc.encode(text) };
}

function manifestJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schemaVersion: 1,
    id: "my-game",
    name: "我的游戏",
    ...overrides,
  });
}

function hasManifest(overrides: Record<string, unknown> = {}): ZipEntryInput {
  return textEntry("manifest.json", manifestJson(overrides));
}

const ENTRY_CODE = "export function mount(container, api) { return () => {}; }";

beforeEach(() => {
  vi.clearAllMocks();
  fs.getAppDir.mockResolvedValue("/app");
  fs.listDir.mockResolvedValue([]);
  fs.readFile.mockRejectedValue(new Error("not found"));
  fs.readFileBytes.mockRejectedValue(new Error("not found"));
  fs.writeFile.mockResolvedValue(undefined);
  fs.writeFileBytes.mockResolvedValue(undefined);
  fs.createDir.mockResolvedValue(undefined);
  fs.deleteItem.mockResolvedValue(undefined);
});

// ── 路径常量 ──────────────────────────────────────────────

describe("目录常量", () => {
  it("GAMES_DIR_NAME 与 gamesDirOf", () => {
    expect(GAMES_DIR_NAME).toBe("games");
    expect(gamesDirOf("/app")).toBe("/app/games");
    expect(gamesDirOf("/app/")).toBe("/app/games");
    expect(gamesDirOf("C:\\data\\app")).toBe("C:\\data\\app/games");
  });
});

// ── validateUserGameManifest ──────────────────────────────

describe("validateUserGameManifest", () => {
  const opts = { builtinIds: ["snake", "g2048"] };

  it("最小合法 manifest 补齐默认值", () => {
    const result = validateUserGameManifest(
      { schemaVersion: 1, id: "my-game", name: "  My Game  " },
      opts
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest).toEqual({
      schemaVersion: 1,
      id: "my-game",
      name: "My Game",
      description: "",
      category: "casual",
      controls: {},
      hasScore: false,
      hasSave: false,
      entry: "game.js",
    });
  });

  it("完整 manifest 保留字段并归一化 controls 键位", () => {
    const result = validateUserGameManifest(
      {
        schemaVersion: 1,
        id: "tower-defense",
        name: "塔防",
        description: "守住基地",
        category: "puzzle",
        controls: { up: ["ArrowUp", "W", "w"], action: [" "], pause: [] },
        hasScore: true,
        hasSave: true,
        entry: "main.mjs",
      },
      opts
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest).toEqual({
      schemaVersion: 1,
      id: "tower-defense",
      name: "塔防",
      description: "守住基地",
      category: "puzzle",
      controls: { up: ["ArrowUp", "w"], action: ["Space"], pause: [] },
      hasScore: true,
      hasSave: true,
      entry: "main.mjs",
    });
  });

  it("非法输入逐项拒绝（返回 ok:false + 中文 error）", () => {
    const badCases: unknown[] = [
      null,
      "str",
      [],
      { id: "my-game", name: "x" }, // 缺 schemaVersion
      { schemaVersion: 2, id: "my-game", name: "x" },
      manifestObj({ id: "BadUpper" }),
      manifestObj({ id: "-leading" }),
      manifestObj({ id: "a".repeat(33) }),
      manifestObj({ id: "snake" }), // 与内置冲突
      manifestObj({ name: "" }),
      manifestObj({ name: "   " }),
      manifestObj({ name: "x".repeat(81) }),
      manifestObj({ name: 123 }),
      manifestObj({ description: "x".repeat(301) }),
      manifestObj({ description: 42 }),
      manifestObj({ category: "sports" }),
      manifestObj({ controls: "nope" }),
      manifestObj({ controls: { up: "ArrowUp" } }),
      manifestObj({ controls: { up: ["a", "b", "c", "d", "e"] } }),
      manifestObj({ controls: { up: [1, 2] } }),
      manifestObj({ hasScore: "yes" }),
      manifestObj({ hasSave: 1 }),
      manifestObj({ entry: "../game.js" }),
      manifestObj({ entry: "sub/game.js" }),
      manifestObj({ entry: "game.txt" }),
      manifestObj({ entry: "..js" }),
      manifestObj({ entry: "game.js " }),
    ];
    for (const raw of badCases) {
      const result = validateUserGameManifest(raw, opts);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(typeof result.error).toBe("string");
        expect(result.error.length).toBeGreaterThan(0);
      }
    }
  });

  it("id 合法性边界：单字符 / 32 字符最大长度可通过", () => {
    expect(validateUserGameManifest(manifestObj({ id: "a" }), opts).ok).toBe(true);
    expect(validateUserGameManifest(manifestObj({ id: "a".repeat(32) }), opts).ok).toBe(true);
    expect(validateUserGameManifest(manifestObj({ id: "a".repeat(33) }), opts).ok).toBe(false);
  });

  it("entry 允许 .js / .mjs，默认 game.js", () => {
    for (const entry of ["game.js", "main.mjs", "my-game_1.0.js", "a.mjs"]) {
      const result = validateUserGameManifest(manifestObj({ entry }), opts);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.manifest.entry).toBe(entry);
    }
  });
});

function manifestObj(overrides: Record<string, unknown>): Record<string, unknown> {
  return { schemaVersion: 1, id: "my-game", name: "My Game", ...overrides };
}

// ── userEntryFromManifest ─────────────────────────────────

describe("userEntryFromManifest", () => {
  it("生成用户游戏元数据：order 1000 / 宽高 0 / source user / entryPath", () => {
    const manifest: UserGameManifest = {
      schemaVersion: 1,
      id: "my-game",
      name: "我的游戏",
      description: "说明",
      category: "arcade",
      controls: { action: ["Space"] },
      hasScore: true,
      hasSave: false,
      entry: "main.mjs",
    };
    const entry = userEntryFromManifest("/app/games/my-game", manifest);
    expect(entry.dir).toBe("/app/games/my-game");
    expect(entry.entryPath).toBe("/app/games/my-game/main.mjs");
    expect(entry.manifest).toBe(manifest);
    expect(entry.meta).toEqual({
      id: "my-game",
      titleKey: "我的游戏",
      descKey: "说明",
      category: "arcade",
      controls: { action: ["Space"] },
      hasScore: true,
      hasSave: false,
      order: 1000,
      width: 0,
      height: 0,
      source: "user",
    });
  });

  it("缺省字段回退（description 空串、category casual）", () => {
    const manifest: UserGameManifest = {
      schemaVersion: 1,
      id: "min",
      name: "Min",
      entry: "game.js",
    };
    const entry = userEntryFromManifest("/app/games/min/", manifest);
    expect(entry.dir).toBe("/app/games/min");
    expect(entry.entryPath).toBe("/app/games/min/game.js");
    expect(entry.meta.descKey).toBe("");
    expect(entry.meta.category).toBe("casual");
    expect(entry.meta.controls).toEqual({});
    expect(entry.meta.hasScore).toBe(false);
    expect(entry.meta.hasSave).toBe(false);
  });
});

// ── scanUserGames ─────────────────────────────────────────

describe("scanUserGames", () => {
  it("扫描正常游戏并按 id 排序，忽略其它坏项进 errors", async () => {
    fs.listDir.mockResolvedValue(["zeta", "broken", "alpha", "empty-entry"]);
    const files: Record<string, string> = {
      "/app/games/zeta/manifest.json": manifestJson({ id: "zeta", name: "Zeta" }),
      "/app/games/zeta/game.js": ENTRY_CODE,
      "/app/games/alpha/manifest.json": manifestJson({
        id: "alpha",
        name: "Alpha",
        hasScore: true,
      }),
      "/app/games/alpha/game.js": ENTRY_CODE,
      "/app/games/broken/manifest.json": "{not json",
      "/app/games/empty-entry/manifest.json": manifestJson({ id: "empty-entry", name: "Empty" }),
      "/app/games/empty-entry/game.js": "",
    };
    fs.readFile.mockImplementation(async (path: string) => {
      const value = files[path];
      if (value === undefined) throw new Error(`missing: ${path}`);
      return value;
    });

    const result = await scanUserGames({ builtinIds: ["snake"] });
    expect(result.games.map((g) => g.meta.id)).toEqual(["alpha", "zeta"]);
    expect(result.games[0]?.meta.titleKey).toBe("Alpha");
    expect(result.games[0]?.meta.hasScore).toBe(true);
    expect(result.games[0]?.dir).toBe("/app/games/alpha");
    expect(result.games[0]?.entryPath).toBe("/app/games/alpha/game.js");
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]).toMatch(/^broken: /);
    expect(result.errors[1]).toMatch(/^empty-entry: /);
  });

  it("与内置冲突 / 入口超 512KB / 入口缺失 都进 errors，不中断其它游戏", async () => {
    fs.listDir.mockResolvedValue(["conflict", "huge", "missing", "ok"]);
    const files: Record<string, string> = {
      "/app/games/conflict/manifest.json": manifestJson({ id: "snake", name: "Snake Clone" }),
      "/app/games/conflict/game.js": ENTRY_CODE,
      "/app/games/huge/manifest.json": manifestJson({ id: "huge", name: "Huge" }),
      "/app/games/huge/game.js": "x".repeat(MAX_ENTRY_BYTES + 1),
      "/app/games/missing/manifest.json": manifestJson({ id: "missing", name: "Missing" }),
      "/app/games/ok/manifest.json": manifestJson({ id: "ok", name: "OK" }),
      "/app/games/ok/game.js": ENTRY_CODE,
    };
    fs.readFile.mockImplementation(async (path: string) => {
      const value = files[path];
      if (value === undefined) throw new Error(`missing: ${path}`);
      return value;
    });

    const result = await scanUserGames({ builtinIds: ["snake"] });
    expect(result.games.map((g) => g.meta.id)).toEqual(["ok"]);
    expect(result.errors).toHaveLength(3);
    expect(result.errors.join("\n")).toMatch(/冲突/);
    expect(result.errors.join("\n")).toMatch(/512KB/);
    expect(result.errors[2]).toMatch(/^missing: /);
  });

  it("目录不存在（listDir 首次失败）时 createDir 后再列一次", async () => {
    fs.listDir.mockRejectedValueOnce(new Error("List dir error: not found"));
    fs.listDir.mockResolvedValueOnce([]);

    const result = await scanUserGames();
    expect(fs.createDir).toHaveBeenCalledWith("/app/games");
    expect(fs.listDir).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ games: [], errors: [] });
  });

  it("createDir 后仍列不出 / getAppDir 失败 → 返回 errors 不抛", async () => {
    fs.listDir.mockRejectedValue(new Error("denied"));
    const r1 = await scanUserGames();
    expect(fs.createDir).toHaveBeenCalledWith("/app/games");
    expect(r1.games).toEqual([]);
    expect(r1.errors).toEqual(["denied"]);

    fs.getAppDir.mockRejectedValue(new Error("no app dir"));
    const r2 = await scanUserGames();
    expect(r2).toEqual({ games: [], errors: ["no app dir"] });
  });
});

// ── loadUserGameModule ────────────────────────────────────

describe("loadUserGameModule", () => {
  it("读取入口 → 传 blob: URL 给 loader → 返回 named mount，并 revoke URL", async () => {
    fs.readFile.mockResolvedValue(ENTRY_CODE);
    const createSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-1");
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const mount = vi.fn();
    const loader: ModuleLoader = vi.fn(async () => ({ mount }));

    const mod = await loadUserGameModule("/app/games/x/game.js", loader);

    expect(mount).not.toHaveBeenCalled();
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(loader).toHaveBeenCalledWith("blob:mock-1");
    expect(mod.mount).toBe(mount);
    expect(revokeSpy).toHaveBeenCalledWith("blob:mock-1");
  });

  it("支持 export default { mount }", async () => {
    fs.readFile.mockResolvedValue(ENTRY_CODE);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-2");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const mount = vi.fn();
    const loader: ModuleLoader = vi.fn(async () => ({ default: { mount } }));

    const mod = await loadUserGameModule("/app/games/x/game.js", loader);
    expect(mod.mount).toBe(mount);
  });

  it("空入口 / 超 512KB / 无 mount → 抛错（空入口不调 loader，仍然 revoke）", async () => {
    const loader = vi.fn<ModuleLoader>();
    fs.readFile.mockResolvedValue("");
    await expect(loadUserGameModule("/a/game.js", loader)).rejects.toThrow(/入口文件为空/);
    expect(loader).not.toHaveBeenCalled();

    fs.readFile.mockResolvedValue("x".repeat(MAX_ENTRY_BYTES + 1));
    await expect(loadUserGameModule("/a/game.js", loader)).rejects.toThrow(/512KB/);
    expect(loader).not.toHaveBeenCalled();

    fs.readFile.mockResolvedValue(ENTRY_CODE);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-3");
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    loader.mockResolvedValue({ notMount: 1 });
    await expect(loadUserGameModule("/a/game.js", loader)).rejects.toThrow(/mount/);
    expect(revokeSpy).toHaveBeenCalledWith("blob:mock-3");
  });
});

// ── importGameZip ─────────────────────────────────────────

function packZip(entries: ZipEntryInput[]): Promise<string> {
  return zipFiles(entries).then((bytes) => toBase64(bytes));
}

describe("importGameZip", () => {
  it("正常导入：写入 manifest.json、入口文本与 assets 二进制，返回 id", async () => {
    const asset = new Uint8Array([0, 1, 2, 250, 255]);
    const b64 = await packZip([
      hasManifest({ id: "my-game", name: "我的游戏", entry: "game.js" }),
      textEntry("game.js", ENTRY_CODE),
      { name: "assets/logo.bin", data: asset },
    ]);
    fs.readFileBytes.mockResolvedValue(b64);

    const result = await importGameZip("/tmp/pkg.mychat-game", { builtinIds: ["snake"] });

    expect(result).toEqual({ ok: true, id: "my-game" });
    expect(fs.listDir).toHaveBeenCalledWith("/app/games");
    expect(fs.createDir).toHaveBeenCalledWith("/app/games/my-game");
    expect(fs.writeFile).toHaveBeenCalledWith(
      "/app/games/my-game/manifest.json",
      expect.stringContaining('"id": "my-game"')
    );
    expect(fs.writeFile).toHaveBeenCalledWith("/app/games/my-game/game.js", ENTRY_CODE);
    expect(fs.writeFileBytes).toHaveBeenCalledWith(
      "/app/games/my-game/assets/logo.bin",
      toBase64(asset)
    );
    expect(fs.deleteItem).not.toHaveBeenCalled();
  });

  it("所有条目在单一顶层目录下时剥掉前缀", async () => {
    const b64 = await packZip([
      textEntry("pkg/manifest.json", manifestJson({ id: "wrapped", name: "Wrapped" })),
      textEntry("pkg/game.js", ENTRY_CODE),
    ]);
    fs.readFileBytes.mockResolvedValue(b64);

    const result = await importGameZip("/tmp/wrapped.zip");
    expect(result).toEqual({ ok: true, id: "wrapped" });
    expect(fs.writeFile).toHaveBeenCalledWith("/app/games/wrapped/game.js", ENTRY_CODE);
  });

  it("games 目录不存在时先 createDir(gamesDir)", async () => {
    const b64 = await packZip([hasManifest(), textEntry("game.js", ENTRY_CODE)]);
    fs.readFileBytes.mockResolvedValue(b64);
    fs.listDir.mockRejectedValueOnce(new Error("not found"));

    const result = await importGameZip("/tmp/pkg.zip");
    expect(result.ok).toBe(true);
    expect(fs.createDir).toHaveBeenCalledWith("/app/games");
    expect(fs.createDir).toHaveBeenCalledWith("/app/games/my-game");
  });

  it("同 id 已存在 → 拒绝覆盖，不写文件", async () => {
    const b64 = await packZip([hasManifest(), textEntry("game.js", ENTRY_CODE)]);
    fs.readFileBytes.mockResolvedValue(b64);
    fs.listDir.mockResolvedValue(["my-game", "other"]);

    const result = await importGameZip("/tmp/pkg.zip");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/已存在/);
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(fs.createDir).not.toHaveBeenCalledWith("/app/games/my-game");
  });

  it("坏包 / 缺 manifest / 非 JSON manifest / 缺入口 / 非法路径 均返回中文错误", async () => {
    // 不是 zip
    fs.readFileBytes.mockResolvedValue(toBase64(enc.encode("not a zip")));
    let r = await importGameZip("/tmp/bad.zip");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/EOCD|zip/);

    // 缺 manifest.json
    fs.readFileBytes.mockResolvedValue(await packZip([textEntry("game.js", ENTRY_CODE)]));
    r = await importGameZip("/tmp/no-manifest.zip");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/缺少 manifest\.json/);

    // manifest 非合法 JSON
    fs.readFileBytes.mockResolvedValue(
      await packZip([textEntry("manifest.json", "{oops"), textEntry("game.js", ENTRY_CODE)])
    );
    r = await importGameZip("/tmp/bad-json.zip");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/JSON/);

    // manifest 校验失败（缺 name）
    fs.readFileBytes.mockResolvedValue(
      await packZip([
        textEntry("manifest.json", JSON.stringify({ schemaVersion: 1, id: "x" })),
        textEntry("game.js", ENTRY_CODE),
      ])
    );
    r = await importGameZip("/tmp/invalid.zip");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/name/);

    // 缺入口文件
    fs.readFileBytes.mockResolvedValue(
      await packZip([hasManifest({ entry: "main.js" }), textEntry("game.js", ENTRY_CODE)])
    );
    r = await importGameZip("/tmp/no-entry.zip");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/缺少入口文件/);

    // 不允许的路径（非根层且不在 assets/ 下）
    fs.readFileBytes.mockResolvedValue(
      await packZip([
        hasManifest(),
        textEntry("game.js", ENTRY_CODE),
        textEntry("sub/evil.txt", "x"),
      ])
    );
    r = await importGameZip("/tmp/evil-dir.zip");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/不允许的文件路径/);

    // 路径逃逸由 unzip 拦截
    fs.readFileBytes.mockResolvedValue(
      await packZip([hasManifest(), textEntry("../evil.js", "x")])
    );
    r = await importGameZip("/tmp/traversal.zip");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/路径逃逸|非法/);

    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(fs.writeFileBytes).not.toHaveBeenCalled();
  });

  it("与内置 id 冲突被校验拒绝", async () => {
    fs.readFileBytes.mockResolvedValue(
      await packZip([hasManifest({ id: "snake" }), textEntry("game.js", ENTRY_CODE)])
    );
    const result = await importGameZip("/tmp/conflict.zip", { builtinIds: ["snake"] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/冲突/);
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it("写盘中途失败：deleteItem(gameDir) 兜底清理并返回错误", async () => {
    fs.readFileBytes.mockResolvedValue(
      await packZip([
        hasManifest({ id: "half" }),
        textEntry("game.js", ENTRY_CODE),
        textEntry("assets/x.txt", "x"),
      ])
    );
    fs.writeFileBytes.mockRejectedValue(new Error("disk full"));

    const result = await importGameZip("/tmp/half.zip");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("disk full");
    expect(fs.deleteItem).toHaveBeenCalledWith("/app/games/half");
  });

  it("readFileBytes 失败返回错误，不抛", async () => {
    fs.readFileBytes.mockRejectedValue(new Error("permission denied"));
    const result = await importGameZip("/tmp/nope.zip");
    expect(result).toEqual({ ok: false, error: "permission denied" });
    expect(fs.createDir).not.toHaveBeenCalled();
  });

  it("base64 解码容忍空白（换行）", async () => {
    const b64 = await packZip([hasManifest(), textEntry("game.js", ENTRY_CODE)]);
    fs.readFileBytes.mockResolvedValue(b64.replace(/(.{20})/g, "$1\n"));
    const result = await importGameZip("/tmp/wrapped-b64.zip");
    expect(result).toEqual({ ok: true, id: "my-game" });
    expect(fromBase64(toBase64(enc.encode("ok")))).toEqual(enc.encode("ok"));
  });
});

// ── exportGameArchive（契约 §5.2）────────────────────────

describe("exportGameArchive", () => {
  /** 内存目录树：目录路径 → 子项；文件路径 → base64。 */
  function installGameTree(tree: Record<string, Record<string, string>>): void {
    const dirs = new Map<string, string[]>();
    const fileMap = new Map<string, string>();
    for (const [dirName, files] of Object.entries(tree)) {
      const dir = `/app/games/${dirName}`;
      dirs.set(dir, []);
      for (const [name, text] of Object.entries(files)) {
        const parts = name.split("/");
        if (parts.length === 1) {
          dirs.get(dir)?.push(name);
          fileMap.set(`${dir}/${name}`, toBase64(enc.encode(text)));
        } else {
          // 一层子目录：assets/x
          const subName = parts[0] ?? "";
          if (!dirs.get(dir)?.includes(subName)) dirs.get(dir)?.push(subName);
          const subDir = `${dir}/${subName}`;
          const existing = dirs.get(subDir) ?? [];
          existing.push(parts[1] ?? "");
          dirs.set(subDir, existing);
          fileMap.set(`${dir}/${name}`, toBase64(enc.encode(text)));
        }
      }
    }
    fs.listDir.mockImplementation(async (path) => {
      const list = dirs.get(path);
      if (!list) throw new Error(`List dir error: ${path}`);
      return list;
    });
    fs.readFileBytes.mockImplementation(async (path) => {
      const data = fileMap.get(path);
      if (!data) throw new Error(`File not found: ${path}`);
      return data;
    });
  }

  it("非法 id 返回错误且不读目录", async () => {
    const result = await exportGameArchive("Bad_ID!");
    expect(result).toEqual({ ok: false, error: "游戏 id 非法" });
    expect(fs.listDir).not.toHaveBeenCalled();
  });

  it("游戏目录不存在 → 游戏不存在", async () => {
    fs.listDir.mockRejectedValue(new Error("List dir error: not found"));
    const result = await exportGameArchive("my-game");
    expect(result).toEqual({ ok: false, error: "游戏不存在" });
    expect(fs.writeFileBytes).not.toHaveBeenCalled();
  });

  it("导出成功：zip 可解出原文件，写到 <appDir>/exports/<id>.mychat-game", async () => {
    installGameTree({
      "my-game": {
        "manifest.json": manifestJson(),
        "game.js": ENTRY_CODE,
        "assets/sprite.txt": "sprite-bytes",
      },
    });

    const result = await exportGameArchive("my-game");
    expect(result).toEqual({ ok: true, path: "/app/exports/my-game.mychat-game" });
    expect(fs.createDir).toHaveBeenCalledWith("/app/exports");
    expect(fs.writeFileBytes).toHaveBeenCalledTimes(1);
    const call = fs.writeFileBytes.mock.calls[0];
    expect(call?.[0]).toBe("/app/exports/my-game.mychat-game");
    const bytes = fromBase64(call?.[1] ?? "");
    const unzipped = await unzip(bytes);
    expect([...unzipped.keys()].sort()).toEqual(["assets/sprite.txt", "game.js", "manifest.json"]);
    expect(new TextDecoder().decode(unzipped.get("game.js"))).toBe(ENTRY_CODE);
    expect(new TextDecoder().decode(unzipped.get("manifest.json"))).toBe(manifestJson());
    expect(new TextDecoder().decode(unzipped.get("assets/sprite.txt"))).toBe("sprite-bytes");
  });

  it("createDir(exports) 失败被忽略，仍写入成功", async () => {
    installGameTree({ "my-game": { "manifest.json": manifestJson(), "game.js": ENTRY_CODE } });
    fs.createDir.mockRejectedValue(new Error("exists"));
    const result = await exportGameArchive("my-game");
    expect(result).toEqual({ ok: true, path: "/app/exports/my-game.mychat-game" });
  });

  it("writeFileBytes 失败返回错误", async () => {
    installGameTree({ "my-game": { "manifest.json": manifestJson(), "game.js": ENTRY_CODE } });
    fs.writeFileBytes.mockRejectedValue(new Error("disk full"));
    const result = await exportGameArchive("my-game");
    expect(result).toEqual({ ok: false, error: "disk full" });
  });
});

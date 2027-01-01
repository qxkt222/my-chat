// games/user-games.test.ts — 用户游戏：manifest 校验 / 目录扫描 / zip 导入导出 / ESM 加载（契约 §6；0.6.0 W7-B 注入 GameFs）
import { describe, expect, it, vi } from "vitest";
import { zipFiles, unzip, type ZipEntryInput } from "@/lib/zip";
import {
  GAMES_DIR_NAME,
  GAME_ZIP_LIMITS,
  MAX_ENTRY_BYTES,
  exportGameArchive,
  gamesDirOf,
  importGameZip,
  loadUserGameModule,
  scanUserGames,
  userEntryFromManifest,
  validateUserGameManifest,
  type GameFs,
} from "./user-games";
import type { UserGameManifest } from "./types";

// ── 内存版 GameFs（路径统一 `/` 分隔；写文件自动建父目录）──────────

interface MemFs extends GameFs {
  files: Map<string, Uint8Array>;
  dirs: Set<string>;
  writes: string[];
  text(path: string): string;
  addDir(path: string): void;
}

function makeMemFs(): MemFs {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>();
  const writes: string[] = [];
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const parentOf = (p: string): string => {
    const idx = p.lastIndexOf("/");
    return idx <= 0 ? "" : p.slice(0, idx);
  };
  const ensureDirs = (p: string): void => {
    let cur = parentOf(p);
    while (cur !== "") {
      dirs.add(cur);
      cur = parentOf(cur);
    }
  };

  const mem: MemFs = {
    files,
    dirs,
    writes,
    text: (path) => decoder.decode(files.get(path) ?? new Uint8Array()),
    addDir(path) {
      ensureDirs(`${path}/x`);
    },
    async list(path) {
      const prefix = `${path}/`;
      if (!dirs.has(path)) throw new Error(`List dir error: ${path}`);
      const names = new Set<string>();
      for (const f of files.keys()) {
        if (f.startsWith(prefix)) {
          const rest = f.slice(prefix.length);
          const first = rest.split("/")[0];
          if (first !== undefined && first !== "") names.add(first);
        }
      }
      for (const d of dirs) {
        if (d.startsWith(prefix)) {
          const rest = d.slice(prefix.length);
          const first = rest.split("/")[0];
          if (first !== undefined && first !== "") names.add(first);
        }
      }
      return [...names].sort();
    },
    async readText(path) {
      const data = files.get(path);
      if (data === undefined) throw new Error(`Read error: ${path}`);
      return decoder.decode(data);
    },
    async readBytes(path) {
      const data = files.get(path);
      if (data === undefined) throw new Error(`Read error: ${path}`);
      return data;
    },
    async writeText(path, content) {
      writes.push(path);
      ensureDirs(path);
      files.set(path, encoder.encode(content));
    },
    async writeBytes(path, data) {
      writes.push(path);
      ensureDirs(path);
      files.set(path, data);
    },
    async mkdir(path) {
      ensureDirs(`${path}/x`);
    },
    async remove(path) {
      const prefix = `${path}/`;
      files.delete(path);
      dirs.delete(path);
      for (const f of [...files.keys()]) if (f.startsWith(prefix)) files.delete(f);
      for (const d of [...dirs]) if (d.startsWith(prefix)) dirs.delete(d);
    },
  };
  return mem;
}

const ROOT = "/data/v6/files";
const GAMES_DIR = gamesDirOf(ROOT);
const enc = new TextEncoder();

function zipEntries(input: ZipEntryInput[]): Promise<Uint8Array> {
  return zipFiles(input);
}

function addUserGame(
  fs: MemFs,
  id: string,
  manifestObj: Record<string, unknown>,
  code = "export function mount() {}"
): string {
  const dir = `${GAMES_DIR}/${id}`;
  fs.addDir(dir);
  fs.files.set(`${dir}/manifest.json`, enc.encode(JSON.stringify(manifestObj)));
  fs.files.set(`${dir}/game.js`, enc.encode(code));
  return dir;
}

const BASE_MANIFEST = { schemaVersion: 1, id: "mygame", name: "My Game" };

// ── manifest 校验 ─────────────────────────────────────────

describe("validateUserGameManifest", () => {
  it("最小合法 manifest 补齐默认值", () => {
    const res = validateUserGameManifest(BASE_MANIFEST, { builtinIds: [] });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.manifest).toEqual({
      schemaVersion: 1,
      id: "mygame",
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
    const res = validateUserGameManifest(
      {
        schemaVersion: 1,
        id: "full",
        name: "  Full Game  ",
        description: "desc",
        category: "puzzle",
        controls: { up: ["ArrowUp", "W", "w"], fire: [" ", "Space"] },
        hasScore: true,
        hasSave: true,
        entry: "main.mjs",
      },
      { builtinIds: [] }
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.manifest.name).toBe("Full Game");
    expect(res.manifest.category).toBe("puzzle");
    expect(res.manifest.controls).toEqual({ up: ["ArrowUp", "w"], fire: ["Space"] });
    expect(res.manifest.hasScore).toBe(true);
    expect(res.manifest.hasSave).toBe(true);
    expect(res.manifest.entry).toBe("main.mjs");
  });

  it("非法输入逐项拒绝（返回 ok:false + 中文 error）", () => {
    const bad: Array<[unknown, RegExp]> = [
      [null, /JSON 对象/],
      ["x", /JSON 对象/],
      [{ ...BASE_MANIFEST, schemaVersion: 2 }, /schemaVersion/],
      [{ ...BASE_MANIFEST, id: "Bad_ID" }, /manifest\.id/],
      [{ ...BASE_MANIFEST, id: "" }, /manifest\.id/],
      [{ ...BASE_MANIFEST, name: 123 }, /manifest\.name/],
      [{ ...BASE_MANIFEST, name: "   " }, /manifest\.name/],
      [{ ...BASE_MANIFEST, name: "x".repeat(81) }, /manifest\.name/],
      [{ ...BASE_MANIFEST, description: 5 }, /description/],
      [{ ...BASE_MANIFEST, description: "x".repeat(301) }, /description/],
      [{ ...BASE_MANIFEST, category: "racing" }, /category/],
      [{ ...BASE_MANIFEST, controls: "up" }, /controls/],
      [{ ...BASE_MANIFEST, controls: { up: "w" } }, /controls\.up/],
      [{ ...BASE_MANIFEST, controls: { up: [1] } }, /controls\.up/],
      [{ ...BASE_MANIFEST, controls: { up: ["a", "b", "c", "d", "e"] } }, /最多 4 个键/],
      [{ ...BASE_MANIFEST, hasScore: "yes" }, /hasScore/],
      [{ ...BASE_MANIFEST, hasSave: 1 }, /hasSave/],
      [{ ...BASE_MANIFEST, entry: "../evil.js" }, /manifest\.entry/],
      [{ ...BASE_MANIFEST, entry: "sub/game.js" }, /manifest\.entry/],
      [{ ...BASE_MANIFEST, entry: "game.txt" }, /manifest\.entry/],
    ];
    for (const [raw, pattern] of bad) {
      const res = validateUserGameManifest(raw, { builtinIds: [] });
      expect(res.ok, JSON.stringify(raw)).toBe(false);
      if (!res.ok) expect(res.error).toMatch(pattern);
    }
  });

  it("id 合法性边界：单字符 / 32 字符最大长度可通过，33 字符被拒", () => {
    expect(validateUserGameManifest({ ...BASE_MANIFEST, id: "a" }, { builtinIds: [] }).ok).toBe(
      true
    );
    expect(
      validateUserGameManifest({ ...BASE_MANIFEST, id: "a".repeat(32) }, { builtinIds: [] }).ok
    ).toBe(true);
    expect(
      validateUserGameManifest({ ...BASE_MANIFEST, id: "a".repeat(33) }, { builtinIds: [] }).ok
    ).toBe(false);
  });

  it("entry 允许 .js / .mjs，默认 game.js", () => {
    for (const entry of ["game.js", "run.mjs", "a_b-c.1.js"]) {
      const res = validateUserGameManifest({ ...BASE_MANIFEST, entry }, { builtinIds: [] });
      expect(res.ok).toBe(true);
    }
    const def = validateUserGameManifest(BASE_MANIFEST, { builtinIds: [] });
    expect(def.ok && def.manifest.entry).toBe("game.js");
  });

  it("与内置 id 冲突被拒绝", () => {
    const res = validateUserGameManifest(
      { ...BASE_MANIFEST, id: "snake" },
      { builtinIds: ["snake"] }
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("内置游戏冲突");
  });
});

describe("userEntryFromManifest", () => {
  it("生成用户游戏元数据：order 1000 / 宽高 0 / source user / entryPath 用归一化 manifest", () => {
    const res = validateUserGameManifest(
      { ...BASE_MANIFEST, name: "My Game", controls: { up: ["W"] }, hasScore: true },
      { builtinIds: [] }
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const entry = userEntryFromManifest("/data/v6/files/games/mygame/", res.manifest);
    expect(entry.dir).toBe("/data/v6/files/games/mygame");
    expect(entry.entryPath).toBe("/data/v6/files/games/mygame/game.js");
    expect(entry.meta).toEqual({
      id: "mygame",
      titleKey: "My Game",
      descKey: "",
      category: "casual",
      controls: { up: ["w"] },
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
      id: "x",
      name: "X",
      entry: "game.js",
    };
    const entry = userEntryFromManifest("/root/x", manifest);
    expect(entry.meta.descKey).toBe("");
    expect(entry.meta.category).toBe("casual");
    expect(entry.meta.hasScore).toBe(false);
    expect(entry.meta.hasSave).toBe(false);
  });
});

// ── 扫描 ────────────────────────────────────────────────

describe("scanUserGames", () => {
  it("GAMES_DIR_NAME 与 gamesDirOf", () => {
    expect(GAMES_DIR_NAME).toBe("games");
    expect(gamesDirOf("/a/b")).toBe("/a/b/games");
    expect(gamesDirOf("/a/b/")).toBe("/a/b/games");
    expect(gamesDirOf("C:\\a\\v6\\files")).toBe("C:\\a\\v6\\files/games");
  });

  it("扫描正常游戏并按 id 排序，忽略其它坏项进 errors", async () => {
    const fs = makeMemFs();
    fs.addDir(GAMES_DIR);
    addUserGame(fs, "zeta", { ...BASE_MANIFEST, id: "zeta", name: "Zeta" });
    addUserGame(fs, "alpha", { ...BASE_MANIFEST, id: "alpha", name: "Alpha" });
    fs.addDir(`${GAMES_DIR}/broken-json`);
    fs.files.set(`${GAMES_DIR}/broken-json/manifest.json`, enc.encode("{bad"));
    fs.addDir(`${GAMES_DIR}/no-entry`);
    fs.files.set(
      `${GAMES_DIR}/no-entry/manifest.json`,
      enc.encode(JSON.stringify({ ...BASE_MANIFEST, id: "no-entry", name: "No Entry" }))
    );

    const result = await scanUserGames(fs, GAMES_DIR, { builtinIds: [] });
    expect(result.games.map((g) => g.meta.id)).toEqual(["alpha", "zeta"]);
    expect(result.games[0]?.entryPath).toBe(`${GAMES_DIR}/alpha/game.js`);
    expect(result.errors).toHaveLength(2);
    expect(result.errors.some((e) => e.startsWith("broken-json:"))).toBe(true);
    expect(result.errors.some((e) => e.startsWith("no-entry:"))).toBe(true);
  });

  it("与内置冲突 / 入口超 512KB / 入口为空 都进 errors，不中断其它游戏", async () => {
    const fs = makeMemFs();
    fs.addDir(GAMES_DIR);
    addUserGame(fs, "ok", { ...BASE_MANIFEST, id: "ok", name: "OK" });
    addUserGame(fs, "snake", { ...BASE_MANIFEST, id: "snake", name: "Snake" });
    addUserGame(
      fs,
      "big",
      { ...BASE_MANIFEST, id: "big", name: "Big" },
      "x".repeat(MAX_ENTRY_BYTES + 1)
    );
    addUserGame(fs, "empty", { ...BASE_MANIFEST, id: "empty", name: "Empty" }, "");

    const result = await scanUserGames(fs, GAMES_DIR, { builtinIds: ["snake"] });
    expect(result.games.map((g) => g.meta.id)).toEqual(["ok"]);
    expect(result.errors).toHaveLength(3);
    expect(result.errors.join("\n")).toContain("内置游戏冲突");
    expect(result.errors.join("\n")).toContain("512KB");
    expect(result.errors.join("\n")).toContain("入口文件为空");
  });

  it("目录不存在（list 首次失败）时 mkdir 后再列一次", async () => {
    const fs = makeMemFs();
    const result = await scanUserGames(fs, GAMES_DIR, { builtinIds: [] });
    expect(result).toEqual({ games: [], errors: [] });
    expect(fs.dirs.has(GAMES_DIR)).toBe(true);
  });

  it("mkdir 后仍列不出 → 返回 errors 不抛", async () => {
    const fs = makeMemFs();
    fs.list = () => Promise.reject(new Error("list boom"));
    const result = await scanUserGames(fs, GAMES_DIR, { builtinIds: [] });
    expect(result.games).toEqual([]);
    expect(result.errors[0]).toContain("list boom");
  });
});

// ── ESM 加载 ─────────────────────────────────────────────

describe("loadUserGameModule", () => {
  it("读取入口 → 传 blob: URL 给 loader → 返回 named mount，并 revoke URL", async () => {
    const fs = makeMemFs();
    fs.addDir(`${GAMES_DIR}/g`);
    fs.files.set(`${GAMES_DIR}/g/game.js`, enc.encode("export function mount() {}"));
    const mount = vi.fn();
    const createSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-1");
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const loader = vi.fn(() => Promise.resolve({ mount }));

    const mod = await loadUserGameModule(fs, `${GAMES_DIR}/g/game.js`, loader);
    expect(mod.mount).toBe(mount);
    expect(loader).toHaveBeenCalledWith("blob:mock-1");
    expect(revokeSpy).toHaveBeenCalledWith("blob:mock-1");
    createSpy.mockRestore();
    revokeSpy.mockRestore();
  });

  it("支持 export default { mount }", async () => {
    const fs = makeMemFs();
    fs.addDir(`${GAMES_DIR}/g`);
    fs.files.set(`${GAMES_DIR}/g/game.js`, enc.encode("export default { mount() {} }"));
    const mount = vi.fn();
    const createSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-2");
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const mod = await loadUserGameModule(fs, `${GAMES_DIR}/g/game.js`, () =>
      Promise.resolve({ default: { mount } })
    );
    expect(mod.mount).toBe(mount);
    createSpy.mockRestore();
    revokeSpy.mockRestore();
  });

  it("空入口 / 超 512KB / 无 mount → 抛错（空入口不调 loader）", async () => {
    const fs = makeMemFs();
    fs.addDir(`${GAMES_DIR}/g`);
    const loader = vi.fn(() => Promise.resolve({ mount: vi.fn() }));

    fs.files.set(`${GAMES_DIR}/g/game.js`, enc.encode(""));
    await expect(loadUserGameModule(fs, `${GAMES_DIR}/g/game.js`, loader)).rejects.toThrow(
      "入口文件为空"
    );
    expect(loader).not.toHaveBeenCalled();

    fs.files.set(`${GAMES_DIR}/g/game.js`, enc.encode("x".repeat(MAX_ENTRY_BYTES + 1)));
    await expect(loadUserGameModule(fs, `${GAMES_DIR}/g/game.js`, loader)).rejects.toThrow("512KB");

    fs.files.set(`${GAMES_DIR}/g/game.js`, enc.encode("export const nope = 1"));
    const createSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-3");
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    await expect(
      loadUserGameModule(fs, `${GAMES_DIR}/g/game.js`, () => Promise.resolve({ nope: 1 }))
    ).rejects.toThrow("mount");
    expect(revokeSpy).toHaveBeenCalledWith("blob:mock-3");
    createSpy.mockRestore();
    revokeSpy.mockRestore();
  });
});

// ── zip 导入 ─────────────────────────────────────────────

describe("importGameZip", () => {
  async function zipOf(input: ZipEntryInput[]): Promise<Uint8Array> {
    return zipEntries(input);
  }

  function putSource(fs: MemFs, bytes: Uint8Array, path = "/picked/game.mychat-game"): string {
    fs.files.set(path, bytes);
    return path;
  }

  it("正常导入：写入 manifest.json、入口文本与 assets 二进制，返回 id", async () => {
    const fs = makeMemFs();
    fs.addDir(GAMES_DIR);
    const asset = new Uint8Array([1, 2, 3, 250]);
    const bytes = await zipOf([
      {
        name: "manifest.json",
        data: enc.encode(
          JSON.stringify({ ...BASE_MANIFEST, id: "zipgame", name: "Zip Game", entry: "main.js" })
        ),
      },
      { name: "main.js", data: enc.encode("export function mount() {}") },
      { name: "assets/logo.bin", data: asset },
    ]);
    const res = await importGameZip(fs, putSource(fs, bytes), {
      builtinIds: [],
      gamesDir: GAMES_DIR,
    });
    expect(res).toEqual({ ok: true, id: "zipgame" });
    expect(fs.text(`${GAMES_DIR}/zipgame/manifest.json`)).toContain('"id": "zipgame"');
    expect(fs.text(`${GAMES_DIR}/zipgame/main.js`)).toBe("export function mount() {}");
    expect(fs.files.get(`${GAMES_DIR}/zipgame/assets/logo.bin`)).toEqual(asset);
  });

  it("所有条目在单一顶层目录下时剥掉前缀", async () => {
    const fs = makeMemFs();
    fs.addDir(GAMES_DIR);
    const bytes = await zipOf([
      {
        name: "pkg/manifest.json",
        data: enc.encode(JSON.stringify({ ...BASE_MANIFEST, id: "pref", name: "Pref" })),
      },
      { name: "pkg/game.js", data: enc.encode("export function mount() {}") },
    ]);
    const res = await importGameZip(fs, putSource(fs, bytes), {
      builtinIds: [],
      gamesDir: GAMES_DIR,
    });
    expect(res).toEqual({ ok: true, id: "pref" });
    expect(fs.files.has(`${GAMES_DIR}/pref/game.js`)).toBe(true);
  });

  it("games 目录不存在时先 mkdir(gamesDir)", async () => {
    const fs = makeMemFs();
    const bytes = await zipOf([
      {
        name: "manifest.json",
        data: enc.encode(JSON.stringify({ ...BASE_MANIFEST, id: "fresh", name: "Fresh" })),
      },
      { name: "game.js", data: enc.encode("mount") },
    ]);
    const res = await importGameZip(fs, putSource(fs, bytes), {
      builtinIds: [],
      gamesDir: GAMES_DIR,
    });
    expect(res).toEqual({ ok: true, id: "fresh" });
    expect(fs.dirs.has(GAMES_DIR)).toBe(true);
  });

  it("同 id 已存在 → 拒绝覆盖，不写文件", async () => {
    const fs = makeMemFs();
    fs.addDir(GAMES_DIR);
    addUserGame(fs, "dup", { ...BASE_MANIFEST, id: "dup", name: "Dup" });
    const before = fs.writes.length;
    const bytes = await zipOf([
      {
        name: "manifest.json",
        data: enc.encode(JSON.stringify({ ...BASE_MANIFEST, id: "dup", name: "Dup2" })),
      },
      { name: "game.js", data: enc.encode("new") },
    ]);
    const res = await importGameZip(fs, putSource(fs, bytes), {
      builtinIds: [],
      gamesDir: GAMES_DIR,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("已存在");
    expect(fs.writes.length).toBe(before);
    expect(fs.text(`${GAMES_DIR}/dup/game.js`)).toContain("mount");
  });

  it("坏包 / 缺 manifest / 非 JSON manifest / 缺入口 / 非法路径 均返回中文错误", async () => {
    const fs = makeMemFs();
    fs.addDir(GAMES_DIR);
    const cases: Array<[Uint8Array, RegExp]> = [
      [enc.encode("not a zip"), /zip|EOCD/],
      [await zipOf([{ name: "game.js", data: enc.encode("x") }]), /manifest\.json/],
      [await zipOf([{ name: "manifest.json", data: enc.encode("{bad") }]), /合法 JSON/],
      [
        await zipOf([
          {
            name: "manifest.json",
            data: enc.encode(JSON.stringify({ ...BASE_MANIFEST, id: "noentry" })),
          },
          { name: "other.js", data: enc.encode("x") },
        ]),
        /缺少入口文件/,
      ],
      [
        await zipOf([
          {
            name: "manifest.json",
            data: enc.encode(JSON.stringify({ ...BASE_MANIFEST, id: "evil" })),
          },
          { name: "game.js", data: enc.encode("x") },
          { name: "other/file.txt", data: enc.encode("x") },
        ]),
        /不允许的文件路径/,
      ],
    ];
    let n = 0;
    for (const [bytes, pattern] of cases) {
      const res = await importGameZip(fs, putSource(fs, bytes, `/picked/bad-${n}.mychat-game`), {
        builtinIds: [],
        gamesDir: GAMES_DIR,
      });
      n += 1;
      expect(res.ok, String(pattern)).toBe(false);
      if (!res.ok) expect(res.error).toMatch(pattern);
    }
  });

  it("与内置 id 冲突被校验拒绝", async () => {
    const fs = makeMemFs();
    fs.addDir(GAMES_DIR);
    const bytes = await zipOf([
      {
        name: "manifest.json",
        data: enc.encode(JSON.stringify({ ...BASE_MANIFEST, id: "snake" })),
      },
      { name: "game.js", data: enc.encode("x") },
    ]);
    const res = await importGameZip(fs, putSource(fs, bytes), {
      builtinIds: ["snake"],
      gamesDir: GAMES_DIR,
    });
    expect(res.ok).toBe(false);
  });

  it("写盘中途失败：remove(gameDir) 兜底清理并返回错误", async () => {
    const fs = makeMemFs();
    fs.addDir(GAMES_DIR);
    const originalWriteBytes = fs.writeBytes.bind(fs);
    fs.writeBytes = async (path, data) => {
      if (path.endsWith("logo.png")) throw new Error("disk full");
      return originalWriteBytes(path, data);
    };
    const bytes = await zipOf([
      {
        name: "manifest.json",
        data: enc.encode(JSON.stringify({ ...BASE_MANIFEST, id: "half", name: "Half" })),
      },
      { name: "game.js", data: enc.encode("mount") },
      { name: "assets/logo.png", data: new Uint8Array([9]) },
    ]);
    const res = await importGameZip(fs, putSource(fs, bytes), {
      builtinIds: [],
      gamesDir: GAMES_DIR,
    });
    expect(res).toEqual({ ok: false, error: "disk full" });
    expect(fs.dirs.has(`${GAMES_DIR}/half`)).toBe(false);
    expect([...fs.files.keys()].some((k) => k.includes("/half/"))).toBe(false);
  });

  it("源文件读取失败返回错误，不抛", async () => {
    const fs = makeMemFs();
    fs.addDir(GAMES_DIR);
    const res = await importGameZip(fs, "/picked/missing.mychat-game", {
      builtinIds: [],
      gamesDir: GAMES_DIR,
    });
    expect(res.ok).toBe(false);
  });

  it("zip 限额与契约一致（≤5MB / ≤100 条 / 单文件 ≤2MB）", () => {
    expect(GAME_ZIP_LIMITS).toEqual({
      maxFiles: 100,
      maxFileBytes: 2 * 1024 * 1024,
      maxTotalBytes: 5 * 1024 * 1024,
    });
  });

  it("条目数超过上限被拒（101 个文件）", async () => {
    const fs = makeMemFs();
    fs.addDir(GAMES_DIR);
    const entries: ZipEntryInput[] = [
      { name: "manifest.json", data: enc.encode(JSON.stringify({ ...BASE_MANIFEST, id: "many" })) },
      { name: "game.js", data: enc.encode("x") },
    ];
    for (let i = 0; i < 110; i += 1) {
      entries.push({ name: `assets/f${i}.txt`, data: enc.encode("a") });
    }
    const bytes = await zipOf(entries);
    const res = await importGameZip(fs, putSource(fs, bytes), {
      builtinIds: [],
      gamesDir: GAMES_DIR,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("条目数超过上限");
  });
});

// ── zip 导出 ─────────────────────────────────────────────

describe("exportGameArchive", () => {
  it("非法 id 返回错误且不读目录", async () => {
    const fs = makeMemFs();
    const listSpy = vi.fn(fs.list);
    fs.list = listSpy;
    const res = await exportGameArchive(fs, ROOT, "../evil");
    expect(res.ok).toBe(false);
    expect(listSpy).not.toHaveBeenCalled();
  });

  it("游戏目录不存在 → 游戏不存在", async () => {
    const fs = makeMemFs();
    fs.addDir(GAMES_DIR);
    const res = await exportGameArchive(fs, ROOT, "ghost");
    expect(res).toEqual({ ok: false, error: "游戏不存在" });
  });

  it("导出成功：zip 可解出原文件，写到 <filesRoot>/exports/<id>.mychat-game", async () => {
    const fs = makeMemFs();
    fs.addDir(GAMES_DIR);
    addUserGame(
      fs,
      "exp",
      { ...BASE_MANIFEST, id: "exp", name: "Exp" },
      "export function mount() {}"
    );
    fs.addDir(`${GAMES_DIR}/exp/assets`);
    fs.files.set(`${GAMES_DIR}/exp/assets/a.bin`, new Uint8Array([7, 8, 9]));

    const res = await exportGameArchive(fs, `${ROOT}/`, "exp");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.path).toBe(`${ROOT}/exports/exp.mychat-game`);
    const out = fs.files.get(res.path);
    expect(out).toBeDefined();
    const files = await unzip(out ?? new Uint8Array());
    expect([...files.keys()].sort()).toEqual(["assets/a.bin", "game.js", "manifest.json"]);
    expect(files.get("assets/a.bin")).toEqual(new Uint8Array([7, 8, 9]));
  });

  it("mkdir(exports) 失败被忽略，仍写入成功", async () => {
    const fs = makeMemFs();
    fs.addDir(GAMES_DIR);
    addUserGame(fs, "exp2", { ...BASE_MANIFEST, id: "exp2", name: "Exp2" });
    fs.mkdir = () => Promise.reject(new Error("exists"));
    const res = await exportGameArchive(fs, ROOT, "exp2");
    expect(res.ok).toBe(true);
  });

  it("writeBytes 失败返回错误", async () => {
    const fs = makeMemFs();
    fs.addDir(GAMES_DIR);
    addUserGame(fs, "exp3", { ...BASE_MANIFEST, id: "exp3", name: "Exp3" });
    fs.writeBytes = () => Promise.reject(new Error("write boom"));
    const res = await exportGameArchive(fs, ROOT, "exp3");
    expect(res).toEqual({ ok: false, error: "write boom" });
  });
});

// stores/useCharacterStore/load.test.ts — 启动加载的并发契约与等价行为
//
// 钉住两件事：
//   1. 并发：角色/预设/名册索引同批读；personas/active_persona_id/enabled_lorebooks/
//      lorebook.json/lorebooks 列表同批读；世界书文件同批读。在第一个 promise resolve
//      之前，同批的读请求必须已经全部发出。
//   2. 等价：结果按 listDir 原顺序回收（与 resolve 完成顺序无关）；坏文件跳过不阻断；
//      Persona 旧单值迁移、activePersonaId 清理、迁移/索引落盘语义不变。
import { describe, it, expect, vi, beforeEach } from "vitest";

const tauri = vi.hoisted(() => ({
  getAppDir: vi.fn<() => Promise<string>>(),
  listDir: vi.fn<(path: string) => Promise<string[]>>(),
  readFile: vi.fn<(path: string) => Promise<string>>(),
  writeFile: vi.fn<(path: string, content: string) => Promise<void>>(),
  dbGetSetting: vi.fn<(key: string) => Promise<string>>(),
  logDiag: vi.fn<(message: string) => void>(),
}));

vi.mock("@/lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tauri")>();
  return { ...actual, ...tauri };
});

import { useCharacterStore } from "../useCharacterStore";
import { BUILTIN_PRESETS } from "./constants";

const appDir = "/app";
const indexPath = `${appDir}/presets/roster-index.json`;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason?: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type FileEntry = string | (() => Promise<string>);
type LoreDirEntry = string[] | Promise<string[]> | (() => Promise<string[]>);
type SettingEntry = string | (() => Promise<string>);

interface FsSetup {
  chars?: string[];
  presets?: string[];
  lorebooks?: LoreDirEntry;
  files?: Record<string, FileEntry>;
}

/** 按路径路由 listDir / readFile；缺失的文件一律 ENOENT */
function setupFs({ chars = [], presets = [], lorebooks = [], files = {} }: FsSetup): void {
  tauri.listDir.mockImplementation((path) => {
    if (path === `${appDir}/characters`) return Promise.resolve(chars);
    if (path === `${appDir}/presets`) return Promise.resolve(presets);
    if (path === `${appDir}/lorebooks`) {
      return typeof lorebooks === "function" ? lorebooks() : Promise.resolve(lorebooks);
    }
    return Promise.reject(new Error(`unexpected listDir: ${path}`));
  });
  tauri.readFile.mockImplementation((path) => {
    const entry = files[path];
    if (entry === undefined) return Promise.reject(new Error(`ENOENT: ${path}`));
    return typeof entry === "function" ? entry() : Promise.resolve(entry);
  });
}

function setupSettings(settings: Record<string, SettingEntry> = {}): void {
  tauri.dbGetSetting.mockImplementation((key) => {
    const entry = settings[key];
    if (entry === undefined) return Promise.resolve("");
    return typeof entry === "function" ? entry() : Promise.resolve(entry);
  });
}

/** 一份已存在且非空的名册索引：避免无关用例触发索引重建写盘 */
function existingIndex(): string {
  return JSON.stringify({
    groupOrder: ["g"],
    entryOrder: { g: ["imp-x"] },
    updated_at: "2026-01-01T00:00:00.000Z",
  });
}

/** 一条已具备 group/order 的导入预设（不会触发旧数据迁移） */
function presetJson(over: Record<string, unknown>): string {
  return JSON.stringify({
    id: "imp-p1",
    name: "P",
    template: "t",
    group: "G",
    order: 0,
    created_at: "2025-01-01T00:00:00.000Z",
    ...over,
  });
}

/** 等待所有已排队的微任务跑完（Node 环境下用宏任务冲刷） */
async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  tauri.getAppDir.mockReset();
  tauri.listDir.mockReset();
  tauri.readFile.mockReset();
  tauri.writeFile.mockReset();
  tauri.dbGetSetting.mockReset();
  tauri.logDiag.mockReset();
  tauri.getAppDir.mockResolvedValue(appDir);
  tauri.writeFile.mockResolvedValue(undefined);
  setupFs({});
  setupSettings();
  useCharacterStore.setState({
    characters: [],
    personas: [],
    activePersonaId: "",
    globalLorebook: { entries: [] },
    lorebooks: {},
    enabledLorebookIds: [],
    presets: [...BUILTIN_PRESETS],
    rosterIndex: null,
    loaded: false,
  });
});

describe("useCharacterStore.load 并发化", () => {
  it("角色/预设/名册索引同批发出；乱序 resolve 仍按文件列表顺序落 state", async () => {
    const aDef = deferred<string>();
    const bDef = deferred<string>();
    const cDef = deferred<string>();
    const p1Def = deferred<string>();
    const p2Def = deferred<string>();
    const indexDef = deferred<string>();

    const files: Record<string, FileEntry> = {
      [`${appDir}/characters/a.json`]: () => aDef.promise,
      [`${appDir}/characters/b.json`]: () => bDef.promise,
      [`${appDir}/characters/c.json`]: () => cDef.promise,
      [`${appDir}/presets/p1.json`]: () => p1Def.promise,
      [`${appDir}/presets/p2.json`]: () => p2Def.promise,
      [indexPath]: () => indexDef.promise,
    };
    setupFs({ chars: ["a.json", "b.json", "c.json"], presets: ["p1.json", "p2.json"], files });

    const loadPromise = useCharacterStore.getState().load();
    await flush();

    // 在任何一个 readFile resolve 之前，3 角色 + 2 预设 + 1 名册索引都必须已发出
    expect(tauri.readFile).toHaveBeenCalledTimes(6);
    for (const f of ["a.json", "b.json", "c.json"]) {
      expect(tauri.readFile).toHaveBeenCalledWith(`${appDir}/characters/${f}`);
    }
    for (const f of ["p1.json", "p2.json"]) {
      expect(tauri.readFile).toHaveBeenCalledWith(`${appDir}/presets/${f}`);
    }
    expect(tauri.readFile).toHaveBeenCalledWith(indexPath);
    expect(useCharacterStore.getState().loaded).toBe(false);

    // 逆序 resolve（c → p2 → 索引 → b → a → p1）
    cDef.resolve(JSON.stringify({ id: "cc", name: "C" }));
    p2Def.resolve(presetJson({ id: "imp-p2", order: 1 }));
    indexDef.resolve(existingIndex());
    await flush();
    expect(useCharacterStore.getState().loaded).toBe(false);

    bDef.resolve(JSON.stringify({ id: "cb", name: "B" }));
    aDef.resolve(JSON.stringify({ id: "ca", name: "A" }));
    p1Def.resolve(presetJson({ id: "imp-p1", order: 0 }));
    await loadPromise;

    const s = useCharacterStore.getState();
    expect(s.loaded).toBe(true);
    // 顺序跟文件列表走，而不是跟 resolve 完成顺序走
    expect(s.characters.map((c) => c.id)).toEqual(["ca", "cb", "cc"]);
    expect(s.presets.map((p) => p.id)).toEqual([
      ...BUILTIN_PRESETS.map((p) => p.id),
      "imp-p1",
      "imp-p2",
    ]);
    expect(s.rosterIndex).toEqual({
      groupOrder: ["g"],
      entryOrder: { g: ["imp-x"] },
      updated_at: "2026-01-01T00:00:00.000Z",
    });
    expect(tauri.writeFile).not.toHaveBeenCalled();
  });

  it("坏 JSON / 无 id 角色 / 缺文件跳过不阻断；非 .json 与名册索引不当预设", async () => {
    setupFs({
      chars: ["good.json", "bad.json", "no-id.json", "missing.json", "readme.txt"],
      presets: ["good.json", "bad.json", "roster-index.json", "note.md"],
      files: {
        [`${appDir}/characters/good.json`]: JSON.stringify({ id: "c1", name: "好" }),
        [`${appDir}/characters/bad.json`]: "{not json",
        [`${appDir}/characters/no-id.json`]: JSON.stringify({ name: "无 id" }),
        [`${appDir}/presets/good.json`]: presetJson({ id: "imp-good" }),
        [`${appDir}/presets/bad.json`]: "{{{",
        [indexPath]: existingIndex(),
      },
    });

    await useCharacterStore.getState().load();

    const s = useCharacterStore.getState();
    expect(s.loaded).toBe(true);
    expect(s.characters.map((c) => c.id)).toEqual(["c1"]);
    expect(s.presets.map((p) => p.id)).toEqual([...BUILTIN_PRESETS.map((p) => p.id), "imp-good"]);
    expect(tauri.logDiag).toHaveBeenCalledTimes(1);
    expect(tauri.logDiag).toHaveBeenCalledWith("character file has no usable id: no-id.json");
    expect(tauri.readFile).not.toHaveBeenCalledWith(`${appDir}/characters/readme.txt`);
    expect(tauri.readFile).not.toHaveBeenCalledWith(`${appDir}/presets/note.md`);
    // 名册索引只作为索引读一次，不会被当成一条预设
    const indexReads = tauri.readFile.mock.calls.filter(([p]) => p === indexPath);
    expect(indexReads).toHaveLength(1);
  });

  it("personas / active_persona_id / enabled_lorebooks / lorebook.json / lorebooks 并发读取并写入 state", async () => {
    const personasDef = deferred<string>();
    const activeDef = deferred<string>();
    const enabledDef = deferred<string>();
    const globalDef = deferred<string>();
    const loreListDef = deferred<string[]>();

    setupFs({
      lorebooks: loreListDef.promise,
      files: {
        [indexPath]: existingIndex(),
        [`${appDir}/lorebook.json`]: () => globalDef.promise,
        [`${appDir}/lorebooks/b.json`]: JSON.stringify({
          name: "B书",
          entries: [{ keys: ["kb"], content: "B" }],
        }),
        [`${appDir}/lorebooks/c.json`]: JSON.stringify({
          name: "C书",
          entries: [{ keys: ["kc"], content: "C" }],
        }),
        [`${appDir}/lorebooks/broken.json`]: "{oops",
      },
    });
    setupSettings({
      personas: () => personasDef.promise,
      active_persona_id: () => activeDef.promise,
      enabled_lorebooks: () => enabledDef.promise,
    });

    const loadPromise = useCharacterStore.getState().load();
    await flush();

    // 五项在同一批：任一 resolve 前已全部发出
    expect(tauri.dbGetSetting).toHaveBeenCalledTimes(3);
    expect(tauri.dbGetSetting).toHaveBeenCalledWith("personas");
    expect(tauri.dbGetSetting).toHaveBeenCalledWith("active_persona_id");
    expect(tauri.dbGetSetting).toHaveBeenCalledWith("enabled_lorebooks");
    expect(tauri.readFile).toHaveBeenCalledWith(`${appDir}/lorebook.json`);
    expect(tauri.listDir).toHaveBeenCalledWith(`${appDir}/lorebooks`);
    expect(useCharacterStore.getState().loaded).toBe(false);

    enabledDef.resolve(JSON.stringify(["lb-b", 3, "", "lb-c"]));
    activeDef.resolve("p2");
    personasDef.resolve(
      JSON.stringify([
        { id: "p1", name: "甲", lorebookId: "lb-legacy" },
        { id: "p2", name: "乙", lorebookIds: ["lb-b"] },
      ])
    );
    globalDef.resolve(JSON.stringify({ name: "全局", entries: [{ keys: ["kg"], content: "G" }] }));
    loreListDef.resolve(["b.json", "a.txt", "broken.json", "c.json"]);
    await loadPromise;

    const s = useCharacterStore.getState();
    expect(s.loaded).toBe(true);
    expect(s.personas.map((p) => p.id)).toEqual(["p1", "p2"]);
    // 旧单值 lorebookId → lorebookIds 数组（sanitizePersonas 内迁移）
    expect(s.personas[0]?.lorebookIds).toEqual(["lb-legacy"]);
    expect(s.personas[0]?.lorebookId).toBe("lb-legacy");
    expect(s.personas[1]?.lorebookIds).toEqual(["lb-b"]);
    expect(s.activePersonaId).toBe("p2");
    expect(s.enabledLorebookIds).toEqual(["lb-b", "lb-c"]);
    expect(s.globalLorebook.name).toBe("全局");
    expect(s.globalLorebook.entries).toHaveLength(1);
    // 按 listDir 顺序写入，键顺序稳定；坏文件 broken.json 被跳过
    expect(Object.keys(s.lorebooks)).toEqual(["b", "c"]);
    expect(s.lorebooks["b"]?.name).toBe("B书");
    expect(s.lorebooks["c"]?.entries).toHaveLength(1);
    expect(tauri.readFile).not.toHaveBeenCalledWith(`${appDir}/lorebooks/a.txt`);
  });

  it("activePersonaId 不在 personas 中时清空；enabled / lorebook.json / lorebooks 读取失败退回默认值", async () => {
    setupFs({
      lorebooks: () => Promise.reject(new Error("no lorebooks dir")),
      files: {
        [indexPath]: existingIndex(),
        // 不提供 lorebook.json → readFile ENOENT
      },
    });
    setupSettings({
      personas: JSON.stringify([{ id: "p1", name: "甲", lorebookId: "lb9" }]),
      active_persona_id: "ghost",
      enabled_lorebooks: "{{bad",
    });

    await useCharacterStore.getState().load();

    const s = useCharacterStore.getState();
    expect(s.loaded).toBe(true);
    expect(s.personas.map((p) => p.id)).toEqual(["p1"]);
    expect(s.personas[0]?.lorebookIds).toEqual(["lb9"]);
    expect(s.activePersonaId).toBe("");
    expect(s.enabledLorebookIds).toEqual([]);
    expect(s.globalLorebook).toEqual({ entries: [] });
    expect(s.lorebooks).toEqual({});
  });

  it("旧预设触发迁移：changed>0 时写回导入预设文件，并按当前 presets 重建名册索引落盘", async () => {
    setupFs({
      presets: ["imp-old.json", "imp-new.json"],
      files: {
        [`${appDir}/presets/imp-old.json`]: JSON.stringify({
          id: "imp-old",
          name: "旧",
          template: "x",
          created_at: "2025-01-01T00:00:00.000Z",
        }),
        [`${appDir}/presets/imp-new.json`]: JSON.stringify({
          id: "imp-new",
          name: "新",
          template: "y",
          group: "G",
          order: 0,
          created_at: "2025-02-01T00:00:00.000Z",
        }),
      },
    });

    await useCharacterStore.getState().load();

    const s = useCharacterStore.getState();
    expect(s.loaded).toBe(true);
    expect(s.presets.map((p) => p.id)).toEqual([
      ...BUILTIN_PRESETS.map((p) => p.id),
      "imp-old",
      "imp-new",
    ]);
    // 迁移只补 group/order，且一律按未启用处理
    const oldPreset = s.presets.find((p) => p.id === "imp-old");
    expect(oldPreset?.group).toBe("导入预设");
    expect(oldPreset?.order).toBe(0);
    expect(oldPreset?.enabled).toBe(false);

    const writtenPaths = tauri.writeFile.mock.calls.map(([p]) => p);
    expect(writtenPaths).toEqual([
      `${appDir}/presets/imp-old.json`,
      `${appDir}/presets/imp-new.json`,
      indexPath,
    ]);
    const oldWrite = tauri.writeFile.mock.calls.find(
      ([p]) => p === `${appDir}/presets/imp-old.json`
    );
    const oldWritten = JSON.parse(oldWrite?.[1] ?? "{}") as {
      group?: unknown;
      order?: unknown;
      enabled?: unknown;
    };
    expect(oldWritten.group).toBe("导入预设");
    expect(oldWritten.order).toBe(0);
    expect(oldWritten.enabled).toBe(false);

    const indexWrite = tauri.writeFile.mock.calls.find(([p]) => p === indexPath);
    const indexWritten = JSON.parse(indexWrite?.[1] ?? "{}") as {
      groupOrder?: unknown;
      entryOrder?: unknown;
    };
    expect(indexWritten.groupOrder).toEqual(["导入预设", "G"]);
    expect(indexWritten.entryOrder).toEqual({
      导入预设: ["imp-old"],
      G: ["imp-new"],
    });
    expect(s.rosterIndex?.groupOrder).toEqual(["导入预设", "G"]);
    expect(s.rosterIndex?.entryOrder).toEqual({
      导入预设: ["imp-old"],
      G: ["imp-new"],
    });
  });

  it("名册索引损坏时退回空索引并重建落盘；索引文件本身不被当成预设", async () => {
    setupFs({
      presets: ["roster-index.json"],
      files: { [indexPath]: "{broken" },
    });

    await useCharacterStore.getState().load();

    const s = useCharacterStore.getState();
    expect(s.loaded).toBe(true);
    expect(s.presets.map((p) => p.id)).toEqual(BUILTIN_PRESETS.map((p) => p.id));
    expect(s.rosterIndex?.groupOrder).toEqual([]);
    expect(s.rosterIndex?.entryOrder).toEqual({});

    const indexWrite = tauri.writeFile.mock.calls.find(([p]) => p === indexPath);
    expect(indexWrite).toBeDefined();
    const written = JSON.parse(indexWrite?.[1] ?? "{}") as {
      groupOrder?: unknown;
      entryOrder?: unknown;
    };
    expect(written.groupOrder).toEqual([]);
    expect(written.entryOrder).toEqual({});
  });

  it("getAppDir 失败：最外层 catch 兜底，只置 loaded=true", async () => {
    tauri.getAppDir.mockRejectedValue(new Error("ipc down"));

    await useCharacterStore.getState().load();

    expect(useCharacterStore.getState().loaded).toBe(true);
    expect(tauri.listDir).not.toHaveBeenCalled();
    expect(tauri.dbGetSetting).not.toHaveBeenCalled();
    expect(tauri.writeFile).not.toHaveBeenCalled();
  });
});

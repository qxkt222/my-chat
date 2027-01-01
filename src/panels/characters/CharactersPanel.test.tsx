// @vitest-environment jsdom
// panels/characters/CharactersPanel.test.tsx — 角色卡面板：三态 / 列表详情搜索 / 新建编辑保存（字段保留）/
// 头像与 PNG·JSON 导入导出 / 收藏排序删除 / Persona / i18n。内核 `characters`+`chat` ns 与 host.fs 均为内存 fake。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { JsonObject, KernelClient } from "@/kernel/types";
import { KernelRpcError } from "@/kernel/types";
import type { HostFsStat, PanelHostApi } from "@/host/types";
import type { CharacterCard, Persona } from "@/types";
import { parseCharacterJson, parseCharacterPng, base64FromBytes } from "@/lib/character-card";
import { t as globalT, resetLocaleForTests, setLocale } from "@/lib/i18n";
import { resetShellStoreForTests, useShellStore } from "@/shell/state/shellStore";
import type { PanelEventBus, PanelProps } from "../types";
import CharactersPanel, { __clearAvatarCacheForTests } from "./index";

// ── fake kernel（characters ns + chat/tavern persona ns）────────────

interface Deferred<T> {
  promise: Promise<T>;
  resolve(v: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

interface KernelState {
  cards: Map<string, Record<string, unknown>>;
  index: Array<{ id: string; order: number; favorite: boolean }>;
  personas: Map<string, Persona>;
  activePersonaId: string | null;
  calls: Array<{ ns: string; method: string; args: JsonObject }>;
  fail: boolean;
  gate: Promise<void> | null;
}

function makeKernel(): { client: KernelClient; state: KernelState } {
  const state: KernelState = {
    cards: new Map(),
    index: [],
    personas: new Map(),
    activePersonaId: null,
    calls: [],
    fail: false,
    gate: null,
  };
  const orderOf = (id: string): number =>
    state.index.find((e) => e.id === id)?.order ?? Number.MAX_SAFE_INTEGER;
  const favOf = (id: string): boolean => state.index.find((e) => e.id === id)?.favorite === true;
  const withIndex = (card: Record<string, unknown>): Record<string, unknown> => ({
    ...card,
    favorite: favOf(String(card["id"])),
  });

  const rpc = async <T,>(ns: string, method: string, args: JsonObject = {}): Promise<T> => {
    state.calls.push({ ns, method, args });
    if (state.gate !== null) await state.gate;
    if (state.fail) throw new KernelRpcError("kernel/starting", "kernel is starting");
    if (ns === "characters") {
      switch (method) {
        case "list": {
          const list = [...state.cards.values()].map(withIndex).sort((a, b) => {
            const oa = orderOf(String(a["id"]));
            const ob = orderOf(String(b["id"]));
            if (oa !== ob) return oa - ob;
            const an = String(a["name"] ?? "");
            const bn = String(b["name"] ?? "");
            return an < bn ? -1 : an > bn ? 1 : 0;
          });
          return list as T;
        }
        case "save": {
          const card = { ...(args["card"] as unknown as Record<string, unknown>) };
          const id = String(card["id"]);
          state.cards.set(id, card);
          if (!state.index.some((e) => e.id === id)) {
            const max = state.index.reduce((m, e) => Math.max(m, e.order), -1);
            state.index.push({ id, order: max + 1, favorite: card["favorite"] === true });
          }
          return withIndex(state.cards.get(id) ?? card) as T;
        }
        case "remove": {
          const id = String(args["id"]);
          const existed = state.cards.delete(id);
          state.index = state.index.filter((e) => e.id !== id);
          return { deleted: existed } as T;
        }
        case "setFavorite": {
          const id = String(args["id"]);
          if (!state.cards.has(id)) throw new KernelRpcError("characters/not-found", "not found");
          let entry = state.index.find((e) => e.id === id);
          if (entry === undefined) {
            entry = { id, order: state.index.length, favorite: false };
            state.index.push(entry);
          }
          entry.favorite = args["favorite"] === true;
          return { ...entry } as T;
        }
        case "reorder": {
          const ids = args["ids"] as unknown as string[];
          ids.forEach((id, i) => {
            let entry = state.index.find((e) => e.id === id);
            if (entry === undefined) {
              entry = { id, order: i, favorite: false };
              state.index.push(entry);
            }
            entry.order = i;
          });
          return [...state.index].sort((a, b) => a.order - b.order) as T;
        }
        default:
          throw new KernelRpcError(`characters/${method}`, "unknown");
      }
    }
    if (ns === "chat") {
      switch (method) {
        case "tavern.listPersonas":
          return [...state.personas.values()] as T;
        case "tavern.putPersona": {
          const record = args["record"] as unknown as Persona;
          state.personas.set(record.id, { ...record });
          return { ...record } as T;
        }
        case "tavern.deletePersona": {
          const deleted = state.personas.delete(String(args["id"]));
          return { deleted } as T;
        }
        case "tavern.getGlobal":
          return {
            schemaVersion: 1,
            activePersonaId: state.activePersonaId,
            enabledLorebookIds: [],
            globalLorebook: null,
          } as T;
        case "tavern.patchGlobal": {
          const patch = args["patch"] as Record<string, unknown>;
          if ("activePersonaId" in patch) {
            state.activePersonaId = (patch["activePersonaId"] as string | null) ?? null;
          }
          return { schemaVersion: 1, activePersonaId: state.activePersonaId } as T;
        }
        default:
          throw new KernelRpcError(`chat/${method}`, "unknown");
      }
    }
    throw new KernelRpcError(`unknown ns ${ns}`, "ns");
  };

  const client: KernelClient = {
    rpc: rpc as KernelClient["rpc"],
    stream: () => (async function* () {})(),
    events: () => (async function* () {})(),
    status: () => ({
      state: "ready",
      version: "0.6.0",
      dshVersion: "0.4.0",
      latencyMs: 1,
      generation: 1,
    }),
    subscribeStatus: () => () => undefined,
  };
  return { client, state };
}

// ── fake host.fs ──────────────────────────────────────────

const ROOT = "/data/v6/files";

function makeFs() {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>(["/data", "/data/v6", "/data/v6/files"]);
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const parentOf = (p: string): string => {
    const i = p.lastIndexOf("/");
    return i <= 0 ? "" : p.slice(0, i);
  };
  const ensure = (p: string): void => {
    let cur = parentOf(p);
    while (cur !== "") {
      dirs.add(cur);
      cur = parentOf(cur);
    }
  };
  return {
    files,
    dirs,
    async readText(path: string) {
      const d = files.get(path);
      if (d === undefined) throw new Error(`read ${path}`);
      return dec.decode(d);
    },
    async readBytes(path: string) {
      const d = files.get(path);
      if (d === undefined) throw new Error(`read ${path}`);
      return d;
    },
    async writeText(path: string, content: string) {
      ensure(path);
      files.set(path, enc.encode(content));
    },
    async writeBytes(path: string, data: Uint8Array) {
      ensure(path);
      files.set(path, data);
    },
    async list(path: string) {
      if (!dirs.has(path)) throw new Error(`list ${path}`);
      const prefix = `${path}/`;
      const names = new Set<string>();
      for (const f of files.keys())
        if (f.startsWith(prefix)) names.add(f.slice(prefix.length).split("/")[0] ?? "");
      for (const d of dirs)
        if (d.startsWith(prefix)) names.add(d.slice(prefix.length).split("/")[0] ?? "");
      names.delete("");
      return [...names].sort();
    },
    async stat(path: string): Promise<HostFsStat> {
      const isFile = files.has(path);
      const isDir = dirs.has(path);
      return {
        exists: isFile || isDir,
        isFile,
        isDir,
        size: isFile ? (files.get(path)?.length ?? 0) : 0,
        modifiedMs: null,
      };
    },
    async mkdir(path: string) {
      ensure(`${path}/x`);
    },
    async remove(path: string) {
      const prefix = `${path}/`;
      files.delete(path);
      dirs.delete(path);
      for (const f of [...files.keys()]) if (f.startsWith(prefix)) files.delete(f);
      for (const d of [...dirs]) if (d.startsWith(prefix)) dirs.delete(d);
    },
    async rename(from: string, to: string) {
      const d = files.get(from);
      if (d !== undefined) {
        files.delete(from);
        files.set(to, d);
      }
    },
    async dataRoot() {
      return "/data/v6";
    },
    async filesRoot() {
      return ROOT;
    },
  };
}

function makeEvents(): PanelEventBus {
  const map = new Map<string, Set<(p: never) => void>>();
  return {
    on(event, handler) {
      const set = map.get(event) ?? new Set();
      set.add(handler as (p: never) => void);
      map.set(event, set);
      return () => {
        set.delete(handler as (p: never) => void);
      };
    },
    off(event, handler) {
      map.get(event)?.delete(handler as (p: never) => void);
    },
    emit(event, payload) {
      for (const h of [...(map.get(event) ?? [])]) (h as (p: unknown) => void)(payload);
    },
  };
}

const i18nZh = {
  t: (key: string, vars?: Record<string, string | number>) => globalT(key, vars),
  locale: "zh-CN" as const,
};

function setup(params = "") {
  const kernel = makeKernel();
  const fs = makeFs();
  const openFile = vi.fn<() => Promise<string>>(() => Promise.resolve(""));
  const host = {
    fs,
    dialog: { openFile },
    window: {
      openSecondary: vi.fn(),
      closeSelf: vi.fn(),
      setAlwaysOnTop: vi.fn(),
      setMiniMode: vi.fn(),
    },
  } as unknown as PanelHostApi;
  const events = makeEvents();
  const props: PanelProps = {
    panelId: "characters",
    params: new URLSearchParams(params),
    navigate: vi.fn(),
    host,
    kernel: kernel.client,
    i18n: i18nZh,
    events,
  };
  return { props, kernel, fs, openFile, events };
}

function addCard(
  state: KernelState,
  patch: Partial<CharacterCard> & { id: string }
): CharacterCard {
  const card: CharacterCard = {
    specVersion: "2",
    name: patch.id,
    description: "",
    personality: "",
    scenario: "",
    first_mes: "",
    mes_example: "",
    creator_notes: "",
    system_prompt: "",
    post_history_instructions: "",
    alternate_greetings: [],
    tags: [],
    creator: "",
    character_version: "",
    avatarPath: "",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...patch,
  };
  state.cards.set(card.id, { ...card } as unknown as Record<string, unknown>);
  state.index.push({ id: card.id, order: state.index.length, favorite: card.favorite === true });
  return card;
}

/** 最小结构合法 PNG（签名 + IHDR + IEND），供 buildExportPng 包成 PNG 角色卡。 */
function minimalPng(): Uint8Array {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const chunk = (type: string, data: number[]): number[] => [
    (data.length >>> 24) & 0xff,
    (data.length >>> 16) & 0xff,
    (data.length >>> 8) & 0xff,
    data.length & 0xff,
    ...[...type].map((c) => c.charCodeAt(0)),
    ...data,
    0,
    0,
    0,
    0, // CRC 占位（解析器不校验）
  ];
  return new Uint8Array([...sig, ...chunk("IHDR", new Array(13).fill(0)), ...chunk("IEND", [])]);
}

beforeEach(() => {
  resetLocaleForTests();
  resetShellStoreForTests();
  __clearAvatarCacheForTests();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("CharactersPanel 三态", () => {
  it("加载中显示 LoadingState；内核返回后列表按序渲染并显示计数", async () => {
    const { props, kernel } = setup();
    const gate = deferred<void>();
    kernel.state.gate = gate.promise;
    addCard(kernel.state, { id: "c1", name: "阿尔法", tags: ["奇幻"] });
    addCard(kernel.state, { id: "c2", name: "贝塔" });
    render(<CharactersPanel {...props} />);
    expect(screen.getByTestId("characters-loading")).toBeTruthy();
    gate.resolve();
    await waitFor(() => expect(screen.getByTestId("characters-list")).toBeTruthy());
    const rows = screen.getAllByTestId(/^character-row-/);
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
      "character-row-c1",
      "character-row-c2",
    ]);
    expect(screen.getByText("2 张角色卡")).toBeTruthy();
    expect(screen.getByTestId("characters-none-selected")).toBeTruthy();
  });

  it("内核失败 → ErrorState（不可用提示 + 错误原因）；点重试恢复；kernel:ready 事件自动重拉", async () => {
    const { props, kernel, events } = setup();
    kernel.state.fail = true;
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("characters-error")).toBeTruthy());
    const err = screen.getByTestId("characters-error");
    expect(err.textContent).toContain("内核暂不可用");
    expect(err.textContent).toContain("kernel is starting");

    kernel.state.fail = false;
    addCard(kernel.state, { id: "c1", name: "阿尔法" });
    fireEvent.click(screen.getByTestId("characters-retry"));
    await waitFor(() => expect(screen.getByTestId("character-row-c1")).toBeTruthy());

    // kernel:ready（generation 换代）自动重拉
    cleanup();
    const second = setup();
    second.kernel.state.fail = true;
    render(<CharactersPanel {...second.props} />);
    await waitFor(() => expect(screen.getByTestId("characters-error")).toBeTruthy());
    second.kernel.state.fail = false;
    addCard(second.kernel.state, { id: "c9", name: "新卡" });
    second.events.emit("kernel:ready", { generation: 2 });
    await waitFor(() => expect(screen.getByTestId("character-row-c9")).toBeTruthy());
    void events;
  });

  it("没有角色卡 → EmptyState（新建/导入入口）", async () => {
    const { props } = setup();
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("characters-empty")).toBeTruthy());
    expect(screen.getByTestId("characters-empty").textContent).toContain("暂无角色卡");
    expect(screen.getByTestId("characters-empty-new")).toBeTruthy();
  });
});

describe("CharactersPanel 列表 / 详情 / 搜索", () => {
  it("点选卡片显示详情（名称/作者/标签/描述）；搜索按名称或标签过滤；无匹配空态", async () => {
    const { props, kernel } = setup();
    addCard(kernel.state, {
      id: "c1",
      name: "阿尔法",
      creator: "作者甲",
      character_version: "1.2",
      tags: ["奇幻", "冒险"],
      description: "一位旅行者",
      first_mes: "你好，旅行者。",
      favorite: true,
    });
    addCard(kernel.state, { id: "c2", name: "贝塔", tags: ["科幻"] });
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("character-row-c1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("character-row-c1"));
    const detail = screen.getByTestId("character-detail-inner");
    expect(within(detail).getByTestId("character-detail-name").textContent).toBe("阿尔法");
    expect(detail.textContent).toContain("作者：作者甲");
    expect(detail.textContent).toContain("v1.2");
    expect(detail.textContent).toContain("奇幻");
    expect(detail.textContent).toContain("一位旅行者");
    expect(detail.textContent).toContain("你好，旅行者。");
    expect(detail.textContent).toContain("收藏");

    const search = screen.getByPlaceholderText("搜索角色卡名称、标签或描述");
    fireEvent.change(search, { target: { value: "科幻" } });
    expect(screen.queryByTestId("character-row-c1")).toBeNull();
    expect(screen.getByTestId("character-row-c2")).toBeTruthy();
    fireEvent.change(search, { target: { value: "不存在" } });
    expect(screen.getByTestId("characters-no-match")).toBeTruthy();
  });

  it("收藏切换：调 characters/setFavorite 并更新标签与按钮文案", async () => {
    const { props, kernel } = setup();
    addCard(kernel.state, { id: "c1", name: "阿尔法" });
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("character-row-c1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("character-row-c1"));
    expect(screen.getByTestId("character-favorite").textContent).toBe("收藏");
    fireEvent.click(screen.getByTestId("character-favorite"));
    await waitFor(() =>
      expect(screen.getByTestId("character-favorite").textContent).toBe("取消收藏")
    );
    expect(
      kernel.state.calls.some((c) => c.method === "setFavorite" && c.args["favorite"] === true)
    ).toBe(true);
    expect(kernel.state.index.find((e) => e.id === "c1")?.favorite).toBe(true);
  });

  it("下移/上移：调用 characters/reorder 并改变列表顺序", async () => {
    const { props, kernel } = setup();
    addCard(kernel.state, { id: "c1", name: "阿尔法" });
    addCard(kernel.state, { id: "c2", name: "贝塔" });
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("character-row-c1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("character-row-c1"));
    fireEvent.click(screen.getByTestId("character-move-down"));
    await waitFor(() => {
      const rows = screen.getAllByTestId(/^character-row-/);
      expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
        "character-row-c2",
        "character-row-c1",
      ]);
    });
    await waitFor(() =>
      expect(
        kernel.state.calls.some(
          (c) => c.method === "reorder" && JSON.stringify(c.args["ids"]) === '["c2","c1"]'
        )
      ).toBe(true)
    );
  });

  it("删除：确认后 characters/remove + 删除头像文件 + 列表移除并 toast；取消则不动", async () => {
    const { props, kernel, fs } = setup();
    addCard(kernel.state, {
      id: "c1",
      name: "阿尔法",
      avatarPath: `${ROOT}/characters/avatars/c1.png`,
    });
    fs.files.set(`${ROOT}/characters/avatars/c1.png`, new Uint8Array([1, 2, 3]));
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("character-row-c1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("character-row-c1"));
    fireEvent.click(screen.getByTestId("character-delete"));
    await waitFor(() =>
      expect(useShellStore.getState().confirm?.message).toContain("确定删除角色卡「阿尔法」")
    );
    useShellStore.getState().resolveConfirm(false);
    await waitFor(() => expect(useShellStore.getState().confirm).toBeNull());
    expect(kernel.state.cards.has("c1")).toBe(true);

    fireEvent.click(screen.getByTestId("character-delete"));
    await waitFor(() => expect(useShellStore.getState().confirm).not.toBeNull());
    useShellStore.getState().resolveConfirm(true);
    await waitFor(() => expect(screen.queryByTestId("character-row-c1")).toBeNull());
    expect(kernel.state.cards.has("c1")).toBe(false);
    expect(fs.files.has(`${ROOT}/characters/avatars/c1.png`)).toBe(false);
    await waitFor(() =>
      expect(
        useShellStore.getState().toasts.some((x) => x.message.includes("已删除角色卡「阿尔法」"))
      ).toBe(true)
    );
  });
});

describe("CharactersPanel 编辑器", () => {
  it("新建：填字段/切 tab → 保存走 characters/save，列表新增并 toast；空名称被拦截", async () => {
    const { props, kernel } = setup();
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("characters-empty")).toBeTruthy());
    fireEvent.click(screen.getByTestId("characters-empty-new"));
    expect(screen.getByTestId("character-editor")).toBeTruthy();

    // 空名称：拦截并提示
    fireEvent.click(screen.getByTestId("char-editor-save"));
    expect(screen.getByTestId("char-editor-error").textContent).toBe("请填写角色名称");
    expect(kernel.state.cards.size).toBe(0);

    fireEvent.change(screen.getByTestId("char-name"), { target: { value: "新角色" } });
    fireEvent.change(screen.getByTestId("char-tags"), { target: { value: "奇幻, 冒险" } });
    fireEvent.change(screen.getByTestId("char-creator"), { target: { value: "我" } });
    fireEvent.click(screen.getByRole("tab", { name: "设定" }));
    fireEvent.change(screen.getByTestId("char-description"), { target: { value: "描述文本" } });
    fireEvent.click(screen.getByRole("tab", { name: "对话" }));
    fireEvent.change(screen.getByTestId("char-first-mes"), { target: { value: "开场白" } });
    fireEvent.change(screen.getByTestId("char-alt-greetings"), {
      target: { value: "备选一\n备选二" },
    });
    fireEvent.click(screen.getByRole("tab", { name: "高级" }));
    fireEvent.change(screen.getByTestId("char-depth-prompt"), { target: { value: "深度提示" } });
    fireEvent.change(screen.getByTestId("char-depth-depth"), { target: { value: "6" } });
    fireEvent.change(screen.getByTestId("char-embedded-lore"), {
      target: { value: "龙, 王都: 王都里有龙" },
    });

    fireEvent.click(screen.getByTestId("char-editor-save"));
    await waitFor(() => expect(screen.queryByTestId("character-editor")).toBeNull());
    await waitFor(() => expect(screen.getAllByTestId(/^character-row-/)).toHaveLength(1));
    const saved: Record<string, unknown> = [...kernel.state.cards.values()][0] ?? {};
    expect(saved["name"]).toBe("新角色");
    expect(saved["tags"]).toEqual(["奇幻", "冒险"]);
    expect(saved["description"]).toBe("描述文本");
    expect(saved["first_mes"]).toBe("开场白");
    expect(saved["alternate_greetings"]).toEqual(["备选一", "备选二"]);
    expect(saved["depth_prompt"]).toEqual({ depth: 6, prompt: "深度提示" });
    expect(
      (saved["character_book"] as { entries: Array<{ keys: string[]; content: string }> })
        .entries[0]
    ).toMatchObject({
      keys: ["龙", "王都"],
      content: "王都里有龙",
    });
    expect(useShellStore.getState().toasts.some((x) => x.message === "角色卡已保存")).toBe(true);
    // 保存后选中详情显示新卡
    expect(screen.getByTestId("character-detail-name").textContent).toBe("新角色");
  });

  it("编辑只覆盖表单字段：extensions / presetId / lorebookIds 与内嵌书高级字段原样保留；取消不保存", async () => {
    const { props, kernel } = setup();
    addCard(kernel.state, {
      id: "c1",
      name: "原卡",
      presetId: "preset-x",
      lorebookIds: ["lb1", "lb2"],
      extensions: { emotions: { happy: { name: "happy.png" } } },
      character_book: {
        name: "原世界书",
        scan_depth: 5,
        token_budget: 900,
        entries: [
          {
            keys: ["龙"],
            content: "龙内容",
            constant: true,
            selective: true,
            keyssecondary: ["红"],
            comment: "注释",
            probability: 80,
          },
        ],
      },
    });
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("character-row-c1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("character-row-c1"));
    fireEvent.click(screen.getByTestId("character-edit"));
    fireEvent.change(screen.getByTestId("char-name"), { target: { value: "改名卡" } });
    fireEvent.click(screen.getByTestId("char-editor-cancel"));
    expect(screen.queryByTestId("character-editor")).toBeNull();
    expect(kernel.state.cards.get("c1")?.["name"]).toBe("原卡");

    fireEvent.click(screen.getByTestId("character-edit"));
    fireEvent.change(screen.getByTestId("char-name"), { target: { value: "改名卡" } });
    fireEvent.click(screen.getByTestId("char-editor-save"));
    await waitFor(() => expect(screen.queryByTestId("character-editor")).toBeNull());
    const saved = kernel.state.cards.get("c1") ?? {};
    expect(saved["name"]).toBe("改名卡");
    expect(saved["presetId"]).toBe("preset-x");
    expect(saved["lorebookIds"]).toEqual(["lb1", "lb2"]);
    expect(saved["extensions"]).toEqual({ emotions: { happy: { name: "happy.png" } } });
    const book = saved["character_book"] as {
      name: string;
      scan_depth: number;
      token_budget: number;
      entries: Array<Record<string, unknown>>;
    };
    expect(book.name).toBe("原世界书");
    expect(book.scan_depth).toBe(5);
    expect(book.token_budget).toBe(900);
    expect(book.entries[0]).toMatchObject({
      keys: ["龙"],
      content: "龙内容",
      constant: true,
      selective: true,
      keyssecondary: ["红"],
      comment: "注释",
      probability: 80,
    });
  });

  it("转人设：编辑器底部按钮把当前 name + description 建成 Persona", async () => {
    const { props, kernel } = setup();
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("characters-empty")).toBeTruthy());
    fireEvent.click(screen.getByTestId("characters-empty-new"));
    fireEvent.change(screen.getByTestId("char-name"), { target: { value: "我的化身" } });
    fireEvent.click(screen.getByRole("tab", { name: "设定" }));
    fireEvent.change(screen.getByTestId("char-description"), { target: { value: "来自北方" } });
    fireEvent.click(screen.getByTestId("char-convert-persona"));
    await waitFor(() => expect(kernel.state.personas.size).toBe(1));
    const persona = [...kernel.state.personas.values()][0];
    expect(persona?.name).toBe("我的化身");
    expect(persona?.description).toBe("来自北方");
    expect(
      useShellStore.getState().toasts.some((x) => x.message.includes("已创建同名 Persona"))
    ).toBe(true);
  });

  it("保存失败（内核报错）→ 编辑器保持打开并内联显示错误", async () => {
    const { props, kernel } = setup();
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("characters-empty")).toBeTruthy());
    fireEvent.click(screen.getByTestId("characters-empty-new"));
    fireEvent.change(screen.getByTestId("char-name"), { target: { value: "会失败的卡" } });
    kernel.state.fail = true;
    fireEvent.click(screen.getByTestId("char-editor-save"));
    await waitFor(() => expect(screen.getByTestId("char-editor-error")).toBeTruthy());
    expect(screen.getByTestId("char-editor-error").textContent).toContain("保存角色卡失败");
    expect(screen.getByTestId("character-editor")).toBeTruthy();
  });
});

describe("CharactersPanel 头像 / 导入 / 导出", () => {
  it("上传头像：选图 → 保存时写 avatars/<id>.png 并回填 avatarPath", async () => {
    const { props, kernel, fs, openFile } = setup();
    const bytes = minimalPng();
    addCard(kernel.state, { id: "c1", name: "阿尔法" });
    fs.files.set("/picked/avatar.png", bytes);
    openFile.mockResolvedValueOnce("/picked/avatar.png");
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("character-row-c1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("character-row-c1"));
    fireEvent.click(screen.getByTestId("character-edit"));
    fireEvent.click(screen.getByTestId("char-avatar-pick"));
    await waitFor(() => expect(screen.getByTestId("char-avatar-clear")).toBeTruthy());
    fireEvent.click(screen.getByTestId("char-editor-save"));
    await waitFor(() => expect(screen.queryByTestId("character-editor")).toBeNull());
    const avatarPath = `${ROOT}/characters/avatars/c1.png`;
    expect(fs.files.get(avatarPath)).toEqual(bytes);
    expect(kernel.state.cards.get("c1")?.["avatarPath"]).toBe(avatarPath);
  });

  it("导入 JSON 角色卡：读文本 → parseCharacterJson → characters/save 新增并选中", async () => {
    const { props, kernel, fs, openFile } = setup();
    const json = JSON.stringify({
      spec: "chara_card_v2",
      spec_version: "2.0",
      data: { name: "导入卡", description: "来自 JSON", tags: ["导入"], first_mes: "嗨" },
    });
    fs.files.set("/picked/card.json", new TextEncoder().encode(json));
    openFile.mockResolvedValueOnce("/picked/card.json");
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("characters-empty")).toBeTruthy());
    fireEvent.click(screen.getByTestId("characters-import"));
    await waitFor(() => expect(screen.getAllByTestId(/^character-row-/)).toHaveLength(1));
    const saved: Record<string, unknown> = [...kernel.state.cards.values()][0] ?? {};
    expect(saved["name"]).toBe("导入卡");
    expect(saved["description"]).toBe("来自 JSON");
    expect(saved["specVersion"]).toBe("2");
    expect(screen.getByTestId("character-detail-name").textContent).toBe("导入卡");
    expect(
      useShellStore.getState().toasts.some((x) => x.message.includes("已导入角色「导入卡」"))
    ).toBe(true);
  });

  it("导入 PNG 角色卡（尾部魔数）：解析 tEXt/尾部 JSON 并写头像字节", async () => {
    const { props, kernel, fs, openFile } = setup();
    const png = minimalPng();
    const json = JSON.stringify({
      spec: "chara_card_v2",
      spec_version: "2.0",
      data: { name: "PNG 卡", description: "带图" },
    });
    const { buildExportPng } = await import("@/lib/character-card");
    const packed = buildExportPng(base64FromBytes(png), json);
    const bin = atob(packed);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    fs.files.set("/picked/card.png", bytes);
    openFile.mockResolvedValueOnce("/picked/card.png");
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("characters-empty")).toBeTruthy());
    fireEvent.click(screen.getByTestId("characters-import"));
    await waitFor(() => expect(screen.getAllByTestId(/^character-row-/)).toHaveLength(1));
    const saved: Record<string, unknown> = [...kernel.state.cards.values()][0] ?? {};
    expect(saved["name"]).toBe("PNG 卡");
    const id = String(saved["id"]);
    expect(saved["avatarPath"]).toBe(`${ROOT}/characters/avatars/${id}.png`);
    expect(fs.files.has(`${ROOT}/characters/avatars/${id}.png`)).toBe(true);
  });

  it("导入无法解析的文件 / 取消选文件：错误提示或不提示", async () => {
    const { props, fs, openFile, kernel } = setup();
    fs.files.set("/picked/notcard.json", new TextEncoder().encode("[1,2,3]"));
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("characters-empty")).toBeTruthy());

    openFile.mockResolvedValueOnce("");
    fireEvent.click(screen.getByTestId("characters-import"));
    await waitFor(() => expect(openFile).toHaveBeenCalledTimes(1));
    expect(useShellStore.getState().toasts).toHaveLength(0);

    openFile.mockResolvedValueOnce("/picked/notcard.json");
    fireEvent.click(screen.getByTestId("characters-import"));
    await waitFor(() =>
      expect(
        useShellStore
          .getState()
          .toasts.some((x) => x.kind === "error" && x.message.includes("导入失败"))
      ).toBe(true)
    );
    expect(kernel.state.cards.size).toBe(0);
  });

  it("导出 JSON 与 PNG：分别写 exports/<name>.json（V2 卡）与 exports/<name>.png（头像+魔数+JSON）", async () => {
    const { props, kernel, fs } = setup();
    const png = minimalPng();
    const avatarPath = `${ROOT}/characters/avatars/c1.png`;
    fs.files.set(avatarPath, png);
    addCard(kernel.state, {
      id: "c1",
      name: "导出卡",
      avatarPath,
      description: "描述",
      tags: ["t1"],
    });
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("character-row-c1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("character-row-c1"));

    fireEvent.click(screen.getByTestId("character-export-json"));
    await waitFor(() => expect(fs.files.has(`${ROOT}/exports/导出卡.json`)).toBe(true));
    const exportedJson = fs.files.get(`${ROOT}/exports/导出卡.json`);
    const parsed = parseCharacterJson(new TextDecoder().decode(exportedJson));
    expect(parsed?.name).toBe("导出卡");
    expect(parsed?.description).toBe("描述");
    expect(parsed?.tags).toEqual(["t1"]);

    fireEvent.click(screen.getByTestId("character-export-png"));
    await waitFor(() => expect(fs.files.has(`${ROOT}/exports/导出卡.png`)).toBe(true));
    const outPng = fs.files.get(`${ROOT}/exports/导出卡.png`);
    const decoded = parseCharacterPng(base64FromBytes(outPng ?? new Uint8Array()));
    expect(decoded).not.toBeNull();
    expect(parseCharacterJson(decoded?.json ?? "")?.name).toBe("导出卡");
    await waitFor(() =>
      expect(
        useShellStore.getState().toasts.filter((x) => x.message.includes("已导出到"))
      ).toHaveLength(2)
    );
  });

  it("导出 PNG 但无头像 → 错误提示“需要头像”，不写文件", async () => {
    const { props, kernel, fs } = setup();
    addCard(kernel.state, { id: "c1", name: "无图卡" });
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("character-row-c1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("character-row-c1"));
    fireEvent.click(screen.getByTestId("character-export-png"));
    await waitFor(() =>
      expect(
        useShellStore
          .getState()
          .toasts.some((x) => x.kind === "error" && x.message.includes("头像"))
      ).toBe(true)
    );
    expect([...fs.files.keys()].some((k) => k.includes("/exports/"))).toBe(false);
  });
});

describe("CharactersPanel 我的角色（Persona）", () => {
  it("?tab=personas 直接进入；空态 → 新建（空名拦截）→ 保存 → 设为当前扮演 → 删除（确认）", async () => {
    const { props, kernel } = setup("tab=personas");
    kernel.state.personas.set("p0", {
      id: "p0",
      name: "旅人",
      description: "默认化身",
      avatarPath: "",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("persona-row-p0")).toBeTruthy());
    expect(screen.getByTestId("panel-characters")).toBeTruthy();
    expect(screen.queryByTestId("characters-list")).toBeNull();

    fireEvent.click(screen.getByTestId("persona-new"));
    fireEvent.click(screen.getByTestId("persona-save"));
    expect(screen.getByTestId("persona-form-error").textContent).toBe("请填写人设名称");

    fireEvent.change(screen.getByTestId("persona-name"), { target: { value: "新化身" } });
    fireEvent.change(screen.getByTestId("persona-description"), { target: { value: "说明" } });
    fireEvent.click(screen.getByTestId("persona-save"));
    await waitFor(() => expect(screen.queryByTestId("persona-form")).toBeNull());
    const created = [...kernel.state.personas.values()].find((p) => p.name === "新化身");
    expect(created).toBeDefined();
    const createdId = created?.id ?? "";
    expect(screen.getByTestId(`persona-row-${createdId}`)).toBeTruthy();

    fireEvent.click(screen.getByTestId(`persona-activate-${createdId}`));
    await waitFor(() => expect(kernel.state.activePersonaId).toBe(createdId));
    await waitFor(() =>
      expect(
        within(screen.getByTestId(`persona-row-${createdId}`)).getByText("当前扮演")
      ).toBeTruthy()
    );

    fireEvent.click(screen.getByTestId(`persona-delete-${createdId}`));
    await waitFor(() => expect(useShellStore.getState().confirm?.title).toBe("删除人设"));
    useShellStore.getState().resolveConfirm(true);
    await waitFor(() => expect(screen.queryByTestId(`persona-row-${createdId}`)).toBeNull());
    expect(kernel.state.personas.has(createdId)).toBe(false);
  });

  it("Persona 加载失败（chat ns 不可用）只影响该页签，显示错误态并可重试", async () => {
    const { props, kernel } = setup("tab=personas");
    kernel.state.fail = true;
    render(<CharactersPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("persona-error")).toBeTruthy());
    kernel.state.fail = false;
    fireEvent.click(screen.getByTestId("persona-retry"));
    await waitFor(() => expect(screen.getByTestId("persona-empty")).toBeTruthy());
  });
});

describe("CharactersPanel i18n", () => {
  it("v6/characters 分片回退：en 显示英文；旧 char.* key 走全局 i18n", async () => {
    setLocale("en");
    const { props, kernel } = setup();
    kernel.state.fail = true;
    const enI18n = {
      t: (key: string, vars?: Record<string, string | number>) => globalT(key, vars),
      locale: "en" as const,
    };
    render(<CharactersPanel {...props} i18n={enI18n} />);
    await waitFor(() => expect(screen.getByTestId("characters-error")).toBeTruthy());
    expect(screen.getByTestId("characters-error").textContent).toContain("Kernel unavailable");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Character Cards");
  });
});

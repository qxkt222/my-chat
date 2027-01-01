// @vitest-environment jsdom
// panels/lorebook/LorebookPanel.test.tsx — 世界书面板：三态 / 主世界书与独立世界书 / 条目编辑（字段级保留）/
// 启停·排序·删除 / 新建·重命名·删除世界书 / 导入（酒馆 JSON、角色卡内嵌、坏文件）/ 导出 / i18n。
// 内核 `chat` ns（tavern.*Lorebook / getGlobal / patchGlobal）与 host.fs 均为内存 fake。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { JsonObject, KernelClient } from "@/kernel/types";
import { KernelRpcError } from "@/kernel/types";
import type { HostFsStat, PanelHostApi } from "@/host/types";
import type { CharacterBook, LoreEntry } from "@/types";
import { t as globalT, resetLocaleForTests, setLocale } from "@/lib/i18n";
import { resetShellStoreForTests, useShellStore } from "@/shell/state/shellStore";
import type { PanelEventBus, PanelProps } from "../types";
import LorebookPanel from "./index";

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
  lorebooks: Map<string, Record<string, unknown>>;
  globalLorebook: Record<string, unknown> | null;
  enabledLorebookIds: string[];
  calls: Array<{ method: string; args: JsonObject }>;
  fail: boolean;
  gate: Promise<void> | null;
}

function makeKernel(): { client: KernelClient; state: KernelState } {
  const state: KernelState = {
    lorebooks: new Map(),
    globalLorebook: null,
    enabledLorebookIds: [],
    calls: [],
    fail: false,
    gate: null,
  };
  const rpc = async <T,>(ns: string, method: string, args: JsonObject = {}): Promise<T> => {
    if (ns !== "chat") throw new KernelRpcError(`unknown ns ${ns}`, "ns");
    state.calls.push({ method, args });
    if (state.gate !== null) await state.gate;
    if (state.fail) throw new KernelRpcError("kernel/starting", "kernel is starting");
    switch (method) {
      case "tavern.listLorebooks":
        return [...state.lorebooks.values()].map((r) => ({ ...r })) as T;
      case "tavern.putLorebook": {
        const record = args["record"] as unknown as Record<string, unknown>;
        if (typeof record["id"] !== "string" || record["id"] === "") {
          throw new KernelRpcError("chat/invalid-argument", "id 必填");
        }
        state.lorebooks.set(String(record["id"]), { ...record });
        return { ...record } as T;
      }
      case "tavern.deleteLorebook": {
        const deleted = state.lorebooks.delete(String(args["id"]));
        return { deleted } as T;
      }
      case "tavern.getGlobal":
        return {
          schemaVersion: 1,
          activePersonaId: null,
          enabledLorebookIds: [...state.enabledLorebookIds],
          globalLorebook: state.globalLorebook === null ? null : { ...state.globalLorebook },
        } as T;
      case "tavern.patchGlobal": {
        const patch = args["patch"] as Record<string, unknown>;
        if ("globalLorebook" in patch) {
          state.globalLorebook = (patch["globalLorebook"] as Record<string, unknown>) ?? null;
        }
        if ("enabledLorebookIds" in patch) {
          state.enabledLorebookIds = (patch["enabledLorebookIds"] as string[]) ?? [];
        }
        return {
          schemaVersion: 1,
          activePersonaId: null,
          enabledLorebookIds: [...state.enabledLorebookIds],
          globalLorebook: state.globalLorebook,
        } as T;
      }
      default:
        throw new KernelRpcError(`chat/${method}`, "unknown");
    }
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

const ROOT = "/data/v6/files";

function makeHostFixtures() {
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
  const fs = {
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
  return { host, fs, openFile };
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

function setup() {
  const kernel = makeKernel();
  const hostFixture = makeHostFixtures();
  const events = makeEvents();
  const props: PanelProps = {
    panelId: "lorebook",
    params: new URLSearchParams(),
    navigate: vi.fn(),
    host: hostFixture.host,
    kernel: kernel.client,
    i18n: i18nZh,
    events,
  };
  return { props, kernel, hostFixture, events };
}

const ENTRY_A: LoreEntry = {
  keys: ["龙", "王都"],
  content: "王都里有龙。",
  insertion_order: 0,
  enabled: true,
  constant: false,
  position: "before_char",
};

function addLorebook(state: KernelState, id: string, name: string, entries: LoreEntry[]) {
  state.lorebooks.set(id, { id, name, description: "", entries });
}

beforeEach(() => {
  resetLocaleForTests();
  resetShellStoreForTests();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("LorebookPanel 三态", () => {
  it("加载中 → LoadingState；加载后显示主世界书（getGlobal.globalLorebook）与独立世界书列表", async () => {
    const { props, kernel } = setup();
    const gate = deferred<void>();
    kernel.state.gate = gate.promise;
    kernel.state.globalLorebook = { name: "主书", entries: [ENTRY_A] };
    addLorebook(kernel.state, "lb1", "风物志", [
      { keys: ["雪"], content: "北境常年积雪", order: 1 } as unknown as LoreEntry,
    ]);
    render(<LorebookPanel {...props} />);
    expect(screen.getByTestId("lorebook-loading")).toBeTruthy();
    gate.resolve();
    await waitFor(() => expect(screen.getByTestId("lorebook-detail")).toBeTruthy());
    expect(screen.getByTestId("lorebook-active-name").textContent).toBe("主书");
    expect(screen.getByTestId("lorebook-book-main")).toBeTruthy();
    expect(screen.getByTestId("lorebook-book-lb1")).toBeTruthy();
    expect(screen.getByTestId("lorebook-entries").textContent).toContain("王都里有龙。");
    expect(screen.getByTestId("lorebook-entries").textContent).toContain("龙");
  });

  it("内核失败 → ErrorState（内核不可用 + 原因）；重试恢复；kernel:ready 自动重拉", async () => {
    const { props, kernel } = setup();
    kernel.state.fail = true;
    render(<LorebookPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("lorebook-error")).toBeTruthy());
    expect(screen.getByTestId("lorebook-error").textContent).toContain("内核暂不可用");
    expect(screen.getByTestId("lorebook-error").textContent).toContain("kernel is starting");

    kernel.state.fail = false;
    kernel.state.globalLorebook = { entries: [ENTRY_A] };
    fireEvent.click(screen.getByTestId("lorebook-retry"));
    await waitFor(() => expect(screen.getByTestId("lorebook-entries")).toBeTruthy());

    cleanup();
    const second = setup();
    second.kernel.state.fail = true;
    render(<LorebookPanel {...second.props} />);
    await waitFor(() => expect(screen.getByTestId("lorebook-error")).toBeTruthy());
    second.kernel.state.fail = false;
    second.kernel.state.globalLorebook = { entries: [ENTRY_A] };
    second.events.emit("kernel:ready", { generation: 2 });
    await waitFor(() => expect(screen.getByTestId("lorebook-entries")).toBeTruthy());
  });

  it("空世界书 → EmptyState；无独立世界书时显示提示", async () => {
    const { props } = setup();
    render(<LorebookPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("lorebook-entries-empty")).toBeTruthy());
    expect(screen.getByTestId("lorebook-entries-empty").textContent).toContain("尚无世界书条目");
    expect(screen.getByTestId("lorebook-no-books")).toBeTruthy();
  });
});

describe("LorebookPanel 条目：搜索 / 新增 / 编辑（字段级保留）/ 启停 / 排序 / 删除", () => {
  it("搜索按关键词或内容过滤；无匹配显示空态", async () => {
    const { props, kernel } = setup();
    kernel.state.globalLorebook = {
      entries: [
        ENTRY_A,
        { keys: ["精灵"], content: "精灵住在森林里。", insertion_order: 1, enabled: true },
      ],
    };
    render(<LorebookPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("lorebook-entries")).toBeTruthy());
    const search = screen.getByPlaceholderText("搜索关键词或内容…");
    fireEvent.change(search, { target: { value: "森林" } });
    expect(screen.queryByTestId("lorebook-entry-0")).toBeNull();
    expect(screen.getByTestId("lorebook-entry-1")).toBeTruthy();
    fireEvent.change(search, { target: { value: "不存在的内容" } });
    expect(screen.getByTestId("lorebook-no-match")).toBeTruthy();
  });

  it("新增条目：关键词/内容必填校验；常驻可免关键词；保存写回 globalLorebook（patchGlobal）并提示", async () => {
    const { props, kernel } = setup();
    kernel.state.globalLorebook = { entries: [] };
    render(<LorebookPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("lorebook-entries-empty")).toBeTruthy());
    fireEvent.click(screen.getByTestId("lorebook-add-entry"));
    expect(screen.getByTestId("entry-editor")).toBeTruthy();

    fireEvent.click(screen.getByTestId("entry-save"));
    expect(screen.getByTestId("entry-editor-error").textContent).toBe(
      "请填写关键词，或勾选「常驻」"
    );

    fireEvent.change(screen.getByTestId("entry-keys"), { target: { value: "龙, 王都" } });
    fireEvent.click(screen.getByTestId("entry-save"));
    expect(screen.getByTestId("entry-editor-error").textContent).toBe("请填写内容");

    fireEvent.change(screen.getByTestId("entry-content"), { target: { value: "王都里有龙。" } });
    fireEvent.change(screen.getByTestId("entry-order"), { target: { value: "3" } });
    fireEvent.click(screen.getByTestId("entry-save"));
    await waitFor(() => expect(screen.queryByTestId("entry-editor")).toBeNull());
    const saved = kernel.state.globalLorebook as unknown as CharacterBook;
    expect(saved.entries).toHaveLength(1);
    expect(saved.entries[0]).toMatchObject({
      keys: ["龙", "王都"],
      content: "王都里有龙。",
      insertion_order: 3,
      enabled: true,
      constant: false,
      position: "before_char",
    });
    expect(screen.getByTestId("lorebook-entry-0").textContent).toContain("王都里有龙。");
    expect(useShellStore.getState().toasts.some((x) => x.message === "条目已保存")).toBe(true);

    // 常驻条目可免关键词
    fireEvent.click(screen.getByTestId("lorebook-add-entry"));
    fireEvent.click(screen.getByRole("checkbox", { name: "常驻" }));
    fireEvent.change(screen.getByTestId("entry-content"), { target: { value: "常驻设定" } });
    fireEvent.click(screen.getByTestId("entry-save"));
    await waitFor(() => expect(screen.queryByTestId("entry-editor")).toBeNull());
    const saved2 = kernel.state.globalLorebook as unknown as CharacterBook;
    expect(saved2.entries).toHaveLength(2);
    expect(saved2.entries[1]).toMatchObject({ keys: [], content: "常驻设定", constant: true });
  });

  it("编辑条目：未暴露字段（keyssecondary/comment/selective/sticky/cooldown/match_whole_words）原样保留；禁用条目保持禁用", async () => {
    const { props, kernel } = setup();
    const rich: LoreEntry = {
      keys: ["龙"],
      content: "旧内容",
      constant: false,
      selective: true,
      keyssecondary: ["红龙"],
      comment: "内部注释",
      match_whole_words: true,
      min_activations: 2,
      sticky: true,
      cooldown: 4,
      enabled: false,
      insertion_order: 7,
      probability: 60,
      position: "after_char",
    };
    kernel.state.globalLorebook = { entries: [rich] };
    render(<LorebookPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("lorebook-entry-0")).toBeTruthy());
    expect(screen.getByTestId("lorebook-entry-0").textContent).toContain("已禁用");
    fireEvent.click(screen.getByTestId("lorebook-entry-edit-0"));
    expect((screen.getByTestId("entry-keys") as HTMLInputElement).value).toBe("龙");
    fireEvent.change(screen.getByTestId("entry-content"), { target: { value: "新内容" } });
    fireEvent.change(screen.getByTestId("entry-probability"), { target: { value: "150" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "递归激活" }));
    fireEvent.click(screen.getByTestId("entry-save"));
    await waitFor(() => expect(screen.queryByTestId("entry-editor")).toBeNull());
    const saved = (kernel.state.globalLorebook as unknown as CharacterBook).entries[0];
    expect(saved).toMatchObject({
      keys: ["龙"],
      content: "新内容",
      keyssecondary: ["红龙"],
      comment: "内部注释",
      selective: true,
      match_whole_words: true,
      min_activations: 2,
      sticky: true,
      cooldown: 4,
      enabled: false,
      recursive: true,
      probability: 100,
      insertion_order: 7,
      position: "after_char",
    });
  });

  it("启停 / 上移下移 / 删除条目：写回 globalLorebook；删除需确认", async () => {
    const { props, kernel } = setup();
    kernel.state.globalLorebook = {
      entries: [
        { keys: ["a"], content: "A", insertion_order: 0, enabled: true },
        { keys: ["b"], content: "B", insertion_order: 1, enabled: true },
      ],
    };
    render(<LorebookPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("lorebook-entries")).toBeTruthy());

    // 停用第一条
    fireEvent.click(screen.getByTestId("lorebook-entry-toggle-0"));
    await waitFor(() =>
      expect((kernel.state.globalLorebook as unknown as CharacterBook).entries[0]?.enabled).toBe(
        false
      )
    );
    expect(screen.getByTestId("lorebook-entry-0").textContent).toContain("已禁用");
    // 再启用
    fireEvent.click(screen.getByTestId("lorebook-entry-toggle-0"));
    await waitFor(() =>
      expect((kernel.state.globalLorebook as unknown as CharacterBook).entries[0]?.enabled).toBe(
        true
      )
    );

    // 下移第一条 → 顺序变为 B, A
    fireEvent.click(screen.getByTestId("lorebook-entry-down-0"));
    await waitFor(() => {
      const entries = (kernel.state.globalLorebook as unknown as CharacterBook).entries;
      expect(entries.map((e) => e.content)).toEqual(["B", "A"]);
    });
    expect(screen.getByTestId("lorebook-entry-0").textContent).toContain("B");
    // 上移回来
    fireEvent.click(screen.getByTestId("lorebook-entry-up-1"));
    await waitFor(() => {
      const entries = (kernel.state.globalLorebook as unknown as CharacterBook).entries;
      expect(entries.map((e) => e.content)).toEqual(["A", "B"]);
    });
    const entriesNow = (kernel.state.globalLorebook as unknown as CharacterBook).entries;
    expect(entriesNow).toHaveLength(2);

    // 删除第一条（确认）
    fireEvent.click(screen.getByTestId("lorebook-entry-delete-0"));
    await waitFor(() => expect(useShellStore.getState().confirm?.title).toBe("删除条目"));
    useShellStore.getState().resolveConfirm(false);
    await waitFor(() => expect(useShellStore.getState().confirm).toBeNull());
    expect((kernel.state.globalLorebook as unknown as CharacterBook).entries).toHaveLength(2);

    fireEvent.click(screen.getByTestId("lorebook-entry-delete-0"));
    await waitFor(() => expect(useShellStore.getState().confirm).not.toBeNull());
    useShellStore.getState().resolveConfirm(true);
    await waitFor(() =>
      expect((kernel.state.globalLorebook as unknown as CharacterBook).entries).toHaveLength(1)
    );
    expect(useShellStore.getState().toasts.some((x) => x.message === "条目已删除")).toBe(true);
  });
});

describe("LorebookPanel 独立世界书：新建 / 切换 / 启用 / 重命名 / 删除", () => {
  it("新建世界书 → putLorebook 并成为当前书；编辑条目走 putLorebook（不是 globalLorebook）", async () => {
    const { props, kernel } = setup();
    render(<LorebookPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("lorebook-entries-empty")).toBeTruthy());
    fireEvent.click(screen.getByTestId("lorebook-new-book"));
    fireEvent.change(screen.getByTestId("lorebook-new-name"), { target: { value: "风物志" } });
    fireEvent.click(screen.getByTestId("lorebook-create"));
    await waitFor(() =>
      expect(screen.getByTestId("lorebook-active-name").textContent).toBe("风物志")
    );
    expect(kernel.state.lorebooks.size).toBe(1);
    const record: Record<string, unknown> = [...kernel.state.lorebooks.values()][0] ?? {};
    expect(record["name"]).toBe("风物志");
    expect(record["entries"]).toEqual([]);
    expect(
      useShellStore.getState().toasts.some((x) => x.message.includes("已创建世界书「风物志」"))
    ).toBe(true);

    fireEvent.click(screen.getByTestId("lorebook-add-entry"));
    fireEvent.change(screen.getByTestId("entry-keys"), { target: { value: "雪" } });
    fireEvent.change(screen.getByTestId("entry-content"), { target: { value: "北境常年积雪" } });
    fireEvent.click(screen.getByTestId("entry-save"));
    await waitFor(() => expect(screen.queryByTestId("entry-editor")).toBeNull());
    const updated = [...kernel.state.lorebooks.values()][0];
    expect((updated?.["entries"] as LoreEntry[]).length).toBe(1);
    expect(kernel.state.globalLorebook).toBeNull();
  });

  it("启用/停用独立世界书 → patchGlobal.enabledLorebookIds；重命名；删除（确认）后回主世界书", async () => {
    const { props, kernel } = setup();
    addLorebook(kernel.state, "lb1", "风物志", [
      { keys: ["雪"], content: "北境常年积雪", insertion_order: 0, enabled: true },
    ]);
    render(<LorebookPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("lorebook-book-lb1")).toBeTruthy());

    fireEvent.click(screen.getByTestId("lorebook-book-toggle-lb1"));
    await waitFor(() => expect(kernel.state.enabledLorebookIds).toEqual(["lb1"]));
    expect(screen.getByTestId("lorebook-book-toggle-lb1").textContent).toBe("已启用");
    fireEvent.click(screen.getByTestId("lorebook-book-toggle-lb1"));
    await waitFor(() => expect(kernel.state.enabledLorebookIds).toEqual([]));

    fireEvent.click(screen.getByTestId("lorebook-book-select-lb1"));
    expect(screen.getByTestId("lorebook-active-name").textContent).toBe("风物志");
    fireEvent.click(screen.getByTestId("lorebook-rename"));
    fireEvent.change(screen.getByTestId("lorebook-rename-input"), { target: { value: "新名字" } });
    fireEvent.click(screen.getByTestId("lorebook-rename-save"));
    await waitFor(() =>
      expect(screen.getByTestId("lorebook-active-name").textContent).toBe("新名字")
    );
    expect(kernel.state.lorebooks.get("lb1")?.["name"]).toBe("新名字");

    fireEvent.click(screen.getByTestId("lorebook-book-delete-lb1"));
    await waitFor(() => expect(useShellStore.getState().confirm?.title).toBe("删除世界书"));
    expect(useShellStore.getState().confirm?.message).toContain("新名字");
    expect(useShellStore.getState().confirm?.message).toContain("1 个条目");
    useShellStore.getState().resolveConfirm(true);
    await waitFor(() => expect(kernel.state.lorebooks.size).toBe(0));
    await waitFor(() =>
      expect(screen.getByTestId("lorebook-active-name").textContent).toBe("主世界书")
    );
    expect(useShellStore.getState().toasts.some((x) => x.message.includes("已删除世界书"))).toBe(
      true
    );
  });
});

describe("LorebookPanel 导入 / 导出", () => {
  it("导入酒馆世界书 JSON（entries 为字典）→ putLorebook 新建并选中，toast 条数", async () => {
    const { props, kernel, hostFixture } = setup();
    const tavernJson = JSON.stringify({
      name: "酒馆书",
      entries: {
        "0": { key: ["龙"], content: "龙的内容", order: 10 },
        "1": { key: ["精灵"], content: "精灵的内容", disable: true },
      },
    });
    hostFixture.fs.files.set("/picked/book.json", new TextEncoder().encode(tavernJson));
    hostFixture.openFile.mockResolvedValueOnce("/picked/book.json");
    render(<LorebookPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("lorebook-import")).toBeTruthy());
    fireEvent.click(screen.getByTestId("lorebook-import"));
    await waitFor(() =>
      expect(screen.getByTestId("lorebook-active-name").textContent).toBe("酒馆书")
    );
    expect(kernel.state.lorebooks.size).toBe(1);
    const record: Record<string, unknown> = [...kernel.state.lorebooks.values()][0] ?? {};
    const entries = record?.["entries"] as LoreEntry[];
    expect(entries).toHaveLength(2);
    // insertion_order 升序：order 缺省按 0（精灵）排在前，order=10（龙）排在后
    expect(entries[0]).toMatchObject({ keys: ["精灵"], enabled: false });
    expect(entries[1]).toMatchObject({ keys: ["龙"], content: "龙的内容", enabled: true });
    expect(useShellStore.getState().toasts.some((x) => x.message === "已导入世界书（2 条）")).toBe(
      true
    );
  });

  it("导入角色卡 JSON：提取内嵌 character_book，toast「已从角色卡提取世界书」", async () => {
    const { props, kernel, hostFixture } = setup();
    const cardJson = JSON.stringify({
      spec: "chara_card_v2",
      spec_version: "2.0",
      data: {
        name: "龙骑士",
        character_book: {
          name: "龙骑士的世界",
          entries: [{ keys: ["龙"], content: "龙骑士与龙", insertion_order: 0 }],
        },
      },
    });
    hostFixture.fs.files.set("/picked/card.json", new TextEncoder().encode(cardJson));
    hostFixture.openFile.mockResolvedValueOnce("/picked/card.json");
    render(<LorebookPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("lorebook-import")).toBeTruthy());
    fireEvent.click(screen.getByTestId("lorebook-import"));
    await waitFor(() =>
      expect(
        useShellStore
          .getState()
          .toasts.some((x) => x.message.includes("已从角色卡提取世界书（1 条）"))
      ).toBe(true)
    );
    expect(kernel.state.lorebooks.size).toBe(1);
    const record: Record<string, unknown> = [...kernel.state.lorebooks.values()][0] ?? {};
    expect(record?.["name"]).toBe("龙骑士的世界");
  });

  it("导入坏文件 / 取消：错误 toast 或不提示，不新建世界书", async () => {
    const { props, kernel, hostFixture } = setup();
    hostFixture.fs.files.set("/picked/bad.json", new TextEncoder().encode("{not json"));
    render(<LorebookPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("lorebook-import")).toBeTruthy());

    hostFixture.openFile.mockResolvedValueOnce("");
    fireEvent.click(screen.getByTestId("lorebook-import"));
    await waitFor(() => expect(hostFixture.openFile).toHaveBeenCalledTimes(1));
    expect(useShellStore.getState().toasts).toHaveLength(0);

    hostFixture.openFile.mockResolvedValueOnce("/picked/bad.json");
    fireEvent.click(screen.getByTestId("lorebook-import"));
    await waitFor(() =>
      expect(
        useShellStore
          .getState()
          .toasts.some((x) => x.kind === "error" && x.message.includes("世界书导入失败"))
      ).toBe(true)
    );
    expect(kernel.state.lorebooks.size).toBe(0);
  });

  it("导出：写 <filesRoot>/exports/lorebooks/<name>.json（酒馆形态，无内部 id）；空书提示无可导出", async () => {
    const { props, kernel, hostFixture } = setup();
    kernel.state.globalLorebook = {
      name: "风物志",
      scan_depth: 6,
      entries: [ENTRY_A],
    };
    render(<LorebookPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("lorebook-export")).toBeTruthy());
    fireEvent.click(screen.getByTestId("lorebook-export"));
    await waitFor(() =>
      expect(hostFixture.fs.files.has(`${ROOT}/exports/lorebooks/风物志.json`)).toBe(true)
    );
    const exported = JSON.parse(
      hostFixture.fs.files.get(`${ROOT}/exports/lorebooks/风物志.json`) !== undefined
        ? new TextDecoder().decode(
            hostFixture.fs.files.get(`${ROOT}/exports/lorebooks/风物志.json`)
          )
        : "{}"
    ) as Record<string, unknown>;
    expect(exported["name"]).toBe("风物志");
    expect(exported["scan_depth"]).toBe(6);
    expect(exported["id"]).toBeUndefined();
    expect((exported["entries"] as LoreEntry[])[0]).toMatchObject({
      keys: ["龙", "王都"],
      content: "王都里有龙。",
    });
    await waitFor(() =>
      expect(useShellStore.getState().toasts.some((x) => x.message.includes("已导出到"))).toBe(true)
    );
  });

  it("导出空世界书：提示「没有可导出的条目」，不写文件", async () => {
    const { props, hostFixture } = setup();
    render(<LorebookPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("lorebook-export")).toBeTruthy());
    fireEvent.click(screen.getByTestId("lorebook-export"));
    await waitFor(() =>
      expect(useShellStore.getState().toasts.some((x) => x.message === "没有可导出的条目")).toBe(
        true
      )
    );
    expect([...hostFixture.fs.files.keys()].some((k) => k.includes("/exports/"))).toBe(false);
  });
});

describe("LorebookPanel 错误边界", () => {
  it("保存世界书失败（内核报错）→ toast 保存失败，界面不崩", async () => {
    const { props, kernel } = setup();
    kernel.state.globalLorebook = { entries: [ENTRY_A] };
    render(<LorebookPanel {...props} />);
    await waitFor(() => expect(screen.getByTestId("lorebook-entry-0")).toBeTruthy());
    kernel.state.fail = true;
    fireEvent.click(screen.getByTestId("lorebook-entry-toggle-0"));
    await waitFor(() =>
      expect(
        useShellStore
          .getState()
          .toasts.some((x) => x.kind === "error" && x.message.includes("保存世界书失败"))
      ).toBe(true)
    );
    // 状态回滚前界面仍可操作（条目仍显示）
    expect(screen.getByTestId("lorebook-entry-0")).toBeTruthy();
  });

  it("i18n：v6/lorebook 分片回退英文；旧 lore.* key 走全局 i18n", async () => {
    setLocale("en");
    const { props, kernel } = setup();
    kernel.state.fail = true;
    const enI18n = {
      t: (key: string, vars?: Record<string, string | number>) => globalT(key, vars),
      locale: "en" as const,
    };
    render(<LorebookPanel {...props} i18n={enI18n} />);
    await waitFor(() => expect(screen.getByTestId("lorebook-error")).toBeTruthy());
    expect(screen.getByTestId("lorebook-error").textContent).toContain("Kernel unavailable");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Lorebook");
  });
});

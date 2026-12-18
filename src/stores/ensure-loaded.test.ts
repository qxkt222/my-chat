// @vitest-environment jsdom
// stores/ensure-loaded.test.ts — P2-5：启动第二批 store 的 ensureLoaded 门控
//
// 背景：skill/knowledge/adapter/memory/llama 在 App 启动第二批（idle）才 load；
// 若面板/用户在这之前已经读过或改过数据，延迟 load 不能再无条件覆盖。
// 契约：
//   1. loaded === false 时 ensureLoaded() 触发一次 load() 并在成功/失败后置 loaded=true；
//   2. loaded === true 时 ensureLoaded() 不再调用底层 load()（零 IPC）；
//   3. 并发调用 ensureLoaded() 只触发一次 load()（模块内单飞）；
//   4. load() 自身仍可重入（不改变既有语义）。

import { beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  // skill
  dbListSkills: vi.fn(async () => [] as unknown[]),
  dbCreateSkill: vi.fn(async () => {}),
  dbUpdateSkill: vi.fn(async () => {}),
  dbDeleteSkill: vi.fn(async () => {}),
  // memory
  memList: vi.fn(async () => [] as unknown[]),
  memSave: vi.fn(async (_memory: object) => {}),
  memDelete: vi.fn(async (_id: string) => {}),
  // knowledge / adapter
  getAppDir: vi.fn(async () => "/app"),
  listDir: vi.fn(async (_path: string) => [] as string[]),
  readFile: vi.fn(async (_path: string) => ""),
  writeFile: vi.fn(async (_path: string, _content: string) => {}),
  deleteItem: vi.fn(async (_path: string) => {}),
  createDir: vi.fn(async (_path: string) => {}),
  // llama
  bundledRuntimes: vi.fn(async () => ({ llamaServer: null as string | null })),
  dbGetSetting: vi.fn(async (_key: string): Promise<string | null> => null),
  dbSaveSetting: vi.fn(async (_key: string, _value: string) => {}),
  llamaStart: vi.fn(),
  llamaStop: vi.fn(async () => {}),
  llamaStatus: vi.fn(async () => ({ running: false })),
  probeLocalLlm: vi.fn(async () => [] as string[]),
}));

const invokeMock = vi.hoisted(() => vi.fn(async () => 0));

vi.mock("@/lib/tauri", () => ipc);
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { useSkillStore } from "./useSkillStore";
import { useKnowledgeStore } from "./useKnowledgeStore";
import { useAdapterStore } from "./useAdapterStore";
import { useMemoryStore } from "./useMemoryStore";
import { useLlamaStore } from "./useLlamaStore";

beforeEach(() => {
  vi.clearAllMocks();
  ipc.dbListSkills.mockResolvedValue([]);
  ipc.memList.mockResolvedValue([]);
  ipc.getAppDir.mockResolvedValue("/app");
  ipc.listDir.mockResolvedValue([]);
  ipc.dbGetSetting.mockResolvedValue(null);
  ipc.bundledRuntimes.mockResolvedValue({ llamaServer: null });
  ipc.llamaStatus.mockResolvedValue({ running: false });
  invokeMock.mockResolvedValue(0);
  useSkillStore.setState({ skills: [], activeSkillId: null, loaded: false });
  useKnowledgeStore.setState({ bases: [], files: [], activeBaseId: null, loaded: false });
  useAdapterStore.setState({ templates: [], activeTemplateId: null, loaded: false });
  useMemoryStore.setState({ memories: [], loaded: false });
  useLlamaStore.setState({ loaded: false });
});

describe("ensureLoaded：loaded 门控", () => {
  it("skill：未加载时 load 一次，已加载后再调不再读盘", async () => {
    await useSkillStore.getState().ensureLoaded();
    expect(ipc.dbListSkills).toHaveBeenCalledTimes(1);
    expect(useSkillStore.getState().loaded).toBe(true);

    await useSkillStore.getState().ensureLoaded();
    expect(ipc.dbListSkills).toHaveBeenCalledTimes(1);
  });

  it("knowledge：未加载时 load 一次，已加载后再调不再读盘", async () => {
    await useKnowledgeStore.getState().ensureLoaded();
    expect(ipc.getAppDir).toHaveBeenCalledTimes(1);
    expect(ipc.listDir).toHaveBeenCalledTimes(1);
    expect(useKnowledgeStore.getState().loaded).toBe(true);

    await useKnowledgeStore.getState().ensureLoaded();
    expect(ipc.getAppDir).toHaveBeenCalledTimes(1);
    expect(ipc.listDir).toHaveBeenCalledTimes(1);
  });

  it("adapter：未加载时 load 一次，已加载后再调不再读盘", async () => {
    await useAdapterStore.getState().ensureLoaded();
    expect(ipc.getAppDir).toHaveBeenCalledTimes(1);
    expect(ipc.listDir).toHaveBeenCalledTimes(1);
    expect(useAdapterStore.getState().loaded).toBe(true);

    await useAdapterStore.getState().ensureLoaded();
    expect(ipc.getAppDir).toHaveBeenCalledTimes(1);
    expect(ipc.listDir).toHaveBeenCalledTimes(1);
  });

  it("memory：未加载时 load 一次，已加载后再调不再读盘", async () => {
    await useMemoryStore.getState().ensureLoaded();
    expect(ipc.memList).toHaveBeenCalledTimes(1);
    expect(useMemoryStore.getState().loaded).toBe(true);

    await useMemoryStore.getState().ensureLoaded();
    expect(ipc.memList).toHaveBeenCalledTimes(1);
  });

  it("llama：未加载时 load 一次，已加载后再调不再读盘", async () => {
    await useLlamaStore.getState().ensureLoaded();
    expect(ipc.dbGetSetting).toHaveBeenCalledTimes(5);
    expect(ipc.llamaStatus).toHaveBeenCalledTimes(1);
    expect(ipc.bundledRuntimes).toHaveBeenCalledTimes(1);
    expect(useLlamaStore.getState().loaded).toBe(true);

    await useLlamaStore.getState().ensureLoaded();
    expect(ipc.dbGetSetting).toHaveBeenCalledTimes(5);
    expect(ipc.llamaStatus).toHaveBeenCalledTimes(1);
    expect(ipc.bundledRuntimes).toHaveBeenCalledTimes(1);
  });

  it("load 失败后 loaded=true，ensureLoaded 不再反复重试", async () => {
    ipc.memList.mockRejectedValueOnce(new Error("db unavailable"));
    useMemoryStore.setState({ loaded: false });

    await useMemoryStore.getState().ensureLoaded();
    expect(useMemoryStore.getState().loaded).toBe(true);
    expect(ipc.memList).toHaveBeenCalledTimes(1);

    await useMemoryStore.getState().ensureLoaded();
    expect(ipc.memList).toHaveBeenCalledTimes(1);
  });
});

describe("ensureLoaded：并发单飞与 load 语义保持", () => {
  it("并发 ensureLoaded 只触发一次底层 load", async () => {
    let resolveList!: (v: unknown[]) => void;
    ipc.memList.mockImplementationOnce(
      () =>
        new Promise<unknown[]>((resolve) => {
          resolveList = resolve;
        })
    );

    const p1 = useMemoryStore.getState().ensureLoaded();
    const p2 = useMemoryStore.getState().ensureLoaded();
    expect(ipc.memList).toHaveBeenCalledTimes(1);

    resolveList([]);
    await Promise.all([p1, p2]);
    expect(useMemoryStore.getState().loaded).toBe(true);

    await useMemoryStore.getState().ensureLoaded();
    expect(ipc.memList).toHaveBeenCalledTimes(1);
  });

  it("load() 自身仍可重入（不被 ensureLoaded 门控改变）", async () => {
    await useSkillStore.getState().load();
    await useSkillStore.getState().load();
    expect(ipc.dbListSkills).toHaveBeenCalledTimes(2);
  });
});

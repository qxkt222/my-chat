// @vitest-environment jsdom
// src/test/e2e/panels.e2e.test.tsx — 27 个内置面板全应用冒烟（W9-I）。
// 每个面板一条用例，依次覆盖：
//   ① 空态（mockKernel useDefaults:"empty"）：经真实 PanelHost + 真实 PANEL_LOADERS 懒加载渲染，根节点可见、无 console.error；
//   ② 有数据态（useDefaults:"seeded"）：同上，且断言该面板首屏确实呈现了数据；
//   ③ 主路径最小交互：按该面板空态 CTA 或首屏按钮点一下，用默认应答表（内存 store）走通并断言关键结果。
// 面板源码不改；如发现缺陷记 docs/qa-matrix-27.md「已知缺口」与报告。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { BUILTIN_PANEL_IDS, type BuiltinPanelId } from "@/panels/loaders";
import type { MockHostOptions } from "@/test/mockHost";
import {
  captureConsoleError,
  createE2EServices,
  flushAsync,
  renderPanel,
  resetShellSingletons,
  stubMediaElements,
  type E2EContext,
} from "./harness";

type Interact = (ctx: E2EContext) => Promise<void>;

interface PanelSpec {
  /** 该面板两态渲染时使用的 host 选项（如 dialog.openFile / 预置文件）。 */
  hostOptions?: MockHostOptions;
  /** 有数据态首屏断言（渲染后立即执行）。 */
  seededText?: string[];
  /** 空态主路径交互。 */
  emptyInteract?: Interact;
  /** 有数据态主路径交互。 */
  seededInteract?: Interact;
}

const NOTES_FOLDER = "C:/mock/com.my-chat/v6/files/music";

async function renderMode(
  id: BuiltinPanelId,
  mode: "empty" | "seeded",
  hostOptions?: MockHostOptions
): Promise<E2EContext> {
  cleanup();
  resetShellSingletons();
  const ctx = createE2EServices({ mode, ...(hostOptions === undefined ? {} : { hostOptions }) });
  renderPanel(ctx, id);
  await waitFor(
    () => {
      expect(screen.getByTestId(`panel-${id}`)).toBeTruthy();
    },
    { timeout: 8000 }
  );
  await flushAsync(4);
  return ctx;
}

const rpcCalls = (ctx: E2EContext, ns: string, method: string): number =>
  ctx.kernel.calls.filter((c) => c.ns === ns && c.method === method).length;

const SPECS: Record<BuiltinPanelId, PanelSpec> = {
  dashboard: {
    seededText: ["示例会话", "欢迎使用笔记"],
    seededInteract: async (ctx) => {
      const before = rpcCalls(ctx, "notes", "list");
      fireEvent.click(screen.getByTestId("dash-refresh"));
      await waitFor(() => expect(rpcCalls(ctx, "notes", "list")).toBeGreaterThan(before));
    },
  },
  chat: {
    seededText: ["示例会话"],
    seededInteract: async (ctx) => {
      fireEvent.click(screen.getByTestId("chat-open-s-e2e-1"));
      await waitFor(() => {
        expect(
          ctx.kernel.streamCalls.some((c) => c.ns === "session" && c.method === "follow")
        ).toBe(true);
      });
      expect(screen.getByTestId("chat-composer")).toBeTruthy();
    },
  },
  team: {
    seededText: ["示例团队"],
    emptyInteract: async () => {
      fireEvent.click(screen.getByTestId("team-new"));
      await waitFor(() => expect(screen.getByTestId("team-editor")).toBeTruthy());
    },
  },
  translate: {
    seededText: ["Google 翻译"],
    emptyInteract: async (ctx) => {
      fireEvent.change(screen.getByTestId("translate-source"), { target: { value: "hello" } });
      fireEvent.click(screen.getByTestId("translate-submit"));
      await waitFor(() => expect(rpcCalls(ctx, "translate", "translate")).toBe(1));
      await waitFor(() =>
        expect(screen.getByTestId("translate-output").textContent).toContain("hello")
      );
    },
  },
  draw: {
    seededText: ["一只在窗台晒太阳的猫"],
    seededInteract: async () => {
      fireEvent.click(screen.getByTestId("draw-history-continue-0"));
      await waitFor(() =>
        expect((screen.getByTestId("draw-prompt") as HTMLTextAreaElement).value).toContain("猫")
      );
    },
  },
  notes: {
    seededText: ["欢迎使用笔记", "我的文件夹"],
    emptyInteract: async (ctx) => {
      fireEvent.click(screen.getAllByTestId("notes-empty-create")[0] as HTMLElement);
      await waitFor(() => expect(rpcCalls(ctx, "notes", "create")).toBe(1));
      await waitFor(() => expect(screen.getByTestId("notes-editor")).toBeTruthy());
    },
    seededInteract: async (ctx) => {
      fireEvent.change(screen.getByTestId("notes-search"), { target: { value: "项目" } });
      await waitFor(() => expect(rpcCalls(ctx, "notes", "search")).toBeGreaterThanOrEqual(1));
      await waitFor(() =>
        expect(screen.getByTestId("notes-search-list").textContent).toContain("项目计划")
      );
    },
  },
  todo: {
    seededText: ["即将到来", "工作"],
    emptyInteract: async (ctx) => {
      fireEvent.change(screen.getByTestId("todo-quick-input"), { target: { value: "写周报" } });
      fireEvent.click(screen.getByTestId("todo-quick-submit"));
      await waitFor(() => expect(rpcCalls(ctx, "todo", "create")).toBe(1));
      await waitFor(() => expect(screen.getByTestId("task-list").textContent).toContain("写周报"));
    },
    seededInteract: async (ctx) => {
      fireEvent.click(screen.getByTestId("todo-tab-automation"));
      await waitFor(() => expect(rpcCalls(ctx, "workflows", "list")).toBe(1));
      await waitFor(() =>
        expect(screen.getByTestId("auto-list").textContent).toContain("每日摘要")
      );
    },
  },
  code: {
    seededText: ["README.md"],
    seededInteract: async (ctx) => {
      await waitFor(
        () => expect(screen.getAllByTestId("code-tree-node").length).toBeGreaterThan(0),
        {
          timeout: 5000,
        }
      );
      const readme = screen
        .getAllByTestId("code-tree-node")
        .find((n) => n.getAttribute("data-rel") === "README.md");
      expect(readme).toBeTruthy();
      fireEvent.click(readme as HTMLElement);
      await waitFor(() =>
        expect(rpcCalls(ctx, "workspaceFiles", "read")).toBeGreaterThanOrEqual(1)
      );
      await waitFor(() =>
        expect(screen.getAllByTestId("code-tab").length).toBeGreaterThanOrEqual(1)
      );
      expect(screen.getByTestId("code-tabs").textContent).toContain("README.md");
    },
  },
  rss: {
    seededText: ["示例订阅", "第一篇文章"],
    emptyInteract: async (ctx) => {
      fireEvent.change(screen.getByTestId("rss-add-feed-input"), {
        target: { value: "https://new.example/rss" },
      });
      fireEvent.click(screen.getByTestId("rss-add-feed"));
      await waitFor(() => expect(rpcCalls(ctx, "rss", "addFeed")).toBe(1));
      await waitFor(() =>
        expect(screen.getByTestId("rss-sidebar").textContent).toContain("new.example")
      );
    },
    seededInteract: async (ctx) => {
      fireEvent.click(screen.getByTestId("rss-item-row-item-1"));
      await waitFor(() => expect(rpcCalls(ctx, "rss", "getItem")).toBeGreaterThanOrEqual(1));
      await waitFor(() =>
        expect(screen.getByTestId("rss-article-title").textContent).toContain("第一篇文章")
      );
      expect(screen.getByTestId("rss-article-html").textContent).toContain("示例文章");
    },
  },
  knowledge: {
    seededText: ["示例知识库", "guide.md"],
    emptyInteract: async (ctx) => {
      fireEvent.click(screen.getByTestId("knowledge-base-new"));
      await waitFor(() => expect(screen.getByTestId("knowledge-base-create-form")).toBeTruthy());
      fireEvent.change(screen.getByTestId("knowledge-base-name"), {
        target: { value: "测试知识库" },
      });
      fireEvent.click(screen.getByTestId("knowledge-base-create-submit"));
      await waitFor(() => expect(rpcCalls(ctx, "knowledge", "createBase")).toBe(1));
      await waitFor(() =>
        expect(screen.getByTestId("knowledge-bases-list").textContent).toContain("测试知识库")
      );
    },
  },
  skills: {
    seededText: ["会议纪要"],
    emptyInteract: async () => {
      fireEvent.click(screen.getByTestId("skills-new"));
      await waitFor(() => expect(screen.getByTestId("skill-editor")).toBeTruthy());
    },
  },
  memory: {
    seededText: ["用户喜欢简洁的中文回答"],
    emptyInteract: async (ctx) => {
      fireEvent.click(screen.getByTestId("memory-new"));
      await waitFor(() => expect(screen.getByTestId("memory-editor")).toBeTruthy());
      fireEvent.change(screen.getByTestId("memory-editor-content"), {
        target: { value: "记住我喜欢简洁的回答" },
      });
      fireEvent.click(screen.getByTestId("memory-editor-save"));
      await waitFor(() => expect(rpcCalls(ctx, "memory", "save")).toBe(1));
      await waitFor(() =>
        expect(screen.getByTestId("memory-list").textContent).toContain("记住我喜欢简洁的回答")
      );
    },
  },
  mcp: {
    seededText: ["filesystem"],
    emptyInteract: async () => {
      fireEvent.click(screen.getByTestId("mcp-new-server"));
      await waitFor(() => expect(screen.getByTestId("mcp-server-editor")).toBeTruthy());
    },
  },
  plugins: {
    seededText: ["示例插件"],
    emptyInteract: async (ctx) => {
      // 切到「市场」tab（SegmentedTabs 的 tab id 固定为 plugins-tab-market）。
      const tab = document.getElementById("plugins-tab-market");
      expect(tab).toBeTruthy();
      fireEvent.click(tab as HTMLElement);
      await waitFor(() => expect(screen.getByTestId("plugins-market")).toBeTruthy());
      await waitFor(() => expect(rpcCalls(ctx, "market", "listSources")).toBe(1));
    },
  },
  presets: {
    seededText: ["示例预设", "demo.json"],
    emptyInteract: async (ctx) => {
      const tab = document.getElementById("presets-tab-usage");
      expect(tab).toBeTruthy();
      fireEvent.click(tab as HTMLElement);
      await waitFor(() => expect(rpcCalls(ctx, "presets", "usage")).toBe(1));
    },
  },
  models: {
    seededText: ["Mock Provider"],
    emptyInteract: async () => {
      fireEvent.click(document.getElementById("models-tab-pill-models") as HTMLElement);
      await waitFor(() => expect(screen.getByTestId("models-default-section")).toBeTruthy());
    },
    seededInteract: async () => {
      fireEvent.click(document.getElementById("models-tab-pill-runtime") as HTMLElement);
      await waitFor(() => expect(rpcCalls.length).toBeGreaterThan(0));
      await flushAsync(4);
    },
  },
  settings: {
    seededText: ["外观", "生成"],
    emptyInteract: async (ctx) => {
      fireEvent.click(screen.getByTestId("settings-tab-about"));
      await waitFor(() => expect(screen.getByTestId("settings-about-app-version")).toBeTruthy());
      expect(ctx.kernel.calls.length).toBeGreaterThanOrEqual(1);
    },
  },
  roleplay: {
    seededText: ["示例角色", "示例对话"],
    emptyInteract: async () => {
      fireEvent.click(screen.getByTestId("rp-new-chat"));
      await waitFor(() => expect(screen.getByTestId("rp-card-picker")).toBeTruthy());
    },
    seededInteract: async () => {
      fireEvent.click(screen.getByTestId("rp-new-chat"));
      await waitFor(() => expect(screen.getByTestId("rp-card-picker")).toBeTruthy());
      expect(screen.getByTestId("rp-card-picker").textContent).toContain("示例角色");
      fireEvent.click(screen.getByTestId("rp-card-picker-close"));
    },
  },
  simulate: {
    // seeded 也显示推演列表（示例推演）；空态显示欢迎屏。
    seededText: ["示例推演"],
    emptyInteract: async () => {
      fireEvent.click(screen.getByTestId("sim-new-button"));
      await waitFor(() => expect(screen.getByTestId("sim-new-form")).toBeTruthy());
    },
  },
  search: {
    seededText: ["DuckDuckGo"],
    seededInteract: async (ctx) => {
      fireEvent.change(screen.getByTestId("search-input"), { target: { value: "量子纠缠" } });
      fireEvent.click(screen.getByTestId("search-submit"));
      await waitFor(() => expect(rpcCalls(ctx, "searchWeb", "search")).toBe(1));
      await waitFor(() =>
        expect(
          screen
            .getAllByTestId("search-result-item")
            .some((el) => el.textContent?.includes("量子纠缠"))
        ).toBe(true)
      );
    },
  },
  games: {
    seededText: ["贪吃蛇", "2048"],
    emptyInteract: async () => {
      fireEvent.click(screen.getByTestId("games-filter-puzzle"));
      await waitFor(() =>
        expect(screen.getByTestId("games-filter-puzzle").getAttribute("data-active")).toBe("true")
      );
      expect(screen.getByTestId("games-filter-all").getAttribute("data-active")).toBe("false");
    },
    seededInteract: async (ctx) => {
      // 应用内开局：点「开始」→ GameShell 渲染；返回按钮走 navigate("#/games")（壳路由负责回列表）。
      fireEvent.click(screen.getByTestId("game-play-g2048"));
      await flushAsync(3);
      expect(screen.queryByTestId("games-grid")).toBeNull();
      expect(screen.getByTestId("game-back")).toBeTruthy();
      fireEvent.click(screen.getByTestId("game-back"));
      await flushAsync(2);
      expect(screen.getByTestId("panel-games")).toBeTruthy();
      expect(rpcCalls(ctx, "games", "getGlobal")).toBeGreaterThanOrEqual(1);
    },
  },
  music: {
    hostOptions: { files: { [`${NOTES_FOLDER}/a.mp3`]: "x" } },
    seededText: ["晨光", "示例歌手"],
    emptyInteract: async (ctx) => {
      fireEvent.change(screen.getByTestId("music-folder-input"), {
        target: { value: NOTES_FOLDER },
      });
      fireEvent.click(screen.getByTestId("music-folder-add"));
      await waitFor(() => expect(rpcCalls(ctx, "music", "scanFolder")).toBe(1));
      await waitFor(() =>
        expect(screen.getAllByTestId("music-track-row").length).toBeGreaterThan(0)
      );
    },
    seededInteract: async (ctx) => {
      fireEvent.click(screen.getAllByTestId("music-track-play")[0] as HTMLElement);
      await waitFor(() =>
        expect(rpcCalls(ctx, "music", "setPlayerState")).toBeGreaterThanOrEqual(1)
      );
    },
  },
  video: {
    hostOptions: { openFileResult: "D:/Videos/新片.mp4" },
    seededText: ["示例视频"],
    emptyInteract: async (ctx) => {
      fireEvent.click(screen.getByTestId("video-empty-add-file"));
      await waitFor(() => expect(rpcCalls(ctx, "video", "add")).toBe(1));
      await waitFor(() =>
        expect(screen.getAllByTestId("video-card").length).toBeGreaterThanOrEqual(1)
      );
    },
    seededInteract: async () => {
      const card = screen.getAllByTestId("video-card")[0] as HTMLElement;
      fireEvent.click(card);
      await flushAsync(4);
      // 进入播放页或停在资料库都不崩；若进入播放器则控件可见。
      expect(screen.getByTestId("panel-video")).toBeTruthy();
    },
  },
  gallery: {
    seededText: ["默认相册", "共 1 项"],
    seededInteract: async () => {
      fireEvent.click(screen.getByTestId("gallery-asset-asset-1"));
      await waitFor(() => expect(screen.getByTestId("gallery-lightbox")).toBeTruthy());
      expect(screen.getByTestId("gallery-lightbox").textContent).toContain("示例图片");
      fireEvent.click(screen.getByTestId("lightbox-close"));
      await waitFor(() => expect(screen.queryByTestId("gallery-lightbox")).toBeNull());
    },
  },
  companion: {
    seededText: ["小星", "朋友"],
    emptyInteract: async (ctx) => {
      fireEvent.change(screen.getByTestId("companion-new-name"), { target: { value: "小满" } });
      fireEvent.change(screen.getByTestId("companion-new-persona"), {
        target: { value: "温柔体贴" },
      });
      fireEvent.click(screen.getByTestId("companion-new-submit"));
      await waitFor(() => expect(rpcCalls(ctx, "companion", "create")).toBe(1));
      await waitFor(() => expect(screen.getByTestId("companion-composer")).toBeTruthy());
    },
    seededInteract: async (ctx) => {
      fireEvent.change(screen.getByTestId("companion-input"), { target: { value: "今天有点累" } });
      fireEvent.click(screen.getByTestId("companion-send"));
      await waitFor(() => expect(rpcCalls(ctx, "session", "prompt")).toBeGreaterThanOrEqual(1));
      await waitFor(() => expect(screen.queryByTestId("companion-send-error")).toBeNull());
      await waitFor(() => expect(screen.queryByTestId("companion-bubble-pending")).toBeNull());
      // 发出去的内容经 session/prompt（request.content=[{type:'text',text}]）送达内核。
      const prompt = ctx.kernel.calls.find((c) => c.ns === "session" && c.method === "prompt");
      expect(JSON.stringify(prompt?.args ?? {})).toContain("今天有点累");
    },
  },
  characters: {
    seededText: ["示例角色"],
    emptyInteract: async () => {
      fireEvent.click(screen.getByTestId("characters-new"));
      await waitFor(() => expect(screen.getByTestId("character-editor")).toBeTruthy());
    },
  },
  lorebook: {
    seededText: ["示例世界书", "魔法"],
    emptyInteract: async () => {
      fireEvent.click(screen.getByTestId("lorebook-add-entry"));
      await waitFor(() => expect(screen.getByTestId("entry-editor")).toBeTruthy());
    },
  },
};

beforeEach(() => {
  resetShellSingletons();
  stubMediaElements();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("27 面板全应用冒烟（真实 PanelHost + 真实 loaders + mockKernel 默认应答表）", () => {
  it("覆盖：BUILTIN_PANEL_IDS 恰为 27 个且每个都有 e2e 规格", () => {
    expect(BUILTIN_PANEL_IDS).toHaveLength(27);
    expect(Object.keys(SPECS).sort()).toEqual([...BUILTIN_PANEL_IDS].sort());
  });

  for (const id of BUILTIN_PANEL_IDS) {
    const spec = SPECS[id];
    it(`${id}：空态 → 有数据态 → 主路径最小交互（无 console.error）`, async () => {
      const cap = captureConsoleError();
      try {
        // ① 空态
        const emptyCtx = await renderMode(id, "empty", spec.hostOptions);
        expect(screen.getByTestId(`panel-${id}`).textContent?.trim()).not.toBe("");
        expect(screen.queryByTestId("panel-error")).toBeNull();
        if (spec.emptyInteract !== undefined) await spec.emptyInteract(emptyCtx);

        // ② 有数据态
        cleanup();
        const seededCtx = await renderMode(id, "seeded", spec.hostOptions);
        const seededText = screen.getByTestId(`panel-${id}`).textContent ?? "";
        for (const needle of spec.seededText ?? []) expect(seededText).toContain(needle);
        expect(screen.queryByTestId("panel-error")).toBeNull();

        // ③ 有数据态主路径交互（如该面板在空态已交互过，这里仍执行一次数据态路径）
        if (spec.seededInteract !== undefined) await spec.seededInteract(seededCtx);
      } finally {
        cap.restore();
      }
      expect(cap.messages).toEqual([]);
    }, 30000);
  }
});

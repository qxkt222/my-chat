// src/test/e2e/rpcDefaults.ts — mockKernel 的「开箱即用」默认 RPC/流应答表（W9-I）。
// 用途：e2e 冒烟 / 全应用联调直接以 `createMockKernel({ useDefaults: "empty" | "seeded" })` 走通 27 个面板的
// 首屏与主路径，不必逐个面板手写 handler。
// 设计：
//   · "empty"  = 各域为空（首次使用 / 空态）：列表为空数组、统计为 0；
//   · "seeded" = 各域带 1–2 条代表性数据（有数据态 / 主路径交互）；
//   · 写操作（create/update/delete/toggle/set*）落在本表闭包内的内存 store 上并回显，面板交互可连续走通；
//   · 形状逐项对照各面板 `api.ts` 的解析器与 `docs/kernel-namespaces.md` 的返回 DTO；不改变真实 wire 形状。
//   · 未列出的 ns/method 由 mockKernel 的兜底（`{}`）应答（仅 useDefaults 模式下生效）。
//
// 所有权：W9-I（`src/test/e2e/**`）；由 `src/test/mockKernel.ts` 引用。

import type { JsonObject, JsonValue } from "@/kernel/types";

export type DefaultsMode = "empty" | "seeded";
export type DefaultRpcHandler = (args: JsonObject) => unknown;
export type DefaultRpcEntry = DefaultRpcHandler | JsonValue | object;
export type DefaultRpcTable = Record<string, DefaultRpcEntry>;

/** 流应答：帧数组，或按 args 返回帧数组的工厂（缺省空流）。 */
export type DefaultStreamEntry = JsonValue[] | ((args: JsonObject) => JsonValue[]);
export type DefaultStreamTable = Record<string, DefaultStreamEntry>;

const T0 = "2026-10-31T00:00:00.000Z";
const T0_MS = 1767225600000;

function asRec(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asStr(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asBool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asNum(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** 面板 `PanelProps.params` / 会话句柄：稳定假会话 id。 */
export const DEFAULT_SESSION_ID = "s-e2e-1";
export const DEFAULT_WORKSPACE_PATH = "C:/mock/com.my-chat/v6/workspace";

// ── 领域夹具（seeded 用；每个 handler 闭包各自持有一份可变副本）────────────────

function seedNotes(): { notes: Record<string, unknown>[]; folders: Record<string, unknown>[] } {
  const notes = [
    {
      id: "n-1",
      title: "欢迎使用笔记",
      contentMd:
        "# 欢迎使用笔记\n\n这是示例笔记，支持 [[项目计划]] 双链。\n\n- 记录想法\n- 整理想法",
      folderId: "f-1",
      tags: ["示例", "入门"],
      pinned: true,
      favorite: true,
      links: ["项目计划"],
      createdAt: T0,
      updatedAt: T0,
      deletedAt: null,
      excerpt: "这是示例笔记，支持 项目计划 双链。",
      size: 64,
    },
    {
      id: "n-2",
      title: "项目计划",
      contentMd: "# 项目计划\n\n- [ ] 需求评审\n- [ ] 开发\n- [ ] 验收",
      folderId: null,
      tags: ["工作"],
      pinned: false,
      favorite: false,
      links: [],
      createdAt: T0,
      updatedAt: T0,
      deletedAt: null,
      excerpt: "项目计划 需求评审 开发 验收",
      size: 40,
    },
  ];
  const folders = [
    { id: "f-1", name: "我的文件夹", parentId: null, order: 0, createdAt: T0, updatedAt: T0 },
  ];
  return { notes, folders };
}

function seedTodos(): { tasks: Record<string, unknown>[]; projects: Record<string, unknown>[] } {
  const tasks = [
    {
      id: "t-1",
      title: "整理本周工作笔记",
      notesMd: "把散落的笔记归档",
      checklist: [{ id: "c-1", text: "收集进展", done: false }],
      dueAt: null,
      tz: "UTC",
      remindBeforeMin: null,
      rrule: null,
      priority: 2,
      status: "todo",
      tags: ["工作"],
      projectId: "p-1",
      links: {},
      ai: null,
      createdAt: T0,
      updatedAt: T0,
      completedAt: null,
      order: 1,
    },
    {
      id: "t-2",
      title: "买牛奶",
      notesMd: "",
      checklist: [],
      dueAt: null,
      tz: "UTC",
      remindBeforeMin: null,
      rrule: null,
      priority: 0,
      status: "inbox",
      tags: [],
      projectId: null,
      links: {},
      ai: null,
      createdAt: T0,
      updatedAt: T0,
      completedAt: null,
      order: 2,
    },
  ];
  const projects = [
    { id: "p-1", name: "工作", color: "#3b82f6", order: 0, createdAt: T0, updatedAt: T0 },
  ];
  return { tasks, projects };
}

function seedWorkflows(): {
  workflows: Record<string, unknown>[];
  runs: Record<string, unknown>[];
} {
  const workflows = [
    {
      id: "wf-1",
      name: "每日摘要",
      description: "汇总今日笔记并提醒",
      enabled: true,
      trigger: { kind: "schedule", timing: { kind: "daily", time: "09:00" } },
      steps: [
        { id: "step-1", name: "收集", type: "prompt", config: { prompt: "总结今日笔记" } },
        { id: "step-2", name: "通知", type: "notify", config: {} },
      ],
      variables: {},
      createdAt: T0_MS,
      updatedAt: T0_MS,
      scheduleId: "sched-wf-1",
      lastRun: {
        runId: "run-1",
        status: "success",
        startedAt: T0_MS,
        finishedAt: T0_MS,
        triggerKind: "schedule",
      },
    },
  ];
  const runs = [
    {
      id: "run-1",
      workflowId: "wf-1",
      workflowName: "每日摘要",
      trigger: { kind: "schedule", at: T0_MS },
      status: "success",
      startedAt: T0_MS,
      finishedAt: T0_MS,
      steps: [
        {
          stepId: "step-1",
          status: "success",
          output: "摘要已生成",
          error: "",
          startedAt: T0_MS,
          finishedAt: T0_MS,
          sessionId: null,
        },
      ],
    },
  ];
  return { workflows, runs };
}

function seedRss(): {
  feeds: Record<string, unknown>[];
  items: Record<string, unknown>[];
  digests: Record<string, unknown>[];
} {
  const feed = {
    id: "feed-1",
    url: "https://example.com/feed.xml",
    title: "示例订阅",
    siteUrl: "https://example.com",
    iconUrl: null,
    description: "示例 RSS 订阅源",
    fetchIntervalMin: 30,
    enabled: true,
    lastFetchedAt: T0,
    lastAttemptAt: T0,
    lastError: null,
    lastStatus: 200,
    createdAt: T0,
    updatedAt: T0,
    unreadCount: 1,
    itemCount: 1,
  };
  const item = {
    id: "item-1",
    feedId: "feed-1",
    feedTitle: "示例订阅",
    guid: "guid-1",
    url: "https://example.com/post-1",
    title: "第一篇文章",
    author: "示例作者",
    publishedAt: T0,
    fetchedAt: T0,
    summaryText: "这是一篇示例文章的摘要。",
    imageUrl: null,
    read: false,
    starred: false,
    readLater: false,
    labels: [],
    hasContent: true,
    readabilityAt: null,
    contentHtml: "<p>这是一篇<strong>示例文章</strong>的正文。</p>",
    contentText: "这是一篇示例文章的正文。",
    summaryHtml: "<p>这是一篇示例文章的摘要。</p>",
  };
  const digest = { id: "digest-1", title: "今日摘要", createdAt: T0, itemCount: 1 };
  return { feeds: [feed], items: [item], digests: [digest] };
}

interface MusicStore {
  roots: string[];
  tracks: Record<string, unknown>[];
  albums: Record<string, unknown>[];
  artists: Record<string, unknown>[];
  playlists: Record<string, unknown>[];
  shows: Record<string, unknown>[];
  episodes: Record<string, unknown>[];
  playerState: Record<string, unknown>;
}

function seedMusic(): MusicStore {
  const track = {
    id: "tr-1",
    path: "C:/mock/music/demo.mp3",
    title: "晨光",
    artist: "示例歌手",
    album: "示例专辑",
    albumArtist: "示例歌手",
    trackNo: 1,
    year: 2026,
    genre: "流行",
    durationMs: 210000,
    coverPath: null,
    lyricsPath: null,
    addedAt: T0,
    missing: false,
  };
  const show = {
    id: "show-1",
    feedUrl: "https://example.com/podcast.xml",
    title: "示例播客",
    author: "示例主播",
    imageUrl: null,
    description: "示例播客节目",
    lastFetchedAt: T0,
  };
  const episode = {
    id: "ep-1",
    showId: "show-1",
    guid: "ep-guid-1",
    title: "第一期",
    description: "示例剧集",
    audioUrl: "https://example.com/ep1.mp3",
    durationMs: 600000,
    publishedAt: T0,
    downloadedPath: null,
    playedMs: 0,
    played: false,
  };
  return {
    roots: ["C:/mock/music"],
    tracks: [track],
    albums: [
      {
        name: "示例专辑",
        artist: "示例歌手",
        year: 2026,
        trackCount: 1,
        durationMs: 210000,
        coverPath: null,
      },
    ],
    artists: [{ name: "示例歌手", albumCount: 1, trackCount: 1, durationMs: 210000 }],
    playlists: [{ id: "pl-1", name: "我喜欢的", trackIds: ["tr-1"], createdAt: T0, updatedAt: T0 }],
    shows: [show],
    episodes: [episode],
    playerState: {
      current: null,
      positionMs: 0,
      queue: [],
      queueIndex: -1,
      mode: "order",
      volume: 1,
      paused: true,
    },
  };
}

function seedVideo(): { items: Record<string, unknown>[]; playlists: Record<string, unknown>[] } {
  const items = [
    {
      id: "v-1",
      path: "C:/mock/videos/demo.mp4",
      title: "示例视频",
      sizeBytes: 1048576,
      durationMs: 120000,
      width: 1280,
      height: 720,
      videoCodec: "h264",
      audioCodec: "aac",
      container: "mp4",
      thumbPath: null,
      addedAt: T0,
      tags: ["示例"],
      watched: false,
      lastPositionMs: 0,
      lastPlayedAt: null,
      playCount: 0,
      missing: false,
      probed: true,
      probeError: null,
    },
  ];
  const playlists = [
    { id: "vpl-1", name: "稍后看", itemIds: ["v-1"], createdAt: T0, updatedAt: T0 },
  ];
  return { items, playlists };
}

interface GalleryStore {
  assets: Record<string, unknown>[];
  tags: Record<string, unknown>[];
  albums: Record<string, unknown>[];
  trash: Record<string, unknown>[];
}

function seedGallery(): GalleryStore {
  const asset = {
    id: "asset-1",
    sha256: "0".repeat(64),
    relPath: "media/gallery/mock-1.png",
    thumbPath: "media/gallery/thumbs/mock-1.webp",
    kind: "image",
    width: 512,
    height: 512,
    mime: "image/png",
    sizeBytes: 2048,
    createdAt: T0,
    addedAt: T0,
    source: "import",
    sourceRef: null,
    favorite: false,
    albums: [],
    tags: ["示例"],
    caption: "示例图片",
    captionModel: null,
    legacy: false,
  };
  return {
    assets: [{ ...asset }],
    tags: [{ tag: "示例", count: 1 }],
    albums: [
      { id: "al-1", name: "默认相册", coverAssetId: "asset-1", order: 0, createdAt: T0, count: 1 },
    ],
    trash: [] as Record<string, unknown>[],
  };
}

interface CompanionStore {
  companions: Record<string, unknown>[];
  memories: Record<string, unknown>[];
  cards: Record<string, unknown>[];
  diaries: Record<string, unknown>[];
  moodLogs: Record<string, unknown>[];
  proactive: Record<string, unknown>[];
  settings: Record<string, unknown>;
}

function seedCompanion(): CompanionStore {
  const companion = {
    id: "comp-1",
    name: "小星",
    personaPrompt: "温柔、好奇的 AI 伙伴",
    voice: { engine: "sapi", rate: 0, pitch: 0, volume: 100 },
    affinity: 30,
    level: 2,
    levelLabel: "朋友",
    emotion: { valence: 0.3, arousal: 0.4, label: "happy", updatedAt: T0 },
    memoryAutoExtract: true,
    proactive: true,
    diaryEnabled: true,
    sessionId: "s-comp-1",
    sessionIds: ["s-comp-1"],
    createdAt: T0,
    updatedAt: T0,
  };
  const memories = [
    {
      id: "mem-1",
      content: "用户喜欢简洁的中文回答",
      tags: ["偏好", "工作"],
      enabled: true,
      weight: 2,
      createdAt: T0,
      updatedAt: T0,
      hasEmbedding: true,
    },
    {
      id: "mem-2",
      content: "项目截止日期是每周五",
      tags: ["工作"],
      enabled: false,
      weight: 1,
      createdAt: T0,
      updatedAt: T0,
      hasEmbedding: false,
    },
  ];
  const card = {
    id: "card-1",
    name: "示例角色",
    description: "用于从角色卡创建伙伴",
    personality: "开朗",
    scenario: "",
    firstMes: "你好！",
    tags: ["示例"],
  };
  const diary = {
    id: "diary-1",
    companionId: "comp-1",
    date: "2026-10-31",
    summaryMd: "今天聊了工作安排。",
    createdAt: T0,
  };
  const moodLog = {
    id: "mood-1",
    companionId: "comp-1",
    date: "2026-10-31",
    label: "开心",
    score: 1,
    createdAt: T0,
  };
  const proactive = {
    id: "pro-1",
    companionId: "comp-1",
    scheduleId: "sched-pro-1",
    kind: "morning",
    text: "早安，今天也要加油！",
    title: "早晨问候",
    enabled: true,
    createdAt: T0,
    updatedAt: T0,
  };
  return {
    companions: [companion],
    memories,
    cards: [card],
    diaries: [diary],
    moodLogs: [moodLog],
    proactive: [proactive],
    settings: {
      healthHintsEnabled: true,
      dailyAffinityCap: 30,
      lateNightStartHour: 23,
      longSessionTurns: 12,
      diaryAutoEnabled: true,
      memoryAutoEnabled: true,
    },
  };
}

interface KnowledgeStore {
  bases: Record<string, unknown>[];
  docs: Record<string, unknown>[];
  chunks: Record<string, unknown>[];
}

function seedKnowledge(): KnowledgeStore {
  return {
    bases: [
      {
        id: "kb-1",
        name: "示例知识库",
        description: "示例知识库描述",
        createdAt: T0,
        meta: { verified: true },
      },
    ],
    docs: [
      {
        id: "doc-1",
        kbId: "kb-1",
        filename: "guide.md",
        content: "# 指南\n\n这是示例文档内容。",
        source: "disk",
        bytes: 24,
        contentChars: 24,
        chunkCount: 1,
        embeddedChunks: 1,
      },
    ],
    chunks: [
      {
        id: "chunk-1",
        kbId: "kb-1",
        fileId: "guide.md",
        chunkIndex: 0,
        content: "这是示例文档内容。",
        hasEmbedding: true,
        embeddingDim: 3,
        embeddingProvider: "keyword",
      },
    ],
  };
}

// ── 主表 ───────────────────────────────────────────────────────────────────

/**
 * 创建默认 RPC 应答表。
 * @param mode "empty"（空态）| "seeded"（有数据态）
 */
export function createDefaultRpcTable(mode: DefaultsMode): DefaultRpcTable {
  const seeded = mode === "seeded";
  let seq = 100;
  const nextId = (prefix: string): string => {
    seq += 1;
    return `${prefix}-${seq}`;
  };

  // 各域内存 store（空态为空；seeded 为夹具）。
  const notesStore = seeded
    ? seedNotes()
    : { notes: [] as Record<string, unknown>[], folders: [] as Record<string, unknown>[] };
  const todoStore = seeded
    ? seedTodos()
    : { tasks: [] as Record<string, unknown>[], projects: [] as Record<string, unknown>[] };
  const wfStore = seeded
    ? seedWorkflows()
    : { workflows: [] as Record<string, unknown>[], runs: [] as Record<string, unknown>[] };
  const rssStore = seeded
    ? seedRss()
    : {
        feeds: [] as Record<string, unknown>[],
        items: [] as Record<string, unknown>[],
        digests: [] as Record<string, unknown>[],
      };
  const musicStore: MusicStore = seeded
    ? seedMusic()
    : {
        roots: [] as string[],
        tracks: [] as Record<string, unknown>[],
        albums: [] as Record<string, unknown>[],
        artists: [] as Record<string, unknown>[],
        playlists: [] as Record<string, unknown>[],
        shows: [] as Record<string, unknown>[],
        episodes: [] as Record<string, unknown>[],
        playerState: {
          current: null,
          positionMs: 0,
          queue: [],
          queueIndex: -1,
          mode: "order",
          volume: 1,
          paused: true,
        } as Record<string, unknown>,
      };
  const videoStore = seeded
    ? seedVideo()
    : { items: [] as Record<string, unknown>[], playlists: [] as Record<string, unknown>[] };
  const galleryStore: GalleryStore = seeded
    ? seedGallery()
    : {
        assets: [] as Record<string, unknown>[],
        tags: [] as Record<string, unknown>[],
        albums: [] as Record<string, unknown>[],
        trash: [] as Record<string, unknown>[],
      };
  const companionStore: CompanionStore = seeded
    ? seedCompanion()
    : {
        companions: [] as Record<string, unknown>[],
        memories: [] as Record<string, unknown>[],
        cards: [] as Record<string, unknown>[],
        diaries: [] as Record<string, unknown>[],
        moodLogs: [] as Record<string, unknown>[],
        proactive: [] as Record<string, unknown>[],
        settings: {
          healthHintsEnabled: true,
          dailyAffinityCap: 30,
          lateNightStartHour: 23,
          longSessionTurns: 12,
          diaryAutoEnabled: true,
          memoryAutoEnabled: true,
        } as Record<string, unknown>,
      };
  const knowledgeStore: KnowledgeStore = seeded
    ? seedKnowledge()
    : {
        bases: [] as Record<string, unknown>[],
        docs: [] as Record<string, unknown>[],
        chunks: [] as Record<string, unknown>[],
      };
  const workspaceStore = {
    workspaces: seeded
      ? [{ workspaceId: "ws-1", path: DEFAULT_WORKSPACE_PATH, title: "workspace" }]
      : [],
  };
  const sessions = seeded
    ? [
        {
          sessionId: DEFAULT_SESSION_ID,
          id: DEFAULT_SESSION_ID,
          updatedAt: T0_MS,
          running: false,
          blank: false,
          origin: "user",
          title: "示例会话",
          agentPreset: "mychat-chat",
          cwd: DEFAULT_WORKSPACE_PATH,
          projections: { values: { title: "示例会话", agentPreset: "mychat-chat" } },
        },
      ]
    : [];
  const mcpServers = seeded
    ? [
        {
          id: "mcp-1",
          name: "filesystem",
          serverName: "filesystem",
          transport: "stdio",
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem", "D:\\docs"],
          env: { API_KEY: "@@secret:MYCHAT_MCP_MCP_1_API_KEY" },
          enabled: true,
          createdAt: T0,
        },
      ]
    : [];

  const table: DefaultRpcTable = {};

  // ── DSH 原生：session ────────────────────────────────────────────────────
  table["session/list"] = () => ({ items: sessions });
  table["session/create"] = (args) => {
    const request = asRec(args["request"]);
    return {
      sessionId: asStr(request["sessionId"]) || DEFAULT_SESSION_ID,
      agentPreset: asStr(request["agentPreset"], "mychat-chat"),
    };
  };
  table["session/rename"] = (args) => {
    const request = asRec(args["request"]);
    return { title: asStr(request["title"]), seq: 1 };
  };
  table["session/fork"] = () => ({ sessionId: `${DEFAULT_SESSION_ID}-fork` });
  table["session/prompt"] = () => ({ accepted: true });
  table["session/cancel"] = () => ({ canceled: true });
  table["session/wait"] = () => ({ reason: "idle", output: { records: [] } });
  table["session/events"] = () => ({ records: [], cursor: 0 });
  table["session/state"] = () => ({
    running: false,
    active: false,
    cursor: 0,
    queue: [],
    pendingInput: [],
  });
  table["session/projections"] = () => ({ values: {}, asOfSeq: 0 });
  table["session/selectModel"] = (args) => {
    const request = asRec(args["request"]);
    return {
      selected: {
        provider: asStr(request["provider"]),
        model: asStr(request["model"]),
        reasoningEffort: asStr(request["reasoningEffort"]) || null,
      },
    };
  };
  table["$events/result"] = () => ({ ok: true });
  table["commands/list"] = () => [];
  table["commands/execute"] = () => ({
    commandId: "cmd-1",
    result: { kind: "success", text: "ok" },
  });
  table["agentPresets/list"] = () => ({
    presets: [
      { id: "mychat-chat", name: "对话", isDefault: true, description: "通用对话助手" },
      { id: "mychat-code", name: "代码助手", isDefault: false, description: "IDE 编程助手" },
      { id: "mychat-companion", name: "AI 伙伴", isDefault: false, description: "陪伴对话" },
    ],
  });
  table["agentPresets/read"] = (args) => ({ agentPreset: asStr(args["agentPreset"]), content: "" });
  table["permissionPresets/catalog"] = () => ({
    options: [
      { value: "ask", name: "逐次询问", description: "每次工具调用前询问" },
      { value: "auto", name: "自动批准", description: "自动批准只读工具" },
      { value: "full", name: "完全访问", description: "不询问" },
    ],
    defaultPreset: "ask",
  });
  table["permissionPresets/set"] = (args) => ({
    currentValue: asStr(asRec(args["request"])["preset"], "ask"),
  });
  table["llm/listProviders"] = () => (seeded ? [{ id: "mock", name: "Mock Provider" }] : []);
  table["subagents/interruptByUser"] = () => ({ ok: true });
  table["subagents/prompt"] = () => ({ accepted: true });
  table["subagents/selectModelByUser"] = () => ({
    selected: { provider: "mock", model: "mock-model" },
  });
  table["schedule/list"] = () => ({ items: [] });
  // job（流型 ns 的 rpc 面）
  table["job/kill"] = () => ({ outcome: "requested" });

  // ── DSH 原生：workspace / workspaceFiles / terminal / directoryPicker ──────
  table["workspace/create"] = (args) => {
    const path = asStr(asRec(args["request"])["path"]);
    const ws = {
      workspaceId: nextId("ws"),
      path,
      title:
        path
          .split(/[\\/]/)
          .filter((s) => s !== "")
          .pop() ?? path,
    };
    workspaceStore.workspaces.push(ws);
    return { workspace: ws, created: true };
  };
  table["directoryPicker/pick"] = () => (seeded ? DEFAULT_WORKSPACE_PATH : "");
  table["workspaceFiles/list"] = (args) => {
    const location = asRec(args["location"]);
    const path = asStr(location["path"]);
    if (!seeded) return { path, entries: [], truncated: false };
    const atRoot = path === DEFAULT_WORKSPACE_PATH || path === "";
    return {
      path,
      entries: atRoot
        ? [
            { name: "src", type: "directory", size: null },
            { name: "README.md", type: "file", size: 12 },
          ]
        : [{ name: "main.ts", type: "file", size: 24 }],
      truncated: false,
    };
  };
  table["workspaceFiles/read"] = (args) => {
    const location = asRec(args["location"]);
    const path = asStr(location["path"]);
    const text = path.endsWith("README.md")
      ? "# Demo\n\n示例仓库。\n"
      : "export const hello = 1;\n";
    return {
      offset: 1,
      text,
      lines: text.split("\n").length,
      eof: true,
      absolutePath: path,
      version: "v1",
      bytes: text.length,
    };
  };
  table["workspaceFiles/stat"] = (args) => {
    const path = asStr(asRec(args["location"])["path"]);
    return { absolutePath: path, version: "v1", bytes: 24 };
  };
  table["workspaceFiles/search"] = () => ({
    matches: seeded ? [{ path: "README.md", type: "file" }] : [],
    truncated: false,
    incomplete: false,
  });
  table["terminal/list"] = () => [];
  table["terminal/create"] = (args) => {
    const request = asRec(args["request"]);
    return {
      id: asStr(request["id"], "term-1"),
      title: "PowerShell",
      shell: "pwsh",
      cols: asNum(request["cols"], 80),
      rows: asNum(request["rows"], 24),
    };
  };
  table["terminal/close"] = () => ({ closed: true });

  // ── my-chat：notes ─────────────────────────────────────────────────────────
  const noteSummary = (n: Record<string, unknown>): Record<string, unknown> => {
    const content = asStr(n["contentMd"]);
    return { ...n, excerpt: content.slice(0, 60), size: content.length };
  };
  table["notes/list"] = () => ({ notes: notesStore.notes, total: notesStore.notes.length });
  table["notes/get"] = (args) => {
    const id = asStr(args["id"]);
    const note = notesStore.notes.find((n) => n["id"] === id);
    if (note === undefined) return { note: null, links: [], backlinks: [] };
    const links = asArr(note["links"]).map((target) => ({
      target,
      id: notesStore.notes.find((n) => n["title"] === target)?.["id"] ?? null,
      title: notesStore.notes.find((n) => n["title"] === target)?.["title"] ?? null,
      missing: false,
    }));
    const backlinks = notesStore.notes
      .filter((n) => asArr(n["links"]).includes(asStr(note["title"])) && n["id"] !== id)
      .map((n) => ({ id: n["id"], title: n["title"], excerpt: noteSummary(n)["excerpt"] }));
    return { note, links, backlinks };
  };
  table["notes/create"] = (args) => {
    const input = asRec(args["input"]);
    const title = asStr(input["title"]) || "未命名笔记";
    const contentMd = asStr(input["contentMd"]);
    const note = {
      id: nextId("n"),
      title,
      contentMd,
      folderId: typeof input["folderId"] === "string" ? input["folderId"] : null,
      tags: asArr(input["tags"]),
      pinned: asBool(input["pinned"]),
      favorite: asBool(input["favorite"]),
      links: [],
      createdAt: T0,
      updatedAt: T0,
      deletedAt: null,
      excerpt: contentMd.slice(0, 60),
      size: contentMd.length,
    };
    notesStore.notes.unshift(note);
    return { note };
  };
  table["notes/update"] = (args) => {
    const id = asStr(args["id"]);
    const patch = asRec(args["patch"]);
    const idx = notesStore.notes.findIndex((n) => n["id"] === id);
    if (idx < 0) {
      const created = {
        id,
        title: "未命名笔记",
        contentMd: "",
        folderId: null,
        tags: [],
        pinned: false,
        favorite: false,
        links: [],
        createdAt: T0,
        updatedAt: T0,
        deletedAt: null,
        excerpt: "",
        size: 0,
      };
      notesStore.notes.unshift(created);
      return { note: { ...created, ...patch }, revisionId: null };
    }
    const prev = notesStore.notes[idx] ?? {};
    const next = { ...prev, ...patch, updatedAt: T0 };
    notesStore.notes[idx] = next;
    return { note: next, revisionId: nextId("rev") };
  };
  table["notes/delete"] = (args) => {
    const id = asStr(args["id"]);
    const permanent = asBool(args["permanent"]);
    const idx = notesStore.notes.findIndex((n) => n["id"] === id);
    if (idx < 0) return { deleted: false, permanent, alreadyDeleted: true };
    if (permanent) notesStore.notes.splice(idx, 1);
    else notesStore.notes[idx] = { ...(notesStore.notes[idx] ?? {}), deletedAt: T0 };
    return { deleted: true, permanent, alreadyDeleted: false };
  };
  table["notes/append"] = (args) => {
    const noteId = asStr(args["noteId"]);
    const text = asStr(args["text"]);
    const options = asRec(args["options"]);
    let note = notesStore.notes.find((n) => n["id"] === noteId);
    let created = false;
    if (note === undefined) {
      note = {
        id: nextId("n"),
        title: asStr(options["title"]) || "未命名笔记",
        contentMd: text,
        folderId: null,
        tags: [],
        pinned: false,
        favorite: false,
        links: [],
        createdAt: T0,
        updatedAt: T0,
        deletedAt: null,
        excerpt: text.slice(0, 60),
        size: text.length,
      };
      notesStore.notes.unshift(note);
      created = true;
    } else {
      const content = `${asStr(note["contentMd"])}\n${text}`;
      note = {
        ...note,
        contentMd: content,
        excerpt: content.slice(0, 60),
        size: content.length,
        updatedAt: T0,
      };
      const idx = notesStore.notes.indexOf(notesStore.notes.find((n) => n["id"] === noteId) ?? {});
      if (idx >= 0) notesStore.notes[idx] = note;
    }
    return { note, created, appended: !created, revisionId: created ? null : nextId("rev") };
  };
  table["notes/search"] = (args) => {
    const query = asStr(args["query"]).toLowerCase();
    const results = notesStore.notes
      .filter((n) => asStr(n["deletedAt"]) === "")
      .filter(
        (n) =>
          query === "" ||
          `${asStr(n["title"])} ${asStr(n["contentMd"])}`.toLowerCase().includes(query)
      )
      .map((n) => ({
        id: n["id"],
        title: n["title"],
        folderId: n["folderId"],
        tags: n["tags"],
        pinned: n["pinned"],
        updatedAt: n["updatedAt"],
        score: 1,
        snippet: asStr(n["excerpt"]),
      }));
    return { query: asStr(args["query"]), results, total: results.length, tookMs: 1 };
  };
  table["notes/backlinks"] = (args) => {
    const id = asStr(args["id"]);
    const note = notesStore.notes.find((n) => n["id"] === id);
    return { id, title: asStr(note?.["title"]), links: [], backlinks: [] };
  };
  table["notes/export"] = () => ({
    files: notesStore.notes.map((n, i) => ({
      path: `${String(i + 1).padStart(2, "0")}-${asStr(n["title"], "note")}.md`,
      content: asStr(n["contentMd"]),
    })),
    count: notesStore.notes.length,
  });
  table["notes/import"] = (args) => {
    const files = asArr(asRec(args["input"])["files"]);
    const imported = files.map((f) => {
      const file = asRec(f);
      const name = asStr(file["name"]) || asStr(file["path"]).split(/[\\/]/).pop() || "导入笔记";
      const note = {
        id: nextId("n"),
        title: name.replace(/\.md$/i, ""),
        contentMd: asStr(file["content"]),
        folderId: null,
        tags: [],
        pinned: false,
        favorite: false,
        links: [],
        createdAt: T0,
        updatedAt: T0,
        deletedAt: null,
        excerpt: asStr(file["content"]).slice(0, 60),
        size: asStr(file["content"]).length,
      };
      notesStore.notes.unshift(note);
      return note;
    });
    return {
      imported: imported.length,
      updated: 0,
      skipped: 0,
      foldersCreated: 0,
      notes: imported,
    };
  };
  table["notes/revisions"] = (args) => {
    const noteId = asStr(args["noteId"]);
    const revisions = seeded
      ? [
          {
            id: "rev-1",
            noteId,
            title: asStr(notesStore.notes.find((n) => n["id"] === noteId)?.["title"]),
            createdAt: T0,
            reason: "edit",
            size: 32,
          },
        ]
      : [];
    return { noteId, revisions, total: revisions.length };
  };
  table["notes/restore"] = (args) => {
    const noteId = asStr(args["noteId"]);
    const revisionId = asStr(args["revisionId"]);
    const note = notesStore.notes.find((n) => n["id"] === noteId) ?? {
      id: noteId,
      title: "未命名笔记",
      contentMd: "",
      folderId: null,
      tags: [],
      pinned: false,
      favorite: false,
      links: [],
      createdAt: T0,
      updatedAt: T0,
      deletedAt: null,
      excerpt: "",
      size: 0,
    };
    return { note, revisionId: nextId("rev"), restoredFrom: revisionId };
  };
  table["notes/aiAction"] = (args) => {
    const request = asRec(args["request"]);
    return {
      action: asStr(request["action"]),
      text: "AI 示例结果",
      applied: false,
      route: { provider: "mock", model: "mock-model" },
      note: null,
      revisionId: null,
      todos: [],
    };
  };
  table["notes/listFolders"] = () => ({ folders: notesStore.folders });
  table["notes/createFolder"] = (args) => {
    const input = asRec(args["input"]);
    const folder = {
      id: nextId("f"),
      name: asStr(input["name"]) || "新文件夹",
      parentId: typeof input["parentId"] === "string" ? input["parentId"] : null,
      order: asNum(input["order"]),
      createdAt: T0,
      updatedAt: T0,
    };
    notesStore.folders.push(folder);
    return { folder };
  };
  table["notes/updateFolder"] = (args) => {
    const id = asStr(args["id"]);
    const patch = asRec(args["patch"]);
    const idx = notesStore.folders.findIndex((f) => f["id"] === id);
    if (idx >= 0)
      notesStore.folders[idx] = { ...(notesStore.folders[idx] ?? {}), ...patch, updatedAt: T0 };
    return {
      folder: notesStore.folders[idx] ?? {
        id,
        name: asStr(patch["name"]),
        parentId: null,
        order: 0,
        createdAt: T0,
        updatedAt: T0,
      },
    };
  };
  table["notes/deleteFolder"] = () => ({
    deleted: true,
    deletedFolders: 1,
    movedNotes: 0,
    deletedNotes: 0,
  });
  table["notes/dailyNote"] = (args) => {
    const date = asStr(args["date"]) || "2026-10-31";
    const existing = notesStore.notes.find((n) => n["title"] === date);
    if (existing !== undefined) return { note: existing, created: false };
    const note = {
      id: nextId("n"),
      title: date,
      contentMd: `# ${date}\n\n`,
      folderId: null,
      tags: ["每日"],
      pinned: false,
      favorite: false,
      links: [],
      createdAt: T0,
      updatedAt: T0,
      deletedAt: null,
      excerpt: "",
      size: 10,
    };
    notesStore.notes.unshift(note);
    return { note, created: true };
  };
  table["notes/getSettings"] = () => ({
    dailyTemplate: "# {{date}}\n\n",
    autoSaveMs: 800,
    welcomeSeeded: true,
  });
  table["notes/setGlobal"] = (args) => ({
    dailyTemplate: asStr(asRec(args["patch"])["dailyTemplate"], "# {{date}}\n\n"),
    autoSaveMs: asNum(asRec(args["patch"])["autoSaveMs"], 800),
    welcomeSeeded: true,
  });
  table["notes/stats"] = () => ({
    notes: notesStore.notes.length,
    deleted: notesStore.notes.filter((n) => n["deletedAt"] !== null).length,
    folders: notesStore.folders.length,
    revisions: seeded ? 1 : 0,
    bytes: notesStore.notes.reduce((sum, n) => sum + asNum(n["size"]), 0),
    tags: seeded
      ? [
          { tag: "示例", count: 1 },
          { tag: "工作", count: 1 },
        ]
      : [],
    indexed: true,
    indexSize: notesStore.notes.length,
  });

  // ── my-chat：todo ──────────────────────────────────────────────────────────
  table["todo/list"] = () => ({ tasks: todoStore.tasks, total: todoStore.tasks.length });
  table["todo/get"] = (args) => ({
    task: todoStore.tasks.find((t) => t["id"] === asStr(args["id"])) ?? null,
  });
  table["todo/create"] = (args) => {
    const input = asRec(args["input"]);
    const task = {
      id: nextId("t"),
      title: asStr(input["title"]) || "新任务",
      notesMd: asStr(input["notesMd"]),
      checklist: asArr(input["checklist"]),
      dueAt: typeof input["dueAt"] === "string" ? input["dueAt"] : null,
      tz: "UTC",
      remindBeforeMin: null,
      rrule: typeof input["rrule"] === "string" ? input["rrule"] : null,
      priority: asNum(input["priority"]),
      status: asStr(input["status"], "todo") || "todo",
      tags: asArr(input["tags"]),
      projectId: typeof input["projectId"] === "string" ? input["projectId"] : null,
      links: {},
      ai: null,
      createdAt: T0,
      updatedAt: T0,
      completedAt: null,
      order: todoStore.tasks.length + 1,
    };
    todoStore.tasks.push(task);
    return { task };
  };
  const patchTask = (
    args: JsonObject,
    extra: Record<string, unknown> = {}
  ): Record<string, unknown> => {
    const id = asStr(args["id"]);
    const patch = asRec(args["patch"]);
    const idx = todoStore.tasks.findIndex((t) => t["id"] === id);
    if (idx < 0) {
      const created = {
        id: id || nextId("t"),
        title: asStr(patch["title"]) || "新任务",
        notesMd: "",
        checklist: [],
        dueAt: null,
        tz: "UTC",
        remindBeforeMin: null,
        rrule: null,
        priority: 0,
        status: "todo",
        tags: [],
        projectId: null,
        links: {},
        ai: null,
        createdAt: T0,
        updatedAt: T0,
        completedAt: null,
        order: 1,
        ...patch,
        ...extra,
      };
      todoStore.tasks.push(created);
      return created;
    }
    const next = { ...(todoStore.tasks[idx] ?? {}), ...patch, ...extra, updatedAt: T0 };
    todoStore.tasks[idx] = next;
    return next;
  };
  table["todo/update"] = (args) => ({ task: patchTask(args) });
  table["todo/complete"] = (args) => ({
    task: patchTask(args, { status: "done", completedAt: T0 }),
    nextTask: null,
    alreadyDone: false,
  });
  table["todo/reopen"] = (args) => ({
    task: patchTask(args, { status: "todo", completedAt: null }),
  });
  table["todo/delete"] = (args) => {
    const id = asStr(args["id"]);
    const before = todoStore.tasks.length;
    todoStore.tasks = todoStore.tasks.filter((t) => t["id"] !== id);
    return { deleted: todoStore.tasks.length < before };
  };
  table["todo/move"] = (args) => ({ task: patchTask(args) });
  table["todo/reschedule"] = (args) => ({ task: patchTask(args) });
  table["todo/setAi"] = (args) => {
    const ai = args["ai"];
    return { task: patchTask(args, { ai: typeof ai === "object" && ai !== null ? ai : null }) };
  };
  table["todo/armAi"] = (args) => {
    const task = patchTask(args);
    const ai = { ...(asRec(task["ai"]) as Record<string, unknown>), scheduleId: "sched-ai-1" };
    const next = { ...task, ai };
    const idx = todoStore.tasks.findIndex((t) => t["id"] === task["id"]);
    if (idx >= 0) todoStore.tasks[idx] = next;
    return { task: next, ok: true, scheduleId: "sched-ai-1", error: null };
  };
  table["todo/runAiNow"] = (args) => {
    const task = patchTask(args);
    return {
      ok: true,
      task,
      run: {
        at: T0,
        scheduleId: "sched-ai-1",
        ok: true,
        conversationId: DEFAULT_SESSION_ID,
        code: null,
      },
      scheduleId: "sched-ai-1",
      error: null,
    };
  };
  table["todo/aiRuns"] = (args) => {
    const task = todoStore.tasks.find((t) => t["id"] === asStr(args["id"])) ?? null;
    return {
      task,
      available: true,
      scheduleId: null,
      runs: [],
      schedule: null,
      deliveries: [],
      nextAt: null,
    };
  };
  table["todo/listProjects"] = () => ({ projects: todoStore.projects });
  table["todo/createProject"] = (args) => {
    const input = asRec(args["input"]);
    const project = {
      id: nextId("p"),
      name: asStr(input["name"]) || "新项目",
      color: typeof input["color"] === "string" ? input["color"] : null,
      order: todoStore.projects.length,
      createdAt: T0,
      updatedAt: T0,
    };
    todoStore.projects.push(project);
    return { project };
  };
  table["todo/deleteProject"] = (args) => {
    const id = asStr(args["id"]);
    const before = todoStore.projects.length;
    todoStore.projects = todoStore.projects.filter((p) => p["id"] !== id);
    return { deleted: todoStore.projects.length < before };
  };

  // ── my-chat：workflows ─────────────────────────────────────────────────────
  table["workflows/list"] = () => ({
    workflows: wfStore.workflows,
    total: wfStore.workflows.length,
  });
  table["workflows/get"] = (args) => ({
    workflow: wfStore.workflows.find((w) => w["id"] === asStr(args["id"])) ?? null,
  });
  table["workflows/update"] = (args) => {
    const id = asStr(args["id"]);
    const patch = asRec(args["patch"]);
    const idx = wfStore.workflows.findIndex((w) => w["id"] === id);
    if (idx >= 0)
      wfStore.workflows[idx] = { ...(wfStore.workflows[idx] ?? {}), ...patch, updatedAt: T0_MS };
    return {
      workflow: wfStore.workflows[idx] ?? {
        id,
        name: asStr(patch["name"], id),
        enabled: true,
        steps: [],
      },
    };
  };
  table["workflows/setEnabled"] = (args) => {
    const id = asStr(args["id"]);
    const enabled = asBool(args["enabled"]);
    const idx = wfStore.workflows.findIndex((w) => w["id"] === id);
    if (idx >= 0)
      wfStore.workflows[idx] = { ...(wfStore.workflows[idx] ?? {}), enabled, updatedAt: T0_MS };
    return { workflow: wfStore.workflows[idx] ?? { id, enabled } };
  };
  table["workflows/run"] = (args) => {
    const id = asStr(args["id"]);
    const wf = wfStore.workflows.find((w) => w["id"] === id);
    const run = {
      id: nextId("run"),
      workflowId: id,
      workflowName: asStr(wf?.["name"], id),
      trigger: { kind: "manual", at: T0_MS },
      status: "success",
      startedAt: T0_MS,
      finishedAt: T0_MS,
      steps: asArr(wf?.["steps"]).map((s, i) => ({
        stepId: asStr(asRec(s)["id"], `step-${i + 1}`),
        status: "success",
        output: "ok",
        error: "",
        startedAt: T0_MS,
        finishedAt: T0_MS,
        sessionId: null,
      })),
    };
    wfStore.runs.unshift(run);
    return run;
  };
  table["workflows/cancel"] = () => ({ canceled: true });
  table["workflows/runs"] = (args) => {
    const workflowId = asStr(args["workflowId"]);
    const runs = wfStore.runs.filter((r) => workflowId === "" || r["workflowId"] === workflowId);
    return { runs, total: runs.length };
  };
  table["workflows/clearRuns"] = (args) => {
    const workflowId = asStr(args["workflowId"]);
    const before = wfStore.runs.length;
    wfStore.runs = wfStore.runs.filter((r) => r["workflowId"] !== workflowId);
    return { cleared: before - wfStore.runs.length };
  };

  // ── my-chat：rss ───────────────────────────────────────────────────────────
  table["rss/listFeeds"] = () => ({ feeds: rssStore.feeds, total: rssStore.feeds.length });
  table["rss/stats"] = () => {
    const items = rssStore.items;
    return {
      feeds: rssStore.feeds.length,
      enabledFeeds: rssStore.feeds.filter((f) => f["enabled"] !== false).length,
      items: items.length,
      unread: items.filter((i) => i["read"] !== true).length,
      starred: items.filter((i) => i["starred"] === true).length,
      readLater: items.filter((i) => i["readLater"] === true).length,
      digests: rssStore.digests.length,
      labels: seeded ? [{ label: "示例", count: 1 }] : [],
      retention: { maxItemsPerFeed: 500, maxAgeDays: 90 },
      lastRefreshAt: seeded ? T0 : null,
    };
  };
  table["rss/listItems"] = (args) => {
    const options = asRec(args["options"]);
    const filter = asStr(options["filter"], "all") || "all";
    let items = rssStore.items;
    if (filter === "unread") items = items.filter((i) => i["read"] !== true);
    else if (filter === "starred") items = items.filter((i) => i["starred"] === true);
    else if (filter === "readLater") items = items.filter((i) => i["readLater"] === true);
    return {
      items,
      total: items.length,
      unread: rssStore.items.filter((i) => i["read"] !== true).length,
      limit: 50,
      offset: 0,
      hasMore: false,
      filter,
    };
  };
  table["rss/getItem"] = (args) => {
    const id = asStr(args["id"]);
    const item = rssStore.items.find((i) => i["id"] === id) ?? null;
    const feed =
      item !== null ? (rssStore.feeds.find((f) => f["id"] === item["feedId"]) ?? null) : null;
    return { item, feed, extracted: false, extractError: null };
  };
  table["rss/markRead"] = (args) => {
    const ids = asArr(args["ids"]).filter((x): x is string => typeof x === "string");
    const read = asBool(args["read"], true);
    let updated = 0;
    for (const item of rssStore.items) {
      if (ids.includes(asStr(item["id"])) || ids.length === 0) {
        item["read"] = read;
        updated += 1;
      }
    }
    return { updated, read };
  };
  table["rss/markAllRead"] = (args) => {
    const feedId = asStr(args["feedId"]);
    let updated = 0;
    for (const item of rssStore.items) {
      if (feedId === "" || item["feedId"] === feedId) {
        item["read"] = true;
        updated += 1;
      }
    }
    return { updated };
  };
  table["rss/toggleStar"] = (args) => {
    const item = rssStore.items.find((i) => i["id"] === asStr(args["id"]));
    if (item !== undefined) item["starred"] = item["starred"] !== true;
    return { id: asStr(args["id"]), starred: item?.["starred"] === true };
  };
  table["rss/toggleReadLater"] = (args) => {
    const item = rssStore.items.find((i) => i["id"] === asStr(args["id"]));
    if (item !== undefined) item["readLater"] = item["readLater"] !== true;
    return { id: asStr(args["id"]), readLater: item?.["readLater"] === true };
  };
  table["rss/setLabels"] = (args) => {
    const item = rssStore.items.find((i) => i["id"] === asStr(args["id"]));
    const labels = asArr(args["labels"]).filter((x): x is string => typeof x === "string");
    if (item !== undefined) item["labels"] = labels;
    return { id: asStr(args["id"]), labels };
  };
  table["rss/addFeed"] = (args) => {
    const input = asRec(args["input"]);
    const url = asStr(input["url"]);
    const existing = rssStore.feeds.find((f) => f["url"] === url);
    const feed = existing ?? {
      id: nextId("feed"),
      url,
      title: url || "新订阅",
      siteUrl: null,
      iconUrl: null,
      description: "",
      fetchIntervalMin: 30,
      enabled: true,
      lastFetchedAt: null,
      lastAttemptAt: null,
      lastError: null,
      lastStatus: null,
      createdAt: T0,
      updatedAt: T0,
      unreadCount: 0,
      itemCount: 0,
    };
    if (existing === undefined) rssStore.feeds.push(feed);
    return {
      feed,
      created: existing === undefined,
      existed: existing !== undefined,
      fetched: { okCount: 1, failCount: 0, added: 0, results: [] },
    };
  };
  table["rss/removeFeed"] = (args) => {
    const id = asStr(args["id"]);
    const before = rssStore.feeds.length;
    rssStore.feeds = rssStore.feeds.filter((f) => f["id"] !== id);
    return { deleted: rssStore.feeds.length < before, removedItems: 0 };
  };
  table["rss/refresh"] = () => ({
    results: rssStore.feeds.map((f) => ({
      feedId: f["id"],
      title: f["title"],
      ok: true,
      added: 0,
      error: null,
      status: 200,
    })),
    fetchedAt: T0,
    refreshed: rssStore.feeds.length,
    added: 0,
    okCount: rssStore.feeds.length,
    failCount: 0,
  });
  table["rss/digest"] = () => {
    const digest = {
      id: nextId("digest"),
      title: "今日摘要",
      createdAt: T0,
      itemCount: rssStore.items.length,
    };
    rssStore.digests.unshift(digest);
    return { digest, markdown: "## 今日摘要\n\n- 示例条目", aiUsed: false, aiError: null };
  };
  table["rss/digestList"] = () => ({ digests: rssStore.digests, total: rssStore.digests.length });
  table["rss/getDigest"] = () => ({
    digest: {
      ...(rssStore.digests[0] ?? { id: "digest-1", title: "今日摘要", createdAt: T0 }),
      markdown: "## 今日摘要\n\n- 示例条目",
    },
  });
  table["rss/deleteDigest"] = () => ({ deleted: true });
  table["rss/importOpml"] = () => ({ parsed: 1, added: 1, skipped: 0, invalid: 0 });
  table["rss/exportOpml"] = () => ({
    xml: '<opml version="2.0"><body/></opml>',
    count: rssStore.feeds.length,
  });

  // ── my-chat：music ─────────────────────────────────────────────────────────
  table["music/listLibraryRoots"] = () => musicStore.roots;
  table["music/scanFolder"] = (args) => {
    const folder = asStr(args["folder"]);
    if (folder !== "" && !musicStore.roots.includes(folder)) musicStore.roots.push(folder);
    let added = 0;
    if (musicStore.tracks.length === 0 && folder !== "") {
      musicStore.tracks.push({
        id: nextId("tr"),
        path: `${folder}/demo.mp3`,
        title: "新扫描歌曲",
        artist: "未知艺人",
        album: "未知专辑",
        albumArtist: null,
        trackNo: 1,
        year: null,
        genre: null,
        durationMs: 180000,
        coverPath: null,
        lyricsPath: null,
        addedAt: T0,
        missing: false,
      });
      added = 1;
    }
    return {
      folder,
      total: added,
      added,
      updated: 0,
      unchanged: 0,
      missing: 0,
      skipped: 0,
      errors: [],
      durationMs: 1,
      scannedAt: T0,
    };
  };
  table["music/scanStatus"] = () => ({
    running: false,
    folder: "",
    phase: "idle",
    processed: 0,
    total: 0,
  });
  table["music/removeFolder"] = (args) => {
    const folder = asStr(args["folder"]);
    musicStore.roots = musicStore.roots.filter((r) => r !== folder);
    return { removed: true };
  };
  table["music/listTracks"] = () => musicStore.tracks;
  table["music/getTrack"] = (args) =>
    musicStore.tracks.find((t) => t["id"] === asStr(args["id"])) ?? null;
  table["music/listAlbums"] = () => musicStore.albums;
  table["music/listArtists"] = () => musicStore.artists;
  table["music/getAlbum"] = (args) => {
    const album = asRec(args["album"]);
    const name = asStr(args["albumName"]) || asStr(album["name"]);
    const tracks = musicStore.tracks.filter((t) => asStr(t["album"]) === name);
    return {
      name,
      artist: tracks[0]?.["artist"] ?? null,
      tracks,
      durationMs: tracks.reduce((s, t) => s + asNum(t["durationMs"]), 0),
    };
  };
  table["music/getLyrics"] = (args) => ({
    trackId: asStr(args["trackId"]),
    lyricsPath: null,
    text: null,
    source: null,
  });
  table["music/listPlaylists"] = () => musicStore.playlists;
  table["music/getPlaylist"] = (args) =>
    musicStore.playlists.find((p) => p["id"] === asStr(args["id"])) ?? null;
  table["music/createPlaylist"] = (args) => {
    const playlist = {
      id: nextId("pl"),
      name: asStr(args["name"]) || "新列表",
      trackIds: [],
      createdAt: T0,
      updatedAt: T0,
    };
    musicStore.playlists.push(playlist);
    return playlist;
  };
  table["music/updatePlaylist"] = (args) => {
    const id = asStr(args["id"]);
    const patch = asRec(args["patch"]);
    const idx = musicStore.playlists.findIndex((p) => p["id"] === id);
    if (idx >= 0)
      musicStore.playlists[idx] = { ...(musicStore.playlists[idx] ?? {}), ...patch, updatedAt: T0 };
    return (
      musicStore.playlists[idx] ?? { id, name: "列表", trackIds: [], createdAt: T0, updatedAt: T0 }
    );
  };
  table["music/deletePlaylist"] = (args) => {
    const id = asStr(args["id"]);
    musicStore.playlists = musicStore.playlists.filter((p) => p["id"] !== id);
    return { id, deleted: true };
  };
  table["music/addPlaylistTracks"] = (args) => {
    const id = asStr(args["id"]);
    const trackIds = asArr(args["trackIds"]).filter((x): x is string => typeof x === "string");
    const idx = musicStore.playlists.findIndex((p) => p["id"] === id);
    if (idx >= 0) {
      const cur = asArr(musicStore.playlists[idx]?.["trackIds"]).filter(
        (x): x is string => typeof x === "string"
      );
      musicStore.playlists[idx] = {
        ...(musicStore.playlists[idx] ?? {}),
        trackIds: [...new Set([...cur, ...trackIds])],
        updatedAt: T0,
      };
    }
    return (
      musicStore.playlists[idx] ?? { id, name: "列表", trackIds, createdAt: T0, updatedAt: T0 }
    );
  };
  table["music/removePlaylistTracks"] = (args) => {
    const id = asStr(args["id"]);
    const trackIds = asArr(args["trackIds"]).filter((x): x is string => typeof x === "string");
    const idx = musicStore.playlists.findIndex((p) => p["id"] === id);
    if (idx >= 0) {
      const cur = asArr(musicStore.playlists[idx]?.["trackIds"]).filter(
        (x): x is string => typeof x === "string"
      );
      musicStore.playlists[idx] = {
        ...(musicStore.playlists[idx] ?? {}),
        trackIds: cur.filter((t) => !trackIds.includes(t)),
        updatedAt: T0,
      };
    }
    return (
      musicStore.playlists[idx] ?? { id, name: "列表", trackIds: [], createdAt: T0, updatedAt: T0 }
    );
  };
  table["music/subscribePodcast"] = (args) => {
    const show = {
      id: nextId("show"),
      feedUrl: asStr(args["feedUrl"]),
      title: asStr(args["feedUrl"]) || "新播客",
      author: null,
      imageUrl: null,
      description: null,
      lastFetchedAt: T0,
    };
    musicStore.shows.push(show);
    return { show, created: true, episodesAdded: 0 };
  };
  table["music/refreshPodcast"] = (args) => {
    const show = musicStore.shows.find((s) => s["id"] === asStr(args["showId"])) ?? {
      id: asStr(args["showId"]),
      feedUrl: "",
      title: "播客",
      lastFetchedAt: T0,
    };
    return { show, added: 0, updated: 0, total: 0 };
  };
  table["music/listShows"] = () => musicStore.shows;
  table["music/listEpisodes"] = () => musicStore.episodes;
  table["music/getEpisode"] = (args) =>
    musicStore.episodes.find((e) => e["id"] === asStr(args["id"])) ?? null;
  table["music/downloadEpisode"] = () => ({ downloadedPath: "media/podcasts/ep-1.mp3" });
  table["music/deleteEpisodeDownload"] = () => ({ removed: true });
  table["music/markEpisodePlayed"] = (args) => ({
    id: asStr(args["episodeId"]),
    played: asBool(args["played"]),
  });
  table["music/saveEpisodeProgress"] = () => ({ saved: true });
  table["music/unsubscribePodcast"] = (args) => ({
    showId: asStr(args["showId"]),
    removed: true,
    removedEpisodes: 0,
    removedFiles: 0,
  });
  table["music/getPlayerState"] = () => musicStore.playerState;
  table["music/setPlayerState"] = (args) => {
    musicStore.playerState = { ...musicStore.playerState, ...asRec(args["state"]) };
    return musicStore.playerState;
  };

  // ── my-chat：video ─────────────────────────────────────────────────────────
  table["video/listLibraryRoots"] = () => (seeded ? ["C:/mock/videos"] : []);
  table["video/scan"] = (args) => ({
    folder: asStr(args["folder"]),
    total: 0,
    added: 0,
    updated: 0,
    unchanged: 0,
    missing: 0,
    skipped: 0,
    probed: 0,
    degraded: 0,
    errors: [],
    durationMs: 1,
    scannedAt: T0,
  });
  table["video/add"] = (args) => {
    const filePath = asStr(args["filePath"]);
    const item = {
      ...(videoStore.items[0] ?? {}),
      id: nextId("v"),
      path: filePath,
      title: filePath.split(/[\\/]/).pop() ?? filePath,
    };
    videoStore.items.push(item);
    return { path: filePath, added: true, updated: false, item };
  };
  table["video/remove"] = (args) => {
    const id = asStr(args["id"]);
    videoStore.items = videoStore.items.filter((v) => v["id"] !== id);
    return { id, removed: true };
  };
  table["video/removeFolder"] = () => ({ removed: true });
  table["video/get"] = (args) =>
    videoStore.items.find((v) => v["id"] === asStr(args["id"])) ?? null;
  table["video/list"] = () => videoStore.items;
  table["video/update"] = (args) => {
    const id = asStr(args["id"]);
    const patch = asRec(args["patch"]);
    const idx = videoStore.items.findIndex((v) => v["id"] === id);
    if (idx >= 0) videoStore.items[idx] = { ...(videoStore.items[idx] ?? {}), ...patch };
    return videoStore.items[idx] ?? { ...(videoStore.items[0] ?? {}), id, ...patch };
  };
  table["video/probe"] = (args) => {
    const item = videoStore.items.find((v) => v["id"] === asStr(args["id"])) ??
      videoStore.items[0] ?? { id: asStr(args["id"]), path: "", title: "" };
    return { available: true, probed: true, error: null, item };
  };
  table["video/updateProgress"] = (args) => {
    const id = asStr(args["id"]);
    const idx = videoStore.items.findIndex((v) => v["id"] === id);
    if (idx >= 0)
      videoStore.items[idx] = {
        ...(videoStore.items[idx] ?? {}),
        lastPositionMs: asNum(args["positionMs"]),
      };
    return videoStore.items[idx] ?? { id, lastPositionMs: asNum(args["positionMs"]) };
  };
  table["video/markWatched"] = (args) => {
    const id = asStr(args["id"]);
    const idx = videoStore.items.findIndex((v) => v["id"] === id);
    if (idx >= 0)
      videoStore.items[idx] = {
        ...(videoStore.items[idx] ?? {}),
        watched: asBool(args["watched"]),
      };
    return videoStore.items[idx] ?? { id, watched: asBool(args["watched"]) };
  };
  table["video/saveThumb"] = (args) => {
    const id = asStr(args["id"]);
    const idx = videoStore.items.findIndex((v) => v["id"] === id);
    if (idx >= 0)
      videoStore.items[idx] = {
        ...(videoStore.items[idx] ?? {}),
        thumbPath: `media/video/thumbs/${id}.jpg`,
      };
    return videoStore.items[idx] ?? { id, thumbPath: null };
  };
  table["video/registerSubtitles"] = () => ({ subtitles: [] });
  table["video/listSubtitles"] = () => [];
  table["video/getSubtitle"] = (args) => ({
    id: asStr(args["id"]),
    name: asStr(args["name"]),
    format: "vtt",
    text: "WEBVTT\n",
  });
  table["video/listPlaylists"] = () => videoStore.playlists;
  table["video/getPlaylist"] = (args) =>
    videoStore.playlists.find((p) => p["id"] === asStr(args["id"])) ?? null;
  table["video/createPlaylist"] = (args) => {
    const playlist = {
      id: nextId("vpl"),
      name: asStr(args["name"]) || "新片单",
      itemIds: [],
      createdAt: T0,
      updatedAt: T0,
    };
    videoStore.playlists.push(playlist);
    return playlist;
  };
  table["video/updatePlaylist"] = (args) => {
    const id = asStr(args["id"]);
    const patch = asRec(args["patch"]);
    const idx = videoStore.playlists.findIndex((p) => p["id"] === id);
    if (idx >= 0)
      videoStore.playlists[idx] = { ...(videoStore.playlists[idx] ?? {}), ...patch, updatedAt: T0 };
    return (
      videoStore.playlists[idx] ?? { id, name: "片单", itemIds: [], createdAt: T0, updatedAt: T0 }
    );
  };
  table["video/deletePlaylist"] = (args) => {
    const id = asStr(args["id"]);
    videoStore.playlists = videoStore.playlists.filter((p) => p["id"] !== id);
    return { id, deleted: true };
  };
  table["video/addPlaylistItems"] = (args) => {
    const id = asStr(args["id"]);
    const itemIds = asArr(args["itemIds"]).filter((x): x is string => typeof x === "string");
    const idx = videoStore.playlists.findIndex((p) => p["id"] === id);
    if (idx >= 0) {
      const cur = asArr(videoStore.playlists[idx]?.["itemIds"]).filter(
        (x): x is string => typeof x === "string"
      );
      videoStore.playlists[idx] = {
        ...(videoStore.playlists[idx] ?? {}),
        itemIds: [...new Set([...cur, ...itemIds])],
        updatedAt: T0,
      };
    }
    return videoStore.playlists[idx] ?? { id, name: "片单", itemIds, createdAt: T0, updatedAt: T0 };
  };
  table["video/removePlaylistItems"] = (args) => {
    const id = asStr(args["id"]);
    const itemIds = asArr(args["itemIds"]).filter((x): x is string => typeof x === "string");
    const idx = videoStore.playlists.findIndex((p) => p["id"] === id);
    if (idx >= 0) {
      const cur = asArr(videoStore.playlists[idx]?.["itemIds"]).filter(
        (x): x is string => typeof x === "string"
      );
      videoStore.playlists[idx] = {
        ...(videoStore.playlists[idx] ?? {}),
        itemIds: cur.filter((t) => !itemIds.includes(t)),
        updatedAt: T0,
      };
    }
    return (
      videoStore.playlists[idx] ?? { id, name: "片单", itemIds: [], createdAt: T0, updatedAt: T0 }
    );
  };

  // ── my-chat：gallery ───────────────────────────────────────────────────────
  const galleryList = () => ({
    items: galleryStore.assets,
    total: galleryStore.assets.length,
    offset: 0,
    limit: 100,
  });
  table["gallery/list"] = galleryList;
  table["gallery/query"] = galleryList;
  table["gallery/get"] = (args) =>
    galleryStore.assets.find((a) => a["id"] === asStr(args["id"])) ?? null;
  table["gallery/update"] = (args) => {
    const id = asStr(args["id"]);
    const patch = asRec(args["patch"]);
    const idx = galleryStore.assets.findIndex((a) => a["id"] === id);
    if (idx >= 0) galleryStore.assets[idx] = { ...(galleryStore.assets[idx] ?? {}), ...patch };
    return galleryStore.assets[idx] ?? { ...(galleryStore.assets[0] ?? { id }), ...patch, id };
  };
  table["gallery/setFavorite"] = (args) => {
    const id = asStr(args["id"]);
    const idx = galleryStore.assets.findIndex((a) => a["id"] === id);
    if (idx >= 0)
      galleryStore.assets[idx] = {
        ...(galleryStore.assets[idx] ?? {}),
        favorite: asBool(args["favorite"]),
      };
    return { updated: idx >= 0 ? 1 : 0, ids: [id] };
  };
  table["gallery/addTags"] = (args) => {
    const ids = asArr(args["ids"]).filter((x): x is string => typeof x === "string");
    const tags = asArr(args["tags"]).filter((x): x is string => typeof x === "string");
    for (const a of galleryStore.assets) {
      if (ids.includes(asStr(a["id"]))) {
        a["tags"] = [
          ...new Set([
            ...asArr(a["tags"]).filter((x): x is string => typeof x === "string"),
            ...tags,
          ]),
        ];
      }
    }
    return { updated: ids.length, ids };
  };
  table["gallery/removeTags"] = (args) => {
    const ids = asArr(args["ids"]).filter((x): x is string => typeof x === "string");
    const tags = asArr(args["tags"]).filter((x): x is string => typeof x === "string");
    for (const a of galleryStore.assets) {
      if (ids.includes(asStr(a["id"]))) {
        a["tags"] = asArr(a["tags"]).filter((x) => !tags.includes(asStr(x)));
      }
    }
    return { updated: ids.length, ids };
  };
  table["gallery/listTags"] = () => galleryStore.tags;
  table["gallery/listAlbums"] = () => galleryStore.albums;
  table["gallery/createAlbum"] = (args) => {
    const album = {
      id: nextId("al"),
      name: asStr(args["name"]) || "新相册",
      coverAssetId: null,
      order: galleryStore.albums.length,
      createdAt: T0,
      count: 0,
    };
    galleryStore.albums.push(album);
    return album;
  };
  table["gallery/renameAlbum"] = (args) => {
    const id = asStr(args["id"]);
    const idx = galleryStore.albums.findIndex((a) => a["id"] === id);
    if (idx >= 0)
      galleryStore.albums[idx] = { ...(galleryStore.albums[idx] ?? {}), name: asStr(args["name"]) };
    return (
      galleryStore.albums[idx] ?? {
        id,
        name: asStr(args["name"]),
        coverAssetId: null,
        order: 0,
        createdAt: T0,
        count: 0,
      }
    );
  };
  table["gallery/deleteAlbum"] = (args) => {
    const id = asStr(args["id"]);
    galleryStore.albums = galleryStore.albums.filter((a) => a["id"] !== id);
    return { deleted: true, id };
  };
  table["gallery/addToAlbum"] = (args) => {
    const albumId = asStr(args["albumId"]);
    const assetIds = asArr(args["assetIds"]).filter((x): x is string => typeof x === "string");
    for (const a of galleryStore.assets) {
      if (assetIds.includes(asStr(a["id"])))
        a["albums"] = [
          ...new Set([
            ...asArr(a["albums"]).filter((x): x is string => typeof x === "string"),
            albumId,
          ]),
        ];
    }
    return { updated: assetIds.length, ids: assetIds };
  };
  table["gallery/removeFromAlbum"] = (args) => {
    const albumId = asStr(args["albumId"]);
    const assetIds = asArr(args["assetIds"]).filter((x): x is string => typeof x === "string");
    for (const a of galleryStore.assets) {
      if (assetIds.includes(asStr(a["id"])))
        a["albums"] = asArr(a["albums"]).filter((x) => x !== albumId);
    }
    return { updated: assetIds.length, ids: assetIds };
  };
  table["gallery/deleteAssets"] = (args) => {
    const ids = asArr(args["ids"]).filter((x): x is string => typeof x === "string");
    for (const a of galleryStore.assets) {
      if (ids.includes(asStr(a["id"])))
        galleryStore.trash.push({ assetId: asStr(a["id"]), deletedAt: T0, asset: a });
    }
    galleryStore.assets = galleryStore.assets.filter((a) => !ids.includes(asStr(a["id"])));
    return { trashed: ids.length, ids };
  };
  table["gallery/listTrash"] = () => galleryStore.trash;
  table["gallery/restoreAssets"] = (args) => {
    const ids = asArr(args["ids"]).filter((x): x is string => typeof x === "string");
    for (const t of [...galleryStore.trash]) {
      if (ids.includes(asStr(t["assetId"]))) galleryStore.assets.push(asRec(t["asset"]));
    }
    galleryStore.trash = galleryStore.trash.filter((t) => !ids.includes(asStr(t["assetId"])));
    return { restored: ids.length, ids };
  };
  table["gallery/purgeTrash"] = (args) => {
    const ids =
      args["ids"] === null
        ? null
        : asArr(args["ids"]).filter((x): x is string => typeof x === "string");
    const before = galleryStore.trash.length;
    galleryStore.trash =
      ids === null ? [] : galleryStore.trash.filter((t) => !ids.includes(asStr(t["assetId"])));
    return { purged: before - galleryStore.trash.length, ids: ids ?? [] };
  };
  table["gallery/caption"] = (args) => {
    const ids = asArr(args["ids"]).filter((x): x is string => typeof x === "string");
    return {
      updated: ids.length,
      failed: 0,
      results: ids.map((id) => ({
        id,
        ok: true,
        caption: "AI 生成的描述",
        tags: ["示例"],
        captionModel: "mock-vl",
        code: null,
        error: null,
      })),
    };
  };
  table["gallery/ingest"] = (args) => {
    const request = asRec(args["request"]);
    const asset = {
      ...(galleryStore.assets[0] ?? {
        width: 512,
        height: 512,
        mime: "image/png",
        sizeBytes: 2048,
        source: "import",
        favorite: false,
        albums: [],
        tags: [],
        caption: null,
        captionModel: null,
        legacy: false,
        createdAt: T0,
        addedAt: T0,
      }),
      id: nextId("asset"),
      sha256: "1".repeat(64),
      relPath: `media/gallery/${asStr(request["path"]).split(/[\\/]/).pop() || "import.png"}`,
      thumbPath: "",
    };
    galleryStore.assets.unshift(asset);
    return { asset, deduped: false };
  };
  table["gallery/drawHistory"] = () =>
    seeded
      ? {
          items: [
            {
              id: "asset-1",
              prompt: "一只在窗台晒太阳的猫",
              negative: "",
              relPath: "generated/cat.png",
              image_path: "",
              createdAt: T0,
              origin: "gallery",
              assetId: "asset-1",
              model: "sd",
              favorite: false,
              asset: { id: "asset-1", relPath: "generated/cat.png", thumbPath: "" },
            },
          ],
          total: 1,
        }
      : { items: [], total: 0 };
  table["gallery/ingestDraw"] = () => ({ asset: { id: nextId("asset") }, deduped: false });

  // ── my-chat：companion ─────────────────────────────────────────────────────
  const companionView = (): Record<string, unknown> => companionStore.companions[0] ?? {};
  table["companion/list"] = () => ({
    companions: companionStore.companions,
    total: companionStore.companions.length,
  });
  table["companion/get"] = (args) => ({
    companion: companionStore.companions.find((c) => c["id"] === asStr(args["id"])) ?? null,
  });
  table["companion/create"] = (args) => {
    const input = asRec(args["companion"]);
    const companion = {
      ...(companionView() as Record<string, unknown>),
      id: nextId("comp"),
      name: asStr(input["name"]) || "新伙伴",
      personaPrompt: asStr(input["personaPrompt"]),
      affinity: 0,
      level: 0,
      levelLabel: "初识",
      createdAt: T0,
      updatedAt: T0,
    };
    companionStore.companions.unshift(companion);
    return { companion };
  };
  table["companion/update"] = (args) => {
    const patch = asRec(args["patch"]);
    const id = asStr(patch["id"]) || asStr(companionView()["id"]);
    const idx = companionStore.companions.findIndex((c) => c["id"] === id);
    if (idx >= 0)
      companionStore.companions[idx] = {
        ...(companionStore.companions[idx] ?? {}),
        ...patch,
        updatedAt: T0,
      };
    return { companion: companionStore.companions[idx] ?? { ...companionView(), ...patch, id } };
  };
  table["companion/delete"] = (args) => {
    const id = asStr(args["id"]);
    const before = companionStore.companions.length;
    companionStore.companions = companionStore.companions.filter((c) => c["id"] !== id);
    return { deleted: companionStore.companions.length < before, removed: true };
  };
  table["companion/setEmotion"] = (args) => ({
    companion: { ...companionView(), emotion: asRec(args["emotion"]) },
  });
  table["companion/addAffinity"] = (args) => {
    const id = asStr(args["id"]);
    const delta = asNum(args["delta"]);
    const idx = companionStore.companions.findIndex((c) => c["id"] === id);
    if (idx >= 0) {
      const next = Math.min(
        100,
        Math.max(0, asNum(companionStore.companions[idx]?.["affinity"]) + delta)
      );
      companionStore.companions[idx] = {
        ...(companionStore.companions[idx] ?? {}),
        affinity: next,
      };
    }
    const companion = companionStore.companions[idx] ?? companionView();
    return {
      companion,
      requested: delta,
      gained: delta,
      capped: false,
      capReached: false,
      levelBefore: 2,
      levelAfter: 2,
      levelUp: false,
      milestone: null,
      healthHint: null,
      dailyGained: delta,
      dailyCap: 30,
      interactionsToday: 1,
    };
  };
  table["companion/chatConfig"] = (args) => {
    const request = asRec(args["request"]);
    const companion =
      companionStore.companions.find((c) => c["id"] === asStr(request["companionId"])) ??
      companionView();
    return {
      companion,
      agentPreset: "mychat-companion",
      sessionId: asStr(request["sessionId"]) || asStr(companion["sessionId"]) || "s-comp-1",
      greeting: "你好呀，今天想聊点什么？",
      voice: asRec(companion["voice"]),
      memoryAutoExtract: true,
      diaryEnabled: true,
      proactive: true,
      injectionMaxBytes: 8192,
      healthHint: null,
    };
  };
  table["companion/moodLog"] = (args) => {
    const request = asRec(args["request"]);
    const moodLog = {
      id: nextId("mood"),
      companionId: asStr(request["companionId"]),
      date: asStr(request["date"], "2026-10-31"),
      label: asStr(request["label"]),
      score: asNum(request["score"]),
      createdAt: T0,
    };
    companionStore.moodLogs.unshift(moodLog);
    return { moodLog, reply: "收到啦", companion: companionView() };
  };
  table["companion/listMoodLogs"] = () => ({
    moodLogs: companionStore.moodLogs,
    total: companionStore.moodLogs.length,
  });
  table["companion/deleteMoodLog"] = (args) => {
    const id = asStr(args["id"]);
    companionStore.moodLogs = companionStore.moodLogs.filter((m) => m["id"] !== id);
    return { deleted: true };
  };
  table["companion/diaryGenerate"] = (args) => {
    const request = asRec(args["request"]);
    const diary = {
      id: nextId("diary"),
      companionId: asStr(request["companionId"]),
      date: asStr(request["date"], "2026-10-31"),
      summaryMd: asStr(request["summaryMd"]) || "今天的日记。",
      createdAt: T0,
    };
    companionStore.diaries.unshift(diary);
    return { diary, created: true };
  };
  table["companion/listDiaries"] = () => ({
    diaries: companionStore.diaries,
    total: companionStore.diaries.length,
  });
  table["companion/deleteDiary"] = (args) => {
    const id = asStr(args["id"]);
    companionStore.diaries = companionStore.diaries.filter((d) => d["id"] !== id);
    return { deleted: true };
  };
  table["companion/proactiveCreate"] = (args) => {
    const request = asRec(args["request"]);
    const item = {
      id: nextId("pro"),
      companionId: asStr(request["companionId"]),
      scheduleId: nextId("sched-pro"),
      kind: asStr(request["kind"], "custom"),
      text: asStr(request["text"]),
      title: asStr(request["title"]),
      enabled: asBool(request["enabled"], true),
      createdAt: T0,
      updatedAt: T0,
    };
    companionStore.proactive.push(item);
    return { scheduleId: item["scheduleId"], scheduled: true };
  };
  table["companion/listProactive"] = () => ({
    proactive: companionStore.proactive,
    total: companionStore.proactive.length,
  });
  table["companion/updateProactive"] = (args) => {
    const request = asRec(args["request"]);
    const id = asStr(request["id"]);
    const patch = asRec(request["patch"]);
    const idx = companionStore.proactive.findIndex((p) => p["id"] === id);
    if (idx >= 0)
      companionStore.proactive[idx] = {
        ...(companionStore.proactive[idx] ?? {}),
        ...patch,
        updatedAt: T0,
      };
    return { scheduleUpdated: true };
  };
  table["companion/deleteProactive"] = () => ({ deleted: true, scheduleRemoved: true });
  table["companion/ttsSpeak"] = (args) => ({
    spoken: true,
    engine: "sapi",
    reason: "",
    companionId: asStr(asRec(args["request"])["companionId"]) || null,
  });
  table["companion/remember"] = (args) => {
    const request = asRec(args["request"]);
    const memory = {
      id: nextId("mem"),
      content: asStr(request["content"]),
      tags: asArr(request["tags"]),
      enabled: true,
      weight: 1,
      createdAt: T0,
      updatedAt: T0,
      hasEmbedding: true,
    };
    companionStore.memories.unshift(memory);
    return { memory, created: true, tags: asArr(request["tags"]) };
  };
  table["companion/recall"] = (args) => {
    const request = asRec(args["request"]);
    return { query: asStr(request["query"]), results: [], total: 0 };
  };
  table["companion/extractMemory"] = () => ({ candidates: [], written: [], skipped: [] });
  table["companion/getSettings"] = () => ({ settings: companionStore.settings });
  table["companion/updateSettings"] = (args) => {
    companionStore.settings = { ...companionStore.settings, ...asRec(args["patch"]) };
    return { settings: companionStore.settings };
  };
  table["companion/healthStatus"] = (args) => {
    const id = asStr(asRec(args["request"])["companionId"]);
    const companion = companionStore.companions.find((c) => c["id"] === id) ?? companionView();
    if (asStr(companion["id"]) === "") return null;
    return {
      companionId: asStr(companion["id"]),
      name: asStr(companion["name"]),
      affinity: asNum(companion["affinity"]),
      level: asNum(companion["level"]),
      levelLabel: asStr(companion["levelLabel"], "初识"),
      nextThreshold: 45,
      progress: 0.5,
      emotion: asRec(companion["emotion"]),
      dailyDate: "2026-10-31",
      dailyGained: 5,
      dailyCap: 30,
      capped: false,
      interactionsToday: 1,
      lateNight: false,
      longSession: false,
      healthHint: null,
    };
  };

  // ── my-chat：memory / characters / knowledge / chat ────────────────────────
  const memoryView = (m: Record<string, unknown>): Record<string, unknown> => m;
  table["memory/list"] = () => ({
    memories: companionStore.memories.map(memoryView),
    total: companionStore.memories.length,
  });
  table["memory/save"] = (args) => {
    const memory = asRec(args["memory"]);
    const id = asStr(memory["id"]) || nextId("mem");
    const row = {
      id,
      content: asStr(memory["content"]),
      tags: asArr(memory["tags"]),
      enabled: asBool(memory["enabled"], true),
      weight: asNum(memory["weight"], 1),
      createdAt: asStr(memory["createdAt"], T0) || T0,
      updatedAt: T0,
      hasEmbedding: true,
    };
    const idx = companionStore.memories.findIndex((m) => m["id"] === id);
    if (idx >= 0) companionStore.memories[idx] = row;
    else companionStore.memories.unshift(row);
    return { memory: row, created: idx < 0 };
  };
  table["memory/delete"] = (args) => {
    const id = asStr(args["id"]);
    const before = companionStore.memories.length;
    companionStore.memories = companionStore.memories.filter((m) => m["id"] !== id);
    return { deleted: companionStore.memories.length < before };
  };
  table["memory/search"] = (args) => ({ query: asStr(args["query"]), results: [], total: 0 });
  table["memory/tags"] = () => ({
    tags: seeded
      ? [
          { tag: "工作", count: 2 },
          { tag: "偏好", count: 1 },
        ]
      : [],
  });
  table["memory/reembed"] = () => ({
    total: companionStore.memories.length,
    updated: 0,
    skipped: 0,
  });

  table["characters/list"] = () => companionStore.cards;
  table["characters/get"] = (args) => ({
    card: companionStore.cards.find((c) => c["id"] === asStr(args["id"])) ?? null,
  });
  table["characters/save"] = (args) => ({ card: asRec(args["card"]) });
  table["characters/remove"] = () => ({ deleted: true });
  table["characters/setFavorite"] = () => ({ ok: true });
  table["characters/reorder"] = () => ({ ok: true });

  table["chat/listConversations"] = () =>
    seeded
      ? [
          {
            id: DEFAULT_SESSION_ID,
            sessionId: DEFAULT_SESSION_ID,
            title: "示例会话",
            pinned: false,
            archived: false,
            project: "",
            agentPreset: "mychat-chat",
            workMode: "",
            updatedAt: T0,
            messageCount: 2,
          },
        ]
      : [];
  table["chat/listProjects"] = () => [];
  table["chat/getGlobal"] = () => ({ activeConversationId: null, activeProject: "", projects: [] });
  table["chat/putConversation"] = (args) => ({ record: asRec(args["record"]) });
  table["chat/patchConversation"] = () => ({ ok: true });
  table["chat/pinConversation"] = () => ({ ok: true });
  table["chat/archiveConversation"] = () => ({ ok: true });
  table["chat/setConversationProject"] = () => ({ ok: true });
  table["chat/setActiveConversation"] = () => ({ ok: true });
  table["chat/listBookmarksBySession"] = () => [];
  table["chat/setBookmark"] = () => ({ ok: true });
  table["chat/setConversationKb"] = (args) => ({
    sessionId: asStr(args["sessionId"]),
    kbIds: asArr(args["kbIds"]),
  });
  // 酒馆（roleplay / characters / lorebook）
  const loreEntry = {
    id: "entry-1",
    keys: ["魔法"],
    content: "在这个世界里，魔法是一种常见的能量。",
    enabled: true,
    insertion_order: 1,
    comment: "示例条目",
  };
  const tavernGlobal = {
    activePersonaId: null as string | null,
    enabledLorebookIds: ["lb-1"],
    globalLorebook: { name: "主世界书", entries: [loreEntry] },
  };
  table["chat/tavern.listConversations"] = () =>
    seeded
      ? [
          {
            sessionId: "rp-1",
            id: "rp-1",
            character_id: "card-1",
            character_name: "示例角色",
            title: "示例对话",
            model_name: "mock-model",
            created_at: T0,
            updated_at: T0,
          },
        ]
      : [];
  table["chat/tavern.getConversation"] = () => null;
  table["chat/tavern.putConversation"] = (args) => ({ record: asRec(args["record"]) });
  table["chat/tavern.patchConversation"] = (args) => ({
    sessionId: asStr(args["sessionId"]),
    ...asRec(args["patch"]),
  });
  table["chat/tavern.deleteConversation"] = () => ({ deleted: true });
  table["chat/tavern.listLorebooks"] = () =>
    seeded ? [{ id: "lb-1", name: "示例世界书", entries: [loreEntry] }] : [];
  table["chat/tavern.getGlobal"] = () =>
    seeded ? tavernGlobal : { activePersonaId: null, enabledLorebookIds: [], globalLorebook: null };
  table["chat/tavern.patchGlobal"] = (args) => ({ ...asRec(args["patch"]) });
  table["chat/tavern.listPersonas"] = () => [];
  table["chat/tavern.putPersona"] = (args) => ({ record: asRec(args["record"]) });
  table["chat/tavern.deletePersona"] = () => ({ deleted: true });
  table["chat/tavern.putLorebook"] = (args) => ({ record: asRec(args["record"]) });
  table["chat/tavern.deleteLorebook"] = () => ({ deleted: true });
  table["chat/tavern.listCharacters"] = () => companionStore.cards;
  table["chat/tavern.getCharacter"] = () => null;
  table["chat/tavern.putCharacter"] = (args) => ({ card: asRec(args["card"]) });
  table["chat/tavern.deleteCharacter"] = () => ({ deleted: true });
  // 模拟器
  const simConversation = {
    sessionId: "sim-1",
    id: "sim-1",
    title: "示例推演",
    setup: "一个架空的蒸汽朋克世界",
    worldState: "世界局势平静",
    stateTable: {},
    timeLabel: "第 1 天",
    timeline: [],
    summary: "",
    note: "",
    pinned: "",
    observerMode: false,
    archived: false,
    created_at: T0,
    updated_at: T0,
    model_name: "mock-model",
    samplerPresetId: "",
  };
  table["chat/sim.listConversations"] = () => (seeded ? [simConversation] : []);
  table["chat/sim.getConversation"] = (args) =>
    seeded ? { ...simConversation, sessionId: asStr(args["sessionId"], "sim-1") } : null;
  table["chat/sim.putConversation"] = (args) => ({ ...simConversation, ...asRec(args["record"]) });
  table["chat/sim.patchConversation"] = (args) => ({
    ...simConversation,
    sessionId: asStr(args["sessionId"], "sim-1"),
    ...asRec(args["patch"]),
  });
  table["chat/sim.deleteConversation"] = () => ({ deleted: true });
  table["chat/sim.getGlobal"] = () => ({ schemaVersion: 1, defaults: {} });
  table["chat/sim.patchGlobal"] = (args) => ({ schemaVersion: 1, defaults: asRec(args["patch"]) });

  // ── my-chat：knowledge ─────────────────────────────────────────────────────
  table["knowledge/listBases"] = () => knowledgeStore.bases;
  table["knowledge/stats"] = () => ({
    bases: knowledgeStore.bases.length,
    documents: knowledgeStore.docs.length,
    chunks: knowledgeStore.chunks.length,
    embeddedChunks: knowledgeStore.chunks.filter((c) => c["hasEmbedding"] === true).length,
    chunksByProvider: seeded ? { keyword: knowledgeStore.chunks.length } : {},
  });
  table["knowledge/listDocuments"] = (args) => {
    const kbId = asStr(args["kbId"]);
    return kbId === ""
      ? knowledgeStore.docs
      : knowledgeStore.docs.filter((d) => d["kbId"] === kbId);
  };
  table["knowledge/getDocument"] = (args) => {
    const doc = knowledgeStore.docs.find((d) => d["id"] === asStr(args["docId"]));
    if (doc === undefined) return null;
    return {
      id: doc["id"],
      kbId: doc["kbId"],
      filename: doc["filename"],
      content: asStr(doc["content"]),
    };
  };
  table["knowledge/listChunks"] = (args) => {
    const kbId = asStr(args["kbId"]);
    const fileId = asStr(args["fileId"]);
    return knowledgeStore.chunks.filter(
      (c) => (kbId === "" || c["kbId"] === kbId) && (fileId === "" || c["fileId"] === fileId)
    );
  };
  table["knowledge/createBase"] = (args) => {
    const input = asRec(args["input"]);
    const base = {
      id: nextId("kb"),
      name: asStr(input["name"]) || "新知识库",
      description: asStr(input["description"]),
      createdAt: T0,
      meta: {},
    };
    knowledgeStore.bases.push(base);
    return base;
  };
  table["knowledge/updateBase"] = (args) => {
    const kbId = asStr(args["kbId"]);
    const patch = asRec(args["patch"]);
    const idx = knowledgeStore.bases.findIndex((b) => b["id"] === kbId);
    if (idx >= 0) knowledgeStore.bases[idx] = { ...(knowledgeStore.bases[idx] ?? {}), ...patch };
    return knowledgeStore.bases[idx] ?? { id: kbId, ...patch, createdAt: T0 };
  };
  table["knowledge/deleteBase"] = (args) => {
    const kbId = asStr(args["kbId"]);
    knowledgeStore.bases = knowledgeStore.bases.filter((b) => b["id"] !== kbId);
    return { kbId, deletedBase: true, deletedDocuments: 1, deletedChunks: 1 };
  };
  table["knowledge/indexDocument"] = (args) => {
    const kbId = asStr(args["kbId"]);
    const fileId = asStr(args["fileId"]);
    const content = asStr(args["content"]);
    const doc = {
      id: nextId("doc"),
      kbId,
      filename: fileId,
      content,
      source: "paste",
      bytes: content.length,
      contentChars: content.length,
      chunkCount: 1,
      embeddedChunks: 1,
    };
    knowledgeStore.docs.push(doc);
    return { kbId, fileId, docId: doc["id"], chunkCount: 1, provider: "keyword", dim: 0 };
  };
  table["knowledge/deleteDocument"] = () => ({
    docId: "doc-1",
    deletedDocument: true,
    deletedChunks: 1,
  });
  table["knowledge/reembedKeyword"] = () => ({ updated: 0, skipped: 0 });
  table["knowledge/search"] = (args) => {
    const query = asStr(args["query"]).toLowerCase();
    return knowledgeStore.chunks
      .filter(
        (c) =>
          query === "" ||
          asStr(c["content"]).toLowerCase().includes(query) ||
          query.split(/\s+/).some((q) => asStr(c["content"]).toLowerCase().includes(q))
      )
      .map((c) => ({
        chunk_id: c["id"],
        content: c["content"],
        score: 1,
        score_kind: "keyword",
        kb_name: asStr(knowledgeStore.bases.find((b) => b["id"] === c["kbId"])?.["name"]),
        kb_id: c["kbId"],
        file_name: c["fileId"],
      }));
  };
  table["knowledge/buildContext"] = () => ({ text: "", bytes: 0, truncated: false, sources: [] });
  table["knowledge/sessionKnowledge"] = (args) => ({
    sessionId: asStr(args["sessionId"]),
    kbIds: [],
  });

  // ── my-chat：prefs / providers / translate / media / runtimes ──────────────
  table["prefs/getShell"] = () =>
    seeded ? { theme: "system", accent: "blue", spaceTone: true, codePrefs: {} } : {};
  table["prefs/patchShell"] = (args) => ({ ...asRec(args["patch"]) });
  table["providers/presets"] = () => ({
    presets: [
      {
        id: "mock",
        name: "Mock Provider",
        category: "official",
        routeId: "mock",
        routeKind: "custom",
        api: "openai-completions",
        baseURL: "http://127.0.0.1:1/v1",
        legacyApiUrl: "",
        credentialRef: "MYCHAT_MOCK_KEY",
        defaultModels: [{ id: "mock-model", name: "Mock Model" }],
        verified: true,
        notes: "e2e 默认预设",
      },
    ],
    extra: [],
    template: null,
    credentialRefRule: "MYCHAT_<ROUTE_ID>_API_KEY",
    templateRefRule: "",
    auxiliarySlots: ["summary", "translate"],
    protocols: [
      "openai-completions",
      "openai-responses",
      "anthropic-messages",
      "google-generative-ai",
    ],
    presetCount: 1,
  });
  table["providers/routes.list"] = () => ({
    routes: seeded
      ? [
          {
            routeId: "mock",
            presetId: "mock",
            displayName: "Mock Provider",
            api: "openai-completions",
            baseURL: "http://127.0.0.1:1/v1",
            models: [
              {
                id: "mock-model",
                name: "Mock Model",
                contextWindow: 128000,
                maxTokens: 4096,
                reasoningEfforts: { low: "low", high: "high" },
              },
            ],
            credentialRef: "MYCHAT_MOCK_KEY",
            builtin: false,
            enabled: true,
            source: "custom",
          },
        ]
      : [],
    templateProviderId: "mychat-llm-template",
  });
  table["providers/routes.put"] = (args) => ({ route: asRec(asRec(args["request"])["route"]) });
  table["providers/routes.delete"] = () => ({ deleted: true });
  table["providers/routes.importLegacy"] = () => ({ imported: 0 });
  table["providers/legacy.list"] = () => ({ routes: [] });
  table["providers/defaults.get"] = () => ({
    defaults: seeded
      ? { defaultRoute: "mock", defaultModel: "mock-model", reasoningEffort: "" }
      : { defaultRoute: "", defaultModel: "", reasoningEffort: "" },
  });
  table["providers/defaults.set"] = (args) => ({
    defaults: asRec(asRec(args["request"])["defaults"]),
  });
  table["providers/auxiliary.get"] = () => ({ slots: {} });
  table["providers/auxiliary.set"] = () => ({ ok: true });
  table["providers/auxiliary.clear"] = () => ({ ok: true });
  table["providers/runtime.get"] = () => ({ runtime: {} });
  table["providers/runtime.set"] = () => ({ ok: true });
  table["providers/credentials.describe"] = () => ({ configured: false });
  table["providers/credentials.set"] = () => ({ configured: true });
  table["providers/credentials.unset"] = () => ({ configured: false });
  table["providers/discoverModels"] = () => ({ models: [] });
  table["providers/testConnection"] = () => ({ ok: true, message: "ok" });
  table["providers/reload"] = () => ({ ok: true });

  const translateConfig = seeded
    ? {
        engine: "google",
        libreUrl: "",
        proxyUrl: "",
        localBaseUrl: "",
        localModel: "",
        localSystemPrompt: "",
        localTemperature: 0.3,
        localTimeoutSecs: 120,
      }
    : {
        engine: "google",
        libreUrl: "",
        proxyUrl: "",
        localBaseUrl: "",
        localModel: "",
        localSystemPrompt: "",
        localTemperature: 0.3,
        localTimeoutSecs: 120,
      };
  table["translate/listEngines"] = () => ({
    engines: [
      {
        id: "google",
        name: "Google 翻译",
        needsKey: false,
        needsUrl: false,
        description: "免费在线翻译",
      },
      { id: "deepl", name: "DeepL", needsKey: true, needsUrl: false, description: "DeepL API" },
      {
        id: "libre",
        name: "LibreTranslate",
        needsKey: false,
        needsUrl: true,
        description: "自托管 LibreTranslate",
      },
      {
        id: "local",
        name: "本地模型",
        needsKey: false,
        needsUrl: false,
        description: "本地 OpenAI 兼容端点",
      },
      {
        id: "auxiliary",
        name: "辅助模型",
        needsKey: false,
        needsUrl: false,
        description: "经模型路由翻译",
      },
    ],
    defaults: translateConfig,
  });
  table["translate/getConfig"] = () => ({
    config: translateConfig,
    keys: { deepl_key: { configured: false }, translate_local_key: { configured: false } },
  });
  table["translate/saveConfig"] = (args) => ({
    config: { ...translateConfig, ...asRec(asRec(args["request"])["patch"]) },
    keys: { deepl_key: { configured: false }, translate_local_key: { configured: false } },
  });
  table["translate/probeLocal"] = () => ({ models: [], url: "" });
  table["translate/translate"] = (args) => {
    const request = asRec(args["request"]);
    const text = asStr(request["text"]);
    return {
      engine: asStr(request["engine"], "google"),
      targetLang: asStr(request["targetLang"]),
      text: `[译] ${text}`,
      chunks: 1,
      elapsedMs: 1,
      proxyIgnored: false,
    };
  };

  // media / runtimes（draw 面板）
  table["media/listProviders"] = () => ({ providers: [], active: "sd" });
  table["media/getConfig"] = () => ({
    config: {
      provider: "sd",
      baseUrl: "",
      apiKeyConfigured: false,
      defaultModel: "",
      defaultSize: "512x512",
    },
  });
  table["media/saveConfig"] = (args) => ({ config: asRec(asRec(args["request"])["patch"]) });
  table["media/imageGenerate"] = () => ({
    ok: false,
    code: "media/unavailable",
    error: "mock: 未配置绘图后端",
  });
  table["media/imageProbe"] = () => ({ available: false, message: "mock: 未配置绘图后端" });
  table["runtimes/sdStatus"] = () => ({
    installed: false,
    running: false,
    ready: false,
    state: "stopped",
  });
  table["runtimes/llamaStatus"] = () => ({
    installed: false,
    running: false,
    ready: false,
    state: "stopped",
  });
  table["runtimes/componentsStatus"] = () => ({
    llama: { installed: false, running: false },
    sdcpp: { installed: false, running: false },
    whisper: { installed: false },
    tessdata: { installed: false },
    ffmpeg: { installed: false },
  });
  table["runtimes/componentsStart"] = (args) => ({
    ok: false,
    error: "mock: 组件未安装",
    component: asStr(asRec(args["request"])["component"]),
  });
  table["runtimes/componentsStop"] = () => ({ ok: true });

  // ── my-chat：skillStore / skills ───────────────────────────────────────────
  const skillStore = seeded
    ? [
        {
          id: "skill-1",
          name: "会议纪要",
          description: "把会议记录整理成纪要",
          whenToUse: "收到会议记录时",
          modelInvocable: true,
          body: "## 会议纪要\n\n- 结论",
          enabled: true,
          createdAt: T0,
          updatedAt: T0,
        },
      ]
    : [];
  table["skillStore/list"] = () => ({ skills: skillStore, total: skillStore.length });
  table["skillStore/get"] = (args) => ({
    skill: skillStore.find((s) => s["id"] === asStr(args["id"])) ?? null,
  });
  table["skillStore/save"] = (args) => ({ skill: asRec(args["skill"]) });
  table["skillStore/delete"] = () => ({ deleted: true, projectionRemoved: true });
  table["skillStore/regenerate"] = () => ({
    ok: true,
    total: skillStore.length,
    written: skillStore.length,
    removed: 0,
    entries: [],
  });
  table["skillStore/toolAllowlist"] = (args) => ({
    skillId: asStr(args["id"]),
    tools: [],
    allow: [],
    mapped: [],
    unmapped: [],
  });
  table["skillStore/projectionStatus"] = () => ({
    skillsRoot: "C:/mock/com.my-chat/v6/skills",
    available: true,
    manifest: skillStore.map((s) => s["id"]),
    entries: skillStore.map((s) => ({
      id: s["id"],
      slug: s["name"],
      file: `${s["id"]}.md`,
      exists: true,
      bytes: 20,
    })),
    lastError: null,
  });
  table["skills/list"] = () => ({
    skills: seeded
      ? [
          {
            name: "原生技能",
            description: "DSH 原生技能示例",
            whenToUse: "需要时",
            modelInvocable: true,
            path: "/skills/native.md",
          },
        ]
      : [],
  });

  // ── my-chat：mcpPolicy ─────────────────────────────────────────────────────
  table["mcpPolicy/listServers"] = () => mcpServers.map((s) => ({ ...s }));
  table["mcpPolicy/putServer"] = (args) => ({
    server: { ...asRec(args["server"]), id: asStr(asRec(args["server"])["id"]) || nextId("mcp") },
  });
  table["mcpPolicy/setServerEnabled"] = () => ({ ok: true });
  table["mcpPolicy/deleteServer"] = () => ({ deleted: true });
  table["mcpPolicy/listPolicies"] = () => [];
  table["mcpPolicy/setPolicy"] = () => ({ ok: true });
  table["mcpPolicy/listGrants"] = () => [];
  table["mcpPolicy/grantTool"] = () => ({ ok: true });
  table["mcpPolicy/grantOnce"] = () => ({ ok: true });
  table["mcpPolicy/revokeTool"] = () => ({ ok: true });
  table["mcpPolicy/listLiteTools"] = () => ({ allows: [], excludes: [] });
  table["mcpPolicy/setLiteTool"] = () => ({ ok: true });
  table["mcpPolicy/listAudit"] = () => [];
  table["mcpPolicy/evaluateTool"] = () => ({ isMcp: false, decision: "not-mcp" });
  table["mcpPolicy/managerList"] = () => ({ available: true, servers: [] });
  table["mcpPolicy/managerRestart"] = () => ({ available: true, ok: true });
  table["mcpPolicy/managerProbe"] = () => ({ available: true, ok: false, error: "mock: 未连接" });

  // ── my-chat：plugins / market / scripts ────────────────────────────────────
  table["plugins/listInstalled"] = () =>
    seeded
      ? [
          {
            id: "demo.plugin",
            format: "v3",
            name: "示例插件",
            version: "1.0.0",
            description: "e2e 示例 v3 插件",
            author: "e2e",
            enabled: true,
            permissions: ["ui"],
            entry: "ui/index.js",
            host: null,
            origin: { type: "zip" },
            sha256: "abc123",
            installedAt: T0,
            updatedAt: T0,
            previousVersion: null,
          },
        ]
      : [];
  table["plugins/listAudit"] = () => [];
  table["plugins/inspectZip"] = () => ({ ok: false, error: "mock: 未选择文件" });
  table["plugins/installFromZip"] = () => ({ ok: false, error: "mock: 未选择文件" });
  table["plugins/updateFromZip"] = () => ({ ok: false, error: "mock: 未选择文件" });
  table["plugins/uninstall"] = () => ({ ok: true });
  table["plugins/setEnabled"] = () => ({ ok: true });
  table["plugins/setHostEnabled"] = () => ({ ok: true });
  table["market/listSources"] = () => [];
  table["market/addSource"] = () => ({ ok: true });
  table["market/removeSource"] = () => ({ ok: true });
  table["market/setSourceEnabled"] = () => ({ ok: true });
  table["market/browse"] = () => ({ items: [], total: 0, errors: [] });
  table["market/checkUpdates"] = () => ({ updates: [] });
  table["market/install"] = () => ({ ok: true });
  table["market/update"] = () => ({ ok: true });
  table["market/uninstall"] = () => ({ ok: true });
  table["scripts/list"] = () => ({ scripts: [], total: 0 });
  table["scripts/get"] = () => ({ script: null });
  table["scripts/save"] = () => ({ ok: true });
  table["scripts/delete"] = () => ({ deleted: true });
  table["scripts/setEnabled"] = () => ({ ok: true });
  table["scripts/setPermissions"] = () => ({ ok: true });
  table["scripts/run"] = () => ({ ok: true, output: "", error: null });
  table["scripts/invoke"] = () => ({ ok: true, result: null });
  table["scripts/cancelRun"] = () => ({ ok: true });
  table["scripts/clearLogs"] = () => ({ ok: true });
  table["scripts/logs"] = () => ({ logs: [], total: 0 });
  table["scripts/templates"] = () => ({ templates: [] });

  // ── my-chat：presets ───────────────────────────────────────────────────────
  table["presets/listPresetFiles"] = () =>
    seeded
      ? {
          dir: "C:/mock/com.my-chat/v6/presets",
          files: [
            {
              name: "demo.json",
              kind: "preset",
              bytes: 64,
              mtimeMs: T0_MS,
              summary: {
                id: "demo",
                name: "示例预设",
                description: "e2e 示例提示词预设",
                enabled: true,
                group: "default",
                order: 1,
              },
              parseError: false,
            },
          ],
          total: 1,
        }
      : { dir: "C:/mock/com.my-chat/v6/presets", files: [], total: 0 };
  table["presets/readPresetFile"] = (args) => ({
    name: asStr(args["name"]),
    content: JSON.stringify({ name: "示例预设", prompts: [], prompt_order: [] }),
    exists: seeded,
  });
  table["presets/writePresetFile"] = (args) => ({ name: asStr(args["name"]), ok: true });
  table["presets/deletePresetFile"] = () => ({ deleted: true });
  table["presets/getSetting"] = (args) => ({ key: asStr(args["key"]), value: null, exists: false });
  table["presets/putSetting"] = () => ({ ok: true });
  table["presets/usage"] = () => ({
    presets: [],
    totals: { promptTokens: 0, completionTokens: 0, requests: 0 },
  });

  // ── my-chat：teams / agentTeams ────────────────────────────────────────────
  table["teams/listAgentTeams"] = () =>
    seeded
      ? [
          {
            id: "team-1",
            name: "示例团队",
            description: "示例代理团队",
            members: [],
            rootPreset: "mychat-chat",
            createdAt: T0,
            updatedAt: T0,
          },
        ]
      : [];
  table["teams/getAgentTeam"] = () => ({ team: null });
  table["teams/putAgentTeam"] = (args) => ({ team: asRec(args["team"]) });
  table["teams/deleteAgentTeam"] = () => ({ deleted: true });
  table["teams/listPresets"] = () => [];
  table["teams/getTaskboard"] = () => ({ rootSessionId: "", items: [] });
  table["teams/listLegacyTeams"] = () => [];
  table["teams/getLegacyTeam"] = () => ({ team: null });
  table["teams/listLegacyMessages"] = () => [];
  table["agentTeams/setEnabled"] = () => ({ ok: true });

  // ── my-chat：diagnostics / extTokens ───────────────────────────────────────
  table["diagnostics/kernelStatus"] = () => ({
    state: "ready",
    version: "0.4.0-rc.2",
    generation: 1,
    latencyMs: 0,
  });
  table["diagnostics/listReports"] = () => ({ reports: [], total: 0 });
  table["diagnostics/getReport"] = () => ({ name: "", content: "" });
  table["diagnostics/deleteReport"] = () => ({ deleted: true });
  table["diagnostics/saveReport"] = () => ({ ok: true });
  table["diagnostics/listLogFiles"] = () => ({ files: [] });
  table["diagnostics/tailLogs"] = () => ({ lines: [], text: "" });
  table["diagnostics/listPanelErrors"] = () => ({ errors: [], total: 0 });
  table["diagnostics/clearPanelErrors"] = () => ({ cleared: 0 });
  table["diagnostics/reportPanelError"] = () => ({ id: "pe_e2e", receivedAt: T0, total: 1 });
  table["extTokens/getState"] = () => ({ enabled: false, port: 0, config: {} });
  table["extTokens/setConfig"] = () => ({ ok: true });
  table["extTokens/createToken"] = () => ({ token: "mock-token", id: "tok-1" });
  table["extTokens/listTokens"] = () => ({ tokens: [] });
  table["extTokens/revokeToken"] = () => ({ ok: true });

  // ── my-chat：searchWeb / games ─────────────────────────────────────────────
  const searchConfig = {
    provider: "duckduckgo",
    mode: "inline",
    searxngUrl: "",
    searxngUsername: "",
    searxngEngines: "",
    engine: "google",
    customEngines: [],
    aiSummary: false,
    maxResults: 5,
  };
  table["searchWeb/listProviders"] = () => ({
    providers: [
      {
        id: "duckduckgo",
        name: "DuckDuckGo",
        needsKey: false,
        keyOptional: false,
        needsHost: false,
        keySetting: null,
        keyRef: null,
        defaultHost: "https://html.duckduckgo.com",
      },
      {
        id: "deepseek",
        name: "DeepSeek",
        needsKey: true,
        keyOptional: false,
        needsHost: false,
        keySetting: "searchWeb_deepseek_key",
        keyRef: "MYCHAT_SEARCH_DEEPSEEK_KEY",
        defaultHost: "https://api.deepseek.com",
      },
      {
        id: "searxng",
        name: "SearXNG",
        needsKey: false,
        keyOptional: false,
        needsHost: true,
        keySetting: null,
        keyRef: null,
      },
    ],
    engines: [
      {
        id: "google",
        name: "Google",
        group: "general",
        template: "https://www.google.com/search?q={query}",
      },
      {
        id: "bing",
        name: "Bing",
        group: "general",
        template: "https://www.bing.com/search?q={query}",
      },
      {
        id: "github",
        name: "GitHub",
        group: "site",
        template: "https://github.com/search?q={query}",
      },
    ],
    defaults: searchConfig,
  });
  table["searchWeb/getConfig"] = () => ({
    config: searchConfig,
    keys: { deepseek: { configured: false }, tavily: { configured: false } },
  });
  table["searchWeb/saveConfig"] = (args) => ({
    config: { ...searchConfig, ...asRec(asRec(args["request"])["patch"]) },
    keys: {},
  });
  table["searchWeb/search"] = (args) => {
    const request = asRec(args["request"]);
    const query = asStr(request["query"]);
    const results = seeded
      ? [
          {
            title: `关于「${query}」的结果`,
            url: "https://example.com/result",
            snippet: "示例搜索结果摘要。",
          },
        ]
      : [];
    return {
      query,
      provider: asStr(request["provider"], "duckduckgo"),
      results,
      rawCount: results.length,
      truncated: false,
      tookMs: 1,
    };
  };
  table["games/listScores"] = () => ({ scores: [] });
  table["games/listSaves"] = () => ({ saves: [] });
  table["games/listKeybinds"] = () => ({ binds: [] });
  table["games/getGlobal"] = () => ({ windowMode: "inline" });
  table["games/recordScore"] = () => ({ record: { score: 0 } });
  table["games/putSave"] = () => ({ ok: true });
  table["games/deleteSave"] = () => ({ ok: true });
  table["games/putKeybinds"] = () => ({ ok: true });
  table["games/deleteKeybinds"] = () => ({ ok: true });
  table["games/setWindowMode"] = () => ({ ok: true });
  table["games/removeGame"] = () => ({ ok: true });

  return table;
}

/** 默认流应答（`useDefaults` 模式下未显式注册的流的兜底；键为 `ns/method`）。 */
export function createDefaultStreamTable(mode: DefaultsMode): DefaultStreamTable {
  const seeded = mode === "seeded";
  return {
    "workspace/follow": seeded
      ? [
          {
            type: "baseline",
            value: [{ workspaceId: "ws-1", path: DEFAULT_WORKSPACE_PATH, title: "workspace" }],
          },
        ]
      : [],
    "job/list": [{ type: "rows", jobs: [] }],
    "terminal/attach": seeded
      ? [
          { type: "snapshot", terminal: { id: "term-1", cols: 80, rows: 24 }, data: "" },
          { type: "output", data: "PS C:\\mock> " },
        ]
      : [],
  };
}

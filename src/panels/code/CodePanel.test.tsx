// @vitest-environment jsdom
// panels/code/CodePanel.test.tsx — 代码/终端面板组件测试（W9-D）。
// 覆盖：内核未就绪占位 → ready 恢复、默认工作区/会话创建（mychat-code, cwd=工作区）、文件树展开/折叠、
//       快速打开（workspaceFiles/search wire 断言）、标签/编辑/保存（host.fs.writeText）/未保存提示/关闭确认、
//       外部修改检测（changes 流：自动重载 / 冲突横幅 / 重新加载）、根目录变化进入变更列表、终端挂载（attach 帧写入 xterm）
//       与关闭、终端命令经助手执行（session/prompt wire 断言）、AI 会话发送 wire 形状、权限预设切换、模型选择、
//       审批卡回执（批准/拒绝 + 他会话忽略）、写文件工具审批的 diff 预览、提问卡回执、follow 流消息 + 工具调用卡 + 流式文本、
//       作业列表/输出/终止、变更列表（编辑器 / 助手）、错误码 UI（目录读取 / 会话创建）与重试、工作区切换/添加/恢复、i18n 回退。
// 子模块 mock：./EditorHost（textarea 假编辑器）与 ./TerminalHost（记录写入的假终端；jsdom 不加载 xterm/CM6）。

import type * as ReactNS from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { JsonObject, JsonValue } from "@/kernel/types";
import { createMockKernel, type MockKernel, type MockStreamSpec } from "@/test/mockKernel";
import { createMockHost, type MockHost } from "@/test/mockHost";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";
import CodePanel from "./index";

// ── 子模块 mock ───────────────────────────────────────────────────────────────

interface FakeEditorProps {
  value: string;
  language: string;
  readOnly?: boolean;
  ariaLabel?: string;
  testId?: string;
  onChange: (value: string) => void;
  onSave?: () => void;
}

vi.mock("./EditorHost", async () => {
  const React = await import("react");
  return {
    CodeEditor: (props: FakeEditorProps) => {
      const attrs: Record<string, unknown> = {
        "data-testid": props.testId ?? "code-editor",
        "data-language": props.language,
        "data-readonly": props.readOnly === true ? "true" : "false",
        value: props.value,
        readOnly: props.readOnly === true,
        onChange: (e: { currentTarget: { value: string } }) => {
          props.onChange(e.currentTarget.value);
        },
        onKeyDown: (
          e:
            | KeyboardEvent
            | { key: string; ctrlKey?: boolean; metaKey?: boolean; preventDefault: () => void }
        ) => {
          if ((e.ctrlKey === true || e.metaKey === true) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            props.onSave?.();
          }
        },
      };
      return React.createElement(
        "textarea",
        attrs as unknown as ReactNS.TextareaHTMLAttributes<HTMLTextAreaElement>
      );
    },
  };
});

interface FakeTerminalHandle {
  write(data: string): void;
  reset(): void;
}

interface FakeTerminalProps {
  readOnly?: boolean;
  failedLabel?: string;
  testId?: string;
  onData?: (data: string) => void;
  ref?: unknown;
}

vi.mock("./TerminalHost", async () => {
  const React = await import("react");
  const TerminalHost = (props: FakeTerminalProps) => {
    const [written, setWritten] = React.useState("");
    const handle = React.useMemo<FakeTerminalHandle>(
      () => ({
        write: (data: string) => {
          setWritten((prev) => (prev + data).slice(-4000));
        },
        reset: () => {
          setWritten("");
        },
      }),
      []
    );
    React.useImperativeHandle(
      props.ref as ReactNS.Ref<FakeTerminalHandle> | undefined,
      () => handle,
      [handle]
    );
    const attrs: Record<string, unknown> = {
      "data-testid": props.testId ?? "code-terminal-host",
      "data-readonly": props.readOnly === true ? "true" : "false",
      "data-written": written,
    };
    const preAttrs: Record<string, unknown> = { "data-testid": "fake-terminal-output" };
    return React.createElement(
      "div",
      attrs as unknown as ReactNS.HTMLAttributes<HTMLDivElement>,
      written === ""
        ? null
        : React.createElement(
            "pre",
            preAttrs as unknown as ReactNS.HTMLAttributes<HTMLPreElement>,
            written
          )
    );
  };
  return { TerminalHost };
});

// ── 夹具 ─────────────────────────────────────────────────────────────────────

type Handler = (args: JsonObject) => JsonValue | Promise<JsonValue>;

const ROOT = "C:/mock/com.my-chat/v6/workspace";
const DEMO = "D:/projects/demo";
const NEW_WS = "E:/work/app";

const DEFAULT_CATALOG: JsonValue = {
  options: [
    { value: "read-only", name: "只读" },
    { value: "ask", name: "询问" },
    { value: "auto", name: "自动" },
  ],
  defaultPreset: "ask",
};

const DEFAULT_ROUTES: JsonValue = {
  routes: [
    {
      routeId: "deepseek",
      displayName: "DeepSeek",
      enabled: true,
      models: [
        { id: "deepseek-chat", name: "DeepSeek Chat" },
        { id: "deepseek-reasoner", name: "DeepSeek Reasoner" },
      ],
    },
  ],
  templateProviderId: "mychat-llm-template",
};

const DEFAULT_WORKSPACES: JsonValue[] = [
  {
    workspaceId: "ws-demo",
    defaultEnvironmentId: "env-demo",
    path: DEMO,
    title: "Demo 项目",
    sessionIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

function asRecord(value: JsonValue | undefined | unknown): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : {};
}

function relOf(path: string): string | null {
  const a = path.replace(/\\/g, "/").toLowerCase();
  const root = ROOT.toLowerCase();
  const demo = DEMO.toLowerCase();
  if (a === root || a === demo) return "";
  if (a.startsWith(`${root}/`)) return path.replace(/\\/g, "/").slice(ROOT.length + 1);
  if (a.startsWith(`${demo}/`)) return path.replace(/\\/g, "/").slice(DEMO.length + 1);
  return null;
}

interface FakeFile {
  content: string;
  version: string;
  eof?: boolean;
  lines?: number;
}

function makeFiles(): Record<string, FakeFile> {
  return {
    "README.md": { content: "# Demo\nhello\n", version: "v-readme-1" },
    "src/main.ts": { content: "export const x = 1;\n", version: "v-main-1" },
    "src/util.ts": { content: "export const y = 2;\n", version: "v-util-1" },
  };
}

function defaultRecords(): JsonValue[] {
  return [
    {
      type: "event",
      event: {
        type: "user/message",
        seq: 1,
        time: 100,
        data: {
          id: "m1",
          role: "user",
          content: [{ type: "text", text: "请帮我改代码" }],
          source: { kind: "user", rpcId: "r1" },
        },
      },
    },
    {
      type: "event",
      event: {
        type: "assistant/message",
        seq: 2,
        time: 200,
        data: {
          turn: 1,
          step: 1,
          message: {
            id: "a1",
            role: "assistant",
            content: [{ type: "text", text: "好的，我来改" }],
          },
        },
      },
    },
  ];
}

function makeSnapshot(sessionId: string, records: JsonValue[] = []): JsonValue {
  return {
    type: "snapshot",
    header: { id: sessionId, cwd: ROOT, agentPreset: "mychat-code" },
    projections: {
      asOfSeq: 2,
      values: { title: "编码会话", permissions: { currentValue: "ask" } },
    },
    cursor: 2,
    records,
  };
}

/** 可手动推送帧的监听流（workspaceFiles/changes 用）。 */
function makeChangesHub(): { push(path: string, frame: JsonValue): void; factory: MockStreamSpec } {
  const queues = new Map<string, JsonValue[]>();
  const waiters = new Map<string, Array<(result: IteratorResult<JsonValue>) => void>>();
  const push = (path: string, frame: JsonValue): void => {
    const ws = waiters.get(path);
    if (ws !== undefined && ws.length > 0) {
      const w = ws.shift();
      w?.({ value: frame, done: false });
      return;
    }
    const q = queues.get(path) ?? [];
    q.push(frame);
    queues.set(path, q);
  };
  const factory: MockStreamSpec = (args) => {
    const path = String(asRecord(asRecord(args)["location"])["path"] ?? "");
    return (async function* () {
      for (;;) {
        const q = queues.get(path);
        if (q !== undefined && q.length > 0) {
          const v = q.shift();
          if (v !== undefined) yield v;
          continue;
        }
        const next = await new Promise<IteratorResult<JsonValue>>((resolve) => {
          const ws = waiters.get(path) ?? [];
          ws.push(resolve);
          waiters.set(path, ws);
        });
        if (next.done === true) return;
        if (next.value !== undefined) yield next.value;
      }
    })();
  };
  return { push, factory };
}

const terminalInfo = (id: string): JsonObject => ({
  id,
  title: "终端",
  shell: { path: "cmd.exe", args: [], name: "cmd" },
  cwd: ROOT,
  cols: 80,
  rows: 24,
  state: "running",
  exitCode: null,
  origin: "user",
  control: "user",
});

interface SetupOptions {
  rpc?: Record<string, Handler>;
  streams?: Record<string, MockStreamSpec>;
  follow?: MockStreamSpec;
  workspaceFollow?: MockStreamSpec;
  jobs?: MockStreamSpec;
  jobFollow?: MockStreamSpec;
  attach?: MockStreamSpec;
  mockState?: "starting" | "ready";
  records?: JsonValue[];
  host?: MockHost;
}

function setup(opts: SetupOptions = {}) {
  const answered: JsonObject[] = [];
  const files = makeFiles();
  const state = { failRootList: false, extraRootFiles: [] as string[] };

  const listHandler: Handler = (args) => {
    const path = String(asRecord(args["location"])["path"] ?? "");
    const rel = relOf(path);
    if (rel === null) {
      throw Object.assign(new Error(`"${path}" is outside the workspace`), {
        code: "workspace-file/outside-workspace",
      });
    }
    if (rel === "") {
      if (state.failRootList) {
        throw Object.assign(new Error("会话执行主机不可用"), {
          code: "workspace-file/host-unavailable",
        });
      }
      return {
        path: "",
        entries: [
          { name: "src", type: "directory" },
          { name: "README.md", type: "file", size: 14 },
          ...state.extraRootFiles.map((name) => ({ name, type: "file", size: 3 })),
        ],
        truncated: false,
      };
    }
    if (rel === "src") {
      return {
        path: "src",
        entries: [
          { name: "main.ts", type: "file", size: 21 },
          { name: "util.ts", type: "file", size: 21 },
        ],
        truncated: false,
      };
    }
    throw Object.assign(new Error(`not a directory: ${rel}`), { code: "workspace-file/not-found" });
  };

  const readHandler: Handler = (args) => {
    const path = String(asRecord(args["location"])["path"] ?? "");
    const rel = relOf(path);
    const f = rel === null ? undefined : files[rel];
    if (f === undefined) {
      throw Object.assign(new Error(`file not found: ${rel ?? path}`), {
        code: "workspace-file/not-found",
      });
    }
    return {
      offset: 1,
      text: f.content,
      lines: f.lines ?? f.content.split("\n").length,
      eof: f.eof ?? true,
      absolutePath: path,
      version: f.version,
      bytes: f.content.length,
    };
  };

  const statHandler: Handler = (args) => {
    const path = String(asRecord(args["location"])["path"] ?? "");
    const rel = relOf(path);
    const f = rel === null ? undefined : files[rel];
    if (f === undefined) {
      throw Object.assign(new Error(`file not found: ${rel ?? path}`), {
        code: "workspace-file/not-found",
      });
    }
    return { absolutePath: path, version: f.version, bytes: f.content.length };
  };

  const searchHandler: Handler = (args) => {
    const q = String(asRecord(args["request"])["query"] ?? "").toLowerCase();
    const matches = Object.keys(files)
      .filter((rel) => rel.toLowerCase().includes(q))
      .map((rel) => ({ path: rel, type: "file" }));
    return { matches, truncated: false, incomplete: false };
  };

  const handlers: Record<string, Handler> = {
    "session/create": (args) => ({
      sessionId: "s-dev",
      agentPreset: asRecord(args["request"])["agentPreset"] ?? "mychat-code",
    }),
    "session/prompt": () => ({ accepted: true }),
    "session/cancel": () => ({ accepted: true }),
    "session/selectModel": (args) => {
      const req = asRecord(args["request"]);
      return {
        selected: {
          provider: String(req["provider"] ?? ""),
          model: String(req["model"] ?? ""),
        },
      };
    },
    "permissionPresets/catalog": () => DEFAULT_CATALOG,
    "permissionPresets/set": (args) => ({
      currentValue: asRecord(args["request"])["preset"] ?? "",
    }),
    "llm/listProviders": () => [{ id: "deepseek", name: "DeepSeek" }],
    "providers/routes.list": () => DEFAULT_ROUTES,
    "providers/defaults.get": () => ({
      defaults: { defaultRoute: "deepseek", defaultModel: "deepseek-chat" },
    }),
    "prefs/getShell": () => ({ codePrefs: null }),
    "prefs/patchShell": () => ({ ok: true }),
    "workspace/create": (args) => {
      const path = String(asRecord(args["request"])["path"] ?? "");
      return {
        workspace: {
          workspaceId: "ws-new",
          path,
          title: "app",
          defaultEnvironmentId: "env-new",
          sessionIds: [],
        },
        created: true,
      };
    },
    "directoryPicker/pick": () => NEW_WS,
    "workspaceFiles/list": listHandler,
    "workspaceFiles/read": readHandler,
    "workspaceFiles/stat": statHandler,
    "workspaceFiles/search": searchHandler,
    "terminal/list": () => [],
    "terminal/create": (args) => {
      const req = asRecord(args["request"]);
      return terminalInfo(String(req["id"] ?? "term-1"));
    },
    "terminal/close": () => null,
    "job/kill": () => ({ outcome: "requested" }),
    "$events/result": (args) => {
      answered.push(args);
      return { ok: true };
    },
    ...opts.rpc,
  };

  const follow: MockStreamSpec =
    opts.follow ??
    ((args) => {
      const address = asRecord(asRecord(args["request"])["address"]);
      const sid = typeof address["sessionId"] === "string" ? address["sessionId"] : "s-dev";
      return (async function* () {
        yield makeSnapshot(sid, opts.records ?? []);
      })();
    });

  const streams: Record<string, MockStreamSpec> = {
    "workspace/follow": opts.workspaceFollow ?? [
      {
        type: "baseline",
        value: {
          items: DEFAULT_WORKSPACES,
          environments: [],
          archivedSessionIds: [],
          pinnedSessionIds: [],
        },
      },
    ],
    "session/follow": follow,
    "job/list": opts.jobs ?? [{ type: "rows", jobs: [] }],
    "job/follow": opts.jobFollow ?? [],
    "workspaceFiles/changes": [],
    "terminal/attach": opts.attach ?? [],
    ...opts.streams,
  };

  const mock: MockKernel = createMockKernel(
    opts.mockState === "starting"
      ? { info: { state: "starting" }, rpc: handlers, streams }
      : { rpc: handlers, streams }
  );
  const mockHost = opts.host ?? createMockHost({ dataRoot: "C:/mock/com.my-chat/v6" });
  const events: PanelEventBus = {
    on: () => () => undefined,
    off: () => undefined,
    emit: () => undefined,
  };
  const i18n: PanelI18n = { locale: "zh-CN", t: (key) => key };
  const navigate = vi.fn();
  const props: PanelProps = {
    panelId: "code",
    params: new URLSearchParams(),
    navigate,
    host: mockHost.host,
    kernel: mock.client,
    i18n,
    events,
  };
  const view = render(<CodePanel {...props} />);
  const callsOf = (ns: string, method: string): JsonObject[] =>
    mock.calls.filter((c) => c.ns === ns && c.method === method).map((c) => c.args);
  const streamCallsOf = (ns: string, method: string): JsonObject[] =>
    mock.streamCalls.filter((c) => c.ns === ns && c.method === method).map((c) => c.args);
  return { mock, mockHost, answered, props, view, files, state, callsOf, streamCallsOf };
}

// ── 测试辅助 ─────────────────────────────────────────────────────────────────

function treeNode(rel: string): HTMLElement {
  const el = screen
    .getAllByTestId("code-tree-node")
    .find((node) => node.getAttribute("data-rel") === rel);
  if (el === undefined) throw new Error(`tree node not found: ${rel}`);
  return el;
}

async function waitTree(): Promise<void> {
  await waitFor(() => expect(screen.getByTestId("code-file-tree")).toBeTruthy());
}

async function openEditor(rel: string, expected: string): Promise<HTMLTextAreaElement> {
  await waitTree();
  fireEvent.click(treeNode(rel));
  await waitFor(() => {
    const el = screen.getByTestId("code-editor") as HTMLTextAreaElement;
    expect(el.value).toContain(expected);
  });
  return screen.getByTestId("code-editor") as HTMLTextAreaElement;
}

async function flush(fn: () => void): Promise<void> {
  await act(async () => {
    fn();
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// ── 用例 ─────────────────────────────────────────────────────────────────────

describe("三态与工作区引导", () => {
  it("内核未就绪 → 占位不崩；恢复 ready 后加载工作区、建 mychat-code 会话并列目录", async () => {
    const { mock, callsOf } = setup({ mockState: "starting" });
    expect(screen.getByTestId("code-kernel-gate").getAttribute("data-state")).toBe("connecting");
    expect(screen.queryByTestId("code-sidebar")).toBeNull();
    await act(async () => {
      mock.setState("ready");
      await Promise.resolve();
    });
    await waitTree();
    expect(screen.getByTestId("code-sidebar")).toBeTruthy();
    expect(screen.getByTestId("code-topbar")).toBeTruthy();
    // 默认工作区 = <v6>/workspace；会话 preset mychat-code；目录 scope = 会话 id。
    expect(callsOf("session", "create")).toEqual([
      { request: { cwd: ROOT, agentPreset: "mychat-code" } },
    ]);
    expect(callsOf("workspaceFiles", "list")[0]).toEqual({
      workspaceFileScopeId: "s-dev",
      location: { path: ROOT },
    });
    // 工作区订阅流：无参 args。
    expect(screen.getByTestId("code-workspace-select")).toBeTruthy();
  });

  it("会话创建失败 → 错误态带错误码；重试后恢复", async () => {
    const { mock, callsOf } = setup({
      rpc: {
        "session/create": () => {
          throw Object.assign(new Error("工作目录不存在"), { code: "session/cwd-invalid" });
        },
      },
    });
    await waitFor(() => expect(screen.getByTestId("code-assistant-session-error")).toBeTruthy());
    expect(screen.getByTestId("code-assistant-session-error").textContent).toContain(
      "session/cwd-invalid"
    );
    expect(screen.getByTestId("code-assistant-status").textContent).toBe("会话异常");
    mock.handle("session", "create", () => ({ sessionId: "s-dev", agentPreset: "mychat-code" }));
    fireEvent.click(screen.getByTestId("code-assistant-session-retry"));
    await waitTree();
    expect(callsOf("session", "create").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByTestId("code-assistant-session-error")).toBeNull();
  });

  it("i18n：壳未注册分片时回退 v6/code.ts zh 文案", async () => {
    setup();
    await waitTree();
    expect(screen.getByText("编码助手")).toBeTruthy();
    expect(screen.getByText("新建终端")).toBeTruthy();
    expect(screen.getByText("工作区")).toBeTruthy();
  });
});

describe("文件树与快速打开", () => {
  it("文件树：目录展开/折叠懒加载（workspaceFiles/list 按目录 path）", async () => {
    const { callsOf } = setup();
    await waitTree();
    expect(screen.getAllByTestId("code-tree-node").map((n) => n.getAttribute("data-rel"))).toEqual([
      "src",
      "README.md",
    ]);
    fireEvent.click(treeNode("src"));
    await waitFor(() => expect(screen.getByText("main.ts")).toBeTruthy());
    expect(screen.getByText("util.ts")).toBeTruthy();
    expect(callsOf("workspaceFiles", "list").map((a) => asRecord(a["location"])["path"])).toContain(
      `${ROOT}/src`
    );
    expect(
      callsOf("workspaceFiles", "list").every((a) => a["workspaceFileScopeId"] === "s-dev")
    ).toBe(true);
    // 再点一次折叠（不发新请求）。
    const before = callsOf("workspaceFiles", "list").length;
    fireEvent.click(treeNode("src"));
    await waitFor(() => expect(screen.queryByText("main.ts")).toBeNull());
    expect(callsOf("workspaceFiles", "list").length).toBe(before);
  });

  it("快速打开：workspaceFiles/search wire 形状 → 命中列表 → 点击打开文件", async () => {
    const { callsOf } = setup();
    await waitTree();
    // 面板内 Ctrl+P 局部快捷键打开快速打开（不占全局键）。
    fireEvent.keyDown(screen.getByTestId("code-sidebar"), { key: "p", ctrlKey: true });
    expect(screen.getByTestId("code-quick-open")).toBeTruthy();
    expect(screen.getByTestId("code-quick-empty")).toBeTruthy();
    fireEvent.change(screen.getByTestId("code-quick-open-input"), { target: { value: "main" } });
    await waitFor(() => expect(screen.getAllByTestId("code-quick-hit")).toHaveLength(1));
    expect(callsOf("workspaceFiles", "search")[0]).toEqual({
      workspaceFileScopeId: "s-dev",
      location: { path: ROOT },
      request: { query: "main", excludedPaths: [], includeHidden: false, respectGitignore: true },
    });
    expect(screen.getByTestId("code-quick-hit").getAttribute("data-rel")).toBe("src/main.ts");
    fireEvent.click(screen.getByTestId("code-quick-hit"));
    await waitFor(() => expect(screen.getByTestId("code-editor")).toBeTruthy());
    expect((screen.getByTestId("code-editor") as HTMLTextAreaElement).value).toBe(
      "export const x = 1;\n"
    );
    expect(screen.queryByTestId("code-quick-open")).toBeNull();
    // 打开文件不重复读盘：再次快速打开同一文件只切已有标签。
    const reads = callsOf("workspaceFiles", "read").length;
    fireEvent.click(screen.getByTestId("code-quick-open-btn"));
    fireEvent.click(screen.getByTestId("code-quick-hit"));
    await waitFor(() => expect(screen.queryByTestId("code-quick-open")).toBeNull());
    expect(callsOf("workspaceFiles", "read").length).toBe(reads);
    expect(screen.getAllByTestId("code-tab")).toHaveLength(1);
  });

  it("目录读取失败 → 错误态显示内核错误码；重试恢复", async () => {
    const { state, callsOf } = setup();
    state.failRootList = true;
    await waitFor(() => expect(screen.getByTestId("code-tree-error")).toBeTruthy());
    expect(screen.getByTestId("code-tree-error").textContent).toContain(
      "workspace-file/host-unavailable"
    );
    state.failRootList = false;
    fireEvent.click(screen.getByTestId("code-tree-retry"));
    await waitTree();
    expect(callsOf("workspaceFiles", "list").length).toBeGreaterThanOrEqual(2);
  });
});

describe("多标签编辑器", () => {
  it("打开/编辑/保存：未保存提示 → host.fs.writeText 落盘 → stat 刷新版本 → 脏标记消失", async () => {
    const { mockHost, callsOf } = setup();
    const editor = await openEditor("README.md", "# Demo");
    expect(editor.getAttribute("data-language")).toBe("markdown");
    expect(screen.getByTestId("code-editor-save").hasAttribute("disabled")).toBe(true);
    fireEvent.change(editor, { target: { value: "# Demo\nchanged\n" } });
    expect(screen.getByTestId("code-tab-dirty")).toBeTruthy();
    expect(screen.getByTestId("code-editor-unsaved")).toBeTruthy();
    expect(screen.getByTestId("code-tab").getAttribute("data-dirty")).toBe("true");
    expect(screen.getByTestId("code-editor-save").hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByTestId("code-editor-save"));
    await waitFor(() => expect(screen.queryByTestId("code-tab-dirty")).toBeNull());
    expect(mockHost.getFile(`${ROOT}/README.md`)).toBe("# Demo\nchanged\n");
    expect(callsOf("workspaceFiles", "stat")[0]).toEqual({
      workspaceFileScopeId: "s-dev",
      location: { path: `${ROOT}/README.md` },
    });
    expect(screen.queryByTestId("code-editor-unsaved")).toBeNull();
    expect(screen.getByTestId("code-editor-save").hasAttribute("disabled")).toBe(true);
  });

  it("Ctrl+S 保存 + 多标签切换 + 关闭未保存标签的确认条（取消 / 不保存并关闭）", async () => {
    const { mockHost, callsOf } = setup();
    const editor = await openEditor("README.md", "# Demo");
    fireEvent.change(editor, { target: { value: "# Demo\nvia-key\n" } });
    fireEvent.keyDown(editor, { key: "s", ctrlKey: true });
    await waitFor(() => expect(mockHost.getFile(`${ROOT}/README.md`)).toBe("# Demo\nvia-key\n"));
    await waitFor(() => expect(screen.queryByTestId("code-tab-dirty")).toBeNull());

    // 打开第二个标签并切换。
    fireEvent.click(treeNode("src"));
    await waitFor(() => expect(screen.getByText("main.ts")).toBeTruthy());
    fireEvent.click(treeNode("src/main.ts"));
    await waitFor(() => expect(screen.getAllByTestId("code-tab")).toHaveLength(2));
    expect(screen.getByTestId("code-editor").getAttribute("data-language")).toBe("ts");
    fireEvent.click(
      within(screen.getAllByTestId("code-tab")[0] as HTMLElement).getByTestId("code-tab-label")
    );
    await waitFor(() =>
      expect((screen.getByTestId("code-editor") as HTMLTextAreaElement).value).toBe(
        "# Demo\nvia-key\n"
      )
    );

    // 未保存 → 关闭 → 确认条；取消保留；丢弃关闭不写盘。
    fireEvent.change(screen.getByTestId("code-editor"), { target: { value: "# Demo\nunsaved\n" } });
    fireEvent.click(
      within(screen.getAllByTestId("code-tab")[0] as HTMLElement).getByTestId("code-tab-close")
    );
    expect(screen.getByTestId("code-close-confirm").textContent).toContain("README.md");
    fireEvent.click(screen.getByTestId("code-close-cancel"));
    expect(screen.queryByTestId("code-close-confirm")).toBeNull();
    expect(screen.getAllByTestId("code-tab")).toHaveLength(2);

    fireEvent.click(
      within(screen.getAllByTestId("code-tab")[0] as HTMLElement).getByTestId("code-tab-close")
    );
    fireEvent.click(screen.getByTestId("code-close-discard"));
    await waitFor(() => expect(screen.getAllByTestId("code-tab")).toHaveLength(1));
    expect(mockHost.getFile(`${ROOT}/README.md`)).toBe("# Demo\nvia-key\n");
    expect(
      callsOf("workspaceFiles", "read").filter(
        (a) => asRecord(a["location"])["path"] === `${ROOT}/README.md`
      )
    ).toHaveLength(1);

    // 保存并关闭：把剩余标签改脏后走「保存并关闭」。
    fireEvent.change(screen.getByTestId("code-editor"), {
      target: { value: "export const x = 9;\n" },
    });
    fireEvent.click(screen.getByTestId("code-tab-close"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("code-close-save"));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryAllByTestId("code-tab")).toHaveLength(0));
    expect(mockHost.getFile(`${ROOT}/src/main.ts`)).toBe("export const x = 9;\n");
    expect(screen.getByTestId("code-editor-empty")).toBeTruthy();
  });

  it("保存失败（宿主越界）→ 错误态带错误码，标签保持未保存", async () => {
    const host = createMockHost({ dataRoot: "C:/mock/com.my-chat/v6" });
    host.host.fs.writeText = async (path: string) => {
      throw Object.assign(
        new Error(`拒绝越界路径（只允许 v6\\files 或 v6\\reports 子树内）: ${path}`),
        {
          code: "host/denied",
        }
      );
    };
    setup({ host });
    const editor = await openEditor("README.md", "# Demo");
    fireEvent.change(editor, { target: { value: "# Demo\nx\n" } });
    fireEvent.click(screen.getByTestId("code-editor-save"));
    await waitFor(() => expect(screen.getByTestId("code-editor-save-error")).toBeTruthy());
    expect(screen.getByTestId("code-editor-save-error").textContent).toContain("host/denied");
    expect(screen.getByTestId("code-tab-dirty")).toBeTruthy();
    expect(screen.getByTestId("code-editor-unsaved")).toBeTruthy();
  });

  it("外部修改检测：未修改自动重载；已修改出冲突横幅，重新加载采用外部版本；忽略保留本地", async () => {
    const hub = makeChangesHub();
    const { files, state } = setup({ streams: { "workspaceFiles/changes": hub.factory } });
    const editor = await openEditor("README.md", "hello");
    expect(editor.value).toBe("# Demo\nhello\n");

    // 1) 未修改：外部变更 → 自动重载（重读文件）。
    files["README.md"] = { content: "# Demo\nexternal-1\n", version: "v-readme-2" };
    await flush(() => {
      hub.push(`${ROOT}/README.md`, {
        kind: "change",
        change: { absolutePath: `${ROOT}/README.md`, version: "v-readme-2" },
      });
    });
    await waitFor(() =>
      expect((screen.getByTestId("code-editor") as HTMLTextAreaElement).value).toContain(
        "external-1"
      )
    );
    expect(screen.queryByTestId("code-external-banner")).toBeNull();

    // 2) 已修改（脏）：外部变更 → 冲突横幅，本地编辑保留。
    fireEvent.change(screen.getByTestId("code-editor"), {
      target: { value: "# Demo\nlocal-edit\n" },
    });
    files["README.md"] = { content: "# Demo\nexternal-2\n", version: "v-readme-3" };
    await flush(() => {
      hub.push(`${ROOT}/README.md`, {
        kind: "change",
        change: { absolutePath: `${ROOT}/README.md`, version: "v-readme-3" },
      });
    });
    await waitFor(() => expect(screen.getByTestId("code-external-banner")).toBeTruthy());
    expect((screen.getByTestId("code-editor") as HTMLTextAreaElement).value).toBe(
      "# Demo\nlocal-edit\n"
    );
    fireEvent.click(screen.getByTestId("code-editor-reload"));
    await waitFor(() =>
      expect((screen.getByTestId("code-editor") as HTMLTextAreaElement).value).toContain(
        "external-2"
      )
    );
    expect(screen.queryByTestId("code-external-banner")).toBeNull();

    // 3) 忽略：保留本地内容并清除横幅。
    fireEvent.change(screen.getByTestId("code-editor"), { target: { value: "# Demo\nlocal-2\n" } });
    files["README.md"] = { content: "# Demo\nexternal-3\n", version: "v-readme-4" };
    await flush(() => {
      hub.push(`${ROOT}/README.md`, {
        kind: "change",
        change: { absolutePath: `${ROOT}/README.md`, version: "v-readme-4" },
      });
    });
    await waitFor(() => expect(screen.getByTestId("code-external-banner")).toBeTruthy());
    fireEvent.click(screen.getByTestId("code-editor-ignore-external"));
    await waitFor(() => expect(screen.queryByTestId("code-external-banner")).toBeNull());
    expect((screen.getByTestId("code-editor") as HTMLTextAreaElement).value).toBe(
      "# Demo\nlocal-2\n"
    );

    // 4) 根目录变化 → 重新列目录，新条目进入变更列表 + 树上变更标记。
    state.extraRootFiles.push("notes.txt");
    await flush(() => {
      hub.push(ROOT, { kind: "change", change: { absolutePath: ROOT, version: "v-root-2" } });
    });
    await waitFor(() => expect(screen.queryByText("notes.txt")).not.toBeNull());
    expect(treeNode("notes.txt").getAttribute("data-changed")).toBe("true");
  });

  it("超长文件（eof=false）→ 只读提示且保存禁用", async () => {
    const { files } = setup();
    files["README.md"] = { content: "# Demo\nline\n", version: "v-readme-1", eof: false, lines: 2 };
    await openEditor("README.md", "# Demo");
    await waitFor(() => expect(screen.getByTestId("code-editor-readonly")).toBeTruthy());
    expect(screen.getByTestId("code-editor-readonly").textContent).toContain("2");
    expect(screen.getByTestId("code-editor").getAttribute("data-readonly")).toBe("true");
    expect(screen.getByTestId("code-editor-save").hasAttribute("disabled")).toBe(true);
  });
});

describe("AI 助手侧栏", () => {
  it("会话发送 wire 形状（{request:{requestId,sessionId,mode,content}}）；权限预设切换；模型选择", async () => {
    const { callsOf } = setup();
    await waitTree();
    await waitFor(() => expect(screen.getByTestId("code-assistant-empty")).toBeTruthy());
    expect(screen.getByTestId("code-assistant-preset").textContent).toBe("mychat-code");
    expect(screen.getByTestId("code-assistant-status").textContent).toBe("空闲");

    fireEvent.change(screen.getByTestId("code-composer-input"), {
      target: { value: "修一下这个 bug" },
    });
    fireEvent.click(screen.getByTestId("code-composer-send"));
    await waitFor(() => expect(callsOf("session", "prompt")).toHaveLength(1));
    const promptArgs = callsOf("session", "prompt")[0] as JsonObject;
    expect(Object.keys(promptArgs)).toEqual(["request"]);
    const req = asRecord(promptArgs["request"]);
    expect(typeof req["requestId"]).toBe("string");
    expect(String(req["requestId"]).length).toBeGreaterThan(4);
    expect(req["sessionId"]).toBe("s-dev");
    expect(req["mode"]).toBe("queue");
    expect(req["content"]).toEqual([{ type: "text", text: "修一下这个 bug" }]);
    expect((screen.getByTestId("code-composer-input") as HTMLTextAreaElement).value).toBe("");
    await waitFor(() =>
      expect(screen.getByTestId("code-assistant-status").textContent).toBe("执行中")
    );

    // 权限预设（顶栏下拉）：permissionPresets/set {request:{sessionId,preset}}。
    fireEvent.change(screen.getByTestId("code-permission-select"), {
      target: { value: "read-only" },
    });
    await waitFor(() => expect(callsOf("permissionPresets", "set")).toHaveLength(1));
    expect(callsOf("permissionPresets", "set")[0]).toEqual({
      request: { sessionId: "s-dev", preset: "read-only" },
    });
    await waitFor(() =>
      expect((screen.getByTestId("code-permission-select") as HTMLSelectElement).value).toBe(
        "read-only"
      )
    );

    // 模型选择（ModelPicker）：session/selectModel {request:{sessionId,provider,model}}。
    fireEvent.change(screen.getByTestId("code-model-select"), {
      target: { value: "deepseek::deepseek-reasoner" },
    });
    await waitFor(() => expect(callsOf("session", "selectModel")).toHaveLength(1));
    expect(callsOf("session", "selectModel")[0]).toEqual({
      request: { sessionId: "s-dev", provider: "deepseek", model: "deepseek-reasoner" },
    });

    // 停止：session/cancel {request:{sessionId}}。
    fireEvent.click(screen.getByTestId("code-assistant-stop"));
    await waitFor(() =>
      expect(callsOf("session", "cancel")).toEqual([{ request: { sessionId: "s-dev" } }])
    );
  });

  it("审批卡：只处理本会话 waterfall；批准 → $events/result allowed-once；拒绝 → rejected；无 diff 预览", async () => {
    const { mock, answered } = setup();
    await waitFor(() => expect(screen.getByTestId("code-assistant-empty")).toBeTruthy());
    await flush(() => {
      mock.emit({ kind: "ready", clientId: "cli-7", host: { home: "h" }, generation: 1 });
    });
    // 其它会话的审批请求被忽略。
    await flush(() => {
      mock.emitWaterfall("approval/request", "ev-x", "other-session", { toolName: "pwsh" });
    });
    expect(screen.queryByTestId("code-approval-card")).toBeNull();

    await flush(() => {
      mock.emitWaterfall("approval/request", "ev-1", "s-dev", {
        toolName: "pwsh",
        callId: "c-1",
        reason: "执行命令授权",
      });
    });
    await waitFor(() => expect(screen.getByTestId("code-approval-card")).toBeTruthy());
    expect(screen.getByTestId("approval-tool").textContent).toBe("pwsh");
    expect(screen.getByTestId("approval-reason").textContent).toContain("执行命令授权");
    expect(screen.queryByTestId("code-approval-diff")).toBeNull();
    fireEvent.click(screen.getByTestId("approval-approve"));
    await waitFor(() => expect(answered).toHaveLength(1));
    expect(answered[0]).toEqual({
      clientId: "cli-7",
      eventId: "ev-1",
      outcome: { kind: "result", value: "allowed-once" },
    });
    await waitFor(() =>
      expect(screen.getByTestId("code-approval-card").getAttribute("data-decision")).toBe(
        "approved"
      )
    );

    await flush(() => {
      mock.emitWaterfall("approval/request", "ev-2", "s-dev", {
        toolName: "fs/delete",
        callId: "c-2",
      });
    });
    await waitFor(() => expect(screen.getByTestId("approval-deny")).toBeTruthy());
    fireEvent.click(screen.getByTestId("approval-deny"));
    await waitFor(() => expect(answered).toHaveLength(2));
    expect(answered[1]).toEqual({
      clientId: "cli-7",
      eventId: "ev-2",
      outcome: { kind: "result", value: "rejected" },
    });
  });

  it("写文件类工具审批 → DiffViewer 变更预览（读取原文件 + 应用新内容）", async () => {
    const { mock, callsOf } = setup();
    await waitTree();
    await flush(() => {
      mock.emit({ kind: "ready", clientId: "cli-9", host: { home: "h" }, generation: 1 });
      mock.emitWaterfall("approval/request", "ev-w", "s-dev", {
        toolName: "fs/write",
        callId: "cw-1",
        reason: "写入文件",
        args: { path: "src/main.ts", content: "export const x = 2;\n" },
      });
    });
    await waitFor(() => expect(screen.getByTestId("code-diff-viewer")).toBeTruthy());
    const diff = screen.getByTestId("code-diff-viewer");
    expect(diff.getAttribute("data-added")).toBe("1");
    expect(diff.getAttribute("data-removed")).toBe("1");
    expect(diff.textContent).toContain("export const x = 2;");
    // 预览读取原文件走 workspaceFiles/read（scope = 会话；path = 工作区根 + 工具参数相对路径）。
    expect(
      callsOf("workspaceFiles", "read").some(
        (a) => asRecord(a["location"])["path"] === `${ROOT}/src/main.ts`
      )
    ).toBe(true);
    expect(screen.getByTestId("code-approval-diff").textContent).toContain("src/main.ts");
  });

  it("提问卡：选择选项并提交 → $events/result value={answers:[{id,selected}]}", async () => {
    const { mock, answered } = setup();
    await waitFor(() => expect(screen.getByTestId("code-assistant-empty")).toBeTruthy());
    await flush(() => {
      mock.emit({ kind: "ready", clientId: "cli-8", host: { home: "h" }, generation: 1 });
      mock.emitWaterfall("user-questions/request", "q-ev", "s-dev", {
        questions: [
          { id: "q1", question: "用哪个方案？", options: [{ label: "方案A" }, { label: "方案B" }] },
        ],
      });
    });
    await waitFor(() => expect(screen.getByTestId("code-question-card")).toBeTruthy());
    expect(screen.getByText("用哪个方案？")).toBeTruthy();
    fireEvent.click(within(screen.getByTestId("question-option-方案A")).getByRole("radio"));
    fireEvent.click(screen.getByTestId("question-submit"));
    await waitFor(() => expect(answered).toHaveLength(1));
    expect(answered[0]).toEqual({
      clientId: "cli-8",
      eventId: "q-ev",
      outcome: { kind: "result", value: { answers: [{ id: "q1", selected: ["方案A"] }] } },
    });
    await waitFor(() =>
      expect(screen.getByTestId("code-question-card").getAttribute("data-answered")).toBe("true")
    );
  });

  it("follow 流：持久消息 + 工具调用卡 + 流式增量（assistant-stream）", async () => {
    const records: JsonValue[] = [
      {
        type: "event",
        event: {
          type: "user/message",
          seq: 1,
          time: 100,
          data: {
            id: "m1",
            role: "user",
            content: [{ type: "text", text: "请帮我改代码" }],
            source: { kind: "user", rpcId: "r1" },
          },
        },
      },
      {
        type: "event",
        event: {
          type: "assistant/message",
          seq: 2,
          time: 200,
          data: {
            turn: 1,
            step: 1,
            message: {
              id: "a1",
              role: "assistant",
              content: [
                { type: "text", text: "好的，我来改" },
                { type: "tool-call", id: "c1", name: "pwsh", arguments: '{"command":"dir"}' },
              ],
            },
          },
        },
      },
      {
        type: "event",
        event: {
          type: "tool/call",
          seq: 3,
          time: 210,
          data: { turn: 1, step: 1, callId: "c1", name: "pwsh", arguments: '{"command":"dir"}' },
        },
      },
      {
        type: "event",
        event: {
          type: "tool/result",
          seq: 4,
          time: 260,
          data: {
            turn: 1,
            step: 1,
            message: {
              role: "tool",
              toolCallId: "c1",
              content: [{ type: "text", text: "dir-output" }],
            },
          },
        },
      },
    ];
    const follow: MockStreamSpec = [
      makeSnapshot("s-dev", records),
      {
        type: "assistant-stream",
        frame: { type: "start", attemptId: "att-1", turn: 2, step: 1, startedAfterSeq: 4 },
      },
      {
        type: "assistant-stream",
        frame: {
          type: "chunk",
          attemptId: "att-1",
          chunk: { type: "block-start", index: 0, blockType: "text" },
        },
      },
      {
        type: "assistant-stream",
        frame: {
          type: "chunk",
          attemptId: "att-1",
          chunk: { type: "text-delta", index: 0, text: "正在生成" },
        },
      },
    ];
    setup({ follow });
    await waitFor(() => expect(screen.getAllByTestId("code-msg").length).toBeGreaterThanOrEqual(3));
    const userMsg = screen
      .getAllByTestId("code-msg")
      .find((m) => m.getAttribute("data-role") === "user");
    expect(userMsg?.textContent).toContain("请帮我改代码");
    const assistantMsg = screen
      .getAllByTestId("code-msg")
      .find((m) => m.getAttribute("data-role") === "assistant");
    expect(assistantMsg?.textContent).toContain("好的，我来改");
    // 工具调用卡（name=pwsh, status=success, 结果 dir-output）。
    expect(screen.getByTestId("code-tool-call")).toBeTruthy();
    expect(screen.getByText("pwsh")).toBeTruthy();
    // 流式消息（data-streaming=true）。
    const live = screen
      .getAllByTestId("code-msg")
      .find((m) => m.getAttribute("data-streaming") === "true");
    expect(live?.textContent).toContain("正在生成");
  });

  it("快捷指令与附带当前文件：把「当前文件：路径 + 内容」拼进 session/prompt", async () => {
    const { callsOf } = setup();
    await openEditor("README.md", "# Demo\nhello");
    // 打开文件后「运行」按钮可用。
    expect(screen.getByTestId("code-run").hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByTestId("code-quick-explain"));
    await waitFor(() => expect(callsOf("session", "prompt")).toHaveLength(1));
    const first = asRecord(callsOf("session", "prompt")[0]?.["request"]);
    const firstText = (first["content"] as Array<{ text?: string }>)[0]?.text ?? "";
    expect(firstText).toContain("请解释当前文件 README.md");
    expect(firstText).toContain("当前文件：README.md");
    expect(firstText).toContain("# Demo\nhello");

    // 附带当前文件开关 + 输入框发送。
    fireEvent.click(screen.getByTestId("code-composer-attach"));
    expect(screen.getByTestId("code-composer-attached").textContent).toContain("README.md");
    fireEvent.change(screen.getByTestId("code-composer-input"), {
      target: { value: "给它加个标题" },
    });
    fireEvent.click(screen.getByTestId("code-composer-send"));
    await waitFor(() => expect(callsOf("session", "prompt")).toHaveLength(2));
    const second = asRecord(callsOf("session", "prompt")[1]?.["request"]);
    const secondText = (second["content"] as Array<{ text?: string }>)[0]?.text ?? "";
    expect(secondText).toContain("给它加个标题");
    expect(secondText).toContain("当前文件：README.md");

    // 顶栏「运行」→ 让助手运行/检查当前文件。
    await waitFor(() =>
      expect(screen.getByTestId("code-run").hasAttribute("disabled")).toBe(false)
    );
    fireEvent.click(screen.getByTestId("code-run"));
    await waitFor(() => expect(callsOf("session", "prompt")).toHaveLength(3));
    const third = asRecord(callsOf("session", "prompt")[2]?.["request"]);
    const thirdText = (third["content"] as Array<{ text?: string }>)[0]?.text ?? "";
    expect(thirdText).toContain("请运行或检查当前文件 README.md");
  });
});

describe("面板区：终端 / 作业 / 变更 / 输出", () => {
  it("终端：新建（terminal/create wire）→ attach 帧写入 xterm（只读）→ 命令经助手执行 → 关闭（terminal/close）", async () => {
    const attachFrames: JsonValue[] = [
      { type: "snapshot", sequence: 0, screen: "PS> ", info: terminalInfo("t"), writable: false },
      { type: "output", sequence: 1, data: "hello-from-terminal\r\n" },
    ];
    const { callsOf, streamCallsOf } = setup({ attach: attachFrames });
    await waitFor(() => expect(screen.getByTestId("code-terminal-empty")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("code-assistant-empty")).toBeTruthy());
    fireEvent.click(screen.getByTestId("code-terminal-new"));
    await waitFor(() => expect(screen.getByTestId("code-terminal-host")).toBeTruthy());
    const createArgs = callsOf("terminal", "create")[0] as JsonObject;
    expect(Object.keys(createArgs).sort()).toEqual(["agentId", "request"]);
    expect(createArgs["agentId"]).toBe("s-dev");
    const termReq = asRecord(createArgs["request"]);
    expect(termReq["cols"]).toBe(80);
    expect(termReq["rows"]).toBe(24);
    expect(String(termReq["id"])).toMatch(/^term-[a-z0-9-]+$/);
    // attach 流 args：{agentId, id}。
    expect(streamCallsOf("terminal", "attach")[0]).toEqual({
      agentId: "s-dev",
      id: String(termReq["id"]),
    });
    // 假 xterm 收到 snapshot + output 文本（只读）。
    await waitFor(() =>
      expect(screen.getByTestId("code-terminal-host").getAttribute("data-written")).toContain(
        "hello-from-terminal"
      )
    );
    expect(screen.getByTestId("code-terminal-host").getAttribute("data-readonly")).toBe("true");
    expect(screen.getByTestId("code-terminal-readonly-note")).toBeTruthy();

    // 终端命令 → 经编码助手执行（session/prompt）。
    fireEvent.change(screen.getByTestId("code-terminal-cmd-input"), {
      target: { value: "npm -v" },
    });
    fireEvent.click(screen.getByTestId("code-terminal-cmd-run"));
    await waitFor(() => expect(callsOf("session", "prompt")).toHaveLength(1));
    const promptReq = asRecord(callsOf("session", "prompt")[0]?.["request"]);
    const promptText = (promptReq["content"] as Array<{ text?: string }>)[0]?.text ?? "";
    expect(promptText).toContain("npm -v");
    expect(promptReq["sessionId"]).toBe("s-dev");
    expect((screen.getByTestId("code-terminal-cmd-input") as HTMLInputElement).value).toBe("");

    // 关闭终端。
    fireEvent.click(screen.getByTestId("code-terminal-close"));
    await waitFor(() => expect(callsOf("terminal", "close")).toHaveLength(1));
    expect(callsOf("terminal", "close")[0]).toEqual({
      agentId: "s-dev",
      id: String(termReq["id"]),
    });
    await waitFor(() => expect(screen.getByTestId("code-terminal-empty")).toBeTruthy());
  });

  it("终端创建失败 → 错误码 UI（terminal/create 拒绝）", async () => {
    setup({
      rpc: {
        "terminal/create": () => {
          throw Object.assign(new Error("终端后端不可用"), { code: "terminal/unavailable" });
        },
      },
    });
    await waitFor(() => expect(screen.getByTestId("code-terminal-empty")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("code-assistant-empty")).toBeTruthy());
    fireEvent.click(screen.getByTestId("code-terminal-new"));
    await waitFor(() => expect(screen.getByTestId("code-terminal-error")).toBeTruthy());
    expect(screen.getByTestId("code-terminal-error").textContent).toContain("terminal/unavailable");
    expect(screen.getByTestId("code-terminal-failed")).toBeTruthy();
  });

  it("作业：job/list 流 → 列表 → job/follow 输出 → job/kill（wire 断言）", async () => {
    const jobs: MockStreamSpec = [
      {
        type: "rows",
        jobs: [
          {
            id: "job-1",
            kind: "bash",
            label: "npm test",
            status: "running",
            progress: "3/10",
            startedAt: 1000,
          },
          { id: "job-2", kind: "bash", label: "build", status: "running", startedAt: 900 },
        ],
      },
    ];
    const jobFollow: MockStreamSpec = [
      {
        type: "opened",
        job: { id: "job-1", kind: "bash", label: "npm test", status: "running" },
        from: 0,
      },
      {
        type: "output",
        chunks: [
          { at: 1, text: "PASS " },
          { at: 2, text: "src/a.test.ts\n" },
        ],
        next: 20,
      },
      {
        type: "status",
        job: { id: "job-1", kind: "bash", label: "npm test", status: "completed", exitCode: 0 },
      },
    ];
    const { callsOf, streamCallsOf } = setup({ jobs, jobFollow });
    await waitTree();
    expect(streamCallsOf("job", "list")[0]).toEqual({ request: { sessionId: "s-dev" } });
    fireEvent.click(screen.getByTestId("code-bottom-tab-jobs"));
    await waitFor(() => expect(screen.getAllByTestId("code-job-row")).toHaveLength(2));
    expect(screen.getByTestId("code-jobs-count").textContent).toBe("2");
    expect(screen.getByText("npm test")).toBeTruthy();
    expect(screen.getByText("3/10")).toBeTruthy();

    // 选中 job-1 → job/follow 流 → 输出拼接 + 状态更新。
    fireEvent.click(screen.getAllByTestId("code-job-select")[0] as HTMLElement);
    await waitFor(() => expect(screen.getByTestId("code-job-output")).toBeTruthy());
    expect(screen.getByTestId("code-job-output").textContent).toBe("PASS src/a.test.ts\n");
    expect(streamCallsOf("job", "follow")[0]).toEqual({
      request: { sessionId: "s-dev", jobId: "job-1" },
    });
    await waitFor(() =>
      expect(screen.getAllByTestId("code-job-row")[0]?.getAttribute("data-status")).toBe(
        "completed"
      )
    );

    // 终止 job-2（仍在运行）。
    const killButtons = screen.getAllByTestId("code-job-kill");
    expect(killButtons).toHaveLength(1);
    fireEvent.click(killButtons[0] as HTMLElement);
    await waitFor(() => expect(callsOf("job", "kill")).toHaveLength(1));
    expect(callsOf("job", "kill")[0]).toEqual({ request: { sessionId: "s-dev", jobId: "job-2" } });
  });

  it("变更列表：助手写文件类工具调用 + 编辑器保存汇入；点击变更打开文件；树节点变更标记", async () => {
    const records: JsonValue[] = [
      ...defaultRecords(),
      {
        type: "event",
        event: {
          type: "tool/call",
          seq: 3,
          time: 210,
          data: {
            turn: 1,
            step: 1,
            callId: "w1",
            name: "fs/edit",
            arguments:
              '{"path":"src/main.ts","old_string":"export const x = 1;","new_string":"export const x = 2;"}',
          },
        },
      },
      {
        type: "event",
        event: {
          type: "tool/result",
          seq: 4,
          time: 260,
          data: {
            turn: 1,
            step: 1,
            message: { role: "tool", toolCallId: "w1", content: [{ type: "text", text: "ok" }] },
          },
        },
      },
    ];
    setup({ records });
    await waitTree();
    // 助手工具调用 → 变更列表（ai）。
    await waitFor(() => expect(screen.getByTestId("code-changes-count").textContent).toBe("1"));
    // 编辑器保存 README → 变更列表（saved）+ 树标记。
    const editor = await openEditor("README.md", "# Demo");
    fireEvent.change(editor, { target: { value: "# Demo\nsaved\n" } });
    fireEvent.click(screen.getByTestId("code-editor-save"));
    await waitFor(() => expect(screen.getByTestId("code-changes-count").textContent).toBe("2"));
    expect(treeNode("README.md").getAttribute("data-changed")).toBe("true");
    expect(treeNode("src").getAttribute("data-changed")).toBe("true");

    fireEvent.click(screen.getByTestId("code-bottom-tab-changes"));
    await waitFor(() => expect(screen.getAllByTestId("code-change-row")).toHaveLength(2));
    const rows = screen.getAllByTestId("code-change-row");
    expect(rows[0]?.getAttribute("data-rel")).toBe("README.md");
    expect(rows[0]?.getAttribute("data-kind")).toBe("saved");
    expect(rows[0]?.textContent).toContain("编辑器");
    expect(rows[1]?.getAttribute("data-rel")).toBe("src/main.ts");
    expect(rows[1]?.getAttribute("data-kind")).toBe("ai");
    expect(rows[1]?.textContent).toContain("助手");

    // 点击变更打开对应文件。
    fireEvent.click(within(rows[1] as HTMLElement).getByTestId("code-change-open"));
    await waitFor(() =>
      expect((screen.getByTestId("code-editor") as HTMLTextAreaElement).value).toContain(
        "export const x = 1;"
      )
    );
  });

  it("输出：编辑器保存与终端创建写入输出日志", async () => {
    setup();
    await openEditor("README.md", "# Demo");
    fireEvent.change(screen.getByTestId("code-editor"), { target: { value: "# Demo\nlog\n" } });
    fireEvent.click(screen.getByTestId("code-editor-save"));
    await waitFor(() => expect(screen.getByTestId("code-changes-count")).toBeTruthy());
    fireEvent.click(screen.getByTestId("code-bottom-tab-output"));
    await waitFor(() =>
      expect(screen.getAllByTestId("code-output-line").length).toBeGreaterThan(0)
    );
    const text = screen.getByTestId("code-output-list").textContent;
    expect(text).toContain("已保存 README.md");
    expect(text).toContain("已创建编码会话：s-dev");
  });
});

describe("工作区切换与添加", () => {
  it("选项 = 本地默认工作区 + 注册工作区；切换 → 新会话 cwd + prefs 持久化", async () => {
    const { callsOf } = setup();
    await waitTree();
    const select = screen.getByTestId("code-workspace-select") as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual([ROOT, DEMO]);
    expect(select.value).toBe(ROOT);

    fireEvent.change(select, { target: { value: DEMO } });
    await waitFor(() =>
      expect(callsOf("session", "create").some((a) => asRecord(a["request"])["cwd"] === DEMO)).toBe(
        true
      )
    );
    const patch = callsOf("prefs", "patchShell");
    expect(patch.length).toBeGreaterThan(0);
    expect(
      asRecord(asRecord(patch[patch.length - 1]?.["patch"])["codePrefs"])["lastWorkspacePath"]
    ).toBe(DEMO);
    // 新工作区重新列目录（旧标签/终端等状态已清空）。
    await waitFor(() =>
      expect(
        callsOf("workspaceFiles", "list").some((a) => asRecord(a["location"])["path"] === DEMO)
      ).toBe(true)
    );
  });

  it("添加工作区：非法路径 → 行内错误；绝对路径 → workspace/create + 切过去；浏览按钮走 directoryPicker/pick", async () => {
    const { callsOf } = setup();
    await waitTree();
    const input = screen.getByTestId("code-workspace-path-input");
    fireEvent.change(input, { target: { value: "relative/path" } });
    fireEvent.click(screen.getByTestId("code-workspace-add"));
    await waitFor(() => expect(screen.getByTestId("code-workspace-error")).toBeTruthy());
    expect(screen.getByTestId("code-workspace-error-code").textContent).toBe("code/invalid-path");
    expect(callsOf("workspace", "create")).toHaveLength(0);

    fireEvent.change(input, { target: { value: "E:/work/app" } });
    fireEvent.click(screen.getByTestId("code-workspace-add"));
    await waitFor(() => expect(callsOf("workspace", "create")).toHaveLength(1));
    expect(callsOf("workspace", "create")[0]).toEqual({ request: { path: "E:/work/app" } });
    await waitFor(() =>
      expect(
        callsOf("session", "create").some((a) => asRecord(a["request"])["cwd"] === "E:/work/app")
      ).toBe(true)
    );
    expect(screen.queryByTestId("code-workspace-error")).toBeNull();

    fireEvent.click(screen.getByTestId("code-workspace-browse"));
    await waitFor(() => expect(callsOf("directoryPicker", "pick")).toHaveLength(1));
    await waitFor(() => expect(callsOf("workspace", "create")).toHaveLength(2));
  });

  it("启动时恢复 codePrefs.lastWorkspacePath（prefs/getShell）", async () => {
    const { callsOf } = setup({
      rpc: { "prefs/getShell": () => ({ codePrefs: { lastWorkspacePath: DEMO } }) },
    });
    await waitTree();
    expect(callsOf("session", "create")[0]).toEqual({
      request: { cwd: DEMO, agentPreset: "mychat-code" },
    });
    expect((screen.getByTestId("code-workspace-select") as HTMLSelectElement).value).toBe(DEMO);
  });
});

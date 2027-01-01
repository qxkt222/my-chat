// panels/code/useCode.ts — 代码/终端面板控制器（W9-D）。
// 状态 + 动作集中在一个 hook：工作区（workspace/follow）、会话（session/create，preset mychat-code，cwd = 工作区）、
// 文件树（workspaceFiles/list + changes 监视）、多标签编辑器（workspaceFiles/read|stat；保存走 host.fs.writeText 白名单）、
// 快速打开（workspaceFiles/search）、终端（terminal/create|attach|close|list；attach 输出只读）、作业（job/list|follow|kill）、
// 变更列表（编辑器保存 / 监视帧 / 助手写文件类工具调用）、AI 侧栏（session/follow + $events 审批/提问 + permissionPresets + 模型）。
//
// 并发约定（W8 教训）：ref 一律在 render 期同步（sessionIdRef / activePathRef / tabsRef / activeTabRef 等），
// 异步监听器与动作读最新渲染的 ref 或闭包 state；长命流在 AbortSignal 上取消，不跨工作区/会话串数据。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KernelConnState, KernelStatus } from "@/kernel/types";
import type { QuestionAnswer } from "@/ui/kit";
import {
  applyFollowFrame,
  createEmptyConversation,
  isSnapshotFrame,
  rec,
  str,
  toolCallList,
} from "@/panels/chat/conversation";
import {
  allQuestionsAnswered,
  approvalOutcomeValue,
  buildQuestionAnswersValue,
  describeError,
  mapApprovalWaterfall,
  mapQuestionWaterfall,
  modelChoiceId,
  newRequestId,
  normalizePermissionCatalog,
  normalizeProviderDefaults,
  normalizeProviderIds,
  normalizeRoutes,
  parseModelChoiceId,
} from "@/panels/chat/logic";
import type {
  ConversationState,
  ModelChoiceView,
  ModelSelectionView,
  PendingApprovalView,
  PendingQuestionView,
  PermissionCatalogView,
  ProviderDefaultsView,
} from "@/panels/chat/types";
import type { PanelProps } from "../types";
import * as api from "./api";
import { createCodeT, type CodeT } from "./i18n";
import {
  CODE_AGENT_PRESET,
  applyWorkspaceFollow,
  basename,
  buildFileContextBlock,
  buildWorkspaceOptions,
  errorParts,
  formatError,
  isAbsolutePath,
  isProbablyBinary,
  joinAbs,
  joinRel,
  languageForPath,
  normalizeJob,
  quickPromptKey,
  rankQuickHits,
  relFromAbs,
  sortTreeEntries,
  terminalStatusFromInfo,
  toolCallPaths,
  upsertChange,
  type QuickAskKind,
} from "./logic";
import type {
  ApprovalView,
  BottomTab,
  ChangeRow,
  CodeError,
  DirState,
  EditorTab,
  JobRow,
  OutputLine,
  QuickHit,
  QuestionView,
  QuickOpenState,
  RegisteredWorkspace,
  TerminalInfoView,
  TerminalTab,
  TreeNode,
  WorkspaceOption,
} from "./types";

let outputSeq = 0;
let terminalSeq = 0;

const EMPTY_QUICK: QuickOpenState = { query: "", status: "idle", hits: [], error: null };
const EVENT_FILTER = ["approval/request", "user-questions/request"];

export type SessionStatus = "idle" | "creating" | "ready" | "error";
export type ConvStatus = "idle" | "loading" | "ready" | "error";
export type JobFollowStatus = "idle" | "loading" | "ready" | "error";

export interface CodeController {
  t: CodeT;
  kernelState: KernelConnState;
  // 工作区
  workspaces: WorkspaceOption[];
  activeWorkspace: WorkspaceOption | null;
  activePath: string | null;
  defaultWorkspacePath: string | null;
  workspaceError: CodeError | null;
  workspaceBusy: boolean;
  switchWorkspace(path: string): void;
  addWorkspace(path: string): Promise<boolean>;
  pickWorkspace(): Promise<void>;
  dismissWorkspaceError(): void;
  // 会话
  sessionId: string | null;
  sessionStatus: SessionStatus;
  sessionError: CodeError | null;
  retrySession(): void;
  // 文件树
  tree: Record<string, DirState>;
  expanded: Record<string, boolean>;
  toggleDir(rel: string): void;
  refreshDir(rel: string): void;
  // 快速打开
  quick: QuickOpenState;
  quickOpen: boolean;
  openQuick(): void;
  closeQuick(): void;
  setQuickQuery(query: string): void;
  // 编辑器
  tabs: EditorTab[];
  activeTab: EditorTab | null;
  activeTabPath: string | null;
  closeConfirmPath: string | null;
  openFile(rel: string): void;
  selectTab(path: string): void;
  closeTab(path: string): void;
  confirmClose(path: string, save: boolean): void;
  cancelClose(): void;
  editTab(path: string, content: string): void;
  saveTab(path?: string): Promise<boolean>;
  reloadTabAction(path: string): void;
  ignoreExternal(path: string): void;
  // 面板区
  bottomTab: BottomTab;
  setBottomTab(tab: BottomTab): void;
  output: OutputLine[];
  // 终端
  terminals: TerminalTab[];
  activeTerminalId: string | null;
  selectTerminal(id: string): void;
  createTerminal(): Promise<void>;
  closeTerminal(id: string): Promise<void>;
  terminalCmd: string;
  setTerminalCmd(value: string): void;
  runTerminalCmd(): Promise<boolean>;
  terminalError: CodeError | null;
  onTerminalInfo(id: string, info: TerminalInfoView): void;
  onTerminalError(id: string, message: string): void;
  // 作业
  jobs: JobRow[];
  jobsError: CodeError | null;
  selectedJobId: string | null;
  selectJob(id: string): void;
  jobOutput: string;
  jobFollowStatus: JobFollowStatus;
  jobFollowError: CodeError | null;
  killingJobId: string | null;
  killJob(id: string): Promise<void>;
  // 变更
  changes: ChangeRow[];
  // AI 助手
  conv: ConversationState;
  convStatus: ConvStatus;
  convError: CodeError | null;
  approvals: ApprovalView[];
  questions: QuestionView[];
  catalog: PermissionCatalogView;
  modelOptions: Array<{ id: string; label: string }>;
  currentModelId: string;
  effectivePermission: string;
  sending: boolean;
  promptText: string;
  setPromptText(value: string): void;
  attachFile: boolean;
  setAttachFile(value: boolean): void;
  assistantNotice: string | null;
  dismissNotice(): void;
  sendComposer(): Promise<boolean>;
  quickAsk(kind: QuickAskKind): Promise<void>;
  runActiveFile(): Promise<void>;
  stopTurn(): Promise<void>;
  selectPermission(preset: string): Promise<void>;
  selectModel(choiceId: string): Promise<void>;
  approve(eventId: string, decision: "approve" | "deny"): Promise<void>;
  answerQuestion(eventId: string, questionId: string, answer: QuestionAnswer): void;
  skipQuestion(eventId: string, questionId: string): void;
  runDisabledReason: "ok" | "no-file" | "no-session" | "sending";
  quickDisabled: boolean;
}

export function useCode(props: PanelProps): CodeController {
  const { kernel, host, i18n } = props;
  const locale = i18n.locale;
  // locale 参与依赖：壳语言切换时重建翻译器（createCodeT 按 locale 选 zh/en 分片）。
  const t = useMemo(() => createCodeT({ ...i18n, locale }), [i18n, locale]);

  // ── 内核状态 ──
  const [kernelStatus, setKernelStatus] = useState<KernelStatus>(() => kernel.status());
  useEffect(() => {
    setKernelStatus(kernel.status());
    return kernel.subscribeStatus((s) => {
      setKernelStatus(s);
    });
  }, [kernel]);
  const kernelState: KernelConnState = kernelStatus.state;
  const kernelUsable = kernelState === "ready" || kernelState === "degraded";
  // 宿主桥引用在 render 期同步：壳的 PanelHost 每次重渲染都会重新 narrow host（新对象身份），
  // 启动 effect 读 ref 而不是把 host 放进依赖，避免无关的壳重渲染反复重开工作区订阅/重读偏好。
  const hostRef = useRef(host);
  hostRef.current = host;

  // ── 输出日志 ──
  const [output, setOutput] = useState<OutputLine[]>([]);
  const log = useCallback((level: OutputLine["level"], text: string): void => {
    outputSeq += 1;
    const line: OutputLine = { id: outputSeq, at: Date.now(), level, text };
    setOutput((prev) => [...prev.slice(-199), line]);
  }, []);

  // ── 工作区 ──
  const [registeredWorkspaces, setRegisteredWorkspaces] = useState<RegisteredWorkspace[]>([]);
  const [defaultWorkspacePath, setDefaultWorkspacePath] = useState<string | null>(null);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [workspaceError, setWorkspaceError] = useState<CodeError | null>(null);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const activePathRef = useRef<string | null>(null);
  activePathRef.current = activePath;

  const defaultTitle = t("panel.code.workspace.defaultTitle");
  const workspaceOptions = useMemo(
    () => buildWorkspaceOptions(registeredWorkspaces, defaultWorkspacePath, defaultTitle),
    [registeredWorkspaces, defaultWorkspacePath, defaultTitle]
  );
  const activeWorkspace = useMemo(
    () => workspaceOptions.find((w) => w.path === activePath) ?? null,
    [workspaceOptions, activePath]
  );

  // ── 会话（每工作区一个 mychat-code 会话 = 文件 scope + 助手会话）──
  const [sessionByPath, setSessionByPath] = useState<Record<string, string>>({});
  const [sessionError, setSessionError] = useState<{ path: string; error: CodeError } | null>(null);
  const [sessionRetry, setSessionRetry] = useState(0);
  const creatingRef = useRef<string | null>(null);
  const sessionId = activePath !== null ? (sessionByPath[activePath] ?? null) : null;
  const sessionIdRef = useRef<string | null>(null);
  sessionIdRef.current = sessionId;
  const sessionStatus: SessionStatus =
    sessionId !== null
      ? "ready"
      : activePath === null
        ? "idle"
        : sessionError !== null && sessionError.path === activePath
          ? "error"
          : "creating";

  // ── 启动：宿主数据根（默认工作区）+ codePrefs + 工作区订阅 + 可选配置 ──
  useEffect(() => {
    if (!kernelUsable) return;
    const ac = new AbortController();
    let live = true;
    void (async () => {
      let root: string | null = null;
      try {
        const r = await hostRef.current.fs.dataRoot();
        if (typeof r === "string" && r.trim() !== "") root = r.replace(/[\\/]+$/, "");
      } catch {
        root = null;
      }
      if (!live) return;
      const defPath = root !== null ? `${root}/workspace` : null;
      setDefaultWorkspacePath(defPath);
      let last: string | null = null;
      try {
        const shell = await api.getShellPrefs(kernel);
        const cp = rec(shell["codePrefs"]);
        last = str(cp["lastWorkspacePath"]);
      } catch {
        last = null;
      }
      if (!live) return;
      setActivePath((prev) => prev ?? (last !== null && isAbsolutePath(last) ? last : defPath));
    })();
    void (async () => {
      try {
        for await (const frame of api.followWorkspaces(kernel, ac.signal)) {
          if (!live || ac.signal.aborted) break;
          setRegisteredWorkspaces((prev) => applyWorkspaceFollow(prev, frame));
        }
      } catch (err) {
        if (live && !ac.signal.aborted) {
          log(
            "warn",
            t("panel.code.output.workspaceFollowFailed", { message: describeError(err) })
          );
        }
      }
    })();
    void (async () => {
      const [catRes, routesRes, provRes, defRes] = await Promise.allSettled([
        api.permissionCatalog(kernel),
        api.listRoutes(kernel),
        api.listLlmProviders(kernel),
        api.getProviderDefaults(kernel),
      ]);
      if (!live) return;
      if (catRes.status === "fulfilled") setCatalog(normalizePermissionCatalog(catRes.value));
      if (routesRes.status === "fulfilled") {
        const ids = provRes.status === "fulfilled" ? normalizeProviderIds(provRes.value) : null;
        setRoutes(normalizeRoutes(routesRes.value, ids));
      }
      if (defRes.status === "fulfilled") setDefaults(normalizeProviderDefaults(defRes.value));
    })();
    return () => {
      live = false;
      ac.abort();
    };
  }, [kernelUsable, kernel, log, t]);

  // ── 确保当前工作区有会话（preset mychat-code；cwd = 工作区路径）──
  useEffect(() => {
    if (!kernelUsable || activePath === null) return;
    if (sessionByPath[activePath] !== undefined) return;
    if (creatingRef.current === activePath) return;
    creatingRef.current = activePath;
    let cancelled = false;
    void (async () => {
      try {
        const res = await api.createSession(kernel, {
          cwd: activePath,
          agentPreset: CODE_AGENT_PRESET,
        });
        if (res.sessionId === "") {
          throw Object.assign(new Error("session/create returned no sessionId"), {
            code: "session/create-empty",
          });
        }
        if (cancelled) return;
        setSessionByPath((prev) => ({ ...prev, [activePath]: res.sessionId }));
        setSessionError((prev) => (prev !== null && prev.path === activePath ? null : prev));
        log("info", t("panel.code.output.sessionCreated", { sessionId: res.sessionId }));
      } catch (err) {
        if (cancelled) return;
        const error = errorParts(err);
        setSessionError({ path: activePath, error });
        log("error", t("panel.code.output.sessionFailed", { message: formatError(error) }));
      } finally {
        if (creatingRef.current === activePath) creatingRef.current = null;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [kernelUsable, activePath, sessionByPath, kernel, log, t, sessionRetry]);

  const switchWorkspace = (path: string): void => {
    if (path === "" || path === activePath) return;
    setActivePath(path);
    setWorkspaceError(null);
    log("info", t("panel.code.output.workspaceSwitched", { path }));
    void api.patchCodePrefs(kernel, { lastWorkspacePath: path }).catch(() => undefined);
  };

  const addWorkspace = async (rawPath: string): Promise<boolean> => {
    const path = rawPath.trim();
    setWorkspaceError(null);
    if (path === "" || !isAbsolutePath(path)) {
      setWorkspaceError({
        code: "code/invalid-path",
        message: t("panel.code.workspace.invalidPath"),
      });
      return false;
    }
    setWorkspaceBusy(true);
    try {
      const res = await api.createWorkspace(kernel, path);
      const target = res.path !== "" ? res.path : path;
      setActivePath(target);
      log("info", t("panel.code.output.workspaceAdded", { path: target }));
      void api.patchCodePrefs(kernel, { lastWorkspacePath: target }).catch(() => undefined);
      return true;
    } catch (err) {
      setWorkspaceError(errorParts(err));
      return false;
    } finally {
      setWorkspaceBusy(false);
    }
  };

  const pickWorkspace = async (): Promise<void> => {
    setWorkspaceError(null);
    try {
      const path = await api.pickDirectory(kernel);
      if (path !== null) await addWorkspace(path);
    } catch (err) {
      setWorkspaceError(errorParts(err));
    }
  };

  const dismissWorkspaceError = (): void => {
    setWorkspaceError(null);
  };

  const retrySession = (): void => {
    setSessionError(null);
    creatingRef.current = null;
    setSessionRetry((n) => n + 1);
  };

  // ── 文件树 ──
  const [tree, setTree] = useState<Record<string, DirState>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const treeRef = useRef<Record<string, DirState>>({});
  treeRef.current = tree;
  const [quick, setQuick] = useState<QuickOpenState>(EMPTY_QUICK);
  const [quickOpen, setQuickOpen] = useState(false);
  const quickSeqRef = useRef(0);
  const [changes, setChanges] = useState<ChangeRow[]>([]);

  const requestDir = useCallback(
    async (session: string, rootPath: string, rel: string): Promise<void> => {
      setTree((prev) => {
        const old = prev[rel];
        return {
          ...prev,
          [rel]: {
            status: "loading",
            entries: old?.entries ?? [],
            truncated: old?.truncated ?? false,
            error: null,
          },
        };
      });
      try {
        const res = await api.listDirectory(kernel, session, joinAbs(rootPath, rel));
        const entries: TreeNode[] = sortTreeEntries(
          res.entries.map((e) => ({
            rel: joinRel(rel, e.name),
            name: e.name,
            type: e.type,
            size: e.size,
          }))
        );
        setTree((prev) => ({
          ...prev,
          [rel]: { status: "ready", entries, truncated: res.truncated, error: null },
        }));
        if (rel === "") {
          const old = treeRef.current[""];
          if (old !== undefined && old.status === "ready") {
            const now = Date.now();
            const prevNames = new Set(old.entries.map((e) => e.name));
            const nextNames = new Set(entries.map((e) => e.name));
            for (const e of entries) {
              if (prevNames.has(e.name)) continue;
              setChanges((rows) =>
                upsertChange(rows, {
                  path: joinAbs(rootPath, e.rel),
                  rel: e.rel,
                  kind: "changed",
                  sources: ["watch"],
                  at: now,
                })
              );
              log("info", t("panel.code.output.externalChange", { path: e.rel }));
            }
            for (const e of old.entries) {
              if (nextNames.has(e.name)) continue;
              setChanges((rows) =>
                upsertChange(rows, {
                  path: joinAbs(rootPath, e.rel),
                  rel: e.rel,
                  kind: "deleted",
                  sources: ["watch"],
                  at: now,
                })
              );
              log("info", t("panel.code.output.externalChange", { path: e.rel }));
            }
          }
        }
      } catch (err) {
        const error = errorParts(err);
        setTree((prev) => ({
          ...prev,
          [rel]: { status: "error", entries: [], truncated: false, error },
        }));
        log("error", t("panel.code.output.dirListingFailed", { message: formatError(error) }));
      }
    },
    [kernel, log, t]
  );

  // 根目录列表（会话就绪后）。
  useEffect(() => {
    if (!kernelUsable || sessionId === null || activePath === null) return;
    void requestDir(sessionId, activePath, "");
  }, [kernelUsable, sessionId, activePath, requestDir]);

  // 根目录监视：目录条目变化 → 重新列目录（差异进变更列表）。
  useEffect(() => {
    if (!kernelUsable || sessionId === null || activePath === null) return;
    const ac = new AbortController();
    let live = true;
    void (async () => {
      try {
        for await (const frame of api.watchChanges(kernel, sessionId, activePath, ac.signal)) {
          if (!live || ac.signal.aborted) break;
          const f = rec(frame);
          if (str(f["kind"]) !== "change") continue;
          if (rec(f["change"])["absent"] === true) continue;
          await requestDir(sessionId, activePath, "");
        }
      } catch {
        // 监视不可用（远程主机等）：忽略，手动刷新仍可用。
      }
    })();
    return () => {
      live = false;
      ac.abort();
    };
  }, [kernelUsable, sessionId, activePath, kernel, requestDir]);

  const toggleDir = (rel: string): void => {
    const isOpen = expanded[rel] === true;
    setExpanded((prev) => {
      const next = { ...prev };
      if (isOpen) delete next[rel];
      else next[rel] = true;
      return next;
    });
    const current = tree[rel];
    if (!isOpen && (current === undefined || current.status === "error")) {
      const sid = sessionIdRef.current;
      const root = activePathRef.current;
      if (sid !== null && root !== null) void requestDir(sid, root, rel);
    }
  };

  const refreshDir = (rel: string): void => {
    const sid = sessionIdRef.current;
    const root = activePathRef.current;
    if (sid !== null && root !== null) void requestDir(sid, root, rel);
  };

  // ── 快速打开（workspaceFiles/search）──
  const setQuickQuery = (query: string): void => {
    const seq = quickSeqRef.current + 1;
    quickSeqRef.current = seq;
    const trimmed = query.trim();
    if (trimmed === "") {
      setQuick({ query, status: "idle", hits: [], error: null });
      return;
    }
    const sid = sessionIdRef.current;
    const root = activePathRef.current;
    setQuick((prev) => ({ ...prev, query, status: "searching", error: null }));
    if (sid === null || root === null) {
      setQuick({
        query,
        status: "error",
        hits: [],
        error: { code: "code/no-session", message: t("panel.code.assistant.noSession") },
      });
      return;
    }
    void (async () => {
      try {
        const res = await api.searchFiles(kernel, sid, root, trimmed);
        if (quickSeqRef.current !== seq) return;
        const hits: QuickHit[] = res.matches
          .filter((m) => m.type === "file")
          .map((m) => ({ rel: m.path, name: basename(m.path) }));
        setQuick({ query, status: "ready", hits: rankQuickHits(hits, trimmed), error: null });
      } catch (err) {
        if (quickSeqRef.current !== seq) return;
        setQuick({ query, status: "error", hits: [], error: errorParts(err) });
      }
    })();
  };

  const openQuick = (): void => {
    setQuickOpen(true);
  };
  const closeQuick = (): void => {
    setQuickOpen(false);
  };

  // ── 编辑器标签 ──
  const [tabs, setTabs] = useState<EditorTab[]>([]);
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null);
  const [closeConfirmPath, setCloseConfirmPath] = useState<string | null>(null);
  const tabsRef = useRef<EditorTab[]>([]);
  tabsRef.current = tabs;
  const activeTab = useMemo(
    () => tabs.find((tab) => tab.path === activeTabPath) ?? null,
    [tabs, activeTabPath]
  );
  const activeTabRef = useRef<EditorTab | null>(null);
  activeTabRef.current = activeTab;

  const openFile = (relInput: string): void => {
    const sid = sessionIdRef.current;
    const root = activePathRef.current;
    if (sid === null || root === null) return;
    const rel = relInput.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
    if (rel === "") return;
    const path = joinAbs(root, rel);
    setQuickOpen(false);
    setCloseConfirmPath(null);
    const existing = tabsRef.current.find((tab) => tab.path === path);
    if (existing !== undefined) {
      setActiveTabPath(path);
      return;
    }
    const name = basename(rel);
    const tab: EditorTab = {
      path,
      rel,
      name,
      language: languageForPath(name),
      status: "loading",
      error: null,
      content: "",
      saved: "",
      version: null,
      readOnly: false,
      readOnlyReason: null,
      shownLines: 0,
      external: null,
      saving: false,
      saveError: null,
    };
    setTabs((prev) => [...prev, tab]);
    setActiveTabPath(path);
    void (async () => {
      try {
        const res = await api.readFile(kernel, sid, path);
        const binary = isProbablyBinary(res.text);
        const truncated = !res.eof;
        setTabs((prev) =>
          prev.map((x) =>
            x.path === path
              ? {
                  ...x,
                  status: "ready",
                  error: null,
                  content: res.text,
                  saved: res.text,
                  version: res.version,
                  readOnly: binary || truncated,
                  readOnlyReason: binary ? "binary" : truncated ? "truncated" : null,
                  shownLines: res.lines,
                  external: null,
                }
              : x
          )
        );
        log("info", t("panel.code.output.fileOpened", { path: rel }));
      } catch (err) {
        const error = errorParts(err);
        setTabs((prev) =>
          prev.map((x) => (x.path === path ? { ...x, status: "error", error } : x))
        );
        log(
          "error",
          t("panel.code.output.fileOpenedFailed", { path: rel, message: formatError(error) })
        );
      }
    })();
  };

  const selectTab = (path: string): void => {
    setActiveTabPath(path);
    setCloseConfirmPath(null);
  };

  const editTab = (path: string, content: string): void => {
    setTabs((prev) => prev.map((tab) => (tab.path === path ? { ...tab, content } : tab)));
  };

  const saveTab = async (pathInput?: string): Promise<boolean> => {
    const path = pathInput ?? activeTabRef.current?.path ?? null;
    if (path === null) return false;
    const tab = tabsRef.current.find((x) => x.path === path);
    if (tab === undefined || tab.status !== "ready" || tab.readOnly || tab.saving) return false;
    setTabs((prev) =>
      prev.map((x) => (x.path === path ? { ...x, saving: true, saveError: null } : x))
    );
    try {
      await host.fs.writeText(tab.path, tab.content);
      setTabs((prev) =>
        prev.map((x) =>
          x.path === path
            ? { ...x, saving: false, saved: tab.content, saveError: null, external: null }
            : x
        )
      );
      setChanges((rows) =>
        upsertChange(rows, {
          path: tab.path,
          rel: tab.rel,
          kind: "saved",
          sources: ["editor"],
          at: Date.now(),
        })
      );
      log("info", t("panel.code.output.fileSaved", { path: tab.rel }));
      const sid = sessionIdRef.current;
      if (sid !== null) {
        try {
          const st = await api.statFile(kernel, sid, tab.path);
          setTabs((prev) =>
            prev.map((x) =>
              x.path === path && x.version !== st.version ? { ...x, version: st.version } : x
            )
          );
        } catch {
          // 版本令牌刷新失败不阻断保存。
        }
      }
      return true;
    } catch (err) {
      const error = errorParts(err);
      setTabs((prev) =>
        prev.map((x) => (x.path === path ? { ...x, saving: false, saveError: error } : x))
      );
      log(
        "error",
        t("panel.code.output.fileSaveFailed", { path: tab.rel, message: formatError(error) })
      );
      return false;
    }
  };

  const reloadTabFromDisk = useCallback(
    async (path: string, announce: boolean): Promise<void> => {
      const sid = sessionIdRef.current;
      if (sid === null) return;
      try {
        const res = await api.readFile(kernel, sid, path);
        const binary = isProbablyBinary(res.text);
        const truncated = !res.eof;
        setTabs((prev) =>
          prev.map((tab) =>
            tab.path === path
              ? {
                  ...tab,
                  status: "ready",
                  error: null,
                  content: res.text,
                  saved: res.text,
                  version: res.version,
                  readOnly: binary || truncated,
                  readOnlyReason: binary ? "binary" : truncated ? "truncated" : null,
                  shownLines: res.lines,
                  external: null,
                  saveError: null,
                }
              : tab
          )
        );
        if (announce) log("info", t("panel.code.output.externalChange", { path: basename(path) }));
      } catch (err) {
        const error = errorParts(err);
        setTabs((prev) =>
          prev.map((tab) => (tab.path === path ? { ...tab, status: "error", error } : tab))
        );
        log(
          "error",
          t("panel.code.output.fileOpenedFailed", {
            path: basename(path),
            message: formatError(error),
          })
        );
      }
    },
    [kernel, log, t]
  );

  const reloadTabAction = (path: string): void => {
    void reloadTabFromDisk(path, false);
  };

  const ignoreExternal = (path: string): void => {
    setTabs((prev) =>
      prev.map((tab) => {
        if (tab.path !== path) return tab;
        const version =
          tab.external !== null && !tab.external.absent && tab.external.version !== ""
            ? tab.external.version
            : tab.version;
        return { ...tab, version, external: null };
      })
    );
  };

  const removeTab = (path: string): void => {
    const current = tabsRef.current;
    const idx = current.findIndex((tab) => tab.path === path);
    const next = current[idx + 1] ?? current[idx - 1] ?? null;
    setTabs(current.filter((tab) => tab.path !== path));
    setCloseConfirmPath((prev) => (prev === path ? null : prev));
    setActiveTabPath((prev) => (prev !== path ? prev : next !== null ? next.path : null));
  };

  const closeTab = (path: string): void => {
    const tab = tabsRef.current.find((x) => x.path === path);
    if (tab === undefined) return;
    if (tab.content !== tab.saved) {
      setCloseConfirmPath(path);
      return;
    }
    removeTab(path);
  };

  const confirmClose = (path: string, save: boolean): void => {
    if (!save) {
      removeTab(path);
      return;
    }
    void (async () => {
      const ok = await saveTab(path);
      if (ok) removeTab(path);
      else setCloseConfirmPath(null);
    })();
  };

  const cancelClose = (): void => {
    setCloseConfirmPath(null);
  };

  // 打开文件的监视：外部修改检测（未脏 → 自动重载；已脏 → 标记冲突，等待用户选择）。
  const openPathsKey = tabs.map((tab) => tab.path).join("\n");
  useEffect(() => {
    if (!kernelUsable || sessionId === null || openPathsKey === "") return;
    const ac = new AbortController();
    let live = true;
    const paths = openPathsKey.split("\n").filter((p) => p !== "");
    for (const path of paths) {
      void (async () => {
        try {
          for await (const frame of api.watchChanges(kernel, sessionId, path, ac.signal)) {
            if (!live || ac.signal.aborted) break;
            const f = rec(frame);
            if (str(f["kind"]) !== "change") continue;
            const change = rec(f["change"]);
            const tab = tabsRef.current.find((x) => x.path === path);
            if (tab === undefined || tab.status !== "ready") continue;
            if (change["absent"] === true) {
              setTabs((prev) =>
                prev.map((x) =>
                  x.path === path ? { ...x, external: { version: "", absent: true } } : x
                )
              );
              continue;
            }
            const version = str(change["version"]) ?? "";
            if (version === "" || version === tab.version) continue;
            if (tab.content !== tab.saved) {
              setTabs((prev) =>
                prev.map((x) =>
                  x.path === path ? { ...x, external: { version, absent: false } } : x
                )
              );
              log("info", t("panel.code.output.externalChange", { path: tab.rel }));
            } else {
              void reloadTabFromDisk(path, true);
            }
          }
        } catch {
          // 监视不可用：忽略（手动刷新按钮仍可用）。
        }
      })();
    }
    return () => {
      live = false;
      ac.abort();
    };
  }, [kernelUsable, sessionId, kernel, openPathsKey, reloadTabFromDisk, log, t]);

  // ── 面板区 / 终端 / 作业 ──
  const [bottomTab, setBottomTab] = useState<BottomTab>("terminal");
  const [terminals, setTerminals] = useState<TerminalTab[]>([]);
  const terminalsRef = useRef<TerminalTab[]>([]);
  terminalsRef.current = terminals;
  const [activeTerminalId, setActiveTerminalId] = useState<string | null>(null);
  const activeTerminalIdRef = useRef<string | null>(null);
  activeTerminalIdRef.current = activeTerminalId;
  const [terminalCmd, setTerminalCmd] = useState("");
  const [terminalError, setTerminalError] = useState<CodeError | null>(null);
  const creatingTerminalRef = useRef(false);

  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [jobsError, setJobsError] = useState<CodeError | null>(null);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const selectedJobIdRef = useRef<string | null>(null);
  selectedJobIdRef.current = selectedJobId;
  const [jobOutput, setJobOutput] = useState("");
  const [jobFollowStatus, setJobFollowStatus] = useState<JobFollowStatus>("idle");
  const [jobFollowError, setJobFollowError] = useState<CodeError | null>(null);
  const [killingJobId, setKillingJobId] = useState<string | null>(null);

  // 切换工作区：清空工作区级状态（树/标签/终端/作业/变更/快速打开）。
  useEffect(() => {
    setTree({});
    setExpanded({});
    setTabs([]);
    setActiveTabPath(null);
    setCloseConfirmPath(null);
    setTerminals([]);
    setActiveTerminalId(null);
    setTerminalCmd("");
    setTerminalError(null);
    setJobs([]);
    setJobsError(null);
    setSelectedJobId(null);
    setJobOutput("");
    setJobFollowStatus("idle");
    setJobFollowError(null);
    setKillingJobId(null);
    setChanges([]);
    setQuick(EMPTY_QUICK);
    setQuickOpen(false);
    quickSeqRef.current += 1;
  }, [activePath]);

  // 会话就绪：终端列表 + 作业列表流。
  useEffect(() => {
    if (!kernelUsable || sessionId === null) return;
    let live = true;
    void (async () => {
      try {
        const list = await api.listTerminals(kernel, sessionId);
        if (!live) return;
        setTerminals((prev) => {
          const existing = new Set(prev.map((tab) => tab.id));
          const added: TerminalTab[] = [];
          for (const info of list) {
            if (existing.has(info.id)) continue;
            added.push({
              id: info.id,
              title: info.title,
              status: terminalStatusFromInfo(info),
              error: null,
              info,
            });
          }
          return added.length === 0 ? prev : [...added, ...prev];
        });
      } catch (err) {
        if (live) log("warn", t("panel.code.terminal.listFailed", { message: describeError(err) }));
      }
    })();
    const ac = new AbortController();
    void (async () => {
      try {
        for await (const frame of api.followJobs(kernel, sessionId, ac.signal)) {
          if (!live || ac.signal.aborted) break;
          const f = rec(frame);
          if (str(f["type"]) !== "rows") continue;
          const list = Array.isArray(f["jobs"]) ? f["jobs"] : [];
          const rows: JobRow[] = [];
          for (const item of list) {
            const job = normalizeJob(item);
            if (job !== null) rows.push(job);
          }
          setJobs(rows);
          setJobsError(null);
        }
      } catch (err) {
        if (live && !ac.signal.aborted) setJobsError(errorParts(err));
      }
    })();
    return () => {
      live = false;
      ac.abort();
    };
  }, [kernelUsable, sessionId, kernel, log, t]);

  // 选中作业 → job/follow 流（opened → output → status）。
  useEffect(() => {
    setJobOutput("");
    setJobFollowError(null);
    setJobFollowStatus("idle");
    if (!kernelUsable || sessionId === null || selectedJobId === null) return;
    const ac = new AbortController();
    let live = true;
    setJobFollowStatus("loading");
    void (async () => {
      try {
        for await (const frame of api.followJob(kernel, sessionId, selectedJobId, ac.signal)) {
          if (!live || ac.signal.aborted) break;
          const f = rec(frame);
          const type = str(f["type"]);
          if (type === "opened") {
            setJobFollowStatus("ready");
          } else if (type === "output") {
            const chunks = Array.isArray(f["chunks"]) ? f["chunks"] : [];
            const text = chunks.map((c) => str(rec(c)["text"]) ?? "").join("");
            if (text !== "") setJobOutput((prev) => (prev + text).slice(-200_000));
            setJobFollowStatus("ready");
          } else if (type === "status") {
            const job = normalizeJob(f["job"]);
            if (job !== null) setJobs((prev) => prev.map((j) => (j.id === job.id ? job : j)));
            setJobFollowStatus("ready");
          }
        }
      } catch (err) {
        if (live && !ac.signal.aborted) {
          setJobFollowError(errorParts(err));
          setJobFollowStatus("error");
        }
      }
    })();
    return () => {
      live = false;
      ac.abort();
    };
  }, [kernelUsable, sessionId, selectedJobId, kernel]);

  const selectTerminal = (id: string): void => {
    setActiveTerminalId(id);
  };

  const selectJob = (id: string): void => {
    setSelectedJobId((prev) => (prev === id ? null : id));
  };

  const killJob = async (id: string): Promise<void> => {
    const sid = sessionIdRef.current;
    if (sid === null) return;
    setKillingJobId(id);
    try {
      const outcome = await api.killJob(kernel, sid, id);
      log("info", t("panel.code.output.jobKilled", { id, outcome }));
    } catch (err) {
      log("error", t("panel.code.output.jobKillFailed", { message: describeError(err) }));
      setJobsError(errorParts(err));
    } finally {
      setKillingJobId((prev) => (prev === id ? null : prev));
    }
  };

  const createTerminal = async (): Promise<void> => {
    const sid = sessionIdRef.current;
    if (sid === null) {
      setTerminalError({ code: "code/no-session", message: t("panel.code.terminal.noSession") });
      return;
    }
    if (creatingTerminalRef.current) return;
    creatingTerminalRef.current = true;
    setTerminalError(null);
    terminalSeq += 1;
    const id = `term-${Date.now().toString(36)}-${terminalSeq.toString(36)}`;
    const tab: TerminalTab = {
      id,
      title: t("panel.code.terminal.newTitle"),
      status: "creating",
      error: null,
      info: null,
    };
    setTerminals((prev) => [...prev, tab]);
    setActiveTerminalId(id);
    try {
      const info = await api.createTerminal(kernel, sid, { id, cols: 80, rows: 24 });
      if (info === null) {
        throw Object.assign(new Error("terminal/create returned no terminal"), {
          code: "terminal/empty",
        });
      }
      setTerminals((prev) =>
        prev.map((x) =>
          x.id === id
            ? {
                ...x,
                status: terminalStatusFromInfo(info),
                title: info.title !== "" ? info.title : x.title,
                info,
              }
            : x
        )
      );
      log("info", t("panel.code.output.terminalCreated", { id }));
    } catch (err) {
      const error = errorParts(err);
      setTerminals((prev) =>
        prev.map((x) => (x.id === id ? { ...x, status: "failed", error } : x))
      );
      setTerminalError(error);
      log("error", t("panel.code.output.terminalFailed", { message: formatError(error) }));
    } finally {
      creatingTerminalRef.current = false;
    }
  };

  const closeTerminal = async (id: string): Promise<void> => {
    const sid = sessionIdRef.current;
    setTerminalError(null);
    try {
      if (sid !== null) await api.closeTerminal(kernel, sid, id);
      log("info", t("panel.code.output.terminalClosed", { id }));
    } catch (err) {
      const error = errorParts(err);
      setTerminals((prev) => prev.map((x) => (x.id === id ? { ...x, error } : x)));
      setTerminalError(error);
      return;
    }
    setTerminals((prev) => prev.filter((x) => x.id !== id));
    setActiveTerminalId((prev) => {
      if (prev !== id) return prev;
      const current = terminalsRef.current;
      const idx = current.findIndex((x) => x.id === id);
      const next = current[idx + 1] ?? current[idx - 1] ?? null;
      return next !== null && next.id !== id ? next.id : null;
    });
  };

  const onTerminalInfo = (id: string, info: TerminalInfoView): void => {
    setTerminals((prev) =>
      prev.map((x) =>
        x.id === id
          ? {
              ...x,
              info,
              title: info.title !== "" ? info.title : x.title,
              status: terminalStatusFromInfo(info),
            }
          : x
      )
    );
  };

  const onTerminalError = (id: string, message: string): void => {
    setTerminals((prev) =>
      prev.map((x) =>
        x.id === id ? { ...x, error: { code: "terminal/attach-failed", message } } : x
      )
    );
  };

  // ── AI 助手会话状态 ──
  const [conv, setConv] = useState<ConversationState>(() => createEmptyConversation(null));
  const [convStatus, setConvStatus] = useState<ConvStatus>("idle");
  const [convError, setConvError] = useState<CodeError | null>(null);
  const [approvals, setApprovals] = useState<ApprovalView[]>([]);
  const [questions, setQuestions] = useState<QuestionView[]>([]);
  const [catalog, setCatalog] = useState<PermissionCatalogView>({ options: [], defaultPreset: "" });
  const [routes, setRoutes] = useState<ModelChoiceView[]>([]);
  const [defaults, setDefaults] = useState<ProviderDefaultsView>({
    defaultRoute: null,
    defaultModel: null,
    reasoningEffort: null,
  });
  const [pendingModel, setPendingModel] = useState<ModelSelectionView | null>(null);
  const [pendingPermission, setPendingPermission] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [promptText, setPromptText] = useState("");
  const [attachFile, setAttachFile] = useState(false);
  const [assistantNotice, setAssistantNotice] = useState<string | null>(null);
  const clientIdRef = useRef<string | null>(null);
  const seenToolCallsRef = useRef<Set<string>>(new Set());

  // 会话切换：重置对话 / 待处理请求，并打开 follow 流。
  useEffect(() => {
    setApprovals([]);
    setQuestions([]);
    setAssistantNotice(null);
    setConvError(null);
    seenToolCallsRef.current = new Set();
    if (!kernelUsable || sessionId === null) {
      setConv(createEmptyConversation(null));
      setConvStatus("idle");
      return;
    }
    const ac = new AbortController();
    let live = true;
    setConv(createEmptyConversation(sessionId));
    setConvStatus("loading");
    void (async () => {
      try {
        for await (const frame of api.followSession(kernel, sessionId, ac.signal)) {
          if (!live || ac.signal.aborted) break;
          if (isSnapshotFrame(frame)) {
            setConv(applyFollowFrame(createEmptyConversation(sessionId), frame, sessionId));
            setConvStatus("ready");
          } else {
            setConv((prev) =>
              prev.sessionId === sessionId ? applyFollowFrame(prev, frame) : prev
            );
          }
        }
        if (live && !ac.signal.aborted) {
          setConvStatus((s) => (s === "loading" ? "ready" : s));
        }
      } catch (err) {
        if (!live || ac.signal.aborted) return;
        setConvError(errorParts(err));
        setConvStatus("error");
      }
    })();
    return () => {
      live = false;
      ac.abort();
    };
  }, [kernelUsable, sessionId, kernel]);

  // $events：审批/提问 waterfall（只处理绑定到本面板会话的 agentId）。
  useEffect(() => {
    if (!kernelUsable) return;
    let cancelled = false;
    const loop = async (): Promise<void> => {
      try {
        for await (const ev of kernel.events(EVENT_FILTER)) {
          if (cancelled) break;
          if (ev.kind === "ready") {
            clientIdRef.current = ev.clientId;
            continue;
          }
          if (ev.kind !== "waterfall") continue;
          const sid = sessionIdRef.current;
          if (sid === null || ev.agentId !== sid) continue;
          if (ev.event === "approval/request") {
            const mapped: PendingApprovalView = mapApprovalWaterfall(
              ev.eventId,
              ev.agentId,
              ev.request
            );
            const view: ApprovalView = {
              eventId: mapped.eventId,
              agentId: mapped.agentId,
              toolName: mapped.toolName,
              callId: mapped.callId,
              reason: mapped.reason,
              args: mapped.args,
              status: mapped.status,
              error: mapped.error,
            };
            setApprovals((prev) =>
              prev.some((a) => a.eventId === ev.eventId) ? prev : [...prev, view]
            );
          } else if (ev.event === "user-questions/request") {
            const mapped: PendingQuestionView = mapQuestionWaterfall(
              ev.eventId,
              ev.agentId,
              ev.request
            );
            const view: QuestionView = {
              eventId: mapped.eventId,
              agentId: mapped.agentId,
              questions: mapped.questions,
              answers: mapped.answers,
              status: mapped.status,
              error: mapped.error,
            };
            setQuestions((prev) =>
              prev.some((q) => q.eventId === ev.eventId) ? prev : [...prev, view]
            );
          }
        }
      } catch {
        // 事件流不可用：忽略（RPC 路径仍可用）。
      }
    };
    void loop();
    return () => {
      cancelled = true;
    };
  }, [kernel, kernelUsable]);

  // 助手的写文件类工具调用 → 变更列表（甲/去重由 upsertChange 负责）。
  useEffect(() => {
    const calls = toolCallList(conv);
    if (calls.length === 0) return;
    const root = activePathRef.current;
    const now = Date.now();
    for (const call of calls) {
      if (seenToolCallsRef.current.has(call.id)) continue;
      seenToolCallsRef.current.add(call.id);
      const paths = toolCallPaths(call.name, call.arguments);
      for (const p of paths) {
        const rel = isAbsolutePath(p)
          ? root !== null
            ? (relFromAbs(root, p) ?? p)
            : p
          : p.replace(/\\/g, "/").replace(/^\.\//, "");
        const abs = isAbsolutePath(p) ? p : root !== null ? joinAbs(root, rel) : p;
        setChanges((rows) =>
          upsertChange(rows, { path: abs, rel, kind: "ai", sources: ["ai"], at: now })
        );
        log("info", t("panel.code.output.toolWrite", { path: rel }));
      }
    }
  }, [conv, log, t]);

  const currentModelSelection: ModelSelectionView | null =
    conv.projections.modelSelection ??
    pendingModel ??
    (defaults.defaultRoute !== null && defaults.defaultModel !== null
      ? {
          provider: defaults.defaultRoute,
          model: defaults.defaultModel,
          reasoningEffort: defaults.reasoningEffort,
        }
      : null);
  const currentModelId =
    currentModelSelection === null
      ? ""
      : modelChoiceId(currentModelSelection.provider, currentModelSelection.model);
  const pickerModels: Array<{ id: string; label: string }> = routes.map((r) => ({
    id: r.id,
    label: r.label,
  }));
  if (
    currentModelId !== "" &&
    currentModelSelection !== null &&
    !pickerModels.some((o) => o.id === currentModelId)
  ) {
    pickerModels.unshift({
      id: currentModelId,
      label: `${currentModelSelection.provider} · ${currentModelSelection.model}`,
    });
  }
  const effectivePermission =
    conv.projections.permissions ?? pendingPermission ?? catalog.defaultPreset;

  const selectPermission = async (preset: string): Promise<void> => {
    if (preset === "") return;
    const sid = sessionIdRef.current;
    if (sid === null) {
      setPendingPermission(preset);
      return;
    }
    try {
      const current = await api.setPermissionPreset(kernel, sid, preset);
      setPendingPermission(null);
      setConv((prev) =>
        prev.sessionId === sid
          ? { ...prev, projections: { ...prev.projections, permissions: current ?? preset } }
          : prev
      );
    } catch (err) {
      setAssistantNotice(
        t("panel.code.assistant.permissionFailed", { message: describeError(err) })
      );
    }
  };

  const selectModel = async (choiceId: string): Promise<void> => {
    const parsed = parseModelChoiceId(choiceId);
    if (parsed === null) return;
    const sid = sessionIdRef.current;
    if (sid === null) {
      setPendingModel({ provider: parsed.provider, model: parsed.model, reasoningEffort: null });
      return;
    }
    try {
      const sel = await api.selectSessionModel(kernel, {
        sessionId: sid,
        provider: parsed.provider,
        model: parsed.model,
      });
      setConv((prev) =>
        prev.sessionId === sid
          ? { ...prev, projections: { ...prev.projections, modelSelection: sel } }
          : prev
      );
    } catch (err) {
      setAssistantNotice(t("panel.code.assistant.modelFailed", { message: describeError(err) }));
    }
  };

  const submitPrompt = async (text: string): Promise<boolean> => {
    const sid = sessionIdRef.current;
    const trimmed = text.trim();
    if (trimmed === "") return false;
    if (sid === null) {
      setAssistantNotice(t("panel.code.assistant.noSession"));
      return false;
    }
    if (sendingRef.current) return false;
    sendingRef.current = true;
    setSending(true);
    setAssistantNotice(null);
    try {
      if (pendingModel !== null) {
        const pm = pendingModel;
        try {
          const sel = await api.selectSessionModel(kernel, {
            sessionId: sid,
            provider: pm.provider,
            model: pm.model,
          });
          setConv((prev) =>
            prev.sessionId === sid
              ? { ...prev, projections: { ...prev.projections, modelSelection: sel } }
              : prev
          );
          setPendingModel(null);
        } catch {
          // 模型选择失败不阻断发送：把错误留给 prompt 的报错呈现。
        }
      }
      if (pendingPermission !== null) {
        const preset = pendingPermission;
        try {
          const current = await api.setPermissionPreset(kernel, sid, preset);
          setConv((prev) =>
            prev.sessionId === sid
              ? { ...prev, projections: { ...prev.projections, permissions: current ?? preset } }
              : prev
          );
        } catch {
          // 冷会话尚未 live 时 permissionPresets/set 会被拒绝：忽略，用户可在会话内再选。
        }
        setPendingPermission(null);
      }
      await api.promptSession(kernel, { requestId: newRequestId(), sessionId: sid, text: trimmed });
      setConv((prev) =>
        prev.sessionId === sid ? { ...prev, running: true, turnError: null } : prev
      );
      log("info", t("panel.code.output.promptSent"));
      return true;
    } catch (err) {
      setAssistantNotice(describeError(err));
      return false;
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const fileContextSuffix = useCallback(
    (chars: number): string => t("panel.code.assistant.fileContextTruncated", { chars }),
    [t]
  );

  const withActiveFileContext = (base: string, tab: EditorTab): string => {
    if (!attachFile) return base;
    const label = t("panel.code.assistant.fileContextLabel", { path: tab.rel });
    return `${base}\n\n${buildFileContextBlock(label, tab.content, fileContextSuffix)}`;
  };

  const sendComposer = async (): Promise<boolean> => {
    const raw = promptText.trim();
    if (raw === "") return false;
    const tab = activeTabRef.current;
    const final = tab !== null && tab.status === "ready" ? withActiveFileContext(raw, tab) : raw;
    const ok = await submitPrompt(final);
    if (ok) setPromptText("");
    return ok;
  };

  const quickAsk = async (kind: QuickAskKind): Promise<void> => {
    const tab = activeTabRef.current;
    if (tab === null || tab.status !== "ready") return;
    const template = t(quickPromptKey(kind), { path: tab.rel });
    const label = t("panel.code.assistant.fileContextLabel", { path: tab.rel });
    const text = `${template}\n\n${buildFileContextBlock(label, tab.content, fileContextSuffix)}`;
    await submitPrompt(text);
  };

  const runActiveFile = async (): Promise<void> => {
    const tab = activeTabRef.current;
    if (tab === null || tab.status !== "ready") return;
    const template = t("panel.code.topbar.runPrompt", { path: tab.rel });
    const label = t("panel.code.assistant.fileContextLabel", { path: tab.rel });
    await submitPrompt(
      `${template}\n\n${buildFileContextBlock(label, tab.content, fileContextSuffix)}`
    );
  };

  const runTerminalCmd = async (): Promise<boolean> => {
    const cmd = terminalCmd.trim();
    if (cmd === "") {
      setTerminalError({ code: "code/empty-command", message: t("panel.code.terminal.cmdEmpty") });
      return false;
    }
    setTerminalError(null);
    const ok = await submitPrompt(t("panel.code.terminal.cmdPrompt", { command: cmd }));
    if (ok) setTerminalCmd("");
    return ok;
  };

  const stopTurn = async (): Promise<void> => {
    const sid = sessionIdRef.current;
    if (sid === null) return;
    try {
      await api.cancelSession(kernel, sid);
    } catch (err) {
      setAssistantNotice(describeError(err));
    }
  };

  const approve = async (eventId: string, decision: "approve" | "deny"): Promise<void> => {
    const item = approvals.find((a) => a.eventId === eventId);
    if (item === undefined || item.status !== "pending") return;
    setApprovals((prev) =>
      prev.map((a) => (a.eventId === eventId ? { ...a, status: "busy", error: null } : a))
    );
    try {
      await api.respondEvent(kernel, {
        clientId: clientIdRef.current ?? "",
        eventId,
        outcome: { kind: "result", value: approvalOutcomeValue(decision) },
      });
      setApprovals((prev) =>
        prev.map((a) =>
          a.eventId === eventId
            ? { ...a, status: decision === "approve" ? "approved" : "denied" }
            : a
        )
      );
      log(
        "info",
        t(
          decision === "approve"
            ? "panel.code.assistant.approvedLog"
            : "panel.code.assistant.deniedLog",
          {
            tool: item.toolName,
          }
        )
      );
    } catch (err) {
      setApprovals((prev) =>
        prev.map((a) =>
          a.eventId === eventId ? { ...a, status: "pending", error: describeError(err) } : a
        )
      );
    }
  };

  const submitQuestionAnswer = async (view: QuestionView): Promise<void> => {
    setQuestions((prev) =>
      prev.map((q) => (q.eventId === view.eventId ? { ...view, status: "busy", error: null } : q))
    );
    try {
      const value = buildQuestionAnswersValue(view.questions, view.answers);
      await api.respondEvent(kernel, {
        clientId: clientIdRef.current ?? "",
        eventId: view.eventId,
        outcome: { kind: "result", value },
      });
      setQuestions((prev) =>
        prev.map((q) =>
          q.eventId === view.eventId ? { ...view, status: "answered", error: null } : q
        )
      );
    } catch (err) {
      setQuestions((prev) =>
        prev.map((q) =>
          q.eventId === view.eventId ? { ...view, status: "pending", error: describeError(err) } : q
        )
      );
    }
  };

  const answerQuestion = (eventId: string, questionId: string, answer: QuestionAnswer): void => {
    const view = questions.find((q) => q.eventId === eventId);
    if (view === undefined || view.status !== "pending") return;
    const withAnswer: QuestionView = {
      ...view,
      answers: { ...view.answers, [questionId]: answer },
      error: null,
    };
    if (!allQuestionsAnswered(withAnswer)) {
      setQuestions((prev) => prev.map((q) => (q.eventId === eventId ? withAnswer : q)));
      return;
    }
    void submitQuestionAnswer(withAnswer);
  };

  const skipQuestion = (eventId: string, questionId: string): void => {
    answerQuestion(eventId, questionId, { questionId, selected: [] });
  };

  const dismissNotice = (): void => {
    setAssistantNotice(null);
  };

  const runDisabledReason: CodeController["runDisabledReason"] =
    sending || sendingRef.current
      ? "sending"
      : activeTab === null || activeTab.status !== "ready"
        ? "no-file"
        : sessionId === null
          ? "no-session"
          : "ok";
  const quickDisabled = sending || activeTab === null || activeTab.status !== "ready";

  return {
    t,
    kernelState,
    workspaces: workspaceOptions,
    activeWorkspace,
    activePath,
    defaultWorkspacePath,
    workspaceError,
    workspaceBusy,
    switchWorkspace,
    addWorkspace,
    pickWorkspace,
    dismissWorkspaceError,
    sessionId,
    sessionStatus,
    sessionError:
      sessionError !== null && sessionError.path === activePath ? sessionError.error : null,
    retrySession,
    tree,
    expanded,
    toggleDir,
    refreshDir,
    quick,
    quickOpen,
    openQuick,
    closeQuick,
    setQuickQuery,
    tabs,
    activeTab,
    activeTabPath,
    closeConfirmPath,
    openFile,
    selectTab,
    closeTab,
    confirmClose,
    cancelClose,
    editTab,
    saveTab,
    reloadTabAction,
    ignoreExternal,
    bottomTab,
    setBottomTab,
    output,
    terminals,
    activeTerminalId,
    selectTerminal,
    createTerminal,
    closeTerminal,
    terminalCmd,
    setTerminalCmd,
    runTerminalCmd,
    terminalError,
    onTerminalInfo,
    onTerminalError,
    jobs,
    jobsError,
    selectedJobId,
    selectJob,
    jobOutput,
    jobFollowStatus,
    jobFollowError,
    killingJobId,
    killJob,
    changes,
    conv,
    convStatus,
    convError,
    approvals,
    questions,
    catalog,
    modelOptions: pickerModels,
    currentModelId,
    effectivePermission,
    sending,
    promptText,
    setPromptText,
    attachFile,
    setAttachFile,
    assistantNotice,
    dismissNotice,
    sendComposer,
    quickAsk,
    runActiveFile,
    stopTurn,
    selectPermission,
    selectModel,
    approve,
    answerQuestion,
    skipQuestion,
    runDisabledReason,
    quickDisabled,
  };
}

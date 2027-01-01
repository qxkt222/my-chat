// panels/chat/useChat.ts — 聊天面板控制器 hook（W8-A）：会话列表/元数据、follow 流、输入发送、
// 审批/提问应答、消息动作、轨迹数据、上下文用量、会话搜索。视图组件只消费本 hook 的返回值。
// 所有内核调用经 PanelProps.kernel（KernelClient）；宿主调用经 PanelProps.host（PanelHostApi）。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PaletteReference } from "@/shell/paletteReferences";
import { uiServices } from "@/shell/ui-services";
import type { JsonValue, KernelEvent, KernelStatus } from "@/kernel/types";
import type { QuestionAnswer } from "@/ui/kit";
import type { PanelProps } from "../types";
import * as api from "./api";
import {
  applyFollowFrame,
  applyProjectionFrame,
  computeContextUsage,
  createEmptyConversation,
  displayMessages,
  hiddenMessageCount,
  isSnapshotFrame,
  lastUserPromptText,
  liveToolCalls,
  messagePlainText,
  orphanToolCalls,
  rec,
  str,
} from "./conversation";
import {
  allQuestionsAnswered,
  applySearchFrame,
  approvalOutcomeValue,
  buildEventResultPayload,
  buildPromptContent,
  buildQuestionAnswersValue,
  classifyError,
  classifyLlmFailure,
  collectProjectNames,
  describeError,
  exportConversationMarkdown,
  mapApprovalWaterfall,
  mapQuestionWaterfall,
  mergeConversationRows,
  modelChoiceId,
  newRequestId,
  normalizeAgentPresets,
  normalizeChatGlobal,
  normalizeChatRecords,
  normalizeCommandExecuteResult,
  normalizeCommandList,
  normalizePermissionCatalog,
  normalizeProjects,
  normalizeProviderDefaults,
  normalizeProviderIds,
  normalizeRoutes,
  normalizeSessionList,
  parseMcpToolName,
  parseModelChoiceId,
  parseSlashCommand,
  safeExportFileName,
} from "./logic";
import type {
  AgentPresetView,
  ChatGlobalView,
  ChatMessageView,
  ChatRecordView,
  ClassifiedError,
  CommandDescriptorView,
  ComposerAttachment,
  ContextUsage,
  ConversationRow,
  ConversationState,
  ModelChoiceView,
  ModelSelectionView,
  PendingApprovalView,
  PendingQuestionView,
  PermissionCatalogView,
  ProjectView,
  PromptContentPart,
  ProviderDefaultsView,
  SearchHitView,
  SearchState,
  SessionSummaryItem,
  ToolCallView,
} from "./types";
import type { ChatLocale, ChatT } from "./i18n";
import { chatLocaleOf, createChatT } from "./i18n";

export type BootState = "idle" | "loading" | "ready" | "error";
export type ConvStatus = "idle" | "loading" | "ready" | "error";

export interface NoticeView {
  kind: "info" | "error";
  message: string;
}

export interface ChatController {
  t: ChatT;
  locale: ChatLocale;
  kernelStatus: KernelStatus;
  kernelUsable: boolean;
  kernelReady: boolean;
  recheckKernel: () => void;
  // 三态
  boot: BootState;
  bootError: string;
  convStatus: ConvStatus;
  convError: ClassifiedError | null;
  turnError: ClassifiedError | null;
  banner: ClassifiedError | null;
  notice: NoticeView | null;
  readOnly: boolean;
  // 会话列表
  rows: ConversationRow[];
  projectNames: string[];
  activeId: string | null;
  // 当前会话
  conv: ConversationState;
  displayMessages: ChatMessageView[];
  toolCalls: Record<string, ToolCallView>;
  orphanToolCalls: ToolCallView[];
  hiddenCount: number;
  bookmarks: string[];
  contextUsage: ContextUsage;
  // 选择器
  catalog: PermissionCatalogView;
  permissionValue: string;
  agentPresets: AgentPresetView[];
  selectedPreset: string;
  presetValue: string;
  modelOptions: Array<{ id: string; label: string }>;
  currentModelId: string;
  currentModel: ModelSelectionView | null;
  reasoningOptions: string[];
  currentEffort: string;
  commands: CommandDescriptorView[];
  // 待处理请求
  approvals: PendingApprovalView[];
  questions: PendingQuestionView[];
  // 消息动作状态
  sending: boolean;
  translatingId: string | null;
  translations: Record<string, string>;
  translationErrors: Record<string, string>;
  speakingId: string | null;
  subagentBusyId: string | null;
  // 搜索
  search: SearchState;
  searchOpen: boolean;
  highlightQuery: string;
  // 动作
  refreshAll: () => void;
  openSession: (sessionId: string, opts?: { replace?: boolean }) => void;
  startNewConversation: () => void;
  send: (text: string, attachments?: readonly ComposerAttachment[]) => Promise<boolean>;
  stop: () => Promise<void>;
  regenerate: () => Promise<boolean>;
  forkAt: (atSeq?: number) => Promise<void>;
  togglePin: (sessionId: string) => Promise<void>;
  toggleArchive: (sessionId: string) => Promise<void>;
  renameSession: (sessionId: string, title: string) => Promise<boolean>;
  setProject: (sessionId: string, project: string | null) => Promise<void>;
  toggleBookmark: (messageId: string) => Promise<void>;
  translateMessage: (message: ChatMessageView) => Promise<void>;
  speakMessage: (message: ChatMessageView) => Promise<void>;
  copyText: (text: string) => Promise<boolean>;
  exportActive: () => Promise<void>;
  selectModel: (choiceId: string) => Promise<void>;
  setReasoning: (level: string) => Promise<void>;
  selectPermission: (preset: string) => Promise<void>;
  selectPreset: (presetId: string) => void;
  approve: (eventId: string, decision: "approve" | "deny") => Promise<void>;
  alwaysAllow: (eventId: string) => Promise<void>;
  answerQuestion: (eventId: string, questionId: string, answer: QuestionAnswer) => void;
  skipQuestion: (eventId: string, questionId: string) => void;
  interruptSubagent: (childId: string) => Promise<void>;
  runSearch: (query: string) => void;
  openSearchHit: (hit: SearchHitView) => void;
  clearHighlight: () => void;
  openSearch: () => void;
  closeSearch: () => void;
  dismissBanner: () => void;
  dismissNotice: () => void;
}

const EVENT_FILTER = [
  "approval/request",
  "user-questions/request",
  "api-session/added",
  "api-session/removed",
  "api-session/status",
  "api-session/activity",
  "api-session/error",
];

const IDLE_SEARCH: SearchState = {
  status: "idle",
  query: "",
  hits: [],
  hasMore: false,
  available: true,
  complete: false,
  error: "",
};

function emptyCatalog(): PermissionCatalogView {
  return { options: [], defaultPreset: "" };
}

function emptyDefaults(): ProviderDefaultsView {
  return { defaultRoute: null, defaultModel: null, reasoningEffort: null };
}

function emptyGlobal(): ChatGlobalView {
  return { activeWork: null, activeChat: null, pinnedOrder: [], archivedOrder: [] };
}

/** 会话 → `@` 引用候选（给 registerReferenceSource 用）。 */
export function sessionReferenceCandidates(
  raw: unknown,
  query: string
): Array<{ sessionId: string; title: string; subtitle: string }> {
  const q = query.trim().toLowerCase();
  return normalizeSessionList(raw)
    .filter(
      (s) =>
        q === "" ||
        s.sessionId.toLowerCase().includes(q) ||
        (s.title ?? "").toLowerCase().includes(q)
    )
    .slice(0, 20)
    .map((s) => ({
      sessionId: s.sessionId,
      title: (s.title ?? "").trim() || s.sessionId,
      subtitle: s.sessionId,
    }));
}

export function useChat(props: PanelProps): ChatController {
  const { kernel, host, navigate, events, i18n } = props;
  const locale: ChatLocale = chatLocaleOf(i18n);
  // locale 显式传入并参与依赖：壳 i18n 对象身份稳定，但 locale getter 会随语言切换变化；
  // t 的身份仍需稳定（refreshAll 等 useCallback 以它为依赖，否则每次渲染都会重跑加载 effect）。
  const t = useMemo(() => createChatT(i18n, locale), [i18n, locale]);

  // ── 内核状态 ──
  const [kernelStatus, setKernelStatus] = useState<KernelStatus>(() => kernel.status());
  const kernelState = kernelStatus.state;
  const kernelUsable = kernelState === "ready" || kernelState === "degraded";
  const kernelReady = kernelUsable;

  useEffect(() => {
    setKernelStatus(kernel.status());
    return kernel.subscribeStatus((s) => {
      setKernelStatus(s);
    });
  }, [kernel]);

  // ── 列表 / 配置状态 ──
  const [boot, setBoot] = useState<BootState>("idle");
  const [bootError, setBootError] = useState("");
  const [sessions, setSessions] = useState<SessionSummaryItem[]>([]);
  const [chatRecords, setChatRecords] = useState<ChatRecordView[]>([]);
  const [projects, setProjects] = useState<ProjectView[]>([]);
  const [global, setGlobal] = useState<ChatGlobalView>(emptyGlobal);
  const [catalog, setCatalog] = useState<PermissionCatalogView>(emptyCatalog);
  const [routes, setRoutes] = useState<ModelChoiceView[]>([]);
  const [defaults, setDefaults] = useState<ProviderDefaultsView>(emptyDefaults);
  const [agentPresets, setAgentPresets] = useState<AgentPresetView[]>([]);
  const [selectedPreset, setSelectedPreset] = useState("mychat-work");

  // ── 当前会话 ──
  const [activeId, setActiveId] = useState<string | null>(() => props.params.get("conv"));
  const activeIdRef = useRef<string | null>(activeId);
  // render 期同步（而非 passive effect）：DOM 一提交，事件处理器/异步监听器读到的就是最新值，
  // 消除「DOM 已出现 → useEffect 尚未刷 ref」窗口内的陈旧读取（如首次渲染后立即点导出）。
  activeIdRef.current = activeId;
  const [conv, setConv] = useState<ConversationState>(() => createEmptyConversation(activeId));
  const [convStatus, setConvStatus] = useState<ConvStatus>("idle");
  const [convError, setConvError] = useState<ClassifiedError | null>(null);
  const [bookmarks, setBookmarks] = useState<string[]>([]);
  const [commands, setCommands] = useState<CommandDescriptorView[]>([]);
  const [pendingModel, setPendingModel] = useState<ModelSelectionView | null>(null);
  const [pendingPermission, setPendingPermission] = useState<string | null>(null);

  // ── 待处理请求 / 提示 ──
  const [approvals, setApprovals] = useState<PendingApprovalView[]>([]);
  const [questions, setQuestions] = useState<PendingQuestionView[]>([]);
  const [banner, setBanner] = useState<ClassifiedError | null>(null);
  const [notice, setNotice] = useState<NoticeView | null>(null);

  // ── 输入 / 动作状态 ──
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [translatingId, setTranslatingId] = useState<string | null>(null);
  const [translations, setTranslations] = useState<Record<string, string>>({});
  const [translationErrors, setTranslationErrors] = useState<Record<string, string>>({});
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [subagentBusyId, setSubagentBusyId] = useState<string | null>(null);

  // ── 搜索 / 高亮 ──
  const [search, setSearch] = useState<SearchState>(IDLE_SEARCH);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchAbortRef = useRef<AbortController | null>(null);
  const [highlightQuery, setHighlightQuery] = useState("");

  const clientIdRef = useRef<string | null>(null);

  const rows = useMemo(
    () => mergeConversationRows(sessions, chatRecords, global),
    [sessions, chatRecords, global]
  );
  const projectNames = useMemo(() => collectProjectNames(rows, projects), [rows, projects]);

  // ── 加载：列表 + 可选配置 ──
  const applyLists = useCallback((sessRaw: unknown, recRaw: unknown): void => {
    setSessions(normalizeSessionList(sessRaw));
    setChatRecords(normalizeChatRecords(recRaw));
  }, []);

  const loadOptional = useCallback(async (): Promise<void> => {
    const [catalogRes, routesRes, providersRes, defaultsRes, presetsRes] = await Promise.allSettled(
      [
        api.permissionCatalog(kernel),
        api.listRoutes(kernel),
        api.listLlmProviders(kernel),
        api.getProviderDefaults(kernel),
        api.listAgentPresets(kernel),
      ]
    );
    if (catalogRes.status === "fulfilled") setCatalog(normalizePermissionCatalog(catalogRes.value));
    else setCatalog(emptyCatalog());
    const providerIds =
      providersRes.status === "fulfilled" ? normalizeProviderIds(providersRes.value) : null;
    if (routesRes.status === "fulfilled") setRoutes(normalizeRoutes(routesRes.value, providerIds));
    else setRoutes([]);
    if (defaultsRes.status === "fulfilled")
      setDefaults(normalizeProviderDefaults(defaultsRes.value));
    else setDefaults(emptyDefaults());
    if (presetsRes.status === "fulfilled") {
      const list = normalizeAgentPresets(presetsRes.value);
      setAgentPresets(list);
      setSelectedPreset((prev) =>
        list.some((p) => p.id === prev)
          ? prev
          : (list.find((p) => p.isDefault)?.id ?? list[0]?.id ?? prev)
      );
    } else {
      setAgentPresets([]);
    }
  }, [kernel]);

  const refreshAll = useCallback(
    (silent = false): void => {
      if (!silent) setBoot("loading");
      setBootError("");
      void (async () => {
        try {
          const [sessRaw, recRaw] = await Promise.all([
            api.listSessions(kernel),
            api.listConversations(kernel),
          ]);
          applyLists(sessRaw, recRaw);
          const [projRes, globalRes] = await Promise.allSettled([
            api.listProjects(kernel),
            api.getChatGlobal(kernel),
          ]);
          if (projRes.status === "fulfilled") setProjects(normalizeProjects(projRes.value));
          if (globalRes.status === "fulfilled") setGlobal(normalizeChatGlobal(globalRes.value));
          setBoot("ready");
          void loadOptional();
        } catch (err) {
          setBootError(describeError(err) || t("panel.chat.unknownError"));
          setBoot("error");
        }
      })();
    },
    [kernel, applyLists, loadOptional, t]
  );

  const refreshSessions = useCallback((): void => {
    void (async () => {
      try {
        const [sessRaw, recRaw] = await Promise.all([
          api.listSessions(kernel),
          api.listConversations(kernel),
        ]);
        applyLists(sessRaw, recRaw);
      } catch {
        // 保留旧列表
      }
    })();
  }, [kernel, applyLists]);

  const refreshSessionsRef = useRef(refreshSessions);
  refreshSessionsRef.current = refreshSessions;

  // 内核就绪 → 首次加载。
  useEffect(() => {
    if (!kernelReady) return;
    refreshAll(false);
  }, [kernelReady, refreshAll]);

  // ── 打开 / 新建会话 ──
  const openSession = useCallback(
    (sessionId: string, opts?: { replace?: boolean }): void => {
      activeIdRef.current = sessionId;
      setActiveId(sessionId);
      setConv(createEmptyConversation(sessionId));
      setConvStatus("loading");
      setConvError(null);
      setBookmarks([]);
      setCommands([]);
      setHighlightQuery("");
      setTranslations({});
      setTranslationErrors({});
      setTranslatingId(null);
      navigate(
        `#/chat?conv=${encodeURIComponent(sessionId)}`,
        opts?.replace === true ? { replace: true } : undefined
      );
    },
    [navigate]
  );
  const openSessionRef = useRef(openSession);
  openSessionRef.current = openSession;

  const startNewConversation = useCallback((): void => {
    activeIdRef.current = null;
    setActiveId(null);
    setConv(createEmptyConversation(null));
    setConvStatus("idle");
    setConvError(null);
    setBookmarks([]);
    setCommands([]);
    setHighlightQuery("");
    setPendingModel(null);
    setPendingPermission(null);
    navigate("#/chat", { replace: true });
  }, [navigate]);
  const startNewRef = useRef(startNewConversation);
  startNewRef.current = startNewConversation;

  // ── 会话元数据：活动会话记录 / 书签 / 会话命令（初始 conv 参数与点击打开统一在此加载）──
  useEffect(() => {
    if (activeId === null || !kernelReady) return;
    let live = true;
    void (async () => {
      try {
        await api.setActiveConversation(kernel, "work", activeId);
      } catch {
        // 可选：全局活动会话记录
      }
    })();
    void (async () => {
      try {
        const ids = await api.listBookmarksBySession(kernel, activeId);
        if (live) setBookmarks(ids);
      } catch {
        // 可选
      }
    })();
    void (async () => {
      try {
        const raw = await api.listCommands(kernel, activeId);
        if (live) setCommands(normalizeCommandList(raw));
      } catch {
        // 可选：会话命令列表
      }
    })();
    return () => {
      live = false;
    };
  }, [activeId, kernelReady, kernel]);

  // ── follow / 投影流（activeId 驱动；内核就绪后自动重开）──
  useEffect(() => {
    if (activeId === null || !kernelReady) return;
    const ac = new AbortController();
    const projAc = new AbortController();
    let live = true;
    setConvStatus("loading");
    setConvError(null);
    const run = async (): Promise<void> => {
      try {
        for await (const frame of api.followSession(kernel, activeId, ac.signal)) {
          if (!live || ac.signal.aborted) break;
          if (isSnapshotFrame(frame)) {
            setConv(applyFollowFrame(createEmptyConversation(activeId), frame, activeId));
            setConvStatus("ready");
          } else {
            setConv((prev) => (prev.sessionId === activeId ? applyFollowFrame(prev, frame) : prev));
          }
        }
        if (live && !ac.signal.aborted) {
          setConvStatus((s) => (s === "loading" ? "ready" : s));
        }
      } catch (err) {
        if (!live || ac.signal.aborted) return;
        setConvError(classifyError(err));
        setConvStatus("error");
      }
    };
    void run();
    const runProj = async (): Promise<void> => {
      try {
        for await (const frame of api.observeProjections(kernel, activeId, projAc.signal)) {
          if (!live || projAc.signal.aborted) break;
          setConv((prev) =>
            prev.sessionId === activeId ? applyProjectionFrame(prev, frame) : prev
          );
        }
      } catch {
        // 可选流：投影同时来自 follow 快照与持久事件
      }
    };
    void runProj();
    return () => {
      live = false;
      ac.abort();
      projAc.abort();
    };
  }, [activeId, kernelReady, kernel]);

  // ── $events：审批/提问 waterfall + 会话列表事件 ──
  useEffect(() => {
    let cancelled = false;
    const handleKernelEvent = (ev: KernelEvent): void => {
      if (ev.kind === "ready") {
        clientIdRef.current = ev.clientId;
        return;
      }
      if (ev.kind === "waterfall") {
        if (ev.event === "approval/request") {
          const view = mapApprovalWaterfall(ev.eventId, ev.agentId, ev.request);
          setApprovals((prev) =>
            prev.some((a) => a.eventId === ev.eventId) ? prev : [...prev, view]
          );
        } else if (ev.event === "user-questions/request") {
          const view = mapQuestionWaterfall(ev.eventId, ev.agentId, ev.request);
          setQuestions((prev) =>
            prev.some((q) => q.eventId === ev.eventId) ? prev : [...prev, view]
          );
        }
        return;
      }
      if (ev.kind !== "emit") return;
      const a0: JsonValue | undefined = ev.args[0];
      const a1: JsonValue | undefined = ev.args[1];
      if (ev.event === "api-session/error") {
        const sid = typeof a0 === "string" ? a0 : null;
        const message = typeof a1 === "string" ? a1 : "";
        if (sid === null || sid === activeIdRef.current) {
          setBanner(classifyError({ code: "", message }));
        }
      } else if (ev.event === "api-session/status") {
        const sid = typeof a0 === "string" ? a0 : null;
        const running = a1 === true;
        if (sid !== null) {
          setSessions((prev) => prev.map((s) => (s.sessionId === sid ? { ...s, running } : s)));
          setConv((prev) => (prev.sessionId === sid ? { ...prev, running } : prev));
        }
      } else if (
        ev.event === "api-session/added" ||
        ev.event === "api-session/removed" ||
        ev.event === "api-session/activity"
      ) {
        refreshSessionsRef.current();
      }
    };
    const loop = async (): Promise<void> => {
      try {
        for await (const ev of kernel.events(EVENT_FILTER)) {
          if (cancelled) break;
          handleKernelEvent(ev);
        }
      } catch {
        // 事件流不可用：忽略（RPC 路径仍可用）
      }
    };
    void loop();
    return () => {
      cancelled = true;
    };
  }, [kernel]);

  // ── 面板事件 / 全局「新建」/ 引用源注册 ──
  useEffect(() => {
    const offParams = events.on("params", (p) => {
      const convId = p.get("conv");
      if (convId !== null && convId !== "" && convId !== activeIdRef.current) {
        openSessionRef.current(convId);
      }
    });
    const offActivate = events.on("activate", () => {
      refreshSessionsRef.current();
    });
    return () => {
      offParams();
      offActivate();
    };
  }, [events]);

  useEffect(() => {
    const onPanelNew = (e: Event): void => {
      const ce = e as CustomEvent<{ panelId?: string | null }>;
      if (ce.detail.panelId !== "chat") return;
      e.preventDefault();
      startNewRef.current();
    };
    window.addEventListener("mc:panel-new", onPanelNew);
    return () => {
      window.removeEventListener("mc:panel-new", onPanelNew);
    };
  }, []);

  useEffect(() => {
    const off = uiServices.registerReferenceSource({
      id: "chat.sessions",
      search(query: string, signal: AbortSignal): PaletteReference[] | Promise<PaletteReference[]> {
        if (signal.aborted) return [];
        return api.listSessions(kernel).then((raw) =>
          sessionReferenceCandidates(raw, query).map((c) => ({
            id: `session:${c.sessionId}`,
            kind: "session" as const,
            title: c.title,
            subtitle: c.subtitle,
            keywords: [c.sessionId],
            run: () => {
              openSessionRef.current(c.sessionId);
            },
          }))
        );
      },
    });
    return off;
  }, [kernel]);

  // 卸载时中止搜索流。
  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
    };
  }, []);

  // ── 动作：新建会话（若当前无会话）──
  const ensureSession = useCallback(async (): Promise<string | null> => {
    if (activeIdRef.current !== null) return activeIdRef.current;
    const cwd = await api.resolveWorkspaceCwd(host);
    const res = await api.createSession(kernel, { cwd, agentPreset: selectedPreset });
    if (res.sessionId === "") {
      throw Object.assign(new Error("session/create returned no sessionId"), {
        code: "session/create-empty",
      });
    }
    const title = t("panel.chat.sidebar.newChatTitle");
    try {
      await api.putConversation(kernel, {
        id: res.sessionId,
        title,
        agentPreset: selectedPreset,
        workMode: "work",
      });
    } catch {
      // 元数据写入失败不阻断会话创建
    }
    refreshSessions();
    openSession(res.sessionId, { replace: true });
    return res.sessionId;
  }, [kernel, host, selectedPreset, openSession, refreshSessions, t]);

  const applyPendingModel = async (sid: string): Promise<void> => {
    if (pendingModel === null) return;
    const pm = pendingModel;
    try {
      const sel = await api.selectSessionModel(kernel, {
        sessionId: sid,
        provider: pm.provider,
        model: pm.model,
        reasoningEffort: pm.reasoningEffort,
      });
      setConv((prev) =>
        prev.sessionId === sid
          ? { ...prev, projections: { ...prev.projections, modelSelection: sel } }
          : prev
      );
      setPendingModel(null);
    } catch {
      // 模型选择失败不阻断发送：把错误留给 prompt 的报错呈现
    }
  };

  const send = async (
    text: string,
    attachments: readonly ComposerAttachment[] = []
  ): Promise<boolean> => {
    if (sendingRef.current) return false;
    const readyAtts = attachments.filter((a) => a.status === "ready");
    const slash = parseSlashCommand(text);
    const active = activeIdRef.current;
    if (
      slash !== null &&
      readyAtts.length === 0 &&
      active !== null &&
      commands.some((c) => c.name === slash.name)
    ) {
      sendingRef.current = true;
      setSending(true);
      setBanner(null);
      try {
        const res = normalizeCommandExecuteResult(
          await api.executeCommand(kernel, active, slash.raw)
        );
        if (res.kind === "error") {
          setBanner(classifyError({ code: "command/error", message: res.text || slash.name }));
        }
        return true;
      } catch (err) {
        setBanner(classifyError(err));
        return false;
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    }
    const parts = buildPromptContent(text, readyAtts);
    if (parts.length === 0) return false;
    sendingRef.current = true;
    setSending(true);
    setBanner(null);
    try {
      const sid = await ensureSession();
      if (sid === null) return false;
      await applyPendingModel(sid);
      if (pendingPermission !== null) {
        const preset = pendingPermission;
        try {
          const current = await api.setPermissionPreset(kernel, sid, preset);
          setConv((prev) =>
            prev.sessionId === sid
              ? {
                  ...prev,
                  projections: { ...prev.projections, permissions: current ?? preset },
                }
              : prev
          );
        } catch {
          // 冷会话尚未 live 时 permissionPresets/set 会被拒绝：忽略，用户可在会话内再选
        }
        setPendingPermission(null);
      }
      await api.promptSession(kernel, {
        requestId: newRequestId(),
        sessionId: sid,
        mode: "queue",
        content: parts,
      });
      setConv((prev) =>
        prev.sessionId === sid ? { ...prev, running: true, turnError: null } : prev
      );
      return true;
    } catch (err) {
      setBanner(classifyError(err));
      return false;
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const stop = async (): Promise<void> => {
    const sid = activeIdRef.current;
    if (sid === null) return;
    try {
      await api.cancelSession(kernel, sid);
    } catch (err) {
      setBanner(classifyError(err));
    }
  };

  const regenerate = async (): Promise<boolean> => {
    const sid = activeId;
    if (sid === null || sendingRef.current) return false;
    const text = lastUserPromptText(displayMessages(conv));
    const parts: PromptContentPart[] = text === null ? [] : [{ type: "text", text }];
    sendingRef.current = true;
    setSending(true);
    setBanner(null);
    try {
      await api.promptSession(kernel, {
        requestId: newRequestId(),
        sessionId: sid,
        mode: "queue",
        content: parts,
      });
      setConv((prev) =>
        prev.sessionId === sid ? { ...prev, running: true, turnError: null } : prev
      );
      return true;
    } catch (err) {
      setBanner(classifyError(err));
      return false;
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const forkAt = async (atSeq?: number): Promise<void> => {
    const sid = activeId;
    if (sid === null) return;
    try {
      const newId = await api.forkSession(kernel, sid, atSeq);
      if (newId === "") {
        throw Object.assign(new Error("session/fork returned no sessionId"), {
          code: "session/fork-empty",
        });
      }
      const row = rows.find((r) => r.sessionId === sid);
      const baseTitle =
        (row?.title ?? "").trim() || (conv.title ?? "").trim() || t("panel.chat.header.untitled");
      const title = t("panel.chat.sidebar.forkSuffix", { title: baseTitle });
      try {
        await api.putConversation(kernel, {
          id: newId,
          title,
          agentPreset: conv.agentPreset ?? row?.agentPreset ?? selectedPreset,
          workMode: "work",
        });
      } catch {
        // 元数据失败不阻断
      }
      refreshSessions();
      openSession(newId, { replace: true });
    } catch (err) {
      setBanner(classifyError(err));
    }
  };

  const togglePin = async (sessionId: string): Promise<void> => {
    const row = rows.find((r) => r.sessionId === sessionId);
    const next = !(row?.pinned === true);
    try {
      await api.pinConversation(kernel, sessionId, next);
      refreshSessions();
    } catch (err) {
      setBanner(classifyError(err));
    }
  };

  const toggleArchive = async (sessionId: string): Promise<void> => {
    const row = rows.find((r) => r.sessionId === sessionId);
    const next = !(row?.archived === true);
    try {
      await api.archiveConversation(kernel, sessionId, next);
      refreshSessions();
    } catch (err) {
      setBanner(classifyError(err));
    }
  };

  const renameSession = async (sessionId: string, title: string): Promise<boolean> => {
    const trimmed = title.trim();
    if (trimmed === "") return false;
    try {
      await api.renameSession(kernel, sessionId, trimmed);
      try {
        await api.putConversation(kernel, { id: sessionId, title: trimmed });
      } catch {
        // 可选
      }
      setConv((prev) =>
        prev.sessionId === sessionId
          ? { ...prev, title: trimmed, projections: { ...prev.projections, title: trimmed } }
          : prev
      );
      refreshSessions();
      return true;
    } catch (err) {
      setBanner(classifyError(err));
      return false;
    }
  };

  const setProject = async (sessionId: string, project: string | null): Promise<void> => {
    try {
      await api.setConversationProject(kernel, sessionId, project);
      refreshSessions();
    } catch (err) {
      setBanner(classifyError(err));
    }
  };

  const toggleBookmark = async (messageId: string): Promise<void> => {
    const sid = activeIdRef.current;
    if (sid === null) return;
    const next = !bookmarks.includes(messageId);
    try {
      await api.setBookmark(kernel, messageId, sid, next);
      setBookmarks((prev) =>
        next
          ? prev.includes(messageId)
            ? prev
            : [...prev, messageId]
          : prev.filter((x) => x !== messageId)
      );
    } catch (err) {
      setBanner(classifyError(err));
    }
  };

  const translateMessage = async (message: ChatMessageView): Promise<void> => {
    const id = message.id;
    const text = messagePlainText(message);
    if (text.trim() === "") return;
    setTranslatingId(id);
    setTranslationErrors((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    const targetLang = locale === "en" ? "zh" : "en";
    try {
      const res = await api.translateText(kernel, text, targetLang);
      if (res.text === "") {
        setTranslationErrors((prev) => ({ ...prev, [id]: t("panel.chat.unknownError") }));
      } else {
        setTranslations((prev) => ({ ...prev, [id]: res.text }));
      }
    } catch (err) {
      setTranslationErrors((prev) => ({
        ...prev,
        [id]: describeError(err) || t("panel.chat.unknownError"),
      }));
    } finally {
      setTranslatingId((prev) => (prev === id ? null : prev));
    }
  };

  const speakMessage = async (message: ChatMessageView): Promise<void> => {
    const text = messagePlainText(message);
    if (text.trim() === "") return;
    setSpeakingId(message.id);
    try {
      await api.ttsSpeak(host, text);
    } catch (err) {
      setNotice({
        kind: "error",
        message: t("panel.chat.message.speakFailed", {
          message: describeError(err) || t("panel.chat.unknownError"),
        }),
      });
    } finally {
      setSpeakingId((prev) => (prev === message.id ? null : prev));
    }
  };

  const copyText = async (text: string): Promise<boolean> => {
    try {
      await api.writeClipboard(host, text);
      return true;
    } catch {
      return false;
    }
  };

  const exportActive = async (): Promise<void> => {
    // 直接读本次渲染的 state（闭包即最新提交的 UI 状态），不依赖 ref 刷新时机：
    // 「chat-messages 已渲染 → 立即点导出」也能拿到完整会话与标题。
    const state = conv;
    const sid = activeId;
    const messages = displayMessages(state);
    if (messages.length === 0) {
      setNotice({ kind: "info", message: t("panel.chat.export.empty") });
      return;
    }
    const title =
      (state.title ?? "").trim() ||
      (rows.find((r) => r.sessionId === sid)?.title ?? "").trim() ||
      t("panel.chat.header.untitled");
    const md = exportConversationMarkdown(title, messages, state.toolCalls);
    const fileName = safeExportFileName(title, sid ?? "session");
    try {
      const path = await api.writeChatExport(host, fileName, md);
      setNotice({ kind: "info", message: t("panel.chat.export.done", { path }) });
    } catch (err) {
      setNotice({
        kind: "error",
        message: t("panel.chat.export.failed", {
          message: describeError(err) || t("panel.chat.unknownError"),
        }),
      });
    }
  };

  // ── 选择器 ──
  const currentModelSelection: ModelSelectionView | null = useMemo(() => {
    const fromConv = conv.projections.modelSelection;
    if (fromConv !== null) return fromConv;
    if (pendingModel !== null) return pendingModel;
    if (defaults.defaultRoute !== null && defaults.defaultModel !== null) {
      return {
        provider: defaults.defaultRoute,
        model: defaults.defaultModel,
        reasoningEffort: defaults.reasoningEffort,
      };
    }
    return null;
  }, [conv.projections.modelSelection, pendingModel, defaults]);
  const currentModelId =
    currentModelSelection === null
      ? ""
      : modelChoiceId(currentModelSelection.provider, currentModelSelection.model);
  const modelOptions = useMemo((): Array<{ id: string; label: string }> => {
    const opts: Array<{ id: string; label: string }> = routes.map((r) => ({
      id: r.id,
      label: r.label,
    }));
    if (
      currentModelId !== "" &&
      currentModelSelection !== null &&
      !opts.some((o) => o.id === currentModelId)
    ) {
      return [
        {
          id: currentModelId,
          label: `${currentModelSelection.provider} · ${currentModelSelection.model}`,
        },
        ...opts,
      ];
    }
    return opts;
  }, [routes, currentModelId, currentModelSelection]);
  const reasoningOptions = useMemo(() => {
    const hit = routes.find((r) => r.id === currentModelId);
    if (hit !== undefined && hit.reasoningEfforts.length > 0) return hit.reasoningEfforts;
    return ["low", "medium", "high"];
  }, [routes, currentModelId]);
  const currentEffort = currentModelSelection?.reasoningEffort ?? "";

  const selectModel = async (choiceId: string): Promise<void> => {
    const parsed = parseModelChoiceId(choiceId);
    if (parsed === null) return;
    const sid = activeIdRef.current;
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
      setBanner(classifyError(err));
    }
  };

  const setReasoning = async (level: string): Promise<void> => {
    if (currentModelSelection === null) return;
    const effort = level === "" ? null : level;
    const sid = activeIdRef.current;
    if (sid === null) {
      setPendingModel({
        provider: currentModelSelection.provider,
        model: currentModelSelection.model,
        reasoningEffort: effort,
      });
      return;
    }
    try {
      const sel = await api.selectSessionModel(kernel, {
        sessionId: sid,
        provider: currentModelSelection.provider,
        model: currentModelSelection.model,
        reasoningEffort: effort,
      });
      setConv((prev) =>
        prev.sessionId === sid
          ? { ...prev, projections: { ...prev.projections, modelSelection: sel } }
          : prev
      );
    } catch (err) {
      setBanner(classifyError(err));
    }
  };

  const selectPermission = async (preset: string): Promise<void> => {
    const sid = activeIdRef.current;
    if (sid === null) {
      setPendingPermission(preset);
      return;
    }
    try {
      const current = await api.setPermissionPreset(kernel, sid, preset);
      setConv((prev) =>
        prev.sessionId === sid
          ? { ...prev, projections: { ...prev.projections, permissions: current ?? preset } }
          : prev
      );
    } catch (err) {
      setBanner(classifyError(err));
    }
  };

  const selectPreset = (presetId: string): void => {
    setSelectedPreset(presetId);
  };

  // ── 审批 / 提问应答 ──
  const patchApproval = (eventId: string, patch: Partial<PendingApprovalView>): void => {
    setApprovals((prev) => prev.map((a) => (a.eventId === eventId ? { ...a, ...patch } : a)));
  };

  const approve = async (eventId: string, decision: "approve" | "deny"): Promise<void> => {
    const item = approvals.find((a) => a.eventId === eventId);
    if (item === undefined || item.status !== "pending") return;
    patchApproval(eventId, { status: "busy", error: null });
    try {
      const payload = buildEventResultPayload(
        clientIdRef.current ?? "",
        eventId,
        approvalOutcomeValue(decision)
      );
      await api.respondEvent(kernel, payload);
      patchApproval(eventId, { status: decision === "approve" ? "approved" : "denied" });
    } catch (err) {
      patchApproval(eventId, {
        status: "pending",
        error: t("panel.chat.approval.failed", {
          message: describeError(err) || t("panel.chat.unknownError"),
        }),
      });
    }
  };

  const alwaysAllow = async (eventId: string): Promise<void> => {
    const item = approvals.find((a) => a.eventId === eventId);
    if (item === undefined || item.status !== "pending") return;
    patchApproval(eventId, { status: "busy", error: null });
    try {
      const payload = buildEventResultPayload(clientIdRef.current ?? "", eventId, "allowed-once");
      await api.respondEvent(kernel, payload);
      patchApproval(eventId, { status: "approved" });
    } catch (err) {
      patchApproval(eventId, {
        status: "pending",
        error: t("panel.chat.approval.failed", {
          message: describeError(err) || t("panel.chat.unknownError"),
        }),
      });
      return;
    }
    // 「始终允许」= 批准后为该 MCP 工具写永久 grant（W5-D 裁决①）；其它工具没有持久授权面。
    const mcp = parseMcpToolName(item.toolName);
    if (mcp === null) return;
    try {
      const evaluated = rec(await api.evaluateMcpTool(kernel, item.toolName));
      const serverId = str(evaluated["serverId"]);
      const tool = str(evaluated["tool"]) ?? mcp.tool;
      if (serverId !== null && serverId !== "") {
        await api.grantMcpTool(kernel, serverId, tool);
      }
    } catch {
      // 持久授权失败不影响本次放行
    }
  };

  const submitQuestionAnswer = async (view: PendingQuestionView): Promise<void> => {
    setQuestions((prev) =>
      prev.map((q) => (q.eventId === view.eventId ? { ...view, status: "busy", error: null } : q))
    );
    try {
      const value = buildQuestionAnswersValue(view.questions, view.answers);
      const payload = buildEventResultPayload(clientIdRef.current ?? "", view.eventId, value);
      await api.respondEvent(kernel, payload);
      setQuestions((prev) =>
        prev.map((q) =>
          q.eventId === view.eventId ? { ...view, status: "answered", error: null } : q
        )
      );
    } catch (err) {
      setQuestions((prev) =>
        prev.map((q) =>
          q.eventId === view.eventId
            ? {
                ...view,
                status: "pending",
                error: t("panel.chat.question.failed", {
                  message: describeError(err) || t("panel.chat.unknownError"),
                }),
              }
            : q
        )
      );
    }
  };

  const answerQuestion = (eventId: string, questionId: string, answer: QuestionAnswer): void => {
    const view = questions.find((q) => q.eventId === eventId);
    if (view === undefined || view.status !== "pending") return;
    const withAnswer: PendingQuestionView = {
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

  const interruptSubagent = async (childId: string): Promise<void> => {
    setSubagentBusyId(childId);
    try {
      await api.interruptSubagent(kernel, childId);
      setNotice({
        kind: "info",
        message: t("panel.chat.trace.subagent.interrupted", { id: childId }),
      });
    } catch (err) {
      setBanner(classifyError(err));
    } finally {
      setSubagentBusyId((prev) => (prev === childId ? null : prev));
    }
  };

  // ── 会话搜索 ──
  const runSearch = (query: string): void => {
    const q = query.trim();
    if (q === "") {
      setSearch({ ...IDLE_SEARCH, status: "error", error: t("panel.chat.search.queryRequired") });
      return;
    }
    searchAbortRef.current?.abort();
    const ac = new AbortController();
    searchAbortRef.current = ac;
    let acc: SearchState = {
      status: "searching",
      query: q,
      hits: [],
      hasMore: false,
      available: true,
      complete: false,
      error: "",
    };
    setSearch(acc);
    void (async () => {
      try {
        for await (const frame of api.searchSessions(kernel, q, ac.signal)) {
          if (ac.signal.aborted) break;
          acc = applySearchFrame(acc, frame);
          setSearch(acc);
        }
        if (!ac.signal.aborted) {
          setSearch({ ...acc, status: acc.status === "searching" ? "ready" : acc.status });
        }
      } catch (err) {
        if (ac.signal.aborted) return;
        setSearch({
          ...acc,
          status: "error",
          error: t("panel.chat.search.failed", {
            message: describeError(err) || t("panel.chat.unknownError"),
          }),
        });
      }
    })();
  };

  const openSearchHit = (hit: SearchHitView): void => {
    openSession(hit.sessionId);
    setHighlightQuery(search.query);
  };

  const clearHighlight = (): void => {
    setHighlightQuery("");
  };

  // ── 派生视图 ──
  const displayMessagesView = useMemo(() => displayMessages(conv), [conv]);
  const liveMap = useMemo(() => liveToolCalls(conv.live), [conv.live]);
  const mergedToolCalls = useMemo(
    () => ({ ...conv.toolCalls, ...liveMap }),
    [conv.toolCalls, liveMap]
  );
  const orphanCalls = useMemo(() => orphanToolCalls(conv), [conv]);
  const hiddenCount = useMemo(() => hiddenMessageCount(conv), [conv]);
  const contextUsage = useMemo(() => computeContextUsage(conv.projections), [conv.projections]);
  const turnError = useMemo(
    () => (conv.turnError === null ? null : classifyLlmFailure(conv.turnError)),
    [conv.turnError]
  );
  const readOnly =
    convError?.readOnly === true || turnError?.readOnly === true || banner?.readOnly === true;
  const permissionValue =
    conv.projections.permissions ?? pendingPermission ?? catalog.defaultPreset;
  const presetValue = conv.agentPreset ?? selectedPreset;

  return {
    t,
    locale,
    kernelStatus,
    kernelUsable,
    kernelReady,
    recheckKernel: () => {
      setKernelStatus(kernel.status());
    },
    boot,
    bootError,
    convStatus,
    convError,
    turnError,
    banner,
    notice,
    readOnly,
    rows,
    projectNames,
    activeId,
    conv,
    displayMessages: displayMessagesView,
    toolCalls: mergedToolCalls,
    orphanToolCalls: orphanCalls,
    hiddenCount,
    bookmarks,
    contextUsage,
    catalog,
    permissionValue,
    agentPresets,
    selectedPreset,
    presetValue,
    modelOptions,
    currentModelId,
    currentModel: currentModelSelection,
    reasoningOptions,
    currentEffort,
    commands,
    approvals,
    questions,
    sending,
    translatingId,
    translations,
    translationErrors,
    speakingId,
    subagentBusyId,
    search,
    searchOpen,
    highlightQuery,
    refreshAll: () => {
      refreshAll(false);
    },
    openSession,
    startNewConversation,
    send,
    stop,
    regenerate,
    forkAt,
    togglePin,
    toggleArchive,
    renameSession,
    setProject,
    toggleBookmark,
    translateMessage,
    speakMessage,
    copyText,
    exportActive,
    selectModel,
    setReasoning,
    selectPermission,
    selectPreset,
    approve,
    alwaysAllow,
    answerQuestion,
    skipQuestion,
    interruptSubagent,
    runSearch,
    openSearchHit,
    clearHighlight,
    openSearch: () => {
      setSearchOpen(true);
    },
    closeSearch: () => {
      setSearchOpen(false);
    },
    dismissBanner: () => {
      setBanner(null);
      setConv((prev) => (prev.turnError === null ? prev : { ...prev, turnError: null }));
    },
    dismissNotice: () => {
      setNotice(null);
    },
  };
}

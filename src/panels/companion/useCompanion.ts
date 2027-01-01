// panels/companion/useCompanion.ts — AI 伙伴面板控制器（自定义 hook）：状态 + 加载/选择/创建/对话回合/心情/语音/
// 右抽屉（记忆 / 日记 / 心情记录 / 设置 + 主动问候）。
//
// 数据流（全部经 kernel.rpc / kernel.stream，见 api.ts 的 wire 形状）：
//   · 启动：companion/list + characters/list + companion/getSettings → 选中伙伴（深链 ?id= 优先）→
//     companion/chatConfig 绑会话并取开场白 / 声线 / 健康提示 → 有 sessionId 时读 session/events + session/state
//     并订阅 session/observeEvent 实时增量；
//   · 发送：无会话（或日志缺失）时 session/create（preset mychat-companion）→ companion/chatConfig 重新绑定 →
//     session/prompt → session/wait 轮询 → 回合后重读 session/events、companion/get、companion/healthStatus
//     （每轮后的自动亲密度 +1 / 自动记忆 / 自动日记由内核 companion 管线完成，面板只读结果）；
//   · 心情：companion/moodLog → 返回 reply 显示为气泡，伙伴情绪镜像到视图；
//   · 朗读：companion/ttsSpeak（内核 SAPI 管道）→ 失败时回退 host.voice.ttsSpeak；
//   · 语音输入：host.components.whisperStatus + host.components.transcribe(audioPath)（无浏览器录音→文件管线，
//     降级为 host.dialog.openFile 选音频文件后转写并填入输入框）。
//
// 并发约定（W8 P1 / W9 共享教训）：ref 在 render 期赋值；动作读闭包 state 或 render 期同步过的 ref；
// effect 内不直接 setState（只在异步回调里落状态）。
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { JsonObject, KernelClient, KernelConnState } from "@/kernel/types";
import type { PanelProps } from "../types";
import * as api from "./api";
import { createCompanionT, type CompanionT } from "./i18n";
import {
  clamp,
  COMPANION_AGENT_PRESET,
  companionTag,
  DEFAULT_COMPANION_SETTINGS,
  errorMessageOf,
  extractErrorCode,
  extractMessages,
  findTurnFailureAfter,
  maxSeqOf,
  mergeEvents,
  MOOD_OPTIONS,
  moodOptionFor,
  nextRequestId,
  buildPromptRequest,
  parseStreamFrame,
  parseWhisperStatus,
  toWireObject,
  truncateText,
  voiceOptionsFor,
  WAIT_TIMEOUT_MS,
  type PromptRequest,
} from "./logic";
import type {
  CardLite,
  ChatMessage,
  CompanionChatConfig,
  CompanionDiary,
  CompanionEvent,
  CompanionHealth,
  CompanionProactive,
  CompanionSettings,
  CompanionView,
  DrawerTab,
  LoadStatus,
  MemoryHit,
  MemoryView,
  MoodLog,
  MoodReply,
  PanelNotice,
  ProactiveKind,
  TurnFailure,
  VoiceEngine,
} from "./types";

/** 订阅内核连接态（connecting → ready 后页面自动进入真实 UI）。 */
function useKernelState(kernel: KernelClient): KernelConnState {
  return useSyncExternalStore(
    (onChange) => kernel.subscribeStatus(() => onChange()),
    () => kernel.status().state,
    () => kernel.status().state
  );
}

function upsertCompanion(prev: CompanionView[], next: CompanionView): CompanionView[] {
  const index = prev.findIndex((c) => c.id === next.id);
  if (index < 0) return [...prev, next];
  const copy = [...prev];
  copy[index] = next;
  return copy;
}

export interface NewCompanionDraft {
  name: string;
  avatarPath: string;
  personaPrompt: string;
  speechStyle: string;
  greetingStyle: string;
  engine: VoiceEngine;
  voiceId: string;
  rate: number;
}

export interface VoiceDraft {
  engine: VoiceEngine;
  voiceId: string;
  rate: number;
  volume: number;
}

export interface ProfileDraft {
  name: string;
  speechStyle: string;
  greetingStyle: string;
}

export type CompanionController = ReturnType<typeof useCompanionController>;

export function useCompanionController(props: PanelProps) {
  const { kernel, host, i18n, params, events: panelEvents } = props;
  const t: CompanionT = useMemo(() => createCompanionT(i18n), [i18n]);
  const kernelState = useKernelState(kernel);
  const kernelUsable = kernelState === "ready";

  // ── 启动 / 伙伴列表 / 角色卡 / 全局设置 ──
  const [boot, setBoot] = useState<{ status: "loading" | "ready" | "error"; error: unknown }>({
    status: "loading",
    error: null,
  });
  const [bootNonce, setBootNonce] = useState(0);
  const [deepLinkId, setDeepLinkId] = useState<string>(() => params.get("id") ?? "");
  const [companions, setCompanions] = useState<CompanionView[]>([]);
  const [cards, setCards] = useState<CardLite[]>([]);
  const [settings, setSettings] = useState<CompanionSettings>(DEFAULT_COMPANION_SETTINGS);
  const [activeId, setActiveId] = useState<string | null>(null);

  // ── 当前伙伴配置（chatConfig）/ 健康状态 ──
  const [config, setConfig] = useState<CompanionChatConfig | null>(null);
  const [configStatus, setConfigStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [configError, setConfigError] = useState<unknown>(null);
  const [configNonce, setConfigNonce] = useState(0);
  const [health, setHealth] = useState<CompanionHealth | null>(null);

  // ── 会话 / 事件流 ──
  const [session, setSession] = useState<{ companionId: string; sessionId: string | null } | null>(
    null
  );
  const [events, setEvents] = useState<CompanionEvent[]>([]);
  const [eventsStatus, setEventsStatus] = useState<LoadStatus>("idle");
  const [eventsError, setEventsError] = useState<unknown>(null);
  const [sessionNonce, setSessionNonce] = useState(0);
  const [sessionMissing, setSessionMissing] = useState(false);
  const [sessionRunning, setSessionRunning] = useState(false);

  // ── 回合 ──
  const [phase, setPhase] = useState<"idle" | "prompting" | "waiting">("idle");
  const [pendingUser, setPendingUser] = useState<string | null>(null);
  const [sendError, setSendError] = useState<unknown>(null);
  const [turnFailure, setTurnFailure] = useState<TurnFailure | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [lastFailedText, setLastFailedText] = useState<string | null>(null);
  const [input, setInput] = useState("");

  // ── 心情 / 语音 / 提示 ──
  const [moodReplies, setMoodReplies] = useState<MoodReply[]>([]);
  const [moodBusy, setMoodBusy] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState<PanelNotice | null>(null);
  const [voiceInputStatus, setVoiceInputStatus] = useState<"idle" | "checking">("idle");
  const [autoRead, setAutoRead] = useState(false);
  const [notice, setNotice] = useState<PanelNotice | null>(null);

  // ── 创建伙伴 ──
  const [createOpen, setCreateOpen] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<unknown>(null);

  // ── 右抽屉 ──
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("memory");
  const [drawerNonce, setDrawerNonce] = useState(0);
  const [memories, setMemories] = useState<MemoryView[]>([]);
  const [memoryStatus, setMemoryStatus] = useState<LoadStatus>("idle");
  const [memoryError, setMemoryError] = useState<unknown>(null);
  const [memoryQuery, setMemoryQuery] = useState("");
  const [memoryHits, setMemoryHits] = useState<MemoryHit[] | null>(null);
  const [memoryBusy, setMemoryBusy] = useState<string | null>(null);
  const [diaries, setDiaries] = useState<CompanionDiary[]>([]);
  const [diaryStatus, setDiaryStatus] = useState<LoadStatus>("idle");
  const [diaryError, setDiaryError] = useState<unknown>(null);
  const [diaryBusy, setDiaryBusy] = useState(false);
  const [moods, setMoods] = useState<MoodLog[]>([]);
  const [moodListStatus, setMoodListStatus] = useState<LoadStatus>("idle");
  const [moodListError, setMoodListError] = useState<unknown>(null);
  const [proactive, setProactive] = useState<CompanionProactive[]>([]);
  const [proactiveStatus, setProactiveStatus] = useState<LoadStatus>("idle");
  const [proactiveError, setProactiveError] = useState<unknown>(null);
  const [proactiveBusy, setProactiveBusy] = useState(false);

  // ── render 期同步的 ref（动作读最新值；只在事件/异步回调里写）──
  const aliveRef = useRef(true);
  const roundTokenRef = useRef(0);
  const cancelRequestedRef = useRef(false);
  const busyRef = useRef(false);
  const createBusyRef = useRef(false);
  busyRef.current = phase !== "idle";
  createBusyRef.current = createBusy;
  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeId;
  const drawerOpenRef = useRef(false);
  drawerOpenRef.current = drawerOpen;
  const drawerTabRef = useRef<DrawerTab>("memory");
  drawerTabRef.current = drawerTab;
  const companionsRef = useRef<CompanionView[]>([]);
  companionsRef.current = companions;
  const activeCompanionRef = useRef<CompanionView | null>(null);
  activeCompanionRef.current = companions.find((c) => c.id === activeId) ?? null;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      roundTokenRef.current += 1;
    };
  }, []);

  // 深链参数变化（壳 emit "params"，如从面板跳转 #/companion?id=…）：更新目标 id → 由 boot effect 重新挑中。
  useEffect(
    () =>
      panelEvents.on("params", (p) => {
        const id = p.get("id");
        if (id !== null && id !== "") setDeepLinkId(id);
      }),
    [panelEvents]
  );

  // ── 启动加载 ──
  useEffect(() => {
    if (!kernelUsable) return;
    let cancelled = false;
    void (async () => {
      try {
        const [rawComps, rawSettings] = await Promise.all([
          api.listCompanions(kernel),
          api.getSettings(kernel).catch(() => null),
        ]);
        let cardList: CardLite[] = [];
        try {
          cardList = await api.listCharacters(kernel);
        } catch {
          cardList = [];
        }
        if (cancelled) return;
        setCompanions(rawComps.companions);
        setCards(cardList);
        if (rawSettings !== null) setSettings(rawSettings);
        setBoot({ status: "ready", error: null });
        const chosen =
          rawComps.companions.find((c) => c.id === deepLinkId) ?? rawComps.companions[0] ?? null;
        setActiveId(chosen === null ? null : chosen.id);
      } catch (err) {
        if (cancelled) return;
        setBoot({ status: "error", error: err });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [kernel, kernelUsable, bootNonce, deepLinkId]);

  // ── 当前伙伴：chatConfig（绑会话 + 开场白/声线/健康提示）+ healthStatus ──
  useEffect(() => {
    if (!kernelUsable || activeId === null) return;
    let cancelled = false;
    void (async () => {
      try {
        const cfg = await api.getChatConfig(kernel, { companionId: activeId });
        if (cancelled) return;
        setConfig(cfg);
        setConfigStatus("ready");
        setConfigError(null);
        setCompanions((prev) => upsertCompanion(prev, cfg.companion));
        const sid = cfg.sessionId;
        setSession({ companionId: activeId, sessionId: sid });
        if (sid !== null) {
          setEventsStatus("loading");
        } else {
          setEvents([]);
          setEventsStatus("idle");
        }
      } catch (err) {
        if (cancelled) return;
        setConfigStatus("error");
        setConfigError(err);
      }
    })();
    void (async () => {
      try {
        const h = await api.getHealthStatus(kernel, { companionId: activeId });
        if (!cancelled) setHealth(h);
      } catch {
        /* 健康提示是尽力而为：失败不影响聊天 */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [kernel, kernelUsable, activeId, configNonce]);

  const activeSessionId =
    session !== null && session.companionId === activeId ? session.sessionId : null;

  // ── 会话历史（session/events + session/state）+ 实时增量（observeEvent）──
  useEffect(() => {
    if (!kernelUsable || activeId === null || activeSessionId === null) return;
    const ac = new AbortController();
    let cancelled = false;
    void (async () => {
      try {
        const [page, st] = await Promise.all([
          api.getSessionEvents(kernel, activeSessionId),
          api.getSessionState(kernel, activeSessionId).catch(() => null),
        ]);
        if (cancelled) return;
        setEvents((prev) => mergeEvents(prev, page.events));
        setEventsStatus("ready");
        setEventsError(null);
        setSessionMissing(false);
        setSessionRunning(st?.running ?? false);
      } catch (err) {
        if (cancelled) return;
        if (extractErrorCode(err) === "session/not-found") {
          setEvents([]);
          setEventsStatus("ready");
          setEventsError(null);
          setSessionMissing(true);
        } else {
          setEventsStatus("error");
          setEventsError(err);
        }
      }
    })();
    void (async () => {
      try {
        for await (const frame of api.observeSessionEvents(kernel, activeSessionId, ac.signal)) {
          if (ac.signal.aborted) break;
          const ev = parseStreamFrame(frame);
          if (ev !== null) setEvents((prev) => mergeEvents(prev, [ev]));
        }
      } catch {
        /* 实时流是尽力而为：回合完成由 session/wait 轮询与最终 session/events 兜底 */
      }
    })();
    return () => {
      cancelled = true;
      ac.abort();
    };
  }, [kernel, kernelUsable, activeId, activeSessionId, sessionNonce]);

  // ── 右抽屉：按当前 tab 读取（记忆 / 日记 / 心情记录 / 设置·主动问候）──
  useEffect(() => {
    if (!kernelUsable || activeId === null || !drawerOpen) return;
    let cancelled = false;
    const cid = activeId;
    if (drawerTab === "memory") {
      void (async () => {
        try {
          const all = await api.listMemories(kernel);
          if (cancelled) return;
          const tag = companionTag(cid);
          setMemories(all.filter((m) => m.tags.includes(tag)));
          setMemoryStatus("ready");
          setMemoryError(null);
        } catch (err) {
          if (cancelled) return;
          setMemoryStatus("error");
          setMemoryError(err);
        }
      })();
    } else if (drawerTab === "diary") {
      void (async () => {
        try {
          const res = await api.listDiaries(kernel, { companionId: cid, limit: 30 });
          if (cancelled) return;
          setDiaries(res.diaries);
          setDiaryStatus("ready");
          setDiaryError(null);
        } catch (err) {
          if (cancelled) return;
          setDiaryStatus("error");
          setDiaryError(err);
        }
      })();
    } else if (drawerTab === "mood") {
      void (async () => {
        try {
          const res = await api.listMoodLogs(kernel, { companionId: cid, limit: 50 });
          if (cancelled) return;
          setMoods(res.moodLogs);
          setMoodListStatus("ready");
          setMoodListError(null);
        } catch (err) {
          if (cancelled) return;
          setMoodListStatus("error");
          setMoodListError(err);
        }
      })();
    } else {
      void (async () => {
        try {
          const res = await api.listProactive(kernel, { companionId: cid });
          if (cancelled) return;
          setProactive(res.proactive);
          setProactiveStatus("ready");
          setProactiveError(null);
        } catch (err) {
          if (cancelled) return;
          setProactiveStatus("error");
          setProactiveError(err);
        }
      })();
    }
    return () => {
      cancelled = true;
    };
  }, [kernel, kernelUsable, activeId, drawerOpen, drawerTab, drawerNonce]);

  // ── 派生值 ──
  const activeCompanion = companions.find((c) => c.id === activeId) ?? null;
  const messages = useMemo<ChatMessage[]>(() => {
    const out = extractMessages(events);
    const greeting = config?.greeting ?? "";
    if (out.length === 0 && greeting.trim() !== "" && eventsStatus !== "error") {
      out.push({ id: "greeting", role: "assistant", kind: "greeting", text: greeting, time: null });
    }
    return out;
  }, [events, config, eventsStatus]);

  // ── 内部工具（只在事件/异步回调里调用）──

  const resetDrawerData = (): void => {
    setMemories([]);
    setMemoryStatus("idle");
    setMemoryError(null);
    setMemoryQuery("");
    setMemoryHits(null);
    setMemoryBusy(null);
    setDiaries([]);
    setDiaryStatus("idle");
    setDiaryError(null);
    setDiaryBusy(false);
    setMoods([]);
    setMoodListStatus("idle");
    setMoodListError(null);
    setProactive([]);
    setProactiveStatus("idle");
    setProactiveError(null);
    setProactiveBusy(false);
  };

  /** 切到某位伙伴（或 null = 无伙伴空态）：重置所有按伙伴归属的状态，由 effect 重新加载。 */
  const activate = (id: string | null): void => {
    roundTokenRef.current += 1;
    busyRef.current = false;
    cancelRequestedRef.current = false;
    setActiveId(id);
    setConfig(null);
    setConfigStatus(id === null ? "idle" : "loading");
    setConfigError(null);
    setHealth(null);
    setSession(null);
    setEvents([]);
    setEventsStatus("idle");
    setEventsError(null);
    setSessionMissing(false);
    setSessionRunning(false);
    setPhase("idle");
    setPendingUser(null);
    setSendError(null);
    setTurnFailure(null);
    setCancelled(false);
    setLastFailedText(null);
    setInput("");
    setMoodReplies([]);
    setVoiceNotice(null);
    setVoiceInputStatus("idle");
    setNotice(null);
    setCreateError(null);
    resetDrawerData();
  };

  const retryBoot = (): void => {
    setBoot({ status: "loading", error: null });
    setBootNonce((n) => n + 1);
    setConfigNonce((n) => n + 1);
  };

  const retryConfig = (): void => {
    if (activeId === null) return;
    setConfigStatus("loading");
    setConfigError(null);
    setConfigNonce((n) => n + 1);
  };

  const retryEvents = (): void => {
    setEventsStatus("loading");
    setEventsError(null);
    setSessionNonce((n) => n + 1);
  };

  const selectCompanion = (id: string): void => {
    if (id === activeId || busyRef.current) return;
    activate(id);
  };

  const toggleDrawer = (): void => {
    setDrawerOpen((v) => !v);
  };
  const closeDrawer = (): void => {
    setDrawerOpen(false);
  };
  const selectDrawerTab = (tab: DrawerTab): void => {
    setDrawerTab(tab);
  };
  const refreshDrawer = (): void => {
    setDrawerNonce((n) => n + 1);
  };
  const retryMemory = (): void => {
    setMemoryStatus("loading");
    setMemoryError(null);
    setDrawerNonce((n) => n + 1);
  };
  const retryDiary = (): void => {
    setDiaryStatus("loading");
    setDiaryError(null);
    setDrawerNonce((n) => n + 1);
  };
  const retryMoodList = (): void => {
    setMoodListStatus("loading");
    setMoodListError(null);
    setDrawerNonce((n) => n + 1);
  };
  const retryProactive = (): void => {
    setProactiveStatus("loading");
    setProactiveError(null);
    setDrawerNonce((n) => n + 1);
  };

  // ── 刷新（伙伴 / 健康 / 抽屉）──

  const refreshCompanionAndHealth = async (companionId: string): Promise<void> => {
    try {
      const next = await api.getCompanion(kernel, companionId);
      if (next !== null && aliveRef.current) {
        setCompanions((prev) => upsertCompanion(prev, next));
        setConfig((prev) =>
          prev === null || prev.companion.id !== next.id ? prev : { ...prev, companion: next }
        );
      }
    } catch {
      /* 回合后刷新失败不打断对话 */
    }
    try {
      const h = await api.getHealthStatus(kernel, { companionId });
      if (aliveRef.current && activeIdRef.current === companionId) setHealth(h);
    } catch {
      /* 健康状态尽力而为 */
    }
  };

  const refreshHealth = async (companionId: string): Promise<void> => {
    try {
      const h = await api.getHealthStatus(kernel, { companionId });
      if (aliveRef.current && activeIdRef.current === companionId) setHealth(h);
    } catch {
      /* 健康状态尽力而为 */
    }
  };

  // ── 对话回合 ──

  const sendMessage = async (rawText: string): Promise<void> => {
    const text = rawText.trim();
    const companionId = activeId;
    if (companionId === null || text === "" || busyRef.current) return;
    busyRef.current = true;
    const token = roundTokenRef.current + 1;
    roundTokenRef.current = token;
    cancelRequestedRef.current = false;
    setPhase("prompting");
    setPendingUser(text);
    setSendError(null);
    setTurnFailure(null);
    setCancelled(false);
    setNotice(null);

    let sid: string | null = activeSessionId;
    let startAfterSeq = maxSeqOf(events);
    let rebound = false;
    let failed = false;
    let aborted = false;
    let finalEvents: CompanionEvent[] | null = null;

    const bindFreshSession = async (): Promise<void> => {
      const created = await api.createSession(kernel, { agentPreset: COMPANION_AGENT_PRESET });
      const freshId = created.sessionId;
      const cfg = await api.getChatConfig(kernel, { companionId, sessionId: freshId });
      sid = freshId;
      rebound = true;
      startAfterSeq = -1;
      if (roundTokenRef.current !== token) return;
      setEvents([]);
      setEventsStatus("loading");
      setEventsError(null);
      setSessionMissing(false);
      setConfig(cfg);
      setConfigStatus("ready");
      setConfigError(null);
      setCompanions((prev) => upsertCompanion(prev, cfg.companion));
      setSession({ companionId, sessionId: freshId });
    };

    try {
      if (sid === null || sessionMissing) {
        await bindFreshSession();
        if (roundTokenRef.current !== token) return;
      }
      if (sid === null) throw new Error("companion session is not available after create");
      const promptOnce = async (target: string): Promise<void> => {
        const request: PromptRequest = buildPromptRequest(target, text, nextRequestId());
        await api.promptSession(kernel, request);
      };
      try {
        await promptOnce(sid);
      } catch (err) {
        if (extractErrorCode(err) === "session/not-found" && !rebound) {
          await bindFreshSession();
          if (roundTokenRef.current !== token) return;
          if (sid === null) throw err;
          await promptOnce(sid);
        } else {
          throw err;
        }
      }
      if (roundTokenRef.current !== token) return;
      setPhase("waiting");
      let afterSeq = startAfterSeq;
      for (;;) {
        if (cancelRequestedRef.current) break;
        if (roundTokenRef.current !== token) return;
        const waited = await api.waitSession(kernel, {
          sessionId: sid,
          timeoutMs: WAIT_TIMEOUT_MS,
          afterSeq,
          maxMessages: 100,
        });
        if (roundTokenRef.current !== token) return;
        if (waited.events.length > 0) {
          setEvents((prev) => mergeEvents(prev, waited.events));
          for (const ev of waited.events) if (ev.seq > afterSeq) afterSeq = ev.seq;
        }
        if (cancelRequestedRef.current) break;
        if (waited.reason === "idle" || waited.reason === "input-required") break;
        if (waited.reason !== "timeout") break;
      }
      // 回合后重读会话日志（权威结果）
      try {
        const page = await api.getSessionEvents(kernel, sid);
        if (roundTokenRef.current !== token) return;
        finalEvents = page.events;
        if (rebound) setEvents(mergeEvents([], page.events));
        else setEvents((prev) => mergeEvents(prev, page.events));
        setEventsStatus("ready");
        setEventsError(null);
      } catch {
        /* 保留 wait 轮询已合并的事件 */
      }
      if (cancelRequestedRef.current) {
        aborted = true;
        setCancelled(true);
      }
      if (finalEvents !== null) {
        const failure = findTurnFailureAfter(finalEvents, startAfterSeq);
        if (failure !== null) {
          if (failure.aborted) {
            aborted = true;
            setCancelled(true);
          } else {
            failed = true;
            setTurnFailure(failure);
            setLastFailedText(text);
          }
        }
      }
      // 回合后的自动亲密度 / 自动记忆 / 自动日记由内核完成：刷新伙伴与健康状态读结果
      await refreshCompanionAndHealth(companionId);
      if (roundTokenRef.current !== token) return;
      if (drawerOpenRef.current) setDrawerNonce((n) => n + 1);
      if (autoRead && finalEvents !== null && !failed && !aborted) {
        const msgs = extractMessages(finalEvents);
        const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant");
        if (lastAssistant !== undefined) {
          const voice = activeCompanionRef.current?.voice ?? null;
          void speakText(lastAssistant.text, companionId, voice);
        }
      }
    } catch (err) {
      if (roundTokenRef.current === token) {
        setSendError(err);
        setLastFailedText(text);
      }
    } finally {
      if (roundTokenRef.current === token) {
        setPendingUser(null);
        setPhase("idle");
        busyRef.current = false;
      }
    }
  };

  const stopRound = (): void => {
    if (phase === "idle") return;
    cancelRequestedRef.current = true;
    const sid = activeSessionId;
    if (sid !== null) {
      void api.cancelSession(kernel, sid).catch(() => undefined);
    }
  };

  const retrySend = (): void => {
    const text = lastFailedText;
    if (text === null) return;
    setSendError(null);
    setTurnFailure(null);
    void sendMessage(text);
  };

  // ── 心情 ──

  const recordMood = async (score: number): Promise<void> => {
    const companionId = activeId;
    if (companionId === null || moodBusy) return;
    setMoodBusy(true);
    setNotice(null);
    const option = moodOptionFor(score);
    try {
      const res = await api.logMood(kernel, {
        companionId,
        label: option.label,
        score: option.score,
      });
      if (!aliveRef.current) return;
      if (res.companion !== null) {
        const nextCompanion = res.companion;
        setCompanions((prev) => upsertCompanion(prev, nextCompanion));
        setConfig((prev) =>
          prev === null || prev.companion.id !== nextCompanion.id
            ? prev
            : { ...prev, companion: nextCompanion }
        );
      }
      setMoodReplies((prev) => [
        ...prev.slice(-9),
        {
          id: res.moodLog.id || `mood-${String(Date.now())}`,
          label: res.moodLog.label,
          score: res.moodLog.score,
          reply: res.reply,
          at: res.moodLog.createdAt,
        },
      ]);
      if (drawerOpenRef.current && drawerTabRef.current === "mood") {
        setMoodListStatus("loading");
        setDrawerNonce((n) => n + 1);
      }
      void refreshHealth(companionId);
    } catch (err) {
      if (aliveRef.current) {
        setNotice({ kind: "error", error: err, titleKey: "panel.companion.error.title.mood" });
      }
    } finally {
      if (aliveRef.current) setMoodBusy(false);
    }
  };

  // ── 语音：TTS 朗读（companion.ttsSpeak → 失败回退 host.voice.ttsSpeak）──

  const speakText = async (
    rawText: string,
    companionIdOverride?: string,
    voiceOverride?: CompanionView["voice"] | null
  ): Promise<void> => {
    const companionId = companionIdOverride ?? activeIdRef.current;
    const content = truncateText(rawText.trim(), 5000);
    if (companionId === null || content === "") return;
    setVoiceBusy(true);
    setVoiceNotice(null);
    try {
      const res = await api.ttsSpeak(kernel, { companionId, text: content });
      if (!aliveRef.current) return;
      if (res.spoken) {
        setVoiceNotice({ kind: "info", key: "panel.companion.voice.spoken" });
      } else if (res.reason === "voice-disabled") {
        setVoiceNotice({ kind: "info", key: "panel.companion.voice.disabled" });
      } else if (res.reason === "engine-unsupported") {
        setVoiceNotice({ kind: "info", key: "panel.companion.voice.unsupported" });
      } else {
        setVoiceNotice({ kind: "info", key: "panel.companion.voice.notSpoken" });
      }
    } catch (err) {
      try {
        const voice =
          voiceOverride === undefined ? (activeCompanionRef.current?.voice ?? null) : voiceOverride;
        await host.voice.ttsSpeak(content, voiceOptionsFor(voice));
        if (aliveRef.current)
          setVoiceNotice({ kind: "info", key: "panel.companion.voice.spokenHost" });
      } catch (err2) {
        if (aliveRef.current) {
          setVoiceNotice({
            kind: "error",
            error: errorMessageOf(err2) !== "" ? err2 : err,
            titleKey: "panel.companion.error.title.voice",
          });
        }
      }
    } finally {
      if (aliveRef.current) setVoiceBusy(false);
    }
  };

  /** 按住说话：whisper 模型就绪后走 host.components.transcribe(audioPath)（无录音管线 → 选音频文件转写）。 */
  const beginVoiceInput = async (): Promise<void> => {
    if (activeId === null || busyRef.current || voiceInputStatus === "checking") return;
    setVoiceNotice(null);
    setVoiceInputStatus("checking");
    try {
      const status = parseWhisperStatus(await host.components.whisperStatus());
      if (!status.present) {
        if (aliveRef.current) {
          setVoiceInputStatus("idle");
          setVoiceNotice({ kind: "info", key: "panel.companion.voice.whisperMissing" });
        }
        return;
      }
      const audioPath = await host.dialog.openFile({
        filters: [{ name: "Audio", extensions: ["wav", "mp3", "m4a", "ogg", "flac", "webm"] }],
      });
      if (audioPath === "") {
        if (aliveRef.current) setVoiceInputStatus("idle");
        return;
      }
      const transcript = (await host.components.transcribe(audioPath)).trim();
      if (!aliveRef.current) return;
      setVoiceInputStatus("idle");
      if (transcript === "") {
        setVoiceNotice({ kind: "info", key: "panel.companion.voice.emptyTranscript" });
        return;
      }
      setInput((prev) => (prev.trim() === "" ? transcript : `${prev.trimEnd()} ${transcript}`));
      setVoiceNotice({ kind: "info", key: "panel.companion.voice.transcribed" });
    } catch (err) {
      if (aliveRef.current) {
        setVoiceInputStatus("idle");
        setVoiceNotice({
          kind: "error",
          error: err,
          titleKey: "panel.companion.error.title.voice",
        });
      }
    }
  };

  // ── 创建 / 删除伙伴 ──

  const handleCreated = (created: CompanionView): void => {
    setCompanions((prev) => upsertCompanion(prev, created));
    setCreateOpen(false);
    setCreateError(null);
    if (created.id !== activeIdRef.current) {
      activate(created.id);
    } else {
      setNotice({ kind: "info", key: "panel.companion.settings.saved" });
    }
  };

  const createFromCard = async (card: CardLite): Promise<void> => {
    if (createBusyRef.current) return;
    createBusyRef.current = true;
    setCreateBusy(true);
    setCreateError(null);
    try {
      const name = card.name.trim() !== "" ? card.name.trim() : card.id;
      const payload: JsonObject = { characterId: card.id, name };
      const created = await api.createCompanion(kernel, payload);
      if (aliveRef.current) handleCreated(created);
    } catch (err) {
      if (aliveRef.current) setCreateError(err);
    } finally {
      createBusyRef.current = false;
      if (aliveRef.current) setCreateBusy(false);
    }
  };

  const createNew = async (draft: NewCompanionDraft): Promise<void> => {
    if (createBusyRef.current) return;
    const name = draft.name.trim();
    if (name === "") {
      setCreateError({
        code: "companion/invalid-argument",
        message: t("panel.companion.create.nameRequired"),
      });
      return;
    }
    createBusyRef.current = true;
    setCreateBusy(true);
    setCreateError(null);
    try {
      const voiceId = draft.voiceId.trim();
      const voice: Record<string, unknown> = {
        engine: draft.engine,
        rate: clamp(Math.round(draft.rate), -10, 10),
        pitch: 0,
        volume: 100,
      };
      if (voiceId !== "") voice["voiceId"] = voiceId;
      const payload: JsonObject = { name, voice: toWireObject(voice) };
      if (draft.personaPrompt.trim() !== "") payload["personaPrompt"] = draft.personaPrompt.trim();
      if (draft.speechStyle.trim() !== "") payload["speechStyle"] = draft.speechStyle.trim();
      if (draft.greetingStyle.trim() !== "") payload["greetingStyle"] = draft.greetingStyle.trim();
      if (draft.avatarPath.trim() !== "") payload["avatarPath"] = draft.avatarPath.trim();
      const created = await api.createCompanion(kernel, payload);
      if (aliveRef.current) handleCreated(created);
    } catch (err) {
      if (aliveRef.current) setCreateError(err);
    } finally {
      createBusyRef.current = false;
      if (aliveRef.current) setCreateBusy(false);
    }
  };

  const openCreate = (): void => {
    setCreateError(null);
    setCreateOpen(true);
  };
  const closeCreate = (): void => {
    if (createBusyRef.current) return;
    setCreateOpen(false);
    setCreateError(null);
  };

  const removeCompanion = async (id: string): Promise<void> => {
    try {
      await api.deleteCompanion(kernel, id);
      if (!aliveRef.current) return;
      const remaining = companionsRef.current.filter((c) => c.id !== id);
      setCompanions(remaining);
      if (activeIdRef.current === id) activate(remaining[0]?.id ?? null);
      setNotice({ kind: "info", key: "panel.companion.settings.deleted" });
    } catch (err) {
      if (aliveRef.current) {
        setNotice({ kind: "error", error: err, titleKey: "panel.companion.error.title.delete" });
      }
    }
  };

  // ── 设置：伙伴资料 / 声线 / 开关 ──

  const patchCompanion = async (patch: JsonObject, okKey?: string): Promise<boolean> => {
    const companionId = activeIdRef.current;
    if (companionId === null) return false;
    try {
      const updated = await api.updateCompanion(kernel, { ...patch, id: companionId });
      if (!aliveRef.current) return false;
      setCompanions((prev) => upsertCompanion(prev, updated));
      setConfig((prev) =>
        prev === null || prev.companion.id !== updated.id
          ? prev
          : {
              ...prev,
              companion: updated,
              voice: updated.voice,
              memoryAutoExtract: updated.memoryAutoExtract,
              diaryEnabled: updated.diaryEnabled,
              proactive: updated.proactive,
            }
      );
      if (okKey !== undefined) setNotice({ kind: "info", key: okKey });
      return true;
    } catch (err) {
      if (aliveRef.current) {
        setNotice({ kind: "error", error: err, titleKey: "panel.companion.error.title.settings" });
      }
      return false;
    }
  };

  const patchSettings = async (patch: JsonObject, okKey?: string): Promise<void> => {
    try {
      const next = await api.updateSettings(kernel, patch);
      if (!aliveRef.current) return;
      setSettings(next);
      if (okKey !== undefined) setNotice({ kind: "info", key: okKey });
    } catch (err) {
      if (aliveRef.current) {
        setNotice({ kind: "error", error: err, titleKey: "panel.companion.error.title.settings" });
      }
    }
  };

  const saveProfileSettings = async (draft: ProfileDraft): Promise<boolean> => {
    const name = draft.name.trim();
    if (name === "") {
      setNotice({ kind: "info", key: "panel.companion.create.nameRequired" });
      return false;
    }
    return patchCompanion(
      {
        name,
        speechStyle: draft.speechStyle.trim(),
        greetingStyle: draft.greetingStyle.trim(),
      },
      "panel.companion.settings.saved"
    );
  };

  const saveVoiceSettings = async (draft: VoiceDraft): Promise<boolean> => {
    const voiceId = draft.voiceId.trim();
    const voice: Record<string, unknown> = {
      engine: draft.engine,
      rate: clamp(Math.round(draft.rate), -10, 10),
      pitch: activeCompanionRef.current?.voice.pitch ?? 0,
      volume: clamp(Math.round(draft.volume), 0, 100),
    };
    if (voiceId !== "") voice["voiceId"] = voiceId;
    return patchCompanion({ voice: toWireObject(voice) }, "panel.companion.settings.saved");
  };

  const setCompanionFlag = async (
    flag: "proactive" | "memoryAutoExtract" | "diaryEnabled",
    next: boolean
  ): Promise<void> => {
    await patchCompanion({ [flag]: next }, "panel.companion.settings.saved");
  };

  const setSettingsFlag = async (
    flag: "healthHintsEnabled" | "diaryAutoEnabled" | "memoryAutoEnabled",
    next: boolean
  ): Promise<void> => {
    await patchSettings({ [flag]: next }, "panel.companion.settings.saved");
  };

  // ── 右抽屉：记忆（companion/remember|recall|extractMemory；memory/list|save|delete）──

  const addMemory = async (content: string): Promise<void> => {
    const companionId = activeIdRef.current;
    const text = content.trim();
    if (companionId === null) return;
    if (text === "") {
      setNotice({ kind: "info", key: "panel.companion.memory.contentRequired" });
      return;
    }
    setMemoryBusy("add");
    try {
      await api.remember(kernel, { companionId, content: text });
      if (!aliveRef.current) return;
      setNotice({ kind: "info", key: "panel.companion.memory.added" });
      setMemoryStatus("loading");
      setDrawerNonce((n) => n + 1);
    } catch (err) {
      if (aliveRef.current) {
        setNotice({ kind: "error", error: err, titleKey: "panel.companion.error.title.memory" });
      }
    } finally {
      if (aliveRef.current) setMemoryBusy(null);
    }
  };

  const saveMemoryEdit = async (memory: MemoryView, content: string): Promise<void> => {
    const text = content.trim();
    if (text === "") {
      setNotice({ kind: "info", key: "panel.companion.memory.contentRequired" });
      return;
    }
    setMemoryBusy(`save:${memory.id}`);
    try {
      const payload: JsonObject = {
        id: memory.id,
        content: text,
        tags: memory.tags,
        enabled: memory.enabled,
        weight: memory.weight,
      };
      await api.saveMemory(kernel, payload);
      if (!aliveRef.current) return;
      setNotice({ kind: "info", key: "panel.companion.memory.saved" });
      setMemoryStatus("loading");
      setDrawerNonce((n) => n + 1);
    } catch (err) {
      if (aliveRef.current) {
        setNotice({ kind: "error", error: err, titleKey: "panel.companion.error.title.memory" });
      }
    } finally {
      if (aliveRef.current) setMemoryBusy(null);
    }
  };

  const removeMemory = async (id: string): Promise<void> => {
    setMemoryBusy(`delete:${id}`);
    try {
      await api.deleteMemory(kernel, id);
      if (!aliveRef.current) return;
      setNotice({ kind: "info", key: "panel.companion.memory.deleted" });
      setMemoryStatus("loading");
      setDrawerNonce((n) => n + 1);
    } catch (err) {
      if (aliveRef.current) {
        setNotice({ kind: "error", error: err, titleKey: "panel.companion.error.title.memory" });
      }
    } finally {
      if (aliveRef.current) setMemoryBusy(null);
    }
  };

  const recallMemories = async (query: string): Promise<void> => {
    const companionId = activeIdRef.current;
    const q = query.trim();
    if (companionId === null || q === "") return;
    setMemoryBusy("recall");
    try {
      const res = await api.recall(kernel, { companionId, query: q, topK: 10 });
      if (!aliveRef.current) return;
      setMemoryHits(res.results);
      setNotice(
        res.results.length === 0
          ? { kind: "info", key: "panel.companion.memory.recallEmpty" }
          : null
      );
    } catch (err) {
      if (aliveRef.current) {
        setNotice({ kind: "error", error: err, titleKey: "panel.companion.error.title.memory" });
      }
    } finally {
      if (aliveRef.current) setMemoryBusy(null);
    }
  };

  const clearRecall = (): void => {
    setMemoryHits(null);
    setMemoryQuery("");
  };

  const extractMemories = async (): Promise<void> => {
    const companionId = activeIdRef.current;
    if (companionId === null) return;
    setMemoryBusy("extract");
    try {
      const request: { companionId: string; sessionId?: string } = { companionId };
      if (activeSessionId !== null) request.sessionId = activeSessionId;
      const res = await api.extractMemory(kernel, request);
      if (!aliveRef.current) return;
      setNotice({
        kind: "info",
        key: "panel.companion.memory.extractResult",
        vars: { written: res.written.length, skipped: res.skipped.length },
      });
      setMemoryStatus("loading");
      setDrawerNonce((n) => n + 1);
    } catch (err) {
      if (aliveRef.current) {
        setNotice({ kind: "error", error: err, titleKey: "panel.companion.error.title.memory" });
      }
    } finally {
      if (aliveRef.current) setMemoryBusy(null);
    }
  };

  // ── 右抽屉：日记 ──

  const generateDiaryNow = async (): Promise<void> => {
    const companionId = activeIdRef.current;
    if (companionId === null || diaryBusy) return;
    setDiaryBusy(true);
    try {
      const request: { companionId: string; sessionId?: string } = { companionId };
      if (activeSessionId !== null) request.sessionId = activeSessionId;
      await api.generateDiary(kernel, request);
      if (!aliveRef.current) return;
      setNotice({ kind: "info", key: "panel.companion.diary.generated" });
      setDiaryStatus("loading");
      setDrawerNonce((n) => n + 1);
    } catch (err) {
      if (aliveRef.current) {
        setNotice({ kind: "error", error: err, titleKey: "panel.companion.error.title.diary" });
      }
    } finally {
      if (aliveRef.current) setDiaryBusy(false);
    }
  };

  const removeDiary = async (id: string): Promise<void> => {
    if (diaryBusy) return;
    setDiaryBusy(true);
    try {
      await api.deleteDiary(kernel, id);
      if (!aliveRef.current) return;
      setNotice({ kind: "info", key: "panel.companion.diary.deleted" });
      setDiaryStatus("loading");
      setDrawerNonce((n) => n + 1);
    } catch (err) {
      if (aliveRef.current) {
        setNotice({ kind: "error", error: err, titleKey: "panel.companion.error.title.diary" });
      }
    } finally {
      if (aliveRef.current) setDiaryBusy(false);
    }
  };

  // ── 右抽屉：心情记录删除 ──

  const removeMoodLog = async (id: string): Promise<void> => {
    try {
      await api.deleteMoodLog(kernel, id);
      if (!aliveRef.current) return;
      setNotice({ kind: "info", key: "panel.companion.moodLog.deleted" });
      setMoodListStatus("loading");
      setDrawerNonce((n) => n + 1);
    } catch (err) {
      if (aliveRef.current) {
        setNotice({ kind: "error", error: err, titleKey: "panel.companion.error.title.mood" });
      }
    }
  };

  // ── 右抽屉：主动问候 ──

  const addProactive = async (draft: {
    kind: ProactiveKind;
    text: string;
    time: string;
  }): Promise<boolean> => {
    const companionId = activeIdRef.current;
    if (companionId === null || proactiveBusy) return false;
    const text = draft.text.trim();
    const time = draft.time.trim();
    if ((draft.kind === "remind" || draft.kind === "custom") && time === "") {
      setNotice({ kind: "info", key: "panel.companion.settings.proactiveTimeRequired" });
      return false;
    }
    setProactiveBusy(true);
    try {
      const request: {
        companionId: string;
        kind: ProactiveKind;
        text?: string;
        time?: string;
      } = { companionId, kind: draft.kind };
      if (text !== "") request.text = text;
      if (time !== "") request.time = time;
      await api.createProactive(kernel, request);
      if (!aliveRef.current) return false;
      setNotice({ kind: "info", key: "panel.companion.settings.proactiveCreated" });
      setProactiveStatus("loading");
      setDrawerNonce((n) => n + 1);
      return true;
    } catch (err) {
      if (aliveRef.current) {
        setNotice({ kind: "error", error: err, titleKey: "panel.companion.error.title.proactive" });
      }
      return false;
    } finally {
      if (aliveRef.current) setProactiveBusy(false);
    }
  };

  const toggleProactive = async (item: CompanionProactive): Promise<void> => {
    if (proactiveBusy) return;
    setProactiveBusy(true);
    try {
      await api.updateProactive(kernel, { id: item.id, patch: { enabled: !item.enabled } });
      if (!aliveRef.current) return;
      setNotice({ kind: "info", key: "panel.companion.settings.saved" });
      setProactiveStatus("loading");
      setDrawerNonce((n) => n + 1);
    } catch (err) {
      if (aliveRef.current) {
        setNotice({ kind: "error", error: err, titleKey: "panel.companion.error.title.proactive" });
      }
    } finally {
      if (aliveRef.current) setProactiveBusy(false);
    }
  };

  const removeProactive = async (id: string): Promise<void> => {
    if (proactiveBusy) return;
    setProactiveBusy(true);
    try {
      await api.deleteProactive(kernel, id);
      if (!aliveRef.current) return;
      setNotice({ kind: "info", key: "panel.companion.settings.proactiveDeleted" });
      setProactiveStatus("loading");
      setDrawerNonce((n) => n + 1);
    } catch (err) {
      if (aliveRef.current) {
        setNotice({ kind: "error", error: err, titleKey: "panel.companion.error.title.proactive" });
      }
    } finally {
      if (aliveRef.current) setProactiveBusy(false);
    }
  };

  return {
    // 基础
    t,
    kernelState,
    kernelUsable,
    // 启动 / 伙伴
    boot,
    companions,
    cards,
    settings,
    activeId,
    activeCompanion,
    selectCompanion,
    retryBoot,
    // 配置 / 健康
    config,
    configStatus,
    configError,
    retryConfig,
    health,
    // 会话
    activeSessionId,
    events,
    eventsStatus,
    eventsError,
    retryEvents,
    sessionMissing,
    sessionRunning,
    // 回合
    messages,
    phase,
    pendingUser,
    sendError,
    turnFailure,
    cancelled,
    input,
    setInput,
    sendMessage,
    stopRound,
    retrySend,
    // 心情
    moodReplies,
    moodBusy,
    recordMood,
    // 语音
    voiceBusy,
    voiceNotice,
    setVoiceNotice,
    voiceInputStatus,
    autoRead,
    setAutoRead,
    speakText,
    beginVoiceInput,
    // 提示
    notice,
    setNotice,
    // 创建 / 删除
    createOpen,
    createBusy,
    createError,
    openCreate,
    closeCreate,
    createFromCard,
    createNew,
    removeCompanion,
    // 设置
    saveProfileSettings,
    saveVoiceSettings,
    setCompanionFlag,
    setSettingsFlag,
    // 抽屉
    drawerOpen,
    drawerTab,
    toggleDrawer,
    closeDrawer,
    selectDrawerTab,
    refreshDrawer,
    retryMemory,
    retryDiary,
    retryMoodList,
    retryProactive,
    memories,
    memoryStatus,
    memoryError,
    memoryQuery,
    setMemoryQuery,
    memoryHits,
    memoryBusy,
    addMemory,
    saveMemoryEdit,
    removeMemory,
    recallMemories,
    clearRecall,
    extractMemories,
    diaries,
    diaryStatus,
    diaryError,
    diaryBusy,
    generateDiaryNow,
    removeDiary,
    moods,
    moodListStatus,
    moodListError,
    removeMoodLog,
    proactive,
    proactiveStatus,
    proactiveError,
    proactiveBusy,
    addProactive,
    toggleProactive,
    removeProactive,
    // 给组件用的纯常量
    moodOptions: MOOD_OPTIONS,
  };
}

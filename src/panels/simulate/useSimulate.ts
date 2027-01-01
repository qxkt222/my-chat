// panels/simulate/useSimulate.ts — 推演面板控制器（W8-C）：三态引导 + 会话列表 + 消息流 + 推演轮次 + 编辑动作。
//
// 数据面（全部经 PanelProps.kernel，见 ./api.ts）：
//   · chat/sim.*（mychat_sim 域）；session/*（DSH 原生：create / prompt / cancel / wait / events / observeEvent）。
// 轮次模型：session/prompt → 循环 session/wait（观察 completed/timeout；期间 best-effort 订阅 observeEvent 实时事件，
// 并在每次 wait 后刷新 session/events）→ 结束/中断后刷新消息与会话记录（kernel-sim 的 agent/turn-stopping 已在
// 回合结束时把 inline 解析结果与 stateSyncDue / anchorDue / summaryDue 记账写回 chat.sim.patchConversation）。
// 中断：session/cancel（不丢弃排队输入）。
//
// 状态派生说明（满足 react-hooks v7 规则）：不在 effect 里同步 setState；
//   · 当前推演 = 深链参数 ?conv=（或点击选择写入的同一个 paramConv）在列表中的命中项，否则列表首个；
//   · 消息按 sessionId 打标（messagesFor）：切会话时未加载的新会话自然显示 loading，不闪旧会话消息。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KernelConnState } from "@/kernel/types";
import type { PanelProps } from "../types";
import * as api from "./api";
import { SimPanelError } from "./api";
import { createSimulateT, type SimT } from "./i18n";
import {
  CONTINUE_PROMPT,
  DEFAULT_SIM_DEFAULTS,
  EVENTS_MAX_MESSAGES,
  SIM_AGENT_PRESET,
  SIM_SESSION_PREFIX,
  WAIT_TIMEOUT_MS,
  asRecord,
  asString,
  buildConfigPatch,
  buildNewConversation,
  clampRounds,
  cleanStateTable,
  extractStatePatchFromReply,
  failureToErrorInfo,
  findTurnFailureAfter,
  formatDiceForInput,
  nowIso,
  rollDice,
  timeStepPrompt,
  toSimErrorInfo,
  uuid,
} from "./logic";
import type {
  NewSimDraft,
  SimConfigDraft,
  SimConversation,
  SimDefaults,
  SimErrorInfo,
  SimMessage,
  SimNotice,
  SimPhase,
  SimTimelineEntry,
} from "./types";

export type SimBootState =
  { state: "loading" } | { state: "ready" } | { state: "error"; error: SimErrorInfo };

export type SimMsgState = "idle" | "loading" | "ready" | "error";

export interface SimController {
  t: SimT;
  kernelState: KernelConnState;
  kernelUsable: boolean;
  boot: SimBootState;
  readOnly: boolean;
  conversations: SimConversation[];
  activeId: string | null;
  active: SimConversation | null;
  missingConvId: string | null;
  messages: SimMessage[];
  msgState: SimMsgState;
  msgError: SimErrorInfo | null;
  sessionMissing: boolean;
  messageCount: number;
  running: boolean;
  phase: SimPhase;
  liveEvent: string | null;
  roundError: SimErrorInfo | null;
  cancelled: boolean;
  pendingUser: string | null;
  notice: SimNotice | null;
  search: string;
  sidebarOpen: boolean;
  showState: boolean;
  showTimeline: boolean;
  newModalOpen: boolean;
  creating: boolean;
  createError: SimErrorInfo | null;
  configOpen: boolean;
  deleteTarget: SimConversation | null;
  simDefaults: SimDefaults;
  input: string;
  roundsDraft: { id: string; n: number } | null;
  syncing: boolean;

  retryBoot: () => void;
  selectConversation: (sessionId: string) => void;
  setSearch: (value: string) => void;
  toggleSidebar: () => void;
  toggleStatePanel: () => void;
  toggleTimelinePanel: () => void;
  openNewModal: () => void;
  closeNewModal: () => void;
  createSimulation: (draft: NewSimDraft) => Promise<boolean>;
  requestDelete: (conv: SimConversation) => void;
  cancelDelete: () => void;
  confirmDelete: () => Promise<void>;
  openConfig: () => void;
  closeConfig: () => void;
  saveConfig: (draft: SimConfigDraft) => Promise<boolean>;
  setObserverMode: (on: boolean) => void;
  saveWorldState: (text: string) => Promise<boolean>;
  saveStateTable: (table: Record<string, string>) => Promise<boolean>;
  addTimelineEntry: (time: string, event: string) => Promise<boolean>;
  removeTimelineEntry: (index: number) => Promise<boolean>;
  syncStateNow: () => Promise<void>;
  setInput: (value: string) => void;
  appendDiceRoll: (dice: string, thresholdText: string) => void;
  sendRound: (text: string) => Promise<void>;
  retryLastRound: () => Promise<void>;
  continueRounds: (rounds: number) => Promise<void>;
  timeStep: (duration: string) => Promise<void>;
  cancelRound: () => Promise<void>;
  setRounds: (n: number) => void;
  goModels: () => void;
  clearNotice: () => void;
  openFirst: () => void;
}

const EMPTY_MESSAGES: SimMessage[] = [];

function findConv(list: SimConversation[], sessionId: string | null): SimConversation | null {
  if (sessionId === null) return null;
  return list.find((c) => c.sessionId === sessionId) ?? null;
}

export function useSimulate(props: PanelProps): SimController {
  const { kernel, i18n, navigate, events } = props;
  const t = useMemo(() => createSimulateT(i18n), [i18n]);

  // ── 内核连接状态（connecting | ready | degraded | down；degraded 仍可用）──
  const [kernelState, setKernelState] = useState<KernelConnState>(() => kernel.status().state);
  useEffect(() => {
    return kernel.subscribeStatus((s) => {
      setKernelState(s.state);
    });
  }, [kernel]);
  const kernelUsable = kernelState === "ready" || kernelState === "degraded";

  // ── 状态 ──
  const [boot, setBoot] = useState<SimBootState>({ state: "loading" });
  const [readOnly, setReadOnly] = useState(false);
  const [conversations, setConversations] = useState<SimConversation[]>([]);
  const [paramConv, setParamConv] = useState<string | null>(
    () => props.params.get("conv") ?? props.params.get("id")
  );
  const [reloadTick, setReloadTick] = useState(0);
  const [simDefaults, setSimDefaults] = useState<SimDefaults>(() => ({ ...DEFAULT_SIM_DEFAULTS }));

  // 消息（按 sessionId 打标：messagesFor 是 messages/messageCount 所属的会话）
  const [messages, setMessages] = useState<SimMessage[]>([]);
  const [messagesFor, setMessagesFor] = useState<string | null>(null);
  const [msgState, setMsgState] = useState<SimMsgState>("ready");
  const [msgError, setMsgError] = useState<SimErrorInfo | null>(null);
  const [msgErrorFor, setMsgErrorFor] = useState<string | null>(null);
  const [sessionMissing, setSessionMissing] = useState(false);
  const [messageCount, setMessageCount] = useState(0);

  const [running, setRunning] = useState(false);
  const [phase, setPhase] = useState<SimPhase>("idle");
  const [liveEvent, setLiveEvent] = useState<string | null>(null);
  const [roundError, setRoundError] = useState<SimErrorInfo | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [pendingUser, setPendingUser] = useState<string | null>(null);
  const [notice, setNotice] = useState<SimNotice | null>(null);
  const [syncing, setSyncing] = useState(false);

  const [search, setSearch] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [showState, setShowState] = useState(true);
  const [showTimeline, setShowTimeline] = useState(true);
  const [newModalOpen, setNewModalOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<SimErrorInfo | null>(null);
  const [configOpen, setConfigOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<SimConversation | null>(null);
  const [input, setInput] = useState("");
  const [roundsDraft, setRoundsDraft] = useState<{ id: string; n: number } | null>(null);

  // ── 当前推演（深链 ?conv= 命中项 / 列表首个；未命中 → 不存在）──
  const paramInList = paramConv !== null && conversations.some((c) => c.sessionId === paramConv);
  const missingConvId =
    boot.state === "ready" && !readOnly && paramConv !== null && !paramInList ? paramConv : null;
  const active = useMemo<SimConversation | null>(() => {
    if (missingConvId !== null) return null;
    if (paramInList) return findConv(conversations, paramConv);
    return conversations[0] ?? null;
  }, [conversations, paramConv, paramInList, missingConvId]);
  const activeId = active?.sessionId ?? null;

  // ── 当前会话的可见消息（未加载完的新会话 → loading + 空列表，不闪旧消息）──
  const messagesMatch = activeId !== null && messagesFor === activeId;
  const displayMessages = messagesMatch ? messages : EMPTY_MESSAGES;
  const displayCount = messagesMatch ? messageCount : 0;
  const displayMsgState: SimMsgState =
    activeId === null ? "idle" : messagesMatch ? msgState : "loading";
  const displayMsgError = activeId !== null && msgErrorFor === activeId ? msgError : null;
  const displaySessionMissing = messagesMatch && sessionMissing;

  // ── 可变句柄（只在效应 / 事件回调里读写）──
  const aliveRef = useRef(true);
  const convsRef = useRef<SimConversation[]>([]);
  const activeIdRef = useRef<string | null>(null);
  const messagesRef = useRef<SimMessage[]>([]);
  const countRef = useRef(0);
  const metaRef = useRef<{ sessionId: string; maxSeq: number; count: number }>({
    sessionId: "",
    maxSeq: -1,
    count: 0,
  });
  const runningRef = useRef(false);
  const syncingRef = useRef(false);
  const creatingRef = useRef(false);
  const cancelRequestedRef = useRef(false);
  const loopCancelRef = useRef(false);
  const runTokenRef = useRef(0);
  const roundFailedRef = useRef(false);
  const lastPromptRef = useRef("");
  const observeAbortRef = useRef<AbortController | null>(null);
  const readOnlyRef = useRef(false);
  const deleteTargetRef = useRef<SimConversation | null>(null);

  // render 期同步（而非 passive useEffect）：DOM 一提交，事件处理器 / 异步监听器读到的就是本次渲染的最新值，
  // 消除「DOM 已出现 → passive effect 尚未刷 ref」窗口内的陈旧读取（W8 验收 P1-1：消息刚渲染就点「同步状态」
  // 曾读到空消息 → patch 缺 worldState/timeLabel/timeline；与 W8-A chat useChat.ts 同模式）。
  convsRef.current = conversations;
  activeIdRef.current = activeId;
  messagesRef.current = displayMessages;
  countRef.current = displayCount;
  readOnlyRef.current = readOnly;
  deleteTargetRef.current = deleteTarget;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      observeAbortRef.current?.abort();
    };
  }, []);

  // ── 启动加载：chat/sim.listConversations + chat/sim.getGlobal ──
  // 不在 effect 同步段 setState（react-hooks/set-state-in-effect）：先发起请求，再在回调里落状态；
  // loading 态由初始值 / retryBoot 给出。
  useEffect(() => {
    if (!kernelUsable) return;
    let alive = true;
    void api
      .listSimConversations(kernel)
      .then((list) =>
        api
          .getSimGlobal(kernel)
          .catch((): SimDefaults => ({ ...DEFAULT_SIM_DEFAULTS }))
          .then((defaults) => ({ list, defaults }))
      )
      .then(({ list, defaults }) => {
        if (!alive || !aliveRef.current) return;
        setSimDefaults(defaults);
        setConversations(list);
        setReadOnly(false);
        setBoot({ state: "ready" });
      })
      .catch((err: unknown) => {
        if (!alive || !aliveRef.current) return;
        const info = toSimErrorInfo(err);
        if (info.kind === "schema-too-new") {
          setConversations([]);
          setReadOnly(true);
          setBoot({ state: "ready" });
          return;
        }
        setBoot({ state: "error", error: info });
      });
    return () => {
      alive = false;
    };
  }, [kernelUsable, reloadTick, kernel]);

  // ── 深链参数（#/simulate?conv=<sessionId>）与 params 事件 ──
  useEffect(() => {
    return events.on("params", (p) => {
      setParamConv(p.get("conv") ?? p.get("id"));
    });
  }, [events]);

  // ── 消息（DSH 会话日志 session/events）──
  const applyEvents = useCallback((res: api.SessionEventsResult, sessionId: string): void => {
    metaRef.current = { sessionId, maxSeq: res.maxSeq, count: res.count };
    setMessages(res.messages);
    setMessagesFor(sessionId);
    setMessageCount(res.count);
    setSessionMissing(false);
    setMsgError(null);
    setMsgErrorFor(null);
    setMsgState("ready");
  }, []);

  const refreshMessages = useCallback(
    async (sessionId: string, silent: boolean): Promise<api.SessionEventsResult | null> => {
      try {
        const res = await api.sessionEvents(kernel, sessionId, EVENTS_MAX_MESSAGES);
        if (aliveRef.current && activeIdRef.current === sessionId) applyEvents(res, sessionId);
        return res;
      } catch (err) {
        if (!aliveRef.current) return null;
        const info = toSimErrorInfo(err);
        if (activeIdRef.current === sessionId) {
          if (info.kind === "not-found") {
            metaRef.current = { sessionId, maxSeq: -1, count: 0 };
            setMessages([]);
            setMessagesFor(sessionId);
            setMessageCount(0);
            setSessionMissing(true);
            setMsgError(null);
            setMsgErrorFor(null);
            setMsgState("ready");
          } else if (!silent) {
            setMessages([]);
            setMessagesFor(sessionId);
            setMessageCount(0);
            setMsgError(info);
            setMsgErrorFor(sessionId);
            setMsgState("error");
          }
        }
        return null;
      }
    },
    [kernel, applyEvents]
  );

  // 当前会话切换 / 重载 → 读取会话日志（请求发出后在回调里落状态，见 react-hooks/set-state-in-effect 约定）。
  useEffect(() => {
    if (!kernelUsable || boot.state !== "ready") return;
    if (activeId === null) return;
    const sid = activeId;
    let alive = true;
    void api.sessionEvents(kernel, sid, EVENTS_MAX_MESSAGES).then(
      (res) => {
        if (!alive || !aliveRef.current || activeIdRef.current !== sid) return;
        metaRef.current = { sessionId: sid, maxSeq: res.maxSeq, count: res.count };
        setMessages(res.messages);
        setMessagesFor(sid);
        setMessageCount(res.count);
        setSessionMissing(false);
        setMsgError(null);
        setMsgErrorFor(null);
        setMsgState("ready");
      },
      (err: unknown) => {
        if (!alive || !aliveRef.current || activeIdRef.current !== sid) return;
        const info = toSimErrorInfo(err);
        setMessages([]);
        setMessagesFor(sid);
        setMessageCount(0);
        if (info.kind === "not-found") {
          metaRef.current = { sessionId: sid, maxSeq: -1, count: 0 };
          setSessionMissing(true);
          setMsgError(null);
          setMsgErrorFor(null);
          setMsgState("ready");
        } else {
          setSessionMissing(false);
          setMsgError(info);
          setMsgErrorFor(sid);
          setMsgState("error");
        }
      }
    );
    return () => {
      alive = false;
    };
  }, [activeId, kernelUsable, boot.state, reloadTick, kernel]);

  // ── 记录刷新 / patch（chat/sim.*）──
  const refreshConversation = useCallback(
    async (sessionId: string): Promise<SimConversation | null> => {
      try {
        const conv = await api.getSimConversation(kernel, sessionId);
        if (!aliveRef.current) return conv;
        if (conv === null) {
          setConversations((prev) => prev.filter((c) => c.sessionId !== sessionId));
          return null;
        }
        setConversations((prev) => prev.map((c) => (c.sessionId === conv.sessionId ? conv : c)));
        return conv;
      } catch {
        return null;
      }
    },
    [kernel]
  );

  const patchConversation = useCallback(
    async (sessionId: string, patch: Partial<SimConversation>): Promise<SimConversation | null> => {
      try {
        const saved = await api.patchSimConversation(kernel, sessionId, {
          ...patch,
          updated_at: nowIso(),
        });
        if (aliveRef.current) {
          setConversations((prev) =>
            prev.map((c) => (c.sessionId === saved.sessionId ? saved : c))
          );
        }
        return saved;
      } catch (err) {
        const info = toSimErrorInfo(err);
        if (aliveRef.current) {
          if (info.kind === "not-found") {
            setNotice({ kind: "error", key: "panel.simulate.error.notFound.title" });
          } else {
            setNotice({
              kind: "error",
              key: "panel.simulate.notice.saveFailed",
              vars: { message: info.message !== "" ? info.message : info.code },
            });
          }
        }
        return null;
      }
    },
    [kernel]
  );

  const patchActive = useCallback(
    async (patch: Partial<SimConversation>): Promise<SimConversation | null> => {
      const sid = activeIdRef.current;
      if (sid === null) return null;
      return patchConversation(sid, patch);
    },
    [patchConversation]
  );

  // ── 推演轮次 ──
  const observeLive = useCallback(
    (sessionId: string, signal: AbortSignal, token: number): void => {
      void (async () => {
        try {
          for await (const frame of api.observeSessionEvents(kernel, sessionId, signal)) {
            if (signal.aborted) break;
            const rec = asRecord(frame);
            if (rec === null || rec["type"] !== "event") continue;
            const ev = asRecord(rec["event"]);
            const type = asString(ev === null ? undefined : ev["type"]);
            if (type === "") continue;
            if (aliveRef.current && runTokenRef.current === token) setLiveEvent(type);
          }
        } catch {
          /* 实时进度是尽力而为：流不可用 / 被中止都不影响回合（wait 循环负责完成判定） */
        }
      })();
    },
    [kernel]
  );

  const startRound = useCallback(
    async (text: string, sessionId: string, token: number): Promise<void> => {
      const afterSeq = metaRef.current.sessionId === sessionId ? metaRef.current.maxSeq : -1;
      roundFailedRef.current = false;
      setPhase("prompting");
      setRoundError(null);
      setCancelled(false);
      setPendingUser(text);
      setLiveEvent(null);
      const ac = new AbortController();
      observeAbortRef.current = ac;
      observeLive(sessionId, ac.signal, token);

      let records: unknown[] | null = null;
      const promptPayload = (): api.SessionPromptPayload => ({
        requestId: `sim-${uuid()}`,
        sessionId,
        mode: "queue",
        content: [{ type: "text", text }],
      });
      try {
        try {
          await api.sessionPrompt(kernel, promptPayload());
        } catch (err) {
          const info = toSimErrorInfo(err);
          if (info.code === "session/not-found") {
            // 冷会话日志缺失（新建后内核重启 / 迁移日志未带入）：按同 id + mychat-sim 预设重建会话后重发一次。
            // 若内核没有按原 id 新建（返回了别的铸造 id：例如旧日志存在但 header 缺 cwd 的迁移会话不可续、
            // claim 改走 createMinted），不能把回合发到别的会话（kernel-sim 按 sessionId 读写 mychat_sim 记录），
            // 直接给出明确错误（session/not-resumable）。
            const created = await api.sessionCreate(kernel, {
              sessionId,
              agentPreset: SIM_AGENT_PRESET,
            });
            if (created.sessionId !== sessionId) {
              throw new SimPanelError(
                "session/not-resumable",
                `kernel could not resume session "${sessionId}" under its original id (minted "${created.sessionId}")`
              );
            }
            await api.sessionPrompt(kernel, promptPayload());
          } else {
            throw err;
          }
        }
        if (aliveRef.current && runTokenRef.current === token) setPhase("waiting");
        for (;;) {
          if (cancelRequestedRef.current) {
            try {
              await api.sessionCancel(kernel, sessionId);
            } catch {
              /* 取消失败也继续收尾 */
            }
            break;
          }
          if (!aliveRef.current || runTokenRef.current !== token) break;
          const waited = await api.sessionWait(kernel, {
            sessionId,
            timeoutMs: WAIT_TIMEOUT_MS,
            afterSeq: -1,
          });
          if (!aliveRef.current || runTokenRef.current !== token) break;
          const mid = await refreshMessages(sessionId, true);
          if (mid !== null) records = mid.records;
          if (cancelRequestedRef.current) continue;
          if (waited.reason === "idle" || waited.reason === "input-required") break;
        }
      } catch (err) {
        if (aliveRef.current && runTokenRef.current === token) {
          roundFailedRef.current = true;
          setRoundError(toSimErrorInfo(err));
        }
      } finally {
        ac.abort();
        if (observeAbortRef.current === ac) observeAbortRef.current = null;
      }

      if (!aliveRef.current || runTokenRef.current !== token) return;
      // 轮后后处理结果刷新：消息（session/events）+ 记录（kernel-sim turn-stopping 的 patch 已落在 chat.sim.*）
      const res = await refreshMessages(sessionId, true);
      if (res !== null) records = res.records;
      await refreshConversation(sessionId);
      if (!aliveRef.current || runTokenRef.current !== token) return;
      if (records !== null) {
        const failure = findTurnFailureAfter(records, afterSeq);
        if (failure !== null) {
          if (failure.aborted) {
            setCancelled(true);
          } else {
            roundFailedRef.current = true;
            setRoundError(failureToErrorInfo(failure));
          }
        }
      }
      setPendingUser(null);
      setLiveEvent(null);
      setPhase("idle");
    },
    [kernel, observeLive, refreshMessages, refreshConversation]
  );

  const runSingle = useCallback(
    async (text: string): Promise<void> => {
      const conv = findConv(convsRef.current, activeIdRef.current);
      if (conv === null || runningRef.current || readOnlyRef.current) return;
      const trimmed = text.trim();
      if (trimmed === "" || conv.archived) return;
      runningRef.current = true;
      cancelRequestedRef.current = false;
      loopCancelRef.current = false;
      lastPromptRef.current = trimmed;
      const token = runTokenRef.current + 1;
      runTokenRef.current = token;
      setRunning(true);
      try {
        await startRound(trimmed, conv.sessionId, token);
      } finally {
        runningRef.current = false;
        if (aliveRef.current) setRunning(false);
      }
    },
    [startRound]
  );

  const cancelRound = useCallback(async (): Promise<void> => {
    if (!runningRef.current) return;
    cancelRequestedRef.current = true;
    loopCancelRef.current = true;
    if (aliveRef.current) setPhase("cancelling");
    const sid = activeIdRef.current;
    if (sid === null) return;
    try {
      await api.sessionCancel(kernel, sid);
    } catch {
      /* wait 循环会继续收尾 */
    }
  }, [kernel]);

  const continueRounds = useCallback(
    async (rounds: number): Promise<void> => {
      const conv = findConv(convsRef.current, activeIdRef.current);
      if (conv === null || runningRef.current || readOnlyRef.current || conv.archived) return;
      const total = clampRounds(rounds);
      runningRef.current = true;
      cancelRequestedRef.current = false;
      loopCancelRef.current = false;
      lastPromptRef.current = CONTINUE_PROMPT;
      setRunning(true);
      try {
        for (let i = 0; i < total; i += 1) {
          if (loopCancelRef.current || !aliveRef.current) break;
          const cur = findConv(convsRef.current, activeIdRef.current);
          if (cur === null || cur.archived) break;
          const token = runTokenRef.current + 1;
          runTokenRef.current = token;
          await startRound(CONTINUE_PROMPT, cur.sessionId, token);
          if (roundFailedRef.current) break;
        }
      } finally {
        runningRef.current = false;
        if (aliveRef.current) setRunning(false);
      }
    },
    [startRound]
  );

  const timeStep = useCallback(
    async (duration: string): Promise<void> => {
      const d = duration.trim();
      if (d === "") return;
      await runSingle(timeStepPrompt(d));
    },
    [runSingle]
  );

  // ── 新建 / 删除 / 选择 ──
  const createSimulation = useCallback(
    async (draft: NewSimDraft): Promise<boolean> => {
      if (creatingRef.current) return false;
      creatingRef.current = true;
      setCreating(true);
      setCreateError(null);
      try {
        const sessionId = `${SIM_SESSION_PREFIX}${uuid()}`;
        const typeLabel = t(`panel.simulate.type.${draft.type}`);
        const title = `${typeLabel} #${String(convsRef.current.length + 1)}`;
        const record = buildNewConversation(draft, title, sessionId);
        await api.sessionCreate(kernel, { sessionId, agentPreset: SIM_AGENT_PRESET });
        const saved = await api.putSimConversation(kernel, record);
        if (aliveRef.current) {
          setConversations((prev) => [
            saved,
            ...prev.filter((c) => c.sessionId !== saved.sessionId),
          ]);
          setParamConv(sessionId);
          setNewModalOpen(false);
          setInput("");
          setNotice(null);
        }
        if (draft.saveDefault) {
          const defaults: SimDefaults = {
            type: draft.type,
            stateMode: draft.stateMode,
            pacing: draft.pacing,
            stateUpdate: draft.stateUpdate,
            autoRounds: clampRounds(draft.autoRounds),
            setup: draft.setup.trim(),
          };
          try {
            const savedDefaults = await api.patchSimGlobal(kernel, { defaults });
            if (aliveRef.current) setSimDefaults(savedDefaults);
          } catch {
            /* 默认配置非致命 */
          }
        }
        navigate(`#/simulate?conv=${encodeURIComponent(sessionId)}`, { replace: true });
        return true;
      } catch (err) {
        if (aliveRef.current) setCreateError(toSimErrorInfo(err));
        return false;
      } finally {
        creatingRef.current = false;
        if (aliveRef.current) setCreating(false);
      }
    },
    [kernel, navigate, t]
  );

  const requestDelete = useCallback((conv: SimConversation): void => {
    setDeleteTarget(conv);
  }, []);

  const cancelDelete = useCallback((): void => {
    setDeleteTarget(null);
  }, []);

  const confirmDelete = useCallback(async (): Promise<void> => {
    const target = deleteTargetRef.current;
    if (target === null) return;
    try {
      await api.deleteSimConversation(kernel, target.sessionId);
    } catch (err) {
      const info = toSimErrorInfo(err);
      if (info.kind !== "not-found") {
        if (aliveRef.current) {
          setNotice({
            kind: "error",
            key: "panel.simulate.notice.deleteFailed",
            vars: { message: info.message !== "" ? info.message : info.code },
          });
        }
        return;
      }
    }
    if (!aliveRef.current) return;
    setConversations((prev) => prev.filter((c) => c.sessionId !== target.sessionId));
    setDeleteTarget(null);
    if (activeIdRef.current === target.sessionId) {
      setParamConv(null);
      navigate("#/simulate", { replace: true });
    }
  }, [kernel, navigate]);

  const selectConversation = useCallback(
    (sessionId: string): void => {
      setParamConv(sessionId);
      setNotice(null);
      setRoundError(null);
      setCancelled(false);
      navigate(`#/simulate?conv=${encodeURIComponent(sessionId)}`, { replace: true });
    },
    [navigate]
  );

  // ── 编辑动作（状态表 / 世界状态 / 时间线 / 配置 / 同步）──
  const saveWorldState = useCallback(
    async (text: string): Promise<boolean> => {
      const saved = await patchActive({ worldState: text.trim() });
      return saved !== null;
    },
    [patchActive]
  );

  const saveStateTable = useCallback(
    async (table: Record<string, string>): Promise<boolean> => {
      const saved = await patchActive({ stateTable: cleanStateTable(Object.entries(table)) });
      return saved !== null;
    },
    [patchActive]
  );

  const addTimelineEntry = useCallback(
    async (time: string, event: string): Promise<boolean> => {
      const conv = findConv(convsRef.current, activeIdRef.current);
      const ev = event.trim();
      if (conv === null || ev === "") return false;
      const entry: SimTimelineEntry = {
        time: time.trim() || conv.timeLabel.trim() || "当前",
        event: ev,
      };
      const saved = await patchActive({ timeline: [...conv.timeline, entry] });
      return saved !== null;
    },
    [patchActive]
  );

  const removeTimelineEntry = useCallback(
    async (index: number): Promise<boolean> => {
      const conv = findConv(convsRef.current, activeIdRef.current);
      if (conv === null || index < 0 || index >= conv.timeline.length) return false;
      const saved = await patchActive({ timeline: conv.timeline.filter((_, i) => i !== index) });
      return saved !== null;
    },
    [patchActive]
  );

  const saveConfig = useCallback(
    async (draft: SimConfigDraft): Promise<boolean> => {
      const conv = findConv(convsRef.current, activeIdRef.current);
      if (conv === null || readOnlyRef.current) return false;
      const patch = buildConfigPatch(conv, draft, countRef.current);
      const saved = await patchActive(patch);
      if (saved === null) return false;
      if (aliveRef.current) setNotice({ kind: "ok", key: "panel.simulate.config.saved" });
      return true;
    },
    [patchActive]
  );

  const setObserverMode = useCallback(
    (on: boolean): void => {
      void patchActive({ observerMode: on });
    },
    [patchActive]
  );

  const syncStateNow = useCallback(async (): Promise<void> => {
    const conv = findConv(convsRef.current, activeIdRef.current);
    if (conv === null || syncingRef.current || readOnlyRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    try {
      const lastAssistant = [...messagesRef.current].reverse().find((m) => m.role === "assistant");
      const extracted =
        lastAssistant === undefined ? {} : extractStatePatchFromReply(conv, lastAssistant.text);
      const patch: Partial<SimConversation> = {
        ...extracted,
        stateSyncDue: false,
        stateSyncCount: 0,
      };
      const saved = await patchActive(patch);
      if (saved !== null && aliveRef.current) {
        setNotice({
          kind: "ok",
          key:
            Object.keys(extracted).length > 0
              ? "panel.simulate.sync.done"
              : "panel.simulate.sync.doneNoMarker",
        });
      }
    } finally {
      syncingRef.current = false;
      if (aliveRef.current) setSyncing(false);
    }
  }, [patchActive]);

  // ── 输入区 / 骰子 / 轮数 ──
  const appendDiceRoll = useCallback((dice: string, thresholdText: string): void => {
    const trimmed = thresholdText.trim();
    const parsed = trimmed === "" ? null : Number(trimmed);
    const threshold = parsed !== null && Number.isFinite(parsed) ? parsed : null;
    const line = formatDiceForInput(rollDice(dice, threshold));
    setInput((prev) => (prev === "" ? line : `${prev}\n${line}`));
  }, []);

  const setRounds = useCallback((n: number): void => {
    const sid = activeIdRef.current;
    if (sid === null) return;
    setRoundsDraft({ id: sid, n: clampRounds(n) });
  }, []);

  const retryBoot = useCallback((): void => {
    setBoot({ state: "loading" });
    setReloadTick((n) => n + 1);
  }, []);

  const goModels = useCallback((): void => {
    navigate("#/models");
  }, [navigate]);

  const clearNotice = useCallback((): void => {
    setNotice(null);
  }, []);

  const openFirst = useCallback((): void => {
    setParamConv(null);
    navigate("#/simulate", { replace: true });
  }, [navigate]);

  const retryLastRound = useCallback(async (): Promise<void> => {
    const text = lastPromptRef.current;
    if (text === "") return;
    await runSingle(text);
  }, [runSingle]);

  return {
    t,
    kernelState,
    kernelUsable,
    boot,
    readOnly,
    conversations,
    activeId,
    active,
    missingConvId,
    messages: displayMessages,
    msgState: displayMsgState,
    msgError: displayMsgError,
    sessionMissing: displaySessionMissing,
    messageCount: displayCount,
    running,
    phase,
    liveEvent,
    roundError,
    cancelled,
    pendingUser,
    notice,
    search,
    sidebarOpen,
    showState,
    showTimeline,
    newModalOpen,
    creating,
    createError,
    configOpen,
    deleteTarget,
    simDefaults,
    input,
    roundsDraft,
    syncing,
    retryBoot,
    selectConversation,
    setSearch,
    toggleSidebar: () => {
      setSidebarOpen((v) => !v);
    },
    toggleStatePanel: () => {
      setShowState((v) => !v);
    },
    toggleTimelinePanel: () => {
      setShowTimeline((v) => !v);
    },
    openNewModal: () => {
      setCreateError(null);
      setNewModalOpen(true);
    },
    closeNewModal: () => {
      setNewModalOpen(false);
      setCreateError(null);
    },
    createSimulation,
    requestDelete,
    cancelDelete,
    confirmDelete,
    openConfig: () => {
      setConfigOpen(true);
    },
    closeConfig: () => {
      setConfigOpen(false);
    },
    saveConfig,
    setObserverMode,
    saveWorldState,
    saveStateTable,
    addTimelineEntry,
    removeTimelineEntry,
    syncStateNow,
    setInput,
    appendDiceRoll,
    sendRound: runSingle,
    retryLastRound,
    continueRounds,
    timeStep,
    cancelRound,
    setRounds,
    goModels,
    clearNotice,
    openFirst,
  };
}

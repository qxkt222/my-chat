// panels/roleplay/index.tsx — 角色扮演面板（W8-B，0.6.0 重写）：TavernView + 侧栏 + 选卡/记忆/上下文/
// 世界书激活预览/Persona 辅助面板；发送走 DSH `session` ns（preset mychat-tavern），酒馆元数据走
// `chat/tavern.*`（mychat_tavern 域），角色卡走 `characters` ns，长期记忆走 `memory` ns。
// 契约：src/panels/types.ts（PanelModule / PanelProps）；文案分片 src/lib/i18n/v6/roleplay.ts。
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { PanelHostApi } from "@/host/types";
import type { JsonObject, KernelClient, KernelConnState } from "@/kernel/types";
import type { CharacterCard, Persona } from "@/types";
import { base64FromBytes } from "@/lib/character-card";
import type { PanelProps } from "../types";
import * as api from "./api";
import { CardPickerDialog } from "./CardPickerDialog";
import { ContextViewer } from "./ContextViewer";
import { createRoleplayT } from "./i18n";
import * as logic from "./logic";
import { LorebookPreview } from "./LorebookPreview";
import { MemoryPanel } from "./MemoryPanel";
import { PersonaDialog } from "./PersonaDialog";
import { Sidebar } from "./Sidebar";
import { TavernView } from "./TavernView";
import type {
  ClassifiedError,
  LorebookRecord,
  MessageMeta,
  MessageMetaMap,
  RoleplayT,
  RpEvent,
  RpMessageView,
  TavernConversation,
  TavernGlobal,
} from "./types";
import css from "./roleplay.module.css";

type DialogKind = null | "cards" | "group" | "memory" | "context" | "lorebook" | "persona";

type Phase = "idle" | "loading" | "ready" | "error";

const EMPTY_GLOBAL: TavernGlobal = {
  activePersonaId: null,
  enabledLorebookIds: [],
  globalLorebook: null,
};

/** 订阅内核连接态（connecting → ready 后自动进入真实 UI；就绪前显示降级占位不崩）。 */
function useKernelState(kernel: KernelClient): KernelConnState {
  return useSyncExternalStore(
    (onChange) => kernel.subscribeStatus(() => onChange()),
    () => kernel.status().state,
    () => kernel.status().state
  );
}

function mimeOfPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  return "image/png";
}

async function readImageDataUrl(host: PanelHostApi, path: string): Promise<string | null> {
  if (path === "") return null;
  try {
    const bytes = await host.fs.readBytes(path);
    if (bytes.length === 0) return null;
    return `data:${mimeOfPath(path)};base64,${base64FromBytes(bytes)}`;
  } catch {
    return null;
  }
}

/** 依次尝试候选图片路径（表情图 → 角色头像），返回第一个可读的 data URL。 */
function useImageDataUrl(host: PanelHostApi, paths: readonly string[]): string | null {
  const key = paths.filter((p) => p !== "").join("|");
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const list = key === "" ? [] : key.split("|");
    void (async () => {
      for (const path of list) {
        const data = await readImageDataUrl(host, path);
        if (cancelled) return;
        if (data !== null) {
          setUrl(data);
          return;
        }
      }
      if (!cancelled) setUrl(null);
    })();
    return () => {
      cancelled = true;
    };
  }, [host, key]);
  return url;
}

function ErrorDetail(props: { t: RoleplayT; error: ClassifiedError; testId: string }): ReactNode {
  const { t, error, testId } = props;
  return (
    <div
      className={css.errorBanner}
      role="alert"
      data-testid={testId}
      data-error-kind={error.kind}
      data-error-code={error.code}
    >
      <div className={css.errorTitle}>{t(logic.errorKindKey(error.kind))}</div>
      <div className={css.errorMessage}>{logic.errorDetailText(error)}</div>
      {error.kind === "sessionMissing" && (
        <div className={css.errorHint}>{t("panel.roleplay.history.missingHint")}</div>
      )}
    </div>
  );
}

export default function RoleplayPanel(props: PanelProps): ReactNode {
  const { kernel, host, i18n, navigate } = props;
  const t = useMemo(() => createRoleplayT(i18n), [i18n]);
  const kernelState = useKernelState(kernel);
  const ready = kernelState === "ready" || kernelState === "degraded";
  const deepLink = props.params.get("session");

  // ── 面板数据 ──────────────────────────────────────────────────────────────
  const [phase, setPhase] = useState<Phase>("idle");
  const [loadError, setLoadError] = useState<ClassifiedError | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [conversations, setConversations] = useState<TavernConversation[]>([]);
  const [cards, setCards] = useState<CharacterCard[]>([]);
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [lorebooks, setLorebooks] = useState<LorebookRecord[]>([]);
  const [globalState, setGlobalState] = useState<TavernGlobal>(EMPTY_GLOBAL);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const activeSessionRef = useRef<string | null>(null);
  const [actionError, setActionError] = useState<ClassifiedError | null>(null);
  const [dialog, setDialog] = useState<DialogKind>(null);

  // ── 当前会话历史 ──────────────────────────────────────────────────────────
  const [events, setEvents] = useState<RpEvent[]>([]);
  const [historyPhase, setHistoryPhase] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [historyError, setHistoryError] = useState<ClassifiedError | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [historyRetry, setHistoryRetry] = useState(0);

  // ── 输入与生成 ────────────────────────────────────────────────────────────
  const [input, setInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [sendError, setSendError] = useState<ClassifiedError | null>(null);
  const [showTranslation, setShowTranslation] = useState(true);
  const genRef = useRef(0);
  const lastSeqRef = useRef(-1);

  /** 切换当前会话（事件处理/异步回调中调用）：同步重置历史与输入相关状态。 */
  const openSession = (sessionId: string | null): void => {
    genRef.current += 1;
    activeSessionRef.current = sessionId;
    setActiveSessionId(sessionId);
    setEvents([]);
    setHistoryPhase(sessionId === null ? "idle" : "loading");
    setHistoryError(null);
    setHasMore(false);
    setLoadingEarlier(false);
    setInput("");
    setGenerating(false);
    setSubmitting(false);
    setSendError(null);
  };

  // ── 加载：酒馆会话/全局/世界书/Persona + 角色卡（容错）─────────────────────
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    void (async () => {
      try {
        const [rawConvs, rawGlobal, rawLore, rawPersonas] = await Promise.all([
          api.listTavernConversations(kernel),
          api.getTavernGlobal(kernel),
          api.listTavernLorebooks(kernel),
          api.listTavernPersonas(kernel),
        ]);
        let rawCards: unknown = [];
        try {
          rawCards = await api.listCharacters(kernel);
        } catch {
          // 角色卡读失败不阻断酒馆：会话仍可查看/续聊，角色头显示「角色卡缺失」
          rawCards = [];
        }
        if (cancelled) return;
        const convs = logic.normalizeConversationList(rawConvs);
        setConversations(convs);
        setGlobalState(logic.normalizeGlobal(rawGlobal));
        setLorebooks(logic.normalizeLorebookList(rawLore));
        setPersonas(logic.normalizePersonaList(rawPersonas));
        setCards(logic.normalizeCardList(rawCards));
        setLoadError(null);
        setPhase("ready");
        const prev = activeSessionRef.current;
        let next: string | null = null;
        if (prev !== null && convs.some((c) => c.sessionId === prev)) next = prev;
        else if (deepLink !== null && convs.some((c) => c.sessionId === deepLink)) next = deepLink;
        else if (convs.length > 0) next = convs[0]?.sessionId ?? null;
        if (next !== prev) openSession(next);
      } catch (err) {
        if (cancelled) return;
        setLoadError(logic.classifyError(err));
        setPhase("error");
      }
    })();
    return () => {
      cancelled = true;
    };
    // openSession 仅为 setState 封装（稳定语义）；不放入依赖以免重载
  }, [kernel, ready, reloadToken, deepLink]);

  // ── 打开会话：session/events 翻页读历史 + observeEvent 实时增量 ─────────────
  useEffect(() => {
    if (!ready || activeSessionId === null) return;
    const controller = new AbortController();

    void (async () => {
      try {
        const raw = await api.listSessionEvents(kernel, logic.buildEventsRequest(activeSessionId));
        if (controller.signal.aborted) return;
        const page = logic.parseEventsPage(raw);
        setEvents(page.events);
        setHasMore(page.hasMore);
        setHistoryPhase("ready");
      } catch (err) {
        if (controller.signal.aborted) return;
        setHistoryPhase("error");
        setHistoryError(logic.classifyError(err));
      }
    })();

    void (async () => {
      try {
        for await (const frame of api.observeSessionEvents(
          kernel,
          activeSessionId,
          controller.signal
        )) {
          if (controller.signal.aborted) break;
          const ev = logic.parseStreamFrame(frame);
          if (ev !== null) setEvents((prev) => logic.mergeEvents(prev, [ev]));
        }
      } catch {
        // observeEvent 流不可用/中断（内核重启等）：历史仍由 session/events 提供，回合完成由 session/wait 轮询兜底
      }
    })();

    return () => {
      controller.abort();
    };
  }, [kernel, ready, activeSessionId, historyRetry]);

  // 卸载时让轮询/观察失效
  useEffect(
    () => () => {
      genRef.current += 1;
    },
    []
  );

  const activeConv = useMemo(
    () => conversations.find((c) => c.sessionId === activeSessionId) ?? null,
    [conversations, activeSessionId]
  );
  const history = useMemo(
    () => logic.deriveHistory(events, activeConv?.messageMeta ?? {}),
    [events, activeConv]
  );
  useEffect(() => {
    lastSeqRef.current = history.lastSeq;
  }, [history.lastSeq]);

  const activeGlobalPersonaName = useMemo(() => {
    if (globalState.activePersonaId === null) return null;
    const found = personas.find((p) => p.id === globalState.activePersonaId);
    return found !== undefined && found.name !== "" ? found.name : null;
  }, [globalState.activePersonaId, personas]);

  const moodInfo = useMemo(
    () =>
      activeConv !== null
        ? logic.conversationMood(activeConv, cards, history.messages)
        : { mood: null, card: null },
    [activeConv, cards, history.messages]
  );
  const headerCard = useMemo(() => {
    if (activeConv === null) return null;
    if (logic.isGroupConversation(activeConv)) {
      const speakerId = logic.groupSpeakerId(activeConv);
      return speakerId !== null ? (cards.find((c) => c.id === speakerId) ?? null) : null;
    }
    return cards.find((c) => c.id === activeConv.character_id) ?? null;
  }, [activeConv, cards]);
  const avatarPaths = useMemo(() => {
    const paths: string[] = [];
    if (headerCard !== null && moodInfo.mood !== null && moodInfo.card?.id === headerCard.id) {
      const moodPath = logic.moodImagePath(headerCard, moodInfo.mood.key);
      if (moodPath !== null) paths.push(moodPath);
    }
    if (headerCard !== null && headerCard.avatarPath !== "") paths.push(headerCard.avatarPath);
    return paths;
  }, [headerCard, moodInfo]);
  const avatarUrl = useImageDataUrl(host, avatarPaths);

  // ── 酒馆记录写入（chat/tavern.patchConversation；成功回填归一记录）───────────
  const patchConv = async (sessionId: string, patch: JsonObject): Promise<boolean> => {
    try {
      const raw = await api.patchTavernConversation(kernel, sessionId, patch);
      const updated = logic.normalizeConversation(raw);
      if (updated !== null) {
        setConversations((prev) => prev.map((c) => (c.sessionId === sessionId ? updated : c)));
      }
      return true;
    } catch (err) {
      setActionError(logic.classifyError(err));
      return false;
    }
  };

  const writeMessageMeta = (
    conv: TavernConversation,
    msgId: string,
    meta: MessageMeta | null
  ): void => {
    const next: MessageMetaMap = { ...conv.messageMeta };
    if (meta === null) delete next[msgId];
    else next[msgId] = meta;
    void patchConv(conv.sessionId, {
      messageMeta: next as unknown as JsonObject,
      updated_at: new Date().toISOString(),
    });
  };

  const handleSwipe = (msg: RpMessageView, dir: -1 | 1): void => {
    if (activeConv === null || msg.variants === null) return;
    const nextIndex = logic.nextVariantIndex(msg, dir);
    if (nextIndex === null) return;
    const meta: MessageMeta = { variants: [...msg.variants], variantIndex: nextIndex };
    if (msg.translation !== null) meta.translation = msg.translation;
    writeMessageMeta(activeConv, msg.id, meta);
  };

  const handleAddVariant = (msg: RpMessageView, text: string): void => {
    if (activeConv === null) return;
    const added = logic.buildAddedVariant(msg, text);
    if (added === null) return;
    writeMessageMeta(activeConv, msg.id, added);
  };

  const handleDeleteVariant = (msg: RpMessageView): void => {
    if (activeConv === null) return;
    const next = logic.metaAfterDelete(msg);
    if (next === null) return;
    writeMessageMeta(activeConv, msg.id, next);
  };

  // ── 发送 / 取消（session/prompt + session/wait 轮询 + observeEvent 增量）────
  const pollTurn = async (sessionId: string, token: number): Promise<void> => {
    let afterSeq = lastSeqRef.current;
    try {
      for (let i = 0; i < 120; i += 1) {
        if (genRef.current !== token) return;
        const raw = await api.waitSession(kernel, {
          sessionId,
          timeoutMs: 5000,
          afterSeq,
          maxMessages: 100,
        });
        if (genRef.current !== token) return;
        const outcome = logic.parseWaitResult(raw);
        if (outcome.events.length > 0) {
          setEvents((prev) => logic.mergeEvents(prev, outcome.events));
          for (const ev of outcome.events) {
            if (ev.seq > afterSeq) afterSeq = ev.seq;
          }
        }
        if (outcome.reason === "idle" || outcome.reason === "input-required") break;
        if (outcome.reason !== "timeout") break;
      }
    } catch (err) {
      if (genRef.current === token) {
        const classified = logic.classifyError(err);
        if (!logic.isSoftWaitError(classified)) setSendError(classified);
      }
    } finally {
      if (genRef.current === token) setGenerating(false);
    }
  };

  const handleSend = (text: string): void => {
    const conv = activeConv;
    const content = text.trim();
    if (conv === null || content === "" || submitting || generating) return;
    setSendError(null);
    setSubmitting(true);
    const request = logic.buildPromptRequest(conv.sessionId, content, logic.nextRequestId());
    void api.promptSession(kernel, request).then(
      () => {
        setSubmitting(false);
        setInput("");
        const token = genRef.current + 1;
        genRef.current = token;
        setGenerating(true);
        void pollTurn(conv.sessionId, token);
      },
      (err: unknown) => {
        setSubmitting(false);
        setSendError(logic.classifyError(err));
      }
    );
  };

  const handleCancel = (): void => {
    const conv = activeConv;
    if (conv === null) return;
    genRef.current += 1;
    setGenerating(false);
    void api.cancelSession(kernel, conv.sessionId).catch((err: unknown) => {
      setSendError(logic.classifyError(err));
    });
  };

  const handleLoadEarlier = (): void => {
    const conv = activeConv;
    const first = events[0];
    if (conv === null || first === undefined || loadingEarlier) return;
    setLoadingEarlier(true);
    void api.listSessionEvents(kernel, logic.buildEventsRequest(conv.sessionId, first.seq)).then(
      (raw) => {
        const page = logic.parseEventsPage(raw);
        setEvents((prev) => logic.mergeEvents(prev, page.events));
        setHasMore(page.hasMore);
        setLoadingEarlier(false);
      },
      (err: unknown) => {
        setLoadingEarlier(false);
        setSendError(logic.classifyError(err));
      }
    );
  };

  // ── 新建 / 删除会话 ────────────────────────────────────────────────────────
  const startConversation = async (cardIds: string[]): Promise<void> => {
    setDialog(null);
    setActionError(null);
    if (cardIds.length === 0) return;
    try {
      const created = await api.createSession(kernel, { agentPreset: api.TAVERN_AGENT_PRESET });
      const createdRec = logic.isRecord(created) ? created : {};
      const sessionId = typeof createdRec["sessionId"] === "string" ? createdRec["sessionId"] : "";
      if (sessionId === "") throw new Error("session/create returned no sessionId");
      const record = logic.buildNewConversationRecord({
        sessionId,
        cardIds,
        cards,
        personaId: globalState.activePersonaId,
        now: new Date().toISOString(),
      });
      const raw = await api.putTavernConversation(kernel, record);
      const conv = logic.normalizeConversation(raw) ?? logic.normalizeConversation(record);
      if (conv !== null) {
        setConversations((prev) =>
          logic.sortConversations([...prev.filter((c) => c.sessionId !== conv.sessionId), conv])
        );
        openSession(conv.sessionId);
      }
    } catch (err) {
      setActionError(logic.classifyError(err));
    }
  };

  const removeConversation = (sessionId: string): void => {
    setActionError(null);
    const wasActive = activeSessionRef.current === sessionId;
    void api.deleteTavernConversation(kernel, sessionId).then(
      () => {
        const rest = conversations.filter((c) => c.sessionId !== sessionId);
        setConversations(rest);
        if (wasActive) {
          openSession(rest.length > 0 ? (rest[0]?.sessionId ?? null) : null);
        }
      },
      (err: unknown) => {
        setActionError(logic.classifyError(err));
      }
    );
  };

  // ── 会话内设置（群聊发言者 / 自动回应 / Persona / 世界书绑定）────────────────
  const handleSetActiveChar = (cardId: string): void => {
    if (activeConv === null) return;
    void patchConv(activeConv.sessionId, {
      activeCharId: cardId,
      updated_at: new Date().toISOString(),
    });
  };
  const handleToggleAutoRespond = (on: boolean): void => {
    if (activeConv === null) return;
    void patchConv(activeConv.sessionId, {
      autoRespond: on,
      ...(on ? { queueIndex: 0 } : {}),
      updated_at: new Date().toISOString(),
    });
  };
  const handleSetPersona = (personaId: string | null): void => {
    if (activeConv === null) return;
    void patchConv(activeConv.sessionId, {
      persona_id: personaId,
      updated_at: new Date().toISOString(),
    });
  };
  const toggleGlobalLorebook = (id: string, on: boolean): void => {
    setActionError(null);
    const next = logic.toggleId(globalState.enabledLorebookIds, id, on);
    void api.patchTavernGlobal(kernel, { enabledLorebookIds: next }).then(
      (raw) => setGlobalState(logic.normalizeGlobal(raw)),
      (err: unknown) => setActionError(logic.classifyError(err))
    );
  };
  const toggleConversationLorebook = (id: string, on: boolean): void => {
    if (activeConv === null) return;
    const next = logic.toggleConversationLorebook(activeConv, id, on);
    void patchConv(activeConv.sessionId, {
      lorebookIds: next,
      updated_at: new Date().toISOString(),
    });
  };

  // ── Persona 管理（chat/tavern.*Persona + patchGlobal）──────────────────────
  const savePersona = async (persona: Persona): Promise<boolean> => {
    setActionError(null);
    try {
      const raw = await api.putTavernPersona(kernel, persona as unknown as JsonObject);
      const saved = logic.coercePersona(raw) ?? persona;
      setPersonas((prev) =>
        prev.some((p) => p.id === saved.id)
          ? prev.map((p) => (p.id === saved.id ? saved : p))
          : [...prev, saved]
      );
      return true;
    } catch (err) {
      setActionError(logic.classifyError(err));
      return false;
    }
  };

  const deletePersona = async (id: string): Promise<boolean> => {
    setActionError(null);
    try {
      await api.deleteTavernPersona(kernel, id);
      setPersonas((prev) => prev.filter((p) => p.id !== id));
      if (globalState.activePersonaId === id) {
        try {
          const raw = await api.patchTavernGlobal(kernel, { activePersonaId: null });
          setGlobalState(logic.normalizeGlobal(raw));
        } catch {
          // 删除已成功；全局激活指针残留可被后续「设为当前扮演」覆盖
        }
      }
      return true;
    } catch (err) {
      setActionError(logic.classifyError(err));
      return false;
    }
  };

  const activatePersona = async (id: string): Promise<boolean> => {
    setActionError(null);
    try {
      const raw = await api.patchTavernGlobal(kernel, { activePersonaId: id });
      setGlobalState(logic.normalizeGlobal(raw));
      return true;
    } catch (err) {
      setActionError(logic.classifyError(err));
      return false;
    }
  };

  // ── 三态 / 降级渲染 ────────────────────────────────────────────────────────
  if (!ready) {
    return (
      <div className={css.panel} data-panel="roleplay" data-testid="panel-roleplay">
        <div
          className={css.kernelGate}
          role="status"
          data-testid="rp-kernel-unavailable"
          data-state={kernelState}
        >
          <h3 className={css.gateTitle}>{t("panel.roleplay.kernel.title")}</h3>
          <p className={css.gateDesc}>
            {kernelState === "down"
              ? t("panel.roleplay.kernel.down")
              : t("panel.roleplay.kernel.starting")}
          </p>
        </div>
      </div>
    );
  }

  if (phase === "idle" || phase === "loading") {
    return (
      <div className={css.panel} data-panel="roleplay" data-testid="panel-roleplay">
        <div className={css.centerState} role="status" aria-busy="true" data-testid="rp-loading">
          {t("panel.roleplay.loading")}
        </div>
      </div>
    );
  }

  if (phase === "error") {
    const error = loadError ?? { code: "", message: "", kind: "unknown" as const, known: null };
    return (
      <div className={css.panel} data-panel="roleplay" data-testid="panel-roleplay">
        <div className={css.centerState}>
          <div
            className={css.loadError}
            role="alert"
            data-testid="rp-load-error"
            data-error-kind={error.kind}
          >
            <h3 className={css.gateTitle}>{t("panel.roleplay.loadFailed")}</h3>
            <div className={css.errorTitle}>{t(logic.errorKindKey(error.kind))}</div>
            <div className={css.errorMessage}>{logic.errorDetailText(error)}</div>
            <button
              type="button"
              className={css.primaryButton}
              data-testid="rp-load-retry"
              onClick={() => {
                setPhase("loading");
                setLoadError(null);
                setReloadToken((n) => n + 1);
              }}
            >
              {t("panel.roleplay.retry")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={css.panel} data-panel="roleplay" data-testid="panel-roleplay">
      <Sidebar
        t={t}
        cards={cards}
        conversations={conversations}
        activeSessionId={activeSessionId}
        activePersonaName={activeGlobalPersonaName}
        onSelect={(sessionId) => {
          setDialog(null);
          if (sessionId !== activeSessionRef.current) openSession(sessionId);
        }}
        onNewChat={() => setDialog("cards")}
        onNewGroup={() => setDialog("group")}
        onDelete={removeConversation}
        onOpenPersona={() => setDialog("persona")}
      />

      <div className={css.content}>
        {actionError !== null && (
          <div className={css.actionError} data-testid="rp-action-error">
            <ErrorDetail t={t} error={actionError} testId="rp-action-error-detail" />
            <button
              type="button"
              className={css.textButton}
              data-testid="rp-action-error-dismiss"
              onClick={() => setActionError(null)}
            >
              {t("panel.roleplay.close")}
            </button>
          </div>
        )}

        {activeConv === null ? (
          <div className={css.welcome} data-testid="rp-welcome">
            <h3 className={css.welcomeTitle}>{t("panel.roleplay.welcome.title")}</h3>
            <p className={css.welcomeDesc}>{t("panel.roleplay.welcome.desc")}</p>
            <button
              type="button"
              className={css.primaryButton}
              data-testid="rp-welcome-new"
              onClick={() => setDialog("cards")}
            >
              {t("panel.roleplay.newChat")}
            </button>
          </div>
        ) : (
          <TavernView
            key={activeConv.sessionId}
            t={t}
            conv={activeConv}
            cards={cards}
            personas={personas}
            global={globalState}
            avatarUrl={avatarUrl}
            messages={history.messages}
            historyLoading={historyPhase === "loading"}
            historyError={historyError}
            hasMore={hasMore}
            loadingEarlier={loadingEarlier}
            sending={submitting}
            generating={generating}
            sendError={sendError}
            showTranslation={showTranslation}
            input={input}
            onInputChange={setInput}
            onSend={handleSend}
            onCancel={handleCancel}
            onSwipe={handleSwipe}
            onAddVariant={handleAddVariant}
            onDeleteVariant={handleDeleteVariant}
            onSetActiveChar={handleSetActiveChar}
            onToggleAutoRespond={handleToggleAutoRespond}
            onSetPersona={handleSetPersona}
            onToggleTranslation={() => setShowTranslation((on) => !on)}
            onOpenLorebook={() => setDialog("lorebook")}
            onOpenContext={() => setDialog("context")}
            onOpenMemory={() => setDialog("memory")}
            onOpenPersona={() => setDialog("persona")}
            onRetryHistory={() => {
              genRef.current += 1;
              setGenerating(false);
              setHistoryPhase("loading");
              setHistoryError(null);
              setEvents([]);
              setHistoryRetry((n) => n + 1);
            }}
            onLoadEarlier={handleLoadEarlier}
          />
        )}
      </div>

      {(dialog === "cards" || dialog === "group") && (
        <CardPickerDialog
          t={t}
          cards={cards}
          mode={dialog === "group" ? "group" : "single"}
          onPick={(cardIds) => {
            void startConversation(cardIds);
          }}
          onClose={() => setDialog(null)}
          onOpenCharacters={() => {
            setDialog(null);
            navigate("#/characters");
          }}
        />
      )}

      {dialog === "memory" && <MemoryPanel t={t} kernel={kernel} onClose={() => setDialog(null)} />}

      {dialog === "context" && activeConv !== null && (
        <ContextViewer
          t={t}
          conv={activeConv}
          cards={cards}
          personas={personas}
          global={globalState}
          records={lorebooks}
          messages={history.messages}
          injections={history.injections}
          currentInput={input}
          onPatch={(patch) => {
            if (activeConv === null) return;
            void patchConv(activeConv.sessionId, {
              ...patch,
              updated_at: new Date().toISOString(),
            });
          }}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog === "lorebook" && activeConv !== null && (
        <LorebookPreview
          t={t}
          conv={activeConv}
          cards={cards}
          personas={personas}
          global={globalState}
          records={lorebooks}
          messages={history.messages}
          currentInput={input}
          onToggleGlobal={toggleGlobalLorebook}
          onToggleConversation={toggleConversationLorebook}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog === "persona" && (
        <PersonaDialog
          t={t}
          personas={personas}
          activePersonaId={globalState.activePersonaId}
          onSave={savePersona}
          onDelete={deletePersona}
          onActivate={activatePersona}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

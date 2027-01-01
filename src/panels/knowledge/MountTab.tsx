// panels/knowledge/MountTab.tsx — 「会话挂载」tab：为会话挂载知识库（conv_kb 语义）。
// 读：knowledge/sessionKnowledge（只读 mychat_chat.conv_kb）· chat/listConversations · knowledge/listBases；
// 写：chat/setConversationKb（去重 + 校验；kernel-knowledge 的 agent/pre-step 读此挂载）。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Checkbox } from "@/ui/primitives";
import { ErrorState, LoadingState } from "@/ui/kit";
import type { KernelClient } from "@/kernel/types";
import * as api from "./api";
import * as logic from "./logic";
import { DegradeView } from "./DegradeView";
import type { KnowledgeT } from "./i18n";
import type {
  ConversationSummary,
  DegradeKind,
  KnowledgeBase,
  KnowledgeErrorInfo,
  Notice,
} from "./types";
import css from "./knowledge.module.css";

export interface MountTabProps {
  kernel: KernelClient;
  t: KnowledgeT;
}

export function MountTab({ kernel, t }: MountTabProps): ReactNode {
  const [convs, setConvs] = useState<ConversationSummary[]>([]);
  const [convsStatus, setConvsStatus] = useState<"loading" | "ready" | "error">("loading");
  const [convsError, setConvsError] = useState<KnowledgeErrorInfo | null>(null);
  const [bases, setBases] = useState<KnowledgeBase[]>([]);
  const [basesStatus, setBasesStatus] = useState<"loading" | "ready" | "error">("loading");
  const [basesError, setBasesError] = useState<KnowledgeErrorInfo | null>(null);
  const [degrade, setDegrade] = useState<DegradeKind>(null);
  const [nonce, setNonce] = useState(0);

  const [selectedSession, setSelectedSession] = useState<string | null>(null);
  // 挂载读取结果按「会话 + nonce」键保存；用户勾选放 draft；effect 内不直接 setState。
  const [mountState, setMountState] = useState<{
    key: string;
    status: "ready" | "error";
    error: KnowledgeErrorInfo | null;
    kbIds: string[];
  }>({ key: "", status: "ready", error: null, kbIds: [] });
  const [mountNonce, setMountNonce] = useState(0);
  const mountSeq = useRef(0);
  const [draft, setDraft] = useState<{ key: string; kbIds: string[] }>({ key: "", kbIds: [] });
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  const reload = (): void => {
    setConvsStatus("loading");
    setBasesStatus("loading");
    setNonce((n) => n + 1);
  };

  useEffect(() => {
    let stale = false;
    api.listConversations(kernel).then(
      (res) => {
        if (stale) return;
        setConvs(res);
        setConvsStatus("ready");
        setConvsError(null);
      },
      (err: unknown) => {
        if (stale) return;
        const info = logic.toErrorInfo(err);
        setConvsError(info);
        setConvsStatus("error");
        const dg = logic.classifyDegrade(info.code, info.message);
        if (dg !== null) setDegrade(dg);
      }
    );
    api.listBases(kernel).then(
      (res) => {
        if (stale) return;
        setBases(res);
        setBasesStatus("ready");
        setBasesError(null);
      },
      (err: unknown) => {
        if (stale) return;
        const info = logic.toErrorInfo(err);
        setBasesError(info);
        setBasesStatus("error");
        const dg = logic.classifyDegrade(info.code, info.message);
        if (dg !== null) setDegrade(dg);
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, nonce]);

  useEffect(() => {
    if (selectedSession === null) return;
    let stale = false;
    const mine = ++mountSeq.current;
    const key = `${selectedSession}#${mountNonce}`;
    const sessionId = selectedSession;
    api.sessionKnowledge(kernel, sessionId).then(
      (ids) => {
        if (stale || mountSeq.current !== mine) return;
        setMountState({ key, status: "ready", error: null, kbIds: ids });
      },
      (err: unknown) => {
        if (stale || mountSeq.current !== mine) return;
        setMountState({ key, status: "error", error: logic.toErrorInfo(err), kbIds: [] });
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, selectedSession, mountNonce]);

  const mountKey = selectedSession === null ? "" : `${selectedSession}#${mountNonce}`;
  const mountFresh = selectedSession !== null && mountState.key === mountKey;
  const mountStatus: "idle" | "loading" | "ready" | "error" =
    selectedSession === null ? "idle" : !mountFresh ? "loading" : mountState.status;
  const mountError: KnowledgeErrorInfo | null = mountFresh ? mountState.error : null;
  const kbIds: string[] =
    selectedSession === null
      ? []
      : draft.key === mountKey
        ? draft.kbIds
        : mountFresh && mountState.status === "ready"
          ? mountState.kbIds
          : [];

  const readOnly = degrade === "schemaTooNew";

  const selectedConv = useMemo<ConversationSummary | null>(() => {
    if (selectedSession === null) return null;
    return convs.find((c) => c.id === selectedSession) ?? null;
  }, [convs, selectedSession]);

  const toggleKb = (id: string, next: boolean): void => {
    setDraft({
      key: mountKey,
      kbIds: next ? (kbIds.includes(id) ? kbIds : [...kbIds, id]) : kbIds.filter((x) => x !== id),
    });
  };

  const save = async (): Promise<void> => {
    if (selectedSession === null) return;
    setSaving(true);
    setNotice(null);
    try {
      const saved = await api.setConversationKb(kernel, selectedSession, kbIds);
      setMountState({ key: mountKey, status: "ready", error: null, kbIds: saved });
      setDraft({ key: "", kbIds: [] });
      setDegrade((cur) => (cur === "credential" || cur === "schemaTooNew" ? null : cur));
      setNotice({ kind: "ok", text: t("panel.knowledge.mount.saved", { n: saved.length }) });
    } catch (err) {
      const info = logic.toErrorInfo(err);
      const dg = logic.classifyDegrade(info.code, info.message);
      if (dg !== null && dg !== "kernel") setDegrade(dg);
      setNotice({
        kind: "error",
        text: t("panel.knowledge.actionFailed", { message: logic.describeError(err) }),
      });
    } finally {
      setSaving(false);
    }
  };

  if (convsStatus === "error" && degrade === "kernel") {
    return (
      <div className={css.body} data-testid="knowledge-mount-tab">
        <DegradeView kind="kernel" t={t} onRetry={reload} testId="knowledge-degrade-kernel" />
      </div>
    );
  }

  return (
    <div className={css.body} data-testid="knowledge-mount-tab">
      {degrade !== null ? (
        <DegradeView
          kind={degrade}
          t={t}
          onRetry={reload}
          testId={`knowledge-degrade-${degrade}`}
        />
      ) : null}

      <div className={css.header}>
        <h3 className={css.cardTitle}>{t("panel.knowledge.mount.title")}</h3>
        <p className={css.hint}>{t("panel.knowledge.mount.subtitle")}</p>
      </div>

      {notice !== null ? (
        <p
          className={css.notice}
          data-kind={notice.kind}
          data-testid="knowledge-mount-notice"
          role={notice.kind === "error" ? "alert" : "status"}
        >
          <span>{notice.text}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setNotice(null);
            }}
          >
            ×
          </Button>
        </p>
      ) : null}

      <div className={css.columns}>
        <div className={css.col}>
          <div className={css.card} data-testid="knowledge-mount-convs-card">
            <div className={css.sectionHeader}>
              <h4 className={css.cardTitle}>{t("panel.knowledge.mount.conversations")}</h4>
              <Button
                size="sm"
                variant="outline"
                data-testid="knowledge-mount-refresh"
                onClick={reload}
              >
                {t("panel.knowledge.refresh")}
              </Button>
            </div>
            {convsStatus === "loading" ? (
              <LoadingState
                label={t("panel.knowledge.loading")}
                testId="knowledge-mount-convs-loading"
              />
            ) : convsStatus === "error" ? (
              <ErrorState
                title={t("panel.knowledge.mount.loadConversationsFailed")}
                code={convsError?.code ?? ""}
                message={convsError?.message ?? ""}
                testId="knowledge-mount-convs-error"
                actions={
                  <Button size="sm" variant="outline" onClick={reload}>
                    {t("panel.knowledge.retry")}
                  </Button>
                }
              />
            ) : convs.length === 0 ? (
              <p className={css.hint} data-testid="knowledge-mount-no-convs">
                {t("panel.knowledge.mount.noConversations")}
              </p>
            ) : (
              <ul className={css.list} data-testid="knowledge-mount-conv-list">
                {convs.map((conv) => {
                  const active = conv.id === selectedSession;
                  return (
                    <li
                      key={conv.id}
                      className={`${css.row} ${active ? css.rowSelected : ""}`}
                      data-testid={`knowledge-mount-conv-row-${conv.id}`}
                    >
                      <button
                        type="button"
                        className={css.rowButton}
                        aria-pressed={active}
                        data-testid={`knowledge-mount-conv-${conv.id}`}
                        onClick={() => {
                          setSelectedSession(conv.id);
                          setDraft({ key: "", kbIds: [] });
                          setNotice(null);
                        }}
                      >
                        <span className={css.rowTitle}>
                          {conv.title !== ""
                            ? conv.title
                            : t("panel.knowledge.mount.unnamedConversation")}
                        </span>
                        <span className={css.rowSub}>{conv.id}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        <div className={css.col}>
          {selectedSession === null ? (
            <div className={css.emptyBox} data-testid="knowledge-mount-hint">
              {t("panel.knowledge.mount.selectConversation")}
            </div>
          ) : (
            <div
              className={css.card}
              data-testid="knowledge-mount-panel"
              data-session={selectedSession}
            >
              <div className={css.sectionHeader}>
                <h4 className={css.cardTitle} data-testid="knowledge-mount-title">
                  {selectedConv !== null && selectedConv.title !== ""
                    ? selectedConv.title
                    : t("panel.knowledge.mount.unnamedConversation")}
                </h4>
                <span className={css.count} data-testid="knowledge-mount-count">
                  {t("panel.knowledge.mount.mounted", { n: kbIds.length })}
                </span>
              </div>

              {mountStatus === "loading" ? (
                <LoadingState
                  label={t("panel.knowledge.loading")}
                  testId="knowledge-mount-loading"
                />
              ) : mountStatus === "error" ? (
                <ErrorState
                  title={t("panel.knowledge.mount.loadMountFailed")}
                  code={mountError?.code ?? ""}
                  message={mountError?.message ?? ""}
                  testId="knowledge-mount-load-error"
                  actions={
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid="knowledge-mount-load-retry"
                      onClick={() => setMountNonce((n) => n + 1)}
                    >
                      {t("panel.knowledge.retry")}
                    </Button>
                  }
                />
              ) : basesStatus === "loading" ? (
                <LoadingState
                  label={t("panel.knowledge.loading")}
                  testId="knowledge-mount-bases-loading"
                />
              ) : basesStatus === "error" ? (
                <ErrorState
                  title={t("panel.knowledge.loadFailed")}
                  code={basesError?.code ?? ""}
                  message={basesError?.message ?? ""}
                  testId="knowledge-mount-bases-error"
                  actions={
                    <Button size="sm" variant="outline" onClick={reload}>
                      {t("panel.knowledge.retry")}
                    </Button>
                  }
                />
              ) : bases.length === 0 ? (
                <p className={css.hint} data-testid="knowledge-mount-no-bases">
                  {t("panel.knowledge.mount.emptyBases")}
                </p>
              ) : (
                <>
                  <span className={css.label}>{t("panel.knowledge.mount.basesLabel")}</span>
                  <div className={css.checks} data-testid="knowledge-mount-kb-list">
                    {bases.map((base) => (
                      <span key={base.id} data-testid={`knowledge-mount-kb-${base.id}`}>
                        <Checkbox
                          checked={kbIds.includes(base.id)}
                          label={base.name}
                          disabled={readOnly}
                          onChange={(next) => toggleKb(base.id, next)}
                        />
                      </span>
                    ))}
                  </div>
                  <div className={css.formActions}>
                    <Button
                      size="sm"
                      variant="primary"
                      data-testid="knowledge-mount-save"
                      disabled={saving || readOnly}
                      onClick={() => {
                        void save();
                      }}
                    >
                      {saving ? t("panel.knowledge.mount.saving") : t("panel.knowledge.mount.save")}
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

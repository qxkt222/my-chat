// panels/chat/index.tsx — 聊天面板根组件（W8-A 全量重写；PanelModule.default）。
// 布局：左侧会话列表（session 原生 × chat 元数据：置顶/归档/项目/重命名/分叉/导出）｜主区：
//   顶栏（标题/运行态 + 模型/思考强度/权限预设/智能体预设选择器 + 上下文用量条 + 搜索/轨迹/分叉/导出）
//   → 错误条/通知 → 会话搜索面板 → 消息流（text/reasoning/tool-call/tool-result/image/file）
//   → 审批卡/提问卡 → 输入区（附件/@引用/slash 命令）｜右侧轨迹抽屉（工具/子代理/压缩/用量）。
// 三态：内核未就绪 → 占位（恢复自动重载）；booting → loading/error/ready；会话 → loading/ready/error。
// 契约：src/panels/types.ts（PanelProps）；内核只经 props.kernel，宿主只经 props.host，壳服务经 @/shell/ui-services。

import { useMemo, useState, type ReactNode } from "react";
import { Download, GitBranch, ListTree, Search } from "lucide-react";
import { Button, Tag } from "@/ui/primitives";
import { ApprovalCard, ErrorState, LoadingState, ModelPicker, QuestionCard } from "@/ui/kit";
import { uiServices } from "@/shell/ui-services";
import type { PanelProps } from "../types";
import { useChat } from "./useChat";
import { SessionList } from "./SessionList";
import { MessageList } from "./MessageList";
import { Composer } from "./Composer";
import { TraceDrawer } from "./TraceDrawer";
import { SearchPanel } from "./SearchPanel";
import { ContextMeter } from "./ContextMeter";
import { ErrorBanner } from "./ErrorBanner";
import { messagePlainText, toolCallArgsView, toolCallTitle } from "./conversation";
import { countQueryMatches, reasoningLabelKey } from "./logic";
import type { ChatMessageView, SearchHitView } from "./types";
import css from "./chat.module.css";

export default function ChatPanel(props: PanelProps): ReactNode {
  const c = useChat(props);
  const { t } = c;
  const [traceOpen, setTraceOpen] = useState(false);
  const [composerText, setComposerText] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);

  const matchCount = useMemo(
    () => countQueryMatches(c.displayMessages, c.highlightQuery),
    [c.displayMessages, c.highlightQuery]
  );

  if (!c.kernelUsable) {
    const down = c.kernelStatus.state === "down";
    return (
      <section
        className={css.root}
        data-panel="chat"
        data-panel-id="chat"
        data-testid="panel-chat"
        data-kernel-state={c.kernelStatus.state}
      >
        <div
          className={css.kernelBox}
          data-testid="chat-kernel-unavailable"
          data-state={c.kernelStatus.state}
          role="status"
        >
          <h2 className={css.kernelTitle}>
            {down ? t("panel.chat.kernel.down") : t("panel.chat.kernel.connecting")}
          </h2>
          <p className={css.kernelDesc}>{t("panel.chat.kernel.desc")}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={c.recheckKernel}
            data-testid="chat-kernel-retry"
          >
            {t("panel.chat.kernel.retry")}
          </Button>
        </div>
      </section>
    );
  }

  if (c.boot === "idle" || c.boot === "loading") {
    return (
      <section
        className={css.root}
        data-panel="chat"
        data-panel-id="chat"
        data-testid="panel-chat"
        data-kernel-state={c.kernelStatus.state}
      >
        <div className={css.bootBox} data-testid="chat-boot-loading">
          <LoadingState label={t("panel.chat.boot.loading")} testId="chat-boot-loading-state" />
        </div>
      </section>
    );
  }

  if (c.boot === "error") {
    return (
      <section
        className={css.root}
        data-panel="chat"
        data-panel-id="chat"
        data-testid="panel-chat"
        data-kernel-state={c.kernelStatus.state}
      >
        <div className={css.bootBox} data-testid="chat-boot-error">
          <ErrorState
            title={t("panel.chat.boot.failed")}
            {...(c.bootError !== "" ? { message: c.bootError } : {})}
            testId="chat-boot-error-state"
            actions={
              <Button
                variant="outline"
                size="sm"
                onClick={c.refreshAll}
                data-testid="chat-boot-retry"
              >
                {t("panel.chat.retry")}
              </Button>
            }
          />
        </div>
      </section>
    );
  }

  const activeRow =
    c.activeId === null ? undefined : c.rows.find((r) => r.sessionId === c.activeId);
  const title =
    (c.conv.title ?? "").trim() !== ""
      ? (c.conv.title ?? "").trim()
      : (activeRow?.title ?? "").trim() !== ""
        ? (activeRow?.title ?? "").trim()
        : c.activeId === null
          ? t("panel.chat.sidebar.newChatTitle")
          : t("panel.chat.header.untitled");

  const pendingCount =
    c.approvals.filter((a) => a.status === "pending").length +
    c.questions.filter((q) => q.status === "pending").length;

  const onEditMessage = (message: ChatMessageView): void => {
    setComposerText(messagePlainText(message));
    setEditingId(message.id);
  };

  const onSend = async (
    text: string,
    attachments: Parameters<typeof c.send>[1]
  ): Promise<boolean> => {
    const ok = await c.send(text, attachments);
    if (ok) setEditingId(null);
    return ok;
  };

  const onOpenHit = (hit: SearchHitView): void => {
    c.openSearchHit(hit);
    c.closeSearch();
  };

  const permissionOptions =
    c.catalog.options.length > 0
      ? c.catalog.options.some((o) => o.value === c.permissionValue)
        ? c.catalog.options
        : [
            {
              value: c.permissionValue === "" ? "__default__" : c.permissionValue,
              name:
                c.permissionValue === ""
                  ? t("panel.chat.header.permissionPlaceholder")
                  : c.permissionValue,
              description: "",
            },
            ...c.catalog.options,
          ]
      : [
          {
            value: c.permissionValue === "" ? "__default__" : c.permissionValue,
            name:
              c.permissionValue === ""
                ? t("panel.chat.header.permissionPlaceholder")
                : c.permissionValue,
            description: "",
          },
        ];

  return (
    <section
      className={css.root}
      data-panel="chat"
      data-panel-id="chat"
      data-testid="panel-chat"
      data-kernel-state={c.kernelStatus.state}
    >
      <div className={css.layout}>
        <SessionList
          t={t}
          rows={c.rows}
          projectNames={c.projectNames}
          activeId={c.activeId}
          onOpen={c.openSession}
          onNew={c.startNewConversation}
          onRefresh={c.refreshAll}
          onTogglePin={(id) => {
            void c.togglePin(id);
          }}
          onToggleArchive={(id) => {
            void c.toggleArchive(id);
          }}
          onRename={c.renameSession}
          onSetProject={(id, project) => {
            void c.setProject(id, project);
          }}
        />

        <div className={css.main}>
          <header className={css.topbar}>
            <div className={css.topTitles}>
              <h2 className={css.convTitle} data-testid="chat-header-title">
                {title}
              </h2>
              <span
                className={css.convState}
                data-testid="chat-conv-state"
                data-running={c.conv.running ? "true" : "false"}
              >
                {c.conv.running ? t("panel.chat.header.running") : t("panel.chat.header.idle")}
              </span>
              {c.kernelStatus.state === "degraded" && (
                <Tag tone="warning">{t("panel.chat.kernel.degraded")}</Tag>
              )}
            </div>

            <div
              className={css.selectors}
              role="group"
              aria-label={t("panel.chat.header.selectors")}
            >
              {c.activeId === null && c.agentPresets.length > 0 && (
                <label className={css.selectLabel}>
                  <span>{t("panel.chat.header.preset")}</span>
                  <select
                    className={css.select}
                    value={c.selectedPreset}
                    onChange={(e) => {
                      c.selectPreset(e.currentTarget.value);
                    }}
                    aria-label={t("panel.chat.header.preset")}
                    data-testid="chat-preset-select"
                  >
                    {c.agentPresets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <ModelPicker
                models={c.modelOptions}
                value={c.currentModelId === "" ? null : c.currentModelId}
                onChange={(id) => {
                  void c.selectModel(id);
                }}
                label={t("panel.chat.header.model")}
                placeholder={t("panel.chat.header.modelPlaceholder")}
                testId="chat-model-select"
              />
              <label className={css.selectLabel}>
                <span>{t("panel.chat.header.reasoning")}</span>
                <select
                  className={css.select}
                  value={c.currentEffort}
                  onChange={(e) => {
                    void c.setReasoning(e.currentTarget.value);
                  }}
                  aria-label={t("panel.chat.header.reasoning")}
                  data-testid="chat-reasoning-select"
                >
                  <option value="">{t("panel.chat.header.reasoningDefault")}</option>
                  {c.reasoningOptions.map((level) => (
                    <option key={level} value={level}>
                      {t(reasoningLabelKey(level))}
                    </option>
                  ))}
                </select>
              </label>
              <label className={css.selectLabel}>
                <span>{t("panel.chat.header.permission")}</span>
                <select
                  className={css.select}
                  value={c.permissionValue === "" ? "__default__" : c.permissionValue}
                  onChange={(e) => {
                    const value = e.currentTarget.value;
                    if (value === "__default__") return;
                    void c.selectPermission(value);
                  }}
                  aria-label={t("panel.chat.header.permission")}
                  data-testid="chat-permission-select"
                >
                  {permissionOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className={css.headActions}>
              <ContextMeter usage={c.contextUsage} t={t} />
              <Button
                variant="ghost"
                size="sm"
                icon={<Search size={14} />}
                onClick={() => {
                  if (c.searchOpen) c.closeSearch();
                  else c.openSearch();
                }}
                aria-label={t("panel.chat.header.search")}
                title={t("panel.chat.header.search")}
                aria-pressed={c.searchOpen}
                data-testid="chat-search-toggle"
              >
                {c.searchOpen ? t("panel.chat.header.searchClose") : t("panel.chat.header.search")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                icon={<ListTree size={14} />}
                onClick={() => {
                  setTraceOpen((v) => !v);
                }}
                aria-pressed={traceOpen}
                data-testid="chat-trace-toggle"
              >
                {traceOpen ? t("panel.chat.header.traceClose") : t("panel.chat.header.trace")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                icon={<GitBranch size={14} />}
                disabled={c.activeId === null}
                onClick={() => {
                  void c.forkAt();
                }}
                aria-label={t("panel.chat.header.fork")}
                title={t("panel.chat.header.fork")}
                data-testid="chat-fork-session"
              />
              <Button
                variant="ghost"
                size="sm"
                icon={<Download size={14} />}
                disabled={c.activeId === null}
                onClick={() => {
                  void c.exportActive();
                }}
                aria-label={t("panel.chat.header.export")}
                title={t("panel.chat.header.export")}
                data-testid="chat-export"
              />
            </div>
          </header>

          {c.readOnly && (
            <div className={css.readOnlyBanner} data-testid="chat-readonly-banner" role="status">
              <strong>{t("panel.chat.err.SCHEMA_TOO_NEW.title")}</strong>
              <span>{t("panel.chat.err.SCHEMA_TOO_NEW.desc")}</span>
            </div>
          )}

          {c.turnError !== null && (
            <ErrorBanner
              t={t}
              error={c.turnError}
              testId="chat-turn-error"
              onGoModels={() => {
                props.navigate("#/models");
              }}
              onRetry={() => {
                void c.regenerate();
              }}
              onDismiss={c.dismissBanner}
            />
          )}

          {c.banner !== null && (
            <ErrorBanner
              t={t}
              error={c.banner}
              testId="chat-error-banner"
              onGoModels={() => {
                props.navigate("#/models");
              }}
              {...(c.activeId !== null && c.banner.action === "retry"
                ? {
                    onRetry: () => {
                      void c.regenerate();
                    },
                  }
                : {})}
              onDismiss={c.dismissBanner}
            />
          )}

          {c.notice !== null && (
            <div
              className={css.notice}
              data-testid="chat-notice"
              data-kind={c.notice.kind}
              role={c.notice.kind === "error" ? "alert" : "status"}
            >
              <span>{c.notice.message}</span>
              <button
                type="button"
                className={css.noticeClose}
                onClick={c.dismissNotice}
                aria-label={t("panel.chat.close")}
                data-testid="chat-notice-dismiss"
              >
                ×
              </button>
            </div>
          )}

          <div className={css.body}>
            <main className={css.thread}>
              {c.searchOpen && (
                <SearchPanel
                  t={t}
                  state={c.search}
                  onSearch={c.runSearch}
                  onOpenHit={onOpenHit}
                  onClose={c.closeSearch}
                />
              )}

              <MessageList
                t={t}
                messages={c.displayMessages}
                toolCalls={c.toolCalls}
                orphanToolCalls={c.orphanToolCalls}
                hiddenCount={c.hiddenCount}
                running={c.conv.running}
                activeId={c.activeId}
                convStatus={c.convStatus}
                convError={c.convError}
                bookmarks={c.bookmarks}
                translatingId={c.translatingId}
                translations={c.translations}
                translationErrors={c.translationErrors}
                speakingId={c.speakingId}
                highlightQuery={c.highlightQuery}
                matchCount={matchCount}
                onRetry={() => {
                  if (c.activeId !== null) c.openSession(c.activeId);
                }}
                onClearHighlight={c.clearHighlight}
                onCopy={c.copyText}
                onRegenerate={() => {
                  void c.regenerate();
                }}
                onEdit={onEditMessage}
                onFork={(m) => {
                  void c.forkAt(m.seq);
                }}
                onToggleBookmark={(id) => {
                  void c.toggleBookmark(id);
                }}
                onTranslate={(m) => {
                  void c.translateMessage(m);
                }}
                onSpeak={(m) => {
                  void c.speakMessage(m);
                }}
              />

              {(c.approvals.length > 0 || c.questions.length > 0) && (
                <section
                  className={css.pending}
                  data-testid="chat-pending"
                  aria-label={t("panel.chat.pending.title", { count: pendingCount })}
                >
                  <h3 className={css.pendingTitle}>
                    {t("panel.chat.pending.title", { count: pendingCount })}
                  </h3>
                  {c.approvals.map((a) => {
                    // approval/request 的 wire 负载只有 toolName/callId/reason；参数从同 callId 的
                    // tool/call（或 assistant 的 tool-call 块）里取，供审批卡展示命令/路径等摘要。
                    const tc = a.callId !== null ? c.toolCalls[a.callId] : undefined;
                    const approvalArgs = tc !== undefined ? toolCallArgsView(tc.arguments) : a.args;
                    const approvalTitle =
                      tc !== undefined ? toolCallTitle(tc.name, tc.arguments) : undefined;
                    return (
                      <div
                        key={a.eventId}
                        className={css.pendingCard}
                        data-testid={`chat-approval-${a.eventId}`}
                      >
                        <ApprovalCard
                          testId="chat-approval-card"
                          request={{
                            id: a.callId ?? a.eventId,
                            tool: a.toolName,
                            risk: "medium",
                            ...(approvalTitle !== undefined ? { title: approvalTitle } : {}),
                            ...(a.reason !== null && a.reason !== "" ? { reason: a.reason } : {}),
                            ...(approvalArgs !== undefined ? { args: approvalArgs } : {}),
                          }}
                          decision={
                            a.status === "approved"
                              ? "approved"
                              : a.status === "denied"
                                ? "denied"
                                : "pending"
                          }
                          busy={a.status === "busy"}
                          onApprove={() => {
                            void c.approve(a.eventId, "approve");
                          }}
                          onDeny={() => {
                            void c.approve(a.eventId, "deny");
                          }}
                          {...(a.toolName.startsWith("mcp__")
                            ? {
                                onAlwaysAllow: () => {
                                  void c.alwaysAllow(a.eventId);
                                },
                              }
                            : {})}
                        />
                        {a.error !== null && (
                          <p
                            className={css.msgError}
                            role="alert"
                            data-testid="chat-approval-error"
                          >
                            {a.error}
                          </p>
                        )}
                      </div>
                    );
                  })}
                  {c.questions.map((q) => (
                    <div
                      key={q.eventId}
                      className={css.pendingCard}
                      data-testid={`chat-question-${q.eventId}`}
                    >
                      <p className={css.pendingSubtitle}>
                        {t("panel.chat.question.title")} ·{" "}
                        {t("panel.chat.question.progress", {
                          done: Object.keys(q.answers).length,
                          total: q.questions.length,
                        })}
                      </p>
                      {q.questions.map((question) => {
                        const answer = q.answers[question.id];
                        return (
                          <QuestionCard
                            key={question.id}
                            question={question}
                            {...(answer !== undefined ? { answer } : {})}
                            disabled={q.status !== "pending"}
                            onSubmit={(ans) => {
                              c.answerQuestion(q.eventId, question.id, ans);
                            }}
                            onSkip={() => {
                              c.skipQuestion(q.eventId, question.id);
                            }}
                            testId="chat-question-card"
                          />
                        );
                      })}
                      {q.error !== null && (
                        <p className={css.msgError} role="alert" data-testid="chat-question-error">
                          {q.error}
                        </p>
                      )}
                    </div>
                  ))}
                </section>
              )}

              <Composer
                t={t}
                host={props.host}
                value={composerText}
                onChange={setComposerText}
                commands={c.commands}
                kernelReady={c.kernelReady}
                readOnly={c.readOnly}
                running={c.conv.running}
                sending={c.sending}
                editing={editingId !== null}
                onCancelEdit={() => {
                  setEditingId(null);
                  setComposerText("");
                }}
                onSend={onSend}
                onStop={() => {
                  void c.stop();
                }}
                onAttachmentError={(name) => {
                  uiServices.toast("error", t("panel.chat.composer.attachFailed", { name }));
                }}
              />
            </main>

            {traceOpen && (
              <TraceDrawer
                t={t}
                toolCalls={Object.values(c.toolCalls).sort((a, b) => a.seq - b.seq)}
                subagents={c.conv.subagents}
                subagentBusyId={c.subagentBusyId}
                compactions={c.conv.compactions}
                approvals={c.conv.approvals}
                injections={c.conv.injections}
                commands={c.conv.commands}
                usage={c.contextUsage}
                onInterruptSubagent={(childId) => {
                  void c.interruptSubagent(childId);
                }}
                onClose={() => {
                  setTraceOpen(false);
                }}
              />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

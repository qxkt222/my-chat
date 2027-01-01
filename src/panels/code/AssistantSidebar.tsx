// panels/code/AssistantSidebar.tsx — 右栏：绑定的编码助手会话（preset mychat-code）。
// 对话流（session/follow，经 @/panels/chat/conversation 归约）+ 工具调用卡（ToolCallCard）+ 审批卡（ApprovalCard，
// 写文件类工具附带 DiffViewer 变更预览）+ 提问卡（QuestionCard）+ 权限预设下拉 + 模型选择（ModelPicker）+ 输入区。

import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { KernelClient } from "@/kernel/types";
import {
  ApprovalCard,
  DiffViewer,
  EmptyState,
  LoadingState,
  Markdown,
  ModelPicker,
  QuestionCard,
  ToolCallCard,
} from "@/ui/kit";
import { Button } from "@/ui/primitives";
import {
  displayMessages,
  liveToolCalls,
  orphanToolCalls,
  toolCallArgsView,
  toolCallTitle,
} from "@/panels/chat/conversation";
import type { ChatMessageView, ToolCallView } from "@/panels/chat/types";
import * as api from "./api";
import { PermissionSelect } from "./TopBar";
import { ErrorBox } from "./parts";
import {
  CODE_AGENT_PRESET,
  applyWriteRecipe,
  isAbsolutePath,
  joinAbs,
  relFromAbs,
  roleLabelKey,
  writePreviewRecipe,
} from "./logic";
import type { ApprovalView, QuestionView } from "./types";
import type { CodeController } from "./useCode";
import css from "./code.module.css";

interface DiffPreview {
  path: string;
  before: string;
  after: string;
  hadBefore: boolean;
}

function ApprovalItem(props: {
  c: CodeController;
  approval: ApprovalView;
  kernel: KernelClient;
}): ReactNode {
  const { c, approval, kernel } = props;
  const t = c.t;
  const tc = approval.callId !== null ? c.conv.toolCalls[approval.callId] : undefined;
  const args = tc !== undefined ? toolCallArgsView(tc.arguments) : approval.args;
  const title = tc !== undefined ? toolCallTitle(tc.name, tc.arguments) : undefined;
  const toolName = tc?.name ?? approval.toolName;
  const argsText = useMemo(() => {
    if (tc !== undefined) return tc.arguments;
    if (typeof approval.args === "string") return approval.args;
    try {
      return JSON.stringify(approval.args ?? null);
    } catch {
      return "";
    }
  }, [tc, approval.args]);
  const recipe = useMemo(() => writePreviewRecipe(toolName, argsText), [toolName, argsText]);
  // 预览只按「当前 recipe」渲染：preview 为空 = 尚未算完（显示加载提示）；recipe 为 null 时不渲染预览区。
  const [preview, setPreview] = useState<DiffPreview | null>(null);
  const { sessionId, activePath } = c;
  const previewKey = recipe === null ? "" : JSON.stringify(recipe);

  useEffect(() => {
    if (recipe === null) return;
    let live = true;
    void (async () => {
      let before = "";
      let hadBefore = false;
      const rel = isAbsolutePath(recipe.path)
        ? activePath !== null
          ? (relFromAbs(activePath, recipe.path) ?? recipe.path)
          : recipe.path
        : recipe.path.replace(/\\/g, "/").replace(/^\.\//, "");
      const abs = isAbsolutePath(recipe.path)
        ? recipe.path
        : activePath !== null
          ? joinAbs(activePath, rel)
          : recipe.path;
      if (sessionId !== null) {
        try {
          const res = await api.readFile(kernel, sessionId, abs);
          before = res.text;
          hadBefore = true;
        } catch {
          hadBefore = false;
        }
      }
      if (!live) return;
      setPreview({ path: rel, before, after: applyWriteRecipe(before, recipe), hadBefore });
    })();
    return () => {
      live = false;
    };
    // previewKey 标识当前配方；recipe 对象每次渲染重建，故不以对象身份为依赖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKey, kernel, sessionId, activePath]);

  return (
    <div className={css.pendingCard} data-testid={`code-approval-${approval.eventId}`}>
      <ApprovalCard
        testId="code-approval-card"
        request={{
          id: approval.callId ?? approval.eventId,
          tool: approval.toolName,
          risk: "medium",
          ...(title !== undefined ? { title } : {}),
          ...(approval.reason !== null && approval.reason !== ""
            ? { reason: approval.reason }
            : {}),
          ...(args !== undefined ? { args } : {}),
        }}
        decision={
          approval.status === "approved"
            ? "approved"
            : approval.status === "denied"
              ? "denied"
              : "pending"
        }
        busy={approval.status === "busy"}
        onApprove={() => {
          void c.approve(approval.eventId, "approve");
        }}
        onDeny={() => {
          void c.approve(approval.eventId, "deny");
        }}
      />
      {recipe !== null && (
        <div className={css.approvalDiff} data-testid="code-approval-diff">
          {preview === null ? (
            <p className={css.hint} data-testid="code-approval-diff-loading">
              {t("panel.code.assistant.diffLoading")}
            </p>
          ) : (
            <>
              <p className={css.diffTitle}>
                {t("panel.code.assistant.diffTitle", { path: preview.path })}
              </p>
              {!preview.hadBefore && (
                <p className={css.hint} data-testid="code-approval-diff-unavailable">
                  {t("panel.code.assistant.diffUnavailable")}
                </p>
              )}
              <DiffViewer
                filename={preview.path}
                before={preview.before}
                after={preview.after}
                testId="code-diff-viewer"
              />
            </>
          )}
        </div>
      )}
      {approval.error !== null && (
        <p className={css.msgError} role="alert" data-testid="code-approval-error">
          {t("panel.code.assistant.approvalFailed", { message: approval.error })}
        </p>
      )}
    </div>
  );
}

function QuestionItem(props: { c: CodeController; view: QuestionView }): ReactNode {
  const { c, view } = props;
  const t = c.t;
  return (
    <div className={css.pendingCard} data-testid={`code-question-${view.eventId}`}>
      <p className={css.pendingSubtitle}>
        {t("panel.code.assistant.questionTitle")} ·{" "}
        {t("panel.code.assistant.questionProgress", {
          done: Object.keys(view.answers).length,
          total: view.questions.length,
        })}
      </p>
      {view.questions.map((question) => {
        const answer = view.answers[question.id];
        return (
          <QuestionCard
            key={question.id}
            question={question}
            {...(answer !== undefined ? { answer } : {})}
            disabled={view.status !== "pending"}
            onSubmit={(ans) => {
              c.answerQuestion(view.eventId, question.id, ans);
            }}
            onSkip={() => {
              c.skipQuestion(view.eventId, question.id);
            }}
            testId="code-question-card"
          />
        );
      })}
      {view.error !== null && (
        <p className={css.msgError} role="alert" data-testid="code-question-error">
          {t("panel.code.assistant.questionFailed", { message: view.error })}
        </p>
      )}
    </div>
  );
}

function ToolCallItem(props: { tool: ToolCallView; c: CodeController }): ReactNode {
  const { tool, c } = props;
  const t = c.t;
  const args = toolCallArgsView(tool.arguments);
  const title = toolCallTitle(tool.name, tool.arguments);
  return (
    <ToolCallCard
      name={tool.name}
      status={tool.status}
      testId="code-tool-call"
      labels={{
        args: t("panel.code.assistant.toolArgs"),
        result: t("panel.code.assistant.toolResult"),
        expand: t("panel.code.assistant.toolExpand"),
        collapse: t("panel.code.assistant.toolCollapse"),
      }}
      {...(title !== undefined ? { title } : {})}
      {...(args !== undefined ? { args } : {})}
      {...(tool.result !== null ? { result: tool.result } : {})}
      {...(tool.error !== null ? { error: tool.error } : {})}
      {...(tool.durationMs !== null ? { durationMs: tool.durationMs } : {})}
    />
  );
}

function MessageItem(props: {
  c: CodeController;
  m: ChatMessageView;
  tools: Record<string, ToolCallView>;
}): ReactNode {
  const { c, m, tools } = props;
  const t = c.t;
  return (
    <article
      className={css.msg}
      data-testid="code-msg"
      data-role={m.role}
      data-streaming={m.streaming ? "true" : "false"}
      data-message-id={m.id}
    >
      <header className={css.msgHeader}>
        <span className={css.msgRole}>{t(roleLabelKey(m.role))}</span>
        {m.streaming && <span className={css.streamingDot} aria-hidden="true" />}
        {m.interrupted && (
          <span className={css.unsavedBadge}>{t("panel.code.assistant.interrupted")}</span>
        )}
      </header>
      {m.blocks.map((block, index) => {
        if (block.type === "text") {
          return (
            <div key={`t-${index}`} className={css.msgText}>
              <Markdown>{block.text}</Markdown>
            </div>
          );
        }
        if (block.type === "reasoning") {
          return (
            <details key={`r-${index}`} className={css.msgReasoning}>
              <summary>{t("panel.code.assistant.reasoning")}</summary>
              <pre className={css.msgPre}>{block.text}</pre>
            </details>
          );
        }
        if (block.type === "tool-call") {
          const tool = tools[block.id];
          return tool !== undefined ? (
            <ToolCallItem key={`c-${block.id}`} tool={tool} c={c} />
          ) : (
            <ToolCallCard
              key={`c-${block.id}`}
              name={block.id}
              status="pending"
              testId="code-tool-call"
            />
          );
        }
        if (block.type === "image") {
          return (
            <span key={`i-${index}`} className={css.msgChip}>
              {block.name ?? "image"}
            </span>
          );
        }
        return (
          <span key={`f-${index}`} className={css.msgChip}>
            {block.name}
          </span>
        );
      })}
      {m.error !== null && (
        <p className={css.msgError} role="alert" data-testid="code-msg-error">
          {m.error}
        </p>
      )}
    </article>
  );
}

export function AssistantSidebar(props: { c: CodeController; kernel: KernelClient }): ReactNode {
  const { c, kernel } = props;
  const t = c.t;
  const messages = displayMessages(c.conv);
  const tools: Record<string, ToolCallView> = {
    ...liveToolCalls(c.conv.live),
    ...c.conv.toolCalls,
  };
  // 消息里没有 tool-call 块引用的工具调用（孤立调用 / 进行中的实时调用）同样以工具卡呈现。
  const orphans = orphanToolCalls(c.conv).filter((tc) => tools[tc.id] !== undefined);
  const pendingCount = c.approvals.length + c.questions.length;
  const statusKey =
    c.sessionId === null
      ? c.sessionStatus === "error"
        ? "panel.code.assistant.status.error"
        : c.sessionStatus === "creating"
          ? "panel.code.assistant.status.loading"
          : "panel.code.assistant.status.unavailable"
      : c.convStatus === "loading"
        ? "panel.code.assistant.status.loading"
        : c.convStatus === "error"
          ? "panel.code.assistant.status.error"
          : c.conv.running
            ? "panel.code.assistant.status.running"
            : "panel.code.assistant.status.idle";
  return (
    <aside
      className={css.assistant}
      data-testid="code-assistant"
      aria-label={t("panel.code.assistant.title")}
    >
      <header className={css.assistantHeader}>
        <div className={css.assistantTitleRow}>
          <h3 className={css.assistantTitle}>{t("panel.code.assistant.title")}</h3>
          <span
            className={css.assistantStatus}
            data-status={statusKey}
            data-testid="code-assistant-status"
          >
            {t(statusKey)}
          </span>
        </div>
        <div className={css.assistantControls}>
          <span
            className={css.presetBadge}
            data-testid="code-assistant-preset"
            title={t("panel.code.assistant.preset")}
          >
            {CODE_AGENT_PRESET}
          </span>
          <ModelPicker
            models={c.modelOptions}
            value={c.currentModelId === "" ? null : c.currentModelId}
            onChange={(id) => {
              void c.selectModel(id);
            }}
            label={t("panel.code.assistant.model")}
            placeholder={t("panel.code.assistant.modelPlaceholder")}
            testId="code-model-select"
          />
          <PermissionSelect
            c={c}
            testId="code-assistant-permission"
            labelKey="panel.code.assistant.permission"
          />
        </div>
      </header>

      <div className={css.assistantBody}>
        {pendingCount > 0 && (
          <section
            className={css.pending}
            data-testid="code-pending"
            aria-label={t("panel.code.assistant.pendingTitle", { count: pendingCount })}
          >
            <h4 className={css.pendingTitle}>
              {t("panel.code.assistant.pendingTitle", { count: pendingCount })}
            </h4>
            {c.approvals.map((a) => (
              <ApprovalItem key={a.eventId} c={c} approval={a} kernel={kernel} />
            ))}
            {c.questions.map((q) => (
              <QuestionItem key={q.eventId} c={c} view={q} />
            ))}
          </section>
        )}

        {c.sessionStatus === "error" && c.sessionError !== null ? (
          <ErrorBox
            title={t("panel.code.assistant.error")}
            error={c.sessionError}
            testId="code-assistant-session-error"
            actions={
              <Button
                variant="outline"
                size="sm"
                data-testid="code-assistant-session-retry"
                onClick={c.retrySession}
              >
                {t("panel.code.assistant.retry")}
              </Button>
            }
          />
        ) : c.convStatus === "error" ? (
          <ErrorBox
            title={t("panel.code.assistant.error")}
            error={c.convError}
            testId="code-assistant-error"
            actions={
              <Button
                variant="outline"
                size="sm"
                data-testid="code-assistant-retry"
                onClick={c.retrySession}
              >
                {t("panel.code.assistant.retry")}
              </Button>
            }
          />
        ) : c.sessionId === null || c.convStatus === "loading" ? (
          <LoadingState label={t("panel.code.assistant.loading")} testId="code-assistant-loading" />
        ) : messages.length === 0 && orphans.length === 0 ? (
          <EmptyState
            title={t("panel.code.assistant.empty")}
            description={t("panel.code.assistant.emptyHint")}
            testId="code-assistant-empty"
          />
        ) : (
          <div className={css.assistantMessages} data-testid="code-assistant-messages">
            {messages.map((m) => (
              <MessageItem key={m.id} c={c} m={m} tools={tools} />
            ))}
            {orphans.map((tc) => (
              <ToolCallItem key={`orphan-${tc.id}`} tool={tc} c={c} />
            ))}
          </div>
        )}

        {c.assistantNotice !== null && (
          <div className={css.assistantNotice} role="alert" data-testid="code-assistant-notice">
            <span className={css.errorText}>{c.assistantNotice}</span>
            <button type="button" className={css.linkBtn} onClick={c.dismissNotice}>
              {t("panel.code.assistant.dismiss")}
            </button>
          </div>
        )}
      </div>

      <div className={css.composer}>
        <div className={css.composerTools}>
          <div
            className={css.composerQuick}
            role="group"
            aria-label={t("panel.code.assistant.quickLabel")}
          >
            <Button
              variant="ghost"
              size="sm"
              data-testid="code-quick-explain"
              disabled={c.quickDisabled}
              onClick={() => {
                void c.quickAsk("explain");
              }}
            >
              {t("panel.code.assistant.quick.explain")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              data-testid="code-quick-refactor"
              disabled={c.quickDisabled}
              onClick={() => {
                void c.quickAsk("refactor");
              }}
            >
              {t("panel.code.assistant.quick.refactor")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              data-testid="code-quick-test"
              disabled={c.quickDisabled}
              onClick={() => {
                void c.quickAsk("test");
              }}
            >
              {t("panel.code.assistant.quick.test")}
            </Button>
          </div>
          <Button
            variant={c.attachFile ? "primary" : "outline"}
            size="sm"
            data-testid="code-composer-attach"
            aria-pressed={c.attachFile}
            disabled={c.activeTab === null || c.activeTab.status !== "ready"}
            title={t("panel.code.assistant.attachFileTitle")}
            onClick={() => {
              c.setAttachFile(!c.attachFile);
            }}
          >
            {t("panel.code.assistant.attachFile")}
          </Button>
        </div>
        {c.attachFile && c.activeTab !== null && (
          <p className={css.hint} data-testid="code-composer-attached">
            {t("panel.code.assistant.attached", { path: c.activeTab.rel })}
          </p>
        )}
        <textarea
          className={css.composerTextarea}
          value={c.promptText}
          rows={3}
          placeholder={t("panel.code.assistant.composerPlaceholder")}
          aria-label={t("panel.code.assistant.composerLabel")}
          data-testid="code-composer-input"
          onChange={(e) => {
            c.setPromptText(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void c.sendComposer();
            }
          }}
        />
        <div className={css.composerActions}>
          {c.conv.running && (
            <Button
              variant="outline"
              size="sm"
              data-testid="code-assistant-stop"
              onClick={() => {
                void c.stopTurn();
              }}
            >
              {t("panel.code.assistant.stop")}
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            data-testid="code-composer-send"
            disabled={c.sending || c.sessionId === null || c.promptText.trim() === ""}
            onClick={() => {
              void c.sendComposer();
            }}
          >
            {c.sending ? t("panel.code.assistant.sending") : t("panel.code.assistant.send")}
          </Button>
        </div>
      </div>
    </aside>
  );
}

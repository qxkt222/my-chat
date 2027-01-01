// panels/chat/MessageList.tsx — 消息流：text / reasoning / tool-call（ToolCallCard）/ tool-result / image / file 块，
// 流式增量消息、消息动作（复制/重新生成/编辑/分叉/收藏/翻译/朗读）、搜索高亮提示与三态。
import { useState, type ReactNode } from "react";
import { Bookmark, Copy, GitBranch, Languages, Pencil, RotateCcw, Volume2 } from "lucide-react";
import { Button, Tag } from "@/ui/primitives";
import { EmptyState, ErrorState, LoadingState, Markdown, ToolCallCard } from "@/ui/kit";
import { lastAssistantIndex } from "@/lib/message-selectors";
import {
  isBookmarkableMessage,
  messagePlainText,
  toolCallArgsView,
  toolCallTitle,
} from "./conversation";
import type { ChatMessageView, ClassifiedError, ToolCallView, ToolStatus } from "./types";
import type { ChatT } from "./i18n";
import css from "./chat.module.css";

export interface MessageListProps {
  t: ChatT;
  messages: readonly ChatMessageView[];
  toolCalls: Record<string, ToolCallView>;
  orphanToolCalls: readonly ToolCallView[];
  hiddenCount: number;
  running: boolean;
  activeId: string | null;
  convStatus: "idle" | "loading" | "ready" | "error";
  convError: ClassifiedError | null;
  bookmarks: readonly string[];
  translatingId: string | null;
  translations: Record<string, string>;
  translationErrors: Record<string, string>;
  speakingId: string | null;
  highlightQuery: string;
  matchCount: number;
  onRetry: () => void;
  onClearHighlight: () => void;
  onCopy: (text: string) => Promise<boolean>;
  onRegenerate: () => void;
  onEdit: (message: ChatMessageView) => void;
  onFork: (message: ChatMessageView) => void;
  onToggleBookmark: (messageId: string) => void;
  onTranslate: (message: ChatMessageView) => void;
  onSpeak: (message: ChatMessageView) => void;
  onRetrySend?: () => void;
}

const TOOL_STATUS: Record<ToolStatus, "pending" | "running" | "success" | "error" | "denied"> = {
  pending: "pending",
  running: "running",
  success: "success",
  error: "error",
  denied: "denied",
};

function roleLabel(t: ChatT, role: ChatMessageView["role"]): string {
  switch (role) {
    case "user":
      return t("panel.chat.role.user");
    case "assistant":
      return t("panel.chat.role.assistant");
    case "tool":
      return t("panel.chat.role.tool");
    case "command":
      return t("panel.chat.role.command");
    default:
      return t("panel.chat.role.system");
  }
}

interface MessageItemProps {
  t: ChatT;
  message: ChatMessageView;
  toolCalls: Record<string, ToolCallView>;
  isLastAssistant: boolean;
  streaming: boolean;
  bookmarked: boolean;
  translating: boolean;
  translation: string | undefined;
  translationError: string | undefined;
  speaking: boolean;
  highlightQuery: string;
  onCopy: (text: string) => Promise<boolean>;
  onRegenerate: () => void;
  onEdit: (message: ChatMessageView) => void;
  onFork: (message: ChatMessageView) => void;
  onToggleBookmark: (messageId: string) => void;
  onTranslate: (message: ChatMessageView) => void;
  onSpeak: (message: ChatMessageView) => void;
}

function ToolCallBlock(props: {
  t: ChatT;
  blockId: string;
  toolCalls: Record<string, ToolCallView>;
}): ReactNode {
  const { blockId, toolCalls } = props;
  const tc = toolCalls[blockId];
  if (tc === undefined) {
    return (
      <ToolCallCard
        name={blockId}
        status="pending"
        args={{ id: blockId }}
        testId="chat-tool-call"
      />
    );
  }
  const args = toolCallArgsView(tc.arguments);
  const title = toolCallTitle(tc.name, tc.arguments);
  return (
    <ToolCallCard
      name={tc.name}
      status={TOOL_STATUS[tc.status]}
      testId="chat-tool-call"
      {...(title !== undefined ? { title } : {})}
      {...(args !== undefined ? { args } : {})}
      {...(tc.result !== null ? { result: tc.result } : {})}
      {...(tc.error !== null ? { error: tc.error } : {})}
      {...(tc.durationMs !== null ? { durationMs: tc.durationMs } : {})}
    />
  );
}

function MessageItem(props: MessageItemProps): ReactNode {
  const { message: m } = props;
  const { t } = props;
  const [copied, setCopied] = useState(false);
  const text = messagePlainText(m);
  const hasText = text.trim() !== "";
  const canAct = !m.streaming && m.id !== "__live__";
  const q = props.highlightQuery.trim().toLowerCase();
  const matched = q !== "" && hasText && text.toLowerCase().includes(q);
  const showActions = canAct && (m.role === "user" || m.role === "assistant");
  const forkable = canAct && m.seq >= 0 && Number.isInteger(m.seq);

  const copy = (): void => {
    void props.onCopy(text).then((ok) => {
      if (ok) setCopied(true);
    });
  };

  return (
    <article
      className={css.msg}
      data-role={m.role}
      data-streaming={m.streaming ? "true" : "false"}
      data-highlight={matched ? "true" : "false"}
      data-testid={`chat-msg-${m.role}`}
      data-message-id={m.id}
    >
      <header className={css.msgHead}>
        <span className={css.msgRole}>{roleLabel(t, m.role)}</span>
        {m.streaming && (
          <span className={css.msgStreaming} data-testid="chat-msg-streaming">
            {t("panel.chat.streaming")}
          </span>
        )}
        {m.interrupted && <Tag tone="warning">{t("panel.chat.interrupted")}</Tag>}
        {matched && <span className={css.hitBadge}>{t("panel.chat.searchHit")}</span>}
      </header>

      <div className={css.msgBody}>
        {m.blocks.map((block, index) => {
          if (block.type === "text") {
            return <Markdown key={`t-${index}`}>{block.text}</Markdown>;
          }
          if (block.type === "reasoning") {
            return (
              <details key={`r-${index}`} className={css.reasoning} data-testid="chat-reasoning">
                <summary className={css.reasoningSummary}>
                  {t("panel.chat.block.reasoning")}
                </summary>
                <pre className={css.reasoningBody}>{block.text}</pre>
              </details>
            );
          }
          if (block.type === "tool-call") {
            return (
              <div
                key={`c-${index}`}
                className={css.toolBlock}
                data-testid="chat-tool-result-block"
              >
                <ToolCallBlock t={t} blockId={block.id} toolCalls={props.toolCalls} />
              </div>
            );
          }
          if (block.type === "image") {
            return block.data !== null && block.data !== "" ? (
              <img
                key={`i-${index}`}
                className={css.msgImage}
                src={`data:${block.mediaType};base64,${block.data}`}
                alt={block.name ?? t("panel.chat.block.image")}
                loading="lazy"
                data-testid="chat-image"
              />
            ) : (
              <span key={`i-${index}`} className={css.fileChip} data-testid="chat-image-block">
                {t("panel.chat.block.image")} · {block.name ?? block.mediaType}
              </span>
            );
          }
          return (
            <span key={`f-${index}`} className={css.fileChip} data-testid="chat-file-block">
              {t("panel.chat.block.file")} · {block.name}
            </span>
          );
        })}

        {m.error !== null && m.error !== "" && (
          <p className={css.msgError} role="alert" data-testid="chat-msg-error">
            {m.error}
          </p>
        )}

        {props.translation !== undefined && (
          <div className={css.translation} data-testid="chat-translation">
            <span className={css.translationLabel}>{t("panel.chat.translatedLabel")}</span>
            <Markdown>{props.translation}</Markdown>
          </div>
        )}
        {props.translationError !== undefined && (
          <p className={css.msgError} role="alert" data-testid="chat-translation-error">
            {t("panel.chat.message.translationFailed", { message: props.translationError })}
          </p>
        )}
      </div>

      {showActions && (
        <footer
          className={css.msgActions}
          role="group"
          aria-label={t("panel.chat.message.actionsLabel")}
        >
          {hasText && (
            <button
              type="button"
              className={css.msgAction}
              onClick={copy}
              aria-label={t("panel.chat.message.copy")}
              title={t("panel.chat.message.copy")}
              data-testid="chat-copy"
              data-copied={copied ? "true" : "false"}
            >
              <Copy size={13} />
              <span>{copied ? t("panel.chat.message.copied") : t("panel.chat.message.copy")}</span>
            </button>
          )}
          {m.role === "assistant" && props.isLastAssistant && (
            <button
              type="button"
              className={css.msgAction}
              onClick={props.onRegenerate}
              disabled={props.streaming}
              aria-label={t("panel.chat.message.regenerate")}
              title={t("panel.chat.message.regenerate")}
              data-testid="chat-regenerate"
            >
              <RotateCcw size={13} />
              <span>{t("panel.chat.message.regenerate")}</span>
            </button>
          )}
          {m.role === "user" && hasText && (
            <button
              type="button"
              className={css.msgAction}
              onClick={() => {
                props.onEdit(m);
              }}
              aria-label={t("panel.chat.message.edit")}
              title={t("panel.chat.message.edit")}
              data-testid="chat-edit"
            >
              <Pencil size={13} />
              <span>{t("panel.chat.message.edit")}</span>
            </button>
          )}
          {forkable && (
            <button
              type="button"
              className={css.msgAction}
              onClick={() => {
                props.onFork(m);
              }}
              aria-label={t("panel.chat.message.fork")}
              title={t("panel.chat.message.fork")}
              data-testid="chat-fork-message"
            >
              <GitBranch size={13} />
              <span>{t("panel.chat.message.fork")}</span>
            </button>
          )}
          {isBookmarkableMessage(m) && (
            <button
              type="button"
              className={css.msgAction}
              data-active={props.bookmarked ? "true" : "false"}
              onClick={() => {
                props.onToggleBookmark(m.id);
              }}
              aria-label={
                props.bookmarked
                  ? t("panel.chat.message.unbookmark")
                  : t("panel.chat.message.bookmark")
              }
              aria-pressed={props.bookmarked}
              title={
                props.bookmarked
                  ? t("panel.chat.message.unbookmark")
                  : t("panel.chat.message.bookmark")
              }
              data-testid="chat-bookmark"
            >
              <Bookmark size={13} />
              <span>
                {props.bookmarked
                  ? t("panel.chat.message.unbookmark")
                  : t("panel.chat.message.bookmark")}
              </span>
            </button>
          )}
          {hasText && (
            <button
              type="button"
              className={css.msgAction}
              onClick={() => {
                props.onTranslate(m);
              }}
              disabled={props.translating}
              aria-label={t("panel.chat.message.translate")}
              title={t("panel.chat.message.translate")}
              data-testid="chat-translate"
            >
              <Languages size={13} />
              <span>
                {props.translating
                  ? t("panel.chat.message.translating")
                  : t("panel.chat.message.translate")}
              </span>
            </button>
          )}
          {hasText && (
            <button
              type="button"
              className={css.msgAction}
              onClick={() => {
                props.onSpeak(m);
              }}
              disabled={props.speaking}
              aria-label={t("panel.chat.message.speak")}
              title={t("panel.chat.message.speak")}
              data-testid="chat-speak"
            >
              <Volume2 size={13} />
              <span>
                {props.speaking ? t("panel.chat.message.speaking") : t("panel.chat.message.speak")}
              </span>
            </button>
          )}
        </footer>
      )}
    </article>
  );
}

export function MessageList(props: MessageListProps): ReactNode {
  const {
    t,
    messages,
    toolCalls,
    orphanToolCalls,
    hiddenCount,
    running,
    activeId,
    convStatus,
    convError,
  } = props;

  if (convStatus === "error" && convError !== null) {
    return (
      <div className={css.messagesWrap} data-testid="chat-conv-error">
        <ErrorState
          title={t(convError.titleKey)}
          message={convError.message !== "" ? convError.message : t(convError.descKey)}
          {...(convError.code !== "" ? { code: convError.code } : {})}
          testId="chat-conv-error-state"
          actions={
            <Button
              variant="outline"
              size="sm"
              onClick={props.onRetry}
              data-testid="chat-conv-retry"
            >
              {t("panel.chat.retry")}
            </Button>
          }
        />
      </div>
    );
  }

  if (convStatus === "loading" && messages.length === 0) {
    return (
      <div className={css.messagesWrap} data-testid="chat-conv-loading">
        <LoadingState label={t("panel.chat.conv.loading")} testId="chat-conv-loading-state" />
      </div>
    );
  }

  if (activeId === null) {
    return (
      <div className={css.messagesWrap} data-testid="chat-empty">
        <EmptyState
          title={t("panel.chat.empty.title")}
          description={t("panel.chat.empty.desc")}
          testId="chat-empty-state"
        />
      </div>
    );
  }

  if (messages.length === 0 && orphanToolCalls.length === 0) {
    return (
      <div className={css.messagesWrap} data-testid="chat-empty-messages">
        <EmptyState title={t("panel.chat.empty.noMessages")} testId="chat-empty-messages-state" />
      </div>
    );
  }

  const lastAssistant = lastAssistantIndex(messages);
  const anyStreaming = messages.some((m) => m.streaming);

  return (
    <div className={css.messagesWrap}>
      <div className={css.messages} data-testid="chat-messages" role="log" aria-live="polite">
        {hiddenCount > 0 && (
          <p className={css.hiddenNote} data-testid="chat-hidden-count">
            {t("panel.chat.contextHidden", { count: hiddenCount })}
          </p>
        )}
        {props.highlightQuery !== "" && (
          <div className={css.highlightBar} data-testid="chat-highlight-bar">
            <span>
              {t("panel.chat.search.highlight", {
                query: props.highlightQuery,
                count: props.matchCount,
              })}
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={props.onClearHighlight}
              data-testid="chat-highlight-clear"
            >
              {t("panel.chat.search.clearHighlight")}
            </Button>
          </div>
        )}
        {messages.map((m, index) => (
          <MessageItem
            key={m.id}
            t={t}
            message={m}
            toolCalls={toolCalls}
            isLastAssistant={index === lastAssistant}
            streaming={m.streaming}
            bookmarked={props.bookmarks.includes(m.id)}
            translating={props.translatingId === m.id}
            translation={props.translations[m.id]}
            translationError={props.translationErrors[m.id]}
            speaking={props.speakingId === m.id}
            highlightQuery={props.highlightQuery}
            onCopy={props.onCopy}
            onRegenerate={props.onRegenerate}
            onEdit={props.onEdit}
            onFork={props.onFork}
            onToggleBookmark={props.onToggleBookmark}
            onTranslate={props.onTranslate}
            onSpeak={props.onSpeak}
          />
        ))}
        {orphanToolCalls.map((tc) => (
          <div key={`orphan-${tc.id}`} className={css.msg} data-role="tool">
            <ToolCallCard
              name={tc.name}
              status={TOOL_STATUS[tc.status]}
              testId="chat-tool-call"
              {...(toolCallTitle(tc.name, tc.arguments) !== undefined
                ? { title: toolCallTitle(tc.name, tc.arguments) ?? "" }
                : {})}
              args={toolCallArgsView(tc.arguments)}
              {...(tc.result !== null ? { result: tc.result } : {})}
              {...(tc.error !== null ? { error: tc.error } : {})}
              {...(tc.durationMs !== null ? { durationMs: tc.durationMs } : {})}
            />
          </div>
        ))}
        {running && !anyStreaming && (
          <p className={css.runningIndicator} data-testid="chat-running-indicator" role="status">
            {t("panel.chat.streaming")}
          </p>
        )}
      </div>
    </div>
  );
}

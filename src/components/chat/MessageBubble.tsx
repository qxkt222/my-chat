import { useState, useCallback, memo, lazy, Suspense, useMemo } from "react";
import type { Message } from "@/types";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useT } from "@/lib/i18n";
import { applyRegexRules } from "@/lib/regex-format";
import { errorTitleKey, errorHintKey } from "@/lib/tauri";
import { countTokens, formatTokens } from "@/lib/token-counter";
import { StreamCursor } from "./StreamCursor";
import { MessageActions } from "./MessageActions";

// markdown 栈（react-markdown + rehype-highlight ~600KB）懒加载：
// 首屏/启动不加载，第一条 AI 回复完成时才拉取；流式期间走纯文本。
const MessageRenderer = lazy(() => import("./MessageRenderer"));

interface Props {
  message: Message;
  /** Callback to quote this message into the input (Chatbox Message Quoting) */
  onQuote?: ((msg: Message) => void) | undefined;
  /** Callback to fork the conversation at this message (话题分叉) */
  onFork?: ((msg: Message) => void) | undefined;
  /** 该消息正在流式（打字机阶段走纯文本，零 markdown 解析） */
  streaming?: boolean | undefined;
  /** 角色扮演:assistant 显示的角色名与头像(src) */
  rpCharName?: string | undefined;
  rpCharAvatar?: string | null | undefined;
  /** 角色扮演:user 显示的 Persona 名与头像 */
  rpUserName?: string | undefined;
  rpUserAvatar?: string | null | undefined;
  /** 酒馆内置翻译:点击翻译该消息(译文存 message.translation 渲染) */
  onTranslate?: ((msg: Message) => void) | undefined;
  /** 该消息正在翻译中(按钮 loading 态) */
  translating?: boolean | undefined;
  /** Swipe 滑卡:◀/▶ 切换回复版本 */
  onSwipe?: ((msg: Message, dir: -1 | 1) => void) | undefined;
  /** 消息书签:切换单条消息书签状态(长会话快速跳回) */
  onToggleBookmark?: ((msg: Message) => void) | undefined;
  /** 多模型对比分歧标注:同一问题各模型回答的一致性(流式结束后计算) */
  compareBadge?: "consensus" | "conflict" | null | undefined;
  /** 请求失败重试(错误命名化:限流/超时提供重试按钮) */
  onRetry?: ((msg: Message) => void) | undefined;
  /** 消息编辑:点击弹出编辑框,改后落盘(酒馆/工作共用) */
  onEdit?: ((msg: Message) => void) | undefined;
  /** 删除单条消息（调用方负责确认） */
  onDelete?: ((msg: Message) => void) | undefined;
  /** 继续生成(酒馆 Continue):以上一条回复结尾为前缀续写 */
  onContinue?: ((msg: Message) => void) | undefined;
}

/**
 * 消息气泡。memo 是流式性能的关键：流式时只有正在流式的那条消息 content 变化，
 * 其余历史消息 props 引用不变 → 不重渲染（不再重复跑 markdown 解析）。
 * 注意：onQuote/onFork 必须是稳定引用（useCallback），否则 memo 失效。
 */
export const MessageBubble = memo(function MessageBubble({
  message,
  onQuote,
  onFork,
  streaming,
  rpCharName,
  rpCharAvatar,
  rpUserName,
  rpUserAvatar,
  onTranslate,
  translating,
  onSwipe,
  onToggleBookmark,
  compareBadge,
  onRetry,
  onEdit,
  onDelete,
  onContinue,
}: Props) {
  const t = useT();
  const isUser = message.role === "user";
  const isSystem = message.role === "system";
  const [copied, setCopied] = useState(false);

  // Swipe:显示当前版本内容(variants[variantIndex] ?? content)
  const variants = message.variants || [];
  const variantIndex = message.variantIndex ?? 0;
  const rawContent =
    variants.length > 0 ? (variants[variantIndex] ?? message.content) : message.content;
  const swipeCount = variants.length > 0 ? variants.length : 1;
  // Regex 后处理(渲染前;memo 内 useMemo 缓存,流式/历史均生效)
  const regexRules = useSettingsStore((s) => s.regexRules);
  const displayContent = useMemo(
    () => applyRegexRules(rawContent, regexRules),
    [rawContent, regexRules]
  );

  // 错误命名化：kind → i18n key（tauri.ts 保持纯函数，文案在渲染层按 locale 取）
  const errorTitle = message.errorKind
    ? t(errorTitleKey(message.errorKind))
    : t("chat.requestFailed");
  const errorHint = message.errorKind ? errorHintKey(message.errorKind) : null;

  // 角色扮演显示名:assistant 优先角色名,user 优先 Persona 名;否则回退模型名/You
  const displayName = isUser ? rpUserName || "You" : rpCharName || message.model || "AI";
  const displayAvatar = isUser ? rpUserAvatar : rpCharAvatar;

  // 复制当前版本(variants 为真源,与气泡显示保持一致;T-025)
  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(rawContent).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }, [rawContent]);

  if (isSystem) {
    return (
      <div className="flex justify-center">
        <div className="px-3 py-1 bg-muted text-muted-foreground text-xs rounded-full max-w-lg truncate">
          {message.content}
        </div>
      </div>
    );
  }

  return (
    <div
      className={`group relative flex ${isUser ? "justify-end" : "justify-start"} animate-fade-in`}
      // 右键不再依赖 WebView 原生菜单（返回/刷新/另存为）；操作条常驻气泡内，
      // 这里只需拦下原生菜单，避免 1024×768 下右键弹出系统菜单抢走交互。
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        data-testid="message-bubble"
        className={`max-w-[85%] min-w-0 rounded-lg px-4 py-2.5 ${
          isUser
            ? "bg-primary text-primary-foreground"
            : "bg-card border border-border text-foreground"
        }`}
      >
        {isUser ? (
          <div className="text-sm">
            <div className="flex items-center justify-end gap-1.5 mb-1">
              {displayAvatar && (
                <img
                  src={displayAvatar}
                  alt={displayName}
                  className="w-4 h-4 rounded-full object-cover"
                />
              )}
              <span className="text-[10px] text-primary-foreground/70 font-medium">
                {displayName}
              </span>
            </div>
            <p className="text-sm whitespace-pre-wrap break-words">{message.content}</p>
          </div>
        ) : (
          <div className="text-sm">
            <div className="flex items-center gap-1.5 mb-1">
              {displayAvatar && (
                <img
                  src={displayAvatar}
                  alt={displayName}
                  className="w-4 h-4 rounded-full object-cover"
                />
              )}
              <div
                className="text-[10px] text-primary mb-1 font-medium truncate"
                title={displayName}
              >
                {displayName}
              </div>
              {/* 多模型对比分歧标注:同一问题各模型回答一致/分歧(流式结束才显示) */}
              {compareBadge && (
                <span
                  className={`ml-1 px-1.5 py-px rounded text-[9px] font-medium ${
                    compareBadge === "conflict"
                      ? "bg-amber-500/15 text-amber-500"
                      : "bg-emerald-500/15 text-emerald-500"
                  }`}
                  title={
                    compareBadge === "conflict"
                      ? t("chat.compareConflict")
                      : t("chat.compareConsensus")
                  }
                >
                  {compareBadge === "conflict"
                    ? t("chat.compareConflict")
                    : t("chat.compareConsensus")}
                </span>
              )}
            </div>
            {message.reasoning && <ReasoningBlock reasoning={message.reasoning} />}
            {/* 深优化：流式中纯文本（零 markdown 解析），完成后才切 markdown 渲染 */}
            {streaming ? (
              <div className="whitespace-pre-wrap break-words">
                {displayContent}
                <StreamCursor active />
              </div>
            ) : (
              <Suspense
                fallback={<div className="whitespace-pre-wrap break-words">{displayContent}</div>}
              >
                <MessageRenderer content={displayContent} />
              </Suspense>
            )}
            {/* 酒馆内置翻译:译文(独立于原文) */}
            {message.translation && !streaming && (
              <div className="mt-2 pl-2.5 border-l-2 border-primary/40 text-[13px] text-foreground/90 whitespace-pre-wrap break-words">
                <div className="text-[10px] text-primary mb-0.5">{t("chat.translation")}</div>
                {message.translation}
              </div>
            )}
            {/* F4 + 错误命名化: 请求错误独立横幅——按 kind 差异化标题/提示,失败不污染正文 */}
            {message.error && !streaming && (
              <div className="mt-2 px-3 py-2 rounded-md border border-destructive/30 bg-destructive/5 text-destructive text-xs whitespace-pre-wrap break-words">
                <span className="font-medium block mb-0.5">{errorTitle}</span>
                <span className="text-destructive/90">{message.error}</span>
                {errorHint && (
                  <span className="block mt-1 text-destructive/70">💡 {t(errorHint)}</span>
                )}
                {(message.errorKind === "timeout" || message.errorKind === "rate_limit") &&
                  onRetry && (
                    <button
                      onClick={() => onRetry(message)}
                      className="mt-1.5 px-2 py-0.5 rounded border border-destructive/40 text-destructive hover:bg-destructive/10 text-[11px]"
                    >
                      {t("chat.retry")}
                    </button>
                  )}
              </div>
            )}
          </div>
        )}
        <div
          className={`mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[10px] ${
            isUser ? "text-primary-foreground/60" : "text-muted-foreground"
          }`}
        >
          <span className="whitespace-nowrap">
            {formatTime(message.timestamp)}
            {/* 每消息 token 计数(酒馆 message_token_count_enabled 对齐;流式时不显示) */}
            {!streaming && (
              <span className="ml-1.5 opacity-70">
                · {formatTokens(countTokens(displayContent))}
              </span>
            )}
          </span>
          {/* variants 是版本展示真源:content 暂时为空(流式占位/取消遗留)时,
              只要当前版本有内容,操作栏就必须可用(T-026)。
              操作栏在气泡内部底部一行,flex-wrap 保证窄屏也完整可见。 */}
          {(rawContent || message.content) && (
            <MessageActions
              className="ml-auto"
              message={message}
              isUser={isUser}
              streaming={streaming}
              copied={copied}
              variantIndex={variantIndex}
              swipeCount={swipeCount}
              onCopy={handleCopy}
              onQuote={onQuote}
              onFork={onFork}
              onTranslate={onTranslate}
              translating={translating}
              onSwipe={onSwipe}
              onToggleBookmark={onToggleBookmark}
              onRetry={onRetry}
              onEdit={onEdit}
              onDelete={onDelete}
              onContinue={onContinue}
            />
          )}
        </div>
      </div>
    </div>
  );
});

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

/** Collapsible "thinking" block for reasoning models (DeepSeek v4 etc.) */
function ReasoningBlock({ reasoning }: { reasoning: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-2 text-xs rounded-md border border-border bg-muted/50 overflow-hidden">
      <button
        onClick={() => setOpen(!open)}
        className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-muted-foreground hover:text-foreground transition-colors"
      >
        <span className={`inline-block transition-transform ${open ? "rotate-90" : ""}`}>▸</span>
        <span className="font-medium">{t("chat.thinkingProcess")}</span>
        <span className="text-[10px] opacity-60 ml-auto">
          {t("chat.thinkingChars", { n: reasoning.length })}
        </span>
      </button>
      {open && (
        <div className="px-3 py-2 text-[11px] leading-relaxed text-muted-foreground whitespace-pre-wrap border-t border-border max-h-64 overflow-y-auto">
          {reasoning}
        </div>
      )}
    </div>
  );
}

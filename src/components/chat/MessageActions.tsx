// components/chat/MessageActions.tsx — 气泡内消息操作条
//
// 旧实现把操作条 absolute 到气泡外侧（translate-x-full），1024×768 下会被
// 窗口右缘裁切，用户消息更是被推到左缘之外。这里把操作条做成气泡内部的一行，
// 跟随气泡宽度自然换行（flex-wrap），因此永远不可能越出可视区。
// 颜色全部走 token，不写字面色值（primary-foreground / muted / destructive / success）。

import {
  Copy,
  Check,
  RefreshCw,
  MessageSquareQuote,
  GitFork,
  Languages,
  Bookmark,
  Pencil,
  Play,
  Trash2,
} from "lucide-react";
import type { Message } from "@/types";
import { useT } from "@/lib/i18n";

export interface MessageActionsProps {
  message: Message;
  isUser: boolean;
  /** 该消息正在流式：删除/重新生成等会破坏流式的操作不展示 */
  streaming?: boolean | undefined;
  /** 已复制反馈（1.5s 内显示对勾） */
  copied: boolean;
  variantIndex: number;
  swipeCount: number;
  onCopy: () => void;
  onQuote?: ((msg: Message) => void) | undefined;
  onFork?: ((msg: Message) => void) | undefined;
  onTranslate?: ((msg: Message) => void) | undefined;
  translating?: boolean | undefined;
  onSwipe?: ((msg: Message, dir: -1 | 1) => void) | undefined;
  onToggleBookmark?: ((msg: Message) => void) | undefined;
  onRetry?: ((msg: Message) => void) | undefined;
  onEdit?: ((msg: Message) => void) | undefined;
  onDelete?: ((msg: Message) => void) | undefined;
  onContinue?: ((msg: Message) => void) | undefined;
  className?: string | undefined;
}

/** 操作条：气泡底部一行，可换行；助手/用户两种底色各用一套 token 配色。 */
export function MessageActions({
  message,
  isUser,
  streaming,
  copied,
  variantIndex,
  swipeCount,
  onCopy,
  onQuote,
  onFork,
  onTranslate,
  translating,
  onSwipe,
  onToggleBookmark,
  onRetry,
  onEdit,
  onDelete,
  onContinue,
  className,
}: MessageActionsProps) {
  const t = useT();

  // 用户气泡是 bg-primary，图标必须用 primary-foreground 才可读；
  // 助手气泡是 bg-card，沿用 muted-foreground → foreground 的常规层级。
  const idle = isUser
    ? "text-primary-foreground/70 hover:bg-primary-foreground/15 hover:text-primary-foreground"
    : "text-muted-foreground hover:bg-muted hover:text-foreground";
  const danger = isUser
    ? "text-primary-foreground/70 hover:bg-primary-foreground/15 hover:text-primary-foreground"
    : "text-muted-foreground hover:bg-destructive/10 hover:text-destructive";
  const button = `shrink-0 p-1 rounded transition-colors ${idle}`;

  return (
    <div
      data-testid="message-actions"
      className={`flex flex-wrap items-center gap-0.5 ${className ?? ""}`}
    >
      <button type="button" onClick={onCopy} title={t("chat.copy")} className={button}>
        {copied ? (
          <Check className={`w-3 h-3 ${isUser ? "text-primary-foreground" : "text-success"}`} />
        ) : (
          <Copy className="w-3 h-3" />
        )}
      </button>

      {/* Swipe 滑卡：◀ 版本计数 ▶（酒馆招牌；右到头可再生成新版本） */}
      {onSwipe && !isUser && (
        <span className="flex shrink-0 items-center gap-0.5 px-1 text-[10px] text-muted-foreground select-none">
          <button
            type="button"
            onClick={() => onSwipe(message, -1)}
            title={t("chat.swipePrev")}
            className="p-0.5 rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            ◀
          </button>
          <span className="min-w-[24px] text-center">
            {variantIndex + 1}/{swipeCount}
          </span>
          <button
            type="button"
            onClick={() => onSwipe(message, 1)}
            title={t("chat.swipeNext")}
            className="p-0.5 rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            ▶
          </button>
        </span>
      )}

      {onEdit && (
        <button
          type="button"
          onClick={() => onEdit(message)}
          title={isUser ? "编辑并重发" : t("chat.edit")}
          className={button}
        >
          <Pencil className="w-3 h-3" />
        </button>
      )}

      {onDelete && !streaming && (
        <button
          type="button"
          onClick={() => onDelete(message)}
          title="删除消息"
          className={`shrink-0 p-1 rounded transition-colors ${danger}`}
        >
          <Trash2 className="w-3 h-3" />
        </button>
      )}

      {onTranslate && !isUser && (
        <button
          type="button"
          onClick={() => onTranslate(message)}
          title={t("chat.translate")}
          className={button}
        >
          {translating ? (
            <span className="inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin" />
          ) : (
            <Languages className="w-3 h-3" />
          )}
        </button>
      )}

      {onQuote && (
        <button
          type="button"
          onClick={() => onQuote(message)}
          title={t("chat.quote")}
          className={button}
        >
          <MessageSquareQuote className="w-3 h-3" />
        </button>
      )}

      {onToggleBookmark && (
        <button
          type="button"
          onClick={() => onToggleBookmark(message)}
          title={t("chat.bookmark")}
          className={`shrink-0 p-1 rounded transition-colors ${
            message.bookmarked ? (isUser ? "text-primary-foreground" : "text-primary") : idle
          }`}
        >
          <Bookmark className="w-3 h-3" fill={message.bookmarked ? "currentColor" : "none"} />
        </button>
      )}

      {onFork && (
        <button
          type="button"
          onClick={() => onFork(message)}
          title={t("chat.fork")}
          className={button}
        >
          <GitFork className="w-3 h-3" />
        </button>
      )}

      {!isUser && onRetry && (
        <button
          type="button"
          onClick={() => onRetry(message)}
          title={t("chat.regenerate")}
          className={button}
        >
          <RefreshCw className="w-3 h-3" />
        </button>
      )}

      {!isUser && onContinue && (
        <button
          type="button"
          onClick={() => onContinue(message)}
          title={t("chat.continue")}
          className={button}
        >
          <Play className="w-3 h-3" />
        </button>
      )}
    </div>
  );
}

// panels/chat/ContextMeter.tsx — 上下文用量条（tokenMeter 投影：contextPressure + tokenUsage）。
// 纯展示：数据来自 useChat 的 computeContextUsage；窗口未知时只显示已用 token 数，不画百分比。
import type { ReactNode } from "react";
import { formatTokens } from "@/lib/token-counter";
import type { ContextUsage } from "./types";
import { usageTone } from "./conversation";
import type { ChatT } from "./i18n";
import css from "./chat.module.css";

export interface ContextMeterProps {
  usage: ContextUsage;
  t: ChatT;
}

export function ContextMeter({ usage, t }: ContextMeterProps): ReactNode {
  const tone = usageTone(usage.percent);
  const width = usage.percent === null ? 0 : Math.max(0, Math.min(100, usage.percent));
  const text =
    usage.contextWindow !== null && usage.usedTokens !== null
      ? t("panel.chat.usage.used", {
          used: formatTokens(usage.usedTokens),
          total: formatTokens(usage.contextWindow),
        })
      : usage.usedTokens !== null
        ? t("panel.chat.usage.noWindow", { used: formatTokens(usage.usedTokens) })
        : t("panel.chat.usage.tokens", { total: formatTokens(usage.totalTokens) });
  return (
    <div
      className={css.usage}
      data-testid="chat-context-meter"
      data-tone={tone}
      role="group"
      aria-label={t("panel.chat.usage.label")}
      title={t("panel.chat.usage.detail", {
        input: formatTokens(usage.usage.inputTokens),
        output: formatTokens(usage.usage.outputTokens),
        cacheRead: formatTokens(usage.usage.cacheReadTokens),
        cacheWrite: formatTokens(usage.usage.cacheWriteTokens),
      })}
    >
      <span className={css.usageLabel}>{t("panel.chat.usage.label")}</span>
      <span className={css.usageTrack} aria-hidden="true">
        <span className={css.usageFill} data-tone={tone} style={{ width: `${width}%` }} />
      </span>
      <span className={css.usageText} data-testid="chat-context-usage-text">
        {text}
      </span>
      {usage.percent !== null && (
        <span className={css.usagePercent} data-testid="chat-context-percent">
          {t("panel.chat.usage.percent", { percent: usage.percent })}
        </span>
      )}
    </div>
  );
}

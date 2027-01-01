/* Ported from @deepseek-ai/dsh-client-ui-primitives@0.4.0-rc.2 (MIT, Copyright (c) 2026 DeepSeek) — see src/ui/primitives/LICENSE.
 * Local changes: import specifiers without .ts/.tsx extensions; otherwise verbatim. */
/** Shared user-message background, typography, and content inset. */
import type { ComponentPropsWithoutRef } from "react";
import clsx from "clsx";
import css from "./UserMessageBubble.module.css";

/** Native div attributes for user-authored message content. */
export type UserMessageBubbleProps = ComponentPropsWithoutRef<"div">;

/**
 * Render user-style message content without row placement or actions.
 * @param props - Native div attributes and the caller-owned content.
 * @returns A theme-aware message surface that wraps its content.
 */
export function UserMessageBubble({ className, ...props }: UserMessageBubbleProps) {
  return <div {...props} className={clsx(css.bubble, className)} />;
}

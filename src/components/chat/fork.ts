// components/chat/fork.ts — 会话分叉的纯逻辑（从 ChatView 抽出，便于单测）。
//
// 语义：从目标消息处分叉 = 复制「该消息及其之前的全部消息」到新会话。
// 包含目标消息是有意的：用户点的是某条回复，新会话里应当能看到这条回复，
// 再继续追问；不包含会让分叉点看起来凭空少了一条。

import type { Message } from "@/types";

/** 返回分叉切片；消息不存在时返回 null（调用方忽略）。 */
export function forkSlice(messages: Message[], msgId: string): Message[] | null {
  const idx = messages.findIndex((m) => m.id === msgId);
  if (idx < 0) return null;
  return messages.slice(0, idx + 1);
}

/** 新会话标题：原标题 + 分叉标记（不叠加，重复分叉也不会出现多重后缀）。 */
export function forkTitle(title: string): string {
  const base = title.replace(/（分叉）$/u, "");
  return `${base}（分叉）`;
}

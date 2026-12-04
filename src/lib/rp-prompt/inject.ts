// lib/rp-prompt/inject.ts — 深度提示词 / 作者注注入

import type { Message } from "@/types";

/**
 * V3 扩展:把深度提示词注入已组装的 API messages。
 * 语义(酒馆 Depth Prompt):messages[0] 是 system(stable),第 depth 条历史消息后
 * 插入该提示;对话未到深度(historyLen < depth)时不激活。注入位置固定、文本恒定,
 * 注入点之前的全部内容跨轮不变 → 不破坏三段式缓存前缀。
 */
export function injectDepthPrompt(
  messages: Pick<Message, "role" | "content">[],
  depthPrompt: { depth: number; prompt: string } | undefined,
  historyLen: number
): Pick<Message, "role" | "content">[] {
  if (!depthPrompt || !depthPrompt.prompt.trim()) return messages;
  if (historyLen < depthPrompt.depth) return messages;
  const at = Math.min(1 + depthPrompt.depth, messages.length);
  return [
    ...messages.slice(0, at),
    { role: "system", content: `【深度提示词】\n${depthPrompt.prompt.trim()}` },
    ...messages.slice(at),
  ];
}

/** Author's Note 注入配置(酒馆 note 扩展的简化四维) */
export interface AuthorNoteConfig {
  text: string;
  /** 插入深度:聊天内模式在第 N 条消息后插入;prompt 模式忽略 */
  depth?: number | undefined;
  /** 插入位置:"in_chat"= 聊天内(靠消息)/ "prompt"= prompt 尾部(默认) */
  position?: "in_chat" | "prompt" | undefined;
  /** 消息角色:system(默认)/ user / assistant */
  role?: "system" | "user" | "assistant" | undefined;
}

/**
 * Author's Note 注入(酒馆 note 扩展对齐):按 depth/position/role 把作者注插入 messages。
 * - position="prompt"(默认):插入到 user 最后一条之前(system 角色),即 prompt 尾部。
 * - position="in_chat":在历史第 depth 条消息之后插入(对齐酒馆 note_depth)。
 * - role:决定插入消息的角色。
 * 返回新数组(不修改原数组)。
 */
export function injectAuthorNote(
  messages: Pick<Message, "role" | "content">[],
  note: AuthorNoteConfig | undefined
): Pick<Message, "role" | "content">[] {
  if (!note || !note.text?.trim()) return messages;
  const text = note.text.trim();
  const role = note.role || "system";
  const content = role === "system" ? `【作者注】\n${text}` : text;
  const base = { role, content } as const;

  if (note.position === "in_chat") {
    // 聊天内:在第 depth 条消息后插入(缺省 4);越界则插末尾
    const depth = Math.max(0, note.depth ?? 4);
    const at = Math.min(1 + depth, messages.length);
    return [...messages.slice(0, at), base, ...messages.slice(at)];
  }
  // prompt 模式:插在最后一条 user 之前(prompt 尾部)
  const lastUser = messages.map((m) => m.role).lastIndexOf("user");
  const at = lastUser >= 0 ? lastUser : messages.length;
  return [...messages.slice(0, at), base, ...messages.slice(at)];
}

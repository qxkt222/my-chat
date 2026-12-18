// stores/useChatStore/new-chat-shortcut.ts — 全局 Ctrl/Cmd+N「新建对话」。
//
// 旧实现只调 create()，不切面板：在团队/翻译/绘图/设置面板按 Ctrl+N，
// 会话虽然建出来了，用户却仍停在原面板，看不到新对话。
//
// 这里注册在捕获阶段并 stopImmediatePropagation：
//   · 先把导航切到 chat，再建会话；
//   · 同时阻断旧壳 App.tsx 里同名 Ctrl+N（只 create 不导航）——
//     两个监听器都活着时不会出现「一次按键建两个会话」。
// 监听器在 useChatStore 模块加载时装上（App 启动必经），因此任意面板都生效。

import { useNavStore } from "@/router/useNavStore";
import { useConversationStore } from "../useConversationStore";

let installed = false;

function handleKeyDown(e: KeyboardEvent): void {
  const ctrl = e.ctrlKey || e.metaKey;
  if (!ctrl || e.shiftKey || e.altKey) return;
  if (e.key.toLowerCase() !== "n") return;
  e.preventDefault();
  e.stopImmediatePropagation();
  useNavStore.getState().navigate("chat");
  void useConversationStore.getState().create();
}

export function installNewChatShortcut(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("keydown", handleKeyDown, true);
}

/** 仅供测试复位；生产代码不调用。 */
export function uninstallNewChatShortcut(): void {
  if (!installed || typeof window === "undefined") return;
  window.removeEventListener("keydown", handleKeyDown, true);
  installed = false;
}

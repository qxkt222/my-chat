// @vitest-environment jsdom
//
// stores/new-chat-shortcut.test.ts — Ctrl/Cmd+N 必须「切到 chat + 新建」。
//
// 旧实现只 create() 不导航：在团队/翻译/绘图/设置面板按下后，新会话建出来了，
// 用户仍停在原面板。这里钉住两件事：先导航到 chat，再创建；其他组合键不误触。

import { describe, it, expect, vi, beforeEach } from "vitest";
import { installNewChatShortcut } from "./useChatStore/new-chat-shortcut";
import { useConversationStore } from "./useConversationStore";
import { useNavStore } from "@/router/useNavStore";

function press(init: KeyboardEventInit): void {
  window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
}

function installSpies() {
  const create = vi.fn(() => Promise.resolve({ id: "new-conv" }));
  const navigate = vi.fn();
  useConversationStore.setState({ create } as never);
  useNavStore.setState({ navigate } as never);
  return { create, navigate };
}

beforeEach(() => {
  // 幂等；模块加载时 App 的 store 链已装过一次
  installNewChatShortcut();
  vi.clearAllMocks();
});

describe("Ctrl/Cmd+N", () => {
  it("任意面板下：先导航到 chat，再新建会话", () => {
    const { create, navigate } = installSpies();

    press({ key: "n", ctrlKey: true });

    expect(navigate).toHaveBeenCalledWith("chat");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("metaKey（macOS）同样生效", () => {
    const { create, navigate } = installSpies();

    press({ key: "N", metaKey: true });

    expect(navigate).toHaveBeenCalledWith("chat");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+Shift+N / Ctrl+Alt+N / 裸 n 不触发", () => {
    const { create, navigate } = installSpies();

    press({ key: "n", ctrlKey: true, shiftKey: true });
    press({ key: "n", ctrlKey: true, altKey: true });
    press({ key: "n" });

    expect(navigate).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});

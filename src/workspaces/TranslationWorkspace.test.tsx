// @vitest-environment jsdom
//
// workspaces/TranslationWorkspace.test.tsx — 翻译工作区
//
// 契约：
//   1. 走设置里的翻译引擎（translateText），不再直接 streamChat；
//   2. 引擎选择来自 useTranslateStore，切换后界面同步；
//   3. 双栏结果支持复制 / 替换 / 追加；
//   4. 卸载再挂载不丢输入与译文。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

const H = vi.hoisted(() => {
  function mk(initial: Record<string, unknown>) {
    const box: {
      state: Record<string, unknown>;
      subs: Set<() => void>;
      set: (patch: Record<string, unknown>) => void;
    } = {
      state: initial,
      subs: new Set(),
      set(patch) {
        box.state = { ...box.state, ...patch };
        for (const f of box.subs) f();
      },
    };
    return box;
  }
  return {
    mk,
    translate: vi.fn(async (_text: string, _lang: string) => "Hello"),
    engineBox: mk({ engine: "google", load: vi.fn(async () => {}) }),
    settingsBox: mk({ models: [], activeModel: "" }),
  };
});

vi.mock("@/lib/translate", () => ({
  TARGET_LANGS: ["中文", "English", "日本語"],
  translateText: H.translate,
}));
vi.mock("@/lib/tauri", () => ({
  streamChat: vi.fn(),
  cancelChat: vi.fn(),
}));
vi.mock("@/lib/i18n", () => ({ useT: () => (key: string) => key }));

vi.mock("@/stores/useSettingsStore", async () => {
  const { useSyncExternalStore } = await import("react");
  const box = H.settingsBox;
  const useStore = (sel?: (s: Record<string, unknown>) => unknown) =>
    useSyncExternalStore(
      (cb) => {
        box.subs.add(cb);
        return () => box.subs.delete(cb);
      },
      () => (sel ? sel(box.state) : box.state)
    );
  return { useSettingsStore: Object.assign(useStore, { getState: () => box.state }) };
});

vi.mock("@/stores/useTranslateStore", async () => {
  const { useSyncExternalStore } = await import("react");
  const box = H.engineBox;
  const useStore = (sel?: (s: Record<string, unknown>) => unknown) =>
    useSyncExternalStore(
      (cb) => {
        box.subs.add(cb);
        return () => box.subs.delete(cb);
      },
      () => (sel ? sel(box.state) : box.state)
    );
  return { useTranslateStore: Object.assign(useStore, { getState: () => box.state }) };
});

import { TranslationWorkspace } from "./TranslationWorkspace";

function srcBox(): HTMLTextAreaElement {
  return screen.getByPlaceholderText("trans.srcPlaceholder") as HTMLTextAreaElement;
}
function outBox(): HTMLTextAreaElement {
  return screen.getByPlaceholderText("trans.outPlaceholder") as HTMLTextAreaElement;
}
function translateButton(): HTMLButtonElement {
  return screen.getByRole("button", { name: /trans.button/ }) as HTMLButtonElement;
}

beforeEach(() => {
  H.translate.mockReset();
  H.translate.mockResolvedValue("Hello");
  H.engineBox.set({ engine: "google", load: vi.fn(async () => {}) });
  H.settingsBox.set({ models: [], activeModel: "" });
});

afterEach(() => cleanup());

describe("TranslationWorkspace 引擎", () => {
  it("引擎来自设置并用 translateText 翻译", async () => {
    render(<TranslationWorkspace />);

    expect(screen.getByText("Google 翻译")).toBeTruthy();
    fireEvent.change(srcBox(), { target: { value: "你好" } });
    fireEvent.click(translateButton());

    await waitFor(() => expect(H.translate).toHaveBeenCalledWith("你好", "中文"));
    await waitFor(() => expect(outBox().value).toBe("Hello"));
  });

  it("切换设置里的引擎后界面同步显示", async () => {
    render(<TranslationWorkspace />);
    H.engineBox.set({ engine: "deepl", load: vi.fn(async () => {}) });
    expect(await screen.findByText("DeepL")).toBeTruthy();
  });

  it("选择目标语言后按该语言翻译", async () => {
    render(<TranslationWorkspace />);
    fireEvent.change(screen.getByLabelText("目标语言"), { target: { value: "日本語" } });
    fireEvent.change(srcBox(), { target: { value: "hi" } });
    fireEvent.click(translateButton());
    await waitFor(() => expect(H.translate).toHaveBeenCalledWith("hi", "日本語"));
  });
});

describe("TranslationWorkspace 双栏动作", () => {
  it("替换原文把译文写回源栏", async () => {
    render(<TranslationWorkspace />);
    fireEvent.change(srcBox(), { target: { value: "你好" } });
    fireEvent.click(translateButton());
    await waitFor(() => expect(outBox().value).toBe("Hello"));

    fireEvent.click(screen.getByText("替换原文"));
    expect(srcBox().value).toBe("Hello");
  });

  it("追加到原文保留原文并在其后追加译文", async () => {
    render(<TranslationWorkspace />);
    fireEvent.change(srcBox(), { target: { value: "你好" } });
    fireEvent.click(translateButton());
    await waitFor(() => expect(outBox().value).toBe("Hello"));

    fireEvent.click(screen.getByText("追加到原文"));
    expect(srcBox().value).toBe("你好\nHello");
  });

  it("卸载再挂载后源文本与译文仍在", async () => {
    const first = render(<TranslationWorkspace />);
    fireEvent.change(srcBox(), { target: { value: "你好" } });
    fireEvent.click(translateButton());
    await waitFor(() => expect(outBox().value).toBe("Hello"));
    first.unmount();

    render(<TranslationWorkspace />);
    expect(srcBox().value).toBe("你好");
    expect(outBox().value).toBe("Hello");
  });
});

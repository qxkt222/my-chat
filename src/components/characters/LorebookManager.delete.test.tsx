// @vitest-environment jsdom
//
// 世界书条目删除必须确认：取消时不落盘，确认后才调用 saveGlobalLorebook。
// 覆盖「所有删除加 askConfirm」这条验收线。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import type { LoreEntry } from "@/types";

const state = vi.hoisted(() => ({
  saveGlobalLorebook: vi.fn(async () => {}),
  saveLorebook: vi.fn(async () => {}),
  book: { name: "测试书", entries: [] as unknown[] },
}));

const dialog = vi.hoisted(() => ({ askConfirm: vi.fn(async () => true) }));

vi.mock("@/stores/useCharacterStore", () => ({
  useCharacterStore: () => ({
    globalLorebook: state.book,
    lorebooks: {},
    enabledLorebookIds: [],
    loaded: true,
    getActivePersona: () => null,
    saveGlobalLorebook: state.saveGlobalLorebook,
    saveLorebook: state.saveLorebook,
    toggleLorebookEnabled: vi.fn(),
    savePersona: vi.fn(),
    removeLorebook: vi.fn(),
    importLorebook: vi.fn(),
  }),
}));

vi.mock("@/lib/tauri", () => ({
  pickFile: vi.fn(async () => null),
  readFile: vi.fn(async () => ""),
}));
vi.mock("@/lib/character-card", () => ({ parseCharacterJson: vi.fn(() => null) }));
vi.mock("@/components/ui/Toast", () => ({ showToast: vi.fn() }));
vi.mock("@/lib/i18n", () => ({ useT: () => (key: string) => key }));
vi.mock("@/components/ui/ConfirmDialog", () => ({ askConfirm: dialog.askConfirm }));

import { LorebookManager } from "./LorebookManager";

function makeEntry(over: Partial<LoreEntry> = {}): LoreEntry {
  return {
    keys: ["王都"],
    content: "待删条目",
    constant: false,
    insertion_order: 0,
    enabled: true,
    ...over,
  };
}

beforeEach(() => {
  state.book.entries = [makeEntry()];
  dialog.askConfirm.mockReset();
  dialog.askConfirm.mockResolvedValue(true);
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe("LorebookManager 删除确认", () => {
  it("取消确认时不写回 store", async () => {
    dialog.askConfirm.mockResolvedValue(false);
    render(<LorebookManager />);

    const row = screen.getByText("待删条目").closest("div.items-start") as HTMLElement;
    const buttons = within(row).getAllByRole("button");
    fireEvent.click(buttons[1] as HTMLElement);

    await waitFor(() => expect(dialog.askConfirm).toHaveBeenCalledTimes(1));
    expect(state.saveGlobalLorebook).not.toHaveBeenCalled();
  });

  it("确认后删除条目并写回空列表", async () => {
    render(<LorebookManager />);

    const row = screen.getByText("待删条目").closest("div.items-start") as HTMLElement;
    fireEvent.click(within(row).getAllByRole("button")[1] as HTMLElement);

    await waitFor(() => expect(state.saveGlobalLorebook).toHaveBeenCalledTimes(1));
    expect(state.saveGlobalLorebook).toHaveBeenCalledWith(expect.objectContaining({ entries: [] }));
  });
});

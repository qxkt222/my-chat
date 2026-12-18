// @vitest-environment jsdom
//
// 技能删除必须确认：取消时不动 store，确认后才调用 remove。
// 覆盖「所有删除加 askConfirm」这条验收线。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import type { Skill } from "@/types";

const storeState = vi.hoisted(() => ({
  skills: [] as unknown[],
  create: vi.fn(),
  remove: vi.fn(),
  save: vi.fn(),
}));

const dialog = vi.hoisted(() => ({ askConfirm: vi.fn(async () => true) }));

vi.mock("@/stores/useSkillStore", () => ({
  useSkillStore: (sel: (s: typeof storeState) => unknown) => sel(storeState),
}));
vi.mock("@/stores/useMemoryStore", () => ({
  useMemoryStore: () => ({ allTags: () => [] }),
}));
vi.mock("@/lib/tauri", () => ({
  mcpListServers: vi.fn(async () => []),
  mcpListTools: vi.fn(async () => []),
}));
vi.mock("@/lib/i18n", () => ({ useT: () => (key: string) => key }));
vi.mock("@/components/ui/ConfirmDialog", () => ({ askConfirm: dialog.askConfirm }));

import { SkillManager } from "./SkillManager";

function skill(over: Partial<Skill> = {}): Skill {
  return {
    id: "s1",
    name: "S1",
    description: "d",
    systemPrompt: "p",
    model: "",
    temperature: null,
    category: "",
    tags: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}

beforeEach(() => {
  Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo;
  storeState.skills = [skill()];
  storeState.remove.mockReset();
  storeState.remove.mockResolvedValue(undefined);
  dialog.askConfirm.mockReset();
  dialog.askConfirm.mockResolvedValue(true);
});

afterEach(() => cleanup());

describe("SkillManager 删除确认", () => {
  it("取消确认时不调用 remove", async () => {
    dialog.askConfirm.mockResolvedValue(false);
    render(<SkillManager />);

    const row = screen.getByText("S1").closest(".border") as HTMLElement;
    const buttons = within(row).getAllByRole("button");
    fireEvent.click(buttons[1] as HTMLElement);

    await waitFor(() => expect(dialog.askConfirm).toHaveBeenCalledTimes(1));
    expect(storeState.remove).not.toHaveBeenCalled();
  });

  it("确认后调用 remove(id)", async () => {
    render(<SkillManager />);

    const row = screen.getByText("S1").closest(".border") as HTMLElement;
    fireEvent.click(within(row).getAllByRole("button")[1] as HTMLElement);

    await waitFor(() => expect(storeState.remove).toHaveBeenCalledWith("s1"));
  });
});

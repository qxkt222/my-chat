// @vitest-environment jsdom
// components/team/WorkerEditor.test.tsx — 编辑器新增的三块配置面
//
// 1. 技能与「可联系的子体」列表真的渲染出来，勾选后写进 draft；
// 2. 被禁用的 MCP server 也列在工具里，并标「已禁用」（配置仍可选）；
// 3. 删除子体必须先确认。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";

import type { WorkerSpec } from "@/types";

const tauri = vi.hoisted(() => ({
  mcpListServers: vi.fn(async () => [
    { id: "srv1", name: "服务器甲", command: "", args: [], enabled: true, created_at: "" },
    { id: "srv2", name: "服务器乙", command: "", args: [], enabled: false, created_at: "" },
  ]),
  mcpListTools: vi.fn(async () => [
    { name: "search", description: "搜索", input_schema: null },
    { name: "fetch", description: "抓取", input_schema: null },
  ]),
}));

const dialog = vi.hoisted(() => ({ askConfirm: vi.fn(async () => true) }));

vi.mock("@/lib/tauri", () => ({
  mcpListServers: tauri.mcpListServers,
  mcpListTools: tauri.mcpListTools,
}));

vi.mock("@/stores/useSettingsStore", () => ({
  useSettingsStore: (sel: (s: { models: unknown[] }) => unknown) =>
    sel({ models: [{ name: "m1", model: "m1" }] }),
}));

vi.mock("@/stores/useSkillStore", () => ({
  useSkillStore: (sel: (s: { skills: unknown[] }) => unknown) =>
    sel({
      skills: [{ id: "s1", name: "技能甲", description: "做甲事" }],
    }),
}));

vi.mock("@/components/ui/ConfirmDialog", () => ({
  askConfirm: dialog.askConfirm,
}));

vi.mock("@/lib/i18n", () => ({
  useT: () => (key: string) => key,
}));

import { WorkerEditor } from "./WorkerEditor";

function worker(over: Partial<WorkerSpec> = {}): WorkerSpec {
  return {
    id: "w1",
    name: "研究员",
    description: "查资料",
    system_prompt: "",
    model: "",
    skills: [],
    mcp_tools: [],
    can_talk_to: [],
    budget: { max_tokens: 32000, max_steps: 8, timeout_secs: 300 },
    persistent: false,
    enabled: true,
    ...over,
  };
}

/** 找到某段可见文字所在 label 里的复选框 */
function checkboxFor(text: string): HTMLInputElement {
  const label = screen.getByText(text).closest("label");
  if (!label) throw new Error(`「${text}」不在 label 里`);
  const input = label.querySelector("input[type=checkbox]");
  if (!input) throw new Error(`「${text}」后面没有复选框`);
  return input as HTMLInputElement;
}

function renderEditor(over: { peers?: WorkerSpec[]; onDelete?: () => void } = {}) {
  const onSave = vi.fn();
  const onDelete = over.onDelete ?? vi.fn();
  render(
    <WorkerEditor
      worker={worker()}
      peers={over.peers ?? [worker({ id: "p1", name: "伙伴乙", description: "另一项工作" })]}
      isNew={false}
      onSave={onSave}
      onDelete={onDelete}
      onClose={vi.fn()}
    />
  );
  return { onSave, onDelete };
}

beforeEach(() => {
  dialog.askConfirm.mockResolvedValue(true);
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe("WorkerEditor", () => {
  it("渲染技能与可联系子体列表", async () => {
    renderEditor();

    expect(screen.getByText("team.field.skills")).toBeTruthy();
    expect(screen.getByText("技能甲")).toBeTruthy();
    expect(screen.getByText("team.field.peers")).toBeTruthy();
    expect(screen.getByText("伙伴乙")).toBeTruthy();
    expect(screen.getByText("team.field.peersHint")).toBeTruthy();
    await waitFor(() => expect(tauri.mcpListServers).toHaveBeenCalled());
  });

  it("勾选技能与子体后保存进 draft", () => {
    const { onSave } = renderEditor();

    fireEvent.click(checkboxFor("技能甲"));
    fireEvent.click(checkboxFor("伙伴乙"));
    fireEvent.click(screen.getByText("team.save"));

    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0]?.[0] as WorkerSpec;
    expect(saved.skills).toEqual(["s1"]);
    expect(saved.can_talk_to).toEqual(["p1"]);
  });

  it("被禁用的 server 仍出现在工具列表并标注已禁用", async () => {
    renderEditor();

    await waitFor(() => expect(screen.getByText("服务器乙")).toBeTruthy());
    expect(screen.getByText("服务器甲")).toBeTruthy();
    expect(screen.getByText("team.serverDisabled")).toBeTruthy();
  });

  it("工具搜索按名字过滤", async () => {
    renderEditor();

    await waitFor(() => expect(screen.getByText("服务器甲")).toBeTruthy());
    fireEvent.click(screen.getByText("服务器甲"));
    await waitFor(() => expect(screen.getByText("fetch")).toBeTruthy());

    fireEvent.change(screen.getByPlaceholderText("team.field.toolSearch"), {
      target: { value: "search" },
    });

    expect(screen.getByText("search")).toBeTruthy();
    expect(screen.queryByText("fetch")).toBeNull();
  });

  it("删除子体：确认返回 false 时不删，确认后才删", async () => {
    const { onDelete } = renderEditor();

    dialog.askConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByText("team.deleteWorker"));
    await waitFor(() => expect(dialog.askConfirm).toHaveBeenCalledTimes(1));
    expect(onDelete).not.toHaveBeenCalled();

    dialog.askConfirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByText("team.deleteWorker"));
    await waitFor(() => expect(onDelete).toHaveBeenCalledTimes(1));
  });
});

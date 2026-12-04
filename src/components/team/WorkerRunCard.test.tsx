// @vitest-environment jsdom
// components/team/WorkerRunCard.test.tsx — 子体卡片里的工具级日志
//
// 1. 展开后能看到工具名与耗时，容器限高可滚动；
// 2. 失败的工具用红色状态点，进行中的最后一条带脉冲；
// 3. 点工具行才展开参数/结果，默认收起。

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";

import type { WorkerRunRecord } from "@/types";

vi.mock("@/lib/i18n", () => ({
  useT: () => (key: string) => key,
}));

import { WorkerRunCard } from "./WorkerRunCard";

afterEach(() => cleanup());

function record(over: Partial<WorkerRunRecord> = {}): WorkerRunRecord {
  return {
    runId: "r1",
    workerId: "w1",
    name: "研究员",
    task: "查 X",
    phase: "done",
    status: { kind: "success" },
    summary: "产出",
    tools: [
      {
        id: "t1",
        tool: "search",
        argsPreview: '{"q":"x"}',
        resultPreview: "找到 3 条",
        durationMs: 123,
        ok: true,
        startedAt: 0,
      },
      {
        id: "t2",
        tool: "fetch",
        durationMs: 1200,
        ok: false,
        startedAt: 1,
      },
    ],
    ...over,
  };
}

/** 卡片默认折叠，先展开。 */
function expandCard() {
  fireEvent.click(screen.getByTitle("team.expandDetail"));
}

describe("WorkerRunCard 工具日志", () => {
  it("展开后渲染工具名与耗时（ms / s 两种格式）", () => {
    render(<WorkerRunCard record={record()} />);
    expandCard();

    expect(screen.getByText("team.execution")).toBeTruthy();
    expect(screen.getByText("search")).toBeTruthy();
    expect(screen.getByText("123ms")).toBeTruthy();
    expect(screen.getByText("fetch")).toBeTruthy();
    expect(screen.getByText("1.2s")).toBeTruthy();
  });

  it("失败的工具显示红色状态点", () => {
    const { container } = render(<WorkerRunCard record={record()} />);
    expandCard();

    const fail = container.querySelector('[data-tool-status="fail"]');
    if (!fail) throw new Error("应有失败状态点");
    expect(fail.className).toContain("bg-destructive");

    const ok = container.querySelector('[data-tool-status="ok"]');
    if (!ok) throw new Error("应有成功状态点");
    expect(ok.className).toContain("bg-emerald-500");
  });

  it("点击工具行才展开参数与结果，默认收起", () => {
    render(<WorkerRunCard record={record()} />);
    expandCard();

    expect(screen.queryByText('{"q":"x"}')).toBeNull();

    fireEvent.click(screen.getByText("search"));
    expect(screen.getByText("team.toolArgs")).toBeTruthy();
    expect(screen.getByText('{"q":"x"}')).toBeTruthy();
    expect(screen.getByText("team.toolResult")).toBeTruthy();
    expect(screen.getByText("找到 3 条")).toBeTruthy();

    // 再点一次收起
    fireEvent.click(screen.getByText("search"));
    expect(screen.queryByText('{"q":"x"}')).toBeNull();
  });

  it("运行中最后一条未完成的工具显示脉冲点", () => {
    const running: WorkerRunRecord = {
      runId: "r1",
      workerId: "w1",
      name: "研究员",
      task: "查 X",
      phase: "running",
      tools: [
        { id: "t1", tool: "search", durationMs: 20, ok: true, startedAt: 0 },
        { id: "t2", tool: "fetch", startedAt: 1 },
      ],
    };
    const { container } = render(<WorkerRunCard record={running} />);
    expandCard();

    const pending = container.querySelector('[data-tool-status="pending"]');
    if (!pending) throw new Error("应有进行中的状态点");
    expect(pending.className).toContain("animate-pulse");
    expect(screen.getByText("team.toolPending")).toBeTruthy();
  });

  it("工具名直接渲染后端的可读名，不带 UUID 前缀", () => {
    const uuid = "e8b7199e-1bf3-4517-8ed5-de4e1d89c97f";
    const rec = record({
      tools: [{ id: "t1", tool: "echo", durationMs: 5, ok: true, startedAt: 0 }],
    });
    render(<WorkerRunCard record={rec} />);
    expandCard();

    expect(screen.getByText("echo")).toBeTruthy();
    expect(screen.queryByText(`${uuid}_echo`)).toBeNull();
  });

  it("没有工具日志时不渲染执行过程区块", () => {
    const noTools = record();
    delete noTools.tools;
    render(<WorkerRunCard record={noTools} />);
    expandCard();
    expect(screen.queryByText("team.execution")).toBeNull();
  });
});

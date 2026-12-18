// @vitest-environment jsdom
//
// LoadingState / Skeleton 的组件测试：载态有播报，骨架行数可控。

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { LoadingState, Skeleton } from "./LoadingState";

afterEach(cleanup);

describe("LoadingState", () => {
  it("渲染消息且是 status 角色", () => {
    render(<LoadingState message="正在加载模型…" />);

    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.getByText("正在加载模型…")).toBeTruthy();
  });
});

describe("Skeleton", () => {
  it("按 rows 渲染占位行", () => {
    render(<Skeleton rows={2} />);

    expect(screen.getByTestId("ui-skeleton")).toBeTruthy();
    expect(screen.getAllByTestId("ui-skeleton-row")).toHaveLength(2);
  });

  it("默认 3 行", () => {
    render(<Skeleton />);
    expect(screen.getAllByTestId("ui-skeleton-row")).toHaveLength(3);
  });
});

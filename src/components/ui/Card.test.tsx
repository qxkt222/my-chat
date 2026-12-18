// @vitest-environment jsdom
//
// Card / SectionCard 的组件测试：头、动作、内容三块都要在。

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Card, SectionCard } from "./Card";

afterEach(cleanup);

describe("Card", () => {
  it("渲染标题、动作与内容", () => {
    render(
      <Card title="概览" actions={<button type="button">编辑</button>}>
        正文内容
      </Card>
    );

    expect(screen.getByTestId("ui-card")).toBeTruthy();
    expect(screen.getByText("概览")).toBeTruthy();
    expect(screen.getByRole("button", { name: "编辑" })).toBeTruthy();
    expect(screen.getByText("正文内容")).toBeTruthy();
  });

  it("SectionCard 使用独立 testid", () => {
    render(<SectionCard title="分区">内容</SectionCard>);

    expect(screen.getByTestId("ui-section-card")).toBeTruthy();
    expect(screen.getByText("分区")).toBeTruthy();
  });
});

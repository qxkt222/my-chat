// @vitest-environment jsdom
//
// Badge / StatusDot 的组件测试。

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Badge, StatusDot } from "./Badge";

afterEach(cleanup);

describe("Badge", () => {
  it("渲染文字与 testid", () => {
    render(<Badge tone="success">已连接</Badge>);

    expect(screen.getByTestId("ui-badge")).toBeTruthy();
    expect(screen.getByText("已连接")).toBeTruthy();
  });
});

describe("StatusDot", () => {
  it("有 label 时暴露为 img 角色并带名称", () => {
    render(<StatusDot tone="danger" label="失败" />);

    expect(screen.getByRole("img", { name: "失败" })).toBeTruthy();
  });

  it("无 label 时是纯装饰", () => {
    render(<StatusDot />);

    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByTestId("ui-status-dot")).toBeTruthy();
  });
});

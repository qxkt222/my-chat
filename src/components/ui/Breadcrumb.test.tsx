// @vitest-environment jsdom
//
// Breadcrumb 的组件测试：层级渲染、中间层可点、末项是当前页。

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Breadcrumb } from "./Breadcrumb";

afterEach(cleanup);

describe("Breadcrumb", () => {
  it("渲染层级，末项标记 aria-current", () => {
    render(<Breadcrumb items={[{ label: "工作", onClick: () => {} }, { label: "对话" }]} />);

    expect(screen.getByRole("navigation", { name: "面包屑" })).toBeTruthy();
    expect(screen.getByText("工作")).toBeTruthy();
    const current = screen.getByText("对话");
    expect(current.getAttribute("aria-current")).toBe("page");
  });

  it("中间层点击回调", () => {
    const onGroup = vi.fn();
    render(<Breadcrumb items={[{ label: "工作", onClick: onGroup }, { label: "对话" }]} />);

    fireEvent.click(screen.getByRole("button", { name: "工作" }));
    expect(onGroup).toHaveBeenCalledTimes(1);
  });

  it("给 href 时渲染成链接", () => {
    render(<Breadcrumb items={[{ label: "对话", href: "#/chat" }, { label: "会话" }]} />);

    expect(screen.getByRole("link", { name: "对话" }).getAttribute("href")).toBe("#/chat");
  });
});

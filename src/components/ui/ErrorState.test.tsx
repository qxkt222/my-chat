// @vitest-environment jsdom
//
// ErrorState 的组件测试：role=alert + 重试回调；没有 onRetry 时不给假按钮。

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ErrorState } from "./ErrorState";

afterEach(cleanup);

describe("ErrorState", () => {
  it("渲染消息并触发重试", () => {
    const onRetry = vi.fn();
    render(<ErrorState message="加载失败" onRetry={onRetry} />);

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("加载失败")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("没有 onRetry 时不渲染重试按钮", () => {
    render(<ErrorState message="加载失败" />);

    expect(screen.queryByRole("button")).toBeNull();
  });
});

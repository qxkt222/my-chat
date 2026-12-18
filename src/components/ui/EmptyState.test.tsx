// @vitest-environment jsdom
//
// EmptyState 的组件测试：空态必须给标题、说明与下一步动作。

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { EmptyState } from "./EmptyState";

afterEach(cleanup);

describe("EmptyState", () => {
  it("渲染标题、说明，并让动作可点击", () => {
    const onCreate = vi.fn();
    render(
      <EmptyState
        title="还没有会话"
        description="新建一个开始对话"
        action={
          <button type="button" onClick={onCreate}>
            新建
          </button>
        }
      />
    );

    expect(screen.getByText("还没有会话")).toBeTruthy();
    expect(screen.getByText("新建一个开始对话")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });
});

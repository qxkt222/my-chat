// @vitest-environment jsdom
//
// Dialog 的组件测试：这是唯一带焦点陷阱的组件，回归时最容易坏。
// 覆盖「打开聚焦首个可交互元素」「Esc 关闭」「Tab 循环」。

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Dialog } from "./Dialog";

afterEach(cleanup);

function renderOpen(onClose = vi.fn()) {
  render(
    <Dialog
      open
      onClose={onClose}
      title="重命名会话"
      footer={
        <>
          <button type="button">取消</button>
          <button type="button">确定</button>
        </>
      }
    >
      <input aria-label="名称" />
    </Dialog>
  );
  return onClose;
}

describe("Dialog", () => {
  it("打开时渲染标题与内容，并聚焦首个可交互元素（关闭按钮）", () => {
    renderOpen();

    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("重命名会话")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "关闭" }));
  });

  it("Esc 触发 onClose", () => {
    const onClose = renderOpen();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("在最后一个可交互元素上按 Tab 会回到第一个", () => {
    renderOpen();

    const dialog = screen.getByTestId("ui-dialog");
    const close = screen.getByRole("button", { name: "关闭" });
    const ok = screen.getByRole("button", { name: "确定" });

    ok.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(close);
  });

  it("open=false 时不渲染", () => {
    render(
      <Dialog open={false} onClose={() => {}} title="不该出现">
        内容
      </Dialog>
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("不该出现")).toBeNull();
  });
});

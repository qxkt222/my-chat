// @vitest-environment jsdom
//
// Textarea 的组件测试：多行输入回传与错误提示。

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Textarea } from "./Textarea";

afterEach(cleanup);

describe("Textarea", () => {
  it("输入时把值交给 onChange", () => {
    // 受控组件在事件处理后会按 props 复位 DOM value，所以值必须在回调内同步捕获。
    let captured = "";
    const onChange = vi.fn((e: { target: { value: string } }) => {
      captured = e.target.value;
    });
    render(<Textarea value="" onChange={onChange} />);

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "两行\n文本" } });
    expect(captured).toBe("两行\n文本");
  });

  it("invalid 时渲染红色提示", () => {
    render(<Textarea invalid hint="不能为空" />);

    expect(screen.getByRole("textbox").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("不能为空")).toBeTruthy();
  });
});

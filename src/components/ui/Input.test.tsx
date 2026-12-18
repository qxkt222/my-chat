// @vitest-environment jsdom
//
// Input 的组件测试：输入可回传、invalid 与 hint 要能被读屏关联。

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Input } from "./Input";

afterEach(cleanup);

describe("Input", () => {
  it("输入时把值交给 onChange", () => {
    // 受控组件在事件处理后会按 props 复位 DOM value，所以值必须在回调内同步捕获。
    let captured = "";
    const onChange = vi.fn((e: { target: { value: string } }) => {
      captured = e.target.value;
    });
    render(<Input value="" onChange={onChange} />);

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "abc" } });
    expect(captured).toBe("abc");
  });

  it("invalid 时 aria-invalid=true 且 hint 与输入框关联", () => {
    render(<Input invalid hint="必填" />);

    const input = screen.getByRole("textbox");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const hintId = input.getAttribute("aria-describedby");
    expect(hintId).toBeTruthy();
    expect(screen.getByText("必填").id).toBe(hintId);
  });
});

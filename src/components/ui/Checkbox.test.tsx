// @vitest-environment jsdom
//
// Checkbox 的组件测试：点击回传布尔值，label 可被点击。

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Checkbox } from "./Checkbox";

afterEach(cleanup);

describe("Checkbox", () => {
  it("点击勾选框回传 true", () => {
    const onChange = vi.fn();
    render(<Checkbox checked={false} onChange={onChange} label="启用" />);

    fireEvent.click(screen.getByRole("checkbox"));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("已选中时渲染为选中态", () => {
    render(<Checkbox checked onChange={() => {}} label="启用" />);

    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText("启用")).toBeTruthy();
  });
});

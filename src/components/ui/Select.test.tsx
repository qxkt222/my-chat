// @vitest-environment jsdom
//
// Select 的组件测试：选项渲染 + 选择回传 value（不是 event）。

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Select } from "./Select";

afterEach(cleanup);

const OPTIONS = [
  { value: "a", label: "甲" },
  { value: "b", label: "乙" },
];

describe("Select", () => {
  it("渲染全部选项", () => {
    render(<Select options={OPTIONS} value="a" onChange={() => {}} />);

    const select = screen.getByRole("combobox");
    expect(select.querySelectorAll("option")).toHaveLength(2);
    expect(screen.getByRole("option", { name: "乙" })).toBeTruthy();
  });

  it("选择后回传字符串值", () => {
    const onChange = vi.fn();
    render(<Select options={OPTIONS} value="a" onChange={onChange} />);

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "b" } });
    expect(onChange).toHaveBeenCalledWith("b");
  });
});

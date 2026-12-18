// @vitest-environment jsdom
//
// Tabs 的组件测试：tablist 语义、aria-selected 与切换回调。

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Tabs } from "./Tabs";

afterEach(cleanup);

const ITEMS = [
  { value: "appearance", label: "外观" },
  { value: "shortcut", label: "快捷键" },
];

describe("Tabs", () => {
  it("渲染 tablist 且当前项 aria-selected=true", () => {
    render(<Tabs items={ITEMS} value="appearance" onChange={() => {}} />);

    expect(screen.getByRole("tablist")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "外观" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "快捷键" }).getAttribute("aria-selected")).toBe("false");
  });

  it("点击其它项回传其 value", () => {
    const onChange = vi.fn();
    render(<Tabs items={ITEMS} value="appearance" onChange={onChange} />);

    fireEvent.click(screen.getByRole("tab", { name: "快捷键" }));
    expect(onChange).toHaveBeenCalledWith("shortcut");
  });
});

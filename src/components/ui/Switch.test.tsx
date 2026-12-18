// @vitest-environment jsdom
//
// Switch 的组件测试：role=switch + aria-checked 必须随状态变化。

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Switch } from "./Switch";

afterEach(cleanup);

describe("Switch", () => {
  it("关闭状态下点击回传 true", () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onChange={onChange} label="联网" />);

    const sw = screen.getByRole("switch", { name: "联网" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("打开状态下 aria-checked=true，点击回传 false", () => {
    const onChange = vi.fn();
    render(<Switch checked onChange={onChange} ariaLabel="静音" />);

    const sw = screen.getByRole("switch", { name: "静音" });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(false);
  });
});

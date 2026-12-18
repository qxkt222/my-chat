// @vitest-environment jsdom
//
// Tooltip 的组件测试：悬停显示、移开隐藏。

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Tooltip } from "./Tooltip";

afterEach(cleanup);

describe("Tooltip", () => {
  it("悬停时显示提示，移开后隐藏", () => {
    render(
      <Tooltip content="打开设置">
        <button type="button">⚙</button>
      </Tooltip>
    );

    const host = screen.getByTestId("ui-tooltip");
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.mouseEnter(host);
    expect(screen.getByRole("tooltip").textContent).toBe("打开设置");

    fireEvent.mouseLeave(host);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});

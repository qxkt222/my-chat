// @vitest-environment jsdom
//
// Button 的组件测试：点得动、加载中不可重复点。

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Button } from "./Button";

afterEach(cleanup);

describe("Button", () => {
  it("渲染文字并在点击时回调", () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>保存</Button>);

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("loading 时 aria-busy 且不可点击", () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        提交
      </Button>
    );

    const btn = screen.getByRole("button", { name: "提交" });
    expect(btn.getAttribute("aria-busy")).toBe("true");
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
  });
});

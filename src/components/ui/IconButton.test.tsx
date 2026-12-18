// @vitest-environment jsdom
//
// IconButton 的组件测试：图标按钮必须靠 aria-label 被识别。

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Settings } from "lucide-react";
import { IconButton } from "./IconButton";

afterEach(cleanup);

describe("IconButton", () => {
  it("用 label 作为无障碍名称并可点击", () => {
    const onClick = vi.fn();
    render(<IconButton icon={<Settings />} label="设置" onClick={onClick} />);

    const btn = screen.getByRole("button", { name: "设置" });
    expect(btn.getAttribute("title")).toBe("设置");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

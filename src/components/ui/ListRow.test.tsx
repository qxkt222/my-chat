// @vitest-environment jsdom
//
// ListRow 的组件测试：行内容、点击、激活态语义。

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ListRow } from "./ListRow";

afterEach(cleanup);

describe("ListRow", () => {
  it("渲染标题与 meta，点击回调", () => {
    const onClick = vi.fn();
    render(<ListRow title="主角" meta="最后编辑 3 天前" onClick={onClick} />);

    expect(screen.getByText("主角")).toBeTruthy();
    expect(screen.getByText("最后编辑 3 天前")).toBeTruthy();
    fireEvent.click(screen.getByRole("button"));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("active 时标记 aria-current", () => {
    render(<ListRow title="当前项" active />);

    expect(screen.getByTestId("ui-list-row").getAttribute("aria-current")).toBe("true");
  });

  it("不可点击时没有 button 角色", () => {
    render(<ListRow title="只读项" />);

    expect(screen.queryByRole("button")).toBeNull();
  });
});

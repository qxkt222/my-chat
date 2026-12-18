// @vitest-environment jsdom
//
// SearchInput 的组件测试：受控输入 + 清除按钮只在有内容时出现。

import { useState } from "react";
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { SearchInput } from "./SearchInput";

afterEach(cleanup);

/** 受控组件需要一个持有 value 的外壳，否则清除按钮不会出现 */
function Harness({ onChange }: { onChange?: (v: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <SearchInput
      value={value}
      onChange={(v) => {
        setValue(v);
        onChange?.(v);
      }}
      placeholder="搜索"
    />
  );
}

describe("SearchInput", () => {
  it("输入后清除按钮出现，点击清空", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "角色" } });
    expect(onChange).toHaveBeenLastCalledWith("角色");
    expect((input as HTMLInputElement).value).toBe("角色");

    fireEvent.click(screen.getByRole("button", { name: "清除" }));
    expect(onChange).toHaveBeenLastCalledWith("");
    expect((input as HTMLInputElement).value).toBe("");
  });

  it("空值时没有清除按钮", () => {
    render(<Harness />);
    expect(screen.queryByRole("button", { name: "清除" })).toBeNull();
  });
});

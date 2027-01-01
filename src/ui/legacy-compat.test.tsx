// @vitest-environment jsdom
// src/ui/legacy-compat.test.tsx — 旧 @/components/ui/{Button,Toast} 兼容包装（34 游戏过渡用）。
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { resetShellStoreForTests, useShellStore } from "@/shell/state/shellStore";
import { Button, showToast, Toast, ToastContainer } from "./legacy-compat";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetShellStoreForTests();
});

describe("legacy Button 兼容包装", () => {
  it("默认 primary/md/type=button，保留旧 data-testid='ui-button'，children 包在截断 span 中", () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>开始游戏</Button>);
    const btn = screen.getByTestId("ui-button") as HTMLButtonElement;
    expect(btn.type).toBe("button");
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toBe("开始游戏");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("四种旧变体：danger/accent 带专属类；ghost 走 ghost；自定义 data-testid 不被覆盖；className 透传", () => {
    render(
      <div>
        <Button variant="danger" data-testid="d">
          删
        </Button>
        <Button variant="accent" data-testid="a">
          强调
        </Button>
        <Button variant="ghost" data-testid="g">
          幽灵
        </Button>
        <Button variant="primary" data-testid="p" className="extra">
          主
        </Button>
      </div>
    );
    expect(screen.getByTestId("d").className).toContain("danger");
    expect(screen.getByTestId("a").className).toContain("accent");
    expect(screen.getByTestId("g").className).not.toContain("danger");
    expect(screen.getByTestId("g").className).not.toContain("accent");
    expect(screen.getByTestId("p").className).toContain("extra");
    expect(screen.queryByTestId("ui-button")).toBeNull();
  });

  it("loading：禁用 + aria-busy + 转圈（替换 icon）；loading 结束恢复 icon", () => {
    const { rerender } = render(
      <Button loading icon={<span data-testid="icon">★</span>}>
        保存
      </Button>
    );
    const btn = screen.getByTestId("ui-button") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByTestId("icon")).toBeNull();
    expect(btn.querySelector("span[aria-hidden='true']")).toBeTruthy();

    rerender(
      <Button loading={false} icon={<span data-testid="icon">★</span>}>
        保存
      </Button>
    );
    expect(screen.getByTestId("ui-button").getAttribute("aria-busy")).toBeNull();
    expect(screen.getByTestId("icon")).toBeTruthy();
  });

  it("size sm/md 与 ref / 原生属性透传；显式 disabled 生效；type=submit 透传", () => {
    const ref = createRef<HTMLButtonElement>();
    render(
      <Button ref={ref} size="sm" type="submit" disabled aria-label="提交">
        好
      </Button>
    );
    const btn = screen.getByTestId("ui-button") as HTMLButtonElement;
    expect(ref.current).toBe(btn);
    expect(btn.type).toBe("submit");
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute("aria-label")).toBe("提交");
  });
});

describe("legacy Toast 兼容包装", () => {
  it("showToast(type, message) 写入壳 toast（error 6s 其余 3s 由 store 决定）；ToastContainer/Toast = ToastHost", () => {
    render(<ToastContainer />);
    expect(screen.queryByTestId("toast-host")).toBeNull();
    act(() => {
      showToast("success", "新纪录！");
      showToast("error", "保存失败");
    });
    const host = screen.getByTestId("toast-host");
    expect(host.textContent).toContain("新纪录！");
    expect(host.textContent).toContain("保存失败");
    const toasts = useShellStore.getState().toasts;
    expect(toasts.map((t) => [t.kind, t.message])).toEqual([
      ["success", "新纪录！"],
      ["error", "保存失败"],
    ]);
    expect(Toast).toBe(ToastContainer);
  });
});

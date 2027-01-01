// @vitest-environment jsdom
// src/app/ErrorBoundary.test.tsx — 壳级根错误边界：崩溃兜底 + 重试复位 + 复制错误。
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { RootErrorBoundary } from "./ErrorBoundary";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Boom({ explode }: { explode: boolean }) {
  if (explode) throw new Error("shell exploded");
  return <div data-testid="ok">ok</div>;
}

describe("RootErrorBoundary", () => {
  it("正常渲染子节点", () => {
    render(
      <RootErrorBoundary>
        <Boom explode={false} />
      </RootErrorBoundary>
    );
    expect(screen.getByTestId("ok")).toBeTruthy();
  });

  it("子组件抛错 → 显示兜底页（标题/错误信息/重试/复制）；重试后恢复", () => {
    const onError = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(
      <RootErrorBoundary onError={onError}>
        <Boom explode />
      </RootErrorBoundary>
    );
    expect(screen.getByTestId("root-error-boundary")).toBeTruthy();
    expect(screen.getByText("界面出错了")).toBeTruthy();
    expect(screen.getByText(/shell exploded/)).toBeTruthy();
    expect(onError).toHaveBeenCalledTimes(1);

    // 重试：清空错误态重新渲染（仍抛错则再次进入兜底；换成不崩的树可恢复）
    fireEvent.click(screen.getByTestId("root-error-retry"));
    expect(screen.getByTestId("root-error-boundary")).toBeTruthy();
    consoleError.mockRestore();
  });

  it("重试后若子树恢复正常则渲染正常内容", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    function Harness() {
      const [explode, setExplode] = useState(true);
      return (
        <div>
          <button type="button" data-testid="heal" onClick={() => setExplode(false)}>
            heal
          </button>
          <RootErrorBoundary>
            <Boom explode={explode} />
          </RootErrorBoundary>
        </div>
      );
    }
    render(<Harness />);
    expect(screen.getByTestId("root-error-boundary")).toBeTruthy();
    fireEvent.click(screen.getByTestId("heal"));
    fireEvent.click(screen.getByTestId("root-error-retry"));
    expect(screen.getByTestId("ok")).toBeTruthy();
    consoleError.mockRestore();
  });

  it("复制错误：写入剪贴板并切换按钮文案", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(
      <RootErrorBoundary
        labels={{ title: "T", desc: "D", retry: "R", copy: "Copy", copied: "Copied" }}
      >
        <Boom explode />
      </RootErrorBoundary>
    );
    expect(screen.getByText("T")).toBeTruthy();
    fireEvent.click(screen.getByTestId("root-error-copy"));
    expect(writeText).toHaveBeenCalledWith("Error: shell exploded");
    expect(screen.getByTestId("root-error-copy").textContent).toBe("Copied");
    consoleError.mockRestore();
  });
});

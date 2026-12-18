// @vitest-environment jsdom
// games/engine/useGameInput.test.tsx — 容器级键盘输入 hook（契约 §5）
import { afterEach, describe, it, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useGameInput } from "./useGameInput";

interface HarnessProps {
  onKey: (key: string, e: KeyboardEvent) => void;
  enabled?: boolean;
}

function Harness({ onKey, enabled = true }: HarnessProps) {
  const { ref, onKeyDown, focus } = useGameInput(onKey, { enabled });
  return (
    <div>
      <div ref={ref} tabIndex={0} onKeyDown={onKeyDown} data-testid="stage">
        <input data-testid="inner-input" />
        <textarea data-testid="inner-textarea" />
        <div data-testid="editable" contentEditable suppressContentEditableWarning>
          editable
        </div>
      </div>
      <button type="button" data-testid="refocus" onClick={focus}>
        refocus
      </button>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useGameInput", () => {
  it("挂载后自动聚焦容器；按键回调拿到归一化 key 与 native 事件", () => {
    const onKey = vi.fn();
    render(<Harness onKey={onKey} />);
    const stage = screen.getByTestId("stage");
    expect(document.activeElement).toBe(stage);

    fireEvent.keyDown(stage, { key: "A" });
    fireEvent.keyDown(stage, { key: " " });
    fireEvent.keyDown(stage, { key: "ArrowUp" });

    expect(onKey).toHaveBeenCalledTimes(3);
    expect(onKey.mock.calls[0]?.[0]).toBe("a");
    expect(onKey.mock.calls[1]?.[0]).toBe("Space");
    expect(onKey.mock.calls[2]?.[0]).toBe("ArrowUp");
    const native = onKey.mock.calls[0]?.[1] as KeyboardEvent;
    expect(native).toBeInstanceOf(KeyboardEvent);
    expect(native.key).toBe("A");
  });

  it("方向键与空格 preventDefault（fireEvent 返回 false）", () => {
    const onKey = vi.fn();
    render(<Harness onKey={onKey} />);
    const stage = screen.getByTestId("stage");
    for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " "]) {
      expect(fireEvent.keyDown(stage, { key })).toBe(false);
    }
    // 普通键不 preventDefault
    expect(fireEvent.keyDown(stage, { key: "a" })).toBe(true);
  });

  it("stopPropagation：按键不会冒泡到 window（全局快捷键收不到）", () => {
    const onKey = vi.fn();
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    try {
      render(<Harness onKey={onKey} />);
      const stage = screen.getByTestId("stage");

      fireEvent.keyDown(stage, { key: "ArrowUp" });
      expect(onKey).toHaveBeenCalledTimes(1);
      expect(onWindowKey).not.toHaveBeenCalled();

      // 基线：不在游戏容器内的按键仍能冒泡到 window
      fireEvent.keyDown(document.body, { key: "x" });
      expect(onWindowKey).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("keydown", onWindowKey);
    }
  });

  it("enabled=false 时忽略输入（不回调、不 stopPropagation）", () => {
    const onKey = vi.fn();
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    try {
      render(<Harness onKey={onKey} enabled={false} />);
      const stage = screen.getByTestId("stage");
      fireEvent.keyDown(stage, { key: "ArrowUp" });
      expect(onKey).not.toHaveBeenCalled();
      expect(onWindowKey).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("keydown", onWindowKey);
    }
  });

  it("子元素是 INPUT / TEXTAREA / contentEditable 时忽略", () => {
    const onKey = vi.fn();
    render(<Harness onKey={onKey} />);
    fireEvent.keyDown(screen.getByTestId("inner-input"), { key: "a" });
    fireEvent.keyDown(screen.getByTestId("inner-textarea"), { key: "b" });
    fireEvent.keyDown(screen.getByTestId("editable"), { key: "c" });
    expect(onKey).not.toHaveBeenCalled();
  });

  it("输入法组合中（isComposing）忽略", () => {
    const onKey = vi.fn();
    render(<Harness onKey={onKey} />);
    const stage = screen.getByTestId("stage");
    fireEvent.keyDown(stage, { key: "Enter", isComposing: true });
    expect(onKey).not.toHaveBeenCalled();
  });

  it("纯修饰键单独按下忽略，组合键按归一化 key 回调", () => {
    const onKey = vi.fn();
    render(<Harness onKey={onKey} />);
    const stage = screen.getByTestId("stage");
    for (const key of ["Shift", "Control", "Alt", "Meta"]) {
      fireEvent.keyDown(stage, { key });
    }
    expect(onKey).not.toHaveBeenCalled();

    fireEvent.keyDown(stage, { key: "P", ctrlKey: true });
    expect(onKey).toHaveBeenCalledTimes(1);
    expect(onKey.mock.calls[0]?.[0]).toBe("p");
  });

  it("focus() 可重新聚焦容器", () => {
    const onKey = vi.fn();
    render(<Harness onKey={onKey} />);
    const stage = screen.getByTestId("stage");
    const button = screen.getByTestId("refocus");
    button.focus();
    expect(document.activeElement).toBe(button);

    fireEvent.click(button);
    expect(document.activeElement).toBe(stage);
  });

  it("onKey 更新后使用最新回调", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<Harness onKey={first} />);
    const stage = screen.getByTestId("stage");
    fireEvent.keyDown(stage, { key: "a" });
    expect(first).toHaveBeenCalledTimes(1);

    rerender(<Harness onKey={second} />);
    fireEvent.keyDown(stage, { key: "b" });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(second.mock.calls[0]?.[0]).toBe("b");
  });
});

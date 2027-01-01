// @vitest-environment jsdom
// src/ui/primitives/primitives.test.tsx — 移植控件冒烟（MIT 源码可用）+ 图标 sprite + legacy-compat 包装。
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  Button,
  Checkbox,
  Input,
  Pill,
  SegmentedControl,
  StateDot,
  Switch,
  Tag,
  installIconSprite,
} from "./index";
import { Button as LegacyButton, ToastContainer, showToast } from "../legacy-compat";
import { useShellStore, resetShellStoreForTests } from "@/shell/state/shellStore";
import { resetLocaleForTests } from "@/lib/i18n";

afterEach(() => {
  cleanup();
  resetShellStoreForTests();
  resetLocaleForTests();
  document.querySelectorAll("svg[data-dsh-icon-sprite]").forEach((el) => {
    el.remove();
  });
});

describe("primitives（DSH ui-primitives MIT 移植）", () => {
  it("Button：点击回调、默认 type=button", () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>保存</Button>);
    const btn = screen.getByRole("button", { name: "保存" });
    expect(btn.getAttribute("type")).toBe("button");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("Switch / Checkbox / Input / SegmentedControl：受控交互回调", () => {
    const onSwitch = vi.fn();
    render(<Switch checked={false} onChange={onSwitch} label="启用" />);
    fireEvent.click(screen.getByRole("switch", { name: "启用" }));
    expect(onSwitch).toHaveBeenCalledWith(true);

    const onCheck = vi.fn();
    render(<Checkbox checked={false} onChange={onCheck} label="同意" />);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(onCheck).toHaveBeenCalledWith(true);

    const onInput = vi.fn();
    render(<Input placeholder="名称" onChange={onInput} />);
    fireEvent.change(screen.getByPlaceholderText("名称"), { target: { value: "ab" } });
    expect(onInput).toHaveBeenCalledTimes(1);

    const onSeg = vi.fn();
    render(
      <SegmentedControl
        id="seg"
        label="模式"
        value="a"
        options={[
          { value: "a", label: "甲" },
          { value: "b", label: "乙" },
        ]}
        onChange={onSeg}
      />
    );
    fireEvent.click(screen.getByRole("tab", { name: "乙" }));
    expect(onSeg).toHaveBeenCalledWith("b");
    expect(screen.getByRole("tab", { name: "甲" }).getAttribute("aria-selected")).toBe("true");
  });

  it("Pill / Tag / StateDot 渲染语义与状态属性", () => {
    const { container } = render(
      <div>
        <Pill active>标签</Pill>
        <Tag tone="outline">只读</Tag>
        <StateDot state="done" />
        <StateDot state="error" />
      </div>
    );
    expect(screen.getByText("标签")).toBeTruthy();
    expect(screen.getByText("只读")).toBeTruthy();
    expect(container.querySelector('[data-state="done"]')).not.toBeNull();
    expect(container.querySelector('[data-state="error"]')).not.toBeNull();
  });

  it("installIconSprite：注入隐藏 sprite，含每个 glyph×weight 的 <symbol>（幂等）", () => {
    const dispose = installIconSprite(document);
    const sprite = document.querySelector("svg[data-dsh-icon-sprite]");
    expect(sprite).not.toBeNull();
    const symbols = sprite?.querySelectorAll("symbol") ?? [];
    expect(symbols.length).toBeGreaterThan(100);
    expect(sprite?.querySelector("#dsw-icon-check-outline-regular")).not.toBeNull();
    // 幂等：重复安装不新建第二个 sprite
    const dispose2 = installIconSprite(document);
    expect(document.querySelectorAll("svg[data-dsh-icon-sprite]")).toHaveLength(1);
    dispose2();
    // 第一个 dispose 由安装者负责移除；这里手动清理
    dispose();
  });

  it("Checkbox 渲染 DSH 图标 <use>（依赖 sprite 符号）", () => {
    installIconSprite(document);
    const { container } = render(<Checkbox checked onChange={() => undefined} label="勾选" />);
    const use = container.querySelector("svg use");
    expect(use?.getAttribute("href")).toBe("#dsw-icon-check-outline-regular");
  });
});

describe("ui/legacy-compat（旧 components/ui 同名包装）", () => {
  it("LegacyButton：旧 variant/size/loading API 映射到 primitives.Button；默认 data-testid=ui-button", () => {
    const onClick = vi.fn();
    render(
      <LegacyButton variant="ghost" size="sm" loading onClick={onClick}>
        重置
      </LegacyButton>
    );
    const btn = screen.getByTestId("ui-button");
    expect(btn.textContent).toBe("重置");
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    expect(btn.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("showToast → shellStore.toasts，ToastContainer 渲染 toast；error 文案可见", () => {
    render(<ToastContainer />);
    let id = "";
    act(() => {
      id = showToast("error", "出错了");
    });
    expect(useShellStore.getState().toasts).toHaveLength(1);
    expect(screen.getByTestId("toast-host").textContent).toContain("出错了");
    act(() => {
      useShellStore.getState().dismissToast(id);
    });
    expect(useShellStore.getState().toasts).toHaveLength(0);
  });
});

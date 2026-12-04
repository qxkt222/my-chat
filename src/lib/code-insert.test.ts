// lib/code-insert.test.ts — 代码块「插入到输入框」的模块级 handler
//
// 这个模块是 MessageRenderer（懒加载 chunk）与 ChatInput（常驻）之间的
// 单向回调桥。行为很薄，但错了就是「点插入没反应」，且没有任何编译期保护。

import { describe, it, expect, vi, afterEach } from "vitest";
import { setCodeInsertHandler, fireCodeInsert } from "./code-insert";

afterEach(() => {
  setCodeInsertHandler(null);
});

describe("code-insert", () => {
  it("注册后触发会把代码原样交给 handler", () => {
    const fn = vi.fn();
    setCodeInsertHandler(fn);

    fireCodeInsert("console.log(1)");

    expect(fn).toHaveBeenCalledWith("console.log(1)");
  });

  it("未注册时触发不抛错", () => {
    expect(() => fireCodeInsert("x")).not.toThrow();
  });

  it("传 null 注销后不再触发", () => {
    const fn = vi.fn();
    setCodeInsertHandler(fn);
    setCodeInsertHandler(null);

    fireCodeInsert("x");

    expect(fn).not.toHaveBeenCalled();
  });

  it("重复注册时新 handler 覆盖旧的", () => {
    const first = vi.fn();
    const second = vi.fn();
    setCodeInsertHandler(first);
    setCodeInsertHandler(second);

    fireCodeInsert("x");

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith("x");
  });
});

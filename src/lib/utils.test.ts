// lib/utils.test.ts — cn() 的类名合并行为
//
// cn 是 clsx + tailwind-merge 的组合。组件里大量用它做条件类名，冲突时
// 谁赢决定了样式是否被覆盖 —— 钉住两条：条件值会被丢弃、tailwind 冲突后者胜。

import { describe, it, expect } from "vitest";
import { cn } from "./utils";

describe("cn", () => {
  it("拼接字符串并丢弃假值", () => {
    expect(cn("a", false && "b", undefined, null, "c")).toBe("a c");
  });

  it("支持对象与数组形式", () => {
    expect(cn({ a: true, b: false }, ["c"])).toBe("a c");
  });

  it("tailwind 冲突时后者覆盖前者", () => {
    expect(cn("px-2", "px-4")).toBe("px-4");
    expect(cn("text-sm text-lg")).toBe("text-lg");
    expect(cn("bg-red-500", "bg-blue-500")).toBe("bg-blue-500");
  });

  it("不同类别的类名都保留", () => {
    expect(cn("px-2 py-1 text-sm", "bg-red-500")).toBe("px-2 py-1 text-sm bg-red-500");
  });
});

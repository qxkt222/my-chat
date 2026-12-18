// components/chat/fork.test.ts — Fork 纯逻辑。
//
// 语义钉死：分叉切片包含目标消息本身；未知消息返回 null；标题后缀不叠加。

import { describe, it, expect } from "vitest";
import { forkSlice, forkTitle } from "./fork";
import type { Message } from "@/types";

const MESSAGES: Message[] = [
  { id: "m1", role: "user", content: "第一问", timestamp: "2026-01-01T00:00:00.000Z" },
  { id: "m2", role: "assistant", content: "第一答", timestamp: "2026-01-01T00:00:01.000Z" },
  { id: "m3", role: "user", content: "第二问", timestamp: "2026-01-01T00:00:02.000Z" },
  { id: "m4", role: "assistant", content: "第二答", timestamp: "2026-01-01T00:00:03.000Z" },
];

describe("forkSlice", () => {
  it("从 assistant 消息分叉：包含该消息及其之前的全部消息", () => {
    expect(forkSlice(MESSAGES, "m2")?.map((m) => m.id)).toEqual(["m1", "m2"]);
  });

  it("从最后一条分叉：等于整段历史", () => {
    expect(forkSlice(MESSAGES, "m4")?.map((m) => m.id)).toEqual(["m1", "m2", "m3", "m4"]);
  });

  it("消息不存在时返回 null（调用方忽略）", () => {
    expect(forkSlice(MESSAGES, "missing")).toBeNull();
  });
});

describe("forkTitle", () => {
  it("追加分叉标记", () => {
    expect(forkTitle("周报")).toBe("周报（分叉）");
  });

  it("重复分叉不叠加后缀", () => {
    expect(forkTitle("周报（分叉）")).toBe("周报（分叉）");
  });
});

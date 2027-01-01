// src/panels/memory/api.test.ts — wire 实参形状钉死（W8-E；node 环境）。
// 依据：docs/kernel-namespaces.md §memory「wire args（顺序）」表 + kernel-memory/src/index.ts 方法形参名：
//   list [] · save {memory} · delete {id} · search {query,options} · tags [] · reembed []。
// payload.args 顶层键必须恰好 = Host 方法形参名，否则 gateway 返回 gateway/arguments-invalid。

import { describe, expect, it } from "vitest";
import type { JsonObject, JsonValue, KernelClient, KernelEvent } from "@/kernel/types";
import * as api from "./api";

interface Recorded {
  ns: string;
  method: string;
  args: JsonObject;
}

function createRecorder(responses: Record<string, JsonValue>): {
  kernel: KernelClient;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const kernel: KernelClient = {
    async rpc<T = JsonValue>(ns: string, method: string, args: JsonObject = {}): Promise<T> {
      calls.push({ ns, method, args });
      const key = `${ns}/${method}`;
      if (!(key in responses)) throw new Error(`no canned response: ${key}`);
      return responses[key] as T;
    },
    stream() {
      return {
        async *[Symbol.asyncIterator](): AsyncIterator<JsonValue> {
          await Promise.resolve();
        },
      };
    },
    events(): AsyncIterable<KernelEvent> {
      return {
        async *[Symbol.asyncIterator](): AsyncIterator<KernelEvent> {
          await Promise.resolve();
        },
      };
    },
    status: () => ({
      state: "ready",
      version: "0.6.0",
      dshVersion: "0.4.0-rc.2",
      latencyMs: 1,
      generation: 1,
    }),
    subscribeStatus: () => () => undefined,
  };
  return { kernel, calls };
}

const RESPONSES: Record<string, JsonValue> = {
  "memory/list": {
    memories: [
      {
        id: "mem-1",
        content: "用户偏好简洁的中文回答",
        tags: ["偏好", "工作"],
        enabled: true,
        weight: 2,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
        hasEmbedding: true,
      },
      {
        id: "mem-2",
        content: "第二条",
        tags: [],
        enabled: false,
        weight: 1,
        createdAt: "",
        updatedAt: "",
        hasEmbedding: false,
      },
    ],
    total: 2,
  },
  "memory/save": {
    memory: {
      id: "mem-3",
      content: "新记忆",
      tags: ["主题"],
      enabled: true,
      weight: 1.5,
      createdAt: "2026-01-05T00:00:00.000Z",
      updatedAt: "2026-01-05T00:00:00.000Z",
      hasEmbedding: true,
    },
    created: true,
  },
  "memory/delete": { deleted: true },
  "memory/search": {
    query: "偏好",
    results: [
      {
        id: "mem-1",
        content: "用户偏好简洁的中文回答",
        tags: ["偏好"],
        weight: 2,
        updatedAt: "2026-01-02T00:00:00.000Z",
        similarity: 0.812,
        score: 0.987,
      },
    ],
    total: 1,
  },
  "memory/tags": {
    tags: [
      { tag: "工作", count: 2 },
      { tag: "偏好", count: 1 },
    ],
  },
  "memory/reembed": { total: 3, updated: 1, skipped: 2 },
};

describe("memory/api wire 实参形状（顶层键 = 内核形参名）", () => {
  it("list {} · tags {} · reembed {}：零参方法不发多余键，返回按 MemoryView / TagCount 归一", async () => {
    const { kernel, calls } = createRecorder(RESPONSES);

    const list = await api.list(kernel);
    expect(calls[0]).toEqual({ ns: "memory", method: "list", args: {} });
    expect(list.total).toBe(2);
    expect(list.memories[0]).toEqual({
      id: "mem-1",
      content: "用户偏好简洁的中文回答",
      tags: ["偏好", "工作"],
      enabled: true,
      weight: 2,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
      hasEmbedding: true,
    });

    const tags = await api.tags(kernel);
    expect(calls[1]).toEqual({ ns: "memory", method: "tags", args: {} });
    expect(tags).toEqual([
      { tag: "工作", count: 2 },
      { tag: "偏好", count: 1 },
    ]);

    const re = await api.reembed(kernel);
    expect(calls[2]).toEqual({ ns: "memory", method: "reembed", args: {} });
    expect(re).toEqual({ total: 3, updated: 1, skipped: 2 });
  });

  it("save {memory}：新建不带 id、编辑带 id/createdAt；负载字段原样（content/tags/enabled/weight）", async () => {
    const { kernel, calls } = createRecorder(RESPONSES);

    const created = await api.save(kernel, {
      content: "新记忆",
      tags: ["主题"],
      enabled: true,
      weight: 1.5,
    });
    expect(calls[0]).toEqual({
      ns: "memory",
      method: "save",
      args: { memory: { content: "新记忆", tags: ["主题"], enabled: true, weight: 1.5 } },
    });
    expect(created.created).toBe(true);
    expect(created.memory?.id).toBe("mem-3");

    await api.save(kernel, {
      id: "mem-1",
      content: "改过的内容",
      tags: ["偏好"],
      enabled: false,
      weight: 2,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    expect(calls[1]).toEqual({
      ns: "memory",
      method: "save",
      args: {
        memory: {
          id: "mem-1",
          content: "改过的内容",
          tags: ["偏好"],
          enabled: false,
          weight: 2,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      },
    });
  });

  it("delete {id}", async () => {
    const { kernel, calls } = createRecorder(RESPONSES);
    const deleted = await api.remove(kernel, "mem-1");
    expect(calls[0]).toEqual({ ns: "memory", method: "delete", args: { id: "mem-1" } });
    expect(deleted).toBe(true);
  });

  it("search {query,options}：options={topK,tags,includeDisabled}（wire 同名）", async () => {
    const { kernel, calls } = createRecorder(RESPONSES);

    const res = await api.search(kernel, "偏好", {
      topK: 5,
      tags: ["偏好", "工作"],
      includeDisabled: true,
    });
    expect(calls[0]).toEqual({
      ns: "memory",
      method: "search",
      args: { query: "偏好", options: { topK: 5, tags: ["偏好", "工作"], includeDisabled: true } },
    });
    expect(res.query).toBe("偏好");
    expect(res.total).toBe(1);
    expect(res.results[0]).toMatchObject({
      id: "mem-1",
      weight: 2,
      similarity: 0.812,
      score: 0.987,
      tags: ["偏好"],
    });

    // 无 tags / 无 topK：不发送这两个键
    await api.search(kernel, "偏好", { includeDisabled: false });
    expect(calls[1]?.args).toEqual({ query: "偏好", options: { includeDisabled: false } });
  });
});

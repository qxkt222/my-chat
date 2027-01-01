// kernel/streams.ts — stream(ns, method, args) 的 AsyncIterable 包装（F8：流只走 mux）。
// 取消语义：AbortSignal 触发 → 向 mux 发 cancel 帧并结束迭代；正常 end → finally 里 cancel() 为 no-op。

import type { Mux } from "./mux";
import type { JsonObject, JsonValue } from "./types";

/**
 * 打开一条内核流。`opts.signal` 中止时取消服务端流。
 * @param mux 内核 mux 单例
 * @param ns 命名空间；@param method 方法名（如 `searchStream`、`observeEvent`）
 */
export async function* streamOverMux(
  mux: Mux,
  ns: string,
  method: string,
  args: JsonObject = {},
  opts: { signal?: AbortSignal } = {}
): AsyncGenerator<JsonValue, void, undefined> {
  const isAborted = (): boolean => opts.signal?.aborted === true;
  if (isAborted()) return;
  const stream = mux.open(`${ns}/${method}`, args);
  const onAbort = (): void => {
    stream.cancel();
  };
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for await (const value of stream) {
      if (isAborted()) break;
      yield value;
    }
  } finally {
    opts.signal?.removeEventListener("abort", onAbort);
    stream.cancel();
  }
}

/** 收集整条流为数组（小结果/测试用；大流勿用）。 */
export async function collectStream(iterable: AsyncIterable<JsonValue>): Promise<JsonValue[]> {
  const out: JsonValue[] = [];
  for await (const value of iterable) out.push(value);
  return out;
}

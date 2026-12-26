// src/test/helpers.ts — 测试共享工具（仅供 *.test.ts(x) 引用）

/** 固定时间戳：需要确定性断言（快照/精确比较）的用例使用 */
export function fixedNowISO(): string {
  return "2026-10-31T00:00:00.000Z";
}

/** 当前时间戳：与原各测试文件内的 `new Date().toISOString()` 实现等价 */
export function nowISO(): string {
  return new Date().toISOString();
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

/** 手动控制 resolve/reject 的 promise（用于精确制造 await 窗口） */
export function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

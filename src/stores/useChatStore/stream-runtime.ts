// stores/useChatStore/stream-runtime.ts — 流式合帧与收尾等待器（从 useChatStore.ts 拆出）
//
// 合帧算法在 lib/stream-batcher.ts；这里只持有「哪个 store 接收增量」的回调
// （由入口文件在 create() 之后注入，避免子模块反向 import store 形成环）。
import { createStreamBatcher, type StreamDelta } from "@/lib/stream-batcher";

type ApplyBatch = (batch: Map<string, StreamDelta>) => void;

let applyBatch: ApplyBatch | null = null;

/** 流式 token 合帧(rAF):每个 requestId 待刷新的 token 累积,每帧最多一次 set。
 *  finish()/cancel 前需 flush 挂起帧,否则最后一批 token 会丢。 */
const streamBatcher = createStreamBatcher<string>((batch) => {
  applyBatch?.(batch);
});

/** 入口组装完成后注入 store 写入逻辑（与拆分前 flush 回调等价） */
export function installChatStreamApplier(fn: ApplyBatch): void {
  applyBatch = fn;
}

/** 累加一条流式增量（正文/思考共用同一条合帧通路） */
export function addChatStreamDelta(requestId: string, delta: StreamDelta): void {
  streamBatcher.add(requestId, delta);
}

/** 立即刷新挂起的流式帧(供 finish/cancel 在读取最终值前调用) */
export function flushPendingStreams(): void {
  streamBatcher.flush();
}

/** requestId → sendMessage 的收尾回调。回调在最终正文写入会话 store 之后触发，
 *  让发送 Promise 的 resolve 时间点 = 正文可被读到的时刻 (T-021)。 */
const streamSettlers = new Map<string, (finalText: string) => void>();

/** 为一条流登记收尾等待器 */
export function registerStreamSettler(
  requestId: string,
  resolve: (finalText: string) => void
): void {
  streamSettlers.set(requestId, resolve);
}

/** 收尾某条流：把最终正文交给等待中的 sendMessage（重复调用安全） */
export function settleStream(requestId: string, finalText: string): void {
  const settle = streamSettlers.get(requestId);
  if (!settle) return;
  streamSettlers.delete(requestId);
  settle(finalText);
}

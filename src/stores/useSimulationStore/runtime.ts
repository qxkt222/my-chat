// stores/useSimulationStore/runtime.ts — 流式合帧单例（从 useSimulationStore.ts 拆出）
//
// 合帧实现本身在 lib/stream-batcher.ts；这里只持有「哪个 store 接收增量」的
// 回调，由入口文件在 create() 之后注入，避免子模块反向 import store 形成环。
import { createStreamBatcher, type StreamDelta } from "@/lib/stream-batcher";

type ApplyBatch = (batch: Map<string, StreamDelta>) => void;

let applyBatch: ApplyBatch | null = null;

const simStreamBatcher = createStreamBatcher<string>((batch) => {
  applyBatch?.(batch);
});

/** 入口组装完成后注入 store 写入逻辑（与拆分前 flush 回调等价） */
export function installSimulationStreamApplier(fn: ApplyBatch): void {
  applyBatch = fn;
}

/** 累加一条流式增量（key = assistant 消息 id） */
export function addSimStreamDelta(requestId: string, delta: StreamDelta): void {
  simStreamBatcher.add(requestId, delta);
}

/** 立即刷新挂起的流式帧（finish/cancel 在读取最终值前调用） */
export function flushSimStreams(): void {
  simStreamBatcher.flush();
}

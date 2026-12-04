// stores/tavern/runtime.ts — 流式合帧 / 在途生成登记 / 后台写回队列（从 useTavernStore.ts 拆出）
//
// 这些都是「模块级单例状态」，不属于 zustand state。放这里让各 action 子模块共用；
// 合帧的写入回调由入口文件注入，避免子模块反向 import store 形成环。
import { logDiag } from "@/lib/tauri";
import { createStreamBatcher, type StreamDelta } from "@/lib/stream-batcher";
import type { ActiveGeneration } from "./types";

type ApplyBatch = (batch: Map<string, StreamDelta>) => void;

let applyBatch: ApplyBatch | null = null;

/** 流式 token 合帧(rAF):key = assistant 消息 id。
 *  每 token 只进待写缓冲,动画帧内一次 set —— 与工作模式同一套语义(审计 SRC-03)。 */
const tavernStreamBatcher = createStreamBatcher<string>((batch) => {
  applyBatch?.(batch);
});

export function installTavernStreamApplier(fn: ApplyBatch): void {
  applyBatch = fn;
}

/** 累加一条流式增量（key = assistant 消息 id） */
export function addTavernStreamDelta(requestId: string, delta: StreamDelta): void {
  tavernStreamBatcher.add(requestId, delta);
}

/** 立即刷新挂起的流式帧（finish/cancel 在读取最终值前调用） */
export function flushTavernStreams(): void {
  tavernStreamBatcher.flush();
}

/**
 * 当前在途生成的收尾入口(T-026)。
 *
 * cancelGeneration 是全局同步动作,拿不到各生成链路里闭包内的 finish();
 * 旧实现取消时只清 isStreaming,cancelChat 又立刻删 handler → Rust 取消后
 * 补发的 done 到不了 onDone,finish 永不执行,磁盘留下 content:""。
 *
 * 每次生成开始时把同一份 finish 登记在这里:取消时直接调用它,先 flush 合帧、
 * 把已生成正文/思考写回消息再 saveConv。finish 自己的 finished 守卫保证取消
 * 宽限窗口内迟到的 done 不会二次落盘。
 */
let activeGeneration: ActiveGeneration | null = null;

export function getActiveGeneration(): ActiveGeneration | null {
  return activeGeneration;
}

export function setActiveGeneration(gen: ActiveGeneration | null): void {
  activeGeneration = gen;
}

/**
 * 同一会话「读最新 → 合并字段 → 落盘」的串行化队列。
 *
 * 后台任务(自动摘要 / 自动翻译)在 await 期间,会话可能已被发送消息、另一个
 * 后台任务更新或被删除。旧实现用 await 前的快照整对象回写,会把这些更新一起
 * 抹掉(T-002)。现在任务完成后都按 id 重取最新会话、只合并自己负责的字段;
 * 同一会话的写回再串成队列——否则两个任务可能各自读到同一份旧 state 再先后
 * 覆盖,摘要与翻译同开时仍会互相吞掉。
 */
const convPatchQueues = new Map<string, Promise<void>>();

export function enqueueConvPatch(convId: string, run: () => Promise<void>): Promise<void> {
  const prev = convPatchQueues.get(convId) ?? Promise.resolve();
  const next = prev.then(run).catch((e: unknown) => {
    logDiag(`Tavern background patch error (${convId}): ${String(e)}`);
  });
  convPatchQueues.set(convId, next);
  void next.then(() => {
    if (convPatchQueues.get(convId) === next) convPatchQueues.delete(convId);
  });
  return next;
}

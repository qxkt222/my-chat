import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { ChatRequest, StreamEvent } from "@/types";
import { logDiag } from "./diag";

// ── Chat ────────────────────────────────────────────────
// Each in-flight stream is keyed by its frontend-generated request_id,
// so multiple models can stream in parallel (one question → N answers).
interface StreamHandlers {
  onToken: (d: string) => void;
  /** Reasoning/thinking tokens from reasoning models */
  onReasoning?: ((d: string) => void) | undefined;
  onDone: (cache?: { hit: number; miss: number }) => void;
  onError: (e: string) => void;
}

let chatUnlisten: UnlistenFn | null = null;
// in-flight listen() promise —— 必须缓存它本身而不只是 resolve 后的 unlisten：
// useChatStore 的多模型对比用 Promise.all 在同一 tick 并发调用 streamChat，
// 只缓存结果的旧实现会让每个并发调用各注册一个 chat-stream 监听。
let listenPromise: Promise<UnlistenFn> | null = null;
const streams = new Map<string, StreamHandlers>();

// 取消宽限窗口(T-026):cancel_chat 发出后,Rust 的流循环会在下一个检查点看到
// 取消标记并补发一次 done(chat.rs 的 run_sse_stream)。旧实现在收到取消的同一
// tick 就 markTerminated + 删 handler,那次 done 永远到不了 onDone —— 酒馆的
// finish() 因此不执行,磁盘留下 content:"" 而 variants 还是旧文。
// 这里把 handler 保留一个短窗口:done 先到就按正常路径收尾;窗口过期才丢弃
// 迟到事件(此时取消方已显式落盘,不再依赖 done)。
const CANCEL_DONE_GRACE_MS = 500;
const cancelGraceTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearCancelGrace(requestId: string): void {
  const timer = cancelGraceTimers.get(requestId);
  if (timer !== undefined) {
    clearTimeout(timer);
    cancelGraceTimers.delete(requestId);
  }
}

// 已经收到终止事件（done）或已失败/取消的 requestId。重复的 done 事件
// （Rust 在部分路径会发两次）与同一 requestId 的迟到事件只处理一次。
// 有上限：长会话里 requestId 只增不减，但真正需要记住的只有最近这些。
const terminatedRequests = new Set<string>();
const MAX_TERMINATED_REQUESTS = 256;

function markTerminated(requestId: string): void {
  terminatedRequests.add(requestId);
  while (terminatedRequests.size > MAX_TERMINATED_REQUESTS) {
    const oldest = terminatedRequests.values().next().value;
    if (oldest === undefined) break;
    terminatedRequests.delete(oldest);
  }
}

type ChatStreamPayload = StreamEvent & {
  request_id?: string;
  cache_hit_tokens?: number;
  cache_miss_tokens?: number;
};

function handleChatStream(event: { payload: ChatStreamPayload }): void {
  const { request_id, done, content, reasoning, cache_hit_tokens, cache_miss_tokens } =
    event.payload;
  if (!request_id) return;
  if (terminatedRequests.has(request_id)) return;
  const h = streams.get(request_id);
  if (!h) return; // Unknown/aborted stream
  if (done) {
    // 先删 handler 再回调：同一 tick/后续到达的重复 done 不会再触发一次。
    markTerminated(request_id);
    streams.delete(request_id);
    // 非 SSE 模板路径/部分服务端会把整段回复塞进 done 事件。这里先按普通
    // token 交付再 onDone —— 否则正文既不显示、也不会经 finish() 落库。
    if (reasoning) h.onReasoning?.(reasoning);
    if (content) h.onToken(content);
    h.onDone(
      cache_hit_tokens || cache_miss_tokens
        ? { hit: cache_hit_tokens || 0, miss: cache_miss_tokens || 0 }
        : undefined
    );
  } else {
    if (reasoning) h.onReasoning?.(reasoning);
    if (content) h.onToken(content);
  }
}

function ensureListener(): Promise<void> {
  // 已完成注册的快速路径：整个会话只需要这一个监听。
  if (chatUnlisten) return Promise.resolve();
  if (!listenPromise) {
    listenPromise = listen<ChatStreamPayload>("chat-stream", handleChatStream)
      .then((un) => {
        chatUnlisten = un;
        return un;
      })
      .catch((e: unknown) => {
        // 注册失败：清掉缓存的 promise，否则之后每次 streamChat 都会拿到
        // 同一个已 rejected 的 promise，永远无法重试。
        listenPromise = null;
        throw e;
      });
  }
  return listenPromise.then(() => undefined);
}

export async function streamChat(
  request: ChatRequest,
  requestId: string,
  handlers: {
    onToken: (d: string) => void;
    onReasoning?: (d: string) => void;
    onDone: (cache?: { hit: number; miss: number }) => void;
    onError: (e: string) => void;
  }
): Promise<void> {
  const { onToken, onReasoning, onDone, onError } = handlers;
  // 新流（requestId 理论上唯一）若复用了曾终止的 id，需要重新接受事件。
  // 同时清掉可能还在等待的取消宽限计时，避免新流被上一轮的计时器误杀。
  clearCancelGrace(requestId);
  terminatedRequests.delete(requestId);
  streams.set(requestId, { onToken, onReasoning, onDone, onError });

  // Report any failure in this layer to the backend log so the root cause
  // can be read from chat_errors.log even when stream_chat never runs.
  const diag = (stage: string, e: unknown) => {
    const msg = `${stage} err=${JSON.stringify(String(e ?? "null"))} url=${request.model_config.api_url} model=${request.model_config.model}`;
    logDiag(msg);
  };

  try {
    await ensureListener();
  } catch (e) {
    diag("listen", e);
    markTerminated(requestId);
    streams.delete(requestId);
    onError(String(e));
    return;
  }
  try {
    await invoke("stream_chat", { request: { ...request, request_id: requestId } });
  } catch (e) {
    diag("invoke", e);
    markTerminated(requestId);
    streams.delete(requestId);
    onError(String(e));
  }
}

/** Cancel a specific stream (true abort: signals Rust + drops the listener) */
export function cancelChat(requestId: string): void {
  // 先发取消请求（Rust 侧有取消标记），handler 暂不删除：取消路径上 Rust 仍会
  // 补发一次 done，onDone 里的 finish() 才是「半截正文落盘」的正常收尾(T-026)。
  invoke("cancel_chat", { requestId }).catch((e: unknown) => {
    // 取消失败意味着那条流可能还在跑 —— 必须留痕，否则用户以为停了其实没停
    logDiag(`cancel_chat failed: ${String(e)} request_id=${requestId}`);
  });

  // 没有在途 handler（已结束/从未开始）：直接终止，没有 done 可等。
  if (!streams.has(requestId)) {
    markTerminated(requestId);
    return;
  }
  // 重复点停止：沿用第一次的宽限窗口，不重置计时。
  if (cancelGraceTimers.has(requestId)) return;

  const timer = setTimeout(() => {
    cancelGraceTimers.delete(requestId);
    // 窗口过期仍没有 done：丢弃迟到事件，不能回调已取消请求的 handler。
    markTerminated(requestId);
    streams.delete(requestId);
  }, CANCEL_DONE_GRACE_MS);
  cancelGraceTimers.set(requestId, timer);
}

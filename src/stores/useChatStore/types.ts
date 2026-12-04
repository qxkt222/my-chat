// stores/useChatStore/types.ts — 工作模式 store 的状态类型（从 useChatStore.ts 拆出）
import type { StoreApi } from "zustand";

export interface ChatState {
  /** True while at least one model is streaming */
  isStreaming: boolean;
  /** Content per in-flight stream, keyed by request id */
  streamingContent: Record<string, string>;
  /** Reasoning/thinking text per in-flight stream */
  streamingReasoning: Record<string, string>;
  /** Error text per in-flight stream (F4: kept separate from content) */
  streamErrors: Record<string, string>;
  /** 错误分类 per in-flight stream（错误命名化：rate_limit/timeout/…） */
  streamErrorKinds: Record<string, string>;
  /** request ids of all in-flight streams */
  activeStreams: string[];
  /** msgId → {requestId, convId} 映射：流式期间前端气泡直接读 streamingContent，
   *  conversations 数组保持不动（P1-1：流式不再每 250ms 重写数组/落盘） */
  streamMsgMap: Record<string, { requestId: string; convId: string }>;
  /** 正在做上下文压缩的会话：期间 sendMessage / regenerate 一律拒绝 (T-019) */
  compressingConvIds: string[];
  /** 工作模式自动记忆(记忆卡):历史超阈值自动摘要注入上下文(默认关,防意外耗 token) */
  workAutoSummarize: boolean;
  /** 临时会话(免记忆):开启时本次会话完全不读写记忆(ChatGPT Memory 临时对话) */
  workTempMode: boolean;

  sendMessage: (
    content: string,
    models: {
      api_url: string;
      api_key: string;
      model: string;
      name: string;
      temperature?: number | null;
      max_tokens?: number | null;
    }[],
    systemPrompt?: string,
    knowledgeContext?: string,
    /** 重新生成专用:不新增 user 消息(行业标准:replay the last turn,
     *  user 消息保持不动,只替换 AI 回复)——避免旧 user + 新 user 重复 */
    opts?: {
      skipUserAppend?: boolean;
      /** T-034: 钉住的发送目标会话；缺省仍取当前 activeId（兼容旧调用）。
       *  预处理期间用户切走会话时，消息不会落到新会话。 */
      convId?: string | undefined;
    }
  ) => Promise<string>;
  cancelGeneration: (requestId?: string) => void;
  /** 重新生成：传 msgId 时只重生成该气泡（并用它的模型）；
   *  不传时保持旧行为「重生成最后一轮 assistant」。 */
  regenerate: (msgId?: string) => Promise<void>;
  /** Context compression (Chatbox): summarize history, clear old messages, seed summary */
  compressContext: () => Promise<void>;
  /** 工作模式自动记忆(记忆卡):回合完成后检查,历史超阈值自动总结合并进 conv.summary */
  summarizeIfNeeded: (convId: string) => Promise<void>;
  setWorkAutoSummarize: (on: boolean) => void;
  setWorkTempMode: (on: boolean) => void;
}

export type ChatSet = StoreApi<ChatState>["setState"];
export type ChatGet = StoreApi<ChatState>["getState"];

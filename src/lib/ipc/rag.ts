import { invoke } from "@tauri-apps/api/core";

// ── RAG ─────────────────────────────────────────────────

/** 结构化检索结果(RAG 引用回链+摘录:来源卡用 kb/file 打开原文) */
export interface RagResult {
  chunk_id: string;
  content: string;
  /** 0..=1 归一化相关度（T-068） */
  score: number;
  /** 分数来源：bm25 / cosine / rrf */
  score_kind?: "bm25" | "cosine" | "rrf";
  kb_name: string;
  file_name: string;
}

/**
 * 结构化检索:返回候选片段数组(替代旧的纯文本上下文)。
 * mode: bm25 / vector / hybrid(双模式检索分流——找文档走单轨更快)。
 * provider: keyword(本地哈希)或 openai(需 apiKey)。
 */
export function ragSearch(
  query: string,
  opts?: {
    kbId?: string;
    topK?: number;
    mode?: "bm25" | "vector" | "hybrid";
    provider?: "keyword" | "openai";
    apiKey?: string;
  }
): Promise<RagResult[]> {
  return invoke("rag_search", {
    query: {
      query,
      kb_id: opts?.kbId || null,
      top_k: opts?.topK || 3,
      provider: opts?.provider || "keyword",
      api_key: opts?.apiKey || null,
      mode: opts?.mode || "hybrid",
    },
  });
}

/** LLM rerank(重排):取候选 top-N,喂给配置的模型按相关性打分排序,返回重排后的下标 */
export function ragRerank(
  query: string,
  candidates: string[],
  modelConfig: { api_url: string; api_key: string; model: string }
): Promise<number[]> {
  return invoke("rag_rerank", {
    query,
    candidates,
    apiUrl: modelConfig.api_url,
    apiKey: modelConfig.api_key,
    model: modelConfig.model,
  });
}
export function ragIndexDocument(kbId: string, fileId: string, content: string): Promise<number> {
  return invoke("rag_index_document", {
    req: { kb_id: kbId, file_id: fileId, content, chunk_size: 500, overlap: 50 },
  });
}
/** OpenAI 嵌入索引(接线闲置能力:rag_index_with_openai 此前无前端入口) */
export function ragIndexWithOpenai(
  kbId: string,
  fileId: string,
  content: string,
  apiKey: string
): Promise<number> {
  return invoke("rag_index_with_openai", {
    req: { kb_id: kbId, file_id: fileId, content, chunk_size: 500, overlap: 50 },
    apiKey,
  });
}
export function ragDeleteKb(kbId: string): Promise<void> {
  return invoke("delete_kb", { id: kbId });
}

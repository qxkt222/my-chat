// components/chat/conv-knowledge.ts — 会话级知识库挂载。
//
// 两件事：
//   1. 「会话 → 挂载的知识库 id 列表」的本地持久化（后端 Conversation 目前
//      没有 kb_ids 字段，先按会话 id 存 localStorage；接口稳定，后续换后端
//      只需改 load/save）。
//   2. 发送时的检索注入：对每个挂载的知识库各检索一次，合并去重后可选
//      rerank，拼成注入上下文。ChatInput 的发送链路与「编辑重发」共用这里，
//      避免两条路径的注入行为漂移。

import { logDiag, ragRerank, ragSearch, type RagResult } from "@/lib/tauri";

const KEY_PREFIX = "conv_kb:";

/** 空/坏数据一律返回 []；列表里只保留非空字符串。 */
export function getConvKnowledgeIds(convId: string | null | undefined): string[] {
  if (!convId) return [];
  try {
    const raw = localStorage.getItem(KEY_PREFIX + convId);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((x): x is string => typeof x === "string" && !!x.trim()))];
  } catch {
    return [];
  }
}

/** 保存挂载列表（去重）；空列表删除 key，避免残留空数组。 */
export function setConvKnowledgeIds(convId: string, ids: string[]): string[] {
  const unique = [...new Set(ids.filter((id) => !!id.trim()))];
  try {
    if (unique.length === 0) localStorage.removeItem(KEY_PREFIX + convId);
    else localStorage.setItem(KEY_PREFIX + convId, JSON.stringify(unique));
  } catch {
    /* 存储不可用时仅本次不持久化 */
  }
  return unique;
}

export interface KnowledgeContextOptions {
  mode: "bm25" | "vector" | "hybrid";
  /** 每个知识库取的候选数，默认 5 */
  topK?: number;
  rerank?: boolean;
  model?: { api_url: string; api_key: string; model: string } | undefined;
}

export interface KnowledgeContextResult {
  context: string | undefined;
  sources: RagResult[];
}

/**
 * 多知识库检索 + 合并去重 + 可选 rerank。
 *
 * 单个知识库检索失败不拖垮整轮：记录日志后跳过，其余知识库照常注入。
 * 全部失败时返回空上下文（发送继续，不带知识）。
 */
export async function buildKnowledgeContext(
  query: string,
  kbIds: string[],
  opts: KnowledgeContextOptions
): Promise<KnowledgeContextResult> {
  const topK = opts.topK ?? 5;
  let sources: RagResult[] = [];

  for (const kbId of kbIds) {
    try {
      const found = await ragSearch(query, { kbId, topK, mode: opts.mode });
      sources = sources.concat(found);
    } catch (e: unknown) {
      logDiag(`knowledge inject failed (${kbId}): ${String(e)}`);
    }
  }

  // 多知识库 / 多片段时按 content 去重，保留首次出现的顺序
  const seen = new Set<string>();
  sources = sources.filter((s) => {
    if (seen.has(s.content)) return false;
    seen.add(s.content);
    return true;
  });

  if (opts.rerank && opts.model && sources.length > 1) {
    try {
      const order = await ragRerank(
        query,
        sources.map((s) => s.content),
        opts.model
      );
      if (order.length > 0) {
        const byOrder = order
          .map((i) => sources[i])
          .filter((s): s is RagResult => !!s)
          .concat(sources.filter((_, i) => !order.includes(i)));
        sources = byOrder;
      }
    } catch {
      /* rerank 失败静默，用原始顺序 */
    }
  }

  sources = sources.slice(0, Math.max(topK, 5));
  if (sources.length === 0) return { context: undefined, sources };
  const context = sources
    .map((s) => s.content)
    .join("\n\n---\n\n")
    .slice(0, 9000);
  return { context, sources };
}

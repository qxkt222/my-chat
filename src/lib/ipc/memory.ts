import { invoke } from "@tauri-apps/api/core";

// ── Memory (白盒记忆) ───────────────────────────────────
export function memList(): Promise<unknown[]> {
  return invoke("mem_list");
}
export function memSave(memory: object): Promise<void> {
  return invoke("mem_save", { memory });
}
export function memDelete(id: string): Promise<void> {
  return invoke("mem_delete", { id });
}
/** 向量记忆检索(27/41):相关性+新鲜度+重要性三维打分,返回带分数的记忆 */
export function memSearch(
  query: string,
  topK = 3
): Promise<{ id: string; content: string; score: number }[]> {
  return invoke("mem_search", { query, topK });
}

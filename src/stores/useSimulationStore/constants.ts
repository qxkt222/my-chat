// stores/useSimulationStore/constants.ts — 持久化 key 与行为阈值（从 useSimulationStore.ts 拆出）
import type { SimType } from "@/types";

/** 自动记忆(记忆卡,对齐酒馆 Summarize)开关持久化 */
export const AUTO_SUMMARIZE_KEY = "sim_auto_summarize";
/** 惰性状态同步:距上次同步 N 次推演后自动刷一次 */
export const LAZY_SYNC_INTERVAL = 5;

/** 推演类型徽标文案(新建会话标题前缀) */
export const TYPE_TITLE: Record<SimType, string> = {
  story: "剧情推演",
  sandbox: "世界沙盒",
  tactical: "战术行动",
};

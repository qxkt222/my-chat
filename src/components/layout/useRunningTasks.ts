// components/layout/useRunningTasks.ts — 壳层共享的「运行中任务」清单。
//
// Topbar 只显示一个圆点，StatusBar 要列出具体条目；两处若各自拼一遍
// store 组合，新增一种流式来源（如绘图队列）时必有一处漏掉。这里把
// 「什么算运行中」收成唯一清单，两边只消费结果。

import { useChatStore } from "@/stores/useChatStore";
import { useSimulationStore } from "@/stores/useSimulationStore";
import { useTavernStore } from "@/stores/useTavernStore";
import { useTeamStore } from "@/stores/useTeamStore";

export interface RunningTask {
  /** 稳定 id，供列表 key */
  id: "team" | "stream";
  /** i18n key；不在钩子里取 t，避免文案变化导致重渲染 */
  labelKey: string;
}

/** 当前运行中的任务。没有则返回空数组（调用方据此显示「就绪」）。 */
export function useRunningTasks(): RunningTask[] {
  const teamRunning = useTeamStore((s) => s.running);
  // 对话 / 角色扮演 / 推演 的流式生成在壳层看来是同一件事：模型正在出字。
  const chatStreaming = useChatStore((s) => s.isStreaming);
  const tavernStreaming = useTavernStore((s) => s.isStreaming);
  const simulationStreaming = useSimulationStore((s) => s.isStreaming);
  const streaming = chatStreaming || tavernStreaming || simulationStreaming;

  const tasks: RunningTask[] = [];
  if (teamRunning) tasks.push({ id: "team", labelKey: "activity.teamRun" });
  if (streaming) tasks.push({ id: "stream", labelKey: "activity.streaming" });
  return tasks;
}

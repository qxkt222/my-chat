import { invoke } from "@tauri-apps/api/core";
import type { TeamConfig, TeamRunRequest } from "@/types";

// ── 多智能体团队 ──────────────────────────────────────────

export function teamList(): Promise<TeamConfig[]> {
  return invoke("team_list");
}

/** 新建或更新（按 id）。时间戳由调用方生成 ISO 字符串。 */
export function teamSave(team: TeamConfig): Promise<void> {
  return invoke("team_save", { team });
}

export function teamGet(id: string): Promise<TeamConfig | null> {
  return invoke("team_get", { id });
}

export function teamDelete(id: string): Promise<void> {
  return invoke("team_delete", { id });
}

/** 启动一轮团队运行；过程通过 `team-stream` 事件推送。 */
export function teamRun(req: TeamRunRequest): Promise<void> {
  return invoke("team_run", { request: req });
}

/** 用户批准把一次性子体转正。 */
export function teamPromote(teamId: string, workerId: string): Promise<void> {
  return invoke("team_promote", { teamId, workerId });
}

/** 驳回转正建议（不改配置，只为给前端一条明确回执）。 */
export function teamDismissPersist(teamId: string, workerId: string): Promise<void> {
  return invoke("team_dismiss_persist", { teamId, workerId });
}

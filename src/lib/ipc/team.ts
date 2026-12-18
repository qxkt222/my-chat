import { invoke } from "@tauri-apps/api/core";
import type { TeamConfig, TeamRunRequest } from "@/types";
import { logDiag } from "./diag";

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

// ── 团队对话历史落库（B5-BE 提供；命令未就绪时静默降级） ──
//
// 历史是旁路能力：后端还没实现这两条命令时，工作区必须照常可用。
// 因此 wrapper 自己吞掉错误并返回默认值，调用方不需要再包 try/catch。

export interface TeamStoredMessage {
  role: string;
  content: string;
  created_at: string;
}

/** 追加一条历史消息。返回是否真的落库（false = 后端未就绪或写入失败）。 */
export async function teamSaveMessage(
  teamId: string,
  role: string,
  content: string,
  createdAt: string
): Promise<boolean> {
  try {
    await invoke("team_save_message", { teamId, role, content, createdAt });
    return true;
  } catch (e) {
    logDiag(`team_save_message failed: ${String(e)}`);
    return false;
  }
}

/** 读取某团队的历史消息；命令不存在或读取失败时返回空数组。 */
export async function teamListMessages(teamId: string): Promise<TeamStoredMessage[]> {
  try {
    const rows = await invoke<TeamStoredMessage[]>("team_list_messages", { teamId });
    return Array.isArray(rows) ? rows : [];
  } catch (e) {
    logDiag(`team_list_messages failed: ${String(e)}`);
    return [];
  }
}

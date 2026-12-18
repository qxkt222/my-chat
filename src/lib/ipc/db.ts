import { invoke } from "@tauri-apps/api/core";
import type { DbConvDto, DbMsgDto, DbModelDto, DbSkillDto } from "@/types";

// ── 创建类 IPC 的输入类型 ────────────────────────────────
// 之前统一用 Partial<Dto>，于是 dbCreateConv({}) 也能编译，运行时才在 Rust 侧
// 报缺字段/写出一条空会话。创建接口的必填字段必须与 Rust 结构体对齐。
export type DbConvCreateInput = Pick<
  DbConvDto,
  "id" | "title" | "model_name" | "system_prompt" | "created_at" | "updated_at"
> &
  Partial<
    Pick<DbConvDto, "character_id" | "persona_id" | "summary" | "summary_msg_count" | "work_mode">
  >;

export type DbMsgCreateInput = Pick<
  DbMsgDto,
  "id" | "conv_id" | "role" | "content" | "timestamp" | "token_count"
> &
  Partial<Pick<DbMsgDto, "model" | "reasoning" | "seq" | "error" | "error_kind" | "bookmarked">>;

/** save_model 用 name 作主键，没有单独的 id 字段 —— 六个字段都必填 */
export type DbModelSaveInput = DbModelDto;

export type DbSkillCreateInput = Pick<
  DbSkillDto,
  | "id"
  | "name"
  | "description"
  | "system_prompt"
  | "model"
  | "temperature"
  | "category"
  | "tags_json"
  | "created_at"
  | "updated_at"
> &
  Partial<Pick<DbSkillDto, "tools_json" | "memory_tags" | "lite_enabled">>;

// ── DB: Conversations ────────────────────────────────────
export function dbCreateConv(conv: DbConvCreateInput): Promise<void> {
  return invoke("create_conv", { conv });
}
export function dbListConvs(): Promise<DbConvDto[]> {
  return invoke("list_convs");
}
/** P1-3 启动批量化：一次返回全部会话 + 全部消息（替代 N+1 次 list_msgs） */
export function dbLoadAll(): Promise<{
  conversations: DbConvDto[];
  messages: Record<string, DbMsgDto[]>;
}> {
  return invoke("load_all");
}
export function dbDeleteConv(id: string): Promise<void> {
  return invoke("delete_conv", { id });
}
export function dbRenameConv(id: string, title: string, updatedAt: string): Promise<void> {
  return invoke("rename_conv", { id, title, updatedAt });
}
/** 批量删除会话:一次 IPC 删除多个会话及其消息 */
export function dbBatchDeleteConvs(ids: string[]): Promise<void> {
  return invoke("batch_delete_convs", { ids });
}
/** 消息书签:切换单条消息书签状态(长会话快速跳回) */
export function dbSetMsgBookmark(id: string, convId: string, bookmarked: boolean): Promise<void> {
  return invoke("set_msg_bookmark", { id, convId, bookmarked });
}
/** 自动记忆:持久化会话摘要 + 摘要时的消息数记账(轻量,不重写其他字段) */
export function dbUpdateConvSummary(
  id: string,
  summary: string,
  summaryMsgCount: number,
  updatedAt: string
): Promise<void> {
  return invoke("update_conv_summary", { id, summary, summaryMsgCount, updatedAt });
}
export function dbAddMsg(msg: DbMsgCreateInput): Promise<void> {
  return invoke("add_msg", { msg });
}
/** P1 热路径批量化：一次 IPC 插入多条消息 + 更新会话标题/时间戳 */
export function dbBatchAddMessages(
  convId: string,
  msgs: Partial<DbMsgDto>[],
  title: string,
  updatedAt: string
): Promise<void> {
  return invoke("batch_add_messages", { convId, msgs, title, updatedAt });
}
export function dbListMsgs(convId: string): Promise<DbMsgDto[]> {
  return invoke("list_msgs", { convId });
}
export function dbUpdateMsgContent(id: string, convId: string, content: string): Promise<void> {
  return invoke("update_msg_content", { id, convId, content });
}
export function dbUpdateMsgReasoning(id: string, convId: string, reasoning: string): Promise<void> {
  return invoke("update_msg_reasoning", { id, convId, reasoning });
}
export function dbUpdateMsgError(
  id: string,
  convId: string,
  error: string,
  errorKind: string = ""
): Promise<void> {
  return invoke("update_msg_error", { id, convId, error, errorKind });
}
export function dbDeleteLastAsmMsg(convId: string): Promise<void> {
  return invoke("delete_last_asm_msg", { convId });
}
export function dbClearMessages(convId: string): Promise<void> {
  return invoke("clear_messages", { convId });
}

// ── DB: Models / Settings ────────────────────────────────
export function dbSaveModel(model: DbModelSaveInput): Promise<void> {
  return invoke("save_model", { model });
}
export function dbListModels(): Promise<DbModelDto[]> {
  return invoke("list_models");
}
/** List models with API keys already decrypted on the Rust side */
export function dbListModelsDecrypted(): Promise<DbModelDto[]> {
  return invoke("list_models_decrypted");
}
export function dbDeleteModel(name: string): Promise<void> {
  return invoke("delete_model", { name });
}
export function dbDeleteAllModels(): Promise<void> {
  return invoke("delete_all_models");
}
export function dbGetSetting(key: string): Promise<string> {
  return invoke("get_setting", { key });
}
/** 批量读取设置（一次 IPC）；未知键由 Rust 返回空串。 */
export function dbGetSettings(keys: string[]): Promise<Record<string, string>> {
  return invoke("get_settings_batch", { keys });
}
export function dbSaveSetting(key: string, value: string): Promise<void> {
  return invoke("save_setting", { key, value });
}

// ── DB: Skills ───────────────────────────────────────────
export function dbCreateSkill(skill: DbSkillCreateInput): Promise<void> {
  return invoke("create_skill", { skill });
}
export function dbListSkills(): Promise<DbSkillDto[]> {
  return invoke("list_skills");
}
export function dbUpdateSkill(skill: Partial<DbSkillDto>): Promise<void> {
  return invoke("update_skill", { skill });
}
export function dbDeleteSkill(id: string): Promise<void> {
  return invoke("delete_skill_cmd", { id });
}

// ── DB: Status ───────────────────────────────────────────
export function dbGetStatus(): Promise<string> {
  return invoke("get_db_status");
}

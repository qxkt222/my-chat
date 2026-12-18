// commands/team/mod.rs — 多智能体团队编排
//
// 分层（按依赖方向，下层不依赖上层）：
//   llm       模型调用：非流式 chat completions + tool calling 解析
//   protocol  工具协议：worker → tool schema、派活/汇报/收工的调用定义
//   runner    agent loop：预算、步数、超时、取消、循环检测
//   manager   经理层：解析用户命令、决定派谁
//   worker    子体执行器：独立上下文、MCP 白名单、结果摘要回传
//   config    团队配置的 CRUD 命令
//
// `TeamConfig` / `WorkerSpec` 的数据结构在 `db::teams`（要落 sled），
// 本模块只做运行期编排。

pub mod budget;
pub mod config;
mod events;
pub mod llm;
pub mod manager;
pub mod protocol;
pub mod runner;
pub mod worker;

// Tauri 的 `#[tauri::command]` 宏会在命令旁边生成 `__cmd__*` /
// `__tauri_command_name_*` 两个私有项，`generate_handler!` 按模块路径查找它们。
// 单独 `pub use` 函数本体不够用，必须把这两个也一并导出（同 commands/db.rs）。
pub use config::{
    __cmd__team_delete, __cmd__team_get, __cmd__team_list, __cmd__team_list_messages,
    __cmd__team_save, __cmd__team_save_message, __tauri_command_name_team_delete,
    __tauri_command_name_team_get, __tauri_command_name_team_list,
    __tauri_command_name_team_list_messages, __tauri_command_name_team_save,
    __tauri_command_name_team_save_message, team_delete, team_get, team_list, team_list_messages,
    team_save, team_save_message,
};

pub use manager::{
    __cmd__team_dismiss_persist, __cmd__team_promote, __cmd__team_run,
    __tauri_command_name_team_dismiss_persist, __tauri_command_name_team_promote,
    __tauri_command_name_team_run, team_dismiss_persist, team_promote, team_run,
};

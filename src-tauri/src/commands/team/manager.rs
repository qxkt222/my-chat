// commands/team/manager.rs — 经理层与团队运行入口
//
// 经理**不干活**：它只解析用户要什么、决定派给谁、汇总子体交回来的结果。
// 它看到的「工具」就是子体和转正建议，不是 MCP。
//
// 事件走 `team-stream`，`kind` 区分阶段：
//   manager_message  经理说了一句话（一次完整回复，由前端做打字机）
//   worker_start     开始跑某个子体
//   worker_done      子体完成（带完整 WorkerResult，供详情树展开）
//   persist_proposal 经理建议把某个子体转正，等用户决定
//   done             本次运行结束
//   error            出错了
//
// 取消复用 `chat-stream` 那套 request_id 机制：前端调同一个 `cancel_chat`，
// 每轮循环前检查 `is_cancelled`。

use super::budget::{StopReason, TokenUsage};
use super::events::{emit, load_available_tools, resolve_model};
use super::llm::{build_body, call_model, parse_reply};
use super::protocol::{
    assistant_tool_calls_message, classify_tool_call, manager_system_prompt, manager_tools,
    render_worker_result, tool_result_message, ManagerAction, WorkerStatus,
};
use super::runner::{LoopReport, LoopState, RunLimits, Tick};
use super::worker::{effective_tools, run_worker, WorkerRun};
use crate::commands::chat::{is_cancelled, log_chat_error};
use crate::db::teams::TeamConfig;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::AppHandle;

/// 经理的默认预算。比子体宽松——一次任务可能要串着派好几个人。
const MANAGER_MAX_STEPS: u32 = 16;
const MANAGER_MAX_TOKENS: u64 = 64_000;
const MANAGER_TIMEOUT_SECS: u64 = 900;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeamRunRequest {
    pub team_id: String,
    /// 本轮用户输入
    pub message: String,
    /// 前端生成的 id：路由事件 + 取消
    pub request_id: String,
    /// 历史消息（前端保存的完整对话），原样拼在 system 之后
    #[serde(default)]
    pub history: Vec<serde_json::Value>,
}

#[tauri::command]
pub async fn team_run(app: AppHandle, request: TeamRunRequest) -> Result<(), String> {
    let result = team_run_inner(&app, &request).await;
    crate::commands::chat::clear_cancelled(&request.request_id);
    if let Err(e) = &result {
        log_chat_error(&format!("TEAM_RUN: {e}"));
        emit(
            &app,
            &request.request_id,
            "error",
            serde_json::json!({ "message": e }),
        );
    }
    result
}

async fn team_run_inner(app: &AppHandle, request: &TeamRunRequest) -> Result<(), String> {
    let mut team = crate::db::teams::get_team(&request.team_id)?
        .ok_or_else(|| format!("团队 {} 不存在", request.team_id))?;
    let manager_model = resolve_model(&team.manager.model)?;

    let mut tools = manager_tools(&team.workers);
    let mut messages: Vec<serde_json::Value> =
        vec![serde_json::json!({"role": "system", "content": manager_system_prompt(&team)})];
    for h in &request.history {
        messages.push(h.clone());
    }
    messages.push(serde_json::json!({"role": "user", "content": request.message}));

    let mut state = LoopState::new(RunLimits {
        max_tokens: MANAGER_MAX_TOKENS,
        max_steps: MANAGER_MAX_STEPS,
        timeout: Duration::from_secs(MANAGER_TIMEOUT_SECS),
    });

    loop {
        if is_cancelled(&request.request_id) {
            emit(
                app,
                &request.request_id,
                "done",
                serde_json::json!({
                    "stop_reason": "cancelled",
                    "text": "",
                }),
            );
            return Ok(());
        }

        match state.tick() {
            Tick::Stop(reason) => {
                let report = state.abort(reason);
                emit(
                    app,
                    &request.request_id,
                    "done",
                    serde_json::json!({
                        "stop_reason": stop_str(report.stop_reason),
                        "text": "",
                    }),
                );
                return Ok(());
            }
            Tick::Continue => {}
        }

        let plan = state.plan();
        for inj in &plan.injections {
            messages.push(serde_json::json!({"role": "user", "content": inj}));
        }

        let round_tools: Option<&[serde_json::Value]> = if plan.tools_enabled {
            Some(&tools)
        } else {
            None
        };

        let body = build_body(
            &manager_model.model,
            &messages,
            round_tools,
            team.manager.temperature.or(Some(0.3)),
            Some(8192),
        );

        let remain = state.remaining_time();
        if remain.is_zero() {
            let report = state.abort(StopReason::Deadline);
            emit(
                app,
                &request.request_id,
                "done",
                serde_json::json!({
                    "stop_reason": stop_str(report.stop_reason),
                    "text": "",
                }),
            );
            return Ok(());
        }

        let reply = match call_model(&manager_model, body, remain.min(Duration::from_mins(3))).await
        {
            Ok(raw) => parse_reply(&raw).map_err(|e| format!("经理回复解析失败: {e}"))?,
            Err(e) => return Err(e),
        };

        state.charge(TokenUsage {
            input: reply.usage.prompt_tokens,
            output: reply.usage.completion_tokens,
            cached_input: 0,
        });

        // 这一轮该不该收场：经理讲完了，或收尾轮里它仍硬塞了 tool_calls
        // （收尾轮已关工具，按协议忽略调用，正文即最终答复）
        if let Some(text) =
            super::runner::round_ending(plan.tools_enabled, reply.wants_tools(), &reply.content)
        {
            emit(
                app,
                &request.request_id,
                "manager_message",
                serde_json::json!({
                    "text": text,
                }),
            );
            state.finish_round();
            let report = state.complete();
            let reason = done_reason(&report, &reply.finish_reason);
            emit(
                app,
                &request.request_id,
                "done",
                serde_json::json!({
                    "stop_reason": stop_str(reason),
                    "text": text,
                }),
            );
            return Ok(());
        }

        messages.push(assistant_tool_calls_message(
            &reply.content,
            &reply.tool_calls,
        ));
        if !reply.content.trim().is_empty() {
            emit(
                app,
                &request.request_id,
                "manager_message",
                serde_json::json!({
                    "text": reply.content,
                }),
            );
        }

        for call in &reply.tool_calls {
            let (result_text, sig) = match classify_tool_call(call) {
                ManagerAction::Delegate { worker_id, task } => {
                    handle_delegate(app, &team, &request.request_id, call, &worker_id, &task).await
                }
                ManagerAction::ProposePersist { worker_id, reason } => {
                    handle_propose(app, &request.request_id, &worker_id, &reason)
                }
                ManagerAction::Unknown { name } => (
                    format!("没有名为 `{name}` 的工具。可用工具：delegate、propose_persist。"),
                    None,
                ),
                ManagerAction::InvalidArgs { name, error } => (
                    format!("工具 `{name}` 的参数不是合法 JSON：{error}\n请修正参数后重新调用。"),
                    None,
                ),
            };
            messages.push(tool_result_message(&call.id, &result_text));
            if let Some(step) = sig {
                state.observe(step);
            }
        }

        state.finish_round();
        // 团队配置可能在运行中被转正/增删修改：工具 schema 和子体校验用的
        // `team` 必须一起刷新，否则会出现「工具列表里有、delegate 校验说没有」。
        // 读取失败时降级沿用旧值，不能因为一次读失败把整轮打崩。
        let fresh = crate::db::teams::get_team(&request.team_id);
        team = refreshed_team(&team, fresh);
        tools = manager_tools(&team.workers);
    }
}

/// 每轮刷新团队快照：拿到新值就用新的；团队不存在或读取失败就沿用旧值。
///
/// 这里刻意不用 `?`：运行中团队被删/读库失败时，本轮已经跑了一半，
/// 中止会让经理和用户都拿不到任何结果。
fn refreshed_team(old: &TeamConfig, fresh: Result<Option<TeamConfig>, String>) -> TeamConfig {
    match fresh {
        Ok(Some(t)) => t,
        Ok(None) | Err(_) => old.clone(),
    }
}

/// 经理自己的最终答复被 `max_tokens` 截断（`finish_reason == "length"`）时
/// 不能报 `completed`。改用 token 预算达上限的终止原因——上层据此按
/// 「不完整」处理（等价于 worker 侧的 Partial），而不是当成正常完成。
fn done_reason(report: &LoopReport, finish_reason: &str) -> StopReason {
    // 已经被其他闸门掐断的，保留更具体的真实原因；只有「本来会报 completed」
    // 的情况才因截断降级。
    if finish_reason == "length" && report.stop_reason == StopReason::Completed {
        StopReason::TokenBudget
    } else {
        report.stop_reason
    }
}

/// 子体跑完后合并「工具加载失败」：Success 降级为 Partial（否则经理会以为
/// 「没工具也成功」），已有 Partial 追加明细，Failed 保持原样（更严重，
/// 不该被降级成 Partial）。
fn degrade_with_missing(status: WorkerStatus, missing: Vec<String>) -> WorkerStatus {
    match status {
        WorkerStatus::Success => WorkerStatus::Partial { missing },
        WorkerStatus::Partial {
            missing: mut existing,
        } => {
            existing.extend(missing);
            WorkerStatus::Partial { missing: existing }
        }
        WorkerStatus::Failed { .. } => status,
    }
}

async fn handle_delegate(
    app: &AppHandle,
    team: &TeamConfig,
    request_id: &str,
    call: &super::llm::ToolCall,
    worker_id: &str,
    task: &str,
) -> (String, Option<super::budget::StepSig>) {
    let Some(worker) = team.workers.iter().find(|w| w.id == worker_id) else {
        return (format!("没有 id 为 `{worker_id}` 的子智能体。"), None);
    };

    if !worker.enabled {
        return (
            format!("子智能体 {} 已被禁用，不能派活。", worker.name),
            None,
        );
    }

    if task.trim().is_empty() {
        return (
            "task 不能为空：子体看不到对话，必须给它完整任务描述。".to_string(),
            None,
        );
    }

    let model_name = team.worker_model(worker);
    let model = match resolve_model(model_name) {
        Ok(m) => m,
        Err(e) => return (format!("子体模型不可用：{e}"), None),
    };

    // 每次 run 一个 id：事件关联 + 工具日志文件名都用它
    let run_id = uuid::Uuid::new_v4().to_string();

    emit(
        app,
        request_id,
        "worker_start",
        serde_json::json!({
            "worker_id": worker.id,
            "run_id": run_id,
            "name": worker.name,
            "task": task,
        }),
    );

    // 技能附带的白名单工具也要去对应 server 列一遍，否则它们永远不会出现在
    // `available` 里，schema 交集永远是空。
    let allowed = effective_tools(worker);
    let (available, failed_servers) = load_available_tools(&allowed).await;
    let mut result = run_worker(WorkerRun {
        app,
        worker,
        model,
        task,
        request_id,
        shared_context: None,
        available_tools: available,
        peers: &team.workers,
        depth: 0,
        visited: vec![],
        run_id: run_id.clone(),
    })
    .await;

    // MCP server 列举失败时不能静默当「无工具成功」：降级为 Partial 并把
    // 失败的 server 明说给经理，同时保留子体自己已有的 Partial 明细。
    if !failed_servers.is_empty() {
        let missing = failed_servers
            .iter()
            .map(|s| format!("工具加载失败: {s}"))
            .collect();
        result.status = degrade_with_missing(result.status, missing);
    }

    emit(
        app,
        request_id,
        "worker_done",
        serde_json::json!({
            "worker_id": result.worker_id,
            "run_id": run_id,
            "status": result.status,
            "summary": result.summary,
            "steps": result.steps,
            "stop_reason": result.stop_reason,
            "tokens": result.usage.billed(),
        }),
    );

    let rendered = render_worker_result(&result);
    let sig = super::budget::StepSig {
        call: super::budget::call_hash(&call.name, &call.arguments.to_string()),
        result: Some(super::budget::result_hash(&rendered)),
    };
    (rendered, Some(sig))
}

fn handle_propose(
    app: &AppHandle,
    request_id: &str,
    worker_id: &str,
    reason: &str,
) -> (String, Option<super::budget::StepSig>) {
    emit(
        app,
        request_id,
        "persist_proposal",
        serde_json::json!({
            "worker_id": worker_id,
            "reason": reason,
        }),
    );

    (
        "已把转正建议提交给用户，等待用户决定。不要重复提交同一个人的建议。".to_string(),
        None,
    )
}

fn stop_str(r: StopReason) -> &'static str {
    match r {
        StopReason::Completed => "completed",
        StopReason::MaxSteps => "max_steps",
        StopReason::TokenBudget => "token_budget",
        StopReason::Deadline => "deadline",
        StopReason::LoopCapped => "loop_capped",
        StopReason::Error => "error",
        StopReason::Cancelled => "cancelled",
    }
}

/// 用户批准转正：把子体标成常驻并存回团队配置。
#[tauri::command]
pub fn team_promote(team_id: String, worker_id: String) -> Result<(), String> {
    let mut team =
        crate::db::teams::get_team(&team_id)?.ok_or_else(|| format!("团队 {team_id} 不存在"))?;
    let Some(w) = team.workers.iter_mut().find(|w| w.id == worker_id) else {
        return Err(format!("团队里没有子体 {worker_id}"));
    };
    w.persistent = true;
    crate::db::teams::save_team(&team)
}

/// 用户驳回转正建议：什么都不改（子体本来就是一次性的）。保留这个命令
/// 是为了让前端有一条明确的「已处理」回执，便于将来做已读状态。
#[tauri::command]
#[allow(clippy::unnecessary_wraps)] // Tauri 命令签名强制 Result
pub fn team_dismiss_persist(team_id: String, worker_id: String) -> Result<(), String> {
    let _ = (team_id, worker_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::team::protocol::{WorkerResult, WorkerStatus};

    #[test]
    fn stop_strings_are_unique_and_snake_case() {
        let all = [
            StopReason::Completed,
            StopReason::MaxSteps,
            StopReason::TokenBudget,
            StopReason::Deadline,
            StopReason::LoopCapped,
            StopReason::Error,
            StopReason::Cancelled,
        ];
        let mut seen = std::collections::HashSet::new();
        for r in all {
            let s = stop_str(r);
            assert!(seen.insert(s), "{s} 重复");
            assert!(
                s.chars().all(|c| c.is_ascii_lowercase() || c == '_'),
                "{s} 不是 snake_case"
            );
        }
    }

    #[test]
    fn team_run_request_deserializes_without_history() {
        let json = r#"{"team_id":"t","message":"hi","request_id":"r"}"#;
        let req: TeamRunRequest = serde_json::from_str(json).expect("缺 history 也要能解析");
        assert!(req.history.is_empty());
    }

    #[test]
    fn worker_status_serializes_for_frontend() {
        let v = serde_json::to_value(WorkerStatus::Partial {
            missing: vec!["x".into()],
        })
        .expect("序列化");
        assert_eq!(v["kind"], "partial");
    }

    #[test]
    fn worker_result_serializes_all_fields_for_detail_tree() {
        let r = WorkerResult {
            worker_id: "w".into(),
            status: WorkerStatus::Success,
            summary: "done".into(),
            findings: serde_json::json!({"a": 1}),
            artifacts: vec![],
            usage: TokenUsage::default(),
            stop_reason: StopReason::Completed,
            steps: 2,
        };
        let v = serde_json::to_value(&r).expect("序列化");
        assert_eq!(v["worker_id"], "w");
        assert_eq!(v["status"]["kind"], "success");
        assert_eq!(v["stop_reason"], "completed");
        assert_eq!(v["steps"], 2);
    }

    fn team(name: &str) -> TeamConfig {
        TeamConfig {
            id: "t".into(),
            name: name.into(),
            manager: crate::db::teams::ManagerSpec {
                model: "m".into(),
                system_prompt: String::new(),
                temperature: None,
            },
            workers: vec![],
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    fn report(reason: StopReason) -> LoopReport {
        LoopReport {
            usage: TokenUsage::default(),
            usage_missing: 0,
            steps: 1,
            stop_reason: reason,
            spent: 0,
            max_tokens: 100,
        }
    }

    #[test]
    fn refreshed_team_falls_back_when_read_fails() {
        let old = team("旧");
        assert_eq!(refreshed_team(&old, Ok(Some(team("新")))).name, "新");
        assert_eq!(
            refreshed_team(&old, Ok(None)).name,
            "旧",
            "团队不存在时沿用旧值"
        );
        assert_eq!(
            refreshed_team(&old, Err("db down".into())).name,
            "旧",
            "读失败不能中止整轮"
        );
    }

    #[test]
    fn length_finish_reason_is_not_reported_completed() {
        let r = report(StopReason::Completed);
        assert_eq!(done_reason(&r, "length"), StopReason::TokenBudget);
        assert_eq!(done_reason(&r, "stop"), StopReason::Completed);
        // 已有更具体的终止原因时保留它，不要被截断覆盖
        let capped = report(StopReason::LoopCapped);
        assert_eq!(done_reason(&capped, "length"), StopReason::LoopCapped);
    }

    #[test]
    fn tool_load_failure_degrades_success_and_keeps_partial_details() {
        match degrade_with_missing(WorkerStatus::Success, vec!["工具加载失败: srv".into()]) {
            WorkerStatus::Partial { missing } => {
                assert_eq!(missing, vec!["工具加载失败: srv".to_string()]);
            }
            other => panic!("Success 必须降级成 Partial: {other:?}"),
        }

        match degrade_with_missing(
            WorkerStatus::Partial {
                missing: vec!["原有明细".into()],
            },
            vec!["工具加载失败: srv".into()],
        ) {
            WorkerStatus::Partial { missing } => {
                assert_eq!(
                    missing,
                    vec!["原有明细".to_string(), "工具加载失败: srv".to_string()],
                    "不能覆盖子体自己的 Partial 明细"
                );
            }
            other => panic!("{other:?}"),
        }

        let failed = WorkerStatus::Failed {
            error: "x".into(),
            retryable: true,
        };
        assert_eq!(
            degrade_with_missing(failed.clone(), vec!["y".into()]),
            failed,
            "已失败不应被降级成 Partial"
        );
    }
}

// commands/team/worker.rs — 子体执行器
//
// 一个子体 = 一次性的 agent run：
//   独立上下文 → 循环调模型/工具 → 把最终答复压成 WorkerResult 交回经理
//
// 隔离是重点：子体看不到用户与经理的对话，只拿到 `task` 和（可选的）
// `shared_context`。它的工具轨迹不会进经理的上下文——这正是「1–2k token
// 摘要」策略能省钱的前提，也是 Cognition 警告的反面：决策要共享，过程不用。

use super::budget::{StepSig, StopReason, TokenUsage};
use super::events::{load_available_tools, resolve_model};
use super::llm::{build_body, call_model, parse_reply, ToolCall};
use super::protocol::{
    assistant_tool_calls_message, tool_result_message, worker_system_prompt, ArtifactRef,
    McpToolInfo, ToolBinding, WorkerResult, WorkerStatus,
};
use super::runner::{LoopState, RunLimits, Tick};
use crate::commands::chat::ModelConfig;
use crate::db::skills::Skill;
use crate::db::teams::WorkerSpec;
use std::borrow::Cow;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tauri::AppHandle;

/// 单次 MCP 工具调用的超时上限。整轮还有 `RunLimits.timeout` 兜底。
const TOOL_CALL_TIMEOUT: Duration = Duration::from_mins(1);

/// 单个工具结果超过这个长度就落盘，只把引用塞进上下文。
const TOOL_OUTPUT_INLINE_MAX_CHARS: usize = 8000;

/// 事件 / 日志里参数与结果的预览长度。
const PREVIEW_CHARS: usize = 200;

/// 横向调用的最大嵌套深度。经理派活是 depth 0，子体再问子体是 depth 1，
/// 到 2 就拒绝——再往下传话已经没有决策价值，只会放大成本。
const MAX_ASK_DEPTH: u8 = 2;

/// 内部工具名。执行时优先于 MCP 绑定，避免与外部工具重名。
const ASK_WORKER_TOOL: &str = "ask_worker";

pub struct WorkerRun<'a> {
    pub app: &'a AppHandle,
    pub worker: &'a WorkerSpec,
    pub model: ModelConfig,
    pub task: &'a str,
    /// 发起本次团队运行的前端 `request_id`：子体循环每轮/每次工具前据此响应取消
    pub request_id: &'a str,
    /// 经理的计划 / 已做决策，让子体不会在局部做出与全局冲突的选择
    pub shared_context: Option<String>,
    pub available_tools: Vec<McpToolInfo>,
    /// 团队全员快照：`ask_worker` 从这里找目标
    pub peers: &'a [WorkerSpec],
    /// 横向调用的嵌套深度（经理派活 = 0）
    pub depth: u8,
    /// 本轮链路上已经出现过的 worker id，防环
    pub visited: Vec<String>,
    /// 本次 run 的唯一 id：事件关联 + 工具日志文件名
    pub run_id: String,
}

/// 跑一个子体。任何失败都收敛成 `WorkerResult`，不向上抛——经理需要的是
/// 「这个人失败了，原因是 X」，而不是一个让整个团队崩掉的异常。
pub async fn run_worker(run: WorkerRun<'_>) -> WorkerResult {
    // 技能随 run 快照一次：工具并集与 prompt 追加必须看到同一份技能，
    // 否则会出现「prompt 里写了但工具没给」的错位。
    let skills = installed_skills();
    let allowed = merge_skill_tools(run.worker, &skills);
    let bindings = super::protocol::worker_tools(&allowed, &run.available_tools);
    let mut tool_schemas: Vec<serde_json::Value> =
        bindings.iter().map(ToolBinding::to_tool_schema).collect();
    // 内部工具只在授予了横向通信权限时出现。
    if !run.worker.can_talk_to.is_empty() {
        tool_schemas.push(ask_worker_schema(&run.worker.can_talk_to));
    }

    let mut system = worker_system_prompt(run.worker, run.task);
    system.push_str(&skill_prompt_addendum(run.worker, &skills));

    let mut messages: Vec<serde_json::Value> =
        vec![serde_json::json!({"role": "system", "content": system})];
    if let Some(ctx) = run.shared_context.as_deref() {
        if !ctx.trim().is_empty() {
            messages.push(serde_json::json!({
                "role": "user",
                "content": format!("[经理提供的背景与已定决策，必须遵守]\n{ctx}")
            }));
        }
    }
    messages.push(serde_json::json!({"role": "user", "content": run.task}));

    let limits = RunLimits {
        max_tokens: u64::from(run.worker.budget.max_tokens),
        max_steps: run.worker.budget.max_steps,
        timeout: Duration::from_secs(run.worker.budget.timeout_secs),
    };
    let mut state = LoopState::new(limits);
    let mut final_text = String::new();
    let mut artifacts: Vec<ArtifactRef> = Vec::new();
    let mut tool_logs: Vec<serde_json::Value> = Vec::new();

    loop {
        // 每轮请求前先看取消标记——子体可能正在跑一个很慢的任务，用户已经
        // 点了停止，不能等它自己跑完。
        if let Some(status) = cancelled_status(run.request_id) {
            let report = state.abort(StopReason::Cancelled);
            return finish(&run, &tool_logs, &final_text, artifacts, report, status);
        }

        match state.tick() {
            Tick::Stop(reason) => {
                let report = state.abort(reason);
                return finish(
                    &run,
                    &tool_logs,
                    &final_text,
                    artifacts,
                    report,
                    status_for_reason(reason),
                );
            }
            Tick::Continue => {}
        }

        let plan = state.plan();

        // 警告/收尾指令一律在工具结果之后追加，绝不插在 tool_calls 与 tool 之间
        for inj in &plan.injections {
            messages.push(serde_json::json!({"role": "user", "content": inj}));
        }

        let round_tools: Option<&[serde_json::Value]> = if plan.tools_enabled {
            Some(&tool_schemas)
        } else {
            None
        };

        let body = build_body(
            &run.model.model,
            &messages,
            round_tools,
            Some(0.7),
            Some(4096),
        );

        let remain = state.remaining_time();
        if remain.is_zero() {
            let report = state.abort(StopReason::Deadline);
            return finish(
                &run,
                &tool_logs,
                &final_text,
                artifacts,
                report,
                status_for_reason(StopReason::Deadline),
            );
        }

        let call_timeout = remain.min(Duration::from_mins(3));
        let reply = match call_model(&run.model, body, call_timeout).await {
            Ok(raw) => match parse_reply(&raw) {
                Ok(r) => r,
                Err(e) => {
                    let report = state.abort(StopReason::Error);
                    return finish(
                        &run,
                        &tool_logs,
                        &final_text,
                        artifacts,
                        report,
                        WorkerStatus::Failed {
                            error: e,
                            retryable: true,
                        },
                    );
                }
            },
            Err(e) => {
                let report = state.abort(StopReason::Error);
                return finish(
                    &run,
                    &tool_logs,
                    &final_text,
                    artifacts,
                    report,
                    WorkerStatus::Failed {
                        error: e,
                        retryable: true,
                    },
                );
            }
        };

        state.charge(TokenUsage {
            input: reply.usage.prompt_tokens,
            output: reply.usage.completion_tokens,
            cached_input: 0,
        });

        // 这一轮该不该收场？两种收场：模型没要工具；或收尾轮里模型仍硬塞
        // tool_calls（此时按协议忽略调用，正文即最终答复，见 round_ending）。
        if let Some(text) =
            super::runner::round_ending(plan.tools_enabled, reply.wants_tools(), &reply.content)
        {
            final_text = text;
            state.finish_round();
            let report = state.complete();
            // finish_reason=length 表示被 max_tokens 截断，正文不完整，不能算 Success
            let status = apply_length_truncation(status_for_report(&report), &reply.finish_reason);
            return finish(&run, &tool_logs, &final_text, artifacts, report, status);
        }

        messages.push(assistant_tool_calls_message(
            &reply.content,
            &reply.tool_calls,
        ));

        // 逐个执行工具。坏参数不执行，直接把解析错误回给模型让它修。
        for call in &reply.tool_calls {
            // 每次工具执行前也查一次取消——一个工具调用可能很慢
            if let Some(status) = cancelled_status(run.request_id) {
                let report = state.abort(StopReason::Cancelled);
                return finish(&run, &tool_logs, &final_text, artifacts, report, status);
            }

            let args_preview = preview(&call.arguments.to_string());
            // 模型侧用暴露名（`<server_id>_<tool>`）调用；日志与 UI 只记可读名。
            let tool_label = display_tool_name(&bindings, &call.name);
            let server_id = bound_server_id(&bindings, &call.name);
            let started = Instant::now();
            emit_tool_event(
                &run,
                &mut tool_logs,
                tool_event_extra(
                    &run.worker.id,
                    &run.run_id,
                    &ToolEvent {
                        phase: "start",
                        tool: &tool_label,
                        server_id,
                        args_preview: &args_preview,
                        result_preview: None,
                        duration_ms: None,
                        ok: None,
                    },
                ),
            );

            let (text, artifact, ok) = execute_tool(&run, &bindings, call).await;

            let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            emit_tool_event(
                &run,
                &mut tool_logs,
                tool_event_extra(
                    &run.worker.id,
                    &run.run_id,
                    &ToolEvent {
                        phase: "end",
                        tool: &tool_label,
                        server_id,
                        args_preview: &args_preview,
                        result_preview: Some(&text),
                        duration_ms: Some(elapsed_ms),
                        ok: Some(ok),
                    },
                ),
            );

            if let Some(a) = artifact {
                artifacts.push(a);
            }
            messages.push(tool_result_message(&call.id, &text));

            let sig = StepSig {
                call: super::budget::call_hash(&call.name, &call.arguments.to_string()),
                result: Some(super::budget::result_hash(&text)),
            };
            state.observe(sig);
        }

        state.finish_round();
    }
}

/// 收尾统一入口：先把本次 run 的工具日志落盘，再构造结果。
/// 无论正常结束、失败还是取消都走这里，保证日志不丢。
fn finish(
    run: &WorkerRun<'_>,
    tool_logs: &[serde_json::Value],
    final_text: &str,
    artifacts: Vec<ArtifactRef>,
    report: super::runner::LoopReport,
    status: WorkerStatus,
) -> WorkerResult {
    flush_tool_logs(&run.run_id, tool_logs);
    build_result(run.worker, final_text, artifacts, report, status)
}

/// 请求已取消时返回不可重试的失败状态；否则 `None`。
fn cancelled_status(request_id: &str) -> Option<WorkerStatus> {
    if crate::commands::chat::is_cancelled(request_id) {
        Some(WorkerStatus::Failed {
            error: "已取消".to_string(),
            retryable: false,
        })
    } else {
        None
    }
}

/// `finish_reason == "length"` = 回复被 `max_tokens` 截断。即便循环本身是
/// 正常结束，也不能把它当完整成功，降级为 `Partial` 并说明原因。
fn apply_length_truncation(status: WorkerStatus, finish_reason: &str) -> WorkerStatus {
    if finish_reason == "length" && matches!(status, WorkerStatus::Success) {
        WorkerStatus::Partial {
            missing: vec![
                "回复被 max_tokens 截断（finish_reason=length），内容可能不完整".to_string(),
            ],
        }
    } else {
        status
    }
}

fn status_for_reason(reason: StopReason) -> WorkerStatus {
    match reason {
        StopReason::Completed => WorkerStatus::Success,
        StopReason::Error => WorkerStatus::Failed {
            error: "模型调用失败".to_string(),
            retryable: true,
        },
        StopReason::Cancelled => WorkerStatus::Failed {
            error: "已取消".to_string(),
            retryable: false,
        },
        other => WorkerStatus::Partial {
            missing: vec![format!("因 {} 提前终止，结果可能不完整", stop_label(other))],
        },
    }
}

fn status_for_report(r: &super::runner::LoopReport) -> WorkerStatus {
    if r.is_clean() {
        WorkerStatus::Success
    } else {
        status_for_reason(r.stop_reason)
    }
}

fn stop_label(r: StopReason) -> &'static str {
    match r {
        StopReason::Completed => "完成",
        StopReason::MaxSteps => "步数上限",
        StopReason::TokenBudget => "token 预算",
        StopReason::Deadline => "超时",
        StopReason::LoopCapped => "检测到循环",
        StopReason::Error => "错误",
        StopReason::Cancelled => "取消",
    }
}

fn build_result(
    worker: &WorkerSpec,
    final_text: &str,
    artifacts: Vec<super::protocol::ArtifactRef>,
    report: super::runner::LoopReport,
    status: WorkerStatus,
) -> WorkerResult {
    let summary = if final_text.trim().is_empty() {
        match &status {
            WorkerStatus::Failed { error, .. } => format!("（没有产出）{error}"),
            _ => "（子体没有给出最终答复）".to_string(),
        }
    } else {
        compress_summary(final_text, super::protocol::SUMMARY_MAX_CHARS)
    };
    WorkerResult {
        worker_id: worker.id.clone(),
        status,
        summary,
        findings: serde_json::Value::Null,
        artifacts,
        usage: report.usage,
        stop_reason: report.stop_reason,
        steps: report.steps,
    }
}

/// 子体自述摘要的本地兜底。子体本应按 prompt 自己写成三段式并控制长度；
/// 万一超了，这里保留头尾并标明原长——零额外 API 调用，只做截断。
fn compress_summary(text: &str, max: usize) -> String {
    let total = text.chars().count();
    if total <= max {
        return text.to_string();
    }
    let truncated = super::protocol::truncate_chars(text, max);
    format!("{truncated}\n[原长 {total} 字符，已压缩]")
}

/// 执行一次工具调用。返回（回给模型的文本，可选的大产物引用，是否成功）。
async fn execute_tool(
    run: &WorkerRun<'_>,
    bindings: &[ToolBinding],
    call: &ToolCall,
) -> (String, Option<ArtifactRef>, bool) {
    // 参数坏 JSON：不执行，让模型自己修（Anthropic 的建议）
    if let Some(err) = &call.parse_error {
        return (
            format!("参数解析失败：{err}\n请检查 JSON 后重新调用。"),
            None,
            false,
        );
    }

    // 内部工具优先于 MCP 绑定：名字由我们掌控，绝不能被外部 server 顶掉。
    if call.name == ASK_WORKER_TOOL {
        let (text, ok) = execute_ask_worker(run, call).await;
        return (text, None, ok);
    }

    let Some(binding) = bindings.iter().find(|b| b.exposed_name == call.name) else {
        return (
            format!(
                "没有名为 `{}` 的工具。可用工具：{}",
                call.name,
                bindings
                    .iter()
                    .map(|b| b.exposed_name.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
            None,
            false,
        );
    };

    let fut = crate::commands::mcp::mcp_call_tool(
        run.app.clone(),
        binding.server_id.clone(),
        binding.tool_name.clone(),
        call.arguments.clone(),
        Some("work".to_string()),
    );

    let ok;
    let text = match tokio::time::timeout(TOOL_CALL_TIMEOUT, fut).await {
        Ok(Ok(result)) => {
            ok = result.ok;
            if result.ok {
                result.content
            } else {
                format!("工具返回失败：{}", result.content)
            }
        }
        Ok(Err(e)) => {
            ok = false;
            format!("工具调用失败：{e}")
        }
        Err(_) => {
            ok = false;
            format!("工具调用超时（{} 秒）", TOOL_CALL_TIMEOUT.as_secs())
        }
    };

    if text.chars().count() <= TOOL_OUTPUT_INLINE_MAX_CHARS {
        return (text, None, ok);
    }

    // 大输出落盘，上下文只留引用——避免一次搜索结果把经理上下文撑爆
    match store_artifact(&call.name, &text) {
        Ok(artifact) => (
            format!(
                "[输出过长，已保存为产物]\n文件：{}\n大小：{} 字节\n前 2000 字符预览：\n{}",
                artifact.path,
                artifact.bytes,
                text.chars().take(2000).collect::<String>()
            ),
            Some(artifact),
            ok,
        ),
        Err(e) => {
            // 落盘失败就退回截断，不能让子体因为存储问题崩溃
            (
                format!(
                    "{}…（完整输出保存失败：{e}；已截断到 {} 字符）",
                    text.chars()
                        .take(TOOL_OUTPUT_INLINE_MAX_CHARS)
                        .collect::<String>(),
                    TOOL_OUTPUT_INLINE_MAX_CHARS
                ),
                None,
                ok,
            )
        }
    }
}

// ── 内部工具 ask_worker ─────────────────────────────────────

/// `ask_worker` 的 schema。只有 `can_talk_to` 非空时才会发给模型。
fn ask_worker_schema(can_talk_to: &[String]) -> serde_json::Value {
    serde_json::json!({
        "type": "function",
        "function": {
            "name": ASK_WORKER_TOOL,
            "description": "向团队里允许你联系的另一个子智能体提问，等待它的答复。",
            "parameters": {
                "type": "object",
                "properties": {
                    "worker_id": {
                        "type": "string",
                        "enum": can_talk_to,
                        "description": "要联系的子智能体"
                    },
                    "question": {
                        "type": "string",
                        "description": "要问的问题，必须自包含"
                    }
                },
                "required": ["worker_id", "question"]
            }
        }
    })
}

/// 校验一次横向调用是否被允许；通过则返回目标 `WorkerSpec`。
///
/// 抽成纯函数是为了能单测三个拒绝分支（越权 / 深度 / 环路），不必构造
/// 需要真实 `AppHandle` 的执行环境。
fn resolve_ask_target<'a>(
    caller: &WorkerSpec,
    peers: &'a [WorkerSpec],
    depth: u8,
    visited: &[String],
    target_id: &str,
) -> Result<&'a WorkerSpec, String> {
    if !caller.can_talk_to.iter().any(|id| id == target_id) {
        let allowed = if caller.can_talk_to.is_empty() {
            "（无）".to_string()
        } else {
            caller.can_talk_to.join(", ")
        };
        return Err(format!(
            "你没有联系 `{target_id}` 的权限。可联系的子智能体：{allowed}"
        ));
    }
    if depth >= MAX_ASK_DEPTH {
        return Err(format!(
            "横向调用层级已达上限（{MAX_ASK_DEPTH} 层），请基于已有信息作答。"
        ));
    }
    if visited.iter().any(|v| v == target_id) {
        return Err(format!(
            "检测到循环调用：`{target_id}` 已在本轮链路上，拒绝再次联系。"
        ));
    }
    let Some(target) = peers.iter().find(|w| w.id == target_id) else {
        return Err(format!("团队里没有 id 为 `{target_id}` 的子智能体。"));
    };
    if !target.enabled {
        return Err(format!("子智能体 {} 已被禁用，不能联系。", target.name));
    }
    Ok(target)
}

/// 执行 `ask_worker`：校验 → 递归跑目标子体 → 只回传它的摘要。
async fn execute_ask_worker(run: &WorkerRun<'_>, call: &ToolCall) -> (String, bool) {
    let target_id = call.arguments["worker_id"].as_str().unwrap_or("");
    let question = call.arguments["question"].as_str().unwrap_or("");
    if question.trim().is_empty() {
        return ("question 不能为空。".to_string(), false);
    }

    let target = match resolve_ask_target(run.worker, run.peers, run.depth, &run.visited, target_id)
    {
        Ok(t) => t,
        Err(e) => return (e, false),
    };

    // 目标没配模型时跟随调用方：这一层拿不到团队配置，调用方是最合理的兜底。
    let model = if target.model.trim().is_empty() {
        run.model.clone()
    } else {
        match resolve_model(&target.model) {
            Ok(m) => m,
            Err(e) => return (format!("子体模型不可用：{e}"), false),
        }
    };

    let allowed = effective_tools(target);
    let (available, _failed) = load_available_tools(&allowed).await;

    let mut visited = run.visited.clone();
    visited.push(target_id.to_string());

    // 递归 async 调用必须 Box::pin，否则 future 尺寸无限大。
    let result = Box::pin(run_worker(WorkerRun {
        app: run.app,
        worker: target,
        model,
        task: question,
        request_id: run.request_id,
        shared_context: Some(format!(
            "这个提问来自同团队的子智能体「{}」。直接回答它的问题，不要复述过程。",
            run.worker.name
        )),
        available_tools: available,
        peers: run.peers,
        depth: run.depth + 1,
        visited,
        run_id: uuid::Uuid::new_v4().to_string(),
    }))
    .await;

    // 只把摘要交回调用方——完整 WorkerResult 属于经理层，不该横向传播。
    let ok = !matches!(result.status, WorkerStatus::Failed { .. });
    (result.summary, ok)
}

// ── 技能 ────────────────────────────────────────────────────

fn installed_skills() -> Vec<Skill> {
    // 技能库读不出来时按「没有技能」处理：不能因为可选增强把子体跑挂。
    crate::db::skills::list_skills().unwrap_or_default()
}

/// worker 的实际工具白名单 = 自己配的 MCP 工具 ∪ 所引技能的 `tools_json`。
/// 顺序：先自己的（保序），再按技能声明顺序追加，去重。解析失败静默跳过。
fn merge_skill_tools(worker: &WorkerSpec, skills: &[Skill]) -> Vec<String> {
    let mut out = worker.mcp_tools.clone();
    for id in &worker.skills {
        let Some(skill) = skills.iter().find(|s| &s.id == id) else {
            continue;
        };
        let Ok(list) = serde_json::from_str::<Vec<String>>(&skill.tools_json) else {
            continue;
        };
        for tool in list {
            if !out.contains(&tool) {
                out.push(tool);
            }
        }
    }
    out
}

/// 把 worker 引用的技能拼进 system prompt 末尾。
fn skill_prompt_addendum(worker: &WorkerSpec, skills: &[Skill]) -> String {
    use std::fmt::Write as _;
    let mut out = String::new();
    for id in &worker.skills {
        let Some(skill) = skills.iter().find(|s| &s.id == id) else {
            continue;
        };
        let _ = write!(out, "\n【技能：{}】\n{}\n", skill.name, skill.system_prompt);
    }
    out
}

/// manager 与 worker 共用的工具并集计算入口（含落库技能）。
pub(crate) fn effective_tools(worker: &WorkerSpec) -> Vec<String> {
    merge_skill_tools(worker, &installed_skills())
}

// ── 工具级日志 ──────────────────────────────────────────────

fn preview(s: &str) -> String {
    s.chars().take(PREVIEW_CHARS).collect()
}

/// 一条 `worker_tool` 事件的业务字段。start / end 共用，end 才带结果、
/// 耗时与成功标记。打包成结构体避免参数过多。
#[derive(Debug, Clone, Copy)]
struct ToolEvent<'a> {
    phase: &'a str,
    /// 可读工具名（不带 UUID 前缀）。见 `display_tool_name`。
    tool: &'a str,
    /// MCP 工具所属的 server；内部工具 / 未绑定的名字为 `None`。
    server_id: Option<&'a str>,
    args_preview: &'a str,
    result_preview: Option<&'a str>,
    duration_ms: Option<u64>,
    ok: Option<bool>,
}

/// 模型侧暴露名（`sanitize(server_id + "_" + tool)`）→ 日志 / UI 的可读名。
///
/// 默认用裸 `tool_name`（如 `echo`）。同一批绑定里若不同 server 出现同名
/// 工具，则退化为 `server_id/tool_name` 消歧，保证一眼能区分。内部工具
/// （`ask_worker`）或模型编造的名字没有绑定，原样返回。
fn display_tool_name<'a>(bindings: &'a [ToolBinding], exposed: &'a str) -> Cow<'a, str> {
    let Some(binding) = bindings.iter().find(|b| b.exposed_name == exposed) else {
        return Cow::Borrowed(exposed);
    };
    let same_name = bindings
        .iter()
        .filter(|b| b.tool_name == binding.tool_name)
        .count();
    if same_name > 1 {
        Cow::Owned(format!("{}/{}", binding.server_id, binding.tool_name))
    } else {
        Cow::Borrowed(binding.tool_name.as_str())
    }
}

/// 暴露名对应的 `server_id`；内部工具 / 未绑定的名字返回 `None`。
/// 与 `display_tool_name` 分开，让裸名场景仍有独立的 `server_id` 字段兜底。
fn bound_server_id<'a>(bindings: &'a [ToolBinding], exposed: &str) -> Option<&'a str> {
    bindings
        .iter()
        .find(|b| b.exposed_name == exposed)
        .map(|b| b.server_id.as_str())
}

fn tool_event_extra(worker_id: &str, run_id: &str, ev: &ToolEvent<'_>) -> serde_json::Value {
    let mut v = serde_json::json!({
        "worker_id": worker_id,
        "run_id": run_id,
        "phase": ev.phase,
        "tool": ev.tool,
        "args_preview": ev.args_preview,
    });
    if let Some(server_id) = ev.server_id {
        v["server_id"] = serde_json::json!(server_id);
    }
    if let Some(r) = ev.result_preview {
        v["result_preview"] = serde_json::json!(preview(r));
    }
    if let Some(d) = ev.duration_ms {
        v["duration_ms"] = serde_json::json!(d);
    }
    if let Some(o) = ev.ok {
        v["ok"] = serde_json::json!(o);
    }
    v
}

fn emit_tool_event(
    run: &WorkerRun<'_>,
    logs: &mut Vec<serde_json::Value>,
    extra: serde_json::Value,
) {
    super::events::emit(run.app, run.request_id, "worker_tool", extra.clone());

    // JSONL 每行自带 request_id / kind，脱离前端上下文也能还原一次调用。
    let mut line = extra;
    if let Some(obj) = line.as_object_mut() {
        obj.insert("request_id".to_string(), serde_json::json!(run.request_id));
        obj.insert("kind".to_string(), serde_json::json!("worker_tool"));
    }
    logs.push(line);
}

/// 把本次 run 的工具日志写成 JSONL。日志是旁路：写盘失败只忽略，
/// 绝不影响 `WorkerResult`。
fn flush_tool_logs(run_id: &str, logs: &[serde_json::Value]) {
    if logs.is_empty() {
        return;
    }
    let _ = flush_tool_logs_in(&logs_dir(), run_id, logs);
}

fn flush_tool_logs_in(
    dir: &std::path::Path,
    run_id: &str,
    logs: &[serde_json::Value],
) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("创建工具日志目录失败: {e}"))?;
    let mut buf = String::new();
    for line in logs {
        buf.push_str(&serde_json::to_string(line).map_err(|e| format!("序列化日志失败: {e}"))?);
        buf.push('\n');
    }
    std::fs::write(dir.join(format!("{run_id}.jsonl")), buf)
        .map_err(|e| format!("写工具日志失败: {e}"))
}

fn store_artifact(tool_name: &str, content: &str) -> Result<ArtifactRef, String> {
    let dir = artifacts_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建产物目录失败: {e}"))?;
    let id = uuid::Uuid::new_v4().to_string();
    let path: PathBuf = dir.join(format!("{id}.txt"));
    std::fs::write(&path, content).map_err(|e| format!("写产物失败: {e}"))?;
    Ok(ArtifactRef {
        id,
        kind: format!("tool_output:{tool_name}"),
        path: path.to_string_lossy().to_string(),
        bytes: content.len() as u64,
    })
}

fn teams_home() -> PathBuf {
    let base = std::env::var("APPDATA").map_or_else(
        |_| {
            PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default())
                .join("AppData")
                .join("Roaming")
        },
        PathBuf::from,
    );
    base.join("com.my-chat").join("teams")
}

fn artifacts_dir() -> PathBuf {
    teams_home().join("artifacts")
}

fn logs_dir() -> PathBuf {
    teams_home().join("logs")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stop_labels_are_distinct() {
        let all = [
            StopReason::Completed,
            StopReason::MaxSteps,
            StopReason::TokenBudget,
            StopReason::Deadline,
            StopReason::LoopCapped,
            StopReason::Error,
            StopReason::Cancelled,
        ];
        let labels: Vec<&str> = all.iter().map(|r| stop_label(*r)).collect();
        let mut dedup = labels.clone();
        dedup.sort_unstable();
        dedup.dedup();
        assert_eq!(labels.len(), dedup.len(), "每个终止原因都要有自己的说明");
    }

    #[test]
    fn abortion_maps_to_partial_not_success() {
        match status_for_reason(StopReason::MaxSteps) {
            WorkerStatus::Partial { missing } => {
                assert!(missing[0].contains("步数上限"), "要说清为什么停");
            }
            other => panic!("提前终止不能算成功: {other:?}"),
        }
    }

    #[test]
    fn error_maps_to_retryable_failure() {
        match status_for_reason(StopReason::Error) {
            WorkerStatus::Failed { retryable, .. } => assert!(retryable),
            other => panic!("错误应映射成可重试失败: {other:?}"),
        }
    }

    #[test]
    fn cancel_maps_to_non_retryable_failure() {
        match status_for_reason(StopReason::Cancelled) {
            WorkerStatus::Failed { retryable, .. } => assert!(!retryable),
            other => panic!("取消不应建议重试: {other:?}"),
        }
    }

    #[test]
    fn empty_final_text_gets_a_placeholder() {
        let w = WorkerSpec {
            id: "w".into(),
            name: "工人".into(),
            description: String::new(),
            system_prompt: String::new(),
            model: String::new(),
            skills: vec![],
            mcp_tools: vec![],
            can_talk_to: vec![],
            budget: crate::db::teams::WorkerBudget::default(),
            persistent: false,
            enabled: true,
        };
        let report = super::super::runner::LoopReport {
            usage: TokenUsage::default(),
            usage_missing: 0,
            steps: 1,
            stop_reason: StopReason::MaxSteps,
            spent: 0,
            max_tokens: 100,
        };
        let r = build_result(
            &w,
            "   ",
            vec![],
            report,
            WorkerStatus::Partial {
                missing: vec!["x".into()],
            },
        );
        assert!(r.summary.contains("没有给出最终答复"), "空答复要有明确占位");
    }

    fn sample_worker() -> WorkerSpec {
        WorkerSpec {
            id: "w".into(),
            name: "工人".into(),
            description: String::new(),
            system_prompt: String::new(),
            model: String::new(),
            skills: vec![],
            mcp_tools: vec![],
            can_talk_to: vec![],
            budget: crate::db::teams::WorkerBudget::default(),
            persistent: false,
            enabled: true,
        }
    }

    fn skill(id: &str, name: &str, prompt: &str, tools_json: &str) -> Skill {
        Skill {
            id: id.into(),
            name: name.into(),
            description: String::new(),
            system_prompt: prompt.into(),
            model: String::new(),
            temperature: None,
            category: String::new(),
            tags_json: "[]".into(),
            created_at: String::new(),
            updated_at: String::new(),
            tools_json: tools_json.into(),
            memory_tags: "[]".into(),
            lite_enabled: false,
        }
    }

    fn peer(id: &str, enabled: bool, can_talk_to: &[&str]) -> WorkerSpec {
        let mut w = sample_worker();
        w.id = id.into();
        w.name = format!("{id} 号");
        w.enabled = enabled;
        w.can_talk_to = can_talk_to.iter().map(|s| (*s).to_string()).collect();
        w
    }

    fn sample_report() -> super::super::runner::LoopReport {
        super::super::runner::LoopReport {
            usage: TokenUsage::default(),
            usage_missing: 0,
            steps: 1,
            stop_reason: StopReason::Completed,
            spent: 0,
            max_tokens: 100,
        }
    }

    #[test]
    fn build_result_compresses_long_summary() {
        let long = "字".repeat(super::super::protocol::SUMMARY_MAX_CHARS + 500);
        let r = build_result(
            &sample_worker(),
            &long,
            vec![],
            sample_report(),
            WorkerStatus::Success,
        );
        assert!(r.summary.contains("[原长"), "压缩后要标原长: {}", r.summary);
        assert!(
            r.summary.chars().count() < super::super::protocol::SUMMARY_MAX_CHARS + 200,
            "摘要长度要受控"
        );
    }

    #[test]
    fn short_summary_untouched() {
        let text = "三点结论，简短。";
        let r = build_result(
            &sample_worker(),
            text,
            vec![],
            sample_report(),
            WorkerStatus::Success,
        );
        assert_eq!(r.summary, text, "短文本原样返回");
        assert!(!r.summary.contains("[原长"), "短文本不加标注");
    }

    #[test]
    fn cancelled_request_yields_non_retryable_failure() {
        let id = format!("worker-cancel-test-{}", std::process::id());
        crate::commands::chat::clear_cancelled(&id);
        assert!(cancelled_status(&id).is_none(), "未取消时不该中止");

        crate::commands::chat::cancel_chat(id.clone()).expect("标记取消");
        match cancelled_status(&id) {
            Some(WorkerStatus::Failed { error, retryable }) => {
                assert_eq!(error, "已取消");
                assert!(!retryable, "用户主动取消不该建议重试");
            }
            other => panic!("取消必须映射成不可重试失败: {other:?}"),
        }
        crate::commands::chat::clear_cancelled(&id);
    }

    #[test]
    fn length_finish_reason_downgrades_success_to_partial() {
        let status = apply_length_truncation(WorkerStatus::Success, "length");
        match status {
            WorkerStatus::Partial { missing } => {
                assert!(missing[0].contains("截断"), "要说清被截断: {missing:?}");
            }
            other => panic!("length 截断不能算成功: {other:?}"),
        }
        // 正常的 stop 不受影响
        assert_eq!(
            apply_length_truncation(WorkerStatus::Success, "stop"),
            WorkerStatus::Success
        );
        // 已经是 Partial/Failed 的不覆盖
        assert_eq!(
            apply_length_truncation(
                WorkerStatus::Failed {
                    error: "x".into(),
                    retryable: false
                },
                "length"
            ),
            WorkerStatus::Failed {
                error: "x".into(),
                retryable: false
            }
        );
    }

    // ── 技能生效 ────────────────────────────────────────────

    #[test]
    fn skills_add_tools_and_prompt() {
        let mut w = sample_worker();
        w.skills = vec!["sk-1".into(), "sk-2".into()];
        w.mcp_tools = vec!["srv/a".into()];
        let skills = vec![
            skill("sk-1", "检索", "先搜再答", r#"["srv/search","srv/a"]"#),
            skill("sk-2", "写作", "写成三段", r#"["srv/write"]"#),
        ];

        let tools = merge_skill_tools(&w, &skills);
        assert_eq!(
            tools,
            vec!["srv/a", "srv/search", "srv/write"],
            "工具并集去重且保序"
        );

        let p = skill_prompt_addendum(&w, &skills);
        assert!(p.starts_with("\n【技能：检索】\n"), "格式要对齐: {p:?}");
        assert!(p.contains("先搜再答"));
        assert!(p.contains("【技能：写作】"));
        assert!(p.contains("写成三段"));
    }

    #[test]
    fn skill_tools_json_parse_failure_is_skipped() {
        let mut w = sample_worker();
        w.skills = vec!["sk-1".into()];
        let skills = vec![skill("sk-1", "坏", "p", "这不是 JSON")];
        assert_eq!(
            merge_skill_tools(&w, &skills),
            Vec::<String>::new(),
            "解析失败静默跳过，不影响自己的工具"
        );
    }

    #[test]
    fn unknown_skill_id_is_ignored() {
        let mut w = sample_worker();
        w.skills = vec!["missing".into()];
        let skills = vec![skill("sk-1", "别的", "p", "[]")];
        assert!(merge_skill_tools(&w, &skills).is_empty());
        assert!(skill_prompt_addendum(&w, &skills).is_empty());
    }

    // ── ask_worker ─────────────────────────────────────────

    #[test]
    fn ask_worker_schema_lists_only_allowed_contacts() {
        let schema = ask_worker_schema(&["w2".to_string(), "w3".to_string()]);
        assert_eq!(schema["function"]["name"], "ask_worker");
        assert_eq!(
            schema["function"]["parameters"]["properties"]["worker_id"]["enum"][0],
            "w2"
        );
        assert_eq!(schema["function"]["parameters"]["required"][1], "question");
        assert!(schema["function"]["description"]
            .as_str()
            .unwrap()
            .contains("子智能体"));
    }

    #[test]
    fn ask_target_rejects_unauthorized_contact() {
        let caller = peer("w1", true, &["w2"]);
        let peers = vec![caller.clone(), peer("w2", true, &[])];
        let err = resolve_ask_target(&caller, &peers, 0, &[], "w9").unwrap_err();
        assert!(err.contains("权限"), "越权要明确拒绝: {err}");
    }

    #[test]
    fn ask_target_rejects_depth_limit() {
        let caller = peer("w1", true, &["w2"]);
        let peers = vec![caller.clone(), peer("w2", true, &[])];
        let err = resolve_ask_target(&caller, &peers, MAX_ASK_DEPTH, &[], "w2").unwrap_err();
        assert!(err.contains("层级"), "深度超限要拒绝: {err}");
    }

    #[test]
    fn ask_target_rejects_visited_cycle() {
        let caller = peer("w1", true, &["w2"]);
        let peers = vec![caller.clone(), peer("w2", true, &[])];
        let err = resolve_ask_target(&caller, &peers, 1, &["w2".to_string()], "w2").unwrap_err();
        assert!(err.contains("循环"), "重复联系要拒绝: {err}");
    }

    #[test]
    fn ask_target_rejects_disabled_peer() {
        let caller = peer("w1", true, &["w2"]);
        let peers = vec![caller.clone(), peer("w2", false, &[])];
        let err = resolve_ask_target(&caller, &peers, 0, &[], "w2").unwrap_err();
        assert!(err.contains("禁用"), "禁用的目标不能联系: {err}");
    }

    #[test]
    fn ask_target_allows_enabled_peer_within_depth() {
        let caller = peer("w1", true, &["w2"]);
        let peers = vec![caller.clone(), peer("w2", true, &[])];
        let target = resolve_ask_target(&caller, &peers, 0, &[], "w2").expect("允许");
        assert_eq!(target.id, "w2");
    }

    // ── 工具级日志 ─────────────────────────────────────────

    #[test]
    fn tool_event_payload_carries_run_id_and_preview() {
        let long = "字".repeat(500);
        let start = tool_event_extra(
            "w1",
            "run-123",
            &ToolEvent {
                phase: "start",
                tool: "srv_x",
                server_id: Some("srv"),
                args_preview: &preview(&long),
                result_preview: None,
                duration_ms: None,
                ok: None,
            },
        );
        assert_eq!(start["run_id"], "run-123");
        assert_eq!(start["worker_id"], "w1");
        assert_eq!(start["phase"], "start");
        assert_eq!(start["tool"], "srv_x");
        assert_eq!(start["server_id"], "srv");
        assert_eq!(
            start["args_preview"].as_str().unwrap().chars().count(),
            PREVIEW_CHARS,
            "参数预览要截断"
        );
        assert!(start.get("result_preview").is_none(), "start 不带结果");

        let end = tool_event_extra(
            "w1",
            "run-123",
            &ToolEvent {
                phase: "end",
                tool: "srv_x",
                server_id: Some("srv"),
                args_preview: "{}",
                result_preview: Some("结果"),
                duration_ms: Some(12),
                ok: Some(true),
            },
        );
        assert_eq!(end["phase"], "end");
        assert_eq!(end["result_preview"], "结果");
        assert_eq!(end["duration_ms"], 12);
        assert_eq!(end["ok"], true);
    }

    fn binding(server_id: &str, tool_name: &str) -> ToolBinding {
        ToolBinding {
            exposed_name: format!("{server_id}_{tool_name}"),
            server_id: server_id.into(),
            tool_name: tool_name.into(),
            description: String::new(),
            parameters: serde_json::json!({}),
        }
    }

    #[test]
    fn tool_log_uses_bare_name_not_uuid_prefix() {
        let uuid = "e8b7199e-1bf3-4517-8ed5-de4e1d89c97f";
        let bindings = vec![binding(uuid, "echo")];
        let exposed = format!("{uuid}_echo");

        let label = display_tool_name(&bindings, &exposed);
        assert_eq!(label.as_ref(), "echo", "日志里应是裸工具名");

        let ev = tool_event_extra(
            "w1",
            "r1",
            &ToolEvent {
                phase: "start",
                tool: &label,
                server_id: bound_server_id(&bindings, &exposed),
                args_preview: "{}",
                result_preview: None,
                duration_ms: None,
                ok: None,
            },
        );
        assert_eq!(ev["tool"], "echo");
        assert!(
            !ev["tool"].as_str().unwrap().contains(uuid),
            "tool 字段不能带 UUID 前缀"
        );
        assert_eq!(ev["server_id"], uuid, "server 单独成字段，不丢信息");
    }

    #[test]
    fn colliding_tool_names_fall_back_to_server_slash_tool() {
        let bindings = vec![binding("s1", "echo"), binding("s2", "echo")];
        assert_eq!(display_tool_name(&bindings, "s1_echo").as_ref(), "s1/echo");
        assert_eq!(display_tool_name(&bindings, "s2_echo").as_ref(), "s2/echo");
    }

    #[test]
    fn internal_and_unknown_tool_names_pass_through() {
        let bindings = vec![binding("s1", "echo")];
        assert_eq!(
            display_tool_name(&bindings, ASK_WORKER_TOOL).as_ref(),
            ASK_WORKER_TOOL
        );
        assert_eq!(bound_server_id(&bindings, ASK_WORKER_TOOL), None);
        assert_eq!(display_tool_name(&bindings, "made_up").as_ref(), "made_up");
    }

    #[test]
    fn logs_and_artifacts_share_teams_home() {
        let logs = logs_dir();
        assert!(
            logs.ends_with(PathBuf::from("com.my-chat").join("teams").join("logs")),
            "{logs:?}"
        );
        let artifacts = artifacts_dir();
        assert!(
            artifacts.ends_with(PathBuf::from("com.my-chat").join("teams").join("artifacts")),
            "{artifacts:?}"
        );
        assert_eq!(logs.parent(), artifacts.parent(), "两目录同在 teams 下");
    }

    #[test]
    fn tool_logs_are_written_as_jsonl() {
        let dir = std::env::temp_dir().join(format!("mychat-tool-logs-{}", uuid::Uuid::new_v4()));
        let logs = vec![
            serde_json::json!({"run_id": "r1", "phase": "start"}),
            serde_json::json!({"run_id": "r1", "phase": "end"}),
        ];
        flush_tool_logs_in(&dir, "r1", &logs).expect("写日志");

        let text = std::fs::read_to_string(dir.join("r1.jsonl")).expect("读日志");
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 2, "每行一条");
        assert!(lines[0].contains("\"start\""));
        assert!(lines[1].contains("\"end\""));

        let _ = std::fs::remove_dir_all(&dir);
    }
}

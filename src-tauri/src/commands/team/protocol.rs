// commands/team/protocol.rs — 经理 / 子体的工具协议与结果契约
//
// 三件事：
//   1. 经理看到的工具：`delegate`（派活）与 `propose_persist`（建议转正）
//   2. 子体看到的工具：MCP 白名单展开成 function schema + 名字映射
//   3. 子体交回给经理的 `WorkerResult`：状态、摘要、结构化发现、产物引用
//
// 摘要策略取自业界实测（Anthropic）：子体探索数万 token，只回传
// 1,000–2,000 token 的蒸馏结果；中间推理与工具轨迹留在子体内部。
// 这里的 `render_worker_result` 是这条规则的落地点，也是它的兜底。

use super::budget::{StopReason, TokenUsage};
use crate::db::teams::{TeamConfig, WorkerSpec};
use serde::{Deserialize, Serialize};

/// 子体给经理的最终交代。**不用自然语言让经理猜成败**——状态是显式的。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WorkerStatus {
    Success,
    /// 做了但没做全：明确缺什么，经理才能决定补人或换路
    Partial {
        missing: Vec<String>,
    },
    Failed {
        error: String,
        retryable: bool,
    },
}

impl WorkerStatus {
    pub fn label(&self) -> &'static str {
        match self {
            Self::Success => "成功",
            Self::Partial { .. } => "部分完成",
            Self::Failed { .. } => "失败",
        }
    }
}

/// 大产物的轻量引用：完整内容落盘，上下文里只放这个。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ArtifactRef {
    pub id: String,
    /// `transcript` / `file` / `search` / `tool_output`
    pub kind: String,
    pub path: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorkerResult {
    pub worker_id: String,
    pub status: WorkerStatus,
    /// 蒸馏摘要。目标 1–2k token，由 `render_worker_result` 兜底截断
    pub summary: String,
    /// 结构化发现，经理可以直接消费；不需要抓自然语言
    #[serde(default)]
    pub findings: serde_json::Value,
    #[serde(default)]
    pub artifacts: Vec<ArtifactRef>,
    #[serde(default)]
    pub usage: TokenUsage,
    pub stop_reason: StopReason,
    pub steps: u32,
}

/// 摘要正文的字符上限。prompt 要求子体把最终消息控制在 1500 字符以内，
/// 这里给两倍余量：中文约 1.5 字符/token，3000 字符仍在 2k token 附近，
/// 兜底只做头尾保留的截断，绝不把子体的原始工具输出整段塞进经理上下文。
pub const SUMMARY_MAX_CHARS: usize = 3000;

/// 把子体结果压成经理能直接读的一段文本。这是「1–2k token 摘要」规则的
/// 执行点：超长摘要截断并标注，产物只给引用，用量单独一行。
pub fn render_worker_result(r: &WorkerResult) -> String {
    use std::fmt::Write as _;
    let mut out = String::new();
    let _ = write!(out, "[{}] ", r.status.label());

    match &r.status {
        WorkerStatus::Success => {}
        WorkerStatus::Partial { missing } => {
            let _ = writeln!(out, "缺少：{}", missing.join("、"));
        }
        WorkerStatus::Failed { error, retryable } => {
            let _ = writeln!(
                out,
                "原因：{error}（{}）",
                if *retryable {
                    "可重试"
                } else {
                    "不可重试"
                }
            );
        }
    }

    out.push_str(&truncate_chars(&r.summary, SUMMARY_MAX_CHARS));

    if !r.findings.is_null() {
        let findings = r.findings.to_string();
        if findings.len() > 2 {
            out.push_str("\n[发现] ");
            out.push_str(&truncate_chars(&findings, 2000));
        }
    }

    if !r.artifacts.is_empty() {
        out.push_str("\n[产物] ");
        let refs: Vec<String> = r
            .artifacts
            .iter()
            .map(|a| format!("{}:{}", a.kind, a.path))
            .collect();
        out.push_str(&refs.join(" | "));
    }

    let _ = write!(out, "\n[用量] {} tokens · {} 步", r.usage.billed(), r.steps);
    out
}

/// 超长文本的头尾保留截断：前 `max * 2/3` + 后 `max * 1/3` 字符，中间用
/// 省略标注替换。结论在开头、产出在结尾，只砍中间才不会丢掉两端的关键信息。
/// 总长不超过 `max + 60`（给标注留位置）；`max` 太小时退化为直接截头。
pub(crate) fn truncate_chars(s: &str, max: usize) -> String {
    let total = s.chars().count();
    if total <= max {
        return s.to_string();
    }
    if max < 20 {
        let kept: String = s.chars().take(max).collect();
        return format!("{kept}…（已截断）");
    }

    let head_len = max * 2 / 3;
    let tail_len = max / 3;
    let omitted = total.saturating_sub(head_len + tail_len);
    let head: String = s.chars().take(head_len).collect();
    let tail: String = s.chars().skip(total - tail_len).collect();
    format!("{head}\n…（中间省略 {omitted} 字符）…\n{tail}")
}

// ── 经理的工具 ─────────────────────────────────────────────

/// 经理能看到的工具列表。子体**不**每个都生成一个工具——那样 worker 一多，
/// 工具列表就爆了，而且函数名要 sanitize 容易冲突。统一走 `delegate`，
/// 用一个 `enum` 参数限定可选的人。
pub fn manager_tools(workers: &[WorkerSpec]) -> Vec<serde_json::Value> {
    // 禁用只是「经理看不见」，配置本身仍然保留。派活 enum 与菜单文本都必须
    // 只列启用者，否则经理会把活派给一个根本不会运行的子体。
    let enabled: Vec<&WorkerSpec> = workers.iter().filter(|w| w.enabled).collect();
    let ids: Vec<String> = enabled.iter().map(|w| w.id.clone()).collect();

    let worker_menu = if enabled.is_empty() {
        "（当前团队没有已启用的子智能体）".to_string()
    } else {
        enabled
            .iter()
            .map(|w| format!("- {}（{}）：{}", w.id, w.name, w.description))
            .collect::<Vec<_>>()
            .join("\n")
    };

    let mut tools = Vec::new();

    // 全员禁用时不生成 delegate：给了也只会被 handle_delegate 拒绝，
    // 不如让模型直接看到「没人可派」。
    if !enabled.is_empty() {
        tools.push(serde_json::json!({
            "type": "function",
            "function": {
                "name": "delegate",
                "description": format!(
                    "把一项任务派给某个子智能体，等它完成后拿回结果。\n\
                     可用的人：\n{worker_menu}\n\
                     子体看不到你和用户的对话，task 必须自包含：背景、目标、约束、期望的输出格式都要写进去。\
                     有依赖的任务要串行，后一个任务要把前一个的结论写进 task。"
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "worker_id": {
                            "type": "string",
                            "enum": ids,
                            "description": "派给哪个子智能体"
                        },
                        "task": {
                            "type": "string",
                            "description": "完整、自包含的任务描述"
                        }
                    },
                    "required": ["worker_id", "task"]
                }
            }
        }));
    }

    tools.push(serde_json::json!({
        "type": "function",
        "function": {
            "name": "propose_persist",
            "description": "建议把一个一次性子智能体转正为长期成员。只在它确实有用、以后还会用到时调用；\
             这是建议，用户会看到并决定同不同意。",
            "parameters": {
                "type": "object",
                "properties": {
                    "worker_id": { "type": "string", "enum": ids },
                    "reason": { "type": "string", "description": "为什么值得长期保留" }
                },
                "required": ["worker_id", "reason"]
            }
        }
    }));

    tools
}

/// 经理的 system prompt。要求它只做三件事：解析、派活、汇总。
pub fn manager_system_prompt(team: &TeamConfig) -> String {
    if !team.manager.system_prompt.trim().is_empty() {
        return team.manager.system_prompt.clone();
    }
    format!(
        "你是「{}」的经理。你不亲自干活，只负责三件事：\n\
         1. 理解用户要什么；\n\
         2. 把工作拆成子任务，用 delegate 派给合适的子智能体；\n\
         3. 汇总子体的结果，给用户一个清晰的答复。\n\
         \n\
         规则：\n\
         - 一次只派一个任务，拿到结果再决定下一步；任务之间有依赖时必须串行。\n\
         - 给子体的 task 要自包含，因为它们看不到这段对话。\n\
         - 子体失败时，判断是换人、改任务描述重试，还是直接向用户说明。\n\
         - 不要编造子体没有汇报过的信息。\n\
         - 全部完成后，直接用最终答复结束，不要再调用工具。",
        team.name
    )
}

// ── 子体的工具 ─────────────────────────────────────────────

/// 一条 MCP 工具绑定：模型看到的函数名 ↔ 实际要调的 `(server, tool)`。
#[derive(Debug, Clone, PartialEq)]
pub struct ToolBinding {
    pub exposed_name: String,
    pub server_id: String,
    pub tool_name: String,
    pub description: String,
    pub parameters: serde_json::Value,
}

impl ToolBinding {
    pub fn to_tool_schema(&self) -> serde_json::Value {
        serde_json::json!({
            "type": "function",
            "function": {
                "name": self.exposed_name,
                "description": self.description,
                "parameters": self.parameters,
            }
        })
    }
}

/// 把函数名限制在 `[A-Za-z0-9_-]`，因为多数 provider 对函数名有字符要求。
pub fn sanitize_tool_name(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    if out.len() > 64 {
        out.truncate(64);
    }
    out
}

/// 给子体生成可调用的工具列表。
///
/// `allowed` 是子体被授予的 `"server_id/tool_name"` 列表；`available` 是
/// 当前实际能列出来的工具（server 是否启用、工具是否存在）。**交集**才是
/// 子体真正能用的——白名单写了但服务器没开，不能假装有。
///
/// 同名冲突时加 `_2`、`_3` 后缀，保证 `exposed_name` 唯一。
pub fn worker_tools(allowed: &[String], available: &[McpToolInfo]) -> Vec<ToolBinding> {
    let mut used: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut out = Vec::new();

    for info in available {
        let key = format!("{}/{}", info.server_id, info.name);
        if !allowed.iter().any(|a| a == &key) {
            continue;
        }
        let base = sanitize_tool_name(&format!("{}_{}", info.server_id, info.name));
        let mut name = base.clone();
        let mut n = 2;
        while used.contains(&name) {
            name = format!("{base}_{n}");
            n += 1;
        }
        used.insert(name.clone());

        let parameters = if info.input_schema.is_null() {
            serde_json::json!({"type": "object", "properties": {}})
        } else {
            info.input_schema.clone()
        };

        out.push(ToolBinding {
            exposed_name: name,
            server_id: info.server_id.clone(),
            tool_name: info.name.clone(),
            description: info.description.clone(),
            parameters,
        });
    }
    out
}

/// 子体看到的工具信息（精简版，避免依赖 `commands::mcp` 的完整结构）。
#[derive(Debug, Clone)]
pub struct McpToolInfo {
    pub server_id: String,
    pub name: String,
    pub description: String,
    pub input_schema: serde_json::Value,
}

/// 子体的 system prompt。第 2 条是 `LangGraph` 点名的失败模式：
/// 子体跑了工具却没把结果写进最终消息，经理就只能看到「已完成」。
pub fn worker_system_prompt(worker: &WorkerSpec, task: &str) -> String {
    format!(
        "你是「{}」，团队里的执行者。\n\
         \n\
         职责：{}\n\
         {}\n\
         规则：\n\
         1. 只能通过提供给你的工具做事。工具做不到的，直接说做不到，不要假装。\n\
         2. 全部完成后，用最终消息汇报。**这是经理唯一能看到的内容**，\n\
            必须按下面三段写，不要复述执行过程，不要贴工具输出原文：\n\
            【结论】一句话说清做成了什么。\n\
            【关键发现】支撑结论的具体数据、文件路径、URL、报错信息；没有就写「无」。\n\
            【产出物】新建/修改的文件、命令、需要经理决策的事项；没有就写「无」。\n\
         3. 最终消息总长不超过 1500 个字符。超出部分会被直接砍掉，经理看不到。\n\
         4. 如果只完成了一部分，明确写出「完成了什么」「缺什么」「为什么」。\n\
         5. 不要编造没有通过工具获得的信息。\n\
         \n\
         经理交给你的任务：\n{task}",
        worker.name,
        worker.description,
        if worker.system_prompt.trim().is_empty() {
            String::new()
        } else {
            format!("\n补充设定：{}\n", worker.system_prompt.trim())
        }
    )
}

// ── 经理的决策解析 ────────────────────────────────────────

/// 经理一次工具调用翻译成的决策。放在协议层是为了可单测：
/// 经理循环里真正容易写错的就是「这个调用到底要干什么」。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ManagerAction {
    Delegate {
        worker_id: String,
        task: String,
    },
    ProposePersist {
        worker_id: String,
        reason: String,
    },
    /// 模型编了一个不存在的工具名
    Unknown {
        name: String,
    },
    /// 调用的 arguments 是坏 JSON。**优先于**工具名判断——否则 delegate 的
    /// 参数解析失败会被当成「`worker_id` 为空」，报出误导性的「没有这个子体」。
    InvalidArgs {
        name: String,
        error: String,
    },
}

/// 解析一次工具调用。缺字段时返回空串而不是 `Option`——空串会在下游被
/// 校验成明确的错误（「没有这个 id 的子体」），比在这里静默吞掉更好排查。
pub fn classify_tool_call(call: &super::llm::ToolCall) -> ManagerAction {
    // 参数根本没解析出来时，先报参数错误，不要拿空对象去猜意图
    if let Some(error) = &call.parse_error {
        return ManagerAction::InvalidArgs {
            name: call.name.clone(),
            error: error.clone(),
        };
    }
    match call.name.as_str() {
        "delegate" => ManagerAction::Delegate {
            worker_id: call.arguments["worker_id"]
                .as_str()
                .unwrap_or("")
                .to_string(),
            task: call.arguments["task"].as_str().unwrap_or("").to_string(),
        },
        "propose_persist" => ManagerAction::ProposePersist {
            worker_id: call.arguments["worker_id"]
                .as_str()
                .unwrap_or("")
                .to_string(),
            reason: call.arguments["reason"].as_str().unwrap_or("").to_string(),
        },
        other => ManagerAction::Unknown {
            name: other.to_string(),
        },
    }
}

// ── OpenAI 消息构造 ────────────────────────────────────────

/// assistant 带工具调用的消息。`arguments` 必须转回 JSON **字符串**。
pub fn assistant_tool_calls_message(
    content: &str,
    calls: &[super::llm::ToolCall],
) -> serde_json::Value {
    let arr: Vec<serde_json::Value> = calls
        .iter()
        .map(|c| {
            serde_json::json!({
                "id": c.id,
                "type": "function",
                "function": {
                    "name": c.name,
                    "arguments": c.arguments.to_string()
                }
            })
        })
        .collect();
    serde_json::json!({
        "role": "assistant",
        "content": if content.is_empty() { serde_json::Value::Null } else { serde_json::json!(content) },
        "tool_calls": arr
    })
}

/// tool 结果消息。`tool_call_id` 必须与 assistant 那条一一对应。
pub fn tool_result_message(call_id: &str, content: &str) -> serde_json::Value {
    serde_json::json!({
        "role": "tool",
        "tool_call_id": call_id,
        "content": content
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::team::llm::ToolCall;
    use crate::db::teams::{ManagerSpec, WorkerBudget};

    fn worker(id: &str, name: &str) -> WorkerSpec {
        WorkerSpec {
            id: id.into(),
            name: name.into(),
            description: format!("{name} 负责的事"),
            system_prompt: String::new(),
            model: String::new(),
            skills: vec![],
            mcp_tools: vec![],
            can_talk_to: vec![],
            budget: WorkerBudget::default(),
            persistent: false,
            enabled: true,
        }
    }

    fn team(workers: Vec<WorkerSpec>) -> TeamConfig {
        TeamConfig {
            id: "t".into(),
            name: "测试团队".into(),
            manager: ManagerSpec {
                model: "m".into(),
                system_prompt: String::new(),
                temperature: None,
            },
            workers,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    fn mcp(server: &str, name: &str) -> McpToolInfo {
        McpToolInfo {
            server_id: server.into(),
            name: name.into(),
            description: format!("{server} 的 {name}"),
            input_schema: serde_json::json!({"type":"object","properties":{}}),
        }
    }

    #[test]
    fn manager_tools_include_delegate_with_worker_enum() {
        let tools = manager_tools(&[worker("w1", "研究员"), worker("w2", "写手")]);
        let delegate = &tools[0]["function"];
        assert_eq!(delegate["name"], "delegate");
        assert_eq!(
            delegate["parameters"]["properties"]["worker_id"]["enum"][0],
            "w1"
        );
        assert_eq!(
            delegate["parameters"]["properties"]["worker_id"]["enum"][1],
            "w2"
        );
        assert_eq!(tools[1]["function"]["name"], "propose_persist");
    }

    #[test]
    fn manager_tools_with_no_workers_still_valid() {
        let tools = manager_tools(&[]);
        assert_eq!(tools.len(), 1, "没子体时不生成 delegate，只留转正建议");
        assert_eq!(tools[0]["function"]["name"], "propose_persist");
    }

    #[test]
    fn manager_tools_exclude_disabled_workers() {
        let mut off = worker("w2", "退役写手");
        off.enabled = false;
        let tools = manager_tools(&[worker("w1", "研究员"), off]);

        let delegate = &tools[0]["function"];
        assert_eq!(delegate["name"], "delegate");
        let ids = delegate["parameters"]["properties"]["worker_id"]["enum"]
            .as_array()
            .expect("enum 是数组");
        assert_eq!(ids, &vec![serde_json::json!("w1")], "只列启用者");
        let desc = delegate["description"].as_str().unwrap_or("");
        assert!(!desc.contains("退役写手"), "菜单文本不能出现被禁用的人");
        assert!(!desc.contains("w2"), "菜单文本不能出现被禁用的 id");

        let propose_ids = tools[1]["function"]["parameters"]["properties"]["worker_id"]["enum"]
            .as_array()
            .expect("enum 是数组");
        assert_eq!(propose_ids, &vec![serde_json::json!("w1")]);
    }

    #[test]
    fn manager_tools_all_disabled_has_no_delegate() {
        let mut a = worker("w1", "甲");
        a.enabled = false;
        let mut b = worker("w2", "乙");
        b.enabled = false;
        let tools = manager_tools(&[a, b]);
        assert_eq!(tools.len(), 1, "全员禁用时不应生成 delegate");
        assert_eq!(tools[0]["function"]["name"], "propose_persist");
    }

    #[test]
    fn manager_prompt_defaults_and_respects_custom() {
        let mut t = team(vec![]);
        let default = manager_system_prompt(&t);
        assert!(default.contains("经理"));
        assert!(default.contains("测试团队"));

        t.manager.system_prompt = "自定义".into();
        assert_eq!(manager_system_prompt(&t), "自定义");
    }

    #[test]
    fn worker_tools_only_expose_allowed_and_available() {
        let allowed = vec!["srv/a".to_string()];
        let available = vec![mcp("srv", "a"), mcp("srv", "b"), mcp("other", "a")];

        let tools = worker_tools(&allowed, &available);
        assert_eq!(tools.len(), 1, "只有白名单且存在的工具才给");
        assert_eq!(tools[0].tool_name, "a");
        assert_eq!(tools[0].server_id, "srv");
        assert_eq!(tools[0].exposed_name, "srv_a");
    }

    #[test]
    fn worker_tools_deduplicate_exposed_names() {
        // sanitize 后可能撞名：srv.a/x 与 srv_a/x 都变成 srv_a_x
        // （连字符 `-` 是合法函数名字符，会被保留，所以不用它构造冲突）
        let allowed = vec!["srv.a/x".to_string(), "srv_a/x".to_string()];
        let available = vec![mcp("srv.a", "x"), mcp("srv_a", "x")];

        let tools = worker_tools(&allowed, &available);
        assert_eq!(tools.len(), 2);
        assert_ne!(
            tools[0].exposed_name, tools[1].exposed_name,
            "函数名必须唯一"
        );
        assert_eq!(tools[0].exposed_name, "srv_a_x");
        assert_eq!(tools[1].exposed_name, "srv_a_x_2");
    }

    #[test]
    fn sanitize_tool_name_strips_forbidden_chars() {
        assert_eq!(sanitize_tool_name("srv/tool.v2"), "srv_tool_v2");
        assert_eq!(sanitize_tool_name("中文"), "__");
    }

    #[test]
    fn worker_prompt_forces_findings_into_final_message() {
        let w = worker("w1", "研究员");
        let p = worker_system_prompt(&w, "查一下 X");
        assert!(p.contains("经理唯一能看到"), "必须强调汇报是唯一出口");
        assert!(p.contains("查一下 X"), "任务要嵌进去");
        assert!(p.contains("1500 个字符"), "口径要明确到字符");
        assert!(p.contains("【结论】"), "要有结论段");
        assert!(p.contains("【关键发现】"), "要有关键发现段");
        assert!(p.contains("【产出物】"), "要有产出物段");
    }

    #[test]
    fn render_success_result_is_compact() {
        let r = WorkerResult {
            worker_id: "w1".into(),
            status: WorkerStatus::Success,
            summary: "找到了三条资料".into(),
            findings: serde_json::json!({"count": 3}),
            artifacts: vec![],
            usage: TokenUsage {
                input: 100,
                output: 50,
                cached_input: 0,
            },
            stop_reason: StopReason::Completed,
            steps: 2,
        };
        let text = render_worker_result(&r);
        assert!(text.contains("[成功]"));
        assert!(text.contains("找到了三条资料"));
        assert!(text.contains("150 tokens"));
        assert!(text.contains("2 步"));
    }

    #[test]
    fn render_partial_lists_missing() {
        let r = WorkerResult {
            worker_id: "w1".into(),
            status: WorkerStatus::Partial {
                missing: vec!["第二个网站".into()],
            },
            summary: "只完成一半".into(),
            findings: serde_json::Value::Null,
            artifacts: vec![],
            usage: TokenUsage::default(),
            stop_reason: StopReason::MaxSteps,
            steps: 8,
        };
        let text = render_worker_result(&r);
        assert!(text.contains("[部分完成]"));
        assert!(text.contains("第二个网站"));
    }

    #[test]
    fn render_failed_marks_retryable() {
        let r = WorkerResult {
            worker_id: "w1".into(),
            status: WorkerStatus::Failed {
                error: "接口 500".into(),
                retryable: true,
            },
            summary: String::new(),
            findings: serde_json::Value::Null,
            artifacts: vec![],
            usage: TokenUsage::default(),
            stop_reason: StopReason::Error,
            steps: 1,
        };
        let text = render_worker_result(&r);
        assert!(text.contains("[失败]"));
        assert!(text.contains("可重试"));
    }

    #[test]
    fn render_truncates_long_summary() {
        let r = WorkerResult {
            worker_id: "w1".into(),
            status: WorkerStatus::Success,
            summary: "字".repeat(SUMMARY_MAX_CHARS + 100),
            findings: serde_json::Value::Null,
            artifacts: vec![],
            usage: TokenUsage::default(),
            stop_reason: StopReason::Completed,
            steps: 1,
        };
        let text = render_worker_result(&r);
        assert!(text.contains("中间省略"), "超长要标注省略了多少");
        assert!(text.chars().count() <= SUMMARY_MAX_CHARS + 80, "总长要受控");
    }

    #[test]
    fn smart_truncate_keeps_head_and_tail() {
        let head = "A".repeat(10);
        let tail = "B".repeat(10);
        let input = format!("{head}{}{tail}", "中".repeat(180));
        assert_eq!(input.chars().count(), 200);

        let got = truncate_chars(&input, 100);
        assert!(got.starts_with(&head), "头部要保留: {got}");
        assert!(got.ends_with(&tail), "尾部要保留: {got}");
        assert!(got.contains("中间省略"), "要有省略标注");
        assert!(got.chars().count() <= 100 + 60, "总长要受控");
    }

    #[test]
    fn assistant_message_serializes_arguments_as_string() {
        let calls = vec![ToolCall {
            id: "c1".into(),
            name: "delegate".into(),
            arguments: serde_json::json!({"worker_id":"w1"}),
            parse_error: None,
        }];
        let msg = assistant_tool_calls_message("", &calls);
        assert_eq!(msg["role"], "assistant");
        assert!(msg["content"].is_null());
        let args = msg["tool_calls"][0]["function"]["arguments"]
            .as_str()
            .expect("必须是字符串");
        assert!(args.contains("worker_id"));
    }

    #[test]
    fn tool_result_message_keeps_call_id() {
        let msg = tool_result_message("c1", "结果");
        assert_eq!(msg["role"], "tool");
        assert_eq!(msg["tool_call_id"], "c1");
        assert_eq!(msg["content"], "结果");
    }

    // ── 经理决策解析 ────────────────────────────────────────

    fn call(name: &str, args: serde_json::Value) -> crate::commands::team::llm::ToolCall {
        crate::commands::team::llm::ToolCall {
            id: "c".into(),
            name: name.into(),
            arguments: args,
            parse_error: None,
        }
    }

    #[test]
    fn classify_delegate_extracts_worker_and_task() {
        let got = classify_tool_call(&call(
            "delegate",
            serde_json::json!({"worker_id": "w1", "task": "查资料"}),
        ));
        assert_eq!(
            got,
            ManagerAction::Delegate {
                worker_id: "w1".into(),
                task: "查资料".into()
            }
        );
    }

    #[test]
    fn classify_delegate_with_missing_fields_yields_empty_strings() {
        let got = classify_tool_call(&call("delegate", serde_json::json!({})));
        assert_eq!(
            got,
            ManagerAction::Delegate {
                worker_id: String::new(),
                task: String::new()
            },
            "缺字段留空串，让下游报明确错误"
        );
    }

    #[test]
    fn classify_propose_persist() {
        let got = classify_tool_call(&call(
            "propose_persist",
            serde_json::json!({"worker_id": "w2", "reason": "好用"}),
        ));
        assert_eq!(
            got,
            ManagerAction::ProposePersist {
                worker_id: "w2".into(),
                reason: "好用".into()
            }
        );
    }

    #[test]
    fn classify_unknown_tool_is_flagged() {
        assert_eq!(
            classify_tool_call(&call("write_file", serde_json::json!({}))),
            ManagerAction::Unknown {
                name: "write_file".into()
            },
            "经理编出来的工具名要能识别"
        );
    }

    #[test]
    fn classify_bad_arguments_reports_invalid_args_not_empty_worker() {
        // delegate 的参数是坏 JSON：不能落到「worker_id 为空 → 没有这个子体」
        let bad = ToolCall {
            id: "c".into(),
            name: "delegate".into(),
            arguments: serde_json::Value::Null,
            parse_error: Some("参数不是合法 JSON: {坏的".into()),
        };
        match classify_tool_call(&bad) {
            ManagerAction::InvalidArgs { name, error } => {
                assert_eq!(name, "delegate");
                assert!(error.contains("不是合法 JSON"));
            }
            other => panic!("坏参数应报 InvalidArgs，而不是 {other:?}"),
        }
    }

    #[test]
    fn classify_bad_arguments_wins_over_unknown_tool() {
        let bad = ToolCall {
            id: "c".into(),
            name: "不存在的工具".into(),
            arguments: serde_json::Value::Null,
            parse_error: Some("坏 JSON".into()),
        };
        assert!(
            matches!(classify_tool_call(&bad), ManagerAction::InvalidArgs { .. }),
            "parse_error 优先于工具名判断"
        );
    }
}

// commands/team/runner.rs — agent loop 的状态机
//
// 这里只做「什么时候继续、什么时候收尾、什么时候停」的裁决，不碰网络。
// 真正的异步循环在 worker.rs / manager.rs 里，它们每一轮都问这里上一次：
//
//   tick()   → Continue / Stop(reason)
//   plan()   → 这一轮要不要给工具、有没有警告要注入
//   observe()→ 记一步工具调用，判断是否陷入循环
//   charge() → 用 usage 记账
//   finish_round() → 一轮结束
//
// 几个关键约束（来自业界实现交叉比对）：
// - 超时用**绝对 deadline**，不是每次调用重新计时；
// - 预算到 100% 时不直接杀，而是注入「收尾」指令、关掉工具再跑一轮，
//   让模型基于已有结果给出答案；
// - 警告/收尾提示一律排在**工具结果之后**注入，绝不能插在 assistant 的
//   tool_calls 和 tool 消息之间——那样 OpenAI 会报 tool_call_id 无响应。

use super::budget::{
    Budget, BudgetAction, LoopAction, LoopDetector, StepSig, StopReason, TokenUsage,
};
use std::time::{Duration, Instant};

#[derive(Debug, Clone)]
pub struct RunLimits {
    pub max_tokens: u64,
    pub max_steps: u32,
    pub timeout: Duration,
}

impl Default for RunLimits {
    fn default() -> Self {
        Self {
            max_tokens: 32_000,
            max_steps: 8,
            timeout: Duration::from_mins(5),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Tick {
    Continue,
    Stop(StopReason),
}

/// 这一轮请求的形态。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequestPlan {
    /// `false` = 收尾轮：不提供工具，让模型只能用现有结果作答
    pub tools_enabled: bool,
    /// 按顺序追加到消息列表末尾的警告（都在工具结果之后）
    pub injections: Vec<String>,
}

#[derive(Debug)]
pub struct LoopState {
    budget: Budget,
    detector: LoopDetector,
    limits: RunLimits,
    deadline: Instant,
    step: u32,
    call_seq: u64,
    usage: TokenUsage,
    /// 有多少次 usage 是全 0（provider 没回 usage）。预算门禁据此判断是否
    /// 形同虚设——不精确估算，但报告里必须能看见。
    usage_missing: u32,
    pending: Vec<String>,
    /// 已经安排了收尾轮（关工具、要求给最终答案）
    wrap_requested: bool,
    /// 收尾轮已经跑过
    wrap_done: bool,
    wrap_reason: Option<StopReason>,
    stop_reason: StopReason,
    /// 最近一次 `plan()` 是否给了工具。收尾可能在一轮中途（`observe`）触发，
    /// 那时本轮仍带着工具，不能算「收尾轮已服务」。
    current_tools_enabled: bool,
}

impl LoopState {
    pub fn new(limits: RunLimits) -> Self {
        let deadline = Instant::now() + limits.timeout;
        let max_tokens = limits.max_tokens.max(1);
        Self {
            budget: Budget::new(max_tokens),
            detector: LoopDetector::new(),
            limits,
            deadline,
            step: 0,
            call_seq: 0,
            usage: TokenUsage::default(),
            usage_missing: 0,
            pending: Vec::new(),
            wrap_requested: false,
            wrap_done: false,
            wrap_reason: None,
            stop_reason: StopReason::Completed,
            current_tools_enabled: true,
        }
    }

    /// 每轮开始前调用。返回 `Stop` 就不该再发请求。
    pub fn tick(&mut self) -> Tick {
        if Instant::now() >= self.deadline {
            self.stop_reason = StopReason::Deadline;
            return Tick::Stop(StopReason::Deadline);
        }
        // 顺序：deadline → wrap_done → max_steps → budget。
        // wrap_done 必须先于 max_steps：收尾轮跑完后 step 通常已经到顶，
        // 此时应当带着收尾原因停下来，而不是再安排一次收尾。
        if self.wrap_done {
            let reason = self.wrap_reason.unwrap_or(StopReason::TokenBudget);
            self.stop_reason = reason;
            return Tick::Stop(reason);
        }
        if self.step >= self.limits.max_steps {
            // 步数到顶不是直接杀：像预算耗尽那样先要一轮关工具的收尾答复，
            // 让模型把已有结果讲清楚，下一轮 tick 才真正 Stop。
            self.request_wrap(
                StopReason::MaxSteps,
                format!(
                    "[STEP LIMIT] 已达到本次运行的步数上限（{} 步）。\
                     基于已有结果直接给出最终答复，不要再调用工具；\
                     若任务未完成，明确说明完成了什么、还缺什么。",
                    self.limits.max_steps
                ),
            );
        }

        match self.budget.check() {
            BudgetAction::ForceFinal(msg) => self.request_wrap(StopReason::TokenBudget, msg),
            BudgetAction::Warn(msg) => self.pending.push(msg),
            BudgetAction::None => {}
        }
        Tick::Continue
    }

    /// 取出这一轮的形态。会清空待注入的警告，并记下本轮是否给了工具，
    /// 供 `finish_round` 判断收尾轮是否真的跑过。
    pub fn plan(&mut self) -> RequestPlan {
        let tools_enabled = !self.wrap_requested;
        self.current_tools_enabled = tools_enabled;
        RequestPlan {
            tools_enabled,
            injections: std::mem::take(&mut self.pending),
        }
    }

    /// 安排收尾。已经安排过就不重复（预算和循环检测可能同时触发）。
    pub fn request_wrap(&mut self, reason: StopReason, msg: String) {
        if self.wrap_requested {
            return;
        }
        self.wrap_requested = true;
        self.wrap_reason = Some(reason);
        self.pending.push(msg);
    }

    /// 记一步工具调用。循环检测触发时自动安排收尾或注入提醒。
    pub fn observe(&mut self, sig: StepSig) {
        match self.detector.observe(sig) {
            LoopAction::Nudge(m) => self.pending.push(m),
            LoopAction::ForceFinal(m) => self.request_wrap(StopReason::LoopCapped, m),
            LoopAction::None => {}
        }
    }

    /// 用一次模型响应的 usage 记账。`call_seq` 由这里单调递增，
    /// 不依赖 provider 的消息 id（有的会复用，靠它会漏记）。
    pub fn charge(&mut self, usage: TokenUsage) {
        self.call_seq += 1;
        // usage 全 0 = provider 没回报用量。预算永远累加不到，门禁形同虚设，
        // 必须计数并在报告里暴露（见 `LoopReport::usage_missing`）。
        if usage.input == 0 && usage.output == 0 && usage.cached_input == 0 {
            self.usage_missing = self.usage_missing.saturating_add(1);
        }
        self.budget.charge(self.call_seq, usage);
        self.usage.input = self.usage.input.saturating_add(usage.input);
        self.usage.output = self.usage.output.saturating_add(usage.output);
        self.usage.cached_input = self.usage.cached_input.saturating_add(usage.cached_input);
    }

    /// 一轮结束。**只有真正关掉工具的收尾轮跑完**才标记为已服务，下一轮
    /// `tick` 才会 Stop。
    ///
    /// 收尾可能在一轮中途由 `observe`（循环检测）触发，那一轮 `plan()` 已经
    /// 给了工具。若此时无条件置 `wrap_done`，那条 `[FORCED STOP]` 消息根本
    /// 没发出去，模型就失去了收尾机会——这是本函数要守住的边界。
    pub fn finish_round(&mut self) {
        self.step += 1;
        if self.wrap_requested && !self.current_tools_enabled {
            self.wrap_done = true;
        }
    }

    /// 正常结束（模型不再调工具）。记下原因并返回统计。
    ///
    /// 如果这次结束发生在收尾轮之后，`stop_reason` 要反映被掐断的真实原因
    /// （预算 / 循环），不能笼统地记成「完成」——上层要靠它判断结果是否完整。
    pub fn complete(mut self) -> LoopReport {
        if self.stop_reason == StopReason::Completed && self.wrap_requested {
            self.stop_reason = self.wrap_reason.unwrap_or(StopReason::TokenBudget);
        }
        LoopReport {
            usage: self.usage,
            usage_missing: self.usage_missing,
            steps: self.step,
            stop_reason: self.stop_reason,
            spent: self.budget.used(),
            max_tokens: self.budget.max_total(),
        }
    }

    /// 异常结束（网络错误等）。
    pub fn abort(mut self, reason: StopReason) -> LoopReport {
        self.stop_reason = reason;
        LoopReport {
            usage: self.usage,
            usage_missing: self.usage_missing,
            steps: self.step,
            stop_reason: self.stop_reason,
            spent: self.budget.used(),
            max_tokens: self.budget.max_total(),
        }
    }

    /// 距离 deadline 还剩多久。给下一次 HTTP 调用做超时上限。
    pub fn remaining_time(&self) -> Duration {
        self.deadline.saturating_duration_since(Instant::now())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoopReport {
    pub usage: TokenUsage,
    /// 有多少轮 usage 全 0（provider 没回用量）。非 0 说明预算门禁不可信。
    pub usage_missing: u32,
    pub steps: u32,
    pub stop_reason: StopReason,
    pub spent: u64,
    pub max_tokens: u64,
}

impl LoopReport {
    /// 正常完成且没被任何闸门掐断。
    pub fn is_clean(&self) -> bool {
        self.stop_reason == StopReason::Completed
    }
}

/// 判定这一轮该怎么收场。
///
/// - 模型没要工具：直接把它的话当最终答复（内容可能为空，由上层补占位）。
/// - 模型要工具、但本轮是收尾轮（`tools_enabled == false`）：**忽略**这些
///   调用，把正文当最终答复。收尾轮本来就承诺「不再执行工具」，模型硬塞
///   `tool_calls` 时也不能破例；正文为空则给一句兜底说明。
/// - 其余情况：`None`，照常执行工具。
pub fn round_ending(tools_enabled: bool, wants_tools: bool, content: &str) -> Option<String> {
    if wants_tools {
        if tools_enabled {
            return None;
        }
        return Some(if content.trim().is_empty() {
            "（工具已因预算或循环限制禁用，模型未能给出更多结论）".to_string()
        } else {
            content.to_string()
        });
    }
    Some(content.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn limits(max_steps: u32, max_tokens: u64, timeout: Duration) -> RunLimits {
        RunLimits {
            max_tokens,
            max_steps,
            timeout,
        }
    }

    fn sig(call: u64, result: u64) -> StepSig {
        StepSig {
            call,
            result: Some(result),
        }
    }

    #[test]
    fn stops_at_max_steps() {
        let mut s = LoopState::new(limits(2, 1_000_000, Duration::from_mins(1)));

        // 第 1 轮：正常
        assert_eq!(s.tick(), Tick::Continue);
        assert!(s.plan().tools_enabled);
        s.finish_round();

        // 第 2 轮：步数正好到顶，这一轮仍然正常跑完
        assert_eq!(s.tick(), Tick::Continue);
        assert!(s.plan().tools_enabled);
        s.finish_round();

        // 到顶后不能立刻停：先补一轮关工具的收尾
        assert_eq!(s.tick(), Tick::Continue, "到顶后先给收尾轮");
        let wrap = s.plan();
        assert!(!wrap.tools_enabled, "收尾轮必须关工具");
        assert!(
            wrap.injections.iter().any(|m| m.contains("STEP LIMIT")),
            "收尾轮要说明步数到顶: {:?}",
            wrap.injections
        );
        s.finish_round();

        // 收尾轮跑完才真正停，且原因如实是步数上限
        assert_eq!(s.tick(), Tick::Stop(StopReason::MaxSteps));
    }

    #[test]
    fn max_steps_wrap_round_treats_content_as_final_answer() {
        let mut s = LoopState::new(limits(1, 1_000_000, Duration::from_mins(1)));
        assert_eq!(s.tick(), Tick::Continue);
        assert!(s.plan().tools_enabled);
        s.finish_round();

        assert_eq!(s.tick(), Tick::Continue);
        let wrap = s.plan();
        assert!(!wrap.tools_enabled);

        // 收尾轮里模型不顾协议仍返回 tool_calls：忽略调用，正文即最终答复
        let text =
            round_ending(wrap.tools_enabled, true, "基于已有结果的结论").expect("收尾轮必须收场");
        assert_eq!(text, "基于已有结果的结论");

        s.finish_round();
        assert_eq!(s.tick(), Tick::Stop(StopReason::MaxSteps));
        assert_eq!(s.complete().stop_reason, StopReason::MaxSteps);
    }

    #[test]
    fn max_steps_and_budget_exhausted_wrap_only_once() {
        let mut s = LoopState::new(limits(1, 100, Duration::from_mins(1)));
        assert_eq!(s.tick(), Tick::Continue);
        assert!(s.plan().tools_enabled);
        s.charge(TokenUsage {
            input: 200,
            output: 0,
            cached_input: 0,
        });
        s.finish_round();

        // 同一轮里步数到顶 + 预算耗尽：只能安排一次收尾
        assert_eq!(s.tick(), Tick::Continue);
        let wrap = s.plan();
        assert!(!wrap.tools_enabled);
        assert_eq!(
            wrap.injections.len(),
            1,
            "预算不应再追加第二条收尾指令: {:?}",
            wrap.injections
        );
        assert!(
            wrap.injections[0].contains("STEP LIMIT"),
            "先触发的是步数上限: {:?}",
            wrap.injections
        );
        s.finish_round();
        assert_eq!(s.tick(), Tick::Stop(StopReason::MaxSteps));
    }

    #[test]
    fn stops_immediately_when_timeout_is_zero() {
        let mut s = LoopState::new(limits(10, 1_000_000, Duration::ZERO));
        assert_eq!(s.tick(), Tick::Stop(StopReason::Deadline));
    }

    #[test]
    fn budget_exhaustion_wraps_up_for_exactly_one_round() {
        let mut s = LoopState::new(limits(10, 100, Duration::from_mins(1)));

        // 第 1 轮正常
        assert_eq!(s.tick(), Tick::Continue);
        assert!(s.plan().tools_enabled);
        s.charge(TokenUsage {
            input: 200,
            output: 0,
            cached_input: 0,
        });
        s.finish_round();

        // 预算已超：安排收尾轮——工具必须关掉，且带一条收尾指令
        assert_eq!(s.tick(), Tick::Continue);
        let plan = s.plan();
        assert!(!plan.tools_enabled, "收尾轮不能给工具");
        assert!(
            plan.injections.iter().any(|m| m.contains("TOKEN BUDGET")),
            "要有收尾指令: {:?}",
            plan.injections
        );
        s.finish_round();

        // 收尾轮跑完就必须停，不能无限给收尾机会
        assert_eq!(s.tick(), Tick::Stop(StopReason::TokenBudget));
    }

    #[test]
    fn loop_detection_wraps_up_and_marks_loop_capped() {
        let mut s = LoopState::new(limits(20, 1_000_000, Duration::from_mins(1)));
        for _ in 0..3 {
            s.tick();
            s.plan();
            s.observe(sig(1, 9));
            s.finish_round();
        }
        // 3 次相同应产生 nudge，不立刻收尾
        let plan = s.plan();
        assert!(
            !plan.injections.is_empty() || plan.tools_enabled,
            "第一次检测不能直接停"
        );

        for _ in 0..2 {
            s.observe(sig(1, 9));
        }
        let plan = s.plan();
        assert!(!plan.tools_enabled, "5 次相同后进入收尾轮");

        s.finish_round();
        assert_eq!(s.tick(), Tick::Stop(StopReason::LoopCapped));
    }

    #[test]
    fn warnings_are_emitted_once_and_then_cleared() {
        let mut s = LoopState::new(limits(10, 100, Duration::from_mins(1)));
        s.charge(TokenUsage {
            input: 85,
            output: 0,
            cached_input: 0,
        });
        s.tick();
        let first = s.plan();
        assert!(!first.injections.is_empty(), "80% 应产生警告");

        s.finish_round();
        s.tick();
        let second = s.plan();
        assert!(second.injections.is_empty(), "警告不能每轮重复注入");
    }

    #[test]
    fn charge_accumulates_usage() {
        let mut s = LoopState::new(limits(10, 1_000_000, Duration::from_mins(1)));
        s.charge(TokenUsage {
            input: 10,
            output: 5,
            cached_input: 3,
        });
        s.charge(TokenUsage {
            input: 20,
            output: 7,
            cached_input: 1,
        });
        let r = s.complete();
        assert_eq!(r.usage.input, 30);
        assert_eq!(r.usage.output, 12);
        assert_eq!(r.usage.cached_input, 4);
        assert_eq!(r.spent, 42);
    }

    #[test]
    fn complete_is_clean_only_without_wrap() {
        let mut s = LoopState::new(limits(10, 1_000_000, Duration::from_mins(1)));
        s.tick();
        s.finish_round();
        assert!(s.complete().is_clean());

        let mut s = LoopState::new(limits(10, 100, Duration::from_mins(1)));
        s.charge(TokenUsage {
            input: 200,
            output: 0,
            cached_input: 0,
        });
        s.tick();
        let r = s.complete();
        assert!(!r.is_clean(), "被预算掐断不算干净结束");
    }

    #[test]
    fn remaining_time_never_panics() {
        let s = LoopState::new(limits(10, 1000, Duration::ZERO));
        let _ = s.remaining_time();
    }

    #[test]
    fn abort_records_reason() {
        let s = LoopState::new(limits(10, 1000, Duration::from_mins(1)));
        let r = s.abort(StopReason::Error);
        assert_eq!(r.stop_reason, StopReason::Error);
    }

    #[test]
    fn wrap_triggered_mid_round_still_gets_a_final_round() {
        let mut s = LoopState::new(limits(20, 1_000_000, Duration::from_mins(1)));

        // 这一轮开始时还没收尾，plan 会给工具
        assert_eq!(s.tick(), Tick::Continue);
        let first = s.plan();
        assert!(first.tools_enabled);

        // 轮中循环检测触发收尾（5 次相同签名）
        for _ in 0..5 {
            s.observe(sig(1, 9));
        }
        s.finish_round();

        // 关键：收尾是在带工具的这一轮触发的，下一轮绝不能直接 Stop——
        // 必须先补一个关工具的收尾轮，把 [FORCED STOP] 交到模型手里
        assert_eq!(s.tick(), Tick::Continue, "收尾轮还没跑，不能停");
        let wrap = s.plan();
        assert!(!wrap.tools_enabled, "补的收尾轮必须关工具");
        assert!(
            !wrap.injections.is_empty(),
            "收尾轮要带上 [FORCED STOP] 注入"
        );
        s.finish_round();

        // 收尾轮跑完才真正停
        assert_eq!(s.tick(), Tick::Stop(StopReason::LoopCapped));
    }

    #[test]
    fn round_ending_closes_wrap_round_with_content() {
        // 收尾轮模型硬塞 tool_calls：忽略调用，正文就是最终答复
        assert_eq!(
            round_ending(false, true, "基于已有结果的结论"),
            Some("基于已有结果的结论".to_string())
        );
        // 正文为空时不能静默吞掉，要有兜底说明
        let fallback = round_ending(false, true, "   ").expect("也要收尾");
        assert!(fallback.contains("工具"), "兜底说明要讲清原因: {fallback}");

        // 正常轮要执行工具
        assert_eq!(round_ending(true, true, ""), None);
        // 没要工具 = 收工
        assert_eq!(round_ending(true, false, "完成"), Some("完成".to_string()));
    }

    #[test]
    fn all_zero_usage_is_counted_in_report() {
        let mut s = LoopState::new(limits(10, 1_000_000, Duration::from_mins(1)));
        s.charge(TokenUsage::default());
        s.charge(TokenUsage {
            input: 10,
            output: 5,
            cached_input: 0,
        });
        s.charge(TokenUsage::default());
        let r = s.complete();
        assert_eq!(r.usage_missing, 2, "两次全 0 的 usage 都要计数");
        assert_eq!(r.usage.input, 10, "正常 usage 照常累加");
    }
}

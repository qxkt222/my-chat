// commands/team/budget.rs — 预算记账、循环检测、终止原因
//
// 阈值来自几个生产实现的交叉比对（deer-flow / OpenHands / Gemini CLI）：
// - 预算：80% 注入警告、100% 强制收尾。只剥「未执行」的 tool_calls，
//   已完成的 tool results 必须留着，否则下一次请求会因 tool_call 没有
//   对应 tool_result 而报 400。
// - 循环：同一「调用 + 结果」连续 3 次警告、5 次强制收尾；A,B,A,B 交替
//   模式重复到第 6 个周期强制收尾。
// - 警告不要一检测到就终止：先让模型自己跳出来（nudge），重复才硬停。
//
// 本模块是纯逻辑，不碰网络、不碰数据库，所有阈值都能在单测里钉住。

use serde::{Deserialize, Serialize};
use std::collections::{HashSet, VecDeque};
use std::hash::{Hash, Hasher};

/// 一次模型响应的用量。`input` 已包含缓存命中部分——三家的 `usage` 字段口径
/// 不同，这里只合计「账单会算的」那几个数，缓存细分只用于展示。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TokenUsage {
    pub input: u64,
    pub output: u64,
    pub cached_input: u64,
}

impl TokenUsage {
    pub fn billed(&self) -> u64 {
        self.input.saturating_add(self.output)
    }
}

/// 预算检查结果。`Warn` / `ForceFinal` 各自只会返回一次：
/// 警告注入过了就不再重复，强制收尾后循环也该结束。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BudgetAction {
    None,
    Warn(String),
    ForceFinal(String),
}

/// 按「累计计费 token」记账。**不要**按最后一次请求算：每一轮都会把历史
/// 重新发一遍，input 持续增长，只有累计值才接近账单。
#[derive(Debug, Clone)]
pub struct Budget {
    max_total: u64,
    warn_at: f64,
    hard_at: f64,
    used: u64,
    warned: bool,
    forced: bool,
    charged: HashSet<u64>,
}

impl Budget {
    pub fn new(max_total: u64) -> Self {
        Self {
            max_total: max_total.max(1),
            warn_at: 0.8,
            hard_at: 1.0,
            used: 0,
            warned: false,
            forced: false,
            charged: HashSet::new(),
        }
    }

    /// 按调用序号记账。同一 `call_seq` 只记一次——有些 provider 会复用
    /// 消息 id，靠它去重会漏记，所以由调用方自己生成单调递增序号。
    pub fn charge(&mut self, call_seq: u64, usage: TokenUsage) {
        if !self.charged.insert(call_seq) {
            return;
        }
        self.used = self.used.saturating_add(usage.billed());
    }

    pub fn used(&self) -> u64 {
        self.used
    }

    pub fn max_total(&self) -> u64 {
        self.max_total
    }

    pub fn check(&mut self) -> BudgetAction {
        let frac = self.used as f64 / self.max_total as f64;
        if frac >= self.hard_at {
            if self.forced {
                return BudgetAction::None;
            }
            self.forced = true;
            return BudgetAction::ForceFinal(format!(
                "[TOKEN BUDGET EXCEEDED] 已用 {} / {} tokens，超安全上限。\
                 基于已有结果直接给出最终答复，不要再调用工具。",
                self.used, self.max_total
            ));
        }
        if frac >= self.warn_at && !self.warned {
            self.warned = true;
            return BudgetAction::Warn(format!(
                "[TOKEN BUDGET WARNING] 已用 {} / {} tokens（{:.0}%）。\
                 尽快收尾，除必要外不要开始新的工具调用。",
                self.used,
                self.max_total,
                frac * 100.0
            ));
        }
        BudgetAction::None
    }
}

/// 一步的签名：工具调用 + 观察结果。只看工具名不够——同一调用每次返回
/// 不同结果可能是在轮询；「调用相同 + 结果相同」才是死循环的强信号。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct StepSig {
    pub call: u64,
    pub result: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LoopAction {
    None,
    /// 注入一条「你在重复」的提示，让模型自己换路
    Nudge(String),
    /// 强制收尾：剥掉未执行的 `tool_calls`，让模型基于已有结果给答案
    ForceFinal(String),
}

/// 滑动窗口里的重复检测。窗口按一次 run 隔离，新的用户消息进来时应重建。
#[derive(Debug, Clone)]
pub struct LoopDetector {
    window: VecDeque<StepSig>,
    warn_after: usize,
    hard_after: usize,
    max_window: usize,
    nudged: bool,
}

impl Default for LoopDetector {
    fn default() -> Self {
        Self::new()
    }
}

impl LoopDetector {
    pub fn new() -> Self {
        Self {
            window: VecDeque::new(),
            warn_after: 3,
            hard_after: 5,
            max_window: 20,
            nudged: false,
        }
    }

    pub fn observe(&mut self, sig: StepSig) -> LoopAction {
        self.window.push_back(sig);
        while self.window.len() > self.max_window {
            self.window.pop_front();
        }

        // 交替模式优先判：A,B,A,B… 重复到第 6 个周期。它比「连续相同」
        // 更隐蔽——每一步单独看都不重复，组合起来才是在原地打转。
        if self.tail_alternates(6) {
            return LoopAction::ForceFinal(
                "[FORCED STOP] 检测到你在交替重复同样的两步操作，没有产生新进展。\
                 基于已有结果给出最终答复。"
                    .to_string(),
            );
        }

        if self.tail_all_equal(self.hard_after) {
            return LoopAction::ForceFinal(format!(
                "[FORCED STOP] 同一操作已连续重复 {} 次且结果没有变化。\
                 基于已有结果给出最终答复。",
                self.hard_after
            ));
        }

        if self.tail_all_equal(self.warn_after) && !self.nudged {
            self.nudged = true;
            return LoopAction::Nudge(format!(
                "[LOOP DETECTED] 你已经连续 {} 次用同样的参数做同一件事并且得到同样的结果。\
                 重复同样的调用不会有用——检查错误信息，换个方法或换参数。",
                self.warn_after
            ));
        }

        LoopAction::None
    }

    /// 尾部最近 `n` 个签名是否完全相同。
    ///
    /// 用迭代器而不是 `as_slices().0`：`VecDeque` 在 `pop_front` 之后数据会
    /// 环回成两片，只取第一片会越界（实测踩过）。
    fn tail_all_equal(&self, n: usize) -> bool {
        if self.window.len() < n || n == 0 {
            return false;
        }
        let mut it = self.window.iter().skip(self.window.len() - n);
        let Some(first) = it.next() else {
            return false;
        };
        it.all(|s| s == first)
    }

    /// 尾部是否构成 A,B 交替模式，且至少重复 `min_periods` 个完整周期。
    /// 只检查周期 1..=3（A,B / A,B,C / A,B,C,D），更长的模式误报率高。
    fn tail_alternates(&self, min_periods: usize) -> bool {
        let len = self.window.len();
        for period in 2..=4usize {
            let need = period * min_periods;
            if len < need {
                continue;
            }
            let tail: Vec<StepSig> = self.window.iter().skip(len - need).copied().collect();
            let mut ok = true;
            for i in period..tail.len() {
                if tail[i] != tail[i - period] {
                    ok = false;
                    break;
                }
            }
            if ok {
                // 周期内必须真的有两个不同的签名，否则就是「连续相同」，
                // 交给 tail_all_equal 处理，避免误报。
                let mut distinct: HashSet<StepSig> = HashSet::new();
                distinct.extend(tail[..period].iter());
                if distinct.len() > 1 {
                    return true;
                }
            }
        }
        false
    }
}

/// 一次 run 的结束原因。区分「正常完成」和「被掐断」是排障的关键。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StopReason {
    Completed,
    MaxSteps,
    TokenBudget,
    Deadline,
    LoopCapped,
    Error,
    Cancelled,
}

/// 工具调用 + 参数的稳定哈希。参数先做规范化（key 排序），否则
/// `{"a":1,"b":2}` 和 `{"b":2,"a":1}` 会被当成两个不同的调用。
pub fn call_hash(name: &str, raw_args: &str) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    name.hash(&mut h);
    canonical_args(raw_args).hash(&mut h);
    h.finish()
}

/// 结果的稳定哈希。
pub fn result_hash(text: &str) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut h);
    h.finish()
}

/// 规范化参数 JSON：递归排序 object key，去掉无意义空白。
/// 解析失败时退回原字符串 trim——坏 JSON 也照样参与重复判定。
pub fn canonical_args(raw: &str) -> String {
    match serde_json::from_str::<serde_json::Value>(raw.trim()) {
        Ok(mut v) => {
            sort_keys(&mut v);
            v.to_string()
        }
        Err(_) => raw.trim().to_string(),
    }
}

fn sort_keys(v: &mut serde_json::Value) {
    match v {
        serde_json::Value::Object(map) => {
            let mut entries: Vec<(String, serde_json::Value)> =
                std::mem::take(map).into_iter().collect();
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            for (_, val) in &mut entries {
                sort_keys(val);
            }
            map.extend(entries);
        }
        serde_json::Value::Array(items) => {
            for item in items {
                sort_keys(item);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sig(call: u64, result: u64) -> StepSig {
        StepSig {
            call,
            result: Some(result),
        }
    }

    // ── 预算 ────────────────────────────────────────────────

    #[test]
    fn budget_warns_at_80_percent_only_once() {
        let mut b = Budget::new(1000);
        b.charge(
            1,
            TokenUsage {
                input: 700,
                output: 90,
                cached_input: 0,
            },
        );
        assert_eq!(b.check(), BudgetAction::None, "79% 不该警告");

        b.charge(
            2,
            TokenUsage {
                input: 5,
                output: 5,
                cached_input: 0,
            },
        );
        assert!(matches!(b.check(), BudgetAction::Warn(_)), "80% 警告");

        assert_eq!(b.check(), BudgetAction::None, "警告只发一次");
    }

    #[test]
    fn budget_forces_final_at_100_percent_once() {
        let mut b = Budget::new(100);
        b.charge(
            1,
            TokenUsage {
                input: 60,
                output: 60,
                cached_input: 0,
            },
        );

        assert!(
            matches!(b.check(), BudgetAction::ForceFinal(_)),
            "120% 强制收尾"
        );
        assert_eq!(b.check(), BudgetAction::None, "强制收尾只发一次");
    }

    #[test]
    fn budget_ignores_duplicate_call_seq() {
        let mut b = Budget::new(1000);
        let u = TokenUsage {
            input: 100,
            output: 50,
            cached_input: 0,
        };
        b.charge(7, u);
        b.charge(7, u);
        b.charge(7, u);

        assert_eq!(b.used(), 150, "同一 call_seq 只记一次");
    }

    // ── 循环检测 ────────────────────────────────────────────

    #[test]
    fn loop_nudges_at_three_identical_and_stops_at_five() {
        let mut d = LoopDetector::new();
        assert_eq!(d.observe(sig(1, 9)), LoopAction::None);
        assert_eq!(d.observe(sig(1, 9)), LoopAction::None);
        assert!(
            matches!(d.observe(sig(1, 9)), LoopAction::Nudge(_)),
            "3 次警告"
        );
        assert_eq!(d.observe(sig(1, 9)), LoopAction::None, "警告不重复");
        assert!(
            matches!(d.observe(sig(1, 9)), LoopAction::ForceFinal(_)),
            "5 次强制收尾"
        );
    }

    #[test]
    fn loop_ignores_same_call_with_different_result() {
        let mut d = LoopDetector::new();
        // 同一调用但结果每次都变——可能是在轮询，不是死循环
        for i in 0..6u64 {
            assert_eq!(d.observe(sig(1, i)), LoopAction::None, "结果变化不算循环");
        }
    }

    #[test]
    fn loop_ignores_different_calls_with_same_result() {
        let mut d = LoopDetector::new();
        for i in 0..6u64 {
            assert_eq!(d.observe(sig(i, 9)), LoopAction::None, "参数变化不算循环");
        }
    }

    #[test]
    fn loop_detects_alternating_pattern() {
        let mut d = LoopDetector::new();
        // A,B,A,B,A,B,A,B,A,B,A,B —— 12 步，6 个周期
        let mut actions = Vec::new();
        for i in 0..12u64 {
            actions.push(d.observe(sig(i % 2, i % 2)));
        }
        assert!(
            actions
                .iter()
                .any(|a| matches!(a, LoopAction::ForceFinal(_))),
            "交替模式必须被识别: {actions:?}"
        );
    }

    #[test]
    fn loop_window_is_bounded() {
        let mut d = LoopDetector::new();
        for i in 0..100u64 {
            d.observe(sig(i, i));
        }
        assert!(d.window.len() <= d.max_window, "窗口不能无限增长");
    }

    // ── 规范化与哈希 ────────────────────────────────────────

    #[test]
    fn canonical_args_is_key_order_independent() {
        let a = canonical_args(r#"{"a":1,"b":2}"#);
        let b = canonical_args(r#"{"b":2,"a":1}"#);
        assert_eq!(a, b);
        assert_eq!(
            call_hash("t", r#"{"a":1,"b":2}"#),
            call_hash("t", r#"{"b":2,"a":1}"#)
        );
    }

    #[test]
    fn canonical_args_handles_nested_and_arrays() {
        let a = canonical_args(r#"{"x":{"p":1,"q":[{"m":2,"n":3}]}}"#);
        let b = canonical_args(r#"{"x":{"q":[{"n":3,"m":2}],"p":1}}"#);
        assert_eq!(a, b);
    }

    #[test]
    fn canonical_args_keeps_bad_json_as_trimmed_text() {
        assert_eq!(canonical_args("  not json  "), "not json");
    }

    #[test]
    fn call_hash_differs_by_tool_name() {
        assert_ne!(call_hash("read", "{}"), call_hash("write", "{}"));
    }
}

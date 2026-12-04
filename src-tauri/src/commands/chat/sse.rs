//! SSE 流驱动与逐行处理（保证 done 恰好一次）。

use super::request::stream_chunk_timeout;
use super::sse_parse::{extract_reasoning, extract_usage};
use super::state::is_cancelled;
use super::wait::await_cancellable_with_timeout;
use crate::adapters::sse_parser::{parse_sse_chunk, AdapterConfig};
use crate::net::SseLineBuffer;
use futures::StreamExt;
use tauri::{AppHandle, Emitter};

/// 单行 SSE 的处理结果。
///
/// 本行产生的正文/思考内容由 handler 直接 emit 成 **非 done** 的 token 事件；
/// 这里只回传收尾决策，让 `run_sse_stream` 成为唯一的 done 出口。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(super) struct LineEffect {
    /// 本行携带的 prompt-cache 用量（`DeepSeek` 最后一片的 usage）。
    usage: Option<(u64, u64)>,
    /// 本行是结束标记（如 `[DONE]` / 模板自定义 marker）。
    done: bool,
}

/// `chat-stream` 事件的发送端口。
///
/// 生产环境由 `AppHandle` 实现；单测用记录型 sink 替代，从而能在没有
/// Tauri 运行时的前提下钉住「每次请求 done 恰好一次」的契约。
pub(super) trait ChatEventSink {
    fn emit_stream(&self, payload: serde_json::Value);
}

impl ChatEventSink for AppHandle {
    fn emit_stream(&self, payload: serde_json::Value) {
        let _ = Emitter::emit(self, "chat-stream", payload);
    }
}

/// 驱动一条 SSE 流直到结束，并保证**恰好一次** done 事件。
///
/// - 收到结束标记 / 对端正常关闭 / 用户取消 → 发一次 done（携带累计 cache
///   统计）后返回 `Ok(())`；
/// - 读取失败、超时或流内错误 → 返回 `Err` 且**不发 done**：前端已经通过
///   `invoke` 的 rejection 走 `onError`，再发 done 就是同一失败报两次。
pub(super) async fn run_sse_stream<S, T, V, E, H>(
    sink: &S,
    request_id: &str,
    mut stream: T,
    mut on_line: H,
) -> Result<(), String>
where
    S: ChatEventSink,
    T: futures::Stream<Item = Result<V, E>> + Unpin,
    V: AsRef<[u8]>,
    E: std::fmt::Display,
    H: FnMut(&str) -> Result<LineEffect, String>,
{
    // RS-10：按字节缓冲，只在凑齐完整行时解码 —— 跨分片的中文不会再变成 `�`。
    let mut lines = SseLineBuffer::new();
    // DeepSeek prompt-cache telemetry: last chunk carries usage; track it so the
    // frontend can display the cache hit rate.
    let mut cache_hit: u64 = 0;
    let mut cache_miss: u64 = 0;

    // 首片与后续片的容忍度不同：模型冷启动/排队时首字节可能很慢（180s），
    // 但一旦开始吐字，超过 60s 没有新数据就应判定为卡死。
    let mut first_chunk = true;
    loop {
        // Honour cancellation for this specific request (user pressed Stop).
        // 每个等待周期检查一次：端点挂起时由下面的超时兜底，
        // 不会再出现"停止无效、请求永远挂着"（RS-07）。
        if is_cancelled(request_id) {
            break;
        }
        let (wait, timeout_msg) = stream_chunk_timeout(first_chunk);
        // 等待分片本身也要响应取消（T-063）：旧实现只在两次 `next()` 之间
        // 检查标记，点停止后仍要等满 60s / 180s，连接迟迟不关。
        let chunk = match await_cancellable_with_timeout(
            stream.next(),
            request_id,
            wait,
            timeout_msg,
        )
        .await
        {
            Ok(Some(chunk)) => {
                first_chunk = false;
                chunk.map_err(|e| format!("Stream error: {e}"))?
            }
            Ok(None) => break,
            Err(_) if is_cancelled(request_id) => break,
            Err(e) => return Err(e),
        };
        for line in lines.push(chunk.as_ref())? {
            if apply_line_effect(
                on_line(&line)?,
                &mut cache_hit,
                &mut cache_miss,
                sink,
                request_id,
            ) {
                return Ok(());
            }
        }
    }

    // 流结束时 flush 末尾没有换行的残行（部分服务端最后一行不带 \n）。
    if let Some(line) = lines.flush() {
        if apply_line_effect(
            on_line(&line)?,
            &mut cache_hit,
            &mut cache_miss,
            sink,
            request_id,
        ) {
            return Ok(());
        }
    }

    emit_done_with_cache(sink, request_id, cache_hit, cache_miss);
    Ok(())
}

/// 累积本行的 cache 用量；若本行是结束标记则发唯一一次 done 并返回 `true`。
fn apply_line_effect<S: ChatEventSink>(
    effect: LineEffect,
    cache_hit: &mut u64,
    cache_miss: &mut u64,
    sink: &S,
    request_id: &str,
) -> bool {
    if let Some((hit, miss)) = effect.usage {
        *cache_hit = hit;
        *cache_miss = miss;
    }
    if effect.done {
        emit_done_with_cache(sink, request_id, *cache_hit, *cache_miss);
        return true;
    }
    false
}

/// 处理一条 `OpenAI` 兼容 SSE 行；只 emit 正文/思考 token，不发 done。
///
/// 结束标记通过 `LineEffect::done` 回传，由 `run_sse_stream` 统一收尾。
/// 流内错误事件（HTTP 200 + `{"error":...}`）返回 `Err`，由调用方中断整条流。
pub(super) fn handle_openai_line<S: ChatEventSink>(
    sink: &S,
    request_id: &str,
    adapter: &AdapterConfig,
    line: &str,
) -> Result<LineEffect, String> {
    if line.is_empty() || line.starts_with(':') {
        return Ok(LineEffect::default());
    }

    // usage 可能与正文/结束信息同处一行，必须在判定 done 之前记下来，
    // 否则最后一片的 cache 统计会丢。
    let usage = extract_usage(line);

    if let Some((content, done)) = parse_sse_chunk(adapter, line)? {
        if done {
            // 结束标记行本身不发事件：唯一 done 由 run_sse_stream 统一发。
            return Ok(LineEffect { usage, done: true });
        }
        // Reasoning models (e.g. DeepSeek v4) stream their thinking in
        // delta.reasoning_content — surface it so the UI can show it.
        let reasoning = extract_reasoning(line);
        if !content.is_empty() || !reasoning.is_empty() {
            sink.emit_stream(serde_json::json!({
                "request_id": request_id, "done": false,
                "content": content, "reasoning": reasoning
            }));
        }
    }
    Ok(LineEffect { usage, done: false })
}

/// 处理一条模板 SSE 行；只 emit 正文 token，不发 done。
///
/// 结束标记通过 `LineEffect::done` 回传，由 `run_sse_stream` 统一收尾。
/// 流内错误事件（HTTP 200 + `{"error":...}`）返回 `Err`，由调用方中断整条流。
pub(super) fn handle_template_line<S: ChatEventSink>(
    sink: &S,
    request_id: &str,
    adapter: &AdapterConfig,
    line: &str,
) -> Result<LineEffect, String> {
    if line.is_empty() || line.starts_with(':') {
        return Ok(LineEffect::default());
    }
    if let Some((content, done)) = parse_sse_chunk(adapter, line)? {
        if done {
            return Ok(LineEffect {
                usage: None,
                done: true,
            });
        }
        if !content.is_empty() {
            sink.emit_stream(serde_json::json!({
                "request_id": request_id, "done": false, "content": content, "reasoning": ""
            }));
        }
    }
    Ok(LineEffect::default())
}

/// Emit the stream-done event, including `DeepSeek` prompt-cache telemetry.
///
/// 这是全仓**唯一**的 done 出口：每次请求只允许走到这里一次。
pub(super) fn emit_done_with_cache<S: ChatEventSink>(
    sink: &S,
    request_id: &str,
    cache_hit: u64,
    cache_miss: u64,
) {
    sink.emit_stream(serde_json::json!({
        "request_id": request_id, "done": true, "content": "", "reasoning": "",
        "cache_hit_tokens": cache_hit, "cache_miss_tokens": cache_miss
    }));
}

#[cfg(test)]
mod single_done_event_tests {
    use super::{handle_openai_line, handle_template_line, run_sse_stream, ChatEventSink};
    use crate::adapters::sse_parser::AdapterConfig;
    use std::cell::RefCell;

    /// 记录所有 `chat-stream` 事件的测试 sink。
    #[derive(Default)]
    struct RecordingSink {
        events: RefCell<Vec<serde_json::Value>>,
    }

    impl RecordingSink {
        fn done_count(&self) -> usize {
            self.events
                .borrow()
                .iter()
                .filter(|e| e["done"].as_bool() == Some(true))
                .count()
        }

        fn done_events(&self) -> Vec<serde_json::Value> {
            self.events
                .borrow()
                .iter()
                .filter(|e| e["done"].as_bool() == Some(true))
                .cloned()
                .collect()
        }

        fn token_contents(&self) -> Vec<String> {
            self.events
                .borrow()
                .iter()
                .filter(|e| e["done"].as_bool() == Some(false))
                .filter_map(|e| e["content"].as_str().map(str::to_string))
                .collect()
        }
    }

    impl ChatEventSink for RecordingSink {
        fn emit_stream(&self, payload: serde_json::Value) {
            self.events.borrow_mut().push(payload);
        }
    }

    fn chunks(parts: &[&str]) -> Vec<Result<Vec<u8>, String>> {
        parts.iter().map(|p| Ok(p.as_bytes().to_vec())).collect()
    }

    /// `[DONE]` 正常流：正文走 token 事件，done 恰好一次且带 cache 统计。
    /// 即使上游重复下发 `[DONE]`，也只允许一次 done。
    #[tokio::test]
    async fn done_marker_emits_exactly_one_done_with_cache() {
        let sink = RecordingSink::default();
        let adapter = AdapterConfig::openai_compatible();
        let stream = futures::stream::iter(chunks(&[
            "data: {\"choices\":[{\"delta\":{\"content\":\"你\"}}]}\n",
            "data: {\"choices\":[{\"delta\":{}}],\"usage\":{\"prompt_cache_hit_tokens\":12,\"prompt_cache_miss_tokens\":3}}\n",
            "data: [DONE]\n",
            "data: [DONE]\n",
        ]));

        run_sse_stream(&sink, "t011-done-once", stream, |line| {
            handle_openai_line(&sink, "t011-done-once", &adapter, line)
        })
        .await
        .expect("收到 [DONE] 应正常结束");

        assert_eq!(sink.done_count(), 1, "done 必须恰好一次");
        assert_eq!(sink.token_contents(), vec!["你".to_string()]);
        let done = sink.done_events();
        assert_eq!(done[0]["cache_hit_tokens"], serde_json::json!(12));
        assert_eq!(done[0]["cache_miss_tokens"], serde_json::json!(3));
    }

    /// 连接直接关闭（没有 `[DONE]`）：同样只发一次 done。
    #[tokio::test]
    async fn connection_close_emits_exactly_one_done() {
        let sink = RecordingSink::default();
        let adapter = AdapterConfig::openai_compatible();
        let stream = futures::stream::iter(chunks(&[
            "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n",
        ]));

        run_sse_stream(&sink, "t011-close-once", stream, |line| {
            handle_openai_line(&sink, "t011-close-once", &adapter, line)
        })
        .await
        .expect("对端正常关闭应视为成功结束");

        assert_eq!(sink.done_count(), 1, "对端关闭也必须恰好一次 done");
        assert_eq!(sink.token_contents(), vec!["hi".to_string()]);
    }

    /// 流内错误（HTTP 200 + error 事件）：上抛 Err，不发 done ——
    /// 前端通过 invoke rejection 走 onError，同一失败不能报两次。
    #[tokio::test]
    async fn stream_error_event_emits_no_done() {
        let sink = RecordingSink::default();
        let adapter = AdapterConfig::openai_compatible();
        let stream = futures::stream::iter(chunks(&["data: {\"error\":{\"message\":\"boom\"}}\n"]));

        let err = run_sse_stream(&sink, "t011-error-event", stream, |line| {
            handle_openai_line(&sink, "t011-error-event", &adapter, line)
        })
        .await
        .expect_err("流内错误必须上抛");

        assert!(err.contains("boom"), "错误消息要可读: {err}");
        assert_eq!(
            sink.done_count(),
            0,
            "错误路径不得再发 done（onError 已报告）"
        );
    }

    /// 传输层读取失败：同样上抛 Err 且不发 done。
    #[tokio::test]
    async fn transport_error_emits_no_done() {
        let sink = RecordingSink::default();
        let adapter = AdapterConfig::openai_compatible();
        let stream =
            futures::stream::iter(vec![Err::<Vec<u8>, String>("connection reset".to_string())]);

        let err = run_sse_stream(&sink, "t011-transport-error", stream, |line| {
            handle_openai_line(&sink, "t011-transport-error", &adapter, line)
        })
        .await
        .expect_err("传输错误必须上抛");

        assert!(err.contains("connection reset"), "错误文案: {err}");
        assert_eq!(sink.done_count(), 0, "传输错误不得发 done");
    }

    /// 模板 SSE 路径同契约：结束标记只触发一次 done，正文走 token 事件。
    #[tokio::test]
    async fn template_done_marker_emits_exactly_one_done() {
        let sink = RecordingSink::default();
        let adapter = AdapterConfig::custom(
            "DATA|".to_string(),
            "END".to_string(),
            vec!["result".to_string(), "text".to_string()],
        );
        let stream = futures::stream::iter(chunks(&[
            "DATA|{\"result\":{\"text\":\"ok\"}}\n",
            "DATA|END\n",
        ]));

        run_sse_stream(&sink, "t011-template-done", stream, |line| {
            handle_template_line(&sink, "t011-template-done", &adapter, line)
        })
        .await
        .expect("模板结束标记应正常结束");

        assert_eq!(sink.done_count(), 1, "模板路径 done 必须恰好一次");
        assert_eq!(sink.token_contents(), vec!["ok".to_string()]);
    }

    /// T-058：正文里出现字面量 `[DONE]` 后，后续 delta 仍必须照常送出。
    #[tokio::test]
    async fn content_with_done_literal_keeps_streaming() {
        let sink = RecordingSink::default();
        let adapter = AdapterConfig::openai_compatible();
        let stream = futures::stream::iter(chunks(&[
            "data: {\"choices\":[{\"delta\":{\"content\":\"前置 [DONE] 文本\"}}]}\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"后续内容\"}}]}\n",
            "data: [DONE]\n",
        ]));

        run_sse_stream(&sink, "t058-done-literal", stream, |line| {
            handle_openai_line(&sink, "t058-done-literal", &adapter, line)
        })
        .await
        .expect("正文含 [DONE] 不应提前结束");

        assert_eq!(
            sink.token_contents(),
            vec!["前置 [DONE] 文本".to_string(), "后续内容".to_string()],
            "含 [DONE] 的正文与之后的内容都必须保留"
        );
        assert_eq!(sink.done_count(), 1, "只在真正的 [DONE] 行结束");
    }
}

/// T-063：等待分片（无数据）期间点停止，必须在一个轮询周期内退出。
#[cfg(test)]
mod cancel_during_wait_tests {
    use super::super::state::{cancel_chat, clear_cancelled};
    use super::{run_sse_stream, ChatEventSink, LineEffect};
    use std::cell::RefCell;
    use std::time::{Duration, Instant};

    #[derive(Default)]
    struct CountSink {
        events: RefCell<Vec<serde_json::Value>>,
    }

    impl ChatEventSink for CountSink {
        fn emit_stream(&self, payload: serde_json::Value) {
            self.events.borrow_mut().push(payload);
        }
    }

    #[tokio::test]
    async fn cancel_aborts_pending_stream_wait_quickly() {
        let sink = CountSink::default();
        let id = "t063-cancel-pending";
        clear_cancelled(id);
        // 永不产出数据的流：旧实现会一直等到 180s 首字节超时。
        let stream = futures::stream::pending::<Result<Vec<u8>, String>>();
        let started = Instant::now();
        let canceller = {
            let id = id.to_string();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(50)).await;
                cancel_chat(id).expect("写入取消标记");
            })
        };

        run_sse_stream(&sink, id, stream, |_line| Ok(LineEffect::default()))
            .await
            .expect("用户取消应按正常收尾处理（发 done 后 Ok）");
        canceller.await.expect("取消任务不应 panic");
        let elapsed = started.elapsed();
        clear_cancelled(id);

        assert!(
            elapsed < Duration::from_secs(2),
            "停止后必须在一个轮询周期内结束，实际等待 {elapsed:?}"
        );
        let done = sink
            .events
            .borrow()
            .iter()
            .filter(|e| e["done"].as_bool() == Some(true))
            .count();
        assert_eq!(done, 1, "取消路径仍应恰好发一次 done");
    }
}

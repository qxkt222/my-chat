// src/net.rs :: `sse_line_buffer_tests` tests (split from the original file)

use super::{SseLineBuffer, MAX_SSE_LINE_BYTES};

#[test]
fn utf8_char_split_across_two_chunks_is_decoded_whole() {
    let mut buf = SseLineBuffer::new();
    // "data: 中\n" — "中" = E4 B8 AD；在 8 字节处切开（"data: " 6 字节 + E4 B8）
    let full = "data: 中\n".as_bytes();
    let (head, tail) = full.split_at(8);
    assert!(
        buf.push(head).expect("push").is_empty(),
        "没有换行时必须把半个字符留在缓冲里，不能先解码"
    );
    let lines = buf.push(tail).expect("push");
    assert_eq!(lines, vec!["data: 中".to_string()]);
    assert!(
        !lines[0].contains('\u{FFFD}'),
        "跨分片的中文不能变成替换字符"
    );
}

#[test]
fn lines_split_across_many_chunks_keep_order_and_content() {
    let mut buf = SseLineBuffer::new();
    assert!(buf.push(b"da").expect("push").is_empty());
    assert!(buf.push(b"ta: hel").expect("push").is_empty());
    let lines = buf.push(b"lo\nsecond\n").expect("push");
    assert_eq!(lines, vec!["data: hello".to_string(), "second".to_string()]);

    // 一次给两行 + 一行空行 + CRLF 行尾
    let lines = buf.push(b"third\r\n\nfourth\n").expect("push");
    assert_eq!(
        lines,
        vec!["third".to_string(), String::new(), "fourth".to_string()],
        "一次收到多行时顺序与去 CR 都要正确"
    );
}

#[test]
fn flush_emits_trailing_line_without_newline() {
    let mut buf = SseLineBuffer::new();
    let lines = buf.push(b"data: tail-without-newline").expect("push");
    assert!(lines.is_empty(), "无换行时不应提前吐行");
    assert_eq!(buf.flush(), Some("data: tail-without-newline".to_string()));
    assert_eq!(buf.flush(), None, "flush 后缓冲应清空");
}

/// T-064：增量扫描必须只扫新字节，且跨 push 的分行仍然正确。
#[test]
fn incremental_scan_keeps_lines_across_pushes() {
    let mut buf = SseLineBuffer::new();
    assert_eq!(buf.push(b"alpha\nbe").expect("push").len(), 1);
    let lines = buf.push(b"ta\ngamma").expect("push");
    assert_eq!(
        lines,
        vec!["beta".to_string()],
        "上一片扫描过的字节不能影响下一片的分行"
    );
    assert_eq!(buf.flush(), Some("gamma".to_string()));
}

/// T-064：上游持续发无换行数据时，内存必须有界并报错。
#[test]
fn oversized_line_without_newline_errors_and_frees_buffer() {
    let mut buf = SseLineBuffer::new();
    let big = vec![b'a'; MAX_SSE_LINE_BYTES + 1];
    let err = buf
        .push(&big)
        .expect_err("超过单行上限必须返回流错误，不能继续累积内存");
    assert!(err.contains("上限"), "错误文案要能读懂: {err}");
    assert!(buf.flush().is_none(), "报错后必须清空缓冲，内存有界");
}

/// T-064：即使超长行自带换行，也同样拒绝 —— 上限约束的是单行长度。
#[test]
fn oversized_line_with_newline_is_rejected() {
    let mut buf = SseLineBuffer::new();
    let mut chunk = vec![b'a'; MAX_SSE_LINE_BYTES + 1];
    chunk.push(b'\n');
    assert!(
        buf.push(&chunk).is_err(),
        "带换行的超长单行同样要拒，否则上限形同虚设"
    );
}

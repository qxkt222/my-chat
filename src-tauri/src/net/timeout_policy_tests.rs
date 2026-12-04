// src/net.rs :: `timeout_policy_tests` tests (split from the original file)

use super::{
    image_client, upload_client, Duration, FIRST_BYTE_TIMEOUT, IMAGE_TIMEOUT, STREAM_IDLE_TIMEOUT,
};

#[test]
fn timeout_policy_matches_agreed_values() {
    assert_eq!(
        FIRST_BYTE_TIMEOUT,
        Duration::from_mins(3),
        "首字节等待必须是 180 秒"
    );
    assert_eq!(
        STREAM_IDLE_TIMEOUT,
        Duration::from_mins(1),
        "首字节之后每片等待保持 60 秒"
    );
    assert_eq!(
        IMAGE_TIMEOUT,
        Duration::from_mins(5),
        "图片生成/下载总超时必须是 300 秒"
    );
    assert!(
        FIRST_BYTE_TIMEOUT > STREAM_IDLE_TIMEOUT,
        "首字节容忍度必须比后续空闲长"
    );
}

#[test]
fn image_client_can_be_built() {
    // 不实际发请求：只需确认构造链（TLS 后端 + 超时 + 重定向策略）不报错。
    let _client = image_client();
}

#[test]
fn upload_client_can_be_built() {
    // 上传客户端与 streaming 一样是无总超时策略，只需确认可构造。
    let _client = upload_client();
}

// src/main.rs :: startup_failure_tests（原内嵌测试模块，内容原样搬出）

use super::startup_failure_text;
use std::path::Path;

#[test]
fn failure_text_contains_reason_and_log_path() {
    let text = startup_failure_text(
        "数据库 schema 版本为 9,高于本程序支持的最新版本 8",
        Path::new("C:/data/com.my-chat/startup_error.log"),
    );
    assert!(text.contains("启动失败"), "要明确告知应用没起来: {text}");
    assert!(text.contains("schema 版本"), "要保留具体原因: {text}");
    assert!(
        text.contains("startup_error.log"),
        "必须告诉用户日志落在哪里: {text}"
    );
    assert!(text.contains("可重新启动"), "要说明数据未被破坏、可以重试");
}

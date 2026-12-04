// src/main.rs :: single_instance_tests（原内嵌测试模块，内容原样搬出）

use super::single_instance::{acquire_named, Instance};

fn unique_names(tag: &str) -> (String, String) {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    (
        format!(
            "Local\\my-chat-test-mutex-{tag}-{}-{stamp}",
            std::process::id()
        ),
        format!(
            "Local\\my-chat-test-event-{tag}-{}-{stamp}",
            std::process::id()
        ),
    )
}

#[test]
fn second_acquire_detects_running_instance() {
    let (mutex, event) = unique_names("dup");

    let first = acquire_named(&mutex, &event);
    assert!(
        matches!(&first, Instance::First(_)),
        "第一个实例必须拿到 First"
    );

    let second = acquire_named(&mutex, &event);
    assert!(
        matches!(&second, Instance::Second),
        "命名 mutex 已存在时第二次获取必须识别为 Second"
    );

    drop(first);
    // 所有句柄关闭后命名对象销毁：下次启动应能重新成为第一个实例。
    let third = acquire_named(&mutex, &event);
    assert!(
        matches!(&third, Instance::First(_)),
        "第一个实例退出后应能重新启动"
    );
}

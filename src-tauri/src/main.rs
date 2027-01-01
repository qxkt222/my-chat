// release 构建不带控制台窗口 —— 必须是 crate 级内部属性（带 !），且必须出现在
// 任何条目之前。（crate = 本 bin；库里的逻辑在 `my_chat_lib::run()`。）
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    my_chat_lib::run();
}

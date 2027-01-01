fn main() {
    tauri_build::build();

    // W3-B：`cargo test` 的 lib 测试二进制里会链入 tauri/窗口相关代码（Gateway 持有 AppHandle、
    // host::window 的 WebviewWindowBuilder 等），其依赖 muda/rfd 在 Windows 上直接导入
    // `comctl32.dll` v6 导出（TaskDialogIndirect / SetWindowSubclass …）。测试目标没有
    // tauri-build 嵌进主程序的资源清单，系统会加载 comctl32 v5 → 测试 exe 启动即
    // STATUS_ENTRYPOINT_NOT_FOUND（0xc0000139）。这里给所有链接目标补一条
    // Common-Controls v6 清单依赖（与 tauri 默认清单同款依赖）。
    // 只传 /MANIFESTDEPENDENCY：主程序已有资源清单（resource.lib）时 link.exe 会把依赖并入，
    // 若再加 /MANIFEST:EMBED 会 CVT1100 资源重复；测试二进制没有资源清单时由默认清单承载。
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!(
            "cargo:rustc-link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"
        );
    }
}

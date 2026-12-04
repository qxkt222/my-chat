// src/main.rs :: window_tests（小屏窗口自适应的纯函数测试）

use super::clamp_window_size;

/// 大屏放得下期望尺寸时必须原样返回，不能因为 90% 上限而缩小。
#[test]
fn clamp_keeps_desired_size_on_large_screen() {
    let got = clamp_window_size((1920.0, 1080.0), (1200.0, 800.0));
    assert_eq!(got, (1200.0, 800.0), "大屏应保持期望尺寸 1200×800");
}

/// 小屏（1024×768）放不下 1200×800：两个方向都必须收进屏幕内。
#[test]
fn clamp_shrinks_to_fit_small_screen() {
    let screen = (1024.0, 768.0);
    let got = clamp_window_size(screen, (1200.0, 800.0));
    assert!(got.0 <= screen.0, "宽度不得超过屏幕宽度: {got:?}");
    assert!(got.1 <= screen.1, "高度不得超过屏幕高度: {got:?}");
    assert!(
        got.0 < 1200.0 && got.1 < 800.0,
        "小屏上两个方向都应收缩: {got:?}"
    );
}

/// 极小屏（800×600，已低于 minWidth/minHeight）也不能返回 0 或负数。
#[test]
fn clamp_tiny_screen_stays_positive() {
    let screen = (800.0, 600.0);
    let got = clamp_window_size(screen, (1200.0, 800.0));
    assert!(got.0 > 0.0 && got.1 > 0.0, "尺寸必须为正数: {got:?}");
    assert!(
        got.0.is_finite() && got.1.is_finite(),
        "尺寸必须是有限值: {got:?}"
    );
    assert!(
        got.0 <= screen.0 && got.1 <= screen.1,
        "仍必须放得进屏幕: {got:?}"
    );
}

/// 只有放不下的那个轴收缩；本来放得下的轴不应被反向放大或缩小。
#[test]
#[allow(clippy::float_cmp)] // 断言「原样返回」，就是要做精确比较
fn clamp_only_shrinks_axis_that_does_not_fit() {
    let screen = (1920.0, 700.0);
    let got = clamp_window_size(screen, (1200.0, 800.0));
    assert_eq!(got.0, 1200.0, "宽度放得下，应保持不变");
    assert!(got.1 <= screen.1, "高度放不下，应收缩到屏幕内: {got:?}");
}

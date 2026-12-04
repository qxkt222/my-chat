// src/main.rs :: guard_tests（原内嵌测试模块，内容原样搬出）

use super::*;

/// 保证根目录存在 —— 否则 `guard_path` 会因 `canonicalize` 失败而报错，
/// 让「越界被拒」的用例**因为错误的原因**通过（假绿）。
fn ensure_root() {
    std::fs::create_dir_all(app_data_dir()).expect("创建应用数据目录");
}

/// 越界路径必须被拒。
#[test]
fn guard_rejects_paths_outside_app_dir() {
    ensure_root();

    let outside = if cfg!(windows) {
        "C:/Windows/System32"
    } else {
        "/etc"
    };
    assert!(
        guard_path(outside).is_err(),
        "应用数据目录之外的绝对路径应被拒绝"
    );

    // 用 .. 从根目录爬出去（app_data_dir/../../.. 落到用户目录）
    let climb = format!("{}/../../..", app_data_dir().to_string_lossy());
    assert!(
        guard_path(&climb).is_err(),
        "含 .. 爬出根目录的路径应被拒绝"
    );
}

/// 根目录内的路径必须放行 —— 否则守卫会把正常功能一起挡掉。
#[test]
fn guard_allows_paths_inside_app_dir() {
    ensure_root();

    let inside = app_data_dir().join("characters").join("guard-test.json");
    assert!(
        guard_path(inside.to_string_lossy().as_ref()).is_ok(),
        "根目录内的路径应放行"
    );

    // 目标不存在也应放行（create_dir / write_file 的常态）
    let not_yet = app_data_dir().join("nonexistent-dir").join("x.json");
    assert!(
        guard_path(not_yet.to_string_lossy().as_ref()).is_ok(),
        "根目录内尚不存在的路径也应放行"
    );
}

// ── 以下用例一律用临时目录，不碰用户数据 ──────────────

fn temp_dir(tag: &str) -> PathBuf {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let p = std::env::temp_dir().join(format!("my-chat-test-{tag}-{}-{stamp}", std::process::id()));
    std::fs::create_dir_all(&p).expect("创建临时目录");
    p
}

/// 目标不存在时，越界仍必须被拒（不能退回纯词法路径）。
#[test]
fn guard_rejects_nonexistent_target_outside_root() {
    let root = temp_dir("root-a");
    let outside = temp_dir("outside-a");
    let target = outside.join("nope.txt");
    let result = guard_path_within(&root, target.to_string_lossy().as_ref());
    assert!(result.is_err(), "根外不存在的目标应被拒绝");

    // 根内不存在的目标应放行
    let inside = root.join("sub").join("nope.txt");
    assert!(
        guard_path_within(&root, inside.to_string_lossy().as_ref()).is_ok(),
        "根内不存在的目标应放行"
    );

    let _ = std::fs::remove_dir_all(&root);
    let _ = std::fs::remove_dir_all(&outside);
}

/// 目录联接（junction）指向根外时，即使叶子不存在也必须拒绝（RS-13）。
#[cfg(windows)]
#[test]
fn guard_rejects_junction_escape() {
    let root = temp_dir("root-j");
    let outside = temp_dir("outside-j");
    let link = root.join("link-out");

    let status = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(&link)
        .arg(&outside)
        .status();
    let created = matches!(&status, Ok(s) if s.success()) && link.exists();
    if !created {
        // 某些环境禁用了 junction：跳过而不是假绿/假红
        eprintln!("跳过：无法创建目录联接");
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
        return;
    }

    let target = link.join("sub").join("new.txt");
    let result = guard_path_within(&root, target.to_string_lossy().as_ref());
    assert!(result.is_err(), "经目录联接逃出根外的路径必须被拒绝");

    // 先删联接本身（remove_dir 只删 reparse point，不递归目标），再清临时目录
    let _ = std::fs::remove_dir(&link);
    let _ = std::fs::remove_dir_all(&root);
    let _ = std::fs::remove_dir_all(&outside);
}

/// 对话框令牌：登记后可用，过期后失效。只碰临时文件。
#[test]
fn read_token_expires() {
    let dir = temp_dir("token");
    let file = dir.join("picked.txt");
    std::fs::write(&file, b"x").expect("写临时文件");

    register_read_token(&file);
    let now = Instant::now();
    assert!(read_token_valid_at(&file, now), "刚登记应有效");

    let later = now
        .checked_add(READ_TOKEN_TTL + Duration::from_secs(1))
        .expect("时间加法");
    assert!(!read_token_valid_at(&file, later), "过期后应失效");

    let _ = std::fs::remove_dir_all(&dir);
}

/// 未登记的根外路径读不到；登记后可读。
#[test]
fn resolve_readable_path_requires_token_or_app_dir() {
    let dir = temp_dir("read-gate");
    let file = dir.join("secret.txt");
    std::fs::write(&file, b"secret").expect("写临时文件");

    assert!(
        resolve_readable_path(file.to_string_lossy().as_ref()).is_err(),
        "未登记的根外路径应拒绝"
    );

    register_read_token(&file);
    assert!(
        resolve_readable_path(file.to_string_lossy().as_ref()).is_ok(),
        "登记后应放行"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

/// 50 MB 上限的判定逻辑（用极小阈值测，不生成大文件）。
#[test]
fn read_size_limit_is_enforced() {
    let dir = temp_dir("size");
    let file = dir.join("small.txt");
    std::fs::write(&file, b"0123456789").expect("写临时文件");

    assert!(check_read_size(&file, 5).is_err(), "超过上限应拒绝");
    assert!(check_read_size(&file, 100).is_ok(), "未超上限应放行");

    let _ = std::fs::remove_dir_all(&dir);
}

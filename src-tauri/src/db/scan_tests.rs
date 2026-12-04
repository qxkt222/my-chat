// src/db/mod.rs :: `scan_tests` tests (split from the original file)

use super::*;

/// T-037：迭代器中途报错必须整体返回 Err，不能把前半份数据当结果交出去。
#[test]
fn collect_scan_propagates_error_instead_of_partial_data() {
    let items: Vec<sled::Result<(sled::IVec, sled::IVec)>> = vec![
        Ok((sled::IVec::from(&b"k1"[..]), sled::IVec::from(&b"v1"[..]))),
        Err(sled::Error::Io(std::io::Error::other(
            "injected read error",
        ))),
        Ok((sled::IVec::from(&b"k2"[..]), sled::IVec::from(&b"v2"[..]))),
    ];
    let err = collect_scan("p:", items.into_iter()).expect_err("读错误必须向上传播");
    assert!(err.contains("injected read error"), "{err}");
    assert!(err.contains("p:"), "错误应带上扫描前缀便于定位: {err}");
}

/// 正常路径：键值按迭代顺序原样收集。
#[test]
fn collect_scan_returns_all_items_on_success() {
    let items: Vec<sled::Result<(sled::IVec, sled::IVec)>> = vec![
        Ok((sled::IVec::from(&b"k1"[..]), sled::IVec::from(&b"v1"[..]))),
        Ok((sled::IVec::from(&b"k2"[..]), sled::IVec::from(&b"v2"[..]))),
    ];
    let got = collect_scan("p:", items.into_iter()).expect("无错误时应成功");
    assert_eq!(
        got,
        vec![
            (b"k1".to_vec(), b"v1".to_vec()),
            (b"k2".to_vec(), b"v2".to_vec())
        ]
    );
}

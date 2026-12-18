// db/draw_history.rs — 绘图历史（sled 存储，带上限淘汰）
//
// 设计取舍：
// - 键 `dh:<转义后的 id>`：id 里的 ':' / '%' 编码掉，避免与键分隔符冲突；
// - 上限 200 条：历史只是「最近画过什么」的便利功能，不是资产管理。超限时
//   删最旧的，防止用户长期使用后 sled 无限膨胀；
// - created_at 由后端生成（前端契约不传），格式固定为秒级 ISO-8601：字典序
//   就是时间序，淘汰与排序都直接用它。
//   项目没有 chrono，所以这里手写 civil-from-days，不为此新增依赖。

use super::{log_corrupt_record, tree, try_scan_prefix};
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

pub const DRAW_HISTORY_TREE: &str = "draw_history";
pub const MAX_RECORDS: usize = 200;
const PREFIX: &str = "dh";

/// 一条绘图历史。返回给前端的字段名保持契约里的 `snake_case`。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DrawRecord {
    pub id: String,
    pub prompt: String,
    pub image_path: String,
    pub created_at: String,
}

fn encode_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for c in raw.chars() {
        match c {
            '%' => out.push_str("%25"),
            ':' => out.push_str("%3A"),
            _ => out.push(c),
        }
    }
    out
}

fn record_key(id: &str) -> Vec<u8> {
    format!("{PREFIX}:{}", encode_component(id)).into_bytes()
}

/// 当前 UTC 时间的 ISO-8601（秒精度）：`2026-12-06T08:30:00Z`。
#[must_use]
pub fn now_iso8601() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    format_iso8601(secs)
}

/// unix 秒 → ISO-8601（UTC）。抽出来是为了单测能钉住具体日期。
#[must_use]
pub fn format_iso8601(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let secs_of_day = unix_secs % 86_400;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        secs_of_day / 3_600,
        (secs_of_day % 3_600) / 60,
        secs_of_day % 60
    )
}

/// Howard Hinnant 的 civil-from-days 算法：把「1970-01-01 起的天数」换成公历。
///
/// 手写而不是引入 chrono：只需要一个 UTC 秒级格式，`chrono` 会显著增加编译
/// 时间与依赖面；算法本身是公开且被广泛验证的。
fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097; // [0, 146096]
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let day = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let month = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    (year + i64::from(month <= 2), month as u32, day as u32)
}

/// 保存记录的核心（注入 tree 与时间，便于单测）。
///
/// `id` 传 `Some` 时复用（前端「重新生成/覆盖」场景）；否则生成 UUID。
pub(crate) fn save_in(
    t: &sled::Tree,
    id: Option<&str>,
    prompt: &str,
    image_path: &str,
    created_at: &str,
) -> Result<String, String> {
    let id = match id.map(str::trim) {
        Some("") => return Err("绘图记录 id 不能为空字符串".to_string()),
        Some(v) => v.to_string(),
        None => uuid::Uuid::new_v4().simple().to_string(),
    };
    if id.len() > 200 {
        return Err("绘图记录 id 过长（上限 200 字符）".to_string());
    }
    if image_path.trim().is_empty() {
        return Err("绘图历史缺少图片路径".to_string());
    }
    if created_at.trim().is_empty() {
        return Err("绘图历史缺少创建时间".to_string());
    }
    let record = DrawRecord {
        id: id.clone(),
        prompt: prompt.to_string(),
        image_path: image_path.to_string(),
        created_at: created_at.to_string(),
    };
    t.insert(
        record_key(&id),
        serde_json::to_vec(&record).map_err(|e| format!("Ser: {e}"))?,
    )
    .map_err(|e| format!("Insert: {e}"))?;
    enforce_cap_in(t)?;
    Ok(id)
}

/// 读全部历史，最新在前。坏记录留痕后跳过（与 teams/conversations 同口径）。
pub(crate) fn list_in(t: &sled::Tree) -> Result<Vec<DrawRecord>, String> {
    let mut out = Vec::new();
    for (k, v) in try_scan_prefix(t, &format!("{PREFIX}:"))? {
        match serde_json::from_slice::<DrawRecord>(&v) {
            Ok(r) => out.push(r),
            Err(e) => log_corrupt_record("draw_history", &k, &e.to_string()),
        }
    }
    out.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.id.cmp(&a.id))
    });
    Ok(out)
}

/// 超过上限时删最旧的若干条。返回是否发生了淘汰。
fn enforce_cap_in(t: &sled::Tree) -> Result<bool, String> {
    let mut records = list_in(t)?;
    if records.len() <= MAX_RECORDS {
        return Ok(false);
    }
    // list_in 是「新→旧」；淘汰要按「旧→新」取。
    records.sort_by(|a, b| {
        a.created_at
            .cmp(&b.created_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    let excess = records.len() - MAX_RECORDS;
    for old in records.into_iter().take(excess) {
        t.remove(record_key(&old.id))
            .map_err(|e| format!("Del old: {e}"))?;
    }
    Ok(true)
}

pub(crate) fn delete_in(t: &sled::Tree, id: &str) -> Result<(), String> {
    let id = id.trim();
    if id.is_empty() {
        return Err("绘图记录 id 不能为空".to_string());
    }
    t.remove(record_key(id)).map_err(|e| format!("Del: {e}"))?;
    Ok(())
}

pub fn save(id: Option<&str>, prompt: &str, image_path: &str) -> Result<String, String> {
    save_in(
        &tree(DRAW_HISTORY_TREE)?,
        id,
        prompt,
        image_path,
        &now_iso8601(),
    )
}

pub fn list() -> Result<Vec<DrawRecord>, String> {
    list_in(&tree(DRAW_HISTORY_TREE)?)
}

pub fn delete(id: &str) -> Result<(), String> {
    delete_in(&tree(DRAW_HISTORY_TREE)?, id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct TempDb {
        dir: PathBuf,
        db: Option<sled::Db>,
    }

    impl TempDb {
        fn new() -> Self {
            let dir =
                std::env::temp_dir().join(format!("mychat-draw-history-{}", uuid::Uuid::new_v4()));
            let db = sled::open(&dir).expect("打开临时 sled 库");
            Self { dir, db: Some(db) }
        }

        fn tree(&self) -> sled::Tree {
            self.db
                .as_ref()
                .expect("库未关闭")
                .open_tree(DRAW_HISTORY_TREE)
                .expect("打开 tree")
        }
    }

    impl Drop for TempDb {
        fn drop(&mut self) {
            self.db.take();
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn save_then_list_returns_newest_first() {
        let db = TempDb::new();
        let t = db.tree();

        save_in(&t, None, "旧", "a.png", "2026-01-01T00:00:00Z").expect("写旧");
        save_in(&t, None, "新", "b.png", "2026-02-01T00:00:00Z").expect("写新");

        let all = list_in(&t).expect("读");
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].prompt, "新", "最新的排前面");
        assert_eq!(all[1].prompt, "旧");
    }

    #[test]
    fn optional_id_is_honoured_and_upsert_does_not_duplicate() {
        let db = TempDb::new();
        let t = db.tree();

        let id = save_in(
            &t,
            Some("fixed-id"),
            "第一次",
            "a.png",
            "2026-01-01T00:00:00Z",
        )
        .expect("写");
        assert_eq!(id, "fixed-id");
        save_in(
            &t,
            Some("fixed-id"),
            "覆盖",
            "b.png",
            "2026-01-01T00:00:01Z",
        )
        .expect("覆盖");

        let all = list_in(&t).expect("读");
        assert_eq!(all.len(), 1, "同一 id 只保留一条");
        assert_eq!(all[0].prompt, "覆盖");
        assert_eq!(all[0].image_path, "b.png");
    }

    #[test]
    fn deleting_one_record_keeps_the_others() {
        let db = TempDb::new();
        let t = db.tree();
        save_in(&t, Some("a"), "A", "a.png", "2026-01-01T00:00:00Z").expect("写 a");
        save_in(&t, Some("b"), "B", "b.png", "2026-01-01T00:00:00Z").expect("写 b");

        delete_in(&t, "a").expect("删 a");
        let all = list_in(&t).expect("读");
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].id, "b");
    }

    #[test]
    fn cap_evicts_the_oldest_records() {
        let db = TempDb::new();
        let t = db.tree();

        // 写 MAX + 5 条，时间戳递增：最终必须只剩最新 MAX 条。
        for i in 0..(MAX_RECORDS + 5) {
            let ts = format_iso8601(1_700_000_000 + i as u64);
            save_in(&t, Some(&format!("id-{i:04}")), "p", "i.png", &ts).expect("写");
        }
        let all = list_in(&t).expect("读");
        assert_eq!(all.len(), MAX_RECORDS, "超过上限必须淘汰到 MAX");
        assert_eq!(
            all[0].id,
            format!("id-{:04}", MAX_RECORDS + 4),
            "保留的是最新的"
        );
        assert!(
            all.iter().all(|r| r.id != "id-0000"),
            "最旧的一条必须被淘汰"
        );
    }

    #[test]
    fn invalid_input_is_rejected() {
        let db = TempDb::new();
        let t = db.tree();

        assert!(save_in(&t, Some(""), "p", "a.png", "2026-01-01T00:00:00Z").is_err());
        assert!(save_in(&t, None, "p", "  ", "2026-01-01T00:00:00Z").is_err());
        assert!(save_in(&t, None, "p", "a.png", "").is_err());
        assert!(delete_in(&t, " ").is_err());
    }

    /// 把「字典序 = 时间序」钉住：排序与淘汰都依赖这个性质。
    #[test]
    fn iso8601_is_fixed_width_utc() {
        assert_eq!(format_iso8601(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_iso8601(1_735_689_600), "2025-01-01T00:00:00Z");
        // 闰年 2 月 29 日（2024-02-29T12:34:56Z = 1709210096）
        assert_eq!(format_iso8601(1_709_210_096), "2024-02-29T12:34:56Z");
        assert!(now_iso8601().ends_with('Z'));
        assert_eq!(now_iso8601().len(), 20, "固定 20 字符，字典序才可靠");
    }
}

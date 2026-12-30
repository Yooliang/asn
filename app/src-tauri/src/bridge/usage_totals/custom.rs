use super::{UsageView, WindowRow};
use crate::key_tables::SessionIdTable;
use std::sync::Mutex;

static CUSTOM: Mutex<Option<SessionIdTable<bool>>> = Mutex::new(None);

pub fn publish_custom(rows: impl IntoIterator<Item = (String, bool)>) {
    *super::lock(&CUSTOM) = Some(custom_table(rows));
}

fn custom_table(rows: impl IntoIterator<Item = (String, bool)>) -> SessionIdTable<bool> {
    let mut t = SessionIdTable::new();
    for (sid, custom) in rows {
        *t.entry(sid).or_insert(false) |= custom;
    }
    t
}

fn lookup(table: Option<&SessionIdTable<bool>>, sid: &str) -> Option<bool> {
    table.and_then(|m| m.get(sid)).copied()
}

pub fn custom_of(sid: &str) -> Option<bool> {
    lookup(super::lock(&CUSTOM).as_ref(), sid)
}

pub(super) fn with_custom(mut v: UsageView, sid: &str) -> UsageView {
    v.custom_config = custom_of(sid);
    v
}

pub fn rows_with_custom(rows: Vec<WindowRow>, flag: impl Fn(&str) -> Option<bool>) -> Vec<WindowRow> {
    rows.into_iter().map(|r| WindowRow { custom_config: flag(&r.session_id), ..r }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bridge::usage_totals::Book;
    use crate::partner::id::PartnerId;
    use crate::usage::FileTokens;

    fn row(sid: &str) -> WindowRow {
        WindowRow { session_id: sid.into(), new_tokens: 1, output_tokens: 2, cache_read_tokens: 3, sub_tokens: 0, compact: None, age_s: 4, custom_config: None, compact_none: false }
    }

    #[test]
    fn 旗標表_掃描過才有值_沒掃描過是無() {
        let t = custom_table([("custom-sess-1".to_string(), true), ("custom-sess-2".to_string(), false)]);
        assert_eq!(lookup(Some(&t), "custom-sess-1"), Some(true));
        assert_eq!(lookup(Some(&t), "custom-sess-2"), Some(false), "掃描過、不是自訂");
        assert_eq!(lookup(Some(&t), "custom-sess-never"), None, "沒掃描過：不知道");
        assert_eq!(lookup(None, "custom-sess-1"), None, "橋還沒掃描過任何一輪");
    }

    #[test]
    fn 同一個對話編號兩個視窗_任一個是自訂就是自訂_不看先後_2716() {
        for order in [[true, false], [false, true]] {
            let t = custom_table(order.iter().map(|c| ("dup-sess-0001".to_string(), *c)));
            assert_eq!(lookup(Some(&t), "dup-sess-0001"), Some(true), "{order:?}");
        }
        let t = custom_table([("dup-sess-0002".to_string(), false), ("dup-sess-0002".to_string(), false)]);
        assert_eq!(lookup(Some(&t), "dup-sess-0002"), Some(false));
    }

    #[test]
    fn 回報列帶上旗標_沒掃描過就不帶這個鍵_2716() {
        let rows = rows_with_custom(vec![row("sess-a-0001"), row("sess-b-0002"), row("sess-c-0003")], |sid| match sid {
            "sess-a-0001" => Some(true),
            "sess-b-0002" => Some(false),
            _ => None,
        });
        let v: Vec<serde_json::Value> = rows.iter().map(|r| serde_json::to_value(r).unwrap()).collect();
        assert_eq!(v[0]["custom_config"], serde_json::json!(true));
        assert_eq!(v[1]["custom_config"], serde_json::json!(false));
        assert!(v[2].get("custom_config").is_none(), "不知道就不帶，後台當帳號不明");
        assert_eq!(v[2]["compact"], serde_json::Value::Null, "壓縮次數不知道照樣帶 null，token 照送");
        assert_eq!(v[0]["new_tokens"], serde_json::json!(1));
    }

    #[test]
    fn 本機畫面讀法帶旗標() {
        let p: PartnerId = "p_cccccccccccccccccccc".parse().unwrap();
        let mut b = Book::default();
        b.put(&p, "custom-view-1", FileTokens { input: 1, output: 1, cache_creation: 0, cache_read: 0 }, FileTokens::default(), 1);
        let mut v = b.view(&p, "custom-view-1", 2).unwrap();
        v.custom_config = lookup(Some(&custom_table([("custom-view-1".to_string(), true)])), "custom-view-1");
        assert_eq!(serde_json::to_value(&v).unwrap()["custom_config"], serde_json::json!(true));
    }

    #[test]
    fn 守門_掃描後公布旗標_讀法與回報都帶上() {
        use crate::settings::src_scan::{module_source, prod_source_of, strip_comments};
        let scan = strip_comments(&prod_source_of("bridge/partner_ops/compact.rs", module_source("bridge/partner_ops/compact.rs")));
        assert!(scan.contains("usage_totals::publish_custom(wins.iter()"), "compact_scan 要公布 publish_custom");
        let totals = strip_comments(&prod_source_of("bridge/usage_totals.rs", module_source("bridge/usage_totals.rs")));
        let calls = totals.matches("with_custom(").count() - totals.matches("fn with_custom(").count();
        assert_eq!(calls, 4, "current、recalc、recalc_agy、refresh 四個讀法都要帶 custom_config");
        let tick = strip_comments(&prod_source_of("bridge/core/usage_tick.rs", module_source("bridge/core/usage_tick.rs")));
        assert!(tick.contains("usage_totals::rows_with_custom("), "回報列要帶 custom_config");
    }
}

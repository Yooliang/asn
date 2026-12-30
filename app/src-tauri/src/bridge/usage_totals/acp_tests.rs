use super::*;
use crate::bridge::engines::acp_worker::Spent;

const SID: &str = "sess-7808-a";

#[test]
fn _7808_背景工作者的累積記進同一本帳_壓縮次數不送_換新對話時舊的留在之前的視窗() {
    let _one = super::tests::one_round();
    let who: PartnerId = format!("p_{}", "7".repeat(20)).parse().unwrap();
    let d = tempfile::tempdir().unwrap();
    let round = |sid: &str, all: &SessionIdTable<Option<FileTokens>>| refresh_all_from(d.path(), &[], &Default::default(), all, &[(who.clone(), sid.to_string(), None)], 1_000);
    let table = |sid: &str, input: u64| -> SessionIdTable<Option<FileTokens>> { [(sid.to_string(), Some(FileTokens { input, output: 100, cache_creation: 200, cache_read: 600 }))].into_iter().collect() };
    let rows = round(SID, &table(SID, 1200));
    assert_eq!((rows[0].new_tokens, rows[0].output_tokens, rows[0].cache_read_tokens, rows[0].compact, rows[0].compact_none), (1400, 100, 600, None, true));
    round("sess-7808-b", &table("sess-7808-b", 300));
    let v = current(d.path(), &who, "sess-7808-b", 1_000).unwrap();
    assert_eq!((v.here, v.before, v.total), (600, 1500, 2100));
}

#[test]
fn _7808_欄位對欄位_寫入快取算新送出_讀取另列() {
    let n = acp::tokens_of(Spent { input: 1, output: 20, cache_write: 300, cache_read: 4000 });
    assert_eq!((n.new_sent(), n.output, n.cache_read, n.total()), (301, 20, 4000, 321));
}

#[test]
fn 守門_7808_名單把背景工作者的累積量交給巡檢與校準() {
    use crate::settings::src_scan::{module_source, prod_source_of, strip_comments};
    let src = |p: &str| strip_comments(&prod_source_of(p, module_source(p))).replace("\r\n", "\n");
    let engine = src("bridge/engines/acp.rs");
    let list = engine.split("fn list(&self)").nth(1).unwrap().split("\n    }\n").next().unwrap();
    assert!(list.contains("crate::bridge::usage_totals::acp::set_totals(ws.iter().filter_map(|w| w.spent()));"));
    let totals = src("bridge/usage_totals.rs");
    let told = totals.split("pub fn told_totals()").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(told.contains("pi::totals()") && told.contains("acp::totals()"));
    let tick = src("bridge/core/usage_tick.rs");
    assert!(tick.contains("let told = crate::bridge::usage_totals::acp::totals();\n    targets_with(windows, |sid| told.contains_key(sid))"));
    assert!(tick.contains("let told = crate::bridge::usage_totals::acp::totals();\n    no_handoff_with(windows, |sid| told.contains_key(sid))"));
}

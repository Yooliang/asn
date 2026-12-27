use super::*;

fn row(vendor: &str, email: &str, week: &Value) -> Value {
    json!({ "vendor": vendor, "email": email, "plan": "", "current": true, "windows": [week] })
}

#[test]
fn local_rows_hold_every_vendor_once_with_its_own_windows() {
    let claude = crate::claude_accounts::AccountInfo { email: "a@x.test".into(), current: true, ..Default::default() };
    let grok = crate::grok_accounts::GrokAccount { email: "g@x.test".into(), current: true, saved: true };
    let week = json!({ "name": "weekly", "left_pct": 80, "resets_at": null, "read_at": "2026-10-24T12:00:00Z" });
    let claude_windows = HashMap::from([("a@x.test".to_string(), vec![week.clone()])]);
    let gemini = [row("gemini", "m@x.test", &week)];
    let extras = crate::quota_readers::ReaderExtras { grok: HashMap::from([("g@x.test".to_string(), vec![week.clone()])]), minimax: vec![row("minimax", "n@x.test", &week)], ..Default::default() };
    let rows = local_rows(&[claude], None, &claude_windows, &[grok], &[], &gemini, &extras);
    let vendors: Vec<_> = rows.iter().map(|r| r["vendor"].as_str().unwrap()).collect();
    assert_eq!(vendors, ["claude", "grok", "gemini", "minimax"]);
    assert!(rows.iter().all(|r| r["windows"].as_array().is_some_and(|w| !w.is_empty())), "{rows:?}");
}

use crate::acct_remote::{Backend, VendorRows};
use crate::codex_accounts::CodexLogin;
use crate::codex_library::CodexAccount;
use serde_json::{json, Value};
use std::path::Path;

fn plan_text(plan: &str) -> String {
    plan.chars().filter(|c| !c.is_control()).take(30).collect()
}

pub fn report_rows(login: Option<&CodexLogin>, windows: &[Value], saved: &[CodexAccount]) -> VendorRows {
    let current = login.filter(|c| c.mode == "chatgpt").and_then(|c| {
        let mut row = json!({ "vendor": "codex", "email": crate::claude_accounts::normalize_email(&c.email)?, "plan": plan_text(&c.plan), "current": true });
        if !windows.is_empty() {
            row["windows"] = json!(windows.iter().take(4).collect::<Vec<_>>());
        }
        Some(row)
    });
    let spare = saved.iter().map(|s| json!({ "vendor": "codex", "email": s.email, "plan": plan_text(&s.plan), "current": false })).collect();
    VendorRows { vendor: "codex", rows: current.into_iter().collect(), spare, places: Some(1), backend: Backend::Newer, ..Default::default() }
}

pub fn read(codex_dir: &Path, work_dir: &Path, now_ms: i64) -> VendorRows {
    let login = crate::codex_accounts::current(codex_dir).ok().flatten();
    let windows = login.as_ref().filter(|c| c.mode == "chatgpt").map(|c| crate::codex_quota::windows_for(work_dir, &c.email, now_ms)).unwrap_or_default();
    report_rows(login.as_ref(), &windows, &crate::codex_library::saved_here())
}

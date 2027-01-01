use crate::acct_remote::VendorRows;
use crate::claude_accounts::{AccountInfo, Sub};
use crate::claude_quota::FailReport;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::ffi::OsString;
use std::path::Path;

const MAX: usize = 19;

#[derive(Default)]
pub struct Told {
    pub windows: HashMap<String, Vec<Value>>,
    pub login_failed: bool,
    pub sub: (Option<String>, Sub),
    pub fail: Option<FailReport>,
}

impl Told {
    pub fn live(home: &Path, env: Option<OsString>, now_ms: i64, login_failed: bool) -> Told {
        Told {
            windows: crate::claude_quota::report_windows(home, env.clone(), now_ms),
            login_failed,
            sub: (crate::claude_quota::live_email(home, env.clone()), crate::claude_quota::claude_subscription(home, env.clone()).0),
            fail: crate::claude_quota::report_fail(home, env, now_ms),
        }
    }
}

fn sub_state_str(sub: Sub) -> Option<&'static str> {
    match sub {
        Sub::Active => Some("active"),
        Sub::Lapsed => Some("lapsed"),
        Sub::Unknown => None,
    }
}

fn row(a: &AccountInfo, told: &Told, login_failed: bool) -> Value {
    let mut row = json!({ "vendor": "claude", "email": a.email, "plan": a.plan, "current": a.current });
    if a.login_incomplete {
        row["login_incomplete"] = json!(true);
    }
    if let Some(ms) = a.usable_at_ms {
        row["usable_at"] = json!(crate::quota_core::iso_secs(ms));
    }
    if let Some(w) = told.windows.get(&a.email).filter(|w| !w.is_empty()) {
        row["windows"] = json!(w);
    }
    if login_failed && a.current {
        row["login_failed"] = json!(true);
    }
    if let Some(state) = sub_state_str(told.sub.1).filter(|_| told.sub.0.as_ref().is_some_and(|e| e.eq_ignore_ascii_case(&a.email))) {
        row["sub_state"] = json!(state);
    }
    if let Some(f) = told.fail.as_ref().filter(|f| f.email.eq_ignore_ascii_case(&a.email)) {
        row["quota_fail"] = json!(f.fail.wire());
        if let Some(ms) = f.ok_at_ms {
            row["quota_ok_at"] = json!(crate::quota_core::iso_secs(ms));
        }
    }
    row
}

pub fn report_rows(list: &[AccountInfo], told: &Told) -> VendorRows {
    let rows = |login_failed: bool| list.iter().take(MAX).map(|a| row(a, told, login_failed)).collect();
    VendorRows { vendor: "claude", rows: rows(told.login_failed), plain: told.login_failed.then(|| rows(false)), ..Default::default() }
}

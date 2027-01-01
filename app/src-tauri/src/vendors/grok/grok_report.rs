use crate::acct_remote::{Backend, VendorRows};
use crate::grok_accounts::GrokAccount;
use serde_json::{json, Value};

const MAX: usize = 5;

pub fn report_rows(list: &[GrokAccount]) -> VendorRows {
    let rows: Vec<Value> = list.iter().take(MAX).map(|g| json!({ "vendor": "grok", "email": g.email, "plan": "", "current": g.current })).collect();
    VendorRows { vendor: "grok", places: Some(if rows.is_empty() { 0 } else { MAX }), rows, backend: Backend::Newer, ..Default::default() }
}

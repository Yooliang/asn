use crate::acct_remote::{Backend, VendorRows};
use crate::minimax_accounts::MiniMaxAccount;
use serde_json::{json, Value};

pub fn report_rows(saved: &[MiniMaxAccount]) -> VendorRows {
    let of = |current: bool| -> Vec<Value> {
        let picked = saved.iter().filter(|a| a.current == current);
        picked.map(|a| json!({ "vendor": "minimax", "email": a.email, "plan": "", "current": current })).collect()
    };
    let rows = of(true);
    VendorRows { vendor: "minimax", places: Some(rows.len()), rows, spare: of(false), backend: Backend::Newest, ..Default::default() }
}

pub fn read() -> VendorRows {
    report_rows(&crate::minimax_accounts::minimax_accounts_list().saved)
}

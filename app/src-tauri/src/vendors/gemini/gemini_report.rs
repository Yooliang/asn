use crate::acct_remote::{Backend, VendorRows};
use serde_json::Value;

pub fn report_rows(mut rows: Vec<Value>) -> VendorRows {
    rows.truncate(crate::gemini_quota::MAX_REPORT);
    VendorRows { vendor: "gemini", places: Some(rows.len()), rows, backend: Backend::Newest, ..Default::default() }
}

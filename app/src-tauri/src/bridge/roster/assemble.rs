use super::{roster_body_with_procs, with_active, with_legacy_env, Window};
use crate::bridge::procscan::ProcAgent;
use crate::partner::id::PartnerId;
use serde_json::{json, Value};
use std::collections::HashMap;

pub struct UploadMeta<'a> {
    pub platform: Option<&'a str>,
    pub launch_closed_reason: Option<&'a str>,
}

pub struct RosterBodyParts<'a> {
    pub windows: &'a [Window],
    pub asn_window: Option<&'a str>,
    pub launcher: Value,
    pub procs: &'a [ProcAgent],
    pub active: Option<&'a HashMap<PartnerId, u64>>,
    pub legacy_env: Vec<String>,
    pub remote: Option<(bool, bool)>,
    pub meta: Option<UploadMeta<'a>>,
}

pub fn assemble_roster_body(parts: RosterBodyParts<'_>) -> Value {
    let mut body = roster_body_with_procs(parts.windows, parts.asn_window, parts.launcher, parts.procs);
    if let Some(marks) = parts.active {
        body = with_active(body, parts.windows, marks);
    }
    let mut body = with_legacy_env(body, parts.legacy_env);
    if let Some(m) = parts.meta {
        body["platform"] = json!(m.platform);
        body["launch_closed_reason"] = json!(m.launch_closed_reason);
    }
    if let Some((view, input)) = parts.remote {
        body["remote_view"] = json!(view);
        body["remote_input"] = json!(input);
    }
    body
}

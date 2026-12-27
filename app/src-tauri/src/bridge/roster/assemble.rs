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

pub fn with_pi_auth(mut body: Value, auth_kind: &dyn Fn(&str) -> Option<&'static str>) -> Value {
    for a in body["agents"].as_array_mut().into_iter().flatten().filter(|a| a["engine"] == "pi") {
        let provider = a["model"].as_str().and_then(|m| m.split_once('/')).map(|(p, _)| p.to_string());
        if let Some(kind) = provider.and_then(|p| auth_kind(&p)) {
            a["pi_auth"] = json!(kind);
        }
    }
    body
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn _1917_名單_只有經_pi_而且問得到的才帶登入方式() {
        let agent = |engine: &str, model: Value| json!({ "name": "a", "engine": engine, "model": model });
        let body = json!({ "agents": [agent("pi", json!("xai/grok-4.7")), agent("pi", json!("google/gemini-3")), agent("pi", json!("grok-4.7")), agent("pi", json!(null)), agent("grok", json!("xai/grok-4.7"))] });
        let out = with_pi_auth(body, &|p| (p == "xai").then_some("oauth"));
        let got: Vec<Option<&str>> = out["agents"].as_array().unwrap().iter().map(|a| a.get("pi_auth").and_then(Value::as_str)).collect();
        assert_eq!(got, [Some("oauth"), None, None, None, None]);
        assert_eq!(with_pi_auth(json!({}), &|_| Some("oauth"))["agents"], json!(null));
    }

    #[test]
    fn _1917_守門_每一次上傳名單都補登入方式() {
        let src = crate::settings::src_scan::module_source("bridge/core/roster_upload.rs");
        assert!(src.contains("roster::with_pi_auth(body, &crate::launch::pi_models::auth_kind)"));
    }
}

use super::remote::{gate_login, Gate};
use crate::device_relay::{signed_key_to_record, verify_request, Refuse, Request};
use crate::relay::SetupAsk;
use crate::{device_id, view_seen};
use std::path::Path;

pub const LOGIN_SEEN_FILE: &str = "login_seen.json";
pub const BAD_FORMAT: &str = "要求的格式不對";
pub const SEEN_UNREADABLE: &str = "這台電腦讀不到處理紀錄，沒有開始登入";
pub const KNOWN_UNREADABLE: &str = "這台電腦讀不到認得的設備紀錄，沒有開始登入";
pub const SEEN_UNSAVED: &str = "這台電腦記不下這次要求，沒有開始登入";

#[derive(Debug, PartialEq, Eq)]
pub struct Denied {
    pub why: String,
    pub reply: &'static str,
}

fn deny(why: impl Into<String>, reply: &'static str) -> Denied {
    Denied { why: why.into(), reply }
}

pub fn admit(data_dir: &Path, me: &str, token: Option<&str>, ask: &SetupAsk, now: i64) -> Result<Request, Denied> {
    if let Gate::Refuse(why) = gate_login(token, &ask.by) {
        return Err(deny(why, why));
    }
    let d = ask.device.as_ref().ok_or_else(|| deny(BAD_FORMAT, BAD_FORMAT))?;
    match view_seen::check_unseen_in(data_dir, LOGIN_SEEN_FILE, &d.rid, now) {
        Ok(()) => {}
        Err(e) if e == view_seen::ALREADY_SEEN => return Err(deny(e, Refuse::Replayed.text())),
        Err(e) => return Err(deny(e, SEEN_UNREADABLE)),
    }
    if let Some(pk) = signed_key_to_record(d, &ask.kind, me, now) {
        if let Err(e) = device_id::trust_signed_request(data_dir, &d.p_node, pk, &d.payload, &d.sig, crate::auth::now_ms()) {
            elog!("手機要求登入：記不下帶本人證明的設備：{e}");
        }
    }
    let known = device_id::live::known(data_dir).map_err(|e| deny(e, KNOWN_UNREADABLE))?;
    let req = verify_request(&d.payload, &d.sig, &ask.kind, me, &d.p_node, d.p_sign_pub.as_deref(), &known, now).map_err(|r| deny(format!("{r:?}"), r.text()))?;
    if req.rid != d.rid {
        return Err(deny("rid mismatch", BAD_FORMAT));
    }
    view_seen::record_in(data_dir, LOGIN_SEEN_FILE, &req.rid, req.exp, now).map_err(|e| deny(e, SEEN_UNSAVED))?;
    Ok(req)
}

#[cfg(test)]
#[path = "login_gate_tests.rs"]
mod tests;

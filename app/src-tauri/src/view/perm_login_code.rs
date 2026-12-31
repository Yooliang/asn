use super::{Entry, Origin, WINDOW_KEY};
use crate::login_code_reply::{code_ok, LOGIN_CODE_KIND};
use crate::partner::id::PartnerId;
use crate::secret_remote::crypto::RequestKey;
use serde_json::Value;
use std::collections::HashMap;
use zeroize::Zeroizing;

pub(crate) const CANCEL_TEXT: &str = "沒有拿到可用的授權碼，已取消，沒有送進終端";
pub(crate) const FORMAT_TEXT: &str = "授權碼的格式不對，沒有送進終端";
pub(crate) const ABORT_TEXT: &str = "送授權碼的過程中斷了，沒有確認有沒有送出";

#[derive(Debug, Default)]
pub(crate) struct Keys(HashMap<String, RequestKey>);

impl Keys {
    pub(crate) fn insert(&mut self, id: &str, key: RequestKey) {
        self.0.insert(id.to_string(), key);
    }

    pub(crate) fn remove(&mut self, id: &str) -> Option<RequestKey> {
        self.0.remove(id)
    }

    pub(crate) fn has(&self, id: &str) -> bool {
        self.0.contains_key(id)
    }

    pub(crate) fn keep_only(&mut self, live: &[String]) {
        self.0.retain(|id, _| live.contains(id));
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.0.len()
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Whose {
    Window(String),
    Partner(PartnerId),
}

fn whose(key: &str) -> Option<Whose> {
    match key.strip_prefix(WINDOW_KEY) {
        Some(name) => Some(Whose::Window(name.to_string())),
        None => key.parse().ok().map(Whose::Partner),
    }
}

pub(crate) enum Plan {
    Send { whose: Whose, hash: String, code: Zeroizing<Vec<u8>> },
    Cancel,
    Fail { hash: String, why: &'static str },
}

impl std::fmt::Debug for Plan {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Plan::Send { .. } => "Plan::Send(<已隱藏>)",
            Plan::Cancel => "Plan::Cancel",
            Plan::Fail { .. } => "Plan::Fail",
        })
    }
}

pub(crate) fn is_login_code(row: &Value) -> bool {
    row.get("ask_kind").and_then(Value::as_str) == Some(LOGIN_CODE_KIND)
}

pub(crate) fn plan(id: &str, key: Option<RequestKey>, taken: Option<(String, String)>, row: &Value, launch_of: &dyn Fn(&str) -> Option<String>) -> Plan {
    let cipher = row.get("cipher").and_then(Value::as_str);
    let (Some(key), Some(cipher), Some((asked_by, tracked))) = (key, cipher, taken) else { return Plan::Cancel };
    let Ok(code) = key.open(id, cipher) else { return Plan::Cancel };
    let Some(whose) = whose(&asked_by) else { return Plan::Cancel };
    let fail = |why: &'static str| Plan::Fail { hash: tracked.clone(), why };
    if row.get("body_hash").and_then(Value::as_str).unwrap_or("") != tracked {
        return fail(super::CHANGED_TEXT);
    }
    if let Whose::Window(name) = &whose {
        let asked = row.get("launch_id").and_then(Value::as_str);
        if asked.is_some() && asked != launch_of(name).as_deref() {
            return fail(super::NOT_THE_SAME_WINDOW_TEXT);
        }
    }
    if !code_ok(&code) {
        return fail(FORMAT_TEXT);
    }
    Plan::Send { whose, hash: tracked, code }
}

#[cfg(term_host)]
pub(crate) async fn attach(terms: &std::sync::Arc<crate::launch::term::LiveTerms>, e: &Entry, body: &mut Value) -> Result<Option<RequestKey>, &'static str> {
    if !e.offer.is_login_code() {
        return Ok(None);
    }
    let (terms, origin, hash) = (terms.clone(), e.origin.clone(), e.offer.hash.clone());
    let read = move || match origin {
        Origin::Window { notice, .. } => crate::launch::term::window_login_url(&terms, &notice, &hash),
        Origin::Partner(partner) => crate::launch::term::partner_login_url(&terms, &partner, &hash),
    };
    let url = tokio::task::spawn_blocking(read).await.map_err(|_| "login_code_read")?.map_err(|_| "login_code_read")?;
    let key = RequestKey::generate().map_err(|_| "login_code_key")?;
    body["login_url"] = Value::String(url);
    body["req_pub"] = Value::String(key.public_b64());
    Ok(Some(key))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Ended {
    Cancelled,
    Refused,
    Gone,
    Sent,
    SendFailed,
}

impl Ended {
    pub(crate) fn reopen(self) -> bool {
        matches!(self, Ended::Cancelled | Ended::Refused | Ended::SendFailed)
    }
}

#[cfg(term_host)]
pub(super) fn still_there(whose: &Whose) -> Option<Origin> {
    use crate::launch::term::{askable_partners, askable_window_notices};
    match whose {
        Whose::Window(name) => askable_window_notices().into_iter().find(|w| super::window_key(&w.name) == super::window_key(name)).map(|notice| Origin::Window { notice, launch_id: Default::default() }),
        Whose::Partner(id) => askable_partners().contains(id).then(|| Origin::Partner(id.clone())),
    }
}

#[cfg(term_host)]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn finish(relay: &crate::relay::Relay, terms: &std::sync::Arc<crate::launch::term::LiveTerms>, data_dir: &std::path::Path, told: &mut super::told::Told, id: &str, key: Option<RequestKey>, taken: Option<(String, String)>, row: &Value) -> Ended {
    use super::live::result;
    match plan(id, key, taken, row, &|n| crate::launch::window_launch::lookup(n)) {
        Plan::Cancel => {
            result(relay, data_dir, told, id, "cancelled", "-", CANCEL_TEXT).await;
            Ended::Cancelled
        }
        Plan::Fail { hash, why } => {
            result(relay, data_dir, told, id, "failed", &hash, why).await;
            Ended::Refused
        }
        Plan::Send { whose, hash, code } => {
            let Some(origin) = still_there(&whose) else {
                result(relay, data_dir, told, id, "failed", &hash, super::GONE_TEXT).await;
                return Ended::Gone;
            };
            let (terms, want) = (terms.clone(), hash.clone());
            let send = move || match origin {
                Origin::Window { notice, .. } => crate::launch::term::window_login_code_send(&terms, &notice, &want, &code),
                Origin::Partner(partner) => crate::launch::term::partner_login_code_send(&terms, &partner, &want, &code),
            };
            let sent = tokio::task::spawn_blocking(send).await.unwrap_or_else(|_| Err(ABORT_TEXT.to_string()));
            match sent {
                Ok(()) => {
                    result(relay, data_dir, told, id, "done", &hash, "").await;
                    Ended::Sent
                }
                Err(why) => {
                    result(relay, data_dir, told, id, "failed", &hash, &why).await;
                    Ended::SendFailed
                }
            }
        }
    }
}

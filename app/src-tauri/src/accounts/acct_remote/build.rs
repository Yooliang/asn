use super::*;
use crate::quota_readers::ReadWindows;

const REPORT_MAX: usize = 20;
const SPARE_MAX: usize = 5;

pub(super) use crate::attach::is_uuid;

pub use crate::identity::valid_id as valid_node;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Backend {
    #[default]
    Any,
    Newer,
    Newest,
}

#[derive(Default)]
pub struct VendorRows {
    pub vendor: &'static str,
    pub rows: Vec<Value>,
    pub plain: Option<Vec<Value>>,
    pub spare: Vec<Value>,
    pub places: Option<usize>,
    pub backend: Backend,
}

pub(super) fn shape(groups: &[VendorRows], backend: Backend, plain: bool) -> Value {
    let known = || groups.iter().filter(|g| g.backend <= backend);
    let rest = REPORT_MAX.saturating_sub(known().filter_map(|g| g.places).sum());
    let rows: Vec<&Value> = known().flat_map(|g| g.plain.as_ref().filter(|_| plain).unwrap_or(&g.rows).iter().take(g.places.unwrap_or(rest))).collect();
    json!({ "accounts": rows })
}

pub(super) fn attempts_of(groups: &[VendorRows]) -> Vec<Value> {
    let mut out = vec![];
    for plain in [false, true] {
        if plain && groups.iter().all(|g| g.plain.is_none()) {
            break;
        }
        for backend in [Backend::Newest, Backend::Newer, Backend::Any] {
            if backend == Backend::Any || groups.iter().any(|g| g.backend == backend && !g.rows.is_empty()) {
                out.push(shape(groups, backend, plain));
            }
        }
    }
    out
}

pub(super) fn with_spare(mut attempts: Vec<Value>, groups: &[VendorRows]) -> Vec<Value> {
    for g in groups {
        for (i, a) in attempts.iter_mut().enumerate() {
            let Some(rows) = a["accounts"].as_array_mut() else { continue };
            let known: Vec<Value> = rows.iter().filter(|r| r["vendor"] == g.vendor).map(|r| r["email"].clone()).collect();
            if i > 0 && known.is_empty() {
                continue;
            }
            let room = REPORT_MAX.saturating_sub(rows.len()).min(SPARE_MAX);
            rows.extend(g.spare.iter().filter(|r| !known.contains(&r["email"])).take(room).cloned());
        }
    }
    attempts
}

pub fn with_reader_rows(mut out: Vec<Value>, read: &ReadWindows, main: &str) -> Vec<Value> {
    for rows in out.iter_mut().filter_map(|a| a["accounts"].as_array_mut()) {
        crate::quota_readers::fill_rows(rows, read);
    }
    let listed = out.first().and_then(|a| a["accounts"].as_array()).cloned().unwrap_or_default();
    let added = crate::quota_readers::own_rows(&listed, read);
    if added.is_empty() || out.is_empty() {
        return out;
    }
    let mut first = out[0].clone();
    if let Some(rows) = first["accounts"].as_array_mut() {
        while rows.len() + added.len() > REPORT_MAX {
            let Some(i) = rows.iter().rposition(|r| r["vendor"] == main && r["current"] != true) else { break };
            rows.remove(i);
        }
        rows.extend(added);
    }
    out.insert(0, first);
    out
}

fn newcomer(mut mine: Value, rows: &[Value], main: &str) -> Value {
    let extra = mine["vendor"] == main;
    if extra {
        mine["extra"] = json!(true);
    }
    mine["current"] = json!(!extra && !rows.iter().any(|r| r["vendor"] == mine["vendor"] && r["current"] == true));
    mine
}

pub fn with_own_rows(mut attempts: Vec<Value>, own: Vec<Value>, main: &str) -> Vec<Value> {
    let Some(mut first) = attempts.first().cloned() else { return attempts };
    let Some(rows) = first["accounts"].as_array_mut() else { return attempts };
    let mut touched = false;
    for mine in own {
        match rows.iter().position(|r| r["vendor"] == mine["vendor"] && r["email"] == mine["email"]) {
            Some(i) if rows[i].get("windows").is_none() && mine.get("windows").is_some() => rows[i]["windows"] = mine["windows"].clone(),
            Some(_) => continue,
            None if rows.len() < REPORT_MAX => rows.push(newcomer(mine, rows, main)),
            None => {
                elog!("[acct] the account list is full; the agent's own {} account is not sent", mine["vendor"]);
                continue;
            }
        }
        touched = true;
    }
    if touched {
        attempts.insert(0, first);
    }
    attempts
}

pub(super) fn every_attempt(groups: &[VendorRows], read: &ReadWindows, own: Vec<Value>) -> Vec<Value> {
    let main = groups.iter().find(|g| g.places.is_none()).map_or("", |g| g.vendor);
    with_own_rows(with_spare(with_reader_rows(attempts_of(groups), read, main), groups), own, main)
}

pub(super) fn is_bad_request(err: &str) -> bool {
    err.split_whitespace().collect::<Vec<_>>().windows(2).any(|w| w == ["HTTP", "400"])
}

pub(super) fn report_vendors(v: &Value) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for r in v["accounts"].as_array().into_iter().flatten() {
        if let Some(x) = r["vendor"].as_str().filter(|x| !out.iter().any(|o| o == x)) {
            out.push(x.to_string());
        }
    }
    out
}

/// 依序送 attempts，第一個成功的就停。**只有後台回 400 才退一步**送下一份；
/// 網路錯、5xx、401 等直接回那個錯誤（換內容也沒用，不連送）。每退一步呼叫 log 一次：拿掉哪些廠牌、原因。
pub async fn send_attempts<F, Fut>(attempts: Vec<Value>, mut send: F, mut log: impl FnMut(String)) -> Result<Value, String>
where
    F: FnMut(Value) -> Fut,
    Fut: std::future::Future<Output = Result<Value, String>>,
{
    let mut last = Err("沒有可回報的內容".to_string());
    let mut it = attempts.into_iter().peekable();
    while let Some(a) = it.next() {
        let before = report_vendors(&a);
        last = send(a).await;
        let Err(e) = &last else { break };
        if !is_bad_request(e) {
            break;
        }
        let Some(next) = it.peek() else { break };
        let after = report_vendors(next);
        let dropped: Vec<&str> = before.iter().filter(|v| !after.contains(v)).map(String::as_str).collect();
        log(format!("帳號回報被後台退回（HTTP 400：{e}），拿掉 {} 再送", dropped.join("、")));
    }
    last
}

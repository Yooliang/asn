use super::caller::identity;
use super::env::Env;
use super::{Fail, Io, R};
use crate::bridge::core::marks::{answered_in, mail_id_ok, read_delivered, Delivered, replied_directly_in, sent_to_sender_in};
use crate::bridge::pending;
use serde_json::{json, Map, Value};
use std::path::Path;

const LANG: &str = "zh-Hant";

fn usage() -> String {
    crate::i18n::text(LANG, "replied.usage", &[])
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Answer {
    Replied,
    Open,
    Unknown,
}

impl Answer {
    fn code(self) -> &'static str {
        match self {
            Answer::Replied => "replied",
            Answer::Open => "open",
            Answer::Unknown => "unknown",
        }
    }
    fn words(self) -> String {
        match self {
            Answer::Replied => crate::i18n::text(LANG, "replied.replied", &[]),
            Answer::Open => crate::i18n::text(LANG, "replied.open", &[]),
            Answer::Unknown => crate::i18n::text(LANG, "replied.unknown", &[]),
        }
    }
}

pub fn ledger_said(relay_home: &Path, work_dir: &Path, node: &str, ids: &[&str], saved: &[pending::Pending]) -> crate::key_tables::MailIdSet {
    let asks: Vec<Value> = ids.iter().map(|id| json!({ "id": id })).collect();
    let got = crate::ledger_desk::ledger_replied(&crate::ledger_files::Ledger::at(relay_home), &Value::Array(asks));
    if let Some(why) = got["error"].as_str() {
        elog!("asn-cli replied: ledger not read, the replied folder decides: {why}");
    }
    for u in got["unread"].as_array().into_iter().flatten() {
        elog!("asn-cli replied: ledger room={} not readable, the replied folder decides: {}", u["room"].as_str().unwrap_or_default(), u["why"]["error"].as_str().unwrap_or("unknown"));
    }
    let mut said = crate::key_tables::MailIdSet::new();
    for f in got["found"].as_array().into_iter().flatten() {
        let Some(id) = f["id"].as_str() else { continue };
        let p = saved.iter().find(|p| p.id == id);
        let Some(target) = read_delivered(work_dir, id).map(|d| d.target).or_else(|| p.map(|p| p.target.clone())) else { continue };
        let mine: Vec<String> = p.and_then(|p| p.target_id.as_ref()).map(|t| format!("p:{t}")).into_iter().chain([format!("n:{node}/{target}")]).collect();
        if crate::ledger_desk::seat_in(f, &mine).is_some_and(|s| s["replied"] == true) {
            said.insert(id.to_string());
        }
    }
    said
}

pub fn answer(work_dir: &Path, ledger: &crate::key_tables::MailIdSet, id: &str, saved: &[pending::Pending]) -> Answer {
    if replied_directly_in(work_dir, ledger, id) || answered_in(work_dir, id) {
        return Answer::Replied;
    }
    let known = read_delivered(work_dir, id).map(|d| (d, false)).or_else(|| saved.iter().find(|p| p.id == id).map(|p| (Delivered { target: p.target.clone(), from_node: p.from_node.clone(), from_agent: p.from_agent.clone(), t0: p.t0 }, p.replied)));
    match known {
        None => Answer::Unknown,
        Some((_, true)) => Answer::Replied,
        Some((d, false)) if sent_to_sender_in(work_dir, &d) => {
            Answer::Replied
        }
        Some(_) => Answer::Open,
    }
}

pub async fn main(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    let mut ids: Vec<&str> = Vec::new();
    let mut as_json = false;
    for a in argv {
        match a.as_str() {
            "--help" | "-h" => {
                io.outln(&usage());
                return Ok(0);
            }
            "--json" => as_json = true,
            k if k.starts_with("--") => return Err(Fail::new(1, format!("{}\n{}", crate::i18n::text(LANG, "replied.bad_flag", &[("flag", k)]), usage()))),
            id if mail_id_ok(id) => ids.push(id),
            bad => return Err(Fail::new(1, format!("{}\n{}", crate::i18n::text(LANG, "replied.bad_id", &[("id", bad)]), usage()))),
        }
    }
    if ids.is_empty() {
        return Err(Fail::new(1, format!("{}\n{}", crate::i18n::text(LANG, "replied.need_any", &[]), usage())));
    }
    let me = identity(env, false)?;
    let work_dir = me.work_dir;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let saved = pending::load_state(&work_dir.join("pending.json"), now, u64::MAX / 4).pending;
    let ledger = ledger_said(&env.person_home("ledger"), &work_dir, &me.node, &ids, &saved);
    let rows: Vec<(&str, Answer)> = ids.iter().map(|id| (*id, answer(&work_dir, &ledger, id, &saved))).collect();
    if as_json {
        let o: Map<String, Value> = rows.iter().map(|(id, a)| (id.to_string(), json!(a.code()))).collect();
        io.outln(&Value::Object(o).to_string());
    } else {
        for (id, a) in rows {
            io.outln(&format!("{id} {}", a.words()));
        }
    }
    Ok(0)
}

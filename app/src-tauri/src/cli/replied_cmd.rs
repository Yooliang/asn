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

pub fn answer(work_dir: &Path, id: &str, saved: &[pending::Pending]) -> Answer {
    if replied_directly_in(work_dir, id) || answered_in(work_dir, id) {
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
    let work_dir = identity(env, false)?.work_dir;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let saved = pending::load_state(&work_dir.join("pending.json"), now, u64::MAX / 4).pending;
    let rows: Vec<(&str, Answer)> = ids.iter().map(|id| (*id, answer(&work_dir, id, &saved))).collect();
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

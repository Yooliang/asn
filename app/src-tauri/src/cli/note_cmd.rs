use super::caller::{explain, http_status, identity, relay};
use super::env::Env;
use super::status_cmd::own_partner;
use super::{Fail, Io, R};
use crate::i18n::text;
use serde_json::{json, Value};

pub const MAX_CHARS: usize = 500;
const ZH: &str = "zh-Hant";

#[derive(Debug, PartialEq)]
pub enum Act {
    Help,
    Show,
    Set(String),
}

pub fn parse_args(argv: &[String]) -> R<Act> {
    let words: Vec<&str> = argv.iter().map(String::as_str).collect();
    let usage = || text(ZH, "cli.note_usage", &[]);
    let note = match words[..] {
        ["--help" | "-h"] | ["set" | "show" | "clear", "--help" | "-h"] => return Ok(Act::Help),
        ["show"] => return Ok(Act::Show),
        ["clear"] => return Ok(Act::Set(String::new())),
        ["set", note] => crate::bridge::engines::acp_policy::redact(&note.replace("\r\n", "\n")).trim().to_string(),
        _ => return Err(Fail::new(1, format!("{}\n{}", text(ZH, "cli.note_args", &[]), usage()))),
    };
    if note.is_empty() {
        return Err(Fail::new(1, format!("{}\n{}", text(ZH, "cli.note_empty", &[]), usage())));
    }
    let n = note.chars().count();
    if n > MAX_CHARS {
        return Err(Fail::new(1, text(ZH, "cli.note_too_long", &[("n", &n.to_string()), ("max", &MAX_CHARS.to_string())])));
    }
    Ok(Act::Set(note))
}

pub async fn main(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    let act = parse_args(argv)?;
    if act == Act::Help {
        io.outln(&text(ZH, "cli.note_usage", &[]));
        return Ok(0);
    }
    let (caller, partner) = own_partner(env, &text(ZH, "cli.note_doing", &[]))?;
    let rl = relay(&identity(env, true)?, &caller.name);
    let (got, done) = match &act {
        Act::Set(note) => (rl.api("partner_note_set", Some(json!({ "partner_id": partner, "text": note }))).await, if note.is_empty() { "note cleared" } else { "note updated" }),
        _ => (rl.api(&format!("partner_note&partner={partner}"), None).await, "no note"),
    };
    let res = got.map_err(|e| {
        let why = match (http_status(&e), e.rsplit(' ').next().unwrap_or("")) {
            (Some(404), "partner_not_found") => text(ZH, "cli.note_not_listed", &[]),
            (Some(404), _) => text(ZH, "cli.note_not_yet", &[]),
            _ => explain(e),
        };
        let said = [("why", why.as_str())];
        Fail::new(4, if act == Act::Show { text(ZH, "cli.note_unread", &said) } else { text(ZH, "cli.note_failed", &said) })
    })?;
    io.outln(res.get("note").and_then(Value::as_str).unwrap_or(done));
    Ok(0)
}

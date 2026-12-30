use super::caller::{explain, http_status, identity, relay};
use super::env::Env;
use super::status_cmd::own_partner;
use super::{Fail, Io, R};
use serde_json::{json, Value};

pub const MAX_CHARS: usize = 500;

fn say(key: &str, values: &[(&str, &str)]) -> String {
    crate::i18n::text("zh-Hant", key, values)
}

#[derive(Debug, PartialEq)]
pub enum Act {
    Help,
    Show,
    Set(String),
}

pub fn parse_args(argv: &[String]) -> R<Act> {
    let words: Vec<&str> = argv.iter().map(String::as_str).collect();
    let usage = || say("cli.note_usage", &[]);
    let text = match words[..] {
        ["--help" | "-h"] => return Ok(Act::Help),
        ["show"] => return Ok(Act::Show),
        ["clear"] => return Ok(Act::Set(String::new())),
        ["set", text] => crate::bridge::engines::acp_policy::redact(&text.replace("\r\n", "\n")).trim().to_string(),
        _ => return Err(Fail::new(1, format!("{}\n{}", say("cli.note_args", &[]), usage()))),
    };
    if text.is_empty() {
        return Err(Fail::new(1, format!("{}\n{}", say("cli.note_empty", &[]), usage())));
    }
    let n = text.chars().count();
    if n > MAX_CHARS {
        return Err(Fail::new(1, say("cli.note_too_long", &[("n", &n.to_string()), ("max", &MAX_CHARS.to_string())])));
    }
    Ok(Act::Set(text))
}

pub async fn main(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    let act = parse_args(argv)?;
    if act == Act::Help {
        io.outln(&say("cli.note_usage", &[]));
        return Ok(0);
    }
    let (caller, partner) = own_partner(env, &say("cli.note_doing", &[]))?;
    let rl = relay(&identity(env, true)?, &caller.name);
    let (got, done) = match &act {
        Act::Set(text) => (rl.api("partner_note_set", Some(json!({ "partner_id": partner, "text": text }))).await, if text.is_empty() { "note cleared" } else { "note updated" }),
        _ => (rl.api(&format!("partner_note&partner={partner}"), None).await, "no note"),
    };
    let res = got.map_err(|e| {
        let why = match (http_status(&e), e.rsplit(' ').next().unwrap_or("")) {
            (Some(404), "partner_not_found") => say("cli.note_not_listed", &[]),
            (Some(404), _) => say("cli.note_not_yet", &[]),
            _ => explain(e),
        };
        Fail::new(4, say("cli.note_failed", &[("why", &why)]))
    })?;
    io.outln(res.get("note").and_then(Value::as_str).unwrap_or(done));
    Ok(0)
}

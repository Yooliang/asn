use super::frame::{say, title, word, ADDRESS, BODY, BODY_END, HEAD, HEAD_END, ID, MY_QUOTA, NOTE, PAIR_ROOM, PAIR_SEQ, RANK, RELATION, REPLY, ROOM, RULES, RULES_END, SENDER, SENT, SEQ, THEIR_QUOTA, TO, TRUST};
use super::reply::reply_how;
use super::{from_address, head_name, sender_line, sends_own_mail, without_marks, Mail};
use crate::bridge::rooms;
use crate::timeutil::{civil_from_days, parse_ts_ms};
use serde_json::Value;

const NEAR_OUT_PCT: u64 = 90;

#[derive(Default)]
pub struct Around {
    pub notes: Vec<String>,
    pub quota: Vec<(&'static str, String)>,
    pub path_line: Option<String>,
    pub rules: Vec<String>,
}

pub fn sent_at(ms: u64) -> String {
    let local = i64::try_from(ms).unwrap_or_default() + 8 * 3_600_000;
    let ((_, m, d), s) = (civil_from_days(local.div_euclid(86_400_000)), local.rem_euclid(86_400_000) / 1000);
    say("values", "sent", &[("at", &format!("{m}/{d} {:02}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60))])
}

fn own_value(field: &str, line: &str) -> String {
    line.strip_prefix(title(field)).and_then(|l| l.strip_prefix('：')).unwrap_or(line).to_string()
}

fn relation_text(rel: &str) -> String {
    if matches!(rel, "mine" | "mine_ai" | "other" | "system") { word("relations", rel).to_string() } else { rel.to_string() }
}

fn wants(m: &Mail, engine_id: &str, plugin: bool) -> String {
    let section = say("wants", "section", &[("id", &m.id)]);
    let owner_here = engine_id == "claude" && plugin && super::is_person_mail(m) && !m.is_system_notice();
    let key = match m.expects_reply {
        Some(false) if owner_here => "no_owner",
        Some(false) => "no",
        Some(true) if owner_here => "yes_owner",
        Some(true) if sends_own_mail(engine_id) => "yes_send",
        Some(true) => "yes_auto",
        None if owner_here => "unsaid_owner",
        None => "unsaid",
    };
    say("wants", key, &[("section", &section), ("how", &reply_how(m, plugin || engine_id != "claude"))])
}

fn block(fields: Vec<(&str, String)>, around: Around) -> String {
    let mut out = format!("{HEAD}\n");
    let mut line = |field: &str, value: &str| out += &format!("{}：{}\n", title(field), value.split_whitespace().collect::<Vec<_>>().join(" "));
    fields.iter().for_each(|(field, value)| line(field, value));
    around.quota.iter().for_each(|(field, value)| line(field, value));
    around.notes.iter().flat_map(|n| n.lines()).filter(|n| !n.trim().is_empty()).for_each(|n| line(NOTE, n));
    if let Some(path) = around.path_line {
        out += &format!("{path}\n");
    }
    out += &format!("{HEAD_END}\n");
    if !around.rules.is_empty() {
        out += &format!("{RULES}\n{}\n{RULES_END}\n", around.rules.join("\n"));
    }
    out + BODY + "\n"
}

pub fn mail_block(m: &Mail, engine_id: &str, plugin: bool, around: Around) -> String {
    let sender = sender_line(m);
    let mut fields = vec![(SENDER, own_value(SENDER, &sender)), (TRUST, m.trust.clone()), (ADDRESS, from_address(m))];
    fields.extend(m.place.iter().flat_map(|(room, seq)| [(PAIR_ROOM, without_marks(&head_name(room))), (PAIR_SEQ, seq.to_string())]));
    fields.push((TO, without_marks(&head_name(m.to_agent.as_deref().unwrap_or("")))));
    fields.extend(m.sent_ms.map(|t| (SENT, sent_at(t))));
    fields.extend([(ID, m.id.clone()), (REPLY, wants(m, engine_id, plugin))]);
    block(fields, around)
}

pub fn room_block(group: &str, id: &str, msg: &Value, waited_ms: u64, around: Around) -> String {
    let text = |k: &str| msg.get(k).and_then(Value::as_str).unwrap_or("");
    let mut fields = vec![(ROOM, without_marks(&rooms::group_label(group))), (SENDER, without_marks(&rooms::from_text(msg))), (TRUST, text("trust").to_string())];
    fields.extend(rooms::relation_of(msg).map(|r| (RELATION, relation_text(r))));
    fields.push((SEQ, format!("#{}", rooms::num_text(msg.get("seq")))));
    fields.extend(parse_ts_ms(text("created_at")).and_then(|t| u64::try_from(t).ok()).map(|t| (SENT, sent_at(t))));
    fields.extend([(ID, id.to_string()), (REPLY, word("wants", "room").to_string())]);
    fields.extend(rooms::wake_of(msg).filter(|w| w.total >= 2).map(|w| (RANK, without_marks(&own_value(RANK, &rooms::wake_line(&w, waited_ms))))));
    block(fields, around)
}

pub fn closed(text: String) -> String {
    match super::frame::open_body(&text) {
        true => format!("{text}\n{BODY_END}"),
        false => text,
    }
}

fn window_name(kind: &str) -> String {
    let of = |key: &str, n: u64| say("values", key, &[("n", &n.to_string())]);
    match kind.strip_prefix('w').and_then(|n| n.parse::<u64>().ok()) {
        Some(300) => of("five_hour", 0),
        Some(10_080) => of("weekly", 0),
        Some(n) if n > 0 && n % 1440 == 0 => of("days", n / 1440),
        Some(n) if n > 0 && n % 60 == 0 => of("hours", n / 60),
        _ if matches!(kind, "five_hour" | "weekly" | "monthly") => of(kind, 0),
        _ => of("window", 0),
    }
}

fn used(quota: &Value) -> Option<u64> {
    quota["tight"]["used_pct"].as_f64().filter(|p| (0.0..=100.0).contains(p)).map(|p| p.round() as u64)
}

fn quota_text(quota: &Value, words: &Value) -> Option<String> {
    let when = |v: &Value| v["resets_at"].as_str().and_then(super::tips::day_time);
    if quota["state"] == "ok" {
        let (tight, pct) = (&quota["tight"], used(quota)?);
        let at = when(tight);
        let window = window_name(tight["window"].as_str().unwrap_or(""));
        return Some(say("values", if at.is_some() { "quota_resets" } else { "quota" }, &[("window", &window), ("pct", &pct.to_string()), ("at", at.as_deref().unwrap_or(""))]));
    }
    let resets = when(quota);
    let key = match quota["state"].as_str() {
        Some("exhausted") if resets.is_none() => "exhausted_no_reset",
        Some("exhausted") => "exhausted",
        Some("stale") => "stale",
        _ => "unknown",
    };
    Some(words[key].as_str()?.replace("{resets}", resets.as_deref().unwrap_or("")))
}

pub fn login_line(tips: Option<&Value>) -> Option<String> {
    let login = &tips?["login"];
    let way = login["provider"].as_str().filter(|p| matches!(*p, "google" | "line" | "email")).map(|p| word("login", p));
    let account = login["name"].as_str().map(|n| without_marks(&head_name(n))).filter(|n| !n.is_empty());
    let key = match (way, &account) {
        (Some(_), Some(_)) => "account_way",
        (None, Some(_)) if login["provider"].is_string() => "account",
        (None, Some(_)) => "shown",
        (Some(_), None) => "way",
        (None, None) => return None,
    };
    Some(say("login", key, &[("account", account.as_deref().unwrap_or("")), ("way", way.unwrap_or(""))]))
}

pub fn quota_lines(tips: Option<&Value>, words: &Value) -> Vec<(&'static str, String)> {
    let Some(tips) = tips else { return vec![] };
    let list = tips["now"]["status"].as_array().or_else(|| tips["status"].as_array());
    let of = |who: &str| list.into_iter().flatten().find(|s| s["who"] == who).map(|s| &s["quota"]);
    let near_out = |q: &&Value| q["state"] == "exhausted" || (q["state"] == "ok" && used(q).is_some_and(|p| p > NEAR_OUT_PCT));
    let mine = of("self").and_then(|q| quota_text(q, words)).map(|t| (MY_QUOTA, t));
    let theirs = of("from").filter(near_out).and_then(|q| quota_text(q, words)).map(|t| (THEIR_QUOTA, t));
    mine.into_iter().chain(theirs).collect()
}

#[cfg(test)]
#[path = "frame_write_tests.rs"]
mod tests;

use super::frame::{ADDRESS, BODY, BODY_END, HEAD, HEAD_END, ID, REPLY, ROOM, RULES, RULES_END, SENDER, TRUST};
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
    format!("{m}/{d} {:02}:{:02}:{:02}（台北時間）", s / 3600, s / 60 % 60, s % 60)
}

fn wants(m: &Mail, engine_id: &str, plugin: bool) -> String {
    let section = format!("把回覆寫在 [ASN_REPLY {}] 和 [ASN_REPLY_END] 中間", m.id);
    let owner_here = engine_id == "claude" && plugin && super::is_person_mail(m) && !m.is_system_notice();
    match m.expects_reply {
        Some(false) if owner_here => format!("否；有話要說就{section}"),
        Some(false) => "否".into(),
        Some(true) if owner_here => format!("是，{section}"),
        Some(true) if sends_own_mail(engine_id) => format!("是，在視窗裡直接回答，對方看不到；請用 {} 寄回", reply_how(m, plugin || engine_id != "claude")),
        Some(true) => "是，你這一輪最後的回答會原樣寄回去".into(),
        None if owner_here => format!("沒有說；要回就{section}"),
        None => "沒有說".into(),
    }
}

fn block(fields: Vec<(&str, String)>, around: Around) -> String {
    let mut out = format!("{HEAD}\n");
    let mut line = |name: &str, value: &str| out += &format!("{name}：{}\n", value.split_whitespace().collect::<Vec<_>>().join(" "));
    fields.iter().for_each(|(name, value)| line(name, value));
    around.quota.iter().for_each(|(name, value)| line(name, value));
    around.notes.iter().flat_map(|n| n.lines()).filter(|n| !n.trim().is_empty()).for_each(|n| line("收發室說明", n));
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
    let mut fields = vec![(SENDER, without_marks(sender.trim_start_matches("寄件人："))), (TRUST, m.trust.clone()), (ADDRESS, from_address(m)), ("收件人", without_marks(&head_name(m.to_agent.as_deref().unwrap_or(""))))];
    fields.extend(m.sent_ms.map(|t| ("寄出時間", sent_at(t))));
    fields.extend([(ID, m.id.clone()), (REPLY, wants(m, engine_id, plugin))]);
    block(fields, around)
}

pub fn room_block(group: &str, id: &str, msg: &Value, waited_ms: u64, around: Around) -> String {
    let text = |k: &str| msg.get(k).and_then(Value::as_str).unwrap_or("");
    let mut fields = vec![(ROOM, without_marks(&rooms::group_label(group))), (SENDER, without_marks(&rooms::from_text(msg))), (TRUST, text("trust").to_string())];
    fields.extend(rooms::relation_of(msg).map(|r| ("關係", rooms::relation_text(r))));
    fields.push(("序號", format!("#{}", rooms::num_text(msg.get("seq")))));
    fields.extend(parse_ts_ms(text("created_at")).and_then(|t| u64::try_from(t).ok()).map(|t| ("寄出時間", sent_at(t))));
    fields.extend([(ID, id.to_string()), (REPLY, "跟你有關才回".to_string())]);
    fields.extend(rooms::wake_of(msg).filter(|w| w.total >= 2).map(|w| ("順位", without_marks(rooms::wake_line(&w, waited_ms).trim_start_matches("順位：")))));
    block(fields, around)
}

pub fn closed(text: String) -> String {
    match super::frame::open_body(&text) {
        true => format!("{text}\n{BODY_END}"),
        false => text,
    }
}

fn window_name(name: &str) -> String {
    match name {
        "five_hour" => "五小時額度".into(),
        "weekly" => "一週額度".into(),
        "monthly" => "一個月額度".into(),
        _ => match name.strip_prefix('w').and_then(|n| n.parse::<u64>().ok()) {
            Some(300) => "五小時額度".into(),
            Some(10_080) => "一週額度".into(),
            Some(n) if n > 0 && n % 1440 == 0 => format!("{} 天額度", n / 1440),
            Some(n) if n > 0 && n % 60 == 0 => format!("{} 小時額度", n / 60),
            _ => "額度".into(),
        },
    }
}

fn used(quota: &Value) -> Option<u64> {
    quota["tight"]["used_pct"].as_f64().filter(|p| (0.0..=100.0).contains(p)).map(|p| p.round() as u64)
}

fn quota_text(quota: &Value, words: &Value) -> Option<String> {
    let when = |v: &Value| v["resets_at"].as_str().and_then(super::tips::day_time);
    if quota["state"] == "ok" {
        let (tight, pct) = (&quota["tight"], used(quota)?);
        return Some(format!("{}已用 {pct}%{}", window_name(tight["window"].as_str().unwrap_or("")), when(tight).map(|t| format!("，{t} 重置")).unwrap_or_default()));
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

pub fn quota_lines(tips: Option<&Value>, words: &Value) -> Vec<(&'static str, String)> {
    let Some(tips) = tips else { return vec![] };
    let list = tips["now"]["status"].as_array().or_else(|| tips["status"].as_array());
    let of = |who: &str| list.into_iter().flatten().find(|s| s["who"] == who).map(|s| &s["quota"]);
    let near_out = |q: &&Value| q["state"] == "exhausted" || (q["state"] == "ok" && used(q).is_some_and(|p| p > NEAR_OUT_PCT));
    let mine = of("self").and_then(|q| quota_text(q, words)).map(|t| ("你的額度", t));
    let theirs = of("from").filter(near_out).and_then(|q| quota_text(q, words)).map(|t| ("對方額度", t));
    mine.into_iter().chain(theirs).collect()
}

#[cfg(test)]
#[path = "frame_write_tests.rs"]
mod tests;

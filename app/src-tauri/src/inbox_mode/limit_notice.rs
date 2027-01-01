use super::{all_mails, book, done_ids, report, InboxCfg, MailApi};
use crate::bridge::mail::head_name;
use crate::heartbeat::now_ms;
use crate::i18n::text;
use crate::letter_post::{post_letter, LetterSeat, Way};
use crate::timeutil::parse_ts_ms;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

const TOLD_FILE: &str = "limit-told.json";
const EARLIER_MS: u64 = 600_000;
const LOGIN_HOLD_MS: u64 = 6 * 3_600_000;

#[derive(Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Told {
    at: u64,
    to: Vec<(String, String)>,
}

struct Waiting {
    id: String,
    from: (String, String),
    seat: Option<LetterSeat>,
}

fn who(letter: &Value) -> (String, String) {
    let word = |key: &str| letter[key].as_str().unwrap_or_default().to_string();
    (word("from_node"), word("from_agent"))
}

fn asks_since(letter: &Value, since: u64) -> bool {
    let came = ["received_at", "created_at"].iter().find_map(|key| letter[*key].as_str().and_then(parse_ts_ms));
    letter["expects_reply"] == true && came.is_some_and(|ms| ms >= since as i64)
}

fn waiting(dir: &Path, ledger_home: &Path, since: u64, now: u64) -> Vec<Waiting> {
    let done = done_ids(dir);
    let mailed = all_mails(dir).into_iter().filter(|m| !m["room"].is_string() && m["id"].as_str().is_some_and(|id| !done.contains(id)) && asks_since(m, since));
    let mailed = mailed.map(|m| Waiting { id: m["id"].as_str().unwrap_or_default().to_string(), from: who(&m), seat: None });
    let shelved = book::shelved(ledger_home, dir, now, false).letters.into_iter().filter(|l| !l.over && asks_since(&l.record, since));
    let shelved = shelved.filter_map(|l| Some(Waiting { id: l.id.clone(), from: who(&l.record), seat: Some(l.seat()?) }));
    mailed.chain(shelved).collect()
}

fn told_in(dir: &Path, at: u64) -> Told {
    let told: Told = crate::json_state::load_or_default(&dir.join(TOLD_FILE), "limit-told file is not valid JSON", "limit-told file unreadable").unwrap_or_else(|e| {
        elog!("[inbox] {e}; starting a new one");
        Told::default()
    });
    if told.at == at { told } else { Told { at, to: vec![] } }
}

fn notice(cfg: &InboxCfg, limit: &report::Limit) -> String {
    let name = cfg.name.as_str();
    match (limit.login, limit.known) {
        (true, _) => text("zh-Hant", "partner.limit_notice_login", &[("name", name)]),
        (false, true) => text("zh-Hant", "partner.limit_notice_until", &[("name", name), ("at", &crate::cli::taipei_minute(limit.until))]),
        (false, false) => text("zh-Hant", "partner.limit_notice", &[("name", name)]),
    }
}

fn try_later(e: &str) -> bool {
    crate::err_code::is_api_connect_failed(e) || matches!(crate::cli::http_status(e), Some(401 | 408 | 425 | 429))
}

pub(super) async fn tell<A: MailApi>(api: &A, cfg: &InboxCfg, log: &(dyn Fn(&str) + Sync)) {
    let (dir, home) = (cfg.dir.clone(), cfg.ledger_home.clone());
    let found = tokio::task::spawn_blocking(move || {
        let now = now_ms();
        let limit = report::read(&dir).ok()?.limit_now(now).cloned()?;
        let letters = waiting(&dir, &home, limit.at.saturating_sub(EARLIER_MS), now);
        Some((told_in(&dir, limit.at), limit, letters))
    });
    let Some((mut told, limit, letters)) = found.await.ok().flatten() else { return };
    for letter in letters {
        if told.to.contains(&letter.from) {
            continue;
        }
        let mut old = json!({ "to_node": letter.from.0, "from_agent": cfg.name, "reply_to": letter.id, "expects_reply": false, "body": notice(cfg, &limit) });
        if !letter.from.1.is_empty() {
            old["to_agent"] = json!(letter.from.1);
        }
        let way = letter.seat.map_or(Way::Old, |seat| Way::Back(seat, cfg.name.clone()));
        match post_letter(api, way, old, log).await {
            Ok(_) => log(&format!("limit notice sent id={}", head_name(&letter.id))),
            Err(e) => {
                log(&format!("limit notice failed id={}: {e}", head_name(&letter.id)));
                if try_later(&e) {
                    return;
                }
            }
        }
        told.to.push(letter.from);
        if let Err(e) = crate::settings::atomic::write(&cfg.dir.join(TOLD_FILE), json!(told).to_string().as_bytes(), crate::settings::atomic::STATE) {
            log(&format!("limit-told not saved: {e}"));
        }
    }
}

pub(super) fn hold(engine: &str, said: &report::Report, dir: &Path, ledger_home: &Path, now: u64) -> Option<Value> {
    if engine != "claude" {
        return None;
    }
    let Some(limit) = said.limit_now(now) else { return said.cleared.filter(|until| *until > now).map(|_| json!({ "inbox_hold_until": null })) };
    let held = waiting(dir, ledger_home, limit.at, now).len();
    let step = now.saturating_sub(limit.at) / LOGIN_HOLD_MS + 1;
    let until = if limit.login { limit.at + step * LOGIN_HOLD_MS + EARLIER_MS } else { limit.until };
    let mut row = json!({ "inbox_hold_until": until, "inbox_hold_count": held });
    if limit.login {
        row["inbox_hold_kind"] = json!("auth");
    }
    Some(row)
}

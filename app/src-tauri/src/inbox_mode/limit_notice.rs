use super::{all_mails, book, done_ids, report, InboxCfg, MailApi};
use crate::bridge::mail::head_name;
use crate::bridge::notice_route;
use crate::bridge::rooms::room_uuid;
use crate::heartbeat::now_ms;
use crate::i18n::text;
use crate::letter_post::{post_letter, Way};
use crate::timeutil::parse_ts_ms;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const TOLD_FILE: &str = "limit-told.json";
const EARLIER_MS: u64 = 6 * 3_600_000;

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Told {
    at: u64,
    to: Vec<(String, String)>,
}

struct Waiting {
    id: String,
    from: (String, String),
    shelved: bool,
}

fn who(letter: &Value) -> (String, String) {
    let word = |key: &str| letter[key].as_str().unwrap_or_default().to_string();
    (word("from_node"), word("from_agent"))
}

fn from_group(letter: &Value) -> bool {
    letter.get("room_name").is_some()
}

fn asks_since(letter: &Value, since: u64) -> bool {
    let came = ["received_at", "created_at"].iter().find_map(|key| letter[*key].as_str().and_then(parse_ts_ms));
    letter["expects_reply"] == true && came.is_some_and(|ms| ms >= since as i64)
}

fn answered(dir: &Path, id: &str) -> bool {
    dir.parent().is_some_and(|work| work.join("replied").join(id).exists())
}

fn waiting(dir: &Path, ledger_home: &Path, since: u64, now: u64) -> Vec<Waiting> {
    let done = done_ids(dir);
    let mailed = all_mails(dir).into_iter().filter(|m| !from_group(m) && m["id"].as_str().is_some_and(|id| !done.contains(id) && !answered(dir, id)) && asks_since(m, since));
    let mailed = mailed.map(|m| Waiting { id: m["id"].as_str().unwrap_or_default().to_string(), from: who(&m), shelved: false });
    let shelved = book::shelved(ledger_home, dir, now, false).letters.into_iter().filter(|l| !l.over && !from_group(&l.record) && asks_since(&l.record, since));
    let shelved = shelved.map(|l| Waiting { from: who(&l.record), id: l.id, shelved: true });
    mailed.chain(shelved).collect()
}

fn told_file(dir: &Path) -> PathBuf {
    dir.join(TOLD_FILE)
}

fn told_in(dir: &Path, at: u64) -> Told {
    let told: Told = crate::json_state::load_or_default(&told_file(dir), "limit-told file is not valid JSON", "limit-told file unreadable").unwrap_or_else(|e| {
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

async fn tell_one<A: MailApi>(api: &A, cfg: &InboxCfg, limit: &report::Limit, letter: &Waiting, log: &(dyn Fn(&str) + Sync)) -> Result<Value, String> {
    let (body, (node, agent)) = (notice(cfg, limit), &letter.from);
    match api.call("bridge_notice", Some(notice_route::body(&letter.id, (node, agent), &body))).await {
        Err(e) if notice_route::falls_back(&e) => {
            let mut old = json!({ "to_node": node, "from_agent": cfg.name, "expects_reply": false, "body": body, "client_id": room_uuid(&letter.id, limit.at, "limit-notice") });
            if !agent.is_empty() {
                old["to_agent"] = json!(agent);
            }
            post_letter(api, if letter.shelved { Way::First(cfg.name.clone()) } else { Way::Old }, old, log).await
        }
        told => told,
    }
}

pub(super) async fn tell<A: MailApi>(api: &A, cfg: &InboxCfg, memo: &mut Told, log: &(dyn Fn(&str) + Sync)) {
    let (dir, home, known) = (cfg.dir.clone(), cfg.ledger_home.clone(), memo.clone());
    let found = tokio::task::spawn_blocking(move || {
        let now = now_ms();
        let limit = report::read(&dir).ok()?.limit_now(now).cloned()?;
        let letters = waiting(&dir, &home, limit.at.saturating_sub(EARLIER_MS), now);
        Some((if known.at == limit.at { known } else { told_in(&dir, limit.at) }, limit, letters))
    });
    let Some((told, limit, letters)) = found.await.ok().flatten() else { return };
    *memo = told;
    for letter in letters {
        if memo.to.contains(&letter.from) {
            continue;
        }
        match tell_one(api, cfg, &limit, &letter, log).await {
            Ok(_) => log(&format!("limit notice sent id={}", head_name(&letter.id))),
            Err(e) => {
                log(&format!("limit notice failed id={}: {e}", head_name(&letter.id)));
                if crate::relay::is_transient_api_err(&e) || crate::cli::http_status(&e) == Some(401) {
                    return;
                }
            }
        }
        memo.to.push(letter.from);
        if let Err(e) = crate::settings::atomic::write(&told_file(&cfg.dir), json!(memo).to_string().as_bytes(), crate::settings::atomic::STATE) {
            log(&format!("limit-told not saved: {e}"));
        }
    }
}

pub(super) fn hold(engine: &str, said: &report::Report, dir: &Path, ledger_home: &Path, now: u64) -> Option<Value> {
    if engine != "claude" {
        return None;
    }
    let Some(limit) = said.limit_now(now) else { return said.cleared.filter(|until| *until > now).map(|_| json!({ "inbox_hold_until": null })) };
    let held = waiting(dir, ledger_home, limit.at.saturating_sub(EARLIER_MS), now).len();
    let mut row = json!({ "inbox_hold_until": limit.held_until(now), "inbox_hold_count": held });
    if limit.login {
        row["inbox_hold_kind"] = json!("auth");
    }
    Some(row)
}

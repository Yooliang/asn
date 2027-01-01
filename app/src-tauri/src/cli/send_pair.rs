use super::caller::{http_status, partner_for_reading, Caller};
use super::env::Env;
use super::{Fail, R};
use crate::attach::is_uuid;
use crate::i18n;
use crate::ledger_desk::ledger_letters_in;
use crate::ledger_files::Ledger;
use crate::relay::{is_person_alias, Relay};
use serde_json::{json, Value};

const LANG: &str = "zh-Hant";
const LOOK_BACK: u64 = 200;

#[derive(Debug, Clone, PartialEq)]
pub(super) enum Said {
    Seq(u64),
    Id(String),
}

pub(super) fn said(given: &str) -> R<Said> {
    let given = given.trim();
    if is_uuid(given) {
        return Ok(Said::Id(given.to_ascii_lowercase()));
    }
    let digits = given.strip_prefix('#').unwrap_or(given);
    let seq = digits.parse::<u64>().ok().filter(|n| *n > 0 && digits.len() <= 15 && digits.bytes().all(|b| b.is_ascii_digit()));
    seq.map(Said::Seq).ok_or_else(|| Fail::new(1, i18n::text(LANG, "send.pair_bad_ref", &[])))
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Origin {
    pub(super) seq: u64,
    pub(super) id: String,
}

impl Origin {
    fn of(seq: &Value, msg: &Value) -> Option<Origin> {
        Some(Origin { seq: seq.as_u64()?, id: msg["legacy_id"].as_str()?.to_string() })
    }

    fn is(&self, said: &Said) -> bool {
        match said {
            Said::Seq(n) => self.seq == *n,
            Said::Id(id) => self.id.eq_ignore_ascii_case(id),
        }
    }
}

pub(super) struct Talk {
    room: String,
    letters: Vec<Value>,
    pub(super) unread: bool,
}

impl Talk {
    pub(super) fn kept(env: &Env, node: &str, me: &Caller, room: &str, now: u64) -> Talk {
        let member = super::ledger_cmd::member_of(node, me, partner_for_reading(env, me).as_ref());
        let got = ledger_letters_in(&Ledger::at(&env.person_home("ledger")), room, now as i64, true);
        if let Some(why) = got["error"].as_str() {
            elog!("asn-cli send: ledger room={room} not readable, asking the server instead: {why}");
        }
        let mine = |l: &&Value| l["member"] == member.as_str();
        Talk { room: room.to_string(), letters: got["letters"].as_array().into_iter().flatten().filter(mine).cloned().collect(), unread: got["error"].is_string() }
    }

    pub(super) async fn find(&self, rl: &Relay, me: &Caller, said: &Said) -> R<Origin> {
        if let Some(o) = self.letters.iter().filter_map(|l| Origin::of(&l["seq"], &l["msg"])).find(|o| o.is(said)) {
            return Ok(o);
        }
        let mut ask = json!({ "room": self.room, "from_agent": me.name, "mark": false });
        match said {
            Said::Seq(n) => (ask["since"], ask["limit"]) = (json!(n - 1), json!(1)),
            Said::Id(_) => (ask["tail"], ask["limit"]) = (json!(true), json!(LOOK_BACK)),
        }
        let got = rl.api("room_read", Some(ask)).await.map_err(|e| if gone(&e) { refused(e) } else { not_sent(super::caller::backend_and(e, &i18n::text(LANG, "send.pair_not_checked", &[]))) })?;
        let found = got["messages"].as_array().into_iter().flatten().filter_map(|m| Origin::of(&m["seq"], m)).find(|o| o.is(said));
        found.ok_or_else(|| Fail::new(NOT_SENT, i18n::text(LANG, "send.pair_no_letter", &[])))
    }

    pub(super) fn senders(&self) -> std::collections::BTreeSet<(&str, &str)> {
        let from = self.letters.iter().map(|l| &l["own"]["letter"]);
        from.filter_map(|w| Some((w["from_node"].as_str()?, w["from_agent"].as_str().unwrap_or("")))).map(|(node, agent)| if is_person_alias(agent) { (agent, "") } else { (node, agent) }).collect()
    }
}

fn gone(e: &str) -> bool {
    matches!(http_status(e), Some(403 | 404)) && (e.contains("not_member") || e.contains("not_found"))
}

pub(super) fn refused(e: String) -> Fail {
    if gone(&e) {
        return Fail::new(NOT_SENT, i18n::text(LANG, "send.pair_not_member", &[]));
    }
    not_sent(super::caller::backend(e))
}

const NOT_SENT: i32 = 3;

fn not_sent(why: Fail) -> Fail {
    Fail::new(NOT_SENT, why.msg)
}

pub(super) fn turned_down(e: &str) -> bool {
    matches!(http_status(e), Some(400..=407 | 409..=428 | 430..=499))
}

pub(super) fn next_time(env: &Env, sent: &Value) -> Vec<String> {
    let room = sent.get("room").and_then(Value::as_str).filter(|r| crate::relay::valid_pair_room(r));
    let retiring = sent.get("retire_note").and_then(Value::as_str).map(|t| t.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|t| !t.is_empty());
    room.map(|room| crate::i18n::text("zh-Hant", "send.use_room_next", &[("room", room), ("cmd", &env.prefix("send").unwrap_or_else(|| "asn send".into()))])).into_iter().chain(retiring).collect()
}

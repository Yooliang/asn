use super::caller::{http_status, partner_for_reading, Caller};
use super::env::Env;
use super::{Fail, R};
use crate::attach::is_uuid;
use crate::i18n;
use crate::ledger_desk::ledger_letters_in;
use crate::ledger_files::Ledger;
use crate::relay::Relay;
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
}

impl Talk {
    pub(super) fn kept(env: &Env, node: &str, me: &Caller, room: &str, now: u64) -> Talk {
        let member = super::ledger_cmd::member_of(node, me, partner_for_reading(env, me).as_ref());
        let got = ledger_letters_in(&Ledger::at(&env.person_home("ledger")), room, now as i64, true);
        if let Some(why) = got["error"].as_str() {
            elog!("asn-cli send: ledger room={room} not readable, asking the server instead: {why}");
        }
        let mine = |l: &&Value| l["member"] == member.as_str();
        Talk { room: room.to_string(), letters: got["letters"].as_array().into_iter().flatten().filter(mine).cloned().collect() }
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
        let got = rl.api("room_read", Some(ask)).await.map_err(refused)?;
        let found = got["messages"].as_array().into_iter().flatten().filter_map(|m| Origin::of(&m["seq"], m)).find(|o| o.is(said));
        found.ok_or_else(|| Fail::new(3, i18n::text(LANG, "send.pair_no_letter", &[])))
    }

    pub(super) fn sender(&self) -> Option<(&str, &str)> {
        let from = &self.letters.last()?["own"]["letter"];
        Some((from["from_node"].as_str()?, from["from_agent"].as_str().unwrap_or("")))
    }
}

pub(super) fn refused(e: String) -> Fail {
    match http_status(&e) {
        Some(403 | 404) if e.contains("not_member") || e.contains("not_found") => Fail::new(3, i18n::text(LANG, "send.pair_not_member", &[])),
        _ => super::caller::backend(e),
    }
}

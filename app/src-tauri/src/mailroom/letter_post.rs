use crate::bridge::engines::acp_approvals::OWNER_NODE;
use crate::bridge::mail::head_name;
use crate::cli::http_status;
use crate::inbox_mode::MailApi;
use crate::ledger_rooms::Say;
use crate::relay::{new_client_id, valid_pair_room};
use serde_json::{json, Value};

const SAME: [&str; 4] = ["body", "client_id", "expects_reply", "attachment_ids"];

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LetterSeat {
    pub(crate) room: String,
    pub(crate) seq: u64,
    pub(crate) from: (String, String),
}

impl LetterSeat {
    pub(crate) fn of(raw: &Value) -> Option<LetterSeat> {
        let (room, seq) = (raw["room"].as_str()?, raw["seq"].as_u64()?);
        let from = (raw["from_node"].as_str().unwrap_or_default().to_string(), raw["from_agent"].as_str().unwrap_or_default().to_string());
        (valid_pair_room(room) && seq > 0).then(|| LetterSeat { room: room.into(), seq, from })
    }

    pub(crate) fn came_from(&self, (node, window): (&str, &str)) -> bool {
        let plain = |(n, w): (&str, &str)| (head_name(n).to_ascii_lowercase(), head_name(w));
        plain((node, window)) == plain((&self.from.0, &self.from.1))
    }
}

pub(crate) enum Way {
    Back(LetterSeat, String),
    First(String),
    Room(String, Option<u64>, String),
    Old,
}

fn refused(e: &str) -> bool {
    matches!(http_status(e), Some(403 | 404)) || e.contains("bad_agent")
}

fn peer_of(old: &Value) -> Value {
    match (&old["to_node"], old["to_agent"].as_str().filter(|a| !a.is_empty())) {
        (node, None) if node == OWNER_NODE => json!({ "person": true }),
        (node, None) => json!({ "node": node }),
        (node, Some(agent)) => json!({ "node": node, "agent": agent }),
    }
}

fn said_by(mut b: Value, speaker: &str) -> Value {
    if !speaker.is_empty() {
        b["from_agent"] = json!(speaker);
    }
    b
}

async fn in_room<A: MailApi>(api: &A, way: Way, old: &Value) -> Result<Option<Value>, (bool, String)> {
    let (room, seq, speaker) = match way {
        Way::Old => return Ok(None),
        Way::Back(seat, speaker) => (seat.room, Some(seat.seq), speaker),
        Way::Room(room, seq, speaker) => (room, seq, speaker),
        Way::First(speaker) => {
            let opened = api.call("pair_open", Some(said_by(peer_of(old), &speaker))).await.map_err(|e| (true, e))?;
            let room = opened["room"].as_str().filter(|r| valid_pair_room(r)).ok_or_else(|| (true, "pair_open gave no room".to_string()))?;
            (room.to_string(), None, speaker)
        }
    };
    let mut b = said_by(json!({ "room": room }), &speaker);
    for key in SAME.iter().filter(|k| !old[**k].is_null()) {
        b[*key] = old[*key].clone();
    }
    if let Some(seq) = seq {
        b["reply_to"] = json!(seq);
    }
    api.call("room_post", Some(b)).await.map(Some).map_err(|e| (refused(&e), e))
}

pub(crate) async fn post_letter<A: MailApi>(api: &A, way: Way, mut old: Value, log: Say<'_>) -> Result<Value, String> {
    if !old["client_id"].is_string() {
        old["client_id"] = json!(new_client_id());
    }
    match in_room(api, way, &old).await {
        Ok(Some(sent)) => return Ok(sent),
        Ok(None) => {}
        Err((true, e)) if old["to_node"].is_string() => log(&format!("letter client_id={} not put in a room, sent the old way: {e}", old["client_id"].as_str().unwrap_or_default())),
        Err((_, e)) => return Err(e),
    }
    api.call("send", Some(old)).await
}

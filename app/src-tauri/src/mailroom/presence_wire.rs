use serde_json::{json, Map, Value};
use std::collections::HashMap;

pub(crate) type Roster = HashMap<String, Value>;

pub(crate) const TOPIC_PREFIX: &str = "asn-pres-";

#[cfg(test)]
pub(crate) fn topic_of(tenant: &str) -> String {
    format!("{TOPIC_PREFIX}{tenant}")
}

pub(crate) fn join_config(key: &str) -> Value {
    json!({"broadcast": {"self": false, "ack": false}, "presence": {"key": key}, "postgres_changes": [], "private": true})
}

pub(crate) fn join_msg(topic: &str, key: &str, token: &str, r: u64) -> String {
    crate::bell::join_frame(topic, r, join_config(key), Some(token))
}

fn frame(topic: &str, event: &str, payload: Value, r: u64) -> String {
    json!({"topic": format!("realtime:{topic}"), "event": event, "payload": payload, "ref": r.to_string(), "join_ref": "1"}).to_string()
}

pub(crate) fn token_msg(topic: &str, token: &str, r: u64) -> String {
    frame(topic, "access_token", json!({"access_token": token}), r)
}

pub(crate) fn track_msg(topic: &str, state: &Value, r: u64) -> String {
    frame(topic, "presence", json!({"type": "presence", "event": "track", "payload": state}), r)
}

pub(crate) fn untrack_msg(topic: &str, r: u64) -> String {
    frame(topic, "presence", json!({"type": "presence", "event": "untrack"}), r)
}

#[derive(Debug, PartialEq)]
pub(crate) enum Incoming {
    JoinReply { ok: bool, reason: String },
    State(Value),
    Diff(Value),
    Down,
    Other,
}

fn reason_of(payload: &Value) -> String {
    let r = &payload["response"];
    for v in [&r["reason"], &r["message"], &payload["reason"]] {
        if let Some(s) = v.as_str().filter(|s| !s.trim().is_empty()) {
            return s.to_string();
        }
    }
    match r {
        Value::Null => String::new(),
        Value::Object(o) if o.is_empty() => String::new(),
        other => other.to_string(),
    }
}

pub(crate) fn parse_incoming(text: &str, topic: &str, join_ref: u64) -> Incoming {
    let Ok(m) = serde_json::from_str::<Value>(text) else { return Incoming::Other };
    let full = format!("realtime:{topic}");
    let mine = m["topic"].is_null() || m["topic"] == full.as_str();
    match m.get("event").and_then(Value::as_str) {
        Some("phx_reply") if m["topic"] == full.as_str() && m["ref"].as_str().and_then(|r| r.parse::<u64>().ok()) == Some(join_ref) => {
            Incoming::JoinReply { ok: m["payload"]["status"] == "ok", reason: reason_of(&m["payload"]) }
        }
        Some("presence_state") if mine => Incoming::State(m["payload"].clone()),
        Some("presence_diff") if mine => Incoming::Diff(m["payload"].clone()),
        Some("phx_error" | "phx_close") if mine => Incoming::Down,
        _ => Incoming::Other,
    }
}

type Metas = Vec<(String, Value)>;

fn metas_of(entry: &Value) -> Metas {
    let Some(list) = entry["metas"].as_array() else { return Vec::new() };
    list.iter()
        .map(|m| {
            let phx_ref = m["phx_ref"].as_str().unwrap_or_default().to_string();
            let mut body = m.as_object().cloned().unwrap_or_default();
            body.remove("phx_ref");
            body.remove("phx_ref_prev");
            (phx_ref, Value::Object(body))
        })
        .collect()
}

#[derive(Default)]
pub(crate) struct Book {
    keys: HashMap<String, Metas>,
}

impl Book {
    pub(crate) fn apply_state(&mut self, state: &Value) {
        self.keys.clear();
        let empty = Map::new();
        for (key, entry) in state.as_object().unwrap_or(&empty) {
            let metas = metas_of(entry);
            if !metas.is_empty() {
                self.keys.insert(key.clone(), metas);
            }
        }
    }

    pub(crate) fn apply_diff(&mut self, diff: &Value) {
        let empty = Map::new();
        for (key, entry) in diff["leaves"].as_object().unwrap_or(&empty) {
            let gone: Vec<String> = metas_of(entry).into_iter().map(|(r, _)| r).collect();
            if let Some(list) = self.keys.get_mut(key) {
                list.retain(|(r, _)| !gone.contains(r));
                if list.is_empty() {
                    self.keys.remove(key);
                }
            }
        }
        for (key, entry) in diff["joins"].as_object().unwrap_or(&empty) {
            let list = self.keys.entry(key.clone()).or_default();
            for (r, body) in metas_of(entry) {
                list.retain(|(old, _)| *old != r);
                list.push((r, body));
            }
        }
    }

    pub(crate) fn clear(&mut self) {
        self.keys.clear();
    }

    pub(crate) fn roster(&self) -> Roster {
        self.keys.iter().filter_map(|(k, v)| v.last().map(|(_, body)| (k.clone(), body.clone()))).collect()
    }
}

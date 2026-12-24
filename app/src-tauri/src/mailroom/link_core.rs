use serde_json::{json, Value};
use std::collections::BTreeMap;

pub(crate) const LINK_VERSION: i64 = 1;
pub(crate) const LINK_CLOSE_REPLACED: i64 = 4409;

#[derive(Clone, Copy)]
pub(crate) struct LinkConfig {
    pub timeout_ms: i64,
    pub ping_ms: i64,
    pub ping_misses: i64,
    pub connect_fails: i64,
    pub backoff_ms: i64,
    pub backoff_max_ms: i64,
    pub replaced_ms: i64,
    pub cursor: i64,
}

impl Default for LinkConfig {
    fn default() -> Self {
        LinkConfig { timeout_ms: 8000, ping_ms: 30000, ping_misses: 2, connect_fails: 3, backoff_ms: 1000, backoff_max_ms: 30000, replaced_ms: 600000, cursor: 0 }
    }
}

impl LinkConfig {
    #[cfg(test)]
    pub(crate) fn from_json(value: &Value) -> LinkConfig {
        let mut cfg = LinkConfig::default();
        let pick = |key: &str, slot: &mut i64| {
            if let Some(n) = value.get(key).and_then(Value::as_i64) {
                *slot = n;
            }
        };
        pick("timeoutMs", &mut cfg.timeout_ms);
        pick("pingMs", &mut cfg.ping_ms);
        pick("pingMisses", &mut cfg.ping_misses);
        pick("connectFails", &mut cfg.connect_fails);
        pick("backoffMs", &mut cfg.backoff_ms);
        pick("backoffMaxMs", &mut cfg.backoff_max_ms);
        pick("replacedMs", &mut cfg.replaced_ms);
        pick("cursor", &mut cfg.cursor);
        cfg
    }
}

struct Pending {
    action: String,
    body: Value,
    retry: bool,
    retried: bool,
    deadline: i64,
}

pub(crate) struct LinkCore {
    cfg: LinkConfig,
    phase: &'static str,
    fallback: bool,
    cursor: i64,
    fails: i64,
    misses: i64,
    ping_outstanding: bool,
    resyncing: bool,
    next_ping_at: Option<i64>,
    reconnect_at: Option<i64>,
    pending: BTreeMap<String, Pending>,
}

impl LinkCore {
    pub(crate) fn new(cfg: LinkConfig) -> LinkCore {
        LinkCore { cfg, phase: "stopped", fallback: false, cursor: cfg.cursor, fails: 0, misses: 0, ping_outstanding: false, resyncing: false, next_ping_at: None, reconnect_at: None, pending: BTreeMap::new() }
    }

    pub(crate) fn state(&self) -> &'static str {
        match self.phase {
            "stopped" => "stopped",
            "connected" => "connected",
            _ if self.fallback => "fallback",
            _ => "connecting",
        }
    }

    pub(crate) fn snapshot(&self) -> Value {
        let mut wakes: Vec<i64> = Vec::new();
        if self.phase == "waiting" {
            if let Some(at) = self.reconnect_at {
                wakes.push(at);
            }
        }
        if self.phase == "connected" {
            if let Some(at) = self.next_ping_at {
                wakes.push(at);
            }
        }
        wakes.extend(self.pending.values().map(|p| p.deadline));
        json!({
            "state": self.state(),
            "cursor": self.cursor,
            "resyncing": self.resyncing,
            "pending": self.pending.keys().collect::<Vec<_>>(),
            "fails": self.fails,
            "misses": self.misses,
            "wakeAt": wakes.iter().min().copied(),
        })
    }

    fn drain_pending(&mut self, reason: &str) -> Vec<Value> {
        let pending = std::mem::take(&mut self.pending);
        pending
            .into_iter()
            .map(|(id, p)| {
                if reason == "closed" && p.retry {
                    json!({"t": "https", "id": id, "a": p.action, "b": p.body})
                } else {
                    json!({"t": "fail", "id": id, "reason": reason})
                }
            })
            .collect()
    }

    fn drop_connection(&mut self, now: i64, reason: &str) -> Vec<Value> {
        self.phase = "waiting";
        self.fails += 1;
        let delay = if reason == "replaced" {
            self.cfg.replaced_ms
        } else {
            (self.cfg.backoff_ms * 2_i64.pow((self.fails - 1).clamp(0, 10) as u32)).min(self.cfg.backoff_max_ms)
        };
        self.reconnect_at = Some(now + delay);
        self.next_ping_at = None;
        self.ping_outstanding = false;
        self.resyncing = false;
        let mut out = Vec::new();
        if reason != "connect" || self.fails >= self.cfg.connect_fails {
            self.fallback = true;
            out.push(json!({"t": "fallback", "reason": reason}));
        }
        out.push(json!({"t": "schedule-reconnect", "at": self.reconnect_at}));
        out.extend(self.drain_pending("closed"));
        out
    }

    fn on_frame(&mut self, now: i64, frame: &Value) -> Vec<Value> {
        if self.phase != "connected" || !frame.is_object() {
            return Vec::new();
        }
        match frame.get("v") {
            Some(v) if v.as_i64() != Some(LINK_VERSION) => {
                let mut out = vec![json!({"t": "close"})];
                out.extend(self.drop_connection(now, "version"));
                return out;
            }
            None => return vec![json!({"t": "bell"})],
            _ => {}
        }
        match frame.get("t").and_then(Value::as_str) {
            Some("pong") => {
                self.ping_outstanding = false;
                self.misses = 0;
                Vec::new()
            }
            Some("ping") => vec![json!({"t": "send", "frame": {"v": LINK_VERSION, "t": "pong"}})],
            Some("fallback") => {
                let mut out = vec![json!({"t": "close"})];
                out.extend(self.drop_connection(now, "server"));
                out
            }
            Some("replaced") => {
                let mut out = vec![json!({"t": "close"})];
                out.extend(self.drop_connection(now, "replaced"));
                out
            }
            Some("res") => {
                let id = frame.get("id").and_then(Value::as_str).unwrap_or_default();
                if self.pending.remove(id).is_none() {
                    return Vec::new();
                }
                let mut out = json!({"t": "resolve", "id": id, "ok": frame.get("ok").and_then(Value::as_bool) == Some(true)});
                if let Some(b) = frame.get("b") {
                    out["b"] = b.clone();
                }
                if let Some(err) = frame.get("err") {
                    out["err"] = err.clone();
                }
                vec![out]
            }
            Some("msg") | Some("cmd") => {
                let seq = frame.get("seq").and_then(Value::as_i64);
                match seq {
                    Some(seq) if seq >= 1 && seq <= self.cursor => Vec::new(),
                    Some(seq) if seq == self.cursor + 1 => {
                        self.cursor = seq;
                        self.resyncing = false;
                        vec![json!({"t": "deliver", "seq": seq, "frame": frame})]
                    }
                    Some(seq) if seq > self.cursor + 1 => {
                        if self.resyncing {
                            Vec::new()
                        } else {
                            self.resyncing = true;
                            vec![json!({"t": "send", "frame": {"v": LINK_VERSION, "t": "resume", "cursor": self.cursor}}), json!({"t": "resync", "cursor": self.cursor})]
                        }
                    }
                    _ => vec![json!({"t": "bell"})],
                }
            }
            _ => vec![json!({"t": "bell"})],
        }
    }

    fn on_tick(&mut self, now: i64) -> Vec<Value> {
        if self.phase == "waiting" && self.reconnect_at.is_some_and(|at| now >= at) {
            self.phase = "connecting";
            self.reconnect_at = None;
            return vec![json!({"t": "connect"})];
        }
        if self.phase != "connected" {
            return Vec::new();
        }
        let mut out = Vec::new();
        let ids: Vec<String> = self.pending.keys().cloned().collect();
        for id in ids {
            let Some(p) = self.pending.get_mut(&id) else { continue };
            if now < p.deadline {
                continue;
            }
            if p.retry && !p.retried {
                p.retried = true;
                p.deadline = now + self.cfg.timeout_ms;
                out.push(json!({"t": "send", "frame": {"v": LINK_VERSION, "t": "req", "id": id, "a": p.action, "b": p.body}}));
            } else {
                let p = self.pending.remove(&id).expect("pending checked above");
                out.push(if p.retry {
                    json!({"t": "https", "id": id, "a": p.action, "b": p.body})
                } else {
                    json!({"t": "fail", "id": id, "reason": "timeout"})
                });
            }
        }
        if self.next_ping_at.is_some_and(|at| now >= at) {
            if self.ping_outstanding {
                self.misses += 1;
            }
            if self.misses >= self.cfg.ping_misses {
                out.push(json!({"t": "close"}));
                out.extend(self.drop_connection(now, "heartbeat"));
                return out;
            }
            self.ping_outstanding = true;
            self.next_ping_at = Some(now + self.cfg.ping_ms);
            out.push(json!({"t": "send", "frame": {"v": LINK_VERSION, "t": "ping"}}));
        }
        out
    }

    pub(crate) fn handle(&mut self, event: &Value) -> Vec<Value> {
        let now = event.get("now").and_then(Value::as_i64).unwrap_or(0);
        match event.get("t").and_then(Value::as_str) {
            Some("start") => {
                if self.phase != "stopped" {
                    return Vec::new();
                }
                self.phase = "connecting";
                self.fallback = false;
                self.fails = 0;
                self.misses = 0;
                vec![json!({"t": "connect"})]
            }
            Some("stop") => {
                if self.phase == "stopped" {
                    return Vec::new();
                }
                self.phase = "stopped";
                self.fallback = false;
                self.reconnect_at = None;
                self.next_ping_at = None;
                self.ping_outstanding = false;
                self.resyncing = false;
                let mut out = vec![json!({"t": "close"})];
                out.extend(self.drain_pending("stopped"));
                out
            }
            Some("opened") => {
                if self.phase != "connecting" {
                    return Vec::new();
                }
                self.phase = "connected";
                self.fallback = false;
                self.fails = 0;
                self.misses = 0;
                self.ping_outstanding = false;
                self.resyncing = false;
                self.next_ping_at = Some(now + self.cfg.ping_ms);
                vec![json!({"t": "send", "frame": {"v": LINK_VERSION, "t": "resume", "cursor": self.cursor}})]
            }
            Some("closed") => {
                if self.phase == "stopped" || self.phase == "waiting" {
                    return Vec::new();
                }
                let replaced = event.get("code").and_then(Value::as_i64) == Some(LINK_CLOSE_REPLACED);
                self.drop_connection(now, if replaced { "replaced" } else { "connect" })
            }
            Some("request") => {
                let id = event.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
                let action = event.get("action").and_then(Value::as_str).unwrap_or_default().to_string();
                let body = event.get("body").cloned().unwrap_or(Value::Null);
                if self.phase == "stopped" {
                    return vec![json!({"t": "fail", "id": id, "reason": "stopped"})];
                }
                if self.phase != "connected" {
                    return vec![json!({"t": "https", "id": id, "a": action, "b": body})];
                }
                if self.pending.contains_key(&id) {
                    return vec![json!({"t": "fail", "id": id, "reason": "duplicate"})];
                }
                self.pending.insert(id.clone(), Pending { action: action.clone(), body: body.clone(), retry: event.get("retry").and_then(Value::as_bool) == Some(true), retried: false, deadline: now + self.cfg.timeout_ms });
                vec![json!({"t": "send", "frame": {"v": LINK_VERSION, "t": "req", "id": id, "a": action, "b": body}})]
            }
            Some("resynced") => {
                if let Some(at) = event.get("cursor").and_then(Value::as_i64) {
                    if at > self.cursor {
                        self.cursor = at;
                    }
                }
                self.resyncing = false;
                Vec::new()
            }
            Some("deliver-failed") => {
                if self.cursor >= 1 && event.get("seq").and_then(Value::as_i64) == Some(self.cursor) {
                    self.cursor -= 1;
                }
                if self.resyncing {
                    Vec::new()
                } else {
                    self.resyncing = true;
                    vec![json!({"t": "send", "frame": {"v": LINK_VERSION, "t": "resume", "cursor": self.cursor}}), json!({"t": "resync", "cursor": self.cursor})]
                }
            }
            Some("frame") => self.on_frame(now, event.get("frame").unwrap_or(&Value::Null)),
            Some("tick") => self.on_tick(now),
            _ => Vec::new(),
        }
    }
}

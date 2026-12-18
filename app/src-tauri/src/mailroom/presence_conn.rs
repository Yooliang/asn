use crate::presence_wire::{self as wire, Book, Incoming, Roster};
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::future::Future;
use std::pin::Pin;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

pub(crate) struct Credential {
    pub(crate) token: String,
    pub(crate) topic: String,
}

pub(crate) trait CertSource {
    fn current(&mut self) -> Option<Credential>;
}

pub(crate) enum Command {
    Track(Value),
    Untrack,
    Token(String),
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub(crate) enum Ended {
    RefusedTooMany,
    CommandsClosed,
}

#[derive(Debug, PartialEq)]
pub(crate) enum Event {
    Joined,
    Roster(Roster),
    Refused(String),
    Down,
    Ended(Ended),
}

#[derive(Clone, Copy)]
pub(crate) struct Pace {
    pub(crate) retry_base_ms: u64,
    pub(crate) retry_max_ms: u64,
    pub(crate) refused_base_ms: u64,
    pub(crate) refused_max_ms: u64,
    pub(crate) refused_limit: u32,
    pub(crate) heartbeat_ms: u64,
}

impl Default for Pace {
    fn default() -> Self {
        Pace { retry_base_ms: 1_000, retry_max_ms: 30_000, refused_base_ms: 30_000, refused_max_ms: 1_800_000, refused_limit: 5, heartbeat_ms: 25_000 }
    }
}

enum Outcome {
    Stopped,
    Closed,
    ConnectFailed,
    Dropped { joined: bool },
    Refused(String),
}

struct Session<'a, F: FnMut(Event)> {
    entry: &'static crate::relay::Entry,
    url: &'a str,
    key: &'a str,
    pace: Pace,
    cmds: &'a mut mpsc::Receiver<Command>,
    tracked: &'a mut Option<Value>,
    book: &'a mut Book,
    on_event: &'a mut F,
}

async fn send_text<S>(ws: &mut S, text: String) -> bool
where
    S: futures_util::Sink<Message> + Unpin,
{
    ws.send(Message::text(text)).await.is_ok()
}

impl<F: FnMut(Event)> Session<'_, F> {
    async fn run<S: Future<Output = ()>>(&mut self, cred: Credential, stop: &mut Pin<&mut S>) -> Outcome {
        let target = self.entry.swap_host(self.url);
        let connect = tokio::select! {
            c = tokio_tungstenite::connect_async(target.as_str()) => c,
            _ = stop.as_mut() => return Outcome::Stopped,
        };
        let Ok((mut ws, _)) = connect else {
            self.entry.ws_failed(self.url);
            return Outcome::ConnectFailed;
        };
        let topic = cred.topic;
        let mut r = 1u64;
        let mut joined = false;
        self.book.clear();
        if !send_text(&mut ws, wire::join_msg(&topic, self.key, &cred.token, r)).await {
            return Outcome::Dropped { joined: false };
        }
        let mut hb = tokio::time::interval(Duration::from_millis(self.pace.heartbeat_ms));
        hb.tick().await;
        loop {
            tokio::select! {
                _ = stop.as_mut() => { ws.close(None).await.ok(); return Outcome::Stopped }
                _ = hb.tick() => {
                    r += 1;
                    if !send_text(&mut ws, crate::bell::heartbeat_msg(r)).await { return Outcome::Dropped { joined } }
                }
                cmd = self.cmds.recv() => {
                    let Some(cmd) = cmd else { ws.close(None).await.ok(); return Outcome::Closed };
                    r += 1;
                    let text = match cmd {
                        Command::Track(v) => { *self.tracked = Some(v.clone()); joined.then(|| wire::track_msg(&topic, &v, r)) }
                        Command::Untrack => { *self.tracked = None; joined.then(|| wire::untrack_msg(&topic, r)) }
                        Command::Token(t) => Some(wire::token_msg(&topic, &t, r)),
                    };
                    if let Some(text) = text {
                        if !send_text(&mut ws, text).await { return Outcome::Dropped { joined } }
                    }
                }
                msg = ws.next() => match msg {
                    Some(Ok(Message::Text(t))) => match wire::parse_incoming(t.as_str(), &topic, 1) {
                        Incoming::JoinReply { ok: true, .. } => {
                            joined = true;
                            (self.on_event)(Event::Joined);
                            if let Some(v) = self.tracked.clone() {
                                r += 1;
                                if !send_text(&mut ws, wire::track_msg(&topic, &v, r)).await { return Outcome::Dropped { joined } }
                            }
                        }
                        Incoming::JoinReply { ok: false, reason } => { ws.close(None).await.ok(); return Outcome::Refused(reason) }
                        Incoming::State(v) => { self.book.apply_state(&v); (self.on_event)(Event::Roster(self.book.roster())) }
                        Incoming::Diff(v) => { self.book.apply_diff(&v); (self.on_event)(Event::Roster(self.book.roster())) }
                        Incoming::Down => return Outcome::Dropped { joined },
                        Incoming::Other => {}
                    },
                    Some(Ok(_)) => {}
                    _ => return Outcome::Dropped { joined },
                }
            }
        }
    }
}

async fn pause<S: Future<Output = ()>>(ms: u64, cmds: &mut mpsc::Receiver<Command>, tracked: &mut Option<Value>, stop: &mut Pin<&mut S>) -> Option<bool> {
    let sleep = tokio::time::sleep(Duration::from_millis(ms));
    tokio::pin!(sleep);
    loop {
        tokio::select! {
            _ = &mut sleep => return Some(true),
            _ = stop.as_mut() => return None,
            cmd = cmds.recv() => match cmd {
                None => return Some(false),
                Some(Command::Track(v)) => *tracked = Some(v),
                Some(Command::Untrack) => *tracked = None,
                Some(Command::Token(_)) => {}
            },
        }
    }
}

pub(crate) async fn run<S: Future<Output = ()>>(
    entry: &'static crate::relay::Entry,
    url: String,
    key: String,
    mut certs: impl CertSource,
    pace: Pace,
    mut cmds: mpsc::Receiver<Command>,
    stop: S,
    mut on_event: impl FnMut(Event),
) {
    tokio::pin!(stop);
    let mut backoff = pace.retry_base_ms;
    let mut refused = 0u32;
    let mut tracked: Option<Value> = None;
    let mut book = Book::default();
    loop {
        let wait_ms = match certs.current() {
            None => backoff,
            Some(cred) => {
                let outcome = Session { entry, url: &url, key: &key, pace, cmds: &mut cmds, tracked: &mut tracked, book: &mut book, on_event: &mut on_event }.run(cred, &mut stop).await;
                match outcome {
                    Outcome::Stopped => return,
                    Outcome::Closed => {
                        on_event(Event::Ended(Ended::CommandsClosed));
                        return;
                    }
                    Outcome::ConnectFailed => backoff,
                    Outcome::Dropped { joined } => {
                        if joined {
                            backoff = pace.retry_base_ms;
                            refused = 0;
                            book.clear();
                            on_event(Event::Down);
                        }
                        backoff
                    }
                    Outcome::Refused(reason) => {
                        refused += 1;
                        on_event(Event::Refused(reason));
                        if refused >= pace.refused_limit {
                            on_event(Event::Ended(Ended::RefusedTooMany));
                            return;
                        }
                        pace.refused_base_ms.saturating_mul(1u64 << (refused - 1).min(20)).min(pace.refused_max_ms)
                    }
                }
            }
        };
        match pause(wait_ms, &mut cmds, &mut tracked, &mut stop).await {
            None => return,
            Some(false) => {
                on_event(Event::Ended(Ended::CommandsClosed));
                return;
            }
            Some(true) => {}
        }
        backoff = (backoff * 2).min(pace.retry_max_ms);
    }
}

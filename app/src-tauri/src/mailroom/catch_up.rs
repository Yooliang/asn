use crate::poll_pace::{PollPace, RESUME_EVERY};
use serde_json::{json, Map, Value};
use std::future::Future;

pub(crate) const CAUGHT_KINDS: [&str; 7] = ["roster", "rooms", "launchers", "device_prefs", "chat_pins", "projects", "accounts"];

pub(crate) const NO_SCREEN_KINDS: [&str; 0] = [];

#[derive(Debug, PartialEq)]
pub(crate) struct Taken {
    pub full: bool,
    pub caught: bool,
    pub changed: Vec<String>,
    pub pending: Vec<String>,
}

pub(crate) struct Marks {
    marks: Map<String, Value>,
    want: &'static [&'static str],
}

impl Default for Marks {
    fn default() -> Marks {
        Marks::wanting(&CAUGHT_KINDS)
    }
}

impl Marks {
    pub(crate) fn wanting(want: &'static [&'static str]) -> Marks {
        Marks { marks: Map::new(), want }
    }

    pub(crate) fn sent(&self) -> Value {
        Value::Object(self.marks.clone())
    }

    pub(crate) fn take(&mut self, got: &Value) -> Taken {
        let Some(changed) = got.get("changed").and_then(Value::as_object) else {
            return Taken { full: false, caught: false, changed: vec![], pending: vec![] };
        };
        let mut changed_kinds: Vec<String> = vec![];
        for (kind, mark) in changed {
            if mark.is_string() {
                self.marks.insert(kind.clone(), mark.clone());
                changed_kinds.push(kind.clone());
            }
        }
        let unsure: Vec<String> = got.get("unsure").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
        let mut pending: Vec<String> = got.get("pending").and_then(Value::as_object).into_iter().flatten().filter(|(_, v)| v.as_bool() == Some(true)).map(|(k, _)| k.clone()).collect();
        let full = got.get("known").and_then(Value::as_array).is_some_and(|known| self.want.iter().all(|k| known.iter().any(|x| x == k)));
        for k in unsure.iter() {
            if !pending.contains(k) {
                pending.push(k.clone());
            }
        }
        Taken { full, caught: full && unsure.is_empty(), changed: changed_kinds, pending }
    }
}

pub(crate) struct CatchUp {
    marks: Marks,
    cursor: Option<Value>,
}

impl CatchUp {
    pub(crate) fn new() -> CatchUp {
        CatchUp::wanting(&CAUGHT_KINDS)
    }

    pub(crate) fn wanting(want: &'static [&'static str]) -> CatchUp {
        CatchUp { marks: Marks::wanting(want), cursor: None }
    }

    pub(crate) async fn once<F, Fut>(&mut self, call: F) -> Result<Taken, String>
    where
        F: Fn(&'static str, Option<Value>) -> Fut,
        Fut: Future<Output = Result<Value, String>>,
    {
        let cursor = match &self.cursor {
            Some(c) => c.clone(),
            None => seed(call("room_list", None).await?)?,
        };
        let got = call("resume", Some(json!({ "cursor": cursor, "marks": self.marks.sent(), "only_marks": true }))).await?;
        if got.get("v").and_then(Value::as_u64) != Some(1) || !got.get("cursor").is_some_and(Value::is_object) {
            return Err("resume reply malformed".into());
        }
        self.cursor = Some(got["cursor"].clone());
        Ok(self.marks.take(&got))
    }
}

fn seed(list: Value) -> Result<Value, String> {
    let rooms = list.get("rooms").and_then(Value::as_array).ok_or("room_list malformed")?;
    let seqs: Map<String, Value> = rooms.iter().filter_map(|r| Some((r.get("id")?.as_str()?.to_string(), json!(r.get("last_seq")?.as_u64()?)))).collect();
    Ok(json!({ "v": 1, "mail": null, "rooms": seqs }))
}

pub(crate) async fn run<F, Fut>(pace: &PollPace, call: F, log: impl Fn(&str))
where
    F: Fn(&'static str, Option<Value>) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    run_every(pace, call, log, RESUME_EVERY).await
}

pub(crate) async fn run_every<F, Fut>(pace: &PollPace, call: F, log: impl Fn(&str), every: std::time::Duration)
where
    F: Fn(&'static str, Option<Value>) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    run_with(CatchUp::new(), pace, call, log, every).await
}

pub(crate) async fn run_headless(relay: std::sync::Arc<crate::relay::Relay>, log: impl Fn(&str), every: std::time::Duration) {
    let call = |action: &'static str, body: Option<Value>| {
        let relay = relay.clone();
        async move {
            let got = relay.api(action, relay.resume_asking(action, body)).await;
            relay.link.waiting_from(action, &got);
            relay.resume_heard(action, &got);
            got
        }
    };
    run_with(CatchUp::wanting(&NO_SCREEN_KINDS), &relay.link.polls, call, log, every).await
}

pub(crate) async fn run_with<F, Fut>(mut catch: CatchUp, pace: &PollPace, call: F, log: impl Fn(&str), every: std::time::Duration)
where
    F: Fn(&'static str, Option<Value>) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let mut watch = pace.watch();
    let mut told = false;
    loop {
        while !watch.is_slow() {
            watch.turned().await;
        }
        let again = match catch.once(&call).await {
            Ok(t) => {
                pace.caught(t.caught);
                if t.caught {
                    pace.news(if told { t.changed } else { catch.marks.want.iter().map(|k| k.to_string()).collect() }, t.pending);
                }
                told = t.caught;
                t.full
            }
            Err(e) => {
                log(&format!("catch-up failed, back to the usual pace: {e}"));
                pace.caught(false);
                told = false;
                true
            }
        };
        let due = tokio::time::Instant::now() + every;
        loop {
            tokio::select! {
                _ = tokio::time::sleep_until(due), if again => break,
                _ = watch.turned() => if !watch.is_slow() {
                    pace.caught(false);
                    told = false;
                    break;
                },
            }
        }
    }
}

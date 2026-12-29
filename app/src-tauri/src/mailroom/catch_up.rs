use crate::poll_pace::{PollPace, RESUME_EVERY};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::future::Future;

pub(crate) const CAUGHT_KINDS: [&str; 7] = ["roster", "rooms", "launchers", "device_order", "pins", "projects", "accounts"];
const PAGES_MAX: usize = 20;

fn screen_kind(kind: &str) -> String {
    match kind {
        "device_prefs" => "device_order",
        "chat_pins" => "pins",
        other => other,
    }
    .to_string()
}

#[derive(Debug, PartialEq)]
pub(crate) struct Taken {
    pub full: bool,
    pub caught: bool,
    pub changed: Vec<String>,
    pub pending: Vec<String>,
}

#[derive(Default)]
pub(crate) struct Marks {
    marks: Map<String, Value>,
    covered: HashSet<String>,
}

impl Marks {
    pub(crate) fn sent(&self) -> Value {
        Value::Object(self.marks.clone())
    }

    pub(crate) fn take(&mut self, got: &Value) -> Taken {
        let Some(changed) = got.get("changed").and_then(Value::as_object) else {
            return Taken { full: false, caught: false, changed: vec![], pending: vec![] };
        };
        let mut told: Vec<String> = vec![];
        for (kind, mark) in changed {
            if mark.is_string() {
                self.marks.insert(kind.clone(), mark.clone());
                self.covered.insert(screen_kind(kind));
                told.push(screen_kind(kind));
            }
        }
        let unsure: Vec<String> = got.get("unsure").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(screen_kind).collect();
        let pending = got.get("pending").and_then(Value::as_object).into_iter().flatten().filter(|(_, v)| v.as_bool() == Some(true)).map(|(k, _)| screen_kind(k)).collect();
        let full = CAUGHT_KINDS.iter().all(|k| self.covered.contains(*k));
        for k in unsure.iter() {
            if !told.contains(k) {
                told.push(k.clone());
            }
        }
        Taken { full, caught: full && unsure.is_empty(), changed: told, pending }
    }
}

pub(crate) struct CatchUp {
    marks: Marks,
    cursor: Option<Value>,
}

impl CatchUp {
    pub(crate) fn new() -> CatchUp {
        CatchUp { marks: Marks::default(), cursor: None }
    }

    pub(crate) async fn once<F, Fut>(&mut self, call: F) -> Result<Taken, String>
    where
        F: Fn(&'static str, Option<Value>) -> Fut,
        Fut: Future<Output = Result<Value, String>>,
    {
        let mut cursor = match self.cursor.take() {
            Some(c) => c,
            None => seed(call("room_list", None).await?)?,
        };
        let mut taken = None;
        for page in 0..PAGES_MAX {
            let mut body = json!({ "cursor": cursor });
            if page == 0 {
                body["marks"] = self.marks.sent();
            }
            let got = call("resume", Some(body)).await?;
            if got.get("v").and_then(Value::as_u64) != Some(1) || !got.get("cursor").is_some_and(Value::is_object) {
                return Err("resume reply malformed".into());
            }
            if page == 0 {
                taken = Some(self.marks.take(&got));
            }
            cursor = got["cursor"].clone();
            if got.get("has_more").and_then(Value::as_bool) != Some(true) {
                self.cursor = Some(cursor);
                return taken.ok_or_else(|| "resume gave no reply".to_string());
            }
        }
        self.cursor = Some(cursor);
        taken.ok_or_else(|| "resume gave no reply".to_string())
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
    let mut watch = pace.watch();
    let mut catch = CatchUp::new();
    let mut told = false;
    loop {
        while !watch.is_slow() {
            watch.turned().await;
        }
        let full = match catch.once(&call).await {
            Ok(t) => {
                pace.caught(t.caught);
                if t.caught {
                    pace.news(if told { t.changed } else { CAUGHT_KINDS.iter().map(|k| k.to_string()).collect() }, t.pending);
                }
                told = t.caught;
                t.full
            }
            Err(e) => {
                log(&format!("catch-up failed, screen keeps its own pace: {e}"));
                pace.caught(false);
                told = false;
                true
            }
        };
        loop {
            tokio::select! {
                _ = tokio::time::sleep(every), if full => break,
                _ = watch.turned() => if !watch.is_slow() {
                    pace.caught(false);
                    told = false;
                    break;
                },
            }
        }
    }
}

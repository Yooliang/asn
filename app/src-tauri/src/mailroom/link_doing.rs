use serde_json::{json, Value};
use tokio::sync::broadcast;

pub(crate) const DOING_ASK: &str = "doing_ask";
const BACKLOG: usize = 64;

pub(crate) struct DoingLine {
    asks: broadcast::Sender<Value>,
    news: broadcast::Sender<Value>,
}

impl Default for DoingLine {
    fn default() -> DoingLine {
        DoingLine { asks: broadcast::channel(BACKLOG).0, news: broadcast::channel(BACKLOG).0 }
    }
}

impl DoingLine {
    pub(crate) fn asks(&self) -> broadcast::Receiver<Value> {
        self.asks.subscribe()
    }

    #[cfg(any(feature = "gui", test))]
    pub(crate) fn news(&self) -> broadcast::Receiver<Value> {
        self.news.subscribe()
    }

    pub(crate) fn caught(&self, frame: &Value) -> bool {
        if frame["t"] == "cmd" && frame["kind"] == DOING_ASK {
            self.asks.send(frame.clone()).ok();
            return true;
        }
        if frame["t"] == "doing" {
            self.news.send(json!({ "node": frame["node"], "partner_id": frame["partner"], "all": frame["all"], "runs": frame["runs"] })).ok();
            return true;
        }
        false
    }

    pub(crate) fn line(&self, up: bool) {
        self.news.send(json!({ "up": up })).ok();
    }
}

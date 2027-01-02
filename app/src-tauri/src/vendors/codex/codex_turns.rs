use super::{half_done, has_mark, user_text_of, Inner};
use serde_json::{json, Value};

const FIRST_PAGE: usize = 10;
const PAGE: usize = 50;
const PAGES_MAX: usize = 40;
const SENT_SLACK_MS: u64 = 60_000;

fn started_ms(turn: &Value) -> Option<u64> {
    turn.get("startedAt").and_then(Value::as_u64).map(|s| s * 1000)
}

impl Inner {
    pub(super) async fn turns_for(&self, thread_id: &str, ids: &[String]) -> Result<Vec<Value>, String> {
        let sent = {
            let waiting = self.outstanding.lock().unwrap();
            ids.iter().filter_map(|id| waiting.get(id)).map(|o| o.t0).min().unwrap_or(0).saturating_sub(SENT_SLACK_MS)
        };
        let (mut turns, mut cursor): (Vec<Value>, Option<String>) = (vec![], None);
        for page in 0..PAGES_MAX {
            let mut ask = json!({ "threadId": thread_id, "limit": if page == 0 { FIRST_PAGE } else { PAGE }, "sortDirection": "desc" });
            if let Some(c) = &cursor {
                ask["cursor"] = json!(c);
            }
            let got = self.request("thread/turns/list", ask).await?;
            turns.extend(got.get("data").and_then(Value::as_array).cloned().unwrap_or_default());
            cursor = got.get("nextCursor").and_then(Value::as_str).map(String::from);
            let all_found = ids.iter().all(|id| turns.iter().any(|t| has_mark(&user_text_of(t), id)));
            let before_sent = turns.last().and_then(started_ms).is_some_and(|t| t < sent);
            if all_found || before_sent || cursor.is_none() {
                break;
            }
        }
        Ok(turns)
    }

    pub(super) fn give_up_old(&self, id: &str, now: u64) {
        let gone = {
            let mut waiting = self.outstanding.lock().unwrap();
            let old = waiting.get(id).is_some_and(|o| now.saturating_sub(o.t0) > self.outstanding_max_ms);
            if old { waiting.remove(id) } else { None }
        };
        if let Some(o) = gone {
            self.ctx.log(format!("codex 回覆等太久，不再追蹤 id={id} -> {}", o.name));
            self.fail(id, half_done(&o.name, "過了一天，不再等它。"));
        }
    }
}

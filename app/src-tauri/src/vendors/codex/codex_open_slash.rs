use super::stop::{with_real, Hands, PLACEHOLDER};
use crate::bridge::engines::codex::turn_open;
use crate::bridge::engines::codex_state::NoOutsideWords;
use crate::launch::switch::Os;
use serde_json::{json, Value};

pub(crate) fn typing_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_slash.typing")
}

pub(crate) fn still_busy_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_slash.busy_too_long")
}

pub(crate) fn not_seen_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_slash.not_seen")
}

pub(crate) fn review_goes_on_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_slash.review_goes_on")
}

pub(crate) fn no_sandbox_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_slash.no_sandbox")
}

pub(crate) fn no_policy_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_slash.no_policy")
}

fn compact_goes_on_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_slash.compact_goes_on")
}

fn cut_short_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_slash.cut_short")
}

fn review_all_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_slash.review_all")
}

const STEP_MS: u64 = 1_000;
const START_MS: u64 = 15_000;
const FINISH_MS: u64 = 30 * 60_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Order {
    Compact,
    Review(String),
}

impl Order {
    pub(crate) fn review(args: &str) -> Order {
        Order::Review(if args.is_empty() { review_all_text() } else { args }.to_string())
    }

    fn line(&self) -> String {
        match self {
            Order::Compact => "/compact".into(),
            Order::Review(what) => format!("/review {what}"),
        }
    }

    fn step(&self) -> (&'static str, Value) {
        match self {
            Order::Compact => ("thread/compact/start", json!({})),
            Order::Review(what) => ("review/start", json!({ "target": { "type": "custom", "instructions": what }, "delivery": "inline" })),
        }
    }
}

fn own_turns(hands: &dyn Hands) -> Result<Vec<Value>, String> {
    let listed = hands.turns()?;
    let all = listed.get("data").and_then(Value::as_array).cloned().unwrap_or_default();
    Ok(all.into_iter().filter(|t| t["rootTurnId"].is_null() || t["rootTurnId"] == t["id"]).collect())
}

fn wait<T>(hands: &dyn Hands, ms: u64, mut look: impl FnMut() -> Result<Option<T>, String>) -> Result<Option<T>, String> {
    let mut left = ms / STEP_MS;
    loop {
        if let Some(got) = look()? {
            return Ok(Some(got));
        }
        if left == 0 {
            return Ok(None);
        }
        left -= 1;
        hands.sleep(STEP_MS);
    }
}

fn send(hands: &dyn Hands, order: &Order) -> Result<Option<String>, String> {
    if hands.running()?.is_some() {
        return Ok(None);
    }
    if let (Order::Review(_), Err(why)) = (order, hands.takes_words()) {
        return Err(match why {
            NoOutsideWords::Unread => no_policy_text(),
            NoOutsideWords::FullAccess => no_sandbox_text(),
        }
        .into());
    }
    let known: Vec<Value> = own_turns(hands)?.iter().map(|t| t["id"].clone()).collect();
    if hands.in_daemon() {
        let (method, params) = order.step();
        hands.daemon_do(method, params)?;
    } else if !hands.type_when_empty(PLACEHOLDER, &order.line())? {
        return Err(typing_text().into());
    }
    let fresh = || Ok(own_turns(hands)?.iter().find(|t| !known.contains(&t["id"])).and_then(|t| t["id"].as_str()).map(str::to_string));
    wait(hands, START_MS, fresh)?.map(Some).ok_or_else(|| not_seen_text().to_string())
}

fn said(turn: &Value) -> String {
    let items = turn["items"].as_array().map(Vec::as_slice).unwrap_or_default();
    items.iter().rev().find(|i| i["type"] == "agentMessage").and_then(|i| i["text"].as_str()).unwrap_or_default().trim().to_string()
}

fn outcome(order: &Order, turn: &Value) -> Result<String, String> {
    if let Some(why) = turn.pointer("/error/message").and_then(Value::as_str) {
        return Err(crate::i18n::text("zh-Hant", "codex_slash.codex_says", &[("why", why)]));
    }
    if turn["status"] != "completed" {
        return Err(cut_short_text().into());
    }
    Ok(match (order, said(turn)) {
        (Order::Compact, _) => crate::i18n::text("zh-Hant", "codex_slash.compacted", &[]),
        (Order::Review(_), text) if text.is_empty() => crate::i18n::text("zh-Hant", "codex_slash.no_conclusion", &[]),
        (Order::Review(_), text) => text,
    })
}

pub(super) fn run_with(hands: &dyn Hands, order: &Order, idle_ms: u64, hold: &dyn Fn(bool), sent: &mut dyn FnMut()) -> Result<String, String> {
    let turn = wait(hands, idle_ms, || {
        if hands.running()?.is_some() {
            return Ok(None);
        }
        hold(true);
        let out = send(hands, order);
        hold(false);
        out
    });
    sent();
    let turn = turn?.ok_or(still_busy_text())?;
    let ended = wait(hands, FINISH_MS, || Ok(own_turns(hands)?.into_iter().find(|t| t["id"] == turn.as_str() && !turn_open(t))))?;
    match (ended, order) {
        (Some(t), _) => outcome(order, &t),
        (None, Order::Compact) => Ok(compact_goes_on_text().into()),
        (None, Order::Review(_)) => Ok(review_goes_on_text().into()),
    }
}

pub(super) fn run_real(os: &dyn Os, pid: Option<u32>, id: &str, order: &Order, idle_ms: u64, sent: &mut dyn FnMut()) -> Result<String, String> {
    with_real(os, pid, id, |hands| run_with(hands, order, idle_ms, &|on| crate::bridge::engines::codex::mail_hold::set(id, on), sent))
}

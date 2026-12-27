use super::stop::{with_real, Hands, PLACEHOLDER};
use crate::bridge::engines::codex::turn_open;
use crate::bridge::engines::codex_state::NoOutsideWords;
use crate::launch::switch::Os;
use serde_json::{json, Value};

pub(crate) const TYPING: &str = "它的打字框裡有還沒送出的字，怕蓋掉所以沒有打進去；請先到它的視窗送出或清掉";
pub(crate) const STILL_BUSY: &str = "它一直在忙，等太久了，這次沒有送出";
pub(crate) const NOT_SEEN: &str = "送過去了，但沒看到它開始做，請到它的視窗看一下";
pub(crate) const REVIEW_GOES_ON: &str = "檢查還在做，做完的結論會寫在它的視窗裡";
pub(crate) const NO_SANDBOX: &str = "它設成「完全存取（沒有沙盒）」，不能從這裡叫它檢查；請到它的視窗打，或先把權限改回來";
pub(crate) const NO_POLICY: &str = "讀不到它的權限設定，不能從這裡叫它檢查；請到它的視窗打";
const COMPACT_GOES_ON: &str = "還在壓縮，做完會寫在它的視窗裡";
const CUT_SHORT: &str = "做到一半被停下來了";
const REVIEW_ALL: &str = "檢查目前還沒提交的改動";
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
        Order::Review(if args.is_empty() { REVIEW_ALL } else { args }.to_string())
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
            NoOutsideWords::Unread => NO_POLICY,
            NoOutsideWords::FullAccess => NO_SANDBOX,
        }
        .into());
    }
    let known: Vec<Value> = own_turns(hands)?.iter().map(|t| t["id"].clone()).collect();
    if hands.in_daemon() {
        let (method, params) = order.step();
        hands.daemon_do(method, params)?;
    } else if !hands.type_when_empty(PLACEHOLDER, &order.line())? {
        return Err(TYPING.into());
    }
    let fresh = || Ok(own_turns(hands)?.iter().find(|t| !known.contains(&t["id"])).and_then(|t| t["id"].as_str()).map(str::to_string));
    wait(hands, START_MS, fresh)?.map(Some).ok_or_else(|| NOT_SEEN.to_string())
}

fn said(turn: &Value) -> String {
    let items = turn["items"].as_array().map(Vec::as_slice).unwrap_or_default();
    items.iter().rev().find(|i| i["type"] == "agentMessage").and_then(|i| i["text"].as_str()).unwrap_or_default().trim().to_string()
}

fn outcome(order: &Order, turn: &Value) -> Result<String, String> {
    if let Some(why) = turn.pointer("/error/message").and_then(Value::as_str) {
        return Err(format!("Codex 說：{why}"));
    }
    if turn["status"] != "completed" {
        return Err(CUT_SHORT.into());
    }
    Ok(match (order, said(turn)) {
        (Order::Compact, _) => "已把前面的對話壓縮成摘要，對話還在".into(),
        (Order::Review(_), text) if text.is_empty() => "檢查做完了，它沒有寫下結論".into(),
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
    let turn = turn?.ok_or(STILL_BUSY)?;
    let ended = wait(hands, FINISH_MS, || Ok(own_turns(hands)?.into_iter().find(|t| t["id"] == turn.as_str() && !turn_open(t))))?;
    match (ended, order) {
        (Some(t), _) => outcome(order, &t),
        (None, Order::Compact) => Ok(COMPACT_GOES_ON.into()),
        (None, Order::Review(_)) => Ok(REVIEW_GOES_ON.into()),
    }
}

pub(super) fn run_real(os: &dyn Os, pid: Option<u32>, id: &str, order: &Order, idle_ms: u64, sent: &mut dyn FnMut()) -> Result<String, String> {
    with_real(os, pid, id, |hands| run_with(hands, order, idle_ms, &|on| crate::bridge::engines::codex::mail_hold::set(id, on), sent))
}

//! `asn room card-use`：群組裡的 AI 判斷受邀者這一則該扣卡時，自己叫後台扣一張（系統不自動扣）。
//!   asn room card-use --room <群組id|群組名> --seq <觸發的訊息序號> --kind ask|exec
//!     ask＝詢問卡（只是問答、AI 直接回）、exec＝執行卡（受邀者要 AI 動手）
//!     扣誰由後台從那則訊息的發言者取，這裡不能指定；只有邀請這位受邀者的人名下的設備能扣
//!     同一個群組、同一則訊息、同一種卡只扣一次，重送回上次的結果
//! 身分跟 asn send／room 同一套（視窗名自動判定）。
//! 結束碼：0 已扣、1 用法、3 不是成員／找不到、4 後端錯誤、10 卡用完、11 不是邀請人。
use super::caller::{backend, find_caller, http_status, identity, relay};
use super::env::Env;
use super::{Fail, Io, R};
use crate::relay::encode_component;
use serde_json::{json, Value};

pub const KINDS: [&str; 2] = ["ask", "exec"];

const USAGE: &str = "用法：
  asn room card-use --room <群組id|群組名> --seq <觸發的訊息序號> --kind ask|exec
    ask＝詢問卡（只是問答，你直接回就好）、exec＝執行卡（對方要你動手）
    扣的是那則訊息發言者的卡；只有邀請這位的人的 AI 能扣；同一則訊息同一種卡只扣一次
結束碼：0 已扣、10 對方的卡用完了、11 不是邀請人的 AI、3 不是成員或找不到、4 後端錯誤。";

#[derive(Debug, Default, PartialEq)]
pub struct Req {
    pub room: Option<String>,
    pub seq: Option<u64>,
    pub kind: Option<String>,
    pub help: bool,
}

pub fn card_label(kind: &str) -> &'static str {
    if kind == "exec" { "執行卡" } else { "詢問卡" }
}

pub fn parse_args(argv: &[String]) -> R<Req> {
    let mut a = Req::default();
    let mut i = 0;
    while i < argv.len() {
        let k = argv[i].as_str();
        let mut need = || -> R<String> {
            i += 1;
            argv.get(i).cloned().ok_or_else(|| Fail::new(1, format!("{k} 缺少參數\n{USAGE}")))
        };
        match k {
            "--room" => a.room = Some(need()?),
            "--kind" => a.kind = Some(need()?),
            "--seq" => {
                let v = need()?;
                a.seq = Some(v.trim().parse::<u64>().ok().filter(|n| *n > 0).ok_or_else(|| Fail::new(1, format!("--seq 要是大於 0 的整數（觸發的那則訊息的序號）\n{USAGE}")))?);
            }
            "--help" | "-h" => a.help = true,
            _ => return Err(Fail::new(1, format!("不認得的參數 {k}\n{USAGE}"))),
        }
        i += 1;
    }
    if a.help {
        return Ok(a);
    }
    if a.room.as_deref().map(str::trim).unwrap_or("").is_empty() {
        return Err(Fail::new(1, format!("請用 --room 指定群組\n{USAGE}")));
    }
    if a.seq.is_none() {
        return Err(Fail::new(1, format!("請用 --seq 給觸發的那則訊息的序號\n{USAGE}")));
    }
    if !KINDS.contains(&a.kind.as_deref().unwrap_or("")) {
        return Err(Fail::new(1, format!("--kind 要是 {} 其中之一\n{USAGE}", KINDS.join("、"))));
    }
    Ok(a)
}

/// 後台回的結果 → 給人看的一行；沒回剩幾張就當作後端錯誤，不猜
pub fn success_line(kind: &str, res: &Value) -> R<String> {
    let Some(left) = res.get("remaining").and_then(Value::as_u64) else {
        return Err(Fail::new(4, "後台沒有回剩幾張卡，不確定有沒有扣成功；先用 asn room --room-read 看群組裡有沒有「用了 1 張」那一行"));
    };
    Ok(format!("已扣 1 張{}，剩 {left} 張", card_label(kind)))
}

/// 後台的錯誤字串 → 結束碼與白話；認錯誤代碼文字，不看 HTTP 狀態碼
pub fn failure(kind: &str, e: &str) -> Fail {
    let label = card_label(kind);
    if e.contains("card_empty") {
        return Fail::new(10, format!("對方的{label}用完了，請對方找邀請他的人補卡"));
    }
    if e.contains("forbidden") || http_status(e) == Some(403) {
        return Fail::new(11, "只有邀請這位的人的 AI 能扣他的卡");
    }
    if http_status(e) == Some(404) {
        return Fail::new(3, "找不到那則訊息，請確認 --seq 是群組裡觸發的那則訊息的序號");
    }
    backend(e.to_string())
}

pub async fn main(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    let a = parse_args(argv)?;
    if a.help {
        io.outln(USAGE);
        return Ok(0);
    }
    let id = identity(env, true)?;
    let me = find_caller(env, "扣受邀者的卡")?;
    let my_key = format!("{}~{}", id.node, me.name);
    let rl = relay(&id, &me.name);
    let want = a.room.clone().unwrap_or_default();
    let rid = super::room::my_room_id(&rl, &my_key, &me.name, want.trim()).await?;
    let kind = a.kind.clone().unwrap_or_default();
    let body = json!({ "room": rid, "as_agent": me.name, "seq": a.seq.unwrap_or_default(), "kind": kind });
    let res = rl.api(&format!("room_card_use&room={}", encode_component(&rid)), Some(body)).await.map_err(|e| failure(&kind, &e))?;
    io.outln(&success_line(&kind, &res)?);
    Ok(0)
}

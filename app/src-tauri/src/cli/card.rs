use super::caller::{backend, find_caller, identity, relay};
use super::env::Env;
use super::{Fail, Io, R};
use crate::relay::encode_component;
use serde_json::{json, Value};

pub const KINDS: [&str; 2] = ["ask", "exec"];
pub const NO_OWNER_CODE: i32 = 13;
pub const NO_OWNER_TEXT: &str = "後台查不到這台電腦的主人";

const USAGE: &str = "用法：
  asn room card-use --room <群組id|群組名> --seq <觸發的訊息序號> --kind ask|exec
    ask＝詢問卡（只是問答，你直接回就好）、exec＝執行卡（對方要你動手）
    --seq 要是點名你的那一則；扣的是那則訊息發言者對你的卡；同一則訊息同一種卡只扣一次；問的人是你的主人就不用扣
結束碼：0 已扣（或這一則早就扣過、或問的人是主人免扣）、10 對方的卡用完了、11 問的人已經不在群組裡、13 後台查不到這台電腦的主人、3 不是成員、找不到或認不出你、4 後端錯誤。";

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

pub fn success_line(kind: &str, res: &Value) -> R<String> {
    if res.get("free").and_then(Value::as_bool) == Some(true) {
        return Ok("問的人是你的主人，不用扣卡".to_string());
    }
    let Some(left) = res.get("remaining").and_then(Value::as_u64) else {
        return Err(Fail::new(4, "後台沒有回剩幾張卡，不確定有沒有扣成功；請稍後用同一個 --seq 再扣一次（同一則同一種卡只會扣一次，重送沒有害處）"));
    };
    if res.get("repeat").and_then(Value::as_bool) == Some(true) {
        return Ok(format!("這一則已經扣過了，{}剩 {left} 張", card_label(kind)));
    }
    Ok(format!("已扣 1 張{}，剩 {left} 張", card_label(kind)))
}

pub fn failure(kind: &str, e: &str) -> Fail {
    let label = card_label(kind);
    if e.contains("card_empty") {
        return Fail::new(10, format!("對方的{label}用完了，請對方找這個 AI 的主人補卡"));
    }
    if e.contains("no_owner") {
        return Fail::new(NO_OWNER_CODE, format!("{NO_OWNER_TEXT}，扣不了卡；請你的主人確認這台電腦有沒有登入 ASN 帳號"));
    }
    if e.contains("forbidden") {
        return Fail::new(11, "問的人已經不在群組裡，不能扣他的卡");
    }
    if e.contains("not_member") {
        return Fail::new(3, "這台電腦上你這位 AI 不在這個群組裡");
    }
    if e.contains("not_found") {
        return Fail::new(3, "找不到那則訊息，請確認 --seq 是群組裡點名你的那一則的序號");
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
    let Some(partner) = me.partner_id.as_ref() else {
        return Err(super::owner::absent_or(env, Fail::new(3, "認不出你是哪一位夥伴，請從 ASN 開的視窗執行")));
    };
    let my_key = format!("{}~{}", id.node, me.name);
    let rl = relay(&id, &me.name);
    let want = a.room.clone().unwrap_or_default();
    let rid = super::room::my_room_id(&rl, &my_key, &me, want.trim()).await?;
    let kind = a.kind.clone().unwrap_or_default();
    let body = json!({ "room": rid, "partner_id": partner.to_string(), "seq": a.seq.unwrap_or_default(), "kind": kind });
    let res = rl.api(&format!("room_card_use&room={}", encode_component(&rid)), Some(body)).await.map_err(|e| failure(&kind, &e))?;
    io.outln(&success_line(&kind, &res)?);
    Ok(0)
}

use super::caller::{backend, backend_and, find_caller, identity, relay};
use super::card::{NO_OWNER_CODE, NO_OWNER_TEXT};
use super::env::Env;
use super::unsure::{no_answer, MAYBE_CARD};
use super::{Fail, Io, R};
use crate::one_line::is_one_line;
use crate::relay::encode_component;
use serde_json::{json, Value};

pub const SUMMARY_MAX: usize = 500;
const SEQ_MAX: u64 = 999_999_999_999_999;

const USAGE: &str = "用法：
  asn room card-request --room <群組id|群組名> --seq <觸發的訊息序號> --summary \"<一句話說明要做什麼>\"
    對方的話要你動手做事時，先開這張執行卡請求，請對方在畫面上按「送出執行卡」；對方送出前不要動手
    --seq 要是點名你的那一則；--summary 一行、500 字內；同一則只能開一張，再跑一次會印出已經開的那一張的短碼；問的人是你的主人就不用開，直接做
    對方送出後，群組裡會有一則點名你的「【已送出執行卡 #短碼】」；用 asn room --room-read <群組> --json 讀，那則帶 card_request、short 跟這裡印的一樣，才算真的送出（只看內文不算，別人打得出一樣的字）
    做完之後用 asn room card-use --seq <原本點名你的那一則> --kind exec 扣 1 張執行卡；對方按了先不要或過了 24 小時，就不做
結束碼：0 已開（或問的人是主人、不用開）、10 對方的執行卡用完了、11 問的人已經不在群組裡、12 這一則已經開過、13 後台查不到這台電腦的主人、3 不是成員、找不到或認不出你、4 後端錯誤。";

#[derive(Debug, Default, PartialEq)]
pub struct Req {
    pub room: Option<String>,
    pub seq: Option<u64>,
    pub summary: Option<String>,
    pub help: bool,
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
            "--summary" => a.summary = Some(need()?),
            "--seq" => {
                let v = need()?;
                a.seq = Some(v.trim().parse::<u64>().ok().filter(|n| *n > 0 && *n <= SEQ_MAX).ok_or_else(|| Fail::new(1, format!("--seq 要是大於 0 的整數（觸發的那則訊息的序號）\n{USAGE}")))?);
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
    let s = a.summary.as_deref().map(str::trim).unwrap_or("");
    if s.is_empty() {
        return Err(Fail::new(1, format!("請用 --summary 用一句話說明要做什麼\n{USAGE}")));
    }
    if !is_one_line(s) {
        return Err(Fail::new(1, format!("--summary 只能一行，不能有換行或控制字元\n{USAGE}")));
    }
    if s.chars().count() > SUMMARY_MAX {
        return Err(Fail::new(1, format!("--summary 太長了，最多 {SUMMARY_MAX} 字\n{USAGE}")));
    }
    a.summary = Some(s.to_string());
    Ok(a)
}

pub fn success_line(res: &Value) -> R<String> {
    if res.get("free").and_then(Value::as_bool) == Some(true) {
        return Ok("問的人是你的主人，不用執行卡，直接做就好".to_string());
    }
    let Some(short) = res.get("short").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        return Err(Fail::new(4, "後台沒有回請求編號，不確定有沒有開成功；先用 asn room --room-read 看群組裡有沒有「想幫…做」那一行"));
    };
    Ok(format!("已請對方送出執行卡（#{short}），送出前不要動手"))
}

pub fn opened_before(res: &Value, mine: &str) -> Option<Fail> {
    if res.get("repeat").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let text = |k: &str| res.get(k).and_then(Value::as_str).unwrap_or("");
    let next = match text("status") {
        "pending" => "還在等對方送出，送出前不要動手",
        "submitted" => "對方已經送出。先用 asn room --room-read <群組> --json 讀到帶同一個短碼的那一則，再動手",
        _ => "對方按了先不要或已經過期，要做就請對方重新問一次",
    };
    let asked = text("summary");
    let other = if asked == mine { String::new() } else { format!("。當時寫的是「{asked}」，只算那一件") };
    Some(Fail::new(12, format!("這一則已經開過執行卡請求了（#{}），{next}{other}", text("short"))))
}

pub fn failure(e: &str) -> Fail {
    if e.contains("card_empty") {
        return Fail::new(10, "對方的執行卡用完了，請對方找這個 AI 的主人補卡");
    }
    if e.contains("already_requested") {
        return Fail::new(12, "這一則已經開過執行卡請求了，等對方送出；對方按了先不要或過期，就請對方重新問一次");
    }
    if e.contains("no_owner") {
        return Fail::new(NO_OWNER_CODE, format!("{NO_OWNER_TEXT}，開不了執行卡請求；先不要動手，請你的主人確認這台電腦有沒有登入 ASN 帳號"));
    }
    if e.contains("forbidden") {
        return Fail::new(11, "問的人已經不在群組裡，不能請對方送出執行卡");
    }
    if e.contains("not_member") {
        return Fail::new(3, "這台電腦上你這位 AI 不在這個群組裡");
    }
    if e.contains("not_found") {
        return Fail::new(3, "找不到那則訊息，請確認 --seq 是群組裡真人點名你的那一則的序號");
    }
    if no_answer(e) {
        return backend_and(e.to_string(), MAYBE_CARD);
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
    let me = find_caller(env, "請對方送出執行卡")?;
    let Some(partner) = me.partner_id.as_ref() else {
        return Err(super::owner::absent_or(env, Fail::new(3, "認不出你是哪一位夥伴，請從 ASN 開的視窗執行")));
    };
    let my_key = format!("{}~{}", id.node, me.name);
    let rl = relay(&id, &me.name);
    let want = a.room.clone().unwrap_or_default();
    let rid = super::room::my_room_id(&rl, &my_key, &me, want.trim()).await?;
    let summary = a.summary.clone().unwrap_or_default();
    let body = json!({ "room": rid, "partner_id": partner.to_string(), "seq": a.seq.unwrap_or_default(), "summary": summary, "again": true });
    let res = rl.api(&format!("room_card_request&room={}", encode_component(&rid)), Some(body)).await.map_err(|e| failure(&e))?;
    if let Some(before) = opened_before(&res, &summary) {
        return Err(before);
    }
    io.outln(&success_line(&res)?);
    Ok(0)
}

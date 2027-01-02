use super::caller::{explain, find_caller, http_status, identity, relay, Caller};
use super::env::Env;
use super::{Fail, Io, R};
use serde_json::json;

pub const MAX_CHARS: usize = 60;

const USAGE: &str = "用法：
  asn status \"<一句話>\"   回報你現在在做什麼（最多 60 字），同群組的人看得到
  asn status --clear       清掉自己的狀態
只能改呼叫者自己。不會發通知，也不會叫醒任何人。";

pub fn parse_args(argv: &[String]) -> R<Option<String>> {
    let text = match argv {
        [a] if a == "--help" || a == "-h" => return Ok(None),
        [a] if a == "--clear" => String::new(),
        [a] if !a.starts_with("--") => {
            let t = crate::bridge::engines::acp_policy::redact(a);
            let t = t.split(|c: char| c.is_whitespace() || c.is_control()).filter(|p| !p.is_empty()).collect::<Vec<_>>().join(" ");
            if t.is_empty() {
                return Err(Fail::new(1, format!("狀態是空的；要清掉請用 --clear\n{USAGE}")));
            }
            t
        }
        _ => return Err(Fail::new(1, format!("參數不對（一句話要用引號包起來）\n{USAGE}"))),
    };
    let n = text.chars().count();
    if n > MAX_CHARS {
        return Err(Fail::new(1, format!("狀態 {n} 字，超過 {MAX_CHARS} 字，請寫短一點")));
    }
    Ok(Some(text))
}

pub(super) fn own_partner(env: &Env, doing: &str) -> R<(Caller, String)> {
    let caller = find_caller(env, doing)?;
    let Some(partner) = caller.partner_id.as_ref().map(|p| p.to_string()) else {
        return Err(super::owner::absent_or(env, Fail::new(2, "這個視窗還認不出是哪一位夥伴（剛開的視窗等一分鐘再試）")));
    };
    Ok((caller, partner))
}

pub async fn main(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    let Some(text) = parse_args(argv)? else {
        io.outln(USAGE);
        return Ok(0);
    };
    let (caller, partner) = own_partner(env, "回報狀態")?;
    let id = identity(env, true)?;
    let rl = relay(&id, &caller.name);
    rl.api("partner_status", Some(json!({ "partner_id": partner, "text": text }))).await.map_err(|e| {
        let why = match (http_status(&e), e.rsplit(' ').next().unwrap_or("")) {
            (Some(404), "not_found") => "找不到這位夥伴（視窗剛開還沒上名單，等一分鐘再試）".to_string(),
            (Some(404), _) => "目前還不能回報狀態，請晚點再試".to_string(),
            _ => explain(e),
        };
        Fail::new(4, format!("回報狀態失敗：{why}"))
    })?;
    io.outln(if text.is_empty() { "status cleared" } else { "status updated" });
    Ok(0)
}

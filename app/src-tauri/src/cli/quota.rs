use super::env::Env;
use super::recv::iso;
use super::room::taipei;
use super::{Fail, Io, R};
use crate::ledger_accounts::Accounts;
use serde_json::{json, Value};

const USAGE: &str = "用法：
  asn quota [關鍵字] [--json]
  列出每個帳號的額度剩多少、何時重置、什麼時候讀的，還有哪些夥伴正在用它。只讀這台電腦存的那一份帳號列表，不連後台。
  關鍵字：只列廠牌、帳號、夥伴名或設備名含這段字的（不分大小寫）。--json：給程式讀，時間是 UTC。
  這份列表由這台的電腦版 ASN 在讀到帳號列表時存下，跟「設定」的帳號頁是同一份。";
const NO_LIST: &str = "這台沒有帳號列表，查不到額度。
要在這台打開電腦版 ASN 並登入帳號，才會有這份列表。沒有畫面的機器、雲端代理目前查不到，請改問有電腦版 ASN 那台的夥伴。";
const UNREADABLE: &str = "這台的帳號列表讀不出來。請在這台打開電腦版 ASN 的「設定」帳號頁重讀一次，還是不行就更新 ASN。";
const OLD_LIST_MS: i64 = 30 * 60_000;

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}

fn list<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v[k].as_array().map_or(&[], Vec::as_slice)
}

fn when(v: &Value) -> Option<String> {
    v.as_u64().map(iso)
}

pub(super) fn book(env: &Env) -> R<Value> {
    let book = Accounts::at(&env.person_home("ledger")).read();
    match text(&book, "error") {
        "" => Ok(book),
        "no_snapshot" => Err(Fail::new(4, NO_LIST)),
        _ => Err(Fail::new(4, UNREADABLE)),
    }
}

pub(super) fn account_of<'a>(book: &'a Value, id: &str) -> Option<&'a str> {
    let using = book["partners"].as_object()?.iter().find(|(_, who)| who.as_array().is_some_and(|w| w.iter().any(|p| p["id"] == id)))?.0;
    book["quota"][using]["account"].as_str()
}

pub(super) fn state_at(quota: &Value, now: i64) -> &Value {
    let states = list(quota, "states");
    states.iter().rev().find(|s| s["from_ms"].as_i64().is_some_and(|from| from <= now)).or(states.first()).unwrap_or(&Value::Null)
}

pub(super) fn rows(book: &Value, filter: &str, now: i64) -> Vec<Value> {
    let want = filter.trim().to_lowercase();
    let all = book["quota"].as_object().into_iter().flatten().map(|(key, quota)| {
        let state = state_at(quota, now);
        let over = |w: &Value| list(state, "over").contains(&w["slot"]);
        let windows: Vec<Value> = list(quota, "windows")
            .iter()
            .map(|w| json!({"slot": w["slot"], "label": w["label"], "left_pct": w["left_pct"], "resets_at": when(&w["resets_at_ms"]), "read_at": when(&w["read_at_ms"]), "read_on": w["read_on"], "reset_since": over(w)}))
            .collect();
        json!({
            "vendor": quota["vendor"], "vendor_label": quota["vendor_label"], "account": quota["account"], "plan": quota["plan"], "lapsed": quota["lapsed"] == true,
            "state": state["state"].as_str().unwrap_or("unknown"), "window": state["window"], "windows": windows, "partners": list(&book["partners"], key),
        })
    });
    all.filter(|row| want.is_empty() || found(row, &want)).collect()
}

fn found(row: &Value, want: &str) -> bool {
    let own = ["vendor", "vendor_label", "account"].iter().map(|k| text(row, k));
    let who = list(row, "partners").iter().flat_map(|p| [text(p, "name"), text(p, "device")]);
    own.chain(who).any(|s| s.to_lowercase().contains(want))
}

fn state_text(row: &Value) -> String {
    let windows = list(row, "windows");
    let out = windows.iter().find(|w| w["slot"] == row["window"] && !row["window"].is_null());
    let state = match (text(row, "state"), out) {
        ("exhausted", Some(w)) => format!("{}額度用完，{} 重置", text(w, "label"), taipei(text(w, "resets_at"))),
        ("stale", Some(w)) => format!("上次讀到{}額度用完，但那是很久以前讀的，可能已經變了", text(w, "label")),
        ("stale", None) => "這是很久以前讀的，可能已經變了".into(),
        ("ok", _) => "還有額度".into(),
        _ if !windows.is_empty() && windows.iter().all(|w| w["reset_since"] == true) => "已重置，待更新".into(),
        _ => "額度讀不到".into(),
    };
    if row["lapsed"] == true { format!("訂閱已失效；{state}") } else { state }
}

fn window_text(w: &Value) -> String {
    if w["reset_since"] == true {
        return format!("  {}已重置，待更新", text(w, "label"));
    }
    let reset = if w["resets_at"].is_null() { String::new() } else { format!("，{} 重置", taipei(text(w, "resets_at"))) };
    let on = if text(w, "read_on").is_empty() { String::new() } else { format!("，{}", text(w, "read_on")) };
    format!("  {}剩 {}%{reset}（{} 讀的{on}）", text(w, "label"), w["left_pct"], taipei(text(w, "read_at")))
}

fn partner_text(p: &Value) -> String {
    if text(p, "device").is_empty() { text(p, "name").into() } else { format!("{}（{}）", text(p, "name"), text(p, "device")) }
}

fn lines(row: &Value) -> Vec<String> {
    let plan = if text(row, "plan").is_empty() { String::new() } else { format!("（{}）", text(row, "plan")) };
    let mut out = vec![format!("{} {}{plan}：{}", text(row, "vendor_label"), text(row, "account"), state_text(row))];
    out.extend(list(row, "windows").iter().map(window_text));
    let who: Vec<String> = list(row, "partners").iter().map(partner_text).collect();
    out.push(if who.is_empty() { "  目前沒有夥伴在用".into() } else { format!("  正在用的夥伴：{}", who.join("、")) });
    out
}

pub(super) fn report(book: &Value, filter: &str, now: i64) -> Vec<String> {
    let read_at = book["read_at_ms"].as_i64().unwrap_or(0);
    let old = if now - read_at > OLD_LIST_MS { "。要最新的，在這台打開 ASN 的「設定」帳號頁" } else { "" };
    let rows = rows(book, filter, now);
    let mut out = vec![format!("這台在 {} 讀到的帳號列表（時間都是台北時間）{old}", when(&book["read_at_ms"]).map_or(String::new(), |t| taipei(&t)))];
    if rows.is_empty() {
        out.push(if filter.trim().is_empty() { "還沒有帳號" } else { "沒有符合的帳號" }.into());
    }
    out.extend(rows.iter().flat_map(lines));
    out
}

pub async fn main(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    let (mut json_out, mut filter) = (false, String::new());
    for a in argv {
        match a.as_str() {
            "--help" | "-h" => {
                io.outln(USAGE);
                return Ok(0);
            }
            "--json" => json_out = true,
            s if s.starts_with("--") => return Err(Fail::new(1, format!("不認得的參數 {s}\n{USAGE}"))),
            s if filter.is_empty() => filter = s.to_string(),
            s => return Err(Fail::new(1, format!("關鍵字只能給一個（多了 {s}）\n{USAGE}"))),
        }
    }
    let (book, now) = (book(env)?, crate::heartbeat::now_ms() as i64);
    if json_out {
        io.outln(&json!({"read_at": when(&book["read_at_ms"]), "accounts": rows(&book, &filter, now)}).to_string());
    } else {
        for line in report(&book, &filter, now) {
            io.outln(&line);
        }
    }
    Ok(0)
}

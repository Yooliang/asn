//! `asn who`：列出同一個帳號底下所有夥伴的完整收件位址（節點/視窗名），寄信前不確定位址就先查（#320）。
//!   asn who [名字片段] [--json]
//! 每行：`H/asn西川  在線  家用機`（本機那台排最前、標「本機」）；離線的標「離線」，收不到信的標「只顯示」，
//! 背景運行（主控台視窗被隱藏，後端標 hidden）的標「背景運行」——照樣列出，跟電腦版名單一致（以前整列跳過，收得到信的夥伴反而查不到）。
//! 只讀後端名單（list），不讀任何信件內容；不需要認出呼叫視窗，所以 pi、無頭夥伴也能用。
use super::caller::{backend, identity, relay};
use super::env::Env;
use super::{Fail, Io, R};
use serde_json::{json, Value};

const USAGE: &str = "用法：
  asn who [名字片段] [--json]
  列出所有夥伴的完整收件位址（節點/視窗名）、在不在線、在哪台電腦、用哪個帳號、額度夠不夠。寄信時 --to 照第一欄寫。
  帳號那一欄：這台有帳號列表、又知道是哪個帳號時才有；各帳號剩多少看 asn quota。
  額度那一欄：只有同一個主人的夥伴才有，沒寫是沒有資料。
  名字片段：只列名字或位址含這段字的（不分大小寫）。--json：每位一個物件（address、node、name、online、device、receivable、background、here、account；不知道帳號是 null；有額度資料的多一個 quota）。";

const TIPS: &str = include_str!("../../../../shared/mail-tips.json");
const QUOTA_WORDS: &str = "/changing/status/quota";

#[derive(Debug, Clone, PartialEq)]
pub struct WhoRow {
    pub address: String,
    pub node: String,
    pub name: String,
    pub online: bool,
    pub device: String,
    pub receivable: bool,
    pub background: bool,
    pub here: bool,
    pub key: String,
    pub account: Option<String>,
    pub quota: Option<Value>,
}

pub fn who_rows(members: &Value, my_node: &str, filter: &str) -> Vec<WhoRow> {
    let want = filter.trim().to_lowercase();
    let mut rows = vec![];
    for m in members.as_array().into_iter().flatten() {
        let Some(node) = m.get("id").and_then(Value::as_str) else { continue };
        let device = m.get("name").and_then(Value::as_str).filter(|s| !s.trim().is_empty()).unwrap_or(node).to_string();
        for (key, online) in [("agents", true), ("offline_agents", false)] {
            for ag in m.get(key).and_then(Value::as_array).into_iter().flatten() {
                let Some(name) = ag.get("name").and_then(Value::as_str) else { continue };
                let address = format!("{node}/{name}");
                if !want.is_empty() && !address.to_lowercase().contains(&want) && !device.to_lowercase().contains(&want) {
                    continue;
                }
                let receivable = ag.get("receivable").and_then(Value::as_bool) != Some(false);
                let background = ag.get("hidden").and_then(Value::as_bool) == Some(true);
                rows.push(WhoRow { address, node: node.to_string(), name: name.to_string(), online, device: device.clone(), receivable, background, here: node == my_node, key: ag.get("partner_id").and_then(Value::as_str).map(|id| format!("{node}/{id}")).unwrap_or_default(), account: None, quota: ag.get("quota").filter(|q| q.is_object()).cloned() });
            }
        }
    }
    rows.sort_by(|a, b| b.here.cmp(&a.here).then_with(|| a.address.to_lowercase().cmp(&b.address.to_lowercase())));
    rows.dedup_by(|a, b| a.address == b.address);
    rows
}

fn short_taipei(at: &str) -> Option<String> {
    let full = super::room::taipei(at);
    let (_, day_time) = full.split_once('/').filter(|_| full != at)?;
    day_time.rsplit_once(':').map(|(minute, _)| minute.to_string())
}

pub fn quota_text(q: &Value) -> String {
    let words: Value = serde_json::from_str(TIPS).expect("shared/mail-tips.json");
    let word = |k: &str| words.pointer(QUOTA_WORDS).and_then(|w| w.get(k)).and_then(Value::as_str);
    let resets = q.get("resets_at").and_then(Value::as_str).and_then(short_taipei);
    let state = match (q.get("state").and_then(Value::as_str).unwrap_or(""), &resets) {
        ("exhausted", None) => "exhausted_no_reset",
        (s, _) => s,
    };
    word(state).or_else(|| word("unknown")).unwrap_or_default().replace("{resets}", resets.as_deref().unwrap_or_default())
}

pub fn who_line(r: &WhoRow) -> String {
    let mut tags = vec![if r.online { "在線" } else { "離線" }];
    if !r.receivable {
        tags.push("只顯示");
    }
    if r.background {
        tags.push("背景運行");
    }
    let here = if r.here { "（本機）" } else { "" };
    let account = r.account.as_ref().map(|a| format!("\t{a}")).unwrap_or_default();
    let quota = r.quota.as_ref().map(|q| format!("\t{}", quota_text(q))).unwrap_or_default();
    format!("{}\t{}\t{}{here}{account}{quota}", r.address, tags.join("、"), r.device)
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
            s if s.starts_with("--") => return Err(Fail::new(1, format!("不認得的參數 {s}\n{}", USAGE))),
            s if filter.is_empty() => filter = s.to_string(),
            s => return Err(Fail::new(1, format!("名字片段只能給一個（多了 {s}）\n{}", USAGE))),
        }
    }
    let id = identity(env, true)?;
    let r = relay(&id, "").list_with_quota().await.map_err(backend)?;
    let mut rows = who_rows(r.get("members").unwrap_or(&Value::Null), &id.node, &filter);
    if let Ok(book) = super::quota::book(env) {
        rows.iter_mut().for_each(|row| row.account = super::quota::account_of(&book, &row.key).map(String::from));
    }
    if json_out {
        let v: Vec<Value> = rows
            .iter()
            .map(|r| {
                let mut v = json!({"address": r.address, "node": r.node, "name": r.name, "online": r.online, "device": r.device, "receivable": r.receivable, "background": r.background, "here": r.here, "account": r.account});
                if let Some(q) = &r.quota {
                    v["quota"] = q.clone();
                }
                v
            })
            .collect();
        io.outln(&Value::Array(v).to_string());
    } else if rows.is_empty() {
        io.outln(if filter.is_empty() { "名單是空的" } else { "沒有符合的夥伴" });
    } else {
        for r in &rows {
            io.outln(&who_line(r));
        }
    }
    Ok(0)
}

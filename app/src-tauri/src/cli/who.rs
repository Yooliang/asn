use super::caller::{backend, identity, relay};
use super::env::Env;
use super::room_pair::{code_to_open, partner_of, Rooms};
use super::{Fail, Io, R};
use crate::i18n;
use crate::partner::id::PartnerId;
use serde_json::{json, Value};

const USAGE: &str = "用法：
  asn who [名字片段] [--json]
  列出所有夥伴的完整收件位址（節點/視窗名）、在不在線、在哪台電腦、用哪個帳號。寄信時 --to 照第一欄寫。
  帳號那一欄：這台有帳號列表、又知道是哪個帳號時才有；額度看 asn quota。
  名字片段：只列名字或位址含這段字的（不分大小寫）。--json：每位一個物件（address、node、name、online、device、receivable、background、here、account、partner_id、open、room；不知道帳號是 null）。";

fn usage() -> String {
    format!("{USAGE}\n{}", i18n::text("zh-Hant", "who.usage_codes", &[]))
}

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
    pub partner_id: Option<PartnerId>,
    pub open: Option<String>,
    pub room: Option<String>,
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
                let partner_id = partner_of(ag);
                rows.push(WhoRow { address, node: node.to_string(), name: name.to_string(), online, device: device.clone(), receivable, background, here: node == my_node, key: ag.get("partner_id").and_then(Value::as_str).map(|id| format!("{node}/{id}")).unwrap_or_default(), account: None, partner_id, open: None, room: None });
            }
        }
    }
    rows.sort_by(|a, b| b.here.cmp(&a.here).then_with(|| a.address.to_lowercase().cmp(&b.address.to_lowercase())));
    rows.dedup_by(|a, b| a.address == b.address);
    rows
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
    let open = r.open.as_ref().map(|id| format!("\t{}", i18n::text("zh-Hant", "who.code", &[("id", id)]))).unwrap_or_default();
    let room = r.room.as_ref().map(|room| format!("\t{}", i18n::text("zh-Hant", "who.room", &[("room", room)]))).unwrap_or_default();
    format!("{}\t{}\t{}{here}{account}{open}{room}", r.address, tags.join("、"), r.device)
}

pub async fn main(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    let (mut json_out, mut filter) = (false, String::new());
    for a in argv {
        match a.as_str() {
            "--help" | "-h" => {
                io.outln(&usage());
                return Ok(0);
            }
            "--json" => json_out = true,
            s if s.starts_with("--") => return Err(Fail::new(1, format!("不認得的參數 {s}\n{}", usage()))),
            s if filter.is_empty() => filter = s.to_string(),
            s => return Err(Fail::new(1, format!("名字片段只能給一個（多了 {s}）\n{}", usage()))),
        }
    }
    let id = identity(env, true)?;
    let r = relay(&id, "").list().await.map_err(backend)?;
    let members = &r["members"];
    let mut rows = who_rows(members, &id.node, &filter);
    if !rows.is_empty() {
        let rooms = Rooms::known(env, &id, io).await;
        for row in &mut rows {
            row.open = code_to_open(members, &row.node, row.partner_id.as_ref());
            row.room = rooms.with(&row.partner_id.as_ref().map_or_else(|| format!("n:{}", row.address), |p| format!("p:{p}")));
        }
    }
    if let Ok(book) = super::quota::book(env) {
        rows.iter_mut().for_each(|row| row.account = super::quota::account_of(&book, &row.key).map(String::from));
    }
    if json_out {
        let v: Vec<Value> = rows
            .iter()
            .map(|r| json!({"address": r.address, "node": r.node, "name": r.name, "online": r.online, "device": r.device, "receivable": r.receivable, "background": r.background, "here": r.here, "account": r.account, "partner_id": r.partner_id.as_ref().map(PartnerId::to_string), "open": r.open, "room": r.room}))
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

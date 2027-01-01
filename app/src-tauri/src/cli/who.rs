use super::caller::{backend, find_caller, identity, relay, Caller};
use super::pair_rooms;
use super::env::Env;
use super::{Fail, Io, R};
use serde_json::{json, Value};

pub const OPEN_ROOM: &str = "--open-room";

const USAGE: &str = "用法：
  asn who [名字片段] [--json] [--open-room]
  列出所有夥伴的完整收件位址（節點/視窗名）、在不在線、在哪台電腦、用哪個帳號，最後是夥伴編號（p_…）和我跟他的一對一房間（dm-…，開過才有）。寄信用房間編號；還沒有就加 --open-room 開好，真的開不了才把第一欄給 --to。
  帳號那一欄：這台有帳號列表、又知道是哪個帳號時才有；額度看 asn quota。
  名字片段：只列名字、位址或電腦名稱含這段字的（不分大小寫），也可以給整個夥伴編號。--json：每位一個物件（address、node、name、online、device、receivable、background、here、account、partner_id、room；不知道的是 null）。--open-room：名單只剩一位（或片段就是某一位的名字、完整位址、夥伴編號）、還沒有房間時順便開好，最後一欄就有編號。";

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
    pub partner_id: Option<String>,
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
                let receivable = ag.get("receivable").and_then(Value::as_bool) != Some(false);
                let background = ag.get("hidden").and_then(Value::as_bool) == Some(true);
                let partner_id = ag.get("partner_id").and_then(Value::as_str).map(String::from);
                if !want.is_empty() && !address.to_lowercase().contains(&want) && !device.to_lowercase().contains(&want) && partner_id.as_ref() != Some(&want) {
                    continue;
                }
                rows.push(WhoRow { address, node: node.to_string(), name: name.to_string(), online, device: device.clone(), receivable, background, here: node == my_node, key: partner_id.as_ref().map(|id| format!("{node}/{id}")).unwrap_or_default(), account: None, partner_id, room: None });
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
    let ids: String = [&r.partner_id, &r.room].into_iter().flatten().map(|id| format!("\t{id}")).collect();
    format!("{}\t{}\t{}{here}{account}{ids}", r.address, tags.join("、"), r.device)
}

pub async fn main(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    list(argv, env, io, &|| find_caller(env, "查群組")).await
}

pub async fn list(argv: &[String], env: &Env, io: &mut Io<'_>, caller: &dyn Fn() -> R<Caller>) -> R<i32> {
    let (mut json_out, mut open_room, mut filter) = (false, false, String::new());
    for a in argv {
        match a.as_str() {
            "--help" | "-h" => {
                io.outln(USAGE);
                return Ok(0);
            }
            "--json" => json_out = true,
            OPEN_ROOM => open_room = true,
            s if s.starts_with("--") => return Err(Fail::new(1, format!("不認得的參數 {s}\n{}", USAGE))),
            s if filter.is_empty() => filter = s.to_string(),
            s => return Err(Fail::new(1, format!("名字片段只能給一個（多了 {s}）\n{}", USAGE))),
        }
    }
    let id = identity(env, true)?;
    let rl = relay(&id, "");
    let me = caller();
    let (r, pairs) = tokio::join!(rl.list(), async {
        match me {
            Ok(_) => rl.api("room_list", None).await,
            Err(_) => Ok(Value::Null),
        }
    });
    let r = r.map_err(backend)?;
    let mut rows = who_rows(r.get("members").unwrap_or(&Value::Null), &id.node, &filter);
    if let Ok(book) = super::quota::book(env) {
        rows.iter_mut().for_each(|row| row.account = super::quota::account_of(&book, &row.key).map(String::from));
    }
    match (&pairs, &me) {
        (Ok(list), Ok(me)) => {
            let member = pair_rooms::listed_member(&r["members"], &id.node, me);
            rows.iter_mut().for_each(|row| row.room = pair_rooms::mine(list, &member).find(|p| pair_rooms::is_with(p, row)).and_then(|p| p["room"].as_str()).map(String::from))
        }
        (Err(e), _) => {
            elog!("asn-cli who: room list not readable: {e}");
            io.errln(&crate::i18n::text("zh-Hant", "who.rooms_unread", &[]));
        }
        _ => {}
    }
    let not_open = if open_room { pair_rooms::open_only(&rl, &me, &mut rows, filter.trim()).await.err() } else { None };
    if json_out {
        let v: Vec<Value> = rows
            .iter()
            .map(|r| json!({"address": r.address, "node": r.node, "name": r.name, "online": r.online, "device": r.device, "receivable": r.receivable, "background": r.background, "here": r.here, "account": r.account, "partner_id": r.partner_id, "room": r.room}))
            .collect();
        io.outln(&Value::Array(v).to_string());
    } else if rows.is_empty() {
        io.outln(&if filter.is_empty() { crate::i18n::text("zh-Hant", "who.empty", &[]) } else { crate::i18n::text("zh-Hant", "who.no_match", &[]) });
    } else {
        for r in &rows {
            io.outln(&who_line(r));
        }
    }
    if let Some(why) = not_open {
        let said = crate::i18n::text("zh-Hant", "who.not_open", &[("why", &why.msg)]);
        match json_out {
            true => io.errln(&said),
            false => io.outln(&said),
        }
    }
    Ok(0)
}

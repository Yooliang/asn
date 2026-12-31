use super::caller::{backend, find_caller, http_status, identity, relay};
use super::env::Env;
use super::room_pair::{as_rooms, not_member, off, say, switched_on, tell_if_unknown, unlisted, whose};
use super::{Fail, Io, R};
use crate::bridge::attach::{normalize, notes_for};
use crate::bridge::rooms::{group_key, group_label};
use crate::ledger_desk::{ledger_list, ledger_read};
use crate::ledger_files::Ledger;
use crate::ledger_rooms::room_msg_of;
use crate::relay::{encode_component, valid_pair_room};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

const MAX_LAST: u64 = 200;

const USAGE: &str = "用法：
  asn room --rooms                                       列出我在的群組、一對一房間與新訊息數
  asn room --room-read <群組id|群組名|一對一房間編號 dm-…> [--last N | --since SEQ] [--json]
  asn room open <夥伴編號 | me>                           開一對一房間、印出房間編號（見 asn room open --help）
  asn room confirm-request --room <群組> --kind <類別> --summary \"…\"   危險操作前請主人確認（見 asn room confirm-request --help）
  asn room confirm-status <id> [--peek]                  查主人有沒有放行
  asn room card-use --room <群組> --seq <訊息序號> --kind ask|exec   AI 扣受邀者的卡（見 asn room card-use --help）
  asn room card-request --room <群組> --seq <訊息序號> --summary \"…\"   要動手前請對方送出執行卡（見 asn room card-request --help）
    --last N     最近 N 則（預設 20，最多 {MAX_LAST}）
    --since SEQ  第 SEQ 則之後的（最多 {MAX_LAST} 則）
    --json       每則一行 JSON（seq/from/from_name/trust/at/mentions/body；後台有給標示時多 from_label：自己帳號的夥伴「夥伴名（設備名）」；對方真的送出執行卡的那則多 card_request：short／seq／status）
只讀、不改已讀；身分（節點~視窗名）自動判定，不能自填。";

fn usage() -> String {
    USAGE.replace("{MAX_LAST}", &MAX_LAST.to_string())
}

#[derive(Debug, Default, PartialEq)]
pub struct Args {
    pub rooms: bool,
    pub read: Option<String>,
    pub last: Option<u64>,
    pub since: Option<u64>,
    pub json: bool,
    pub help: bool,
}

pub fn parse_args(argv: &[String]) -> R<Args> {
    let mut a = Args::default();
    let mut i = 0;
    let int = |k: &str, v: Option<&String>| -> R<u64> {
        match v {
            Some(s) if !s.is_empty() && s.len() <= 9 && s.bytes().all(|b| b.is_ascii_digit()) => Ok(s.parse().unwrap_or(0)),
            _ => Err(Fail::new(1, format!("{k} 要是非負整數\n{}", usage()))),
        }
    };
    while i < argv.len() {
        let k = argv[i].as_str();
        let missing = || Fail::new(1, format!("{k} 缺少參數\n{}", usage()));
        match k {
            "--rooms" => a.rooms = true,
            "--room-read" => {
                i += 1;
                a.read = Some(argv.get(i).cloned().ok_or_else(missing)?);
            }
            "--last" => {
                i += 1;
                a.last = Some(int(k, argv.get(i)).map_err(|e| if argv.get(i).is_none() { missing() } else { e })?);
            }
            "--since" => {
                i += 1;
                a.since = Some(int(k, argv.get(i)).map_err(|e| if argv.get(i).is_none() { missing() } else { e })?);
            }
            "--json" => a.json = true,
            "--help" | "-h" => a.help = true,
            _ => return Err(Fail::new(1, format!("不認得的參數 {k}\n{}", usage()))),
        }
        i += 1;
    }
    if a.help {
        return Ok(a);
    }
    if a.rooms == a.read.is_some() {
        return Err(Fail::new(1, format!("--rooms 與 --room-read 要二選一\n{}", usage())));
    }
    if a.rooms && (a.last.is_some() || a.since.is_some() || a.json) {
        return Err(Fail::new(1, format!("--last／--since／--json 只用在 --room-read\n{}", usage())));
    }
    if a.last.is_some() && a.since.is_some() {
        return Err(Fail::new(1, format!("--last 與 --since 只能擇一\n{}", usage())));
    }
    if let Some(n) = a.last {
        if !(1..=MAX_LAST).contains(&n) {
            return Err(Fail::new(1, format!("--last 要在 1～{MAX_LAST}")));
        }
    }
    Ok(a)
}

/// GET 一個唯讀動作；403／404 換成給人看的訊息（結束碼 3）
async fn call(rl: &crate::relay::Relay, query: &str) -> R<Value> {
    match rl.api(query, None).await {
        Ok(v) => Ok(v),
        Err(e) => match http_status(&e) {
            Some(403) => {
                let why = e.split("HTTP 403").nth(1).map(str::trim).filter(|s| !s.is_empty()).unwrap_or("forbidden");
                Err(Fail::new(3, format!("被擋：不是這個群組的成員（{why}）")))
            }
            Some(404) => Err(Fail::new(3, "找不到這個群組")),
            _ => Err(backend(e)),
        },
    }
}

fn seen_file(work_dir: &Path) -> PathBuf {
    work_dir.join("room-seen.json")
}
fn read_seen(work_dir: &Path) -> Map<String, Value> {
    std::fs::read_to_string(seen_file(work_dir)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}
fn write_seen(work_dir: &Path, seen: &Map<String, Value>) {
    let f = seen_file(work_dir);
    let _ = std::fs::create_dir_all(work_dir);
    let _ = crate::settings::atomic::write(&f, serde_json::to_string(seen).unwrap_or_default().as_bytes(), crate::settings::atomic::STATE);
}

struct LedgerBook {
    ledger: Ledger,
    member: String,
}

impl LedgerBook {
    fn ask_backend(io: &mut Io<'_>, said: &mut bool, got: &Value) -> bool {
        match got["error"].as_str() {
            None => false,
            Some("not_member") => true,
            Some(why) => {
                if !std::mem::replace(said, true) {
                    io.errln(&crate::i18n::text("zh-Hant", "room.ledger_unreadable", &[("why", why)]));
                }
                true
            }
        }
    }

    fn fresh(&self, rooms: &[&Value], io: &mut Io<'_>) -> Vec<(String, u64)> {
        let mut said = false;
        let got = ledger_list(&self.ledger, &self.member);
        if Self::ask_backend(io, &mut said, &got) {
            return Default::default();
        }
        let mut counted = Vec::new();
        for r in got["rooms"].as_array().into_iter().flatten() {
            let Some(id) = r["room"].as_str() else { continue };
            let Some(last) = rooms.iter().find(|x| x["id"] == id).and_then(|x| x["last_seq"].as_u64()) else { continue };
            if Self::ask_backend(io, &mut said, r) || !r["missing"].is_null() || self.read(id, last.saturating_sub(1), last, &mut said, io).is_none() {
                continue;
            }
            if let Some(n) = r["fresh"].as_u64() {
                counted.push((id.to_string(), n));
            }
        }
        counted
    }

    fn read(&self, room: &str, since: u64, to: u64, said: &mut bool, io: &mut Io<'_>) -> Option<Vec<Value>> {
        if to <= since {
            return Some(Vec::new());
        }
        let got = ledger_read(&self.ledger, &json!({ "room": room }), &self.member, &json!({ "from": since + 1, "to": to }));
        if Self::ask_backend(io, said, &got) || got["missing"].as_array().is_some_and(|m| !m.is_empty()) {
            return None;
        }
        let rows = got["messages"].as_array().cloned().unwrap_or_default();
        if !rows.iter().all(|r| r["msg"].is_object() && r["own"].is_object()) {
            return None;
        }
        let msgs: Vec<Value> = rows.iter().map(room_msg_of).collect();
        msgs.last().and_then(|m| m["seq"].as_u64()).filter(|top| *top >= to).map(|_| msgs)
    }
}

fn label(r: &Value) -> String {
    let name = r["name"].as_str().unwrap_or("");
    if r["pair"] == true { name.to_string() } else { group_label(name) }
}

fn one_line(s: &str, n: usize) -> String {
    let t = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.chars().count() > n { format!("{}…", t.chars().take(n).collect::<String>()) } else { t }
}

fn titled<'a>(rooms: &[&'a Value], same: impl Fn(&str) -> bool) -> Vec<&'a Value> {
    rooms.iter().copied().filter(|r| r.get("name").and_then(Value::as_str).is_some_and(|n| same(n))).collect()
}

pub(super) async fn my_room_id(rl: &crate::relay::Relay, my_key: &str, me: &super::caller::Caller, want: &str) -> R<String> {
    let list = rl.api("room_list", None).await.map_err(backend)?;
    let rooms = list.get("rooms").and_then(Value::as_array).cloned().unwrap_or_default();
    let mine = |r: &Value| r.get("mine").and_then(Value::as_array).map(|m| m.iter().any(|x| x.get("member").and_then(Value::as_str) == Some(my_key))).unwrap_or(false);
    let joined: Vec<&Value> = rooms.iter().filter(|r| mine(r)).collect();
    let Some(room) = pick_room(&joined, want)? else {
        return Err(Fail::new(3, format!("找不到「{want}」或你（{}）不在這個群組；用 asn room --rooms 看你在的群組", me.name)));
    };
    Ok(room.get("id").and_then(Value::as_str).unwrap_or("").to_string())
}

pub(crate) fn pick_room<'a>(rooms: &[&'a Value], want: &str) -> Result<Option<&'a Value>, Fail> {
    if let Some(r) = rooms.iter().copied().find(|r| r.get("id").and_then(Value::as_str) == Some(want)) {
        return Ok(Some(r));
    }
    let mut hits = titled(rooms, |n| n == want);
    if hits.is_empty() {
        let loose = group_key(want).to_lowercase();
        hits = titled(rooms, |n| !loose.is_empty() && group_key(n).to_lowercase() == loose);
    }
    if hits.len() > 1 {
        let ids: Vec<&str> = hits.iter().filter_map(|r| r.get("id").and_then(Value::as_str)).collect();
        return Err(Fail::new(3, format!("有兩個以上同名的群組，請改用群組代號：{}", ids.join("、"))));
    }
    Ok(hits.pop())
}

/// 後台算好的標示（自己帳號的夥伴「夥伴名（設備名）」、別的帳號的夥伴「夥伴名（主人名）」），清理過才印
fn display_label(m: &Value) -> Option<String> {
    m.get("from_display_label").and_then(Value::as_str).map(crate::bridge::rooms::clean_label).filter(|s| !s.is_empty())
}

pub(super) fn from_text(m: &Value) -> String {
    if let Some(l) = display_label(m) {
        return l;
    }
    if let Some(n) = m.get("from_name").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        return n.to_string();
    }
    match m.get("from").and_then(Value::as_str) {
        Some("~owner") => "主人".into(),
        Some(f) => f.replace('~', "/"),
        None => String::new(),
    }
}

/// ISO 8601 → 毫秒（失敗 None）。支援 Z 與 ±hh:mm
fn parse_iso_ms(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 19 || b[4] != b'-' || b[7] != b'-' || !(b[10] == b'T' || b[10] == b' ') || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (n(0..4)?, n(5..7)?, n(8..10)?, n(11..13)?, n(14..16)?, n(17..19)?);
    let mut i = 19;
    let mut ms = 0i64;
    if b.get(i) == Some(&b'.') {
        let st = i + 1;
        i = st;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        let frac = &s[st..i];
        ms = format!("{:0<3}", &frac[..frac.len().min(3)]).parse().ok()?;
    }
    let off = match b.get(i) {
        None | Some(b'Z') | Some(b'z') => 0,
        Some(&c @ (b'+' | b'-')) => {
            let hh = s.get(i + 1..i + 3)?.parse::<i64>().ok()?;
            let mm = s.get(i + 4..i + 6).and_then(|x| x.parse::<i64>().ok()).unwrap_or(0);
            (hh * 60 + mm) * if c == b'-' { -1 } else { 1 }
        }
        _ => return None,
    };
    // days from civil
    let (yy, mm) = if mo <= 2 { (y - 1, mo + 9) } else { (y, mo - 3) };
    let era = yy.div_euclid(400);
    let yoe = yy.rem_euclid(400);
    let doy = (153 * mm + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(((days * 24 + h) * 60 + mi - off) * 60_000 + se * 1000 + ms)
}

/// 台北時間（UTC+8）「2026/10/21 18:30:00」（和 zh-TW、hour12:false 的顯示一致）；解析失敗原樣回傳
pub fn taipei(at: &str) -> String {
    let Some(ms) = parse_iso_ms(at) else { return at.to_string() };
    let secs = ms.div_euclid(1000) + 8 * 3600;
    let (days, rem) = (secs.div_euclid(86400), secs.rem_euclid(86400));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y}/{m}/{d} {:02}:{:02}:{:02}", rem / 3600, rem % 3600 / 60, rem % 60)
}

fn body_text(m: &Value, cmd: Option<&str>, crlf_to_lf: bool) -> String {
    let raw = m.get("body").and_then(Value::as_str).unwrap_or("");
    let body = if crlf_to_lf { raw.replace("\r\n", "\n") } else { raw.to_string() };
    notes_for(&body, &normalize(m.get("attachments")), cmd)
}

pub fn format_message(m: &Value, cmd: Option<&str>) -> String {
    let at = m.get("at").and_then(Value::as_str).map(taipei).unwrap_or_default();
    let body = body_text(m, cmd, true).split('\n').collect::<Vec<_>>().join("\n    ");
    format!("#{} {at} {}（{}）：\n    {body}", m.get("seq").and_then(Value::as_i64).unwrap_or(0), from_text(m), m.get("trust").and_then(Value::as_str).unwrap_or(""))
}

pub(crate) fn card_request_of(m: &Value) -> Option<Value> {
    let c = m.get("card_request")?.as_object()?;
    let short = c.get("short").and_then(Value::as_str).filter(|s| !s.is_empty() && s.chars().all(|ch| ch.is_ascii_hexdigit()))?;
    let status = c.get("status").and_then(Value::as_str).filter(|s| s.chars().all(|ch| ch.is_ascii_lowercase()))?;
    let seq = c.get("seq").and_then(Value::as_u64)?;
    Some(json!({"short": short, "seq": seq, "status": status}))
}

fn json_line(m: &Value, cmd: Option<&str>) -> String {
    let atts = normalize(m.get("attachments"));
    let s = |k: &str| serde_json::to_string(m.get(k).and_then(Value::as_str).map(Value::from).as_ref().unwrap_or(&Value::Null)).unwrap_or_default();
    let mut o = format!(
        "{{\"seq\":{},\"from\":{},\"from_name\":{},\"trust\":{},\"at\":{},\"mentions\":{},\"body\":{}",
        m.get("seq").and_then(Value::as_i64).unwrap_or(0),
        s("from"),
        s("from_name"),
        s("trust"),
        s("at"),
        serde_json::to_string(m.get("mentions").filter(|v| v.is_array()).unwrap_or(&json!([]))).unwrap_or_default(),
        serde_json::to_string(&body_text(m, cmd, false)).unwrap_or_default()
    );
    if let Some(l) = display_label(m) {
        o.push_str(&format!(",\"from_label\":{}", serde_json::to_string(&l).unwrap_or_default()));
    }
    if !atts.is_empty() {
        o.push_str(&format!(",\"attachments\":[{}]", atts.iter().map(super::recv::attachment_json).collect::<Vec<_>>().join(",")));
    }
    if let Some(cr) = card_request_of(m) {
        o.push_str(&format!(",\"card_request\":{cr}"));
    }
    o.push('}');
    o
}

pub async fn main(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    if let Some(sub) = argv.first().map(String::as_str).filter(|s| matches!(*s, "confirm-request" | "confirm-status")) {
        return super::confirm::main(sub, &argv[1..], env, io).await;
    }
    if argv.first().map(String::as_str) == Some("card-use") {
        return super::card::main(&argv[1..], env, io).await;
    }
    if argv.first().map(String::as_str) == Some("card-request") {
        return super::card_request::main(&argv[1..], env, io).await;
    }
    if argv.first().map(String::as_str) == Some("open") {
        return super::room_pair::open(&argv[1..], env, io).await;
    }
    let a = parse_args(argv)?;
    if a.help {
        io.outln(&usage());
        return Ok(0);
    }
    let id = identity(env, true)?;
    let me = find_caller(env, "查群組")?;
    let my_key = format!("{}~{}", id.node, me.name);
    let rl = relay(&id, &me.name);
    let cmd = env.prefix("attach");
    let list = call(&rl, "room_list").await?;
    let mine: Vec<&Value> = list
        .get("rooms")
        .and_then(Value::as_array)
        .map(|rs| rs.iter().filter(|r| r.get("mine").and_then(Value::as_array).map(|m| m.iter().any(|x| x.get("member").and_then(Value::as_str) == Some(my_key.as_str()))).unwrap_or(false)).collect())
        .unwrap_or_default();
    let book = switched_on(&list).then(|| LedgerBook { ledger: Ledger::at(&env.person_home("ledger")), member: whose(env, &id.node, &me) });
    let pairs = book.as_ref().map(|b| as_rooms(&list, &b.member, &me.name)).unwrap_or_default();
    let mut seen = if book.is_some() { Map::new() } else { read_seen(&id.work_dir) };
    let seen_of = |r: &Value, seen: &Map<String, Value>| -> u64 {
        let rid = r.get("id").and_then(Value::as_str).unwrap_or("");
        let local = seen.get(&format!("{rid}|{my_key}")).and_then(Value::as_u64).unwrap_or(0);
        let remote = r.get("mine").and_then(Value::as_array).and_then(|m| m.iter().find(|x| x.get("member").and_then(Value::as_str) == Some(my_key.as_str()))).and_then(|x| x.get("read_seq")).and_then(Value::as_u64).unwrap_or(0);
        local.max(remote)
    };

    if a.rooms {
        if let Some(b) = &book {
            tell_if_unknown(&list, &b.member, io);
        }
        let all: Vec<&Value> = mine.iter().copied().chain(&pairs).collect();
        if all.is_empty() {
            io.outln(&if book.is_some() { say("room.none_yet", &[("me", &my_key)]) } else { format!("（{my_key} 目前不在任何群組）") });
            return Ok(0);
        }
        let counted = book.as_ref().map(|b| b.fresh(&all, io)).unwrap_or_default();
        for r in &all {
            let last_seq = r.get("last_seq").and_then(Value::as_u64).unwrap_or(0);
            let rid = r.get("id").and_then(Value::as_str).unwrap_or("");
            let fresh = counted.iter().find(|(id, _)| id == rid).map(|(_, n)| *n).or_else(|| r["fresh"].as_u64()).unwrap_or_else(|| last_seq.saturating_sub(seen_of(r, &seen)));
            let last = match r.get("last_body").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                Some(b) => format!("　最後：{}{}", if r.get("last_from_kind").and_then(Value::as_str) == Some("system") { String::new() } else { format!("{}：", r.get("last_from_name").and_then(Value::as_str).unwrap_or("")) }, one_line(b, 60)),
                None => String::new(),
            };
            io.outln(&format!("{}　{}　共 {last_seq} 則，新訊息 {fresh} 則{last}", r.get("id").and_then(Value::as_str).unwrap_or(""), label(r)));
        }
        let cmd = env.prefix("room").unwrap_or_else(|| "asn room".into());
        io.outln(&if pairs.is_empty() { format!("看內容：{cmd} --room-read <群組id> --last 20") } else { say("room.read_hint", &[("cmd", &cmd)]) });
        return Ok(0);
    }

    let want = a.read.clone().unwrap_or_default();
    let want = want.trim();
    let pair = valid_pair_room(want);
    if pair && book.is_none() {
        return Err(off());
    }
    let stand_in = pair.then(|| unlisted(want));
    let found = if pair { pairs.iter().find(|r| r["id"] == want).or(stand_in.as_ref()) } else { pick_room(&mine, want)? };
    let Some(room) = found else {
        return Err(Fail::new(3, format!("找不到「{want}」或你（{my_key}）不在這個群組；用 --rooms 看你在的群組")));
    };
    let rid = room.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    let rname = if pair { label(room) } else { format!("群組 {}", label(room)) };
    let last_seq = room.get("last_seq").and_then(Value::as_u64).unwrap_or(0);
    let n = if a.since.is_some() { MAX_LAST } else { a.last.unwrap_or(20) };
    let since = match a.since {
        Some(s) => s,
        None => last_seq.saturating_sub(n),
    };
    let listed = room["last_seq"].is_u64();
    let kept = book.as_ref().filter(|_| listed).and_then(|b| b.read(&rid, since, since.saturating_add(n).min(last_seq), &mut false, io));
    let short = |msgs: &Vec<Value>| pair && a.since.is_none() && (msgs.len() as u64) < n.min(last_seq);
    let res = match kept.filter(|msgs| !short(msgs)) {
        Some(msgs) => json!({ "messages": msgs, "last_seq": last_seq }),
        None if pair => {
            let which = a.since.map_or_else(|| "tail=1".to_string(), |s| format!("since={s}"));
            rl.api(&format!("room_read&room={rid}&as_agent={}&{which}&limit={n}&mark=0", encode_component(&me.name)), None).await.map_err(|e| if super::send_pair::gone(&e) { not_member() } else { backend(e) })?
        }
        None => call(&rl, &format!("room_read&room={}&as_agent={}&since={since}&limit={n}", encode_component(&rid), encode_component(&me.name))).await?,
    };
    let mut msgs: Vec<&Value> = res.get("messages").and_then(Value::as_array).map(|m| m.iter().filter(|m| pair || m.get("seq").and_then(Value::as_u64).unwrap_or(0) > since).collect()).unwrap_or_default();
    msgs.sort_by_key(|m| m.get("seq").and_then(Value::as_u64).unwrap_or(0));
    let top = msgs.last().and_then(|m| m.get("seq").and_then(Value::as_u64));
    if !a.json {
        let first = msgs.first().filter(|_| pair).and_then(|m| m["seq"].as_u64()).unwrap_or(since + 1);
        let total = res.get("last_seq").and_then(Value::as_u64).unwrap_or(last_seq);
        let range = if pair && msgs.is_empty() { String::new() } else { format!("第 {first}～{} 則，", top.unwrap_or(since)) };
        io.outln(&format!("[{rname}]（{rid}）{range}共 {total} 則"));
    }
    for m in &msgs {
        io.outln(&if a.json { json_line(m, cmd.as_deref()) } else { format_message(m, cmd.as_deref()) });
    }
    if !a.json && msgs.is_empty() {
        io.outln("（沒有訊息）");
    }
    if book.is_none() {
        if let Some(top) = top {
            let k = format!("{rid}|{my_key}");
            if top > seen.get(&k).and_then(Value::as_u64).unwrap_or(0) {
                seen.insert(k, json!(top));
                write_seen(&id.work_dir, &seen);
            }
        }
    }
    Ok(0)
}

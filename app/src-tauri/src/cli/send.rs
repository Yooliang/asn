use super::caller::{backend, backend_and, find_caller, identity, relay, whoami, whoami_json, Caller};
use super::env::Env;
use super::upload::{attachment_text, prepare_files, tall_image_hint, upload_items, EXIT_ATTACH_MISSING, MAX_FILES};
use super::{Fail, Io, R};
use crate::attach::{missing_attachment_names, missing_attachments_message, room_missing_message};
use crate::bridge::core::sent_mark_name;
use serde_json::{json, Value};
use std::path::Path;
use super::send_pair::{refused, said, turned_down, Talk};
use super::unsure::{mark_name, no_answer, Unsure, MAYBE_POSTED, MAYBE_SENT};

const MAX_BODY: usize = 20000;

pub(super) fn unmatched_note(r: &Value) -> Option<String> {
    Some(format!("提醒：{} 不在這個群組，這則沒有點到他，也不會交給別人。要找他請私訊，或請主持人把他加進群組。", names_in(r, "unmatched")?))
}
pub(super) fn over_limit_note(r: &Value) -> Option<String> {
    Some(format!("提醒：一則最多點名 8 位，{} 沒有點到。請再傳一則點他們。", names_in(r, "over_limit")?))
}
fn names_in(r: &Value, key: &str) -> Option<String> {
    let names: Vec<&str> = r.get(key).and_then(Value::as_array)?.iter().filter_map(Value::as_str).map(str::trim).filter(|n| !n.is_empty()).collect();
    (!names.is_empty()).then(|| names.join("、"))
}
pub(super) fn quota_note(r: &Value) -> Option<String> {
    let q = r.get("recipient_quota")?;
    if q.get("state").and_then(Value::as_str)? != "exhausted" {
        return None;
    }
    let base = "提醒：這封信已寄出，但對方額度可能不夠、已經停止回應。";
    match q.get("resets_at").and_then(Value::as_str) {
        Some(at) => Some(format!("{base}預計台北時間 {} 重置。", super::room::taipei(at))),
        None => Some(base.to_string()),
    }
}
const USAGE: &str = "用法：
  asn send (--room <一對一房間編號 dm-…> | 舊寫法 --to <節點/視窗名>) --body \"<內文>\" (--reply | --no-reply) [--reply-to <信件id，一對一房間也收房間序號>]
  asn send --room <群組id|群組名> --body \"<內文>\"
  --reply | --no-reply  寄給成員／視窗、一對一房間（含回信 --reply-to）時二選一、一定要給，兩個不能同時給：
                     --reply＝我在等對方回信（ASN 10 分鐘沒收到回覆會提醒）；--no-reply＝只是告知，不用回、不會提醒。
                     結果以欄位送給後端，不會在內文加標記。--room 群組本來就不計時，給了會忽略（印一行說明）。--pair <dm-…> 跟 --room 給一對一房間一樣，給外掛用：舊版 asn 不認得，會直接擋下。
  --body-file <檔>   內文從檔案讀；--body -  內文從 stdin 讀
  --file <路徑>      附件，可重複，一封至多 {MAX_FILES} 個（--to、--room 都能用；內文可省略，只有附件時內文就是附件清單）。
                     照片收 png、jpg、webp（png、jpg 會自動轉成 webp、太大會縮小；webp 原檔寄出，至多 5 MB）；
                     一般檔案收 pdf、txt、md、json、csv、zip、docx、xlsx、pptx（25 MB），可執行檔、腳本一律擋。
                     檢查全在本機先做，任何一個不合格或上傳失敗都不寄信。收的人用 asn attach --id <編號> 下載。
  --whoami           不寄信，印出父行程鏈、session 對照、節點判定（除錯用）
  --whoami --json    {WHOAMI_JSON}
一對一房間編號：信上有就照抄；沒有就 asn who <名字> --open-room，那一列最後就是。舊寫法 --to 之後會停收，信上沒有房間編號時才用。不能寄給自己這個視窗。
--to 只寫視窗名、而它不是成員代號時：本機剛好有一個同名視窗就改寄它（stderr 說明）；否則列出各電腦的同名視窗請你寫完整位址。
內文至多 {MAX_BODY} 字。寄件人（視窗名）由本程式自動判定，不能自填；信任一律是 member。";

fn usage() -> String {
    USAGE.replace("{WHOAMI_JSON}", &crate::i18n::text("zh-Hant", "cli.whoami_json_usage", &[("id", "partner_id")])).replace("{MAX_FILES}", &MAX_FILES.to_string()).replace("{MAX_BODY}", &MAX_BODY.to_string())
}

fn unknown(k: &str) -> Fail {
    Fail::new(1, format!("不認得的參數 {k}\n{}", usage()))
}

#[derive(Debug, Default, PartialEq)]
pub struct Args {
    pub to: Option<String>,
    pub room: Option<String>,
    pub pair: Option<String>,
    pub body: Option<String>,
    pub body_file: Option<String>,
    pub reply_to: Option<String>,
    pub files: Vec<String>,
    pub reply: bool,
    pub no_reply: bool,
    pub whoami: bool,
    pub json: bool,
    pub help: bool,
}

pub fn parse_args(argv: &[String]) -> R<Args> {
    let mut a = Args::default();
    let mut i = 0;
    while i < argv.len() {
        let k = argv[i].as_str();
        let mut need = || -> R<String> {
            i += 1;
            argv.get(i).cloned().ok_or_else(|| Fail::new(1, format!("{k} 缺少參數\n{}", usage())))
        };
        match k {
            "--to" => a.to = Some(need()?),
            "--room" => a.room = Some(need()?),
            "--pair" => a.pair = Some(need()?),
            "--body" => a.body = Some(need()?),
            "--body-file" => a.body_file = Some(need()?),
            "--reply-to" => a.reply_to = Some(need()?),
            "--file" => a.files.push(need()?),
            "--reply" => a.reply = true,
            "--no-reply" => a.no_reply = true,
            "--whoami" => a.whoami = true,
            "--json" => a.json = true,
            "--help" | "-h" => a.help = true,
            _ => return Err(unknown(k)),
        }
        i += 1;
    }
    Ok(a)
}

/// 要不要回信：--to 一定要二選一；回傳（要送給後端的 expects_reply, 要印給呼叫者的一行說明）。
/// 群組（--room）不計時：旗標忽略（None、不送欄位）。兩個旗標互相矛盾一律報錯。
pub fn resolve_reply_flag(reply: bool, no_reply: bool, room: bool) -> R<(Option<bool>, String)> {
    if reply && no_reply {
        return Err(Fail::new(1, format!("--reply 與 --no-reply 不能同時給（一個說要等回信、一個說只是告知）\n{}", usage())));
    }
    if room {
        let note = if reply || no_reply { "群組訊息本來就不計時，--reply／--no-reply 不適用，已忽略" } else { "" };
        return Ok((None, note.to_string()));
    }
    if !reply && !no_reply {
        return Err(Fail::new(1, format!("請說明要不要回信：等對方回就加 --reply，只是告知就加 --no-reply\n{}", usage())));
    }
    Ok((Some(reply), String::new()))
}

use crate::attach::is_uuid;

fn valid_id(s: &str) -> bool {
    crate::identity::valid_id(s)
}

/// 視窗直接回信（--reply-to）後在本機留記號：機器橋看到就不再寄「10 分鐘內沒有收到回覆」
pub fn mark_replied(work_dir: &Path, mail_id: &str, now: u64) {
    let d = work_dir.join("replied");
    if std::fs::create_dir_all(&d).is_ok() {
        let _ = std::fs::write(d.join(mail_id), now.to_string());
    }
}

pub fn mark_sent(work_dir: &Path, from: &str, to_node: &str, to_agent: &str, now: u64) {
    let d = work_dir.join("sent");
    if std::fs::create_dir_all(&d).is_ok() {
        let _ = std::fs::write(d.join(sent_mark_name(from, to_node, to_agent)), now.to_string());
    }
}

fn read_stdin(io: &mut Io) -> R<String> {
    let mut buf = vec![];
    let _ = io.stdin.read_to_end(&mut buf);
    super::text_in::text_of(&buf)
}

async fn post_room(rl: &crate::relay::Relay, node: &str, me: &super::caller::Caller, want: &str, mut b: Value, unsent: impl Fn(String) -> Fail, clear: impl Fn()) -> R<(String, Value)> {
    let want = want.trim();
    if crate::relay::valid_room_id(want) {
        b["room"] = json!(want);
        match rl.api("room_post", Some(b.clone())).await {
            Ok(r) => return Ok((want.to_string(), r)),
            Err(e) if e.contains("not_member") => {}
            Err(e) => return Err(unsent(e)),
        }
    }
    let room = match super::room::my_room_id(rl, &format!("{node}~{}", me.name), me, want).await {
        Ok(room) => room,
        Err(e) => {
            clear();
            return Err(e);
        }
    };
    b["room"] = json!(room);
    let r = rl.api("room_post", Some(b)).await.map_err(unsent)?;
    Ok((room, r))
}

pub async fn main(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    post(argv, env, io, &|| find_caller(env, "寄信")).await
}

pub async fn post(argv: &[String], env: &Env, io: &mut Io<'_>, sender: &dyn Fn() -> R<Caller>) -> R<i32> {
    let mut a = parse_args(argv)?;
    if a.help {
        io.outln(&usage());
        return Ok(0);
    }
    match (a.whoami, a.json) {
        (true, true) => return whoami_json(env, io, sender).map(|_| 0),
        (true, false) => {
            whoami(env, io);
            return Ok(0);
        }
        (false, true) => return Err(unknown("--json")),
        (false, false) => {}
    }
    if [&a.to, &a.room, &a.pair].into_iter().flatten().count() != 1 {
        return Err(Fail::new(1, format!("--to 與 --room 要二選一\n{}", usage())));
    }
    if let Some(room) = a.pair.take() {
        if !crate::relay::valid_pair_room(room.trim()) {
            return Err(Fail::new(1, crate::i18n::text("zh-Hant", "send.pair_only", &[])));
        }
        a.room = Some(room);
    }
    let pair = a.room.as_deref().map(str::trim).filter(|r| crate::relay::valid_pair_room(r));
    let (expects_reply, note) = resolve_reply_flag(a.reply, a.no_reply, a.room.is_some() && pair.is_none())?;
    let mut body = match (&a.body_file, &a.body) {
        (Some(f), _) => super::text_in::text_file(f)?,
        (None, Some(b)) if b == "-" => read_stdin(io)?,
        (None, Some(b)) => b.clone(),
        (None, None) => String::new(),
    };
    body = body.trim_end().to_string();
    if body.is_empty() && a.files.is_empty() {
        return Err(Fail::new(1, format!("內文是空的\n{}", usage())));
    }
    // 附件先在本機全部檢查完（不碰網路），不合格就不往下
    let items = if a.files.is_empty() { vec![] } else { prepare_files(&a.files)? };
    if !items.is_empty() {
        body = attachment_text(&items, &body);
    }
    let len = body.encode_utf16().count();
    if len > MAX_BODY {
        return Err(Fail::new(1, format!("內文 {len} 字，超過 {MAX_BODY} 字")));
    }
    let asked = pair.and(a.reply_to.as_deref()).map(said).transpose()?;
    if let Some(r) = a.reply_to.as_ref().filter(|_| pair.is_none()) {
        if !is_uuid(r) {
            return Err(Fail::new(1, "--reply-to 要是信件 id（uuid）"));
        }
    }
    let (mut to_node, mut to_agent) = (String::new(), String::new());
    // 只寫視窗名、又不可能是成員代號（例如含中文）：不先問後端，直接查名單找本機同名視窗（#320）
    let mut lookup_first = false;
    if let Some(to) = &a.to {
        match to.split_once('/') {
            Some((n, w)) => (to_node, to_agent) = (n.to_string(), w.to_string()),
            None => to_node = to.clone(),
        }
        if !valid_id(&to_node) && !crate::relay::is_person_alias(&to_node) {
            let wordish = to_node.chars().all(|c| c.is_alphanumeric() || "-_ .".contains(c));
            if !to_agent.is_empty() || !crate::valid_window_name(&to_node) || !wordish {
                return Err(Fail::new(1, format!("--to {to} 的成員代號格式不對")));
            }
            lookup_first = true;
        }
    }
    let id = identity(env, true)?;
    let me = sender()?;
    if to_node == id.node && !to_agent.is_empty() && me.is_me(&to_agent) {
        return Err(Fail::new(1, format!("收件人就是你自己（{}/{}）；不能寄給自己", id.node, me.name)));
    }
    let now = crate::heartbeat::now_ms();
    let rl = relay(&id, &me.name);
    let room = a.room.as_deref().unwrap_or("");
    let talk = pair.map(|room| Talk::kept(env, &id.node, &me, room, now));
    let origin = match (&talk, &asked) {
        (Some(talk), Some(asked)) => Some(talk.find(&rl, &me, asked).await?),
        _ => None,
    };
    let mark = mark_name(&[&me.name, a.to.as_deref().unwrap_or(""), room, &body, a.reply_to.as_deref().unwrap_or(""), if expects_reply == Some(true) { "1" } else { "0" }], &items);
    let again = Unsure::find(&id.work_dir, &mark, now);
    let uploaded = again.files.clone().filter(|f| f.len() == items.len());
    let attachment_ids = if items.is_empty() { None } else if uploaded.is_some() { uploaded } else { Some(upload_items(&rl, &items).await?) };
    let marked = again.keep(attachment_ids.as_deref().unwrap_or(&[]), now);
    if !marked {
        io.errln(&crate::i18n::text("zh-Hant", "err.unsure_mark_failed_send", &[]));
    }
    let unsent = |e: String| {
        if no_answer(&e) && (marked || again.keep(attachment_ids.as_deref().unwrap_or(&[]), now)) {
            return backend_and(e, if room.is_empty() || pair.is_some() { MAYBE_SENT } else { MAYBE_POSTED });
        }
        again.clear_if_rejected(&e);
        backend(e)
    };
    let names: Vec<String> = items.iter().map(|i| i.name.clone()).collect();
    let lack: Option<String>;
    if let (Some(room), Some(talk)) = (pair, &talk) {
        let mut b = json!({ "room": room, "body": body, "from_agent": me.name, "expects_reply": expects_reply, "client_id": again.client_id });
        if let Some(o) = &origin {
            b["reply_to"] = json!(o.seq);
        }
        if let Some(ids) = &attachment_ids {
            b["attachment_ids"] = json!(ids);
        }
        let r = rl.api("room_post", Some(b)).await.map_err(|e| if turned_down(&e) { again.clear_if_rejected(&e); refused(e) } else { unsent(e) })?;
        again.done();
        if let Some(o) = &origin {
            mark_replied(&id.work_dir, &o.id, now);
            super::ledger_cmd::answered(env, &id.node, &me, &o.id, io);
        }
        for (node, agent) in talk.senders() {
            mark_sent(&id.work_dir, &me.name, node, agent, now);
        }
        if talk.unread && origin.is_none() {
            io.errln(&crate::i18n::text("zh-Hant", "send.pair_still_nagged", &[]));
        }
        let seq = r.get("seq").and_then(Value::as_u64).filter(|n| *n > 0).map(|n| format!(" seq={n}")).unwrap_or_default();
        io.outln(&format!("sent id={} room={room}{seq} from={}/{}", r.get("id").and_then(Value::as_str).unwrap_or("?"), id.node, me.name));
        if let Some(n) = quota_note(&r) {
            io.outln(&n);
        }
        lack = missing_attachments_message(&missing_attachment_names(&names, attachment_ids.as_deref().unwrap_or(&[]), &r));
    } else if let Some(want) = &a.room {
        let mut b = json!({ "body": body, "from_agent": me.name, "client_id": again.client_id });
        if let Some(ids) = &attachment_ids {
            b["attachment_ids"] = json!(ids);
        }
        let (room, r) = post_room(&rl, &id.node, &me, want, b, &unsent, || again.clear_if_new()).await?;
        again.done();
        let seq = r.get("seq").and_then(Value::as_i64).map(|s| format!(" seq={s}")).unwrap_or_default();
        io.outln(&format!("posted room={room}{seq} from={}/{}", id.node, me.name));
        for n in [unmatched_note(&r), over_limit_note(&r)].into_iter().flatten() {
            io.outln(&n);
        }
        lack = room_missing_message(&missing_attachment_names(&names, attachment_ids.as_deref().unwrap_or(&[]), &r));
    } else {
        let mut b = json!({ "to_node": to_node, "body": body, "from_agent": me.name, "expects_reply": expects_reply, "client_id": again.client_id });
        if !to_agent.is_empty() {
            b["to_agent"] = json!(to_agent);
        }
        if let Some(r) = &a.reply_to {
            b["reply_to"] = json!(r);
        }
        if let Some(ids) = &attachment_ids {
            b["attachment_ids"] = json!(ids);
        }
        let mut shown = a.to.clone().unwrap_or_default();
        let first = if lookup_first { Err(String::new()) } else { rl.api("send", Some(b.clone())).await };
        let r = match first {
            Ok(r) => r,
            Err(e) if lookup_first || (to_agent.is_empty() && e.contains("unknown_to_node") && !crate::relay::is_person_alias(&to_node)) => {
                let members = match rl.list().await {
                    Ok(m) => m,
                    Err(le) => {
                        again.clear_if_new();
                        return Err(backend(if e.is_empty() { le } else { e.clone() }));
                    }
                };
                let (w, compliant_path) = match window_fallback(members.get("members").unwrap_or(&Value::Null), &to_node, &id.node) {
                    Ok(found) => found,
                    Err(c) => {
                        again.clear_if_new();
                        return Err(if lookup_first && c.is_empty() {
                            Fail::new(1, format!("--to {to_node} 的成員代號格式不對，這台（{}）也沒有叫這個名字的視窗", id.node))
                        } else {
                            Fail::new(4, window_fallback_error(&e, &to_node, &id.node, &c))
                        });
                    }
                };
                let compliant_self = compliant_path
                    && me.name.chars().any(|c| crate::bridge::name_gate::is_compliant(&c.to_string()))
                    && crate::bridge::name_gate::to_compliant(&to_node, "", &|_| false).to_lowercase()
                        == crate::bridge::name_gate::to_compliant(&me.name, "", &|_| false).to_lowercase();
                if me.is_me(&w) || me.is_me(&to_node) || compliant_self {
                    again.clear_if_new();
                    return Err(Fail::new(1, format!("收件人就是你自己（{}/{}）；不能寄給自己", id.node, me.name)));
                }
                (to_node, to_agent) = (id.node.clone(), w);
                shown = format!("{to_node}/{to_agent}");
                io.errln(&format!("「{}」不是成員代號，已改寄本機同名視窗 {shown}（下次可直接寫 {shown}）", a.to.as_deref().unwrap_or("")));
                b["to_node"] = json!(to_node);
                b["to_agent"] = json!(to_agent);
                rl.api("send", Some(b)).await.map_err(&unsent)?
            }
            Err(e) => return Err(unsent(e)),
        };
        again.done();
        if let Some(r) = &a.reply_to {
            mark_replied(&id.work_dir, r, now);
            super::ledger_cmd::answered(env, &id.node, &me, r, io);
        }
        mark_sent(&id.work_dir, &me.name, &to_node, &to_agent, now);
        io.outln(&format!("sent id={} to={shown} from={}/{}", r.get("id").and_then(Value::as_str).unwrap_or("?"), id.node, me.name));
        for line in super::send_pair::next_time(env, &r) {
            io.outln(&line);
        }
        if let Some(n) = quota_note(&r) {
            io.outln(&n);
        }
        lack = missing_attachments_message(&missing_attachment_names(&names, attachment_ids.as_deref().unwrap_or(&[]), &r));
    }
    if !note.is_empty() {
        io.errln(&note);
    }
    for hint in items.iter().filter_map(tall_image_hint) {
        io.errln(&hint);
    }
    if let Some(m) = lack {
        io.errln(&m);
        return Ok(EXIT_ATTACH_MISSING);
    }
    Ok(0)
}

pub fn window_fallback(members: &Value, typed: &str, my_node: &str) -> Result<(String, bool), Vec<String>> {
    let exact = find_windows(members, &typed.to_lowercase(), my_node);
    if !exact.1.is_empty() {
        return decide_window(exact).map(|w| (w, false));
    }
    if !typed.chars().any(|c| crate::bridge::name_gate::is_compliant(&c.to_string())) {
        return Err(vec![]);
    }
    let compliant = crate::bridge::name_gate::to_compliant(typed, "", &|_| false).to_lowercase();
    let (mine, mut all) = find_windows(members, &compliant, my_node);
    if !all.is_empty() {
        let numbered = scan_windows(members, my_node, &|lower| crate::bridge::name_gate::is_numbered_variant(&compliant, lower)).0;
        if !numbered.is_empty() {
            for n in numbered {
                let full = format!("{my_node}/{n}");
                if !all.contains(&full) {
                    all.push(full);
                }
            }
            return Err(all);
        }
    }
    decide_window((mine, all)).map(|w| (w, true))
}

fn find_windows(members: &Value, want: &str, my_node: &str) -> (Vec<String>, Vec<String>) {
    scan_windows(members, my_node, &|lower| lower == want)
}

fn scan_windows(members: &Value, my_node: &str, matches: &dyn Fn(&str) -> bool) -> (Vec<String>, Vec<String>) {
    let (mut mine, mut all) = (vec![], vec![]);
    for m in members.as_array().into_iter().flatten() {
        let Some(node) = m.get("id").and_then(Value::as_str) else { continue };
        for key in ["agents", "offline_agents"] {
            for ag in m.get(key).and_then(Value::as_array).into_iter().flatten() {
                let Some(n) = ag.get("name").and_then(Value::as_str) else { continue };
                if !matches(&n.to_lowercase()) {
                    continue;
                }
                let full = format!("{node}/{n}");
                if !all.contains(&full) {
                    if node == my_node {
                        mine.push(n.to_string());
                    }
                    all.push(full);
                }
            }
        }
    }
    (mine, all)
}

fn decide_window((mine, all): (Vec<String>, Vec<String>)) -> Result<String, Vec<String>> {
    match mine.as_slice() {
        [one] => Ok(one.clone()),
        _ => Err(all),
    }
}

fn window_fallback_error(e: &str, name: &str, my_node: &str, cands: &[String]) -> String {
    let head = if e.is_empty() { String::new() } else { format!("{e}\n") };
    if cands.is_empty() {
        format!("{head}「{name}」不是成員代號，這台（{my_node}）也沒有叫這個名字的視窗；寄給別台的視窗請寫「節點/視窗名」（asn who 可以查）")
    } else {
        format!("{head}「{name}」不是成員代號；以下電腦有同名視窗，請寫完整位址：{}", cands.join("、"))
    }
}

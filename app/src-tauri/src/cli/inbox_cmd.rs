use super::env::Env;
use super::{Fail, Io, R};
use crate::bridge::attach::body_with_notes;
use crate::bridge::lock;
use crate::bridge::mail::{escape_body, head_name, is_person_mail, sender_line, Mail};
use crate::bridge::rooms::room_text_for_window;
use crate::bridge::mail::tips::TipTexts;
use crate::i18n::text;
use crate::inbox_mode as im;
use crate::inbox_mode::book::{finish, shelved, Reading, Shelved};
use serde_json::{json, Value};
use std::path::Path;

const LANG: &str = "zh-Hant";

fn usage() -> String {
    text(LANG, "inbox.usage", &[])
}

#[derive(Debug, Default, PartialEq)]
pub struct Args {
    pub unread: bool,
    pub all: bool,
    pub json: bool,
    pub help: bool,
    pub done_mode: bool,
    pub done: Vec<String>,
    pub claim: Option<String>,
    pub fail: Option<String>,
    pub why: Option<String>,
}

pub fn parse_args(argv: &[String]) -> R<Args> {
    let mut a = Args::default();
    let mut i = 0;
    while i < argv.len() {
        match argv[i].as_str() {
            "--unread" => a.unread = true,
            "--all" => a.all = true,
            "--json" => a.json = true,
            "--help" | "-h" => a.help = true,
            "--done" => {
                a.done_mode = true;
                while i + 1 < argv.len() && !argv[i + 1].starts_with("--") {
                    i += 1;
                    a.done.push(argv[i].clone());
                }
            }
            k @ ("--claim" | "--fail" | "--why") => {
                i += 1;
                let v = argv.get(i).filter(|v| k == "--why" || (!v.trim().is_empty() && !v.starts_with("--"))).ok_or_else(|| Fail::new(1, format!("{}\n{}", text(LANG, "inbox.needs_value", &[("key", k)]), usage())))?;
                let slot = match k {
                    "--claim" => &mut a.claim,
                    "--fail" => &mut a.fail,
                    _ => &mut a.why,
                };
                *slot = Some(v.clone());
            }
            k => return Err(Fail::new(1, format!("不認得的參數 {k}\n{}", usage()))),
        }
        i += 1;
    }
    if a.unread && a.all {
        return Err(Fail::new(1, format!("--unread 與 --all 不能同時給\n{}", usage())));
    }
    if [a.claim.is_some(), a.fail.is_some(), a.done_mode].into_iter().filter(|on| *on).count() > 1 || (a.why.is_some() && a.fail.is_none()) {
        return Err(Fail::new(1, format!("{}\n{}", text(LANG, "inbox.one_at_a_time", &[]), usage())));
    }
    Ok(a)
}

fn tips_line(m: &Value) -> String {
    m["tips"].as_str().map(|t| format!("{t}\n")).unwrap_or_default()
}

fn shown(mut letter: Shelved, texts: &mut TipTexts) -> Value {
    if let Some(section) = letter.tips["vendor"].as_str().and_then(|vendor| texts.section(&letter.tips, vendor)) {
        let body = letter.record["body"].as_str().map(|b| texts.shown_body(b, &letter.tips));
        letter.record["body"] = json!(body);
        letter.record["tips"] = json!(section);
    }
    letter.record
}

fn tell_broken(broken: &[(String, String)], io: &mut Io<'_>) {
    broken.iter().for_each(|(room, why)| io.errln(&text(LANG, "inbox.ledger_unreadable", &[("room", room), ("why", why)])));
}

fn done_in_ledger(env: &Env, letter: &Shelved) -> Result<Option<String>, String> {
    if letter.over {
        return Ok(None);
    }
    finish(&env.person_home("ledger"), letter, crate::heartbeat::now_ms()).map_err(|why| text(LANG, "inbox.ledger_not_done", &[("why", &why), ("id", &letter.id)]))?;
    Ok(Some(letter.id.clone()))
}

fn refusal(code: &str, id: &str) -> String {
    match code {
        "taken" => text(LANG, "inbox.claim_taken", &[("id", id)]),
        "wait" => text(LANG, "inbox.claim_wait", &[("id", id)]),
        "spent" | "failed" => text(LANG, "inbox.claim_spent", &[("id", id)]),
        "done" | "settled" => text(LANG, "inbox.claim_over", &[("id", id)]),
        "not_holder" => text(LANG, "inbox.not_holder", &[("id", id)]),
        why => {
            elog!("[ASN] inbox claim or return of {id}: {why}");
            text(LANG, "inbox.claim_trouble", &[("id", id)])
        }
    }
}

async fn take_or_return(a: &Args, want: &str, env: &Env, dir: &Path, io: &mut Io<'_>) -> i32 {
    let (home, now, claiming) = (env.person_home("ledger"), crate::heartbeat::now_ms(), a.claim.is_some());
    let did = |id: &str| format!("{} {id}", if claiming { "claimed" } else { "failed" });
    let Reading { letters, broken } = shelved(&home, dir, now, true);
    let stored: Vec<String> = im::all_mails(dir).iter().filter_map(|m| m["id"].as_str().map(String::from)).collect();
    let id = match im::only_id(letters.iter().map(|l| l.id.as_str()).chain(stored.iter().map(String::as_str)), want) {
        Ok(id) => id,
        Err(e) => {
            io.outln(&e);
            tell_broken(&broken, io);
            return 1;
        }
    };
    if stored.contains(&id) {
        let over = im::done_ids(dir).contains(&id);
        io.outln(&if over { refusal("done", &id) } else { did(&id) });
        if !over {
            io.errln(&text(LANG, "inbox.claim_unrecorded", &[]));
        }
        return over.into();
    }
    let Some(letter) = letters.iter().find(|l| l.id == id) else { return 1 };
    let by = format!("cli-{:08x}{:08x}", crate::relay::jitter_rand(), crate::relay::jitter_rand());
    let got = if claiming { letter.hold(&home, &by, now).map(|()| false) } else { letter.give_back(&home, a.why.as_deref(), now) };
    io.outln(&got.as_ref().map_or_else(|code| refusal(code, &id), |_| did(&id)));
    if got == Ok(true) {
        match super::caller::identity(env, true) {
            Ok(me) => letter.tell_sender(&home, &super::caller::relay(&me, ""), &|l| elog!("[ASN] {l}")).await,
            Err(e) => io.errln(&e.msg),
        }
    }
    got.is_err().into()
}

fn fmt_room(m: &Value, room: &str, cmd: Option<&str>, me: &str) -> String {
    let s = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or("");
    let tips = tips_line(m);
    let shown = room_text_for_window(s("room_name"), room, m, cmd, Some(&format!("{me} room")), 0, "respond", true);
    format!("[{}] {}\n{tips}{shown}\n（回到群組：{me} send --room {room} --body \"…\"；看前後文：{me} room --room-read {room} --last 20）\n", s("id"), s("created_at"))
}

fn fmt(m: &Value, cmd: Option<&str>) -> String {
    let s = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or("");
    if let Some(room) = m.get("room").and_then(Value::as_str) {
        let me = cmd.and_then(|c| c.strip_suffix(" attach")).unwrap_or("asn-cli");
        return fmt_room(m, room, cmd, me);
    }
    let reply = match m.get("expects_reply").and_then(Value::as_bool) {
        Some(true) => "要回信",
        Some(false) => "只是告知",
        None => "未說明",
    };
    let mail = Mail::from_json(m);
    let from = match &mail {
        Some(x) if is_person_mail(x) => s("from_agent").to_string(),
        _ if s("from_agent").is_empty() => head_name(s("from_node")),
        _ => format!("{}/{}", head_name(s("from_node")), head_name(s("from_agent"))),
    };
    let to = if s("to_agent").is_empty() { "（未指定）".to_string() } else { head_name(s("to_agent")) };
    let rt = if s("reply_to").is_empty() { String::new() } else { format!(" reply_to={}", s("reply_to")) };
    let who = mail.as_ref().map(sender_line).unwrap_or_default();
    let voice = if m.get("voice").and_then(Value::as_bool) == Some(true) { "\n（語音通話中寄出，內文是語音辨識的文字）" } else { "" };
    let tips = tips_line(m);
    let body = body_with_notes(&escape_body(s("body")), m.get("attachments"), cmd);
    format!("[{}] {} to={to} from={from} ({reply}){rt}\n{tips}{who}{voice}\n{body}\n", s("id"), s("created_at"))
}

pub async fn main(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    let a = parse_args(argv)?;
    if a.help {
        io.outln(&usage());
        return Ok(0);
    }
    if crate::person::files_split(&env.relay_home) {
        super::caller::identity(env, false)?;
    }
    let dir = im::inbox_dir(&env.person_home("inbox"));
    if let Some(want) = a.claim.as_ref().or(a.fail.as_ref()) {
        return Ok(take_or_return(&a, want, env, &dir, io).await);
    }
    if a.done_mode {
        if a.done.is_empty() {
            return Err(Fail::new(1, format!("--done 後面要給信件 id\n{}", usage())));
        }
        let mut bad = 0;
        let Reading { letters, broken } = shelved(&env.person_home("ledger"), &dir, crate::heartbeat::now_ms(), true);
        let stored: Vec<String> = im::all_mails(&dir).iter().filter_map(|m| m["id"].as_str().map(String::from)).collect();
        let only_ledger: Vec<Shelved> = letters.into_iter().filter(|l| !stored.contains(&l.id)).collect();
        for want in &a.done {
            let all = only_ledger.iter().map(|l| l.id.as_str()).chain(stored.iter().map(String::as_str));
            let marked = im::only_id(all, want).and_then(|id| match only_ledger.iter().find(|l| l.id == id) {
                Some(letter) => done_in_ledger(env, letter),
                None => im::mark_done(&dir, want, &super::recv::iso(crate::heartbeat::now_ms())),
            });
            match marked {
                Ok(Some(id)) => io.outln(&format!("done {id}")),
                Ok(None) => io.outln(&format!("早就標過了：{want}")),
                Err(e) => {
                    io.outln(&e);
                    bad += 1;
                }
            }
        }
        if bad > 0 {
            tell_broken(&broken, io);
        }
        return Ok(if bad > 0 { 1 } else { 0 });
    }
    let running = super::caller::identity(env, false).map_or(true, |i| lock::foreign_holder(&i.work_dir, env.self_pid, lock::holder_alive(&i.work_dir)).is_some());
    if let Some(t) = im::host_state::trouble(&env.person_home("inbox"), crate::heartbeat::now_ms(), running) {
        io.errln(&t);
    }
    let mut done = im::done_ids(&dir);
    let mut mails = im::all_mails(&dir);
    let mut busy = crate::key_tables::MailIdSet::new();
    let book = shelved(&env.person_home("ledger"), &dir, crate::heartbeat::now_ms(), a.all);
    tell_broken(&book.broken, io);
    if !book.letters.is_empty() {
        let mut texts = TipTexts::at(&env.person_home("ledger"));
        let stored: crate::key_tables::MailIdSet = mails.iter().filter_map(|m| m["id"].as_str().map(String::from)).collect();
        for letter in book.letters.into_iter().filter(|l| !stored.contains(&l.id)) {
            if letter.over {
                done.insert(letter.id.clone());
            }
            if letter.phase == "held" {
                busy.insert(letter.id.clone());
            }
            mails.push(shown(letter, &mut texts));
        }
        mails.sort_by_key(|m| m["created_at"].as_str().and_then(crate::timeutil::parse_ts_ms));
    }
    let list: Vec<Value> = mails.into_iter().filter(|m| a.all || !done.contains(m["id"].as_str().unwrap_or(""))).collect();
    if a.json {
        for m in &list {
            let mut o = m.clone();
            o["done"] = json!(done.contains(m["id"].as_str().unwrap_or("")));
            o["processing"] = json!(busy.contains(m["id"].as_str().unwrap_or("")));
            io.outln(&o.to_string());
        }
        return Ok(0);
    }
    if list.is_empty() {
        io.outln(if a.all { "（信箱是空的）" } else { "（沒有未處理的信）" });
        return Ok(0);
    }
    let cmd = env.prefix("attach");
    for m in &list {
        let id = m["id"].as_str().unwrap_or("");
        let tag = if done.contains(id) { "[已處理] ".to_string() } else if busy.contains(id) { text(LANG, "inbox.tag_busy", &[]) } else { String::new() };
        io.outln(&format!("{tag}{}", fmt(m, cmd.as_deref())));
    }
    Ok(0)
}

use super::env::Env;
use super::{Fail, Io, R};
use crate::bridge::attach::body_with_notes;
use crate::bridge::lock;
use crate::bridge::mail::{escape_body, head_name, is_person_mail, reply_cmd, reply_room_cmd, sender_line, Mail};
use crate::bridge::rooms::room_text_for_window;
use crate::bridge::mail::tips::TipTexts;
use crate::inbox_mode as im;
use crate::inbox_mode::book::{finish, shelved, Reading, Shelved};
use crate::relay::valid_pair_room;
use serde_json::{json, Value};
use std::path::Path;

const LANG: &str = "zh-Hant";

const USAGE: &str = "用法：
  asn-cli inbox [--unread] [--all] [--json]
  asn-cli inbox --done <信件id> [<信件id>…]";

#[derive(Debug, Default, PartialEq)]
pub struct Args {
    pub unread: bool,
    pub all: bool,
    pub json: bool,
    pub help: bool,
    pub done_mode: bool,
    pub done: Vec<String>,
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
            k => return Err(Fail::new(1, format!("不認得的參數 {k}\n{USAGE}"))),
        }
        i += 1;
    }
    if a.unread && a.all {
        return Err(Fail::new(1, format!("--unread 與 --all 不能同時給\n{USAGE}")));
    }
    Ok(a)
}

fn tips_line(m: &Value) -> String {
    m["tips"].as_str().map(|t| format!("{t}\n")).unwrap_or_default()
}

fn shown(mut letter: Shelved, texts: &mut TipTexts) -> Value {
    if let Some(section) = texts.section(&letter.tips, "inbox") {
        let body = letter.record["body"].as_str().map(|b| texts.shown_body(b, &letter.tips));
        letter.record["body"] = json!(body);
        letter.record["tips"] = json!(section);
    }
    letter.record
}

fn tell_broken(broken: &[(String, String)], io: &mut Io<'_>) {
    broken.iter().for_each(|(room, why)| io.errln(&crate::i18n::text(LANG, "inbox.ledger_unreadable", &[("room", room), ("why", why)])));
}

fn done_in_ledger(env: &Env, letter: &Shelved) -> Result<Option<String>, String> {
    if letter.over {
        return Ok(None);
    }
    finish(&env.person_home("ledger"), letter, crate::heartbeat::now_ms()).map_err(|why| crate::i18n::text(LANG, "inbox.ledger_not_done", &[("why", &why), ("id", &letter.id)]))?;
    Ok(Some(letter.id.clone()))
}

fn fmt_room(m: &Value, room: &str, cmd: Option<&str>, before: &str) -> String {
    let me = program(cmd, before);
    let more = crate::i18n::text(LANG, "inbox.room_more", &[("cmd", &format!("{me} room --room-read {room} --last 20"))]);
    let s = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or("");
    let tips = tips_line(m);
    let text = room_text_for_window(s("room_name"), room, m, cmd, Some(&format!("{me} room")), 0, "respond", true);
    format!("[{}] {}\n{tips}{text}\n{}\n{more}\n", s("id"), s("created_at"), reply_line(m, cmd, before))
}

fn program(cmd: Option<&str>, before: &str) -> String {
    format!("{before}{}", cmd.and_then(|c| c.strip_suffix(" attach")).unwrap_or("asn-cli"))
}

fn from_of(m: &Value, mail: Option<&Mail>) -> String {
    let s = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or("");
    match mail {
        Some(x) if is_person_mail(x) => s("from_agent").to_string(),
        _ if s("from_agent").is_empty() => head_name(s("from_node")),
        _ => format!("{}/{}", head_name(s("from_node")), head_name(s("from_agent"))),
    }
}

pub(super) struct Own {
    cmd: Option<String>,
    before: &'static str,
}

impl Own {
    pub(super) fn on(env: &Env, work_dir: &Path) -> Option<Own> {
        let receiving = || lock::foreign_holder(work_dir, env.self_pid, lock::holder_alive(work_dir));
        im::host_state::hands_mail_over(&env.person_home("inbox"), receiving).then(|| Own { cmd: env.prefix("attach"), before: super::caller::unattended_prefix(env) })
    }

    pub(super) fn reply(&self, m: &Value) -> String {
        how_to_reply(m, self.cmd.as_deref(), self.before)
    }
}

pub(super) fn vendor_of<'a>(own: Option<&Own>, tips: &'a Value) -> Option<&'a str> {
    own.map(|_| "inbox").or_else(|| tips["vendor"].as_str())
}

fn group_of(m: &Value) -> Option<&str> {
    m["room"].as_str().filter(|room| !valid_pair_room(room))
}

fn how_to_reply(m: &Value, cmd: Option<&str>, before: &str) -> String {
    match group_of(m) {
        Some(room) => crate::i18n::text(LANG, "inbox.room_reply", &[("asn", &program(cmd, before)), ("room", room)]),
        None => {
            let (mail, id) = (Mail::from_json(m), m["id"].as_str().unwrap_or(""));
            let how = mail.as_ref().and_then(Mail::pair_room).map(|room| reply_room_cmd(room, id));
            format!("{before}{}", how.unwrap_or_else(|| reply_cmd(&from_of(m, mail.as_ref()), id)))
        }
    }
}

fn reply_line(m: &Value, cmd: Option<&str>, before: &str) -> String {
    crate::i18n::text(LANG, "inbox.reply_cmd", &[("cmd", &how_to_reply(m, cmd, before))])
}

fn fmt(m: &Value, cmd: Option<&str>, before: &str) -> String {
    let s = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or("");
    if let Some(room) = group_of(m) {
        return fmt_room(m, room, cmd, before);
    }
    let reply = match m.get("expects_reply").and_then(Value::as_bool) {
        Some(true) => "要回信",
        Some(false) => "只是告知",
        None => "未說明",
    };
    let mail = Mail::from_json(m);
    let from = from_of(m, mail.as_ref());
    let to = if s("to_agent").is_empty() { "（未指定）".to_string() } else { head_name(s("to_agent")) };
    let rt = if s("reply_to").is_empty() { String::new() } else { format!(" reply_to={}", s("reply_to")) };
    let place = mail.as_ref().and_then(|x| x.place.as_ref()).map(|(room, seq)| format!(" room={} seq={seq}", head_name(room))).unwrap_or_default();
    let who = mail.as_ref().map(sender_line).unwrap_or_default();
    let voice = if m.get("voice").and_then(Value::as_bool) == Some(true) { "\n（語音通話中寄出，內文是語音辨識的文字）" } else { "" };
    let tips = tips_line(m);
    let body = body_with_notes(&escape_body(s("body")), m.get("attachments"), cmd);
    format!("[{}] {} to={to} from={from} ({reply}){rt}{place}\n{tips}{who}{voice}\n{body}\n{}\n", s("id"), s("created_at"), reply_line(m, cmd, before))
}

pub async fn main(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    let a = parse_args(argv)?;
    if a.help {
        io.outln(USAGE);
        return Ok(0);
    }
    if crate::person::files_split(&env.relay_home) {
        super::caller::identity(env, false)?;
    }
    let dir = im::inbox_dir(&env.person_home("inbox"));
    if a.done_mode {
        if a.done.is_empty() {
            return Err(Fail::new(1, format!("--done 後面要給信件 id\n{USAGE}")));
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
    let here = super::caller::identity(env, false);
    let running = here.as_ref().map_or(true, |i| lock::foreign_holder(&i.work_dir, env.self_pid, lock::holder_alive(&i.work_dir)).is_some());
    if let Some(t) = im::host_state::trouble(&env.person_home("inbox"), crate::heartbeat::now_ms(), running) {
        io.errln(&here.map_or(t.clone(), |i| crate::cloud_node::login_words(&i.work_dir, &t)));
    }
    let mut done = im::done_ids(&dir);
    let mut mails = im::all_mails(&dir);
    let book = shelved(&env.person_home("ledger"), &dir, crate::heartbeat::now_ms(), a.all);
    tell_broken(&book.broken, io);
    if !book.letters.is_empty() {
        let mut texts = TipTexts::at(&env.person_home("ledger"));
        let stored: crate::key_tables::MailIdSet = mails.iter().filter_map(|m| m["id"].as_str().map(String::from)).collect();
        for letter in book.letters.into_iter().filter(|l| !stored.contains(&l.id)) {
            if letter.over {
                done.insert(letter.id.clone());
            }
            mails.push(shown(letter, &mut texts));
        }
        mails.sort_by_key(|m| m["created_at"].as_str().and_then(crate::timeutil::parse_ts_ms));
    }
    let list: Vec<Value> = mails.into_iter().filter(|m| a.all || !done.contains(m["id"].as_str().unwrap_or(""))).collect();
    let (cmd, before) = (env.prefix("attach"), if list.is_empty() { "" } else { super::caller::unattended_prefix(env) });
    if a.json {
        for m in &list {
            let mut o = m.clone();
            o["reply_cmd"] = json!(how_to_reply(m, cmd.as_deref(), before));
            o["done"] = json!(done.contains(m["id"].as_str().unwrap_or("")));
            io.outln(&o.to_string());
        }
        return Ok(0);
    }
    if list.is_empty() {
        io.outln(if a.all { "（信箱是空的）" } else { "（沒有未處理的信）" });
        return Ok(0);
    }
    for m in &list {
        let tag = if done.contains(m["id"].as_str().unwrap_or("")) { "[已處理] " } else { "" };
        io.outln(&format!("{tag}{}", fmt(m, cmd.as_deref(), before)));
    }
    Ok(0)
}

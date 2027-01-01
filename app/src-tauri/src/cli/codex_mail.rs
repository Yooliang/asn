use super::caller::Caller;
use super::env::Env;
use super::{send, who, Fail, Io, R};
use crate::bridge::engines::codex_state::read_name_index;
use crate::bridge::engines::mail_notes::MAIL_HEAD_MARK;
use crate::bridge::procscan;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

pub const SUBCOMMAND: &str = "codex-mail";
pub const SERVER_NAME: &str = "asn_mail";
pub const SEND_TOOL: &str = "send_mail";
pub const FIND_TOOL: &str = "find_partner";

const PROTOCOL: &str = "2025-06-18";
const MAX_HOPS: usize = 40;

fn usage_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_mail.usage")
}

pub struct Place {
    pub codex_home: PathBuf,
    pub work: PathBuf,
    pub runs_talk: fn(&Path, &str, u32) -> bool,
}

pub async fn main(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    if !argv.is_empty() {
        return Err(Fail::new(1, usage_text()));
    }
    let vars = crate::appimage::vars();
    let codex_home = crate::bridge::engines::codex::codex_home(&vars, &crate::identity::home_dir());
    let work = std::env::current_dir().map_err(|e| Fail::new(1, crate::i18n::text("zh-Hant", "codex_mail.no_folder", &[("why", &e.to_string())])))?;
    open(env, io, codex_home, work).await
}

pub async fn open(env: &Env, io: &mut Io<'_>, codex_home: PathBuf, work: PathBuf) -> R<i32> {
    serve(env, io, &Place { codex_home, work, runs_talk: crate::bridge::engines::codex::holder::runs_talk }).await
}

pub async fn serve(env: &Env, io: &mut Io<'_>, place: &Place) -> R<i32> {
    for line in BufReader::new(&mut *io.stdin).lines() {
        let line = line.map_err(|e| Fail::new(1, crate::i18n::text("zh-Hant", "codex_mail.no_request", &[("why", &e.to_string())])))?;
        let Ok(ask) = serde_json::from_str::<Value>(&line) else { continue };
        let Some(id) = ask.get("id").filter(|v| !v.is_null()) else { continue };
        let mut said = json!({ "jsonrpc": "2.0", "id": id });
        match answer(&ask, env, place).await {
            Ok(r) => said["result"] = r,
            Err(e) => said["error"] = json!({ "code": -32601, "message": e }),
        }
        writeln!(io.out, "{said}").and_then(|_| io.out.flush()).map_err(|e| Fail::new(1, crate::i18n::text("zh-Hant", "codex_mail.no_answer", &[("why", &e.to_string())])))?;
    }
    Ok(0)
}

async fn answer(ask: &Value, env: &Env, place: &Place) -> Result<Value, String> {
    let params = ask.get("params").unwrap_or(&Value::Null);
    match ask.get("method").and_then(Value::as_str).unwrap_or("") {
        "initialize" => Ok(json!({
            "protocolVersion": params.get("protocolVersion").and_then(Value::as_str).unwrap_or(PROTOCOL),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": SERVER_NAME, "version": env!("CARGO_PKG_VERSION") },
            "instructions": crate::i18n::text("zh-Hant", "codex_mail.how", &[("mark", MAIL_HEAD_MARK)]),
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tools() })),
        "tools/call" => Ok(call(params, env, place).await),
        other => Err(format!("method not found: {other}")),
    }
}

fn tools() -> Value {
    json!([
        {
            "name": SEND_TOOL,
            "description": crate::i18n::fixed("zh-Hant", "codex_mail.send"),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "room": { "type": "string", "description": crate::i18n::fixed("zh-Hant", "codex_mail.room") },
                    "to": { "type": "string", "description": crate::i18n::text("zh-Hant", "codex_mail.to", &[("mark", MAIL_HEAD_MARK), ("find", FIND_TOOL)]) },
                    "body": { "type": "string", "description": crate::i18n::fixed("zh-Hant", "codex_mail.body") },
                    "files": { "type": "array", "items": { "type": "string" }, "maxItems": super::upload::MAX_FILES, "description": crate::i18n::fixed("zh-Hant", "codex_mail.files") },
                    "expects_reply": { "type": "boolean", "description": crate::i18n::fixed("zh-Hant", "codex_mail.expects") },
                    "reply_to": { "type": "string", "description": crate::i18n::fixed("zh-Hant", "codex_mail.reply_to") }
                },
                "required": ["expects_reply"],
                "additionalProperties": false
            }
        },
        {
            "name": FIND_TOOL,
            "description": crate::i18n::fixed("zh-Hant", "codex_mail.find"),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": crate::i18n::fixed("zh-Hant", "codex_mail.find_name") },
                    "open_room": { "type": "boolean", "description": crate::i18n::fixed("zh-Hant", "codex_mail.find_open") }
                },
                "additionalProperties": false
            }
        }
    ])
}

async fn call(params: &Value, env: &Env, place: &Place) -> Value {
    let input = params.get("arguments").unwrap_or(&Value::Null);
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let mut nothing = std::io::empty();
    let mut io = Io { out: &mut out, err: &mut err, stdin: &mut nothing };
    let done = match params.get("name").and_then(Value::as_str).unwrap_or("") {
        SEND_TOOL => match (codex_caller(env, place, thread_of(params)), send_args(input, &place.work)) {
            (Ok(me), Ok(argv)) => send::post(&argv, env, &mut io, &|| Ok(me.clone())).await,
            (Err(e), _) | (_, Err(e)) => Err(e),
        },
        FIND_TOOL => match find_args(input) {
            Ok(argv) => who::list(&argv, env, &mut io, &|| codex_caller(env, place, thread_of(params))).await,
            Err(e) => Err(e),
        },
        other => Err(Fail::new(1, crate::i18n::text("zh-Hant", "codex_mail.no_tool", &[("name", other)]))),
    };
    let mut said = String::from_utf8_lossy(&out).to_string() + &String::from_utf8_lossy(&err);
    let ok = match done {
        Ok(code) => code == 0,
        Err(f) => {
            said.push_str(&f.msg);
            false
        }
    };
    json!({ "content": [{ "type": "text", "text": said.trim_end() }], "isError": !ok })
}

fn thread_of(params: &Value) -> &str {
    params.pointer("/_meta/threadId").or_else(|| params.pointer("/_meta/x-codex-turn-metadata/thread_id")).and_then(Value::as_str).unwrap_or("")
}

pub fn codex_caller(env: &Env, place: &Place, thread: &str) -> R<Caller> {
    let table = (env.procs)().map_err(|e| Fail::new(2, crate::i18n::text("zh-Hant", "codex_mail.no_processes", &[("why", &e.to_string())])))?;
    let mut pid = table.get(&env.self_pid).map_or(0, |x| x.0);
    let mut codex = None;
    for _ in 0..MAX_HOPS {
        let Some((parent, name)) = table.get(&pid) else { break };
        if procscan::engine_of_process(name, &[]) == Some(crate::bridge::engines::codex::ENGINE_ID) {
            codex = Some(pid);
            break;
        }
        pid = *parent;
    }
    let pid = codex.ok_or_else(|| Fail::new(2, crate::i18n::fixed("zh-Hant", "codex_mail.not_codex")))?;
    let name = read_name_index(&place.codex_home).0.remove(thread).ok_or_else(|| Fail::new(2, crate::i18n::fixed("zh-Hant", "codex_mail.no_name")))?;
    if !(place.runs_talk)(&place.codex_home, thread, pid) {
        return Err(Fail::new(2, crate::i18n::fixed("zh-Hant", "codex_mail.other_talk")));
    }
    Ok(Caller { pid, name, partner_id: None, is_background: false })
}

fn text<'a>(input: &'a Value, key: &str) -> &'a str {
    input.get(key).and_then(Value::as_str).unwrap_or("").trim()
}

fn find_args(input: &Value) -> R<Vec<String>> {
    let name = text(input, "name");
    if name.starts_with("--") {
        return Err(Fail::new(1, crate::i18n::fixed("zh-Hant", "codex_mail.bad_name")));
    }
    let open = match input.get("open_room") {
        None | Some(Value::Null) => false,
        Some(v) => v.as_bool().ok_or_else(|| Fail::new(1, crate::i18n::fixed("zh-Hant", "codex_mail.bad_open")))?,
    };
    Ok([Some(name).filter(|n| !n.is_empty()), open.then_some(who::OPEN_ROOM)].into_iter().flatten().map(String::from).collect())
}

pub fn send_args(input: &Value, work: &Path) -> R<Vec<String>> {
    let (to, room) = (text(input, "to"), text(input, "room"));
    if to.is_empty() && room.is_empty() {
        return Err(Fail::new(1, crate::i18n::fixed("zh-Hant", "codex_mail.no_to")));
    }
    if !to.is_empty() && !room.is_empty() {
        return Err(Fail::new(1, crate::i18n::fixed("zh-Hant", "codex_mail.both")));
    }
    if to.starts_with("u:") {
        return Err(Fail::new(1, crate::i18n::fixed("zh-Hant", "codex_mail.own_only")));
    }
    let expects = input.get("expects_reply").and_then(Value::as_bool).ok_or_else(|| Fail::new(1, crate::i18n::fixed("zh-Hant", "codex_mail.no_expects")))?;
    let mut argv: Vec<String> = if to.is_empty() { ["--room", room] } else { ["--to", to] }.map(String::from).to_vec();
    let one = !to.is_empty() || crate::relay::valid_pair_room(room);
    if one {
        argv.push(if expects { "--reply" } else { "--no-reply" }.to_string());
    }
    match input.get("body").and_then(Value::as_str) {
        Some("-") => return Err(Fail::new(1, crate::i18n::fixed("zh-Hant", "codex_mail.dash"))),
        Some(b) if !b.trim().is_empty() => argv.extend(["--body".to_string(), b.to_string()]),
        _ => {}
    }
    match text(input, "reply_to") {
        "" => {}
        id => argv.extend(["--reply-to".to_string(), id.to_string()]),
    }
    if !one && input.get("files").and_then(Value::as_array).is_some_and(|f| !f.is_empty()) {
        return Err(Fail::new(1, crate::i18n::fixed("zh-Hant", "codex_mail.group_files")));
    }
    for f in input.get("files").and_then(Value::as_array).into_iter().flatten() {
        let name = f.as_str().filter(|n| !n.trim().is_empty()).ok_or_else(|| Fail::new(1, crate::i18n::text("zh-Hant", "codex_mail.no_file", &[("file", &f.to_string())])))?;
        argv.extend(["--file".to_string(), inside(work, name)?]);
    }
    Ok(argv)
}

fn inside(work: &Path, file: &str) -> R<String> {
    let gone = |_| Fail::new(1, crate::i18n::text("zh-Hant", "codex_mail.no_file", &[("file", file)]));
    let root = std::fs::canonicalize(work).map_err(|e| Fail::new(1, crate::i18n::text("zh-Hant", "codex_mail.no_folder", &[("why", &e.to_string())])))?;
    let real = std::fs::canonicalize(root.join(file)).map_err(gone)?;
    if !real.starts_with(&root) {
        return Err(Fail::new(1, crate::i18n::text("zh-Hant", "codex_mail.outside", &[("file", file)])));
    }
    Ok(crate::launch::local::strip_verbatim_prefix(&real.to_string_lossy()))
}

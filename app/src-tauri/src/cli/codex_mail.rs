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
const USAGE: &str = "用法：asn codex-mail   （ASN 開的 Codex 視窗自動帶上：讓 Codex 寄信、附檔案，使用者不用自己呼叫）";
const HOW: &str = "ASN 收發室的寄信工具。回覆 [RELAY 來信] 不用這個工具：這一輪的最終回覆會自動寄回去。\
只有兩種情況才用：對方要你把檔案寄給他，或使用者要你主動寄信給別的夥伴。";

pub struct Place {
    pub codex_home: PathBuf,
    pub work: PathBuf,
}

pub async fn main(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    if !argv.is_empty() {
        return Err(Fail::new(1, USAGE));
    }
    let vars = crate::appimage::vars();
    let codex_home = crate::bridge::engines::codex::codex_home(&vars, &crate::identity::home_dir());
    let work = std::env::current_dir().map_err(|e| Fail::new(1, format!("讀不到工作資料夾：{e}")))?;
    serve(env, io, &Place { codex_home, work }).await
}

pub async fn serve(env: &Env, io: &mut Io<'_>, place: &Place) -> R<i32> {
    for line in BufReader::new(&mut *io.stdin).lines() {
        let line = line.map_err(|e| Fail::new(1, format!("讀不到要求：{e}")))?;
        let Ok(ask) = serde_json::from_str::<Value>(&line) else { continue };
        let Some(id) = ask.get("id").filter(|v| !v.is_null()) else { continue };
        let mut said = json!({ "jsonrpc": "2.0", "id": id });
        match answer(&ask, env, place).await {
            Ok(r) => said["result"] = r,
            Err(e) => said["error"] = json!({ "code": -32601, "message": e }),
        }
        writeln!(io.out, "{said}").and_then(|_| io.out.flush()).map_err(|e| Fail::new(1, format!("回不了 Codex：{e}")))?;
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
            "instructions": HOW,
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
            "description": "寄一封信給使用者或別的夥伴，可以附上工作資料夾裡的檔案。只在對方要檔案、或使用者要你主動寄信時用；一般回信直接寫在最終回覆。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "to": { "type": "string", "description": format!("完整收件位址，斜線前面是哪一台、後面是視窗名。回檔案給來信的人，照 {MAIL_HEAD_MARK} 那一行的 from 填；不知道位址先用 {FIND_TOOL} 查") },
                    "body": { "type": "string", "description": "內文；只寄檔案可以留空" },
                    "files": { "type": "array", "items": { "type": "string" }, "maxItems": super::upload::MAX_FILES, "description": "要附的檔案路徑，只能是工作資料夾裡的檔案" },
                    "expects_reply": { "type": "boolean", "description": "要等對方回信填 true，只是告知填 false" },
                    "reply_to": { "type": "string", "description": "回的是哪一封信，填那封信的 id（選填）" }
                },
                "required": ["to", "expects_reply"],
                "additionalProperties": false
            }
        },
        {
            "name": FIND_TOOL,
            "description": "查夥伴的完整收件位址。",
            "inputSchema": {
                "type": "object",
                "properties": { "name": { "type": "string", "description": "名字片段；留空列出全部" } },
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
        SEND_TOOL => match (codex_caller(env, &place.codex_home, thread_of(params)), send_args(input, &place.work)) {
            (Ok(me), Ok(argv)) => send::post(&argv, env, &mut io, &|| Ok(me.clone())).await,
            (Err(e), _) | (_, Err(e)) => Err(e),
        },
        FIND_TOOL => match find_args(input) {
            Ok(argv) => who::main(&argv, env, &mut io).await,
            Err(e) => Err(e),
        },
        other => Err(Fail::new(1, format!("沒有「{other}」這個工具"))),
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

pub fn codex_caller(env: &Env, codex_home: &Path, thread: &str) -> R<Caller> {
    let table = (env.procs)().map_err(|e| Fail::new(2, format!("讀行程表失敗：{e}")))?;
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
    let pid = codex.ok_or_else(|| Fail::new(2, "拒絕：只有 Codex 視窗裡才能用這個工具寄信"))?;
    let name = read_name_index(codex_home).0.remove(thread).ok_or_else(|| Fail::new(2, "這個 Codex 視窗還沒有名字，不能寄信；請使用者先在視窗裡用 /rename 取名"))?;
    Ok(Caller { pid, name, partner_id: None, is_background: false })
}

fn text<'a>(input: &'a Value, key: &str) -> &'a str {
    input.get(key).and_then(Value::as_str).unwrap_or("").trim()
}

fn find_args(input: &Value) -> R<Vec<String>> {
    match text(input, "name") {
        "" => Ok(vec![]),
        n if n.starts_with("--") => Err(Fail::new(1, "名字片段不能用 -- 開頭")),
        n => Ok(vec![n.to_string()]),
    }
}

pub fn send_args(input: &Value, work: &Path) -> R<Vec<String>> {
    let to = text(input, "to");
    if to.is_empty() {
        return Err(Fail::new(1, "沒有寫收件人（to）"));
    }
    if to.starts_with("u:") {
        return Err(Fail::new(1, "這個工具只能寄給使用者自己帳號底下的設備和夥伴"));
    }
    let expects = input.get("expects_reply").and_then(Value::as_bool).ok_or_else(|| Fail::new(1, "沒有寫要不要等對方回信（expects_reply）"))?;
    let mut argv: Vec<String> = ["--to", to, if expects { "--reply" } else { "--no-reply" }].map(String::from).to_vec();
    match input.get("body").and_then(Value::as_str) {
        Some("-") => return Err(Fail::new(1, "內文只有一個 - 號，沒有寄出")),
        Some(b) if !b.trim().is_empty() => argv.extend(["--body".to_string(), b.to_string()]),
        _ => {}
    }
    match text(input, "reply_to") {
        "" => {}
        id => argv.extend(["--reply-to".to_string(), id.to_string()]),
    }
    for f in input.get("files").and_then(Value::as_array).into_iter().flatten() {
        argv.extend(["--file".to_string(), inside(work, f.as_str().unwrap_or(""))?]);
    }
    Ok(argv)
}

fn inside(work: &Path, file: &str) -> R<String> {
    let gone = |_| Fail::new(1, format!("找不到檔案：{file}"));
    let root = std::fs::canonicalize(work).map_err(|e| Fail::new(1, format!("讀不到工作資料夾：{e}")))?;
    let real = std::fs::canonicalize(root.join(file)).map_err(gone)?;
    if !real.starts_with(&root) {
        return Err(Fail::new(1, format!("這個檔案不在你的工作資料夾裡，沒有寄出：{file}")));
    }
    Ok(crate::launch::local::strip_verbatim_prefix(&real.to_string_lossy()))
}

use super::caller::{backend, backend_and, find_caller, http_status, identity, relay};
use super::card::{NO_OWNER_CODE, NO_OWNER_TEXT};
use super::env::Env;
use super::grant_ask::{GrantAsk, MAYBE_USED};
use super::unsure::{mark_name, no_answer, Unsure, MAYBE_ASKED};
use super::{Fail, Io, R};
use crate::one_line::is_one_line;
use crate::relay::encode_component;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const KINDS: [&str; 7] = ["data_change", "deploy", "spend", "external_send", "account_config", "install_software", "other"];
pub const KIND_LABEL: [(&str, &str); 7] = [
    ("data_change", "修改或刪除既有資料"),
    ("deploy", "部署"),
    ("spend", "花錢或付款"),
    ("external_send", "對外寄送"),
    ("account_config", "動到主人的帳號或設定"),
    ("install_software", "安裝軟體"),
    ("other", "其他不可回復的操作"),
];
const SUMMARY_MAX: usize = 500;
const KEEP: std::time::Duration = std::time::Duration::from_secs(48 * 3600);

const USAGE: &str = "用法：
  asn room confirm-request --room <群組id|群組名> --kind <類別> --summary \"<一句話說明要做什麼>\"
    類別：data_change（修改或刪除既有資料）、deploy（部署）、spend（花錢或付款）、external_send（對外寄送）、account_config（動到帳號或設定）、install_software（安裝軟體）、other（其他不可回復的操作）
    --summary 一行、500 字內；會在群組點名你的主人，主人確認前一律不要執行
  asn room confirm-status <id> [--peek]   id 給整串，或群組裡看到的那 8 碼（不要帶 #）
    approved＝可以做（放行只能用一次，查詢就會用掉；--peek 只看不用掉）；pending 等待中；denied 被拒絕；used 已用過；expired 過期；left 已經不在那個群組
結束碼：0 可以執行／請求已送出、10 等待中、11 被拒絕、12 過期或已用掉、3 不是成員或主人不在群組、13 後台查不到主人、4 後端錯誤。";

const NO_ID: &str = "沒有收到編號。群組裡看到的 #e81cbae3 要打成 e81cbae3：# 後面的字會被命令列當成註解丟掉，把 # 拿掉，或整個用引號包起來。";

#[derive(Debug, Default, PartialEq)]
pub struct Req {
    pub room: Option<String>,
    pub kind: Option<String>,
    pub summary: Option<String>,
    pub id: Option<String>,
    pub peek: bool,
    pub help: bool,
}

use crate::attach::is_uuid;

/// 解析子命令後面的參數（sub＝confirm-request 或 confirm-status）
pub fn parse_args(sub: &str, argv: &[String]) -> R<Req> {
    let mut a = Req::default();
    let mut i = 0;
    while i < argv.len() {
        let k = argv[i].as_str();
        let mut need = || -> R<String> {
            i += 1;
            argv.get(i).cloned().ok_or_else(|| Fail::new(1, format!("{k} 缺少參數\n{}", USAGE)))
        };
        match k {
            "--room" => a.room = Some(need()?),
            "--kind" => a.kind = Some(need()?),
            "--summary" => a.summary = Some(need()?),
            "--peek" => a.peek = true,
            "--help" | "-h" => a.help = true,
            _ if sub == "confirm-status" && !k.starts_with("--") && a.id.is_none() => a.id = Some(k.to_string()),
            _ => return Err(Fail::new(1, format!("不認得的參數 {k}\n{}", USAGE))),
        }
        i += 1;
    }
    if a.help {
        return Ok(a);
    }
    if sub == "confirm-request" {
        if a.peek || a.id.is_some() {
            return Err(Fail::new(1, format!("--peek 與編號只用在 confirm-status\n{}", USAGE)));
        }
        let room = a.room.as_deref().map(str::trim).unwrap_or("");
        if room.is_empty() {
            return Err(Fail::new(1, format!("請用 --room 指定群組\n{}", USAGE)));
        }
        let kind = a.kind.as_deref().unwrap_or("");
        if !KINDS.contains(&kind) {
            return Err(Fail::new(1, format!("--kind 要是 {} 其中之一\n{}", KINDS.join("、"), USAGE)));
        }
        let summary = a.summary.as_deref().map(str::trim).unwrap_or("");
        if !is_one_line(summary) {
            return Err(Fail::new(1, format!("--summary 只能一行，不能有換行或控制字元\n{}", USAGE)));
        }
        let n = summary.chars().count();
        if n == 0 || n > SUMMARY_MAX {
            return Err(Fail::new(1, format!("--summary 要 1 到 {SUMMARY_MAX} 字，一句話說明要做什麼\n{}", USAGE)));
        }
    } else {
        if a.room.is_some() || a.kind.is_some() || a.summary.is_some() {
            return Err(Fail::new(1, format!("--room／--kind／--summary 只用在 confirm-request\n{}", USAGE)));
        }
        if !a.id.as_deref().is_some_and(|v| is_uuid(v) || short_of(v).is_some()) {
            return Err(Fail::new(1, format!("{}\n{}", if a.id.is_none() { NO_ID } else { "請給請求的編號（confirm-request 印出的 id）" }, USAGE)));
        }
    }
    Ok(a)
}

fn short_of(v: &str) -> Option<String> {
    let v = v.strip_prefix('#').unwrap_or(v);
    (v.len() == 8 && v.bytes().all(|b| b.is_ascii_hexdigit())).then(|| v.to_ascii_lowercase())
}

fn asked_dir(work_dir: &Path) -> PathBuf {
    work_dir.join("confirms")
}

fn remember(work_dir: &Path, cid: &str) -> std::io::Result<()> {
    if !is_uuid(cid) {
        return Ok(());
    }
    let dir = asked_dir(work_dir);
    std::fs::create_dir_all(&dir)?;
    crate::private_fs::open_append(&dir.join(cid))?;
    for f in std::fs::read_dir(&dir)?.flatten() {
        let old = f.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|e| e > KEEP));
        if old {
            std::fs::remove_file(f.path())?;
        }
    }
    Ok(())
}

fn full_id(work_dir: &Path, want: &str) -> Option<String> {
    let Some(short) = short_of(want) else { return Some(want.to_string()) };
    let mut hits = std::fs::read_dir(asked_dir(work_dir)).ok()?.flatten().filter_map(|f| f.file_name().into_string().ok()).filter(|n| is_uuid(n) && n.starts_with(&short));
    hits.next().filter(|_| hits.next().is_none())
}

fn kind_label(k: &str) -> &'static str {
    KIND_LABEL.iter().find(|(c, _)| *c == k).map(|(_, l)| *l).unwrap_or("其他不可回復的操作")
}

pub fn status_line(status: &str, consumed: bool) -> (String, i32) {
    match status {
        "approved" if consumed => ("approved：主人已同意，可以執行這一次（放行已用掉，不能再用第二次）".into(), 0),
        "approved" => ("approved：主人已同意（只是查看，放行還沒用掉）".into(), 0),
        "pending" => ("pending：還在等主人確認，先不要執行；稍後再查".into(), 10),
        "denied" => ("denied：主人拒絕了，不要執行".into(), 11),
        "used" => ("used：這個放行已經用過了，要再做一次要重新請主人確認".into(), 12),
        "left" => ("left：你已經不在那個群組了，不要執行".into(), 12),
        "expired" => ("expired：請求已過期（24 小時），要做的話重新請主人確認".into(), 12),
        other => (format!("未知的狀態 {other}，不要執行"), 4),
    }
}

pub async fn main(sub: &str, argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    let a = parse_args(sub, argv)?;
    if a.help {
        io.outln(USAGE);
        return Ok(0);
    }
    let id = identity(env, true)?;
    let me = find_caller(env, "請主人確認")?;
    let my_key = format!("{}~{}", id.node, me.name);
    let rl = relay(&id, &me.name);

    if sub == "confirm-status" {
        let want = a.id.clone().unwrap_or_default();
        let Some(cid) = full_id(&id.work_dir, &want) else {
            return Err(Fail::new(3, format!("這台沒有送過 {want} 這個請求，或已經超過兩天。請給 confirm-request 印出的整串 id；找不到就重新請主人確認")));
        };
        let ask = GrantAsk::begin(&asked_dir(&id.work_dir), &cid, a.peek);
        let mut body = json!({ "as_agent": me.name, "id": cid, "consume": !a.peek });
        if let Some(client_id) = &ask.client_id {
            body["client_id"] = json!(client_id);
        }
        let res = rl.api("room_confirm_status", Some(body)).await.map_err(|e| match http_status(&e) {
            Some(403) => Fail::new(3, "被擋：這個請求不是你（這個視窗）發的"),
            Some(404) => Fail::new(3, "找不到這個請求"),
            _ if ask.is_kept() && no_answer(&e) => backend_and(e, MAYBE_USED),
            _ => backend(e),
        })?;
        if let Err(e) = ask.answered() {
            io.errln(&format!("這次查詢的編號清不掉（{e}）。放行還是只算一次，做完就不要再拿它做別件事"));
        }
        let st = res.get("status").and_then(Value::as_str).unwrap_or("");
        let (line, code) = status_line(st, res.get("consumed").and_then(Value::as_bool).unwrap_or(false));
        io.outln(&line);
        return Ok(code);
    }

    let want = a.room.clone().unwrap_or_default();
    let rid = super::room::my_room_id(&rl, &my_key, &me, want.trim()).await?;
    let kind = a.kind.clone().unwrap_or_default();
    let summary = a.summary.clone().unwrap_or_default();
    let now = crate::heartbeat::now_ms();
    let who = me.partner_id.as_ref().map_or_else(|| me.name.clone(), ToString::to_string);
    let again = Unsure::find(&id.work_dir, &mark_name(&["confirm-request", &who, &rid, &kind, summary.trim()], &[]), now);
    let marked = again.keep(&[], now);
    if !marked {
        io.errln(&crate::i18n::text("zh-Hant", "err.unsure_mark_failed_confirm", &[]));
    }
    let body = json!({ "room": rid, "as_agent": me.name, "kind": kind, "summary": summary.trim(), "client_id": again.client_id });
    let res = rl.api(&format!("room_confirm_request&room={}", encode_component(&rid)), Some(body)).await.map_err(|e| match http_status(&e) {
        _ if no_answer(&e) && (marked || again.keep(&[], now)) => backend_and(e, MAYBE_ASKED),
        _ => {
            again.clear_if_rejected(&e);
            match http_status(&e) {
                Some(403) => Fail::new(3, "被擋：不是這個群組的成員"),
                Some(429) => Fail::new(4, "你在這個群組的待確認請求太多了（最多 5 筆），等主人處理後再送"),
                Some(409) if e.contains("owner_not_member") => Fail::new(3, "你的主人不在這個群組，請不了確認；先不要動手，在群組說一聲，或寄信問你的主人"),
                Some(409) if e.contains("no_owner") => Fail::new(NO_OWNER_CODE, format!("{NO_OWNER_TEXT}，請不了確認；先不要動手，請你的主人確認這台電腦有沒有登入 ASN 帳號")),
                _ => backend(e),
            }
        }
    })?;
    again.done();
    let cid = res.get("id").and_then(Value::as_str).unwrap_or("");
    let short = res.get("short").and_then(Value::as_str).unwrap_or("");
    io.outln(&format!("已請主人確認（#{short}，{}）。確認前不要執行；這段時間只回報「已請主人確認」。", kind_label(&kind)));
    io.outln(&format!("id={cid}"));
    if let Err(e) = remember(&id.work_dir, cid) {
        io.errln(&format!("這台沒記下這個編號（{e}），之後查詢要給整串 id"));
    }
    io.outln(&format!("之後用 {} confirm-status {cid} 查有沒有放行（approved 才能做，放行只能用一次、24 小時內有效）", env.prefix("room").unwrap_or_else(|| "asn room".into())));
    Ok(0)
}
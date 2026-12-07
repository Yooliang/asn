//! 核對轉交對象：收發室 worker 的 SendMessage 要送到哪個視窗，橋事先就知道。
//! 兩道防線：
//! 核對抬頭：inflight 檔除了編號與目標，也存橋送出那一封第一行（去掉行尾空白）的 sha256；hook 與 SENT 比對都要求訊息第一行與橋給的完全一樣。
//! 1. worker 的 PreToolUse hook（`asn-cli forward-gate`）：橋每次送 BRIDGE-FORWARD 前，先把 {編號: 目標} 寫進 worker 資料夾的
//!    inflight 檔；hook 只認訊息第一行行尾固定格式的 ` id=<編號>`，編號要在 inflight 裡、收件人要等於它的目標才放行，否則 deny。
//!    hook 自己執行不了（asn-cli 不在、當掉）時 Claude Code 會放行，由 worker.rs 的 SENT 比對兜底。
//! 2. SENT 以工具呼叫為準（見 worker.rs 的 Parser）。
//! 這裡放兩邊共用的純函式：行尾編號的解析、inflight 檔的讀寫、hook 的判斷與 log。
use super::mail_id::MailId;
use crate::hex_lower::sha256_hex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;

/// inflight 檔名（放在 worker 資料夾）
pub const INFLIGHT_FILE: &str = "forward-inflight.json";
/// hook 的 log 檔名（放在 worker 資料夾）：只記放行或擋下、編號、理由，不記信件內文
pub const GATE_LOG_FILE: &str = "forward-gate.log";
const GATE_LOG_MAX: u64 = 256 * 1024;
/// 內文檔資料夾（放在 worker 資料夾）：橋存的原文，檔名是信件編號
pub const BODY_DIR: &str = "forward-body";
/// 已套用紀錄資料夾：hook 換上原文之後寫下原文雜湊，檔名是信件編號
pub const APPLIED_DIR: &str = "forward-applied";

use crate::attach::is_uuid;

mod full_check;
pub use full_check::{read_full, write_full, FULL_DIR};

/// 橋接指令的信件外框：開頭那一行與結尾那一行
pub const FRAME_OPEN: &str = "<<<MAIL";
pub const FRAME_CLOSE: &str = "MAIL>>>";

/// 拿掉模型誤帶進來的信件外框：開頭單獨一行的 `<<<MAIL`、結尾單獨一行的 `MAIL>>>`（各至多一個），
/// 只拿外框那一行與緊鄰的一個換行（外框外面的空白與空行也去掉），內文一個字都不動（含第一行的行首空白、最後一行的行尾）。判斷編號、比對抬頭、SENT 比對之前都先過這一關。
/// 沒有外框就原樣回傳（連前後空白都不動）：判斷用的字串和放行時實際送出的字串要一致
pub fn strip_frame(text: &str) -> &str {
    let mut t = text;
    let mut framed = false;
    // 開頭外框：外框前面的空白與空行在外框外面，可以去掉；只拿外框那一行和它後面的那一個換行，內文第一行的行首空白不動
    if let Some((h, rest)) = t.trim_start().split_once('\n') {
        if h.trim() == FRAME_OPEN {
            t = rest;
            framed = true;
        }
    }
    // 結尾外框：外框後面的空白與空行在外框外面，可以去掉；只拿 MAIL>>> 那一行和它前面的那一個換行，內文最後一行的行尾不動
    let e = t.trim_end();
    match e.rsplit_once('\n') {
        Some((rest, l)) if l.trim() == FRAME_CLOSE => {
            t = rest.strip_suffix('\r').unwrap_or(rest);
            framed = true;
        }
        None if framed && e.trim() == FRAME_CLOSE => return "", // 只有外框、中間沒有內容
        _ => {}
    }
    if framed { t } else { text }
}

/// 第一行行尾沒有轉交編號時，退回給模型的理由：直接說錯在哪。raw＝模型送來的原始 message
pub fn no_id_reason(raw: &str) -> String {
    let stripped = strip_frame(raw);
    let head = first_line(stripped);
    if stripped.trim().is_empty() {
        return "message 是空的，或只有 <<<MAIL／MAIL>>> 外框而中間沒有內容：message 要放外框中間的信件內容，第一行是 [RELAY 來信]…".into();
    }
    if head.starts_with(FRAME_OPEN) {
        return "第一行不可以是 <<<MAIL，請去掉外框：message 只放 <<<MAIL 與 MAIL>>> 這兩行中間的內容，第一行是 [RELAY 來信]…".into();
    }
    if head.starts_with("[BRIDGE-FORWARD") {
        return "第一行是橋接指令的標頭 [BRIDGE-FORWARD…]，不是信件內容：message 只放 <<<MAIL 與 MAIL>>> 這兩行中間的內容，第一行是 [RELAY 來信]…".into();
    }
    if stripped != raw {
        return "已去掉 <<<MAIL／MAIL>>> 外框，但剩下的第一行行尾仍沒有轉交編號（id=…）：message 要是外框中間的內容，第一行 [RELAY 來信]… 一字不改".into();
    }
    "訊息第一行行尾沒有轉交編號（id=…）：message 要是 <<<MAIL 與 MAIL>>> 這兩行中間的內容，第一行是 [RELAY 來信]…，一字不改，不要在前面加任何字".into()
}

/// 閘門退回的原因分類（#2146 ③）。連續被擋「同一類」才算同一種原因：退回理由的整串文字裡有編號、收件人名，每次都不一樣，不能拿來比對。
/// 分類只看這份檔案裡各個退回理由固有的關鍵句；理由改字時，下面 classify_deny 的測試（逐一呼叫 check／no_id_reason）會變紅
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DenyKind {
    /// 帶了 <<<MAIL／MAIL>>> 外框或橋接指令標頭，或內容只剩外框
    Frame,
    /// 第一行行尾沒有轉交編號
    NoId,
    /// 缺少 to 或 message 欄位
    MissingFields,
    /// recipient 與 to 兩個收件人欄位不一致
    RecipientConflict,
    /// 收件人填錯
    WrongTo,
    /// 抬頭（第一行）與橋送出的不一致
    HeadMismatch,
    /// 轉交編號不在進行中
    NotInFlight,
    /// 轉交紀錄檔暫時讀不到
    RecordUnreadable,
    /// 整封核對不一致：模型重打的內容和橋存的原信不同（#2945）
    BodyMismatch,
}

impl DenyKind {
    /// 固定代號：寫 bridge.log、也是通知後台時帶的原因（後台只認這幾個字）
    pub fn code(self) -> &'static str {
        match self {
            DenyKind::Frame => "frame",
            DenyKind::NoId => "no_id",
            DenyKind::MissingFields => "missing_fields",
            DenyKind::RecipientConflict => "recipient_conflict",
            DenyKind::WrongTo => "wrong_to",
            DenyKind::HeadMismatch => "head_mismatch",
            DenyKind::NotInFlight => "not_in_flight",
            DenyKind::RecordUnreadable => "record_unreadable",
            DenyKind::BodyMismatch => "body_mismatch",
        }
    }

    /// 通知擁有者時帶給後台的原因代號：後台只認上面前八種（#2146），整封不一致沿用最接近的「和原信不一致」
    pub fn notice_code(self) -> &'static str {
        match self {
            DenyKind::BodyMismatch => DenyKind::HeadMismatch.code(),
            k => k.code(),
        }
    }
}

/// 把閘門退回給模型的理由文字歸成一類；認不得的（不是閘門的退回）回 None，不算被擋
pub fn classify_deny(reason: &str) -> Option<DenyKind> {
    let has = |s: &str| reason.contains(s);
    if has("內容和原信不一致") {
        Some(DenyKind::BodyMismatch)
    } else if has("缺少 to（收件人）") {
        Some(DenyKind::MissingFields)
    } else if has("兩個收件人欄位不一致") {
        Some(DenyKind::RecipientConflict)
    } else if has("第一行不可以是 <<<MAIL") || has("外框而中間沒有內容") || has("橋接指令的標頭") {
        Some(DenyKind::Frame)
    } else if has("沒有轉交編號") {
        Some(DenyKind::NoId)
    } else if has("收件人應為") {
        Some(DenyKind::WrongTo)
    } else if has("訊息抬頭") {
        Some(DenyKind::HeadMismatch)
    } else if has("不在進行中") {
        Some(DenyKind::NotInFlight)
    } else if has("轉交紀錄檔暫時讀不到") {
        Some(DenyKind::RecordUnreadable)
    } else {
        None
    }
}

/// 第一行（不含換行符，也去掉行尾的 \r 與空白）
pub fn first_line(text: &str) -> &str {
    text.split('\n').next().unwrap_or("").trim_end()
}

/// 抬頭（第一行）行尾固定格式的編號：最後一個 ` id=<uuid>`，後面只能接來信抬頭固定的尾巴
/// （` engine=<引擎>`、` reply=yes|no|?`，兩者各至多一次、依此順序），不能有別的字。
/// 一定取「最後一個」，所以抬頭前半段（寄件人名、群組名、成員名）裡出現的 ` id=…` 不算。
pub fn trailing_id(first_line: &str) -> Option<String> {
    let i = first_line.rfind(" id=")?;
    let rest = &first_line[i + 4..];
    let id = rest.get(..36)?;
    if !is_uuid(id) {
        return None;
    }
    let mut tail = &rest[36..];
    if let Some(t) = tail.strip_prefix(" engine=") {
        let n = t.find(' ').unwrap_or(t.len());
        let eng = &t[..n];
        if eng.is_empty() || !eng.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-')) {
            return None;
        }
        tail = &t[n..];
    }
    if let Some(t) = tail.strip_prefix(" reply=") {
        if !matches!(t, "yes" | "no" | "?") {
            return None;
        }
        tail = "";
    }
    tail.is_empty().then(|| id.to_ascii_lowercase())
}

/// 送給 worker 的訊息，第一行行尾一定要有這封的編號（hook 與 SENT 比對都只認行尾）：已經有（來信抬頭本來就有）就不動，沒有就補在行尾
pub fn ensure_head_id(text: &str, id: &str) -> String {
    let (head, rest) = match text.split_once('\n') {
        Some((h, r)) => (h, Some(r)),
        None => (text, None),
    };
    let bare = head.strip_suffix('\r').unwrap_or(head);
    if trailing_id(bare).as_deref() == Some(&id.to_ascii_lowercase()) {
        return text.to_string();
    }
    let cr = if head.ends_with('\r') { "\r" } else { "" };
    match rest {
        Some(r) => format!("{bare} id={id}{cr}\n{r}"),
        None => format!("{bare} id={id}{cr}"),
    }
}

/// 橋送出那一封第一行的指紋：去掉行尾的 \r 與空白後取 sha256（十六進位）。第一行就是第一個換行之前的內容
pub fn head_hash(first_line: &str) -> String {
    sha256_hex(first_line.trim_end().as_bytes())
}

/// inflight 檔裡的一筆：橋指定的收件人，以及第一行的指紋（舊檔沒有就不比對）
#[derive(Debug, Clone, PartialEq)]
pub struct InflightItem {
    pub to: String,
    pub head: Option<String>,
    /// 全文雜湊（有＝這封走原文替換：hook 讀內文檔、核對雜湊、換上原文）
    pub body: Option<String>,
}

/// 寫 inflight 檔：{"v":2,"items":{編號:{"to":目標,"head":指紋}}}。原子寫入，hook 讀到的一定是完整的一份
pub fn write_inflight(dir: &Path, items: &[(String, String, Option<String>)]) -> std::io::Result<()> {
    write_inflight_with(dir, items, &HashMap::new())
}

/// 同 write_inflight；bodies＝{編號: 全文雜湊}，有的那幾封多寫一個 body 欄位
pub fn write_inflight_with(dir: &Path, items: &[(String, String, Option<String>)], bodies: &HashMap<MailId, String>) -> std::io::Result<()> {
    let mut m = serde_json::Map::new();
    for (id, to, head) in items {
        let mut e = json!({ "to": to, "head": head });
        if let Some(b) = bodies.get(id) {
            e["body"] = json!(b);
        }
        m.insert(id.to_ascii_lowercase(), e);
    }
    crate::settings::atomic::write(&dir.join(INFLIGHT_FILE), json!({ "v": 2, "items": m }).to_string().as_bytes(), crate::settings::atomic::STATE)
}

/// 全文雜湊（sha256，十六進位）：逐位元組，不做任何換行或空白處理
pub fn body_hash(text: &str) -> String {
    sha256_hex(text.as_bytes())
}

/// 走原文替換時交給 worker 的佔位行（第一行行尾有編號，hook 與 SENT 比對都認得）
pub fn placeholder_line(id: &str) -> String {
    format!("[ASN 轉交未帶入內文] 這封信的內文沒有送到，收發室會重送，不用回覆。 id={id}")
}

fn file_of(dir: &Path, sub: &str, id: &str) -> Option<std::path::PathBuf> {
    is_uuid(id).then(|| dir.join(sub).join(id.to_ascii_lowercase()))
}

/// 內文與紀錄的資料夾只給本機使用者讀寫（Unix 0700；Windows 沿用使用者資料夾的權限）
fn private_dir(dir: &Path, sub: &str) {
    let d = dir.join(sub);
    let _ = std::fs::create_dir_all(&d);
    crate::private_fs::restrict_dir(&d);
}

pub fn write_body(dir: &Path, id: &str, text: &str) -> std::io::Result<()> {
    let f = file_of(dir, BODY_DIR, id).ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "bad id"))?;
    private_dir(dir, BODY_DIR);
    crate::settings::atomic::write(&f, text.as_bytes(), crate::settings::atomic::STATE)
}

pub fn remove_applied(dir: &Path, id: &str) {
    if let Some(f) = file_of(dir, APPLIED_DIR, id) {
        let _ = std::fs::remove_file(f);
    }
}

pub fn remove_body(dir: &Path, id: &str) {
    if let Some(f) = file_of(dir, BODY_DIR, id) {
        let _ = std::fs::remove_file(f);
    }
}

pub fn read_body(dir: &Path, id: &str) -> Option<String> {
    std::fs::read_to_string(file_of(dir, BODY_DIR, id)?).ok()
}

pub fn write_applied(dir: &Path, id: &str, hash: &str) -> std::io::Result<()> {
    let f = file_of(dir, APPLIED_DIR, id).ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "bad id"))?;
    private_dir(dir, APPLIED_DIR);
    crate::settings::atomic::write(&f, hash.as_bytes(), crate::settings::atomic::STATE)
}

pub fn read_applied(dir: &Path, id: &str) -> Option<String> {
    std::fs::read_to_string(file_of(dir, APPLIED_DIR, id)?).ok()
}

/// 內文檔與已套用紀錄：編號不在 live 裡的刪掉（live＝None＝全部刪，啟動時清舊檔用）
pub fn prune_files(dir: &Path, live: Option<&crate::key_tables::MailIdSet>) {
    for sub in [BODY_DIR, APPLIED_DIR, FULL_DIR] {
        let Ok(rd) = std::fs::read_dir(dir.join(sub)) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if live.is_none_or(|l| !l.contains(&name)) {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
}

pub fn read_inflight(dir: &Path) -> Option<crate::key_tables::MailIdTable<InflightItem>> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(dir.join(INFLIGHT_FILE)).ok()?).ok()?;
    let items = v.get("items")?.as_object()?;
    Some(
        items
            .iter()
            .filter_map(|(k, t)| match t {
                Value::String(to) => Some((k.clone(), InflightItem { to: to.clone(), head: None, body: None })), // v1
                Value::Object(o) => Some((k.clone(), InflightItem { to: o.get("to")?.as_str()?.to_string(), head: o.get("head").and_then(Value::as_str).map(String::from), body: o.get("body").and_then(Value::as_str).map(String::from) })),
                _ => None,
            })
            .collect(),
    )
}

/// 一次 SendMessage 呼叫的收件人與訊息（`to`／`message`），以及工具另外帶的 `recipient`（有的話必須與 `to` 一致）。
/// 工具另外帶的 `content` 只是內文的預覽（前幾十個字加「…」），不是完整內文，完全不看
#[derive(Debug, Clone, PartialEq)]
pub struct SendCall {
    pub to: String,
    pub message: String,
    /// `recipient` 有出現但與 `to` 不一致（或不是字串）
    pub inconsistent: bool,
    /// 不一致時實際可能的收件人（給 log／通知用）
    pub other_to: Option<String>,
}

/// 轉交內容和原信比對的紀錄（只量，不擋）：只有編號與數字，絕不含內文。
/// 比對前只統一換行和結尾空白；sent＝橋交給 worker 的字元數，got＝worker 實際送出的字元數，prefix／suffix＝開頭／結尾相同幾個字元。
/// 原文暫存被擠掉或編號不認得時是 no-original，要另外算，分母才準。
pub fn body_compare_line(id: &str, original: Option<&str>, got: &str) -> String {
    let got_chars = got.chars().count();
    let Some(original) = original else {
        return format!("forward-body id={id} result=no-original got={got_chars}");
    };
    let sent_chars = original.chars().count();
    if original == got {
        return format!("forward-body id={id} result=same sent={sent_chars} got={got_chars}");
    }
    let (a, b) = (normalize_body(original), normalize_body(got));
    if a == b {
        return format!("forward-body id={id} result=whitespace sent={sent_chars} got={got_chars}");
    }
    let (ac, bc): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let prefix = ac.iter().zip(&bc).take_while(|(x, y)| x == y).count();
    let room = ac.len().min(bc.len()) - prefix; // 結尾不和開頭重疊
    let suffix = ac.iter().rev().zip(bc.iter().rev()).take(room).take_while(|(x, y)| x == y).count();
    format!("forward-body id={id} result=diff sent={sent_chars} got={got_chars} prefix={prefix} suffix={suffix}")
}

/// 內文量測（body_compare_line）與整封核對（full_check）共用的統一寫法，模型重打時「必然會改掉」的字在這裡抹平：
/// 處理：①開頭的 BOM；②`\r\n` 與單獨的 `\r` 都當成換行（模型輸出沒有單獨的 `\r`）；③每一行行尾的空格與 Tab；④整份結尾的任何空白（含全形空白、NBSP、換行）。
/// 刻意不處理（改了就算竄改，照樣擋）：行首縮排、行中的空格與 Tab、行尾的全形空白與 NBSP（只有整份結尾才去）、
/// 零寬字元與其他控制字元（NUL、`\u{b}`、`\u{c}` 等，ZWJ 會改變 emoji 的樣子）、反斜線（Windows 路徑）、空行的數量。
fn normalize_body(s: &str) -> String {
    let s = s.strip_prefix('\u{feff}').unwrap_or(s);
    let s = s.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = s.split('\n').map(|l| l.trim_end_matches([' ', '\t'])).collect();
    lines.join("\n").trim_end().to_string()
}

/// 從 SendMessage 的 tool_input 取出呼叫內容；缺 `to` 或 `message` 回 None
pub fn parse_send_call(input: &Value) -> Option<SendCall> {
    let to = input.get("to")?.as_str()?.to_string();
    let message = input.get("message")?.as_str()?.to_string();
    let mut inconsistent = false;
    let mut other_to = None;
    if let Some(r) = input.get("recipient") {
        if r.as_str() != Some(to.as_str()) {
            inconsistent = true;
            other_to = Some(r.as_str().unwrap_or("(不是字串)").to_string());
        }
    }
    Some(SendCall { to, message, inconsistent, other_to })
}

#[derive(Debug, Clone, PartialEq)]
pub enum Verdict {
    Allow,
    /// 放行，而且要把訊息換成橋存的原文（編號）
    Replace(String),
    /// 放行，而且把訊息換成拿掉外框後的內容（不換原文的模式：模型帶了 <<<MAIL／MAIL>>>，收件人不該看到外框）
    Strip(String),
    Deny(String),
}

/// hook 的判斷。input＝hook 收到的整個 JSON（stdin）；inflight＝橋寫的 {編號: 目標}
pub fn check(input: &Value, inflight: Option<&crate::key_tables::MailIdTable<InflightItem>>) -> (Verdict, String) {
    if input.get("tool_name").and_then(Value::as_str) != Some("SendMessage") {
        return (Verdict::Allow, "not SendMessage".into());
    }
    let Some(call) = input.get("tool_input").and_then(parse_send_call) else {
        return (Verdict::Deny("這次 SendMessage 缺少 to（收件人）或 message（內容）欄位：to 填橋接指令的 to=<session名>，message 填 <<<MAIL 與 MAIL>>> 中間的內容".into()), "deny: missing to/message".into());
    };
    if call.inconsistent {
        return (Verdict::Deny("recipient 與 to 兩個收件人欄位不一致：請只填 to，值是橋接指令的 to=<session名>".into()), "deny: inconsistent recipient".into());
    }
    // 模型可能把信件外框（<<<MAIL／MAIL>>>）也帶進 message：先拿掉再判斷；放行時 Replace 本來就換成橋存的原文
    let msg = strip_frame(&call.message);
    let Some(id) = trailing_id(first_line(msg)) else {
        let why = no_id_reason(&call.message);
        let tag = if first_line(msg).starts_with(FRAME_OPEN) { "framed" } else { "no trailing id" };
        return (Verdict::Deny(why), format!("deny: {tag}"));
    };
    // 讀不到 inflight 檔（暫時讀不到、檔案壞了）和「編號不在進行中」是兩回事：理由與 log 分開寫
    let Some(flight) = inflight else {
        return (Verdict::Deny("轉交紀錄檔暫時讀不到（橋正在更新紀錄），請等幾秒後再送一次同一封".into()), format!("deny id={id}: inflight file unreadable"));
    };
    let Some(item) = flight.get(&id) else {
        return (Verdict::Deny("這個轉交編號不在進行中（這封可能已轉交完成或已作廢），請不要再轉交它".into()), format!("deny id={id}: not in flight"));
    };
    if call.to != item.to {
        return (Verdict::Deny(format!("收件人應為 {}，你填的是 {}：請把 to 改成 {} 再送", item.to, call.to, item.to)), format!("deny id={id}: expected={} actual={}", item.to, call.to));
    }
    // 核對抬頭：第一行要和橋送出的完全一樣（只容許前後空白與 \r 的差異）；第二行以後不比
    if let Some(h) = &item.head {
        if &head_hash(first_line(msg)) != h {
            return (Verdict::Deny("訊息抬頭（第一行）和橋接指令裡的信件第一行不一樣（多了、少了或改了字）：message 的第一行要逐字等於外框中間的第一行 [RELAY 來信]…".into()), format!("deny id={id}: head mismatch"));
        }
    }
    if item.body.is_some() {
        return (Verdict::Replace(id.clone()), format!("allow id={id} to={} exact", item.to));
    }
    // 不換原文的模式：模型帶了外框就把外框拿掉再放行；沒帶外框的訊息一個字都不動
    if msg != call.message {
        return (Verdict::Strip(msg.to_string()), format!("allow id={id} to={} frame-stripped", item.to));
    }
    (Verdict::Allow, format!("allow id={id} to={}", item.to))
}

/// hook 的整個流程：stdin 文字 → （要印出的 JSON，要記的 log 行）。印出 None＝放行（什麼都不說）
pub fn run_hook(dir: &Path, stdin: &str) -> (Option<String>, String) {
    run_hook_with(dir, stdin, || std::thread::sleep(std::time::Duration::from_millis(100)))
}

/// `pause`：第一次讀不到時，再讀之前要做的事（正式版是等一下，測試用它把檔案放進去，不靠時間）
fn run_hook_with(dir: &Path, stdin: &str, pause: impl FnOnce()) -> (Option<String>, String) {
    let Ok(input) = serde_json::from_str::<Value>(stdin) else {
        return (None, "allow: unreadable hook input".into());
    };
    let mut inflight = read_inflight(dir);
    if inflight.is_none() && input.get("tool_name").and_then(Value::as_str) == Some("SendMessage") {
        // 橋正好在換檔、或暫時讀不到：短暫等一下再讀一次，還是讀不到才擋
        pause();
        inflight = read_inflight(dir);
    }
    let (v, log) = check(&input, inflight.as_ref());
    let (v, log) = full_check::gate(dir, &input, v, log); // 整封核對（#2945）：原文替換不經這裡
    match v {
        Verdict::Allow => (None, log),
        Verdict::Strip(text) => {
            let mut ti = input.get("tool_input").cloned().unwrap_or(Value::Null);
            ti["message"] = json!(text);
            (Some(json!({ "hookSpecificOutput": { "hookEventName": "PreToolUse", "permissionDecision": "allow", "updatedInput": ti } }).to_string()), log)
        }
        Verdict::Replace(id) => {
            let want = inflight.as_ref().and_then(|f| f.get(&id)).and_then(|i| i.body.clone()).unwrap_or_default();
            match apply_exact(dir, &input, &id, &want) {
                Ok(out) => (Some(out), log),
                Err(why) => (
                    Some(json!({ "hookSpecificOutput": { "hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": "轉交內文暫時讀不到，收發室會重送" } }).to_string()),
                    format!("deny id={id}: {why}"),
                ),
            }
        }
        Verdict::Deny(why) => (
            Some(json!({ "hookSpecificOutput": { "hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": why } }).to_string()),
            log,
        ),
    }
}

/// 原文替換：讀內文檔、核對雜湊、先寫下已套用紀錄，最後才輸出「放行並換上原文」。順序不能換：
/// 紀錄沒寫成就不放行；放行後 stdout 出錯的情況，橋收到 Sent 時會因為有紀錄但內容沒送到而以別的方式發現（機率低，接受）
fn apply_exact(dir: &Path, input: &Value, id: &str, want: &str) -> Result<String, String> {
    let body = read_body(dir, id).ok_or("body file unreadable")?;
    if body_hash(&body) != want {
        return Err("body hash mismatch".into());
    }
    write_applied(dir, id, want).map_err(|e| format!("applied record write failed: {e}"))?;
    let ti = input.get("tool_input").ok_or("no tool_input")?;
    let to = ti.get("to").and_then(Value::as_str).ok_or("no to")?;
    let summary = ti.get("summary").and_then(Value::as_str).unwrap_or("轉交 relay 來信");
    Ok(json!({ "hookSpecificOutput": { "hookEventName": "PreToolUse", "permissionDecision": "allow", "updatedInput": { "to": to, "summary": summary, "message": body } } }).to_string())
}

/// 在 hook 的 log 檔加一行（超過上限就換檔）；寫不進去不影響判斷
pub fn append_gate_log(dir: &Path, now_ms: u64, line: &str) {
    use std::io::Write;
    let f = dir.join(GATE_LOG_FILE);
    if std::fs::metadata(&f).map(|m| m.len() > GATE_LOG_MAX).unwrap_or(false) {
        let _ = std::fs::rename(&f, dir.join(format!("{GATE_LOG_FILE}.1")));
    }
    if let Ok(mut h) = std::fs::OpenOptions::new().create(true).append(true).open(&f) {
        let _ = writeln!(h, "{now_ms} {line}");
    }
}

#[cfg(test)]
mod tests;

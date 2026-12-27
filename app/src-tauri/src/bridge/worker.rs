//! 收發室 worker：常駐的 `claude -p`（stream-json），只開 ListAgents／SendMessage／ToolSearch 三個工具。
//! 內容：系統提示、BRIDGE-FORWARD 區塊（每次啟動隨機 nonce）、
//! SENT／FAIL／REPLY 輸出解析、「SendMessage 真的成功但漏寫 SENT」的補救、假 nonce 時重啟。
//! 子程序一律無視窗（nowin），PID 記進 mailbox.pid，ASN 結束時只關這個記下的 PID。
use super::orphans::{lead_own_group, OwnGroup};
use super::mail_id::MailId;
use crate::nowin::NoWindow;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;

const INFLIGHT_MAX: usize = 200;
/// 比對用原文暫存的總量上限
const ORIGINALS_MAX_BYTES: usize = 8 * 1024 * 1024;
/// 已經結束（Sent／Fail／逾時）的編號還記著多少個：之後才出現的同編號呼叫（重複送、送錯）仍認得出來
const RECENT_MAX: usize = 200;

/// 工具呼叫編號（stream-json 的 tool_use id）：不是信件編號
#[derive(PartialEq, Eq, Hash)]
struct ToolCallId(String);

impl std::borrow::Borrow<str> for ToolCallId {
    fn borrow(&self) -> &str {
        &self.0
    }
}

/// 一次 SendMessage 呼叫（帶著橋認得的編號）等著工具結果
struct PendingCall {
    id: String,
    /// 橋指定的收件人
    expected: String,
    /// 實際呼叫的收件人
    actual: String,
    /// 收件人正確、欄位前後一致：成功才算轉交成功
    correct: bool,
}

/// SendMessage 工具結果的判讀
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ToolOutcome {
    /// 明確成功：內容解析出 `success:true`
    Ok,
    /// 明確失敗：is_error=true，或內容解析出 `success:false`（SendMessage 失敗時不帶 is_error，內容是 `{"success":false,...}`）
    Failed,
    /// 看不懂：解析不出 success 欄位（Claude Code 改了格式、內容不是 JSON 等）。
    /// 呼叫的收件人與編號都正確時照成功算（否則格式一變，所有轉交都會走逾時），由呼叫端另記一行警告
    Unknown,
}

/// 判讀 tool_result 的內容（可能是字串、物件，或文字區塊的陣列）
/// 工具結果的文字內容（字串，或一串 {text}）接在一起
pub fn tool_result_text(c: &serde_json::Value) -> String {
    match c.get("content") {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(serde_json::Value::Array(a)) => a.iter().filter_map(|x| x.get("text").and_then(|t| t.as_str())).collect::<Vec<_>>().join("
"),
        _ => String::new(),
    }
}

pub fn tool_result_outcome(c: &serde_json::Value) -> ToolOutcome {
    if c.get("is_error").and_then(|v| v.as_bool()) == Some(true) {
        return ToolOutcome::Failed;
    }
    fn parse(s: &str) -> Option<bool> {
        serde_json::from_str::<serde_json::Value>(s).ok()?.get("success")?.as_bool()
    }
    let of = |r: Option<bool>| match r {
        Some(true) => ToolOutcome::Ok,
        Some(false) => ToolOutcome::Failed,
        None => ToolOutcome::Unknown,
    };
    match c.get("content") {
        Some(serde_json::Value::String(s)) => of(parse(s)),
        Some(serde_json::Value::Object(o)) => of(o.get("success").and_then(|v| v.as_bool())),
        Some(serde_json::Value::Array(a)) => {
            let rs: Vec<Option<bool>> = a.iter().filter_map(|x| x.get("text").and_then(|t| t.as_str())).map(parse).collect();
            if rs.contains(&Some(false)) {
                ToolOutcome::Failed
            } else if !rs.is_empty() && rs.iter().all(|r| *r == Some(true)) {
                ToolOutcome::Ok
            } else {
                ToolOutcome::Unknown
            }
        }
        _ => ToolOutcome::Unknown,
    }
}

/// 一行 worker 輸出的解析器（含轉交中的信與 SendMessage 呼叫的追蹤）
pub struct Parser {
    pub nonce: String,
    inflight: Vec<(String, String)>,
    recent: std::collections::VecDeque<(String, String)>,
    sent_ids: std::collections::VecDeque<String>,
    send_calls: HashMap<ToolCallId, PendingCall>,
    send_tids: std::collections::VecDeque<String>,
    tid_mail: std::collections::VecDeque<(String, String)>,
    denied_id: Option<String>,
    misrouted_buf: Vec<(String, String, String)>,
    heads: HashMap<MailId, String>,
    bodies: HashMap<MailId, String>,
    originals: HashMap<MailId, String>,
    originals_bytes: usize,
    dirty: bool,
    warned_unrecognized: bool,
    last_cost: f64,
    tried: tried::Tried,
}

fn is_id_char(c: char) -> bool {
    c.is_ascii_hexdigit() || c == '-'
}

/// `^SENT\s+(<36>)`／`^FAIL\s+(<36>)\s*(.*)$`，不分大小寫、逐行
fn keyword_line<'a>(line: &'a str, kw: &str) -> Option<(String, &'a str)> {
    if line.len() < kw.len() || !line.is_char_boundary(kw.len()) || !line[..kw.len()].eq_ignore_ascii_case(kw) {
        return None;
    }
    let rest = &line[kw.len()..];
    let t = rest.trim_start();
    if t.len() == rest.len() {
        return None;
    }
    let id: String = t.chars().take(36).collect();
    if id.chars().count() != 36 || !id.chars().all(is_id_char) {
        return None;
    }
    Some((id.clone(), t[id.len()..].trim()))
}

/// 找出所有 `<<REPLY-{nonce} from=(.+?)>>\r?\n([\s\S]*?)\r?\n<<END-{nonce}>>`
pub fn parse_replies(txt: &str, nonce: &str) -> Vec<(String, String)> {
    let open = format!("<<REPLY-{nonce} from=");
    let end = format!("\n<<END-{nonce}>>");
    let mut out = vec![];
    let mut pos = 0;
    while let Some(i) = txt[pos..].find(&open) {
        let name_start = pos + i + open.len();
        // from 名字：至少一個字、不含換行，最短到第一個 ">>" 且後面緊接 \r?\n
        let mut found = None;
        for (off, ch) in txt[name_start..].char_indices() {
            if ch == '\n' || ch == '\r' {
                break;
            }
            let at = name_start + off;
            if off > 0 && txt[at..].starts_with(">>") {
                let after = &txt[at + 2..];
                let nl = if after.starts_with("\r\n") { 2 } else if after.starts_with('\n') { 1 } else { 0 };
                if nl > 0 {
                    found = Some((at, at + 2 + nl));
                    break;
                }
            }
        }
        let Some((name_end, body_start)) = found else {
            pos = name_start;
            continue;
        };
        let Some(k) = txt[body_start..].find(&end) else {
            pos = name_start;
            continue;
        };
        let k = body_start + k;
        let body_end = if k > body_start && txt.as_bytes()[k - 1] == b'\r' { k - 1 } else { k };
        out.push((txt[name_start..name_end].trim().to_string(), txt[body_start..body_end].to_string()));
        pos = k + end.len();
    }
    out
}

/// 輸出裡有沒有不是 nonce 的 `<<REPLY-…`／`<<END-…` 標記
pub fn has_foreign_nonce(txt: &str, nonce: &str) -> bool {
    for pre in ["<<REPLY-", "<<END-"] {
        let mut pos = 0;
        while let Some(i) = txt[pos..].find(pre) {
            let s = pos + i + pre.len();
            let run: String = txt[s..].chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
            if run != nonce {
                return true;
            }
            pos = s;
        }
    }
    false
}

impl Parser {
    pub fn new(nonce: &str) -> Parser {
        Parser { nonce: nonce.into(), inflight: vec![], recent: Default::default(), sent_ids: Default::default(), send_calls: HashMap::new(), send_tids: Default::default(), tid_mail: Default::default(), denied_id: None, misrouted_buf: vec![], heads: HashMap::new(), bodies: HashMap::new(), originals: HashMap::new(), originals_bytes: 0, dirty: false, warned_unrecognized: false, last_cost: 0.0, tried: Default::default() }
    }
    pub fn register(&mut self, id: &str, to: &str) {
        if self.inflight.len() >= INFLIGHT_MAX {
            let (old, _) = self.inflight.remove(0);
            self.drop_original(&old);
        }
        self.inflight.retain(|(i, _)| i != id);
        self.sent_ids.retain(|i| i != id);
        self.inflight.push((id.into(), to.into()));
        self.tried.handed(id);
        self.dirty = true;
    }
    pub fn register_head(&mut self, id: &str, to: &str, head: String) {
        self.register(id, to);
        self.heads.insert(id.into(), head);
        self.bodies.remove(id);
    }
    /// 這封走原文替換（先 register_head）：記下全文雜湊
    pub fn register_exact(&mut self, id: &str, hash: String) {
        self.bodies.insert(id.into(), hash);
        self.dirty = true;
    }
    pub fn is_exact(&self, id: &str) -> bool {
        self.bodies.contains_key(id)
    }
    pub fn inflight_bodies(&self) -> HashMap<MailId, String> {
        self.bodies.clone()
    }
    /// 記下這封交給 worker 的原文，之後比對 worker 實際送出的內容（只量，不擋）
    pub fn keep_original(&mut self, id: &str, text: &str) {
        self.drop_original(id);
        if self.originals_bytes + text.len() <= ORIGINALS_MAX_BYTES {
            self.originals_bytes += text.len();
            self.originals.insert(id.into(), text.into());
        }
    }
    fn drop_original(&mut self, id: &str) {
        if let Some(t) = self.originals.remove(id) {
            self.originals_bytes -= t.len();
        }
    }
    /// 這個編號不再等了（Sent、Fail、逾時）：從進行中拿掉，但還記著它的目標，之後同編號的呼叫仍認得
    pub fn forget(&mut self, id: &str) {
        if let Some(i) = self.inflight.iter().position(|(x, _)| x == id) {
            let (id, to) = self.inflight.remove(i);
            self.heads.remove(&id);
            self.bodies.remove(&id);
            self.drop_original(&id);
            self.remember(id, to);
            self.dirty = true;
        }
    }
    fn remember(&mut self, id: String, to: String) {
        if self.recent.len() >= RECENT_MAX {
            self.recent.pop_front();
        }
        self.recent.push_back((id, to));
    }
    /// 進行中的（編號, 目標）：寫給 hook 讀的 inflight 檔用
    pub fn inflight_pairs(&self) -> Vec<(String, String)> {
        self.inflight.clone()
    }
    /// 進行中的（編號, 目標, 第一行指紋）：寫給 hook 讀的 inflight 檔用
    pub fn inflight_items(&self) -> Vec<(String, String, Option<String>)> {
        self.inflight.iter().map(|(id, to)| (id.clone(), to.clone(), self.heads.get(id).cloned())).collect()
    }
    /// 取走「inflight 有變動」的旗標
    pub fn take_dirty(&mut self) -> bool {
        std::mem::take(&mut self.dirty)
    }
    /// 寫檔失敗：把旗標設回去，下一次再試
    pub fn mark_dirty(&mut self) {
        self.dirty = true;
    }
    /// 這個編號橋當初指定的收件人（進行中或剛結束的）
    fn expected_of(&self, id: &str) -> Option<String> {
        self.inflight.iter().find(|(x, _)| x == id).map(|(_, t)| t.clone()).or_else(|| self.recent.iter().rev().find(|(x, _)| x == id).map(|(_, t)| t.clone()))
    }
    /// 這個編號當初實際送進視窗用的收件名（視窗現名，登記那一刻 `register_forward` 取的 raw）；進行中或剛結束的才有。
    /// 轉交成功之後記「扣住通知對回用的現名」（`held_notice::note_forwarded`）問這一個，不再自己重算一次對照（#2498 3b-1 的時間窗）
    pub fn sent_to(&self, id: &str) -> Option<String> {
        self.expected_of(id)
    }
    #[cfg(test)]
    pub fn inflight_len(&self) -> usize {
        self.inflight.len()
    }
    /// worker 重啟：舊的追蹤全部作廢（成本計數歸零）
    pub fn reset_process(&mut self) {
        self.send_calls.clear();
        self.send_tids.clear();
        self.tid_mail.clear();
        self.denied_id = None;
        self.last_cost = 0.0;
    }
    /// 取走最近一次被閘門退回的那封信的編號（只取一次）
    pub fn take_denied_id(&mut self) -> Option<String> {
        self.denied_id.take()
    }
    /// 轉交成功（有工具呼叫佐證）：只在這個編號還在進行中時通報一次
    fn sent_once(&mut self, id: &str, out: &mut Parsed) {
        if self.inflight.iter().any(|(x, _)| x == id) {
            self.forget(id);
            if self.sent_ids.len() >= RECENT_MAX {
                self.sent_ids.pop_front();
            }
            self.sent_ids.push_back(id.to_string());
            out.events.push(WorkerEvent::Sent(id.into()));
        }
    }

    pub fn tried_to_send(&self, id: &str) -> bool {
        self.tried.has(id)
    }

    pub fn feed(&mut self, line: &str) -> Parsed {
        self.feed_at(line, crate::heartbeat::now_ms())
    }

    /// now_ms＝現在時間（毫秒），只用來驗 resetsAt 的範圍（核心傳自己的時鐘，測試才不必等真實時間）
    pub fn feed_at(&mut self, line: &str, now_ms: u64) -> Parsed {
        let mut out = Parsed::default();
        let Ok(ev) = serde_json::from_str::<serde_json::Value>(line) else { return out };
        let ty = ev.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if ty == "system" && ev.get("subtype").and_then(|v| v.as_str()) == Some("init") {
            self.tried.turn_started(self.inflight.iter().map(|(id, _)| id.clone()));
        }
        out.working = matches!(ty, "assistant" | "user") || (ty == "system" && ev.get("subtype").and_then(|v| v.as_str()) == Some("init"));
        if ty == "system" && ev.get("subtype").and_then(|v| v.as_str()) == Some("informational") {
            let content = ev.get("content").and_then(|v| v.as_str()).unwrap_or("");
            if let Some((kind, recipients, more, count)) = cross_session_batch(content) {
                out.logs.push(format!("cross-session {kind} count={count} more={more} recipients={}", recipients.join(", ").chars().take(200).collect::<String>()));
                out.events.push(WorkerEvent::DeliveryProblems { kind, recipients, more, count });
                return out;
            }
            match cross_session_notice(content) {
                Some((Some(kind), Some(recipient))) => {
                    out.logs.push(format!("cross-session {kind} recipient={}", recipient.chars().take(80).collect::<String>()));
                    out.events.push(WorkerEvent::DeliveryProblem { kind, recipient });
                }
                Some(_) => out.logs.push(format!("cross-session notice unrecognized: {}", content.chars().take(80).collect::<String>())),
                None => {}
            }
            return out;
        }
        // 額度用完的三種說法。欄位位置兩種都讀（頂層，或包在 message 裡）；信件內文裡的同樣字樣不算
        if ty == "rate_limit_event" {
            if let Some(q) = ev.get("rate_limit_info").and_then(|i| quota_of_info(i, now_ms)) {
                out.events.push(q);
            }
            return out;
        }
        if ty == "assistant" && ev.pointer("/message/model").and_then(|v| v.as_str()) == Some("<synthetic>") {
            let api_error = ev.get("apiError").or_else(|| ev.pointer("/message/apiError")).and_then(|v| v.as_str());
            if api_error == Some("usage_limit_reached") {
                let params = ev.get("apiErrorParams").or_else(|| ev.pointer("/message/apiErrorParams"));
                let info = params.and_then(|p| p.get("rate_limit_info")).or_else(|| ev.get("rate_limit_info"));
                // 結構化欄位說是額度用完，就算 status 缺漏也算（resetsAt 讀不到就是不明）
                let q = info.and_then(|i| quota_of_info(i, now_ms)).unwrap_or(WorkerEvent::Quota { resets_at: None, kind: String::new() });
                out.events.push(q);
            }
            return out;
        }
        if ty == "assistant" || ty == "user" {
            let content = ev.pointer("/message/content").and_then(|c| c.as_array()).cloned().unwrap_or_default();
            for c in &content {
                let ct = c.get("type").and_then(|v| v.as_str()).unwrap_or("");
                if ty == "assistant" && ct == "tool_use" && c.get("name").and_then(|v| v.as_str()) == Some("SendMessage") {
                    // 核對轉交對象：看訊息第一行行尾的編號、收件人是不是橋指定的（to；recipient／content 有出現就必須與 to／message 一致）
                    let tid = c.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    if self.send_tids.len() >= 64 {
                        self.send_tids.pop_front();
                    }
                    self.send_tids.push_back(tid.to_string());
                    let Some(call) = c.get("input").and_then(super::forward_gate::parse_send_call) else { continue };
                    // 和閘門同一套容錯：模型誤帶的 <<<MAIL／MAIL>>> 外框與前後空白先拿掉，再看編號、比抬頭
                    let msg = super::forward_gate::strip_frame(&call.message);
                    let Some(id) = super::forward_gate::trailing_id(super::forward_gate::first_line(msg)) else { continue };
                    if self.tid_mail.len() >= 64 {
                        self.tid_mail.pop_front();
                    }
                    self.tid_mail.push_back((tid.to_string(), id.clone()));
                    self.tried.call(&id);
                    if !self.bodies.contains_key(&id) {
                        out.logs.push(super::forward_gate::body_compare_line(&id, self.originals.get(&id).map(String::as_str), msg));
                    }
                    let Some(expected) = self.expected_of(&id) else { continue };
                    let head_ok = self.heads.get(&id).is_none_or(|h| *h == super::forward_gate::head_hash(super::forward_gate::first_line(msg)));
                    // 收件人對、欄位一致，但第一行和橋送出的不一樣：不算佐證（hook 也會擋），也不是送錯
                    if call.to == expected && !call.inconsistent && !head_ok {
                        continue;
                    }
                    let correct = call.to == expected && !call.inconsistent;
                    let actual = if call.to != expected { call.to.clone() } else { call.other_to.clone().unwrap_or_else(|| "（欄位不一致）".into()) };
                    self.send_calls.insert(ToolCallId(tid.into()), PendingCall { id, expected, actual, correct });
                } else if ty == "user" && ct == "tool_result" {
                    let tid = c.get("tool_use_id").and_then(|v| v.as_str()).unwrap_or("");
                    if let Some(pos) = self.send_tids.iter().position(|t| t == tid) {
                        self.send_tids.remove(pos);
                        if tool_result_outcome(c) == ToolOutcome::Failed {
                            let mail = self.tid_mail.iter().find(|(t, _)| t == tid).map(|(_, i)| i.as_str());
                            self.tried.call_failed(mail, super::forward_gate::classify_deny(&tool_result_text(c)).is_some());
                        }
                        if c.get("is_error").and_then(|v| v.as_bool()) == Some(true) {
                            if let Some(k) = super::forward_gate::classify_deny(&tool_result_text(c)) {
                                self.denied_id = self.tid_mail.iter().find(|(t, _)| t == tid).map(|(_, i)| i.clone());
                                out.events.push(WorkerEvent::GateDenied(k));
                            }
                        }
                    }
                    if let Some(call) = self.send_calls.remove(tid) {
                        let outcome = tool_result_outcome(c);
                        if outcome == ToolOutcome::Unknown && !self.warned_unrecognized {
                            self.warned_unrecognized = true;
                            out.logs.push(format!("forward result unrecognized id={} (counted as {})", call.id, if call.correct { "sent" } else { "delivered" }));
                        }
                        if outcome != ToolOutcome::Failed {
                            if call.correct {
                                self.sent_once(&call.id, &mut out);
                            } else if !self.misrouted_buf.iter().any(|(i, _, a)| *i == call.id && *a == call.actual) {
                                self.misrouted_buf.push((call.id, call.expected, call.actual));
                            }
                        }
                    }
                }
            }
            return out;
        }
        if ty != "result" {
            return out;
        }
        out.turn_done = true;
        out.unsent = self.tried.turn_ended();
        let cost = ev.get("total_cost_usd").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let delta = cost - self.last_cost;
        self.last_cost = cost;
        let txt = ev.get("result").and_then(|v| v.as_str()).unwrap_or("").to_string();
        // 文字比對只在 is_error=true 才算；信件內文裡的同樣字樣（is_error=false 的回覆）不算
        if ev.get("is_error").and_then(|v| v.as_bool()) == Some(true) && is_limit_text(&txt) {
            out.events.push(WorkerEvent::Quota { resets_at: None, kind: String::new() });
        } else if ev.get("is_error").and_then(|v| v.as_bool()) == Some(true) && is_auth_text(&txt) {
            out.events.push(WorkerEvent::AuthFailed);
        } else {
            out.turn_error = ev.get("is_error").and_then(|v| v.as_bool()) == Some(true);
        }
        let dur = ev.get("duration_ms").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let one_line: String = txt.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(160).collect();
        out.logs.push(format!("worker turn dur={dur}ms cost=${delta:.4} is_error={} :: {one_line}", ev.get("is_error").and_then(|v| v.as_bool()).unwrap_or(false)));
        // SENT 文字只當確認：轉交成功以 SendMessage 工具呼叫成功為準（上面），文字寫什麼、寫不寫都不影響；
        // 有 SENT 文字卻一直沒有呼叫佐證的，編號維持進行中，照原本的轉交逾時處理
        let mut failed_here: Vec<String> = vec![];
        for l in txt.lines() {
            if let Some((id, reason)) = keyword_line(l, "FAIL") {
                // 同一輪同一封寫了兩行 FAIL：只算第一行（第一行可能已經切短版重送，第二行不能再把這封收掉）
                if failed_here.contains(&id) {
                    out.logs.push(format!("worker said FAIL twice in one turn id={id}: second line ignored"));
                    continue;
                }
                failed_here.push(id.clone());
                // 工具已經回成功才說失敗（例如對方視窗扣住信的通知多跑的那一輪）：信的狀態不變，由那則通知處理
                if self.sent_ids.contains(&id) {
                    out.logs.push(format!("worker said FAIL after sent id={id}: ignored"));
                    continue;
                }
                self.forget(&id);
                out.events.push(WorkerEvent::Fail(id, reason.into()));
            }
        }
        out.unsent.retain(|id| !failed_here.contains(id));
        for (from, text) in parse_replies(&txt, &self.nonce) {
            out.events.push(WorkerEvent::Reply { from, text });
        }
        for (id, expected, actual) in std::mem::take(&mut self.misrouted_buf) {
            out.logs.push(format!("misrouted id={id} expected={expected} actual={actual}"));
            out.events.push(WorkerEvent::Misrouted { id, expected, actual });
        }
        if has_foreign_nonce(&txt, &self.nonce) {
            out.restart = true;
            out.logs.push("worker emitted a foreign nonce (context poisoned by message text?): restarting mailbox worker".into());
        } else if !txt.is_empty() {
            out.got_text = true;
        }
        out
    }
}

// ---- 子程序管理 -------------------------------------------------------------------------------

/// 核心對 worker 的介面（測試換成假的）
pub trait WorkerSink: Send + Sync {
    fn say(&self, text: String) -> Result<(), String>;
    fn kill(&self);
    /// 目前 worker 的 PID（0＝沒有）；名單要排除它
    fn pid(&self) -> u32 {
        0
    }
}

#[derive(Clone, Debug)]
pub struct WorkerSpec {
    pub bin: String,
    /// 放在 -p 前面的額外參數（測試用：讓 node 去跑假 claude 腳本）
    pub pre_args: Vec<String>,
    pub mailbox_name: String,
    pub model: String,
    pub work_dir: PathBuf,
    pub nonce: String,
    pub extra_env: Vec<(String, String)>,
    /// 自動回信模式（Linux 無視窗主機）；None＝一般的轉交員
    pub respond: Option<RespondSpec>,
}

/// worker 的 --settings 內容：一般轉交員多掛一個只管 SendMessage 的 PreToolUse hook（核對轉交對象）；
/// gate_cmd＝hook 指令（`<asn-cli 完整路徑> forward-gate --dir <worker 資料夾>`），找不到 asn-cli 時為 None（不掛）
pub fn worker_settings(gate_cmd: Option<&str>) -> String {
    let mut v = serde_json::json!({ "crossSessionInbound": "accept" });
    if let Some(c) = gate_cmd {
        v["hooks"] = serde_json::json!({ "PreToolUse": [{ "matcher": "SendMessage", "hooks": [{ "type": "command", "command": c }] }] });
    }
    v.to_string()
}

/// hook 指令：asn-cli 的完整路徑（和 asn.exe 同一個資料夾）加 forward-gate 與 worker 資料夾
pub fn gate_command(work_dir: &Path) -> Option<String> {
    Some(format!("{} --dir {}", crate::cli::cmd_prefix("forward-gate")?, crate::cli::command_path(work_dir)))
}

pub fn build_args(spec: &WorkerSpec, settings_path: &Path) -> Vec<String> {
    let mut a: Vec<String> = spec.pre_args.clone();
    for s in ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--name"] {
        a.push(s.into());
    }
    a.push(spec.mailbox_name.clone());
    let (tools, prompt) = match &spec.respond {
        Some(r) => (r.tools.clone(), respond_prompt(&spec.mailbox_name, &spec.nonce, &r.name, &r.node)),
        None => ("ListAgents,SendMessage,ToolSearch".to_string(), forward_prompt(&spec.mailbox_name, &spec.nonce, forward_exact_enabled())),
    };
    for s in ["--dangerously-skip-permissions", "--tools"] {
        a.push(s.into());
    }
    a.push(tools);
    a.push("--system-prompt".into());
    a.push(prompt);
    for s in ["--model"] {
        a.push(s.into());
    }
    a.push(spec.model.clone());
    for s in ["--strict-mcp-config", "--disable-slash-commands", "--settings"] {
        a.push(s.into());
    }
    a.push(settings_path.display().to_string());
    a
}

#[derive(Default)]
struct Shared {
    stdin_tx: Mutex<Option<mpsc::UnboundedSender<String>>>,
    pid: AtomicU32,
    stop: AtomicBool,
    kill_now: tokio::sync::Notify,
    /// 目前這一個 worker 的群組（Linux／macOS 是 process group，Windows 是 Job）
    group: Mutex<Option<OwnGroup>>,
}

/// 常駐 worker：結束就依退避重啟；每一行 stdout 經 lines 通道交給核心解析
#[derive(Clone)]
pub struct ProcWorker {
    sh: Arc<Shared>,
    work_dir: PathBuf,
}

impl WorkerSink for ProcWorker {
    fn say(&self, text: String) -> Result<(), String> {
        let g = self.sh.stdin_tx.lock().unwrap();
        match g.as_ref() {
            Some(tx) => tx.send(text).map_err(|_| "mailbox worker down".to_string()),
            None => Err("mailbox worker down".into()),
        }
    }
    fn kill(&self) {
        self.sh.kill_now.notify_one();
    }
    fn pid(&self) -> u32 {
        self.sh.pid.load(Ordering::SeqCst)
    }
}

impl ProcWorker {
    /// 啟動監督任務。回傳（控制把手, 事件通道）。
    /// 每次（重新）啟動會送 Started(pid)，之後每行 stdout 送 Line，結束送 Exited；核心據此解析與重置追蹤。
    pub fn spawn(spec: WorkerSpec, log: impl Fn(String) + Send + Sync + 'static) -> (ProcWorker, mpsc::UnboundedReceiver<WorkerLine>) {
        let sh = Arc::new(Shared::default());
        let (line_tx, line_rx) = mpsc::unbounded_channel();
        let w = ProcWorker { sh: sh.clone(), work_dir: spec.work_dir.clone() };
        let log = Arc::new(log);
        crate::rt::spawn(supervise(spec, sh, line_tx, log, Arc::new(crate::agent_tools::resolve_binary)));
        (w, line_rx)
    }
    pub fn stop(&self) {
        self.sh.stop.store(true, Ordering::SeqCst);
        self.sh.kill_now.notify_one();
        *self.sh.stdin_tx.lock().unwrap() = None;
        let pid = self.sh.pid.swap(0, Ordering::SeqCst);
        // 有自己的群組就先叫停（Linux／macOS 整組送 SIGTERM，Windows 先結束組長），寬限與強制收由監督任務做；沒有就照舊只結束記下的 PID
        match self.sh.group.lock().unwrap().as_ref().filter(|g| g.is_group()) {
            Some(g) => {
                g.begin_stop();
                g.terminate();
            }
            None if pid != 0 => {
                let _ = super::handoff::kill_pid(pid);
            }
            None => {}
        }
        let f = super::lock::mailbox_pid_file(&self.work_dir);
        if super::lock::read_pid(&f) == Some(pid) {
            let _ = std::fs::remove_file(f);
        }
    }
}

/// 監督任務送給核心的事件（欄位給 log／除錯用）
#[derive(Debug)]
#[allow(dead_code)]
pub enum WorkerLine {
    Started(u32),
    Line(String),
    Exited(Option<i32>),
    CannotStart(CannotStart),
}

fn tell(to: &mpsc::UnboundedSender<WorkerLine>, line: WorkerLine) {
    let _ = to.send(line);
}

async fn supervise(spec: WorkerSpec, sh: Arc<Shared>, line_tx: mpsc::UnboundedSender<WorkerLine>, log: Arc<dyn Fn(String) + Send + Sync>, find: start::Find) {
    let mut restarts = 0u32;
    while !sh.stop.load(Ordering::SeqCst) {
        let settings = spec.work_dir.join("mailbox-settings.json");
        let cwd = spec.work_dir.join("cwd");
        let body = match &spec.respond {
            None => Some(worker_settings(gate_command(&spec.work_dir).as_deref())),
            Some(_) => respond_gate::command(&spec.work_dir).map(|c| respond_gate::settings(&c)),
        };
        let prep = std::fs::create_dir_all(&cwd).and_then(|_| body.as_ref().map_or(Ok(()), |b| std::fs::write(&settings, b)));
        let mut child = None;
        if let Err(e) = prep {
            log(format!("mailbox worker prepare failed: {e}"));
        } else if body.is_none() {
            log("auto-reply worker not started: asn-cli not found, file access cannot be checked".into());
            tell(&line_tx, WorkerLine::CannotStart(CannotStart::Unchecked));
        } else {
            let mut args = build_args(&spec, &settings);
            if spec.respond.is_none() && start::here_refuses_skip() {
                args = start::only_listed_tools(args);
            }
            let mut cmd = tokio::process::Command::new(start::bin_now(&spec.bin, &find));
            cmd.no_window()
                .args(args)
                .current_dir(&cwd)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .kill_on_drop(true);
            for (k, v) in &spec.extra_env {
                cmd.env(k, v);
            }
            lead_own_group(&mut cmd);
            match cmd.spawn() {
                Ok(c) => child = Some(c),
                Err(e) => {
                    log(format!("mailbox worker spawn failed: {e}"));
                    tell(&line_tx, WorkerLine::CannotStart(CannotStart::of_spawn(&e)));
                }
            }
        }
        if let Some(mut c) = child {
            let pid = c.id().unwrap_or(0);
            let group = OwnGroup::of(&c);
            *sh.group.lock().unwrap() = Some(group.clone());
            sh.pid.store(pid, Ordering::SeqCst);
            let _ = std::fs::write(super::lock::mailbox_pid_file(&spec.work_dir), pid.to_string());
            log(format!("mailbox worker started pid={pid} name={} model={}", spec.mailbox_name, spec.model));
            let (in_tx, mut in_rx) = mpsc::unbounded_channel::<String>();
            *sh.stdin_tx.lock().unwrap() = Some(in_tx);
            let _ = line_tx.send(WorkerLine::Started(pid));
            let mut stdin = c.stdin.take();
            let stdout = c.stdout.take();
            let stderr = c.stderr.take();
            let log2 = log.clone();
            let (born, refused) = (std::time::Instant::now(), start::Refused::default());
            let refused2 = refused.clone();
            let mut err_task = tokio::spawn(async move {
                if let Some(e) = stderr {
                    let mut lines = BufReader::new(e).lines();
                    while let Ok(Some(l)) = lines.next_line().await {
                        refused2.note(&l);
                        log2(format!("worker stderr: {}", l.chars().take(300).collect::<String>().trim()));
                    }
                }
            });
            let mut lines = stdout.map(|o| BufReader::new(o).lines());
            let mut code = None;
            let mut asked = false;
            let mut got_line = false;
            loop {
                tokio::select! {
                    msg = in_rx.recv() => match msg {
                        Some(t) => {
                            if let Some(s) = stdin.as_mut() {
                                let j = serde_json::json!({ "type": "user", "message": { "role": "user", "content": t } }).to_string() + "\n";
                                if s.write_all(j.as_bytes()).await.is_err() || s.flush().await.is_err() { break }
                            }
                        }
                        None => break,
                    },
                    l = async { match lines.as_mut() { Some(x) => x.next_line().await, None => std::future::pending().await } } => match l {
                        Ok(Some(l)) => { got_line = true; let _ = line_tx.send(WorkerLine::Line(l)); }
                        _ => break,
                    },
                    _ = sh.kill_now.notified() => {
                        asked = true;
                        break;
                    }
                }
            }
            *sh.stdin_tx.lock().unwrap() = None;
            drop(stdin);
            let asked = asked || sh.stop.load(Ordering::SeqCst);
            if asked {
                group.begin_stop();
                group.terminate();
            }
            let _ = c.start_kill();
            if asked {
                group.finish().await; // 組長還沒回收，群組編號還是自己的
            }
            group.release();
            *sh.group.lock().unwrap() = None;
            if let Ok(st) = tokio::time::timeout(std::time::Duration::from_secs(5), c.wait()).await {
                code = st.ok().and_then(|s| s.code());
            }
            if !asked && tokio::time::timeout(std::time::Duration::from_millis(500), &mut err_task).await.is_err() {
                log("mailbox worker stderr still open after exit".into());
            }
            err_task.abort();
            sh.pid.store(0, Ordering::SeqCst);
            let f = super::lock::mailbox_pid_file(&spec.work_dir);
            if super::lock::read_pid(&f) == Some(pid) {
                let _ = std::fs::remove_file(f);
            }
            log(format!("mailbox worker exited code={}", code.map(|c| c.to_string()).unwrap_or_else(|| "?".into())));
            if let Some(w) = refused.verdict(born.elapsed(), got_line, asked) {
                tell(&line_tx, WorkerLine::CannotStart(w));
            }
            tell(&line_tx, WorkerLine::Exited(code));
        }
        if sh.stop.load(Ordering::SeqCst) {
            break;
        }
        restarts += 1;
        let wait = (2000u64 * restarts as u64).min(30_000);
        tokio::select! {
            _ = tokio::time::sleep(std::time::Duration::from_millis(wait)) => {}
            _ = sh.kill_now.notified() => {}
        }
    }
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod to_exact_tests;
#[cfg(test)]
mod together_tests;
#[cfg(all(test, target_os = "linux"))]
mod group_tests;
#[cfg(all(test, target_os = "linux"))]
mod respond_real_tests;

mod prompts;
mod tried;
mod events;
mod start;
pub mod respond_gate;
pub use self::start::CannotStart;
#[allow(unused_imports)]
use self::events::{cross_session_batch, cross_session_notice, is_limit_text, quota_of_info};
#[allow(unused_imports)]
pub use self::events::{Parsed, WorkerEvent, is_auth_text, valid_resets_at};
#[allow(unused_imports)]
pub use self::prompts::{EXACT_PROMPT_NOTE, RESPOND_TOOLS_DEFAULT, RespondSpec, forward_exact_enabled, forward_prompt, forward_text, forward_text_exact, new_nonce, respond_prompt, system_prompt};

// 子模組裡原樣保留的 `super::X::…` 路徑（搬檔前這裡的 super 就是下面這些）
use super::forward_gate;

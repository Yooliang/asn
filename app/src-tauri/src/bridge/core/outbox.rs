//! 回信寄件匣（#1135）：視窗的回信寄不出去（連線失敗、逾時、讀回應斷、閘道 502～504）時，
//! 連同自己產生的 client_id 存進 `<工作資料夾>/reply-outbox.json`，之後在 tick 裡用同一個 client_id 重寄（後台據此去重）。
//! 寫進去＝已保管：原信照常 ack。4xx（後台明確拒絕）不進寄件匣，照舊走「寄送失敗」流程。
//! 單一處理者：橋本身靠 bridge.pid 互斥（見 lock.rs），同一個工作資料夾只會有一個 Core；Core 是 &mut 單執行緒，另外用 busy 記號擋同一筆重入。
//! log 只記編號與筆數，絕不記內文。
use super::*;
use serde::{Deserialize, Serialize};
use crate::key_tables::{MailIdMap, MailIdSet};

pub(super) const OUTBOX_FILE: &str = "reply-outbox.json";
const OUTBOX_MAX_ITEMS: usize = 200;
const OUTBOX_MAX_BYTES: usize = 2 * 1024 * 1024;
const OUTBOX_MAX_PENDING: usize = 100;
const OUTBOX_TICK_MAX: usize = 10;
const OUTBOX_GIVE_UP_MS: u64 = 86_400_000;
pub(super) const RETRY_GAPS_MS: [u64; 6] = [15_000, 60_000, 120_000, 300_000, 600_000, 1_800_000];
const OUTBOX_BAD_RETRY_MS: u64 = 60_000;
const OUTBOX_BAD_GIVE_UP_MS: u64 = 3_600_000;
const REPLY_SEND_LIMIT: std::time::Duration = std::time::Duration::from_secs(8);
const REPLY_SEND_TIMEOUT: std::time::Duration = if cfg!(test) { std::time::Duration::from_millis(300) } else { REPLY_SEND_LIMIT };
const ATTACH_GONE_TRAILER: &str = "（附件已過期，沒有附上）";

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub(super) struct OutboxItem {
    pub client_id: String,
    pub to_node: String,
    pub to_agent: String,
    pub body: String,
    pub reply_to: String,
    pub from_agent: String,
    pub expects_reply: Option<bool>,
    #[serde(default)]
    pub attachment_ids: Vec<String>,
    pub first_failed_at: u64,
    pub attempts: u32,
    pub next_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gave_up: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub notice: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub behalf: Option<PartnerId>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reached: bool,
}

impl OutboxItem {
    /// 轉成「待通知」項：清掉回信內文與附件，計時重來（通知本身也有 24 小時的期限）
    fn into_pending_notice(mut self, reason: &str, now: u64) -> OutboxItem {
        self.gave_up = Some(reason.to_string());
        self.body = String::new();
        self.attachment_ids.clear();
        self.first_failed_at = now;
        self.attempts = 0;
        self.next_at = now;
        self
    }

    fn request_body(&self) -> Value {
        let mut b = json!({ "to_node": self.to_node, "body": self.body, "reply_to": self.reply_to, "from_agent": self.from_agent, "client_id": self.client_id });
        if !self.to_agent.is_empty() {
            b["to_agent"] = json!(self.to_agent);
        }
        if let Some(e) = self.expects_reply {
            b["expects_reply"] = json!(e);
        }
        if !self.attachment_ids.is_empty() {
            b["attachment_ids"] = json!(self.attachment_ids);
        }
        b
    }
}

#[derive(Serialize, Deserialize)]
struct OutboxFile {
    v: u32,
    items: Vec<OutboxItem>,
}

fn file_text(items: &[OutboxItem]) -> String {
    serde_json::to_string(&json!({ "v": 1, "items": items })).unwrap_or_default()
}

pub(super) fn retry_gap(attempts: u32) -> u64 {
    let i = (attempts.max(1) as usize - 1).min(RETRY_GAPS_MS.len() - 1);
    RETRY_GAPS_MS[i]
}

/// 壞檔最多保留幾個
const BAD_KEEP: usize = 5;
/// 改名失敗時的「已通知」標記檔（內容記壞檔的大小與修改時間）；不算進壞檔保留名額
const BAD_MARK: &str = ".bad-notified";

/// 壞檔的指紋（大小、修改時間毫秒）；讀不到就回 None
fn file_sig(file: &std::path::Path) -> Option<Value> {
    let md = std::fs::metadata(file).ok()?;
    let ms = md.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64;
    Some(json!({ "size": md.len(), "mtime_ms": ms }))
}

/// 壞檔排序用時間戳：`.bad-<毫秒>` 取毫秒；舊格式 `.bad` 與解析不出來的都當 0（最舊）。不是壞檔回 None
fn bad_stamp(name: &str) -> Option<u64> {
    let rest = name.strip_prefix(OUTBOX_FILE)?;
    if rest.starts_with(BAD_MARK) {
        return None; // 標記檔（含它的暫存檔）不是壞檔
    }
    if rest == ".bad" {
        return Some(0);
    }
    rest.strip_prefix(".bad-").map(|t| t.parse::<u64>().unwrap_or(0))
}

/// 只留最新 keep 個壞檔，其餘刪掉；回傳要記的 log 行（只記檔名，不記內容）。刪除失敗只記 log
fn prune_bad_files(work_dir: &std::path::Path, keep: usize, remove: &dyn Fn(&std::path::Path) -> std::io::Result<()>) -> Vec<String> {
    let Ok(rd) = std::fs::read_dir(work_dir) else { return vec![] };
    let mut found: Vec<(u64, String)> = rd
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().to_str().map(str::to_string))
        .filter_map(|n| bad_stamp(&n).map(|t| (t, n)))
        .collect();
    found.sort();
    let drop_n = found.len().saturating_sub(keep);
    let mut logs = vec![];
    for (_, name) in found.into_iter().take(drop_n) {
        match remove(&work_dir.join(&name)) {
            Ok(()) => logs.push(format!("reply outbox: 壞檔超過 {keep} 個，已刪除最舊的 {name}")),
            Err(e) => logs.push(format!("reply outbox: 刪除舊壞檔 {name} 失敗：{e}")),
        }
    }
    logs
}

#[derive(Default)]
pub(super) struct Outbox {
    pub items: Vec<OutboxItem>,
    pub busy: MailIdSet,
    file: PathBuf,
    tomb: MailIdMap<String>,
    tomb_left: Option<String>,
    marker_told: bool,
    given_up: VecDeque<(MailId, bool)>,
}

impl Outbox {
    /// 讀回存檔；壞檔改名成 .bad-<毫秒> 留著（不直接當沒有，免得丟信）。
    /// 回傳（內容, 要寫進 log 的行, 要不要通知本人）。
    pub fn load(work_dir: &std::path::Path) -> (Outbox, Vec<String>, bool) {
        Self::load_with(work_dir, &|from, to| std::fs::rename(from, to))
    }

    /// 同 load，改名動作可注入（測試用來製造改名失敗）
    pub(super) fn load_with(work_dir: &std::path::Path, rename: &dyn Fn(&std::path::Path, &std::path::Path) -> std::io::Result<()>) -> (Outbox, Vec<String>, bool) {
        let file = work_dir.join(OUTBOX_FILE);
        let mut logs: Vec<String> = vec![];
        let mut notify = false;
        // 沒有檔＝空的；讀不了（非 UTF-8、權限、被占用）或解析失敗都當壞檔，免得下一次存檔蓋掉原檔
        let parsed: Result<Vec<OutboxItem>, String> = match std::fs::read_to_string(&file) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
            Err(e) => Err(e.to_string()),
            Ok(t) => serde_json::from_str::<OutboxFile>(&t).map(|f| f.items).map_err(|e| e.to_string()),
        };
        let items = match parsed {
            Ok(items) => items,
            Err(e) => {
                // 檔名帶毫秒時間戳，不蓋掉先前留下的 .bad；同一毫秒已有同名檔就往後找沒用過的
                let mut stamp = crate::heartbeat::now_ms();
                let mut bad = work_dir.join(format!("{OUTBOX_FILE}.bad-{stamp}"));
                while bad.exists() {
                    stamp += 1;
                    bad = work_dir.join(format!("{OUTBOX_FILE}.bad-{stamp}"));
                }
                match rename(&file, &bad) {
                    Ok(()) => {
                        logs.push(format!("reply outbox file unreadable, moved to {OUTBOX_FILE}.bad-{stamp}: {e}"));
                        // 改名成功才通知：壞檔已離開原位，下次啟動不會再被判成壞檔
                        notify = true;
                        // 殘留的「已通知」標記（先前改名失敗留下的）已無用，刪掉；刪不掉只記 log
                        let mark = work_dir.join(format!("{OUTBOX_FILE}{BAD_MARK}"));
                        if let Err(me) = std::fs::remove_file(&mark) {
                            if me.kind() != std::io::ErrorKind::NotFound {
                                logs.push(format!("reply outbox: 刪除標記檔 {OUTBOX_FILE}{BAD_MARK} 失敗：{me}"));
                            }
                        }
                        logs.extend(prune_bad_files(work_dir, BAD_KEEP, &|p| std::fs::remove_file(p)));
                    }
                    Err(re) => {
                        // 改名失敗＝原壞檔還留在原處，下次啟動會再被判成壞檔。只通知一次：
                        // 標記檔記著上次通知時這份壞檔的大小＋修改時間，相符就不再通知（只記 log），不相符（沒標記或壞檔變了）才通知並更新標記。
                        // 讀不到壞檔指紋時無法標記，寧可通知（訊號不丟）
                        let mark = work_dir.join(format!("{OUTBOX_FILE}{BAD_MARK}"));
                        let sig = file_sig(&file);
                        let marked = sig.is_some() && std::fs::read_to_string(&mark).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) == sig;
                        let mut line = format!("reply outbox file unreadable ({e}), and rename to {OUTBOX_FILE}.bad-{stamp} failed: {re}");
                        if marked {
                            line.push_str("; 這份壞檔已通知過，不再通知");
                        } else {
                            notify = true;
                            if let Some(sg) = &sig {
                                if let Err(we) = crate::settings::atomic::write(&mark, sg.to_string().as_bytes(), crate::settings::atomic::QUEUE) {
                                    logs.push(format!("reply outbox: 寫標記檔 {OUTBOX_FILE}{BAD_MARK} 失敗：{we}"));
                                }
                            }
                        }
                        logs.push(line);
                    }
                }
                vec![]
            }
        };
        let mut outbox = Outbox { items, file, ..Default::default() };
        let gone: Vec<String> = outbox.items.iter().filter(|i| i.gave_up.is_some()).map(|i| i.reply_to.clone()).collect();
        gone.iter().for_each(|id| outbox.note_given_up(id));
        (outbox, logs, notify)
    }

    fn tomb_path(&self) -> PathBuf {
        PathBuf::from(format!("{}.gave-up", self.file.display()))
    }

    /// 把「已放棄」小檔記的信套回來：那幾封信存檔裡殘留的待送片段不再重寄，換成一筆待通知項（通知沒送達過才會留在小檔裡）
    pub(super) fn apply_tomb(&mut self, now: u64, logs: &mut Vec<String>) {
        let tomb: MailIdMap<String> = match std::fs::read_to_string(self.tomb_path()) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
            Err(e) => {
                logs.push(format!("reply outbox: 讀已放棄小檔失敗：{e}"));
                return;
            }
            Ok(t) => serde_json::from_str(&t).unwrap_or_else(|e| {
                logs.push(format!("reply outbox: 已放棄小檔解析失敗：{e}"));
                Default::default()
            }),
        };
        for (reply_to, reason) in &tomb {
            self.note_given_up(reply_to);
            let (gone, keep): (Vec<OutboxItem>, Vec<OutboxItem>) = std::mem::take(&mut self.items).into_iter().partition(|i| i.gave_up.is_none() && &i.reply_to == reply_to);
            self.items = keep;
            let Some(first) = gone.into_iter().next() else { continue };
            if reason.is_empty() {
                logs.push(format!("reply outbox: id={reply_to} 上次放棄時存檔失敗（通知已送達），不再重寄舊片段"));
            } else {
                logs.push(format!("reply outbox: id={reply_to} 上次放棄時存檔失敗，不再重寄舊片段，改成補寄放棄通知"));
                self.items.push(first.into_pending_notice(reason, now));
            }
        }
        self.tomb = tomb;
    }

    fn tomb_write(&self) -> std::io::Result<()> {
        if self.tomb.is_empty() {
            return match std::fs::remove_file(self.tomb_path()) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
                _ => Ok(()),
            };
        }
        crate::settings::atomic::write(&self.tomb_path(), json!(self.tomb).to_string().as_bytes(), crate::settings::atomic::QUEUE)
    }

    /// 放棄時寄件匣存不進檔：另記一筆「這封信已放棄」，免得重開後舊片段又被寄出去
    fn mark_gave_up(&mut self, reply_to: &str, reason: &str) -> Result<(), String> {
        self.tomb.insert(reply_to.to_string(), reason.to_string());
        self.tomb_write().map_err(|e| e.to_string())
    }

    /// 這封信的放棄通知送達了：小檔改記「已通知」（原因留空），重開後只丟掉舊片段、不再重複通知。
    /// 小檔留到寄件匣存檔成功為止（存檔裡的舊片段還在）
    fn note_notified(&mut self, reply_to: &str) -> Result<(), String> {
        match self.tomb.get_mut(reply_to) {
            Some(r) => *r = String::new(),
            None => return Ok(()),
        }
        self.tomb_write().map_err(|e| e.to_string())
    }

    /// 這封信在寄件匣裡有沒有東西：待送的片段、或已放棄只欠通知的待通知項都算
    /// （放棄之後同一封信的後段才來，不能當成沒這回事直接寄出，見 send_reply）
    pub fn has_reply(&self, reply_to: &str) -> bool {
        self.items.iter().any(|i| i.reply_to == reply_to)
    }

    /// 這封信是不是已經放棄（有待通知項）
    pub fn has_gave_up(&self, reply_to: &str) -> bool {
        self.items.iter().any(|i| i.gave_up.is_some() && i.reply_to == reply_to)
    }

    fn save(&mut self, items: &[OutboxItem]) -> std::io::Result<()> {
        let v: Value = serde_json::from_str(&file_text(items)).unwrap_or(Value::Null);
        crate::settings::atomic::write(&self.file, v.to_string().as_bytes(), crate::settings::atomic::QUEUE)?;
        if !self.tomb.is_empty() {
            self.tomb_clear();
        }
        Ok(())
    }

    pub(super) fn persist(&mut self) -> Result<(), String> {
        let items = self.items.clone();
        self.save(&items).map_err(|e| e.to_string())
    }

    pub(super) fn rekey(&mut self, from: &PartnerId, to: &PartnerId) -> Result<bool, String> {
        let mut theirs = self.items.iter_mut().filter(|i| i.behalf.as_ref() == Some(from)).peekable();
        if theirs.peek().is_none() {
            return Ok(false);
        }
        theirs.for_each(|i| i.behalf = Some(to.clone()));
        self.persist().map(|()| true)
    }
}

pub(super) enum ReplyOutcome {
    Sent,
    Stored,
    Failed,
}

enum Resend {
    Done,
    Retry,
    GiveUp(&'static str),
}

/// 同一時間最多記幾封「已通知回信被拒」的原信；超過就整批清掉（只是少一層去重）
const REJECT_NOTIFIED_MAX: usize = 1000;

/// 後台明確拒絕寄信（4xx）的白話原因（#1135）：只放固定分類，不放後台原文
fn reject_reason(err: &str) -> &'static str {
    if err.contains("not_receivable") {
        "收件人現在不能收信"
    } else if err.contains("rate_limited") {
        "寄得太頻繁"
    } else if err.contains("too_long") {
        "回信太長"
    } else {
        "後台拒絕"
    }
}

fn attach_gone(e: &str) -> bool {
    e.contains("HTTP 400 bad_attachment")
}

impl Core {
    fn reply_client_id(&mut self, from: &str, mail: &str) -> String {
        let who = self.partner_seen(from);
        let redo = self.idx(mail).is_some_and(|i| self.pending[i].redo.is_some());
        match (self.ack_wait.get_mut(mail), who) {
            (None, Some(who)) if redo => {
                let part = self.redo_parts.entry(mail.into()).or_default();
                *part += 1;
                crate::rand_id::derived_uuid(&format!("asn-reply\n{mail}\n{who}\n{}", *part - 1))
            }
            (Some(part), Some(who)) => {
                let id = crate::rand_id::derived_uuid(&format!("asn-reply\n{mail}\n{who}\n{part}"));
                *part += 1;
                id
            }
            _ => crate::relay::new_client_id(),
        }
    }

    /// 寄一則視窗的回信：帶 reply_client_id 給的編號寄一次（relay 內層照舊快速重試）。
    /// 暫時性失敗進寄件匣；同一封信前面的片段還在寄件匣時，後面的片段直接排在後面（保序）。
    /// 前段已存進寄件匣、後段卻存不進去（寫檔失敗、單筆超過 2MB）：不能回 Failed——Failed 會讓原信留在信箱重新投遞，
    /// 視窗又用新的 client_id 重答一次，前段就重複寄了。改成整封信標記放棄、通知原寄件人，仍回 Stored 讓原信照常 ack
    pub(super) async fn send_reply(&mut self, from: &str, o: &Origin, body: &str, expects: Option<bool>) -> ReplyOutcome {
        let raw = dev_prefix::without_old_head(body, true);
        let body = dev_prefix::with_notice_prefix(raw, true, None);
        let item = OutboxItem {
            client_id: self.reply_client_id(from, &o.id),
            to_node: o.from_node.clone(),
            to_agent: o.from_agent.clone(),
            body,
            reply_to: o.id.clone(),
            from_agent: from.to_string(),
            expects_reply: expects,
            first_failed_at: self.now,
            ..Default::default()
        };
        if self.outbox.was_given_up(&o.id) {
            self.drop_late_part(from, o);
            return ReplyOutcome::Stored;
        }
        if self.outbox.has_reply(&o.id) {
            return match self.outbox_store(item, true).await {
                ReplyOutcome::Failed => {
                    self.log.line(&format!("reply id={} later part cannot be stored: giving up the whole mail", o.id));
                    self.outbox_give_up(&o.id, "回信存不進寄件匣").await;
                    ReplyOutcome::Stored
                }
                r => r,
            };
        }
        if self.outbox.waits_for(&o.sender()) && matches!(self.outbox_store(item.clone(), true).await, ReplyOutcome::Stored) {
            return ReplyOutcome::Stored;
        }
        match self.relay.api_with("send", Some(item.request_body()), REPLY_SEND_TIMEOUT).await {
            Ok(v) => {
                self.log_attach_missing(&o.id, &v);
                self.outbox.sent_one(self.now);
                ReplyOutcome::Sent
            }
            Err(e) => {
                self.log.line(&format!("send back failed id={}: {e}", o.id));
                if crate::relay::is_transient_api_err(&e) {
                    self.outbox_store(OutboxItem { reached: !crate::relay::never_sent(&e), ..item }, false).await
                } else {
                    self.notify_reply_rejected(from, o, &e).await;
                    ReplyOutcome::Failed
                }
            }
        }
    }

    /// 後台明確拒絕（4xx）引擎視窗（內建通道工作者等）的回信：工作者不是一般視窗，沒有人可以告訴，原信又已確認收下，
    /// 不通知就是默默丟掉（#1135）。改用「待通知項」告訴原寄件人（不含回信內文，通知寄不出去照樣進寄件匣重試、重開不會掉）。
    /// 同一封原信只通知一次。原信會被重送的（Aegis：寄回成功才 ack）不通知，重送時自然再跑一輪
    async fn notify_reply_rejected(&mut self, from: &str, o: &Origin, err: &str) {
        let redelivered = self.ack_wait.contains_key(&o.id) && !self.channel_wait.contains(&o.id);
        if !self.is_engine_window(from) || redelivered || o.from_node.is_empty() {
            return;
        }
        if self.reject_notified.len() >= REJECT_NOTIFIED_MAX {
            self.reject_notified.clear();
        }
        if !self.reject_notified.insert(o.id.clone().into()) {
            self.log.line(&format!("reply id={} rejected again: sender already notified", o.id));
            return;
        }
        let reason = reject_reason(err);
        let pending = OutboxItem {
            client_id: crate::relay::new_client_id(),
            to_node: o.from_node.clone(),
            to_agent: o.from_agent.clone(),
            reply_to: o.id.clone(),
            from_agent: from.to_string(),
            ..Default::default()
        }
        .into_pending_notice(reason, self.now);
        let mut next = self.outbox.items.clone();
        next.push(pending.clone());
        while next.iter().filter(|i| i.gave_up.is_some()).count() > OUTBOX_MAX_PENDING {
            let Some(pos) = next.iter().position(|i| i.gave_up.is_some()) else { break };
            next.remove(pos);
        }
        self.outbox.items = next;
        if let Err(e) = self.outbox.persist() {
            self.log.line(&format!("reply outbox save failed (reject notice not persisted) id={}: {e}", o.id));
        }
        self.outbox_notify_pending(&pending).await;
    }

    fn log_attach_missing(&self, reply_to: &str, resp: &Value) {
        let n = resp.get("attachments_missing").and_then(Value::as_array).map_or(0, |a| a.len());
        if n > 0 {
            self.log.line(&format!("reply id={reply_to} sent but {n} attachment(s) missing (not resent)"));
        }
    }

    async fn outbox_store(&mut self, mut item: OutboxItem, behind: bool) -> ReplyOutcome {
        item.first_failed_at = self.now;
        item.attempts = u32::from(!behind);
        item.next_at = if behind { self.now } else { self.now + item.gap() };
        let now = self.now;
        let first_of_mail = !self.outbox.has_reply(&item.reply_to);
        let mut next = self.outbox.items.clone();
        next.push(item.clone());
        // 超過上限：把最舊的一封「待送」的信（所有片段）放棄，只留一筆待通知項代表它（不會只丟前段、留下後段單獨送出）。
        // 上限邊界：200 筆只算待送項；位元組上限算全部。位元組還是超過、而且已沒有可放棄的待送項（剩剛來的這封）時，
        // 才丟最舊的待通知項（只記 log）。待通知項另有 100 筆的上限，超過一樣丟最舊的
        let mut evicted: Vec<OutboxItem> = vec![];
        let mut given_up: Vec<String> = vec![];
        loop {
            let live = next.iter().filter(|i| i.gave_up.is_none()).count();
            if live <= OUTBOX_MAX_ITEMS && file_text(&next).len() <= OUTBOX_MAX_BYTES {
                break;
            }
            let oldest = next.iter().find(|i| i.gave_up.is_none() && i.reply_to != item.reply_to).map(|i| i.reply_to.clone());
            if let Some(rt) = oldest {
                let (gone, keep): (Vec<OutboxItem>, Vec<OutboxItem>) = next.into_iter().partition(|i| i.gave_up.is_none() && i.reply_to == rt);
                next = keep;
                given_up.push(rt);
                if let Some(first) = gone.into_iter().next() {
                    let pending = first.into_pending_notice("待送的回信太多", now);
                    next.push(pending.clone());
                    evicted.push(pending);
                }
            } else if let Some(pos) = next.iter().position(|i| i.gave_up.is_some()) {
                let d = next.remove(pos);
                self.log.line(&format!("outbox full: dropped a pending give-up notice id={} client_id={} (not delivered)", d.reply_to, d.client_id));
                evicted.retain(|e| e.client_id != d.client_id);
            } else {
                break;
            }
        }
        while next.iter().filter(|i| i.gave_up.is_some()).count() > OUTBOX_MAX_PENDING {
            let Some(pos) = next.iter().position(|i| i.gave_up.is_some()) else { break };
            let d = next.remove(pos);
            self.log.line(&format!("too many pending give-up notices: dropped the oldest id={} client_id={} (not delivered)", d.reply_to, d.client_id));
            evicted.retain(|e| e.client_id != d.client_id);
        }
        if file_text(&next).len() > OUTBOX_MAX_BYTES {
            self.log.line(&format!("reply id={} too big for the outbox: not stored", item.reply_to));
            return ReplyOutcome::Failed;
        }
        if let Err(e) = self.outbox.save(&next) {
            self.log.line(&format!("reply outbox save failed id={}: {e}", item.reply_to));
            return ReplyOutcome::Failed;
        }
        self.outbox.items = next;
        given_up.iter().for_each(|id| self.outbox.note_given_up(id));
        self.log.line(&format!("reply id={} client_id={} queued in outbox ({} in outbox)", item.reply_to, item.client_id, self.outbox.items.len()));
        for ev in evicted {
            self.log.line(&format!("outbox full: gave up oldest reply id={} client_id={}", ev.reply_to, ev.client_id));
            self.outbox_notify_pending(&ev).await;
        }
        if first_of_mail && !behind && !item.notice && !self.is_engine_window(&item.from_agent) {
            let w = item.from_agent.clone();
            self.tell_window(self.partner_at(&w).as_ref(), "[收發室] 你剛才的回信暫時寄不出去，收發室會自動重寄，不用再寄一次。（這是系統通知，不用回覆。）");
        }
        ReplyOutcome::Stored
    }

    /// 寄一則「待通知」項的放棄通知：寄給原寄件人（bridge_notice，寄件人是系統的「ASN 通知」，不以視窗名義），內文不含回信內文。
    /// 送達才從寄件匣移除、並告訴回信的視窗（只這一次）；沒送達就保留、依退避之後再寄。回傳是否送達
    async fn outbox_notify_pending(&mut self, it: &OutboxItem) -> bool {
        let reason = it.gave_up.clone().unwrap_or_default();
        let o = Origin { id: it.reply_to.clone(), from_node: it.to_node.clone(), from_agent: it.to_agent.clone() };
        let text = format!("收發室：{} 對你這封信的回覆沒能送出（{reason}，已放棄）。請再問一次。（原信編號 {}）", it.from_agent, it.reply_to);
        let ok = self.send_back(&o, &text, None, None).await;
        self.log.line(&format!("outbox gave up id={} client_id={} reason={reason} notified={ok}", it.reply_to, it.client_id));
        if ok {
            self.outbox_remove(&it.client_id);
            if let Err(e) = self.outbox.note_notified(&it.reply_to) {
                self.marker_failed("updated", &it.reply_to, &e);
            }
            if !it.notice && !self.is_engine_window(&it.from_agent) {
                let w = it.from_agent.clone();
                self.tell_window(self.partner_at(&w).as_ref(), &format!("[收發室] 你之前對信件 {} 的回信一直沒能送出，已放棄，並已通知對方。（這是系統通知，不用回覆。）", it.reply_to));
            }
        } else {
            let mut n = it.clone();
            n.attempts += 1;
            n.next_at = self.now + retry_gap(n.attempts);
            self.outbox_update(&n);
        }
        ok
    }

    /// 放棄同一封信所有待送的片段：換成一筆待通知項（只留第一筆當代表、其餘刪除），存檔後馬上試著通知一次。回傳通知是否送達。
    /// 通知寄不出去時待通知項留在寄件匣，由 outbox_tick 之後重試
    async fn outbox_give_up(&mut self, reply_to: &str, reason: &str) -> bool {
        let now = self.now;
        let (gone, keep): (Vec<OutboxItem>, Vec<OutboxItem>) = self.outbox.items.iter().cloned().partition(|i| i.gave_up.is_none() && i.reply_to == reply_to);
        let Some(first) = gone.into_iter().next() else { return true };
        self.outbox.note_given_up(reply_to);
        let pending = first.into_pending_notice(reason, now);
        let mut next = keep;
        next.push(pending.clone());
        self.outbox.items = next;
        if let Err(e) = self.outbox.persist() {
            // 存不進檔：記憶體裡照樣留著、馬上通知。但存檔裡還留著舊片段，重開會又寄出去，所以另記一筆「已放棄」小檔
            self.log.line(&format!("reply outbox save failed (give-up notice not persisted) id={reply_to}: {e}"));
            if let Err(te) = self.outbox.mark_gave_up(reply_to, reason) {
                self.marker_failed("saved", reply_to, &te);
            }
        }
        self.outbox_notify_pending(&pending).await
    }

    fn outbox_remove(&mut self, client_id: &str) {
        self.outbox.items.retain(|x| x.client_id != client_id);
        if let Err(e) = self.outbox.persist() {
            self.log.line(&format!("reply outbox save failed: {e}"));
        }
    }

    fn outbox_update(&mut self, it: &OutboxItem) {
        if let Some(x) = self.outbox.items.iter_mut().find(|x| x.client_id == it.client_id) {
            *x = it.clone();
        }
        if let Err(e) = self.outbox.persist() {
            self.log.line(&format!("reply outbox save failed: {e}"));
        }
    }

    async fn outbox_resend(&mut self, mut it: OutboxItem) -> Resend {
        let now = self.now;
        let mut res = if it.notice { self.send_notice(&it).await } else { self.relay.api_with("send", Some(it.request_body()), REPLY_SEND_TIMEOUT).await };
        if let Err(e) = &res {
            if !it.attachment_ids.is_empty() && attach_gone(e) {
                self.log.line(&format!("reply id={} attachments expired: resending without them", it.reply_to));
                it.attachment_ids.clear();
                it.body = format!("{}\n{ATTACH_GONE_TRAILER}", it.body);
                self.outbox_update(&it);
                res = self.relay.api_with("send", Some(it.request_body()), REPLY_SEND_TIMEOUT).await;
            }
        }
        match res {
            Ok(v) => {
                self.log_attach_missing(&it.reply_to, &v);
                self.outbox_remove(&it.client_id);
                self.outbox.sent_one(now);
                if !it.notice {
                    self.corr_note(self.partner_seen(&it.from_agent).as_ref(), Dir::Replied, &it.from_agent, &Self::node_agent(&it.to_node, &it.to_agent), &it.reply_to, &it.body, &[]);
                }
                self.log.line(&format!("reply id={} resent from outbox client_id={} after {} attempt(s) ({} left)", it.reply_to, it.client_id, it.attempts, self.outbox.items.len()));
                Resend::Done
            }
            Err(e) if crate::relay::is_transient_api_err(&e) => {
                it.failed(&e, now);
                if it.notice && now.saturating_sub(it.first_failed_at) > OUTBOX_GIVE_UP_MS {
                    self.log.line(&format!("notice for id={} undeliverable for 24h: dropped", it.reply_to));
                    self.outbox_remove(&it.client_id);
                    return Resend::Retry;
                }
                self.outbox_update(&it);
                self.log.line(&format!("reply id={} resend failed (attempt {}): {e}", it.reply_to, it.attempts));
                Resend::Retry
            }
            Err(e) => {
                self.log.line(&format!("reply id={} resend rejected: {e}", it.reply_to));
                Resend::GiveUp("對方收不到")
            }
        }
    }

    /// 啟動時發現寄件匣存檔壞了：請後台寄一則固定內文的通知給本人（節點擁有者）。後台每台每小時最多一則。
    /// 做法同 mux_blind_tick：網路錯、5xx 隔 60 秒再試（開機自啟時網路常常還沒通），從啟動起超過一小時就放棄；
    /// 4xx（含舊後台沒有這個動作的 404）立即放棄、只記 log。成功（200）就清旗標。log 不含任何回信內文
    pub(super) async fn outbox_bad_notice_tick(&mut self, now: u64) {
        let Some(since) = self.outbox_bad_pending else { return };
        if now < self.outbox_bad_retry_at {
            return;
        }
        if now.saturating_sub(since) > OUTBOX_BAD_GIVE_UP_MS {
            self.outbox_bad_pending = None;
            self.log.line("outbox bad file: 過了一小時，不再通知");
            return;
        }
        match self.relay.api_status("outbox_bad_notice", json!({})).await {
            Ok((200, v)) => {
                self.outbox_bad_pending = None;
                let notify = v.get("notify").and_then(Value::as_str).unwrap_or("");
                self.log.line(&format!("outbox bad file: owner notice requested notify={notify}"));
            }
            Ok((status, _)) if (400..500).contains(&status) => {
                self.outbox_bad_pending = None;
                self.log.line(&format!("outbox bad file: 後台回 {status}，只留本機紀錄"));
            }
            Ok((status, _)) => {
                self.outbox_bad_retry_at = now + OUTBOX_BAD_RETRY_MS;
                self.log.line(&format!("outbox bad file: 後台回 {status}，稍後再試"));
            }
            Err(e) => {
                self.outbox_bad_retry_at = now + OUTBOX_BAD_RETRY_MS;
                self.log.line(&format!("outbox bad file: owner notice failed: {e}"));
            }
        }
    }

    /// 處理到期的寄件匣（每個 tick 呼叫）。同一封信的片段依序：前面的還沒送出，後面的等著。
    /// 一輪最多 OUTBOX_TICK_MAX 次實際送出嘗試（重寄、寄放棄通知都算）；任一次暫時性失敗（網路大概整個不通）就結束這一輪。
    /// 「超過 24 小時」的檢查本身不算嘗試，但放棄後馬上寄的那則通知算一次
    pub(super) async fn outbox_tick(&mut self, now: u64) {
        self.log_tomb_left();
        if self.outbox.items.is_empty() {
            return;
        }
        let ids: Vec<String> = self.outbox.items.iter().map(|i| i.client_id.clone()).collect();
        let mut blocked: MailIdSet = MailIdSet::new();
        let mut held: HashSet<SenderKey> = HashSet::new();
        let mut tries = 0usize;
        for cid in ids {
            if tries >= OUTBOX_TICK_MAX {
                break;
            }
            let Some(it) = self.outbox.items.iter().find(|i| i.client_id == cid).cloned() else { continue };
            if it.gave_up.is_some() {
                // 待通知項：到期就重寄通知；通知本身超過 24 小時也寄不出去就丟掉（只記 log）
                if now.saturating_sub(it.first_failed_at) > OUTBOX_GIVE_UP_MS {
                    self.log.line(&format!("outbox give-up notice for id={} undeliverable for 24h: dropped", it.reply_to));
                    self.outbox_remove(&cid);
                    continue;
                }
                if it.next_at > now || !self.outbox.busy.insert(cid.clone()) {
                    continue;
                }
                tries += 1;
                let ok = self.outbox_notify_pending(&it).await;
                self.outbox.busy.remove(&cid);
                if !ok {
                    break;
                }
                continue;
            }
            if blocked.contains(&it.reply_to) || held.contains(&it.to()) {
                continue;
            }
            blocked.insert(it.reply_to.clone());
            if !it.notice && now.saturating_sub(it.first_failed_at) > OUTBOX_GIVE_UP_MS {
                tries += 1;
                if !self.outbox_give_up(&it.reply_to, "網路一直不通").await {
                    break;
                }
                continue;
            }
            if !self.outbox.is_due(&it, now) || !self.outbox.busy.insert(cid.clone()) {
                if !it.reached {
                    held.insert(it.to());
                }
                continue;
            }
            tries += 1;
            let r = self.outbox_resend(it.clone()).await;
            self.outbox.busy.remove(&cid);
            match r {
                Resend::Done => {
                    blocked.remove(&it.reply_to);
                }
                Resend::Retry => break,
                Resend::GiveUp(_) if it.notice => self.outbox_remove(&cid),
                Resend::GiveUp(why) => {
                    tries += 1;
                    if !self.outbox_give_up(&it.reply_to, why).await {
                        break;
                    }
                }
            }
        }
    }

    /// 測試用
    #[cfg(test)]
    pub(crate) fn outbox_ids(&self) -> Vec<String> {
        self.outbox.items.iter().map(|i| i.client_id.clone()).collect()
    }
    #[cfg(test)]
    pub(crate) fn outbox_reply_tos(&self) -> Vec<String> {
        self.outbox.items.iter().map(|i| i.reply_to.clone()).collect()
    }
    #[cfg(test)]
    pub(crate) fn outbox_pending_notices(&self) -> usize {
        self.outbox.items.iter().filter(|i| i.gave_up.is_some()).count()
    }
    #[cfg(test)]
    pub(crate) fn outbox_test_push_pending(&mut self, reply_to: &str, first_failed_at: u64, next_at: u64) {
        let it = OutboxItem { client_id: crate::relay::new_client_id(), to_node: "W".into(), to_agent: "W-政策".into(), body: String::new(), reply_to: reply_to.into(), from_agent: "T-乙".into(), first_failed_at, next_at, gave_up: Some("網路一直不通".into()), ..Default::default() };
        self.outbox.items.push(it);
        self.outbox.persist().unwrap();
    }
    #[cfg(test)]
    pub(crate) fn outbox_mark_busy(&mut self, cid: &str) {
        self.outbox.busy.insert(cid.to_string());
    }
    /// 測試用：直接塞一筆（寄給 W/W-政策、視窗 T-乙）
    #[cfg(test)]
    pub(crate) fn outbox_test_push(&mut self, reply_to: &str, attachment_ids: Vec<String>, first_failed_at: u64, next_at: u64) -> String {
        let client_id = crate::relay::new_client_id();
        self.outbox.items.push(OutboxItem { client_id: client_id.clone(), to_node: "W".into(), to_agent: "W-政策".into(), body: "附件信".into(), reply_to: reply_to.into(), from_agent: "T-乙".into(), attachment_ids, first_failed_at, attempts: 1, next_at, ..Default::default() });
        self.outbox.persist().unwrap();
        client_id
    }
}

mod given_up;
mod order;
#[cfg(test)]
mod tests;

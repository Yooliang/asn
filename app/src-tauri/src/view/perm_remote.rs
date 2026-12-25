//! 手機回答 Claude 夥伴的權限框（#853，0.2.6）。電腦發現權限框就建請求，手機（本人簽章）按一個選項，
//! 電腦領到後全部重查（`partner_phone_answer`），才送那個數字鍵。後台見 supabase/functions/_shared/perm_request.ts。
//!
//! 也涵蓋 AI 用選項框問的問題（AskUserQuestion）：單選能按，多選和一次多題看得到但不能按。
//!
//! 夥伴畫面原本不離開電腦，這裡是唯一的例外：只有權限框和選項框的文字與選項，只有 Claude 夥伴，只有這一個入口。
//! `term_remote` 拒絕夥伴視窗的規則不動。內容經後台、只給本人，沒有端對端加密（擁有者定，設備金鑰放 0.2.7）。
use std::collections::HashMap;

/// 本人在這台電腦的對話裡回答自己夥伴的框（#2439）：同一份內容、同一支送鍵，只給本機畫面
#[cfg(feature = "gui")] #[path = "ask_local.rs"]
pub(crate) mod ask_local;

#[cfg(any(term_host, test))]
#[path = "perm_login_code.rs"]
pub(crate) mod login_code_req;

const REQ_TTL_MS: u64 = 600_000;
const MAX_SENDS: u32 = 6;
const RETRY_MS: u64 = 60_000;
pub const TICK_SECS: u64 = 3;
pub const TAKE_FALLBACK_SECS: u64 = 10;
const ABSENT_GRACE: u32 = 3;
const SWITCH_STABLE: u32 = 2;

user_off_switch!();

static ASKED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

#[cfg(test)]
pub(crate) static ASKED_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub fn asked(key: &str) -> bool {
    ASKED.lock().map(|a| a.iter().any(|k| k == key)).unwrap_or(false)
}

#[cfg(any(term_host, test))]
pub(crate) fn publish_asked(keys: Vec<String>) {
    if let Ok(mut a) = ASKED.lock() {
        *a = keys;
    }
}

#[cfg(any(term_host, test))]
pub const ASK_SERVE_CAP: &str = "ask_serve";
#[cfg(any(term_host, test))]
pub const ASK_SERVE_VERSION: u32 = 1;
#[cfg(any(term_host, test))]
pub use crate::ask_show_cap::{show_caps, ASK_SHOW_CAP, ASK_SHOW_VERSION};
pub const WINDOW_KEY: &str = "win:";

#[cfg(any(term_host, test))]
pub const GONE_TEXT: &str = "電腦上已經沒有這個提示";
#[cfg(any(term_host, test))]
pub const NO_CHOICE_TEXT: &str = "缺少選項";
#[cfg(any(term_host, test))]
pub const CHANGED_TEXT: &str = "內容已經變了，沒有送出";
#[cfg(any(term_host, test))]
pub const NOT_THE_SAME_WINDOW_TEXT: &str = "這扇視窗已經不是當初開的那一個，沒有送出";

#[cfg(any(term_host, test))]
pub fn serve_caps() -> Option<serde_json::Value> {
    (!user_off()).then(|| serde_json::json!({ ASK_SERVE_CAP: ASK_SERVE_VERSION }))
}

#[cfg(any(term_host, test))]
pub fn window_key(title: &str) -> String {
    format!("{WINDOW_KEY}{title}")
}

#[cfg(any(term_host, test))]
pub fn ask_kind(window: bool, login: bool) -> Option<&'static str> {
    if login {
        Some("login")
    } else if window {
        Some("window")
    } else {
        None
    }
}

#[cfg(any(term_host, test))]
pub fn fail_code(err: &str) -> &str {
    let mut tail = err.rsplitn(3, ' ');
    match (tail.next(), tail.next(), tail.next()) {
        (Some(code), Some(status), Some(head)) if head.ends_with("HTTP") && status.bytes().all(|b| b.is_ascii_digit()) && !code.is_empty() && code.len() <= 24 && code.bytes().all(|b| b.is_ascii_lowercase() || b == b'_') => code,
        _ => "error",
    }
}

#[cfg(any(term_host, test))]
#[derive(Debug, Clone, PartialEq)]
pub enum Taken {
    Partner { partner: crate::partner::id::PartnerId, hash: String, n: u32 },
    Window { name: String, hash: String, n: u32 },
}

#[cfg(any(term_host, test))]
pub fn plan_taken(key: &str, tracked_hash: &str, row: &serde_json::Value, launch_of: &dyn Fn(&str) -> Option<String>) -> Result<Taken, &'static str> {
    let n = row.get("choice_n").and_then(serde_json::Value::as_u64).and_then(|n| u32::try_from(n).ok()).ok_or(NO_CHOICE_TEXT)?;
    if row.get("body_hash").and_then(serde_json::Value::as_str).unwrap_or("") != tracked_hash {
        return Err(CHANGED_TEXT);
    }
    let hash = tracked_hash.to_string();
    if let Some(name) = key.strip_prefix(WINDOW_KEY) {
        let asked = row.get("launch_id").and_then(serde_json::Value::as_str);
        if asked.is_some() && asked != launch_of(name).as_deref() {
            return Err(NOT_THE_SAME_WINDOW_TEXT);
        }
        return Ok(Taken::Window { name: name.to_string(), hash, n });
    }
    let partner = key.parse::<crate::partner::id::PartnerId>().map_err(|_| GONE_TEXT)?;
    Ok(Taken::Partner { partner, hash, n })
}

#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    Create { name: String, hash: String },
    Cancel { id: String },
}

#[derive(Debug)]
struct Track {
    hash: String,
    id: Option<String>,
    sends: u32,
    next_try_ms: u64,
    /// 連續幾輪沒有看到這個框
    absent: u32,
    /// 換題的候選：（新內容的雜湊, 連續看到幾輪）
    cand: Option<(String, u32)>,
    fail: Option<String>,
}

impl Track {
    fn new(hash: &str) -> Self {
        Track { hash: hash.to_string(), id: None, sends: 0, next_try_ms: 0, absent: 0, cand: None, fail: None }
    }
}

/// 每扇視窗的請求狀態。純邏輯，不碰網路
#[derive(Debug, Default)]
pub struct Tracker {
    tracks: HashMap<String, Track>,
    #[cfg(any(term_host, test))]
    pub(crate) login_keys: login_code_req::Keys,
}

impl Tracker {
    /// offers＝現在畫面上的權限框（視窗名, 雜湊）。回這一輪要做的事
    pub fn plan(&mut self, offers: &[(String, String)], now_ms: u64) -> Vec<Action> {
        let mut out = Vec::new();
        let missing: Vec<String> = self.tracks.keys().filter(|k| !offers.iter().any(|(n, _)| n == *k)).cloned().collect();
        for name in missing {
            // 撤回寬限：連續 ABSENT_GRACE 輪都沒有框才撤回；寬限期間視同請求還在
            let Some(track) = self.tracks.get_mut(&name) else { continue };
            track.absent += 1;
            track.cand = None;
            if track.absent >= ABSENT_GRACE {
                if let Some(id) = self.tracks.remove(&name).and_then(|t| t.id) {
                    out.push(Action::Cancel { id });
                }
            }
        }
        for (name, hash) in offers {
            let track = self.tracks.entry(name.clone()).or_insert_with(|| Track::new(hash));
            track.absent = 0;
            if track.hash == *hash {
                track.cand = None;
            } else {
                // 同一扇視窗出現不一樣的內容：新內容連續 SWITCH_STABLE 輪都一樣才算換了一個框
                let seen = match &track.cand {
                    Some((h, n)) if h == hash => n + 1,
                    _ => 1,
                };
                if seen < SWITCH_STABLE {
                    track.cand = Some((hash.clone(), seen));
                    continue; // 還在過渡：舊的那筆照舊，也不建新的
                }
                // 換定了：舊的那筆不能再用
                if let Some(id) = track.id.take() {
                    out.push(Action::Cancel { id });
                }
                *track = Track::new(hash);
            }
            if track.id.is_some() && now_ms >= track.next_try_ms {
                track.id = None;
                if name.starts_with(WINDOW_KEY) {
                    track.sends = 1;
                }
            }
            if track.id.is_none() && track.sends < MAX_SENDS && now_ms >= track.next_try_ms {
                out.push(Action::Create { name: name.clone(), hash: hash.clone() });
            }
        }
        out
    }

    pub fn created(&mut self, name: &str, id: &str, now_ms: u64) {
        if let Some(t) = self.tracks.get_mut(name) {
            t.id = Some(id.to_string());
            t.sends += 1;
            t.next_try_ms = now_ms + REQ_TTL_MS;
            t.fail = None;
        }
    }

    pub fn asked_keys(&self) -> Vec<String> {
        self.tracks.iter().filter(|(_, t)| t.sends > 0).map(|(k, _)| k.clone()).collect()
    }

    pub fn create_failed(&mut self, name: &str, now_ms: u64, code: &str) -> bool {
        let Some(t) = self.tracks.get_mut(name) else { return false };
        t.next_try_ms = now_ms + RETRY_MS;
        let fresh = t.fail.as_deref() != Some(code);
        t.fail = Some(code.to_string());
        fresh
    }

    pub fn closed(&mut self, id: &str) -> Option<String> {
        let (name, t) = self.tracks.iter_mut().find(|(_, t)| t.id.as_deref() == Some(id))?;
        t.id = None;
        t.next_try_ms = 0;
        Some(name.clone())
    }

    /// 手機決定了：拿走這筆（只能拿一次），回（視窗名, 雜湊）。同一個框不再發，換框或框不見才重來
    pub fn take(&mut self, id: &str) -> Option<(String, String)> {
        let (name, t) = self.tracks.iter_mut().find(|(_, t)| t.id.as_deref() == Some(id))?;
        t.id = None;
        t.sends = MAX_SENDS;
        Some((name.clone(), t.hash.clone()))
    }

    pub fn reopen(&mut self, slot: &str) {
        if let Some(t) = self.tracks.get_mut(slot) {
            t.sends = 0;
            t.next_try_ms = 0;
        }
    }

    pub fn has_active(&self) -> bool {
        self.tracks.values().any(|t| t.id.is_some())
    }

    #[cfg(any(term_host, test))]
    pub(crate) fn drop_stale_keys(&mut self) {
        let live: Vec<String> = self.tracks.values().filter_map(|t| t.id.clone()).collect();
        self.login_keys.keep_only(&live);
    }
}

pub fn should_take(has_active: bool, secs_since_last_take: u64, fallback_secs: u64, woken: bool) -> bool {
    has_active && (woken || secs_since_last_take >= fallback_secs)
}

#[cfg(any(term_host, test))]
fn reportable(directory: Option<&crate::partner::directory::PartnerDirectory>, id: &crate::partner::id::PartnerId) -> Option<String> {
    directory.filter(|d| !d.is_pending(id)).map(|_| id.to_string())
}

#[cfg(any(term_host, test))]
async fn send_create<F, Fut>(body: serde_json::Value, partner_id: Option<String>, mut send: F) -> Result<serde_json::Value, String>
where
    F: FnMut(serde_json::Value) -> Fut,
    Fut: std::future::Future<Output = Result<serde_json::Value, String>>,
{
    let Some(id) = partner_id else { return send(body).await };
    let mut named = body.clone();
    named["partner_id"] = serde_json::Value::String(id);
    match send(named).await {
        Err(e) if e.ends_with(" HTTP 404 not_found") => send(body).await,
        other => other,
    }
}

#[cfg(any(term_host, test))]
pub(crate) async fn note_answer(relay: &crate::relay::Relay, partner_id: &str, code: Option<&str>) -> bool {
    let Some(code) = code else { return false };
    let sent = crate::bridge::partner_ops::chat_note::send_chat_note(relay, partner_id, code).await;
    sent.map_err(|why| elog!("[ASN] chat-note {code}: {why}")).is_ok()
}

#[cfg(any(term_host, test))]
use serde_json::{json, Value};
#[cfg(any(term_host, test))]
use crate::launch::term::PhoneOffer;

#[cfg(any(term_host, test))]
pub(crate) fn offer_body(o: &PhoneOffer) -> Value {
    let options: Vec<Value> = o.options.iter().map(|x| json!({ "n": x.n, "label": x.label })).collect();
    let mut body = json!({ "window_name": o.name, "prompt_text": o.text, "complete": o.complete, "options": options, "hash": o.hash });
    // #1445：權限框另外帶完整選項、危險代碼、截斷前字數（舊後台不認得這幾欄，會照舊只收上面那些）
    if !o.options_full.is_empty() {
        let full: Vec<Value> = o.options_full.iter().map(|x| json!({ "n": x.n, "label": x.label, "kind": crate::launch::claude_screen::option_kind_code(x.kind) })).collect();
        body["options_full"] = json!(full);
        body["risk"] = json!({ "codes": o.risk.codes, "uncertain": o.risk.uncertain });
        body["full_len"] = json!(o.full_len);
    }
    body
}

#[cfg(any(term_host, test))]
pub fn window_offer_body(o: &PhoneOffer, launch_id: Option<&str>) -> Value {
    let mut body = offer_body(o);
    if let Some(id) = launch_id {
        body["launch_id"] = json!(id);
    }
    body
}

#[cfg(any(term_host, test))]
#[derive(Debug, Clone)]
pub(crate) enum Origin {
    Partner(crate::partner::id::PartnerId),
    Window { notice: crate::launch::term::PartnerNotice, launch_id: String },
}

#[cfg(any(term_host, test))]
#[derive(Debug, Clone)]
pub(crate) struct Entry {
    pub origin: Origin,
    pub offer: PhoneOffer,
}

#[cfg(any(term_host, test))]
impl Entry {
    pub fn key(&self) -> String {
        match &self.origin {
            Origin::Partner(p) => p.to_string(),
            Origin::Window { notice, .. } => window_key(&notice.name),
        }
    }

    pub fn body(&self) -> Value {
        let login = self.offer.is_login();
        let mut body = match &self.origin {
            Origin::Partner(_) => offer_body(&self.offer),
            Origin::Window { launch_id, .. } => window_offer_body(&self.offer, Some(launch_id)),
        };
        let kind = if self.offer.is_login_code() { Some(crate::launch::claude_screen::LOGIN_CODE_KIND) } else { ask_kind(matches!(self.origin, Origin::Window { .. }), login) };
        if let Some(kind) = kind {
            body["ask_kind"] = json!(kind);
        }
        body
    }
}

#[cfg(term_host)]
mod live {
    use super::*;
    use crate::launch::term::{self, LiveTerms, PhoneOffer};
    use crate::relay::Relay;
    use serde_json::{json, Value};
    use std::path::Path;
    use std::sync::Arc;

    /// 現在要傳到手機的權限框（連同是哪一位夥伴，或是沒進名單的視窗與它的開窗編號）。開關關著、讀不到都算沒有，已發的那筆會被撤回。
    /// 夥伴照提醒上的夥伴代號找；提醒上沒有代號的視窗，只有經遠端開窗而且記得開窗編號的才傳，同名的兩扇視窗各算各的
    async fn current_offers(terms: &Arc<LiveTerms>) -> Vec<Entry> {
        if user_off() {
            return Vec::new();
        }
        let partners = term::askable_partners();
        let terms2 = terms.clone();
        let mut out = tokio::task::spawn_blocking(move || partners.into_iter().filter_map(|p| term::partner_phone_offer(&terms2, &p).ok().map(|o| Entry { origin: Origin::Partner(p), offer: o })).collect::<Vec<_>>()).await.unwrap_or_default();
        out.extend(current_window_offers(terms).await.into_iter().map(|(notice, launch_id, offer)| Entry { origin: Origin::Window { notice, launch_id }, offer }));
        out
    }

    pub async fn current_window_offers(terms: &Arc<LiveTerms>) -> Vec<(term::PartnerNotice, String, PhoneOffer)> {
        if user_off() {
            return Vec::new();
        }
        let named: Vec<(term::PartnerNotice, String)> = term::askable_window_notices().into_iter().filter_map(|n| crate::launch::window_launch::lookup(&n.name).map(|id| (n, id))).collect();
        if named.is_empty() {
            return Vec::new();
        }
        let terms = terms.clone();
        tokio::task::spawn_blocking(move || named.into_iter().filter_map(|(n, id)| term::window_phone_offer(&terms, &n).ok().map(|o| (n, id, o))).collect::<Vec<_>>()).await.unwrap_or_default()
    }

    pub async fn answer_window(terms: &Arc<LiveTerms>, notice: term::PartnerNotice, hash: &str, n: u32) -> Result<(), String> {
        let (terms, hash) = (terms.clone(), hash.to_string());
        tokio::task::spawn_blocking(move || term::window_phone_answer(&terms, &notice, &hash, n)).await.unwrap_or_else(|e| Err(e.to_string()))
    }

    pub(super) async fn result(relay: &Relay, data_dir: &Path, id: &str, status: &str, hash: &str, detail: &str) {
        let _ = relay.api("perm_req_result", Some(json!({ "id": id, "status": status, "detail": detail }))).await;
        crate::term_remote::log_event(data_dir, &format!("perm_{status}"), id, hash, 0, &term::mismatch_detail(hash, detail));
    }

    async fn execute_taken(relay: &Relay, terms: &Arc<LiveTerms>, data_dir: &Path, tracker: &mut Tracker, row: &Value) {
        let Some(id) = row.get("id").and_then(Value::as_str) else { return };
        let secret = tracker.login_keys.remove(id);
        let taken = tracker.take(id);
        if secret.is_some() || login_code_req::is_login_code(row) {
            let window = taken.as_ref().map(|(name, _)| name.clone());
            if login_code_req::finish(relay, terms, data_dir, id, secret, taken, row).await.reopen() {
                if let Some(name) = window {
                    tracker.reopen(&name);
                }
            }
            return;
        }
        let Some((key, tracked)) = taken else {
            result(relay, data_dir, id, "failed", "-", GONE_TEXT).await;
            return;
        };
        let plan = plan_taken(&key, &tracked, row, &|n| crate::launch::window_launch::lookup(n));
        match plan {
            Err(why) => result(relay, data_dir, id, "failed", &tracked, why).await,
            Ok(Taken::Window { name, hash, n }) => match term::askable_window_notices().into_iter().find(|w| window_key(&w.name) == window_key(&name)) {
                None => result(relay, data_dir, id, "failed", &hash, GONE_TEXT).await,
                Some(notice) => match answer_window(terms, notice, &hash, n).await {
                    Ok(()) => result(relay, data_dir, id, "done", &hash, "").await,
                    Err(e) => result(relay, data_dir, id, "failed", &hash, &e).await,
                },
            },
            Ok(Taken::Partner { partner, hash, n }) => {
                let (terms, hash2, who) = (terms.clone(), hash.clone(), partner.to_string());
                let sent = tokio::task::spawn_blocking(move || term::partner_phone_answer(&terms, &partner, &hash2, n)).await.unwrap_or_else(|e| Err(e.to_string()));
                match sent {
                    Ok(code) => result(relay, data_dir, id, "done", &hash, if note_answer(relay, &who, code).await { "noted" } else { "" }).await,
                    Err(e) => result(relay, data_dir, id, "failed", &hash, &e).await,
                }
            }
        }
    }

    /// 領取手機的決定並執行（只有進行中的請求才會呼叫）。回傳 true＝後台有回應
    pub async fn take_step(relay: &Relay, terms: &Arc<LiveTerms>, data_dir: &Path, tracker: &mut Tracker) -> bool {
        let Ok(v) = relay.api("perm_req_take", Some(json!({}))).await else { return false };
        for row in v.get("requests").and_then(Value::as_array).cloned().unwrap_or_default() {
            execute_taken(relay, terms, data_dir, tracker, &row).await;
        }
        for id in v.get("closed").and_then(Value::as_array).into_iter().flatten().filter_map(|c| c.get("id").and_then(Value::as_str)) {
            if tracker.closed(id).is_some() {
                crate::term_remote::log_event(data_dir, "perm_expired", id, "-", 0, "後台說這筆已過期，框還在就重發");
            }
        }
        tracker.drop_stale_keys();
        true
    }

    pub async fn run_poller(relay: Arc<Relay>, terms: Arc<LiveTerms>, data_dir: std::path::PathBuf, wake: Arc<tokio::sync::Notify>, signed_in: impl Fn() -> bool) {
        let mut tracker = Tracker::default();
        let tick_every = std::time::Duration::from_secs(TICK_SECS);
        let mut ticker = tokio::time::interval_at(tokio::time::Instant::now() + tick_every, tick_every);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut last_take = std::time::Instant::now();
        let mut polls = relay.link.polls.watch();
        loop {
            tokio::select! {
                _ = ticker.tick() => {
                    if signed_in() {
                        let take_due = should_take(true, last_take.elapsed().as_secs(), polls.every(crate::poll_pace::Poll::Command, std::time::Duration::from_secs(TAKE_FALLBACK_SECS)).as_secs(), false);
                        if tick(relay.as_ref(), &terms, &data_dir, &mut tracker, take_due).await {
                            last_take = std::time::Instant::now();
                        }
                    } else {
                        publish_asked(Vec::new());
                    }
                }
                why = async { tokio::select! { _ = wake.notified() => "門鈴叫醒", _ = polls.refill() => "保底回到原節奏" } } => {
                    if signed_in() && should_take(tracker.has_active(), last_take.elapsed().as_secs(), TAKE_FALLBACK_SECS, true) {
                        elog!("權限框：{why}，立刻領取手機的決定");
                        if take_step(relay.as_ref(), &terms, &data_dir, &mut tracker).await {
                            last_take = std::time::Instant::now();
                        } else {
                            elog!("權限框：領取手機的決定失敗，等保底再試");
                        }
                    }
                }
            }
        }
    }

    pub async fn tick(relay: &Relay, terms: &Arc<LiveTerms>, data_dir: &Path, tracker: &mut Tracker, take_due: bool) -> bool {
        let entries = current_offers(terms).await;
        let keys: Vec<(String, String)> = entries.iter().map(|e| (e.key(), e.offer.hash.clone())).collect();
        let now = crate::auth::now_ms();
        for action in tracker.plan(&keys, now) {
            match action {
                Action::Cancel { id } => result(relay, data_dir, &id, "cancelled", "-", "提示已經不在了").await,
                Action::Create { name, hash } => {
                    let Some(e) = entries.iter().find(|e| e.key() == name && e.offer.hash == hash) else { continue };
                    let partner_id = match &e.origin {
                        Origin::Partner(p) => reportable(terms.directory().as_ref(), p),
                        Origin::Window { .. } => None,
                    };
                    let mut body = e.body();
                    let key = match login_code_req::attach(terms, e, &mut body).await {
                        Ok(key) => key,
                        Err(code) => {
                            if tracker.create_failed(&name, now, code) {
                                crate::term_remote::log_event(data_dir, "perm_create_failed", "-", &hash, 0, code);
                            }
                            continue;
                        }
                    };
                    let sent = send_create(body, partner_id, |b| relay.api("perm_req_create", Some(b))).await;
                    match sent.as_ref().ok().and_then(|v| v.get("id").and_then(Value::as_str).map(str::to_string)) {
                        Some(id) => {
                            tracker.created(&name, &id, now);
                            if let Some(key) = key {
                                tracker.login_keys.insert(&id, key);
                            }
                            crate::term_remote::log_event(data_dir, "perm_created", &id, &hash, e.offer.text.len(), "");
                        }
                        None => {
                            let code = sent.err().map(|why| fail_code(&why).to_string()).unwrap_or_else(|| "error".into());
                            if tracker.create_failed(&name, now, &code) {
                                crate::term_remote::log_event(data_dir, "perm_create_failed", "-", &hash, 0, &code);
                            }
                        }
                    }
                }
            }
        }
        let taken = take_due && tracker.has_active() && take_step(relay, terms, data_dir, tracker).await;
        tracker.drop_stale_keys();
        publish_asked(tracker.asked_keys());
        taken
    }

}

#[cfg(term_host)]
pub use live::run_poller;
#[cfg(feature = "gui")]
pub use live::{answer_window, current_window_offers};

#[cfg(test)]
#[path = "perm_ask_tests.rs"]
mod ask_tests;

#[cfg(test)]
#[path = "perm_login_code_tests.rs"]
mod login_code_tests;

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_000_000;
    fn offer(name: &str, hash: &str) -> (String, String) {
        (name.to_string(), hash.to_string())
    }
    fn create(name: &str, hash: &str) -> Action {
        Action::Create { name: name.into(), hash: hash.into() }
    }

    #[test]
    fn 領取判斷_真值表() {
        for secs in [0, 5, TAKE_FALLBACK_SECS, 999] {
            for woken in [false, true] {
                assert!(!should_take(false, secs, TAKE_FALLBACK_SECS, woken), "沒有進行中的請求絕不領取（{secs} 秒、叫醒={woken}）");
            }
        }
        assert!(!should_take(true, 0, TAKE_FALLBACK_SECS, false), "剛領過、沒叫醒：不領");
        assert!(!should_take(true, TAKE_FALLBACK_SECS - 1, TAKE_FALLBACK_SECS, false), "未到保底：不領");
        assert!(should_take(true, TAKE_FALLBACK_SECS, TAKE_FALLBACK_SECS, false), "到保底：領");
        assert!(should_take(true, TAKE_FALLBACK_SECS + 30, TAKE_FALLBACK_SECS, false));
        assert!(should_take(true, 0, TAKE_FALLBACK_SECS, true), "門鈴叫醒：立即領");
    }

    #[test]
    fn 領取保底_常數守門() {
        assert_eq!(TICK_SECS, 3, "golden 會寫進這個值");
        assert_eq!(TAKE_FALLBACK_SECS, 10);
        assert!(TAKE_FALLBACK_SECS > TICK_SECS, "保底比掃描輪慢才有意義");
        assert!(TAKE_FALLBACK_SECS * 12 <= 120, "手機決定有效期 120 秒內至少領 12 次");
    }

    #[test]
    fn 守門_輪詢叫醒只領取_不多跑掃描() {
        let lib = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("lib.rs")).replace("\r\n", "\n");
        let start = lib.find("fn start_perm_remote_poller(").expect("找不到 start_perm_remote_poller");
        let caller = &lib[start..];
        let caller = &caller[..caller.find("\n}\n").unwrap_or(caller.len())];
        assert!(caller.contains("perm_wake") && caller.contains("run_poller("), "start_perm_remote_poller 要把叫醒訊號交給 run_poller");
        let me = include_str!("perm_remote.rs").replace("\r\n", "\n");
        let body = me.split("pub async fn run_poller(").nth(1).expect("找不到 run_poller");
        let body = &body[..body.find("\n    }\n").unwrap_or(body.len())];
        for need in ["wake", "last_take.elapsed()", "should_take(", "take_step("] {
            assert!(body.contains(need), "run_poller 要用 {need}");
        }
        let wake_arm = body.split("wake.notified()").nth(1).expect("要等叫醒訊號");
        assert!(!wake_arm.contains("tick("), "叫醒只領取，不跑掃描");
    }

    const PID: &str = "p_00000000000000000007";
    const NOT_FOUND: &str = "perm_req_create HTTP 404 not_found";

    /// 照 `replies` 的順序回應，記下每次實際送出的內容
    async fn sent_with(partner_id: Option<&str>, replies: &[Result<(), &str>]) -> (Vec<serde_json::Value>, bool) {
        let seen = std::sync::Mutex::new(Vec::new());
        let mut left = replies.iter();
        let out = send_create(serde_json::json!({ "window_name": "甲" }), partner_id.map(str::to_string), |b| {
            seen.lock().unwrap().push(b);
            let r = left.next().map_or(Err("多送了".to_string()), |r| (*r).map(|_| serde_json::json!({ "id": "r1" })).map_err(str::to_string));
            async move { r }
        })
        .await;
        (seen.into_inner().unwrap(), out.is_ok())
    }

    #[tokio::test]
    async fn 帶夥伴代號_收下就只送一次() {
        let (seen, ok) = sent_with(Some(PID), &[Ok(())]).await;
        assert!(ok);
        assert_eq!(seen, vec![serde_json::json!({ "window_name": "甲", "partner_id": PID })]);
    }

    #[tokio::test]
    async fn 後台查不到那一位_不帶代號重送() {
        let (seen, ok) = sent_with(Some(PID), &[Err(NOT_FOUND), Ok(())]).await;
        assert!(ok);
        assert_eq!(seen.len(), 2);
        assert_eq!(seen[1], serde_json::json!({ "window_name": "甲" }), "第二次和以前一樣，只靠視窗名");
    }

    #[tokio::test]
    async fn 重送只有一次_沒帶代號的與別的錯都不重送() {
        let (seen, ok) = sent_with(Some(PID), &[Err(NOT_FOUND), Err(NOT_FOUND), Ok(())]).await;
        assert_eq!((seen.len(), ok), (2, false), "不帶代號還是被退就算了");
        let (seen, ok) = sent_with(None, &[Err(NOT_FOUND), Ok(())]).await;
        assert_eq!((seen.len(), ok), (1, false), "本來就沒帶代號");
        for e in ["perm_req_create HTTP 409 busy", "perm_req_create HTTP 400 bad_request", "perm_req_create HTTP 500", "perm_req_create 連線失敗：timed out"] {
            let (seen, ok) = sent_with(Some(PID), &[Err(e), Ok(())]).await;
            assert_eq!((seen.len(), ok), (1, false), "{e}");
        }
    }

    #[test]
    fn 暫時代號不帶_要到正式的才帶() {
        use crate::bridge::core::DirectoryToken;
        use crate::partner::directory::PartnerDirectory;
        use crate::partner::id::{PartnerId, SourceName};
        use crate::partner::record::{Engine, Observation, Presence};
        let token = DirectoryToken::for_test();
        let d = PartnerDirectory::new(&token);
        let gen = d.claim_generation(&token);
        let work = tempfile::tempdir().unwrap();
        d.load(&token, gen, work.path(), 0);
        let window = Observation { name: SourceName::from("甲".to_string()), engine: Engine("claude".into()), presence: Presence::Online, session: Some("sess-0001".parse().unwrap()), process: None, terminal: None, worker_id: None };
        let temp = d.ingest(&token, gen, vec![window], 10).expect("寫得進目錄").remove(0);
        assert!(d.is_pending(&temp), "前提：新視窗拿到的是暫時代號");
        assert_eq!(reportable(Some(&d), &temp), None);
        let real: PartnerId = PID.parse().unwrap();
        d.claimed(&token, gen, &temp, &real);
        assert!(!d.is_pending(&real));
        assert_eq!(reportable(Some(&d), &real).as_deref(), Some(PID));
        assert_eq!(reportable(None, &real), None, "沒有目錄就不帶");
    }

    #[test]
    fn 守門_建請求走代號篩選與重送出口() {
        let src = include_str!("perm_remote.rs").replace("\r\n", "\n");
        let src = src.split("#[cfg(test)]\nmod tests").next().unwrap().to_string();
        let tick = &src[src.find("pub async fn tick(").expect("找不到 tick")..];
        let tick = &tick[..tick.find("\n    }\n").expect("tick 的結尾")];
        assert!(tick.contains("reportable(terms.directory().as_ref(), p)"), "代號要先過暫時代號那一關");
        assert!(tick.contains("let mut body = e.body();") && tick.contains("send_create(body, partner_id,"), "建請求走 send_create");
        assert!(!tick.contains(r#"relay.api("perm_req_create", Some(body))"#), "不能繞過去直接送");
        assert_eq!(src.matches(r#"relay.api("perm_req_create""#).count(), 1, "整個檔案只有一處送 perm_req_create");
        assert!(tick.contains("Origin::Window { .. } => None"), "沒進名單的視窗不帶夥伴代號");
    }

    #[test]
    fn 新的框建一筆_建好後不重複建() {
        let mut t = Tracker::default();
        let o = [offer("甲", "h1")];
        assert_eq!(t.plan(&o, NOW), vec![create("甲", "h1")]);
        t.created("甲", "r1", NOW);
        assert_eq!(t.plan(&o, NOW + 3000), vec![]);
        assert!(t.has_active());
    }

    #[test]
    fn 連續三輪沒有框才撤回() {
        let mut t = Tracker::default();
        t.plan(&[offer("甲", "h1")], NOW);
        t.created("甲", "r1", NOW);
        assert_eq!(t.plan(&[], NOW + 3000), vec![], "第 1 輪沒有框：寬限");
        assert_eq!(t.plan(&[], NOW + 6000), vec![], "第 2 輪沒有框：寬限");
        assert!(t.has_active(), "寬限期間視同請求還在");
        assert_eq!(t.plan(&[], NOW + 9000), vec![Action::Cancel { id: "r1".into() }], "第 3 輪才撤回");
        assert!(!t.has_active());
        assert_eq!(t.plan(&[], NOW + 12000), vec![]);
    }

    #[test]
    fn 框消失一兩輪又回來_不撤回也不重建() {
        let mut t = Tracker::default();
        let o = [offer("甲", "h1")];
        t.plan(&o, NOW);
        t.created("甲", "r1", NOW);
        // 消失一輪又回來
        assert_eq!(t.plan(&[], NOW + 3000), vec![]);
        assert_eq!(t.plan(&o, NOW + 6000), vec![]);
        // 消失兩輪又回來
        assert_eq!(t.plan(&[], NOW + 9000), vec![]);
        assert_eq!(t.plan(&[], NOW + 12000), vec![]);
        assert_eq!(t.plan(&o, NOW + 15000), vec![]);
        // 回來之後計數歸零：再空兩輪還是不撤回
        assert_eq!(t.plan(&[], NOW + 18000), vec![]);
        assert_eq!(t.plan(&[], NOW + 21000), vec![]);
        assert!(t.has_active());
        assert_eq!(t.take("r1"), Some(("甲".to_string(), "h1".to_string())), "還是原來那一筆");
    }

    #[test]
    fn 換題中間畫面每輪都變_不建() {
        let mut t = Tracker::default();
        t.plan(&[offer("甲", "h1")], NOW);
        t.created("甲", "r1", NOW);
        for (i, h) in ["x1", "x2", "x3", "x4"].iter().enumerate() {
            assert_eq!(t.plan(&[offer("甲", h)], NOW + 3000 * (i as u64 + 1)), vec![], "過渡畫面 {h}");
        }
        assert!(t.has_active(), "舊的那筆沒動");
        // 中間夾回原來的框：候選作廢，之後要重新數
        assert_eq!(t.plan(&[offer("甲", "h1")], NOW + 20000), vec![]);
        assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 23000), vec![]);
    }

    #[test]
    fn 換了一個框_穩定兩輪才撤舊建新() {
        let mut t = Tracker::default();
        t.plan(&[offer("甲", "h1")], NOW);
        t.created("甲", "r1", NOW);
        assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 3000), vec![], "第 1 輪：候選");
        assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 6000), vec![Action::Cancel { id: "r1".into() }, create("甲", "h2")], "第 2 輪：換定了");
    }

    #[test]
    fn 候選在過渡中改變就重數() {
        let mut t = Tracker::default();
        t.plan(&[offer("甲", "h1")], NOW);
        t.created("甲", "r1", NOW);
        assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 3000), vec![]);
        assert_eq!(t.plan(&[offer("甲", "h3")], NOW + 6000), vec![], "候選改了，從 1 重數");
        assert_eq!(t.plan(&[offer("甲", "h3")], NOW + 9000), vec![Action::Cancel { id: "r1".into() }, create("甲", "h3")]);
    }

    #[test]
    fn 過期了框還在就重發_最多六次() {
        let mut t = Tracker::default();
        let o = [offer("甲", "h1")];
        let mut now = NOW;
        for i in 0..MAX_SENDS {
            assert_eq!(t.plan(&o, now), vec![create("甲", "h1")], "第 {i} 次");
            t.created("甲", &format!("r{i}"), now);
            assert_eq!(t.plan(&o, now + REQ_TTL_MS - 1), vec![], "到期前不重發");
            now += REQ_TTL_MS;
        }
        assert_eq!(t.plan(&o, now), vec![], "六次之後不再發");
        assert!(!t.has_active());
        // 框結束後再出現同樣的內容，是新的一個框
        for i in 0..ABSENT_GRACE {
            assert_eq!(t.plan(&[], now + 1000 * u64::from(i)), vec![]);
        }
        assert_eq!(t.plan(&o, now + 5000), vec![create("甲", "h1")]);
    }

    #[test]
    fn 建立失敗隔一分鐘再試() {
        let mut t = Tracker::default();
        let o = [offer("甲", "h1")];
        t.plan(&o, NOW);
        t.create_failed("甲", NOW, "busy");
        assert_eq!(t.plan(&o, NOW + RETRY_MS - 1), vec![]);
        assert_eq!(t.plan(&o, NOW + RETRY_MS), vec![create("甲", "h1")]);
    }

    #[test]
    fn 決定只能拿一次_拿過後同一個框不再發() {
        let mut t = Tracker::default();
        let o = [offer("甲", "h1")];
        t.plan(&o, NOW);
        t.created("甲", "r1", NOW);
        assert_eq!(t.take("別的"), None);
        assert_eq!(t.take("r1"), Some(("甲".to_string(), "h1".to_string())));
        assert_eq!(t.take("r1"), None, "重放");
        assert_eq!(t.plan(&o, NOW + 3000), vec![], "框還沒消失也不再跳");
        assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 6000), vec![], "新內容要穩定才建");
        assert_eq!(t.plan(&[offer("甲", "h2")], NOW + 9000), vec![create("甲", "h2")]);
    }

    #[test]
    fn 兩扇視窗各算各的() {
        let mut t = Tracker::default();
        let o = [offer("甲", "h1"), offer("乙", "h1")];
        assert_eq!(t.plan(&o, NOW).len(), 2);
        t.created("甲", "r1", NOW);
        t.created("乙", "r2", NOW);
        assert_eq!(t.plan(&[offer("乙", "h1")], NOW + 3000), vec![]);
        assert_eq!(t.plan(&[offer("乙", "h1")], NOW + 6000), vec![]);
        assert_eq!(t.plan(&[offer("乙", "h1")], NOW + 9000), vec![Action::Cancel { id: "r1".into() }]);
    }
}

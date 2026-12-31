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

#[cfg(any(term_host, test))]
#[path = "perm_kept.rs"]
mod kept;

#[cfg(any(term_host, test))]
#[path = "perm_told.rs"]
pub(crate) mod told;

const REQ_TTL_MS: u64 = 600_000;
const MAX_SENDS: u32 = 6;
const RETRY_MS: u64 = 60_000;
pub const TICK_SECS: u64 = 3;
pub const TAKE_FALLBACK_SECS: u64 = 10;
pub const TAKE_QUIET_SECS: u64 = 30;
const ABSENT_GRACE: u32 = 3;
const RESTORE_GRACE: u32 = 20;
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
#[cfg(any(term_host, test))]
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
    Create { name: String, hash: String, quiet: bool },
    Cancel { id: String },
}

#[derive(Debug)]
struct Track {
    hash: String,
    id: Option<String>,
    sends: u32,
    quiet: bool,
    quiet_refused: bool,
    answered: bool,
    next_try_ms: u64,
    absent: u32,
    restored: bool,
    cand: Option<(String, u32)>,
    fail: Option<String>,
    read: Option<(String, u32)>,
}

impl Track {
    fn new(hash: &str) -> Self {
        Track { hash: hash.to_string(), id: None, sends: 0, quiet: false, quiet_refused: false, answered: false, next_try_ms: 0, absent: 0, restored: false, cand: None, fail: None, read: None }
    }
}

/// 每扇視窗的請求狀態。純邏輯，不碰網路
#[derive(Debug, Default)]
pub struct Tracker {
    tracks: HashMap<String, Track>,
    withdraw: Vec<String>,
    #[cfg(any(term_host, test))]
    pub(crate) login_keys: login_code_req::Keys,
    #[cfg(any(term_host, test))]
    pub(crate) told: told::Told,
}

impl Tracker {
    pub fn plan(&mut self, offers: &[(String, String)], now_ms: u64) -> Vec<Action> {
        let mut out: Vec<Action> = self.withdraw.drain(..).map(|id| Action::Cancel { id }).collect();
        let missing: Vec<String> = self.tracks.keys().filter(|k| !offers.iter().any(|(n, _)| n == *k)).cloned().collect();
        for name in missing {
            let Some(track) = self.tracks.get_mut(&name) else { continue };
            track.absent += 1;
            track.cand = None;
            if track.absent >= if track.restored { RESTORE_GRACE } else { ABSENT_GRACE } {
                if let Some(id) = self.tracks.remove(&name).and_then(|t| t.id) {
                    out.push(Action::Cancel { id });
                }
            }
        }
        for (name, hash) in offers {
            let track = self.tracks.entry(name.clone()).or_insert_with(|| Track::new(hash));
            track.absent = 0;
            track.restored = false;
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
            }
            let quiet = track.sends >= MAX_SENDS;
            if track.id.is_none() && !track.answered && !(quiet && track.quiet_refused) && now_ms >= track.next_try_ms {
                out.push(Action::Create { name: name.clone(), hash: hash.clone(), quiet });
            }
        }
        out
    }

    pub fn created(&mut self, name: &str, id: &str, now_ms: u64) {
        if let Some(t) = self.tracks.get_mut(name) {
            t.id = Some(id.to_string());
            t.quiet = false;
            t.sends += 1;
            t.next_try_ms = now_ms + REQ_TTL_MS;
            t.fail = None;
        }
    }

    pub fn asked(&mut self, slot: &str, id: &str, now_ms: u64, quiet_accepted: Option<bool>) {
        match quiet_accepted {
            Some(accepted) => self.created_quiet(slot, id, now_ms, accepted),
            None => self.created(slot, id, now_ms),
        }
    }

    pub fn created_quiet(&mut self, slot: &str, id: &str, now_ms: u64, accepted: bool) {
        self.created(slot, id, now_ms);
        if let Some(t) = self.tracks.get_mut(slot) {
            t.sends = MAX_SENDS;
            t.quiet = accepted;
            t.quiet_refused = !accepted;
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

    pub fn take(&mut self, id: &str) -> Option<(String, String)> {
        let (name, t) = self.tracks.iter_mut().find(|(_, t)| t.id.as_deref() == Some(id))?;
        t.id = None;
        t.answered = true;
        Some((name.clone(), t.hash.clone()))
    }

    pub fn retry(&mut self, slot: &str) {
        if let Some(t) = self.tracks.get_mut(slot) {
            t.answered = false;
            t.sends = MAX_SENDS;
            t.next_try_ms = 0;
        }
    }

    pub fn reopen(&mut self, slot: &str) {
        if let Some(t) = self.tracks.get_mut(slot) {
            t.answered = false;
            t.sends = 0;
            t.next_try_ms = 0;
        }
    }

    pub fn has_active(&self) -> bool {
        self.tracks.values().any(|t| t.id.is_some())
    }

    pub fn take_every_secs(&self) -> u64 {
        if self.tracks.values().any(|t| t.id.is_some() && !t.quiet) { TAKE_FALLBACK_SECS } else { TAKE_QUIET_SECS }
    }

    #[cfg(any(term_host, test))]
    pub(crate) fn waiting(&self) -> bool {
        self.has_active() || !self.told.unsent().is_empty()
    }

    #[cfg(any(term_host, test))]
    pub(crate) fn drop_stale_keys(&mut self) {
        let live: Vec<String> = self.tracks.values().filter_map(|t| t.id.clone()).collect();
        self.login_keys.keep_only(&live);
    }
}

pub fn mark_quiet(body: &mut serde_json::Value, quiet: bool) {
    if quiet {
        body["quiet"] = serde_json::Value::Bool(true);
    }
}

pub fn should_take(has_active: bool, secs_since_last_take: u64, every_secs: u64, woken: bool) -> bool {
    has_active && (woken || secs_since_last_take >= every_secs)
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
    if !o.options_typed.is_empty() {
        body["options_typed"] = o.options_typed.iter().map(|x| json!({ "n": x.n, "label": x.label })).collect();
    }
    if !o.tells_after.is_empty() {
        body["tells_after"] = json!(o.tells_after);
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
    use super::told::Told;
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

    async fn tell(relay: &Relay, told: &mut Told, id: &str) -> bool {
        let reply = relay.api("perm_req_result", told.body(id)).await;
        told.answered(id, reply)
    }

    pub(super) async fn result(relay: &Relay, data_dir: &Path, told: &mut Told, id: &str, status: &str, hash: &str, detail: &str) {
        told.keep(id, status, detail, crate::auth::now_ms());
        tell(relay, told, id).await;
        crate::term_remote::log_event(data_dir, &format!("perm_{status}"), id, hash, 0, &term::mismatch_detail(hash, detail));
    }

    async fn execute_taken(relay: &Relay, terms: &Arc<LiveTerms>, data_dir: &Path, tracker: &mut Tracker, row: &Value, asked: std::time::Duration) {
        let Some(id) = row.get("id").and_then(Value::as_str) else { return };
        if tracker.told.has(id) {
            tell(relay, &mut tracker.told, id).await;
            return;
        }
        let secret = tracker.login_keys.remove(id);
        let taken = tracker.take(id);
        if let Some((slot, hash)) = taken.as_ref().filter(|_| crate::handed::unsure(row, asked)) {
            result(relay, data_dir, &mut tracker.told, id, "failed", hash, crate::handed::UNSURE).await;
            tracker.retry(slot);
            return;
        }
        if secret.is_some() || login_code_req::is_login_code(row) {
            let window = taken.as_ref().map(|(name, _)| name.clone());
            if login_code_req::finish(relay, terms, data_dir, &mut tracker.told, id, secret, taken, row).await.reopen() {
                if let Some(name) = window {
                    tracker.reopen(&name);
                }
            }
            return;
        }
        let Some((key, tracked)) = taken else {
            result(relay, data_dir, &mut tracker.told, id, "failed", "-", GONE_TEXT).await;
            return;
        };
        let slot = key.clone();
        let plan = plan_taken(&key, &tracked, row, &|n| crate::launch::window_launch::lookup(n));
        match plan {
            Err(why) => result(relay, data_dir, &mut tracker.told, id, "failed", &tracked, why).await,
            Ok(Taken::Window { name, hash, n }) => match term::askable_window_notices().into_iter().find(|w| window_key(&w.name) == window_key(&name)) {
                None => result(relay, data_dir, &mut tracker.told, id, "failed", &hash, GONE_TEXT).await,
                Some(notice) => match answer_window(terms, notice, &hash, n).await {
                    Ok(()) => result(relay, data_dir, &mut tracker.told, id, "done", &hash, "").await,
                    Err(e) => {
                        result(relay, data_dir, &mut tracker.told, id, "failed", &hash, &e).await;
                        tracker.retry(&slot);
                    }
                },
            },
            Ok(Taken::Partner { partner, hash, n }) => {
                let (terms, hash2, who) = (terms.clone(), hash.clone(), partner.to_string());
                let sent = tokio::task::spawn_blocking(move || term::partner_phone_answer(&terms, &partner, &hash2, n)).await.unwrap_or_else(|e| Err(e.to_string()));
                match sent {
                    Ok(code) => result(relay, data_dir, &mut tracker.told, id, "done", &hash, if note_answer(relay, &who, code).await { "noted" } else { "" }).await,
                    Err(e) => {
                        result(relay, data_dir, &mut tracker.told, id, "failed", &hash, &e).await;
                        tracker.retry(&slot);
                    }
                }
            }
        }
    }

    pub async fn take_step(relay: &Relay, terms: &Arc<LiveTerms>, data_dir: &Path, tracker: &mut Tracker) -> bool {
        for id in tracker.told.unsent() {
            if !tell(relay, &mut tracker.told, &id).await {
                break;
            }
        }
        let asked = crate::handed::asking();
        let Ok(v) = relay.api("perm_req_take", Some(json!({ "again": true }))).await else { return false };
        for row in v.get("requests").and_then(Value::as_array).cloned().unwrap_or_default() {
            execute_taken(relay, terms, data_dir, tracker, &row, asked).await;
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
        let (mut kept, mut tracker) = kept::Kept::load(&data_dir);
        let tick_every = std::time::Duration::from_secs(TICK_SECS);
        let mut ticker = tokio::time::interval_at(tokio::time::Instant::now() + tick_every, tick_every);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut last_take = tokio::time::Instant::now();
        let mut polls = relay.link.polls.watch();
        loop {
            tokio::select! {
                _ = ticker.tick() => {
                    if signed_in() {
                        let take_due = should_take(true, last_take.elapsed().as_secs(), polls.every(crate::poll_pace::Poll::Command, std::time::Duration::from_secs(tracker.take_every_secs())).as_secs(), false);
                        if tick(relay.as_ref(), &terms, &data_dir, &mut tracker, current_offers(&terms).await, take_due).await {
                            last_take = tokio::time::Instant::now();
                        }
                        kept.save(&tracker);
                    } else {
                        publish_asked(Vec::new());
                    }
                }
                why = async { tokio::select! { _ = wake.notified() => "門鈴叫醒", _ = polls.refill() => "保底回到原節奏" } } => {
                    if signed_in() && should_take(tracker.waiting(), last_take.elapsed().as_secs(), tracker.take_every_secs(), true) {
                        elog!("權限框：{why}，立刻領取手機的決定");
                        if take_step(relay.as_ref(), &terms, &data_dir, &mut tracker).await {
                            last_take = tokio::time::Instant::now();
                        } else {
                            elog!("權限框：領取手機的決定失敗，等保底再試");
                        }
                        kept.save(&tracker);
                    }
                }
            }
        }
    }

    pub async fn tick(relay: &Relay, terms: &Arc<LiveTerms>, data_dir: &Path, tracker: &mut Tracker, entries: Vec<Entry>, take_due: bool) -> bool {
        let keys: Vec<(String, String)> = entries.iter().map(|e| (e.key(), e.offer.hash.clone())).collect();
        let now = crate::auth::now_ms();
        for action in tracker.plan(&keys, now) {
            match action {
                Action::Cancel { id } => result(relay, data_dir, &mut tracker.told, &id, "cancelled", "-", "提示已經不在了").await,
                Action::Create { name, hash, quiet } => {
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
                    mark_quiet(&mut body, quiet);
                    let sent = send_create(body, partner_id, |b| relay.api("perm_req_create", Some(b))).await;
                    match sent.as_ref().ok().and_then(|v| v.get("id").and_then(Value::as_str).map(str::to_string)) {
                        Some(id) => {
                            let accepted = sent.as_ref().is_ok_and(|v| v.get("quiet") == Some(&Value::Bool(true)));
                            tracker.asked(&name, &id, now, quiet.then_some(accepted));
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
        reading::send(relay, tracker, &entries, |e| reading::of(data_dir, e)).await;
        let taken = take_due && tracker.waiting() && take_step(relay, terms, data_dir, tracker).await;
        tracker.drop_stale_keys();
        publish_asked(tracker.asked_keys());
        taken
    }

}

#[cfg(term_host)]
pub use live::run_poller;
#[cfg(feature = "gui")]
pub use live::{answer_window, current_window_offers};

#[cfg(term_host)]
#[path = "perm_reading.rs"]
mod reading;

#[cfg(all(test, term_host))]
#[path = "perm_reading_8930_tests.rs"]
mod reading_8930_tests;

#[cfg(test)]
#[path = "perm_ask_tests.rs"]
pub(crate) mod ask_tests;

#[cfg(test)]
#[path = "perm_login_code_tests.rs"]
mod login_code_tests;

#[cfg(test)]
#[path = "perm_remote_tests.rs"]
mod tests;

#[cfg(all(test, term_host))]
#[path = "perm_take_again_8683_tests.rs"]
mod take_again_8683_tests;

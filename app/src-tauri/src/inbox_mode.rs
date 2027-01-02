//! 收件匣模式（`asn-bridge run --inbox`）：給 Linux 上 `claude -p` 這類「自己會呼叫 asn-cli」的代理收信用。
//! 行為：
//! - 不啟動 claude worker、不需要 Aegis；收信（Realtime 門鈴＋每 2 分鐘補拉）。
//! - 每封信「先 append 到 `<資料夾>/inbox.jsonl` 並 fsync，成功才 ack」；寫失敗就不 ack，信留在收發室信箱，下一輪再試。
//! - 以信件 id 去重；重啟時從 `inbox.jsonl` 重建（所以 ack 失敗、重啟後再收到同一封，不會重複寫入，只會補 ack）。
//! - 回信由代理自己呼叫 `asn-cli send`，橋不自動回。已處理的信記在 `done.jsonl`（`asn-cli inbox --done`）。
//! - 每 60 秒回報名單：收件匣視窗（`ASN_INBOX_NAME`，預設節點代號）加上本機執行中的 Claude 視窗
//!   （讀 `~/.claude/sessions`，Linux 以 `/proc` 驗證 pid 仍活著），欄位與電腦版名單相同（name／status／cwd_label／engine）。
//! 本檔不使用 tauri，無視窗版也編得進去。

use crate::bridge::core::{BridgeLog, InboxSelf};
use crate::bridge::roster::{self, Window};
use crate::poll_pace::{Poll, PollWatch};
use crate::ledger_rooms::Stand;
use crate::private_fs::append_line_durable;
use crate::relay::Relay;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::time::Instant;
use tokio::sync::Notify;

pub(crate) mod host_state;

pub const INBOX_FILE: &str = "inbox.jsonl";
pub const DONE_FILE: &str = "done.jsonl";

pub fn inbox_dir(home: &Path) -> PathBuf {
    home.join("inbox")
}


pub fn read_jsonl(path: &Path) -> Vec<Value> {
    let Ok(raw) = std::fs::read(path) else { return vec![] };
    String::from_utf8_lossy(&raw).lines().filter_map(|l| serde_json::from_str::<Value>(l.trim()).ok()).collect()
}

pub(crate) fn add_missing(from: &Path, to: &Path) -> std::io::Result<usize> {
    let id_of = |v: &Value| v["id"].as_str().map(String::from);
    let mut added = 0;
    for file in [INBOX_FILE, DONE_FILE] {
        let mut known: HashSet<String> = read_jsonl(&to.join(file)).iter().filter_map(id_of).collect();
        for row in read_jsonl(&from.join(file)) {
            if id_of(&row).is_some_and(|id| known.insert(id)) {
                append_line_durable(&to.join(file), &row.to_string())?;
                added += 1;
            }
        }
    }
    Ok(added)
}

pub fn ensure_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    crate::private_fs::restrict_dir(dir);
    Ok(())
}

/// 收件匣存放處：記住看過的信件 id（重啟由檔案重建）
pub struct InboxStore {
    dir: PathBuf,
    seen: HashSet<String>,
    book: Option<book::Book>,
}

impl InboxStore {
    pub fn open(dir: &Path) -> std::io::Result<InboxStore> {
        ensure_dir(dir)?;
        let seen = read_jsonl(&dir.join(INBOX_FILE)).iter().filter_map(|m| m.get("id").and_then(Value::as_str).map(String::from)).collect();
        Ok(InboxStore { dir: dir.to_path_buf(), seen, book: None })
    }
    pub fn inbox_file(&self) -> PathBuf {
        self.dir.join(INBOX_FILE)
    }
    pub fn has(&self, id: &str) -> bool {
        self.seen.contains(id)
    }
    pub fn len(&self) -> usize {
        self.seen.len()
    }
    /// 寫入一封（fsync 後才記進 seen）。失敗回錯誤，呼叫端不可 ack
    pub fn append(&mut self, id: &str, record: &Value) -> std::io::Result<()> {
        append_line_durable(&self.inbox_file(), &record.to_string())?;
        self.seen.insert(id.to_string());
        Ok(())
    }
}

/// 存進 inbox.jsonl 的一筆（附件只存編號、檔名、型別、大小、尺寸，不存縮圖）
pub fn record_of(m: &Value, received_at: &str) -> Value {
    let get = |k: &str| m.get(k).cloned().unwrap_or(Value::Null);
    let mut r = json!({
        "id": get("id"), "trust": get("trust"), "from_node": get("from_node"), "from_agent": get("from_agent"), "to_agent": get("to_agent"),
        "reply_to": get("reply_to"), "created_at": get("created_at"),
        "expects_reply": m.get("expects_reply").filter(|v| v.is_boolean()).cloned().unwrap_or(Value::Null),
        "body": get("body"), "received_at": received_at,
    });
    for k in ["sender_display", "sender_device", "sender_engine"] {
        if let Some(s) = m.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()) {
            r[k] = json!(s);
        }
    }
    if let Some((room, seq)) = m["room"].as_str().filter(|r| !r.is_empty()).zip(m["seq"].as_u64()) {
        r["room"] = json!(room);
        r["seq"] = json!(seq);
    }
    if m.get("voice").and_then(Value::as_bool) == Some(true) {
        r["voice"] = json!(true);
    }
    let atts = crate::bridge::attach::normalize(m.get("attachments"));
    if !atts.is_empty() {
        r["attachments"] = Value::Array(
            atts.iter()
                .map(|a| {
                    let mut o = json!({ "id": a.id, "kind": a.kind, "name": a.name, "mime": a.mime });
                    if let Some(b) = a.bytes {
                        o["bytes"] = json!(b);
                    }
                    if let Some(w) = a.width {
                        o["width"] = json!(w);
                    }
                    if let Some(h) = a.height {
                        o["height"] = json!(h);
                    }
                    if a.expired {
                        o["expired"] = json!(true);
                    }
                    o
                })
                .collect(),
        );
    }
    r
}


pub trait MailApi: Send + Sync + 'static {
    fn call(&self, action: &str, body: Option<Value>) -> impl Future<Output = Result<Value, String>> + Send;
    fn polls(&self) -> PollWatch {
        PollWatch::still()
    }
}

impl MailApi for Relay {
    fn call(&self, action: &str, body: Option<Value>) -> impl Future<Output = Result<Value, String>> + Send {
        self.api(action, body)
    }
    fn polls(&self) -> PollWatch {
        self.link.polls.watch()
    }
}

pub async fn pull_once<A: MailApi>(api: &A, store: &mut InboxStore, now_iso: &(dyn Fn() -> String + Sync), log: &(dyn Fn(&str) + Sync)) -> Result<usize, String> {
    let v = api.call("inbox", None).await?;
    let mails = v.get("messages").and_then(Value::as_array).cloned().unwrap_or_default();
    let full = mails.len() >= INBOX_FULL;
    let (acked, unwritten) = settle(api, store, mails, now_iso, log).await?;
    store.note_full(full && acked + unwritten == 0, log);
    if unwritten > 0 {
        return Err(format!("{WRITE_FAILED}: {unwritten} mail(s) not written"));
    }
    Ok(acked)
}

const MARKS_MS: u64 = 2_000;
const INBOX_FULL: usize = 50;
pub(crate) const WRITE_FAILED: &str = "inbox write failed";

async fn settle<A: MailApi>(api: &A, store: &mut InboxStore, mails: Vec<Value>, now_iso: &(dyn Fn() -> String + Sync), log: &(dyn Fn(&str) + Sync)) -> Result<(usize, usize), String> {
    let mut ack_ids: Vec<String> = vec![];
    let mut unwritten = 0;
    for m in mails {
        let Some(id) = m.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from) else { continue };
        if store.booked(&m) {
            continue;
        }
        if !store.has(&id) {
            match store.elsewhere(&id).await {
                Some(Stand::Held) => continue,
                Some(Stand::Open) if store.book_expected() => continue,
                Some(Stand::Over) => {
                    ack_ids.push(id);
                    continue;
                }
                _ => {}
            }
            if let Err(e) = store.append(&id, &record_of(&m, &now_iso())) {
                log(&format!("{WRITE_FAILED} id={id}: {e} (not acked; will retry)"));
                unwritten += 1;
                continue;
            }
            log(&format!(
                "mail stored id={id} from={}/{} expects_reply={}",
                crate::bridge::mail::head_name(m.get("from_node").and_then(Value::as_str).unwrap_or("")),
                crate::bridge::mail::head_name(m.get("from_agent").and_then(Value::as_str).unwrap_or("")),
                m.get("expects_reply").and_then(Value::as_bool).map(|b| b.to_string()).unwrap_or_else(|| "?".into())
            ));
        }
        ack_ids.push(id);
    }
    for chunk in ack_ids.chunks(100) {
        api.call("ack", Some(json!({ "ids": chunk }))).await?;
    }
    Ok((ack_ids.len(), unwritten))
}

pub fn roster_windows(name: &str, engine: &str, sessions_dir: impl Into<crate::claude_dirs::Dirs>, status_dir: &Path, alive: impl Fn(u32) -> bool, now_ms: u64, presence: Option<presence::Presence>, said: &report::Report) -> Vec<Window> {
    let mut list: Vec<Window> = roster::read_local_with(sessions_dir, status_dir, |p, _| alive(p), 0, name, now_ms).unwrap_or_default();
    let mut me = Window::claude(name, Some("idle".into()), "", 0, now_ms, None);
    if let Some(pr) = presence {
        me.status = Some(pr.status);
        me.detail = pr.detail;
    }
    if let Some(limit) = said.limit_now(now_ms) {
        me.status = Some(if limit.login { "login-required" } else { "quota" }.into());
        me.detail = Some(report::limit_text(limit));
    }
    me.model = said.model.clone();
    me.cwd = said.cwd.clone().unwrap_or_default();
    (me.context_used, me.context_limit, me.context_pct) = (said.context_used, said.context_limit, said.context_pct());
    me.engine = engine.to_string();
    list.insert(0, me);
    list
}

pub fn roster_body_of(windows: &[Window]) -> Value {
    roster::roster_body(windows, None, Value::Null)
}

// ---- 執行 ---------------------------------------------------------------------------------------

pub struct InboxCfg {
    /// 收件匣視窗名（`ASN_INBOX_NAME`，預設節點代號）
    pub name: String,
    /// 名單上的引擎名（`ASN_INBOX_ENGINE`，預設 inbox，不代表有登入 Claude）
    pub engine: String,
    pub dir: PathBuf,
    pub sessions_dir: crate::claude_dirs::Dirs,
    pub inflow: Arc<link::Inflow>,
    pub status_dir: PathBuf,
    pub ledger_home: PathBuf,
    pub poll_ms: u64,
    pub roster_ms: u64,
    pub backoff_ms: Vec<u64>,
    pub roster_403_retry_ms: u64,
    pub legacy_env: fn() -> Vec<String>,
    pub scan: fn(&[u32]) -> Vec<crate::bridge::procscan::ProcAgent>,
    pub ops: Option<Arc<ops::Hands>>,
}

impl InboxCfg {
    pub fn from_env(node: &str, relay_home: &Path, base: &crate::bridge::core::Config) -> InboxCfg {
        let name = crate::envc::get("ASN_INBOX_NAME").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| node.to_string());
        let engine = crate::envc::get("ASN_INBOX_ENGINE").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| "inbox".into());
        let dir = inbox_dir(&crate::person::Person::of(relay_home, node).home_of("inbox"));
        InboxCfg {
            name,
            engine,
            dir,
            sessions_dir: base.sessions_dir.clone(),
            status_dir: base.status_dir.clone(),
            ledger_home: base.ledger_home.clone(),
            inflow: Default::default(),
            poll_ms: base.poll_ms,
            roster_ms: base.roster_ms,
            backoff_ms: base.pull_backoff_ms.clone(),
            roster_403_retry_ms: 3_600_000,
            legacy_env: crate::envc::used_legacy,
            scan: crate::bridge::procscan::scan_system_excluding,
            ops: None,
        }
    }
}

use crate::heartbeat::now_ms;

async fn roster_once<A: MailApi>(api: &A, cfg: &InboxCfg, blocked_until: &mut Option<Instant>, warned: &mut bool, own: &mut InboxSelf, log: &(dyn Fn(&str) + Sync)) {
    if blocked_until.is_some_and(|t| Instant::now() < t) {
        return;
    }
    let (name, engine, sd, st, dir, home) = (cfg.name.clone(), cfg.engine.clone(), cfg.sessions_dir.clone(), cfg.status_dir.clone(), cfg.dir.clone(), cfg.ledger_home.clone());
    let (windows, registered, usage, unread, hold) = tokio::task::spawn_blocking(move || {
        let alive = |p| crate::heartbeat::pid_alive(p) && crate::launch::live_process::real_is_claude(p);
        let all = roster::read_sessions_with(&sd, |p, _| alive(p), 0, "").unwrap_or_default();
        let now = now_ms();
        let (said, unread) = report::read(&dir).map_or_else(|e| (Default::default(), Some(e)), |r| (r, None));
        let hold = limit_notice::hold(&engine, &said, &dir, &home, now);
        (roster_windows(&name, &engine, &sd, &st, alive, now, presence::read(&dir, now), &said), crate::bridge::procscan::registered_pids(&all), said.usage_row(now), unread, hold)
    })
    .await
    .unwrap_or_default();
    own.unread(unread, log);
    let scan = cfg.scan;
    let procs = tokio::task::spawn_blocking(move || scan(&registered)).await.unwrap_or_default();
    let mut body = crate::bridge::roster::assemble_roster_body(crate::bridge::roster::RosterBodyParts {
        windows: &windows,
        asn_window: None,
        launcher: Value::Null,
        procs: &procs,
        active: None,
        legacy_env: (cfg.legacy_env)(),
        remote: Some((false, false)),
        meta: Some(crate::bridge::roster::UploadMeta { platform: crate::relay::platform_name(), launch_closed_reason: Some(crate::bridge::launcher::CLOSED_INBOX_MODE) }),
    });
    if let Some(was) = own.name_before() {
        body["agents"][0]["renamed_from"] = json!(was);
    }
    let hold = own.hold_due(hold);
    for (key, value) in hold.as_ref().and_then(Value::as_object).into_iter().flatten() {
        body[key] = value.clone();
    }
    match api.call("roster", Some(body)).await {
        Ok(_) => {
            own.hold_told(hold);
            own.name_told();
            if *warned {
                log("roster ok again");
            }
            *warned = false;
            let mut listed = windows;
            own.sync(api, &mut listed, usage, now_ms(), log).await;
        }
        Err(e) => {
            if e.contains("403") {
                *blocked_until = Some(Instant::now() + Duration::from_millis(cfg.roster_403_retry_ms));
                if !*warned {
                    log("roster forbidden (403): 這個節點沒有 can_roster；不再轟炸，每小時才重試一次");
                }
            } else if !*warned {
                log(&format!("roster post failed: {e} (will keep trying quietly)"));
            }
            *warned = true;
        }
    }
}

#[derive(Default)]
struct Retry {
    step: usize,
    at: Option<Instant>,
}

impl Retry {
    fn settle(&mut self, what: &str, why: &str, done: Result<usize, String>, backoff_ms: &[u64], log: &(dyn Fn(&str) + Sync)) {
        let Err(e) = done else {
            *self = Retry::default();
            return;
        };
        let wait = backoff_ms.get(self.step).or(backoff_ms.last()).copied().unwrap_or(5_000);
        log(&format!("{what} failed ({why}): {e}; retry in {wait}ms"));
        self.at = Some(Instant::now() + Duration::from_millis(wait));
        self.step += 1;
    }

    fn due(&self) -> bool {
        self.at.is_some_and(|t| Instant::now() >= t)
    }
}

pub async fn run_loop<A: MailApi>(api: Arc<A>, mut store: InboxStore, mut cfg: InboxCfg, log: Arc<BridgeLog>, wake: Arc<Notify>, shutdown: Arc<Notify>) {
    let lg = |m: &str| log.line(m);
    let iso = || crate::cli::iso(now_ms());
    let every = |ms: u64| {
        let mut i = tokio::time::interval(Duration::from_millis(ms.max(10)));
        i.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        i
    };
    let mut host = host_state::HostState::begin(&cfg.dir);
    let (mut roster_t, mut limit_t, mut tick) = (every(cfg.roster_ms), every(cfg.roster_ms), every(250));
    roster_t.tick().await;
    tick.tick().await;
    let (mut blocked, mut warned) = (None, false);
    let mut own = InboxSelf::new(&cfg.dir);
    let mut read = rooms::Read::load(&cfg.dir, &lg);
    store.keep_book(&cfg.ledger_home);
    let mut marks = every(MARKS_MS);
    let mut told = limit_notice::Told::default();
    let (mut mail_retry, mut room_retry) = (Retry::default(), Retry::default());
    let (mut pulled, mut asked);
    macro_rules! mail {
        ($why:expr) => {
            let mail = pull_once(&*api, &mut store, &iso, &lg).await;
            host.note(&cfg.dir, now_ms(), &mail);
            store.wipe_book_if_removed(&mail, &lg).await;
            mail_retry.settle("pull", $why, mail, &cfg.backoff_ms, &lg);
            pulled = Instant::now();
        };
    }
    macro_rules! room {
        ($why:expr) => {
            room_retry.settle("room pull", $why, rooms::pull(&*api, &mut store, &mut read, &|at| own.who(at), now_ms(), &iso, &lg).await, &cfg.backoff_ms, &lg);
            asked = Instant::now();
        };
    }
    macro_rules! pull {
        ($why:expr) => {
            if store.book_expected() {
                room!($why);
                mail!($why);
            } else {
                mail!($why);
                room!($why);
            }
            limit_notice::tell(&*api, &cfg, &mut told, &lg).await;
        };
    }
    roster_once(&*api, &cfg, &mut blocked, &mut warned, &mut own, &lg).await;
    pull!("startup");
    macro_rules! ops {
        () => {
            if ops::take(&*api, &mut cfg, &mut own, &lg).await {
                roster_once(&*api, &cfg, &mut blocked, &mut warned, &mut own, &lg).await;
            }
        };
    }
    ops!();
    let poll_dur = Duration::from_millis(cfg.poll_ms.max(10));
    let mut polls = api.polls();
    loop {
        let (slow, rooms_at) = (polls.is_slow(), asked + poll_dur);
        tokio::select! {
            _ = wake.notified() => { pull!("bell"); }
            arrived = cfg.inflow.take() => {
                let (letters, mails): (Vec<Value>, Vec<Value>) = arrived.mails.into_iter().partition(|m| store.book_expected() && m["room"].is_string());
                if arrived.pull || !letters.is_empty() {
                    pull!("link");
                }
                if mail_retry.at.is_none() {
                    mail_retry.settle("pull", "link mail", link::land(&*api, &mut store, mails, &iso, &lg).await, &cfg.backoff_ms, &lg);
                }
            }
            _ = polls.due(Poll::Mail, poll_dur, pulled) => {
                pull!("poll");
                ops!();
            }
            _ = cfg.inflow.ops.notified() => ops!(),
            _ = tokio::time::sleep_until(rooms_at.into()), if slow => { room!("poll"); }
            _ = roster_t.tick() => roster_once(&*api, &cfg, &mut blocked, &mut warned, &mut own, &lg).await,
            _ = marks.tick() => store.report_marks(&*api, &lg).await,
            _ = limit_t.tick() => limit_notice::tell(&*api, &cfg, &mut told, &lg).await,
            _ = tick.tick() => {
                if mail_retry.due() {
                    mail!("retry");
                }
                if room_retry.due() {
                    room!("retry");
                }
                if cfg.ops.as_ref().is_some_and(|hands| hands.owed()) {
                    ops!();
                }
            }
            _ = shutdown.notified() => break,
        }
    }
}

pub fn spawn_bell(relay: Arc<Relay>, url: String, wake: Arc<Notify>, inflow: Arc<link::Inflow>, log: Arc<BridgeLog>) -> crate::rt::JoinHandle<()> {
    crate::rt::spawn(async move {
        let topic = crate::bell::await_topic(|| relay.api("whoami", None), |e| log.line(&format!("whoami failed: {e}"))).await;
        crate::bell::run(url, topic, move |ring| {
            inflow.bell(ring);
            if crate::bell::bridge_pull(ring) != crate::bell::BridgePull::None {
                wake.notify_one();
            }
        }).await;
    })
}

pub fn own_partner(dir: &Path) -> Option<crate::partner::id::PartnerId> {
    crate::partner::store::worker_partner(dir, crate::bridge::core::INBOX_WORKER_ID)
}

pub fn done_ids(dir: &Path) -> HashSet<String> {
    read_jsonl(&dir.join(DONE_FILE)).iter().filter_map(|d| d.get("id").and_then(Value::as_str).map(String::from)).collect()
}

/// 全部的信（依 id 去重，保留最先寫入的那筆）
pub fn all_mails(dir: &Path) -> Vec<Value> {
    let mut seen = HashSet::new();
    read_jsonl(&dir.join(INBOX_FILE)).into_iter().filter(|m| m.get("id").and_then(Value::as_str).map(|i| seen.insert(i.to_string())).unwrap_or(false)).collect()
}

fn matches_id(id: &str, want: &str) -> bool {
    id == want || (want.len() >= 8 && id.starts_with(want))
}

pub(crate) fn only_id<'a>(all: impl Iterator<Item = &'a str>, want: &str) -> Result<String, String> {
    let mut ids: Vec<&str> = all.filter(|id| matches_id(id, want)).collect();
    ids.sort_unstable();
    ids.dedup();
    if ids.len() != 1 {
        return Err(format!("{}：{want}", if ids.is_empty() { "找不到這封信" } else { "前綴不唯一" }));
    }
    Ok(ids[0].to_string())
}

pub fn mark_done(dir: &Path, want: &str, now_iso: &str) -> Result<Option<String>, String> {
    let mails = all_mails(dir);
    let id = only_id(mails.iter().filter_map(|m| m["id"].as_str()), want)?;
    if done_ids(dir).contains(&id) {
        return Ok(None);
    }
    ensure_dir(dir).map_err(|e| e.to_string())?;
    append_line_durable(&dir.join(DONE_FILE), &json!({ "id": id, "done_at": now_iso }).to_string()).map_err(|e| e.to_string())?;
    Ok(Some(id))
}

pub(crate) mod book;

pub mod presence;

mod limit_notice;

pub mod ops;

pub mod report;

pub mod link;

pub mod once;

#[cfg(test)]
mod book_tests;

#[cfg(test)]
mod limit_notice_tests;

#[cfg(test)]
mod ops_tests;

#[cfg(test)]
mod report_tests;

#[cfg(test)]
mod link_tests;

#[cfg(test)]
mod once_tests;

pub mod rooms;

#[cfg(test)]
mod tests;

#[cfg(test)]
mod rooms_tests;

#[cfg(test)]
mod rooms_rename_8511_tests;

#[cfg(test)]
mod link_rooms_tests;

#[cfg(test)]
mod partner_tests;

#[cfg(test)]
mod host_state_tests;

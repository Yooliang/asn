//! 登入失效偵測與通知（設計：docs/design/LOGIN-EXPIRED-ALERT.md）。
//!
//! Claude 登入壞掉時，對話紀錄（`<家目錄>\.claude\projects\**\*.jsonl`）會多一筆合成的助理回覆，
//! 有結構化欄位 `isApiErrorMessage:true` 與 `error`，不必比對文字。本檔做這幾件事：
//! 1. 增量讀紀錄新增的行，轉成 [`Ev`]（只有「登入類錯誤」與「真的模型回覆」兩種，欄位只有種類與時間）；
//! 2. [`Watch`] 狀態機判定失效／恢復／該不該通知；**每個家目錄各一份**（[`Monitor`]），不同家目錄的錯誤與回覆不混算；
//! 3. [`notice`] 組通知的三個欄位（純函式），經 [`OwnerNotifier`] 交給後台動作 `acct_login_alert`，
//!    收件人與內文由後台決定，這裡不指定收件人。
//!
//! 隱私規定（asn真 審 #579）：讀紀錄只取 `type`／`isApiErrorMessage`／`error`／`model`／`usage` 是否存在／時間戳；
//! 訊息內容與 `text` 不反序列化（結構裡根本沒有那個欄位）、不留、不進通知、不進 log。
//! `Ev` 沒有任何字串欄位，所以不可能把內容帶出去。log 只寫固定句型與錯誤類別，不寫後台回應原文。
//!
//! 紅線：函式一律吃路徑與時間參數；只有 [`tick_real`] 會決定真實家目錄，測試不得呼叫它。
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::Mutex;

/// 兩筆登入錯誤要落在這個視窗內才算
pub const WINDOW_MS: i64 = 10 * 60_000;
/// 只看最近這麼久內新增的行：開機時不翻舊帳
pub const LOOKBACK_MS: i64 = 30 * 60_000;
/// 失效期間最多每隔這麼久再提醒一次
pub const REMIND_MS: i64 = 6 * 3_600_000;
/// 失效標記的壽命：最後一次登入錯誤之後這麼久都沒有新的錯誤，就當作已經不是失效中
/// （登入已修好但一直沒用 Claude 時，不會永遠顯示失效）
pub const FAIL_TTL_MS: i64 = 12 * 3_600_000;
/// 第一次看到一個檔案時最多讀它最後這麼多位元組
const TAIL_BYTES: u64 = 256 * 1024;
/// 算登入失效的錯誤種類；`rate_limit`（額度用完）與 `server_error`（暫時性）不算
pub const LOGIN_ERRORS: [&str; 2] = ["authentication_failed", "oauth_org_not_allowed"];
/// 登入檔名（只看修改時間，不讀內容）
const CRED_FILE: &str = ".credentials.json";

// ---------- 解析：只宣告要的欄位，其餘（含訊息內容）反序列化時直接丟掉 ----------
#[derive(Deserialize)]
struct Line {
    #[serde(rename = "type")]
    kind: Option<String>,
    timestamp: Option<String>,
    #[serde(rename = "isApiErrorMessage")]
    is_api_error: Option<bool>,
    error: Option<String>,
    message: Option<Msg>,
}
#[derive(Deserialize)]
struct Msg {
    model: Option<String>,
    usage: Option<serde::de::IgnoredAny>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// 登入類錯誤（`LOGIN_ERRORS` 之一）
    LoginError,
    /// 橋的收發室 worker 自己回報的登入失效（錯誤文字很明確）：一筆就算失效，不用湊兩筆——信都被扣住之後下一次試送在一小時後，湊不成兩筆，本人就收不到通知
    WorkerAuth,
    /// 真的模型回覆（`model` 不是 `<synthetic>`、有 usage）
    Reply,
}
/// 一筆事件：只有種類與時間（毫秒，UTC）。刻意不放任何字串。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ev {
    pub kind: Kind,
    pub ts: i64,
}

/// 解析一行；與判定無關的行（使用者訊息、工具結果、rate_limit…）回 None，壞行也回 None
pub fn parse_line(line: &str) -> Option<Ev> {
    // 先用字串快速篩掉絕大多數行；只是篩選，不留任何內容
    if !line.contains("isApiErrorMessage") && !line.contains("\"usage\"") {
        return None;
    }
    let l: Line = serde_json::from_str(line).ok()?;
    if l.kind.as_deref() != Some("assistant") {
        return None;
    }
    let ts = crate::usage::parse_ts_ms(l.timestamp.as_deref()?)?;
    if l.is_api_error == Some(true) {
        return l.error.as_deref().filter(|e| LOGIN_ERRORS.contains(e)).map(|_| Ev { kind: Kind::LoginError, ts });
    }
    let m = l.message?;
    let model = m.model?;
    if model.starts_with('<') || m.usage.is_none() {
        return None; // <synthetic> 等非真實呼叫
    }
    Some(Ev { kind: Kind::Reply, ts })
}

/// 無法辨識的錯誤代碼（缺值、含非英數底線字元、太長）一律記成這個
pub const UNKNOWN_CODE: &str = "（無法辨識）";
/// 錯誤代碼最長字數
const CODE_MAX: usize = 40;
/// 同一個代碼最多每隔這麼久記一行
pub const CODE_LOG_EVERY_MS: i64 = 3_600_000;
/// 同時追蹤的代碼種類上限（超過的併進「無法辨識」）
const CODE_KINDS_MAX: usize = 32;

/// 有 `isApiErrorMessage` 但不是登入類的行：回錯誤短代碼（只含英數與底線、有長度上限，不合格回 [`UNKNOWN_CODE`]）。
/// 只為了記錄，不參與任何登入判定；其他行回 None。不碰訊息內容。
pub fn other_error_code(line: &str) -> Option<String> {
    if !line.contains("isApiErrorMessage") {
        return None;
    }
    let l: Line = serde_json::from_str(line).ok()?;
    if l.kind.as_deref() != Some("assistant") || l.is_api_error != Some(true) {
        return None;
    }
    match l.error.as_deref() {
        Some(e) if LOGIN_ERRORS.contains(&e) => None,
        Some(e) if !e.is_empty() && e.chars().count() <= CODE_MAX && e.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') => Some(e.to_string()),
        _ => Some(UNKNOWN_CODE.to_string()),
    }
}

/// 非登入類錯誤代碼的記錄節流：同一個代碼每小時最多一行，行內帶距上次記錄累計的次數
#[derive(Default)]
pub struct CodeLog {
    seen: HashMap<String, (i64, u32)>, // 代碼 → (上次記錄的時間, 這之後累計次數)
}

impl CodeLog {
    /// 看到一個代碼；該記一行就回那一行（固定句型，只有代碼與次數）
    pub fn observe(&mut self, code: &str, now_ms: i64) -> Option<String> {
        let key = if self.seen.contains_key(code) || self.seen.len() < CODE_KINDS_MAX { code } else { UNKNOWN_CODE };
        let e = self.seen.entry(key.to_string()).or_insert((i64::MIN, 0));
        e.1 = e.1.saturating_add(1);
        if e.0 != i64::MIN && now_ms.saturating_sub(e.0) < CODE_LOG_EVERY_MS {
            return None;
        }
        let n = e.1;
        *e = (now_ms, 0);
        Some(format!("Claude 回報錯誤代碼 {key}（累計 {n} 次）"))
    }
}

// ---------- 增量讀檔 ----------
#[derive(Default)]
pub struct Tailer {
    files: HashMap<PathBuf, (u64, i64, u64)>, // 路徑 → (長度, mtime, 已讀到的位置)
    /// 這次讀到的非登入類錯誤代碼（只給記錄用，由 [`Monitor::tick`] 取走）
    other_codes: Vec<String>,
}

impl Tailer {
    /// 讀 roots 底下紀錄檔新增的行。第一次看到的檔案：太久沒動的只記位置不讀；最近動過的只讀最後一段。
    pub fn poll(&mut self, roots: &[PathBuf], now_ms: i64) -> Vec<Ev> {
        let mut out = vec![];
        let mut found = vec![];
        for r in roots {
            crate::usage::walk(&r.join("projects"), 0, &mut found);
        }
        for (path, md) in found {
            let (len, mt) = (md.len(), crate::usage::mtime_ms(&md));
            let prev = self.files.get(&path).copied();
            if let Some((l, m, _)) = prev {
                if l == len && m == mt {
                    continue;
                }
            }
            let mut offset = prev.map(|p| p.2).unwrap_or(0);
            let mut skip_partial = false;
            if prev.is_none() || len < offset {
                if mt < now_ms - LOOKBACK_MS {
                    self.files.insert(path, (len, mt, len)); // 舊檔：不翻舊帳
                    continue;
                }
                offset = len.saturating_sub(TAIL_BYTES);
                skip_partial = offset > 0;
            }
            let Ok(mut f) = std::fs::File::open(&path) else { continue };
            if f.seek(SeekFrom::Start(offset)).is_err() {
                continue;
            }
            let mut buf = Vec::new();
            if f.take(len.saturating_sub(offset)).read_to_end(&mut buf).is_err() {
                continue;
            }
            let end = buf.iter().rposition(|&b| b == b'\n').map(|i| i + 1).unwrap_or(0);
            let mut body = &buf[..end];
            if skip_partial {
                // 從檔案中間開始讀：第一個不完整的行丟掉
                body = body.iter().position(|&b| b == b'\n').map(|i| &body[i + 1..]).unwrap_or(&[]);
            }
            for raw in body.split(|&b| b == b'\n') {
                let Ok(text) = std::str::from_utf8(raw) else { continue };
                if let Some(ev) = parse_line(text) {
                    out.push(ev);
                } else if let Some(code) = other_error_code(text) {
                    self.other_codes.push(code);
                }
            }
            self.files.insert(path, (len, mt, offset + end as u64));
        }
        out
    }
}

// ---------- 判定 ----------
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AlertKind {
    /// 剛判定為失效
    First,
    /// 仍在失效中、距上次通知超過 6 小時
    Reminder,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Alert {
    pub kind: AlertKind,
    /// 最後一次登入錯誤的時間（毫秒，UTC）
    pub last_error_ms: i64,
    /// 這一輪失效的起點（第一筆算數的登入錯誤）；轉交逾時次數從這裡起算
    pub episode_start_ms: i64,
}

#[derive(Default)]
pub struct Watch {
    events: Vec<Ev>,
    failed: bool,
    last_notify_ms: Option<i64>,
    last_error_ms: i64,
    episode_start_ms: i64,
    /// 目前帳號的 email 與它開始使用的時間：這個時間之前的錯誤是舊帳號的，不算
    email: Option<String>,
    since_ms: i64,
}

impl Watch {
    /// 目前是否判定為登入失效（帳號回報的 `login_failed` 用這個）
    pub fn failed(&self) -> bool {
        self.failed
    }

    /// 告知目前使用的帳號。換了帳號（和上次記的不同）就清掉舊帳號的錯誤與失效狀態，
    /// 之後只認這一刻起的錯誤。email 讀不到（空字串）不當作換帳號。
    pub fn on_account(&mut self, email: &str, now_ms: i64) {
        let email = email.trim().to_lowercase();
        if email.is_empty() {
            return;
        }
        match &self.email {
            Some(old) if *old == email => {}
            Some(_) => {
                self.events.clear();
                self.failed = false;
                self.last_notify_ms = None;
                self.since_ms = now_ms;
                self.email = Some(email);
            }
            None => self.email = Some(email),
        }
    }

    /// 同 [`Watch::feed_with`]，不看登入檔
    pub fn feed(&mut self, evs: &[Ev], now_ms: i64) -> Option<Alert> {
        self.feed_with(evs, now_ms, None)
    }

    /// 餵進新事件並判定。只收最近 30 分鐘內、且在目前帳號開始使用之後的事件；
    /// 回傳要不要通知（失效期間只通知一次，每 6 小時最多再提醒一次）。
    /// `login_file_ms`：登入檔的修改時間（讀不到給 None）。失效之後登入檔被更新＝重新登入過，算恢復。
    pub fn feed_with(&mut self, evs: &[Ev], now_ms: i64, login_file_ms: Option<i64>) -> Option<Alert> {
        let floor = (now_ms - LOOKBACK_MS).max(self.since_ms);
        self.events.extend(evs.iter().copied().filter(|e| e.ts >= floor));
        self.events.retain(|e| e.ts >= floor);
        self.events.sort_by_key(|e| e.ts);
        let last_reply = self.events.iter().filter(|e| e.kind == Kind::Reply).map(|e| e.ts).max();
        // worker 回報的登入失效一筆當兩筆算（時間相同，相鄰兩筆距離 0，一定在視窗內）
        let errs: Vec<i64> = self.events.iter().filter(|e| matches!(e.kind, Kind::LoginError | Kind::WorkerAuth) && last_reply.is_none_or(|r| e.ts > r)).flat_map(|e| if e.kind == Kind::WorkerAuth { vec![e.ts, e.ts] } else { vec![e.ts] }).collect();
        if let Some(&t) = errs.last() {
            self.last_error_ms = t;
        }
        if self.failed {
            // 恢復：①失效之後看到真的模型回覆 ②失效之後登入檔被更新 ③很久沒有新的登入錯誤（標記過期）
            let replied = last_reply.is_some_and(|r| r >= self.last_error_ms);
            let relogin = login_file_ms.is_some_and(|m| m > self.last_error_ms);
            let stale = now_ms - self.last_error_ms >= FAIL_TTL_MS;
            if replied || relogin || stale {
                self.failed = false;
                self.last_notify_ms = None;
                if relogin || stale {
                    // 沒有真回覆當分界：把舊的錯誤整批作廢，免得下一輪又被它們湊成「失效」
                    self.events.clear();
                    self.since_ms = if relogin { login_file_ms.unwrap_or(now_ms) } else { now_ms };
                }
            } else if self.last_notify_ms.is_some_and(|t| now_ms - t >= REMIND_MS) {
                self.last_notify_ms = Some(now_ms);
                return Some(Alert { kind: AlertKind::Reminder, last_error_ms: self.last_error_ms, episode_start_ms: self.episode_start_ms });
            }
            return None;
        }
        // 10 分鐘內 2 筆以上（errs 已排除有真回覆之前的）：相鄰兩筆相距不超過視窗即成立
        if errs.windows(2).any(|w| w[1] - w[0] <= WINDOW_MS) {
            self.failed = true;
            self.last_notify_ms = Some(now_ms);
            self.episode_start_ms = errs[0];
            return Some(Alert { kind: AlertKind::First, last_error_ms: self.last_error_ms, episode_start_ms: self.episode_start_ms });
        }
        None
    }
}

// ---------- 轉交逾時次數（只作佐證，不參與判定） ----------
/// 橋每次因「收發室沒有完成轉交」寄出逾時通知時記一筆（同一個程序內的橋；見 bridge/core.rs）。只留最近 24 小時。
#[derive(Default)]
pub struct TimeoutLog(Mutex<Vec<i64>>);
impl TimeoutLog {
    pub fn record(&self, now_ms: i64) {
        let mut v = self.0.lock().unwrap_or_else(|e| e.into_inner());
        v.push(now_ms);
        v.retain(|&t| t >= now_ms - 24 * 3_600_000);
    }
    /// `since_ms` 起（含）記到的次數
    pub fn count_since(&self, since_ms: i64) -> u32 {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).iter().filter(|&&t| t >= since_ms).count() as u32
    }
}
static FORWARD_TIMEOUTS: TimeoutLog = TimeoutLog(Mutex::new(Vec::new()));
/// 橋寄出「轉交逾時」通知時呼叫
pub fn record_forward_timeout(now_ms: i64) {
    FORWARD_TIMEOUTS.record(now_ms);
}
/// 測試用：`since_ms` 起記到的逾時次數（驗額度扣住的信沒有被記成轉交逾時）
#[cfg(test)]
pub fn forward_timeouts_since(since_ms: i64) -> u32 {
    FORWARD_TIMEOUTS.count_since(since_ms)
}
/// 測試用：[lo_ms, hi_ms] 之間記到的逾時次數（測試平行跑，各測試用自己獨有的時間區段才不會互相污染）
#[cfg(test)]
pub fn forward_timeouts_between(lo_ms: i64, hi_ms: i64) -> u32 {
    FORWARD_TIMEOUTS.0.lock().unwrap_or_else(|e| e.into_inner()).iter().filter(|&&t| t >= lo_ms && t <= hi_ms).count() as u32
}

// ---------- 通知（純函式＋出口） ----------
/// 送給後台的三個欄位（後台依節點查擁有者與設備名、組內文；時間一律 UTC）。
/// 不送電腦主機名稱：通知裡的設備名只認後台記的名字（設備頁同一份，#1881）
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Notice {
    /// 最後一次登入錯誤的時間，UTC ISO 8601
    pub last_at: String,
    /// 目前帳號 email；讀不到或格式不像 email 就是 None
    pub email: Option<String>,
    /// 失效期間轉交逾時的次數（佐證用；後台上限 999）
    pub timeouts: u32,
}

impl Notice {
    /// 後台動作 `acct_login_alert` 的 body：只有三個欄位，沒有收件人、沒有設備名、沒有錯誤原文
    pub fn payload(&self) -> Value {
        json!({ "last_at": self.last_at, "email": self.email, "timeouts": self.timeouts })
    }
}

fn clean(s: &str, max: usize) -> String {
    s.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(max).collect()
}
/// 毫秒（UTC）轉 `YYYY-MM-DDTHH:MM:SS.000Z`
pub fn iso_utc(ms: i64) -> String {
    let (y, m, d) = crate::usage::civil_from_days(ms.div_euclid(86_400_000));
    let r = ms.rem_euclid(86_400_000);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.000Z", r / 3_600_000, r / 60_000 % 60, r / 1000 % 60)
}
/// 組通知：只放最後錯誤時間、帳號 email、轉交逾時次數
pub fn notice(last_error_ms: i64, email: &str, timeouts: u32) -> Notice {
    let email = clean(email, 100).to_lowercase();
    let email_ok = email.contains('@') && !email.contains(char::is_whitespace);
    Notice {
        last_at: iso_utc(last_error_ms),
        email: email_ok.then_some(email),
        timeouts: timeouts.min(999),
    }
}

/// 後台錯誤只記類別，不記回應原文
pub fn classify_error(e: &str) -> &'static str {
    for c in ["rate_limited", "not_claimed", "unknown_to_node", "bad_request"] {
        if e.contains(c) {
            return c;
        }
    }
    if e.contains("連線失敗") {
        "network"
    } else {
        "other"
    }
}

/// 寄給這台電腦擁有者本人的出口。失敗只回類別（[`classify_error`]）。
pub trait OwnerNotifier {
    fn notify_owner(&self, n: &Notice) -> Result<(), String>;
}
/// 真送出：呼叫後台動作 `acct_login_alert`（用節點金鑰，和其他帳號回報同一條連線）。
/// 一次只送一次，不重試；每節點每小時最多 3 封由後台限制。
pub struct RelayNotifier {
    pub relay: std::sync::Arc<crate::relay::Relay>,
}
impl OwnerNotifier for RelayNotifier {
    fn notify_owner(&self, n: &Notice) -> Result<(), String> {
        crate::rt::block_on(self.relay.api("acct_login_alert", Some(n.payload()))).map(|_| ()).map_err(|e| classify_error(&e).to_string())
    }
}

pub struct NoticeCtx {
    /// 目前帳號 email（讀不到給空字串）
    pub email: String,
}

/// 各家目錄各自的判定狀態：不同家目錄的錯誤、回覆、登入檔互不影響
#[derive(Default)]
pub struct Monitor {
    homes: HashMap<PathBuf, (Watch, Tailer)>,
    /// 橋的收發室 worker 自己遇到的登入錯誤（它不一定留對話紀錄）：下一輪輪詢時併進每個家目錄的事件，用完就清
    injected: Vec<Ev>,
    /// 非登入類錯誤代碼的節流（只影響記錄，不影響判定）
    code_log: CodeLog,
    /// 該寫進 ui.log 的錯誤代碼行（由 [`tick_real`] 取走）
    code_lines: Vec<String>,
}

impl Monitor {
    /// 一次輪詢：每個家目錄讀新行 → 判定 → 該通知就交給 notifier（同一輪最多送一封）。
    /// `timeouts_since`：給失效起點，回這段時間的轉交逾時次數。log 只收固定句型。回傳任何一個家目錄是否失效。
    pub fn tick(&mut self, roots: &[PathBuf], now_ms: i64, ctx: &NoticeCtx, timeouts_since: &dyn Fn(i64) -> u32, notifier: &dyn OwnerNotifier, mut log: impl FnMut(String)) -> bool {
        self.homes.retain(|p, _| roots.contains(p));
        let mut alert: Option<Alert> = None;
        let mut failed = false;
        for r in roots {
            let (w, t) = self.homes.entry(r.clone()).or_default();
            w.on_account(&ctx.email, now_ms);
            let mut evs = t.poll(std::slice::from_ref(r), now_ms);
            for code in std::mem::take(&mut t.other_codes) {
                self.code_lines.extend(self.code_log.observe(&code, now_ms));
            }
            evs.extend(self.injected.iter().copied());
            let cred = std::fs::metadata(r.join(CRED_FILE)).ok().map(|m| crate::usage::mtime_ms(&m));
            if let Some(a) = w.feed_with(&evs, now_ms, cred) {
                if alert.is_none_or(|x| x.kind == AlertKind::Reminder && a.kind == AlertKind::First) {
                    alert = Some(a);
                }
            }
            failed |= w.failed();
        }
        self.injected.clear();
        if let Some(a) = alert {
            let n = notice(a.last_error_ms, &ctx.email, timeouts_since(a.episode_start_ms));
            let which = if a.kind == AlertKind::First { "首次" } else { "提醒" };
            match notifier.notify_owner(&n) {
                Ok(()) => log(format!("登入失效通知已送出（{which}）")),
                Err(cat) => log(format!("登入失效通知未送出（{which}）：{cat}")),
            }
        }
        failed
    }
}

/// worker 回報的登入失效時間 → 判定用的事件（明確失效，一筆就算）
fn worker_events(times: Vec<i64>) -> Vec<Ev> {
    times.into_iter().map(|ts| Ev { kind: Kind::WorkerAuth, ts }).collect()
}

/// worker 恢復工作的時間 → 判定用的事件（等同一筆真的模型回覆）
fn worker_reply_events(times: Vec<i64>) -> Vec<Ev> {
    times.into_iter().map(|ts| Ev { kind: Kind::Reply, ts }).collect()
}

static STATE: Mutex<Option<Monitor>> = Mutex::new(None);
/// 橋的收發室 worker 報告它的 Claude 登入失效時記一筆（只有時間，沒有內容）；下一次 [`tick_real`] 併進判定，和對話紀錄裡的登入錯誤同等看待
static WORKER_ERRORS: Mutex<Vec<i64>> = Mutex::new(Vec::new());
/// 橋的收發室 worker 登入失效之後，試送成功（worker 真的在工作）時記一筆：下一次 [`tick_real`] 當作一筆真的模型回覆，解除失效狀態
static WORKER_REPLIES: Mutex<Vec<i64>> = Mutex::new(Vec::new());
pub fn record_worker_recovered(now_ms: i64) {
    let mut v = WORKER_REPLIES.lock().unwrap_or_else(|e| e.into_inner());
    v.push(now_ms);
    // 不依呼叫端傳來的時間清舊的（測試的假時間會互相清掉）：只限筆數；太舊的由判定那邊的回看範圍忽略
    if v.len() > 20 {
        let extra = v.len() - 20;
        v.drain(..extra);
    }
}
/// （給測試看）這個時間之後記了幾筆還沒被判定拿走的恢復
#[cfg(test)]
pub fn worker_recoveries_since(since_ms: i64) -> usize {
    WORKER_REPLIES.lock().unwrap_or_else(|e| e.into_inner()).iter().filter(|&&t| t >= since_ms).count()
}
/// Claude 登入檔（任一個真實設定資料夾）的修改時間比 `since_ms` 新＝這之後重新登入過（只看修改時間，不讀內容）
pub fn credentials_updated_since(since_ms: u64) -> bool {
    crate::usage::real_roots().iter().any(|r| std::fs::metadata(r.join(CRED_FILE)).ok().is_some_and(|m| crate::usage::mtime_ms(&m) > since_ms as i64))
}

/// （給測試看）這個時間之後記了幾筆還沒被判定拿走的 worker 登入錯誤
#[cfg(test)]
pub fn worker_errors_since(since_ms: i64) -> usize {
    WORKER_ERRORS.lock().unwrap_or_else(|e| e.into_inner()).iter().filter(|&&t| t >= since_ms).count()
}

pub fn record_worker_login_error(now_ms: i64) {
    let mut v = WORKER_ERRORS.lock().unwrap_or_else(|e| e.into_inner());
    v.push(now_ms);
    // 不依呼叫端傳來的時間清舊的（測試的假時間會互相清掉）：只限筆數；太舊的由判定那邊的回看範圍忽略
    if v.len() > 20 {
        let extra = v.len() - 20;
        v.drain(..extra);
    }
}
/// 真實家目錄版本（給帳號回報用）：回傳目前是否登入失效
pub fn tick_real(now_ms: i64, ctx: &NoticeCtx, notifier: &dyn OwnerNotifier) -> bool {
    let mut g = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let m = g.get_or_insert_with(Default::default);
    m.injected = worker_events(std::mem::take(&mut *WORKER_ERRORS.lock().unwrap_or_else(|e| e.into_inner())));
    m.injected.extend(worker_reply_events(std::mem::take(&mut *WORKER_REPLIES.lock().unwrap_or_else(|e| e.into_inner()))));
    let failed = m.tick(&crate::usage::real_roots(), now_ms, ctx, &|since| FORWARD_TIMEOUTS.count_since(since), notifier, |s| elog!("{s}"));
    note_verdict(failed, now_ms);
    for line in std::mem::take(&mut m.code_lines) {
        ui_note(&line, now_ms);
    }
    failed
}

/// 機器資料夾（ui.log 所在）；啟動時設定一次，沒設就只寫 stderr
static LOG_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
pub fn set_log_dir(dir: &std::path::Path) {
    let _ = LOG_DIR.set(dir.to_path_buf());
}
/// 記一行到 ui.log（沒設資料夾就只寫 stderr）
fn ui_note(line: &str, now_ms: i64) {
    match LOG_DIR.get() {
        Some(d) => {
            let _ = crate::ui_log::append(d, &[format!("{} info [ASN] {line}", crate::quota_core::iso_secs(now_ms))]);
        }
        None => elog!("{line}"),
    }
}

/// 最近一次判定的結果與時間（#1512 C）：只給「手機要求重新登入時，這台本機有沒有失效證據」用，不另外讀檔
static LAST_VERDICT: Mutex<Option<(bool, i64)>> = Mutex::new(None);
/// 判定結果多久內算數：帳號回報大約每分鐘一輪，超過就當不知道（不放行）
pub const VERDICT_FRESH_MS: i64 = 10 * 60_000;

fn note_verdict(failed: bool, now_ms: i64) {
    *LAST_VERDICT.lock().unwrap_or_else(|e| e.into_inner()) = Some((failed, now_ms));
}

/// 這台本機最近一次判定是登入失效，而且判定是新的（`VERDICT_FRESH_MS` 內）。沒判定過、太舊、或判定沒失效都回 false
pub fn failed_recently(now_ms: i64) -> bool {
    verdict_says_failed(*LAST_VERDICT.lock().unwrap_or_else(|e| e.into_inner()), now_ms)
}

fn verdict_says_failed(v: Option<(bool, i64)>, now_ms: i64) -> bool {
    matches!(v, Some((true, at)) if at <= now_ms && now_ms - at <= VERDICT_FRESH_MS)
}

#[cfg(test)]
mod tests;

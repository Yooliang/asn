//! 自動發佈系統告警的代寄（#2440）。
//!
//! 發版機器上的自動發佈常駐程式與巡檢出事時，只把事情寫進告警檔（`alert.json`，格式見 release/auto_publish.mjs）。
//! 這裡每隔一段時間讀那個檔，把「還沒恢復、還沒通知過」的告警用節點金鑰呼叫後台 `system_alert` 動作，寫進設定好的群組。
//! 句子、前綴、設備名、時間、限流都由後台決定，這裡只給群組、種類代碼，以及訊號、程式、短細節。
//!
//! 規則：
//! - 沒設群組（`bridge.json` 的 `sys_alert_room` 空白或格式不對）就完全不讀告警檔、不寄、不記 log（這台沒打算用）。
//! - 只讀告警檔裡的 `status`、`firstAt`、`reason`（物件的鍵當類別）。`reason` 只用來認停機訊號，不當去重依據；`message`、`ref`、`refs` 不讀、不寄、不進 log。
//! - 告警檔的類別（連字號）轉後台代碼（底線）只走 [`CODE_TABLE`] 這張固定的 12 列對照表，不在表上的不寄、只記 log（不記原文）。
//! - 一件事＝類別＋`firstAt`（告警檔在原因變了或恢復後再發生時會換新的 `firstAt`）；同一件事只寄一則，狀態存工作資料夾的 `sys-alert-sent.json`（走 `settings::atomic::write`），
//!   重開 ASN 不重寄。已恢復的告警不補寄，只寫 log（登記表只有問題句，把已經好了的事貼出去，群組會以為它現在是壞的）。
//! - 失敗：暫時性（連線、5xx、404、408、425）照 1 分、5 分、15 分、1 小時退避，之後每小時一次，從第一次嘗試起超過 24 小時放棄；
//!   429 等到下一個整點；403、unknown_code、bad_* 這類不重試。放棄與不重試的都記 log 並讓主畫面橫幅出現。
//!   本機另外限速：任何一小時最多送 6 則。
use super::*;
use crate::bridge::roster_health::SysAlertHealth;
use crate::key_tables::{AlertKeyMap, AlertKeySet};
use std::path::Path;

/// 告警檔的類別 → 後台登記的種類代碼。固定 12 列，**不用字串取代**：不在表上的一律不寄。
/// 要和 `docs/通知種類.md` 表三、`release/auto_publish.mjs` 的 `ALERT_CAUSES` 逐項相同（守門測試比對）
pub const CODE_TABLE: [(&str, &str); 12] = [
    ("post-failed", "post_failed"),
    ("already-running", "already_running"),
    ("bad-state", "bad_state"),
    ("gh-failed", "gh_failed"),
    ("prep-failed", "prep_failed"),
    ("pending-bad", "pending_bad"),
    ("pending-write-failed", "pending_write_failed"),
    ("daemon-stopped", "daemon_stopped"),
    ("daemon-dead", "daemon_dead"),
    ("daemon-start-failed", "daemon_start_failed"),
    ("daemon-startup-failed", "daemon_startup_failed"),
    ("patrol-failed", "patrol_failed"),
];

/// 告警來源的程式檔名（電腦版自己填，不讀檔）
pub const PROGRAM: &str = "auto_publish.mjs";
/// `daemon_stopped` 才帶的訊號，值只能是這四個（見 release/auto_publish_alive.mjs）
const SIGNALS: [&str; 4] = ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"];
/// 去重狀態檔（橋工作資料夾）
pub const SENT_FILE: &str = "sys-alert-sent.json";
const STORE_VERSION: u64 = 1;
/// 告警檔最大（超過不讀）
const FILE_MAX: u64 = 256 * 1024;
/// 最多每隔這麼久讀一次告警檔
const READ_GAP_MS: u64 = 30_000;
const HOUR_MS: u64 = 3_600_000;
const DAY_MS: u64 = 24 * HOUR_MS;
/// 只寄 24 小時內發生的
const WINDOW_MS: u64 = DAY_MS;
/// 從第一次嘗試起試超過這麼久就放棄
const GIVE_UP_MS: u64 = DAY_MS;
/// 事發後超過這麼久才寄，細節欄帶事發時間
const LATE_NOTE_MS: u64 = 5 * 60_000;
/// 本機每小時最多送幾則
const LOCAL_LIMIT: usize = 6;
/// 已不在告警檔、超過這麼久的紀錄移除
const KEEP_MS: u64 = 7 * DAY_MS;

/// 告警檔的類別 → 後台代碼
pub fn code_of(cause: &str) -> Option<&'static str> {
    CODE_TABLE.iter().find(|(k, _)| *k == cause).map(|(_, c)| *c)
}

/// 告警檔預設位置：`%LOCALAPPDATA%\asn-auto-publish\alert.json`（取不到 LOCALAPPDATA 用使用者家目錄；和 release/auto_publish.mjs 同一個預設）
fn default_alert_path() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()).map(PathBuf::from).unwrap_or_else(crate::identity::home_dir);
    base.join("asn-auto-publish").join("alert.json")
}

/// log 用：只留前 40 個合規字元與總長，不記原文
fn short_key(k: &str) -> String {
    let kept: String = k.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(40).collect();
    format!("len={} head={kept}", k.chars().count())
}

/// 後台回的錯誤碼：只留小寫英文與底線，最多 30 字
fn err_code(v: &Value) -> String {
    v.get("error").and_then(Value::as_str).unwrap_or("").chars().filter(|c| c.is_ascii_lowercase() || *c == '_').take(30).collect()
}

/// 告警檔的 ISO 時間（可帶小數秒）→ 毫秒；其他格式 None
fn parse_iso_ms(s: &str) -> Option<u64> {
    let s = s.trim();
    let t = match s.find('.') {
        Some(i) if s.ends_with('Z') => format!("{}Z", &s[..i]),
        _ => s.to_string(),
    };
    u64::try_from(crate::quota_core::parse_iso_secs(&t)?).ok()
}

/// 台北時間 `MM-DD HH:MM`（細節欄「事發於」用）
fn taipei_hm(ms: u64) -> String {
    let iso = crate::quota_core::iso_secs((ms + 8 * HOUR_MS) as i64);
    format!("{} {}", iso.get(5..10).unwrap_or(""), iso.get(11..16).unwrap_or(""))
}

/// 暫時性的 HTTP 狀態：404（後台還沒上動作）、408、425、5xx 退避重試；其餘 4xx 不重試
fn is_transient_status(s: u16) -> bool {
    matches!(s, 404 | 408 | 425) || s >= 500
}

fn backoff_ms(tries: u32) -> u64 {
    match tries {
        0 | 1 => 60_000,
        2 => 300_000,
        3 => 900_000,
        _ => HOUR_MS,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum St {
    /// 還沒寄成（含等著重試）
    Pending,
    Sent,
    /// 試了 24 小時都失敗，放棄
    GiveUp,
    /// 後台不接受（403、unknown_code、bad_*），不重試
    Rejected,
    /// 寄出前已經恢復，不補寄
    Recovered,
}

impl St {
    fn name(self) -> &'static str {
        match self {
            St::Pending => "pending",
            St::Sent => "sent",
            St::GiveUp => "giveup",
            St::Rejected => "rejected",
            St::Recovered => "recovered",
        }
    }
    fn parse(s: &str) -> Option<St> {
        Some(match s {
            "pending" => St::Pending,
            "sent" => St::Sent,
            "giveup" => St::GiveUp,
            "rejected" => St::Rejected,
            "recovered" => St::Recovered,
            _ => return None,
        })
    }
}

/// 一類告警目前記著的那一件事
#[derive(Clone, Debug)]
pub struct Item {
    first_at: String,
    first_ms: u64,
    state: St,
    signal: Option<String>,
    tries: u32,
    next_try_at: u64,
    first_try_at: u64,
    sent_at: u64,
    room: String,
    /// 放棄／被拒的那一件事後來恢復了（橫幅不再為它出現）
    cleared: bool,
}

impl Item {
    fn to_json(&self) -> Value {
        json!({
            "first_at": self.first_at, "first_ms": self.first_ms, "state": self.state.name(),
            "signal": self.signal, "tries": self.tries, "next_try_at": self.next_try_at, "first_try_at": self.first_try_at,
            "sent_at": self.sent_at, "room": self.room, "cleared": self.cleared,
        })
    }
    fn from_json(v: &Value) -> Option<Item> {
        let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
        let n = |k: &str| v.get(k).and_then(Value::as_u64);
        Some(Item {
            first_at: s("first_at")?,
            first_ms: n("first_ms")?,
            state: St::parse(&s("state")?)?,
            signal: s("signal").filter(|g| SIGNALS.contains(&g.as_str())),
            tries: n("tries").unwrap_or(0).min(u64::from(u32::MAX)) as u32,
            next_try_at: n("next_try_at").unwrap_or(0),
            first_try_at: n("first_try_at").unwrap_or(0),
            sent_at: n("sent_at").unwrap_or(0),
            room: s("room").unwrap_or_default(),
            cleared: v.get("cleared").and_then(Value::as_bool).unwrap_or(false),
        })
    }
}

/// 讀去重狀態檔。沒有檔是正常的；壞檔、版本不認得都當作沒有（回原因給呼叫端記 log），版本不認得時這次不覆寫
fn load_items(file: &Path) -> (AlertKeyMap<Item>, bool, Option<&'static str>) {
    let mut items = BTreeMap::new();
    let text = match std::fs::read_to_string(file) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return (items, false, None),
        Err(_) => return (items, false, Some("unreadable")),
    };
    let Ok(v) = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) else { return (items, false, Some("bad file")) };
    match v.get("v").and_then(Value::as_u64) {
        Some(STORE_VERSION) => {}
        _ => return (items, true, Some("unknown version")),
    }
    if let Some(o) = v.get("items").and_then(Value::as_object) {
        for (k, e) in o {
            if code_of(k).is_some() {
                if let Some(it) = Item::from_json(e) {
                    items.insert(k.clone(), it);
                }
            }
        }
    }
    (items, false, None)
}

/// 核心裡的系統告警代寄狀態（只放這一塊，Core 本體只多一個欄位）
#[derive(Default)]
pub struct SysAlertState {
    items: AlertKeyMap<Item>,
    loaded: bool,
    /// 去重狀態檔是較新版本寫的：只用記憶體，不覆寫
    locked: bool,
    dirty: bool,
    save_warned: bool,
    last_read: Option<u64>,
    /// 上次讀成功時告警檔的（修改時間, 大小）；沒變就不重讀
    last_sig: Option<(Option<std::time::SystemTime>, u64)>,
    /// 後台回 429 後，到這個時間前不再送
    hold_until: u64,
    /// 最近一小時內送出的時間（本機限速用）
    sent_at: Vec<u64>,
    /// 每一則 log 只記一次的鍵（記憶體）
    told: AlertKeySet,
    health: Arc<SysAlertHealth>,
}

impl Core {
    /// 給管理端／畫面共用的「系統告警寄不出去」狀態
    pub fn sys_alert_health(&self) -> Arc<SysAlertHealth> {
        self.sys_alert.health.clone()
    }

    /// 測試用：每一類目前記著的狀態
    #[cfg(test)]
    pub fn sys_alert_states(&self) -> Vec<(String, &'static str)> {
        self.sys_alert.items.iter().map(|(k, i)| (k.clone(), i.state.name())).collect()
    }

    fn sa_once(&mut self, key: &str, msg: &str) {
        if self.sys_alert.told.insert(key.to_string()) {
            self.log.line(msg);
        }
    }

    fn sa_load(&mut self, now: u64) {
        self.sys_alert.loaded = true;
        let (items, locked, note) = load_items(&self.cfg.work_dir.join(SENT_FILE));
        self.sys_alert.items = items;
        self.sys_alert.locked = locked;
        if let Some(n) = note {
            self.log.line(&format!("system alert: 去重狀態檔{n}，當作沒寄過（24 小時內發生的會補寄一次）"));
        }
        let _ = now;
    }

    fn sa_save(&mut self) {
        if !self.sys_alert.dirty || self.sys_alert.locked {
            return;
        }
        let items: serde_json::Map<String, Value> = self.sys_alert.items.iter().map(|(k, i)| (k.clone(), i.to_json())).collect();
        let body = json!({ "v": STORE_VERSION, "items": items });
        match crate::settings::atomic::write(&self.cfg.work_dir.join(SENT_FILE), body.to_string().as_bytes(), crate::settings::atomic::STATE) {
            Ok(()) => {
                self.sys_alert.dirty = false;
                self.sys_alert.save_warned = false;
            }
            Err(e) => {
                if !self.sys_alert.save_warned {
                    self.sys_alert.save_warned = true;
                    self.log.line(&format!("system alert: 去重狀態檔寫不進去（記憶體照常去重，重開後可能重寄一次）：{e}"));
                }
            }
        }
    }

    /// 清理：不在告警檔、超過 7 天的紀錄移除（類別只有 12 種，筆數不會超過 12）
    fn sa_prune(&mut self, now: u64) {
        let before = self.sys_alert.items.len();
        self.sys_alert.items.retain(|_, i| now.saturating_sub(i.first_ms) < KEEP_MS);
        if self.sys_alert.items.len() != before {
            self.sys_alert.dirty = true;
        }
    }

    /// 畫面按「重試」：放棄與被拒的（還沒恢復的）重新排進送出，次數與 24 小時計時重算
    fn sa_reset_failed(&mut self, now: u64) {
        self.sys_alert.hold_until = 0;
        for it in self.sys_alert.items.values_mut().filter(|i| matches!(i.state, St::GiveUp | St::Rejected) && !i.cleared) {
            it.state = St::Pending;
            it.tries = 0;
            it.next_try_at = now;
            it.first_try_at = 0;
            self.sys_alert.dirty = true;
        }
        self.log.line("system alert: retry requested from the screen");
    }

    /// 定時檢查（每個 tick 呼叫）：讀告警檔（最多每 30 秒一次）→ 挑出沒通知過的 → 寄到群組
    pub(super) async fn sys_alert_tick(&mut self, now: u64) {
        let Some(dd) = self.cfg.data_dir.clone() else { return };
        let set = crate::bridge::read_sys_alert_settings(&dd);
        let room = set.room.trim().to_string();
        if room.is_empty() || !crate::relay::valid_room_id(&room) {
            // 沒設群組＝這台沒打算用：不讀告警檔、不寄；群組代號寫了但格式不對才記一次 log
            if !room.is_empty() {
                self.sa_once("bad-room", "system alert: 群組代號格式不對，不代寄也不讀告警檔");
            }
            self.sys_alert.health.set_failing(false);
            if self.sys_alert.health.take_retry() {
                self.sys_alert.health.finish_retry();
            }
            return;
        }
        if !self.sys_alert.loaded {
            self.sa_load(now);
        }
        let retry = self.sys_alert.health.take_retry();
        if retry {
            self.sa_reset_failed(now);
        }
        // 被後台拒絕的，換了群組代號就再試一次（同一個群組代號下不再試）
        let moved: Vec<String> = self.sys_alert.items.iter().filter(|(_, i)| i.state == St::Rejected && !i.cleared && i.room != room).map(|(k, _)| k.clone()).collect();
        for k in moved {
            if let Some(i) = self.sys_alert.items.get_mut(&k) {
                i.state = St::Pending;
                i.tries = 0;
                i.next_try_at = now;
                i.first_try_at = 0;
                self.sys_alert.dirty = true;
            }
        }
        let due_read = self.sys_alert.last_read.is_none_or(|t| now.saturating_sub(t) >= READ_GAP_MS);
        if retry || due_read {
            self.sys_alert.last_read = Some(now);
            let path = if set.file.is_empty() { default_alert_path() } else { PathBuf::from(&set.file) };
            self.sa_read(now, &path, retry);
        }
        self.sa_send_due(now, &room).await;
        self.sa_prune(now);
        self.sa_save();
        let failing = self.sys_alert.items.values().any(|i| matches!(i.state, St::GiveUp | St::Rejected) && !i.cleared);
        self.sys_alert.health.set_failing(failing);
        if retry {
            self.sys_alert.health.finish_retry();
        }
    }

    /// 讀告警檔、更新記著的狀態。檔案修改時間與大小沒變就不重讀（`force` 例外）
    fn sa_read(&mut self, now: u64, path: &Path, force: bool) {
        let meta = match std::fs::symlink_metadata(path) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // 告警檔被刪掉＝沒有告警：跟「已經不是 active」同一段收尾（還沒寄的停止重試、橫幅收掉）
                self.sys_alert.last_sig = None;
                self.sa_close_absent(&HashSet::new());
                return;
            }
            Err(e) => {
                self.sa_once("meta", &format!("system alert: 告警檔讀不到（{:?}）", e.kind()));
                return;
            }
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            self.sa_once("not-file", "system alert: 告警檔不是一般檔案（不跟著連結讀），略過");
            return;
        }
        if meta.len() > FILE_MAX {
            self.sa_once("too-big", &format!("system alert: 告警檔太大（{} 位元組，上限 {FILE_MAX}），略過", meta.len()));
            return;
        }
        let sig = (meta.modified().ok(), meta.len());
        if !force && self.sys_alert.last_sig == Some(sig) {
            return;
        }
        let text = match std::fs::read_to_string(path) {
            Ok(t) => t,
            Err(e) => {
                self.sa_once("read", &format!("system alert: 告警檔讀不進來（{:?}）", e.kind()));
                return;
            }
        };
        let Ok(v) = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) else {
            self.sa_once("bad-json", "system alert: 告警檔不是合法的 JSON，略過");
            return;
        };
        let Some(alerts) = v.get("alerts").and_then(Value::as_object) else {
            self.sa_once("no-alerts", "system alert: 告警檔沒有 alerts 物件，略過");
            return;
        };
        self.sys_alert.last_sig = Some(sig);
        // 這一輪檔案裡「還是 active、和記著的是同一件事」的類別
        let mut live: AlertKeySet = AlertKeySet::new();
        for (key, val) in alerts {
            let Some(code) = code_of(key) else {
                self.sa_once(&format!("unknown:{}", short_key(key)), &format!("system alert: 告警檔的類別不在對照表上，不寄（{}）", short_key(key)));
                continue;
            };
            let Some(first_at) = val.get("firstAt").and_then(Value::as_str) else {
                self.sa_once(&format!("nofirst:{key}"), &format!("system alert: {code} 的 firstAt 不是字串，略過"));
                continue;
            };
            let reason = val.get("reason").and_then(Value::as_str).unwrap_or("");
            match val.get("status").and_then(Value::as_str) {
                Some("active") => {
                    if self.sa_note_active(key, code, first_at, reason, now) {
                        live.insert(key.clone());
                    }
                }
                Some("resolved") => self.sa_note_resolved(key, code, first_at),
                _ => self.sa_once(&format!("status:{key}:{first_at}"), &format!("system alert: {code} 的 status 不認得，略過")),
            }
        }
        self.sa_close_absent(&live);
    }

    /// 檔案裡已經不是同一件事的 active（或告警檔已被刪掉）：還沒寄的算已恢復（不補寄），放棄／被拒的橫幅收掉
    fn sa_close_absent(&mut self, live: &AlertKeySet) {
        for (k, it) in self.sys_alert.items.iter_mut() {
            if live.contains(k) {
                continue;
            }
            match it.state {
                St::Pending => {
                    it.state = St::Recovered;
                    self.sys_alert.dirty = true;
                    self.log.line(&format!("system alert: {} 還沒寄出就恢復了，不補寄", code_of(k).unwrap_or("?")));
                }
                St::GiveUp | St::Rejected if !it.cleared => {
                    it.cleared = true;
                    self.sys_alert.dirty = true;
                }
                _ => {}
            }
        }
    }

    /// 一筆 active 的告警。回傳「這件事現在記著、而且還沒恢復」
    fn sa_note_active(&mut self, key: &str, code: &str, first_at: &str, reason: &str, now: u64) -> bool {
        let Some(first_ms) = parse_iso_ms(first_at) else {
            self.sa_once(&format!("badtime:{key}"), &format!("system alert: {code} 的 firstAt 讀不懂，略過"));
            return false;
        };
        if let Some(it) = self.sys_alert.items.get(key) {
            if it.first_at == first_at {
                return true; // 同一件事（類別＋firstAt）：累計次數、原因文字改了都不重寄
            }
        }
        if now.saturating_sub(first_ms) > WINDOW_MS {
            self.sa_once(&format!("old:{key}:{first_at}"), &format!("system alert: {code} 發生在 24 小時前，不補寄"));
            return false;
        }
        let signal = (code == "daemon_stopped" && SIGNALS.contains(&reason)).then(|| reason.to_string());
        self.sys_alert.items.insert(key.to_string(), Item { first_at: first_at.to_string(), first_ms, state: St::Pending, signal, tries: 0, next_try_at: now, first_try_at: 0, sent_at: 0, room: String::new(), cleared: false });
        self.sys_alert.dirty = true;
        self.log.line(&format!("system alert: new alert queued code={code}"));
        true
    }

    /// 一筆已恢復的告警：只寫 log，不寄
    fn sa_note_resolved(&mut self, key: &str, code: &str, first_at: &str) {
        let same = self.sys_alert.items.get(key).is_some_and(|i| i.first_at == first_at);
        if same {
            return; // 這件事記著的狀態由「不再是 active」那一段統一處理
        }
        self.sa_once(&format!("resolved:{key}:{first_at}"), &format!("system alert: {code} 已經恢復，不寄（只留 log）"));
    }

    fn sa_set_state(&mut self, key: &str, st: St) {
        if let Some(i) = self.sys_alert.items.get_mut(key) {
            i.state = st;
            self.sys_alert.dirty = true;
        }
    }

    /// 暫時性失敗：退避（1 分、5 分、15 分、1 小時，之後每小時）；從第一次嘗試起超過 24 小時放棄
    fn sa_transient(&mut self, key: &str, code: &str, now: u64, why: &str) {
        let Some(i) = self.sys_alert.items.get_mut(key) else { return };
        i.tries += 1;
        i.next_try_at = now + backoff_ms(i.tries);
        let give_up = i.next_try_at.saturating_sub(i.first_try_at) > GIVE_UP_MS;
        let (tries, wait) = (i.tries, backoff_ms(i.tries) / 1000);
        self.sys_alert.dirty = true;
        if give_up {
            self.sa_set_state(key, St::GiveUp);
            self.log.line(&format!("system alert: {code} 試了 24 小時都沒寄成，放棄（最後一次：{why}）"));
        } else {
            self.log.line(&format!("system alert: send failed code={code} attempt={tries}: {why}; retry in {wait}s"));
        }
    }

    /// 把到期的告警寄出去。暫時性失敗就結束這一輪（網路大概整個不通）
    async fn sa_send_due(&mut self, now: u64, room: &str) {
        let keys: Vec<String> = self.sys_alert.items.iter().filter(|(_, i)| i.state == St::Pending && i.next_try_at <= now).map(|(k, _)| k.clone()).collect();
        for key in keys {
            if now < self.sys_alert.hold_until {
                break;
            }
            self.sys_alert.sent_at.retain(|t| now.saturating_sub(*t) < HOUR_MS);
            if self.sys_alert.sent_at.len() >= LOCAL_LIMIT {
                self.sa_once(&format!("limit:{}", now / HOUR_MS), "system alert: 本機每小時最多送 6 則，其餘排到下一小時");
                break;
            }
            let Some(it) = self.sys_alert.items.get(&key).cloned() else { continue };
            let Some(code) = code_of(&key) else { continue };
            if it.first_try_at != 0 && now.saturating_sub(it.first_try_at) > GIVE_UP_MS {
                self.sa_set_state(&key, St::GiveUp);
                self.log.line(&format!("system alert: {code} 試了 24 小時都沒寄成，放棄"));
                continue;
            }
            let detail = (now.saturating_sub(it.first_ms) > LATE_NOTE_MS).then(|| format!("事發於 {}", taipei_hm(it.first_ms)));
            let body = crate::relay::system_alert_body(room, code, it.signal.as_deref(), PROGRAM, detail.as_deref());
            self.sys_alert.sent_at.push(now);
            if let Some(i) = self.sys_alert.items.get_mut(&key) {
                if i.first_try_at == 0 {
                    i.first_try_at = now;
                }
            }
            self.sys_alert.dirty = true;
            match self.relay.api_status("system_alert", body).await {
                Ok((200, v)) => {
                    if let Some(i) = self.sys_alert.items.get_mut(&key) {
                        i.state = St::Sent;
                        i.sent_at = now;
                        i.room = room.to_string();
                    }
                    self.sa_save(); // 每收到一次 200 就存，中途被關掉重開也不會重寄
                    let seq = v.get("seq").and_then(Value::as_u64).map(|n| n.to_string()).unwrap_or_default();
                    self.log.line(&format!("system alert: sent code={code} room={room} seq={seq}"));
                }
                Ok((429, v)) => {
                    // 後台限流：等到下一個整點；不算失敗次數
                    let until = (now / HOUR_MS + 1) * HOUR_MS;
                    self.sys_alert.hold_until = until;
                    if let Some(i) = self.sys_alert.items.get_mut(&key) {
                        i.next_try_at = until;
                    }
                    self.log.line(&format!("system alert: rate limited code={code} error={}: wait until the next hour", err_code(&v)));
                    break;
                }
                Ok((s, v)) if is_transient_status(s) => {
                    // 404＝後台還沒上這個動作，當暫時性（部署順序是後台先、用戶端後）；408、425 也是「晚點再試」
                    self.sa_transient(&key, code, now, &format!("HTTP {s} {}", err_code(&v)));
                    break;
                }
                Ok((s, v)) => {
                    // 403、unknown_code、bad_*：不重試（改了設定或升級才會好）
                    if let Some(i) = self.sys_alert.items.get_mut(&key) {
                        i.state = St::Rejected;
                        i.room = room.to_string();
                    }
                    self.log.line(&format!("system alert: rejected code={code} room={room} status={s} error={}; 不再重試", err_code(&v)));
                }
                Err(e) => {
                    let why: String = e.chars().take(200).collect();
                    self.sa_transient(&key, code, now, &why);
                    break;
                }
            }
        }
    }
}

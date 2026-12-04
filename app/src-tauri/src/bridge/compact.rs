//! 視窗壓縮 N 次自動交接（#1852）：只放純邏輯（數壓縮次數、額度門檻、每個視窗只觸發一次的狀態機），不碰程序、不連網。
//! 真正動手（交接、寄信）在 partner_ops/compact.rs；這裡的函式都用假資料就能測。
//!
//! 規則（擁有者 2026-11-20 點頭）：
//! - 次數＝這個視窗的對話紀錄裡 `type: system`、`subtype: compact_boundary` 的筆數，只算「這次開視窗之後」（用那一筆的時間戳比開窗時間）。
//!   交接重開的新視窗是新的 session、新的對話紀錄檔，次數自然從 0 算。
//! - 到 N 次：設定勾選、且 5 小時與每週額度都剩 20% 以上才自動交接；額度不夠、讀不到（一律當不確定）、設定沒勾，都只提醒。
//! - 提醒只出現在工作管理員那一欄與通知信；之後額度恢復再自動交接。
//! - 自動交接沒成功之後會再試，沒有次數上限（#2705）。第 1 次照上面的規則；沒成功的話，要同時滿足下面三樣才再試：又多壓縮了至少 1 次、
//!   離上次開始試至少 30 分鐘、這個視窗現在是閒置的（舊視窗忙著就寫不出交接檔，在它忙的時候硬試只會再等 3 小時）；
//!   這三樣是不打擾忙碌視窗的保險，不是靠限次數。設定與額度每輪照舊重判。手動交接不查額度，失敗了也不耗掉自動交接的次數。
//! - 失敗信只寄兩封：第 1 次（之後會再試）與第 3 次（試了 3 次都沒成功、還會繼續試）；第 2 次與第 4 次起的失敗只寫 log。
//! - 「試過幾次」存硬碟（`ledger.rs`），重開 ASN 前後行為一致；開始試的當下就記。
use crate::bridge::alert_key::AlertKey;
use crate::key_tables::SessionIdTable;
use serde_json::Value;
use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

mod ledger;
pub use ledger::{Ledger, Rec, LEDGER_FILE};

pub const N_MIN: u32 = 2;
pub const N_MAX: u32 = 10;
pub const N_DEFAULT: u32 = 3;
/// 自動交接試到第幾次還沒成功時，寄「試了幾次都沒成功、還會繼續試」那一封信（`MailKind::FailedAgain`），只寄這一次，第 4 次起不再寄失敗信。
/// 後台 `remind_failed_again` 的文字把「3 次」寫死在 SQL 裡（supabase/migrations/20261204130000_compact_notice_n.sql），改這個數字兩邊要一起改
pub const AGAIN_NOTICE_AT: u32 = 3;
/// 兩次自動交接開始試之間至少隔多久（毫秒）
pub const RETRY_GAP_MS: u64 = 30 * 60_000;
/// 5 小時與每週額度都要剩這麼多（%）以上才自動交接
pub const QUOTA_MIN_PCT: f64 = 20.0;
/// 額度讀數超過這麼久沒更新就當讀不到（毫秒）
pub const QUOTA_STALE_MS: i64 = 30 * 60_000;
/// 額度資料沒有 5 小時窗、只看每週時，log 記的原因代碼（#2409 第 2 步）
pub const REASON_WEEKLY_ONLY: &str = "no_five_hour_window_weekly_only";

/// 設定值夾進 2～10；不是數字（缺欄位）回預設 3
pub fn clamp_n(n: Option<i64>) -> u32 {
    match n {
        Some(v) => v.clamp(N_MIN as i64, N_MAX as i64) as u32,
        None => N_DEFAULT,
    }
}

// ---------- 數壓縮次數 ----------

/// 一行對話紀錄是不是「開窗之後的壓縮標記」。時間戳讀不出來的不算（沒有證據證明是這次開窗之後）
pub fn is_compact_line(line: &str, since_ms: u64) -> bool {
    if !line.contains("compact_boundary") {
        return false;
    }
    let Ok(v) = serde_json::from_str::<Value>(line.trim()) else { return false };
    if v.get("type").and_then(Value::as_str) != Some("system") || v.get("subtype").and_then(Value::as_str) != Some("compact_boundary") {
        return false;
    }
    let Some(ts) = v.get("timestamp").and_then(Value::as_str).and_then(ts_ms) else { return false };
    ts >= since_ms
}

/// `2026-11-20T09:00:00.123Z` → 毫秒
fn ts_ms(s: &str) -> Option<u64> {
    let (head, frac) = match s.split_once('.') {
        Some((h, f)) => (format!("{h}Z"), f.trim_end_matches('Z')),
        None => (s.to_string(), ""),
    };
    // quota_core::parse_iso_secs 雖然名字叫 secs，回的是毫秒（整秒）
    let base = crate::quota_core::parse_iso_secs(&head)?;
    let digits: String = frac.chars().take(3).collect();
    let ms: u64 = if digits.is_empty() { 0 } else { digits.parse::<u64>().ok()? * 10u64.pow(3 - digits.len() as u32) };
    u64::try_from(base).ok().map(|b| b.saturating_add(ms))
}

/// 一個對話紀錄檔讀到哪裡、數到幾次（每次只讀新增的部分，大檔也不會每輪重讀）
#[derive(Clone, Debug, PartialEq)]
pub struct Progress {
    pub path: PathBuf,
    pub offset: u64,
    pub count: u32,
}

impl Progress {
    pub fn new(path: PathBuf) -> Progress {
        Progress { path, offset: 0, count: 0 }
    }

    /// 讀新增的完整行並累計；檔案比上次短（被換掉了）就從頭數。只吃到最後一個換行，寫到一半的行下次再看
    pub fn advance(&mut self, since_ms: u64) -> std::io::Result<u32> {
        let mut f = std::fs::File::open(&self.path)?;
        let len = f.metadata()?.len();
        if len < self.offset {
            self.offset = 0;
            self.count = 0;
        }
        f.seek(SeekFrom::Start(self.offset))?;
        let mut buf = Vec::new();
        f.take(len - self.offset).read_to_end(&mut buf)?;
        let Some(end) = buf.iter().rposition(|b| *b == b'\n') else { return Ok(self.count) };
        let text = String::from_utf8_lossy(&buf[..=end]);
        self.count += text.lines().filter(|l| is_compact_line(l, since_ms)).count() as u32;
        self.offset += (end + 1) as u64;
        Ok(self.count)
    }
}

// ---------- 額度 ----------

#[derive(Clone, Debug, PartialEq)]
pub enum Quota {
    Known { five: f64, week: f64 },
    /// 這個帳號的額度資料沒有 5 小時窗（用量回應裡 five_hour 是 null，見 `claude_quota::query_usage`），而且這份資料夠新：只看每週（#2409 第 2 步）
    WeeklyOnly { week: f64 },
    /// 讀不到、過期、登入失效、這個視窗用自訂設定資料夾：一律當不確定
    Unknown,
}

/// 這台是不是設了自訂 CLAUDE_CONFIG_DIR：設了的視窗用的是別的帳號，這台「目前登入帳號」的額度不能代表它
pub fn custom_config_dir() -> bool {
    std::env::var_os("CLAUDE_CONFIG_DIR").is_some_and(|d| !d.is_empty())
}

/// 命令列（含外殼）裡有寫 CLAUDE_CONFIG_DIR（例如 `set CLAUDE_CONFIG_DIR=…&& claude`）
pub fn mentions_custom_config(text: &str) -> bool {
    text.contains("CLAUDE_CONFIG_DIR")
}

/// 程序環境（Linux 的 /proc/<pid>/environ，以 NUL 分隔）裡有設非空的 CLAUDE_CONFIG_DIR
pub fn environ_has_custom_config(bytes: &[u8]) -> bool {
    bytes.split(|b| *b == 0).any(|kv| kv.strip_prefix(b"CLAUDE_CONFIG_DIR=").is_some_and(|v| !v.is_empty()))
}

/// 這個視窗是不是可能用自訂設定資料夾。ASN 讀不到別的程序在 Windows 上的環境變數，所以保守：任何一個來源看得到就算——
/// ASN 自己的環境（ASN 開的視窗繼承它）、視窗與它外殼的命令列、Linux 上視窗自己的環境
pub fn window_custom_config(asn_env: bool, cmdlines: &[String], environ: Option<&[u8]>) -> bool {
    window_custom_reason(asn_env, cmdlines.iter().enumerate().map(|(i, c)| (i, c.as_str())), environ).is_some()
}

/// 同上，但回「哪一個來源命中」的代碼（#2409，只給 log 用；只有層數，不含命令列內容）。
/// `cmdlines` 是（層數, 命令列），0＝視窗程序自己、1＝它的父程序、依此類推
pub fn window_custom_reason<'a>(asn_env: bool, cmdlines: impl IntoIterator<Item = (usize, &'a str)>, environ: Option<&[u8]>) -> Option<String> {
    if asn_env {
        return Some("custom_config_dir:asn_env".into());
    }
    if let Some((layer, _)) = cmdlines.into_iter().find(|(_, c)| mentions_custom_config(c)) {
        return Some(if layer == 0 { "custom_config_dir:window_cmd".into() } else { format!("custom_config_dir:parent_{layer}") });
    }
    environ.is_some_and(environ_has_custom_config).then(|| "custom_config_dir:window_environ".into())
}

/// 設備頁用的那份額度讀數（`claude_quota::state_view`）→ 判斷用的額度。
/// 只有「剛讀到（ok）、兩個窗都有數字、讀取時間在 30 分鐘內」而且視窗沒用自訂設定資料夾，才算 Known；
/// 額度窗清單裡完全沒有 5 小時窗、每週窗是同一次讀到的、而且整份資料一樣夠新，算 WeeklyOnly（只看每週）
pub fn quota_from_view(v: &Value, custom_config: bool, now_ms: i64) -> Quota {
    quota_with_reason(v, custom_config.then_some("custom_config_dir"), None, now_ms).0
}

/// 同 `quota_from_view`，另外回判成 Unknown 的原因代碼（#2409，只給 log 用；判斷本身一步不差）。
/// 代碼都是固定文字加數字：`custom_config_dir…`（`custom` 帶進來的）、`view_not_ok`、`account_mismatch`／`no_login`／`never_read`
/// （`view_why`，來自 `claude_quota::state_view_why`，只在讀取狀態不是 ok 時採用）、`stale:<分鐘>m`、`stale`（沒有讀取時間或在未來）、
/// `missing_window:five_hour`／`weekly`／兩個用 `+` 連起來。絕不含 email、路徑、命令列。
/// 走「只看每週」那條路時回 `(WeeklyOnly, Some(no_five_hour_window_weekly_only))`：第二項只是讓 log 分得出走哪條路，不代表讀不到
pub fn quota_with_reason(v: &Value, custom: Option<&str>, view_why: Option<&str>, now_ms: i64) -> (Quota, Option<String>) {
    let no = |r: String| (Quota::Unknown, Some(r));
    if let Some(c) = custom {
        return no(c.to_string());
    }
    if v.get("status").and_then(Value::as_str) != Some("ok") {
        return no(view_why.unwrap_or("view_not_ok").to_string());
    }
    let read = v.get("read_at").and_then(Value::as_str).and_then(crate::quota_core::parse_iso_secs);
    let fresh = read.is_some_and(|t| now_ms - t <= QUOTA_STALE_MS && t <= now_ms + 5 * 60_000);
    if !fresh {
        return no(match read {
            Some(t) if now_ms - t > QUOTA_STALE_MS => format!("stale:{}m", (now_ms - t) / 60_000),
            _ => "stale".to_string(),
        });
    }
    let left = |name: &str| v.get("windows").and_then(Value::as_array).and_then(|w| w.iter().find(|x| x.get("name").and_then(Value::as_str) == Some(name))).and_then(|x| x.get("left_pct")).and_then(Value::as_f64).filter(|p| p.is_finite() && (0.0..=100.0).contains(p));
    let has = |name: &str| v.get("windows").and_then(Value::as_array).is_some_and(|w| w.iter().any(|x| x.get("name").and_then(Value::as_str) == Some(name)));
    // 「沒有 5 小時窗」要同時成立：額度窗清單裡完全沒有 five_hour（區塊在但讀不出數字的，讀取那一邊已經判成讀不到，
    // 就算有漏網也因為清單裡有那個名字而不走這條）；每週窗有數字，而且是跟這份資料「同一次讀到」的（窗自己的 read_at 等於整份的 read_at）。
    // 整份資料夠不夠新，上面 `fresh` 已經用跟原本一樣的規則判過
    let weekly_same_read = || {
        let week_read = v.get("windows").and_then(Value::as_array).and_then(|w| w.iter().find(|x| x.get("name").and_then(Value::as_str) == Some("weekly"))).and_then(|x| x.get("read_at")).and_then(Value::as_str).and_then(crate::quota_core::parse_iso_secs);
        week_read.is_some() && week_read == read
    };
    match (left("five_hour"), left("weekly")) {
        (Some(five), Some(week)) => (Quota::Known { five, week }, None),
        (None, Some(week)) if !has("five_hour") && weekly_same_read() => (Quota::WeeklyOnly { week }, Some(REASON_WEEKLY_ONLY.to_string())),
        (five, week) => no(format!("missing_window:{}", match (five.is_none(), week.is_none()) { (true, true) => "five_hour+weekly", (true, false) => "five_hour", _ => "weekly" })),
    }
}

// ---------- 狀態機 ----------

/// 沒自動交接的原因（通知信與畫面「請交接」用）
#[derive(Clone, Debug, PartialEq)]
pub enum Why {
    /// 額度不夠：哪一個窗（"5 小時"／"每週"）剩幾 %
    Quota { which: &'static str, pct: u32 },
    Unknown,
    /// 設定沒勾
    Off,
    /// 自動交接做了但沒成功（狀態用；寄信走 `MailKind::FailedRetry`／`FailedAgain`）
    Failed,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Phase {
    Counting,
    /// 交接中（自動或手動）
    Handing,
    Remind(Why),
    /// 已交接成功（舊視窗已關）；留著只為了名單閃一下時不重複觸發
    Done,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Win {
    pub sid: String,
    pub name: String,
    pub count: u32,
    /// 這個視窗可能用自訂的 CLAUDE_CONFIG_DIR（別的設定資料夾、可能別的帳號）：這台目前登入帳號的額度不能代表它，一律當讀不到
    pub custom_config: bool,
    /// 這個視窗現在是閒置的（對話的 session 檔 `status` 明確是 `idle`；缺欄位、忙碌、等人回答都不算）。自動交接失敗後要等到它閒置才再試
    pub idle: bool,
}

/// 通知信的種類（對應後台 compact_notice 的 kind）
#[derive(Clone, Debug, PartialEq)]
pub enum MailKind {
    Auto { pct5: Option<u32> },
    Remind(Why),
    /// 第 1 次自動交接沒成功：之後視窗閒下來會再試
    FailedRetry,
    /// 試到第 `AGAIN_NOTICE_AT` 次還沒成功：告訴本人試了幾次都沒成功、還會繼續試（它閒下來、又壓縮過就再試），想現在交接可以到工作管理員按「交接」
    FailedAgain,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Act {
    /// 開始交接（auto＝自動；false＝手動，不查額度、也不寄信）
    Handover { sid: String, name: String, count: u32, auto: bool, pct5: Option<u32> },
    /// `n` 是設定的次數（「壓縮 N 次自動交接」），通知文字要用它，不是 `count`（實際壓了幾次）
    Mail { sid: String, name: String, count: u32, kind: MailKind, n: u32 },
}

#[derive(Clone, Debug)]
struct S {
    phase: Phase,
    mailed: bool,
    count: u32,
    name: String,
    auto: bool,
    pct5: Option<u32>,
    /// 最近一輪設定的次數，交接做完（`finish`）寄信時要帶
    n: u32,
}

#[derive(Default, Debug)]
pub struct Tracker {
    sess: SessionIdTable<S>,
    /// 每個對話自動交接試了幾次、成功了沒有（存硬碟，見 ledger.rs）
    ledger: Ledger,
}

/// 這一輪的判斷輸入
pub struct Input<'a> {
    pub wins: &'a [Win],
    pub enabled: bool,
    pub n: u32,
    pub quota: &'a Quota,
    /// 本人在工作管理員按了「交接」的視窗的對話編號（`Win::sid`）：同名的兩個視窗只交接按的那一個
    pub manual: &'a [String],
    /// 現在的時間（毫秒）：算「離上次嘗試隔多久」
    pub now: u64,
}

fn pct(v: f64) -> u32 {
    v.floor().clamp(0.0, 100.0) as u32
}

/// 到 N 次時要自動交接還是只提醒（純判斷；額度不是 Known 一律不自動）
pub fn judge(enabled: bool, quota: &Quota) -> Result<Option<u32>, Why> {
    if !enabled {
        return Err(Why::Off);
    }
    match quota {
        Quota::Unknown => Err(Why::Unknown),
        // 沒有 5 小時窗：每週的門檻跟原本一樣（剩 20% 以上才自動交接）
        Quota::WeeklyOnly { week } => {
            if *week < QUOTA_MIN_PCT {
                Err(Why::Quota { which: "每週", pct: pct(*week) })
            } else {
                Ok(None)
            }
        }
        Quota::Known { five, week } => {
            if *five < QUOTA_MIN_PCT {
                Err(Why::Quota { which: "5 小時", pct: pct(*five) })
            } else if *week < QUOTA_MIN_PCT {
                Err(Why::Quota { which: "每週", pct: pct(*week) })
            } else {
                Ok(Some(pct(*five)))
            }
        }
    }
}

/// 自動交接試過之後，現在能不能再試（純判斷）：又多壓縮了至少 1 次、離上次開始試至少 `RETRY_GAP_MS`、視窗現在閒置，三樣都要成立；沒有次數上限。
/// 設定與額度不在這裡，由 `judge` 每輪照舊重判
pub fn retry_ready(r: &Rec, count: u32, idle: bool, now: u64) -> bool {
    count > r.count && now.saturating_sub(r.at) >= RETRY_GAP_MS && idle
}

impl Tracker {
    /// 重開 ASN 後接上硬碟讀回來的「試過幾次」紀錄
    pub fn with_ledger(ledger: Ledger) -> Tracker {
        Tracker { sess: Default::default(), ledger }
    }

    /// 紀錄有改過、還沒存檔
    pub fn ledger_dirty(&self) -> bool {
        self.ledger.is_dirty()
    }

    pub fn save_ledger(&mut self, file: &Path) -> Result<(), String> {
        self.ledger.save(file)
    }

    /// 這個對話自動交接試了幾次（沒有紀錄是 0）
    pub fn tries(&self, sid: &str) -> u32 {
        AlertKey::of(None, Some(sid)).and_then(|k| self.ledger.get(&k)).map_or(0, |r| r.tries)
    }

    pub fn step(&mut self, i: &Input) -> Vec<Act> {
        let mut acts = Vec::new();
        // 一輪最多自動交接 1 個視窗：同時開好幾個新視窗太吵，其餘達標的留到下一輪（維持原狀態，不標交接中）
        let mut auto_taken = false;
        let live: HashSet<&str> = i.wins.iter().map(|w| w.sid.as_str()).collect();
        // 視窗不在了就忘掉（交接中的留著；做完的記在 `ledger`，免得名單閃一下又出現時重複觸發）
        self.sess.retain(|sid, s| live.contains(sid.as_str()) || s.phase == Phase::Handing);
        let live_keys: HashSet<AlertKey> = i.wins.iter().filter_map(|w| AlertKey::of(None, Some(&w.sid))).collect();
        self.ledger.prune(i.now, &live_keys);
        for w in i.wins {
            // 對話編號格式不對＝沒有鍵，沒辦法記「試過幾次」，不自動交接（掃描那一關已經擋掉這種編號，這裡只是保險）
            let Some(key) = AlertKey::of(None, Some(&w.sid)) else { continue };
            let rec = self.ledger.get(&key);
            if rec.is_some_and(|r| r.done) {
                continue;
            }
            let s = self.sess.entry(w.sid.clone()).or_insert(S { phase: Phase::Counting, mailed: false, count: 0, name: w.name.clone(), auto: false, pct5: None, n: i.n });
            s.count = w.count;
            s.name = w.name.clone();
            s.n = i.n;
            if s.phase == Phase::Handing {
                continue;
            }
            // 手動交接：不查額度、不管設定、不寄信
            if i.manual.iter().any(|m| *m == w.sid) {
                s.phase = Phase::Handing;
                s.auto = false;
                acts.push(Act::Handover { sid: w.sid.clone(), name: w.name.clone(), count: w.count, auto: false, pct5: None });
                continue;
            }
            if w.count < i.n {
                continue;
            }
            // 自動交接試過了（重開 ASN 前試的也算）：還沒到可以再試的時候就等，畫面上維持「請交接」
            if let Some(mut r) = rec.filter(|r| r.tries > 0) {
                if w.count < r.count {
                    // 這個視窗的壓縮次數重新算過（接回舊對話時舊的壓縮不算）：基準跟著降下來，不然要壓縮到舊的次數以上才會再試
                    self.ledger.rebase(&key, w.count);
                    r.count = w.count;
                }
                if r.at > i.now {
                    // 校時往回調過：上次試的時間在未來，不拉回現在就要等時鐘走過去再加 30 分鐘（光在比較時夾住沒有用，要改存的值）
                    self.ledger.rebase_at(&key, i.now);
                    r.at = i.now;
                }
                if !retry_ready(&r, w.count, w.idle, i.now) {
                    s.phase = Phase::Remind(Why::Failed);
                    continue;
                }
            }
            // 這個視窗可能用自訂設定資料夾：額度不能代表它，當讀不到
            let q = if w.custom_config { &Quota::Unknown } else { i.quota };
            match judge(i.enabled, q) {
                Ok(_) if auto_taken => {}
                Ok(pct5) => {
                    auto_taken = true;
                    s.phase = Phase::Handing;
                    s.auto = true;
                    s.pct5 = pct5;
                    // 開始試的當下就記：交接做到一半 ASN 被關掉，重開後這一次也算試過
                    self.ledger.start_attempt(key, i.now, w.count);
                    acts.push(Act::Handover { sid: w.sid.clone(), name: w.name.clone(), count: w.count, auto: true, pct5 });
                }
                Err(why) => {
                    s.phase = Phase::Remind(why.clone());
                    if !s.mailed {
                        s.mailed = true;
                        acts.push(Act::Mail { sid: w.sid.clone(), name: w.name.clone(), count: w.count, kind: MailKind::Remind(why), n: i.n });
                    }
                }
            }
        }
        acts
    }

    /// 交接做完：
    /// - 成功→記成已交接（自動的寄「已自動交接」信）；
    /// - 自動失敗→第 1 次寄「之後會再試」、第 `AGAIN_NOTICE_AT` 次寄「試了幾次都沒成功、還會繼續試」，其餘（第 2 次、第 4 次起）不寄、只在 log；
    ///   寄不寄信跟之前有沒有寄過額度提醒無關；
    /// - 手動失敗→不耗自動交接的次數，也不寄信，狀態回到按「交接」之前的樣子。
    pub fn finish(&mut self, sid: &str, ok: bool, now: u64) -> Option<Act> {
        let s = self.sess.get_mut(sid)?;
        if s.phase != Phase::Handing {
            return None;
        }
        let (name, count, auto, pct5, n) = (s.name.clone(), s.count, s.auto, s.pct5, s.n);
        let key = AlertKey::of(None, Some(sid));
        if ok {
            s.phase = Phase::Done;
            self.sess.remove(sid);
            if let Some(key) = key {
                self.ledger.mark_done(key, now);
            }
            return auto.then(|| Act::Mail { sid: sid.to_string(), name, count, kind: MailKind::Auto { pct5 }, n });
        }
        let tries = key.and_then(|k| self.ledger.get(&k)).map_or(0, |r| r.tries);
        if !auto {
            s.phase = if tries > 0 { Phase::Remind(Why::Failed) } else { Phase::Counting };
            return None;
        }
        s.phase = Phase::Remind(Why::Failed);
        let kind = match tries {
            t if t == AGAIN_NOTICE_AT => MailKind::FailedAgain,
            // 第 1 次寄「之後會再試」；中間的失敗（第 2 次）與第 4 次起的失敗只寫 log，不寫死「第 2 次」，改了 `AGAIN_NOTICE_AT` 中間的次數也跟著對
            t if t > 1 => return None,
            _ => MailKind::FailedRetry,
        };
        Some(Act::Mail { sid: sid.to_string(), name, count, kind, n })
    }

    /// 畫面用：sid → （次數，狀態）
    pub fn view(&self) -> SessionIdTable<RowView> {
        self.sess.iter().map(|(k, s)| (k.clone(), RowView { count: s.count, state: match &s.phase { Phase::Handing => "handing", Phase::Remind(_) => "remind", _ => "count" } })).collect()
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct RowView {
    pub count: u32,
    /// count＝只顯示次數；handing＝交接中；remind＝請交接
    pub state: &'static str,
}

// ---------- 手動交接的請求與畫面讀數（程式內部共用，後台佇列碰不到） ----------

static MANUAL: Mutex<Vec<String>> = Mutex::new(Vec::new());
static VIEW: Mutex<Option<SessionIdTable<RowView>>> = Mutex::new(None);

/// 工作管理員按「交接」：記下那個視窗現在的對話編號（命令入口問夥伴目錄得來，不是名字），下一輪由內建收發室驗證後執行
pub fn request_manual(session: &crate::partner::id::SessionId) {
    let sid = session.to_string();
    if sid.chars().count() > 80 {
        return;
    }
    let mut q = MANUAL.lock().unwrap_or_else(|e| e.into_inner());
    if !q.iter().any(|s| *s == sid) && q.len() < 50 {
        q.push(sid);
    }
}

pub fn take_manual() -> Vec<String> {
    std::mem::take(&mut *MANUAL.lock().unwrap_or_else(|e| e.into_inner()))
}

pub fn publish_view(v: SessionIdTable<RowView>) {
    *VIEW.lock().unwrap_or_else(|e| e.into_inner()) = Some(v);
}

/// 工作管理員用：給一列 Claude 視窗（sessionId）取它的壓縮次數與狀態；還沒數過回 None（畫面顯示「—」）
pub fn row_json(sid: &str) -> Value {
    let g = VIEW.lock().unwrap_or_else(|e| e.into_inner());
    match g.as_ref().and_then(|m| m.get(sid)) {
        Some(r) => serde_json::json!({ "count": r.count, "state": r.state }),
        None => Value::Null,
    }
}

/// 交給後台 compact_notice 的欄位：(kind, reason, pct)
pub fn mail_fields(k: &MailKind) -> (&'static str, Option<&'static str>, Option<u32>) {
    match k {
        MailKind::Auto { pct5 } => ("auto", None, *pct5),
        MailKind::Remind(Why::Quota { which, pct }) => ("remind_quota", Some(which), Some(*pct)),
        MailKind::Remind(Why::Unknown) => ("remind_unknown", None, None),
        MailKind::Remind(Why::Off) => ("remind_off", None, None),
        // 舊橋寄的種類：新橋失敗改寄下面兩種（第 1 次與第 `AGAIN_NOTICE_AT` 次），後台仍認得它
        MailKind::Remind(Why::Failed) => ("remind_failed", None, None),
        MailKind::FailedRetry => ("remind_failed_retry", None, None),
        MailKind::FailedAgain => ("remind_failed_again", None, None),
    }
}

/// 這一刻的額度：設備頁那份「目前登入帳號」的讀數（讀不到、過期、自訂設定資料夾都是 Unknown）
pub fn quota_now(now_ms: i64) -> (Quota, Option<String>) {
    let home = crate::claude_accounts::claude_home();
    let (view, why) = crate::claude_quota::state_view_why(&home);
    quota_with_reason(&view, custom_config_dir().then_some("custom_config_dir:asn_env"), why, now_ms)
}

/// 寄信後寫進 bridge.log 的那一行（#2409）：多一個 `reason=` 欄位放判成讀不到的原因代碼；沒有原因就和原本逐字相同
pub fn notice_line(name: &str, kind: &str, notify: &str, reason: Option<&str>) -> String {
    let tail = reason.map(|r| format!(" reason={r}")).unwrap_or_default();
    format!("compact-notice window={name} kind={kind} notify={notify}{tail}")
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_retry;

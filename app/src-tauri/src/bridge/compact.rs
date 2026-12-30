//! 視窗壓縮自動交接（#1852、#2705）：只放純邏輯（數壓縮次數、算輪數、用量門檻、額度門檻、每一輪只叫一次的狀態機），不碰程序、不連網。
//! 真正動手（交接、寄信）在 partner_ops/compact.rs；這裡的函式都用假資料就能測。
//!
//! 規則（擁有者 2026-11-20 點頭，#2705 改成「快滿就叫」）：
//! - 次數＝這個視窗的對話紀錄裡 `type: system`、`subtype: compact_boundary` 的筆數，只算「這次開視窗之後」（用那一筆的時間戳比開窗時間）。
//!   交接重開的新視窗是新的 session、新的對話紀錄檔，次數自然從 0 算。
//! - 輪＝已壓縮次數＋1：開窗到第 1 次壓縮是第 1 輪，第 1 到第 2 次壓縮是第 2 輪，以此類推。
//! - 觸發：輪數 ≥ N（設定的次數，2～10），而且這個視窗的上下文用量 ≥ 80%（`CONTEXT_CALL_PCT`，和畫面上紅色橫幅同一個數字）就叫夥伴交接。
//!   用量＝已用 token ÷ 這個視窗的壓縮窗（`compact_window`，預設 40 萬，不是模型的完整視窗 100 萬）。官方壓縮點約在窗的 91.8%（36.7 萬／40 萬），
//!   實測 109 次壓縮點的中位數 36.7 萬；叫點在 90%（36 萬）時越線後壓縮前剩餘呼叫中位數只有 4 次、交接多半寫不完，80%（32 萬）剩 24 次（#2835）。
//!   N=2：第 1 輪到 80% 不叫；第 2 輪到 80% 就叫（這時只壓縮過 1 次、第 2 次壓縮還沒發生，細節還在，交接檔寫得出完整的）。
//! - 每一輪只叫一次：叫了沒成功或沒接手、視窗忙到又被壓縮進下一輪，下一輪到 80% 再叫一次（存硬碟，`ledger.rs`，以輪數為鍵，重開 ASN 前後行為一致；叫的當下就記）。
//! - 等前任寫交接的時候它又被壓縮了（壓縮次數比叫它的時候多）而且交接檔還沒出現：這一輪作罷（`Tracker::abandon`）——不算失敗、不寄信、舊視窗不動，
//!   「叫過」的紀錄留著，狀態放開，下一輪到 80% 照常再叫。交接檔已經寫好的不受影響，照常交接。判斷在執行端（`partner_ops/compact.rs`）。
//! - 讀不到用量的視窗（沒有狀態檔、舊版外掛沒有讀取時間、沒有用量欄位）：退回壓縮完才叫——已壓縮次數 ≥ N 時，每一輪叫一次。
//!   讀到過的視窗偶爾一兩次讀不到（檔案寫到一半、剛好過期）不算：連續讀不到滿 10 分鐘才退回，那段時間這一輪先不叫，見 `gauge.rs`。
//! - 壓縮剛發生後，狀態檔的用量可能還是壓縮前的舊值：外掛記的讀取時間（`ctxAt`）必須比最近一筆壓縮標記晚才算數，讀數太舊就這一輪先不叫。
//! - 叫了之後：設定勾選、且 5 小時與每週額度用到設定的百分比（預設 98%）以前才自動交接；額度不夠、讀不到（一律當不確定）、設定沒勾，都只提醒。
//!   提醒不消耗該輪的「叫一次」，額度恢復後同一輪還能叫；提醒只出現在工作管理員那一欄與通知信（每一輪最多一封，寄過的輪數也存硬碟：
//!   重開 ASN、視窗暫時不在名單上，同一輪都不會再寄第二封）。
//!   提醒跟著條件走：條件不成立了（用量掉下來、進了下一輪）、或原因變了（設定改了），畫面上的提醒就跟著換掉或清掉，不會一直停著。
//! - 自動交接叫了但沒成功：寄一封失敗信（每一輪最多一封；信裡不寫原因，只說之後用量再到 90% 時會再叫它交接一次；信文在後台，尚未跟著改成 80%）。手動交接不查額度，失敗了也不耗掉該輪的「叫一次」。
use crate::bridge::alert_key::AlertKey;
use crate::key_tables::SessionIdTable;
use serde_json::Value;
use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom};
#[cfg(test)]
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;

mod busy;
mod gauge;
mod ledger;
use busy::Deferred;
use gauge::{call_ready, Gauge, Seen};
pub use ledger::{write_body, Ledger, Snapshot, LEDGER_FILE};

pub const N_MIN: u32 = 2;
pub const N_MAX: u32 = 10;
pub const N_DEFAULT: u32 = 3;
/// 上下文用量到這個百分比（含）就叫夥伴交接。和畫面上紅色橫幅的門檻同一個數字（app/ui/lib/account/context-usage.mjs 的 CONTEXT_WARN_PCT），
/// 守門測試會讀那個檔對照，兩邊不一致就紅
pub const CONTEXT_CALL_PCT: u8 = 80;
pub const QUOTA_USED_MIN: u32 = 50;
pub const QUOTA_USED_MAX: u32 = 99;
pub const QUOTA_USED_DEFAULT: u32 = 98;

pub fn clamp_quota_used(v: Option<i64>) -> u32 {
    match v {
        Some(v) => v.clamp(QUOTA_USED_MIN as i64, QUOTA_USED_MAX as i64) as u32,
        None => QUOTA_USED_DEFAULT,
    }
}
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

/// 一行對話紀錄是不是「開窗之後的壓縮標記」。時間戳讀不出來的不算（沒有證據證明是這次開窗之後）。正式程式走 `compact_mark`（要時間與壓縮前 token 數），這支給測試用
#[cfg(test)]
pub fn is_compact_line(line: &str, since_ms: u64) -> bool {
    compact_mark(line, since_ms).is_some()
}

/// 一筆開窗之後的壓縮標記：時間，以及「自動壓縮」那一筆記下的壓縮前 token 數（`compactMetadata.preTokens`，#2835 B）
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Mark {
    ms: u64,
    /// 只有 `trigger` 是 `auto` 而且 `preTokens` 是正整數才有；手動 `/compact`（常在用量很低時下）、舊版沒有這兩欄的都是 None
    auto_pre: Option<u64>,
}

fn codex_mark(line: &str, since_ms: u64) -> Option<Mark> {
    let v = serde_json::from_str::<Value>(line.trim()).ok().filter(|v| v["type"] == "compacted")?;
    let ms = v["timestamp"].as_str().and_then(ts_ms).filter(|ts| *ts >= since_ms)?;
    Some(Mark { ms, auto_pre: None })
}

fn compact_mark(line: &str, since_ms: u64) -> Option<Mark> {
    if line.contains("\"type\":\"compacted\"") {
        return codex_mark(line, since_ms);
    }
    if !line.contains("compact_boundary") {
        return None;
    }
    let v = serde_json::from_str::<Value>(line.trim()).ok()?;
    if v.get("type").and_then(Value::as_str) != Some("system") || v.get("subtype").and_then(Value::as_str) != Some("compact_boundary") {
        return None;
    }
    let ms = v.get("timestamp").and_then(Value::as_str).and_then(ts_ms).filter(|ts| *ts >= since_ms)?;
    let meta = v.get("compactMetadata");
    let auto = meta.and_then(|m| m.get("trigger")).and_then(Value::as_str) == Some("auto");
    let auto_pre = meta.filter(|_| auto).and_then(|m| m.get("preTokens")).and_then(Value::as_u64).filter(|n| *n > 0);
    Some(Mark { ms, auto_pre })
}

pub(crate) fn ts_ms(s: &str) -> Option<u64> {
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
    /// 最近一筆壓縮標記的時間（毫秒）；還沒有是 0。用量讀數要比它新才算數（`gauge.rs`）
    pub last_ms: u64,
    /// 最近一筆「自動壓縮」標記的壓縮前 token 數＝這個視窗實際壓縮的點（#2835 B 校準壓縮窗用）；沒有、或只壓縮過手動的是 None。
    /// 只收自動：手動 `/compact` 常在用量很低時下，收進來會把窗拉低；也不取最大：視窗被縮小後，舊的大值會讓校準卡在高處
    pub pre_auto: Option<u64>,
}

impl Progress {
    pub fn new(path: PathBuf) -> Progress {
        Progress { path, offset: 0, count: 0, last_ms: 0, pre_auto: None }
    }

    /// 讀新增的完整行並累計；檔案比上次短（被換掉了）就從頭數。只吃到最後一個換行，寫到一半的行下次再看
    pub fn advance(&mut self, since_ms: u64) -> std::io::Result<u32> {
        let mut f = std::fs::File::open(&self.path)?;
        let len = f.metadata()?.len();
        if len < self.offset {
            self.offset = 0;
            self.count = 0;
            self.last_ms = 0;
            self.pre_auto = None;
        }
        f.seek(SeekFrom::Start(self.offset))?;
        let mut buf = Vec::new();
        f.take(len - self.offset).read_to_end(&mut buf)?;
        let Some(end) = buf.iter().rposition(|b| *b == b'\n') else { return Ok(self.count) };
        let text = String::from_utf8_lossy(&buf[..=end]);
        for m in text.lines().filter_map(|l| compact_mark(l, since_ms)) {
            self.count += 1;
            self.last_ms = self.last_ms.max(m.ms);
            // 紀錄檔是依時間往下寫的，後面的自動標記就是最近的；手動的不取代（auto_pre 是 None 就略過）
            if m.auto_pre.is_some() {
                self.pre_auto = m.auto_pre;
            }
        }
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
    PaidByUse { usable: bool },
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

/// 這個視窗是不是可能用自訂設定資料夾：**看得到才算自訂，看不到就當一般設定**——任何一個來源看得到就算：
/// ASN 自己的環境（ASN 開的視窗繼承它）、視窗與它外殼的命令列、Linux 上視窗自己的環境。
/// ASN 讀不到別的程序在 Windows 上的環境變數，所以「視窗自己的環境偷偷設了」在 Windows 上看不到、會被當一般設定（殘留風險）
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
    Quota { which: &'static str, pct: u32, limit: u32 },
    NoBalance,
    Unknown,
    /// 設定沒勾
    Off,
    /// 自動交接做了但沒成功（狀態用；寄信走 `MailKind::FailedRetry`）
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hold {
    Quota,
    Unknown,
}

impl Hold {
    pub fn of(why: &Why) -> Option<Hold> {
        match why {
            Why::Quota { .. } | Why::NoBalance => Some(Hold::Quota),
            Why::Unknown => Some(Hold::Unknown),
            Why::Off | Why::Failed => None,
        }
    }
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

/// 外掛狀態檔給的上下文用量：用量（%）與那個用量是什麼時候讀的（毫秒，狀態檔的 `ctxAt`）
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ctx {
    pub pct: u8,
    pub at: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Win {
    pub sid: String,
    pub name: String,
    pub count: u32,
    pub custom_config: bool,
    pub context: Option<Ctx>,
    pub last_compact_ms: u64,
    pub own_quota: Option<Quota>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum MailKind {
    Auto { pct5: Option<u32> },
    Remind(Why),
    /// 這一輪叫了、這次自動交接沒成功：之後用量再到 80% 時會再叫它交接一次（信裡不寫原因：後台不知道換班為什麼沒成功）
    FailedRetry,
    /// 自動交接把舊視窗關了、新視窗沒確認出現（#3065）
    Unconfirmed,
}

/// 輪＝已壓縮次數＋1
pub fn round_of(count: u32) -> u32 {
    count.saturating_add(1)
}

#[derive(Clone, Debug, PartialEq)]
pub enum Act {
    /// 開始交接（auto＝自動；false＝手動，不查額度、也不寄信）。`ctx_pct`＝觸發當下讀到的上下文用量（%），
    /// 沒有可信的讀數（讀不到、退回壓縮完才叫、壓縮後還沒重讀）就是 None；請夥伴交接的文字用它與 `count` 說明現況
    Handover { sid: String, name: String, count: u32, auto: bool, pct5: Option<u32>, ctx_pct: Option<u8> },
    /// `n` 是設定的次數（「壓縮 N 次自動交接」），通知文字要用它，不是 `count`（實際壓了幾次）
    Mail { sid: String, name: String, count: u32, kind: MailKind, n: u32 },
    Hold { sid: String, name: String, count: u32, why: Why },
}

#[derive(Clone, Debug)]
struct S {
    phase: Phase,
    count: u32,
    name: String,
    auto: bool,
    pct5: Option<u32>,
    /// 最近一輪設定的次數，交接做完（`finish`）寄信時要帶
    n: u32,
    /// 自動叫之前紀錄裡的輪數：叫了卻沒動手（`postpone`）時還原
    called_before: u32,
    /// 自動叫之前已經連續幾次遇到那位在忙，以及這次是什麼時候叫的（`postpone` 用，見 busy.rs）
    busy: u32,
    called_at: u64,
}

#[derive(Default, Debug)]
pub struct Tracker {
    sess: SessionIdTable<S>,
    /// 每個對話最後一次叫夥伴交接是在第幾輪、交接成功了沒有（存硬碟，見 ledger.rs）
    ledger: Ledger,
    /// 每個視窗這一輪看過的用量讀數（只在記憶體，見 gauge.rs）
    seen: SessionIdTable<Seen>,
    /// 上次叫了卻沒動手的視窗：排在沒延後的後面、彼此間最久沒被叫的在前，別讓誰一直佔著「一輪一個」的名額；連續忙的要隔一陣子才再叫
    deferred: SessionIdTable<Deferred>,
    defer_seq: u64,
    held: SessionIdTable<Hold>,
}

/// 這一輪的判斷輸入
pub struct Input<'a> {
    pub wins: &'a [Win],
    pub enabled: bool,
    pub n: u32,
    pub quota_used_pct: u32,
    pub quota: &'a Quota,
    /// 本人在工作管理員按了「交接」的視窗的對話編號（`Win::sid`）：同名的兩個視窗只交接按的那一個
    pub manual: &'a [String],
    /// 現在的時間（毫秒）：記叫的時間、清舊紀錄
    pub now: u64,
}

fn pct(v: f64) -> u32 {
    v.floor().clamp(0.0, 100.0) as u32
}

/// 叫夥伴交接的時候，要自動交接還是只提醒（純判斷；額度不是 Known 一律不自動）
pub fn judge(enabled: bool, quota: &Quota, quota_used_pct: u32) -> Result<Option<u32>, Why> {
    if !enabled {
        return Err(Why::Off);
    }
    let limit = clamp_quota_used(Some(i64::from(quota_used_pct)));
    let min_left = f64::from(100 - limit);
    match quota {
        Quota::Unknown => Err(Why::Unknown),
        Quota::PaidByUse { usable } => usable.then_some(None).ok_or(Why::NoBalance),
        Quota::WeeklyOnly { week } => {
            if *week < min_left {
                Err(Why::Quota { which: "每週", pct: pct(*week), limit })
            } else {
                Ok(None)
            }
        }
        Quota::Known { five, week } => {
            if *five < min_left {
                Err(Why::Quota { which: "5 小時", pct: pct(*five), limit })
            } else if *week < min_left {
                Err(Why::Quota { which: "每週", pct: pct(*week), limit })
            } else {
                Ok(Some(pct(*five)))
            }
        }
    }
}

impl Tracker {
    /// 重開 ASN 後接上硬碟讀回來的「叫過哪一輪」紀錄
    pub fn with_ledger(ledger: Ledger) -> Tracker {
        Tracker { ledger, ..Tracker::default() }
    }

    /// 紀錄有改過、還沒存檔（只有測試用；正式程式看 `ledger_snapshot`）
    #[cfg(test)]
    pub fn ledger_dirty(&self) -> bool {
        self.ledger.is_dirty()
    }

    /// 取快照＋寫檔＋回報一氣呵成（只有測試用；正式程式鎖內取快照、鎖外寫，見 `PartnerOps::write_flush`）
    #[cfg(test)]
    pub fn save_ledger(&mut self, file: &Path) -> Result<(), String> {
        self.ledger.save(file)
    }

    /// 鎖內取好要寫的存檔內容（寫檔放鎖外做，見 `Ledger::snapshot`）
    pub fn ledger_snapshot(&self) -> Result<Option<Snapshot>, String> {
        self.ledger.snapshot()
    }

    /// 那一版存檔寫好了（見 `Ledger::saved`）
    pub fn ledger_saved(&mut self, rev: u64) {
        self.ledger.saved(rev);
    }

    /// 這個對話最後一次叫夥伴交接是在第幾輪（沒有紀錄是 0）
    pub fn last_called(&self, sid: &str) -> u32 {
        AlertKey::of(None, Some(sid)).and_then(|k| self.ledger.get(&k)).map_or(0, |r| r.round)
    }

    pub fn step(&mut self, i: &Input) -> Vec<Act> {
        let mut acts = Vec::new();
        // 一輪最多自動交接 1 個視窗：同時開好幾個新視窗太吵，其餘達標的留到下一輪（維持原狀態，不標交接中）
        let mut auto_taken = false;
        let live: HashSet<&str> = i.wins.iter().map(|w| w.sid.as_str()).collect();
        // 視窗不在了就忘掉（交接中的留著；做完的記在 `ledger`，免得名單閃一下又出現時重複觸發）
        self.sess.retain(|sid, s| live.contains(sid.as_str()) || s.phase == Phase::Handing);
        self.seen.retain(|sid, _| live.contains(sid.as_str()));
        self.held.retain(|sid, _| live.contains(sid.as_str()));
        let live_keys: HashSet<AlertKey> = i.wins.iter().filter_map(|w| AlertKey::of(None, Some(&w.sid))).collect();
        self.ledger.prune(i.now, &live_keys);
        let mut order: Vec<&Win> = i.wins.iter().collect();
        order.sort_by_key(|w| self.deferred.get(&w.sid).map_or(0, |d| d.seq));
        self.deferred.retain(|sid, _| live.contains(sid.as_str()));
        for w in order {
            // 對話編號格式不對＝沒有鍵，沒辦法記「叫過哪一輪」，不自動交接（掃描那一關已經擋掉這種編號，這裡只是保險）
            let Some(key) = AlertKey::of(None, Some(&w.sid)) else { continue };
            // 輪數倒退＝這個視窗重新算過（新開窗、喚醒舊對話，壓縮次數從 0 重來）：叫過、寄過提醒信、已交接成功的紀錄全部作廢。
            // 要放在「已交接成功就略過」之前：交接成功過的舊對話被喚醒後，不然會永遠被略過、再也不叫
            let round = round_of(w.count);
            self.ledger.forget_if_ahead(&key, round);
            if self.ledger.get(&key).is_some_and(|r| r.done) {
                continue;
            }
            let s = self.sess.entry(w.sid.clone()).or_insert(S { phase: Phase::Counting, count: 0, name: w.name.clone(), auto: false, pct5: None, n: i.n, called_before: 0, busy: 0, called_at: 0 });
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
                // 用量只在讀取時間比最近一次壓縮新時才說（壓縮前的舊值不能當現況）
                let ctx_pct = w.context.filter(|c| c.at > w.last_compact_ms).map(|c| c.pct);
                acts.push(Act::Handover { sid: w.sid.clone(), name: w.name.clone(), count: w.count, auto: false, pct5: None, ctx_pct });
                continue;
            }
            // 這一輪還沒到時候（輪數不夠、用量還沒到 80%、讀數是壓縮前的舊值、剛讀不到），或這一輪已經叫過了：不叫，等下一輪。
            // 之前的提醒（額度不夠、讀不到額度、設定沒勾）跟著條件一起清掉：用量掉下來、進了下一輪，畫面就不再停在「請交接」。
            // 例外：以前叫過沒成功的（重開 ASN 前叫的也算），畫面上維持「請交接」
            let gauge = self.seen.entry(w.sid.clone()).or_default().read(i.now, w.context, w.last_compact_ms);
            let ctx_pct = if let Gauge::Pct(p) = gauge { Some(p) } else { None };
            if !call_ready(gauge, w.count, i.n) || self.ledger.called(&key, round) {
                s.phase = if self.ledger.get(&key).is_some_and(|r| r.round > 0) { Phase::Remind(Why::Failed) } else { Phase::Counting };
                continue;
            }
            let q = if w.custom_config { &Quota::Unknown } else { w.own_quota.as_ref().unwrap_or(i.quota) };
            let verdict = judge(i.enabled, q, i.quota_used_pct);
            if verdict.is_ok() {
                self.held.remove(&w.sid);
            }
            match verdict {
                Ok(_) if auto_taken || self.deferred.get(&w.sid).is_some_and(|d| d.backing_off(i.now)) => {}
                Ok(pct5) => {
                    auto_taken = true;
                    s.phase = Phase::Handing;
                    s.auto = true;
                    s.pct5 = pct5;
                    // 叫的當下就記：交接做到一半 ASN 被關掉，重開後這一輪也算叫過
                    s.called_before = self.ledger.get(&key).map_or(0, |r| r.round);
                    s.busy = self.deferred.remove(&w.sid).map_or(0, |d| d.times);
                    s.called_at = i.now;
                    self.ledger.mark_called(key, round, i.now);
                    acts.push(Act::Handover { sid: w.sid.clone(), name: w.name.clone(), count: w.count, auto: true, pct5, ctx_pct });
                }
                Err(why) => {
                    s.phase = Phase::Remind(why.clone());
                    let hold = Hold::of(&why).filter(|h| self.held.get(&w.sid) != Some(h));
                    // 每一輪最多寄一封：寄過的輪數記在存檔裡，ASN 重開、視窗暫時不在名單上都不會再寄第二封
                    if !self.ledger.mailed(&key, round) {
                        self.ledger.mark_mailed(key, round, i.now);
                        acts.push(Act::Mail { sid: w.sid.clone(), name: w.name.clone(), count: w.count, kind: MailKind::Remind(why.clone()), n: i.n });
                    }
                    if let Some(h) = hold {
                        self.held.insert(w.sid.clone(), h);
                        acts.push(Act::Hold { sid: w.sid.clone(), name: w.name.clone(), count: w.count, why });
                    }
                }
            }
        }
        acts
    }

    /// 交接做完：
    /// - 成功→記成已交接（自動的寄「已自動交接」信）；
    /// - 自動失敗→寄「這次沒成功、之後用量再到 90%（信文在後台，尚未跟著改成 80%）時會再叫它交接一次」那一封（每一輪最多一封，因為每一輪只叫一次）；
    ///   寄不寄信跟之前有沒有寄過額度提醒無關；
    /// - 手動失敗→不耗掉該輪的「叫一次」，也不寄信，狀態回到按「交接」之前的樣子。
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
                self.ledger.mark_done(key, round_of(count), now);
            }
            return auto.then(|| Act::Mail { sid: sid.to_string(), name, count, kind: MailKind::Auto { pct5 }, n });
        }
        if !auto {
            let called = key.and_then(|k| self.ledger.get(&k)).is_some_and(|r| r.round > 0);
            s.phase = if called { Phase::Remind(Why::Failed) } else { Phase::Counting };
            return None;
        }
        s.phase = Phase::Remind(Why::Failed);
        Some(Act::Mail { sid: sid.to_string(), name, count, kind: MailKind::FailedRetry, n })
    }

    /// 交接作罷（#2705）：等前任寫交接的時候它又被壓縮了、交接檔還沒寫出來，這一次先不交接。
    /// 不算失敗：不寄信、舊視窗沒動；「這一輪叫過了」的紀錄原樣留著（同一輪不會再叫），狀態放開——
    /// 叫過的回到「請交接」（和手動失敗同一個樣子），沒叫過的（手動、沒有紀錄）回到只顯示次數。
    /// 之後視窗進了下一輪、用量到 80%，照 `step` 的一般規則再叫一次
    pub fn abandon(&mut self, sid: &str) {
        let Some(s) = self.sess.get_mut(sid) else { return };
        if s.phase != Phase::Handing {
            return;
        }
        let called = AlertKey::of(None, Some(sid)).and_then(|k| self.ledger.get(&k)).is_some_and(|r| r.round > 0);
        s.phase = if called { Phase::Remind(Why::Failed) } else { Phase::Counting };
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

/// 按了「交接」之後電腦端的答覆
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ManualAnswer {
    /// 開始交接了
    Started,
    /// 那位正在處理另一個操作，這次沒有交接
    Busy,
    /// 找不到可以交接的視窗
    Gone,
}

/// 一次按「交接」的兩端：`id` 讓逾時的人認得出隊裡哪一個是自己的
pub struct ManualReply {
    id: u64,
    tx: tokio::sync::oneshot::Sender<ManualAnswer>,
}

pub struct ManualWait {
    id: u64,
    rx: tokio::sync::oneshot::Receiver<ManualAnswer>,
}

pub fn manual_pair() -> (ManualReply, ManualWait) {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let (tx, rx) = tokio::sync::oneshot::channel();
    (ManualReply { id, tx }, ManualWait { id, rx })
}

/// 一個對話的手動交接請求，和在等答覆的人
pub type ManualAsk = (String, Vec<ManualReply>);

/// 巡檢這麼久都沒來拿請求（內建收發室沒在跑）就撤掉
pub const MANUAL_WAIT: std::time::Duration = std::time::Duration::from_secs(30);

static MANUAL: Mutex<Vec<ManualAsk>> = Mutex::new(Vec::new());
static VIEW: Mutex<Option<SessionIdTable<RowView>>> = Mutex::new(None);

/// 工作管理員按「交接」：記下那個視窗現在的對話編號（命令入口問夥伴目錄得來，不是名字），下一輪由內建收發室驗證後執行
pub fn request_manual(session: &crate::partner::id::SessionId) -> ManualWait {
    // 沒排進去的（太長、排太多）送端直接丟掉，等的人會收到「沒有交接」
    let (reply, answer) = manual_pair();
    let sid = session.to_string();
    if sid.chars().count() > 80 {
        return answer;
    }
    let mut q = MANUAL.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, waiting)) = q.iter_mut().find(|(s, _)| *s == sid) {
        waiting.push(reply);
    } else if q.len() < 50 {
        q.push((sid, vec![reply]));
    }
    answer
}

pub fn take_manual() -> Vec<ManualAsk> {
    std::mem::take(&mut *MANUAL.lock().unwrap_or_else(|e| e.into_inner()))
}

/// 把答覆交給在等的人
pub fn answer_manual(waiting: Vec<ManualReply>, answer: ManualAnswer) {
    for reply in waiting {
        let _ = reply.tx.send(answer); // 按鈕那邊已經不等了就算了
    }
}

/// 等答覆：`Ok(true)`＝那位在忙、這次沒交接；`Ok(false)`＝開始交接了；`Err`＝沒有交接。
/// 超過 `wait` 自己那一筆還排在隊裡就撤掉（之後不會冷不防才交接；同一對話別人排的不動）；巡檢已經拿走的就等它答
pub async fn manual_outcome(sid: &str, answer: ManualWait, wait: std::time::Duration) -> Result<bool, String> {
    manual_outcome_in(&MANUAL, sid, answer, wait).await
}

/// 本體；隊伍由呼叫端給（測試用自己的一列，不被別的巡檢拿走）
pub(crate) async fn manual_outcome_in(queue: &Mutex<Vec<ManualAsk>>, sid: &str, answer: ManualWait, wait: std::time::Duration) -> Result<bool, String> {
    let ManualWait { id, mut rx } = answer;
    let got = match tokio::time::timeout(wait, &mut rx).await {
        Ok(got) => got,
        Err(_) => {
            {
                let mut q = queue.lock().unwrap_or_else(|e| e.into_inner());
                let mut withdrawn = false;
                q.retain_mut(|(s, waiting)| {
                    if s != sid {
                        return true;
                    }
                    let before = waiting.len();
                    waiting.retain(|r| r.id != id);
                    withdrawn |= waiting.len() != before;
                    !waiting.is_empty()
                });
                if withdrawn {
                    return Err("內建收發室沒有來拿這個交接請求，已撤掉".into());
                }
            }
            rx.await
        }
    };
    match got {
        Ok(ManualAnswer::Busy) => Ok(true),
        Ok(ManualAnswer::Started) => Ok(false),
        Ok(ManualAnswer::Gone) | Err(_) => Err("找不到可以交接的視窗，這次沒有交接".into()),
    }
}

pub fn publish_view(v: SessionIdTable<RowView>) {
    *VIEW.lock().unwrap_or_else(|e| e.into_inner()) = Some(v);
}

/// 這個視窗目前數到的壓縮次數；橋還沒數過回 None（不是 0：畫面要顯示「—」，不能寫成「壓縮 0」）
pub fn count_of(sid: &str) -> Option<u32> {
    VIEW.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(sid)).map(|r| r.count)
}

/// 工作管理員用：給一列 Claude 視窗（sessionId）取它的壓縮次數與狀態；還沒數過回 None（畫面顯示「—」）
pub fn row_json(sid: &str) -> Value {
    let g = VIEW.lock().unwrap_or_else(|e| e.into_inner());
    match g.as_ref().and_then(|m| m.get(sid)) {
        Some(r) => serde_json::json!({ "count": r.count, "state": r.state }),
        None => Value::Null,
    }
}

pub const REMIND_NO_BALANCE: &str = "remind_no_balance";

/// 交給後台 compact_notice 的欄位：(kind, reason, pct)
pub fn mail_fields(k: &MailKind) -> (&'static str, Option<&'static str>, Option<u32>) {
    match k {
        MailKind::Auto { pct5 } => ("auto", None, *pct5),
        MailKind::Remind(Why::Quota { which, pct, .. }) => ("remind_quota", Some(which), Some(*pct)),
        MailKind::Remind(Why::Unknown) => ("remind_unknown", None, None),
        MailKind::Remind(Why::NoBalance) => (REMIND_NO_BALANCE, None, None),
        MailKind::Remind(Why::Off) => ("remind_off", None, None),
        // 舊橋寄的種類：新橋失敗改寄下面那一種（每一輪叫了沒成功寄一封），後台仍認得它
        MailKind::Remind(Why::Failed) => ("remind_failed", None, None),
        MailKind::FailedRetry => ("remind_failed_retry", None, None),
        MailKind::Unconfirmed => ("auto_noshow", None, None),
    }
}

/// 這一刻的額度：設備頁那份「目前登入帳號」的讀數（讀不到、過期、自訂設定資料夾都是 Unknown）
pub fn quota_now(now_ms: i64) -> (Quota, Option<String>) {
    let home = crate::claude_accounts::claude_home();
    let (view, why) = crate::claude_quota::state_view_why(&home, crate::claude_dirs::env_value());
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
mod tests_abandon;
#[cfg(test)]
mod tests_busy;
#[cfg(test)]
mod tests_calibrate;
#[cfg(test)]
mod tests_hold;
#[cfg(test)]
mod tests_ledger;
#[cfg(test)]
mod tests_manual;
#[cfg(test)]
mod tests_postpone;
#[cfg(test)]
mod tests_retry;
#[cfg(test)]
mod tests_rounds;

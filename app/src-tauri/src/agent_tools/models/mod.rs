//! 各家 AI CLI「現在能選哪些型號」的探測（#2353 第①階段）。統一結構、統一逾時、統一快取：
//!
//! | 家 | 指令 | 逾時 |
//! |---|---|---|
//! | pi（`"pi"`） | `pi --list-models`（表格；只列已設好憑證的提供者） | 10 秒 |
//! | agy（`"gemini"`） | `agy models`（stdout 每行「代號<Tab>顯示名」） | 10 秒（切換驗證另用 20 秒） |
//! | Codex（`"codex"`） | `codex debug models`（JSON，不用登入、不開 session）；只列 `visibility == "list"` | 10 秒 |
//! | Grok（`"grok"`） | `grok models`（stdout 第一行是登入狀態；**未登入也是結束碼 0、照樣列一組型號**，所以第一行寫未登入就不當可用） | 10 秒 |
//! | Claude（`"claude"`） | **沒有列型號的指令**：固定回「讀不到」，絕不寫死清單 | — |
//!
//! 快取：成功 10 分鐘、失敗只記 1 分鐘（不要每次回報都重打壞掉的指令）；`snapshot` 只讀快取、不等，
//! 過期或還沒有時在背景重查一次（同時只跑一個），所以第一次回報不會卡住。
//! 結果裡的 `reason` 是給 log 看的，**序列化時一定不輸出**（`#[serde(skip)]`）：上傳的只有固定代碼 `code`，畫面上的白話字由前端依 status／code 決定。
//! 隱私：只收代號與顯示名，不碰路徑、憑證、帳號、原因原文。
//!
//! 摘要裡的形狀（`models` 陣列，每家一筆；與後台 `sanitizeModels` 收的完全一致）：
//! `{vendor, status, code?, stale?, age_s?, models:[{id,name}]}`。status：ok／unavailable／error／pending；
//! pending＝第一次還沒有結果（讀取中）；stale＝重查失敗、沿用上次的清單（status 仍是 ok，code 是這次失敗的原因，age_s＝這份清單距今幾秒）。
//! `partial`（#2353 第④階段，false 不輸出）＝這家的清單不保證完整（Codex 只列可選的型號，預設用的可能不在裡面）；
//! 目前只走本機的 `agent_models` 回應給本機對話框用，後台 sanitize 尚未放行這個欄位（遠端開放 Codex 時要一起放行）。
mod parse;
pub mod query;
mod redact;
mod run;

pub use redact::{mask_reason, mask_text};
pub use crate::model_id::{valid_model_id, MODEL_ID_PATTERN};
pub use parse::{grok_help_has, parse_agy, parse_codex, parse_pi, MAX_MODELS, REPORT_FLOOR_BYTES, REPORT_MAX_BYTES, REPORT_MAX_MODELS};
pub(crate) use parse::{push_unique, strip_bom};
pub use run::{run, run_blocking, run_with_input, RunFail, Spawn};

use crate::vendor_adapter::{ModelList, VendorAdapter};
use crate::vendor_agy::Agy;
use crate::vendor_codex::Codex;
use crate::vendor_grok::Grok;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::OsString;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// 單次探測最多等多久
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
/// 成功的結果記多久
pub const OK_TTL: Duration = Duration::from_secs(600);
/// 失敗（讀不到、出錯）的結果記多久
pub const FAIL_TTL: Duration = Duration::from_secs(60);
/// 「沒安裝」記多久：不用每分鐘白查一次，但使用者裝好後也不能等太久
pub const NOT_INSTALLED_TTL: Duration = Duration::from_secs(600);
/// 回報時 pi 的每家上限（與後台一致；其他家用 `REPORT_MAX_MODELS`）。pi 要與 `pi_models`（200 筆）並行一版，不能比它少
pub const PI_REPORT_MAX_MODELS: usize = 200;
/// `age_s` 的上限（與後台一致：一年）
const AGE_S_MAX: u64 = 31_536_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ModelEntry {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    /// 讀到了（至少一筆）
    Ok,
    /// 這家沒有列型號的方式、沒安裝、或 CLI 沒列出任何型號
    Unavailable,
    /// 該讀卻失敗了（逾時、非 0 結束、輸出壞掉…）
    Error,
    /// 第一次還沒有任何結果（讀取中；清單一定是空的）
    Pending,
}

/// 固定代碼：只有這幾個值會上雲（原因原文留在本機 log）。與後台 `MODEL_CODE` 逐字相同
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Code {
    Ok,
    NotInstalled,
    NotLoggedIn,
    Timeout,
    TooLarge,
    ParseFailed,
    SpawnFailed,
    Unsupported,
}

impl Code {
    pub const ALL: [Code; 8] = [Code::Ok, Code::NotInstalled, Code::NotLoggedIn, Code::Timeout, Code::TooLarge, Code::ParseFailed, Code::SpawnFailed, Code::Unsupported];
    /// 與序列化出去的字串相同（寫 log 用）
    pub fn as_str(self) -> &'static str {
        match self {
            Code::Ok => "ok",
            Code::NotInstalled => "not_installed",
            Code::NotLoggedIn => "not_logged_in",
            Code::Timeout => "timeout",
            Code::TooLarge => "too_large",
            Code::ParseFailed => "parse_failed",
            Code::SpawnFailed => "spawn_failed",
            Code::Unsupported => "unsupported",
        }
    }
}

/// 讀取失敗 → 固定代碼。結束碼不是 0、讀到一半出 IO 錯誤，都是「CLI 起來了但沒給出結果」，歸 spawn_failed（解析不出來才是 parse_failed）
pub fn code_of(e: &RunFail) -> Code {
    match e {
        RunFail::Timeout => Code::Timeout,
        RunFail::TooLarge => Code::TooLarge,
        RunFail::Spawn(_) | RunFail::Exit(_) | RunFail::Io(_) => Code::SpawnFailed,
    }
}

#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct VendorModels {
    pub vendor: String,
    pub status: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<Code>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub stale: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub age_s: Option<u64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub partial: bool,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub efforts: BTreeMap<String, Vec<String>>,
    pub models: Vec<ModelEntry>,
    #[serde(skip)]
    pub reason: String,
}

/// 手寫：`{:?}` 不印原因原文（可能帶路徑、帳號、金鑰），只說有幾個字；要看原因請走 `failure_log_line`（遮罩過）
impl std::fmt::Debug for VendorModels {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("VendorModels")
            .field("vendor", &self.vendor)
            .field("status", &self.status)
            .field("code", &self.code)
            .field("stale", &self.stale)
            .field("age_s", &self.age_s)
            .field("partial", &self.partial)
            .field("efforts", &self.efforts)
            .field("models", &self.models)
            .field("reason", &format_args!("<已遮蔽 {} 字>", self.reason.chars().count()))
            .finish()
    }
}

/// 探測沒讀到型號時寫進本機 ui.log 的那一行：廠牌、狀態、固定代碼、遮罩後的原因。
/// 讀到了（code＝ok）與讀取中（pending）不寫；沿用舊清單（status 仍是 ok、code 是失敗原因）要寫
pub fn failure_log_line(v: &VendorModels) -> Option<String> {
    let code = v.code?;
    if code == Code::Ok || v.status == Status::Pending {
        return None;
    }
    let status = match v.status {
        Status::Ok => "ok",
        Status::Unavailable => "unavailable",
        Status::Error => "error",
        Status::Pending => "pending",
    };
    let stale = if v.stale { " stale=true" } else { "" };
    Some(format!("[型號探測] vendor={} status={status} code={}{stale} reason={}", v.vendor, code.as_str(), mask_reason(&v.reason)))
}

impl VendorModels {
    fn new(v: Vendor, status: Status, code: Option<Code>, models: Vec<ModelEntry>, reason: impl Into<String>) -> Self {
        VendorModels { vendor: v.id().into(), status, code, stale: false, age_s: None, partial: false, efforts: BTreeMap::new(), models, reason: reason.into() }
    }
    pub fn unavailable(v: Vendor, code: Code, reason: impl Into<String>) -> Self {
        Self::new(v, Status::Unavailable, Some(code), vec![], reason)
    }
    pub fn error(v: Vendor, code: Code, reason: impl Into<String>) -> Self {
        Self::new(v, Status::Error, Some(code), vec![], reason)
    }
    /// 第一次還沒有結果（讀取中）
    pub fn pending(v: Vendor) -> Self {
        Self::new(v, Status::Pending, None, vec![], "尚未讀取")
    }
    /// 一家的原始輸出 → 結果。**有輸出卻一筆都解析不出來＝解析失敗**（error／parse_failed），不能叫人去登入；
    /// 只有真的沒輸出（去掉空白與 BOM 後是空的）才算「沒列出任何型號」。Codex 不需要登入，空清單一律是解析失敗
    pub fn from_text(v: Vendor, text: &str) -> Self {
        let blank = text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}').is_empty();
        // 每家明列、不留萬用分支：新增廠牌時編譯器會逼著決定怎麼解析，不會默默套 Codex 的 JSON 解析器
        let list = match v {
            Vendor::Claude => return claude_unsupported(),
            Vendor::Pi => parse_pi(text),
            Vendor::Gemini => parse_agy(text),
            Vendor::Muse => crate::muse_models::parse_muse(text),
            Vendor::Minimax => return serde_json::from_str(text).map_or_else(|e| Self::error(v, Code::ParseFailed, e.to_string()), |a| crate::minimax_models::models_from(&a)),
            Vendor::Codex => match parse_codex(text) {
                Ok(l) => l,
                Err(e) => return Self::error(v, Code::ParseFailed, e),
            },
            Vendor::Grok => match parse::parse_grok(text) {
                Ok(g) => g.models,
                Err(parse::GrokFail::NotLoggedIn) => return Self::unavailable(v, Code::NotLoggedIn, "grok models 第一行說還沒登入（照樣列了型號，但不當成可用清單）"),
                Err(parse::GrokFail::Unsupported) => return Self::unavailable(v, Code::Unsupported, "這個版本的 grok 沒有 models 指令（版本太舊）"),
                Err(parse::GrokFail::Unreadable(e)) => return Self::error(v, Code::ParseFailed, e),
            },
        };
        if !list.is_empty() {
            let mut r = Self::from_list(v, list);
            r.partial = v == Vendor::Codex;
            if v == Vendor::Codex {
                r.efforts = parse::codex_efforts(text, &r.models);
            }
            return r;
        }
        if v == Vendor::Codex {
            return Self::error(v, Code::ParseFailed, "輸出是合法的 JSON，但沒有可列出的型號");
        }
        if blank {
            return Self::from_list(v, list);
        }
        Self::error(v, Code::ParseFailed, format!("{} 有輸出（{} 字）但一筆型號都解析不出來", v.binary(), text.chars().count()))
    }
    /// 解析完的結果：空的算 Unavailable（多半是還沒登入）。**只給「真的沒輸出」用**，有輸出的走 `from_text`
    pub(crate) fn listed(v: Vendor, list: Vec<ModelEntry>) -> Self {
        Self::from_list(v, list)
    }
    fn from_list(v: Vendor, list: Vec<ModelEntry>) -> Self {
        if list.is_empty() {
            Self::unavailable(v, Code::NotLoggedIn, "CLI 沒有列出任何型號（可能還沒登入）")
        } else {
            Self::new(v, Status::Ok, Some(Code::Ok), list, "")
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Vendor {
    Claude,
    Codex,
    Gemini,
    Grok,
    Minimax,
    Muse,
    Pi,
}

impl Vendor {
    pub const ALL: [Vendor; 7] = [Vendor::Claude, Vendor::Codex, Vendor::Gemini, Vendor::Grok, Vendor::Minimax, Vendor::Muse, Vendor::Pi];
    fn offered(muse_code: bool) -> Vec<Vendor> {
        Self::ALL.into_iter().filter(|v| muse_code || *v != Vendor::Muse).collect()
    }
    pub fn here() -> Vec<Vendor> {
        Self::offered(crate::launch::profiles::muse_code_wanted())
    }
    pub fn id(self) -> &'static str {
        match self {
            Vendor::Claude => "claude",
            Vendor::Codex => "codex",
            Vendor::Gemini => "gemini",
            Vendor::Grok => "grok",
            Vendor::Minimax => "minimax",
            Vendor::Muse => "muse",
            Vendor::Pi => "pi",
        }
    }
    fn binary(self) -> &'static str {
        match self {
            Vendor::Claude => "claude",
            Vendor::Codex => "codex",
            Vendor::Gemini => "agy",
            Vendor::Grok => "grok",
            Vendor::Minimax => "mcode",
            Vendor::Muse => "muse",
            Vendor::Pi => "pi",
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// 快取（單一飛行：同一家同時只重查一次）
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Default)]
pub struct ProbeCache {
    slots: Mutex<HashMap<Vendor, Slot>>,
    busy: Mutex<HashSet<Vendor>>,
}

/// 搶到「這家正在重查」的旗標；放掉（包括重查中途 panic）旗標就自動收回
pub struct Claim {
    cache: &'static ProbeCache,
    vendor: Vendor,
}

impl Claim {
    pub fn finish(self, value: VendorModels) {
        self.cache.put(self.vendor, value, Instant::now());
    }
}

impl Drop for Claim {
    fn drop(&mut self) {
        self.cache.busy.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.vendor);
    }
}

/// 快取的一格。`at`＝這格寫入的時間（TTL 從這算）；`ok_at`＝清單上次成功讀到的時間（stale 時比 `at` 早，算 `age_s` 用）。
/// 沿用舊清單（`value.stale`）也只記 1 分鐘，很快再試
struct Slot {
    at: Instant,
    ok_at: Instant,
    value: VendorModels,
}

fn ttl_for(slot: &Slot) -> Duration {
    match (slot.value.status, slot.value.code) {
        (Status::Ok, _) if !slot.value.stale => OK_TTL,
        (Status::Unavailable, Some(Code::NotInstalled)) => NOT_INSTALLED_TTL,
        (_, Some(code)) if slot.value.vendor == Vendor::Minimax.id() && code != Code::NotLoggedIn => NOT_INSTALLED_TTL,
        _ => FAIL_TTL,
    }
}

impl ProbeCache {
    /// 寫入一次探測結果。**失敗（Error）不蓋掉上次成功的清單**：格子裡已經有讀到型號的結果時，保留那份舊清單，
    /// 狀態仍是 Ok，標 `stale`、`code` 換成這次失敗的原因，`reason` 註明「重查失敗，沿用上次的清單」；下一次重查在 1 分鐘後
    pub fn put(&self, vendor: Vendor, value: VendorModels, now: Instant) {
        // ui.log（elog 在有視窗的建置會同步寫檔）；原因先遮罩才出去
        self.put_logged(vendor, value, now, &mut |line| elog!("{line}"));
    }

    /// `put`，記錄的出口由呼叫端給（測試用它收集要寫的那一行）。每次得到「沒讀到型號」的結果（含沿用舊清單）都寫一行
    fn put_logged(&self, vendor: Vendor, value: VendorModels, now: Instant, log: &mut dyn FnMut(&str)) {
        let mut g = self.slots.lock().unwrap_or_else(|e| e.into_inner());
        let slot = match g.get(&vendor) {
            Some(old) if value.status == Status::Error && old.value.status == Status::Ok && !old.value.models.is_empty() => {
                let mut kept = old.value.clone();
                kept.reason = format!("重查失敗，沿用上次的清單（{}）", value.reason);
                kept.stale = true;
                kept.code = value.code;
                Slot { at: now, ok_at: old.ok_at, value: kept }
            }
            _ => Slot { at: now, ok_at: now, value },
        };
        if let Some(line) = failure_log_line(&slot.value) {
            log(&line);
        }
        g.insert(vendor, slot);
    }

    fn lookup(&self, vendor: Vendor, now: Instant) -> Option<(VendorModels, bool)> {
        let g = self.slots.lock().unwrap_or_else(|e| e.into_inner());
        g.get(&vendor).map(|s| {
            let mut v = s.value.clone();
            if v.stale {
                v.age_s = Some(now.saturating_duration_since(s.ok_at).as_secs().min(AGE_S_MAX));
            }
            (v, now.saturating_duration_since(s.at) < ttl_for(s))
        })
    }

    /// 目前的結果（不管過期；還沒有就是 pending）
    pub fn current(&self, vendor: Vendor, now: Instant) -> VendorModels {
        self.lookup(vendor, now).map(|(v, _)| v).unwrap_or_else(|| VendorModels::pending(vendor))
    }

    /// 還新鮮的結果（過期或沒有＝None）
    pub fn fresh(&self, vendor: Vendor, now: Instant) -> Option<VendorModels> {
        self.lookup(vendor, now).and_then(|(v, ok)| ok.then_some(v))
    }

    /// 搶「這家正在重查」的旗標；已經有人在查就回 None
    pub fn claim(&'static self, vendor: Vendor) -> Option<Claim> {
        let claimed = self.busy.lock().unwrap_or_else(|e| e.into_inner()).insert(vendor);
        // 注意用 then（惰性）：沒搶到時不能先建出 Claim 又立刻放掉，那會把別人的旗標清掉
        claimed.then(|| Claim { cache: self, vendor })
    }

    fn is_busy(&self, vendor: Vendor) -> bool {
        self.busy.lock().unwrap_or_else(|e| e.into_inner()).contains(&vendor)
    }

    /// 等別人把這家查完（最多 `max`）
    async fn wait_idle(&self, vendor: Vendor, max: Duration, step: Duration) {
        let start = Instant::now();
        while self.is_busy(vendor) && start.elapsed() < max {
            tokio::time::sleep(step).await;
        }
    }

    /// 只讀、不等：回目前的結果（過期的也先用；第一次還沒有就回 pending）；
    /// 需要重查且沒有別人正在查時，另外回一個 `Claim`，呼叫端要在背景查完後 `finish`。
    /// Claude 沒有列型號的方式：永遠回「不支援」、永不排重查（不然每輪回報都白排一個什麼都不做的背景工作）
    pub fn begin(&'static self, vendor: Vendor, now: Instant) -> (VendorModels, Option<Claim>) {
        if vendor == Vendor::Claude {
            return (claude_unsupported(), None);
        }
        let (value, fresh) = match self.lookup(vendor, now) {
            Some((v, fresh)) => (v, fresh),
            None => (VendorModels::pending(vendor), false),
        };
        if fresh {
            return (value, None);
        }
        (value, self.claim(vendor))
    }
}

fn claude_unsupported() -> VendorModels {
    VendorModels::unavailable(Vendor::Claude, Code::Unsupported, "Claude 沒有列出型號的方式（claude --help 只有 --model）")
}

fn global() -> &'static ProbeCache {
    static C: OnceLock<ProbeCache> = OnceLock::new();
    C.get_or_init(ProbeCache::default)
}

pub(super) fn os_vars() -> Vec<(OsString, OsString)> {
    crate::appimage::vars_os()
}

pub fn utf8_vars(vars: &[(OsString, OsString)]) -> Vec<(String, String)> {
    vars.iter().filter_map(|(k, v)| Some((k.to_str()?.to_string(), v.to_str()?.to_string()))).collect()
}

/// pi 的子程序環境：**繼承整份環境**（AWS／GOOGLE／代理／nvm 等 pi 要用的都在），只用黑名單拿掉 ASN 自己的金鑰
/// （ASN_RELAY_KEY、ASN_RELAY_ANON_KEY、IRORI_RELAY_KEY、IRORI_RELAY_ANON_KEY，不分大小寫）、繼承來的 CLAUDE*（除 CLAUDE_CONFIG_DIR）、
/// NO_COLOR、WEZTERM_*。與開 pi 視窗用的是同一份規則（`launch::config::child_env_from`）
pub fn pi_env_from(vars: &[(OsString, OsString)]) -> Vec<(String, String)> {
    crate::launch::config::child_env_from(utf8_vars(vars).into_iter()).into_iter().collect()
}

/// agy 的子程序環境：與工作者原生通道列型號時相同的白名單（`acp_clean_env`，不帶任何金鑰類變數）
pub fn agy_env_from(vars: &[(OsString, OsString)]) -> Vec<(String, String)> {
    crate::bridge::engines::acp_clean_env(&utf8_vars(vars), &[])
}

/// Grok 的子程序環境：與 agy、工作者原生通道（ACP）是同一份白名單，所以就是 [`agy_env_from`]
/// （登入狀態讀的是家目錄底下 grok 自己的檔，不靠環境變數）；兩家的規則哪天不同，把這行換成自己的函式即可
pub use self::agy_env_from as grok_env_from;

/// Codex 的子程序環境：與其他 Codex 子程序相同（`codex_child_env`：繼承整份，黑名單擋金鑰與視窗識別，保留 CODEX_HOME）
pub fn codex_env_from(vars: &[(OsString, OsString)]) -> Vec<(String, String)> {
    crate::bridge::engines::codex_child_env(&utf8_vars(vars))
}

fn pi_env() -> Vec<(String, String)> {
    pi_env_from(&os_vars())
}

pub(super) fn spawn_for(v: Vendor, args: &[&str], env: Vec<(String, String)>, merge_stderr: bool) -> Option<Spawn> {
    let program = super::resolve_binary(v.binary())?;
    Some(Spawn { program, args: args.iter().map(|s| s.to_string()).collect(), cwd: None, env, merge_stderr })
}

/// `pi --list-models` 的原始文字（stderr 接在後面，與以前 pi 的行為相同）。pi_models.rs 解析它並留自己的 60 秒快取
pub async fn pi_list_text() -> Result<String, RunFail> {
    let spec = spawn_for(Vendor::Pi, &["--list-models"], pi_env(), true).ok_or_else(|| RunFail::Spawn("沒有 pi".into()))?;
    run(spec, PROBE_TIMEOUT).await
}

/// 同步呼叫端（回報摘要、開窗核對）用
pub fn pi_list_text_blocking() -> Result<String, RunFail> {
    let spec = spawn_for(Vendor::Pi, &["--list-models"], pi_env(), true).ok_or_else(|| RunFail::Spawn("沒有 pi".into()))?;
    run_blocking(spec, PROBE_TIMEOUT)
}

/// 問 `grok --help` 最多等多久（只是印說明，比列型號短）
const GROK_HELP_TIMEOUT: Duration = Duration::from_secs(5);

/// Grok 的兩步探測，指令怎麼跑由呼叫端給（`runner(參數, 逾時)`；測試用假的記錄參數）：
/// 先跑 `grok --help`（不會開對話），**說明的 Commands 段裡有 `models` 子指令才**接著跑 `grok models`。
/// 沒有 models 子指令的舊版，`grok [PROMPT]...` 會把 models 當成提示詞開一段真的對話（花額度、留紀錄），所以沒有就直接回
/// 「版本太舊」（unsupported），絕不跑 `grok models`。`--help` 自己失敗照指令失敗處理（讀不到的原因同其他家）
async fn probe_grok<F, Fut>(runner: F) -> VendorModels
where
    F: Fn(&'static [&'static str], Duration) -> Fut,
    Fut: std::future::Future<Output = Result<String, RunFail>>,
{
    let v = Vendor::Grok;
    let help = match runner(&["--help"], GROK_HELP_TIMEOUT).await {
        Ok(t) => t,
        Err(e) => return VendorModels::error(v, code_of(&e), e.reason("grok --help")),
    };
    if !parse::grok_help_has_models(&help) {
        return VendorModels::unavailable(v, Code::Unsupported, "grok --help 的指令清單裡沒有 models（版本太舊），沒有執行 grok models");
    }
    match runner(Grok.model_list().args, PROBE_TIMEOUT).await {
        Ok(text) => VendorModels::from_text(v, &text),
        Err(e) => VendorModels::error(v, code_of(&e), e.reason("grok models")),
    }
}

async fn probe_grok_real() -> VendorModels {
    let env = grok_env_from(&os_vars());
    if spawn_for(Vendor::Grok, &["--help"], env.clone(), Grok.model_list().with_stderr).is_none() {
        return VendorModels::unavailable(Vendor::Grok, Code::NotInstalled, format!("這台電腦找不到 {}", Vendor::Grok.binary()));
    }
    probe_grok(move |args, timeout| {
        let spec = spawn_for(Vendor::Grok, args, env.clone(), Grok.model_list().with_stderr);
        async move {
            match spec {
                Some(s) => run(s, timeout).await,
                None => Err(RunFail::Spawn("找不到 grok".into())),
            }
        }
    })
    .await
}

pub async fn probe_uncached(v: Vendor, asked_by_user: bool) -> VendorModels {
    let (ask, env) = match v {
        Vendor::Claude => return claude_unsupported(),
        Vendor::Pi => (ModelList { args: &["--list-models"], with_stderr: true }, pi_env()),
        Vendor::Gemini => (Agy.model_list(), agy_env_from(&os_vars())),
        Vendor::Muse => (ModelList { args: &["exec", "--list-models"], with_stderr: false }, agy_env_from(&os_vars())),
        Vendor::Grok => return probe_grok_real().await,
        Vendor::Minimax => {
            let asked = tokio::task::spawn_blocking(move || crate::minimax_models::read(PROBE_TIMEOUT, asked_by_user)).await;
            return asked.unwrap_or_else(|e| VendorModels::error(v, Code::SpawnFailed, e.to_string()));
        }
        Vendor::Codex => (Codex.model_list(), codex_env_from(&os_vars())),
    };
    let Some(spec) = spawn_for(v, ask.args, env, ask.with_stderr) else {
        return VendorModels::unavailable(v, Code::NotInstalled, format!("這台電腦找不到 {}", v.binary()));
    };
    let text = match run(spec, PROBE_TIMEOUT).await {
        Ok(t) => t,
        Err(e) => return VendorModels::error(v, code_of(&e), e.reason(v.binary())),
    };
    VendorModels::from_text(v, &text)
}

/// 探測一家；`force`＝略過快取（使用者按了「重新讀取」）。
/// 與 `snapshot` 的背景重查共用「同一家同時只跑一個」的旗標：已經有人在查就等那一個，不再多開一個同家 CLI。
/// `force` 撞上別人正在查時：等對方做完後**再搶一次旗標、自己真的重讀一次**（最多一次），
/// 這樣 force 回的一定是「按下重新讀取之後才讀到的」，不會是按之前就開始的那次查詢的結果；非 force 照舊只等不重讀
pub async fn probe(v: Vendor, force: bool) -> VendorModels {
    probe_in(global(), v, force, || probe_uncached(v, force)).await
}

async fn probe_in<F, Fut>(c: &'static ProbeCache, v: Vendor, force: bool, fetch: F) -> VendorModels
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = VendorModels>,
{
    if !force {
        if let Some(f) = c.fresh(v, Instant::now()) {
            return f;
        }
    }
    let (max, step) = (PROBE_TIMEOUT + Duration::from_secs(3), Duration::from_millis(100));
    match c.claim(v) {
        Some(claim) => claim.finish(fetch().await),
        None => {
            c.wait_idle(v, max, step).await;
            if force {
                // 對方是在我按下之前開始的，它的結果不算：旗標放開後再搶一次自己讀（fetch 只在這裡或上面用到一次）。
                // 又被別人搶先就再等一次、不再補查，所以一次 force 最多多讀一次，且旗標仍保證同一家同時只跑一個
                match c.claim(v) {
                    Some(claim) => claim.finish(fetch().await),
                    None => c.wait_idle(v, max, step).await,
                }
            }
        }
    }
    // 回快取裡的那份：重查失敗時是「沿用上次的清單」，不是空的失敗結果
    c.current(v, Instant::now())
}

/// 只讀快取、不等：第一次回報不會卡住。過期或還沒有時在背景重查一次（同時只跑一個）
pub fn snapshot(v: Vendor) -> VendorModels {
    let (value, claim) = global().begin(v, Instant::now());
    if let Some(claim) = claim {
        crate::rt::spawn(async move {
            let r = probe_uncached(v, false).await;
            claim.finish(r);
        });
    }
    value
}

pub fn snapshot_all() -> Vec<VendorModels> {
    Vendor::here().into_iter().map(snapshot).collect()
}

fn json_len<T: Serialize>(t: &T) -> usize {
    serde_json::to_vec(t).map(|b| b.len()).unwrap_or(usize::MAX / 8)
}

pub fn limit_for_report(list: Vec<VendorModels>) -> Vec<VendorModels> {
    let list = list.into_iter().map(|v| keep_efforts(v, REPORT_MAX_MODELS)).collect();
    limit_with(list, REPORT_MAX_MODELS, REPORT_MAX_BYTES, REPORT_FLOOR_BYTES).into_iter().map(|v| keep_efforts(v, REPORT_MAX_MODELS)).collect()
}

fn keep_efforts(mut v: VendorModels, first: usize) -> VendorModels {
    let ids: Vec<&str> = v.models.iter().take(first).map(|m| m.id.as_str()).collect();
    v.efforts.retain(|id, _| ids.contains(&id.as_str()));
    v
}

const FIELD_SLACK: usize = 40;

fn cap_for(vendor: &str, max_models: usize) -> usize {
    if vendor == Vendor::Pi.id() {
        max_models.max(PI_REPORT_MAX_MODELS)
    } else {
        max_models
    }
}

fn pi_provider(m: &ModelEntry) -> String {
    m.id.split_once('/').map_or_else(String::new, |(p, _)| p.to_string())
}

fn share_models(models: Vec<ModelEntry>, cap: usize) -> Vec<ModelEntry> {
    crate::launch::pi_models::share_cap(models, cap, pi_provider)
}

fn limit_with(list: Vec<VendorModels>, max_models: usize, max_bytes: usize, floor: usize) -> Vec<VendorModels> {
    let totals: Vec<usize> = list.iter().map(|v| v.models.len()).collect();
    let list: Vec<VendorModels> = list
        .into_iter()
        .map(|v| {
            let cap = cap_for(&v.vendor, max_models);
            VendorModels { models: share_models(v.models, cap), ..v }
        })
        .collect();
    let weigh = |ms: &[ModelEntry]| ms.iter().map(|m| json_len(m) + 1).sum::<usize>();
    let base = |v: &VendorModels| json_len(&VendorModels { models: vec![], ..v.clone() }) + FIELD_SLACK + 1;
    let mut used = 2 + list.iter().map(base).sum::<usize>();
    let reserve_after: Vec<usize> = (0..list.len()).map(|i| list[i + 1..].iter().map(|v| weigh(&v.models).min(floor)).sum()).collect();
    list.into_iter()
        .enumerate()
        .map(|(i, mut v)| {
            let total = totals[i];
            let budget = max_bytes.saturating_sub(used + reserve_after[i]);
            let mut kept = std::mem::take(&mut v.models);
            let mut spent = weigh(&kept);
            while spent > budget {
                let fewer = kept.len() - 1;
                kept = share_models(kept, fewer);
                spent = weigh(&kept);
            }
            used += spent;
            if kept.len() < total {
                if kept.is_empty() {
                    v.status = Status::Error;
                    v.code = Some(Code::TooLarge);
                    v.stale = false;
                    v.age_s = None;
                    v.partial = false;
                    v.reason = format!("超過回報上限，{total} 筆都放不下");
                } else {
                    v.reason = format!("回報時截斷：只留前 {} 筆（共 {total} 筆）", kept.len());
                }
            }
            v.models = kept;
            v
        })
        .collect()
}

/// 要放進回報的各家快取摘要（不等、已套回報上限）
pub fn report_snapshot() -> Vec<VendorModels> {
    limit_for_report(snapshot_all())
}

/// 放進 launch 摘要 `models` 欄位的 JSON 陣列（不等探測、已套回報上限；不含 `reason`）
pub fn report_value() -> serde_json::Value {
    to_report_value(&report_snapshot())
}

fn to_report_value(list: &[VendorModels]) -> serde_json::Value {
    serde_json::to_value(list).unwrap_or(serde_json::Value::Null)
}

/// 測試用（#2355 P4 的 golden 樣本）：把全域快取換成實機樣本，讓 `report_value()` 不必去跑真的 CLI 就能產出真輸出。
/// gemini＝agy 實機清單（呼叫端用 include_str! 讀 tests/fixtures/agy-models/sample.txt，走真的 parse_agy）；
/// claude＝固定讀不到；codex、grok、pi＝沒裝。各家都寫成「新鮮」的，`snapshot` 就不會在背景去探測。
#[cfg(test)]
pub(crate) fn seed_samples_for_test(agy_text: &str) {
    let (c, now) = (global(), Instant::now());
    c.put(Vendor::Gemini, VendorModels::from_list(Vendor::Gemini, parse::parse_agy(agy_text)), now);
    c.put(Vendor::Claude, claude_unsupported(), now);
    c.put(Vendor::Codex, VendorModels::unavailable(Vendor::Codex, Code::NotInstalled, "沒裝"), now);
    c.put(Vendor::Grok, VendorModels::unavailable(Vendor::Grok, Code::NotInstalled, "沒裝"), now);
    c.put(Vendor::Minimax, VendorModels::unavailable(Vendor::Minimax, Code::NotInstalled, ""), now);
    c.put(Vendor::Pi,VendorModels::unavailable(Vendor::Pi, Code::NotInstalled, "沒裝"), now);
}

#[cfg(test)]
mod codex_efforts_tests;
#[cfg(test)]
pub(super) fn remember(vendor: Vendor, seen: VendorModels) {
    global().put(vendor, seen, Instant::now());
}

#[cfg(test)]
mod muse_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod pi_share_tests;

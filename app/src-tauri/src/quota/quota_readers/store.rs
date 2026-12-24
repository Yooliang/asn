//! 讀取結果的存放：失敗種類、來源、讀取節奏與退避、暫存的窗與列、回報用的附帶資料。
use super::*;
use crate::err_code::{coded, strip_code};

// ---------- 退避 ----------
/// 失敗的種類。內容只有固定文字或狀態碼，不含對方回應。
#[derive(Debug, Clone, PartialEq)]
pub enum Failure {
    /// 被拒（401、403）：等憑證變了才再試，不重打
    Auth,
    Known(Reason),
    Other(String),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Reason {
    Offline,
    TimedOut,
    CannotRun,
    NotSaved,
    NoLogin,
    NoKey,
    NoData,
    BadReply,
    Renewing,
    NoAccount,
    Unclear,
}

impl Reason {
    fn said(self) -> String {
        match self {
            Reason::Offline => coded("quota", "offline", &[]),
            Reason::TimedOut => coded("quota", "timed_out", &[]),
            Reason::CannotRun => coded("quota", "cannot_run", &[]),
            Reason::NotSaved => coded("quota", "not_saved", &[]),
            Reason::NoLogin => coded("quota", "no_login", &[]),
            Reason::NoKey => coded("quota", "no_key", &[]),
            Reason::NoData => coded("quota", "no_data", &[]),
            Reason::BadReply => coded("quota", "bad_reply", &[]),
            Reason::Renewing => coded("quota", "renewing", &[]),
            Reason::NoAccount => coded("quota", "no_account", &[]),
            Reason::Unclear => coded("quota", "unclear", &[]),
        }
    }

    fn said_of_claude(self, label: &str) -> String {
        match self {
            Reason::Offline => coded("quota", "claude_offline", &[("name", label)]),
            Reason::Renewing => coded("quota", "claude_renewing", &[("name", label)]),
            Reason::NoAccount => coded("quota", "claude_no_account", &[("name", label)]),
            Reason::Unclear => coded("quota", "claude_unclear", &[("name", label)]),
            _ => coded("quota", "claude_later", &[("name", label)]),
        }
    }
}

/// 失敗的是哪個來源：決定畫面上寫給使用者看的那句話（#1184）
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Source<'a> {
    Grok,
    Gemini,
    MiniMax,
    /// Claude 額外帳號，帶資料夾名
    ClaudeExtra(&'a str),
}

impl Failure {
    /// 給 log 看的文字（內容只有固定文字或狀態碼，不含對方回應）
    pub fn text(&self) -> String {
        match self {
            Failure::Auth => "登入失效，要重新登入".into(),
            Failure::Known(r) => strip_code(&r.said()).to_string(),
            Failure::Other(s) => s.clone(),
        }
    }

    /// 給畫面看的文字：登入失效時各家一句使用者看得懂、知道要做什麼的話；其他原因（網路、格式）照舊。
    /// 畫面上不出現 token、路徑、HTTP 狀態碼以外的細節；細節只進 log（用 `text`）。
    pub fn user_text(&self, who: Source) -> String {
        match (self, who) {
            (Failure::Auth, Source::Grok) => coded("quota", "grok_expired", &[]),
            (Failure::Auth, Source::Gemini) => coded("quota", "gemini_expired", &[]),
            (Failure::Auth, Source::MiniMax) => coded("quota", "minimax_expired", &[]),
            (Failure::Auth, Source::ClaudeExtra(name)) => coded("quota", "claude_expired", &[("name", name)]),
            (Failure::Known(r), Source::ClaudeExtra(name)) => r.said_of_claude(name),
            (Failure::Known(r), _) => r.said(),
            (Failure::Other(_), Source::ClaudeExtra(name)) => coded("quota", "claude_later", &[("name", name)]),
            (Failure::Other(_), _) => coded("quota", "later", &[]),
        }
    }
}

/// 一個來源的下次讀取時間。`mark` 是憑證的記號（Grok 用 auth.json 的修改時間）：被拒後記號變了才再試。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Gate {
    pub(super) next_at: i64,
    pub(super) fails: u32,
    pub(super) rejected: Option<Option<i64>>,
}

impl Gate {
    pub fn due(&self, now_ms: i64, mark: Option<i64>) -> bool {
        match self.rejected {
            Some(m) => m != mark,
            None => now_ms >= self.next_at,
        }
    }
    pub fn success(&mut self, now_ms: i64) {
        *self = Gate { next_at: now_ms + READ_EVERY_MS, fails: 0, rejected: None };
    }
    /// 回傳這次要不要記 log：只有第一次失敗或種類變成被拒才記，避免每輪洗版
    pub fn failure(&mut self, f: &Failure, now_ms: i64, mark: Option<i64>) -> bool {
        let first = self.fails == 0 || (*f == Failure::Auth && self.rejected.is_none());
        self.fails = self.fails.saturating_add(1);
        let wait = READ_EVERY_MS.saturating_mul(1i64 << (self.fails - 1).min(16)).min(BACKOFF_MAX_MS);
        self.next_at = now_ms + wait;
        self.rejected = (*f == Failure::Auth).then_some(mark);
        first
    }
}

// ---------- 讀到的數字（只在記憶體，重開就沒了，下一輪再讀） ----------
#[derive(Debug, Clone, Default)]
pub struct Store {
    pub(super) grok: HashMap<String, (Vec<Value>, i64)>,
    pub(super) minimax: HashMap<String, (Vec<Value>, i64)>,
    pub(super) extra_claude: HashMap<String, (Vec<Value>, i64)>,
}

pub(super) static STORE: Mutex<Option<Store>> = Mutex::new(None);

/// 各來源最近一次的失敗原因（成功就清掉），給設定頁看。內容只有固定文字或狀態碼。
pub(super) static FAILURES: std::sync::LazyLock<Mutex<HashMap<String, String>>> = std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

pub(super) fn set_failure(who: &str, text: Option<String>) {
    let mut f = FAILURES.lock().unwrap_or_else(|e| e.into_inner());
    match text {
        Some(t) => f.insert(who.to_string(), t),
        None => f.remove(who),
    };
}

pub(super) fn store<R>(f: impl FnOnce(&mut Store) -> R) -> R {
    let mut g = STORE.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(Store::default))
}

impl Store {
    pub fn grok_windows(&self, now_ms: i64) -> HashMap<String, Vec<Value>> {
        self.grok.iter().filter(|(_, (w, at))| !w.is_empty() && now_ms - at < KEEP_MS).map(|(e, (w, _))| (e.clone(), w.clone())).collect()
    }
    pub fn minimax_rows(&self, now_ms: i64) -> Vec<Value> {
        let mut emails: Vec<&String> = self.minimax.keys().collect();
        emails.sort();
        emails
            .into_iter()
            .take(MAX_MINIMAX)
            .filter_map(|e| {
                let (w, at) = &self.minimax[e];
                (!w.is_empty() && now_ms - at < KEEP_MS).then(|| json!({ "vendor": "minimax", "email": e, "plan": "", "current": true, "windows": w }))
            })
            .collect()
    }
    /// Claude 額外帳號：email → 窗
    pub fn extra_claude_windows(&self, now_ms: i64) -> HashMap<String, Vec<Value>> {
        self.extra_claude.iter().filter(|(_, (w, at))| !w.is_empty() && now_ms - at < KEEP_MS).map(|(e, (w, _))| (e.clone(), w.clone())).collect()
    }
    /// 設定關掉的來源，數字立刻不送
    pub fn retain(&mut self, s: &Settings) {
        if !s.grok_usage {
            self.grok.clear();
        }
        self.minimax.retain(|e, _| s.minimax.contains(e));
        if !s.extra_claude_usage {
            self.extra_claude.clear();
        }
    }
}

/// 給回報用：現在可以送的 Grok 窗（email → 窗）與 MiniMax 列
pub fn report_extras(now_ms: i64) -> ReaderExtras {
    store(|s| ReaderExtras { grok: s.grok_windows(now_ms), minimax: s.minimax_rows(now_ms), extra_claude: s.extra_claude_windows(now_ms) })
}

/// 這一輪回報要帶的東西
#[derive(Debug, Default, Clone)]
pub struct ReaderExtras {
    pub grok: HashMap<String, Vec<Value>>,
    pub minimax: Vec<Value>,
    pub extra_claude: HashMap<String, Vec<Value>>,
}

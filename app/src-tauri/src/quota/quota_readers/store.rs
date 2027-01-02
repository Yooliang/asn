//! 讀取結果的存放：失敗種類、來源、讀取節奏與退避、暫存的窗與列、回報用的附帶資料。
use super::*;

// ---------- 退避 ----------
/// 失敗的種類。內容只有固定文字或狀態碼，不含對方回應。
#[derive(Debug, Clone, PartialEq)]
pub enum Failure {
    /// 被拒（401、403）：等憑證變了才再試，不重打
    Auth,
    Other(String),
}

impl Failure {
    pub fn text(&self) -> String {
        match self {
            Failure::Auth => "登入失效，要重新登入".into(),
            Failure::Other(s) => s.clone(),
        }
    }
}

pub(super) fn plain_other(s: &str) -> String {
    if s.starts_with("HTTP ") || s.starts_with("結束碼") || s.contains("欄位") || s.contains("狀態") {
        "暫時讀不到額度，稍後會自動重試".into()
    } else {
        s.to_string()
    }
}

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

#[derive(Debug, Clone, Default)]
pub struct Store {
    pub(super) read: HashMap<&'static str, HashMap<String, (Vec<Value>, i64)>>,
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
    pub fn windows(&self, vendor: &str, now_ms: i64) -> HashMap<String, Vec<Value>> {
        self.read.get(vendor).into_iter().flatten().filter(|(_, (w, at))| !w.is_empty() && now_ms - at < KEEP_MS).map(|(e, (w, _))| (e.clone(), w.clone())).collect()
    }
    pub fn retain(&mut self, s: &Settings) {
        for source in SOURCES {
            if let Some(read) = self.read.get_mut(source.vendor()) {
                read.retain(|email, _| source.keeps(s, email));
            }
        }
    }
}

pub type ReadWindows = HashMap<&'static str, HashMap<String, Vec<Value>>>;

pub fn read_windows(now_ms: i64) -> ReadWindows {
    store(|s| SOURCES.iter().map(|source| (source.vendor(), s.windows(source.vendor(), now_ms))).collect())
}

pub fn rows_of(vendor: &str, now_ms: i64) -> Vec<Value> {
    rows_of_read(&read_windows(now_ms), vendor)
}

pub(super) fn rows_of_read(read: &ReadWindows, vendor: &str) -> Vec<Value> {
    own_rows(&[], read).into_iter().filter(|row| row["vendor"] == vendor).collect()
}

pub fn fill_rows(rows: &mut [Value], read: &ReadWindows) {
    for row in rows {
        let Some(source) = SOURCES.iter().find(|source| row["vendor"] == source.vendor()) else { continue };
        let found = row["email"].as_str().and_then(|email| read.get(source.vendor())?.get(email));
        if let Some(windows) = found.filter(|_| source.fills(row)) {
            row["windows"] = json!(windows);
        }
    }
}

pub fn own_rows(listed: &[Value], read: &ReadWindows) -> Vec<Value> {
    let listed_by = |vendor: &str| listed.iter().filter(|r| r["vendor"] == vendor).filter_map(|r| r["email"].as_str().map(str::to_string)).collect::<Vec<_>>();
    SOURCES.iter().filter_map(|source| Some(source.rows(read.get(source.vendor())?, &listed_by(source.vendor())))).flatten().collect()
}

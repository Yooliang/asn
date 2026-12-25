//! 取得失敗的分類與紀錄：失敗原因、錯誤型別、失敗紀錄檔的讀寫與退避判斷。
use super::*;

// ---------- 失敗的分類與紀錄 ----------

/// 取得失敗的原因分類。畫面上每一類各有一句給使用者看的話（ui/lib/term/term-server-setting.mjs）；
/// 網址、雜湊、錯誤碼等細節只進 log（`FetchError::detail`），不出現在畫面上
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FailKind {
    /// 連不上、逾時、伺服器回錯
    Network,
    /// 磁碟空間不夠、寫不進去
    Disk,
    /// 下載的檔案大小或雜湊不符、解不開、內容不是預期的
    Mismatch,
    /// 這台 Linux（或處理器）還沒有支援自動取得
    Unsupported,
    /// 取得了，但在這台電腦跑不起來（例如缺系統函式庫）
    Unrunnable,
    /// 其他
    Other,
}

impl FailKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            FailKind::Network => "network",
            FailKind::Disk => "disk",
            FailKind::Mismatch => "mismatch",
            FailKind::Unsupported => "unsupported",
            FailKind::Unrunnable => "unrunnable",
            FailKind::Other => "other",
        }
    }
    pub(crate) fn parse(s: &str) -> FailKind {
        match s {
            "network" => FailKind::Network,
            "disk" => FailKind::Disk,
            "mismatch" => FailKind::Mismatch,
            "unsupported" => FailKind::Unsupported,
            "unrunnable" => FailKind::Unrunnable,
            _ => FailKind::Other,
        }
    }
}

#[derive(Debug)]
pub(crate) struct FetchError {
    pub kind: FailKind,
    /// 給 log 看的細節（可以有網址、路徑）；不顯示在畫面上
    pub detail: String,
    /// 因為退避期間而沒有去取（沒有連網、也不記新的失敗）
    pub skipped: bool,
    /// 跑不起來時缺的系統函式庫名（已過濾，短）；會記進失敗紀錄、顯示在設定頁
    pub lib: Option<String>,
}

impl FetchError {
    pub(super) fn new(kind: FailKind, detail: impl Into<String>) -> Self {
        FetchError { kind, detail: detail.into(), skipped: false, lib: None }
    }
}

impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.detail)
    }
}

pub(super) const STATE_FILE: &str = "fetch-state.json";

/// 同一次失敗之後，這麼久之內不自動重下；本人按「重試」才忽略
pub(crate) const BACKOFF_MS: u64 = 24 * 3600 * 1000;

#[derive(Debug, Serialize, Deserialize)]
pub(super) struct FailRecord {
    pub(super) kind: String,
    pub(super) at_ms: u64,
    /// 缺少的系統函式庫名（只有「跑不起來」才有）；舊版的紀錄沒有這欄
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) lib: Option<String>,
}

pub(super) fn read_fail(root: &Path) -> Option<(FailKind, u64)> {
    let text = std::fs::read_to_string(root.join(STATE_FILE)).ok()?;
    let r: FailRecord = serde_json::from_str(&text).ok()?;
    Some((FailKind::parse(&r.kind), r.at_ms))
}

/// 紀錄裡的缺少函式庫名（讀出來也再過濾一次，檔案被改壞也不會把怪字帶到畫面）
pub(super) fn read_fail_lib(root: &Path) -> Option<String> {
    let text = std::fs::read_to_string(root.join(STATE_FILE)).ok()?;
    let r: FailRecord = serde_json::from_str(&text).ok()?;
    r.lib.as_deref().and_then(sanitize_lib_name)
}

pub(super) fn write_fail(root: &Path, kind: FailKind, now_ms: u64) {
    write_fail_with(root, kind, now_ms, None);
}

/// 先寫暫存檔再改名，讀的人不會讀到寫一半的
pub(super) fn write_fail_with(root: &Path, kind: FailKind, now_ms: u64, lib: Option<&str>) {
    let rec = FailRecord { kind: kind.as_str().to_string(), at_ms: now_ms, lib: lib.and_then(sanitize_lib_name) };
    let Ok(text) = serde_json::to_string(&rec) else { return };
    // 下載失敗的退避紀錄：純狀態
    let _ = crate::settings::atomic::write(&root.join(STATE_FILE), text.as_bytes(), crate::settings::atomic::STATE);
}

pub(super) fn clear_fail(root: &Path) {
    let _ = std::fs::remove_file(root.join(STATE_FILE));
}

/// 上次失敗到現在還在退避期間嗎（時鐘被調過、紀錄在很久以後的未來，也當作過期）
pub(crate) fn backoff_active(at_ms: u64, now_ms: u64) -> bool {
    let diff = if now_ms >= at_ms { now_ms - at_ms } else { at_ms - now_ms };
    diff < BACKOFF_MS
}

pub(crate) const REOPEN_GAP_MS: u64 = 60_000;

fn reopen_due(last: Option<(FailKind, u64)>, now_ms: u64) -> bool {
    last.is_some_and(|(kind, at_ms)| !matches!(kind, FailKind::Unsupported | FailKind::Unrunnable) && now_ms.abs_diff(at_ms) >= REOPEN_GAP_MS)
}

pub(crate) fn retry_on_open(base: &Path, now_ms: u64, spawn: &dyn Fn(bool)) -> bool {
    let due = reopen_due(read_fail(&fetch_root(base)), now_ms);
    if due {
        spawn(true);
    }
    due
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 開夥伴時_上次下載失敗滿一分鐘就重新下載_不等一天() {
        let base = tempfile::tempdir().unwrap();
        let root = fetch_root(base.path());
        std::fs::create_dir_all(&root).unwrap();
        let now = 100 * REOPEN_GAP_MS;
        let calls = std::cell::RefCell::new(Vec::new());
        let open = |at: u64, kind: FailKind| {
            write_fail(&root, kind, at);
            calls.borrow_mut().clear();
            (retry_on_open(base.path(), now, &|force| calls.borrow_mut().push(force)), calls.borrow().clone())
        };
        for kind in [FailKind::Network, FailKind::Disk, FailKind::Mismatch, FailKind::Other] {
            assert_eq!(open(now - REOPEN_GAP_MS, kind), (true, vec![true]), "{kind:?}");
            assert_eq!(open(now - REOPEN_GAP_MS + 1, kind), (false, vec![]), "剛失敗不馬上再連：{kind:?}");
        }
        for kind in [FailKind::Unsupported, FailKind::Unrunnable] {
            assert_eq!(open(0, kind), (false, vec![]), "再下載一次也沒有用：{kind:?}");
        }
        clear_fail(&root);
        assert!(!retry_on_open(base.path(), now, &|_| panic!("沒有失敗過")));
    }
}

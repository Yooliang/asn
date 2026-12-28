//! 「一個模組私有的全域格子＋對外的小函式」的巨集（#2479 清債：同一段 `static`＋設定函式原本逐字抄在好幾支檔）。
//!
//! 巨集在呼叫的那支檔裡展開，產生的 `static` 與公開函式就在那個模組裡：呼叫端用的名字與可見度都沒變，
//! 每支檔各有自己的格子、互不共用（例如 auth_notice 在截圖模式會設成空路徑，不能影響別的模組）。
//! 要放在 lib.rs 所有用到它的模組之前（跟 elog! 同一個道理）。

/// 機器資料夾（ui.log 所在）：啟動時設定一次（只有第一次有效），沒設就是沒有。
/// 產生 `static LOG_DIR`（`OnceLock<PathBuf>`）與 `pub fn set_log_dir(&Path)`；讀的時候用 `LOG_DIR.get()`
macro_rules! log_dir_cell {
    () => {
        static LOG_DIR: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

        pub fn set_log_dir(dir: &std::path::Path) {
            let _ = LOG_DIR.set(dir.to_path_buf());
        }
    };
}

/// 使用者在設定頁關掉某個功能的開關（存在 bridge.json；啟動時和改設定時更新）。
/// 產生 `static USER_OFF`（`AtomicBool`，預設 false）、`pub fn set_user_off(bool)` 與 `pub fn user_off() -> bool`。
/// 用的 perm_remote、screen_watch 都只編進電腦版，安卓建置沒有人用它（不當成警告）
#[allow(unused_macros)]
macro_rules! user_off_switch {
    () => {
        static USER_OFF: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

        pub fn set_user_off(off: bool) {
            USER_OFF.store(off, std::sync::atomic::Ordering::SeqCst);
        }

        pub fn user_off() -> bool {
            USER_OFF.load(std::sync::atomic::Ordering::SeqCst)
        }
    };
}

/// 記憶體表（`static $store: LazyLock<Mutex<Store>>`）「這個節點的紀錄整個忘掉」的對外入口：鎖住表（被毒化也照用）再呼叫 `Store::drop_node`。
/// 產生 `pub fn drop_node(&str)`。用的 consent、known_pick 只編進安卓與測試，電腦版正式建置沒有人用它（跟 olog! 一樣不當成警告）
#[allow(unused_macros)]
macro_rules! drop_node_fn {
    ($store:ident) => {
        pub fn drop_node(node: &str) {
            $store.lock().unwrap_or_else(|e| e.into_inner()).drop_node(node)
        }
    };
}

#[macro_export]
macro_rules! desktop_only_empty_main {
    () => {
        #[cfg(not(desktop))]
        fn main() {}
    };
}

#[cfg(desktop)]
macro_rules! headless_on_hint {
    () => {
        "到電腦版 ASN 的「設定 → 安全性」打開「允許我的其他設備替你的電腦開新夥伴」"
    };
}

//! Linux 無視窗版（asn-bridge）啟動時接上內建終端服務（#2863）。只做開窗必需的事：建服務、設全域、重試暫時接不回的列、監看終端服務掛掉。
//! 開機接回、讀畫面、看畫面視窗都不在這裡。
use super::*;

static LOG_FILE: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// 終端與下載的紀錄寫進 bridge.log（無視窗版沒有 ui.log）；還沒啟動就只有標準錯誤
pub(crate) fn file_log(line: &str) {
    if let Some(f) = LOG_FILE.get() {
        crate::bridge::core::BridgeLog::new(Some(f.clone())).line(line);
    }
}

/// `work_dir`＝橋的工作資料夾（bridge.json、終端對照表、bridge.log 都在這裡）
pub(crate) fn start_headless(work_dir: &Path) {
    let _ = LOG_FILE.set(work_dir.join("bridge.log"));
    set_known_file(work_dir.join(crate::bridge::known::KNOWN_FILE));
    let terms = std::sync::Arc::new(live(work_dir, work_dir));
    set_global(terms.clone());
    start_reclaim_retry(terms.clone());
    crate::launch::mux_watch::start(terms, work_dir, work_dir, std::sync::Arc::new(file_log));
    crate::launch::auto_resume::start(work_dir, work_dir, std::sync::Arc::new(file_log));
}

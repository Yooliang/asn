//! 要求立刻再查一次、等下一輪，以及使用者自己結束程式的記號。
use super::*;

/// 使用者自己結束 ASN（比照 #788「自己關的不接」）：忘掉記著的 mux，之後 ASN 不在時 mux 才掛掉，下次啟動不補報、不接回
/// 有人要求馬上多看一輪（#1887：讀畫面連續失敗，可能是終端服務卡住）。監看的等待會提早結束去看
pub(super) static RECHECK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 要求監看馬上重新判斷一次（不碰別的狀態；多次要求只算一次）
pub fn request_recheck() {
    RECHECK.store(true, std::sync::atomic::Ordering::SeqCst);
}

pub(super) fn take_recheck() -> bool {
    RECHECK.swap(false, std::sync::atomic::Ordering::SeqCst)
}

/// 等下一輪：每 `step_ms` 看一次有沒有人要求提早，有就馬上回 true（並清掉要求），等滿 `total_ms` 回 false。
/// 睡眠與要求都由外面給，測試不真的等
pub fn wait_tick(total_ms: u64, step_ms: u64, sleep: &dyn Fn(u64), take: &dyn Fn() -> bool) -> bool {
    let mut waited = 0;
    while waited < total_ms {
        if take() {
            return true;
        }
        let s = step_ms.min(total_ms - waited).max(1);
        sleep(s);
        waited += s;
    }
    take()
}

pub(super) static QUITTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn note_user_quit(work_dir: &Path, ledger: Option<&WatchLedger>) {
    QUITTING.store(true, std::sync::atomic::Ordering::SeqCst);
    // 先封存：進行中那一輪的監看寫入不能把檔寫回來（#2578 P1a-2）
    if let Some(l) = ledger {
        l.seal();
    }
    // 刪檔不靠封存：記憶體版、或取不到終端服務時照樣刪
    if let Some(f) = state_file(work_dir) {
        if let Err(e) = std::fs::remove_file(f) {
            if e.kind() != std::io::ErrorKind::NotFound {
                elog!("結束時監看狀態檔刪不掉：{:?}", e.kind());
            }
        }
    }
}

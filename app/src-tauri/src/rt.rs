//! 非同步執行環境的薄薄一層：核心（bridge／engines／relay）一律用這裡的 `spawn`／`block_on`／`JoinHandle`，
//! 不直接碰 tauri。有視窗版（gui）轉呼叫 `tauri::async_runtime`（行為與以前完全相同）；
//! 無視窗版用自己的 tokio 多執行緒執行環境（第一次用到時才建立，整個行程共用一個）。

#[cfg(feature = "gui")]
pub use tauri::async_runtime::{block_on, spawn, JoinHandle};

#[cfg(not(feature = "gui"))]
mod headless {
    use std::future::Future;
    use std::sync::OnceLock;

    pub use tokio::task::JoinHandle;

    fn runtime() -> &'static tokio::runtime::Runtime {
        static RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
        RT.get_or_init(|| {
            tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .thread_name("asn-rt")
                .build()
                .expect("無法建立非同步執行環境")
        })
    }

    pub fn spawn<F>(fut: F) -> JoinHandle<F::Output>
    where
        F: Future + Send + 'static,
        F::Output: Send + 'static,
    {
        runtime().spawn(fut)
    }

    pub fn block_on<F: Future>(fut: F) -> F::Output {
        runtime().block_on(fut)
    }
}

#[cfg(not(feature = "gui"))]
pub use headless::{block_on, spawn, JoinHandle};

// ---- 有時限的等待（#3197 先在查額度那支做，#3201 抽成共用）----
// 「另開執行緒做事、呼叫端等結果」不准用無限的 `join`：執行緒卡住（網址解析卡死這類取消不了的事），呼叫端就跟著永遠卡住。
// 要等一條執行緒就走 `run_bounded`；要自己開一次性 runtime 就走 `block_on_oneshot`，不另寫第三種。

/// `run_bounded` 沒等到結果的兩種原因
#[derive(Debug, PartialEq)]
pub enum Unfinished {
    /// 超過時限還沒結束
    TooLong,
    /// 執行緒自己出錯（panic）結束
    Died,
}

/// 另開執行緒跑 `work`，最多等 `limit`：不用無限的 `join`（執行緒卡住就會把呼叫端一起卡死）。逾時的執行緒不管它，留在背景
pub fn run_bounded<T: Send + 'static>(limit: std::time::Duration, work: impl FnOnce() -> T + Send + 'static) -> Result<T, Unfinished> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(work()); // 呼叫端已經不等了（逾時）就送不出去，沒人要這個結果，不用處理
    });
    match rx.recv_timeout(limit) {
        Ok(v) => Ok(v),
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => Err(Unfinished::TooLong),
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => Err(Unfinished::Died),
    }
}

/// 開一個用完即丟的單執行緒 runtime 跑完 `fut`。收掉時用 `shutdown_background`：一般的丟棄會等背景池裡的阻塞工作
/// （例如卡住的網址解析）做完，那就整條執行緒跟著卡死（#3197）。建不起 runtime 回錯誤（原因給呼叫端記 log）
pub fn block_on_oneshot<T>(fut: impl std::future::Future<Output = T>) -> std::io::Result<T> {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    let out = rt.block_on(fut);
    rt.shutdown_background();
    Ok(out)
}

#[cfg(test)]
mod bounded_tests;

//! 子程序輸出的收集（#3232）：標準輸出與標準錯誤各開一條執行緒，邊讀邊放進共用緩衝。
//!
//! 子程序結束了，管線還不一定會關：它拉起的背景程序（孫程序）若握著管線的寫入端，讀取永遠讀不到結束。
//! 所以子程序結束後最多再等 [`PIPE_DRAIN`]，讀不完就拿目前讀到的，並標示「沒讀完」（`Collected::complete`）；
//! 讀管線的執行緒留著，等孫程序放掉管線自然結束。**絕不用 `join` 無限等。**
//! 逾時要殺子程序的路徑不用呼叫 [`ChildPipes::finish`]：直接丟掉 [`ChildPipes`]，執行緒一樣留著自然結束。
//!
//! 用法：`spawn` 之後先 `ChildPipes::start(&mut child)`，等 `child` 結束（`try_wait`）再 `finish(PIPE_DRAIN)`。
//! 殺整棵樹、逾時、錯誤分類是各呼叫端自己的事，這裡只管收輸出。
use std::io::Read;
use std::process::Child;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// 子程序結束後，最多再等多久讓讀管線的執行緒把剩下的讀完
pub(crate) const PIPE_DRAIN: Duration = Duration::from_secs(1);

/// 一條管線：讀到哪放到哪的緩衝，加上讀它的執行緒
struct Drain {
    buf: Arc<Mutex<Vec<u8>>>,
    thread: JoinHandle<()>,
}

impl Drain {
    /// `cap`：最多留幾位元組（超過的照樣讀掉丟棄，子程序才不會卡在寫入）
    fn spawn<R: Read + Send + 'static>(pipe: Option<R>, cap: usize) -> Drain {
        let buf = Arc::new(Mutex::new(Vec::new()));
        let shared = buf.clone();
        let thread = std::thread::spawn(move || {
            let Some(mut p) = pipe else { return };
            let mut chunk = [0u8; 8192];
            loop {
                match p.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if let Ok(mut b) = shared.lock() {
                            let room = cap.saturating_sub(b.len());
                            b.extend_from_slice(&chunk[..n.min(room)]);
                        }
                    }
                }
            }
        });
        Drain { buf, thread }
    }

    fn snapshot(&self) -> Vec<u8> {
        self.buf.lock().map(|b| b.clone()).unwrap_or_default()
    }
}

/// 子程序兩條輸出管線的讀取
pub(crate) struct ChildPipes {
    out: Drain,
    err: Drain,
}

/// 收到的輸出。`complete` 為假＝等了 [`PIPE_DRAIN`] 還沒讀完，`out`／`err` 只是目前讀到的部分
pub(crate) struct Collected {
    pub out: Vec<u8>,
    pub err: Vec<u8>,
    pub complete: bool,
}

impl ChildPipes {
    /// 把 `child` 的標準輸出與標準錯誤（要是 `Stdio::piped()`）交給讀管線的執行緒；沒接管線的那條當作空的
    pub(crate) fn start(child: &mut Child) -> ChildPipes {
        ChildPipes::start_capped(child, usize::MAX)
    }

    /// 同 [`ChildPipes::start`]，但每一條最多只留 `cap` 位元組：超過的照樣讀掉丟棄（子程序不會卡在寫入，也不會讀到記憶體爆掉）
    pub(crate) fn start_capped(child: &mut Child, cap: usize) -> ChildPipes {
        ChildPipes::from_readers_capped(child.stdout.take(), child.stderr.take(), cap)
    }

    /// 同 [`ChildPipes::start`]，直接給兩條可讀的東西（測試用）
    pub(crate) fn from_readers<O: Read + Send + 'static, E: Read + Send + 'static>(out: Option<O>, err: Option<E>) -> ChildPipes {
        ChildPipes::from_readers_capped(out, err, usize::MAX)
    }

    /// 同 [`ChildPipes::start_capped`]，直接給兩條可讀的東西（測試用）
    pub(crate) fn from_readers_capped<O: Read + Send + 'static, E: Read + Send + 'static>(out: Option<O>, err: Option<E>, cap: usize) -> ChildPipes {
        ChildPipes { out: Drain::spawn(out, cap), err: Drain::spawn(err, cap) }
    }

    /// 子程序結束後呼叫：最多再等 `limit` 讓兩條讀完；沒讀完就拿目前讀到的
    pub(crate) fn finish(self, limit: Duration) -> Collected {
        let until = Instant::now() + limit;
        let done = |p: &ChildPipes| p.out.thread.is_finished() && p.err.thread.is_finished();
        while !done(&self) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
        Collected { out: self.out.snapshot(), err: self.err.snapshot(), complete: done(&self) }
    }
}

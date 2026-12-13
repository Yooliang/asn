//! 在畫面裡看夥伴的終端（0.2.5，#597）：把窗格的快照送給 xterm.js。全程在本機，不經過後台。
//! 這裡只有判斷（過濾、節奏、一個觀看的迴圈），不碰 WezTerm、不碰視窗，方便測試。
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

pub use crate::term_frame::{check_input, filter_frame, split_chunks};

/// 有輸入後這段時間內讀快一點，打字才看得到（工作機實測 50 毫秒輪詢 p95 約 87 毫秒，#597）
pub const INPUT_ACTIVE_MS: u64 = 2_000;
pub const FAST_MS: u64 = 50;
pub const IDLE_MS: u64 = 1_000;
/// 視窗看不到時多久再看一次要不要恢復（這段時間不讀窗格）
pub const HIDDEN_MS: u64 = 1_000;

/// 下一輪隔多久
pub fn next_delay_ms(now_ms: u64, last_input_ms: u64) -> u64 {
    if last_input_ms != 0 && now_ms.saturating_sub(last_input_ms) < INPUT_ACTIVE_MS {
        FAST_MS
    } else {
        IDLE_MS
    }
}

/// 單次送進窗格的字數上限（位元組）。`wezterm cli send-text` 的字是放在命令列參數裡，Windows 命令列有約 32 KB 的上限，
/// 留一半以上的餘裕；超過的分段送，順序不變
pub const INPUT_CHUNK_BYTES: usize = 8 * 1024;
pub const VIEW_INPUT_UNTRUSTED: &str = "這個工作資料夾還沒有使用者的授權，不能打字";
/// 等著送的字積壓到這麼多就先擋住（回錯給畫面），不丟字
pub const INPUT_QUEUE_MAX_BYTES: usize = 512 * 1024;

/// 貼上的字只留文字：拿掉 ESC 和其他控制字元（只留 Tab、換行），也拿掉 8 位元控制字元。
/// 貼上是文字，不是按鍵：貼上的內容裡如果有 ESC（例如 `ESC[201~`，bracketed paste 的結尾），就可能讓窗格跳出貼上模式、
/// 後面的字被當成按鍵執行。打字不一樣（xterm 送來的方向鍵、Ctrl 組合本來就要有 ESC 和控制字元），不經過這裡
pub fn sanitize_paste(text: &str) -> String {
    text.chars()
        .filter(|&c| matches!(c, '\t' | '\n' | '\r') || !((c as u32) < 0x20 || (0x7f..=0x9f).contains(&(c as u32))))
        .collect()
}

/// 貼上的字結尾的換行拿掉（#1512 B）：放在貼上模式裡的換行不會送出，只會留在輸入欄（「貼回 code 後 Enter 怪怪的」原因之二）。
/// 要送出由 Enter 另外按（輸入框送出、按鍵列的 Enter 都是另外一顆，不在貼上模式裡）
pub fn trim_paste_tail(text: &str) -> &str {
    text.trim_end_matches(['\r', '\n'])
}

/// 遠端打字時一段字和緊接著的 Enter 之間至少隔多久（#1512 B）。手機那邊雖然隔了 120ms 才送 Enter，
/// 但同一輪收進來的字會一口氣交給窗格，間隔就沒了，那個視窗可能把整句連 Enter 當成貼上（「貼回 code 後 Enter 怪怪的」原因之一）。
/// 改由電腦這頭負責：交 Enter 之前，上一段字交出去還不到這麼久就先等
pub const ENTER_GAP_MS: u64 = 150;

/// 這一顆是不是 Enter（單獨的換行）
pub fn is_enter_key(d: &str) -> bool {
    matches!(d, "\r" | "\n" | "\r\n")
}

/// 這一段是不是一般的字（不是方向鍵、Esc 這類控制序列，也不是單獨的 Enter）
pub fn is_text_key(d: &str) -> bool {
    !d.starts_with('\u{1b}') && d.chars().any(|c| !c.is_control())
}

/// 交這顆 Enter 之前還要等幾毫秒：上一段字交出去的時間（沒有就不等）到現在還不到 ENTER_GAP_MS，就等到滿
pub fn enter_wait_ms(last_text_at: Option<u64>, now: u64) -> u64 {
    last_text_at.map_or(0, |t| ENTER_GAP_MS.saturating_sub(now.saturating_sub(t)))
}

/// 讀歷史預設行數
pub const HISTORY_DEFAULT_LINES: u32 = 200;
/// 看畫面一次最多往回幾行（#3113）。和一般讀取的 `term::MAX_READ_LINES` 分開；終端服務自己留 3500 行
pub const HISTORY_MAX_LINES: u32 = 1000;
/// 讀歷史回傳文字的位元組上限（超過就留最後的整行）
pub const HISTORY_MAX_BYTES: usize = 1024 * 1024;

/// 讀歷史的行數：沒給或小於 1 取預設 200，大於 `HISTORY_MAX_LINES`（1000）取 1000
pub fn clamp_history_lines(lines: Option<u32>) -> u32 {
    match lines {
        None | Some(0) => HISTORY_DEFAULT_LINES,
        Some(n) => n.min(HISTORY_MAX_LINES),
    }
}

/// 這個觀看編號是不是「開著、而且是這個視窗開的」。是就回它看的窗格編號；否則回錯。
/// `open` 的值是（視窗標籤、窗格編號、其他）。讀歷史與打字用同一個判斷
pub fn view_pane_for_window<T>(open: &std::collections::HashMap<u64, (String, String, T)>, view_id: u64, label: &str) -> Result<String, String> {
    match open.get(&view_id) {
        Some((l, id, _)) if l == label => Ok(id.clone()),
        _ => Err("這個畫面沒有開著".into()),
    }
}

/// 歷史讀取的結果（B3）：`text` 最後 `meta.rows` 行是目前畫面，之前是歷史；`lines` 是實際請求的行數；
/// `truncated` 為真＝太大，只留了最後的整行
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct ViewHistory {
    pub text: String,
    pub lines: u32,
    pub truncated: bool,
    pub meta: ViewMeta,
}

/// 超過 `max_bytes` 就留最後的整行（不從行中間切）。回（文字，有沒有截）
pub fn truncate_tail_lines(text: &str, max_bytes: usize) -> (String, bool) {
    if text.len() <= max_bytes {
        return (text.to_string(), false);
    }
    let mut start = text.len() - max_bytes;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    // 切點剛好在行首（前一個字元是換行）就不用再丟；否則丟掉被切到的那半行
    if !text[..start].ends_with('\n') {
        start = match text[start..].find('\n') {
            Some(i) => start + i + 1,
            None => text.len(),
        };
    }
    (text[start..].to_string(), true)
}

/// 把讀到的歷史變成回給畫面的樣子：一定先過 `filter_frame`（歷史同樣是外部資料），再截到上限
pub fn finish_history(raw: &str, lines: u32, meta: ViewMeta) -> ViewHistory {
    let (text, truncated) = truncate_tail_lines(&filter_frame(raw), HISTORY_MAX_BYTES);
    ViewHistory { text, lines, truncated, meta }
}

/// 等著送進窗格的字：先進先出、一次一支。積壓時把相鄰的同類（都是打字、或都是貼上）合併成一支，
/// 打字和貼上不混在一起（貼上要讓 WezTerm 依程式的模式處理）。積壓太多就擋住新的，**不丟舊的字**
#[derive(Default)]
pub struct InputQueue {
    inner: std::sync::Mutex<InputQueueInner>,
    ready: std::sync::Condvar,
}

#[derive(Default)]
struct InputQueueInner {
    items: std::collections::VecDeque<(bool, String)>,
    bytes: usize,
    closed: bool,
}

impl InputQueue {
    /// 排進去。積壓太多回錯（字沒有收，畫面要告訴使用者稍等再打）
    pub fn push(&self, data: &str, paste: bool) -> Result<(), String> {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if g.closed {
            return Err("這個畫面已經關了".into());
        }
        if g.bytes + data.len() > INPUT_QUEUE_MAX_BYTES {
            return Err("輸入來不及送進終端，請稍等一下再打".into());
        }
        g.bytes += data.len();
        g.items.push_back((paste, data.to_string()));
        self.ready.notify_one();
        Ok(())
    }

    /// 取出下一支要送的：把開頭相鄰的同類合併，合併後不超過 `max`（單一段本來就比 `max` 大的，原樣取出，由呼叫的人分段）。
    /// 沒有就等最多 `wait`；等不到或收掉了回 None
    pub fn next_batch(&self, max: usize, wait: Duration) -> Option<(bool, String)> {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if g.items.is_empty() {
            if g.closed {
                return None;
            }
            let (ng, _) = self.ready.wait_timeout(g, wait).unwrap_or_else(|e| e.into_inner());
            g = ng;
        }
        let (paste, first) = g.items.pop_front()?;
        let mut merged = first;
        while let Some((p, next)) = g.items.front() {
            if *p != paste || merged.len() + next.len() > max {
                break;
            }
            merged.push_str(next);
            g.items.pop_front();
        }
        g.bytes = g.bytes.saturating_sub(merged.len());
        Some((paste, merged))
    }

    /// 等著送的位元組數（測試與提示用）
    pub fn pending_bytes(&self) -> usize {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).bytes
    }

    /// 清掉等著的字並不再收新的（畫面關了、窗格換了）。回丟掉的位元組數，讓呼叫的人告訴使用者
    pub fn close(&self) -> usize {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.closed = true;
        let n = g.bytes;
        g.items.clear();
        g.bytes = 0;
        self.ready.notify_all();
        n
    }
}

/// 窗格的游標與大小（型別搬到通用語意那一支，#2863）
pub use super::term_port::ViewMeta;

/// 送給畫面的一幅
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct ViewFrame {
    pub view_id: u64,
    pub seq: u64,
    pub text: String,
    pub meta: ViewMeta,
}

/// 一個觀看的共用狀態：要不要停、上次輸入的時間（0＝沒有）、等著送出的字、已經送出的字數
#[derive(Default)]
pub struct ViewState {
    pub stop: AtomicBool,
    /// 分頁不在畫面上（電腦版）：暫停讀取窗格，連線和畫面留著；恢復後會補推最新的一幅
    pub paused: AtomicBool,
    pub last_input_ms: AtomicU64,
    pub input: InputQueue,
    /// 這次觀看一共送出幾個字（只記字數，內容不記；結束時寫一行紀錄）
    pub sent_chars: AtomicU64,
    /// 打字紀錄（#956）：只記數量
    pub tally: std::sync::Mutex<InputTally>,
}

/// 多久寫一行打字紀錄（毫秒）；貼上、輸入法組字的那一筆不等，馬上寫
pub const TALLY_MS: u64 = 5_000;

/// 本機看畫面打字的紀錄（#956）：**只記數量，不記內容**——幾次送出、幾個字、其中幾次是貼上、幾次是輸入法組字。
/// 累積到 [`TALLY_MS`]，或遇到貼上／組字，就回一行要寫進 ui.log 的字
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct InputTally {
    since_ms: u64,
    sends: u32,
    chars: u64,
    pastes: u32,
    ime: u32,
}

impl InputTally {
    /// 記一次送出。回要寫的那一行（沒到時間、也不是貼上或組字就回 None）
    pub fn add(&mut self, now_ms: u64, chars: usize, paste: bool, ime: bool) -> Option<String> {
        if self.sends == 0 {
            self.since_ms = now_ms;
        }
        self.sends += 1;
        self.chars += chars as u64;
        self.pastes += u32::from(paste);
        self.ime += u32::from(ime);
        (paste || ime || now_ms.saturating_sub(self.since_ms) >= TALLY_MS).then(|| self.take(now_ms)).flatten()
    }

    /// 把累積的寫出來（沒有就 None），歸零
    pub fn take(&mut self, now_ms: u64) -> Option<String> {
        if self.sends == 0 {
            return None;
        }
        let secs = now_ms.saturating_sub(self.since_ms) / 1000;
        let line = format!("term-view input sends={} chars={} paste={} ime={} secs={secs}", self.sends, self.chars, self.pastes, self.ime);
        *self = InputTally::default();
        Some(line)
    }
}

/// 迴圈會用到的外部動作，正式版接窗格和視窗，測試接假的
pub trait ViewPort {
    fn text(&mut self) -> Result<String, String>;
    fn meta(&mut self) -> Result<ViewMeta, String>;
    /// 畫面看得到才讀；回 None＝視窗已經不在
    fn visible(&mut self) -> Option<bool>;
    fn emit(&mut self, frame: ViewFrame) -> bool;
    fn now_ms(&mut self) -> u64;
    fn sleep(&mut self, d: Duration);
}

/// 跑到被要求停止、視窗不在、或窗格讀不到為止。回結束原因（窗格讀不到時，給畫面顯示）
pub fn run_view(view_id: u64, state: &ViewState, port: &mut impl ViewPort) -> Option<String> {
    let mut seq = 0u64;
    let mut last: Option<(String, ViewMeta)> = None;
    let mut last_meta_ms = 0u64;
    while !state.stop.load(Ordering::SeqCst) {
        match port.visible() {
            None => return None,
            Some(false) => {
                port.sleep(Duration::from_millis(HIDDEN_MS));
                continue;
            }
            Some(true) => {}
        }
        // 暫停（分頁不在畫面上）：不讀窗格；上一幅清掉，恢復後的第一輪一定補推最新的一幅（內容沒變也推）
        if state.paused.load(Ordering::SeqCst) {
            last = None;
            port.sleep(Duration::from_millis(HIDDEN_MS));
            continue;
        }
        let text = match port.text() {
            Ok(t) => filter_frame(&t),
            Err(e) => return Some(e),
        };
        let now = port.now_ms();
        let changed = last.as_ref().is_none_or(|(t, _)| *t != text);
        // 內容沒變時游標也可能動，每秒看一次就好：每次讀都多開一支程序
        if changed || now.saturating_sub(last_meta_ms) >= IDLE_MS {
            let meta = match port.meta() {
                Ok(m) => m,
                Err(e) => return Some(e),
            };
            last_meta_ms = now;
            if changed || last.as_ref().is_none_or(|(_, m)| *m != meta) {
                seq += 1;
                last = Some((text.clone(), meta.clone()));
                if !port.emit(ViewFrame { view_id, seq, text, meta }) {
                    return None;
                }
            }
        }
        let delay = next_delay_ms(now, state.last_input_ms.load(Ordering::SeqCst));
        port.sleep(Duration::from_millis(delay));
    }
    None
}

#[cfg(test)]
mod tally_tests {
    use super::*;

    #[test]
    fn 打字紀錄_只有數量_五秒一行_貼上和組字馬上寫() {
        let mut t = InputTally::default();
        assert_eq!(t.add(1_000, 1, false, false), None, "一般單鍵先累積");
        assert_eq!(t.add(2_000, 1, false, false), None);
        assert_eq!(t.add(6_000, 1, false, false).as_deref(), Some("term-view input sends=3 chars=3 paste=0 ime=0 secs=5"));
        assert_eq!(t.add(7_000, 1, false, true).as_deref(), Some("term-view input sends=1 chars=1 paste=0 ime=1 secs=0"), "組字馬上寫");
        assert_eq!(t.add(8_000, 12, true, false).as_deref(), Some("term-view input sends=1 chars=12 paste=1 ime=0 secs=0"), "貼上馬上寫");
        assert_eq!(t.take(9_000), None, "寫過就歸零");
        t.add(9_000, 2, false, false);
        assert_eq!(t.take(9_500).as_deref(), Some("term-view input sends=1 chars=2 paste=0 ime=0 secs=0"), "結束時把剩下的寫出");
    }

    #[test]
    fn 打字紀錄裡沒有原文() {
        let secret = "SECRET-密碼-123";
        let mut t = InputTally::default();
        let line = t.add(0, secret.chars().count(), true, true).unwrap();
        assert!(!line.contains("SECRET") && !line.contains("密碼") && !line.contains("123"), "{line}");
        assert!(line.chars().all(|c| c.is_ascii()), "只有欄位名和數字：{line}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 歷史行數_夾在_1_到_1000_沒給或_0_取預設() {
        assert_eq!(clamp_history_lines(None), 200);
        assert_eq!(clamp_history_lines(Some(0)), 200);
        assert_eq!(clamp_history_lines(Some(1)), 1);
        assert_eq!(clamp_history_lines(Some(200)), 200);
        assert_eq!(clamp_history_lines(Some(501)), 501);
        assert_eq!(clamp_history_lines(Some(1000)), 1000);
        assert_eq!(clamp_history_lines(Some(1001)), 1000);
        assert_eq!(clamp_history_lines(Some(i32::MAX as u32)), 1000);
        assert_eq!(clamp_history_lines(Some(u32::MAX)), 1000);
        // 看畫面自己的上限（#3113）；一般讀取的上限不跟著放大
        assert_eq!(crate::launch::term::MAX_READ_LINES, 500);
    }

    /// #3113：1000 列顏色很多的畫面會超過 1 MiB，要留最新的那一段，不能整個失敗
    #[test]
    fn 歷史_一千列彩色超過上限仍回最新的部分() {
        let row = |i: u32| format!("{}第{i}列\n", "\x1b[38:2::200:100:50mx".repeat(120));
        let raw: String = (0..1040).map(row).collect();
        assert!(raw.len() > HISTORY_MAX_BYTES);
        let h = finish_history(&raw, 1000, meta());
        assert!(h.truncated);
        assert!(h.text.len() <= HISTORY_MAX_BYTES);
        assert!(h.text.ends_with("第1039列\n"));
        assert!(h.text.starts_with("\x1b[38:2::200:100:50m"), "從整行開頭切");
        assert!(h.text.lines().count() > meta().rows as usize, "畫面以外還有歷史");
    }

    #[test]
    fn 歷史_沒開的編號和別的視窗的編號被拒() {
        let mut open: std::collections::HashMap<u64, (String, String, ())> = Default::default();
        open.insert(7, ("main".into(), "pane-a".into(), ()));
        assert_eq!(view_pane_for_window(&open, 7, "main").unwrap(), "pane-a");
        assert!(view_pane_for_window(&open, 8, "main").is_err(), "沒開的編號");
        assert!(view_pane_for_window(&open, 7, "other").is_err(), "別的視窗的編號");
    }

    #[test]
    fn 歷史_文字一定過濾_危險序列拿掉_顏色留下_帶大小游標() {
        let raw = "舊\n\x1b[31m紅\x1b[0m\x1b]52;c;QUJD\x07\x1b[6n\x1b[10;10H\x1b]0;標題\x07尾";
        let h = finish_history(raw, 200, meta());
        assert_eq!(h.text, filter_frame(raw));
        assert!(h.text.contains("\x1b[31m紅"));
        for bad in ["\x1b]52", "\x1b[6n", "\x1b[10;10H", "\x1b]0;", "\x07"] {
            assert!(!h.text.contains(bad), "{bad:?} 沒濾掉：{:?}", h.text);
        }
        assert_eq!(h.lines, 200);
        assert_eq!(h.meta, meta());
        assert!(!h.truncated);
    }

    #[test]
    fn 歷史_太大只留最後的整行並標記截斷() {
        let text = "一二三\n四五六\n七八九\n";
        assert_eq!(truncate_tail_lines(text, text.len()), (text.to_string(), false));
        // 上限剛好落在行中間：丟掉被切到的那行
        let (t, cut) = truncate_tail_lines(text, "七八九\n".len() + 2);
        assert!(cut);
        assert_eq!(t, "七八九\n");
        // 上限剛好落在行首：整行都留
        let (t, cut) = truncate_tail_lines(text, "四五六\n七八九\n".len());
        assert!(cut);
        assert_eq!(t, "四五六\n七八九\n");
        // 切在中文字中間也不能壞字元
        let (t, _) = truncate_tail_lines(text, "七八九\n".len() + 1);
        assert_eq!(t, "七八九\n");
        // 一行就超過上限：整行丟掉
        assert_eq!(truncate_tail_lines("甲乙丙丁戊", 4), (String::new(), true));
        // 經過 finish_history：超過 1 MiB 要截、標記為真、留的是尾端
        let big = "x".repeat(99) + "\n";
        let raw = big.repeat(HISTORY_MAX_BYTES / 100 + 50) + "最後一行\n";
        let h = finish_history(&raw, 500, meta());
        assert!(h.truncated);
        assert!(h.text.len() <= HISTORY_MAX_BYTES);
        assert!(h.text.ends_with("最後一行\n"));
        assert!(h.text.lines().all(|l| l.len() == 99 || l == "最後一行"));
    }

    #[test]
    fn 節奏_有輸入快_之後退回() {
        assert_eq!(next_delay_ms(10_000, 0), IDLE_MS, "沒輸入過");
        assert_eq!(next_delay_ms(10_000, 9_999), FAST_MS);
        assert_eq!(next_delay_ms(10_000, 10_000 - INPUT_ACTIVE_MS + 1), FAST_MS);
        assert_eq!(next_delay_ms(10_000, 10_000 - INPUT_ACTIVE_MS), IDLE_MS);
    }

    struct Fake<'a> {
        texts: Vec<Result<String, String>>,
        metas: u32,
        meta: ViewMeta,
        visible: Vec<Option<bool>>,
        emitted: Vec<ViewFrame>,
        sleeps: Vec<u64>,
        now: u64,
        reads: u32,
        emit_ok: bool,
        state: &'a ViewState,
        input_at_read: Option<u32>,
        pause_at_read: Option<u32>,
        unpause_after_sleeps: Option<usize>,
    }

    fn meta() -> ViewMeta {
        ViewMeta { cursor_x: 1, cursor_y: 2, cols: 120, rows: 40 }
    }

    impl ViewPort for Fake<'_> {
        fn text(&mut self) -> Result<String, String> {
            self.reads += 1;
            if self.input_at_read == Some(self.reads) {
                self.state.last_input_ms.store(self.now, Ordering::SeqCst);
            }
            if self.pause_at_read == Some(self.reads) {
                self.state.paused.store(true, Ordering::SeqCst);
            }
            if self.texts.is_empty() {
                self.state.stop.store(true, Ordering::SeqCst);
                return Ok(String::new());
            }
            self.texts.remove(0)
        }
        fn meta(&mut self) -> Result<ViewMeta, String> {
            self.metas += 1;
            Ok(self.meta.clone())
        }
        fn visible(&mut self) -> Option<bool> {
            if self.visible.is_empty() {
                Some(true)
            } else {
                self.visible.remove(0)
            }
        }
        fn emit(&mut self, frame: ViewFrame) -> bool {
            self.emitted.push(frame);
            self.emit_ok
        }
        fn now_ms(&mut self) -> u64 {
            self.now
        }
        fn sleep(&mut self, d: Duration) {
            self.sleeps.push(d.as_millis() as u64);
            self.now += d.as_millis() as u64;
            if self.unpause_after_sleeps == Some(self.sleeps.len()) {
                self.state.paused.store(false, Ordering::SeqCst);
            }
        }
    }

    fn fake<'a>(state: &'a ViewState, texts: &[&str]) -> Fake<'a> {
        Fake {
            texts: texts.iter().map(|t| Ok(t.to_string())).collect(),
            metas: 0,
            meta: meta(),
            visible: vec![],
            emitted: vec![],
            sleeps: vec![],
            now: 100_000,
            reads: 0,
            emit_ok: true,
            state,
            input_at_read: None,
            pause_at_read: None,
            unpause_after_sleeps: None,
        }
    }

    #[test]
    fn 內容沒變不送_送出的已過濾_序號遞增() {
        let st = ViewState::default();
        let mut f = fake(&st, &["甲\x1b[6n", "甲", "乙"]);
        assert_eq!(run_view(7, &st, &mut f), None);
        let got: Vec<(u64, u64, &str)> = f.emitted.iter().filter(|x| !x.text.is_empty()).map(|x| (x.view_id, x.seq, x.text.as_str())).collect();
        assert_eq!(got, vec![(7, 1, "甲"), (7, 2, "乙")]);
    }

    #[test]
    fn 內容沒變時游標動了也要送_但不是每輪都查() {
        let st = ViewState::default();
        let mut f = fake(&st, &["甲", "甲"]);
        run_view(1, &st, &mut f);
        assert!(f.metas <= 3, "每秒一次：{}", f.metas);
    }

    #[test]
    fn 讀不到就結束並回原因() {
        let st = ViewState::default();
        let mut f = fake(&st, &[]);
        f.texts = vec![Err("窗格不見了".into())];
        assert_eq!(run_view(1, &st, &mut f).as_deref(), Some("窗格不見了"));
    }

    #[test]
    fn 看不到不讀窗格_視窗不在就結束() {
        let st = ViewState::default();
        let mut f = fake(&st, &["甲"]);
        f.visible = vec![Some(false), Some(false), None];
        assert_eq!(run_view(1, &st, &mut f), None);
        assert_eq!(f.reads, 0, "看不到時不讀");
        assert_eq!(f.sleeps, vec![HIDDEN_MS, HIDDEN_MS]);
    }

    #[test]
    fn 暫停期間不讀窗格也不送_恢復後第一輪一定補送() {
        let st = ViewState::default();
        let mut f = fake(&st, &["甲", "甲"]);
        f.pause_at_read = Some(1);
        f.unpause_after_sleeps = Some(3);
        assert_eq!(run_view(7, &st, &mut f), None);
        let got: Vec<(u64, &str)> = f
            .emitted
            .iter()
            .filter(|x| !x.text.is_empty())
            .map(|x| (x.seq, x.text.as_str()))
            .collect();
        assert_eq!(
            got,
            vec![(1, "甲"), (2, "甲")],
            "內容沒變，恢復後也要補送一幅"
        );
        assert_eq!(
            f.sleeps[..3].to_vec(),
            vec![IDLE_MS, HIDDEN_MS, HIDDEN_MS],
            "暫停時不讀、只睡"
        );
    }

    #[test]
    fn 畫面送不出去就結束() {
        let st = ViewState::default();
        let mut f = fake(&st, &["甲", "乙"]);
        f.emit_ok = false;
        assert_eq!(run_view(1, &st, &mut f), None);
        assert_eq!(f.emitted.len(), 1);
    }

    #[test]
    fn 有輸入後變快() {
        let st = ViewState::default();
        let mut f = fake(&st, &["甲", "乙", "丙"]);
        f.input_at_read = Some(2);
        run_view(1, &st, &mut f);
        assert_eq!(f.sleeps[0], IDLE_MS);
        assert_eq!(f.sleeps[1], FAST_MS);
    }

    #[test]
    fn 要求停止就不再讀() {
        let st = ViewState::default();
        st.stop.store(true, Ordering::SeqCst);
        let mut f = fake(&st, &["甲"]);
        run_view(1, &st, &mut f);
        assert_eq!(f.reads, 0);
    }

    #[test]
    fn 輸入檢查_按鍵和文字放行_字串類序列和八位元控制字元擋掉() {
        for ok in ["a", "你好，world", "\r", "\x03", "\x7f", "\t", "\x1b", "\x1b[A", "\x1b[1;5C", "\x1bOP", "\x1b[200~貼上\x1b[201~", "第一行\n第二行"] {
            assert!(check_input(ok).is_ok(), "{ok:?}");
        }
        for bad in ["", "\x1b]52;c;aGVsbG8=\x07", "a\x1bPq\x1b\\", "\x1b_x\x1b\\", "\x1b^x", "\x1bXx", "\u{9b}6n", "a\u{9d}b"] {
            assert!(check_input(bad).is_err(), "{bad:?}");
        }
        assert!(check_input(&"字".repeat(crate::term_frame::INPUT_CALL_MAX_BYTES)).is_err(), "太大擋掉");
    }

    #[test]
    fn 切段_不超過上限_不切壞字_不切開跳脫序列_順序不變() {
        let t = "中".repeat(10);
        let parts = split_chunks(&t, 7);
        assert!(parts.iter().all(|p| p.len() <= 7), "{parts:?}");
        assert_eq!(parts.concat(), t);
        let esc = format!("{}\x1b[A{}", "a".repeat(6), "b".repeat(5));
        let parts = split_chunks(&esc, 7);
        assert_eq!(parts.concat(), esc);
        assert!(parts.iter().all(|p| !p.ends_with('\x1b')), "ESC 不留在一段的尾巴：{parts:?}");
        assert_eq!(split_chunks("", 7), Vec::<&str>::new());
        assert_eq!(split_chunks("abc", 7), vec!["abc"]);
        // 一個字就比上限大：照樣一個字一個字往前走，不卡住
        assert_eq!(split_chunks("中中", 1).concat(), "中中");
    }

    #[test]
    fn 佇列_積壓合併_順序不變_打字和貼上不混在一起() {
        let q = InputQueue::default();
        for (d, p) in [("a", false), ("b", false), ("貼\n上", true), ("c", false), ("d", false)] {
            q.push(d, p).unwrap();
        }
        let w = Duration::from_millis(1);
        assert_eq!(q.next_batch(100, w), Some((false, "ab".to_string())));
        assert_eq!(q.next_batch(100, w), Some((true, "貼\n上".to_string())));
        assert_eq!(q.next_batch(100, w), Some((false, "cd".to_string())));
        assert_eq!(q.next_batch(100, w), None, "空了等一下就回 None");
        assert_eq!(q.pending_bytes(), 0);
    }

    #[test]
    fn 佇列_合併不超過上限_超過的留給下一支() {
        let q = InputQueue::default();
        for d in ["12345", "67890", "abc"] {
            q.push(d, false).unwrap();
        }
        let w = Duration::from_millis(1);
        assert_eq!(q.next_batch(8, w), Some((false, "12345".to_string())));
        assert_eq!(q.next_batch(8, w), Some((false, "67890abc".to_string())));
    }

    #[test]
    fn 佇列_積壓太多擋住新的_不丟舊的() {
        let q = InputQueue::default();
        let big = "x".repeat(INPUT_QUEUE_MAX_BYTES / 2);
        q.push(&big, false).unwrap();
        q.push(&big, false).unwrap();
        let before = q.pending_bytes();
        assert!(q.push("y", false).unwrap_err().contains("來不及"));
        assert_eq!(q.pending_bytes(), before, "擋住的那筆沒有進來，舊的也一個字沒少");
        let (_, first) = q.next_batch(usize::MAX, Duration::from_millis(1)).unwrap();
        assert_eq!(first.len(), before, "舊的字全部還在、順序沒變");
        q.push("y", false).unwrap();
    }

    #[test]
    fn 佇列_關掉後不收也不送_回丟掉多少() {
        let q = InputQueue::default();
        q.push("abc", false).unwrap();
        assert_eq!(q.close(), 3);
        assert!(q.push("d", false).is_err());
        assert_eq!(q.next_batch(10, Duration::from_millis(1)), None);
    }

    #[test]
    fn 佇列_等字的人會被叫醒() {
        let q = std::sync::Arc::new(InputQueue::default());
        let q2 = q.clone();
        let t = std::thread::spawn(move || q2.next_batch(100, Duration::from_secs(5)));
        std::thread::sleep(Duration::from_millis(50));
        q.push("hi", false).unwrap();
        assert_eq!(t.join().unwrap(), Some((false, "hi".to_string())));
    }

    #[test]
    fn 貼上_拿掉_esc_和控制字元_只留文字_tab_換行() {
        assert_eq!(sanitize_paste("ls\tdir\r\n第二行"), "ls\tdir\r\n第二行");
        assert_eq!(sanitize_paste("a\x1b[201~rm -rf /\x1b[200~b"), "a[201~rm -rf /[200~b", "bracketed paste 的結尾符號拿掉 ESC 就只是文字");
        assert_eq!(sanitize_paste("a\x1b]52;c;aGk=\x07b\x03c\x7fd\u{9b}e"), "a]52;c;aGk=bcde");
        assert_eq!(sanitize_paste("\x1b\x03\x7f"), "", "只有控制字元就是空的");
        // 貼上清過之後，檢查打字用的 check_input 不會再碰到 ESC
        assert!(!sanitize_paste("\x1b[A\x1bOP").contains('\x1b'));
    }
}

#[cfg(test)]
mod enter_gap_tests {
    use super::*;

    #[test]
    fn 貼上的結尾換行拿掉_中間的換行留著() {
        assert_eq!(trim_paste_tail("abc123\r\n"), "abc123");
        assert_eq!(trim_paste_tail("abc\n\n\r"), "abc");
        assert_eq!(trim_paste_tail("第一行\n第二行\n"), "第一行\n第二行");
        assert_eq!(trim_paste_tail("沒有換行"), "沒有換行");
        assert_eq!(trim_paste_tail("\r\n"), "");
    }

    #[test]
    fn enter_前要等_上一段字交出去不到_150ms_就等到滿() {
        assert_eq!(enter_wait_ms(None, 1000), 0, "前面沒有字：不用等");
        assert_eq!(enter_wait_ms(Some(1000), 1000), ENTER_GAP_MS, "同一輪剛交出去：等滿");
        assert_eq!(enter_wait_ms(Some(1000), 1100), 50);
        assert_eq!(enter_wait_ms(Some(1000), 1150), 0);
        assert_eq!(enter_wait_ms(Some(1000), 5000), 0, "手機那邊隔很久才按：不用再等");
        assert_eq!(enter_wait_ms(Some(2000), 1000), ENTER_GAP_MS, "時間倒退：照樣等滿，不會溢位");
    }

    #[test]
    fn 哪些算_enter_哪些算一般的字() {
        for k in ["\r", "\n", "\r\n"] {
            assert!(is_enter_key(k) && !is_text_key(k), "{k:?}");
        }
        for k in ["abc", "1", "貼回的 code", "a\r"] {
            assert!(is_text_key(k), "{k:?}");
        }
        for k in ["\u{1b}[A", "\u{1b}[B", "\u{1b}", "\t"] {
            assert!(!is_text_key(k) && !is_enter_key(k), "{k:?}");
        }
    }
}

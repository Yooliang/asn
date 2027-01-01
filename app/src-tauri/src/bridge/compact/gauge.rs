//! 上下文用量讀數（#2705）：這一份讀數能不能信、這一輪該不該叫夥伴交接（純邏輯，不碰檔案）。
//!
//! 讀數來自外掛狀態檔的 `context.percent`，附一個 `ctxAt`＝外掛讀那個用量的時間（plugins/claude-mod/hooks/status.ts：
//! 每次寫檔、每次心跳——忙碌時 30 秒一次——都重讀用量）。兩件事要處理：
//! 1. 壓縮剛發生後，用量要等重讀才會變。讀取時間不比最近一筆壓縮標記晚的讀數是壓縮前的舊值（例如 92），
//!    拿去比 80 會讓新的一輪一開始就誤觸發，所以先不叫、等新讀數（`Stale`）。
//!    沒有 `ctxAt` 的舊版外掛（心跳只換 `at`、用量照舊）在 `roster::read_mod_context` 就當讀不到，不會走到這裡。
//! 2. 讀過之後偶爾一兩次讀不到（檔案寫到一半、JSON 壞、剛好過期）不能當成「這個視窗讀不到用量」：那會退回「壓縮完才叫」，
//!    在用量很低時就叫、而且記下「這一輪叫過了」，真的快滿的時候反而不再叫。所以曾經讀到過的視窗，連續讀不到要滿 `GAP_MS`
//!    才退回；這段時間視同讀數太舊，這一輪先不叫。從來沒讀到過的（沒外掛、舊版外掛、沒有用量欄位）直接退回。
//!    （重開 ASN 後記憶體是空的，第一次就讀不到會直接退回；只有那一次巡檢有這個空檔。）
use super::{round_of, Ctx, CONTEXT_CALL_PCT};

/// 讀到過之後連續讀不到這麼久（毫秒），才算「這個視窗讀不到用量」、退回壓縮完才叫
pub const GAP_MS: u64 = 10 * 60_000;

/// 這一輪的用量讀數
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Gauge {
    /// 讀不到用量（從來沒讀到過，或讀到過但已連續讀不到滿 `GAP_MS`）：退回「壓縮完才叫」
    Missing,
    /// 暫時沒有可信的新讀數（壓縮前的舊值，或剛讀不到、還沒滿 `GAP_MS`）：這一輪先不叫，等新讀數
    Stale,
    /// 可以信的讀數（%）
    Pct(u8),
}

/// 一個視窗的讀數狀況；記在記憶體，不存硬碟
#[derive(Clone, Debug, Default)]
pub struct Seen {
    /// 這個視窗讀到過用量（不管新舊）
    had: bool,
    /// 從什麼時候起連續讀不到用量（毫秒）；None＝上一次有讀到
    gap_since: Option<u64>,
}

impl Seen {
    /// 看這一輪的讀數。`now`＝現在（毫秒）；`last_compact_ms`＝最近一筆壓縮標記的時間（沒壓縮過是 0）
    pub fn read(&mut self, now: u64, ctx: Option<Ctx>, last_compact_ms: u64) -> Gauge {
        let Some(c) = ctx else {
            if !self.had {
                return Gauge::Missing;
            }
            let since = self.gap_since.map_or(now, |t| t.min(now));
            self.gap_since = Some(since);
            return if now.saturating_sub(since) >= GAP_MS { Gauge::Missing } else { Gauge::Stale };
        };
        self.had = true;
        self.gap_since = None;
        if c.at <= last_compact_ms { Gauge::Stale } else { Gauge::Pct(c.pct) }
    }
}

/// 這一輪該不該叫（純判斷）。`count`＝已壓縮次數，輪數＝count＋1。
/// 有可信讀數：輪數 ≥ N 而且用量 ≥ 80 就叫（第 N 輪到 80% 就叫，在第 N 次壓縮之前，細節還在）；
/// 暫時沒有可信讀數：不叫；讀不到：退回壓縮完才叫（已壓縮次數 ≥ N）
pub fn call_ready(g: Gauge, count: u32, n: u32) -> bool {
    match g {
        Gauge::Pct(p) => round_of(count) >= n && p >= CONTEXT_CALL_PCT,
        Gauge::Missing => count >= n,
        Gauge::Stale => false,
    }
}
